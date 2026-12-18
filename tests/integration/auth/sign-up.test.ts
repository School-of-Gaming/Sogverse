import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextResponse } from "next/server";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { attributionCookie } from "../../mocks/attribution-cookie";

// Creating the account a provider sign-in found missing. No session exists:
// the signed pending sign-up cookie is the whole authorization. What this file
// pins is that the auth row it names is checked again before anything is
// written (gone, given a profile, or unclean and then deleted), that the create
// is handed the address checked so it re-checks the row under its lock, that
// the account takes the row's own address, and that a session is minted only
// after the create succeeded, only by the request whose create it was, and
// only for the new account.

/** Every call to the outside world, in order, so ordering can be asserted. */
const calls: string[] = [];

const mockSignUpState = vi.fn();
const mockCreateParent = vi.fn();
const mockCreateGedu = vi.fn();
/** `delete_leftover_auth_user_by_id`: the one locked delete of a profile-less row. */
const mockDeleteRow = vi.fn();
const mockGetUserById = vi.fn();
const mockGenerateLink = vi.fn();
const mockProfileReadBack = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push(fn);
      if (fn === "auth_user_sign_up_state") return mockSignUpState(args);
      if (fn === "create_parent") return mockCreateParent(args);
      if (fn === "create_gedu") return mockCreateGedu(args);
      if (fn === "delete_leftover_auth_user_by_id") return mockDeleteRow(args);
      throw new Error(`Unexpected rpc in admin mock: ${fn}`);
    },
    auth: {
      admin: {
        getUserById: (id: string) => {
          calls.push("getUserById");
          return mockGetUserById(id);
        },
        generateLink: (args: Record<string, unknown>) => {
          calls.push("generateLink");
          return mockGenerateLink(args);
        },
      },
    },
    from: (table: string) => {
      if (table !== "profiles") {
        throw new Error(`Unexpected table in admin mock: ${table}`);
      }
      return {
        select: () => ({
          eq: (_column: string, id: string) => ({
            single: () => mockProfileReadBack(id),
          }),
        }),
      };
    },
  }),
}));

const mockVerifyOtp = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      verifyOtp: (args: Record<string, unknown>) => {
        calls.push("verifyOtp");
        return mockVerifyOtp(args);
      },
    },
  }),
}));

const mockSendTransactionalEmail = vi.fn();
vi.mock("@/lib/brevo", () => ({
  sendTransactionalEmail: (...args: unknown[]) =>
    mockSendTransactionalEmail(...args),
}));

const mockReportAdConversion = vi.fn();
vi.mock("@/lib/ad-conversions.server", () => ({
  reportAdConversion: (...args: unknown[]) => mockReportAdConversion(...args),
}));

const mockReadAdProfile = vi.fn();
vi.mock("@/lib/ad-account.server", () => ({
  readAdProfile: (...args: unknown[]) => mockReadAdProfile(...args),
}));

const mockSignUpProductFor = vi.fn();
vi.mock("@/lib/sign-up-product.server", () => ({
  signUpProductFor: (...args: unknown[]) => mockSignUpProductFor(...args),
}));

// The signup intent is resolved by its own module, unit-tested beside it; here
// only what the route hands it and writes from its answer.
const mockResolveSignUpIntent = vi.fn();
vi.mock("@/lib/sign-up-intent.server", () => ({
  resolveSignUpIntent: (...args: unknown[]) => mockResolveSignUpIntent(...args),
}));

// The work handed to the post-response hook, captured to run by hand.
const deferred: unknown[] = [];
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (work: unknown) => {
      deferred.push(work);
    },
  };
});

async function runDeferred(): Promise<void> {
  for (const work of deferred) {
    if (typeof work === "function") await work();
    else await work;
  }
}

import { POST } from "@/app/api/auth/sign-up/route";
import { mintPendingSignUp } from "@/lib/pending-sign-up";
import { CONSENT_COOKIE_NAME } from "@/lib/consent";
import { REGISTRATION_CONSENT_DOCUMENTS } from "@/lib/constants/consent-documents";
import { ROUTES } from "@/lib/constants/routes";
import { expectLogged } from "../../helpers/console";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";

const USER_ID = "77777777-7777-4777-8777-777777777777";
const EMAIL = "parent@example.test";
const PRODUCT_PAGE = "/fi/kauppa/abc-123";
const PENDING_COOKIE = "sog_pending_sign_up";
const MINUTE = 60 * 1000;

const parentBody = {
  as: "parent",
  firstName: "Marja",
  lastName: "Virtanen",
  locale: "fi",
  marketingConsent: true,
  acceptedTerms: true,
  eventId: "0d3c9b8e-5a4f-4e21-9b7a-1c2d3e4f5a6b",
};

const geduBody = {
  as: "gedu",
  firstName: "Gedu",
  lastName: "Person",
  locale: "sv",
  spokenLanguages: ["sv"],
};

const ATTRIBUTION = attributionCookie({ source: "Lynx", medium: "email" });

/** The cookie the callback would have set, minted at `issuedAtMs`. */
async function pendingCookie(
  { as = "parent", redirect = PRODUCT_PAGE }: { as?: "parent" | "gedu"; redirect?: string | null } = {},
  issuedAtMs = Date.now(),
): Promise<string> {
  const value = await mintPendingSignUp({ authUserId: USER_ID, as, redirect }, issuedAtMs);
  return `${PENDING_COOKIE}=${value}`;
}

async function request(
  body: unknown,
  {
    pending,
    marketing,
  }: { pending?: string | null; marketing?: boolean } = {},
): Promise<NextResponse> {
  const cookies = [ATTRIBUTION];
  const pendingPair = pending === undefined ? await pendingCookie() : pending;
  if (pendingPair) cookies.push(pendingPair);
  if (marketing !== undefined) {
    const consent = encodeURIComponent(
      JSON.stringify({
        v: 2,
        at: "2026-09-03T10:15:00.000Z",
        analytics: true,
        marketing,
      }),
    );
    cookies.push(`${CONSENT_COOKIE_NAME}=${consent}`);
  }
  return POST(
    new Request("http://localhost:3000/api/auth/sign-up", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: cookies.join("; ") },
      body: JSON.stringify(body),
    }),
  );
}

/** What `auth_user_sign_up_state` answers: a clean row unless told otherwise. */
function authRowIs(
  state: Partial<{
    email: string | null;
    is_clean: boolean;
    has_profile: boolean;
  }> | null = {},
) {
  mockSignUpState.mockResolvedValue({
    data:
      state === null
        ? []
        : [
            {
              email: EMAIL,
              is_clean: true,
              has_profile: false,
              ...state,
            },
          ],
    error: null,
  });
}

/** The auth user, read for the provider's names. */
function authUserFound() {
  mockGetUserById.mockResolvedValue({
    data: { user: { id: USER_ID, user_metadata: { given_name: "Marja" } } },
    error: null,
  });
}

function expectPendingCleared(response: NextResponse) {
  const cookie = response.cookies.get(PENDING_COOKIE);
  expect(cookie?.value).toBe("");
  expect(cookie?.maxAge).toBe(0);
}

function expectNothingCreated() {
  expect(mockCreateParent).not.toHaveBeenCalled();
  expect(mockCreateGedu).not.toHaveBeenCalled();
  expect(mockGenerateLink).not.toHaveBeenCalled();
  expect(mockVerifyOtp).not.toHaveBeenCalled();
}

describe("POST /api/auth/sign-up", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    deferred.length = 0;
    vi.stubEnv("PIN_COOKIE_SECRET", "route-test-sign-up-secret");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_ORIGIN);
    authRowIs();
    authUserFound();
    mockCreateParent.mockResolvedValue({ data: null, error: null });
    mockCreateGedu.mockResolvedValue({ data: null, error: null });
    mockDeleteRow.mockResolvedValue({ data: USER_ID, error: null });
    mockGenerateLink.mockResolvedValue({
      data: { properties: { hashed_token: "hashed-token" }, user: { id: USER_ID } },
      error: null,
    });
    mockVerifyOtp.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
    mockProfileReadBack.mockResolvedValue({
      data: { email_verified_at: "2026-12-04T10:00:00.000Z" },
      error: null,
    });
    mockResolveSignUpIntent.mockResolvedValue({ kind: "product", id: "abc-123" });
    mockSignUpProductFor.mockResolvedValue(undefined);
    mockReadAdProfile.mockResolvedValue({ account: { id: USER_ID } });
    mockSendTransactionalEmail.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("a pending sign-up that cannot be used", () => {
    it.each([
      ["missing", null],
      ["forged", `${PENDING_COOKIE}=e30.not-our-signature`],
    ])("answers a %s cookie 401 SIGN_UP_EXPIRED and reads nothing", async (_label, pending) => {
      const response = await request(parentBody, { pending });

      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("SIGN_UP_EXPIRED");
      expect(calls).toEqual([]);
      expectPendingCleared(response);
    });

    it("answers a cookie older than 30 minutes 401 SIGN_UP_EXPIRED", async () => {
      const response = await request(parentBody, {
        pending: await pendingCookie({}, Date.now() - 31 * MINUTE),
      });

      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("SIGN_UP_EXPIRED");
      expect(calls).toEqual([]);
    });

    it("answers a vanished auth row 401 SIGN_UP_EXPIRED, deleting nothing", async () => {
      authRowIs(null);

      const response = await request(parentBody);

      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("SIGN_UP_EXPIRED");
      expect(mockDeleteRow).not.toHaveBeenCalled();
      expectNothingCreated();
      expectPendingCleared(response);
    });

    it("answers a row deleted between the two reads 401 SIGN_UP_EXPIRED", async () => {
      mockGetUserById.mockResolvedValue({
        data: { user: null },
        error: { status: 404, message: "User not found" },
      });

      const response = await request(parentBody);

      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("SIGN_UP_EXPIRED");
      expectNothingCreated();
    });

    it("answers a row that has gained a profile 409 ACCOUNT_EXISTS, and never deletes it", async () => {
      authRowIs({ has_profile: true, is_clean: false });

      const response = await request(parentBody);

      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("ACCOUNT_EXISTS");
      expect(mockDeleteRow).not.toHaveBeenCalled();
      expectNothingCreated();
      expectPendingCleared(response);
    });

    it.each([
      // A password, an email identity, more or fewer than one identity, or an
      // address the identity does not report: the database's clean rule.
      ["that is not clean", { is_clean: false }],
      ["with no address", { email: null, is_clean: false }],
    ])("deletes a row %s and answers 401 SIGN_UP_RETRY", async (_label, state) => {
      authRowIs(state);

      const response = await request(parentBody);

      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("SIGN_UP_RETRY");
      expect(mockDeleteRow).toHaveBeenCalledWith({ p_user_id: USER_ID });
      expectNothingCreated();
      expectPendingCleared(response);
    });

    it("answers a failed read 500 and keeps the cookie for a retry", async () => {
      mockSignUpState.mockResolvedValue({ data: null, error: { message: "down" } });

      const response = await request(parentBody);

      expect(response.status).toBe(500);
      expectLogged("error", "[auth/sign-up] could not read the pending sign-up { message: 'down' }");
      expect(response.cookies.get(PENDING_COOKIE)).toBeUndefined();
      expectNothingCreated();
    });
  });

  describe("the body", () => {
    it("refuses one that names no account", async () => {
      const response = await request({ ...parentBody, as: "admin" });

      expect(response.status).toBe(400);
      expectNothingCreated();
    });

    it("refuses a parent sign-up without the terms", async () => {
      const response = await request({ ...parentBody, acceptedTerms: false });

      expect(response.status).toBe(400);
      expectNothingCreated();
    });

    it("refuses a phone number the profile cannot store, keeping the cookie", async () => {
      const response = await request({ ...parentBody, phone: "+1" });

      expect(response.status).toBe(400);
      expect(response.cookies.get(PENDING_COOKIE)).toBeUndefined();
      expectNothingCreated();
    });
  });

  describe("a parent sign-up", () => {
    it("creates the account with the row's address, then signs in, then answers", async () => {
      const response = await request(parentBody, { marketing: true });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      // The session comes only after the create.
      expect(calls).toEqual([
        "auth_user_sign_up_state",
        "getUserById",
        "create_parent",
        "generateLink",
        "verifyOtp",
      ]);
      expect(mockCreateParent).toHaveBeenCalledWith({
        p_user_id: USER_ID,
        p_first_name: "Marja",
        p_last_name: "Virtanen",
        p_locale: "fi",
        p_phone: "",
        p_home_location_id: undefined,
        p_marketing_consent: true,
        // The tag whole: the parts the link did not carry are empty.
        p_utm_source: "Lynx",
        p_utm_medium: "email",
        p_utm_campaign: "",
        p_utm_content: "",
        p_utm_term: "",
        p_signup_intent_kind: "product",
        p_signup_intent_id: "abc-123",
        p_consent_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS],
        // The address checked above, which the create holds the row to under
        // its lock.
        p_expected_email: EMAIL,
      });
      // The page to land on comes from the cookie, not from the body.
      expect(mockResolveSignUpIntent).toHaveBeenCalledWith(PRODUCT_PAGE);
      expect(mockGenerateLink).toHaveBeenCalledWith({ type: "magiclink", email: EMAIL });
      expect(mockVerifyOtp).toHaveBeenCalledWith({
        token_hash: "hashed-token",
        type: "magiclink",
      });
      expectPendingCleared(response);
      expect(response.cookies.get("locale")?.value).toBe("fi");
    });

    it("writes no attribution without a marketing grant, and reads an absent answer as a no", async () => {
      const { marketingConsent: _omitted, ...withoutAnswer } = parentBody;

      await request(withoutAnswer, { marketing: false });

      const args = mockCreateParent.mock.calls[0][0];
      expect(args.p_marketing_consent).toBe(false);
      expect(Object.keys(args).filter((key) => key.startsWith("p_utm_"))).toEqual([]);
    });

    it("after the response, mails the welcome without a link to an address the provider verified, and reports the lead", async () => {
      mockSignUpProductFor.mockResolvedValue({ id: "abc-123" });

      await request(parentBody, { marketing: true });
      expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
      await runDeferred();

      const mail = mockSendTransactionalEmail.mock.calls[0][0];
      expect(mail.toEmail).toBe(EMAIL);
      expect(mail.subject).toBeTruthy();
      expect(mail.htmlContent).not.toContain(ROUTES.verifyEmail);

      expect(mockSignUpProductFor).toHaveBeenCalledWith(PRODUCT_PAGE);
      expect(mockReportAdConversion).toHaveBeenCalledWith(
        expect.any(Request),
        {
          event: "account_created",
          product: { id: "abc-123" },
          sourcePath: AUTH_STEP_PAGES.register,
          eventId: parentBody.eventId,
        },
        { id: USER_ID },
      );
    });

    it("puts a verification link in the welcome when the address is still unverified", async () => {
      mockProfileReadBack.mockResolvedValue({
        data: { email_verified_at: null },
        error: null,
      });

      await request(parentBody);
      await runDeferred();

      expect(mockSendTransactionalEmail.mock.calls[0][0].htmlContent).toContain(
        `${SITE_ORIGIN}${ROUTES.verifyEmail}?token=`,
      );
    });
  });

  describe("a Gedu sign-up", () => {
    it("creates a Gedu account, whatever the cookie asked for, and reports no lead", async () => {
      const response = await request(geduBody);

      expect(response.status).toBe(200);
      expect(calls).toEqual([
        "auth_user_sign_up_state",
        "getUserById",
        "create_gedu",
        "generateLink",
        "verifyOtp",
      ]);
      expect(mockCreateGedu).toHaveBeenCalledWith(
        expect.objectContaining({
          p_user_id: USER_ID,
          p_first_name: "Gedu",
          p_last_name: "Person",
          p_locale: "sv",
          p_spoken_languages: ["sv"],
          p_location_ids: [],
          p_expected_email: EMAIL,
        }),
      );
      expect(mockCreateParent).not.toHaveBeenCalled();
      expect(response.cookies.get("locale")?.value).toBe("sv");

      await runDeferred();
      expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
      expect(mockReportAdConversion).not.toHaveBeenCalled();
    });
  });

  describe("a create that fails", () => {
    it("answers 409 ACCOUNT_EXISTS when another submit created the account first, minting no session", async () => {
      mockCreateParent.mockResolvedValue({ data: null, error: { code: "23505" } });

      const response = await request(parentBody);

      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("ACCOUNT_EXISTS");
      expect(mockGenerateLink).not.toHaveBeenCalled();
      expect(mockVerifyOtp).not.toHaveBeenCalled();
      expectPendingCleared(response);
      expect(deferred).toEqual([]);
    });

    it("answers 401 SIGN_UP_EXPIRED when the auth user went away under the form", async () => {
      mockCreateGedu.mockResolvedValue({ data: null, error: { code: "P0002" } });

      const response = await request(geduBody);

      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("SIGN_UP_EXPIRED");
      expect(mockGenerateLink).not.toHaveBeenCalled();
      expectPendingCleared(response);
    });

    it.each([
      ["parent", parentBody, mockCreateParent],
      ["Gedu", geduBody, mockCreateGedu],
    ] as const)(
      "deletes a %s's row that stopped being clean under the lock, and answers 401 SIGN_UP_RETRY",
      async (_label, body, create) => {
        create.mockResolvedValue({
          data: null,
          error: { code: "P0035", message: "SIGN_UP_ROW_NOT_CLEAN" },
        });

        const response = await request(body);

        expect(response.status).toBe(401);
        expect((await response.json()).code).toBe("SIGN_UP_RETRY");
        expect(mockDeleteRow).toHaveBeenCalledWith({ p_user_id: USER_ID });
        expect(mockGenerateLink).not.toHaveBeenCalled();
        expect(mockVerifyOtp).not.toHaveBeenCalled();
        expectPendingCleared(response);
        expect(deferred).toEqual([]);
      },
    );

    it("answers anything else 500, keeping both the row and the cookie for a retry", async () => {
      mockCreateParent.mockResolvedValue({ data: null, error: { code: "23514" } });

      const response = await request(parentBody);

      expect(response.status).toBe(500);
      expectLogged("error", "could not create the account for 77777777-7777-4777-8777-777777777777 { code: '23514' }");
      expect(mockDeleteRow).not.toHaveBeenCalled();
      expect(mockGenerateLink).not.toHaveBeenCalled();
      expect(response.cookies.get(PENDING_COOKIE)).toBeUndefined();
      expect(deferred).toEqual([]);
    });
  });

  describe("a session that cannot be minted", () => {
    it.each([
      [
        "the link",
        () =>
          mockGenerateLink.mockResolvedValue({
            data: { properties: null },
            error: { message: "down" },
          }),
        "down",
      ],
      [
        "the verification",
        () => mockVerifyOtp.mockResolvedValue({ data: {}, error: { message: "expired" } }),
        "expired",
      ],
    ])("answers a failure of %s 500 ACCOUNT_CREATED_SIGN_IN_FAILED", async (_label, fail, reason) => {
      fail();

      const response = await request(parentBody);

      expect(response.status).toBe(500);
      expectLogged("error", `created, but no session { message: '${reason}' }`);
      expect((await response.json()).code).toBe("ACCOUNT_CREATED_SIGN_IN_FAILED");
      expect(mockCreateParent).toHaveBeenCalledTimes(1);
      expect(mockDeleteRow).not.toHaveBeenCalled();
      // The account exists, so the sign-up is over, and its welcome is owed.
      expectPendingCleared(response);
      expect(deferred).toHaveLength(1);
    });

    it("mints no session from a link for anybody but the new account, and answers 500 ACCOUNT_CREATED_SIGN_IN_FAILED", async () => {
      mockGenerateLink.mockResolvedValue({
        data: {
          properties: { hashed_token: "hashed-token" },
          user: { id: "88888888-8888-4888-8888-888888888888" },
        },
        error: null,
      });

      const response = await request(parentBody);

      expect(response.status).toBe(500);
      expectLogged("error", "created, but no session Error: the link was minted for 88888888-8888-4888-8888-888888888888");
      expect((await response.json()).code).toBe("ACCOUNT_CREATED_SIGN_IN_FAILED");
      expect(calls.at(-1)).toBe("generateLink");
      expect(mockVerifyOtp).not.toHaveBeenCalled();
      expect(mockDeleteRow).not.toHaveBeenCalled();
      expectPendingCleared(response);
      expect(response.cookies.get("locale")).toBeUndefined();
    });
  });
});
