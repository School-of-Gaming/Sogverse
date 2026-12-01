import { afterAll, describe, expect, it, vi } from "vitest";

// The config builds its image patterns from this at load; nothing here reads it.
vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
afterAll(() => vi.unstubAllEnvs());

const { default: nextConfig } = await import("@/../next.config");

/** Whether a crawler with this user agent gets its metadata inside `<head>`. */
function getsMetadataInHead(userAgent: string): boolean {
  const bots = nextConfig.htmlLimitedBots;
  if (bots === undefined) throw new Error("next.config sets no htmlLimitedBots");
  return bots.test(userAgent);
}

describe("crawlers that get a page's metadata inside <head>", () => {
  // Google reads a canonical and hreflang only from <head>; Next's default
  // list leaves the search crawler off it.
  it("include Googlebot, desktop and smartphone", () => {
    expect(
      getsMetadataInHead("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"),
    ).toBe(true);
    expect(
      getsMetadataInHead(
        "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      ),
    ).toBe(true);
  });

  it("still include the bots on Next's own list", () => {
    expect(getsMetadataInHead("Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)")).toBe(true);
    expect(getsMetadataInHead("facebookexternalhit/1.1")).toBe(true);
  });

  it("leave people's browsers on the streamed page", () => {
    expect(
      getsMetadataInHead(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      ),
    ).toBe(false);
  });
});
