import { describe, expect, it } from "vitest";
import {
  TOKEN_PAGES,
  addressMayBeReported,
  carriesToken,
  isTokenPage,
  mayCarryAdScripts,
  roleMayBeTracked,
  type AdViewer,
} from "@/lib/ad-tracking-scope";

const CHILD_ID = "0b6f3c1e-6a43-4d55-9a2a-6f0f0d3f9b21";
const PRODUCT_ID = "5d9c2b7a-1f2e-4c3d-8a9b-0c1d2e3f4a5b";

describe("isTokenPage", () => {
  it("is true for every token page and for no route at all", () => {
    for (const template of TOKEN_PAGES) expect(isTokenPage(template)).toBe(true);
    expect(isTokenPage(null)).toBe(true);
  });

  it("is false for an ordinary page", () => {
    expect(isTokenPage("/shop/[id]")).toBe(false);
    expect(isTokenPage("/parent/gamers/[id]")).toBe(false);
  });
});

describe("carriesToken", () => {
  it.each([
    ["/fi/reset-password", "?code=abc"],
    ["/sv/reset-pin", "?token=abc"],
    ["/fr/verify-email", "?token=abc"],
    ["/fi/seat-offer", "?offer=abc"],
    ["/en/link-discord", "?token=abc"],
    ["/sv/link-slack", "?token=abc"],
    ["/fi/oauth/consent", "?authorization_id=abc"],
    ["/fr/voice/ROOMCODE", ""],
  ])("refuses the token page %s", (pathname, search) => {
    expect(carriesToken(pathname, search)).toBe(true);
  });

  it("refuses an address matching no route", () => {
    expect(carriesToken("/fi/reset-pasword", "?token=abc")).toBe(true);
    expect(carriesToken("/en/nothing/here/at/all", "")).toBe(true);
  });

  it("allows an ordinary page in a translated slug", () => {
    expect(carriesToken(`/fi/kauppa/${PRODUCT_ID}`, "?utm_source=x")).toBe(false);
    expect(carriesToken("/fr/boutique", "")).toBe(false);
  });

  it("allows a parent's page naming a child", () => {
    expect(carriesToken(`/fi/parent/gamers/${CHILD_ID}`, "")).toBe(false);
  });

  it("refuses a sign-in bounce carrying a token page in its redirect", () => {
    const back = "/fi/link-discord?token=secret";
    expect(
      carriesToken("/fi/login", `?redirect=${encodeURIComponent(back)}`),
    ).toBe(true);
    expect(
      carriesToken("/en/login", "?redirect=/en/oauth/consent?authorization_id=x"),
    ).toBe(true);
  });

  it("allows a sign-in bounce back to a product page", () => {
    expect(carriesToken("/en/login", `?redirect=/shop/${PRODUCT_ID}`)).toBe(false);
    expect(
      carriesToken("/fi/login", `?redirect=/fi/kauppa/${PRODUCT_ID}`),
    ).toBe(false);
  });

  it("reads every auth step's return target, and back, as return paths", () => {
    expect(carriesToken("/en/sign-up", "?redirect=/en/reset-pin")).toBe(true);
    expect(carriesToken("/en/parent/unlock", "?redirect=/en/verify-email?token=x")).toBe(
      true,
    );
    expect(
      carriesToken(`/en/voice/group/${CHILD_ID}`, "?back=/en/seat-offer?offer=x"),
    ).toBe(true);
    expect(
      carriesToken(`/en/voice/group/${CHILD_ID}`, "?back=/en/parent"),
    ).toBe(false);
  });

  it("checks every occurrence of a repeated return-path key", () => {
    expect(
      carriesToken(
        "/en/login",
        `?redirect=/shop/${PRODUCT_ID}&redirect=/en/verify-email?token=x`,
      ),
    ).toBe(true);
  });

  it("refuses a return path that is external or names no route", () => {
    expect(carriesToken("/en/login", "?redirect=https://evil.example/")).toBe(true);
    expect(carriesToken("/en/login", "?redirect=//evil.example/")).toBe(true);
    expect(carriesToken("/en/login", "?redirect=/en/no-such-page")).toBe(true);
    expect(carriesToken("/en/login", "?redirect=")).toBe(true);
  });

  it("reads one nested return path and refuses any deeper", () => {
    const nestedSafe = `/en/sign-up?redirect=/shop/${PRODUCT_ID}`;
    expect(
      carriesToken("/en/login", `?redirect=${encodeURIComponent(nestedSafe)}`),
    ).toBe(false);

    const nestedToken = "/en/sign-up?redirect=/en/link-slack?token=x";
    expect(
      carriesToken("/en/login", `?redirect=${encodeURIComponent(nestedToken)}`),
    ).toBe(true);

    const deeper = `/en/sign-up?redirect=${encodeURIComponent(
      `/en/login?redirect=/shop/${PRODUCT_ID}`,
    )}`;
    expect(
      carriesToken("/en/login", `?redirect=${encodeURIComponent(deeper)}`),
    ).toBe(true);
  });
});

describe("addressMayBeReported", () => {
  const month = `?redirect=${encodeURIComponent("/fi/gedu/invoicing?month=2026-11")}`;

  it("withholds every address that carries a token", () => {
    expect(addressMayBeReported("/fi/reset-password", "?code=abc")).toBe(false);
    expect(
      addressMayBeReported("/fi/login", "?redirect=/fi/link-discord?token=secret"),
    ).toBe(false);
    expect(addressMayBeReported("/en/nothing/here/at/all", "")).toBe(false);
  });

  it("reports an auth step returning to a public page", () => {
    expect(
      addressMayBeReported("/fi/login", `?redirect=/fi/kauppa/${PRODUCT_ID}`),
    ).toBe(true);
    expect(addressMayBeReported("/en/register", "?redirect=/en/discover/roblox")).toBe(
      true,
    );
    expect(addressMayBeReported("/sv/sign-up", "?redirect=/sv")).toBe(true);
  });

  it("reports an auth step with no target", () => {
    expect(addressMayBeReported("/fi/login", "")).toBe(true);
    expect(addressMayBeReported("/en/register-gedu", "?error=x")).toBe(true);
  });

  it("withholds an auth step returning to a page behind the sign-in", () => {
    for (const step of ["/fi/login", "/fi/register", "/fi/register-gedu", "/fi/sign-up"]) {
      expect(addressMayBeReported(step, month)).toBe(false);
    }
    expect(
      addressMayBeReported("/en/parent/unlock", `?redirect=/en/parent/gamers/${CHILD_ID}`),
    ).toBe(false);
  });

  it("withholds the admin previews and the group room beneath public prefixes", () => {
    expect(
      addressMayBeReported("/en/login", "?redirect=/en/library/some-article/preview"),
    ).toBe(false);
    expect(
      addressMayBeReported("/en/login", `?redirect=/en/voice/group/${CHILD_ID}`),
    ).toBe(false);
  });

  it("checks every occurrence of a repeated target", () => {
    expect(
      addressMayBeReported(
        "/en/login",
        `?redirect=/shop/${PRODUCT_ID}&redirect=/en/gedu/invoicing`,
      ),
    ).toBe(false);
  });

  it("reads a target only on an auth step's page", () => {
    expect(
      addressMayBeReported(`/fi/kauppa/${PRODUCT_ID}`, "?redirect=/fi/gedu/invoicing"),
    ).toBe(true);
  });
});

describe("roleMayBeTracked", () => {
  it.each<[AdViewer, boolean]>([
    [{ signedIn: false, role: null }, true],
    [{ signedIn: true, role: "customer" }, true],
    [{ signedIn: true, role: "gamer" }, false],
    [{ signedIn: true, role: "admin" }, false],
    [{ signedIn: true, role: "gedu" }, false],
    [{ signedIn: true, role: null }, false],
  ])("%o → %s", (viewer, expected) => {
    expect(roleMayBeTracked(viewer)).toBe(expected);
  });
});

describe("mayCarryAdScripts", () => {
  const parent: AdViewer = { signedIn: true, role: "customer" };

  it("needs both a trackable viewer and an address that may be reported", () => {
    expect(mayCarryAdScripts(parent, "/fi/kauppa", "")).toBe(true);
    expect(mayCarryAdScripts(parent, "/fi/reset-password", "")).toBe(false);
    expect(
      mayCarryAdScripts(parent, "/fi/parent/unlock", "?redirect=/fi/parent/settings"),
    ).toBe(false);
    expect(
      mayCarryAdScripts({ signedIn: false, role: null }, "/fi/login", "?redirect=/fi/kauppa"),
    ).toBe(true);
    expect(
      mayCarryAdScripts({ signedIn: true, role: "gamer" }, "/fi/kauppa", ""),
    ).toBe(false);
  });
});
