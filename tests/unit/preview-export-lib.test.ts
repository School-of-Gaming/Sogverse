import { describe, expect, it } from "vitest";
import { SITE_HOST, SITE_ORIGIN } from "../mocks/site-origin";

import {
  assertPinVerified,
  assertProbeLanding,
  assertWritesDisposable,
  captionOf,
  captureOf,
  classifyWrite,
  committingWord,
  credentialsFor,
  describeTarget,
  focusOf,
  gateOf,
  localesOf,
  messageText,
  NAVIGATION_KEYS,
  parseTarget,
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
} from "../../scripts/preview-export/lib.mjs";

const csp = (supabase: string) =>
  `default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self' ${supabase} ${supabase.replace(
    /^http/,
    "ws",
  )} https://*.supabase.co wss://*.supabase.co https://*.daily.co https://www.google.com; img-src 'self'`;

describe("supabaseOriginFromCsp", () => {
  it("reads a local stack's origin, the URL straight after 'self' in connect-src", () => {
    expect(supabaseOriginFromCsp(csp("http://127.0.0.1:20121"))).toBe("http://127.0.0.1:20121");
  });

  it("reads a hosted project's origin", () => {
    expect(supabaseOriginFromCsp(csp("https://abcdefgh.supabase.co"))).toBe("https://abcdefgh.supabase.co");
  });

  it("says nothing when the server fell back to the wildcard, or sent no policy", () => {
    expect(supabaseOriginFromCsp("connect-src 'self' https://*.supabase.co wss://*.supabase.co")).toBeNull();
    expect(supabaseOriginFromCsp(null)).toBeNull();
    expect(supabaseOriginFromCsp("default-src 'self'")).toBeNull();
  });

  it("never mistakes a third-party host for the origin when the server fell back to the wildcard", () => {
    // The proxy's connect-src when NEXT_PUBLIC_SUPABASE_URL is unset: the
    // wildcard fills the Supabase slot, and concrete hosts follow it.
    const fallback =
      "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.supabase.co wss://*.supabase.co https://*.daily.co wss://*.daily.co https://*.ingest.sentry.io https://www.facebook.com https://www.googletagmanager.com https://www.google.com";
    expect(supabaseOriginFromCsp(fallback)).toBeNull();
    expect(resolveStack(stackFromSupabaseOrigin(supabaseOriginFromCsp(fallback), "stagingref"), "local")).toBe(
      "local",
    );
  });
});

describe("stackFromSupabaseOrigin", () => {
  const ref = "stagingref";

  it("calls a loopback origin a local stack, and the staging project staging", () => {
    expect(stackFromSupabaseOrigin("http://127.0.0.1:20121", ref)).toBe("local");
    expect(stackFromSupabaseOrigin("http://localhost:54321", undefined)).toBe("local");
    expect(stackFromSupabaseOrigin("https://stagingref.supabase.co", ref)).toBe("staging");
  });

  it("refuses any other hosted project, production included", () => {
    expect(() => stackFromSupabaseOrigin("https://prodref.supabase.co", ref)).toThrow(
      /not the staging project/,
    );
  });

  it("refuses a hosted project when there is no staging ref to check it against", () => {
    expect(() => stackFromSupabaseOrigin("https://stagingref.supabase.co", undefined)).toThrow(
      /SUPABASE_PROJECT_REF is not set/,
    );
  });

  it("refuses an origin that is neither loopback nor hosted Supabase", () => {
    expect(() => stackFromSupabaseOrigin("https://supabase.example.com", ref)).toThrow(/neither/);
    expect(() => stackFromSupabaseOrigin("http://stagingref.supabase.co", ref)).toThrow(/neither/);
  });

  it("refuses such an origin before --stack is consulted", () => {
    for (const flag of ["local", "staging"]) {
      expect(() =>
        resolveStack(stackFromSupabaseOrigin("https://supabase.example.com", ref), flag),
      ).toThrow(/neither/);
    }
  });

  it("says nothing when there is no origin, leaving it to --stack", () => {
    expect(stackFromSupabaseOrigin(null, ref)).toBeNull();
  });
});

describe("resolveStack", () => {
  it("takes the detection, and the flag only when there is none", () => {
    expect(resolveStack("local", undefined)).toBe("local");
    expect(resolveStack("local", "local")).toBe("local");
    expect(resolveStack("staging", "staging")).toBe("staging");
    expect(resolveStack(null, "local")).toBe("local");
  });

  it("refuses --stack staging when there is no origin to verify", () => {
    expect(() => resolveStack(null, "staging")).toThrow(/cannot stand in/);
  });

  it("refuses a flag that disagrees with the server", () => {
    expect(() => resolveStack("local", "staging")).toThrow(/disagrees/);
    expect(() => resolveStack("staging", "local")).toThrow(/disagrees/);
  });

  it("refuses to guess, and refuses an unknown flag", () => {
    expect(() => resolveStack(null, undefined)).toThrow(/--stack/);
    expect(() => resolveStack(null, "prod")).toThrow(/must be one of/);
  });
});

describe("resolveBase", () => {
  it("lets a signed-in run reach loopback only", () => {
    expect(resolveBase("http://localhost:3007/en", false)).toBe("http://localhost:3007");
    expect(resolveBase("http://127.0.0.1:3000", false)).toBe("http://127.0.0.1:3000");
    expect(resolveBase("http://[::1]:3000", false)).toBe("http://[::1]:3000");
    expect(() => resolveBase(SITE_ORIGIN, false)).toThrow(/not a local dev server/);
    expect(() => resolveBase("http://localhost.evil.com:3000", false)).toThrow(/not a local dev server/);
  });

  it("lets a signed-out run reach any http origin, and nothing else", () => {
    expect(resolveBase(SITE_ORIGIN, true)).toBe(SITE_ORIGIN);
    expect(() => resolveBase("ftp://localhost", true)).toThrow(/http or https/);
    expect(() => resolveBase("not a url", true)).toThrow(/not a URL/);
  });
});

describe("viewerOf", () => {
  const preset = { groups: [] };

  it("defaults to the admin, and takes the preset's default before that", () => {
    expect(viewerOf({ slug: "a" }, preset)).toEqual({ role: "admin", gamer: null, key: "admin" });
    expect(viewerOf({ slug: "a" }, { ...preset, viewer: "gedu" })?.role).toBe("gedu");
    expect(viewerOf({ slug: "a", viewer: "parent" }, { ...preset, viewer: "gedu" })?.role).toBe("parent");
  });

  it("names a gamer by first name, or leaves it to the first", () => {
    expect(viewerOf({ slug: "a", viewer: "gamer" }, preset)).toEqual({ role: "gamer", gamer: null, key: "gamer" });
    expect(viewerOf({ slug: "a", viewer: "gamer:Nea" }, preset)).toEqual({
      role: "gamer",
      gamer: "Nea",
      key: "gamer:Nea",
    });
  });

  it("refuses an unknown viewer, and a name on anyone but a gamer", () => {
    expect(() => viewerOf({ slug: "a", viewer: "teacher" }, preset)).toThrow(/expected one of/);
    expect(() => viewerOf({ slug: "a", viewer: "parent:Nea" }, preset)).toThrow(/expected one of/);
  });

  it("has no viewer in a signed-out preset, and refuses one named there", () => {
    expect(viewerOf({ slug: "a" }, { ...preset, signedOut: true })).toBeNull();
    expect(() => viewerOf({ slug: "a", viewer: "parent" }, { ...preset, signedOut: true })).toThrow(/signed-out/);
  });
});

describe("credentialsFor", () => {
  const staging = {
    STAGING_ADMIN_EMAIL: "admin@staging",
    STAGING_ADMIN_PASSWORD: "staging-admin-secret",
    STAGING_PARENT_EMAIL: "parent@staging",
    STAGING_PARENT_PASSWORD: "staging-parent-secret",
    STAGING_PARENT_PIN: "9999",
  };

  it("hands out nothing for a host that is not loopback, whatever the stack", () => {
    for (const stack of ["local", "staging"]) {
      expect(() => credentialsFor("admin", stack, SITE_HOST, staging)).toThrow(/Refusing/);
    }
  });

  it("gives a local stack the rich seed's accounts and never a staging value", () => {
    for (const role of ["admin", "parent", "gamer", "gedu"]) {
      const c = credentialsFor(role, "local", "localhost", staging);
      expect(c.email).toMatch(/@example\.com$/);
      expect(c.password).toBe("password");
      expect(Object.values(staging)).not.toContain(c.email);
      expect(Object.values(staging)).not.toContain(c.password);
    }
    expect(credentialsFor("gamer", "local", "localhost", {}).email).toBe("parent@example.com");
    expect(credentialsFor("parent", "local", "localhost", {}).pin).toBe("1111");
    expect(credentialsFor("gedu", "local", "localhost", {}).pin).toBeNull();
  });

  it("gives staging its own accounts and never the seed's password", () => {
    const admin = credentialsFor("admin", "staging", "127.0.0.1", staging);
    expect(admin).toMatchObject({ email: "admin@staging", password: "staging-admin-secret", pin: null });
    const gamer = credentialsFor("gamer", "staging", "127.0.0.1", staging);
    expect(gamer).toMatchObject({ email: "parent@staging", password: "staging-parent-secret", pin: "9999" });
    expect(admin.password).not.toBe("password");
  });

  it("names what staging is missing, and has no gedu", () => {
    expect(() => credentialsFor("admin", "staging", "localhost", {})).toThrow(
      /STAGING_ADMIN_EMAIL, STAGING_ADMIN_PASSWORD/,
    );
    expect(() => credentialsFor("parent", "staging", "localhost", { ...staging, STAGING_PARENT_PIN: "" })).toThrow(
      /STAGING_PARENT_PIN/,
    );
    expect(() => credentialsFor("gedu", "staging", "localhost", staging)).toThrow(/no staging account/);
  });

  it("never prints a value in its source line", () => {
    const c = credentialsFor("parent", "staging", "localhost", staging);
    expect(c.source).not.toContain("staging-parent-secret");
    expect(c.source).toContain("STAGING_PARENT_PASSWORD");
  });
});

describe("pickGamer", () => {
  const family = [
    { id: "p", role: "customer", first_name: "Parent" },
    { id: "m", role: "gamer", first_name: "Milo", sign_in: "parent" },
    { id: "n", role: "gamer", first_name: "Nea", sign_in: "username" },
  ];

  it("takes the named gamer, case-blind, or the first", () => {
    expect(pickGamer(family, "nea").id).toBe("n");
    expect(pickGamer(family, null).id).toBe("m");
  });

  it("names the gamers there are when the one asked for is not", () => {
    expect(() => pickGamer(family, "Otso")).toThrow(/Milo, Nea/);
    expect(() => pickGamer([family[0]], null)).toThrow(/no gamers/);
  });
});

describe("assertPinVerified", () => {
  it("passes only a 200 that says verified", () => {
    expect(() => assertPinVerified("parent", 200, { verified: true }, "src")).not.toThrow();
  });

  it("refuses the wrong PIN the route answers with a 200", () => {
    expect(() => assertPinVerified("parent", 200, { verified: false }, "src")).toThrow(/PIN is wrong/);
    expect(() => assertPinVerified("parent", 200, null, "src")).toThrow(/PIN is wrong/);
  });

  it("refuses an HTTP failure by its status", () => {
    expect(() => assertPinVerified("parent", 401, { verified: true }, "src")).toThrow(/HTTP 401/);
  });
});

describe("gateOf", () => {
  it("knows the login page and the unlock gate in any locale", () => {
    expect(gateOf("/en/login")).toBe("/login");
    expect(gateOf("/fi/login")).toBe("/login");
    expect(gateOf("/tlh/parent/unlock")).toBe("/parent/unlock");
    expect(gateOf("/login")).toBe("/login");
  });

  it("is not fooled by a page under or beside one", () => {
    expect(gateOf("/en/parent")).toBeNull();
    expect(gateOf("/en/parent/unlock/x")).toBeNull();
    expect(gateOf("/en/gamer/login")).toBeNull();
  });
});

describe("assertProbeLanding", () => {
  it("passes the probe page itself", () => {
    expect(() => assertProbeLanding("parent", "/en/parent", "/en/parent")).not.toThrow();
  });

  it("refuses the unlock gate, though it sits under the parent's probe", () => {
    expect(() => assertProbeLanding("parent", "/en/parent", "/en/parent/unlock")).toThrow(/PIN unlock gate/);
  });

  it("refuses the login page and another role's dashboard", () => {
    expect(() => assertProbeLanding("admin", "/en/gedu", "/en/login")).toThrow(/login page/);
    expect(() => assertProbeLanding("gamer", "/en/gamer", "/en/parent")).toThrow(/sent it to \/en\/parent/);
  });
});

describe("shotLandingError", () => {
  it("fails a shot bounced to a gate, naming it", () => {
    expect(shotLandingError("/en/parent/clubs/1", "/en/parent/unlock")).toMatch(/PIN unlock gate/);
    expect(shotLandingError("/fi/gamer", "/fi/login")).toMatch(/login page/);
  });

  it("passes a shot that asked for the gate, or landed anywhere else", () => {
    expect(shotLandingError("/en/login", "/en/login")).toBeNull();
    expect(shotLandingError("/fi/shop", "/fi/kauppa")).toBeNull();
  });
});

describe("viewportsOf", () => {
  const known = ["desktop", "mobile"];

  it("is null when the entry names none, and the names when they are known", () => {
    expect(viewportsOf({ slug: "a" }, known)).toBeNull();
    expect(viewportsOf({ slug: "a", viewports: ["desktop"] }, known)).toEqual(["desktop"]);
  });

  it("refuses a misspelt or empty list by the entry's name", () => {
    expect(() => viewportsOf({ slug: "a", viewports: ["dekstop"] }, known)).toThrow(/Entry "a".*dekstop/);
    expect(() => viewportsOf({ slug: "a", viewports: [] }, known)).toThrow(/Entry "a"/);
    expect(() => viewportsOf({ slug: "a", viewports: "desktop" }, known)).toThrow(/Entry "a"/);
  });
});

describe("localesOf", () => {
  const known = ["en", "fi", "fr", "sv", "tlh"];

  it("is null when neither the entry nor the preset names any", () => {
    expect(localesOf({ slug: "a" }, {}, known)).toBeNull();
  });

  it("takes the entry's list, and the preset's for an entry naming none", () => {
    expect(localesOf({ slug: "a", locales: ["en"] }, { locales: ["fi"] }, known)).toEqual(["en"]);
    expect(localesOf({ slug: "a" }, { locales: ["en", "fi"] }, known)).toEqual(["en", "fi"]);
  });

  it("refuses an unknown code or an empty list, naming who wrote it", () => {
    expect(() => localesOf({ slug: "a", locales: ["en", "de"] }, {}, known)).toThrow(/Entry "a".*"de"/);
    expect(() => localesOf({ slug: "a", locales: [] }, {}, known)).toThrow(/Entry "a"/);
    expect(() => localesOf({ slug: "a" }, { locales: ["xx"] }, known)).toThrow(/The preset/);
  });
});

describe("captureOf", () => {
  it("defaults to the viewport and takes the whole page when asked", () => {
    expect(captureOf({ slug: "a" })).toBe("viewport");
    expect(captureOf({ slug: "a", capture: "page" })).toBe("page");
  });

  it("refuses the old names and the element crop by name", () => {
    expect(() => captureOf({ slug: "a", capture: "fullPage" })).toThrow(/Entry "a".*"fullPage"/);
    expect(() => captureOf({ slug: "a", capture: { selector: "main" } })).toThrow(/Entry "a"/);
  });
});

describe("parseTarget", () => {
  it("takes each of the three kinds", () => {
    expect(parseTarget({ selector: "#x" }, "w")).toEqual({ selector: "#x" });
    expect(parseTarget({ text: "Sessions" }, "w")).toEqual({ text: "Sessions" });
    expect(parseTarget({ role: "button" }, "w")).toEqual({ role: "button" });
    expect(parseTarget({ role: "heading", name: { message: "familyProduct.feedHeading" } }, "w")).toEqual({
      role: "heading",
      name: { message: "familyProduct.feedHeading" },
    });
    const fn = (locale: string) => locale;
    expect(parseTarget({ text: fn }, "w").text).toBe(fn);
  });

  it("refuses no kind, two kinds, and stray keys, naming where", () => {
    expect(() => parseTarget({}, 'Entry "a" focus')).toThrow(/Entry "a" focus names no target kind/);
    expect(() => parseTarget({ selector: "#x", text: "y" }, "w")).toThrow(/selector and text/);
    expect(() => parseTarget({ text: "y", name: "z" }, "w")).toThrow(/name/);
    expect(() => parseTarget("#x", "w")).toThrow(/not a target/);
  });

  it("refuses an unknown role, an empty text and a malformed message key", () => {
    expect(() => parseTarget({ role: "buton" }, "w")).toThrow(/not an ARIA role/);
    expect(() => parseTarget({ text: " " }, "w")).toThrow(/non-empty string/);
    expect(() => parseTarget({ text: { message: "nodots" } }, "w")).toThrow(/namespace\.key/);
    expect(() => parseTarget({ text: { message: "a.b", extra: 1 } }, "w")).toThrow(/namespace\.key/);
  });
});

describe("messageText and resolveTarget", () => {
  const catalogue: Record<string, Record<string, unknown>> = {
    "en/familyProduct": { feedHeading: "Sessions", greeting: "Hi {name}" },
    "fi/familyProduct": { feedHeading: "Kerrat" },
    "en/admin": { products: { groupsPanel: { unassigned: { addParticipant: "Add participant" } } } },
  };
  const read = (locale: string, namespace: string) => catalogue[`${locale}/${namespace}`];

  it("reads a key, nested or not, in the shot's locale", () => {
    expect(messageText("familyProduct.feedHeading", "fi", read, "w")).toBe("Kerrat");
    expect(messageText("admin.products.groupsPanel.unassigned.addParticipant", "en", read, "w")).toBe(
      "Add participant",
    );
  });

  it("falls back to English for Klingon only, as the app does", () => {
    expect(messageText("familyProduct.feedHeading", "tlh", read, "w")).toBe("Sessions");
    expect(() => messageText("admin.products.groupsPanel.unassigned.addParticipant", "fi", read, "w")).toThrow(
      /has no fi text \(messages\/fi\/admin\.json\)/,
    );
  });

  it("fails a missing key by name, and refuses a message with arguments", () => {
    expect(() => messageText("familyProduct.nope", "en", read, 'Entry "a" focus')).toThrow(
      /Entry "a" focus: message familyProduct.nope has no en text/,
    );
    expect(() => messageText("familyProduct.greeting", "en", read, "w")).toThrow(/takes arguments/);
  });

  it("resolves every form of text for one locale", () => {
    const target = parseTarget({ role: "heading", name: { message: "familyProduct.feedHeading" } }, "w");
    expect(resolveTarget(target, "fi", read, "w")).toEqual({ role: "heading", name: "Kerrat" });
    const club = { en: "Minecraft Java Club", fi: "Minecraft Java -kerho" };
    expect(resolveTarget({ text: (l: "en" | "fi") => club[l] }, "fi", read, "w")).toEqual({
      text: "Minecraft Java -kerho",
    });
    expect(() => resolveTarget({ text: () => "" }, "en", read, "w")).toThrow(/non-empty string/);
    expect(resolveTarget({ selector: "#x" }, "en", read, "w")).toEqual({ selector: "#x" });
  });

  it("describes a resolved target in words", () => {
    expect(describeTarget({ role: "button", name: "Go" })).toBe('role button named "Go"');
    expect(describeTarget({ text: "Sessions" })).toBe('text "Sessions"');
    expect(describeTarget({ selector: "#x" })).toBe("selector #x");
  });
});

describe("focusOf", () => {
  it("parses the target on a viewport capture", () => {
    expect(focusOf({ slug: "a", focus: { text: "Sessions" } }, "viewport", null)).toEqual({ text: "Sessions" });
    expect(focusOf({ slug: "a" }, "page", null)).toBeNull();
  });

  it("refuses focus on a whole-page capture or a banner-up shot", () => {
    expect(() => focusOf({ slug: "a", focus: { text: "x" } }, "page", null)).toThrow(/Entry "a".*"page"/);
    expect(() => focusOf({ slug: "a", focus: { text: "x" } }, "viewport", "up")).toThrow(/banner-up/);
  });
});

describe("stepsOf", () => {
  it("parses each kind with its defaults", () => {
    expect(
      stepsOf({
        slug: "a",
        steps: [
          { click: { role: "button", name: "Open" } },
          { click: { text: "Go" }, allowWrite: true },
          { press: "Escape" },
          { press: "Enter", on: { selector: "input" } },
          { waitFor: { role: "dialog" } },
          { waitFor: { role: "dialog" }, state: "hidden" },
        ],
      }),
    ).toEqual([
      { kind: "click", target: { role: "button", name: "Open" }, allowWrite: false },
      { kind: "click", target: { text: "Go" }, allowWrite: true },
      { kind: "press", key: "Escape", on: null, allowWrite: false },
      { kind: "press", key: "Enter", on: { selector: "input" }, allowWrite: false },
      { kind: "waitFor", target: { role: "dialog" }, state: "visible" },
      { kind: "waitFor", target: { role: "dialog" }, state: "hidden" },
    ]);
    expect(stepsOf({ slug: "a" })).toEqual([]);
  });

  it("refuses a malformed step by entry and number", () => {
    expect(() => stepsOf({ slug: "a", steps: [{ hover: { text: "x" } }] })).toThrow(/Entry "a" step 1 names no action/);
    expect(() => stepsOf({ slug: "a", steps: [{ text: "x" }, { click: {} }] })).toThrow(/step 1/);
    expect(() => stepsOf({ slug: "a", steps: [{ click: { text: "x" } }, { click: {} }] })).toThrow(
      /Entry "a" step 2's click names no target kind/,
    );
    expect(() => stepsOf({ slug: "a", steps: [{ click: { text: "x" }, press: "Enter" }] })).toThrow(/click and press/);
    expect(() => stepsOf({ slug: "a", steps: [{ waitFor: { text: "x" }, allowWrite: true }] })).toThrow(/allowWrite/);
    expect(() => stepsOf({ slug: "a", steps: [{ click: { text: "x" }, allowWrite: "yes" }] })).toThrow(/true or absent/);
    expect(() => stepsOf({ slug: "a", steps: [{ waitFor: { text: "x" }, state: "gone" }] })).toThrow(/state/);
    expect(() => stepsOf({ slug: "a", steps: { click: { text: "x" } } })).toThrow(/expected a list/);
  });

  it("takes a key that moves around or activates, and refuses any other without allowWrite", () => {
    for (const key of [...NAVIGATION_KEYS, "Enter", "NumpadEnter", "\r", "\n", "Space", " ", "Shift+Enter"]) {
      expect(() => stepsOf({ slug: "a", steps: [{ press: key }] }), JSON.stringify(key)).not.toThrow();
    }
    for (const key of ["a", "Backspace", "Delete", "Control+s", "Control+Home", "Shift+A", "+"]) {
      expect(() => stepsOf({ slug: "a", steps: [{ press: key }] }), key).toThrow(
        /Entry "a" step 1: press .* needs allowWrite: true/,
      );
    }
    expect(stepsOf({ slug: "a", steps: [{ press: "a", allowWrite: true }] })).toEqual([
      { kind: "press", key: "a", on: null, allowWrite: true },
    ]);
  });
});

describe("pressKind", () => {
  it("sorts a key into activating, arrow, leaving or none", () => {
    for (const key of ["Enter", "NumpadEnter", "\r", "\n", "Space", " ", "Control+Enter"]) {
      expect(pressKind(key), JSON.stringify(key)).toBe("activating");
    }
    for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]) {
      expect(pressKind(key), key).toBe("arrow");
    }
    for (const key of ["Escape", "Tab", "Shift+Tab"]) expect(pressKind(key), key).toBe("leaving");
    for (const key of ["a", "Control+Tab", "Shift+ArrowDown", "F5"]) expect(pressKind(key), key).toBeNull();
  });
});

describe("assertWritesDisposable", () => {
  const writing = [
    { slug: "look", steps: [{ kind: "click", allowWrite: false }] },
    { slug: "post", steps: [{ kind: "waitFor" }, { kind: "click", allowWrite: true }] },
  ];

  it("lets a write through on a local stack, or signed out on loopback", () => {
    expect(() =>
      assertWritesDisposable(writing, { signedOut: false, origin: "http://localhost:3031", stack: "local" }),
    ).not.toThrow();
    expect(() =>
      assertWritesDisposable(writing, { signedOut: true, origin: "http://127.0.0.1:4000", stack: null }),
    ).not.toThrow();
  });

  it("refuses a write against staging, or signed out off loopback, by entry and step", () => {
    expect(() =>
      assertWritesDisposable(writing, { signedOut: false, origin: "http://localhost:3031", stack: "staging" }),
    ).toThrow(/Entry "post" step 2 sets allowWrite.*local stack.*staging/);
    expect(() =>
      assertWritesDisposable(writing, { signedOut: true, origin: SITE_ORIGIN, stack: null }),
    ).toThrow(/Entry "post" step 2 sets allowWrite.*loopback/);
  });

  it("asks nothing of a run with no allowWrite step", () => {
    expect(() =>
      assertWritesDisposable([writing[0]], { signedOut: true, origin: SITE_ORIGIN, stack: null }),
    ).not.toThrow();
  });
});

describe("classifyWrite", () => {
  const element = (over: Record<string, unknown> = {}) => ({
    tag: "button",
    type: "button",
    hasTypeAttr: true,
    inForm: false,
    hasFormAction: false,
    name: "",
    text: "",
    ...over,
  });

  it("refuses a button that submits by its semantics", () => {
    expect(classifyWrite(element({ type: "submit", text: "Go" }))?.rule).toBe("submit");
    expect(classifyWrite(element({ type: "", hasTypeAttr: false, inForm: true, text: "Go" }))?.rule).toBe("submit");
    expect(classifyWrite(element({ hasFormAction: true, text: "Go" }))?.rule).toBe("submit");
    expect(classifyWrite(element({ tag: "input", type: "submit", text: "" }))?.rule).toBe("submit");
    expect(classifyWrite(element({ tag: "input", type: "image" }))?.rule).toBe("submit");
  });

  it("lets a typeless button outside a form through: it submits nothing", () => {
    expect(classifyWrite(element({ type: "", hasTypeAttr: false, text: "Add participant" }))).toBeNull();
    expect(classifyWrite(element({ inForm: true, text: "Open menu" }))).toBeNull();
  });

  it("refuses a committing word in its name or its text, in each language", () => {
    for (const label of [
      "Save changes",
      "Delete group",
      "Sign out",
      "sign-up",
      "Cancel enrolment",
      "Tallenna",
      "Poistetaanko ryhmä?",
      "Kirjaudu ulos",
      "Ta bort",
      "Avbryt",
      "Supprimer",
      "S’inscrire",
    ]) {
      expect(classifyWrite(element({ text: label })), label).toMatchObject({ rule: "word" });
    }
    expect(classifyWrite(element({ name: "Remove Milo", text: "" }))?.reason).toMatch(/"remove"/);
  });

  it("passes the names a screenshot run clicks to look", () => {
    for (const label of [
      "Add participant",
      "Open menu",
      "Upcoming sessions",
      "Minecraft Java Club",
      "Minecraft Java -kerho",
      "Perustiedot",
      "Siirry kauppaan",
      "Weekend camp",
      "Facebook",
    ]) {
      expect(committingWord(label), label).toBeNull();
      expect(classifyWrite(element({ tag: "a", type: "", hasTypeAttr: false, text: label })), label).toBeNull();
    }
  });

  it("refuses a key pressed inside a form, and judges a key elsewhere like a click", () => {
    expect(classifyWrite(element({ tag: "input", type: "text", inForm: true }), "key")?.rule).toBe("form-key");
    expect(classifyWrite(element({ text: "Delete" }), "key")?.rule).toBe("word");
    expect(classifyWrite(element({ text: "Open sheet" }), "key")).toBeNull();
  });

  it("refuses a control that sets a state, by click or key", () => {
    const stateful = [
      element({ tag: "input", type: "checkbox", name: "Show photos" }),
      element({ tag: "input", type: "radio", name: "Weekly" }),
      element({ tag: "option", type: "", hasTypeAttr: false, text: "Helsinki" }),
      element({ role: "checkbox", name: "Photo consent" }),
      element({ role: "switch", name: "Notifications" }),
      element({ tag: "div", type: "", hasTypeAttr: false, role: "option", text: "Espoo" }),
      element({ tag: "div", type: "", hasTypeAttr: false, role: "menuitemcheckbox", text: "Show archived" }),
      element({ tag: "div", type: "", hasTypeAttr: false, role: "menuitemradio", text: "Newest first" }),
    ];
    for (const el of stateful) {
      expect(classifyWrite(el), JSON.stringify(el)).toMatchObject({ rule: "toggle" });
      expect(classifyWrite(el, "key"), JSON.stringify(el)).toMatchObject({ rule: "toggle" });
    }
  });

  it("lets a combobox or menu trigger open", () => {
    expect(classifyWrite(element({ role: "combobox", name: "Location" }))).toBeNull();
    expect(classifyWrite(element({ name: "Open menu", text: "" }))).toBeNull();
    expect(classifyWrite(element({ tag: "select", type: "", hasTypeAttr: false, name: "Location" }))).toBeNull();
  });

  it("refuses an arrow on a control whose value it steps, and only there", () => {
    for (const el of [
      element({ tag: "select", type: "", hasTypeAttr: false }),
      element({ tag: "input", type: "radio" }),
      element({ tag: "input", type: "range" }),
      element({ role: "radio" }),
      element({ tag: "span", role: "slider" }),
    ]) {
      expect(classifyWrite(el, "arrow"), JSON.stringify(el)).toMatchObject({ rule: "value-key" });
    }
    expect(classifyWrite(element({ tag: "input", type: "text", inForm: true }), "arrow")).toBeNull();
    expect(classifyWrite(element({ text: "Delete" }), "arrow")).toBeNull();
    expect(classifyWrite(element({ role: "menuitem", text: "Profile" }), "arrow")).toBeNull();
  });
});

describe("runModeOf", () => {
  it("is one server by default, or two for a before/after", () => {
    expect(runModeOf({ base: undefined, beforeAfter: undefined, composite: true })).toEqual({
      bases: [undefined],
      composite: true,
    });
    expect(
      runModeOf({ base: undefined, beforeAfter: ["http://localhost:3005", "http://localhost:3021"], composite: false }),
    ).toEqual({ bases: ["http://localhost:3005", "http://localhost:3021"], composite: false });
  });

  it("refuses --before-after with --base or --composite, or without two origins", () => {
    expect(() => runModeOf({ base: "http://localhost:3005", beforeAfter: ["a", "b"], composite: false })).toThrow(
      /--base/,
    );
    expect(() => runModeOf({ base: undefined, beforeAfter: ["a", "b"], composite: true })).toThrow(/--composite/);
    expect(() => runModeOf({ base: undefined, beforeAfter: ["http://localhost:3005"], composite: false })).toThrow(
      /two origins/,
    );
    expect(() => runModeOf({ base: undefined, beforeAfter: ["a", "--locales"], composite: false })).toThrow(
      /two origins/,
    );
  });
});

describe("the run's file names and captions", () => {
  it("pads the run-order prefix so a listing sorts in run order", () => {
    expect(runOrderPrefix(0, 9)).toBe("01");
    expect(runOrderPrefix(11, 120)).toBe("012");
  });

  it("captions a capture in one line, and marks a pair", () => {
    expect(captionOf({ label: "Upcoming sessions", locale: "fi", device: "phone" })).toBe(
      "Upcoming sessions · fi · phone",
    );
    expect(captionOf({ label: "Sessions", locale: "en", device: "desktop" }, true)).toBe(
      "Sessions · en · desktop (before / after)",
    );
  });
});
