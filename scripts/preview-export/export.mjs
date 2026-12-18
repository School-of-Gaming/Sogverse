/**
 * Photograph app pages the way a device shows them, one captioned PNG per
 * capture, from a pages file Claude writes per request. A primitive: it does
 * what the file says and knows nothing of the app's UI beyond signing in and
 * the consent banner.
 *
 *   node scripts/preview-export/export.mjs --pages <file> --base http://localhost:3031
 *   node scripts/preview-export/export.mjs --pages <file> --before-after <a> <b>
 *   node scripts/preview-export/export.mjs --preset public-pages --base https://sog.gg --composite
 *   node scripts/preview-export/export.mjs --selftest
 *
 * README.md beside this file is the reference: flags, the pages file, what a
 * run writes, the guard and the self-test.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  statSync,
} from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";
import { outputDir } from "../lib/output.mjs";
import {
  detectStack,
  freshRunDir,
  gitMeta,
  KNOWN_LOCALES,
  readNamespace,
  resolveNone,
  resolveOne,
  REPO_ROOT,
  SESSION_COOKIE,
  signIn,
  storeConsentRefusal,
  whenHydrated,
} from "./browser.mjs";
import {
  captionOf,
  captureOf,
  checkListed,
  checkPagesShape,
  credentialsFor,
  describeTarget,
  focusOf,
  frameOf,
  localesOf,
  resolveBase,
  resolveText,
  resolveTarget,
  runModeOf,
  runOrderPrefix,
  shotLandingError,
  stepsOf,
  viewerOf,
  viewportsOf,
} from "./lib.mjs";

const TOOL_DIR = import.meta.dirname;

// ---------------------------------------------------------------------------
// Environment and flags
// ---------------------------------------------------------------------------

function arg(name, fallback = undefined) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

/** The two origins after `--before-after`, or `undefined` when it is absent. */
function beforeAfterArg() {
  const i = process.argv.indexOf("--before-after");
  return i < 0 ? undefined : process.argv.slice(i + 1, i + 3);
}

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const list = (value) =>
  (value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

const SELFTEST = process.argv.includes("--selftest");
const COMPOSITE = process.argv.includes("--composite");

/** `fail` with the message of whichever guard in `lib.mjs` refused. */
function guarded(fn) {
  try {
    return fn();
  } catch (error) {
    return fail(error.message);
  }
}

/**
 * English unless the run asks for more: the owner reads English, and another
 * language is a request of its own. `tlh` is the Klingon easter egg — a real
 * locale, but never a review locale.
 */
const LOCALES = list(arg("locales", "en"));
guarded(() => checkListed("--locales", LOCALES, KNOWN_LOCALES, "a locale the app has a catalogue for"));
const ONLY = list(arg("only"));

/**
 * The two widths, **copied from `scripts/page-capture/pages.mjs` exactly.** Two
 * tools photographing the same app at two different "mobile" widths produce
 * pictures nobody can lay side by side, and which of 360 and 390 is the truer
 * phone is not a question worth having two answers to. `device` is the word a
 * caption uses.
 */
const ALL_VIEWPORTS = [
  { name: "desktop", device: "desktop", width: 1440, height: 900, deviceScaleFactor: 1 },
  {
    name: "mobile",
    device: "phone",
    width: 360,
    height: 800,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
];

const wanted = list(arg("viewports"));
guarded(() =>
  checkListed("--viewports", wanted, ALL_VIEWPORTS.map((v) => v.name), "a known width"),
);
const VIEWPORTS =
  wanted.length > 0
    ? ALL_VIEWPORTS.filter((v) => wanted.includes(v.name))
    : ALL_VIEWPORTS;

const viewportNamed = (name) => ALL_VIEWPORTS.find((v) => v.name === name);

// ---------------------------------------------------------------------------
// The message catalogue
// ---------------------------------------------------------------------------

/**
 * The banner's own words in a locale, read from the message catalogue the app
 * renders them from — so the button pressed is the one a visitor reading that
 * language presses, and a reworded button cannot leave this tool clicking at
 * nothing. A locale whose catalogue lacks them (the Klingon one is partial)
 * falls back to English, as the app does.
 */
function bannerStringsFor(locale) {
  const own = readNamespace(locale, "consent");
  const en = readNamespace("en", "consent");
  const strings = {
    heading: own?.heading ?? en?.heading,
    rejectAll: own?.rejectAll ?? en?.rejectAll,
  };
  if (!strings.heading || !strings.rejectAll) {
    fail(
      "Could not read the consent banner's heading and reject button from " +
        "messages/<locale>/consent.json.",
    );
  }
  return strings;
}

// ---------------------------------------------------------------------------
// The preset
// ---------------------------------------------------------------------------

/**
 * The file the run's pages come from: `--pages <path>` (a `.json` file, or a
 * module), or `--preset <name>` for a module committed under `presets/`. There
 * is no default list — a run says what it photographs.
 */
function pagesFile() {
  const pages = arg("pages");
  const preset = arg("preset");
  if (pages && preset) fail("Pass --pages <file> or --preset <name>, not both.");
  if (pages) return path.resolve(process.cwd(), pages);
  if (preset) return path.join(TOOL_DIR, "presets", `${preset}.mjs`);
  if (SELFTEST) return null;
  return fail(
    "Name what to photograph: --pages <file> (a .json or .mjs list of pages,\n" +
      "  anywhere on disk) or --preset <name> (a module under scripts/preview-export/presets/).",
  );
}

const PAGES_FILE = pagesFile();

// The run is named by its file, so its output folder says which list it shot.
const PRESET_NAME = PAGES_FILE
  ? path.basename(PAGES_FILE, path.extname(PAGES_FILE))
  : "selftest";

/**
 * A pages file as a preset. A `.json` file is read as data, so it needs no
 * module resolution and can live anywhere — a session's scratchpad included;
 * anything else is imported as a module whose default export is the preset.
 * Both land on the same shape. `title` is optional and defaults to the file's
 * base name.
 */
async function loadPreset(file) {
  if (!existsSync(file)) {
    fail(
      `No pages file at ${file}.\n` +
        `  Pass --pages <path> for a .json or .mjs list of your own,\n` +
        `  or --preset <name> for a module under scripts/preview-export/presets/.`,
    );
  }
  let preset;
  if (path.extname(file).toLowerCase() === ".json") {
    try {
      preset = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      fail(`${file} is not valid JSON: ${error.message}`);
    }
  } else {
    preset = (await import(pathToFileURL(file).href)).default;
  }
  guarded(() => {
    try {
      checkPagesShape(preset);
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
  });
  return { ...preset, title: preset.title ?? path.basename(file, path.extname(file)) };
}

/**
 * What an entry asks of the consent banner, checked before anything launches.
 *
 * Only a signed-out run meets the banner — a signed-in one stores a refusal so
 * it never mounts — and a banner-up picture is the first screen and nothing
 * else: a full-page shot would print a strip pinned to the bottom of the
 * viewport somewhere in the middle of the document.
 */
const BANNER_MODES = ["rejected", "up"];

function bannerFor(entry, signedOut, capture) {
  if (entry.banner === undefined) return signedOut ? "rejected" : null;
  if (!signedOut) {
    fail(
      `Entry "${entry.slug}" sets \`banner\`, which only a signed-out preset ` +
        `can ask for — a signed-in run stores a consent refusal and never sees ` +
        `the banner.`,
    );
  }
  if (!BANNER_MODES.includes(entry.banner)) {
    fail(
      `Entry "${entry.slug}" sets banner "${entry.banner}"; expected one of ` +
        `${BANNER_MODES.join(", ")}.`,
    );
  }
  if (entry.banner === "up" && capture !== "viewport") {
    fail(
      `Entry "${entry.slug}" asks for the banner up on a non-viewport capture. ` +
        `A banner-up shot is the first screen only.`,
    );
  }
  return entry.banner;
}

/**
 * The locale's home is `/{locale}`, not `/{locale}/` — the trailing slash is
 * one more redirect for nothing. Any other internal path is handed to the
 * proxy as it is, and a translated public slug (`/fi/shop` → `/fi/kauppa`) is
 * reached by the proxy's own redirect, so no preset keeps a second copy of the
 * pathnames map. A path, not a URL: in a before/after run one shot is taken on
 * two origins.
 */
const pagePath = (locale, route) =>
  route === "/" ? `/${locale}` : `/${locale}${route}`;

/**
 * Every shot the run will attempt, in run order — group, entry, locale,
 * viewport — with every target's text resolved for its locale. All of it is
 * checked here, before a browser starts: a malformed target, an unknown
 * locale or a missing message key is a refusal naming the entry.
 */
function planShots(preset, { signedOut, locales, viewports, only, pair }) {
  const shots = [];
  const slugs = new Set();
  for (const group of preset.groups) {
    for (const entry of group.entries) {
      if (slugs.has(entry.slug)) {
        fail(`Two entries are named "${entry.slug}"; a slug names the PNG, so it is unique.`);
      }
      slugs.add(entry.slug);
    }
  }
  guarded(() => checkListed("--only", only, [...slugs], "a slug in this pages file"));

  for (const group of preset.groups) {
    for (const entry of group.entries) {
      if (only.length > 0 && !only.includes(entry.slug)) continue;
      const capture = guarded(() => captureOf(entry));
      const banner = bannerFor(entry, signedOut, capture);
      const viewer = guarded(() => viewerOf(entry, preset));
      const focus = guarded(() => focusOf(entry, capture, banner));
      const frame = guarded(() => frameOf(entry));
      const steps = guarded(() => stepsOf(entry));
      // An entry may narrow the run's widths and locales — an admin-only page
      // beside family pages is shot at desktop alone, in English — but never
      // widen them.
      const narrowedWidths = guarded(() =>
        viewportsOf(
          entry,
          ALL_VIEWPORTS.map((v) => v.name),
        ),
      );
      const widths = narrowedWidths
        ? viewports.filter((v) => narrowedWidths.includes(v.name))
        : viewports;
      const narrowedLocales = guarded(() =>
        localesOf(entry, preset, KNOWN_LOCALES),
      );
      const entryLocales = narrowedLocales
        ? locales.filter((l) => narrowedLocales.includes(l))
        : locales;
      // Narrowing is the entry's own choice, but an entry it leaves with
      // nothing to shoot is said out loud rather than dropped without a word.
      const outside = [
        entryLocales.length === 0 &&
          `its locales (${narrowedLocales.join(", ")}) are outside the run's (${locales.join(", ")})`,
        widths.length === 0 &&
          `its viewports (${narrowedWidths.join(", ")}) are outside the run's (${viewports.map((v) => v.name).join(", ")})`,
      ].filter(Boolean);
      if (outside.length > 0) {
        console.error(`[preview-export] "${entry.slug}" is not shot: ${outside.join("; ")}.`);
        continue;
      }
      for (const locale of entryLocales) {
        const resolve = (target, what) =>
          target &&
          guarded(() =>
            resolveTarget(target, locale, readNamespace, `Entry "${entry.slug}" ${what}`),
          );
        const resolvedSteps = steps.map((step, i) => ({
          ...step,
          target: resolve(step.target, `step ${i + 1}`),
          on: resolve(step.on, `step ${i + 1}`),
          ...(step.kind === "select" && {
            option: guarded(() =>
              resolveText(step.option, locale, readNamespace, `Entry "${entry.slug}" step ${i + 1}`),
            ),
          }),
        }));
        const route =
          typeof entry.route === "function" ? entry.route(locale) : entry.route;
        for (const viewport of widths) {
          shots.push({
            group: group.label,
            slug: entry.slug,
            label: entry.label ?? entry.slug,
            capture,
            banner,
            viewer,
            focus: resolve(focus, "focus"),
            frame: resolve(frame, "capture's frame"),
            steps: resolvedSteps,
            locale,
            viewport: viewport.name,
            // The viewport the page itself is driven at. A frame capture's
            // `viewport` is the width the frame's document is photographed at,
            // and the page holding the frame is always a desktop: the one page
            // it exists for, the admin testing page, is built for a desk and
            // need not work at a phone's width.
            host: capture === "frame" ? "desktop" : viewport.name,
            device: viewport.device,
            scale: viewport.deviceScaleFactor,
            path: pagePath(locale, route),
          });
        }
      }
    }
  }
  for (const [i, shot] of shots.entries()) {
    const prefix = runOrderPrefix(i, shots.length);
    shot.file = `${prefix}-${shot.slug}--${shot.locale}--${shot.viewport}.png`;
    shot.caption = captionOf(shot, pair);
  }
  return shots;
}

// ---------------------------------------------------------------------------
// Targets on the page
// ---------------------------------------------------------------------------

/** An entry's steps, in order, each doing what it says. */
async function runSteps(page, shot) {
  for (const [i, step] of shot.steps.entries()) {
    const what = `step ${i + 1}`;
    if (step.kind === "waitFor") {
      if (step.state === "hidden") await resolveNone(page, step.target, what);
      else await resolveOne(page, step.target, what);
      continue;
    }
    if (step.kind === "click") {
      const target = await resolveOne(page, step.target, what);
      await whenHydrated(target, what);
      await target.click();
      continue;
    }
    if (step.kind === "select") {
      const target = await resolveOne(page, step.target, what);
      await whenHydrated(target, what);
      // Playwright matches the string against each option's value and its
      // label, and fires the input and change events a person's choice does.
      await target.selectOption(step.option, { timeout: 10_000 }).catch((error) => {
        throw new Error(
          `${what}: could not choose "${step.option}" in ${describeTarget(step.target)} — ` +
            String(error.message ?? error).split("\n")[0],
        );
      });
      continue;
    }
    if (step.on) {
      const target = await resolveOne(page, step.on, what);
      await whenHydrated(target, what);
      await target.focus();
    }
    await page.keyboard.press(step.key);
  }
}

/**
 * Let what the last step started finish moving before the shot.
 *
 * Waits on the document's own animations (`document.getAnimations()`) rather
 * than a fixed pause: a pause is a guess that is too short on a slow machine
 * and dead time on a fast one. CSS transitions and animations are already
 * suppressed to zero in a real run, so this mostly returns at once; what it
 * catches is motion driven from script through the Web Animations API, which
 * the suppression cannot reach. An infinite animation (a spinner) never
 * finishes and is not waited for, and the wait is capped.
 */
async function settle(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (a) =>
              a.playState !== "running" ||
              a.effect?.getComputedTiming().iterations === Infinity,
          ),
      null,
      { timeout: 5_000, polling: "raf" },
    )
    .catch(() => {});
}

/** The gap left between the pinned header's bottom edge and the focused section. */
const FOCUS_GAP = 16;

/**
 * Scroll the focus target into view as the device would show it: its top just
 * below whatever is pinned to the top of the viewport, plus a small gap.
 *
 * `scrollIntoView` because the app may scroll an inner container rather than
 * the window, and it scrolls every scroller between the element and the
 * viewport. The pinned height is measured, not assumed: every `fixed` or
 * `sticky` element stacked down from the viewport's top edge, so a header with
 * a sticky bar under it counts as both. Measured twice, because scrolling can
 * pin something that was not pinned before (a sticky sub-header reaching the
 * top). Returns where the target ended up, which the self-test asserts on.
 */
async function focusOn(page, shot) {
  const target = await resolveOne(page, shot.focus, "focus");
  return target.evaluate(async (el, gap) => {
    const pinnedBottom = () => {
      const candidates = [];
      for (const node of document.querySelectorAll("body *")) {
        if (node === el || node.contains(el) || el.contains(node)) continue;
        const style = getComputedStyle(node);
        if (style.position !== "fixed" && style.position !== "sticky") continue;
        if (style.visibility === "hidden" || style.display === "none") continue;
        const rect = node.getBoundingClientRect();
        // A backdrop or a full-screen overlay is not a header.
        if (rect.width === 0 || rect.height === 0 || rect.height > innerHeight / 2) continue;
        candidates.push(rect);
      }
      candidates.sort((a, b) => a.top - b.top);
      let bottom = 0;
      for (const rect of candidates) {
        if (rect.top <= bottom + 1 && rect.bottom > bottom) bottom = rect.bottom;
      }
      return bottom;
    };
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const previous = el.style.scrollMarginTop;
    for (let pass = 0; pass < 2; pass++) {
      el.style.scrollMarginTop = `${pinnedBottom() + gap}px`;
      el.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
      await frame();
    }
    el.style.scrollMarginTop = previous;
    return {
      top: el.getBoundingClientRect().top,
      pinnedBottom: pinnedBottom(),
      viewportHeight: innerHeight,
    };
  }, FOCUS_GAP);
}

// ---------------------------------------------------------------------------
// Taking the shots
// ---------------------------------------------------------------------------

/** A shot bounced to a gate photographed the gate, so it fails by name. */
function assertLanded(page, shot, base) {
  const bounced = shotLandingError(
    new URL(base + shot.path).pathname,
    new URL(page.url()).pathname,
  );
  if (bounced) throw new Error(`${shot.viewer?.key ?? "signed out"}: ${bounced}`);
}

/**
 * The viewport as it stood when a step or the focus failed, carried on the
 * error so the run can save it beside where the shot would have gone, as
 * `…--failed.png`: what the page showed is usually the whole diagnosis (the
 * wrong page, a sheet that never opened, a filter hiding the row), and it is
 * gone once the next shot navigates.
 */
async function withFailureShot(page, error) {
  try {
    error.failurePng = await page.screenshot();
  } catch {
    // The page itself is gone (a crashed tab, a closed context): the error
    // that got here is still the one to report.
  }
  return error;
}

/**
 * Take one shot. Returns the bare screen as `png`, unwritten: the run decides
 * where it goes and what goes over it.
 */
async function shoot(page, shot, base) {
  // Belt and braces on the language. The `/{locale}/` prefix is the authority,
  // but next-intl reads the `locale` cookie ahead of `Accept-Language`, and the
  // sign-in seeds that cookie from the admin's own profile — so one redirect
  // through a bare path mid-run could otherwise flip a shot into the wrong
  // language and label it with the right one. The sibling page-capture tool
  // pins the cookie for the same reason.
  await page
    .context()
    .addCookies([{ name: "locale", value: shot.locale, url: base }]);
  const response = await page.goto(base + shot.path, { waitUntil: "domcontentloaded" });

  let focus = null;
  let frameDocument = null;
  let png;
  try {
    // An error page is not the page the caption names. There is no opt-in: a
    // picture of a 404 or a 500 is a finding, reported as one.
    const status = response?.status() ?? 0;
    if (status >= 400) throw new Error(`${shot.path} answered HTTP ${status}`);
    // A page the viewer is not let into is bounced to a gate, and a picture of
    // the gate labelled as the page is worse than no picture.
    assertLanded(page, shot, base);
    // Network idle plus fonts: a shot taken mid-webfont-swap measures and reads
    // differently from the page the reviewer is being asked about.
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.evaluate(() => document.fonts.ready).catch(() => {});

    if (shot.banner) await answerBanner(page, shot);

    if (shot.steps.length > 0) {
      await runSteps(page, shot);
      await page.waitForLoadState("networkidle").catch(() => {});
      await settle(page);
      // A step that followed a link can be bounced to a gate just as a goto
      // can. Checked here, before focus, so a bounce is named as one rather
      // than as a focus target missing from the gate.
      assertLanded(page, shot, base);
    }
    if (shot.focus) focus = await focusOn(page, shot);

    if (shot.capture === "page") await revealLazyContent(page);
    else if (shot.capture === "frame") frameDocument = await frameDocumentOf(page, shot);
    else await imagesLoaded(page);

    // And once more against the URL the picture is actually of: a click that
    // navigates client-side, with no step waiting after it, returns before the
    // navigation (or the proxy's bounce) has happened, and every check above
    // can still have seen the page it started on.
    assertLanded(page, shot, base);
    if (frameDocument) {
      png = await shootDocument(page.context().browser(), frameDocument, shot);
    }
  } catch (error) {
    throw await withFailureShot(page, error);
  }

  png ??= await page.screenshot({ fullPage: shot.capture === "page" });
  // Measured off the image rather than off the viewport: a full-page shot is
  // as tall as the document, which is the number the sheet has to lay out
  // with, and only the PNG knows it.
  const meta = await sharp(png).metadata();
  return {
    ...shot,
    state: "ok",
    focus,
    width: Math.round(meta.width / shot.scale),
    height: Math.round(meta.height / shot.scale),
    png,
  };
}

/**
 * Meet the consent banner the way a first-time visitor does: it must appear,
 * and for a `"rejected"` shot it is dismissed by pressing its own "Reject all".
 *
 * Found by role and accessible name — the banner is a `region` named by its
 * heading — rather than by a class list, which is styling and moves. The
 * click waits for React to own the button, for the same reason the sign-in
 * waits for the form: a click before hydration lands on a button with no
 * handler, does nothing, and the wait for the banner to go would then blame the
 * banner.
 *
 * Against a deployed site the answer is the visitor's own and stays in this
 * throwaway context; a refusal loads nothing, analytics included.
 */
async function answerBanner(page, shot) {
  const { heading, rejectAll } = bannerStringsFor(shot.locale);
  const region = page.getByRole("region", { name: heading, exact: true });
  try {
    await region.waitFor({ state: "visible", timeout: 15_000 });
  } catch {
    throw new Error(
      `no cookie banner ("${heading}") appeared — a first visit should always see one`,
    );
  }
  if (shot.banner === "up") return;

  const button = region.getByRole("button", { name: rejectAll, exact: true });
  await button.waitFor({ state: "visible", timeout: 10_000 });
  await whenHydrated(button, "the cookie banner's reject button");
  await button.click();
  try {
    await region.waitFor({ state: "hidden", timeout: 10_000 });
  } catch {
    throw new Error(`the cookie banner stayed up after "${rejectAll}"`);
  }
}

/**
 * Wait, capped, for the images the shot will actually contain to finish.
 *
 * Only images that are rendered and fall inside the area being shot — the
 * viewport as it is now scrolled, or the whole document: a lazy image nobody
 * has scrolled near has not started loading and never reports complete, and
 * one hidden by a breakpoint never loads at all — waiting on every image in
 * the document would sit out the whole cap on every shot. Measured in viewport
 * coordinates, so it holds after a focus has scrolled the window or an inner
 * container.
 */
async function imagesLoaded(page, wholePage = false) {
  await page
    .waitForFunction(
      (whole) =>
        Array.from(document.images).every((img) => {
          const rect = img.getBoundingClientRect();
          // Horizontally the shot is always the viewport's width, so an image
          // off to the side in an overflowing row is outside it and, being
          // lazy, never loads.
          const shown =
            rect.width > 0 &&
            rect.height > 0 &&
            rect.right > 0 &&
            rect.left < window.innerWidth &&
            (whole || (rect.bottom > 0 && rect.top < window.innerHeight));
          return !shown || img.complete;
        }),
      wholePage,
      { timeout: 15_000 },
    )
    .catch(() => {});
}

/**
 * Scroll the whole document once before a full-page shot, so what is below the
 * fold is painted rather than a row of empty frames.
 *
 * Images below the fold load lazily, on approach to the viewport; a full-page
 * capture draws the document in one pass and never approaches anything, so on
 * a long page — the shop is about twenty phone screens of cards — most of the
 * pictures would be blank. Walking the page at most a screen at a time
 * triggers each one the way a reader scrolling would, and the shot then waits
 * for the network and the images to settle before returning to the top.
 */
async function revealLazyContent(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForLoadState("networkidle").catch(() => {});
  await imagesLoaded(page, true);
}

/**
 * The document of the frame a `{ "frame": target }` capture names, as HTML,
 * with the URL it resolves its relative addresses against.
 *
 * The target must name exactly one visible element, like every target, and
 * that element must be a frame: anything else fails the shot by name rather
 * than photographing whatever document the page itself is. The HTML is the
 * frame's DOM as it stands, read once it has loaded, so a `srcdoc` frame and
 * one with a `src` are taken the same way.
 */
async function frameDocumentOf(page, shot) {
  const element = await resolveOne(page, shot.frame, "capture's frame");
  const frame = await (await element.elementHandle()).contentFrame();
  if (!frame) {
    const tag = await element.evaluate((el) => el.tagName.toLowerCase());
    throw new Error(
      `capture's frame: ${describeTarget(shot.frame)} is a <${tag}>, not a frame`,
    );
  }
  await frame.waitForLoadState("load");
  const url = new URL(await frame.evaluate(() => document.baseURI));
  url.hash = "";
  return { html: await frame.content(), url: url.href };
}

/**
 * Photograph a frame's document by itself: loaded in a fresh context of the
 * same browser at the capture's own viewport, waited on for its fonts and
 * images, and shot whole.
 *
 * Inside its frame the document is clipped to the frame's box and scrolls
 * within it, and the page around it is in the picture; on its own page it is
 * laid out at the width a reader's device gives it — the mail's own breakpoint
 * included — and is as tall as it is. It is served at the URL it resolved
 * against in the frame (fulfilled here, never fetched), so a relative address
 * in it resolves as it did there. The context is a stranger's: no session, no
 * storage, as a mail client fetching a mail's pictures is.
 */
async function shootDocument(browser, { html, url }, shot) {
  const context = await browser.newContext(contextOptions(viewportNamed(shot.viewport)));
  try {
    const page = await context.newPage();
    await page.route(
      (u) => u.href === url,
      (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
      { times: 1 },
    );
    await page.goto(url, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready).catch(() => {});
    await revealLazyContent(page);
    return await page.screenshot({ fullPage: true });
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------
// The caption strip
// ---------------------------------------------------------------------------

/**
 * The strip's measures in CSS pixels, multiplied by the capture's device scale
 * factor so it reads the same on a phone capture as on a desktop one: the
 * padding round the text, the gap between its rows, a row's least height (one
 * line of the caption), and the two text sizes.
 */
const STRIP = { pad: 8, gap: 2, line: 22, title: 16, detail: 13 };
const STRIP_FONT = "Segoe UI,Helvetica Neue,Arial,sans-serif";

/** Pango markup for one run of strip text; a size is in CSS pixels. */
const span = (text, { color = COLORS.foreground, size = STRIP.title, weight = 400 } = {}) =>
  `<span foreground="${color}" size="${size * 1024}" weight="${weight}">${esc(text)}</span>`;

/** The caption itself, as the strip's first line. */
const captionLine = (caption) => span(caption, { weight: 700 });

/**
 * Why a shot failed, for its picture's strip: the error's first sentence,
 * which names the step or the focus and what went wrong, capped so a long
 * refusal does not bury the screen under its own explanation.
 */
function failureLine(message) {
  const sentence = String(message).split("\n")[0].split(/\.\s+(?=[A-Z])/)[0];
  const reason = sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence;
  return span(`Failed — ${reason}`, { color: COLORS.destructive, size: STRIP.detail });
}

/**
 * Render a caption strip `width` device pixels wide, as a PNG and its height.
 *
 * `rows` are drawn top to bottom, each a list of cells `{ x, width, markup }`;
 * a cell with `rule` gets a divider down its left edge. **Text wraps, by word
 * and inside a word too long for the line, and is never ellipsized**: the end
 * of a caption — the locale and the device — is the part a reader needs, so the
 * strip grows a line rather than lose it. Pango lays the text out (through
 * sharp), so the wrap is measured, not guessed from a character count.
 *
 * sharp crops rendered text to its ink, so a one-line row is held to one
 * caption line's height and its text centred in it: otherwise the strip would
 * be a pixel taller under a caption with a descender than under one without.
 */
async function captionStrip(width, scale, rows) {
  const pad = Math.round(STRIP.pad * scale);
  const gap = Math.round(STRIP.gap * scale);
  const line = Math.round(STRIP.line * scale);
  const layers = [];
  let y = pad;
  for (const [i, row] of rows.entries()) {
    if (i > 0) y += gap;
    const texts = [];
    for (const cell of row) {
      texts.push(
        await sharp({
          text: {
            text: cell.markup,
            font: `${STRIP_FONT} ${STRIP.title}`,
            width: cell.width - 2 * pad,
            // A Pango point is a CSS pixel at 72 dpi, so this scales the text.
            dpi: 72 * scale,
            rgba: true,
            wrap: "word-char",
          },
        })
          .png()
          .toBuffer({ resolveWithObject: true }),
      );
    }
    const rowHeight = Math.max(line, ...texts.map((t) => t.info.height));
    for (const [j, { data, info }] of texts.entries()) {
      layers.push({
        input: data,
        left: row[j].x + pad,
        top: y + Math.floor((rowHeight - info.height) / 2),
      });
    }
    for (const cell of row.filter((c) => c.rule)) {
      layers.push({
        input: {
          create: {
            width: Math.max(1, Math.round(scale)),
            height: rowHeight,
            channels: 3,
            background: COLORS.muted,
          },
        },
        left: cell.x,
        top: y,
      });
    }
    y += rowHeight;
  }
  const height = y + pad;
  const png = await sharp({
    create: { width, height, channels: 3, background: COLORS.strip },
  })
    .composite(layers)
    .png()
    .toBuffer();
  return { png, height };
}

/**
 * Write a capture under a strip of full-width `lines`. The screen's pixels are
 * untouched: the same size, directly below the strip. Returns the strip's
 * height in device pixels.
 */
async function writeCaptioned(png, scale, lines, dest) {
  const { width, height } = await sharp(png).metadata();
  const strip = await captionStrip(
    width,
    scale,
    lines.map((markup) => [{ x: 0, width, markup }]),
  );
  await sharp({
    create: { width, height: strip.height + height, channels: 3, background: COLORS.strip },
  })
    .composite([
      { input: strip.png, left: 0, top: 0 },
      { input: png, left: 0, top: strip.height },
    ])
    .png()
    .toFile(dest);
  return strip.height;
}

// ---------------------------------------------------------------------------
// Before and after
// ---------------------------------------------------------------------------

/**
 * Join a before and an after capture side by side under one strip: the
 * caption across the top, then "Before" and "After" over their halves, each
 * with its server. At the captures' own resolution: the width is the two
 * widths with a black bar between them, the height the strip plus the taller
 * of the two. The bar is the owner's ask: two screens of the same dark app
 * meet edge to edge without a seam, so without it nobody can see where the
 * before ends and the after starts.
 */
async function joinPair(beforeFile, afterFile, dest, scale, caption, origins) {
  const [a, b] = await Promise.all([
    sharp(beforeFile).metadata(),
    sharp(afterFile).metadata(),
  ]);
  const gutter = pairGutter(scale);
  const width = a.width + gutter + b.width;
  const label = (title, origin) =>
    `${span(title, { weight: 700 })}  ${span(origin, { color: COLORS.muted, size: STRIP.detail })}`;
  const strip = await captionStrip(width, scale, [
    [{ x: 0, width, markup: captionLine(caption) }],
    [
      { x: 0, width: a.width, markup: label("Before", origins[0]) },
      { x: a.width + gutter, width: b.width, markup: label("After", origins[1]), rule: true },
    ],
  ]);
  const screens = Math.max(a.height, b.height);
  const height = strip.height + screens;
  await sharp({
    create: { width, height, channels: 3, background: COLORS.strip },
  })
    .composite([
      { input: strip.png, left: 0, top: 0 },
      { input: beforeFile, left: 0, top: strip.height },
      {
        input: { create: { width: gutter, height: screens, channels: 3, background: "#000000" } },
        left: a.width,
        top: strip.height,
      },
      { input: afterFile, left: a.width + gutter, top: strip.height },
    ])
    .png()
    .toFile(dest);
  return { width, height, gutter, parts: [a, b], strip: strip.height };
}

/** The black bar between a before and an after, 12 CSS px at the capture's scale. */
function pairGutter(scale) {
  return Math.round(12 * scale);
}

// ---------------------------------------------------------------------------
// The composites — the Slack sheet, on request
// ---------------------------------------------------------------------------

/**
 * One image per group, built only with `--composite`.
 *
 * The owner's words, after a PDF version: *"it's more like I want a digitally
 * rendered static preview of web pages in a single output format that someone
 * can easily view in Slack."* So a group is composed into one tall JPEG — for
 * each of its entries, the phone captures side by side, the desktop captures
 * beneath them two-up — on the app's own background colour, so the picture
 * reads as the product rather than as a scan of it. It is the format for
 * posting a review to Slack, and not the one for looking at a screen: a sheet
 * tiles captures, and the owner reads one screen per image.
 *
 * **Ten files, each under ten megabytes.** That is not a rule of thumb: the
 * workspace is on Slack's free plan, which takes ten files per message, so a run
 * that produces eleven composites is a review that has to be posted twice and
 * read out of order. It is enforced below rather than advised, because the
 * moment it is only advice is the moment a preset quietly grows a group.
 */
const MOBILE_DISPLAY_WIDTH = 500;
const COMPOSITE_PAD = 16;
const COMPOSITE_GUTTER = 12;
const PER_ROW = { mobile: 4, desktop: 2 };
const ENTRY_LABEL_HEIGHT = 40;
const HEADING_HEIGHT = 64;
const LABEL_HEIGHT = 26;

/** Four phones across settles the width; two desktops then fill the same span. */
const CONTENT_WIDTH =
  PER_ROW.mobile * MOBILE_DISPLAY_WIDTH +
  (PER_ROW.mobile - 1) * COMPOSITE_GUTTER;
const COMPOSITE_WIDTH = CONTENT_WIDTH + 2 * COMPOSITE_PAD;
const COMPOSITE_WIDTHS = {
  mobile: MOBILE_DISPLAY_WIDTH,
  desktop: Math.floor(
    (CONTENT_WIDTH - (PER_ROW.desktop - 1) * COMPOSITE_GUTTER) / PER_ROW.desktop,
  ),
};

const SLACK_FILES_PER_MESSAGE = 10;
const MAX_COMPOSITE_BYTES = 10e6;
/** Tried in order until one lands under the cap; the last is the last chance. */
const QUALITY_LADDER = [85, 75, 65];
/** JPEG cannot address a dimension past this, whatever the file size says. */
const JPEG_MAX_DIMENSION = 65_535;

/**
 * The app's own colours, read from the UI package's token sheet rather than
 * copied here — a composite on a white ground looks like a document about the
 * product, and one on `--color-background` looks like the product. Falls back
 * to the current values if the sheet ever moves, because a screenshot run is
 * not a thing that should fail over a colour.
 */
function themeColors() {
  // The caption strip is the lifted surface, so it reads as apart from a
  // screen whose own background is the page's.
  const fallback = {
    background: "#121212",
    foreground: "#EDEDED",
    muted: "#A6A6A6",
    strip: "#262626",
    destructive: "#FF5C5C",
  };
  try {
    const css = readFileSync(
      path.join(REPO_ROOT, "packages", "sog-ui", "src", "tokens", "theme.css"),
      "utf8",
    );
    const read = (name, or) =>
      // eslint-disable-next-line security/detect-non-literal-regexp -- `name` is a literal passed by the calls just below, never operator input; the pattern is fixed apart from that token.
      new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{3,8})`).exec(css)?.[1] ?? or;
    return {
      background: read("background", fallback.background),
      foreground: read("foreground", fallback.foreground),
      muted: read("muted-foreground", fallback.muted),
      strip: read("lifted", fallback.strip),
      destructive: read("destructive", fallback.destructive),
    };
  } catch {
    return fallback;
  }
}

const COLORS = themeColors();

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

/**
 * Phones first, desktops beneath — whatever order the viewport list happens to
 * be in. The phone width is where a translated line wraps into three and where
 * a card runs off the fold, so it is what the reader should meet at the top of
 * the picture; the desktop view is the check that it also holds up wide.
 */
function rowOrder(viewports) {
  const names = viewports.map((v) => v.name);
  const preferred = ["mobile", "desktop"].filter((n) => names.includes(n));
  return [...preferred, ...names.filter((n) => !preferred.includes(n))];
}

/**
 * Lay out one group: where every picture goes, what every label says, and how
 * tall the result is.
 *
 * Pure arithmetic over sizes already known from the PNGs, so the canvas can be
 * created at its final size before a single pixel is resized — and so a group
 * that would exceed what a JPEG can address is caught by measuring rather than
 * after twenty seconds of encoding.
 */
function planComposite(shots, title, { locales, viewports }) {
  const placements = [];
  const captions = [];
  let y = COMPOSITE_PAD + HEADING_HEIGHT;

  for (const slug of [...new Set(shots.map((s) => s.slug))]) {
    const entry = shots.filter((s) => s.slug === slug);
    captions.push({ text: entry[0].label, top: y + 22, kind: "entry" });
    y += ENTRY_LABEL_HEIGHT;

    for (const viewport of rowOrder(viewports)) {
      const row = locales.flatMap((locale) =>
        // exact-locale: screenshots are filed per UI locale
        entry.filter((s) => s.locale === locale && s.viewport === viewport),
      ).filter((s) => s.state === "ok");
      if (row.length === 0) continue;

      const width = COMPOSITE_WIDTHS[viewport];
      for (let i = 0; i < row.length; i += PER_ROW[viewport]) {
        const chunk = row.slice(i, i + PER_ROW[viewport]);
        let x = COMPOSITE_PAD;
        let tallest = 0;
        for (const shot of chunk) {
          // Top-aligned, and each strip keeps its own aspect: a page twice as
          // long as its neighbour should look twice as long.
          const height = Math.round((shot.height * width) / shot.width);
          captions.push({
            text: `${shot.locale} · ${shot.device}`,
            left: x,
            top: y + 17,
            kind: "shot",
          });
          placements.push({ shot, left: x, top: y + LABEL_HEIGHT, width, height });
          tallest = Math.max(tallest, height);
          x += width + COMPOSITE_GUTTER;
        }
        y += LABEL_HEIGHT + tallest + COMPOSITE_GUTTER;
      }
    }
  }

  return {
    title,
    placements,
    captions,
    height: y + COMPOSITE_PAD - COMPOSITE_GUTTER,
  };
}

/** The heading and every label, as one SVG laid over the whole canvas. */
function labelLayer(plan, subtitle) {
  const text = plan.captions
    .map(
      (c) =>
        `<text x="${c.left ?? COMPOSITE_PAD}" y="${c.top}" class="${
          c.kind === "entry" ? "e" : "l"
        }">${esc(c.text)}</text>`,
    )
    .join("");
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${COMPOSITE_WIDTH}" height="${plan.height}">
      <style>
        .h { fill: ${COLORS.foreground}; font: 600 32px sans-serif; }
        .s { fill: ${COLORS.muted}; font: 400 20px sans-serif; }
        .e { fill: ${COLORS.foreground}; font: 600 22px sans-serif; }
        .l { fill: ${COLORS.muted}; font: 400 17px sans-serif; }
      </style>
      <text x="${COMPOSITE_PAD}" y="${COMPOSITE_PAD + 30}" class="h">${esc(
        plan.title,
      )}</text>
      <text x="${COMPOSITE_PAD}" y="${COMPOSITE_PAD + 56}" class="s">${esc(
        subtitle,
      )}</text>
      ${text}
    </svg>`,
  );
}

/**
 * Encode one planned composite, dropping quality a step at a time until it fits
 * what Slack will take.
 *
 * Failing is the right end of the ladder. A composite over the cap is a file the
 * workspace refuses, so writing it anyway would hand the owner a folder that
 * looks complete and cannot be posted — the failure has to happen here, naming
 * the group, while there is still something to do about it.
 */
async function renderComposite(plan, subtitle, dir, file) {
  if (plan.height > JPEG_MAX_DIMENSION) {
    fail(
      `"${plan.title}" composes to ${plan.height}px tall, past what a JPEG can ` +
        `address (${JPEG_MAX_DIMENSION}px).\n` +
        `  Split the group in the preset, or run fewer locales.`,
    );
  }

  const layers = [];
  // The bare screens: the sheet labels each picture itself, so a caption strip
  // would say it twice.
  for (const p of plan.placements) {
    layers.push({
      input: await sharp(path.join(dir, p.shot.raw))
        .resize({ width: p.width })
        .toBuffer(),
      left: p.left,
      top: p.top,
    });
  }
  layers.push({ input: labelLayer(plan, subtitle), left: 0, top: 0 });

  const canvas = sharp({
    create: {
      width: COMPOSITE_WIDTH,
      height: plan.height,
      channels: 3,
      background: COLORS.background,
    },
  }).composite(layers);

  const target = path.join(dir, file);
  let size = 0;
  for (const quality of QUALITY_LADDER) {
    await canvas.clone().jpeg({ quality, mozjpeg: true }).toFile(target);
    size = statSync(target).size;
    if (size <= MAX_COMPOSITE_BYTES) {
      return { file, width: COMPOSITE_WIDTH, height: plan.height, size, quality };
    }
  }

  fail(
    `"${plan.title}" is ${(size / 1e6).toFixed(1)} MB even at quality ` +
      `${QUALITY_LADDER.at(-1)}, past the ${MAX_COMPOSITE_BYTES / 1e6} MB a ` +
      `Slack upload takes.\n` +
      `  Split the group in the preset, or run fewer locales.`,
  );
}

/**
 * A group label as a file name. Accents are folded rather than dropped —
 * without the decomposition step "Pokémon GO" becomes `pok-mon-go`, which is
 * the kind of thing nobody notices until it is in a file list in front of the
 * team.
 */
const slugify = (s) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The groups a run's shots fall into, in preset order. */
const groupsOf = (shots) => [...new Set(shots.map((s) => s.group))];

/**
 * Every group, composed, in preset order. Returns what was written.
 *
 * **Grouping is the preset's decision, not this function's.** An entry names
 * the group it belongs to, and one group is one composite — which is how the
 * topic review ends up as eight files (one per topic, its About views and its
 * guides stacked inside) rather than nineteen.
 */
async function buildComposites(shots, dir, layout) {
  const written = [];
  for (const [index, group] of groupsOf(shots).entries()) {
    const mine = shots.filter((s) => s.group === group);
    const failedHere = mine.filter((s) => s.state !== "ok");
    const subtitle =
      failedHere.length > 0
        ? `${layout.locales.join("  ·  ")}    (${failedHere.length} of ${
            mine.length
          } captures failed)`
        : layout.locales.join("  ·  ");
    const file = `${String(index + 1).padStart(2, "0")}-${slugify(group)}.jpg`;
    written.push(
      await renderComposite(planComposite(mine, group, layout), subtitle, dir, file),
    );
  }
  return written;
}

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------

/**
 * `index.json` — every capture written, in run order, with its caption — and
 * `index.html`, the same column for reading the run back. Deliberately not a
 * design: the captures are the artefact and this is the window they are
 * looked at through.
 */
function writeIndex(dir, captures, composites, meta) {
  writeFileSync(
    path.join(dir, "index.json"),
    `${JSON.stringify(captures.map(({ file, caption }) => ({ file, caption })), null, 2)}\n`,
    "utf8",
  );
  const sheets = composites
    .map(
      (c) =>
        `<figure><figcaption>${esc(c.file)} · ${c.width}×${c.height} · ${(
          c.size / 1e6
        ).toFixed(1)} MB</figcaption><img src="${esc(c.file)}" alt="${esc(
          c.file,
        )}"></figure>`,
    )
    .join("\n");
  const rows = captures
    .map(
      (c) =>
        `<figure><figcaption>${esc(c.caption)} <span>${esc(c.file)}</span></figcaption>` +
        `<img src="${esc(c.file)}" alt="${esc(c.caption)}"></figure>`,
    )
    .join("\n");
  const html = `<!doctype html><html><head><meta charset="utf-8">
    <title>${esc(meta.title)}</title>
    <style>
      body { margin: 0; padding: 24px; background: ${COLORS.background};
             color: ${COLORS.foreground};
             font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
      h1 { font-size: 20px; margin: 0 0 4px; }
      h2 { font-size: 16px; margin: 32px 0 12px; }
      p.meta { color: ${COLORS.muted}; margin: 0 0 24px; }
      figure { margin: 0 0 32px; }
      figcaption { margin: 0 0 6px; }
      figcaption span { color: ${COLORS.muted}; font-size: 12px; margin-left: 8px; }
      img { display: block; max-width: 100%; height: auto; }
    </style></head>
    <body>
      <h1>${esc(meta.title)}</h1>
      <p class="meta">${esc(meta.date)} · ${esc(meta.base)} · ${esc(
        meta.branch,
      )} (${esc(meta.sha)}) · preset ${esc(meta.preset)} · ${esc(
        meta.locales.join(", "),
      )} · ${esc(String(meta.ok))} captured, ${esc(String(meta.failed))} failed</p>
      ${sheets ? `<h2>Composites</h2>${sheets}<h2>Captures</h2>` : ""}
      ${rows}
    </body></html>`;
  writeFileSync(path.join(dir, "index.html"), html, "utf8");
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

const contextOptions = (viewport, extra = {}) => ({
  viewport: { width: viewport.width, height: viewport.height },
  deviceScaleFactor: viewport.deviceScaleFactor,
  isMobile: viewport.isMobile ?? false,
  hasTouch: viewport.hasTouch ?? false,
  ...extra,
});

/**
 * Prepare a context so what it photographs is the product and nothing else.
 *
 * - **The consent banner, in a signed-in run.** It is a fixed overlay pinned
 *   to the bottom of the viewport, and at a phone width it covers most of the
 *   page. Answering it by clicking would be a click per context and a race
 *   against hydration on every one; a stored answer means the banner never
 *   mounts. It stores a *refusal*, which is both the smaller consent to fake
 *   and the one that loads no third-party script into the shot. A signed-out
 *   run stores nothing: the banner is part of what it photographs, and it is
 *   answered through its own buttons.
 * - **The dev overlay, animations and carets** — the same suppression, and the
 *   same reasons, as `scripts/page-capture/capture.mjs`: the Next badge lands in
 *   the corner of a shot, and anything that moves is a difference between two
 *   otherwise identical runs.
 */
const CHROME_SUPPRESSION = `
  nextjs-portal { display: none !important; }
  *, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }
  * { caret-color: transparent !important; }
`;

async function prepareContext(context, base, { storeRefusal }) {
  if (storeRefusal) await storeConsentRefusal(context, base);
  await context.addInitScript(
    ([css]) => {
      const apply = () => {
        const style = document.createElement("style");
        style.textContent = css;
        document.head?.appendChild(style);
      };
      if (document.head) apply();
      else document.addEventListener("DOMContentLoaded", apply, { once: true });
    },
    [CHROME_SUPPRESSION],
  );
}

/**
 * A signed-out shot is a first visit: a context of its own, with no cookie but
 * the locale pin `shoot` adds, speaking the shot's language as the visitor's
 * browser would. Closed after the one shot, and checked first for a Supabase
 * session cookie — a signed-out picture that was in fact signed in would be
 * the one mistake this mode exists to rule out, so it fails the shot by name.
 */
async function shootSignedOut(browser, shot, base) {
  const context = await browser.newContext(
    contextOptions(viewportNamed(shot.host), { locale: shot.locale }),
  );
  try {
    await prepareContext(context, base, { storeRefusal: false });
    const result = await shoot(await context.newPage(), shot, base);
    const session = (await context.cookies()).find((c) =>
      SESSION_COOKIE.test(c.name),
    );
    if (session) {
      // Thrown before the picture is written, so the one this check exists to
      // rule out is never left in the folder looking like a signed-out one.
      throw new Error(
        `a session cookie (${session.name}) was present — this shot was not signed out`,
      );
    }
    return result;
  } finally {
    await context.close();
  }
}

/**
 * Run one preset against one server, or against two for a before/after.
 *
 * Everything that can refuse happens before the browser starts: the plan
 * (every entry's shape, every target's text), each server's guard, each
 * server's stack and each viewer's credentials. The output folder is created
 * only once every viewer has signed in, so a refused run leaves no empty
 * folder behind.
 */
async function run({ preset, presetName, origins, locales, viewports, only, composite, out }) {
  const signedOut = preset.signedOut === true;
  const pair = origins.length === 2;
  // Every server answers to exactly the same guard — in a before/after run,
  // both of them.
  const labels = pair ? ["Before", "After"] : [null];
  const sides = origins.map((raw, i) => ({
    origin: guarded(() => {
      try {
        return resolveBase(raw, signedOut);
      } catch (error) {
        throw labels[i]
          ? new Error(`--before-after's ${labels[i].toLowerCase()} server: ${error.message}`)
          : error;
      }
    }),
    label: labels[i],
    stack: null,
    viewers: new Map(),
    pages: new Map(),
    contexts: [],
  }));

  const planned = planShots(preset, { signedOut, locales, viewports, only, pair });
  if (planned.length === 0) {
    fail("Nothing to shoot: no entry plans a shot in this run's locales and widths.");
  }
  if (composite && groupsOf(planned).length > SLACK_FILES_PER_MESSAGE) {
    fail(
      `This preset declares ${groupsOf(planned).length} groups, and a Slack ` +
        `message takes ${SLACK_FILES_PER_MESSAGE} files.\n` +
        `  Merge groups in the preset so one message carries the whole review.`,
    );
  }

  // A signed-in run with no credentials for one of its viewers cannot see that
  // viewer's pages, and finding that out after a launch is noise in front of
  // the one line that matters. Which credentials those are is each server's
  // answer, so it is asked first, per server: the two servers of a before/after
  // can run against different databases. Detecting staging loads `.env.local`,
  // which holds staging's ref and accounts; a local stack never does. A
  // signed-out run asks nothing and never loads the file.
  for (const side of sides) {
    if (signedOut) continue;
    side.stack = await detectStack(side.origin, arg("stack")).catch((e) => fail(e.message));
    for (const { viewer } of planned) {
      if (side.viewers.has(viewer.key)) continue;
      side.viewers.set(viewer.key, {
        viewer,
        credentials: guarded(() =>
          credentialsFor(viewer.role, side.stack, new URL(side.origin).hostname, process.env),
        ),
      });
    }
  }

  const signedAs = (side) =>
    signedOut
      ? "signed out"
      : `signed in on ${side.stack === "local" ? "a local stack" : "staging"} as ` +
        [...side.viewers.keys()].join(", ");
  const where = sides
    .map((s) => `${s.label ? `${s.label} ` : ""}${s.origin} · ${signedAs(s)}`)
    .join("  |  ");
  console.error(
    `[preview-export] ${preset.title} · ${where} · ` +
      `${locales.join(",")} · ${planned.length} ${pair ? "pairs" : "shots"} → ${out}`,
  );

  const browser = await chromium.launch();

  // Signed in: per server and viewer, one sign-in, then one context per
  // viewport carrying it. Signing in per viewport or per shot would be several
  // sessions for no reason, and the login form is not what this tool is
  // exercising. Every viewer signs in before the first shot, so a refused one
  // stops the run before it has spent minutes on the others.
  // The widths a page is driven at are the run's, plus the desktop that holds
  // a frame capture's frame when the run itself has none.
  const pageKey = (viewerKey, viewport) => `${viewerKey}|${viewport}`;
  const hosts = ALL_VIEWPORTS.filter(
    (v) => viewports.includes(v) || planned.some((shot) => shot.host === v.name),
  );
  for (const side of sides) {
    for (const { viewer, credentials } of side.viewers.values()) {
      const first = await browser.newContext(contextOptions(hosts[0]));
      await prepareContext(first, side.origin, { storeRefusal: true });
      await signIn(first, side.origin, viewer, credentials).catch((e) => fail(e.message));
      const storageState = await first.storageState();

      side.contexts.push(first);
      side.pages.set(pageKey(viewer.key, hosts[0].name), await first.newPage());
      for (const viewport of hosts.slice(1)) {
        const context = await browser.newContext(
          contextOptions(viewport, { storageState }),
        );
        await prepareContext(context, side.origin, { storeRefusal: true });
        side.contexts.push(context);
        side.pages.set(pageKey(viewer.key, viewport.name), await context.newPage());
      }
    }
  }

  // Only now, with every viewer signed in: a run refused before this point,
  // a failed sign-in included, leaves no empty dated folder behind.
  mkdirSync(path.join(out, "raw"), { recursive: true });

  const shootOn = (side, shot) =>
    signedOut
      ? shootSignedOut(browser, shot, side.origin)
      : shoot(side.pages.get(pageKey(shot.viewer.key, shot.host)), shot, side.origin);

  // Every capture is written twice: bare under `raw/`, which a composite is
  // built from, and under its caption strip as the picture delivered.
  const results = [];
  for (const shot of planned) {
    const dest = path.join(out, shot.file);
    try {
      let result;
      if (!pair) {
        const { png, ...taken } = await shootOn(sides[0], shot);
        const raw = path.posix.join("raw", shot.file);
        writeFileSync(path.join(out, raw), png);
        const strip = await writeCaptioned(png, shot.scale, [captionLine(shot.caption)], dest);
        result = { ...taken, raw, strip };
      } else {
        // Both halves, then the join. A half that fails fails the pair, by
        // which side it was.
        const halves = [];
        for (const side of sides) {
          const part = path.join(out, "raw", shot.file.replace(/\.png$/, `--${side.label.toLowerCase()}.png`));
          try {
            const { png, ...taken } = await shootOn(side, shot);
            writeFileSync(part, png);
            halves.push({ part, shot: taken });
          } catch (error) {
            throw new Error(`${side.label} (${side.origin}): ${String(error.message ?? error)}`, { cause: error });
          }
        }
        const joined = await joinPair(
          halves[0].part,
          halves[1].part,
          dest,
          shot.scale,
          shot.caption,
          sides.map((s) => s.origin),
        );
        result = {
          ...shot,
          state: "ok",
          focus: halves[1].shot.focus,
          width: Math.round(joined.width / shot.scale),
          height: Math.round(joined.height / shot.scale),
          joined,
          parts: halves.map((h) => h.part),
        };
      }
      results.push(result);
      console.error(`  ✓ ${shot.file}`);
    } catch (error) {
      // Per shot, so one bad page costs one picture rather than the whole run.
      const message = String(error.message ?? error);
      results.push({
        ...shot,
        state: "failed",
        error: message.split("\n")[0].slice(0, 300),
      });
      console.error(`  ✗ ${shot.file} — ${message.split("\n")[0]}`);
      const failurePng = error.failurePng ?? error.cause?.failurePng;
      if (failurePng) {
        const failed = dest.replace(/\.png$/, "--failed.png");
        // The page as it stood is the page's own viewport, which for a frame
        // capture is the desktop holding the frame, so its strip is sized to it.
        await writeCaptioned(
          failurePng,
          viewportNamed(shot.host).deviceScaleFactor,
          [captionLine(shot.caption), failureLine(message)],
          failed,
        );
        console.error(`    the page as it stood: ${failed}`);
      }
    }
  }

  for (const side of sides) {
    for (const context of side.contexts) await context.close();
  }
  await browser.close();

  const ok = results.filter((r) => r.state === "ok");
  const failed = results.filter((r) => r.state === "failed");
  const composites = composite
    ? await buildComposites(results, out, { locales, viewports })
    : [];

  const { branch, sha } = gitMeta();
  writeIndex(out, ok, composites, {
    title: preset.title,
    preset: presetName,
    date: DATE,
    base: where,
    branch,
    sha,
    locales,
    ok: ok.length,
    failed: failed.length,
  });

  console.log(`\n${out}`);
  for (const c of ok) console.log(`  ${c.file}  —  ${c.caption}`);
  for (const f of failed) console.log(`  ✗ ${f.file}  —  ${f.error}`);
  console.log(`  index.json, index.html — the captures in order, with their captions`);
  if (composite) {
    for (const c of composites) {
      console.log(
        `  ${c.file.padEnd(34)} ${String(c.width).padStart(5)}×${String(
          c.height,
        ).padEnd(6)} q${c.quality}  ${(c.size / 1e6).toFixed(2)} MB`,
      );
    }
  }
  console.log(
    `\n${ok.length} captured · ${failed.length} failed` +
      (composite
        ? ` · ${composites.length} composite${composites.length === 1 ? "" : "s"}, ` +
          `${(composites.reduce((n, c) => n + c.size, 0) / 1e6).toFixed(1)} MB total`
        : ""),
  );
  return { results, composites, out };
}

// ---------------------------------------------------------------------------
// Self-test: the real planning and shooting path, against stand-in pages
// ---------------------------------------------------------------------------

/**
 * A stand-in for the app, served from 127.0.0.1: a sticky header, a section
 * far down the page whose heading comes from the real message catalogue, a
 * button that opens a sheet sliding in from below, a form, and the consent
 * banner a signed-out run must answer. `variant` is the only difference
 * between the before and the after server.
 */
function standInPage(locale, variant) {
  const { heading, rejectAll } = bannerStringsFor(locale);
  const sessions = readNamespace(locale, "familyProduct")?.feedHeading ?? "Sessions";
  const accent = variant === "after" ? "#1f7a4d" : "#2b4c9a";
  const filler = (n) =>
    Array.from({ length: n }, (_, i) => `<p>Paragraph ${i + 1} of the stand-in page.</p>`).join("");
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: ${COLORS.background}; color: ${COLORS.foreground}; }
  header { position: sticky; top: 0; z-index: 10; height: 64px; display: flex; align-items: center; padding: 0 16px; background: ${accent}; }
  main { padding: 16px; }
  #target { border-top: 4px solid #f5c518; padding-top: 8px; }
  #sheet { position: fixed; z-index: 20; inset: 0; margin: auto; width: 280px; height: 200px; background: #ff00aa; color: #000; translate: 0 120vh; }
  #sheet.open { translate: none; }
  #consent { position: fixed; left: 0; right: 0; bottom: 0; padding: 16px; background: #333; }
</style></head><body>
<header><strong>Stand-in · ${variant}</strong></header>
<main>
  <h1>${locale} placeholder page</h1>
  <button type="button" id="open">Open sheet</button>
  <form id="form"><input name="q" value="x"> <button>Go</button></form>
  <p id="sent" hidden>Form sent</p>
  ${filler(40)}
  <section id="target"><h2>${esc(sessions)}</h2>${filler(4)}</section>
  ${filler(40)}
</main>
<div id="sheet" inert><h2 style="margin:12px">Sheet title</h2></div>
<section id="consent" aria-labelledby="consent-heading">
  <h2 id="consent-heading">${esc(heading)}</h2>
  <button type="button" id="reject">${esc(rejectAll)}</button>
</section>
<script>
  document.getElementById("reject").onclick = () => document.getElementById("consent").remove();
  // Like the app's sheets: mounted while closed, inert and off-screen, so its
  // title is in the page all along, and opened a beat after the click, as a
  // state update is. A wait for the title that counted inert content would
  // pass at once and photograph the sheet still closed.
  document.getElementById("open").onclick = () => setTimeout(() => {
    const sheet = document.getElementById("sheet");
    sheet.inert = false;
    sheet.classList.add("open");
    // Script-driven motion, which the CSS suppression cannot reach: what the
    // settle after the last step has to wait out.
    sheet.animate([{ transform: "translateY(120vh)" }, { transform: "none" }], { duration: 700, easing: "ease-out" });
  }, 400);
  document.getElementById("form").onsubmit = (event) => {
    event.preventDefault();
    document.getElementById("sent").hidden = false;
  };
</script></body></html>`;
}

/**
 * The stand-in mail: a fixed-height document far taller than the frame that
 * shows it, a picture that arrives late at a relative address, and a ground
 * that changes colour below the mail's breakpoint, as the real shell's does.
 */
const STAND_IN_MAIL = {
  height: 1800,
  breakpoint: 560,
  wide: "#1e6e8c",
  narrow: "#8c1e6e",
  mark: "#33cc33",
};

const standInMail = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; box-sizing: border-box; height: ${STAND_IN_MAIL.height}px; padding-top: 40px; background: ${STAND_IN_MAIL.wide}; }
  @media (max-width: ${STAND_IN_MAIL.breakpoint}px) { body { background: ${STAND_IN_MAIL.narrow}; } }
  img { display: block; margin: 0 auto; }
</style></head><body><img src="mark.svg" width="100" height="100" alt=""></body></html>`;

/**
 * The stand-in for the admin testing page: a native template select, a
 * Preview button shown only at a desktop width, as an admin tool's form need
 * not work on a phone, and a dialog that opens a beat after the click holding
 * a small sandboxed `srcdoc` frame — the shape the app's mail preview has.
 */
function standInMailHost(locale) {
  const { heading, rejectAll } = bannerStringsFor(locale);
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: ${COLORS.background}; color: ${COLORS.foreground}; }
  #preview { display: none; }
  @media (min-width: 768px) { #preview { display: inline-block; } }
  iframe { width: 300px; height: 200px; border: 4px solid #f5c518; }
  #consent { position: fixed; left: 0; right: 0; bottom: 0; padding: 16px; background: #333; }
</style></head><body>
<h1>Mail testing</h1>
<select id="template"><option value="reference">Reference</option><option value="report">Session report</option></select>
<button type="button" id="preview">Preview</button>
<p id="note">Not a frame</p>
<div role="dialog" id="dialog" hidden></div>
<section id="consent" aria-labelledby="consent-heading">
  <h2 id="consent-heading">${esc(heading)}</h2>
  <button type="button" id="reject">${esc(rejectAll)}</button>
</section>
<script>
  document.getElementById("reject").onclick = () => document.getElementById("consent").remove();
  // Only the template a select step chose has a mail to preview.
  document.getElementById("preview").onclick = () => setTimeout(() => {
    if (document.getElementById("template").value !== "report") return;
    const dialog = document.getElementById("dialog");
    const frame = document.createElement("iframe");
    frame.title = "Preview";
    frame.setAttribute("sandbox", "allow-same-origin");
    frame.srcdoc = ${JSON.stringify(standInMail)};
    dialog.append(frame);
    dialog.hidden = false;
  }, 300);
</script></body></html>`;
}

function serveStandIn(variant) {
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://x");
    if (pathname.endsWith("/mail-host")) {
      const locale = pathname.split("/")[1];
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(standInMailHost(KNOWN_LOCALES.includes(locale) ? locale : "en"));
      return;
    }
    // The mail's picture, late, so a shot that does not wait for it shows a hole.
    if (pathname.endsWith("/mark.svg")) {
      setTimeout(() => {
        response.writeHead(200, { "content-type": "image/svg+xml" });
        response.end(
          `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="${STAND_IN_MAIL.mark}"/></svg>`,
        );
      }, 500);
      return;
    }
    // One path that does not exist, answered as an app answers a missing page.
    if (pathname.endsWith("/missing")) {
      response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>Not found</title><h1>404</h1>");
      return;
    }
    const locale = pathname.split("/")[1] || "en";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(standInPage(KNOWN_LOCALES.includes(locale) ? locale : "en", variant));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }),
    );
  });
}

/**
 * The self-test's pages, written to disk as a `.json` pages file and loaded
 * back through the same loader `--pages` uses, so it holds only what JSON can:
 * no function, and no `title`, which the loader takes from the file's name.
 */
const SELFTEST_PAGES = {
  signedOut: true,
  groups: [
    {
      label: "Focus and locales",
      entries: [
        {
          slug: "focus",
          label: "Focused section",
          route: "/long",
          focus: { role: "heading", name: { message: "familyProduct.feedHeading" } },
        },
      ],
    },
    {
      label: "Steps",
      entries: [
        {
          slug: "sheet",
          label: "Sheet open",
          route: "/sheet",
          locales: ["en"],
          steps: [
            { click: { role: "button", name: "Open sheet" } },
            { waitFor: { role: "heading", name: "Sheet title" } },
          ],
        },
        {
          // A step does what it is told: a click on a submit button submits.
          slug: "submit-click",
          label: "Form sent by a click",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [
            { click: { role: "button", name: "Go" } },
            { waitFor: { text: "Form sent" } },
          ],
        },
        {
          slug: "submit-key",
          label: "Form sent by Enter",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [
            { press: "Enter", on: { selector: "#form input" } },
            { waitFor: { text: "Form sent" } },
          ],
        },
        {
          // Every button on the page: a target matching several fails the
          // shot at once, and leaves the page as it stood.
          slug: "ambiguous",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [{ click: { role: "button" } }],
        },
        {
          // A page that answers 404 is not the page the caption names.
          slug: "missing",
          route: "/missing",
          locales: ["en"],
          viewports: ["desktop"],
        },
      ],
    },
    {
      label: "Frames",
      entries: [
        {
          // The host's Preview button exists only at a desktop width, so the
          // phone capture passes only if the host is driven at a desktop.
          slug: "mail",
          label: "Mail by itself",
          route: "/mail-host",
          locales: ["en"],
          capture: { frame: { selector: "[role=dialog] iframe" } },
          steps: [
            { select: { selector: "#template" }, option: "Session report" },
            { click: { role: "button", name: "Preview" } },
          ],
        },
        {
          slug: "not-a-frame",
          route: "/mail-host",
          locales: ["en"],
          viewports: ["desktop"],
          capture: { frame: { text: "Not a frame" } },
        },
      ],
    },
  ],
};

/** The shots the self-test expects to fail, and why. */
const EXPECTED_FAILURES = {
  ambiguous: /step 1: role button matched \d+ visible elements, not one/,
  missing: /\/en\/missing answered HTTP 404/,
  "not-a-frame": /capture's frame: text "Not a frame" is a <p>, not a frame/,
};

/**
 * Pages files and flags the tool must refuse before anything starts, each run
 * as a process of its own because a refusal exits: what is wrong, and the
 * words the refusal must use.
 */
const EXPECTED_REFUSALS = [
  {
    what: "an entry with a key no entry takes",
    pages: { signedOut: true, groups: [{ label: "x", entries: [{ slug: "stray", route: "/long", colour: "red" }] }] },
    refusal: /Entry "stray" has colour, which an entry does not take/,
  },
  {
    what: "an entry-level waitFor",
    pages: { signedOut: true, groups: [{ label: "x", entries: [{ slug: "old", route: "/long", waitFor: "main" }] }] },
    refusal: /Entry "old" has waitFor.*first step/,
  },
  {
    what: "focus on a frame capture",
    pages: {
      signedOut: true,
      groups: [{ label: "x", entries: [{ slug: "framed", route: "/mail-host", capture: { frame: { selector: "iframe" } }, focus: { selector: "img" } }] }],
    },
    refusal: /Entry "framed" sets focus on a "frame" capture/,
  },
  {
    what: "--only naming a slug the file does not have",
    pages: SELFTEST_PAGES,
    args: ["--only", "focus,nope"],
    refusal: /--only names nope, which is not a slug in this pages file/,
  },
  {
    what: "--viewports naming an unknown width",
    pages: SELFTEST_PAGES,
    args: ["--viewports", "tablet"],
    refusal: /--viewports names tablet, which is not a known width/,
  },
];

/**
 * The real run, end to end, on stand-in pages — no app and no login.
 *
 * It exercises what a run does that a unit test cannot: a `.json` pages file
 * loaded from disk, focus landing under a measured sticky header, a sheet
 * photographed after its animation, per-entry locales narrowing the run, steps
 * that click, press and choose what they are told, a frame's document shot
 * alone and whole at each width from a host driven at a desktop, a frame
 * target that is not a frame failing its shot, a failed step leaving its
 * picture, a page answering 404 failing its shot, the output layout with and without
 * `--composite`, a before/after join, and the refusals a bad pages file or
 * flag meets before anything starts.
 * It drives the same `run()` a real run does, signed out, so it needs no
 * credentials; the signed-in path is the one part it cannot reach.
 */
async function selftest(dir) {
  // Only what the self-test itself writes: `--out` may name a folder holding
  // anything else.
  for (const sub of ["run", "before-after", "refused"]) {
    rmSync(path.join(dir, sub), { recursive: true, force: true });
  }
  const problems = [];
  const check = (ok, message) => {
    if (!ok) problems.push(message);
  };

  // The pages go through the `--pages` loader as a `.json` file.
  mkdirSync(dir, { recursive: true });
  const pagesJson = path.join(dir, "selftest-pages.json");
  writeFileSync(pagesJson, JSON.stringify(SELFTEST_PAGES, null, 2));
  const preset = await loadPreset(pagesJson);
  check(preset.title === "selftest-pages", `the JSON pages file's title is "${preset.title}", expected its base name`);
  check(
    JSON.stringify(preset.groups) === JSON.stringify(SELFTEST_PAGES.groups),
    "the JSON pages file's groups did not load as written",
  );

  const before = await serveStandIn("before");
  const after = await serveStandIn("after");
  const locales = ["en", "fi"];
  try {
    const main = await run({
      preset,
      presetName: "selftest",
      origins: [before.origin],
      locales,
      viewports: ALL_VIEWPORTS,
      only: [],
      composite: COMPOSITE,
      out: path.join(dir, "run"),
    });
    const bySlug = (slug) => main.results.filter((r) => r.slug === slug);

    // Focus: under the header, in the viewport, in every locale and width.
    for (const r of bySlug("focus")) {
      const f = r.focus;
      check(r.state === "ok" && f, `focus ${r.locale}/${r.viewport} did not run: ${r.error}`);
      if (!f) continue;
      check(f.pinnedBottom >= 63, `focus ${r.locale}/${r.viewport}: sticky header measured at ${f.pinnedBottom}px, expected 64`);
      check(
        f.top >= f.pinnedBottom && f.top <= f.pinnedBottom + FOCUS_GAP + 2,
        `focus ${r.locale}/${r.viewport}: section top ${f.top}px, expected just under the header at ${f.pinnedBottom}px`,
      );
      check(f.top < f.viewportHeight, `focus ${r.locale}/${r.viewport}: section is below the viewport`);
    }

    // Locales: the run's two for the focus entry, English only for the sheet.
    const localesOfSlug = (slug) => [...new Set(bySlug(slug).map((r) => r.locale))].sort();
    check(JSON.stringify(localesOfSlug("focus")) === '["en","fi"]', `focus shot in ${localesOfSlug("focus")}, expected en and fi`);
    check(JSON.stringify(localesOfSlug("sheet")) === '["en"]', `sheet shot in ${localesOfSlug("sheet")}, expected en only`);

    // The sheet is open and fully in: its centre is the viewport's centre —
    // read off the bare screen, which the strip does not shift.
    for (const r of bySlug("sheet")) {
      check(r.state === "ok", `sheet ${r.viewport} failed: ${r.error}`);
      if (r.state !== "ok") continue;
      const image = sharp(path.join(main.out, r.raw));
      const { width, height } = await image.metadata();
      const { data } = await image
        .extract({ left: Math.floor(width / 2), top: Math.floor(height / 2), width: 1, height: 1 })
        .raw()
        .toBuffer({ resolveWithObject: true });
      check(
        data[0] > 200 && data[1] < 60 && data[2] > 120,
        `sheet ${r.viewport}: the centre pixel is rgb(${data[0]},${data[1]},${data[2]}), not the open sheet's pink`,
      );
    }

    // A frame capture is the frame's document alone, whole, at the capture's
    // width: as tall as the document rather than the frame's box, its ground
    // the mail's (its narrow one below the breakpoint) from the first pixel,
    // and its late picture painted.
    const pixel = async (file, left, top) =>
      [...(await sharp(file).extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer())];
    const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    for (const r of bySlug("mail")) {
      check(r.state === "ok", `mail ${r.viewport} failed: ${r.error}`);
      if (r.state !== "ok") continue;
      const file = path.join(main.out, r.raw);
      const { width, height } = await sharp(file).metadata();
      const viewport = viewportNamed(r.viewport);
      check(
        width === viewport.width * r.scale && height === STAND_IN_MAIL.height * r.scale,
        `mail ${r.viewport}: ${width}×${height}, expected the whole document at the ` +
          `${viewport.width}px width, ${viewport.width * r.scale}×${STAND_IN_MAIL.height * r.scale}`,
      );
      const ground = viewport.width > STAND_IN_MAIL.breakpoint ? STAND_IN_MAIL.wide : STAND_IN_MAIL.narrow;
      const corner = hex(await pixel(file, 0, 0));
      check(corner === ground, `mail ${r.viewport}: the corner is ${corner}, not the mail's ground ${ground}`);
      const mark = hex(await pixel(file, Math.floor(width / 2), 90 * r.scale));
      check(mark === STAND_IN_MAIL.mark, `mail ${r.viewport}: the picture's centre is ${mark}, not ${STAND_IN_MAIL.mark}`);
    }

    // Steps do what they are told: the submit button and Enter both submit.
    for (const slug of ["submit-click", "submit-key"]) {
      const [r] = bySlug(slug);
      check(r?.state === "ok", `${slug} failed: ${r?.error}`);
    }
    for (const [slug, reason] of Object.entries(EXPECTED_FAILURES)) {
      const [r] = bySlug(slug);
      check(r?.state === "failed" && reason.test(r.error), `${slug} did not fail by ${reason}: ${r?.state} ${r?.error ?? ""}`);
    }
    const unexpected = main.results.filter(
      (r) => r.state === "failed" && !Object.hasOwn(EXPECTED_FAILURES, r.slug),
    );
    check(unexpected.length === 0, `unexpected failures: ${unexpected.map((r) => `${r.file} ${r.error}`).join("; ")}`);

    // The caption strip: the delivered picture is the strip, at least a padded
    // line tall and in the strip's colour, over the bare screen's exact pixels.
    const stripRgb = sharp({
      create: { width: 1, height: 1, channels: 3, background: COLORS.strip },
    }).raw().toBuffer();
    for (const r of main.results.filter((x) => x.state === "ok")) {
      const delivered = sharp(path.join(main.out, r.file));
      const [d, bare] = await Promise.all([
        delivered.metadata(),
        sharp(path.join(main.out, r.raw)).metadata(),
      ]);
      const minStrip = Math.round((2 * STRIP.pad + STRIP.line) * r.scale);
      check(
        d.width === bare.width && d.height === bare.height + r.strip && r.strip >= minStrip,
        `${r.file}: ${d.width}×${d.height}, expected ${bare.width}×${bare.height} under a strip ` +
          `of ${r.strip}px (at least ${minStrip})`,
      );
      const corner = await delivered.clone().extract({ left: 1, top: 1, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      check(
        corner.equals(await stripRgb),
        `${r.file}: the strip's corner is rgb(${[...corner].join(",")}), not the strip colour ${COLORS.strip}`,
      );
      const [below, raw] = await Promise.all([
        delivered.clone().extract({ left: 0, top: r.strip, width: bare.width, height: bare.height }).removeAlpha().raw().toBuffer(),
        sharp(path.join(main.out, r.raw)).removeAlpha().raw().toBuffer(),
      ]);
      check(below.equals(raw), `${r.file}: the screen under the strip is not the bare capture's pixels`);
    }

    // The output: run-ordered PNGs, the index in the same order, the bare
    // screens under raw/, composites only when asked.
    const files = readdirSync(main.out);
    const failureShots = files.filter((f) => f.endsWith("--failed.png"));
    const pngs = files.filter((f) => f.endsWith(".png") && !failureShots.includes(f)).sort();
    // A step that failed left the page as it stood beside it, and only those.
    const failedFiles = main.results
      .filter((r) => r.state === "failed")
      .map((r) => r.file.replace(/\.png$/, "--failed.png"))
      .sort();
    check(
      JSON.stringify(failureShots.sort()) === JSON.stringify(failedFiles),
      `failure captures ${failureShots.join(", ") || "none"}, expected ${failedFiles.join(", ")}`,
    );
    // Each under a two-row strip: the caption, then why it failed.
    for (const r of main.results.filter((x) => x.state === "failed")) {
      const file = r.file.replace(/\.png$/, "--failed.png");
      if (!failureShots.includes(file)) continue;
      const { height } = await sharp(path.join(main.out, file)).metadata();
      const host = viewportNamed(r.host);
      const strip = height - host.height * host.deviceScaleFactor;
      const minStrip = Math.round((2 * STRIP.pad + STRIP.gap + 2 * STRIP.line) * host.deviceScaleFactor);
      check(strip >= minStrip, `${file}: a ${strip}px strip, expected the caption and the failure (≥ ${minStrip}px)`);
    }
    const index = JSON.parse(readFileSync(path.join(main.out, "index.json"), "utf8"));
    check(
      JSON.stringify(index.map((e) => e.file)) === JSON.stringify(pngs),
      "index.json does not list the PNGs in directory order",
    );
    check(
      JSON.stringify(readdirSync(path.join(main.out, "raw")).sort()) === JSON.stringify(pngs),
      "raw/ does not hold one bare screen per delivered PNG",
    );
    check(
      index[0]?.caption === "Focused section · en · desktop",
      `the first caption is "${index[0]?.caption}"`,
    );
    const jpgs = files.filter((f) => f.endsWith(".jpg"));
    check(
      COMPOSITE ? jpgs.length === 3 : jpgs.length === 0,
      `${jpgs.length} composites with --composite ${COMPOSITE ? "on" : "off"}`,
    );

    // Before/after: every capture on both servers, joined under one strip — a
    // frame capture's pair too.
    const ba = await run({
      preset,
      presetName: "selftest",
      origins: [before.origin, after.origin],
      locales: ["en"],
      viewports: ALL_VIEWPORTS,
      only: ["focus", "mail"],
      composite: false,
      out: path.join(dir, "before-after"),
    });
    check(ba.results.length === 4, `before/after made ${ba.results.length} pairs, expected 4`);
    for (const r of ba.results) {
      check(r.state === "ok", `before/after ${r.viewport} failed: ${r.error}`);
      if (r.state !== "ok") continue;
      const joined = await sharp(path.join(ba.out, r.file)).metadata();
      const [a, b] = await Promise.all(r.parts.map((p) => sharp(p).metadata()));
      const { strip } = r.joined;
      // Two rows: the caption, then the Before and After labels.
      const minStrip = Math.round((2 * STRIP.pad + STRIP.gap + 2 * STRIP.line) * r.scale);
      check(strip >= minStrip, `before/after ${r.viewport}: a ${strip}px strip, expected two rows (≥ ${minStrip}px)`);
      const { gutter } = r.joined;
      check(
        gutter === pairGutter(r.scale) &&
          joined.width === a.width + gutter + b.width &&
          joined.height === strip + Math.max(a.height, b.height),
        `before/after ${r.viewport}: ${joined.width}×${joined.height}, expected ` +
          `${a.width + pairGutter(r.scale) + b.width}×${strip + Math.max(a.height, b.height)}`,
      );
      // The bar between the halves is black from the strip down.
      // Read raw pixels: `stats()` reports on the whole input, ignoring `extract`.
      const bar = await sharp(path.join(ba.out, r.file))
        .extract({ left: a.width, top: strip, width: gutter, height: joined.height - strip })
        .removeAlpha()
        .raw()
        .toBuffer();
      check(
        bar.length > 0 && bar.every((v) => v === 0),
        `before/after ${r.viewport}: the bar between the halves is not solid black`,
      );
      check(r.caption.endsWith("(before / after)"), `before/after caption is "${r.caption}"`);
    }

    // Refusals: each a process of its own, refused in the words that name the
    // problem, and leaving no output folder behind.
    for (const [i, { what, pages, args = [], refusal }] of EXPECTED_REFUSALS.entries()) {
      const file = path.join(dir, `selftest-refusal-${i + 1}.json`);
      writeFileSync(file, JSON.stringify(pages, null, 2));
      const out = path.join(dir, "refused");
      const child = spawnSync(
        process.execPath,
        [import.meta.filename, "--pages", file, "--base", before.origin, "--out", out, ...args],
        { encoding: "utf8" },
      );
      check(
        child.status === 1 && refusal.test(child.stderr),
        `${what} was not refused by ${refusal}: exit ${child.status}, ${child.stderr.trim().split("\n")[0]}`,
      );
      check(!existsSync(out), `${what}: the refused run left ${out} behind`);
    }
  } finally {
    before.server.close();
    after.server.close();
  }

  console.log("");
  if (problems.length > 0) {
    for (const p of problems) console.error(`[selftest] FAIL ${p}`);
    return false;
  }
  console.log(`[selftest] all checks passed → ${dir}`);
  return true;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const DATE = new Date().toISOString().slice(0, 10);

/** A run never writes into another run’s folder: see `freshRunDir`. */
function freshOutputDir() {
  const root = outputDir(import.meta.url, "preview-export");
  if (SELFTEST) return path.join(root, "selftest");
  return freshRunDir(root, PRESET_NAME);
}

if (SELFTEST) {
  const passed = await selftest(arg("out") ?? freshOutputDir());
  process.exit(passed ? 0 : 1);
}

const mode = guarded(() =>
  runModeOf({
    base: arg("base"),
    beforeAfter: beforeAfterArg(),
    composite: COMPOSITE,
  }),
);

// The preset first, because it decides whether the run signs in — and so
// which guard each server answers to, and whether the credentials are read.
const preset = await loadPreset(PAGES_FILE);
const outcome = await run({
  preset,
  presetName: PRESET_NAME,
  origins: mode.bases.map((b) => b ?? "http://localhost:3005"),
  locales: LOCALES,
  viewports: VIEWPORTS,
  only: ONLY,
  composite: mode.composite,
  // Only named here: `run` creates it once nothing can refuse any more, so a
  // refused run leaves no empty folder behind.
  out: arg("out") ?? freshOutputDir(),
});
process.exit(outcome.results.some((r) => r.state === "failed") ? 1 : 0);
