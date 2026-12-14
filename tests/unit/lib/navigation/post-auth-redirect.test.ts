import { describe, it, expect } from "vitest";
import { resolveSafeRedirect } from "@/lib/navigation/post-auth-redirect";

describe("resolveSafeRedirect", () => {
  it("returns null when no redirect is provided", () => {
    expect(resolveSafeRedirect(null)).toBe(null);
    expect(resolveSafeRedirect("")).toBe(null);
  });

  it("allows shop product detail pages", () => {
    expect(resolveSafeRedirect("/shop/abc-123")).toBe("/shop/abc-123");
  });

  it("allows municipality-club product detail pages", () => {
    // `/schools/[municipalityName]/[id]` renders the same ProductDetailPage
    // as `/shop/[id]`, so its sign-in CTA must round-trip back here too.
    expect(resolveSafeRedirect("/schools/helsinki/abc-123")).toBe(
      "/schools/helsinki/abc-123"
    );
  });

  it("keeps a product page's picked session date, in any locale", () => {
    // A trial's date picked before signing in rides on the return path, and
    // is picked again on arrival.
    expect(resolveSafeRedirect("/shop/abc-123?date=2026-01-19")).toBe(
      "/shop/abc-123?date=2026-01-19",
    );
    expect(resolveSafeRedirect("/fi/kauppa/abc-123?date=2026-01-19")).toBe(
      "/fi/kauppa/abc-123?date=2026-01-19",
    );
    expect(resolveSafeRedirect("/schools/helsinki/abc-123?date=2026-01-19")).toBe(
      "/schools/helsinki/abc-123?date=2026-01-19",
    );
  });

  it("rejects the bare shop listing (no trailing id)", () => {
    // Without the trailing slash this is just the listing page; the
    // post-auth redirect is meant to land users back on a specific
    // product they were trying to enroll in.
    expect(resolveSafeRedirect("/shop")).toBe(null);
  });

  it("rejects the bare schools listing (no trailing slug)", () => {
    expect(resolveSafeRedirect("/schools")).toBe(null);
  });

  it("rejects the retired per-type storefront roots", () => {
    expect(resolveSafeRedirect("/clubs/abc-123")).toBe(null);
    expect(resolveSafeRedirect("/camps/abc-123")).toBe(null);
    expect(resolveSafeRedirect("/events/abc-123")).toBe(null);
  });

  it("rejects arbitrary paths", () => {
    expect(resolveSafeRedirect("/admin")).toBe(null);
    expect(resolveSafeRedirect("/parent/billing")).toBe(null);
    expect(resolveSafeRedirect("/")).toBe(null);
  });

  it("rejects open-redirect attempts to external hosts", () => {
    expect(resolveSafeRedirect("https://evil.example.com")).toBe(null);
    expect(resolveSafeRedirect("//evil.example.com/shop/x")).toBe(null);
    expect(resolveSafeRedirect("javascript:alert(1)")).toBe(null);
  });

  it("rejects prefix-confusion attempts", () => {
    // `/shopxyz` shares the prefix `/shop` but isn't `/shop/<id>`.
    // The allowlist requires the trailing slash specifically to block this.
    expect(resolveSafeRedirect("/shopxyz")).toBe(null);
  });

  it("rejects path traversal that escapes the /shop/ allowlist", () => {
    // `/shop/../admin` passes a naive startsWith("/shop/"), but the browser
    // normalizes it to `/admin` on navigation. We normalize (collapse `..`)
    // BEFORE the prefix check, so the allowlist sees the real destination.
    expect(resolveSafeRedirect("/shop/../admin")).toBe(null);
    expect(resolveSafeRedirect("/shop/../../parent/billing")).toBe(null);
    // Percent-encoded dot-dot is a double-dot segment per the URL spec.
    expect(resolveSafeRedirect("/shop/%2e%2e/admin")).toBe(null);
  });

  it("admits the OAuth consent page with its authorization id, in any locale", () => {
    // The consent page's id is the whole of the authorization: a sign-in that
    // came back without its query would strand the admin on a dead page.
    expect(resolveSafeRedirect("/en/oauth/consent?authorization_id=abc")).toBe(
      "/en/oauth/consent?authorization_id=abc",
    );
    expect(resolveSafeRedirect("/fi/oauth/consent?authorization_id=abc")).toBe(
      "/fi/oauth/consent?authorization_id=abc",
    );
  });

  it("admits the consent page exactly, never what sits beneath it", () => {
    expect(resolveSafeRedirect("/oauth/consent/../../admin")).toBe(null);
    expect(resolveSafeRedirect("/oauth/consentx")).toBe(null);
    expect(resolveSafeRedirect("/oauth")).toBe(null);
  });

  it("admits the Discord link page with its token, in any locale", () => {
    // The token is single-use and the only way back to it is `/link` again, so
    // a sign-in that dropped it would strand the Gedu on a dead page.
    expect(resolveSafeRedirect("/en/link-discord?token=abc")).toBe(
      "/en/link-discord?token=abc",
    );
    expect(resolveSafeRedirect("/fi/link-discord?token=abc")).toBe(
      "/fi/link-discord?token=abc",
    );
  });

  it("admits the Discord link page exactly, never what sits beneath it", () => {
    expect(resolveSafeRedirect("/link-discord/../admin")).toBe(null);
    expect(resolveSafeRedirect("/link-discordx")).toBe(null);
    expect(resolveSafeRedirect("/en/link-discord/extra")).toBe(null);
  });

  it("admits the Slack link page with its token, exactly", () => {
    expect(resolveSafeRedirect("/fi/link-slack?token=abc")).toBe("/fi/link-slack?token=abc");
    expect(resolveSafeRedirect("/link-slackx")).toBe(null);
    expect(resolveSafeRedirect("/en/link-slack/extra")).toBe(null);
  });

  it("admits a landing page at either address, in any locale's slug", () => {
    // A link to register or sign in may bring the reader back to the page
    // they were reading, in the language they read it in.
    expect(resolveSafeRedirect("/en/discover/parents-guide")).toBe("/en/discover/parents-guide");
    expect(resolveSafeRedirect("/fi/tutustu/vanhempien-opas")).toBe("/fi/tutustu/vanhempien-opas");
    expect(resolveSafeRedirect("/sv/upptack/abc-123")).toBe("/sv/upptack/abc-123");
    expect(resolveSafeRedirect("/fr/decouvrir/abc-123")).toBe("/fr/decouvrir/abc-123");
  });

  it("admits the landing page exactly, never its preview or the bare segment", () => {
    expect(resolveSafeRedirect("/en/discover/abc-123/preview")).toBe(null);
    expect(resolveSafeRedirect("/fi/tutustu/abc-123/esikatselu")).toBe(null);
    expect(resolveSafeRedirect("/en/discover")).toBe(null);
    expect(resolveSafeRedirect("/en/discoverx/abc-123")).toBe(null);
    expect(resolveSafeRedirect("/en/discover/../admin")).toBe(null);
  });

  it("admits the emailed cancel link's page, in any locale, and nothing beside it", () => {
    // Signed out, the link bounces to sign-in; the parent comes back to the
    // place they set out to cancel.
    const id = "c27f4e90-1b3d-4a5e-8f6a-2d9c0b1e3f47";
    expect(resolveSafeRedirect(`/cancel/${id}`)).toBe(`/cancel/${id}`);
    expect(resolveSafeRedirect(`/fi/cancel/${id}`)).toBe(`/fi/cancel/${id}`);
    expect(resolveSafeRedirect("/en/cancel")).toBe(null);
    expect(resolveSafeRedirect(`/en/cancel/${id}/more`)).toBe(null);
    expect(resolveSafeRedirect(`/en/cancel/${id}/../../admin`)).toBe(null);
  });

  it("normalizes in-allowlist traversal to the real path", () => {
    // A `..` that stays within /shop/ is harmless; it collapses and is
    // returned as the normalized path the browser would actually visit.
    expect(resolveSafeRedirect("/shop/x/../abc-123")).toBe("/shop/abc-123");
  });
});

/**
 * **The page an account is created on is not a destination.** A sign-in lands
 * on a page the reader set out for; the sign-up page is reached only from the
 * OAuth callback, which names it itself.
 */
describe("resolveSafeRedirect and the sign-up page", () => {
  it("refuses the sign-up page", () => {
    expect(resolveSafeRedirect("/fi/sign-up")).toBe(null);
    expect(resolveSafeRedirect("/en/sign-up?as=gedu")).toBe(null);
  });
});
