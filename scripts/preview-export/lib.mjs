/**
 * The decisions `export.mjs` makes before a browser starts — which origins a
 * signed-in run may point at, what backend the server at `--base` runs
 * against, who views each entry, and which account that viewer signs in as —
 * plus the shape of what each entry asks the browser to do (its capture,
 * targets, steps and locales) and the write guard every click passes.
 *
 * Kept apart from the runner, and pure, so the guards that stand between a
 * password and the wrong server are proven by unit tests rather than by a run
 * that happened to go the right way. Each one throws an `Error` whose message is
 * the sentence the runner prints; nothing here reads the environment, the disk
 * or the network on its own.
 */

/**
 * The hosts a **signed-in** run may point a browser at — **loopback only, and
 * there is no override flag.**
 *
 * A signed-in run types a real password into the login form at whatever
 * `--base` names, so that one flag decides who receives a working credential. A
 * typo, a URL pasted out of a chat message or a copied command line is all it
 * would take to hand it to a stranger's server, and the person running it would
 * see nothing but an ordinary sign-in failure afterwards. A deployed origin, if
 * one is ever wanted for a signed-in run, is added here as a literal — never as
 * a flag, an environment variable, or a suffix pattern, since anyone can
 * register a hostname that ends the right way.
 *
 * **A signed-out run is not held to it, because the reason does not reach it**:
 * it reads no credential and types nothing, so the worst a wrong `--base` can do
 * is photograph the wrong site.
 */
export const ALLOWED_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The URL's hostname as `URL` reports it — `[::1]` keeps its brackets. */
export const isLoopbackHost = (hostname) => ALLOWED_HOSTS.includes(hostname);

/** `--base` as an origin, or the reason it cannot be one for this run. */
export function resolveBase(raw, signedOut) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(
      `--base is not a URL: ${raw}\n  Expected something like http://localhost:3005`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `--base must be http or https, not "${parsed.protocol}" (${raw}).`,
    );
  }
  if (!signedOut && !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      `--base points at "${parsed.hostname}", which is not a local dev server\n` +
        `  (allowed: ${ALLOWED_HOSTS.join(", ")}, on any port).\n` +
        `  This preset signs in with a real password, so it only ever types it\n` +
        `  into a server on this machine. There is no override flag.`,
    );
  }
  return parsed.origin;
}

// ---------------------------------------------------------------------------
// Which backend the server runs against
// ---------------------------------------------------------------------------

/**
 * The Supabase origin a server is configured with, read off the
 * `Content-Security-Policy` header it sends with every page.
 *
 * **Asking the server, not a checkout.** The tool may run from one checkout
 * while `--base` is served by another, so the only file that knows which
 * database the server talks to is one the tool may not be able to see. The CSP
 * says it out loud: its `connect-src` names the configured Supabase origin in
 * the slot straight after `'self'` — `http://127.0.0.1:<port>` on a local
 * stack, `https://<ref>.supabase.co` on a hosted project. Only that slot is
 * read: the third-party hosts further along are concrete URLs too, and a
 * server without the variable set puts the wildcard `https://*.supabase.co`
 * in the slot instead, which is reported as "cannot tell" rather than guessed
 * at.
 */
export function supabaseOriginFromCsp(csp) {
  if (!csp) return null;
  const directive = csp
    .split(";")
    .map((d) => d.trim().split(/\s+/))
    .find((tokens) => tokens[0] === "connect-src");
  if (!directive || directive[1] !== "'self'") return null;
  const token = directive[2];
  if (!token || !/^https?:\/\//.test(token) || token.includes("*")) return null;
  try {
    return new URL(token).origin;
  } catch {
    return null;
  }
}

/**
 * `"local"` — a stack on this machine, which carries the rich seed's accounts;
 * `"staging"` — the staging project, whose accounts `.env.local` holds; `null`
 * — the header named no origin, and the run needs `--stack`. Any other origin
 * is refused.
 *
 * **Staging is a verified match, never a guess from the domain.** Every hosted
 * project lives under `supabase.co`, production included, so the domain alone
 * would hand the staging admin's password to a server pointed at production.
 * `SUPABASE_PROJECT_REF` is staging by this repo's convention (production has
 * its own variable), so only `https://<that ref>.supabase.co` is staging; any
 * other project, or no ref to compare with, is refused.
 *
 * **An origin the header names but no rule recognises is refused, not left
 * open.** `--stack` answers only a server that said nothing; one that names a
 * backend this tool has no accounts for has said where its login form posts,
 * and no flag should send a password there.
 */
export function stackFromSupabaseOrigin(origin, stagingRef) {
  if (!origin) return null;
  const { protocol, hostname } = new URL(origin);
  if (isLoopbackHost(hostname)) return "local";
  if (protocol === "https:" && hostname.endsWith(".supabase.co")) {
    if (!stagingRef) {
      throw new Error(
        `The server runs against ${origin}, and SUPABASE_PROJECT_REF is not set\n` +
          "  (.env.local or the environment), so there is no staging project to\n" +
          "  check it against. Refusing to type a staging password into it.",
      );
    }
    if (hostname === `${stagingRef}.supabase.co`) return "staging";
    throw new Error(
      `The server runs against ${origin}, which is not the staging project\n` +
        `  (SUPABASE_PROJECT_REF, ${stagingRef}.supabase.co). Refusing to sign in:\n` +
        "  this tool only has accounts for a local stack and staging.",
    );
  }
  throw new Error(
    `The server runs against ${origin}, which is neither a local stack nor a\n` +
      "  hosted Supabase project. Refusing to sign in; --stack cannot override it.",
  );
}

export const STACKS = ["local", "staging"];

/**
 * What the run signs in against: the detected stack, or `--stack` when the
 * server's header could not say.
 *
 * **The flag never overrides a detection.** Its job is to answer a question the
 * server left open; a flag that disagrees with what the server says would type
 * one backend's password into the other's login form, so the disagreement is
 * the error.
 *
 * **The flag can only say `local`.** Staging is the server's verified answer —
 * its origin matched against `SUPABASE_PROJECT_REF` — and a server that names
 * no origin leaves nothing to verify, so `--stack staging` would be a guess
 * with the staging password riding on it. The seed's password is throwaway,
 * so `--stack local` costs nothing if it is wrong.
 */
export function resolveStack(detected, flag) {
  if (flag !== undefined && !STACKS.includes(flag)) {
    throw new Error(`--stack must be one of ${STACKS.join(", ")}, not "${flag}".`);
  }
  if (!detected && flag === "staging") {
    throw new Error(
      "--stack staging cannot stand in for the server: staging is only signed in\n" +
        "  to once the server's Supabase origin is checked against\n" +
        "  SUPABASE_PROJECT_REF, and its Content-Security-Policy names none.\n" +
        "  Set NEXT_PUBLIC_SUPABASE_URL for that server, or pass --stack local.",
    );
  }
  if (detected && flag && detected !== flag) {
    throw new Error(
      `--stack ${flag} disagrees with the server, which runs against ${
        detected === "local" ? "a local Supabase stack" : "hosted Supabase (staging)"
      }.\n  Drop the flag; it only answers when the server cannot say.`,
    );
  }
  const stack = detected ?? flag;
  if (!stack) {
    throw new Error(
      "Could not tell whether the server at --base runs against a local stack or\n" +
        "  staging: its Content-Security-Policy names no Supabase origin.\n" +
        "  Pass --stack local, or set NEXT_PUBLIC_SUPABASE_URL for that server\n" +
        "  so staging can be verified.",
    );
  }
  return stack;
}

// ---------------------------------------------------------------------------
// Who views an entry
// ---------------------------------------------------------------------------

export const ROLES = ["admin", "parent", "gamer", "gedu"];

/**
 * An entry's viewer: `entry.viewer`, else the preset's `viewer`, else `admin`.
 *
 * Written `"admin"`, `"parent"`, `"gedu"`, `"gamer"` (the parent's first gamer)
 * or `"gamer:<first name>"`. A signed-out preset has no viewer — every shot is a
 * first visit — so naming one there is refused rather than ignored.
 */
export function viewerOf(entry, preset) {
  const raw = entry.viewer ?? preset.viewer;
  if (preset.signedOut === true) {
    if (raw !== undefined) {
      throw new Error(
        `Entry "${entry.slug}" names viewer "${raw}" in a signed-out preset, ` +
          `where every shot is a first visit by nobody.`,
      );
    }
    return null;
  }
  const value = raw ?? "admin";
  const [role, ...rest] = String(value).split(":");
  const gamer = rest.join(":").trim() || null;
  if (!ROLES.includes(role) || (gamer && role !== "gamer")) {
    throw new Error(
      `Entry "${entry.slug}" names viewer "${value}"; expected one of ` +
        `${ROLES.join(", ")}, or gamer:<first name>.`,
    );
  }
  return { role, gamer, key: gamer ? `${role}:${gamer}` : role };
}

/**
 * Each viewer's sign-in on a local stack — the rich seed's accounts, all on the
 * password `password`. A gamer is reached through the parent, the way a family
 * hands a child the device, so it signs in as the parent.
 */
const SEED_PASSWORD = "password";
const SEED_ACCOUNTS = {
  admin: { email: "admin@example.com" },
  parent: { email: "parent@example.com", pin: "1111" },
  gamer: { email: "parent@example.com", pin: "1111" },
  gedu: { email: "gedu@example.com" },
};

/**
 * Staging's sign-ins, by the `.env.local` variables that hold them. There is no
 * staging educator account, so a gedu viewer against staging has none.
 */
const STAGING_VARS = {
  admin: { email: "STAGING_ADMIN_EMAIL", password: "STAGING_ADMIN_PASSWORD" },
  parent: {
    email: "STAGING_PARENT_EMAIL",
    password: "STAGING_PARENT_PASSWORD",
    pin: "STAGING_PARENT_PIN",
  },
  gedu: null,
};
STAGING_VARS.gamer = STAGING_VARS.parent;

/**
 * The account a viewer signs in with, or why there is none.
 *
 * **The base is checked again here, against the credential it is about to
 * receive.** A signed-in run only ever reaches this with a loopback base, but
 * the check costs one line and is the last thing between a password and a
 * stranger's server — so the function that hands a password out refuses to hand
 * it out for any other host, rather than trusting its caller did.
 *
 * Which password is chosen follows from `stack` and nothing else: the seed's
 * password goes only to a server running against a local stack, and the
 * staging password only to one running against staging.
 *
 * `source` is how an error names the account without printing a value.
 */
export function credentialsFor(role, stack, baseHostname, env) {
  if (!isLoopbackHost(baseHostname)) {
    throw new Error(
      `Refusing to sign in at "${baseHostname}": a signed-in run only types a ` +
        `password into a server on this machine.`,
    );
  }
  if (stack === "local") {
    const seed = SEED_ACCOUNTS[role];
    return {
      email: seed.email,
      password: SEED_PASSWORD,
      pin: seed.pin ?? null,
      source: `the rich seed's ${seed.email}`,
    };
  }
  if (stack !== "staging") throw new Error(`Unknown stack "${stack}".`);
  const vars = STAGING_VARS[role];
  if (!vars) {
    throw new Error(
      `The ${role} viewer has no staging account: there are no staging ` +
        `credentials for that role. Shoot it against a server running on a ` +
        `local stack (npm run db -- up), whose rich seed has one.`,
    );
  }
  const missing = Object.values(vars).filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(
      `The ${role} viewer against staging needs ${missing.join(", ")} in ` +
        `.env.local (or the environment).`,
    );
  }
  return {
    email: env[vars.email],
    password: env[vars.password],
    pin: vars.pin ? env[vars.pin] : null,
    source: Object.values(vars).join(" / "),
  };
}

/**
 * The gamer a `gamer` viewer switches into, from `GET /api/family/list`'s
 * `family`: the one with that first name, or the first gamer listed.
 */
export function pickGamer(family, name) {
  const gamers = family.filter((m) => m.role === "gamer");
  const found = name
    ? gamers.find((m) => m.first_name.toLowerCase() === name.toLowerCase())
    : gamers[0];
  if (!found) {
    throw new Error(
      name
        ? `The parent has no gamer named "${name}" (has: ${
            gamers.map((m) => m.first_name).join(", ") || "none"
          }).`
        : "The parent has no gamers to switch into.",
    );
  }
  return found;
}

/**
 * The page a viewer's sign-in is proven on: a page only that role is let into,
 * so landing anywhere else — the login form, the PIN gate, another role's
 * dashboard — means the sign-in did not produce the viewer the run asked for.
 */
export const VIEWER_PROBE = {
  admin: "/preview/products/consumer-club",
  parent: "/parent",
  gamer: "/gamer",
  gedu: "/gedu",
};

/**
 * Refuses a `POST /api/auth/pin/verify` answer that did not unlock the session.
 * A wrong PIN is not an HTTP error there — the route answers it `200
 * { verified: false }` — so only `verified === true` counts.
 */
export function assertPinVerified(viewerKey, status, json, source) {
  if (status === 200 && json?.verified === true) return;
  throw new Error(
    status === 200
      ? `The PIN unlock for ${viewerKey} was refused: the server says the PIN ` +
          `is wrong. Check ${source}.`
      : `The PIN unlock for ${viewerKey} failed (HTTP ${status}). Check ${source}.`,
  );
}

/**
 * The pages the proxy bounces a viewer it will not let through to — the login
 * form, and a PIN-locked parent's unlock gate. Neither slug is translated, so
 * in every locale they are these paths under the request's own `/{locale}`.
 */
export const GATES = {
  "/login": "the login page",
  "/parent/unlock": "the PIN unlock gate",
};

/** Which gate a pathname is, with or without its locale prefix, or `null`. */
export function gateOf(pathname) {
  const path = pathname.replace(/\/$/, "");
  return (
    Object.keys(GATES).find(
      (gate) => path === gate || path.replace(/^\/[a-z]{2,3}\//, "/") === gate,
    ) ?? null
  );
}

/**
 * Refuses the landing of a viewer's sign-in probe unless it is the probe page
 * itself. A parent probed at `/parent` and sent to `/parent/unlock` lands
 * *under* the probe path, so a prefix match takes the PIN gate for success.
 */
export function assertProbeLanding(viewerKey, probe, landed) {
  const gate = gateOf(landed);
  if (gate || landed.replace(/\/$/, "") !== probe) {
    throw new Error(
      `Sign-in as ${viewerKey} did not hold — ${probe} sent it to ` +
        (gate ? `${GATES[gate]} (${landed}).` : `${landed}.`),
    );
  }
}

/**
 * Why a shot landed somewhere it did not ask for, or `null`. A shot bounced to
 * a gate photographed the gate, so it fails by name; a shot whose own URL is
 * that gate is the gate on purpose.
 */
export function shotLandingError(requested, landed) {
  const gate = gateOf(landed);
  if (!gate || gateOf(requested) === gate) return null;
  return `landed on ${GATES[gate]} (${landed}) instead of ${requested}`;
}

/**
 * The viewport names an entry narrows the run to, or `null` when it names none.
 * A misspelt name matches nothing and would drop the entry from the run without
 * a word, so an unknown one is refused.
 */
export function viewportsOf(entry, known) {
  if (entry.viewports === undefined) return null;
  const names = Array.isArray(entry.viewports) ? entry.viewports : [];
  const unknown = names.filter((n) => !known.includes(n));
  if (names.length === 0 || unknown.length > 0) {
    throw new Error(
      `Entry "${entry.slug}" names viewports ${JSON.stringify(entry.viewports)}; ` +
        `expected a list of ${known.join(", ")}.`,
    );
  }
  return names;
}

/**
 * The locale codes an entry (or the preset, for entries naming none) narrows
 * the run to, or `null` when neither names any. The same shape and the same
 * reason as `viewportsOf`: a misspelt code matches nothing and would drop the
 * entry from the run without a word, so an unknown one is refused.
 */
export function localesOf(entry, preset, known) {
  const own = entry.locales !== undefined;
  const raw = own ? entry.locales : preset.locales;
  if (raw === undefined) return null;
  const names = Array.isArray(raw) ? raw : [];
  const unknown = names.filter((n) => !known.includes(n));
  if (names.length === 0 || unknown.length > 0) {
    throw new Error(
      `${own ? `Entry "${entry.slug}"` : "The preset"} names locales ` +
        `${JSON.stringify(raw)}; expected a list of ${known.join(", ")}.`,
    );
  }
  return names;
}

// ---------------------------------------------------------------------------
// What an entry asks the browser to do
// ---------------------------------------------------------------------------

/**
 * `"viewport"` — the screen as the device shows it, the default because it is
 * what a reader of the picture is being asked about; `"page"` — the whole
 * document, top to bottom, which is what a Slack sheet of a long page wants.
 */
export const CAPTURE_MODES = ["viewport", "page"];

export function captureOf(entry) {
  const capture = entry.capture ?? "viewport";
  if (!CAPTURE_MODES.includes(capture)) {
    throw new Error(
      `Entry "${entry.slug}" sets capture ${show(entry.capture)}; expected ` +
        `"viewport" (the default: the screen as the device shows it) or "page" ` +
        `(the whole document).`,
    );
  }
  return capture;
}

const show = (value) =>
  typeof value === "function" ? "a function" : (JSON.stringify(value) ?? String(value));

/**
 * The roles a `{ role }` target may name — WAI-ARIA 1.2's, which is what
 * Playwright's `getByRole` accepts. Checked before a browser starts, so a typo
 * is a refusal naming the entry rather than a failure in the middle of a run.
 */
export const ARIA_ROLES = [
  "alert", "alertdialog", "application", "article", "banner", "blockquote",
  "button", "caption", "cell", "checkbox", "code", "columnheader", "combobox",
  "complementary", "contentinfo", "definition", "deletion", "dialog",
  "directory", "document", "emphasis", "feed", "figure", "form", "generic",
  "grid", "gridcell", "group", "heading", "img", "insertion", "link", "list",
  "listbox", "listitem", "log", "main", "marquee", "math", "meter", "menu",
  "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "navigation",
  "none", "note", "option", "paragraph", "presentation", "progressbar", "radio",
  "radiogroup", "region", "row", "rowgroup", "rowheader", "scrollbar", "search",
  "searchbox", "separator", "slider", "spinbutton", "status", "strong",
  "subscript", "superscript", "switch", "tab", "table", "tablist", "tabpanel",
  "term", "textbox", "time", "timer", "toolbar", "tooltip", "tree", "treegrid",
  "treeitem",
];

const TARGET_KINDS = ["selector", "text", "role"];

const TARGET_HELP =
  'A target is one of { selector: "css" }, { text: T } or { role, name?: T }, ' +
  'where T is a string, a function (locale) => string, or { message: "namespace.key" }.';

/** A message key: a namespace file under `messages/<locale>/`, then a path into it. */
const isMessageKey = (key) => {
  const parts = key.split(".");
  return parts.length >= 2 && parts.every((part) => /^[\w-]+$/.test(part));
};

function parseText(value, where, field) {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "function") return value;
  if (
    value !== null &&
    typeof value === "object" &&
    Object.keys(value).length === 1 &&
    typeof value.message === "string" &&
    isMessageKey(value.message)
  ) {
    return { message: value.message };
  }
  throw new Error(
    `${where}: its ${field} is ${show(value)}, which is not a non-empty string, ` +
      `a function (locale) => string, or { message: "namespace.key" }.`,
  );
}

/**
 * A target as an entry wrote it, checked for shape — one kind, no stray keys,
 * a known role — before any browser starts. `where` names the entry and the
 * field, so the refusal says which one.
 */
export function parseTarget(raw, where) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${where} is ${show(raw)}, not a target. ${TARGET_HELP}`);
  }
  const keys = Object.keys(raw);
  const kinds = keys.filter((k) => TARGET_KINDS.includes(k));
  if (kinds.length !== 1) {
    throw new Error(
      `${where} names ${kinds.length === 0 ? "no target kind" : kinds.join(" and ")}; ` +
        `expected exactly one. ${TARGET_HELP}`,
    );
  }
  const kind = kinds[0];
  const allowed = kind === "role" ? ["role", "name"] : [kind];
  const stray = keys.filter((k) => !allowed.includes(k));
  if (stray.length > 0) {
    throw new Error(`${where} has ${stray.join(", ")}, which a ${kind} target does not take.`);
  }
  if (kind === "selector") {
    if (typeof raw.selector !== "string" || raw.selector.trim() === "") {
      throw new Error(`${where}: its selector is ${show(raw.selector)}; expected a CSS selector.`);
    }
    return { selector: raw.selector };
  }
  if (kind === "text") return { text: parseText(raw.text, where, "text") };
  if (!ARIA_ROLES.includes(raw.role)) {
    throw new Error(`${where}: role ${show(raw.role)} is not an ARIA role.`);
  }
  return raw.name === undefined
    ? { role: raw.role }
    : { role: raw.role, name: parseText(raw.name, where, "name") };
}

/**
 * Where a locale's missing key is looked up instead, as the app does it: the
 * Klingon catalogue is laid over English, and every other locale is complete,
 * so a key missing there is a mistake and fails by name.
 */
const FALLBACK_LOCALE = { tlh: "en" };

/**
 * A message's text in a locale, read through `readNamespace(locale, namespace)`
 * (the parsed `messages/<locale>/<namespace>.json`, or `undefined`). A message
 * that takes arguments or carries markup has no one text a page renders, so it
 * is refused rather than matched against something the page never shows.
 */
export function messageText(key, locale, readNamespace, where) {
  const [namespace, ...keyPath] = key.split(".");
  const lookup = (l) =>
    keyPath.reduce(
      (node, part) =>
        node !== null && typeof node === "object" && Object.hasOwn(node, part)
          ? node[part]
          : undefined,
      readNamespace(l, namespace),
    );
  let text = lookup(locale);
  if (text === undefined && Object.hasOwn(FALLBACK_LOCALE, locale)) {
    text = lookup(FALLBACK_LOCALE[locale]);
  }
  if (typeof text !== "string") {
    throw new Error(
      `${where}: message ${key} has no ${locale} text ` +
        `(messages/${locale}/${namespace}.json).`,
    );
  }
  if (/[{<]/.test(text)) {
    throw new Error(
      `${where}: message ${key} in ${locale} takes arguments or markup ` +
        `(${JSON.stringify(text)}), so no one text matches it. Use a function instead.`,
    );
  }
  return text;
}

/** A target's text in one locale: a string as written, a function called, a message read. */
export function resolveText(value, locale, readNamespace, where) {
  if (typeof value === "string") return value;
  if (typeof value === "function") {
    const out = value(locale);
    if (typeof out !== "string" || out.trim() === "") {
      throw new Error(
        `${where}: its text function gave ${show(out)} for ${locale}; expected a non-empty string.`,
      );
    }
    return out;
  }
  return messageText(value.message, locale, readNamespace, where);
}

/** A parsed target with its text resolved for one locale — what the browser is handed. */
export function resolveTarget(target, locale, readNamespace, where) {
  if (target.text !== undefined) {
    return { text: resolveText(target.text, locale, readNamespace, where) };
  }
  if (target.name !== undefined) {
    return { role: target.role, name: resolveText(target.name, locale, readNamespace, where) };
  }
  return { ...target };
}

/** A resolved target in words, for the messages that name one. */
export function describeTarget(target) {
  if (target.selector !== undefined) return `selector ${target.selector}`;
  if (target.text !== undefined) return `text "${target.text}"`;
  return target.name === undefined
    ? `role ${target.role}`
    : `role ${target.role} named "${target.name}"`;
}

/**
 * An entry's `focus` target, or `null`. Focus scrolls the viewport so a
 * section sits under the pinned header, so it means nothing on a whole-page
 * capture, and nothing on a banner-up shot, which is the first screen.
 */
export function focusOf(entry, capture, banner) {
  if (entry.focus === undefined) return null;
  if (capture !== "viewport") {
    throw new Error(
      `Entry "${entry.slug}" sets focus on a "${capture}" capture. Focus scrolls ` +
        `the viewport to a section; a whole-page capture has no viewport to scroll.`,
    );
  }
  if (banner === "up") {
    throw new Error(
      `Entry "${entry.slug}" sets focus on a banner-up shot, which is the first ` +
        `screen and nothing else.`,
    );
  }
  return parseTarget(entry.focus, `Entry "${entry.slug}" focus`);
}

export const STEP_KINDS = ["click", "press", "waitFor"];
export const WAIT_STATES = ["visible", "hidden"];

/**
 * Keys that only move focus, scroll or close something. Matched as the whole
 * key string, modifiers included: `Control+Home` is not on the list. The
 * arrows and Home, End and the Page keys also step the value of a select, a
 * radio group or a slider, so on one of those they are judged as a write.
 */
const LEAVING_KEYS = ["Escape", "Tab", "Shift+Tab"];
const ARROW_KEYS = [
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown",
];
export const NAVIGATION_KEYS = [...LEAVING_KEYS, ...ARROW_KEYS];

/**
 * Keys that activate the focused element the way a click does, under any
 * modifiers. Playwright sends Enter for `NumpadEnter`, `\r` and `\n` too.
 */
const ACTIVATING_KEYS = ["Enter", "NumpadEnter", "\r", "\n", "Space", " "];

/**
 * What a `press` step's key does: `"activating"` (judged at run time like a
 * click on the focused element), `"arrow"` (judged at run time on whether the
 * focused control's value would step), `"leaving"` (Escape and Tab, never
 * judged), or `null` — a key that types or fires a shortcut, which only
 * `allowWrite` lets through.
 */
export function pressKind(key) {
  if (ACTIVATING_KEYS.includes(key.split("+").at(-1))) return "activating";
  if (ARROW_KEYS.includes(key)) return "arrow";
  return LEAVING_KEYS.includes(key) ? "leaving" : null;
}

function stepKeys(kind) {
  switch (kind) {
    case "click":
      return ["click", "allowWrite"];
    case "press":
      return ["press", "on", "allowWrite"];
    default:
      return ["waitFor", "state"];
  }
}

/**
 * An entry's `steps`, checked for shape before any browser starts. Steps are
 * numbered from 1 in every message, as a reader counts them in the preset.
 */
export function stepsOf(entry) {
  if (entry.steps === undefined) return [];
  if (!Array.isArray(entry.steps)) {
    throw new Error(`Entry "${entry.slug}" sets steps ${show(entry.steps)}; expected a list.`);
  }
  return entry.steps.map((raw, i) => {
    const where = `Entry "${entry.slug}" step ${i + 1}`;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`${where} is ${show(raw)}; expected { click }, { press } or { waitFor }.`);
    }
    const kinds = Object.keys(raw).filter((k) => STEP_KINDS.includes(k));
    if (kinds.length !== 1) {
      throw new Error(
        `${where} names ${kinds.length === 0 ? "no action" : kinds.join(" and ")}; ` +
          `expected exactly one of ${STEP_KINDS.join(", ")}.`,
      );
    }
    const kind = kinds[0];
    const stray = Object.keys(raw).filter((k) => !stepKeys(kind).includes(k));
    if (stray.length > 0) {
      throw new Error(`${where} has ${stray.join(", ")}, which a ${kind} step does not take.`);
    }
    if (raw.allowWrite !== undefined && raw.allowWrite !== true) {
      throw new Error(`${where}: allowWrite is true or absent, never ${show(raw.allowWrite)}.`);
    }
    const allowWrite = raw.allowWrite === true;
    if (kind === "click") {
      return { kind, target: parseTarget(raw.click, `${where}'s click`), allowWrite };
    }
    if (kind === "press") {
      if (typeof raw.press !== "string" || raw.press === "") {
        throw new Error(`${where}: press ${show(raw.press)} is not a key name.`);
      }
      if (pressKind(raw.press) === null && !allowWrite) {
        throw new Error(
          `${where}: press ${show(raw.press)} is neither a key that moves around ` +
            `(${NAVIGATION_KEYS.join(", ")}) nor Enter or Space, which are judged on ` +
            `the element they activate. Any other key can type into a field or fire a ` +
            `shortcut, so it needs allowWrite: true.`,
        );
      }
      return {
        kind,
        key: raw.press,
        on: raw.on === undefined ? null : parseTarget(raw.on, `${where}'s on`),
        allowWrite,
      };
    }
    const state = raw.state ?? "visible";
    if (!WAIT_STATES.includes(state)) {
      throw new Error(`${where}: state ${show(raw.state)}; expected ${WAIT_STATES.join(" or ")}.`);
    }
    return { kind, target: parseTarget(raw.waitFor, `${where}'s waitFor`), state };
  });
}

// ---------------------------------------------------------------------------
// The write guard
// ---------------------------------------------------------------------------

/**
 * Words on a control that commit or destroy something, in the four review
 * languages. **A screenshot run never changes data**: it runs signed in as real
 * accounts against a real database, so a step that pressed Save, Delete or
 * Pay would be a write nobody reviewed, made by a tool whose job is to look.
 *
 * English, Swedish and French are matched as whole words or phrases; Finnish
 * is matched by stem at a word's start, because a Finnish verb carries its
 * endings on the stem (`Poista`, `Poistetaanko`). A false hit costs an
 * `allowWrite` on a step that did not need one; a miss costs a write, so the
 * list leans wide.
 */
const COMMITTING_WORDS = [
  // English
  "save", "submit", "confirm", "send", "pay", "buy", "purchase", "order",
  "checkout", "check out", "delete", "remove", "cancel", "archive",
  "unarchive", "publish", "unpublish", "approve", "accept", "decline",
  "reject", "refund", "enrol", "enroll", "register", "sign up", "subscribe",
  "unsubscribe", "switch", "move", "invite", "reset", "sign out", "log out",
  "logout", "leave", "end", "join", "book", "apply", "update", "transfer",
  "promote", "demote", "assign", "unassign", "withdraw", "restore", "upload",
  "mark",
  // Swedish
  "spara", "skicka", "bekräfta", "betala", "köp", "köpa", "beställ",
  "beställa", "ta bort", "radera", "avbryt", "arkivera", "publicera",
  "avpublicera", "godkänn", "acceptera", "avböj", "avvisa", "återbetala",
  "anmäl", "anmäla", "registrera", "prenumerera", "byt", "byta", "flytta",
  "bjud in", "återställ", "logga ut", "lämna", "avsluta", "gå med", "boka",
  "skicka in", "uppdatera", "ladda upp",
  // French
  "enregistrer", "soumettre", "valider", "confirmer", "envoyer", "payer",
  "acheter", "commander", "supprimer", "retirer", "annuler", "archiver",
  "désarchiver", "publier", "dépublier", "approuver", "accepter", "refuser",
  "rejeter", "rembourser", "inscrire", "s'inscrire", "abonner", "s'abonner",
  "désabonner", "changer", "déplacer", "inviter", "réinitialiser",
  "déconnecter", "se déconnecter", "déconnexion", "quitter", "terminer",
  "rejoindre", "réserver", "mettre à jour", "téléverser",
  // Finnish words too short to match as a stem ("peru" would catch "perus")
  "peru", "osta",
];

/**
 * Stems, never shorter than the word that would collide with them: `siirrä`
 * (move) and not `siirr`, which is also `siirry` (go to); no `lataa`, which is
 * download as often as upload.
 */
const FINNISH_STEMS = [
  "tallenn", "lähet", "poist", "peruut", "peruta", "vahvist", "maksa",
  "ostet", "tilaa", "julkai", "hyväksy", "hylkää", "hylätä", "ilmoittau",
  "rekisteröi", "kirjaudu ulos", "vaihda", "siirrä", "siirret", "kutsu",
  "nollaa", "arkistoi", "hyvit", "lopeta", "irtisano", "liity", "varaa",
  "päivitä",
];

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A space in a phrase matches any run of spaces or hyphens ("sign-up").
const phrase = (s) => escapeRegExp(s).replace(/ /g, "[\\s-]+");

// eslint-disable-next-line security/detect-non-literal-regexp -- built once from the fixed word list above, escaped, never from input
const WHOLE_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}])(${COMMITTING_WORDS.map(phrase).join("|")})(?![\\p{L}\\p{N}])`,
  "iu",
);
// eslint-disable-next-line security/detect-non-literal-regexp -- built once from the fixed stem list above, escaped, never from input
const STEM = new RegExp(`(?<![\\p{L}\\p{N}])(${FINNISH_STEMS.map(phrase).join("|")})`, "iu");

/** The committing word a label carries, or `null`. */
export function committingWord(label) {
  const text = String(label ?? "").normalize("NFC").replace(/[’ʼ]/g, "'");
  const match = WHOLE_WORD.exec(text) ?? STEM.exec(text);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Roles whose activation sets a state rather than opening something — a
 * checkbox, a switch, a chosen option. The app saves some of them the moment
 * they change (a parent's photo consent is a checkbox), so they are judged as
 * writes. A combobox or a menu trigger only opens its list, and is not here.
 */
const STATEFUL_ROLES = ["checkbox", "radio", "switch", "option", "menuitemcheckbox", "menuitemradio"];

/** Controls whose value an arrow, Home, End or Page key steps. */
const STEPPED_ROLES = ["radio", "slider", "spinbutton"];
const STEPPED_INPUTS = ["radio", "range", "number", "date", "time", "month", "week", "datetime-local"];

/**
 * Whether activating an element would submit or commit something, judged on
 * the element itself — `{ tag, type, role, hasTypeAttr, inForm,
 * hasFormAction, name, text }`, read from the page at run time — and on how it
 * is activated: `"click"`, `"key"` for Enter or Space pressed on it, or
 * `"arrow"` for an arrow, Home, End or Page key.
 *
 * Returns `null`, or `{ rule, reason }` where `rule` is `"submit"` (its
 * semantics submit a form), `"form-key"` (a key pressed in a form submits it),
 * `"toggle"` (it sets a checked or selected state), `"value-key"` (the key
 * steps its value) or `"word"` (its name says it commits). A `<button>` with
 * no `type` inside a form *is* a submit button, so that is judged as one; the
 * same button outside a form submits nothing, which is how most of the app's
 * buttons are written.
 */
export function classifyWrite(el, activation = "click") {
  const tag = String(el.tag ?? "").toLowerCase();
  const type = String(el.type ?? "").toLowerCase();
  const role = String(el.role ?? "").toLowerCase();
  if (activation === "arrow") {
    const stepped =
      tag === "select" ||
      (tag === "input" && STEPPED_INPUTS.includes(type)) ||
      STEPPED_ROLES.includes(role);
    return stepped
      ? { rule: "value-key", reason: "the key steps this control's value, which can save on change" }
      : null;
  }
  if (activation === "key" && el.inForm) {
    return { rule: "form-key", reason: "a key pressed inside a form submits it" };
  }
  if (tag === "input" && (type === "submit" || type === "image")) {
    return { rule: "submit", reason: `an input of type "${type}" submits its form` };
  }
  if (tag === "button") {
    if (el.hasFormAction) {
      return { rule: "submit", reason: "a button with a formaction submits a form" };
    }
    // An absent or unknown type is "submit" by HTML's own default.
    const effective = el.hasTypeAttr && ["button", "reset"].includes(type) ? type : "submit";
    if (effective === "submit" && (el.inForm || type === "submit")) {
      return {
        rule: "submit",
        reason: el.hasTypeAttr
          ? 'a button of type "submit"'
          : "a button with no type inside a form, which makes it a submit button",
      };
    }
  }
  if (tag === "option" || (tag === "input" && ["checkbox", "radio"].includes(type))) {
    const what = tag === "option" ? "an option" : `a ${type}`;
    return { rule: "toggle", reason: `${what} sets a state, which can save on change` };
  }
  if (STATEFUL_ROLES.includes(role)) {
    const article = /^[aeiou]/.test(role) ? "an" : "a";
    return { rule: "toggle", reason: `${article} ${role} sets a state, which can save on change` };
  }
  for (const label of [el.name, el.text]) {
    const word = committingWord(label);
    if (word) {
      return {
        rule: "word",
        reason: `its name reads "${String(label).trim()}", and "${word}" commits or destroys`,
      };
    }
  }
  return null;
}

/**
 * Refuse a run whose `allowWrite` steps would write somewhere the write is not
 * disposable, before any browser starts. Signed in, a write lands in the
 * database the server runs against, so only a local stack takes one — never
 * staging. Signed out, nothing says which database is behind the server, so
 * only a loopback server takes one: never production or a preview deployment.
 * `shots` are the planned shots (`{ slug, steps }`); `side` is one server's
 * `{ origin, stack }`, as the run detected it.
 */
export function assertWritesDisposable(shots, { signedOut, origin, stack }) {
  const disposable = signedOut ? isLoopbackHost(new URL(origin).hostname) : stack === "local";
  if (disposable) return;
  for (const shot of shots) {
    const i = shot.steps.findIndex((step) => step.allowWrite);
    if (i === -1) continue;
    throw new Error(
      `Entry "${shot.slug}" step ${i + 1} sets allowWrite, and a write is licensed ` +
        `only where it is disposable: ` +
        (signedOut
          ? `a signed-out run against a loopback server, and ${origin} is not one.`
          : `a local stack, and ${origin} runs against ${stack}.`),
    );
  }
}

// ---------------------------------------------------------------------------
// The run's shape and its files
// ---------------------------------------------------------------------------

/**
 * One server, or two compared. `--before-after` shoots every capture on both
 * and joins each pair, so it cannot also take `--base` (which server would
 * that be?) or `--composite` (a sheet of pairs is the tiling the pair exists
 * to avoid). `base` is `undefined` when the flag was not given.
 */
export function runModeOf({ base, beforeAfter, composite }) {
  if (beforeAfter === undefined) return { bases: [base], composite };
  if (base !== undefined) {
    throw new Error("--before-after names both servers, so it cannot also take --base.");
  }
  if (composite) {
    throw new Error(
      "--before-after joins each pair into one image; it cannot also build --composite sheets.",
    );
  }
  if (
    beforeAfter.length !== 2 ||
    beforeAfter.some((b) => typeof b !== "string" || b === "" || b.startsWith("--"))
  ) {
    throw new Error(
      "--before-after takes two origins: the server before the change, then the one after it.",
    );
  }
  return { bases: beforeAfter, composite: false };
}

/** The zero-padded run-order prefix, so a directory listing is run order. */
export function runOrderPrefix(index, total) {
  return String(index + 1).padStart(Math.max(2, String(total).length), "0");
}

/** One line per capture: what it is · locale · device. */
export function captionOf({ label, locale, device }, pair = false) {
  return `${label} · ${locale} · ${device}${pair ? " (before / after)" : ""}`;
}
