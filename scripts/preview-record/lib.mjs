/**
 * The shape of a recordings file and of the actions it scripts, checked before
 * a browser starts. Pure, like `scripts/preview-export/lib.mjs`, whose viewer,
 * locale, viewport and target grammar it reuses rather than restates: a file
 * written for one tool names a target the same way the other does.
 */
import {
  checkListed,
  localesOf,
  parseTarget,
  resolveTarget,
  viewerOf,
  viewportsOf,
} from "../preview-export/lib.mjs";

export const FILE_KEYS = ["title", "signedOut", "viewer", "locales", "recordings"];
export const RECORDING_KEYS = ["slug", "route", "viewer", "viewports", "locales", "actions"];

export const ACTION_KINDS = ["goto", "hover", "press", "key", "glide", "wait", "waitFor", "caption"];

/** The fields each kind of action takes besides `pause` and `viewports`, which every one does. */
const ACTION_FIELDS = {
  goto: ["goto"],
  hover: ["hover", "hold", "all"],
  press: ["press"],
  key: ["key"],
  glide: ["glide", "ms", "offset"],
  wait: ["wait"],
  waitFor: ["waitFor", "state"],
  caption: ["caption"],
};
const COMMON_FIELDS = ["pause", "viewports"];

export const GLIDE_ENDS = ["top", "bottom"];
export const DEFAULTS = { hold: 500, glideMs: 1200 };

/** A slug names the MP4, so it is safe as a file name. */
const SLUG = /^[a-z0-9][a-z0-9-]*$/i;

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const show = (value) => JSON.stringify(value) ?? String(value);

const isRoute = (value) => typeof value === "string" && value.startsWith("/");

const isMs = (value) => Number.isFinite(value) && value >= 0;

/**
 * Refuses a recordings file whose frame is not the documented one — an unknown
 * key anywhere, a bad slug or route, two recordings with one slug. A key the
 * tool does not read is refused rather than ignored: a misspelt `pause` would
 * otherwise record a different film from the one its writer timed.
 */
export function checkRecordingsShape(file) {
  if (!isRecord(file)) {
    throw new Error(`The recordings file is ${show(file)}; expected { recordings: [ … ] }.`);
  }
  const stray = Object.keys(file).filter((k) => !FILE_KEYS.includes(k));
  if (stray.length > 0) {
    throw new Error(
      `The recordings file has ${stray.join(", ")}, which it does not take ` +
        `(it takes ${FILE_KEYS.join(", ")}).`,
    );
  }
  if (!Array.isArray(file.recordings) || file.recordings.length === 0) {
    throw new Error("The recordings file has no `recordings` list: expected { recordings: [ … ] }.");
  }
  const slugs = new Set();
  for (const [i, recording] of file.recordings.entries()) {
    const where = `Recording ${i + 1}`;
    if (!isRecord(recording)) throw new Error(`${where} is ${show(recording)}; expected an object.`);
    if (typeof recording.slug !== "string" || !SLUG.test(recording.slug)) {
      throw new Error(
        `${where}'s slug is ${show(recording.slug)}; expected letters, digits and hyphens, ` +
          `starting with a letter or digit — it names the MP4.`,
      );
    }
    const name = `Recording "${recording.slug}"`;
    if (slugs.has(recording.slug)) throw new Error(`Two recordings are named "${recording.slug}".`);
    slugs.add(recording.slug);
    const strayKeys = Object.keys(recording).filter((k) => !RECORDING_KEYS.includes(k));
    if (strayKeys.length > 0) {
      throw new Error(
        `${name} has ${strayKeys.join(", ")}, which a recording does not take ` +
          `(it takes ${RECORDING_KEYS.join(", ")}).`,
      );
    }
    if (!isRoute(recording.route)) {
      throw new Error(`${name}'s route is ${show(recording.route)}; expected a path starting with "/".`);
    }
    if (!Array.isArray(recording.actions) || recording.actions.length === 0) {
      throw new Error(`${name} has actions ${show(recording.actions)}; expected a non-empty list.`);
    }
  }
}

/**
 * A recording's viewer, viewports and locales — the screenshot tool's rules,
 * word for word: a signed-out file names no viewer, and `viewports` and
 * `locales` narrow the run's lists and never widen them.
 */
export function framingOf(recording, file, knownViewports, knownLocales) {
  return {
    viewer: viewerOf(recording, file),
    viewports: viewportsOf(recording, knownViewports),
    locales: localesOf(recording, file, knownLocales),
  };
}

/** A caption's text: one string for every locale, or one per locale. `null` clears it. */
function parseCaption(value, where, knownLocales) {
  if (value === null) return null;
  if (typeof value === "string" && value.trim() !== "") return value;
  if (isRecord(value) && Object.keys(value).length > 0) {
    checkListed(`${where}'s caption`, Object.keys(value), knownLocales, "a locale");
    for (const [locale, text] of Object.entries(value)) {
      if (typeof text !== "string" || text.trim() === "") {
        throw new Error(`${where}: its ${locale} caption is ${show(text)}; expected text.`);
      }
    }
    return { ...value };
  }
  throw new Error(
    `${where}: caption ${show(value)} is not text, { "<locale>": text, … }, or null to clear it.`,
  );
}

/**
 * A recording's actions, checked for shape before any browser starts and
 * numbered from 1 in every message, as a reader counts them in the file.
 *
 * Every action may carry `pause` (milliseconds to hold after it) and
 * `viewports` (the widths it runs at; it is skipped at the others).
 */
export function actionsOf(recording, knownViewports, knownLocales) {
  return recording.actions.map((raw, i) => {
    const where = `Recording "${recording.slug}" action ${i + 1}`;
    if (!isRecord(raw)) {
      throw new Error(`${where} is ${show(raw)}; expected one of ${ACTION_KINDS.join(", ")}.`);
    }
    const kinds = Object.keys(raw).filter((k) => ACTION_KINDS.includes(k));
    if (kinds.length !== 1) {
      throw new Error(
        `${where} names ${kinds.length === 0 ? "no action" : kinds.join(" and ")}; ` +
          `expected exactly one of ${ACTION_KINDS.join(", ")}.`,
      );
    }
    const kind = kinds[0];
    const stray = Object.keys(raw).filter(
      (k) => !ACTION_FIELDS[kind].includes(k) && !COMMON_FIELDS.includes(k),
    );
    if (stray.length > 0) {
      throw new Error(
        `${where} has ${stray.join(", ")}, which a ${kind} action does not take ` +
          `(it takes ${[...ACTION_FIELDS[kind], ...COMMON_FIELDS].join(", ")}).`,
      );
    }
    const action = { kind, pause: 0, viewports: null };
    if (raw.pause !== undefined) {
      if (!isMs(raw.pause)) throw new Error(`${where}: pause ${show(raw.pause)} is not milliseconds.`);
      action.pause = raw.pause;
    }
    if (raw.viewports !== undefined) {
      const names = Array.isArray(raw.viewports) ? raw.viewports : [];
      if (names.length === 0 || names.some((n) => !knownViewports.includes(n))) {
        throw new Error(
          `${where} names viewports ${show(raw.viewports)}; expected a list of ${knownViewports.join(", ")}.`,
        );
      }
      action.viewports = names;
    }
    switch (kind) {
      case "goto":
        if (!isRoute(raw.goto)) throw new Error(`${where}: goto ${show(raw.goto)} is not a path starting with "/".`);
        return { ...action, route: raw.goto };
      case "hover":
        if (raw.hold !== undefined && !isMs(raw.hold)) {
          throw new Error(`${where}: hold ${show(raw.hold)} is not milliseconds.`);
        }
        if (raw.all !== undefined && typeof raw.all !== "boolean") {
          throw new Error(`${where}: all ${show(raw.all)} is not true or false.`);
        }
        return {
          ...action,
          target: parseTarget(raw.hover, `${where}'s hover`),
          hold: raw.hold ?? DEFAULTS.hold,
          all: raw.all ?? false,
        };
      case "press":
        return { ...action, target: parseTarget(raw.press, `${where}'s press`) };
      case "key":
        if (typeof raw.key !== "string" || raw.key === "") {
          throw new Error(`${where}: key ${show(raw.key)} is not a key name.`);
        }
        return { ...action, key: raw.key };
      case "glide": {
        if (raw.ms !== undefined && !isMs(raw.ms)) throw new Error(`${where}: ms ${show(raw.ms)} is not milliseconds.`);
        const ms = raw.ms ?? DEFAULTS.glideMs;
        if (typeof raw.glide === "number" && Number.isFinite(raw.glide)) {
          if (raw.offset !== undefined) throw new Error(`${where}: offset only goes with a glide to a target.`);
          return { ...action, by: raw.glide, ms };
        }
        if (GLIDE_ENDS.includes(raw.glide)) {
          if (raw.offset !== undefined) throw new Error(`${where}: offset only goes with a glide to a target.`);
          return { ...action, to: raw.glide, ms };
        }
        if (raw.offset !== undefined && !Number.isFinite(raw.offset)) {
          throw new Error(`${where}: offset ${show(raw.offset)} is not a number of pixels.`);
        }
        if (!isRecord(raw.glide)) {
          throw new Error(
            `${where}: glide ${show(raw.glide)} is not pixels to scroll by, "top", "bottom" or a target.`,
          );
        }
        return {
          ...action,
          target: parseTarget(raw.glide, `${where}'s glide`),
          offset: raw.offset ?? null,
          ms,
        };
      }
      case "wait":
        if (!isMs(raw.wait)) throw new Error(`${where}: wait ${show(raw.wait)} is not milliseconds.`);
        return { ...action, ms: raw.wait };
      case "waitFor": {
        const state = raw.state ?? "visible";
        if (!["visible", "hidden"].includes(state)) {
          throw new Error(`${where}: state ${show(raw.state)}; expected visible or hidden.`);
        }
        return { ...action, target: parseTarget(raw.waitFor, `${where}'s waitFor`), state };
      }
      default:
        return { ...action, caption: parseCaption(raw.caption, where, knownLocales) };
    }
  });
}

/**
 * The actions one take runs — those for its width, with every target's text
 * and every caption resolved for its locale. A caption with no text for the
 * locale is refused here, before a browser starts, rather than recorded blank.
 */
export function actionsFor(actions, { slug, locale, viewport }, readNamespace) {
  return actions.flatMap((action, i) => {
    if (action.viewports && !action.viewports.includes(viewport)) return [];
    const where = `Recording "${slug}" action ${i + 1}`;
    const out = { ...action, number: i + 1 };
    if (action.target) out.target = resolveTarget(action.target, locale, readNamespace, where);
    if (action.kind === "caption" && action.caption !== null && typeof action.caption === "object") {
      if (!Object.hasOwn(action.caption, locale)) {
        throw new Error(`${where}: its caption has no ${locale} text.`);
      }
      out.caption = action.caption[locale];
    }
    return [out];
  });
}

/** The page's path for a route in a locale; the locale's home is `/{locale}`, not `/{locale}/`. */
export const localePath = (locale, route) => (route === "/" ? `/${locale}` : `/${locale}${route}`);

/**
 * How long each frame is shown, for ffmpeg's concat demuxer: until the next
 * frame arrived, the last until the recording stopped. The screencast sends a
 * frame only when the page changes, so a still page is one long frame.
 */
export function frameDurations(timestamps, stoppedAt) {
  return timestamps.map((t, i) => {
    const next = i + 1 < timestamps.length ? timestamps[i + 1] : Math.max(stoppedAt, t + 1 / 30);
    return Math.max(0, next - t);
  });
}
