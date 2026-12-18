import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authStepHref,
  authStepUrl,
  completeAuthStep,
  readReturnTarget,
  requestedTarget,
  resolveReturnTarget,
  signInTarget,
} from "@/lib/navigation/return-target";

/**
 * The return target: every page is one, so a sign-in always lands where the
 * visitor was going. What is refused is what is not a page to return to —
 * off-site, not a page at all, an auth step, a target inside a target, or one
 * too long to carry.
 */

describe("resolveReturnTarget", () => {
  it.each([
    // Any page, protected or public, in any locale, with its query.
    ["/fi/gedu/invoicing?month=2026-11"],
    ["/fi/gedu/clubs/abc-123?groupId=g"],
    ["/en/admin"],
    ["/fi/parent"],
    ["/fi/kauppa/abc-123?date=2026-12-26"],
    ["/sv/butik/abc-123"],
    ["/fr/decouvrir/abc-123"],
    ["/en/cancel/5b0f1c2e-8d4a-4f6b-9c3e-2a7d1e0b4f58"],
    ["/en/oauth/consent?authorization_id=abc"],
    ["/fi/link-discord?token=abc"],
    ["/fi"],
    // A bare path, which the proxy prefixes on arrival.
    ["/gedu/clubs/abc-123"],
  ])("returns %s exactly as it came", (target) => {
    expect(resolveReturnTarget(target)).toBe(target);
  });

  it.each([
    [null],
    [undefined],
    [""],
    // Off-site, in every spelling resolveInternalPath refuses.
    ["https://evil.example/fi/parent"],
    ["//evil.example/fi/parent"],
    ["/\\evil.example"],
    ["javascript:alert(1)"],
    // On the origin as written, but resolving to a protocol-relative path.
    ["/.//fi/kauppa?date=1"],
    ["/fi/..//evil.example"],
    ["/%2e//evil.example"],
    ["/./\\evil.example"],
    // Resolving to `//` and a host that does not parse.
    ["/.//"],
    ["/a/..//"],
    ["/./\\"],
    ["/.//?x=1"],
    ["/.//a b"],
    ["/.//%"],
    ["/.//:80"],
    // Not a page.
    ["/api/auth/signout"],
    ["/_next/static/chunk.js"],
    ["/favicon.ico"],
    ["/fi/no-such-page"],
    // Every auth step, in any locale, with or without a query.
    ["/fi/login"],
    ["/en/register?redirect=%2Fen%2Fparent"],
    ["/fi/register-gedu"],
    ["/fi/sign-up?as=gedu"],
    ["/fi/parent/unlock"],
    ["/sv/parent/unlock"],
    ["/fi/parent/unlock?redirect=%2Ffi%2Fkauppa"],
    ["/parent/unlock"],
    // A target carrying a target of its own.
    ["/fi/gedu/clubs/abc-123?redirect=%2Ffi%2Fadmin"],
  ])("refuses %s", (target) => {
    expect(resolveReturnTarget(target)).toBeNull();
  });

  it("resolves `..` before matching, so the destination checked is the real one", () => {
    expect(resolveReturnTarget("/fi/kauppa/../login")).toBeNull();
    expect(resolveReturnTarget("/fi/login/../parent")).toBe("/fi/parent");
  });

  it("refuses a target over the length cap", () => {
    expect(resolveReturnTarget(`/fi/parent?q=${"x".repeat(1500)}`)).toBeNull();
  });
});

describe("readReturnTarget", () => {
  it("reads the target a query string, a form or a page's searchParams carries", () => {
    const target = "/fi/kauppa/abc-123?date=2026-12-26";
    const form = new FormData();
    form.set("redirect", target);
    expect(readReturnTarget(new URLSearchParams({ redirect: target }))).toBe(target);
    expect(readReturnTarget(form)).toBe(target);
    expect(readReturnTarget({ redirect: target, error: "x" })).toBe(target);
  });

  it("resolves what it reads, refusing what the resolver refuses", () => {
    expect(readReturnTarget(new URLSearchParams({ redirect: "//evil.example" }))).toBeNull();
    expect(readReturnTarget({ redirect: "/.//fi/kauppa" })).toBeNull();
    expect(readReturnTarget({ redirect: "/fi/login" })).toBeNull();
  });

  it("reads none from a missing parameter", () => {
    expect(readReturnTarget(new URLSearchParams())).toBeNull();
    expect(readReturnTarget(new FormData())).toBeNull();
    expect(readReturnTarget({})).toBeNull();
  });

  it("reads none from a repeated parameter, in every form", () => {
    const repeated = [
      ["redirect", "/fi/parent/billing"],
      ["redirect", "/fi/kauppa"],
    ];
    const form = new FormData();
    for (const [name, value] of repeated) form.append(name, value);
    expect(readReturnTarget(new URLSearchParams(repeated))).toBeNull();
    expect(readReturnTarget(form)).toBeNull();
    expect(readReturnTarget({ redirect: ["/fi/parent/billing", "/fi/kauppa"] })).toBeNull();
  });
});

describe("requestedTarget", () => {
  it("is the path and query the request was for", () => {
    expect(requestedTarget("/fi/gedu/invoicing", "?month=2026-11")).toBe(
      "/fi/gedu/invoicing?month=2026-11",
    );
    expect(requestedTarget("/fi/kauppa/abc-123", "")).toBe("/fi/kauppa/abc-123");
  });

  it("is the target an auth step already carries, never the step", () => {
    expect(
      requestedTarget("/fi/parent/unlock", "?redirect=%2Ffi%2Fkauppa%2Fabc%3Fdate%3D2026-12-26"),
    ).toBe("/fi/kauppa/abc?date=2026-12-26");
    expect(requestedTarget("/fi/login", "?redirect=%2Ffi%2Fparent")).toBe("/fi/parent");
  });

  it("is none for an auth step carrying no target, or a refused one", () => {
    expect(requestedTarget("/fi/parent/unlock", "")).toBeNull();
    expect(requestedTarget("/fi/login", "?redirect=https%3A%2F%2Fevil.example")).toBeNull();
    expect(
      requestedTarget("/fi/login", "?redirect=%2F.%2F%2Ffi%2Fparent%2Fchange-pin"),
    ).toBeNull();
  });

  it("is none for a request naming no page", () => {
    expect(requestedTarget("/api/auth/signout", "")).toBeNull();
    expect(requestedTarget("/fi/no-such-page", "")).toBeNull();
  });

  it("keeps the path and drops the query when the whole is too long to carry", () => {
    expect(requestedTarget("/fi/gedu/invoicing", `?q=${"x".repeat(1500)}`)).toBe(
      "/fi/gedu/invoicing",
    );
  });

  it("keeps the path when the query carries a target of its own", () => {
    expect(requestedTarget("/fi/gedu/clubs/abc", "?redirect=%2Ffi%2Fadmin")).toBe(
      "/fi/gedu/clubs/abc",
    );
  });
});

describe("authStepUrl", () => {
  it("carries the target as `redirect`, encoded", () => {
    expect(authStepUrl("login", "/fi/kauppa/abc?date=2026-12-26")).toBe(
      "/login?redirect=%2Ffi%2Fkauppa%2Fabc%3Fdate%3D2026-12-26",
    );
  });

  it("is prefixed when given a locale, and bare otherwise", () => {
    expect(authStepUrl("unlock", "/fi/parent/clubs/x", { locale: "fi" })).toBe(
      "/fi/parent/unlock?redirect=%2Ffi%2Fparent%2Fclubs%2Fx",
    );
    expect(authStepUrl("register", null)).toBe("/register");
  });

  it("keeps the step's own query beside the target", () => {
    expect(authStepUrl("login", "/fi/parent", { locale: "fi", query: { error: "oauth_cancelled" } })).toBe(
      "/fi/login?error=oauth_cancelled&redirect=%2Ffi%2Fparent",
    );
  });
});

describe("authStepHref", () => {
  it("names the step's route and carries the target in its query", () => {
    expect(authStepHref("registerGedu", "/fi/gedu")).toEqual({
      pathname: "/register-gedu",
      query: { redirect: "/fi/gedu" },
    });
    expect(authStepHref("login", null, { error: "sign_up_retry" })).toEqual({
      pathname: "/login",
      query: { error: "sign_up_retry" },
    });
  });
});

describe("signInTarget", () => {
  it("counts the role's own dashboard root as no target", () => {
    expect(signInTarget("/fi/parent", "customer")).toBeNull();
    expect(signInTarget("/fi/parent/", "customer")).toBeNull();
    expect(signInTarget("/en/gedu", "gedu")).toBeNull();
  });

  it("counts a page under another role's dashboard as no target", () => {
    expect(signInTarget("/fi/gamer/clubs/abc-123", "customer")).toBeNull();
    expect(signInTarget("/fi/parent?tab=x", "gedu")).toBeNull();
    expect(signInTarget("/en/admin/products/abc", "gedu")).toBeNull();
    expect(signInTarget("/fi/gedu/invoicing?month=2026-11", "admin")).toBeNull();
  });

  it("keeps every page of the role's own and every page no role owns", () => {
    expect(signInTarget("/fi/parent/billing", "customer")).toBe("/fi/parent/billing");
    expect(signInTarget("/fi/gamer/clubs/abc-123", "gamer")).toBe("/fi/gamer/clubs/abc-123");
    expect(signInTarget("/fi/kauppa/abc-123?date=2026-12-26", "customer")).toBe(
      "/fi/kauppa/abc-123?date=2026-12-26",
    );
    expect(signInTarget("/en/settings", "gedu")).toBe("/en/settings");
    expect(signInTarget(null, "admin")).toBeNull();
  });
});

describe("completeAuthStep", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubLocation() {
    const location = { href: "" };
    vi.stubGlobal("window", { location });
    return location;
  }

  it("navigates to the target", () => {
    const location = stubLocation();
    completeAuthStep("/fi/gedu/clubs/x?groupId=g", "/gedu");
    expect(location.href).toBe("/fi/gedu/clubs/x?groupId=g");
  });

  it("navigates to the fallback when there is no target", () => {
    const location = stubLocation();
    completeAuthStep(null, "/select-profile");
    expect(location.href).toBe("/select-profile");
  });
});
