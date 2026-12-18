import { describe, expect, it } from "vitest";
import { SITE_HOST, SITE_ORIGIN } from "../mocks/site-origin";

import {
  assertPinVerified,
  assertProbeLanding,
  captionOf,
  captureOf,
  checkEntryShape,
  checkListed,
  checkPagesShape,
  credentialsFor,
  describeTarget,
  focusOf,
  frameOf,
  gateOf,
  localesOf,
  messageText,
  parseTarget,
  pickGamer,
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

  it("refuses `fullPage` and the element crop by name", () => {
    expect(() => captureOf({ slug: "a", capture: "fullPage" })).toThrow(/Entry "a".*"fullPage"/);
    expect(() => captureOf({ slug: "a", capture: { selector: "main" } })).toThrow(/Entry "a"/);
  });

  it("takes a frame named by a target, and refuses a malformed one", () => {
    const entry = { slug: "a", capture: { frame: { selector: "[role=dialog] iframe" } } };
    expect(captureOf(entry)).toBe("frame");
    expect(frameOf(entry)).toEqual({ selector: "[role=dialog] iframe" });
    expect(frameOf({ slug: "a", capture: "page" })).toBeNull();
    expect(frameOf({ slug: "a" })).toBeNull();
    expect(() => captureOf({ slug: "a", capture: "frame" })).toThrow(/Entry "a".*"frame"/);
    expect(() => captureOf({ slug: "a", capture: { frame: {} } })).toThrow(
      /Entry "a" capture's frame names no target kind/,
    );
    expect(() => captureOf({ slug: "a", capture: { frame: { text: "x" }, width: 360 } })).toThrow(/Entry "a"/);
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
    expect(() => focusOf({ slug: "a", focus: { text: "x" } }, "frame", null)).toThrow(
      /Entry "a".*"frame".*whole document by itself/,
    );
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
          { press: "Escape" },
          { press: "Enter", on: { selector: "input" } },
          { waitFor: { role: "dialog" } },
          { waitFor: { role: "dialog" }, state: "hidden" },
          { select: { selector: "#template" }, option: "sessionReport" },
        ],
      }),
    ).toEqual([
      { kind: "click", target: { role: "button", name: "Open" } },
      { kind: "press", key: "Escape", on: null },
      { kind: "press", key: "Enter", on: { selector: "input" } },
      { kind: "waitFor", target: { role: "dialog" }, state: "visible" },
      { kind: "waitFor", target: { role: "dialog" }, state: "hidden" },
      { kind: "select", target: { selector: "#template" }, option: "sessionReport" },
    ]);
    expect(stepsOf({ slug: "a" })).toEqual([]);
    const perLocale = (locale: string) => locale;
    expect(stepsOf({ slug: "a", steps: [{ select: { selector: "#l" }, option: perLocale }] })[0]).toEqual({
      kind: "select",
      target: { selector: "#l" },
      option: perLocale,
    });
  });

  it("refuses a select step with no option, or a field it does not take", () => {
    expect(() => stepsOf({ slug: "a", steps: [{ select: { selector: "#t" } }] })).toThrow(
      /Entry "a" step 1: option undefined; expected an option's value or label/,
    );
    expect(() => stepsOf({ slug: "a", steps: [{ select: { selector: "#t" }, option: "" }] })).toThrow(/option/);
    expect(() => stepsOf({ slug: "a", steps: [{ select: { selector: "#t" }, option: "x", on: {} }] })).toThrow(
      /has on, which a select step does not take/,
    );
  });

  it("refuses a malformed step by entry and number", () => {
    expect(() => stepsOf({ slug: "a", steps: [{ hover: { text: "x" } }] })).toThrow(/Entry "a" step 1 names no action/);
    expect(() => stepsOf({ slug: "a", steps: [{ text: "x" }, { click: {} }] })).toThrow(/step 1/);
    expect(() => stepsOf({ slug: "a", steps: [{ click: { text: "x" } }, { click: {} }] })).toThrow(
      /Entry "a" step 2's click names no target kind/,
    );
    expect(() => stepsOf({ slug: "a", steps: [{ click: { text: "x" }, press: "Enter" }] })).toThrow(/click and press/);
    expect(() => stepsOf({ slug: "a", steps: [{ waitFor: { text: "x" }, state: "gone" }] })).toThrow(/state/);
    expect(() => stepsOf({ slug: "a", steps: [{ press: "" }] })).toThrow(/not a key name/);
    expect(() => stepsOf({ slug: "a", steps: { click: { text: "x" } } })).toThrow(/expected a list/);
  });

  it("refuses a field its kind does not take", () => {
    expect(() => stepsOf({ slug: "a", steps: [{ click: { text: "x" }, extra: true }] })).toThrow(
      /Entry "a" step 1 has extra, which a click step does not take/,
    );
    expect(() => stepsOf({ slug: "a", steps: [{ press: "Enter", state: "visible" }] })).toThrow(/state/);
    expect(() => stepsOf({ slug: "a", steps: [{ waitFor: { text: "x" }, on: { text: "y" } }] })).toThrow(/on/);
  });

  it("takes any key, unjudged", () => {
    for (const key of ["Escape", "Enter", "Space", "a", "Backspace", "Delete", "Control+s", "Shift+A", "+"]) {
      expect(stepsOf({ slug: "a", steps: [{ press: key }] }), key).toEqual([{ kind: "press", key, on: null }]);
    }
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

describe("checkPagesShape", () => {
  const entry = { slug: "a", route: "/parent" };

  it("takes the documented shape, every field included", () => {
    expect(() =>
      checkPagesShape({
        title: "T",
        signedOut: true,
        viewer: "parent",
        locales: ["en"],
        groups: [
          {
            label: "G",
            entries: [
              {
                slug: "home--first-visit",
                label: "L",
                route: (locale: string) => `/${locale}`,
                capture: "page",
                banner: "up",
                viewer: "admin",
                viewports: ["desktop"],
                locales: ["en"],
                steps: [],
                focus: { text: "x" },
              },
            ],
          },
        ],
      }),
    ).not.toThrow();
  });

  it("refuses a key the file, a group or an entry does not take, naming it", () => {
    expect(() => checkPagesShape({ description: "d", groups: [{ label: "G", entries: [entry] }] })).toThrow(
      /pages file has description/,
    );
    expect(() => checkPagesShape({ groups: [{ label: "G", entries: [entry], extra: 1 }] })).toThrow(
      /Group 1 has extra/,
    );
    expect(() => checkPagesShape({ groups: [{ label: "G", entries: [{ ...entry, colour: "red" }] }] })).toThrow(
      /Entry "a" has colour, which an entry does not take/,
    );
  });

  it("refuses groups or entries that are not lists, and a group with no label", () => {
    expect(() => checkPagesShape({ groups: {} })).toThrow(/no `groups` array/);
    expect(() => checkPagesShape({ groups: [{ label: "G", entries: entry }] })).toThrow(
      /Group "G" has entries .*expected a list/,
    );
    expect(() => checkPagesShape({ groups: [{ entries: [] }] })).toThrow(/Group 1's label/);
  });
});

describe("checkEntryShape", () => {
  it("points an entry-level waitFor at a first step", () => {
    expect(() => checkEntryShape({ slug: "a", route: "/", waitFor: "main" }, "w")).toThrow(
      /Entry "a" has waitFor.*first step/,
    );
  });

  it("refuses a slug that cannot name a file", () => {
    for (const slug of [undefined, "", "-a", "a/b", "a b", "a.png", 3]) {
      expect(() => checkEntryShape({ slug, route: "/" }, 'Group "G" entry 2'), String(slug)).toThrow(
        /Group "G" entry 2's slug/,
      );
    }
    expect(() => checkEntryShape({ slug: "Home--First-visit2", route: "/" }, "w")).not.toThrow();
  });

  it("takes a route starting with a slash, or a function, and nothing else", () => {
    expect(() => checkEntryShape({ slug: "a", route: "/admin/products?type=x" }, "w")).not.toThrow();
    expect(() => checkEntryShape({ slug: "a", route: () => "/x" }, "w")).not.toThrow();
    for (const route of [undefined, "parent", "https://example.com/", ["/"]]) {
      expect(() => checkEntryShape({ slug: "a", route }, "w"), String(route)).toThrow(/Entry "a"'s route/);
    }
  });
});

describe("checkListed", () => {
  it("passes known names and an empty list", () => {
    expect(() => checkListed("--only", ["a"], ["a", "b"], "a slug")).not.toThrow();
    expect(() => checkListed("--only", [], ["a"], "a slug")).not.toThrow();
  });

  it("refuses every unknown name, by flag", () => {
    expect(() => checkListed("--only", ["a", "nope", "zz"], ["a"], "a slug in this pages file")).toThrow(
      /--only names nope, zz, which are not a slug in this pages file \(known: a\)/,
    );
    expect(() => checkListed("--viewports", ["tablet"], ["desktop", "mobile"], "a known width")).toThrow(
      /--viewports names tablet/,
    );
  });
});
