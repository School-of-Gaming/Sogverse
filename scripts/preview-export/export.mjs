/**
 * Photograph app pages the way a device shows them — as a signed-in viewer or
 * a signed-out visitor, in several locales, at phone and desktop width — **one
 * PNG per capture**, each the screen as it renders on that device: the
 * viewport at the device's size, scrolled so the section that matters is in
 * view, with the menu or sheet open when that is the point.
 *
 * The owner's words for why the tool exists: *"It works well if I need to see a
 * lot of versions of a page with a given account and it would be too many steps
 * to do it manually. It's not only for checking copy but also a UI layout."*
 * And for what to look at: one screenshot per image, sent one at a time; never
 * a sheet that tiles captures, never a full-page capture. The Slack sheet the
 * tool used to make by default is still here, but only on request
 * (`--composite`).
 *
 * So the tool is generic and the *list of pages is the input*: a *preset* names
 * the surfaces, and the tool walks them and shoots each one. A review is a
 * preset under `presets/`, not a script.
 *
 *   node scripts/preview-export/export.mjs --preset product-pages
 *   node scripts/preview-export/export.mjs --preset product-pages --locales en,fi --viewports mobile
 *   node scripts/preview-export/export.mjs --preset public-pages --base https://sog.gg --composite
 *   node scripts/preview-export/export.mjs --preset product-pages --before-after http://localhost:3005 http://localhost:3021
 *   node scripts/preview-export/export.mjs --pages ./my-pages.mjs --only family--sessions
 *   node scripts/preview-export/export.mjs --selftest       # no app, no login
 *
 * ## What a run writes
 *
 * Everything lands in `scripts/output/preview-export/<preset>-<date>/`:
 *
 *   - `NN-<slug>--<locale>--<viewport>.png` per capture: the screen under a
 *     caption strip that carries its one-line caption — "Upcoming sessions · fi
 *     · phone" — because the owner reads them in a viewer that shows one image
 *     at a time, where a caption kept anywhere else is lost. `NN` is the
 *     capture's place in run order — group, then entry, then locale, then
 *     viewport — so a directory listing *is* run order.
 *   - `raw/NN-….png`: the bare screen, uncaptioned, for whoever wants it.
 *   - `index.json`: `[{ file, caption }]` in run order.
 *   - `index.html`: the same captures in a column, for reading back.
 *   - `NN-…--failed.png` beside a capture whose step or focus failed: the
 *     viewport as it stood at the failure, its strip carrying the caption and
 *     why it failed, its path printed under the ✗.
 *   - With `--composite` only: `NN-<group>.jpg`, one sheet per group for Slack,
 *     built from the bare screens (the sheet labels them itself).
 *   - With `--before-after <a> <b>`: each capture is shot on both servers and
 *     the pair is joined side by side into the one PNG, under a strip carrying
 *     the caption and labelling the halves "Before" (a) and "After" (b); the
 *     bare halves are kept in `raw/`.
 *
 * ## What a preset looks like
 *
 * A module whose default export is
 *
 *   { title, description, signedOut?, viewer?, locales?, groups: [ { label, entries: [entry, …] } ] }
 *
 * and an entry is
 *
 *   {
 *     slug,                      // unique; names the PNG
 *     label?,                    // the caption's first part (default: slug)
 *     route,                     // "/parent" or (locale) => "/…";
 *                                //   the /{locale}/ prefix is added for you
 *     capture?,                  // "viewport" (default) | "page" (the whole document)
 *     waitFor?,                  // a CSS selector to wait for, leniently, before anything else
 *     banner?,                   // signed-out only: "rejected" (default) | "up"
 *     viewer?,                   // signed-in only: "admin" (default) | "parent"
 *                                //   | "gedu" | "gamer" | "gamer:<first name>"
 *     viewports?,                // e.g. ["desktop"]; narrows --viewports
 *     locales?,                  // e.g. ["en"]; narrows --locales
 *     steps?,                    // [{ click }, { press }, { waitFor }], in order
 *     focus?,                    // a target scrolled to just under the pinned header
 *   }
 *
 * A preset may set `viewer` and `locales` once for every entry naming none.
 * `viewports` and `locales` narrow the run's own lists and never widen them:
 * an entry is shot in the run's locales that it also names, in the run's
 * order, so `--locales fi` with an entry naming `["en"]` shoots that entry not
 * at all. One run can then shoot family pages in four locales while the admin
 * pages beside them stay in English at desktop width.
 *
 * ## Targets, steps and focus
 *
 * A **target** is one of `{ selector: "css" }`, `{ text: T }` (exact text) or
 * `{ role: "button", name?: T }` (role and exact accessible name), where `T`
 * is a string, a function `(locale) => string`, or `{ message: "ns.key.path" }`
 * read from `messages/<locale>/<ns>.json` — so a target written once finds the
 * same control in every locale. Every target is checked for shape and every
 * message read before a browser starts; at run time a target must match
 * exactly one visible element, and none or several fails the shot by name.
 * Content inside an `inert` subtree is not visible: a closed sheet stays
 * mounted, inert, so wait for a sheet by its title heading.
 *
 * **Steps** run in order once the page is ready (after `waitFor` and the
 * banner): `{ click: target }`, `{ press: "Escape", on?: target }` (`on` is
 * focused first) and `{ waitFor: target, state?: "visible" | "hidden" }`. After
 * the last one the tool waits for the document's animations to finish, so a
 * sheet is photographed fully in. **`focus`** then scrolls its target into
 * view with its top just below whatever is pinned to the top of the viewport —
 * the header stays in the picture, as it does on the device.
 *
 * ## The write guard — steps never change data
 *
 * **A screenshot run runs signed in as real accounts against a real database,
 * so it must never change data.** Every click is judged on the element it
 * actually lands on — whatever is under the middle of the target's box, where
 * the click then goes, and a label's control for a label: one whose semantics
 * submit a form (a submit button, a button with no type inside a form, an image
 * input, a `formaction`), that sets a state (a checkbox, radio, switch or
 * option), or whose name carries a committing or destructive verb in any
 * review language (save, delete, pay, cancel, …; `lib.mjs` holds the list), is
 * refused. Enter or Space is judged the same way on the focused element, and
 * refused anywhere inside a form; an arrow, Home, End or Page key is refused
 * on a control whose value it steps; Escape and Tab pass; any other key is
 * refused when the plan is read. The refusal names the entry, the step, the
 * element and the rule that matched. A step may carry `allowWrite: true`,
 * which licenses exactly that one click or key — for the rare shot of a
 * post-submit state — and the run refuses it before a browser starts unless
 * the write is disposable: signed in on a local stack, or signed out against
 * a loopback server.
 *
 * ## Signed in or signed out — the preset decides
 *
 * **Signed in** is the default. `/preview/*` and every dashboard are gated, so
 * each entry is shot as its viewer — the admin unless it names another. Which
 * accounts exist depends on the database the server at `--base` runs against,
 * and the tool asks the server rather than assuming: its CSP names the
 * configured Supabase origin (`lib.mjs` says how), and a hosted one counts as
 * staging only when it is `SUPABASE_PROJECT_REF`'s project — any other is
 * refused. Against a **local stack** every viewer is the rich seed's account;
 * against **staging** the admin is
 * `STAGING_ADMIN_EMAIL` / `STAGING_ADMIN_PASSWORD` and the parent (and through
 * them a gamer) `STAGING_PARENT_EMAIL` / `_PASSWORD` / `_PIN`, from `.env.local`
 * (the shell wins if it exports them), and there is no staging gedu. Each
 * viewer drives the real login form once and that session is reused for every
 * shot it views; a parent is PIN-unlocked, and a gamer is the parent switched
 * into a child's session. No value is ever printed. The consent banner is
 * answered with a stored refusal, so it never mounts. In a before/after run
 * each server is asked, signed in to and kept apart on its own, because each
 * checkout's server can run against a database of its own.
 *
 * **Signed out** is a property of the preset, `signedOut: true`, never a flag:
 * the public pages are only worth photographing as a visitor sees them — a
 * signed-in reader of `/` is sent to their dashboard, and the consent banner a
 * newcomer meets never appears for anyone who has answered it — so a preset
 * about them is signed out by what it is, not by what its caller remembers. A
 * signed-out run never loads `.env.local`, never reads the credentials and
 * never visits the login form. **Every shot gets a fresh browser context**, the
 * way a first-time visitor arrives, speaking the shot's locale; and after each
 * shot the context is checked for a Supabase session cookie, so a run that
 * somehow was signed in fails that shot rather than labelling it signed out.
 *
 * In a signed-out run the consent banner is answered **through its own
 * buttons**, never by writing the cookie: an entry's `banner` is `"rejected"`
 * by default (wait for the banner, press its "Reject all" — named from the
 * locale's own message catalogue — wait for it to go, then shoot) or `"up"`
 * (shoot the first screen with the banner still showing, which is what a first
 * visit looks like; only a `"viewport"` capture may ask for it). A page on which
 * no banner appears fails the shot: a first visit without the question is a
 * finding, not a picture.
 *
 * ## The one guard, and its reason
 *
 * **A signed-in run only ever points a browser at loopback, and there is no
 * override flag — because it types a real password into whatever `--base`
 * names.** A signed-out run types nothing, so it accepts any `http` or `https`
 * origin: production, a Vercel preview deployment, a local server. Both
 * servers of `--before-after` answer to exactly the same guard. The guard runs
 * before the browser starts and before the credentials are read, and the
 * seed's password goes only to a server on a local stack, staging's only to a
 * server on staging.
 *
 * ## The sibling
 *
 * `scripts/page-capture/` (on `feat/brand-palette-design-pass`, not on `dev` as
 * of 2026-09-25) photographs the whole app per role against a seeded staging
 * fleet. Different job — whole pages, one language, a directory of PNGs — but
 * the same machinery underneath, so this tool copies its **viewports
 * verbatim**, its **loopback guard**, and its **locale-cookie pinning**. When
 * that branch lands, the sign-in and the guard belong in its `lib.mjs` and this
 * file should import them rather than keep a second copy.
 */
import { execFileSync } from "node:child_process";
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
import https from "node:https";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";
import { outputDir } from "../lib/output.mjs";
import {
  assertPinVerified,
  assertProbeLanding,
  assertWritesDisposable,
  captionOf,
  captureOf,
  classifyWrite,
  credentialsFor,
  describeTarget,
  focusOf,
  isLoopbackHost,
  localesOf,
  pickGamer,
  pressKind,
  resolveBase,
  resolveStack,
  resolveTarget,
  runModeOf,
  runOrderPrefix,
  shotLandingError,
  stackFromSupabaseOrigin,
  stepsOf,
  supabaseOriginFromCsp,
  viewerOf,
  viewportsOf,
  VIEWER_PROBE,
} from "./lib.mjs";

const TOOL_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(TOOL_DIR, "..", "..");

// A preset may import the app's TypeScript registries directly (Node strips the
// types), which makes Node warn that the `.ts` file has no `"type": "module"`
// beside it. It loads as ESM anyway, and four lines of that above every run
// buries the summary. Filtered rather than silenced: anything else still prints.
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.code !== "MODULE_TYPELESS_PACKAGE_JSON") console.warn(warning);
});

// ---------------------------------------------------------------------------
// Environment and flags
// ---------------------------------------------------------------------------

/** Load .env.local without clobbering the shell — the shell always wins. */
function loadEnvLocal() {
  const p = path.join(REPO_ROOT, ".env.local");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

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

/** Every locale the app has a catalogue for — what `--locales` and `locales` may name. */
const KNOWN_LOCALES = readdirSync(path.join(REPO_ROOT, "messages"), {
  withFileTypes: true,
})
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

/** `tlh` is the Klingon easter egg — a real locale, but never a review locale. */
const LOCALES = list(arg("locales", "en,fi,sv,fr"));
const unknownLocales = LOCALES.filter((l) => !KNOWN_LOCALES.includes(l));
if (unknownLocales.length > 0) {
  fail(
    `--locales names ${unknownLocales.join(", ")}, which the app has no catalogue ` +
      `for (known: ${KNOWN_LOCALES.join(", ")}).`,
  );
}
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
const VIEWPORTS =
  wanted.length > 0
    ? ALL_VIEWPORTS.filter((v) => wanted.includes(v.name))
    : ALL_VIEWPORTS;
if (VIEWPORTS.length === 0) {
  fail(
    `--viewports names none of the known widths ` +
      `(${ALL_VIEWPORTS.map((v) => v.name).join(", ")}).`,
  );
}

const viewportNamed = (name) => ALL_VIEWPORTS.find((v) => v.name === name);

// ---------------------------------------------------------------------------
// The message catalogue
// ---------------------------------------------------------------------------

/**
 * One namespace of a locale's catalogue, parsed once and kept: a run resolves
 * every target's text up front, in every locale it shoots, and reads the same
 * few files over and over.
 */
const catalogue = new Map();

function readNamespace(locale, namespace) {
  const file = path.join(REPO_ROOT, "messages", locale, `${namespace}.json`);
  if (!catalogue.has(file)) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      parsed = undefined;
    }
    catalogue.set(file, parsed);
  }
  return catalogue.get(file);
}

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

// A `--pages` file names the run by its own file name, so its output folder is
// not filed under the default preset's.
const PRESET_NAME = arg("pages")
  ? path.basename(arg("pages"), path.extname(arg("pages")))
  : arg("preset", SELFTEST ? "selftest" : "topic-copy");

async function loadPreset() {
  // `--pages` is the escape hatch for a one-off list nobody wants to commit;
  // `--preset` is the committed, named form. Both land on the same shape.
  const pagesFlag = arg("pages");
  const file = pagesFlag
    ? path.resolve(process.cwd(), pagesFlag)
    : path.join(TOOL_DIR, "presets", `${PRESET_NAME}.mjs`);
  if (!existsSync(file)) {
    fail(
      `No preset at ${file}.\n` +
        `  Pass --preset <name> for a module under scripts/preview-export/presets/,\n` +
        `  or --pages <path> for one of your own.`,
    );
  }
  const mod = await import(pathToFileURL(file).href);
  const preset = mod.default;
  if (!preset?.groups) {
    fail(`${file} has no default export with a \`groups\` array.`);
  }
  return preset;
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
      if (only.length > 0 && !only.includes(entry.slug)) continue;
      const capture = guarded(() => captureOf(entry));
      const banner = bannerFor(entry, signedOut, capture);
      const viewer = guarded(() => viewerOf(entry, preset));
      const focus = guarded(() => focusOf(entry, capture, banner));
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
        }));
        const route =
          typeof entry.route === "function" ? entry.route(locale) : entry.route;
        for (const viewport of widths) {
          shots.push({
            group: group.label,
            slug: entry.slug,
            label: entry.label ?? entry.slug,
            capture,
            waitFor: entry.waitFor ?? null,
            banner,
            viewer,
            focus: resolve(focus, "focus"),
            steps: resolvedSteps,
            locale,
            viewport: viewport.name,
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
// Sign-in
// ---------------------------------------------------------------------------

/**
 * Which database the server at `base` runs against — asked of the server
 * itself, because the checkout this tool runs from need not be the one serving.
 * `lib.mjs` reads the answer off the CSP header every page is sent with.
 */
async function detectStack(base) {
  // Through `node:http` on a connection of its own rather than `fetch`: fetch
  // pools the socket, and a refusal's `process.exit` while a pooled socket is
  // still open aborts Node on Windows with a libuv assertion instead of the
  // refusal's own exit code.
  const url = new URL(`${base}/en/login`);
  const get = url.protocol === "https:" ? https.get : http.get;
  let csp;
  try {
    csp = await new Promise((resolve, reject) => {
      get(url, { agent: false }, (response) => {
        response.destroy();
        resolve(response.headers["content-security-policy"] ?? null);
      }).on("error", reject);
    });
  } catch (error) {
    fail(`Nothing answered at ${base} (${error.code ?? error.message}).\n` +
      "  Is the dev server up?");
  }
  const origin = supabaseOriginFromCsp(csp);
  // A hosted origin is staging only if it is `SUPABASE_PROJECT_REF`'s project,
  // which `.env.local` holds; a local stack needs nothing from the file.
  if (origin && !isLoopbackHost(new URL(origin).hostname)) loadEnvLocal();
  return guarded(() =>
    resolveStack(
      stackFromSupabaseOrigin(origin, process.env.SUPABASE_PROJECT_REF),
      arg("stack"),
    ),
  );
}

/**
 * Sign one viewer in through the real login form, then make it the viewer the
 * entry asked for: a parent is PIN-unlocked, and a gamer is that parent
 * switched into a child's session — the two calls the app's own PIN gate and
 * profile switcher make.
 */
async function signIn(context, base, viewer, { email, password, pin, source }) {

  const page = await context.newPage();
  await page.goto(`${base}/en/login`, { waitUntil: "domcontentloaded" });
  /**
   * **Wait for React to own the form before touching it.**
   *
   * This is the one race that actually bites: the dev server compiles a route
   * on first request (and again whenever something it depends on is edited
   * mid-run — a translator saving a file under `messages/fi/` is enough), and the
   * document is served and interactive-looking well before hydration attaches
   * the submit handler. A click that lands in that window does a plain native
   * form submit back to `/login`: no request to the auth endpoint, no alert, no
   * navigation, and — because the reload empties the fields — nothing a retry
   * can pick up either. The run then waits out its whole timeout and blames the
   * password, which is the one explanation that is certainly wrong.
   *
   * React marks every DOM node it owns with a `__react*` expando, so that is
   * the honest signal that hydration has reached this form. Sixty seconds
   * because a cold Next dev compile of this route genuinely takes half of one.
   */
  await page
    .waitForFunction(
      () => {
        const field = document.querySelector("#identifier");
        return !!field && Object.keys(field).some((k) => k.startsWith("__react"));
      },
      { timeout: 60_000 },
    )
    .catch(() => {
      fail(
        `The login form at ${base} never hydrated within 60s.\n` +
          "  Is the dev server up, and did it finish compiling?",
      );
    });

  await page.fill("#identifier", email);
  await page.fill("#password", password);

  // Filtered to alerts that actually say something: the page carries an empty
  // live region at all times, and an unfiltered `.first()` matches that one —
  // already visible, so the wait below would resolve instantly and report a
  // failure as a blank line.
  const alert = page.locator('[role="alert"]').filter({ hasText: /\S/ }).first();

  await page.click('button[type="submit"]');

  // Success is a full-page navigation off /login; failure paints the form's own
  // alert. Race them rather than waiting on one and timing out on the other, so
  // a wrong password is reported in seconds and in words.
  await Promise.race([
    page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 30_000 }),
    alert.waitFor({ state: "visible", timeout: 30_000 }),
  ]).catch(() => {});

  // Read the form's own words now, while the login document is still loaded —
  // the probe below navigates away and takes them with it.
  const message = (await alert.count())
    ? await alert.innerText().catch(() => "")
    : "";

  // **Wait for the session cookie, not for the navigation.** The proxy gates on
  // the Supabase session cookie, and the sign-in writes that cookie and then
  // navigates — two asynchronous things, in that order but not atomically. A
  // probe fired between them is bounced to /login and looks exactly like a
  // wrong password, which is a confusing thing to be told when the password was
  // right. Waiting on the cookie itself is the condition that actually matters;
  // a fixed sleep would be a guess, and a retry loop around the probe would be
  // hiding the race rather than naming it.
  const deadline = Date.now() + 15_000;
  let session = false;
  while (Date.now() < deadline) {
    const jar = await context.cookies();
    if (jar.some((c) => /^sb-.*auth-token/.test(c.name))) {
      session = true;
      break;
    }
    await page.waitForTimeout(250);
  }

  // The login page is done with. Closed rather than reused, because the
  // sign-in's own navigation off /login may still be in flight, and anything
  // the page did next would race it.
  await page.close();

  if (!session) {
    fail(
      `Sign-in as ${viewer.key} at ${base} failed — no Supabase session cookie was written.\n` +
        (message ? `  The login form said: ${message.trim()}\n` : "") +
        `  Check ${source}.`,
    );
  }

  // Calls the app itself makes, through the context's own request client: it
  // sends the context's cookies and stores the ones each answer sets, and needs
  // no page. What each call was for is then checked in the jar itself.
  const call = async (route, body) => {
    const url = `${base}${route}`;
    const response =
      body === null
        ? await context.request.get(url)
        : await context.request.post(url, { data: body });
    return {
      status: response.status(),
      json: await response.json().catch(() => null),
    };
  };

  // A parent is PIN-locked after every sign-in: the proxy bounces every page
  // to the unlock gate until the PIN is verified.
  if (pin) {
    const unlocked = await call("/api/auth/pin/verify", { pin });
    guarded(() =>
      assertPinVerified(viewer.key, unlocked.status, unlocked.json, source),
    );
    const jar = await context.cookies(base);
    if (!jar.some((c) => c.name === PIN_COOKIE)) {
      fail(
        `The PIN unlock for ${viewer.key} was accepted, but its ${PIN_COOKIE} ` +
          `cookie never reached the browser.`,
      );
    }
  }

  if (viewer.role === "gamer") {
    const family = await call("/api/family/list", null);
    const gamer = guarded(() =>
      pickGamer(family.json?.family ?? [], viewer.gamer),
    );
    const before = await sessionToken(context, base);
    const switched = await call("/api/auth/switch-account", {
      userId: gamer.id,
    });
    if (switched.status !== 200) {
      fail(
        `Switching into ${gamer.first_name}'s session failed ` +
          `(HTTP ${switched.status}).`,
      );
    }
    const after = await sessionToken(context, base);
    if (!after || after === before) {
      fail(
        `Switching into ${gamer.first_name}'s session was accepted, but the ` +
          `browser still holds the parent's session cookie.`,
      );
    }
  }

  // The proof is not the cookie — it is whether a page only this viewer is let
  // into answers. A session as the wrong role is bounced by the proxy, and so
  // is a parent still behind the PIN gate.
  const probe = `/en${VIEWER_PROBE[viewer.role]}`;
  const probePage = await context.newPage();
  await probePage.goto(`${base}${probe}`, { waitUntil: "domcontentloaded" });
  const landed = new URL(probePage.url()).pathname;
  await probePage.close();
  try {
    assertProbeLanding(viewer.key, probe, landed);
  } catch (error) {
    fail(
      `${error.message}\n` +
        (message ? `  The login form said: ${message.trim()}\n` : "") +
        `  Check ${source}, and that the account has the ${viewer.role} role.`,
    );
  }
}

/** The app's PIN-unlock cookie, as `src/lib/pin-session.ts` names it. */
const PIN_COOKIE = "sog_pin_verified";

/**
 * The Supabase session cookie's value in this context, its chunks joined, or
 * `null` — compared before and after a switch to prove the session changed.
 */
async function sessionToken(context, base) {
  const chunks = (await context.cookies(base))
    .filter((c) => /^sb-.*auth-token/.test(c.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  return chunks.length > 0 ? chunks.map((c) => c.value).join("") : null;
}

// ---------------------------------------------------------------------------
// Targets on the page
// ---------------------------------------------------------------------------

/** How long a target is given to appear: a step that navigated may be waiting on a cold dev compile. */
const TARGET_TIMEOUT = 30_000;

function locatorOf(page, target) {
  if (target.selector !== undefined) return page.locator(target.selector);
  if (target.text !== undefined) return page.getByText(target.text, { exact: true });
  return page.getByRole(
    target.role,
    target.name === undefined ? {} : { name: target.name, exact: true },
  );
}

/**
 * What a target matches that a person could see and use: visible, and outside
 * any `inert` subtree.
 *
 * Playwright's own visibility is a non-empty box that is not hidden by style,
 * and it ignores `inert` — so an overlay that stays mounted while closed, made
 * inert and slid off-screen (the app's sheets), counts as visible the whole
 * time, and a wait for its title passes before anything has opened. Inert is
 * the page's own statement that nobody can perceive or reach that content, so
 * it is what the tool honours.
 */
function perceivable(page, target) {
  return locatorOf(page, target)
    .filter({ visible: true })
    .and(page.locator(":not([inert], [inert] *)"));
}

/**
 * The one visible element a target names, waiting for it to appear.
 *
 * **Exactly one, never the first of several.** A target that matches two
 * elements is a preset that cannot say which it means, and the first in
 * document order is a guess that silently photographs or clicks the wrong
 * thing the day the page gains a second match. So several is a failure that
 * names the count, the same as none.
 */
async function resolveOne(page, target, what, timeout = TARGET_TIMEOUT) {
  const visible = perceivable(page, target);
  const deadline = Date.now() + timeout;
  let count = await visible.count();
  while (count === 0 && Date.now() < deadline) {
    await page.waitForTimeout(100);
    count = await visible.count();
  }
  if (count !== 1) {
    throw new Error(
      `${what}: ${describeTarget(target)} matched ` +
        (count === 0 ? "no visible element" : `${count} visible elements, not one`),
    );
  }
  return visible.first();
}

/** Wait until a target matches no visible element. */
async function resolveNone(page, target, what, timeout = TARGET_TIMEOUT) {
  const visible = perceivable(page, target);
  const deadline = Date.now() + timeout;
  while ((await visible.count()) > 0) {
    if (Date.now() > deadline) {
      throw new Error(`${what}: ${describeTarget(target)} was still visible after ${timeout / 1000}s`);
    }
    await page.waitForTimeout(100);
  }
}

/**
 * Wait for React to own an element before acting on it — on a Next page only.
 * A click before hydration lands on an element with no handler and does
 * nothing, and the next step's wait then blames the page; the sign-in and the
 * banner wait the same way, for the same reason.
 */
async function whenHydrated(locator, what) {
  const handle = await locator.elementHandle();
  await locator
    .page()
    .waitForFunction(
      (el) =>
        !("__next_f" in self) ||
        Object.keys(el).some((k) => k.startsWith("__react")),
      handle,
      { timeout: 30_000 },
    )
    .catch(() => {
      throw new Error(`${what}: the element never hydrated within 30s`);
    });
}

/**
 * What the write guard is shown of an element: the control a click on it
 * actually activates (a span's button or link, a label's checkbox), described
 * plainly. Runs in the page, so it is self-contained.
 */
function describeActivated(node) {
  const closest =
    node.closest(
      'button, a[href], input, select, option, textarea, summary, label, [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"]',
    ) ?? node;
  // A click on a label is a click on its control.
  const el = closest.tagName === "LABEL" && closest.control ? closest.control : closest;
  const labelledBy = el.getAttribute("aria-labelledby");
  const fromLabelledBy = labelledBy
    ? labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
    : "";
  const tag = el.tagName.toLowerCase();
  // A button-like input is named by its value; a field by its labels, never by
  // what has been typed into it.
  const buttonLike =
    tag === "input" && ["submit", "button", "reset", "image"].includes(el.type);
  const fromLabels = Array.from(el.labels ?? [])
    .map((label) => label.textContent ?? "")
    .join(" ");
  const name =
    el.getAttribute("aria-label") ||
    fromLabelledBy ||
    (buttonLike ? el.value : fromLabels) ||
    el.getAttribute("title") ||
    "";
  return {
    tag,
    type: el.getAttribute("type") ?? "",
    role: el.getAttribute("role") ?? "",
    hasTypeAttr: el.hasAttribute("type"),
    inForm: Boolean(el.form ?? el.closest("form")),
    hasFormAction: el.hasAttribute("formaction"),
    name: name.trim(),
    text: (el.innerText ?? el.textContent ?? "").trim().slice(0, 120),
  };
}

function refusal(shot, index, element, write) {
  const name = element.name || element.text || `<${element.tag}>`;
  return new Error(
    `"${shot.slug}" step ${index + 1}: refused "${name}" — ${write.reason} ` +
      `(rule: ${write.rule}). A screenshot run never changes data; a step that ` +
      `really needs the post-submit state says allowWrite: true, which runs only ` +
      `where the write is disposable — signed in on a local stack, or signed out ` +
      `against loopback.`,
  );
}

/** An entry's steps, in order, each judged by the write guard before it acts. */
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
      // A click lands on the middle of the target's box, and on a container
      // that point may be a submit button inside it — so the guard judges the
      // element at that point, and the click goes to that same point. The trial
      // scrolls the target into view and waits for it to hold still first.
      await target.click({ trial: true });
      const box = await target.boundingBox();
      if (!box) throw new Error(`${what}: ${describeTarget(step.target)} has no box to click`);
      const position = { x: box.width / 2, y: box.height / 2 };
      const hit = await page.evaluateHandle(
        ([x, y]) => document.elementFromPoint(x, y),
        [box.x + position.x, box.y + position.y],
      );
      const landed = hit.asElement();
      if (!landed) {
        throw new Error(`${what}: nothing is under the middle of ${describeTarget(step.target)}`);
      }
      const element = await landed.evaluate(describeActivated);
      const write = classifyWrite(element, "click");
      if (write && !step.allowWrite) throw refusal(shot, i, element, write);
      await target.click({ position });
      continue;
    }
    if (step.on) {
      const target = await resolveOne(page, step.on, what);
      await whenHydrated(target, what);
      await target.focus();
    }
    // Which keys may be pressed at all was settled when the plan was read; an
    // activating key is judged like a click on the focused element, and an
    // arrow on whether it steps that element's value.
    const kind = pressKind(step.key);
    if (kind === "activating" || kind === "arrow") {
      const focused = await page.evaluateHandle(() => document.activeElement ?? document.body);
      const element = await focused.evaluate(describeActivated);
      const write = classifyWrite(element, kind === "activating" ? "key" : "arrow");
      if (write && !step.allowWrite) throw refusal(shot, i, element, write);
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
  await page.goto(base + shot.path, { waitUntil: "domcontentloaded" });
  // A page the viewer is not let into is bounced to a gate, and a picture of
  // the gate labelled as the page is worse than no picture.
  assertLanded(page, shot, base);
  // Network idle plus fonts: a shot taken mid-webfont-swap measures and reads
  // differently from the page the reviewer is being asked about.
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.evaluate(() => document.fonts.ready).catch(() => {});

  if (shot.waitFor) {
    await page
      .locator(shot.waitFor)
      .first()
      .waitFor({ state: "visible", timeout: 10_000 })
      .catch(() => {});
  }

  if (shot.banner) await answerBanner(page, shot);

  let focus = null;
  try {
    if (shot.steps.length > 0) {
      await runSteps(page, shot);
      // A step that followed a link can be bounced to a gate just as a goto can.
      assertLanded(page, shot, base);
      await page.waitForLoadState("networkidle").catch(() => {});
      await settle(page);
    }
    if (shot.focus) focus = await focusOn(page, shot);
  } catch (error) {
    throw await withFailureShot(page, error);
  }

  if (shot.capture === "page") await revealLazyContent(page);
  else await imagesLoaded(page);

  const png = await page.screenshot({ fullPage: shot.capture === "page" });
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
  await button
    .elementHandle()
    .then((handle) =>
      page.waitForFunction(
        (el) => Object.keys(el).some((k) => k.startsWith("__react")),
        handle,
        { timeout: 30_000 },
      ),
    );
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
 * widths, the height the strip plus the taller of the two. No gutter, so the
 * joined picture is the two screens and nothing else; the divider is drawn in
 * the strip only.
 */
async function joinPair(beforeFile, afterFile, dest, scale, caption, origins) {
  const [a, b] = await Promise.all([
    sharp(beforeFile).metadata(),
    sharp(afterFile).metadata(),
  ]);
  const width = a.width + b.width;
  const label = (title, origin) =>
    `${span(title, { weight: 700 })}  ${span(origin, { color: COLORS.muted, size: STRIP.detail })}`;
  const strip = await captionStrip(width, scale, [
    [{ x: 0, width, markup: captionLine(caption) }],
    [
      { x: 0, width: a.width, markup: label("Before", origins[0]) },
      { x: a.width, width: b.width, markup: label("After", origins[1]), rule: true },
    ],
  ]);
  const height = strip.height + Math.max(a.height, b.height);
  await sharp({
    create: { width, height, channels: 3, background: COLORS.strip },
  })
    .composite([
      { input: strip.png, left: 0, top: 0 },
      { input: beforeFile, left: 0, top: strip.height },
      { input: afterFile, left: a.width, top: strip.height },
    ])
    .png()
    .toFile(dest);
  return { width, height, parts: [a, b], strip: strip.height };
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

function gitMeta() {
  const git = (...args) => {
    try {
      return execFileSync("git", args, {
        cwd: REPO_ROOT,
        encoding: "utf8",
      }).trim();
    } catch {
      return "unknown";
    }
  };
  return {
    branch: git("rev-parse", "--abbrev-ref", "HEAD"),
    sha: git("rev-parse", "--short", "HEAD"),
  };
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
  if (storeRefusal) {
    await context.addCookies([
      {
        name: "sog_consent",
        value: encodeURIComponent(
          JSON.stringify({
            v: 2,
            at: new Date().toISOString(),
            analytics: false,
            marketing: false,
          }),
        ),
        url: base,
      },
    ]);
  }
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
    contextOptions(viewportNamed(shot.viewport), { locale: shot.locale }),
  );
  try {
    await prepareContext(context, base, { storeRefusal: false });
    const result = await shoot(await context.newPage(), shot, base);
    const session = (await context.cookies()).find((c) =>
      /^sb-.*auth-token/.test(c.name),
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
 * Everything that can refuse happens before the browser starts and before the
 * output folder exists: the plan (every entry's shape, every target's text),
 * each server's guard, each server's stack and each viewer's credentials. A
 * refused run leaves no empty folder behind.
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
    fail(
      `Nothing to shoot. ${
        only.length > 0
          ? `--only ${only.join(",")} matched no slug in this preset.`
          : "The preset declares no entries in this run's locales and widths."
      }`,
    );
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
    side.stack = await detectStack(side.origin);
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

  // An `allowWrite` step writes for real, so it runs only where the write is
  // disposable — on each server of a before/after, judged on its own.
  for (const side of sides) {
    guarded(() => {
      try {
        assertWritesDisposable(planned, { signedOut, origin: side.origin, stack: side.stack });
      } catch (error) {
        throw side.label
          ? new Error(`--before-after's ${side.label.toLowerCase()} server: ${error.message}`)
          : error;
      }
    });
  }

  mkdirSync(path.join(out, "raw"), { recursive: true });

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
  const pageKey = (viewerKey, viewport) => `${viewerKey}|${viewport}`;
  for (const side of sides) {
    for (const { viewer, credentials } of side.viewers.values()) {
      const first = await browser.newContext(contextOptions(viewports[0]));
      await prepareContext(first, side.origin, { storeRefusal: true });
      await signIn(first, side.origin, viewer, credentials);
      const storageState = await first.storageState();

      side.contexts.push(first);
      side.pages.set(pageKey(viewer.key, viewports[0].name), await first.newPage());
      for (const viewport of viewports.slice(1)) {
        const context = await browser.newContext(
          contextOptions(viewport, { storageState }),
        );
        await prepareContext(context, side.origin, { storeRefusal: true });
        side.contexts.push(context);
        side.pages.set(pageKey(viewer.key, viewport.name), await context.newPage());
      }
    }
  }

  const shootOn = (side, shot) =>
    signedOut
      ? shootSignedOut(browser, shot, side.origin)
      : shoot(side.pages.get(pageKey(shot.viewer.key, shot.viewport)), shot, side.origin);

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
        await writeCaptioned(
          failurePng,
          shot.scale,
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
 * button that opens a sheet sliding in from below, a form, a delete button, and
 * the consent banner a signed-out run must answer. `variant` is the only
 * difference between the before and the after server.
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
  <button type="button" id="delete">Delete thing</button>
  <form id="form"><input name="q" value="x"> <button>Go</button></form>
  <p id="sent" hidden>Form sent</p>
  <p><input type="checkbox" id="photos" aria-label="Show photos"></p>
  <p id="photos-shown" hidden>Photos shown</p>
  <p><label id="wrap">Newsletter <input type="checkbox" id="newsletter"></label></p>
  <div id="panel" style="display: inline-block; padding: 20px 40px; border: 1px solid">
    <form id="panel-form"><button>Next</button></form>
  </div>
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
  // The mark answerBanner waits for before pressing the button: here, there is
  // no React to put it there.
  document.getElementById("reject")["__reactFiber$selftest"] = true;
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
  document.getElementById("delete").onclick = () => { document.title = "deleted"; };
  document.getElementById("form").onsubmit = (event) => {
    event.preventDefault();
    document.getElementById("sent").hidden = false;
  };
  document.getElementById("panel-form").onsubmit = (event) => event.preventDefault();
  document.getElementById("photos").onchange = (event) => {
    document.getElementById("photos-shown").hidden = !event.target.checked;
  };
</script></body></html>`;
}

function serveStandIn(variant) {
  const server = http.createServer((request, response) => {
    const locale = new URL(request.url, "http://x").pathname.split("/")[1] || "en";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(standInPage(KNOWN_LOCALES.includes(locale) ? locale : "en", variant));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }),
    );
  });
}

const SELFTEST_PRESET = {
  title: "Preview export — self-test",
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
      label: "Steps and the write guard",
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
          slug: "submit-allowed",
          label: "Form sent",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [
            { click: { role: "button", name: "Go" }, allowWrite: true },
            // A function, so the self-test resolves that form of text too.
            { waitFor: { text: () => "Form sent" } },
          ],
        },
        {
          slug: "submit-refused",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [{ click: { role: "button", name: "Go" } }],
        },
        {
          slug: "delete-refused",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [{ click: { text: "Delete thing" } }],
        },
        {
          slug: "enter-refused",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [{ press: "Enter", on: { selector: "#form input" } }],
        },
        {
          slug: "numpad-enter-refused",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [{ press: "NumpadEnter", on: { selector: "#form input" } }],
        },
        {
          slug: "checkbox-refused",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [{ click: { role: "checkbox", name: "Show photos" } }],
        },
        {
          slug: "label-refused",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [{ click: { selector: "#wrap" } }],
        },
        {
          // The container is judged by what is under its middle: the form's
          // submit button.
          slug: "container-refused",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [{ click: { selector: "#panel" } }],
        },
        {
          slug: "checkbox-allowed",
          label: "Photos shown",
          route: "/form",
          locales: ["en"],
          viewports: ["desktop"],
          steps: [
            { click: { role: "checkbox", name: "Show photos" }, allowWrite: true },
            { waitFor: { text: "Photos shown" } },
          ],
        },
      ],
    },
  ],
};

/** The shots the self-test expects the write guard to refuse, and by which rule. */
const EXPECTED_REFUSALS = {
  "submit-refused": /rule: submit/,
  "delete-refused": /rule: word/,
  "enter-refused": /rule: form-key/,
  "numpad-enter-refused": /rule: form-key/,
  "checkbox-refused": /rule: toggle/,
  "label-refused": /rule: toggle/,
  "container-refused": /rule: submit/,
};

/**
 * The real run, end to end, on stand-in pages — no app and no login.
 *
 * It exercises what a run does that a unit test cannot: focus landing under a
 * measured sticky header, a sheet photographed after its animation, per-entry
 * locales narrowing the run, the write guard refusing at run time and letting
 * an `allowWrite` step through, the output layout with and without
 * `--composite`, and a before/after join. It drives the same `run()` a preset
 * does, signed out, so it needs no credentials; the signed-in path is the one
 * part it cannot reach.
 */
async function selftest(dir) {
  // Only what the self-test itself writes: `--out` may name a folder holding
  // anything else.
  for (const sub of ["run", "before-after"]) {
    rmSync(path.join(dir, sub), { recursive: true, force: true });
  }
  const problems = [];
  const check = (ok, message) => {
    if (!ok) problems.push(message);
  };

  // A key that types or fires a shortcut is refused when the plan is read, so
  // it never reaches a run: asked of the parser directly.
  try {
    stepsOf({ slug: "key-refused", steps: [{ press: "a", on: { selector: "#form input" } }] });
    check(false, 'press "a" was not refused when the plan was read');
  } catch (error) {
    check(/needs allowWrite: true/.test(error.message), `press "a" was refused for the wrong reason: ${error.message}`);
  }
  const before = await serveStandIn("before");
  const after = await serveStandIn("after");
  const locales = ["en", "fi"];
  try {
    const main = await run({
      preset: SELFTEST_PRESET,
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

    // The write guard: each refusal by its rule, and the allowed writes run —
    // signed out against loopback, where a write is disposable.
    for (const slug of ["submit-allowed", "checkbox-allowed"]) {
      const [allowed] = bySlug(slug);
      check(allowed?.state === "ok", `the allowWrite step of ${slug} failed: ${allowed?.error}`);
    }
    for (const [slug, rule] of Object.entries(EXPECTED_REFUSALS)) {
      const [r] = bySlug(slug);
      check(r?.state === "failed" && rule.test(r.error), `${slug} was not refused by ${rule}: ${r?.state} ${r?.error ?? ""}`);
    }
    const unexpected = main.results.filter(
      (r) => r.state === "failed" && !Object.hasOwn(EXPECTED_REFUSALS, r.slug),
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
      const strip = height - viewportNamed(r.viewport).height * r.scale;
      const minStrip = Math.round((2 * STRIP.pad + STRIP.gap + 2 * STRIP.line) * r.scale);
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
      COMPOSITE ? jpgs.length === 2 : jpgs.length === 0,
      `${jpgs.length} composites with --composite ${COMPOSITE ? "on" : "off"}`,
    );

    // Before/after: every capture on both servers, joined under one strip.
    const ba = await run({
      preset: SELFTEST_PRESET,
      presetName: "selftest",
      origins: [before.origin, after.origin],
      locales: ["en"],
      viewports: ALL_VIEWPORTS,
      only: ["focus"],
      composite: false,
      out: path.join(dir, "before-after"),
    });
    check(ba.results.length === 2, `before/after made ${ba.results.length} pairs, expected 2`);
    for (const r of ba.results) {
      check(r.state === "ok", `before/after ${r.viewport} failed: ${r.error}`);
      if (r.state !== "ok") continue;
      const joined = await sharp(path.join(ba.out, r.file)).metadata();
      const [a, b] = await Promise.all(r.parts.map((p) => sharp(p).metadata()));
      const { strip } = r.joined;
      // Two rows: the caption, then the Before and After labels.
      const minStrip = Math.round((2 * STRIP.pad + STRIP.gap + 2 * STRIP.line) * r.scale);
      check(strip >= minStrip, `before/after ${r.viewport}: a ${strip}px strip, expected two rows (≥ ${minStrip}px)`);
      check(
        joined.width === a.width + b.width && joined.height === strip + Math.max(a.height, b.height),
        `before/after ${r.viewport}: ${joined.width}×${joined.height}, expected ` +
          `${a.width + b.width}×${strip + Math.max(a.height, b.height)}`,
      );
      check(r.caption.endsWith("(before / after)"), `before/after caption is "${r.caption}"`);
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

/**
 * A run never writes into another run's folder. The dated name is the one a
 * reader wants; a second run on the same day takes `-2`, `-3` and so on rather
 * than overwriting pictures somebody may already be reviewing.
 */
function freshOutputDir() {
  const root = outputDir(import.meta.url, "preview-export");
  if (SELFTEST) return path.join(root, "selftest");
  const base = path.join(root, `${PRESET_NAME}-${DATE}`);
  if (!existsSync(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!existsSync(candidate)) return candidate;
  }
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
const preset = await loadPreset();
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
