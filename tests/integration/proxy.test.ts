// NextResponse.next() checks `request.headers instanceof Headers`. Under jsdom,
// Headers is a polyfill that fails the instanceof check against Node's native
// Headers, so all proxy calls throw. Using the node environment avoids this.
// @vitest-environment node
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

// pin-session reads PIN_COOKIE_SECRET lazily, so setting it before importing the
// proxy is enough for the HMAC unlock-token helpers used below.
process.env.PIN_COOKIE_SECRET = "test-pin-cookie-secret";

import { config, proxy } from "@/proxy";
import { PIN_COOKIE_NAME, pinTokenFor } from "@/lib/pin-session";
import {
  CONSENT_COOKIE_NAME,
  consentForPurposes,
  serialiseConsent,
} from "@/lib/consent";
import { UTM_COOKIE_MAX_AGE_SECONDS, UTM_COOKIE_NAME } from "@/lib/utm";
import {
  decodeExternalPathname,
  localizeInternalPath,
  normalizeExternalPath,
  toInternalPathname,
} from "@/lib/navigation/locale-path";

const TEST_USER_ID = "test-user-id";
const TEST_SESSION_ID = "test-session-id";

// --- Mocks ---

const mockGetClaims = vi.fn();
const mockProfileQuery = vi.fn();
let capturedCookieHandlers: {
  getAll: () => { name: string; value: string }[];
  setAll: (
    cookies: { name: string; value: string; options?: Record<string, unknown> }[]
  ) => void;
} | null = null;

/** The session cookie a signed-in request carries, as Supabase names it. */
const SESSION_COOKIE = "sb-test-auth-token";

// Signing out through the cookie-bound client writes the session cookie's
// removal through the handler, as `@supabase/ssr` does.
const mockSignOut = vi.fn(async () => {
  capturedCookieHandlers!.setAll([
    { name: SESSION_COOKIE, value: "", options: { path: "/", maxAge: 0 } },
  ]);
  return { error: null };
});

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(
    (_url: string, _key: string, options: { cookies: typeof capturedCookieHandlers }) => {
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
    }
  ),
}));

// --- Helpers ---

/** A request for exactly the URL given — no locale prefix added. */
function createBareRequest(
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
 * Every page URL carries its locale now, so the prefix is applied here rather
 * than restated in a hundred cases — what those cases are about is the gate,
 * not the language. A path that already carries a prefix is left alone, and so
 * is `/api/*`, which is outside the intl system entirely. Tests about the
 * ladder itself use `createBareRequest`, because a bare path is exactly their
 * subject.
 */
function createNextRequest(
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

function mockUser(role: string) {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: TEST_USER_ID, session_id: TEST_SESSION_ID } },
    error: null,
  });
  mockProfileQuery.mockResolvedValue({ data: { role }, error: null });
}

// A session whose auth row has no profile behind it: no account exists.
function mockSessionWithoutProfile() {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: TEST_USER_ID, session_id: TEST_SESSION_ID } },
    error: null,
  });
  mockProfileQuery.mockResolvedValue({ data: null, error: null });
}

// A request carrying a valid parent-PIN unlock cookie for the test customer —
// i.e. an UNLOCKED customer session (the normal state after entering the PIN).
async function unlockedCustomerRequest(pathname: string): Promise<NextRequest> {
  const token = await pinTokenFor(TEST_USER_ID, TEST_SESSION_ID);
  return createNextRequest(pathname, `${PIN_COOKIE_NAME}=${token}`);
}

function mockNoUser() {
  mockGetClaims.mockResolvedValue({
    data: null,
    error: null,
  });
}

function getRedirectUrl(response: Response): URL {
  const location = response.headers.get("location");
  if (!location) throw new Error("No Location header on response");
  return new URL(location);
}

// --- Tests ---

describe("proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedCookieHandlers = null;
  });

  // --- Public routes ---

  describe("public routes (pass through regardless of auth)", () => {
    it.each(["/", "/shop", "/shop/some-product-id", "/api/some-endpoint"])(
      "passes through %s without auth",
      async (path) => {
        mockNoUser();
        const response = await proxy(createNextRequest(path));
        expect(response.status).toBe(200);
      }
    );

    it.each([
      "/api/partner/v1/products",
      "/api/partner/v1/families",
      "/api/partner/v1/traffic",
    ])("serves %s untouched with no session at all", async (path) => {
      // Lynx's own tooling presents an issued API key and no cookie. The
      // `/api/` prefix is what exempts it from the locale ladder and the
      // session gates alike — asserted per resource path rather than only
      // through the generic `/api/*` case, because a gate reaching for "any
      // /api route with no session" would break the integration silently.
      //
      // Untouched is the assertion, not merely "not a 401": a 307 to a
      // localized twin would hand the partner an HTML page, and a rewrite
      // would send the request to a route that does not exist.
      mockNoUser();
      const response = await proxy(createBareRequest(path, "locale=fi"));

      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    });
  });

  // --- (public) route-group ⇄ proxy PUBLIC_ROUTES drift guard ---
  //
  // A page lives in the `src/app/[locale]/(public)` route group to declare itself
  // public, but the proxy gates by URL via the hand-maintained PUBLIC_ROUTES
  // list in `src/lib/navigation/public-pages.ts` — the route group means
  // nothing to it. The two drift silently: add a
  // page under (public) and forget to register its path, and it ships behind
  // the auth gate (the /schools regression, and not the first). This test
  // derives every (public) page's URL from the filesystem and asserts the
  // proxy passes an unauthenticated request through, so the next forgotten
  // registration fails CI instead of reaching production.
  //
  // Intentional exceptions live in PUBLIC_GROUP_CARVE_OUTS with their reason.
  // A page that is deliberately auth-gated despite living in (public) belongs
  // there; anything else must be reachable without a session.
  describe("(public) route group is registered as public in the proxy", () => {
    const PUBLIC_GROUP_DIR = join(
      process.cwd(),
      "src",
      "app",
      "[locale]",
      "(public)",
    );

    // Internal paths that are in (public) for layout/chrome reasons but are
    // deliberately NOT public — they have their own gate in the proxy.
    const PUBLIC_GROUP_CARVE_OUTS: { pattern: RegExp; reason: string }[] = [
      { pattern: /^\/preview(\/|$)/, reason: "admin-only mock surfaces, gated in the proxy" },
      {
        pattern: /^\/library\/[^/]+\/preview$/,
        reason: "an admin's preview of an unpublished Library article, gated in the proxy",
      },
      {
        pattern: /^\/discover\/[^/]+\/preview$/,
        reason: "an admin's preview of a landing page's working copy, gated in the proxy",
      },
    ];

    function walkPages(dir: string): string[] {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- walks a fixed in-repo dir (the (public) route group), no external input
      return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return walkPages(full);
        return entry.name === "page.tsx" ? [full] : [];
      });
    }

    // Convert a page.tsx path to the **internal** pathname: drop route-group
    // dirs (parenthesized), and substitute a concrete value for dynamic
    // segments so the prefix matching in PUBLIC_ROUTES still lines up.
    //
    // The `[locale]` segment is not walked — it is the parent this walk starts
    // under — because substituting a sample value there would test a locale
    // nobody ships. It is put back below, as a real prefix.
    function toInternalPath(pageFile: string): string {
      const segments = relative(PUBLIC_GROUP_DIR, pageFile)
        .replace(/page\.tsx$/, "")
        .split(/[\\/]/)
        .filter((s) => s && !/^\(.*\)$/.test(s))
        .map((s) => s.replace(/\[(?:\.\.\.)?.+?\]/g, "sample"));
      return "/" + segments.join("/");
    }

    const internalPaths = walkPages(PUBLIC_GROUP_DIR).map(toInternalPath);
    const carvedOut = (url: string) =>
      PUBLIC_GROUP_CARVE_OUTS.some((c) => c.pattern.test(url));
    const publicPaths = internalPaths.filter((url) => !carvedOut(url));

    // **The URL a user actually hits, in one real locale.** The filesystem
    // yields internal segments (`shop`), and asserting on `/fi/shop` would
    // green-light a path nobody can reach — so each page is resolved through
    // the pathnames map to the external URL that locale serves it under.
    // Finnish rather than English because it is a locale whose public slugs
    // are all translated: under `en` the internal and external forms coincide,
    // so an untranslated bug would pass.
    const publicUrls = publicPaths.map((path) =>
      localizeInternalPath(path, "fi"),
    );

    it("found the (public) pages on disk", () => {
      // Sanity check so a broken glob doesn't make the suite vacuously pass.
      expect(publicUrls.length).toBeGreaterThan(0);
    });

    it.each(publicUrls)("passes %s through without auth", async (path) => {
      mockNoUser();
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(200);
    });

    // The other half of the same claim: a **bare** page URL never serves a
    // document. It is the detector, and it redirects into the reader's locale.
    // Without this the walk above would still pass if the ladder stopped
    // firing and bare paths quietly started rendering again.
    it.each(publicPaths)("redirects the bare %s rather than serving it", async (path) => {
      mockNoUser();
      const response = await proxy(createBareRequest(path));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe(
        localizeInternalPath(path, "en"),
      );
    });
  });

  // --- Auth routes (unauthenticated → allow) ---

  describe("auth routes (unauthenticated)", () => {
    it.each(["/login", "/register", "/register-gedu", "/sign-up"])(
      "passes through %s when not logged in",
      async (path) => {
        mockNoUser();
        const response = await proxy(createNextRequest(path));
        expect(response.status).toBe(200);
      }
    );
  });

  // --- Auth routes (authenticated → redirect to dashboard) ---

  describe("auth routes (authenticated)", () => {
    it("redirects customer from /login to /parent", async () => {
      mockUser("customer");
      const response = await proxy(createNextRequest("/login"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/parent");
    });

    it("redirects admin from /login to /admin", async () => {
      mockUser("admin");
      const response = await proxy(createNextRequest("/login"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/admin");
    });

    it("redirects gedu from /register to /gedu", async () => {
      mockUser("gedu");
      const response = await proxy(createNextRequest("/register"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/gedu");
    });

    it("redirects gamer from /login to /gamer", async () => {
      mockUser("gamer");
      const response = await proxy(createNextRequest("/login"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/gamer");
    });

    it("redirects a signed-in customer off the sign-up page, in its locale", async () => {
      mockUser("customer");
      const response = await proxy(createNextRequest("/fi/sign-up"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/fi/parent");
    });

    // Signed in already, so there is nothing to sign in to: the visitor goes
    // on to where the auth page was taking them.
    it("sends a signed-in visitor on to the target an auth page carries", async () => {
      mockUser("gedu");
      const target = "/fi/gedu/clubs/abc-123?groupId=g";
      const response = await proxy(
        createNextRequest(`/fi/login?redirect=${encodeURIComponent(target)}`),
      );
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(`${url.pathname}${url.search}`).toBe(target);
    });

    it.each([
      ["off-site", "https://evil.example/fi/gedu"],
      ["an auth step", "/fi/register"],
      ["not a page", "/api/auth/signout"],
      ["a target carrying a target", "/fi/gedu?redirect=%2Ffi%2Fadmin"],
    ])("sends a signed-in visitor to their dashboard for %s", async (_kind, target) => {
      mockUser("gedu");
      const response = await proxy(
        createNextRequest(`/fi/login?redirect=${encodeURIComponent(target)}`),
      );
      const url = getRedirectUrl(response);
      expect(url.origin).toBe("http://localhost:3000");
      expect(`${url.pathname}${url.search}`).toBe("/fi/gedu");
    });

    // The target is where they go next; the PIN gate then stands in front of
    // it, carrying it on.
    it("sends a locked customer on to the target, where the PIN gate applies", async () => {
      mockUser("customer");
      const target = "/fi/parent/change-pin";
      const onLogin = await proxy(
        createNextRequest(`/fi/login?redirect=${encodeURIComponent(target)}`),
      );
      const next = getRedirectUrl(onLogin);
      expect(next.pathname).toBe(target);

      const onTarget = await proxy(createNextRequest(next.pathname));
      const unlock = getRedirectUrl(onTarget);
      expect(unlock.pathname).toBe("/fi/parent/unlock");
      expect(unlock.searchParams.get("redirect")).toBe(target);
    });
  });

  // --- Forgot password (public in BOTH auth states) ---
  //
  // /forgot-password is a PUBLIC route, not an auth route, and the distinction
  // is load-bearing in both directions. Signed out, it is the page's main
  // audience — so it must not require a session. Signed in, it is where the
  // dead-link card on /reset-password sends someone whose emailed link expired
  // or was already used, and settings now mails those links to people who are
  // signed in; an auth route would bounce them to their dashboard and leave
  // them with no way to ask for a fresh one. Both halves are pinned, because
  // only the pair says anything: putting the path in neither list passes the
  // second assertion while locking every signed-out visitor out.

  describe("forgot password route", () => {
    it("passes through /forgot-password when not logged in", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest("/forgot-password"));
      expect(response.status).toBe(200);
    });

    it.each(["admin", "gedu", "gamer"])(
      "does not bounce a signed-in %s away from /forgot-password",
      async (role) => {
        mockUser(role);
        const response = await proxy(createNextRequest("/forgot-password"));
        expect(response.status).toBe(200);
      },
    );

    it("does not bounce an unlocked customer away from /forgot-password", async () => {
      mockUser("customer");
      const response = await proxy(
        await unlockedCustomerRequest("/forgot-password"),
      );
      expect(response.status).toBe(200);
    });
  });

  // --- Home page (authenticated → redirect to dashboard) ---
  // Every signed-in role is bounced off "/" to its own dashboard so the home
  // page isn't a dead-end. Admins are no exception — they go to /admin like
  // everyone else goes to theirs.

  describe("home page (authenticated)", () => {
    it.each([
      ["admin", "/admin"],
      ["gedu", "/gedu"],
      ["gamer", "/gamer"],
    ])("redirects %s from / to %s", async (role, dashboard) => {
      mockUser(role);
      const response = await proxy(createNextRequest("/"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe(`/en${dashboard}`);
    });

    it("redirects an unlocked customer from / to /parent", async () => {
      mockUser("customer");
      const response = await proxy(await unlockedCustomerRequest("/"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/parent");
    });
  });

  // --- Protected routes (unauthenticated → login with redirect) ---

  describe("protected routes (unauthenticated)", () => {
    it("redirects /admin to /login with redirect param", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest("/admin"));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/en/login");
      expect(url.searchParams.get("redirect")).toBe("/en/admin");
    });

    it("redirects /parent/change-pin to /login with redirect param", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest("/parent/change-pin"));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/en/login");
      expect(url.searchParams.get("redirect")).toBe("/en/parent/change-pin");
    });

    // Every page is a return target, query and all: the sign-in lands where
    // the visitor was going, whatever page that was.
    it("carries the path and its query to login", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest("/fi/gedu/invoicing?month=2026-11"));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/fi/login");
      expect(url.searchParams.get("redirect")).toBe("/fi/gedu/invoicing?month=2026-11");
    });

    it("keeps the path and drops the query when the whole is too long to carry", async () => {
      mockNoUser();
      const response = await proxy(
        createNextRequest(`/fi/gedu/invoicing?q=${"x".repeat(2000)}`),
      );
      expect(getRedirectUrl(response).searchParams.get("redirect")).toBe("/fi/gedu/invoicing");
    });

    it("carries no target from a path that names no page", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest("/fi/no-such-page"));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/fi/login");
      expect(url.searchParams.has("redirect")).toBe(false);
    });

    // A session that expired on the unlock page comes back to the page the
    // unlock was guarding, never to the unlock page itself: targets never nest.
    it("carries an expired unlock page's own target to login, not the unlock page", async () => {
      mockNoUser();
      const target = "/fi/kauppa/5b0f1c2e-8d4a-4f6b-9c3e-2a7d1e0b4f58?date=2026-12-26";
      const response = await proxy(
        createNextRequest(`/fi/parent/unlock?redirect=${encodeURIComponent(target)}`),
      );
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/fi/login");
      expect(url.searchParams.get("redirect")).toBe(target);
    });

    // A gated link pasted in a chat app must preview as nothing, not as the
    // login page's card.
    const LINK_PREVIEW_USER_AGENTS = {
      Slack: "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      WhatsApp: "WhatsApp/2.23.20.0 A",
      Discord: "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
      Telegram: "TelegramBot (like TwitterBot)",
      Meta: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      iMessage: "Mozilla/5.0 (Macintosh) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0",
      LinkedIn: "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)",
      X: "Twitterbot/1.0",
      Teams: "Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com",
    };

    it.each(Object.entries(LINK_PREVIEW_USER_AGENTS))(
      "answers %s's link-preview crawler with a 404 instead of the bounce",
      async (_app, userAgent) => {
        mockNoUser();
        const response = await proxy(
          createNextRequest("/admin/products/123", undefined, { "user-agent": userAgent }),
        );
        expect(response.status).toBe(404);
        expect(response.headers.get("location")).toBeNull();
      },
    );

    it("answers a link-preview crawler with a 404 on every gated page, not only admin's", async () => {
      mockNoUser();
      for (const path of ["/parent/purchases", "/gedu", "/gamer", "/settings"]) {
        const response = await proxy(
          createNextRequest(path, undefined, { "user-agent": LINK_PREVIEW_USER_AGENTS.WhatsApp }),
        );
        expect(response.status, path).toBe(404);
      }
    });

    it("lets a link-preview crawler through to a public page", async () => {
      mockNoUser();
      const response = await proxy(
        createNextRequest("/shop", undefined, { "user-agent": LINK_PREVIEW_USER_AGENTS.WhatsApp }),
      );
      expect(response.status).toBe(200);
    });
  });

  // --- The pages an outside app links an admin or a Gedu to ---
  //
  // The OAuth consent page and the Discord and Slack link pages carry their
  // capability in the query, which the login bounce keeps, so they are gated
  // like any other page: signed out to login with the whole address, and every
  // signed-in role through to the page, whose own refusal card answers anyone
  // the page is not for.
  describe("the consent and link pages", () => {
    it.each([
      ["/fi/oauth/consent?authorization_id=auth-1"],
      ["/fi/link-discord?token=tok-1"],
      ["/fi/link-slack?token=tok-1"],
    ])("sends a signed-out visitor on %s to login, carrying the whole address", async (path) => {
      mockNoUser();
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/fi/login");
      expect(url.searchParams.get("redirect")).toBe(path);
    });

    // Supabase's OAuth server sends the admin to the bare path: the ladder
    // localizes it with the query, and the next hop's bounce carries both.
    it("carries the bare consent address through the ladder and the login bounce", async () => {
      mockNoUser();
      const ladder = await proxy(
        createBareRequest("/oauth/consent?authorization_id=auth-1", "locale=fi"),
      );
      expect(ladder.status).toBe(307);
      const localized = getRedirectUrl(ladder);
      expect(`${localized.pathname}${localized.search}`).toBe(
        "/fi/oauth/consent?authorization_id=auth-1",
      );

      const bounce = await proxy(
        createBareRequest(`${localized.pathname}${localized.search}`, "locale=fi"),
      );
      const login = getRedirectUrl(bounce);
      expect(login.pathname).toBe("/fi/login");
      expect(login.searchParams.get("redirect")).toBe(
        "/fi/oauth/consent?authorization_id=auth-1",
      );
    });

    it.each(["/en/oauth/consent?authorization_id=x", "/en/link-discord?token=x", "/en/link-slack?token=x"])(
      "answers a link-preview crawler on %s with a 404",
      async (path) => {
        mockNoUser();
        const response = await proxy(
          createNextRequest(path, undefined, { "user-agent": "Slackbot-LinkExpanding 1.0" }),
        );
        expect(response.status).toBe(404);
      },
    );

    it.each([
      ["gedu", "/en/link-discord?token=x"],
      ["admin", "/en/link-slack?token=x"],
      ["admin", "/en/oauth/consent?authorization_id=x"],
      // Roles the page refuses reach it too, so its refusal card answers them
      // rather than a bounce to their dashboard.
      ["gamer", "/en/link-discord?token=x"],
      ["gedu", "/en/oauth/consent?authorization_id=x"],
    ])("lets a %s through to %s", async (role, path) => {
      mockUser(role);
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    });
  });

  // --- Protected routes (correct role → allow) ---

  describe("protected routes (correct role)", () => {
    it.each([
      ["/admin", "admin"],
      ["/gamer", "gamer"],
      ["/gedu", "gedu"],
    ])("allows %s for %s role", async (path, role) => {
      mockUser(role);
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(200);
    });

    it("allows /parent for an unlocked customer (valid PIN cookie)", async () => {
      mockUser("customer");
      const response = await proxy(await unlockedCustomerRequest("/parent"));
      expect(response.status).toBe(200);
    });
  });

  // --- Protected routes (wrong role → redirect to correct dashboard) ---

  describe("protected routes (wrong role)", () => {
    it("redirects unlocked customer from /admin to /parent", async () => {
      mockUser("customer");
      const response = await proxy(await unlockedCustomerRequest("/admin"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/parent");
    });

    it("redirects admin from /parent to /admin", async () => {
      mockUser("admin");
      const response = await proxy(createNextRequest("/parent"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/admin");
    });

    it("redirects gamer from /gedu to /gamer", async () => {
      mockUser("gamer");
      const response = await proxy(createNextRequest("/gedu"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/gamer");
    });
  });

  // --- Preview routes (admin-only mock UI under (public) layout) ---

  describe("preview routes", () => {
    it("allows admin to access /preview/products/...", async () => {
      mockUser("admin");
      const response = await proxy(
        createNextRequest("/preview/products/consumer-club"),
      );
      expect(response.status).toBe(200);
    });

    it("redirects unlocked customer from /preview/... to /parent", async () => {
      mockUser("customer");
      const response = await proxy(
        await unlockedCustomerRequest("/preview/products/consumer-club"),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/parent");
    });

    it("redirects unauthenticated from /preview/... to /login", async () => {
      mockNoUser();
      const response = await proxy(
        createNextRequest("/preview/products/consumer-club"),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/login");
    });
  });

  // --- The Library: public pages, with an admin-only preview beneath them ---

  describe("Library pages", () => {
    const ARTICLE_ID = "482f0c6f-0fbc-4202-8790-a73a4520fb47";

    it.each([
      "/en/library",
      "/en/library?category=online_safety",
      "/fi/kirjasto",
      `/en/library/${ARTICLE_ID}`,
      `/fr/bibliotheque/${ARTICLE_ID}`,
      // Not a UUID: the page answers not-found, but the proxy lets it through.
      "/en/library/not-an-article",
    ])("lets a signed-out reader in at %s", async (path) => {
      mockNoUser();
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    });

    it("lets a gedu read an article rather than bouncing them to their dashboard", async () => {
      mockUser("gedu");
      const response = await proxy(createNextRequest(`/en/library/${ARTICLE_ID}`));
      expect(response.status).toBe(200);
    });
  });

  // --- The Team: public pages, each person at their id and at their slug ---

  describe("Team pages", () => {
    const PERSON_ID = "3f1d2c0e-5b7a-4c19-9e2d-8a6b4f0c1d23";

    it.each([
      "/en/team",
      "/fi/tiimi",
      "/fr/equipe",
      `/en/team/${PERSON_ID}`,
      `/sv/team/${PERSON_ID}`,
      "/en/team/eetu-creeperhug",
      "/fi/tiimi/eetu-creeperhug",
    ])("lets a signed-out reader in at %s", async (path) => {
      mockNoUser();
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    });

    it("lets a gedu read a profile rather than bouncing them to their dashboard", async () => {
      mockUser("gedu");
      const response = await proxy(createNextRequest("/fi/tiimi/eetu-creeperhug"));
      expect(response.status).toBe(200);
    });
  });

  describe("Library article preview", () => {
    const ARTICLE_ID = "482f0c6f-0fbc-4202-8790-a73a4520fb47";

    it.each([
      `/library/${ARTICLE_ID}/preview`,
      `/fi/kirjasto/${ARTICLE_ID}/esikatselu`,
    ])("lets an admin in at %s", async (path) => {
      mockUser("admin");
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(200);
    });

    it("sends an unlocked customer to their own dashboard", async () => {
      mockUser("customer");
      const response = await proxy(
        await unlockedCustomerRequest(`/library/${ARTICLE_ID}/preview`),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/parent");
    });

    it("sends a gedu to their own dashboard, in the request's locale", async () => {
      mockUser("gedu");
      const response = await proxy(
        createNextRequest(`/sv/bibliotek/${ARTICLE_ID}/forhandsvisning`),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/sv/gedu");
    });

    it("sends a signed-out visitor to login, carrying the address", async () => {
      mockNoUser();
      const response = await proxy(
        createNextRequest(`/library/${ARTICLE_ID}/preview`),
      );
      expect(response.status).toBe(307);
      const location = getRedirectUrl(response);
      expect(location.pathname).toBe("/en/login");
      expect(location.searchParams.get("redirect")).toBe(
        `/en/library/${ARTICLE_ID}/preview`,
      );
    });
  });

  // --- Landing pages: public, with an admin-only preview beneath them ---

  describe("landing pages", () => {
    const PAGE_ID = "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";

    it.each([
      `/en/discover/${PAGE_ID}`,
      "/en/discover/gaming-clubs-in-espoo",
      "/fi/tutustu/pelikerhot-espoossa",
      `/fr/decouvrir/${PAGE_ID}`,
    ])("lets a signed-out reader in at %s", async (path) => {
      mockNoUser();
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    });

    it("lets a gedu read a landing page rather than bouncing them to their dashboard", async () => {
      mockUser("gedu");
      const response = await proxy(createNextRequest(`/en/discover/${PAGE_ID}`));
      expect(response.status).toBe(200);
    });

    it("lets an admin into the preview", async () => {
      mockUser("admin");
      const response = await proxy(
        createNextRequest(`/fi/tutustu/${PAGE_ID}/esikatselu`),
      );
      expect(response.status).toBe(200);
    });

    it("sends a gedu away from the preview, to their own dashboard", async () => {
      mockUser("gedu");
      const response = await proxy(
        createNextRequest(`/en/discover/${PAGE_ID}/preview`),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/gedu");
    });

    it("sends a signed-out visitor at the preview to login", async () => {
      mockNoUser();
      const response = await proxy(
        createNextRequest(`/en/discover/${PAGE_ID}/preview`),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/login");
    });
  });

  // --- Settings (shared protected route) ---

  describe("settings route", () => {
    it("allows admin to access /settings", async () => {
      mockUser("admin");
      const response = await proxy(createNextRequest("/settings"));
      expect(response.status).toBe(200);
    });

    it("allows gamer to access /settings", async () => {
      mockUser("gamer");
      const response = await proxy(createNextRequest("/settings"));
      expect(response.status).toBe(200);
    });

    it("redirects unauthenticated from /settings to /login", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest("/settings"));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/en/login");
      expect(url.searchParams.get("redirect")).toBe("/en/settings");
    });
  });

  // --- Parent-PIN gate ---

  describe("parent PIN gate", () => {
    it("redirects a locked customer from /parent to the unlock gate", async () => {
      mockUser("customer");
      const response = await proxy(createNextRequest("/parent"));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/en/parent/unlock");
      expect(url.searchParams.get("redirect")).toBe("/en/parent");
    });

    it("gates a locked customer even on a PUBLIC route (/shop)", async () => {
      mockUser("customer");
      const response = await proxy(createNextRequest("/shop"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/parent/unlock");
    });

    it("gates a locked customer before the wrong-role redirect (/admin → unlock)", async () => {
      mockUser("customer");
      const response = await proxy(createNextRequest("/admin"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/parent/unlock");
    });

    it.each([
      "/parent/unlock",
      "/select-profile",
      "/reset-pin",
      "/forgot-password",
      "/reset-password",
    ])(
      "exempts %s so a locked customer is not trapped",
      async (path) => {
        mockUser("customer");
        const response = await proxy(createNextRequest(path));
        expect(response.status).toBe(200);
      },
    );

    // The bounce returns the parent to the page as they had it: a trial date
    // picked in the shop before signing in rides the product URL's `?date=`,
    // and entering the PIN must land them on that date, not the first one.
    it("carries the path and its query to the unlock gate (a shop trial's ?date=)", async () => {
      mockUser("customer");
      const product = "/fi/kauppa/5b0f1c2e-8d4a-4f6b-9c3e-2a7d1e0b4f58?date=2026-12-26";
      const response = await proxy(createNextRequest(product));
      expect(response.status).toBe(307);
      const redirect = getRedirectUrl(response);
      expect(redirect.pathname).toBe("/fi/parent/unlock");
      expect(redirect.searchParams.get("redirect")).toBe(product);
    });

    it("treats a cookie bound to a different session as locked (stale after switch/re-login)", async () => {
      mockUser("customer");
      const staleToken = await pinTokenFor(TEST_USER_ID, "some-other-session");
      const response = await proxy(
        createNextRequest("/parent", `${PIN_COOKIE_NAME}=${staleToken}`),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/parent/unlock");
    });

    it("does not gate non-customer roles (signed-in gamer reaches /shop)", async () => {
      mockUser("gamer");
      const response = await proxy(createNextRequest("/shop"));
      expect(response.status).toBe(200);
    });
  });

  // --- The emailed cancel link ---
  //
  // Not public and not PIN-exempt: the session is the credential, so the
  // bounces carry the path back to it. It sits outside every role prefix, so
  // a child's session reaches the page — which asks for the parent — rather
  // than being sent to the child's own dashboard.

  describe("the emailed cancel link", () => {
    const path = "/cancel/c27f4e90-1b3d-4a5e-8f6a-2d9c0b1e3f47";

    it("bounces a signed-out reader to sign-in, carrying the path", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/en/login");
      expect(url.searchParams.get("redirect")).toBe(`/en${path}`);
    });

    it("bounces a locked parent to the PIN, carrying the path", async () => {
      mockUser("customer");
      const response = await proxy(createNextRequest(path));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/en/parent/unlock");
      expect(url.searchParams.get("redirect")).toBe(`/en${path}`);
    });

    it("lets an unlocked parent through", async () => {
      mockUser("customer");
      const response = await proxy(await unlockedCustomerRequest(path));
      expect(response.status).toBe(200);
    });

    it.each(["gamer", "admin", "gedu"])(
      "lets a signed-in %s reach the page, which answers them itself",
      async (role) => {
        mockUser(role);
        const response = await proxy(createNextRequest(path));
        expect(response.status).toBe(200);
      },
    );
  });

  // --- A session with no profile ---
  //
  // An account exists only once its profile does. An auth row without one can
  // be made by anyone (a direct sign-up against GoTrue, a PKCE code exchanged
  // by hand), so its session is nobody's sign-in: the proxy treats it as
  // signed out and clears its cookies on the response.

  describe("a session with no profile", () => {
    const signedInRequest = (path: string) =>
      createNextRequest(path, `${SESSION_COOKIE}=abc`);

    function expectSessionCleared(response: NextResponse) {
      expect(mockSignOut).toHaveBeenCalledTimes(1);
      expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
      expect(response.cookies.get(SESSION_COOKIE)).toEqual(
        expect.objectContaining({ value: "", maxAge: 0, path: "/" }),
      );
    }

    it("is sent to login from a protected page, as a signed-out visitor is", async () => {
      mockSessionWithoutProfile();
      const response = await proxy(signedInRequest("/fi/parent"));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/fi/login");
      expect(url.searchParams.get("redirect")).toBe("/fi/parent");
      expectSessionCleared(response);
    });

    it.each(["/login", "/register", "/register-gedu", "/sign-up"])(
      "reaches the auth route %s instead of being sent to a dashboard",
      async (path) => {
        mockSessionWithoutProfile();
        const response = await proxy(signedInRequest(path));
        expect(response.status).toBe(200);
        expectSessionCleared(response);
      },
    );

    it("reads a public page as an anonymous visitor, with no PIN gate", async () => {
      mockSessionWithoutProfile();
      const response = await proxy(signedInRequest("/shop"));
      expect(response.status).toBe(200);
      expectSessionCleared(response);
    });

    it("is cleared on an API request too, which then carries on", async () => {
      mockSessionWithoutProfile();
      const response = await proxy(
        createBareRequest("/api/auth/signout", `${SESSION_COOKIE}=abc`),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expectSessionCleared(response);
    });

    it("is not a failed read, which keeps its session", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: TEST_USER_ID, session_id: TEST_SESSION_ID } },
        error: null,
      });
      mockProfileQuery.mockResolvedValue({ data: null, error: { message: "down" } });
      const response = await proxy(signedInRequest("/parent"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/login");
      expect(mockSignOut).not.toHaveBeenCalled();
    });

    it("leaves an account with a profile signed in", async () => {
      mockUser("gedu");
      const response = await proxy(signedInRequest("/gedu"));
      expect(response.status).toBe(200);
      expect(mockSignOut).not.toHaveBeenCalled();
    });
  });

  // --- UTM attribution (utm_* params -> x-utm) ---
  //
  // The proxy mutates the request headers in place and hands the same request to
  // NextResponse.next(), which is how the root layout sees them — so reading the
  // header back off the request object after the call is reading exactly what
  // the layout would get.

  // Every landing time below is this clock's. Only `Date` is faked, so the
  // proxy's awaits run as they always do.
  const LANDED = Date.UTC(2026, 10, 2, 12, 0, 0);
  const DAY_MS = 24 * 60 * 60 * 1000;
  const FBCLID = "IwZXh0bgNhZW0CMTEAAR2_aem_AeVgoX2Yh5Qx4n7Z-p";

  describe("utm attribution header", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(LANDED);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function utmHeaderAfter(request: NextRequest) {
      return request.headers.get("x-utm");
    }

    it("emits the sanitised fields for utm params on the request", async () => {
      mockNoUser();
      const request = createNextRequest(
        "/shop?utm_source=Lynx&utm_medium=email&utm_campaign=lynx-summer-a&utm_content=hero&utm_term=roblox+club",
      );
      await proxy(request);
      expect(utmHeaderAfter(request)).toBe(
        `source=Lynx&medium=email&campaign=lynx-summer-a&content=hero&term=roblox+club&at=${LANDED}`,
      );
    });

    it("emits only the fields that were present", async () => {
      mockNoUser();
      const request = createNextRequest("/shop?utm_campaign=lynx-summer-a");
      await proxy(request);
      expect(utmHeaderAfter(request)).toBe(`campaign=lynx-summer-a&at=${LANDED}`);

      const termOnly = createNextRequest("/shop?utm_term=minecraft");
      await proxy(termOnly);
      expect(utmHeaderAfter(termOnly)).toBe(`term=minecraft&at=${LANDED}`);
    });

    it("emits nothing when there are no utm params at all", async () => {
      mockNoUser();
      const request = createNextRequest("/shop");
      await proxy(request);
      expect(utmHeaderAfter(request)).toBeNull();
    });

    it("collapses a repeated param to absent rather than taking the first", async () => {
      // `?utm_campaign=a&utm_campaign=b` is not a campaign. Reading it with
      // `.get()` would silently store the first value, which is how
      // `?utm_campaign=good&utm_campaign=<junk>` would become an attribution
      // nobody authored. The fields are independent, so the well-formed source
      // beside it still comes through.
      mockNoUser();
      const request = createNextRequest(
        "/shop?utm_source=lynx&utm_campaign=good&utm_campaign=junk",
      );
      await proxy(request);
      expect(utmHeaderAfter(request)).toBe(`source=lynx&at=${LANDED}`);
    });

    it("emits nothing for a malformed value", async () => {
      mockNoUser();
      const request = createNextRequest("/shop?utm_campaign=%3DSUM(A1)");
      await proxy(request);
      expect(utmHeaderAfter(request)).toBeNull();
    });

    it("sets no header at all when the encoded value blows the budget", async () => {
      // Each field is 200 code points — inside the per-field cap — and each of
      // those characters encodes to 12 bytes, so the three together serialise
      // to roughly 7,200. A request header a stranger controls through the
      // query string must not be able to push the request past a hop's own
      // ceiling, and the attribution is dropped whole rather than truncated: a
      // truncated campaign is a different campaign.
      mockNoUser();
      const wide = encodeURIComponent("𝔸".repeat(200));
      const request = createNextRequest(
        `/shop?utm_source=${wide}&utm_medium=${wide}&utm_campaign=${wide}`,
      );
      await proxy(request);
      expect(utmHeaderAfter(request)).toBeNull();
    });

    it("carries each platform's click id with its landing time, and no gclid", async () => {
      mockNoUser();
      const request = createNextRequest(
        `/shop?utm_campaign=c&fbclid=${FBCLID}&rdt_cid=abc_123&gclid=Cj0KCQ`,
      );
      await proxy(request);
      expect(utmHeaderAfter(request)).toBe(
        `campaign=c&at=${LANDED}&fbclid=${LANDED}.${FBCLID}&rdt_cid=${LANDED}.abc_123`,
      );
    });

    it("carries a click id that arrived without a tag", async () => {
      mockNoUser();
      const request = createNextRequest(`/fr/roblox?fbclid=${FBCLID}`);
      await proxy(request);
      expect(utmHeaderAfter(request)).toBe(`fbclid=${LANDED}.${FBCLID}`);
    });

    it("drops a click id the sanitiser refuses and keeps the tag", async () => {
      mockNoUser();
      const request = createNextRequest("/shop?utm_campaign=c&fbclid=a%2Eb");
      await proxy(request);
      expect(utmHeaderAfter(request)).toBe(`campaign=c&at=${LANDED}`);
    });

    it("percent-encodes a value no raw header could carry", async () => {
      // A Meta macro expands to an ad's own name — spaces and accents included
      // — and the header has to stay ASCII whatever the value was.
      mockNoUser();
      const request = createNextRequest(
        "/shop?utm_campaign=" + encodeURIComponent("Rentrée scolaire"),
      );
      await proxy(request);
      const header = utmHeaderAfter(request);
      expect(header).toBe(`campaign=Rentr%C3%A9e+scolaire&at=${LANDED}`);
      expect(header).toMatch(/^[\x20-\x7E]*$/);
    });

    it("deletes a browser-supplied x-utm header", async () => {
      // The delete is unconditional and the set is conditional, so a header the
      // client sent itself can never reach the layout unsanitised. Asserting the
      // *deletion* rather than merely "we did not emit one" is the point: a
      // conditional set alone would leave this value in place.
      mockNoUser();
      const request = createNextRequest("/shop", undefined, {
        "x-utm": "campaign=forged-by-the-client",
      });
      await proxy(request);
      expect(utmHeaderAfter(request)).toBeNull();
    });

    it("overwrites a browser-supplied header with the sanitised params", async () => {
      mockNoUser();
      const request = createNextRequest("/shop?utm_campaign=lynx-summer-a", undefined, {
        "x-utm": "campaign=forged-by-the-client",
      });
      await proxy(request);
      expect(utmHeaderAfter(request)).toBe(`campaign=lynx-summer-a&at=${LANDED}`);
    });

    it("is set above every branch, so a redirecting request still carries it", async () => {
      // The seed runs before the auth, PIN and role branches — including the
      // ones that return early — so no path bypasses it.
      mockUser("admin");
      const request = createNextRequest("/parent?utm_campaign=lynx-summer-a");
      const response = await proxy(request);
      expect(response.status).toBe(307);
      expect(utmHeaderAfter(request)).toBe(`campaign=lynx-summer-a&at=${LANDED}`);
    });
  });

  // --- The attribution cookie ---
  //
  // Written only when the request's own consent cookie grants marketing, on
  // whichever response goes back, because a bounce is the tag's last chance.
  describe("the attribution cookie", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(LANDED);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function consent(purposes: { analytics: boolean; marketing: boolean }): string {
      const value = serialiseConsent(consentForPurposes(purposes));
      return `${CONSENT_COOKIE_NAME}=${encodeURIComponent(value)}`;
    }
    const GRANTED = consent({ analytics: false, marketing: true });
    const TAGGED = "/shop?utm_source=lynx&utm_campaign=lynx-summer-a";

    function keptBy(response: { cookies: { get(name: string): unknown } }) {
      return response.cookies.get(UTM_COOKIE_NAME);
    }

    it("is written under marketing consent, with its attributes whole", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest(TAGGED, GRANTED));
      expect(keptBy(response)).toMatchObject({
        value: `source=lynx&campaign=lynx-summer-a&at=${LANDED}`,
        path: "/",
        maxAge: UTM_COOKIE_MAX_AGE_SECONDS,
        sameSite: "lax",
      });
      expect(keptBy(response)).not.toMatchObject({ httpOnly: true });
    });

    it.each([
      ["unanswered", undefined],
      ["refused", consent({ analytics: false, marketing: false })],
      ["analytics only", consent({ analytics: true, marketing: false })],
    ])("is not written when the answer is %s", async (_, cookie) => {
      mockNoUser();
      const response = await proxy(createNextRequest(TAGGED, cookie));
      expect(keptBy(response)).toBeUndefined();
    });

    it("is overwritten by a later tag, which is what last touch means", async () => {
      mockNoUser();
      const response = await proxy(
        createNextRequest(
          "/shop?utm_campaign=later",
          `${GRANTED}; ${UTM_COOKIE_NAME}=campaign%3Dearlier`,
        ),
      );
      expect(keptBy(response)).toMatchObject({ value: `campaign=later&at=${LANDED}` });
    });

    it("replaces one platform's click id and keeps the tag and the other's", async () => {
      mockNoUser();
      const earlier = LANDED - 3 * DAY_MS;
      const kept = encodeURIComponent(
        `campaign=earlier&at=${earlier}&fbclid=${earlier}.old&rdt_cid=${earlier}.reddit`,
      );
      const response = await proxy(
        createNextRequest(`/fr/roblox?fbclid=${FBCLID}`, `${GRANTED}; ${UTM_COOKIE_NAME}=${kept}`),
      );
      expect(keptBy(response)).toMatchObject({
        value: `campaign=earlier&at=${earlier}&fbclid=${LANDED}.${FBCLID}&rdt_cid=${earlier}.reddit`,
      });
    });

    it("keeps a click id that arrives without a tag, under consent only", async () => {
      mockNoUser();
      const granted = await proxy(createNextRequest(`/shop?rdt_cid=abc_123`, GRANTED));
      expect(keptBy(granted)).toMatchObject({ value: `rdt_cid=${LANDED}.abc_123` });

      const refused = await proxy(
        createNextRequest(`/shop?rdt_cid=abc_123`, consent({ analytics: true, marketing: false })),
      );
      expect(keptBy(refused)).toBeUndefined();
    });

    it("keeps no click id for a signed-in gamer", async () => {
      mockUser("gamer");
      const response = await proxy(createNextRequest(`/shop?fbclid=${FBCLID}`, GRANTED));
      expect(keptBy(response)).toBeUndefined();
    });

    it("leaves the cookie alone on a request with no tag", async () => {
      mockNoUser();
      const response = await proxy(
        createNextRequest("/shop", `${GRANTED}; ${UTM_COOKIE_NAME}=campaign%3Dearlier`),
      );
      expect(keptBy(response)).toBeUndefined();
    });

    it("drops a tag over the byte budget rather than cutting it", async () => {
      mockNoUser();
      const wide = encodeURIComponent("𝕎".repeat(200));
      const response = await proxy(
        createNextRequest(
          `/shop?utm_source=${wide}&utm_medium=${wide}&utm_campaign=${wide}`,
          GRANTED,
        ),
      );
      expect(keptBy(response)).toBeUndefined();
    });

    it("leaves the earlier cookie as it is when a new tag is over the cookie's budget", async () => {
      mockNoUser();
      const source = encodeURIComponent("é".repeat(100));
      const campaign = encodeURIComponent("é".repeat(200));
      const response = await proxy(
        createNextRequest(
          `/shop?utm_source=${source}&utm_campaign=${campaign}`,
          `${GRANTED}; ${UTM_COOKIE_NAME}=campaign%3Dearlier`,
        ),
      );
      expect(keptBy(response)).toBeUndefined();
    });

    it("is not written on a request that is not a page", async () => {
      mockNoUser();
      const response = await proxy(
        createBareRequest("/api/health?utm_campaign=a", GRANTED),
      );
      expect(keptBy(response)).toBeUndefined();
    });

    it("rides the locale redirect of a signed-out bare path", async () => {
      mockNoUser();
      const response = await proxy(createBareRequest(TAGGED, GRANTED));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).search).toContain("utm_campaign");
      expect(keptBy(response)).toMatchObject({
        value: `source=lynx&campaign=lynx-summer-a&at=${LANDED}`,
        path: "/",
      });
    });

    it("rides a bounce that drops the query", async () => {
      // A signed-in admin on the home page goes to their dashboard, and the
      // landing link's query does not go with them.
      mockUser("admin");
      const response = await proxy(
        createNextRequest("/?utm_campaign=lynx-summer-a", GRANTED),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).search).toBe("");
      expect(keptBy(response)).toMatchObject({ value: `campaign=lynx-summer-a&at=${LANDED}` });
    });

    it("rides the login bounce off a protected page", async () => {
      mockNoUser();
      const response = await proxy(
        createNextRequest("/parent?utm_campaign=lynx-summer-a", GRANTED),
      );
      expect(response.status).toBe(307);
      expect(keptBy(response)).toMatchObject({ value: `campaign=lynx-summer-a&at=${LANDED}` });
    });

    it("survives a session refresh recreating the response", async () => {
      mockGetClaims.mockImplementation(async () => {
        capturedCookieHandlers?.setAll([
          { name: "sb-token", value: "refreshed", options: { path: "/" } },
        ]);
        return { data: null, error: null };
      });
      const response = await proxy(createNextRequest(TAGGED, GRANTED));
      expect(response.cookies.get("sb-token")?.value).toBe("refreshed");
      expect(keptBy(response)).toMatchObject({
        value: `source=lynx&campaign=lynx-summer-a&at=${LANDED}`,
      });
    });

    it("is not written for a signed-in gamer", async () => {
      mockUser("gamer");
      const response = await proxy(createNextRequest(TAGGED, GRANTED));
      expect(response.status).toBe(200);
      expect(keptBy(response)).toBeUndefined();
    });

    it("is not written for a session whose role could not be read", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: TEST_USER_ID, session_id: TEST_SESSION_ID } },
        error: null,
      });
      mockProfileQuery.mockResolvedValue({ data: null, error: { message: "down" } });
      const response = await proxy(createNextRequest(TAGGED, GRANTED));
      expect(keptBy(response)).toBeUndefined();
    });

    it("waits for the next hop when the role is not known yet", async () => {
      // The locale redirect runs ahead of the role lookup. It keeps the query,
      // so the localized hop writes the cookie with the role in hand.
      mockUser("customer");
      const response = await proxy(createBareRequest(TAGGED, GRANTED));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).search).toContain("utm_campaign");
      expect(keptBy(response)).toBeUndefined();
    });
  });

  // --- The return target a server component's own sign-in bounce reads ---

  describe("the return target header", () => {
    it("is stamped with the page's path and query", async () => {
      mockUser("gedu");
      const request = createNextRequest("/fi/gedu/invoicing?month=2026-11");
      await proxy(request);
      expect(request.headers.get("x-return-target")).toBe("/fi/gedu/invoicing?month=2026-11");
    });

    it("replaces one the browser sent, and is absent where the request names no page", async () => {
      mockNoUser();
      const forged = { "x-return-target": "https://evil.example" };
      const page = createNextRequest("/fi/kauppa", undefined, forged);
      await proxy(page);
      expect(page.headers.get("x-return-target")).toBe("/fi/kauppa");

      const api = createNextRequest("/api/auth/signout", undefined, forged);
      await proxy(api);
      expect(api.headers.has("x-return-target")).toBe(false);
    });
  });

  // --- Edge cases ---

  describe("edge cases", () => {
    it("redirects to /login when authenticated but the profile read fails", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: "test-user-id" } },
        error: null,
      });
      mockProfileQuery.mockResolvedValue({
        data: null,
        error: { message: "Not found" },
      });

      const response = await proxy(createNextRequest("/fi/gedu/invoicing?month=2026-11"));
      expect(response.status).toBe(307);
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/fi/login");
      expect(url.searchParams.get("redirect")).toBe("/fi/gedu/invoicing?month=2026-11");
    });

    it("passes through auth route when authenticated but profile query fails", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: "test-user-id" } },
        error: null,
      });
      mockProfileQuery.mockResolvedValue({
        data: null,
        error: { message: "DB error" },
      });

      const response = await proxy(createNextRequest("/login"));
      expect(response.status).toBe(200);
    });

    it("preserves refreshed auth cookies on redirect responses", async () => {
      // Simulate Supabase SSR refreshing tokens during getClaims — its internal
      // getSession() refreshes a near-expiry token and writes new cookies.
      mockGetClaims.mockImplementation(async () => {
        capturedCookieHandlers!.setAll([
          { name: "sb-access-token", value: "new-access", options: { path: "/" } },
          { name: "sb-refresh-token", value: "new-refresh", options: { path: "/" } },
        ]);
        return { data: null, error: null };
      });

      const response = await proxy(createNextRequest("/admin"));

      expect(response.status).toBe(307);
      const cookies = response.cookies.getAll();
      expect(cookies).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "sb-access-token", value: "new-access" }),
          expect.objectContaining({ name: "sb-refresh-token", value: "new-refresh" }),
        ])
      );
    });
  });

  // --- Locale in the URL ----------------------------------------------------
  //
  // Every page URL carries its locale, English included. A bare path is never a
  // page: it is the detector, and it redirects. Two properties are worth
  // separating, because a bug in either looks like a bug in the other:
  //
  // 1. **The normalizer** turns what is in the address bar into the internal
  //    pathname every gate in the proxy was written against. Unstripped,
  //    `/fi/admin` sails past the `/admin` role gate; unstripped *and*
  //    untranslated, `/fr/boutique` never matches the public-route list.
  // 2. **The ladder** decides which locale a bare path becomes, and it runs
  //    before every gate — so a bounce is already in the right language.

  describe("the path normalizer", () => {
    it("strips a locale prefix and untranslates the slug", () => {
      expect(normalizeExternalPath("/fi/kauppa")).toEqual({
        locale: "fi",
        pathname: "/shop",
        template: "/shop",
      });
      expect(normalizeExternalPath("/fr/boutique/abc")).toEqual({
        locale: "fr",
        pathname: "/shop/abc",
        template: "/shop/[id]",
      });
    });

    it("keeps a dashboard path recognisable under every prefix", () => {
      for (const url of ["/en/admin", "/fi/admin", "/tlh/admin"]) {
        expect(toInternalPathname(url)).toBe("/admin");
      }
    });

    it("prefers a static child over the dynamic sibling it shares a shape with", () => {
      // `/kauppa/vahvistus` and `/kauppa/<product id>` are the same shape; the
      // App Router's own precedence has to hold here too, or the confirmation
      // page resolves as a product whose id is the word "vahvistus".
      expect(toInternalPathname("/fi/kauppa/vahvistus")).toBe(
        "/shop/confirmation",
      );
    });

    it("leaves a path matching no template alone but still unprefixed", () => {
      expect(normalizeExternalPath("/fi/nothing-here")).toEqual({
        locale: "fi",
        pathname: "/nothing-here",
        template: null,
      });
    });

    it("does not mistake a first segment that merely looks like a locale", () => {
      // Membership in the locale list, never a two-letter shape — which is what
      // keeps a future `es-mx` a one-line change instead of a regex hunt.
      expect(normalizeExternalPath("/de/shop").locale).toBeNull();
      expect(normalizeExternalPath("/xx/shop").locale).toBeNull();
      // And a route whose own first segment is two letters is not a prefix.
      expect(normalizeExternalPath("/about")).toEqual({
        locale: null,
        pathname: "/about",
        template: "/about",
      });
    });

    it("decodes the way next-intl does, so both ends match one string", () => {
      // Next delivers the pathname still percent-encoded and next-intl opens by
      // decoding it. Anything matched before that decode is a different URL
      // from the one that will actually be served.
      expect(toInternalPathname("/fi/%61dmin")).toBe("/admin");
      expect(toInternalPathname("/fi/kau%70pa")).toBe("/shop");
    });

    it("leaves %2F encoded, exactly as decodeURI does", () => {
      // `decodeURI` does not touch the reserved set, so an encoded slash is not
      // a separator — at either end. Decoding it here would invent a locale
      // prefix the rewrite never sees.
      expect(normalizeExternalPath("/fi%2Fadmin")).toEqual({
        locale: null,
        pathname: "/fi%2Fadmin",
        template: null,
      });
    });

    it("answers null for a pathname it cannot decode", () => {
      expect(decodeExternalPathname("/fi/%E0%A4%A")).toBeNull();
      expect(decodeExternalPathname("/fi/kauppa")).toBe("/fi/kauppa");
    });

    it("round-trips an internal path back to the URL a locale serves", () => {
      expect(localizeInternalPath("/shop/abc", "fi")).toBe("/fi/kauppa/abc");
      expect(localizeInternalPath("/shop/abc", "en")).toBe("/en/shop/abc");
      expect(localizeInternalPath("/parent", "sv")).toBe("/sv/parent");
      // A path behind no template is prefixed anyway, so a Finnish visitor
      // gets a Finnish 404 rather than an English one.
      expect(localizeInternalPath("/nothing-here", "fi")).toBe(
        "/fi/nothing-here",
      );
    });
  });

  describe("the bare-path locale ladder", () => {
    it("follows the locale cookie", async () => {
      mockNoUser();
      const response = await proxy(createBareRequest("/shop", "locale=fi"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/fi/kauppa");
    });

    it("falls back to Accept-Language when there is no cookie", async () => {
      mockNoUser();
      const response = await proxy(
        createBareRequest("/shop", undefined, {
          "accept-language": "sv-SE,sv;q=0.9",
        }),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/sv/butik");
    });

    it("falls back to English when the browser asks for nothing we ship", async () => {
      mockNoUser();
      const response = await proxy(
        createBareRequest("/shop", undefined, { "accept-language": "de-DE,de" }),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/shop");
    });

    it("prefers the cookie over the header", async () => {
      mockNoUser();
      const response = await proxy(
        createBareRequest("/shop", "locale=fr", {
          "accept-language": "sv-SE,sv;q=0.9",
        }),
      );
      expect(getRedirectUrl(response).pathname).toBe("/fr/boutique");
    });

    it("preserves the query string", async () => {
      mockNoUser();
      const response = await proxy(
        createBareRequest("/shop?category=camps&topic=minecraft", "locale=fi"),
      );
      const url = getRedirectUrl(response);
      expect(url.pathname).toBe("/fi/kauppa");
      expect(url.search).toBe("?category=camps&topic=minecraft");
    });

    it("prefixes a path matching no route at all", async () => {
      mockNoUser();
      const response = await proxy(createBareRequest("/nonexistent", "locale=fi"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/fi/nonexistent");
    });

    it("leaves /api/* alone", async () => {
      // An API response has no locale, and a 307'd `fetch` would break every
      // client-side API call for a non-English user.
      mockNoUser();
      const response = await proxy(
        createBareRequest("/api/some-endpoint", "locale=fi"),
      );
      expect(response.status).toBe(200);
    });

    it("runs before the gates, so a locked parent's bounce is already localized", async () => {
      mockUser("customer");
      const first = await proxy(createBareRequest("/parent", "locale=fi"));
      expect(first.status).toBe(307);
      expect(getRedirectUrl(first).pathname).toBe("/fi/parent");

      const second = await proxy(createBareRequest("/fi/parent", "locale=fi"));
      expect(second.status).toBe(307);
      const unlock = getRedirectUrl(second);
      expect(unlock.pathname).toBe("/fi/parent/unlock");
      // The `redirect=` value is the raw external path the reader was on, so
      // entering the PIN returns them to the Finnish page, not its English twin.
      expect(unlock.searchParams.get("redirect")).toBe("/fi/parent");
    });
  });

  describe("a prefixed visit", () => {
    it("renders without writing a locale cookie", async () => {
      // Following a link is reading; touching the picker is choosing. A visit
      // to somebody else's shared link must not rewrite the reader's stored
      // preference — which is also why next-intl's own locale cookie is off.
      mockNoUser();
      const response = await proxy(createNextRequest("/fr/boutique", "locale=fi"));
      expect(response.status).toBe(200);
      const names = response.cookies.getAll().map((cookie) => cookie.name);
      expect(names).not.toContain("locale");
      expect(names).not.toContain("NEXT_LOCALE");
    });

    it("resolves a translated public slug as the public route it is", async () => {
      mockNoUser();
      for (const url of ["/fi/kauppa", "/sv/butik", "/fr/ecoles", "/en/shop"]) {
        const response = await proxy(createNextRequest(url));
        expect(response.status, url).toBe(200);
      }
    });

    it("still role-gates a dashboard under a locale prefix", async () => {
      mockUser("gamer");
      const response = await proxy(createNextRequest("/fi/admin"));
      expect(response.status).toBe(307);
      // Bounced to their own dashboard, in the locale they were browsing in.
      expect(getRedirectUrl(response).pathname).toBe("/fi/gamer");
    });

    it("still requires a session on a prefixed protected route", async () => {
      mockNoUser();
      const response = await proxy(createNextRequest("/sv/settings"));
      expect(response.status).toBe(307);
      const login = getRedirectUrl(response);
      expect(login.pathname).toBe("/sv/login");
      expect(login.searchParams.get("redirect")).toBe("/sv/settings");
    });

    it("still bounces a signed-in reader off the prefixed home page", async () => {
      mockUser("gedu");
      const response = await proxy(createNextRequest("/fi/"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/fi/gedu");
    });

    it("still gates /preview/* to admins under a prefix", async () => {
      mockUser("gedu");
      const response = await proxy(
        createNextRequest("/fi/preview/products/consumer-club"),
      );
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/fi/gedu");
    });

    it("carries the CSP header onto the rewritten response", async () => {
      // The nonce the SSR pipeline is about to use is stamped on the request,
      // and the rewrite next-intl issues has to come back carrying the policy
      // that names it — otherwise production renders with a nonce the policy
      // never saw and `strict-dynamic` blocks every script.
      mockNoUser();
      const response = await proxy(createNextRequest("/fi/kauppa"));
      expect(response.headers.get("Content-Security-Policy")).toContain(
        "script-src",
      );
    });
  });

  // --- The policy's two shapes ------------------------------------------------
  //
  // A document that may load the Tag Manager container gets the open policy and
  // the request header the root layout reads; every other one gets the strict
  // policy and no header. Consent plays no part: it can be given inside a
  // document whose policy was already issued.

  describe("the ad scripts scope", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function directive(csp: string | null, name: string): string {
      const entry = (csp ?? "").split("; ").find((d) => d.startsWith(`${name} `));
      return entry?.slice(name.length + 1) ?? "";
    }

    async function shapeOf(request: NextRequest) {
      const response = await proxy(request);
      const csp = response.headers.get("Content-Security-Policy");
      return {
        response,
        csp,
        header: request.headers.get("x-ad-scripts"),
        forwardedCsp: request.headers.get("Content-Security-Policy"),
      };
    }

    // Whether a directive's source list admits an https origin, by CSP's host
    // matching: an exact origin, or `https://*.<domain>`, which matches every
    // subdomain of <domain> at any depth and never <domain> itself.
    function allows(sources: readonly string[], origin: string): boolean {
      const host = new URL(origin).hostname;
      return sources.some((source) =>
        source.startsWith("https://*.")
          ? host.endsWith(source.slice("https://*".length))
          : source === origin,
      );
    }

    // The forwarded request keeps the strict shape whatever the response gets:
    // Next.js reads only the nonce from it.
    function expectOpen({ csp, header, forwardedCsp }: Awaited<ReturnType<typeof shapeOf>>) {
      expect(header).toBe("1");
      for (const fragment of AD_HOST_FRAGMENTS) {
        expect(forwardedCsp).not.toContain(fragment);
      }
      const img = directive(csp, "img-src").split(" ");
      const connect = directive(csp, "connect-src").split(" ");
      const frame = directive(csp, "frame-src").split(" ");
      const style = directive(csp, "style-src").split(" ");

      // Each vendor's documented pattern, in the vendor's own form, in both
      // directives a beacon may take. Exact tokens, so a narrower host standing
      // in for a pattern fails.
      for (const pattern of [
        "https://www.googletagmanager.com",
        "https://*.google-analytics.com",
        "https://*.google.com",
        "https://*.g.doubleclick.net",
        "https://www.googleadservices.com",
        "https://pagead2.googlesyndication.com",
        "https://td.doubleclick.net",
        "https://www.facebook.com",
        "https://*.reddit.com",
      ]) {
        expect(img).toContain(pattern);
        expect(connect).toContain(pattern);
      }
      expect(connect).toContain("https://ad.doubleclick.net");
      expect(connect).toContain("https://*.redditstatic.com");
      expect(style).toContain("https://*.redditstatic.com");

      // Meta's hosted Conversions API for the live pixel: the pixel posts a
      // copy of every event to these two hosts. Exact hosts on public clouds,
      // so no wildcard at any depth of either domain, a region's included,
      // may stand in for them.
      expect(connect).toContain(
        "https://od-18c216b54e2045bdbb2d2f70bc4834b0.ecs.us-east-2.on.aws",
      );
      expect(connect).toContain("https://snofje0za8n8.cloud.run");
      expect(
        connect.filter((s) => s.includes("*") && /(on\.aws|cloud\.run)$/.test(s)),
      ).toEqual([]);

      // GA4 sends to the bare analytics.google.com as well as to its regional
      // subdomains. A CSP wildcard never matches the bare domain, so
      // *.analytics.google.com alone leaves the first blocked; *.google.com
      // covers both.
      for (const origin of [
        "https://analytics.google.com",
        "https://region1.analytics.google.com",
      ]) {
        expect(allows(img, origin)).toBe(true);
        expect(allows(connect, origin)).toBe(true);
      }

      expect(frame).toContain("https://www.googletagmanager.com");
      expect(frame).toContain("https://td.doubleclick.net");
      // Meta's pixel posts an event too long for an image address into a
      // hidden iframe on its own host.
      expect(frame).toContain("https://www.facebook.com");
      // The analytics tag's audience sync goes to the visitor's own country's
      // Google domain, as an image or as a fetch, in Google's *.google.<TLD>
      // form.
      for (const pattern of [
        "https://*.google.fi",
        "https://*.google.se",
        "https://*.google.co.uk",
      ]) {
        expect(img).toContain(pattern);
        expect(connect).toContain(pattern);
      }
    }

    // No ad platform host in any directive — the hosts are spelled out rather
    // than read from the proxy, so a host added to the wrong shape fails here.
    const AD_HOST_FRAGMENTS = [
      "googletagmanager",
      "tagmanager.google",
      "google-analytics",
      "analytics.google",
      "googleadservices",
      "doubleclick",
      "googlesyndication",
      // *.google.com and every country's *.google.<tld>.
      ".google.",
      "gstatic",
      "fonts.googleapis",
      "facebook",
      "reddit",
      // Meta's hosted Conversions API.
      "on.aws",
      "cloud.run",
    ];

    function expectStrict({ csp, header, forwardedCsp }: Awaited<ReturnType<typeof shapeOf>>) {
      expect(header).toBeNull();
      expect(forwardedCsp).toBe(csp);
      for (const fragment of AD_HOST_FRAGMENTS) {
        expect(csp).not.toContain(fragment);
      }
    }

    it("opens for an anonymous visitor on a public page", async () => {
      mockNoUser();
      const shape = await shapeOf(createNextRequest("/shop"));
      expect(shape.response.status).toBe(200);
      expectOpen(shape);
    });

    it("opens for an anonymous visitor on a translated slug", async () => {
      mockNoUser();
      expectOpen(await shapeOf(createNextRequest("/fi/kauppa")));
    });

    it("opens for a customer on a parent page", async () => {
      mockUser("customer");
      // The PIN-unlock cookie is what lets a customer reach `/parent` at all;
      // without it the session is bounced to the unlock gate first.
      const shape = await shapeOf(await unlockedCustomerRequest("/parent"));
      expect(shape.response.status).toBe(200);
      expectOpen(shape);
    });

    it("opens for a PIN-unlocked customer without reading the profile", async () => {
      mockUser("gamer");
      // The profile would say gamer, but a valid unlock cookie settles the
      // role as customer before the profile is read.
      const shape = await shapeOf(await unlockedCustomerRequest("/shop"));
      expect(mockProfileQuery).not.toHaveBeenCalled();
      expectOpen(shape);
    });

    it.each([
      ["gamer", "/gamer"],
      ["admin", "/admin"],
      ["gedu", "/gedu"],
    ])("stays strict for a %s, on their own dashboard", async (role, path) => {
      mockUser(role);
      const shape = await shapeOf(createNextRequest(path));
      expect(shape.response.status).toBe(200);
      expectStrict(shape);
    });

    it.each(["gamer", "admin", "gedu"])(
      "stays strict for a %s on a public page",
      async (role) => {
        mockUser(role);
        expectStrict(await shapeOf(createNextRequest("/shop")));
      },
    );

    it("stays strict for a signed-in session whose role cannot be read", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: TEST_USER_ID, session_id: TEST_SESSION_ID } },
        error: null,
      });
      mockProfileQuery.mockResolvedValue({ data: null, error: { message: "down" } });
      const shape = await shapeOf(createNextRequest("/shop"));
      expect(shape.response.status).toBe(200);
      expectStrict(shape);
    });

    it("stays strict for an anonymous visitor on a token page", async () => {
      mockNoUser();
      const shape = await shapeOf(createNextRequest("/en/reset-pin?token=x"));
      expect(shape.response.status).toBe(200);
      expectStrict(shape);
    });

    it("stays strict on a sign-in page whose redirect names a token page", async () => {
      mockNoUser();
      const redirect = encodeURIComponent("/en/link-discord?token=x");
      expectStrict(await shapeOf(createNextRequest(`/en/login?redirect=${redirect}`)));
    });

    it("stays strict on a sign-in page returning to a page behind the sign-in", async () => {
      mockNoUser();
      const redirect = encodeURIComponent("/fi/gedu/invoicing?month=2026-11");
      expectStrict(await shapeOf(createNextRequest(`/fi/login?redirect=${redirect}`)));
    });

    it("opens on a sign-in page returning to the shop", async () => {
      mockNoUser();
      const redirect = encodeURIComponent("/fi/kauppa/5b0f1c2e-8d4a-4f6b-9c3e-2a7d1e0b4f58");
      expectOpen(await shapeOf(createNextRequest(`/fi/register?redirect=${redirect}`)));
    });

    it("opens on a sign-in page with no target", async () => {
      mockNoUser();
      expectOpen(await shapeOf(createNextRequest("/fi/login")));
    });

    it("stays strict on the unlock page returning to a parent page", async () => {
      mockUser("customer");
      const redirect = encodeURIComponent("/fi/parent/settings");
      const shape = await shapeOf(createNextRequest(`/fi/parent/unlock?redirect=${redirect}`));
      expect(shape.response.status).toBe(200);
      expectStrict(shape);
    });

    it("stays strict for an API request", async () => {
      mockNoUser();
      expectStrict(await shapeOf(createNextRequest("/api/some-endpoint")));
    });

    it("keeps the strict policy on a redirect issued before the role is read", async () => {
      // The bare-path ladder answers ahead of the role lookup.
      mockNoUser();
      const shape = await shapeOf(createBareRequest("/shop"));
      expect(shape.response.status).toBe(307);
      expectStrict(shape);
    });

    it("deletes a browser-supplied x-ad-scripts header on a strict request", async () => {
      mockUser("gamer");
      const request = createNextRequest("/gamer", undefined, { "x-ad-scripts": "1" });
      const shape = await shapeOf(request);
      expectStrict(shape);
      expect(shape.response.headers.get("x-middleware-request-x-ad-scripts")).toBeNull();
    });

    it("deletes a browser-supplied x-ad-scripts header on a token page", async () => {
      mockNoUser();
      const request = createNextRequest("/en/reset-pin?token=x", undefined, {
        "x-ad-scripts": "1",
      });
      expectStrict(await shapeOf(request));
    });

    // `Sec-Fetch-Dest` is the browser's statement of what a response is for.
    // A policy governs only the document it arrives with, so a fetched response
    // (the router's navigations and prefetches send `empty`) keeps the strict
    // one; every other value, and none at all, is treated as a document. The
    // cases above send no header and pin the absent case.
    describe("the request's fetch destination", () => {
      function withDest(path: string, dest: string) {
        return createNextRequest(path, undefined, { "sec-fetch-dest": dest });
      }

      it.each(["document", "iframe"])(
        "opens for an eligible viewer and page on a %s request",
        async (dest) => {
          mockNoUser();
          const shape = await shapeOf(withDest("/shop", dest));
          expect(shape.response.status).toBe(200);
          expectOpen(shape);
        },
      );

      it("keeps the response strict on a fetch, and still tells the layout the page may carry the ad scripts", async () => {
        mockNoUser();
        const shape = await shapeOf(withDest("/shop", "empty"));
        expect(shape.response.status).toBe(200);
        expect(shape.header).toBe("1");
        expect(shape.forwardedCsp).toBe(shape.csp);
        for (const fragment of AD_HOST_FRAGMENTS) {
          expect(shape.csp).not.toContain(fragment);
        }
      });

      it.each(["empty", "document"])(
        "stays strict for a gamer on a %s request",
        async (dest) => {
          mockUser("gamer");
          expectStrict(await shapeOf(withDest("/shop", dest)));
        },
      );

      it.each(["empty", "document"])(
        "stays strict on a token page on a %s request",
        async (dest) => {
          mockNoUser();
          expectStrict(await shapeOf(withDest("/en/reset-pin?token=x", dest)));
        },
      );
    });

    describe("in production", () => {
      beforeEach(() => {
        vi.stubEnv("NODE_ENV", "production");
      });

      it("adds 'unsafe-eval' to the open policy and keeps the nonce", async () => {
        mockNoUser();
        const { csp } = await shapeOf(createNextRequest("/shop"));
        const scriptSrc = directive(csp, "script-src");
        expect(scriptSrc).toMatch(/'nonce-[^']+'/);
        expect(scriptSrc).toContain("'strict-dynamic'");
        expect(scriptSrc).toContain("'unsafe-eval'");
        expect(scriptSrc).not.toContain("'unsafe-inline'");
      });

      it("leaves 'unsafe-eval' out of the strict policy", async () => {
        mockUser("gamer");
        const shape = await shapeOf(createNextRequest("/gamer"));
        const scriptSrc = directive(shape.csp, "script-src");
        expect(scriptSrc).toMatch(/'nonce-[^']+'/);
        expect(scriptSrc).toContain("'strict-dynamic'");
        expect(scriptSrc).not.toContain("'unsafe-eval'");
        expectStrict(shape);
      });

      it("names, in the open policy, the nonce the SSR pipeline reads", async () => {
        mockNoUser();
        const request = createNextRequest("/shop");
        const response = await proxy(request);
        const nonce = request.headers.get("x-nonce");
        expect(response.headers.get("Content-Security-Policy")).toContain(
          `'nonce-${nonce}'`,
        );
      });

      it("forwards the strict policy, with the response's nonce, beside the open one", async () => {
        mockNoUser();
        const shape = await shapeOf(createNextRequest("/shop"));
        expectOpen(shape);
        const responseScriptSrc = directive(shape.csp, "script-src");
        const forwardedScriptSrc = directive(shape.forwardedCsp, "script-src");
        expect(forwardedScriptSrc).not.toContain("'unsafe-eval'");
        expect(forwardedScriptSrc).toContain(`'nonce-${shape.response.headers.get("x-middleware-request-x-nonce")}'`);
        expect(forwardedScriptSrc.match(/'nonce-[^']+'/)?.[0]).toBe(
          responseScriptSrc.match(/'nonce-[^']+'/)?.[0],
        );
        // What Next.js is handed, not only the mutated request object.
        expect(
          shape.response.headers.get("x-middleware-request-content-security-policy"),
        ).toBe(shape.forwardedCsp);
      });

      it("names the SSR pipeline's nonce in the strict policy a fetch gets", async () => {
        mockNoUser();
        const request = createNextRequest("/shop", undefined, { "sec-fetch-dest": "empty" });
        const shape = await shapeOf(request);
        const scriptSrc = directive(shape.csp, "script-src");
        expect(scriptSrc).toContain(`'nonce-${request.headers.get("x-nonce")}'`);
        expect(scriptSrc).not.toContain("'unsafe-eval'");
        expect(shape.header).toBe("1");
      });
    });
  });
  // --- One string, matched by both ends -------------------------------------
  //
  // Next hands the proxy a pathname still percent-encoded; next-intl's
  // middleware opens by decoding and sanitizing it. A gate that matched the raw
  // form while the rewrite resolved the decoded one is a bypass, not a
  // mismatch: `/fi/%61dmin` matches no `/admin` prefix, so a signed-in gamer
  // would fall through to the rewrite and land in the admin tree. Each case
  // below pins the gate's outcome, because "it did not crash" is exactly what
  // the bypass looked like.

  describe("encoded and malformed paths", () => {
    it("gates a percent-encoded dashboard path exactly like the plain one", async () => {
      mockUser("gamer");
      const encoded = await proxy(createNextRequest("/fi/%61dmin"));
      const plain = await proxy(createNextRequest("/fi/admin"));
      expect(encoded.status).toBe(307);
      expect(getRedirectUrl(encoded).pathname).toBe("/fi/gamer");
      expect(getRedirectUrl(encoded).pathname).toBe(
        getRedirectUrl(plain).pathname,
      );
    });

    it("gates a path carrying a character the URL parser deletes", async () => {
      // `%09` decodes to a TAB, which next-intl strips before matching (the
      // WHATWG parser would have) — so the rewrite resolves `/fi/admin`, and
      // anything gating the undecoded string is gating a URL that never runs.
      mockUser("gamer");
      const response = await proxy(createNextRequest("/fi/%09admin"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/fi/gamer");
    });

    it("does not read %2F as a separator, so /fi%2Fadmin carries no prefix", async () => {
      // `decodeURI` leaves the reserved set encoded, next-intl included, so
      // this is one opaque segment rather than a Finnish prefix. It is
      // therefore a bare path, and the ladder prefixes it — it must not resolve
      // to the admin route at either end.
      mockUser("gamer");
      const response = await proxy(createBareRequest("/fi%2Fadmin"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/en/fi%2Fadmin");
    });

    it("strips one locale prefix, not two", async () => {
      // `/fi/fi/admin` is the Finnish prefix on a path whose own first segment
      // is `fi`. Stripping twice would hand every gate `/admin`; stripping once
      // leaves `/fi/admin`, which is a route the app does not have — so the
      // request is served (and 404s) rather than being mistaken for the
      // dashboard in either direction.
      expect(toInternalPathname("/fi/fi/admin")).toBe("/fi/admin");
      mockUser("gamer");
      const response = await proxy(createNextRequest("/fi/fi/admin"));
      expect(response.status).toBe(200);
    });

    it("gates an upper-case locale prefix, which next-intl matches too", async () => {
      // next-intl matches its prefixes case-insensitively and canonicalizes
      // them, so `/FI/admin` is the Finnish `/admin` to the rewrite. Reading it
      // as a bare path here would gate a URL nobody serves.
      mockUser("gamer");
      const response = await proxy(createNextRequest("/FI/admin"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/fi/gamer");
    });

    it("does not case-fold the route segment itself", async () => {
      // The prefix is matched against a list; the slug is matched against the
      // filesystem, which is case-sensitive at both ends. `/fi/Admin` is a path
      // the app does not have, and it must not become `/admin` here only to
      // 404 there.
      expect(toInternalPathname("/fi/Admin")).toBe("/Admin");
      mockUser("gamer");
      const response = await proxy(createNextRequest("/fi/Admin"));
      expect(response.status).toBe(200);
    });

    it("gates a trailing slash like the path without one", async () => {
      mockUser("gamer");
      const response = await proxy(createNextRequest("/fi/admin/"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/fi/gamer");
    });

    it("refuses a pathname it cannot decode instead of guessing at it", async () => {
      // `decodeURI` throws on a bad escape, and next-intl answers that by
      // forwarding to Next.js for a 400. There is no string for the two ends to
      // agree on, so the proxy mirrors the outcome rather than gating a raw
      // path the rewrite would have read differently.
      mockUser("gamer");
      const response = await proxy(createBareRequest("/fi/%E0%A4%A"));
      expect(response.status).toBe(400);
    });
  });

  // --- Refreshed auth cookies keep their attributes -------------------------

  describe("refreshed auth cookies", () => {
    // What Supabase writes when it refreshes a near-expiry token: a
    // root-scoped, HttpOnly cookie. Copying it by name and value alone would
    // re-issue it with no Path — which defaults to the request's own directory,
    // now `/fi` on every page URL — and no HttpOnly, minting a locale-scoped,
    // script-readable shadow of the session cookie.
    const REFRESHED = {
      name: "sb-access-token",
      value: "new-access",
      options: {
        path: "/",
        httpOnly: true,
        sameSite: "lax" as const,
        maxAge: 3600,
      },
    };

    function refreshOnClaims() {
      mockGetClaims.mockImplementation(async () => {
        capturedCookieHandlers!.setAll([REFRESHED]);
        return { data: null, error: null };
      });
    }

    it("survives the rewrite with its attributes intact", async () => {
      refreshOnClaims();
      const response = await proxy(createNextRequest("/fi/kauppa"));
      expect(response.status).toBe(200);
      expect(response.cookies.get(REFRESHED.name)).toEqual(
        expect.objectContaining({
          value: "new-access",
          path: "/",
          httpOnly: true,
        }),
      );
    });

    it("survives the redirect with its attributes intact", async () => {
      refreshOnClaims();
      const response = await proxy(createNextRequest("/fi/settings"));
      expect(response.status).toBe(307);
      expect(response.cookies.get(REFRESHED.name)).toEqual(
        expect.objectContaining({
          value: "new-access",
          path: "/",
          httpOnly: true,
        }),
      );
    });
  });

  // --- Paths that are not pages ---------------------------------------------

  describe("non-page paths", () => {
    // The ladder fires on anything that is not carved out, and a 307 to
    // `/en/_vercel/insights/script.js` is a 404 for the analytics script. The
    // matcher excludes neither prefix, so the carve-out is what does the work,
    // and it has to be the same one the rewrite reads.
    it.each([
      "/_vercel/insights/script.js",
      "/_vercel/speed-insights/script.js",
      "/.well-known/security.txt",
    ])("passes %s through untouched", async (path) => {
      mockNoUser();
      const response = await proxy(createBareRequest(path));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    });

    it("does not bounce one to the unlock gate for a locked customer", async () => {
      // A script tag is not a surface a parent can act through; gating it only
      // breaks the page it was requested from.
      mockUser("customer");
      const response = await proxy(
        createBareRequest("/_vercel/insights/script.js"),
      );
      expect(response.status).toBe(200);
    });
  });

  // --- A slug the URL's own locale does not serve ---------------------------

  describe("a foreign locale's slug", () => {
    // `/sv/kauppa` is the Finnish slug under the Swedish prefix. It normalizes
    // to `/kauppa`, which matches no route — so before this branch existed the
    // outcome depended on who was asking: anonymous readers failed the
    // public-route list and were bounced to login, while signed-in ones reached
    // the rewrite and were redirected to `/sv/butik`. Both halves are pinned,
    // because only the pair says "one behaviour".
    it("redirects an anonymous reader to the slug that locale serves", async () => {
      mockNoUser();
      const response = await proxy(createBareRequest("/sv/kauppa"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/sv/butik");
    });

    it("redirects a signed-in reader to exactly the same place", async () => {
      mockUser("gamer");
      const response = await proxy(createBareRequest("/sv/kauppa"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/sv/butik");
    });

    it("preserves the query string", async () => {
      mockNoUser();
      const response = await proxy(
        createBareRequest("/sv/kauppa?category=camps"),
      );
      expect(getRedirectUrl(response).search).toBe("?category=camps");
    });

    it("leaves an untranslated protected route to its own gate", async () => {
      // The assumption this branch rests on: only a translated public route can
      // be this shape. Dashboards, auth and settings declare one slug for every
      // locale, so there is no foreign template to match and nothing can stand
      // in front of their gates.
      mockUser("gamer");
      const response = await proxy(createNextRequest("/sv/admin"));
      expect(response.status).toBe(307);
      expect(getRedirectUrl(response).pathname).toBe("/sv/gamer");
    });
  });

  // --- The matcher ------------------------------------------------------------

  describe("matcher", () => {
    // Next's own matcher compiler, so this asks exactly the question the
    // deployment answers: does the proxy run on this path?
    const runsOn = (path: string) =>
      unstable_doesMiddlewareMatch({ config, url: path });

    // The public folder's video is served `immutable` and must never carry a
    // refreshed session cookie, so the proxy must not see it — and if it did,
    // it would locale-redirect the file to a page that does not exist.
    it.each(["/media/hero-calm-wide-v1.mp4", "/media/any/nested/file.webm"])(
      "skips %s",
      (path) => {
        expect(runsOn(path)).toBe(false);
      },
    );

    // The public team photos are served publicly cacheable, so a refreshed
    // session cookie on one would be handed to every later requester.
    it.each([
      "/api/team/photos/00000000-0000-0000-0000-000000000003",
      "/api/team/photos/00000000-0000-0000-0000-000000000003?v=abc123",
    ])("skips %s", (path) => {
      expect(runsOn(path)).toBe(false);
    });

    it.each(["/", "/en", "/fi/shop", "/mediatheque", "/api/team", "/fi/team"])(
      "still runs on %s",
      (path) => {
        expect(runsOn(path)).toBe(true);
      },
    );
  });
});
