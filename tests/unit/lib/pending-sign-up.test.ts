import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  PENDING_SIGN_UP_COOKIE_NAME,
  mintPendingSignUp,
  pendingSignUpCookieOptions,
  readPendingSignUp,
} from "@/lib/pending-sign-up";
import { signHmac } from "@/lib/hmac";

const USER = "0b6c1f1e-6a4e-4f63-9a43-3c1d2f8e7a10";
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const MINUTE = 60 * 1000;

function base64Url(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}

describe("the pending sign-up cookie", () => {
  beforeEach(() => {
    vi.stubEnv("PIN_COOKIE_SECRET", "unit-test-pin-secret");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is named plainly, without a __Host- prefix", () => {
    expect(PENDING_SIGN_UP_COOKIE_NAME).toBe("sog_pending_sign_up");
  });

  it("reads back what was minted, with the time it was minted", async () => {
    const value = await mintPendingSignUp(
      { authUserId: USER, as: "gedu", redirect: "/fi/kauppa/abc-123" },
      NOW,
    );

    expect(await readPendingSignUp(value, NOW + MINUTE)).toEqual({
      authUserId: USER,
      issuedAtMs: NOW,
      as: "gedu",
      redirect: "/fi/kauppa/abc-123",
    });
  });

  it("carries no redirect when none was given", async () => {
    const value = await mintPendingSignUp(
      { authUserId: USER, as: "parent", redirect: null },
      NOW,
    );

    expect(await readPendingSignUp(value, NOW)).toMatchObject({
      as: "parent",
      redirect: null,
    });
  });

  it("is base64url JSON with the short keys, then a hex signature", async () => {
    const value = await mintPendingSignUp(
      { authUserId: USER, as: "parent", redirect: null },
      NOW,
    );

    const [segment, signature] = value.split(".");
    expect(segment).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.parse(Buffer.from(segment, "base64url").toString("utf8"))).toEqual({
      u: USER,
      t: NOW,
      as: "parent",
      r: null,
    });
    // Signed over its own prefix, so no other flow's value can stand in.
    expect(signature).toBe(await signHmac(`pending-sign-up:${segment}`));
  });

  it("keeps a redirect outside ASCII intact", async () => {
    const value = await mintPendingSignUp(
      { authUserId: USER, as: "parent", redirect: "/fi/tutustu/äiti" },
      NOW,
    );

    expect((await readPendingSignUp(value, NOW))?.redirect).toBe("/fi/tutustu/äiti");
  });

  it("holds for 30 minutes and no longer", async () => {
    const value = await mintPendingSignUp(
      { authUserId: USER, as: "parent", redirect: null },
      NOW,
    );

    expect(await readPendingSignUp(value, NOW + 30 * MINUTE)).not.toBeNull();
    expect(await readPendingSignUp(value, NOW + 30 * MINUTE + 1)).toBeNull();
  });

  it("refuses a payload changed after signing", async () => {
    const value = await mintPendingSignUp(
      { authUserId: USER, as: "parent", redirect: null },
      NOW,
    );
    const [, signature] = value.split(".");
    const forged = base64Url(
      JSON.stringify({ u: USER, t: NOW, as: "gedu", r: null }),
    );

    expect(await readPendingSignUp(`${forged}.${signature}`, NOW)).toBeNull();
  });

  it("refuses a value signed under another secret", async () => {
    const value = await mintPendingSignUp(
      { authUserId: USER, as: "parent", redirect: null },
      NOW,
    );
    vi.stubEnv("PIN_COOKIE_SECRET", "a-different-secret");

    expect(await readPendingSignUp(value, NOW)).toBeNull();
  });

  it("refuses a signed payload of the wrong shape", async () => {
    for (const payload of [
      { u: USER, t: NOW, as: "admin", r: null },
      { u: "", t: NOW, as: "parent", r: null },
      { u: USER, t: "now", as: "parent", r: null },
      { u: USER, t: NOW, as: "parent" },
    ]) {
      const segment = base64Url(JSON.stringify(payload));
      const signature = await signHmac(`pending-sign-up:${segment}`);
      expect(await readPendingSignUp(`${segment}.${signature}`, NOW)).toBeNull();
    }
  });

  it("refuses a signed segment that is not JSON", async () => {
    const segment = base64Url("not json");
    const signature = await signHmac(`pending-sign-up:${segment}`);

    expect(await readPendingSignUp(`${segment}.${signature}`, NOW)).toBeNull();
  });

  it.each([undefined, null, "", "no-dot", "a.b.c", "."])(
    "refuses the malformed value %j",
    async (value) => {
      expect(await readPendingSignUp(value, NOW)).toBeNull();
    },
  );

  it("is httpOnly, SameSite=Lax, site-wide and 30 minutes long", () => {
    expect(pendingSignUpCookieOptions()).toEqual({
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      path: "/",
      maxAge: 30 * 60,
    });
  });

  it("is Secure in production", () => {
    vi.stubEnv("NODE_ENV", "production");

    expect(pendingSignUpCookieOptions().secure).toBe(true);
  });
});
