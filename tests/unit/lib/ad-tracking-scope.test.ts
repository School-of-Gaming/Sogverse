import { describe, expect, it } from "vitest";
import {
  TOKEN_PAGES,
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

  it("reads next and back as return paths too", () => {
    expect(carriesToken("/en/complete-registration", "?next=/en/reset-pin")).toBe(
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
    const nestedSafe = `/en/complete-registration?redirect=/shop/${PRODUCT_ID}`;
    expect(
      carriesToken("/en/login", `?redirect=${encodeURIComponent(nestedSafe)}`),
    ).toBe(false);

    const nestedToken = "/en/complete-registration?redirect=/en/link-slack?token=x";
    expect(
      carriesToken("/en/login", `?redirect=${encodeURIComponent(nestedToken)}`),
    ).toBe(true);

    const deeper = `/en/complete-registration?redirect=${encodeURIComponent(
      `/en/login?redirect=/shop/${PRODUCT_ID}`,
    )}`;
    expect(
      carriesToken("/en/login", `?redirect=${encodeURIComponent(deeper)}`),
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

  it("needs both a trackable viewer and an address without a token", () => {
    expect(mayCarryAdScripts(parent, "/fi/kauppa", "")).toBe(true);
    expect(mayCarryAdScripts(parent, "/fi/reset-password", "")).toBe(false);
    expect(
      mayCarryAdScripts({ signedIn: true, role: "gamer" }, "/fi/kauppa", ""),
    ).toBe(false);
  });
});
