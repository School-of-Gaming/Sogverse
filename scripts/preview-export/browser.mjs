/**
 * What `export.mjs` (screenshots) and `scripts/preview-record/record.mjs`
 * (screen recordings) both do against a running server: read the message
 * catalogue, ask the server which backend it runs against, sign a viewer in,
 * store the consent refusal, and find a target on the page.
 *
 * Unlike `lib.mjs`, which is pure, everything here touches the disk, the
 * network or a browser. Each refusal is a thrown `Error` whose message is the
 * sentence the caller prints; the caller decides whether it ends the run.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import {
  assertPinVerified,
  assertProbeLanding,
  describeTarget,
  isLoopbackHost,
  pickGamer,
  resolveStack,
  stackFromSupabaseOrigin,
  supabaseOriginFromCsp,
  VIEWER_PROBE,
} from "./lib.mjs";

export const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

/** Load .env.local without clobbering the shell — the shell always wins. */
export function loadEnvLocal() {
  const p = path.join(REPO_ROOT, ".env.local");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

/** Every locale the app has a catalogue for — what `--locales` and `locales` may name. */
export const KNOWN_LOCALES = readdirSync(path.join(REPO_ROOT, "messages"), {
  withFileTypes: true,
})
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

/**
 * One namespace of a locale's catalogue, parsed once and kept: a run resolves
 * every target's text up front, in every locale it covers, and reads the same
 * few files over and over.
 */
const catalogue = new Map();

export function readNamespace(locale, namespace) {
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
 * A run never writes into another run's folder. The dated name is the one a
 * reader wants; a second run on the same day takes `-2`, `-3` and so on rather
 * than overwriting files somebody may already be reviewing.
 */
export function freshRunDir(root, name) {
  const base = path.join(root, `${name}-${new Date().toISOString().slice(0, 10)}`);
  if (!existsSync(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!existsSync(candidate)) return candidate;
  }
}

export function gitMeta() {
  const git = (...args) => {
    try {
      return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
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
// Sign-in
// ---------------------------------------------------------------------------

/**
 * Which database the server at `base` runs against — asked of the server
 * itself, because the checkout this tool runs from need not be the one serving.
 * `lib.mjs` reads the answer off the CSP header every page is sent with.
 * `stackFlag` is `--stack`, which only answers when the server cannot say.
 */
export async function detectStack(base, stackFlag) {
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
    throw new Error(
      `Nothing answered at ${base} (${error.code ?? error.message}).\n  Is the server up?`,
    );
  }
  const origin = supabaseOriginFromCsp(csp);
  // A hosted origin is staging only if it is `SUPABASE_PROJECT_REF`'s project,
  // which `.env.local` holds; a local stack needs nothing from the file.
  if (origin && !isLoopbackHost(new URL(origin).hostname)) loadEnvLocal();
  return resolveStack(
    stackFromSupabaseOrigin(origin, process.env.SUPABASE_PROJECT_REF),
    stackFlag,
  );
}

/** The app's PIN-unlock cookie, as `src/lib/pin-session.ts` names it. */
const PIN_COOKIE = "sog_pin_verified";

/** A Supabase session cookie's name, chunked or not. */
export const SESSION_COOKIE = /^sb-.*auth-token/;

/**
 * The Supabase session cookie's value in this context, its chunks joined, or
 * `null` — compared before and after a switch to prove the session changed.
 */
async function sessionToken(context, base) {
  const chunks = (await context.cookies(base))
    .filter((c) => SESSION_COOKIE.test(c.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  return chunks.length > 0 ? chunks.map((c) => c.value).join("") : null;
}

/**
 * Sign one viewer in through the real login form, then make it the viewer the
 * entry asked for: a parent is PIN-unlocked, and a gamer is that parent
 * switched into a child's session — the two calls the app's own PIN gate and
 * profile switcher make.
 */
export async function signIn(context, base, viewer, { email, password, pin, source }) {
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
      throw new Error(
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
    if (jar.some((c) => SESSION_COOKIE.test(c.name))) {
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
    throw new Error(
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
    assertPinVerified(viewer.key, unlocked.status, unlocked.json, source);
    const jar = await context.cookies(base);
    if (!jar.some((c) => c.name === PIN_COOKIE)) {
      throw new Error(
        `The PIN unlock for ${viewer.key} was accepted, but its ${PIN_COOKIE} ` +
          `cookie never reached the browser.`,
      );
    }
  }

  if (viewer.role === "gamer") {
    const family = await call("/api/family/list", null);
    const gamer = pickGamer(family.json?.family ?? [], viewer.gamer);
    const before = await sessionToken(context, base);
    const switched = await call("/api/auth/switch-account", { userId: gamer.id });
    if (switched.status !== 200) {
      throw new Error(
        `Switching into ${gamer.first_name}'s session failed (HTTP ${switched.status}).`,
      );
    }
    const after = await sessionToken(context, base);
    if (!after || after === before) {
      throw new Error(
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
    throw new Error(
      `${error.message}\n` +
        (message ? `  The login form said: ${message.trim()}\n` : "") +
        `  Check ${source}, and that the account has the ${viewer.role} role.`,
    );
  }
}

/**
 * The consent banner, in a signed-in run, answered by a stored refusal so it
 * never mounts. It is a fixed overlay pinned to the bottom of the viewport, and
 * at a phone width it covers most of the page; answering it by clicking would
 * be a click per context and a race against hydration on every one. A
 * *refusal*, because it is both the smaller consent to fake and the one that
 * loads no third-party script.
 */
export async function storeConsentRefusal(context, base) {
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

// ---------------------------------------------------------------------------
// Targets on the page
// ---------------------------------------------------------------------------

/** How long a target is given to appear: a step that navigated may be waiting on a cold dev compile. */
export const TARGET_TIMEOUT = 30_000;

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
export function perceivable(page, target) {
  return locatorOf(page, target)
    .filter({ visible: true })
    .and(page.locator(":not([inert], [inert] *)"));
}

/**
 * The one visible element a target names, waiting for it to appear.
 *
 * **Exactly one, never the first of several.** A target that matches two
 * elements is a file that cannot say which it means, and the first in
 * document order is a guess that silently photographs or clicks the wrong
 * thing the day the page gains a second match. So several is a failure that
 * names the count, the same as none.
 */
export async function resolveOne(page, target, what, timeout = TARGET_TIMEOUT) {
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
export async function resolveNone(page, target, what, timeout = TARGET_TIMEOUT) {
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
export async function whenHydrated(locator, what) {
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
