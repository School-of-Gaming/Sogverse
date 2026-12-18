import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextResponse } from "next/server";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { readPendingSignUp } from "@/lib/pending-sign-up";
import { GET } from "@/app/api/auth/callback/route";

// --- Mocks ---

const mockExchangeCodeForSession = vi.fn();
const mockGetClaims = vi.fn();
const mockSignOut = vi.fn();
const mockProfileQuery = vi.fn();
/** The columns the route asked `profiles` for, as one string. */
const mockProfileSelect = vi.fn<(columns: string) => void>();

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      exchangeCodeForSession: mockExchangeCodeForSession,
      getClaims: mockGetClaims,
      signOut: mockSignOut,
    },
    from: vi.fn(() => ({
      select: vi.fn((columns: string) => {
        mockProfileSelect(columns);
        return {
          eq: vi.fn(() => ({
            maybeSingle: mockProfileQuery,
          })),
        };
      }),
    })),
  })),
}));

const mockAdminProfileUpdate = vi.fn();
const mockForfeitPassword = vi.fn();
const mockSignUpState = vi.fn();
/** `delete_leftover_auth_user_by_id`: the one locked delete of a profile-less row. */
const mockDeleteRow = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "forfeit_password") return mockForfeitPassword(args);
      if (fn === "auth_user_sign_up_state") return mockSignUpState(args);
      if (fn === "delete_leftover_auth_user_by_id") return mockDeleteRow(args);
      throw new Error(`Unexpected rpc in admin mock: ${fn}`);
    },
    from: (table: string) => {
      if (table !== "profiles") {
        throw new Error(`Unexpected table in admin mock: ${table}`);
      }
      return {
        update: (row: Record<string, unknown>) => ({
          eq: (column: string, value: string) =>
            mockAdminProfileUpdate({ row, column, value }),
        }),
      };
    },
  }),
}));

// --- Helpers ---

const SITE_URL = SITE_ORIGIN;
const USER_ID = "user-123";

function createCallbackRequest(
  params: Record<string, string> = {},
  { host = "localhost:3000" }: { host?: string } = {},
): Request {
  const url = new URL(`http://${host}/api/auth/callback`);
  Object.entries(params).forEach(([key, value]) =>
    url.searchParams.set(key, value)
  );
  return new Request(url.toString(), { headers: { host } });
}

function getRedirectUrl(response: Response): URL {
  const location = response.headers.get("location");
  if (!location) throw new Error("No Location header on response");
  return new URL(location);
}

/** Where the redirect goes, as a path plus query. */
function destination(response: Response): string {
  const url = getRedirectUrl(response);
  return `${url.pathname}${url.search}`;
}

/** A successful exchange for an account whose profile reads as given. */
function signedInAs(
  profile: Record<string, unknown> | null,
  identities: Array<{ provider: string; identity_data: Record<string, unknown> }> = [],
) {
  mockExchangeCodeForSession.mockResolvedValue({
    data: { user: { id: USER_ID, identities }, session: {} },
    error: null,
  });
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: USER_ID } },
  });
  mockProfileQuery.mockResolvedValue({ data: profile, error: null });
}

/** What `auth_user_sign_up_state` answers for the exchanged user. */
function authRowIs(
  state: Partial<{
    email: string | null;
    is_clean: boolean;
    has_profile: boolean;
  }> = {},
) {
  mockSignUpState.mockResolvedValue({
    data: [
      {
        email: "new@example.test",
        is_clean: true,
        has_profile: false,
        ...state,
      },
    ],
    error: null,
  });
}

/** The pending sign-up the response carries, read back through the real reader. */
async function pendingSignUpOn(response: NextResponse) {
  return readPendingSignUp(
    response.cookies.get("sog_pending_sign_up")?.value,
    Date.now(),
  );
}

// --- Tests ---

describe("GET /api/auth/callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_URL);
    vi.stubEnv("PIN_COOKIE_SECRET", "callback-test-secret");
    mockSignOut.mockResolvedValue({ error: null });
    mockAdminProfileUpdate.mockResolvedValue({ error: null });
    mockForfeitPassword.mockResolvedValue({ data: null, error: null });
    mockDeleteRow.mockResolvedValue({ data: USER_ID, error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("the origin", () => {
    it("keeps a trusted host", async () => {
      signedInAs({ role: "customer" });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(getRedirectUrl(response).origin).toBe("http://localhost:3000");
    });

    it("falls back to the site URL for a spoofed host", async () => {
      // The Host header is the attacker's to choose; `getOrigin` refuses one
      // it does not trust rather than bouncing the session somewhere else.
      signedInAs({ role: "customer" });

      const response = await GET(
        createCallbackRequest({ code: "valid-code" }, { host: "evil.example" }),
      );

      expect(getRedirectUrl(response).origin).toBe(SITE_URL);
    });
  });

  describe("errors from the provider", () => {
    it("tells a cancelled consent screen apart", async () => {
      const response = await GET(
        createCallbackRequest({ error: "access_denied" }),
      );

      expect(response.status).toBe(307);
      expect(destination(response)).toBe("/login?error=oauth_cancelled");
      expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
    });

    it("reports any other provider error generically", async () => {
      const response = await GET(
        createCallbackRequest({ error: "server_error", code: "valid-code" }),
      );

      expect(destination(response)).toBe("/login?error=auth_callback_error");
      expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
    });

    it("answers in the language the button was pressed in", async () => {
      const response = await GET(
        createCallbackRequest({ error: "access_denied", locale: "fi" }),
      );

      expect(destination(response)).toBe("/fi/login?error=oauth_cancelled");
    });

    it("ignores a locale we do not ship", async () => {
      const response = await GET(
        createCallbackRequest({ error: "access_denied", locale: "de" }),
      );

      expect(destination(response)).toBe("/login?error=oauth_cancelled");
    });

    // Pressing Cancel on Google's screen is not giving up on the page the
    // sign-in set out for: the login page it lands on still leads there.
    it("carries the return target back to the login page", async () => {
      const target = "/fi/gedu/clubs/abc-123?groupId=g";
      const response = await GET(
        createCallbackRequest({ error: "access_denied", locale: "fi", redirect: target }),
      );

      const login = getRedirectUrl(response);
      expect(login.pathname).toBe("/fi/login");
      expect(login.searchParams.get("error")).toBe("oauth_cancelled");
      expect(login.searchParams.get("redirect")).toBe(target);
    });
  });

  it("redirects to login error when no code param", async () => {
    const response = await GET(createCallbackRequest());

    expect(response.status).toBe(307);
    expect(destination(response)).toBe("/login?error=auth_callback_error");
  });

  it("carries the return target on a failed exchange's login bounce", async () => {
    mockExchangeCodeForSession.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "bad code" },
    });

    const response = await GET(
      createCallbackRequest({ code: "bad-code", redirect: "/fi/gedu/invoicing?month=2026-11" }),
    );

    const login = getRedirectUrl(response);
    expect(login.searchParams.get("error")).toBe("auth_callback_error");
    expect(login.searchParams.get("redirect")).toBe("/fi/gedu/invoicing?month=2026-11");
  });

  it("redirects to login error when exchangeCodeForSession fails", async () => {
    mockExchangeCodeForSession.mockResolvedValue({
      error: { message: "Invalid code" },
    });

    const response = await GET(
      createCallbackRequest({ code: "invalid-code" })
    );

    expect(response.status).toBe(307);
    expect(destination(response)).toBe("/login?error=auth_callback_error");
  });

  it("redirects to login error when the session has no claims", async () => {
    mockExchangeCodeForSession.mockResolvedValue({ error: null });
    mockGetClaims.mockResolvedValue({ data: null });

    const response = await GET(createCallbackRequest({ code: "valid-code" }));

    expect(destination(response)).toBe("/login?error=auth_callback_error");
  });

  // Whether an account exists is read off the profile row, so a session whose
  // read failed is revoked rather than routed by a guess.
  it("signs out and refuses when the profile read fails", async () => {
    signedInAs(null);
    mockProfileQuery.mockResolvedValue({
      data: null,
      error: { message: "connection reset" },
    });

    const response = await GET(createCallbackRequest({ code: "valid-code" }));

    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(destination(response)).toBe("/login?error=auth_callback_error");
    expect(mockSignUpState).not.toHaveBeenCalled();
    expect(mockDeleteRow).not.toHaveBeenCalled();
  });

  describe("a gamer account", () => {
    it("is signed out again and refused", async () => {
      signedInAs({ role: "gamer" });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).toHaveBeenCalledTimes(1);
      // Only this session: the gamer's sign-ins elsewhere did nothing wrong.
      expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
      expect(destination(response)).toBe("/login?error=google_gamer");
    });

    it("is refused even with a return target, which the login page keeps", async () => {
      signedInAs({ role: "gamer" });

      const response = await GET(
        createCallbackRequest({ code: "valid-code", redirect: "/shop/abc-123" }),
      );

      expect(destination(response)).toBe(
        "/login?error=google_gamer&redirect=%2Fshop%2Fabc-123",
      );
    });
  });

  describe("an account that exists", () => {
    it("routes a customer to the family selector", async () => {
      signedInAs({ role: "customer" });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(response.status).toBe(307);
      expect(destination(response)).toBe("/select-profile");
      expect(mockSignOut).not.toHaveBeenCalled();
      expect(mockSignUpState).not.toHaveBeenCalled();
    });

    it.each([
      ["admin", "/admin"],
      ["gedu", "/gedu"],
    ])("routes a %s to their dashboard", async (role, path) => {
      signedInAs({ role });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(destination(response)).toBe(path);
    });

    it("lands on a product page's return target", async () => {
      signedInAs({ role: "customer" });

      const response = await GET(
        createCallbackRequest({ code: "valid-code", redirect: "/fi/kauppa/abc-123" }),
      );

      expect(destination(response)).toBe("/fi/kauppa/abc-123");
    });

    it("keeps a product page's picked session date on the return target", async () => {
      signedInAs({ role: "customer" });

      const response = await GET(
        createCallbackRequest({
          code: "valid-code",
          redirect: "/fi/kauppa/abc-123?date=2026-01-19",
        }),
      );

      expect(destination(response)).toBe("/fi/kauppa/abc-123?date=2026-01-19");
    });

    it("lands on any page's return target, its query kept", async () => {
      signedInAs({ role: "gedu" });

      const response = await GET(
        createCallbackRequest({
          code: "valid-code",
          redirect: "/fi/gedu/clubs/abc-123?groupId=g",
        }),
      );

      expect(destination(response)).toBe("/fi/gedu/clubs/abc-123?groupId=g");
    });

    // A target that only says "my account" is what the family selector is the
    // way into, so a parent still meets it.
    it("sends a parent whose target is their own dashboard to the family selector", async () => {
      signedInAs({ role: "customer" });

      const response = await GET(
        createCallbackRequest({ code: "valid-code", redirect: "/fi/parent" }),
      );

      expect(destination(response)).toBe("/select-profile");
    });

    it.each(["/fi/sign-up?as=gedu", "/fi/sign-up", "/fi/login?redirect=%2Ffi", "/api/x"])(
      "ignores the return target %s, which is not a page to return to",
      async (redirect) => {
        signedInAs({ role: "customer" });

        const response = await GET(
          createCallbackRequest({ code: "valid-code", redirect }),
        );

        expect(destination(response)).toBe("/select-profile");
      },
    );

    it("ignores an off-site return target", async () => {
      signedInAs({ role: "customer" });

      const response = await GET(
        createCallbackRequest({
          code: "valid-code",
          redirect: "//evil.example/shop/abc",
        }),
      );

      expect(getRedirectUrl(response).origin).toBe("http://localhost:3000");
      expect(destination(response)).toBe("/select-profile");
    });

    it("sets no pending sign-up", async () => {
      signedInAs({ role: "customer" });

      const response = await GET(
        createCallbackRequest({ code: "valid-code", as: "gedu", locale: "fi" }),
      );

      expect(await pendingSignUpOn(response)).toBeNull();
    });
  });

  /**
   * **Signing in seeds the `locale` cookie from the profile.** The redirect
   * goes to a bare path, which the proxy resolves by the cookie →
   * `Accept-Language` → English ladder — so a Finnish reader signing in on a
   * fresh device lands on `/fi/parent` only because this response carried
   * their stored language with it.
   */
  describe("the locale cookie", () => {
    function signedInWithLocale(locale: string) {
      signedInAs({ role: "customer", locale });
      return GET(createCallbackRequest({ code: "valid-code" }));
    }

    it("carries the profile's locale on the redirect", async () => {
      const response = await signedInWithLocale("fi");

      expect(response.headers.get("set-cookie")).toContain("locale=fi");
    });

    it("follows the profile, not the button's language", async () => {
      signedInAs({ role: "customer", locale: "sv" });

      const response = await GET(
        createCallbackRequest({ code: "valid-code", locale: "fi" }),
      );

      expect(response.headers.get("set-cookie")).toContain("locale=sv");
      expect(destination(response)).toBe("/select-profile");
    });

    it("ignores a stored value we do not ship", async () => {
      // The column is held only to a locale's shape, so a value can outlive
      // the locale it named; writing it would put a segment in the URL that resolves to
      // no locale at all.
      const response = await signedInWithLocale("de");

      expect(response.headers.get("set-cookie")).toBeNull();
    });

    it("reads it on the profile query the route already made", async () => {
      await signedInWithLocale("fi");

      expect(mockProfileSelect).toHaveBeenCalledWith(
        "role, locale, email, email_verified_at",
      );
    });
  });

  /**
   * **A provider sign-in proves the address.** Confirmations are off, so a
   * password account can be opened under someone else's address, and Google
   * then links the real owner's identity to it. Such a sign-in into an account
   * whose address was never verified leaves the account holding only the
   * prover's session and no password: the one it had may be a squatter's.
   */
  describe("an unverified address proven by a provider", () => {
    const EMAIL = "owner@example.test";
    const googleVerified = [
      {
        provider: "google",
        identity_data: { email: "Owner@Example.TEST", email_verified: true },
      },
    ];

    function unverifiedAccount(
      identities: Parameters<typeof signedInAs>[1],
      extra: Record<string, unknown> = {},
    ) {
      signedInAs(
        {
          role: "customer",
          email: EMAIL,
          email_verified_at: null,
          ...extra,
        },
        identities,
      );
    }

    it("revokes every other session, forfeits the password and stamps the address verified", async () => {
      unverifiedAccount(googleVerified);

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).toHaveBeenCalledTimes(1);
      expect(mockSignOut).toHaveBeenCalledWith({ scope: "others" });
      expect(mockForfeitPassword).toHaveBeenCalledTimes(1);
      expect(mockForfeitPassword).toHaveBeenCalledWith({ p_user_id: USER_ID });
      expect(mockAdminProfileUpdate).toHaveBeenCalledTimes(1);
      const [{ row, column, value }] = mockAdminProfileUpdate.mock.calls[0];
      expect(Object.keys(row)).toEqual(["email_verified_at"]);
      expect(typeof row.email_verified_at).toBe("string");
      expect(column).toBe("id");
      expect(value).toBe(USER_ID);
      expect(destination(response)).toBe("/select-profile");
    });

    it("counts a verifying provider identity beside a password identity", async () => {
      // The squatter's row: an `email` identity from the password sign-up,
      // and the owner's Google identity linked into it.
      unverifiedAccount([
        { provider: "email", identity_data: { email: EMAIL, email_verified: false } },
        ...googleVerified,
      ]);

      await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).toHaveBeenCalledWith({ scope: "others" });
      expect(mockForfeitPassword).toHaveBeenCalledTimes(1);
    });

    it("never counts an email identity, whatever it claims", async () => {
      unverifiedAccount([
        { provider: "email", identity_data: { email: EMAIL, email_verified: true } },
      ]);

      await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).not.toHaveBeenCalled();
      expect(mockForfeitPassword).not.toHaveBeenCalled();
    });

    it("does none of it for an address already verified", async () => {
      unverifiedAccount(googleVerified, {
        email_verified_at: "2026-09-01T12:00:00Z",
      });

      await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).not.toHaveBeenCalled();
      expect(mockForfeitPassword).not.toHaveBeenCalled();
      expect(mockAdminProfileUpdate).not.toHaveBeenCalled();
    });

    it("does none of it when the provider's address is a different one", async () => {
      unverifiedAccount([
        {
          provider: "google",
          identity_data: { email: "someone.else@example.test", email_verified: true },
        },
      ]);

      await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).not.toHaveBeenCalled();
      expect(mockForfeitPassword).not.toHaveBeenCalled();
      expect(mockAdminProfileUpdate).not.toHaveBeenCalled();
    });

    it("does none of it when the provider did not verify the address", async () => {
      unverifiedAccount([
        {
          provider: "google",
          identity_data: { email: EMAIL, email_verified: false },
        },
      ]);

      await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).not.toHaveBeenCalled();
      expect(mockForfeitPassword).not.toHaveBeenCalled();
      expect(mockAdminProfileUpdate).not.toHaveBeenCalled();
    });

    it("never runs for a gamer, whose session is refused instead", async () => {
      unverifiedAccount(googleVerified, { role: "gamer" });

      await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
      expect(mockSignOut).not.toHaveBeenCalledWith({ scope: "others" });
      expect(mockForfeitPassword).not.toHaveBeenCalled();
      expect(mockAdminProfileUpdate).not.toHaveBeenCalled();
    });

    it("logs a failed revoke, skips the forfeit and the stamp, and still signs the owner in", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      unverifiedAccount(googleVerified);
      mockSignOut.mockResolvedValue({ error: { message: "gotrue down" } });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining(USER_ID),
        expect.anything(),
      );
      // The stamp would stop the next sign-in retrying the revoke.
      expect(mockForfeitPassword).not.toHaveBeenCalled();
      expect(mockAdminProfileUpdate).not.toHaveBeenCalled();
      expect(destination(response)).toBe("/select-profile");
      consoleError.mockRestore();
    });

    it("logs a failed forfeit, skips the stamp, and still signs the owner in", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      unverifiedAccount(googleVerified);
      mockForfeitPassword.mockResolvedValue({ data: null, error: { message: "db down" } });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).toHaveBeenCalledWith({ scope: "others" });
      expect(mockForfeitPassword).toHaveBeenCalledWith({ p_user_id: USER_ID });
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining(USER_ID),
        expect.anything(),
      );
      // The stamp would stop the next sign-in retrying the forfeit.
      expect(mockAdminProfileUpdate).not.toHaveBeenCalled();
      expect(destination(response)).toBe("/select-profile");
      consoleError.mockRestore();
    });

    it("logs a failed stamp and still signs the owner in", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      unverifiedAccount(googleVerified);
      mockAdminProfileUpdate.mockResolvedValue({ error: { message: "db down" } });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).toHaveBeenCalledWith({ scope: "others" });
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining(USER_ID),
        expect.anything(),
      );
      expect(destination(response)).toBe("/select-profile");
      consoleError.mockRestore();
    });
  });

  /**
   * **No account yet: the session is never kept.** One with no profile counts
   * as signed out, because anyone can mint one; the sign-up page is handed a
   * signed pending sign-up cookie instead, and only for a clean auth row.
   */
  describe("a sign-in that finds no account", () => {
    beforeEach(() => {
      signedInAs(null, [
        { provider: "google", identity_data: { email: "new@example.test", email_verified: true } },
      ]);
      authRowIs();
    });

    it("signs the session out and hands a clean row to the sign-up page", async () => {
      const response = await GET(
        createCallbackRequest({
          code: "valid-code",
          as: "gedu",
          locale: "fi",
          redirect: "/fi/kauppa/abc-123",
        }),
      );

      expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
      expect(mockSignUpState).toHaveBeenCalledWith({ p_user_id: USER_ID });
      expect(mockDeleteRow).not.toHaveBeenCalled();
      expect(destination(response)).toBe("/fi/sign-up");
      expect(await pendingSignUpOn(response)).toMatchObject({
        authUserId: USER_ID,
        as: "gedu",
        redirect: "/fi/kauppa/abc-123",
      });
    });

    it("carries a product page's picked session date to the sign-up page", async () => {
      const response = await GET(
        createCallbackRequest({
          code: "valid-code",
          redirect: "/fi/kauppa/abc-123?date=2026-01-19",
        }),
      );

      expect(await pendingSignUpOn(response)).toMatchObject({
        redirect: "/fi/kauppa/abc-123?date=2026-01-19",
      });
    });

    it("sets the pending cookie httpOnly, SameSite=Lax, site-wide, for 30 minutes", async () => {
      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      const header = response.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith("sog_pending_sign_up="));
      expect(header).toBeDefined();
      expect(header).toMatch(/HttpOnly/i);
      expect(header).toMatch(/SameSite=lax/i);
      expect(header).toMatch(/Path=\//);
      expect(header).toMatch(/Max-Age=1800/);
    });

    it("leaves the sign-up page bare without a locale, for the proxy to localise", async () => {
      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(destination(response)).toBe("/sign-up");
    });

    it("sets out to create a parent unless a Gedu was asked for exactly", async () => {
      for (const as of [undefined, "parent", "admin", "GEDU"]) {
        const response = await GET(
          createCallbackRequest({ code: "valid-code", ...(as ? { as } : {}) }),
        );
        expect((await pendingSignUpOn(response))?.as).toBe("parent");
      }
    });

    it("carries no return target that is not a page to return to", async () => {
      const response = await GET(
        createCallbackRequest({ code: "valid-code", redirect: "/fi/login" }),
      );

      expect((await pendingSignUpOn(response))?.redirect).toBeNull();
    });

    describe("a row that is not clean", () => {
      it("is deleted, and the person asked to press again", async () => {
        // A password, an email identity, more or fewer than one identity: the
        // database's clean rule says no.
        authRowIs({ is_clean: false });

        const response = await GET(
          createCallbackRequest({ code: "valid-code", locale: "sv" }),
        );

        expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
        expect(mockDeleteRow).toHaveBeenCalledWith({ p_user_id: USER_ID });
        expect(destination(response)).toBe("/sv/login?error=sign_up_retry");
        expect(await pendingSignUpOn(response)).toBeNull();
      });

      it("is deleted when its address is one its identity no longer reports", async () => {
        // GoTrue moves an identity onto the provider's new address on a later
        // sign-in, never the row.
        authRowIs({ email: "old@example.test", is_clean: false });

        const response = await GET(createCallbackRequest({ code: "valid-code" }));

        expect(mockDeleteRow).toHaveBeenCalledWith({ p_user_id: USER_ID });
        expect(destination(response)).toBe("/login?error=sign_up_retry");
        expect(await pendingSignUpOn(response)).toBeNull();
      });

      it("logs a failed delete and still asks the person to press again", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        authRowIs({ is_clean: false });
        mockDeleteRow.mockResolvedValue({ data: null, error: { message: "db down" } });

        const response = await GET(createCallbackRequest({ code: "valid-code" }));

        expect(consoleError).toHaveBeenCalledWith(
          expect.stringContaining(USER_ID),
          expect.anything(),
        );
        expect(destination(response)).toBe("/login?error=sign_up_retry");
        consoleError.mockRestore();
      });
    });

    it("deletes a row the provider gave no address to", async () => {
      authRowIs({ email: null, is_clean: false });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
      expect(mockDeleteRow).toHaveBeenCalledWith({ p_user_id: USER_ID });
      expect(destination(response)).toBe("/login?error=oauth_no_email");
      expect(await pendingSignUpOn(response)).toBeNull();
    });

    it("deletes nothing when the row cannot be read", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      mockSignUpState.mockResolvedValue({ data: null, error: { message: "db down" } });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
      expect(mockDeleteRow).not.toHaveBeenCalled();
      expect(destination(response)).toBe("/login?error=auth_callback_error");
      expect(await pendingSignUpOn(response)).toBeNull();
      consoleError.mockRestore();
    });

    it("deletes nothing when the auth user is already gone", async () => {
      mockSignUpState.mockResolvedValue({ data: [], error: null });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockDeleteRow).not.toHaveBeenCalled();
      expect(destination(response)).toBe("/login?error=auth_callback_error");
    });

    it("never deletes a row an account was created on in the meantime", async () => {
      // Another tab's sign-up finished between this route's profile read and
      // its state read; even a row that is not clean is someone's account now.
      authRowIs({ has_profile: true, is_clean: false });

      const response = await GET(createCallbackRequest({ code: "valid-code" }));

      expect(mockDeleteRow).not.toHaveBeenCalled();
      expect(destination(response)).toBe("/login?error=auth_callback_error");
      expect(await pendingSignUpOn(response)).toBeNull();
    });
  });
});
