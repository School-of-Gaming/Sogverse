import { describe, expect, it } from "vitest";
import { PATHNAMES } from "@/i18n/pathnames";
import { MARKETING_PAGES, marketingPagePath } from "@/lib/marketing-pages";

/**
 * ============================================================================
 * The marketing pages the consent-answer tally records an answer against.
 * ============================================================================
 *
 * Every other page's answers are counted under no page, so what is worth
 * pinning is that every entry names a route that exists, and that a raw path
 * maps to its internal path only when it is one of them.
 */
describe("the marketing pages", () => {
  it("names only routes the app actually declares", () => {
    for (const template of MARKETING_PAGES) {
      expect(Object.keys(PATHNAMES)).toContain(template);
    }
  });
});

describe("marketingPagePath", () => {
  const productId = "3f0c2a9e-7b1d-4c5e-9a8f-2d6b4e1c0a7f";

  it.each([
    ["/", "/"],
    [`/fi/kauppa/${productId}`, `/shop/${productId}`],
    [`/shop/${productId}`, `/shop/${productId}`],
    ["/fr/decouvrir/minecraft-ete", "/discover/minecraft-ete"],
    ["/fi/login", "/login"],
  ])("answers %s as %s", (value, internalPath) => {
    expect(marketingPagePath(value)).toBe(internalPath);
  });

  it.each([
    ["a page off the list", "/fi/parent/gamers/123"],
    ["a token page", "/reset-password"],
    ["a path matching no route", "/fi/nowhere"],
    ["a query", "/login?redirect=/parent"],
    ["a fragment", "/fi/kauppa#top"],
    ["an absolute URL", "https://evil.test/fi/kauppa"],
    ["a protocol-relative URL", "//evil.test/fi/kauppa"],
    ["a dot segment", "/fi/../kauppa"],
    ["an empty value", ""],
  ])("refuses %s", (_label, value) => {
    expect(marketingPagePath(value)).toBeNull();
  });
});
