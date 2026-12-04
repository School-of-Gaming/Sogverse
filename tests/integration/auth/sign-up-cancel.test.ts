import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { POST } from "@/app/api/auth/sign-up/cancel/route";

// The sign-up page's "Use another account": the pending sign-up goes, and the
// browser is sent to the login page as a full-page GET. Nothing else happens.

describe("POST /api/auth/sign-up/cancel", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_ORIGIN);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("expires the pending sign-up and answers a 303 to the login page", () => {
    const response = POST(
      new Request("http://localhost:3000/api/auth/sign-up/cancel", {
        method: "POST",
        headers: { host: "localhost:3000", cookie: "sog_pending_sign_up=anything" },
      }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://localhost:3000/login");
    const cookie = response.cookies.get("sog_pending_sign_up");
    expect(cookie?.value).toBe("");
    expect(cookie?.maxAge).toBe(0);
  });

  it("sends a spoofed host to the site's own origin", () => {
    const response = POST(
      new Request("http://evil.example/api/auth/sign-up/cancel", {
        method: "POST",
        headers: { host: "evil.example" },
      }),
    );

    expect(response.headers.get("location")).toBe(`${SITE_ORIGIN}/login`);
  });
});
