/**
 * Screen-record app pages as a device shows them, one MP4 per recording,
 * locale and width, from a recordings file Claude writes per request. The
 * sibling of `scripts/preview-export/export.mjs`, whose sign-in, viewers,
 * consent refusal, locales and target grammar it shares; like that tool it is
 * a primitive that does what the file says and knows nothing of the app's UI.
 *
 *   node scripts/preview-record/record.mjs --recordings <file.json> --base http://localhost:3041
 *   node scripts/preview-record/record.mjs --recordings <file.json> --locales en,fi --viewports mobile
 *
 * The `page-recordings` skill is the reference for the file and the flags;
 * `production.mjs` beside this file serves a production build to record from.
 * The comments below keep the reasons for what a reader would otherwise "fix":
 * each one was a recording that came out wrong.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { outputDir } from "../lib/output.mjs";
import {
  detectStack,
  freshRunDir,
  KNOWN_LOCALES,
  perceivable,
  readNamespace,
  resolveNone,
  resolveOne,
  SESSION_COOKIE,
  signIn,
  storeConsentRefusal,
  whenHydrated,
} from "../preview-export/browser.mjs";
import {
  checkListed,
  credentialsFor,
  resolveBase,
  runOrderPrefix,
  shotLandingError,
} from "../preview-export/lib.mjs";
import {
  actionsFor,
  actionsOf,
  checkRecordingsShape,
  framingOf,
  frameDurations,
  localePath,
} from "./lib.mjs";

// ---------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------

function arg(name, fallback = undefined) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function guarded(fn) {
  try {
    return fn();
  } catch (error) {
    return fail(error.message);
  }
}

const list = (value) =>
  (value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

/**
 * The two widths. The phone is 390×844 rather than the screenshot tool's
 * 360×800: a recording is watched as a film of a phone, and the common phone is
 * the truer frame for it. `video` is the frame size in device pixels — the
 * phone at 2×, because at 1× its text is a blur once a player scales it up.
 */
const ALL_VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, deviceScaleFactor: 1 },
  { name: "mobile", width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
].map((v) => ({ ...v, video: { width: v.width * v.deviceScaleFactor, height: v.height * v.deviceScaleFactor } }));
const VIEWPORT_NAMES = ALL_VIEWPORTS.map((v) => v.name);

const LOCALES = list(arg("locales", "en"));
guarded(() => checkListed("--locales", LOCALES, KNOWN_LOCALES, "a locale the app has a catalogue for"));
const wantedViewports = list(arg("viewports"));
guarded(() => checkListed("--viewports", wantedViewports, VIEWPORT_NAMES, "a known width"));
const VIEWPORTS = wantedViewports.length > 0
  ? ALL_VIEWPORTS.filter((v) => wantedViewports.includes(v.name))
  : ALL_VIEWPORTS;
const ONLY = list(arg("only"));
const KEEP_FRAMES = process.argv.includes("--keep-frames");

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

function loadRecordings() {
  const raw = arg("recordings");
  if (!raw) fail("Name what to record: --recordings <file.json>.");
  const file = path.resolve(process.cwd(), raw);
  if (!existsSync(file)) fail(`No recordings file at ${file}.`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`${file} is not valid JSON: ${error.message}`);
  }
  guarded(() => {
    try {
      checkRecordingsShape(parsed);
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
  });
  return { ...parsed, title: parsed.title ?? path.basename(file, path.extname(file)) };
}

/**
 * Every take the run will record, in run order — recording, locale, width —
 * with every target and caption resolved for its locale. All of it is checked
 * here, before a browser starts.
 */
function planTakes(file) {
  guarded(() => checkListed("--only", ONLY, file.recordings.map((r) => r.slug), "a slug in this file"));
  const takes = [];
  for (const recording of file.recordings) {
    if (ONLY.length > 0 && !ONLY.includes(recording.slug)) continue;
    const framing = guarded(() => framingOf(recording, file, VIEWPORT_NAMES, KNOWN_LOCALES));
    const actions = guarded(() => actionsOf(recording, VIEWPORT_NAMES, KNOWN_LOCALES));
    const locales = framing.locales ? LOCALES.filter((l) => framing.locales.includes(l)) : LOCALES;
    const widths = framing.viewports
      ? VIEWPORTS.filter((v) => framing.viewports.includes(v.name))
      : VIEWPORTS;
    if (locales.length === 0 || widths.length === 0) {
      console.error(`[preview-record] "${recording.slug}" is not recorded: its locales or viewports are outside the run's.`);
      continue;
    }
    for (const locale of locales) {
      for (const viewport of widths) {
        takes.push({
          slug: recording.slug,
          viewer: framing.viewer,
          locale,
          viewport,
          path: localePath(locale, recording.route),
          actions: guarded(() =>
            actionsFor(actions, { slug: recording.slug, locale, viewport: viewport.name }, readNamespace),
          ),
        });
      }
    }
  }
  for (const [i, take] of takes.entries()) {
    take.name = `${runOrderPrefix(i, takes.length)}-${take.slug}--${take.locale}--${take.viewport.name}`;
  }
  return takes;
}

// ---------------------------------------------------------------------------
// What the page shows besides the product
// ---------------------------------------------------------------------------

/**
 * Installed in every document of a take: a cursor that follows the mouse (on a
 * desktop only — a phone has none), a ripple on every press or tap, the caption
 * pill, and nothing of the Next dev indicator or the scrollbars. The caption
 * lives in sessionStorage so it survives a navigation, which starts a new
 * document.
 */
function overlay(touch) {
  const css = document.createElement("style");
  css.textContent = `
    nextjs-portal, [data-nextjs-toast], #__next-build-watcher { display: none !important; }
    html { scrollbar-width: none !important; } ::-webkit-scrollbar { display: none !important; }
    #record-cursor { position: fixed; z-index: 2147483647; pointer-events: none; width: 22px; height: 22px;
      transform: translate(-3px, -2px); transition: transform .08s; }
    #record-cursor.down { transform: translate(-3px, -2px) scale(.85); }
    .record-ripple { position: fixed; z-index: 2147483646; pointer-events: none; width: 44px; height: 44px;
      margin: -22px 0 0 -22px; border-radius: 50%; background: rgba(255, 180, 0, .45);
      animation: record-ripple .55s ease-out forwards; }
    @keyframes record-ripple { from { transform: scale(.3); opacity: 1 } to { transform: scale(1.6); opacity: 0 } }
    #record-caption { position: fixed; z-index: 2147483645; pointer-events: none; left: 50%; bottom: 6%;
      transform: translateX(-50%); max-width: 86%; padding: .55em 1.1em; border-radius: 999px;
      background: rgba(10, 10, 10, .82); color: #fff; font: 600 ${touch ? 15 : 20}px/1.35 system-ui, sans-serif;
      text-align: center; box-shadow: 0 4px 18px rgba(0, 0, 0, .35); transition: opacity .25s; }
    #record-caption:empty { opacity: 0; }
  `;
  const mount = () => {
    document.head.appendChild(css);
    const caption = document.createElement("div");
    caption.id = "record-caption";
    caption.textContent = sessionStorage.getItem("record-caption") ?? "";
    document.body.appendChild(caption);
    window.__recordCaption = (text) => {
      if (text) sessionStorage.setItem("record-caption", text);
      else sessionStorage.removeItem("record-caption");
      caption.textContent = text ?? "";
    };
    if (!touch) {
      const cursor = document.createElement("div");
      cursor.id = "record-cursor";
      cursor.innerHTML =
        '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M3 2l7 19 2.6-7.4L20 11z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      const at = JSON.parse(sessionStorage.getItem("record-cursor") ?? "[-50,-50]");
      cursor.style.left = `${at[0]}px`;
      cursor.style.top = `${at[1]}px`;
      document.body.appendChild(cursor);
      addEventListener("mousemove", (e) => {
        cursor.style.left = `${e.clientX}px`;
        cursor.style.top = `${e.clientY}px`;
        sessionStorage.setItem("record-cursor", JSON.stringify([e.clientX, e.clientY]));
      }, true);
      addEventListener("mousedown", () => cursor.classList.add("down"), true);
      addEventListener("mouseup", () => cursor.classList.remove("down"), true);
    }
    addEventListener("pointerdown", (e) => {
      const ripple = document.createElement("div");
      ripple.className = "record-ripple";
      ripple.style.left = `${e.clientX}px`;
      ripple.style.top = `${e.clientY}px`;
      document.body.appendChild(ripple);
      setTimeout(() => ripple.remove(), 600);
    }, true);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", mount);
  else mount();
}

// ---------------------------------------------------------------------------
// Acting on the page
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The gap a glide leaves between the pinned header's bottom edge and its target. */
const GLIDE_GAP = 16;

/**
 * Where the window would put an element's top for a glide to it: under
 * whatever is pinned to the viewport's top edge (measured, as the screenshot
 * tool's `focus` measures it, so a sticky bar under the header counts), plus
 * `offset` or the gap. Also says whether the element is in view now, so a
 * hover or press on an element off-screen glides there first instead of the
 * browser jumping to it.
 */
function placement(el, [offset, gap]) {
  const candidates = [];
  for (const node of document.querySelectorAll("body *")) {
    if (node === el || node.contains(el) || el.contains(node)) continue;
    const style = getComputedStyle(node);
    if (style.position !== "fixed" && style.position !== "sticky") continue;
    if (style.visibility === "hidden" || style.display === "none") continue;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0 || rect.height > innerHeight / 2) continue;
    candidates.push(rect);
  }
  candidates.sort((a, b) => a.top - b.top);
  let pinned = 0;
  for (const rect of candidates) {
    if (rect.top <= pinned + 1 && rect.bottom > pinned) pinned = rect.bottom;
  }
  const rect = el.getBoundingClientRect();
  return {
    y: rect.top + scrollY - (offset ?? pinned + gap),
    inView: rect.top >= pinned && rect.bottom <= innerHeight,
  };
}

/**
 * Scroll the window to `y`, eased, over `ms` — frame by frame from script,
 * `behavior: "instant"` on each so a page's `scroll-behavior: smooth` cannot
 * lag every step behind the last.
 */
async function glideWindow(page, y, ms) {
  await page.evaluate(
    ([target, duration]) =>
      new Promise((done) => {
        const start = scrollY;
        const end = Math.max(0, Math.min(target, document.documentElement.scrollHeight - innerHeight));
        const t0 = performance.now();
        const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
        const step = (now) => {
          const t = duration === 0 ? 1 : Math.min(1, (now - t0) / duration);
          scrollTo({ top: start + (end - start) * ease(t), behavior: "instant" });
          if (t < 1) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      }),
    [y, ms],
  );
}

async function glideTo(page, element, offset, ms) {
  const { y } = await element.evaluate(placement, [offset, GLIDE_GAP]);
  await glideWindow(page, y, ms);
}

/** A hover or press target off-screen is glided into view first. */
async function intoView(page, element) {
  const { y, inView } = await element.evaluate(placement, [null, GLIDE_GAP]);
  if (!inView) await glideWindow(page, y, 900);
}

/**
 * The mouse, moved the way a hand moves it: eased, over a time that grows with
 * the distance. Playwright's own `steps` fire as fast as the browser takes
 * them, so the cursor would teleport on a fast machine and crawl on a busy one.
 */
async function moveMouse(page, cursor, x, y) {
  const distance = Math.hypot(x - cursor.x, y - cursor.y);
  const ms = Math.min(900, Math.max(280, 250 + distance * 0.45));
  const steps = Math.max(1, Math.round(ms / 16));
  const from = { ...cursor };
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    await page.mouse.move(from.x + (x - from.x) * e, from.y + (y - from.y) * e);
    await sleep(ms / steps);
  }
  cursor.x = x;
  cursor.y = y;
}

async function moveOnto(page, cursor, element) {
  const box = await element.boundingBox();
  if (!box) throw new Error("the element has no box to point at");
  await moveMouse(page, cursor, box.x + box.width / 2, box.y + box.height / 2);
}

/** The page answered, and answered as the page the take asked for. */
function assertLanded(page, take, requested) {
  const bounced = shotLandingError(requested, new URL(page.url()).pathname);
  if (bounced) throw new Error(`${take.viewer?.key ?? "signed out"}: ${bounced}`);
}

async function arrive(page, take, base, pathname) {
  const response = await page.goto(base + pathname, { waitUntil: "domcontentloaded" });
  const status = response?.status() ?? 0;
  if (status >= 400) throw new Error(`${pathname} answered HTTP ${status}`);
  assertLanded(page, take, pathname);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.evaluate(() => document.fonts.ready).catch(() => {});
}

async function act(page, take, base, action, cursor, touch) {
  const what = `action ${action.number}`;
  switch (action.kind) {
    case "goto":
      await arrive(page, take, base, localePath(take.locale, action.route));
      break;
    case "hover": {
      // A phone has no hover, so a hover there is no motion and no hold.
      if (touch) break;
      const elements = action.all
        ? await perceivable(page, action.target).all()
        : [await resolveOne(page, action.target, what)];
      if (elements.length === 0) throw new Error(`${what}: the hover matched no visible element`);
      for (const element of elements) {
        await intoView(page, element);
        await moveOnto(page, cursor, element);
        await sleep(action.hold);
      }
      break;
    }
    case "press": {
      const element = await resolveOne(page, action.target, what);
      await whenHydrated(element, what);
      await intoView(page, element);
      if (touch) {
        await element.tap();
      } else {
        await moveOnto(page, cursor, element);
        await sleep(180);
        await page.mouse.down();
        await sleep(90);
        await page.mouse.up();
      }
      break;
    }
    case "key":
      await page.keyboard.press(action.key);
      break;
    case "glide":
      if (action.target) {
        await glideTo(page, await resolveOne(page, action.target, what), action.offset, action.ms);
      } else {
        const y = await page.evaluate(
          ([by, to]) =>
            to === "top" ? 0 : to === "bottom" ? document.documentElement.scrollHeight : scrollY + by,
          [action.by ?? 0, action.to ?? null],
        );
        await glideWindow(page, y, action.ms);
      }
      break;
    case "wait":
      await sleep(action.ms);
      break;
    case "waitFor":
      if (action.state === "hidden") await resolveNone(page, action.target, what);
      else await resolveOne(page, action.target, what);
      break;
    case "caption":
      await page.evaluate((text) => window.__recordCaption?.(text), action.caption);
      break;
  }
  if (action.pause > 0) await sleep(action.pause);
}

// ---------------------------------------------------------------------------
// Capture and encoding
// ---------------------------------------------------------------------------

/**
 * The browser's own frames, each saved with the moment it was painted.
 *
 * **Not Playwright's `recordVideo`**: it encodes VP8 at under a megabit a
 * second and the app's small text comes out smeared. The screencast hands over
 * JPEGs at the quality asked for and sends one only when the page changed, so a
 * still page costs nothing and every frame carries its own timestamp.
 */
async function startCapture(page, viewport, dir) {
  const frames = [];
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    const file = path.join(dir, `${String(frames.length).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ file, t: metadata.timestamp });
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: viewport.video.width,
    maxHeight: viewport.video.height,
    everyNthFrame: 1,
  });
  return {
    frames,
    async stop() {
      await cdp.send("Page.stopScreencast").catch(() => {});
      return Date.now() / 1000;
    },
  };
}

/**
 * The frames as an H.264 MP4, each shown until the next arrived.
 *
 * **The range is converted, not just tagged.** The JPEGs are full range
 * (0–255). Encoded as they are, the stream is `yuvj420p` flagged full range,
 * and Slack, browsers and most players read H.264 as TV range (16–235) whatever
 * the flag says — so the app's dark grey (18,18,18) plays as near-black. Scaled
 * into TV range and tagged BT.601, it plays as painted everywhere.
 */
function encode(frames, stoppedAt, viewport, dir, mp4) {
  const durations = frameDurations(frames.map((f) => f.t), stoppedAt);
  const quote = (file) => `'${file.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;
  const lines = frames.flatMap((f, i) => [`file ${quote(f.file)}`, `duration ${durations[i].toFixed(4)}`]);
  // The concat demuxer drops the last entry's duration unless it is listed again.
  lines.push(`file ${quote(frames.at(-1).file)}`);
  const listFile = path.join(dir, "frames.txt");
  writeFileSync(listFile, lines.join("\n"));
  const { width, height } = viewport.video;
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listFile,
    "-vf", `scale=${width}:${height}:flags=lanczos:in_range=pc:out_range=tv,fps=30,format=yuv420p`,
    "-c:v", "libx264", "-preset", "slow", "-crf", "16",
    "-x264-params", "colorprim=smpte170m:transfer=smpte170m:colormatrix=smpte170m:fullrange=off",
    "-movflags", "+faststart", mp4,
  ]);
  return durations.reduce((a, b) => a + b, 0);
}

/**
 * The MP4 played back in Chromium against the frame it was made from: the
 * last frame, decoded and drawn on a canvas beside its JPEG, both shrunk to
 * the same small size, and their mean difference per channel. A range mistake
 * moves every dark pixel by about sixteen levels; a faithful encode stays
 * within compression noise.
 */
const COLOUR_TOLERANCE = 6;

async function colourDrift(browser, mp4, jpeg, seconds) {
  const page = await browser.newPage();
  try {
    const video = readFileSync(mp4).toString("base64");
    const still = readFileSync(jpeg).toString("base64");
    await page.setContent(
      `<video id="v" muted src="data:video/mp4;base64,${video}"></video>` +
        `<img id="i" src="data:image/jpeg;base64,${still}">`,
    );
    return await page.evaluate(async (at) => {
      const v = document.getElementById("v");
      const img = document.getElementById("i");
      await img.decode();
      if (v.readyState < 1) await new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true }));
      v.currentTime = Math.max(0, Math.min(at, v.duration - 0.05));
      await new Promise((r) => v.addEventListener("seeked", r, { once: true }));
      const pixels = (source) => {
        const c = document.createElement("canvas");
        c.width = 96;
        c.height = Math.round((96 * v.videoHeight) / v.videoWidth);
        const g = c.getContext("2d");
        g.drawImage(source, 0, 0, c.width, c.height);
        return g.getImageData(0, 0, c.width, c.height).data;
      };
      const a = pixels(v);
      const b = pixels(img);
      let sum = 0;
      for (let k = 0; k < a.length; k += 4) {
        sum += Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]);
      }
      return sum / ((a.length / 4) * 3);
    }, seconds);
  } finally {
    await page.close();
  }
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

const contextOptions = (viewport, extra = {}) => ({
  viewport: { width: viewport.width, height: viewport.height },
  deviceScaleFactor: viewport.deviceScaleFactor,
  isMobile: viewport.isMobile ?? false,
  hasTouch: viewport.hasTouch ?? false,
  timezoneId: "Europe/Helsinki",
  ...extra,
});

async function recordTake(browser, take, base, { signedOut, storageState, out }) {
  const touch = take.viewport.hasTouch === true;
  const context = await browser.newContext(
    contextOptions(take.viewport, { locale: take.locale, ...(storageState ? { storageState } : {}) }),
  );
  const frames = path.join(out, "frames", take.name);
  try {
    if (!signedOut) await storeConsentRefusal(context, base);
    // The `/{locale}/` prefix decides the language, but next-intl reads the
    // `locale` cookie first, and the sign-in seeds it from the account's own
    // profile; one redirect through a bare path would switch languages mid-take.
    await context.addCookies([{ name: "locale", value: take.locale, url: base }]);
    await context.addInitScript(overlay, touch);
    const page = await context.newPage();
    // The first page loads before the capture starts, so a take opens on the
    // page rather than on a blank tab and a cold compile.
    await arrive(page, take, base, take.path);
    const cursor = { x: take.viewport.width * 0.75, y: take.viewport.height * 0.85 };
    if (!touch) await page.mouse.move(cursor.x, cursor.y);
    await sleep(300);

    mkdirSync(frames, { recursive: true });
    const capture = await startCapture(page, take.viewport, frames);
    let stoppedAt;
    try {
      for (const action of take.actions) {
        await act(page, take, base, action, cursor, touch);
        assertLanded(page, take, take.path);
      }
    } catch (error) {
      error.failurePng = await page.screenshot().catch(() => null);
      throw error;
    } finally {
      stoppedAt = await capture.stop();
    }
    if (signedOut) {
      const session = (await context.cookies()).find((c) => SESSION_COOKIE.test(c.name));
      if (session) throw new Error(`a session cookie (${session.name}) was present — this take was not signed out`);
    }
    if (capture.frames.length === 0) throw new Error("the screencast sent no frames");
    const mp4 = path.join(out, `${take.name}.mp4`);
    const seconds = encode(capture.frames, stoppedAt, take.viewport, frames, mp4);
    const drift = await colourDrift(browser, mp4, capture.frames.at(-1).file, seconds - 0.1);
    if (!(drift <= COLOUR_TOLERANCE)) {
      throw new Error(
        `the MP4's last frame differs from the page by ${drift.toFixed(1)} levels on average ` +
          `(tolerance ${COLOUR_TOLERANCE}): the encode is not playing back the page's colours`,
      );
    }
    if (!KEEP_FRAMES) rmSync(frames, { recursive: true, force: true });
    return { file: `${take.name}.mp4`, seconds, frames: capture.frames.length, drift };
  } finally {
    await context.close();
  }
}

async function run() {
  const file = loadRecordings();
  const signedOut = file.signedOut === true;
  const base = guarded(() => resolveBase(arg("base", "http://localhost:3005"), signedOut));
  const takes = planTakes(file);
  if (takes.length === 0) fail("Nothing to record: no recording plans a take in this run's locales and widths.");
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
  } catch {
    fail("ffmpeg is not on PATH; the frames are assembled into an MP4 with it.");
  }

  // Each viewer's credentials, asked of the server before anything launches.
  const viewers = new Map();
  let stack = null;
  if (!signedOut) {
    stack = await detectStack(base, arg("stack")).catch((e) => fail(e.message));
    for (const { viewer } of takes) {
      if (viewers.has(viewer.key)) continue;
      viewers.set(viewer.key, {
        viewer,
        credentials: guarded(() => credentialsFor(viewer.role, stack, new URL(base).hostname, process.env)),
      });
    }
  }
  const out = arg("out") ?? freshRunDir(outputDir(import.meta.url, "preview-record"), file.title);
  console.error(
    `[preview-record] ${file.title} · ${base} · ` +
      (signedOut ? "signed out" : `signed in on ${stack === "local" ? "a local stack" : "staging"} as ${[...viewers.keys()].join(", ")}`) +
      ` · ${takes.length} take${takes.length === 1 ? "" : "s"} → ${out}`,
  );

  // Headless Chromium jumps where a browser scrolls smoothly — the app's own
  // smooth scrolls (a door tap taking the reader to the filters) land in one
  // frame unless this flag is on.
  const browser = await chromium.launch({ args: ["--enable-smooth-scrolling"] });
  const states = new Map();
  for (const { viewer, credentials } of viewers.values()) {
    const context = await browser.newContext(contextOptions(ALL_VIEWPORTS[0]));
    await storeConsentRefusal(context, base);
    await signIn(context, base, viewer, credentials).catch((e) => fail(e.message));
    states.set(viewer.key, await context.storageState());
    await context.close();
  }
  mkdirSync(out, { recursive: true });

  const results = [];
  for (const take of takes) {
    try {
      const result = await recordTake(browser, take, base, {
        signedOut,
        storageState: take.viewer ? states.get(take.viewer.key) : null,
        out,
      });
      results.push({ ...result, ok: true });
      console.error(`  ✓ ${result.file}  ${result.seconds.toFixed(1)}s, ${result.frames} frames, colour drift ${result.drift.toFixed(1)}`);
    } catch (error) {
      const message = String(error.message ?? error).split("\n")[0];
      results.push({ file: `${take.name}.mp4`, ok: false, error: message });
      console.error(`  ✗ ${take.name} — ${message}`);
      if (error.failurePng) {
        const failed = path.join(out, `${take.name}--failed.png`);
        writeFileSync(failed, error.failurePng);
        console.error(`    the page as it stood: ${failed}`);
      }
    }
  }
  await browser.close();

  const ok = results.filter((r) => r.ok);
  console.log(`\n${out}`);
  for (const r of ok) console.log(`  ${r.file}  —  ${r.seconds.toFixed(1)}s`);
  for (const r of results.filter((x) => !x.ok)) console.log(`  ✗ ${r.file}  —  ${r.error}`);
  console.log(`\n${ok.length} recorded · ${results.length - ok.length} failed`);
  return results.every((r) => r.ok);
}

process.exit((await run()) ? 0 : 1);
