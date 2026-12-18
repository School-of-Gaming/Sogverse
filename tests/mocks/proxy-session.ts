/**
 * The session a proxy test drives: `@supabase/ssr`'s server client with its
 * claims, profile read and sign-out mocked, and the requests and sessions the
 * proxy's suites build. Apply the client mock with a factory naming this
 * module, so the test and the proxy share one set of mocks:
 *
 *   vi.mock("@supabase/ssr", () => import("../mocks/proxy-session"));
 */
import { vi } from "vitest";
import { NextRequest } from "next/server";
import { PIN_COOKIE_NAME, pinTokenFor } from "@/lib/pin-session";
import { localizeInternalPath, normalizeExternalPath } from "@/lib/navigation/locale-path";

// pin-session reads PIN_COOKIE_SECRET lazily, so setting it before the first
// unlock token is minted is enough.
process.env.PIN_COOKIE_SECRET = "test-pin-cookie-secret";

export const TEST_USER_ID = "test-user-id";
export const TEST_SESSION_ID = "test-session-id";

/** The session cookie a signed-in request carries, as Supabase names it. */
export const SESSION_COOKIE = "sb-test-auth-token";

interface CookieHandlers {
  getAll: () => { name: string; value: string }[];
  setAll: (
    cookies: { name: string; value: string; options?: Record<string, unknown> }[],
  ) => void;
}

let capturedCookieHandlers: CookieHandlers | null = null;

/** The cookie handlers the proxy handed the client on its last request. */
export function cookieHandlers(): CookieHandlers {
  if (capturedCookieHandlers === null) throw new Error("the proxy built no Supabase client");
  return capturedCookieHandlers;
}

/** Forget the last request's cookie handlers; call in `beforeEach`. */
export function resetProxySession(): void {
  capturedCookieHandlers = null;
}

export const mockGetClaims = vi.fn();
export const mockProfileQuery = vi.fn();

// Signing out through the cookie-bound client writes the session cookie's
// removal through the handler, as `@supabase/ssr` does.
export const mockSignOut = vi.fn(async () => {
  cookieHandlers().setAll([
    { name: SESSION_COOKIE, value: "", options: { path: "/", maxAge: 0 } },
  ]);
  return { error: null };
});

/** The mocked `@supabase/ssr` export. */
export const createServerClient = vi.fn(
  (_url: string, _key: string, options: { cookies: CookieHandlers }) => {
    capturedCookieHandlers = options.cookies;
    return {
      auth: { getClaims: mockGetClaims, signOut: mockSignOut },
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: mockProfileQuery,
          })),
        })),
      })),
    };
  },
);

/** A request for exactly the URL given — no locale prefix added. */
export function createBareRequest(
  pathname: string,
  cookie?: string,
  extraHeaders?: Record<string, string>,
): NextRequest {
  const headers = { ...(cookie ? { cookie } : {}), ...extraHeaders };
  return new NextRequest(new URL(pathname, "http://localhost:3000"), {
    headers: Object.keys(headers).length > 0 ? headers : undefined,
  });
}

/**
 * A request for a page, as a browser inside the app makes it: locale-prefixed.
 *
 * Every page URL carries its locale, so the prefix is applied here rather
 * than restated in a hundred cases — what those cases are about is the gate,
 * not the language. A path that already carries a prefix is left alone, and so
 * is `/api/*`, which is outside the intl system entirely. Tests about the
 * ladder itself use `createBareRequest`, because a bare path is exactly their
 * subject.
 */
export function createNextRequest(
  pathname: string,
  cookie?: string,
  extraHeaders?: Record<string, string>,
): NextRequest {
  const [path, search] = pathname.split("?");
  const url =
    path.startsWith("/api/") || normalizeExternalPath(path).locale !== null
      ? pathname
      : localizeInternalPath(path, "en") + (search ? `?${search}` : "");
  return createBareRequest(url, cookie, extraHeaders);
}

/** A signed-in session whose profile has `role`. */
export function mockUser(role: string): void {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: TEST_USER_ID, session_id: TEST_SESSION_ID } },
    error: null,
  });
  mockProfileQuery.mockResolvedValue({ data: { role }, error: null });
}

/** A session whose auth row has no profile behind it: no account exists. */
export function mockSessionWithoutProfile(): void {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: TEST_USER_ID, session_id: TEST_SESSION_ID } },
    error: null,
  });
  mockProfileQuery.mockResolvedValue({ data: null, error: null });
}

/** A signed-in session whose profile read fails, so its role is not known. */
export function mockProfileReadFailure(): void {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: TEST_USER_ID, session_id: TEST_SESSION_ID } },
    error: null,
  });
  mockProfileQuery.mockResolvedValue({ data: null, error: { message: "down" } });
}

export function mockNoUser(): void {
  mockGetClaims.mockResolvedValue({ data: null, error: null });
}

/**
 * A request carrying a valid parent-PIN unlock cookie for the test customer —
 * an UNLOCKED customer session, the normal state after entering the PIN.
 */
export async function unlockedCustomerRequest(pathname: string): Promise<NextRequest> {
  const token = await pinTokenFor(TEST_USER_ID, TEST_SESSION_ID);
  return createNextRequest(pathname, `${PIN_COOKIE_NAME}=${token}`);
}

export function getRedirectUrl(response: Response): URL {
  const location = response.headers.get("location");
  if (!location) throw new Error("No Location header on response");
  return new URL(location);
}
