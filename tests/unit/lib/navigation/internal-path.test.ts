import { describe, it, expect } from "vitest";
import { internalPathname, resolveInternalPath } from "@/lib/navigation/internal-path";

const FALLBACK = "/dashboard";

describe("resolveInternalPath", () => {
  describe("accepts genuine internal paths", () => {
    it("returns a simple absolute path unchanged", () => {
      expect(resolveInternalPath("/gedu/clubs/123", FALLBACK)).toBe(
        "/gedu/clubs/123",
      );
    });

    it("preserves query string and hash", () => {
      expect(resolveInternalPath("/gedu/clubs/123?tab=roster#top", FALLBACK)).toBe(
        "/gedu/clubs/123?tab=roster#top",
      );
    });

    it("returns the root path", () => {
      expect(resolveInternalPath("/", FALLBACK)).toBe("/");
    });
  });

  describe("rejects off-origin / open-redirect vectors", () => {
    it("rejects protocol-relative //host", () => {
      expect(resolveInternalPath("//evil.com", FALLBACK)).toBe(FALLBACK);
    });

    it("rejects backslash-smuggled /\\host (browsers normalize \\ to /)", () => {
      expect(resolveInternalPath("/\\evil.com", FALLBACK)).toBe(FALLBACK);
    });

    it("rejects an absolute https URL", () => {
      expect(resolveInternalPath("https://evil.com", FALLBACK)).toBe(FALLBACK);
    });

    it("coerces a single-slash scheme to a same-origin path (stays on our host)", () => {
      // `https:/evil.com` resolves to `https://<sentinel>/evil.com` — the
      // "evil.com" lands in the PATH, not the host, so it can only ever
      // navigate to a path on our own origin. Safe; returned as-is.
      expect(resolveInternalPath("https:/evil.com", FALLBACK)).toBe("/evil.com");
    });

    it("rejects a leading-tab smuggled protocol-relative path", () => {
      expect(resolveInternalPath("\t//evil.com", FALLBACK)).toBe(FALLBACK);
    });

    it("rejects a non-http scheme", () => {
      expect(resolveInternalPath("javascript:alert(1)", FALLBACK)).toBe(
        FALLBACK,
      );
    });

    it("rejects a userinfo trick that resolves off-origin", () => {
      expect(
        resolveInternalPath("https://internal.invalid@evil.com", FALLBACK),
      ).toBe(FALLBACK);
    });

    it.each([
      ["/.//fi/kauppa?date=1"],
      ["/.//evil.com"],
      ["/a/..//evil.com"],
      ["/..//evil.com"],
      ["/%2e//evil.com"],
      ["/%2E%2E//evil.com"],
      ["/./\\evil.com"],
      ["/.\\/evil.com"],
      ["/./\\\\evil.com"],
    ])("rejects %s, which resolves to a protocol-relative path", (candidate) => {
      // Each stays on the sentinel origin as written, but resolves to a path
      // opening with `//` that a browser, or `new URL(path, request.url)`,
      // reads as a host.
      expect(resolveInternalPath(candidate, FALLBACK)).toBe(FALLBACK);
    });

    it.each([
      ["/.//"],
      ["/a/..//"],
      ["/./\\"],
      ["/.//?x=1"],
      ["/.//a b"],
      ["/.//%"],
      ["/.//:80"],
    ])("refuses %s, which resolves to `//` and a host that does not parse", (candidate) => {
      expect(resolveInternalPath(candidate, FALLBACK)).toBe(FALLBACK);
    });

    it("keeps an encoded slash inside a segment, which no parser reads as a separator", () => {
      expect(resolveInternalPath("/fi/%2F%2Fevil.com", FALLBACK)).toBe("/fi/%2F%2Fevil.com");
    });

    it("collapses .. traversal to the normalized same-origin path", () => {
      // The parser normalizes `..` during construction, so the returned path
      // is the one the browser would actually navigate to — callers that match
      // it against route shapes check the real destination, not the raw
      // string.
      expect(resolveInternalPath("/shop/../admin", FALLBACK)).toBe("/admin");
    });
  });

  describe("missing / malformed input falls back", () => {
    it("falls back on undefined", () => {
      expect(resolveInternalPath(undefined, FALLBACK)).toBe(FALLBACK);
    });

    it("falls back on null", () => {
      expect(resolveInternalPath(null, FALLBACK)).toBe(FALLBACK);
    });

    it("falls back on empty string", () => {
      expect(resolveInternalPath("", FALLBACK)).toBe(FALLBACK);
    });

    it("uses the first entry of a string array", () => {
      expect(resolveInternalPath(["/gedu", "/admin"], FALLBACK)).toBe("/gedu");
    });

    it("falls back when the first array entry is unsafe", () => {
      expect(resolveInternalPath(["//evil.com"], FALLBACK)).toBe(FALLBACK);
    });
  });
});

describe("internalPathname", () => {
  it("drops the query and hash a resolved path keeps", () => {
    expect(internalPathname("/fi/kauppa/123?date=2026-12-26#top")).toBe("/fi/kauppa/123");
  });

  it("returns a bare path unchanged", () => {
    expect(internalPathname("/fi/parent/unlock")).toBe("/fi/parent/unlock");
  });

  it("returns the root for a query on the root", () => {
    expect(internalPathname("/?redirect=%2Fshop")).toBe("/");
  });
});
