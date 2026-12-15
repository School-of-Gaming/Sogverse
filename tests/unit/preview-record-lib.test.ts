import { describe, expect, it } from "vitest";

import {
  actionsFor,
  actionsOf,
  checkRecordingsShape,
  framingOf,
  frameDurations,
  localePath,
} from "../../scripts/preview-record/lib.mjs";

const VIEWPORTS = ["desktop", "mobile"];
const LOCALES = ["en", "fi"];

const recording = (actions: unknown[], extra: Record<string, unknown> = {}) => ({
  slug: "shop",
  route: "/shop",
  actions,
  ...extra,
});

const parse = (actions: unknown[]) => actionsOf(recording(actions), VIEWPORTS, LOCALES);

describe("checkRecordingsShape", () => {
  it("takes the documented frame", () => {
    expect(() =>
      checkRecordingsShape({ title: "t", viewer: "parent", locales: ["en"], recordings: [recording([{ wait: 1 }])] }),
    ).not.toThrow();
  });

  it("refuses a key nothing reads, at every level", () => {
    expect(() => checkRecordingsShape({ recordings: [recording([{ wait: 1 }])], pages: [] })).toThrow(/pages/);
    expect(() => checkRecordingsShape({ recordings: [recording([{ wait: 1 }], { steps: [] })] })).toThrow(/steps/);
  });

  it("refuses a bad slug, a route that is not a path, no actions and a repeated slug", () => {
    expect(() => checkRecordingsShape({ recordings: [recording([{ wait: 1 }], { slug: "a b" })] })).toThrow(/slug/);
    expect(() => checkRecordingsShape({ recordings: [recording([{ wait: 1 }], { route: "shop" })] })).toThrow(/route/);
    expect(() => checkRecordingsShape({ recordings: [recording([])] })).toThrow(/actions/);
    expect(() =>
      checkRecordingsShape({ recordings: [recording([{ wait: 1 }]), recording([{ wait: 1 }])] }),
    ).toThrow(/Two recordings/);
  });
});

describe("framingOf", () => {
  it("reads the viewer, viewports and locales the screenshot tool's way", () => {
    expect(framingOf(recording([], { viewports: ["mobile"] }), { viewer: "parent" }, VIEWPORTS, LOCALES)).toEqual({
      viewer: { role: "parent", gamer: null, key: "parent" },
      viewports: ["mobile"],
      locales: null,
    });
  });

  it("refuses a viewer in a signed-out file", () => {
    expect(() => framingOf(recording([], { viewer: "admin" }), { signedOut: true }, VIEWPORTS, LOCALES)).toThrow(
      /signed-out/,
    );
  });
});

describe("actionsOf", () => {
  it("parses every kind, with its defaults", () => {
    const target = { selector: "#x" };
    expect(
      parse([
        { goto: "/shop" },
        { hover: target },
        { hover: target, all: true, hold: 200 },
        { press: target, pause: 300 },
        { key: "Escape", viewports: ["mobile"] },
        { glide: 400 },
        { glide: "top", ms: 900 },
        { glide: target, offset: 120 },
        { wait: 50 },
        { waitFor: target, state: "hidden" },
        { caption: { en: "Hello", fi: "Hei" } },
        { caption: null },
      ]),
    ).toEqual([
      { kind: "goto", pause: 0, viewports: null, route: "/shop" },
      { kind: "hover", pause: 0, viewports: null, target, hold: 500, all: false },
      { kind: "hover", pause: 0, viewports: null, target, hold: 200, all: true },
      { kind: "press", pause: 300, viewports: null, target },
      { kind: "key", pause: 0, viewports: ["mobile"], key: "Escape" },
      { kind: "glide", pause: 0, viewports: null, by: 400, ms: 1200 },
      { kind: "glide", pause: 0, viewports: null, to: "top", ms: 900 },
      { kind: "glide", pause: 0, viewports: null, target, offset: 120, ms: 1200 },
      { kind: "wait", pause: 0, viewports: null, ms: 50 },
      { kind: "waitFor", pause: 0, viewports: null, target, state: "hidden" },
      { kind: "caption", pause: 0, viewports: null, caption: { en: "Hello", fi: "Hei" } },
      { kind: "caption", pause: 0, viewports: null, caption: null },
    ]);
  });

  it("refuses an action naming no kind, or two", () => {
    expect(() => parse([{ pause: 100 }])).toThrow(/no action/);
    expect(() => parse([{ press: { selector: "a" }, hover: { selector: "a" } }])).toThrow(/hover and press|press and hover/);
  });

  it("refuses a field its kind does not take, naming it", () => {
    expect(() => parse([{ press: { selector: "a" }, hold: 100 }])).toThrow(/hold/);
    expect(() => parse([{ glide: 300, offset: 10 }])).toThrow(/offset only goes with a glide to a target/);
  });

  it("refuses the screenshot tool's click: a press here is the pointer, a key is key", () => {
    expect(() => parse([{ click: { selector: "a" } }])).toThrow(/no action/);
    expect(() => parse([{ press: "Escape" }])).toThrow(/not a target/);
  });

  it("refuses a bad target, a bad duration and an unknown width or locale", () => {
    expect(() => parse([{ press: { role: "nonsense" } }])).toThrow(/not an ARIA role/);
    expect(() => parse([{ wait: -1 }])).toThrow(/milliseconds/);
    expect(() => parse([{ wait: 1, viewports: ["tablet"] }])).toThrow(/viewports/);
    expect(() => parse([{ caption: { sv: "Hej" } }])).toThrow(/sv/);
  });
});

describe("actionsFor", () => {
  const catalogue: Record<string, Record<string, unknown>> = { en: { title: "Shop" }, fi: { title: "Kauppa" } };
  const readNamespace = (locale: string) => catalogue[locale];

  it("keeps the actions for the width, resolving messages and captions for the locale", () => {
    const actions = parse([
      { press: { role: "heading", name: { message: "shop.title" } } },
      { wait: 10, viewports: ["mobile"] },
      { caption: { en: "Hello", fi: "Hei" } },
    ]);
    expect(actionsFor(actions, { slug: "shop", locale: "fi", viewport: "desktop" }, readNamespace)).toEqual([
      { kind: "press", pause: 0, viewports: null, number: 1, target: { role: "heading", name: "Kauppa" } },
      { kind: "caption", pause: 0, viewports: null, number: 3, caption: "Hei" },
    ]);
  });

  it("refuses a caption with no text for the locale, before anything records", () => {
    const actions = parse([{ caption: { en: "Hello" } }]);
    expect(() => actionsFor(actions, { slug: "shop", locale: "fi", viewport: "desktop" }, readNamespace)).toThrow(
      /no fi text/,
    );
  });
});

describe("localePath", () => {
  it("prefixes the locale, and the home is /{locale}", () => {
    expect(localePath("fi", "/shop")).toBe("/fi/shop");
    expect(localePath("en", "/")).toBe("/en");
  });
});

describe("frameDurations", () => {
  it("shows each frame until the next, and the last until the recording stopped", () => {
    expect(frameDurations([10, 10.5, 12], 15)).toEqual([0.5, 1.5, 3]);
  });

  it("gives a last frame that arrived at the stop one frame's time", () => {
    const [only] = frameDurations([10], 10);
    expect(only).toBeCloseTo(1 / 30);
  });
});
