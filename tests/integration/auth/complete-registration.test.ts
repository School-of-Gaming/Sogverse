import { describe, it, expect, vi, beforeEach } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { advertisedProductDetails } from "@/lib/marketing-events";
import { NextResponse } from "next/server";

// Finishing a parent registration that began with Google. The account exists
// and is signed in, but owes its name, its terms and its consents. What this
// file pins is the shape of that power: only an account that still owes its
// registration can run it, the terms record is the one write that stops the
// route and it stops it BEFORE the stamp, the stamp is the last write, the
// write-once attribution is consent-gated exactly as signup metadata is, and
// Google's word on the address replaces the verification link only when it is
// about the same address.

// The verification token is an HMAC over PIN_COOKIE_SECRET, read lazily at mint
// time; the links come from getOrigin(), which falls back to
// NEXT_PUBLIC_SITE_URL for these Host-less requests.
process.env.PIN_COOKIE_SECRET = "route-test-complete-registration-secret";
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

/** Every write the admin client makes, in order, so ordering can be asserted. */
const writes: string[] = [];
const mockGetUserById = vi.fn();
const mockProfileUpdate = vi.fn();
/** The registration stamp: a conditional update that returns the rows it changed. */
const mockStamp = vi.fn();
const mockAccountConsentRpc = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        getUserById: (...args: unknown[]) => mockGetUserById(...args),
      },
    },
    from: (table: string) => {
      if (table !== "profiles") {
        throw new Error(`Unexpected table in admin mock: ${table}`);
      }
      return {
        update: (row: Record<string, unknown>) => ({
          eq: (column: string, value: string) => {
            if (!("registration_completed_at" in row)) {
              writes.push("profile");
              return mockProfileUpdate({ row, column, value });
            }
            writes.push("stamp");
            return {
              is: (isColumn: string, isValue: unknown) => ({
                select: (columns: string) =>
                  mockStamp({ row, column, value, isColumn, isValue, columns }),
              }),
            };
          },
        }),
      };
    },
    rpc: (fn: string, args: Record<string, unknown>) => {
      writes.push(fn);
      if (fn === "record_account_consents") return mockAccountConsentRpc(args);
      throw new Error(`Unexpected rpc in admin mock: ${fn}`);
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

// The parent's account is read by its own module; here only which client and
// id the route hands it, and that its answer is what the report carries.
const mockReadAdProfile = vi.fn();
vi.mock("@/lib/ad-account.server", () => ({
  readAdProfile: (...args: unknown[]) => mockReadAdProfile(...args),
}));

// The product a sign-up started from is resolved by its own module, unit-tested
// beside it; here only what the route hands it and does with its answer.
const mockSignUpProductFor = vi.fn();
vi.mock("@/lib/sign-up-product.server", () => ({
  signUpProductFor: (...args: unknown[]) => mockSignUpProductFor(...args),
}));

// The signup intent is resolved by its own module, unit-tested beside it; here
// only what the route hands it and writes from its answer.
const mockResolveSignUpIntent = vi.fn();
vi.mock("@/lib/sign-up-intent.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sign-up-intent.server")>();
  return {
    ...actual,
    resolveSignUpIntent: (...args: unknown[]) => mockResolveSignUpIntent(...args),
  };
});

/** The advertised product a sign-up started from, as the resolver answers it. */
const SIGN_UP_PRODUCT_ID = "0f8b6c1e-3c2a-4d5e-9f60-7a8b9c0d1e2f";
const SIGN_UP_PRODUCT = advertisedProductDetails({
  id: SIGN_UP_PRODUCT_ID,
  topic: "roblox_studio",
  billing_mode: "paid",
  product_translations: [{ locale: "en", name: "Roblox Studio Club" }],
  product_prices: [{ currency: "eur", price_cents: 4900 }],
});

// The conversion is handed to the post-response hook; capture it instead.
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

/** Run the work handed to the post-response hook, as the platform would. */
async function runDeferred(): Promise<void> {
  for (const work of deferred) {
    if (typeof work === "function") await work();
    else await work;
  }
}

import { POST } from "@/app/api/auth/complete-registration/route";
import {
  REGISTRATION_ALREADY_COMPLETE,
} from "@/services/users/parent-registration.contracts";
import { REGISTRATION_CONSENT_DOCUMENTS } from "@/lib/constants/consent-documents";
import { CONSENT_COOKIE_NAME } from "@/lib/consent";
import { attributionCookie } from "../../mocks/attribution-cookie";
import { ROUTES } from "@/lib/constants/routes";

const USER_ID = "77777777-7777-4777-8777-777777777777";
const LOCATION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const EMAIL = "parent@example.test";

/** The parent's own session client, which the account is read back on. */
const PARENT_SESSION = { session: "the parent's" };
const PARENT_ACCOUNT = {
  id: USER_ID,
  email: EMAIL,
  phone: "358401234567",
  firstName: "Marja",
  lastName: "Virtanen",
  city: "Espoo",
  countryCode: "FI",
};

const validBody = {
  firstName: "Marja",
  lastName: "Virtanen",
  locale: "fi",
  marketingConsent: true,
  acceptedTerms: true,
};

/** Every case's browser holds a tag; what it may do with it is the consent's. */
const ATTRIBUTION = attributionCookie({
  source: "Lynx",
  medium: "email",
  campaign: "lynx-summer-a",
  content: "hero",
  term: "roblox club",
});

function request(
  body: unknown,
  { marketing }: { marketing?: boolean } = {},
): Request {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    cookie: ATTRIBUTION,
  };
  if (marketing !== undefined) {
    const value = encodeURIComponent(
      JSON.stringify({
        v: 2,
        at: "2026-09-03T10:15:00.000Z",
        analytics: true,
        marketing,
      }),
    );
    headers.cookie = `${CONSENT_COOKIE_NAME}=${value}; ${ATTRIBUTION}`;
  }
  return new Request("http://localhost:3000/api/auth/complete-registration", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

/** The gate admits a signed-in customer whose profile reads as given. */
function signedInCustomer(profile: Record<string, unknown> = {}) {
  mockRequireRole.mockResolvedValue({
    user: { id: USER_ID, email: EMAIL, session: { id: "s1", provenance: "own" } },
    profile: {
      id: USER_ID,
      role: "customer",
      email: EMAIL,
      // The placeholder every account Google creates holds until this route
      // writes the reader's own over it.
      locale: "en",
      registration_completed_at: null,
      ...profile,
    },
    supabase: PARENT_SESSION,
  });
}

/** The auth user, with a Google identity whose data reads as given. */
function googleIdentity(identityData: Record<string, unknown> | null) {
  mockGetUserById.mockResolvedValue({
    data: {
      user: {
        id: USER_ID,
        identities:
          identityData === null
            ? []
            : [{ provider: "google", identity_data: identityData }],
      },
    },
    error: null,
  });
}

/** The row of the first profile write — the names, extras and attribution. */
function profileRow(): Record<string, unknown> {
  const call = mockProfileUpdate.mock.calls.at(0);
  if (!call) throw new Error("no profile write");
  return call[0].row;
}

function stampCall() {
  return mockStamp.mock.calls.at(0);
}

function sentHtml(): string {
  return mockSendTransactionalEmail.mock.calls[0][0].htmlContent;
}

describe("POST /api/auth/complete-registration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writes.length = 0;
    deferred.length = 0;
    mockSignUpProductFor.mockResolvedValue(undefined);
    signedInCustomer();
    googleIdentity({ email: EMAIL, email_verified: true });
    mockProfileUpdate.mockResolvedValue({ error: null });
    mockStamp.mockResolvedValue({ data: [{ id: USER_ID }], error: null });
    mockAccountConsentRpc.mockResolvedValue({ data: 1, error: null });
    mockResolveSignUpIntent.mockResolvedValue(null);
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "msg-1" });
    mockReadAdProfile.mockResolvedValue({
      role: "customer",
      account: PARENT_ACCOUNT,
    });
  });

  // -- Posture --

  it("asks the gate for a customer and skips the PIN lock", async () => {
    await POST(request(validBody));

    expect(mockRequireRole).toHaveBeenCalledWith(
      "customer",
      expect.objectContaining({
        allowUnverified: true,
        allowRegistrationOwed: true,
      }),
    );
  });

  it("returns the gate's 401 for a caller with no session, writing nothing", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const response = await POST(request(validBody));

    expect(response.status).toBe(401);
    expect(writes).toEqual([]);
  });

  it("returns the gate's 403 for a caller of another role, writing nothing", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    );

    const response = await POST(request(validBody));

    expect(response.status).toBe(403);
    expect(writes).toEqual([]);
  });

  it("refuses an account that has already finished registering with a 409", async () => {
    signedInCustomer({ registration_completed_at: "2026-09-01T12:00:00Z" });

    const response = await POST(request(validBody, { marketing: true }));

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe(REGISTRATION_ALREADY_COMPLETE);
    expect(writes).toEqual([]);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(0);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  // -- Input --

  it("refuses a body without the terms tick, writing nothing", async () => {
    const response = await POST(
      request({ ...validBody, acceptedTerms: false }),
    );

    expect(response.status).toBe(400);
    expect(writes).toEqual([]);
  });

  it("refuses a body without a locale, writing nothing", async () => {
    // Without one, the account would keep the placeholder nobody chose.
    const { locale: _omitted, ...noLocale } = validBody;
    const response = await POST(request(noLocale));

    expect(response.status).toBe(400);
    expect(writes).toEqual([]);
  });

  it("refuses an event id that is not a UUID, writing nothing", async () => {
    const response = await POST(
      request({ ...validBody, eventId: "not-a-uuid" }, { marketing: true }),
    );

    expect(response.status).toBe(400);
    expect(writes).toEqual([]);
    expect(mockReportAdConversion).not.toHaveBeenCalled();
  });

  // The finish form pushes its own `sign_up` under the id it sent, so the lead
  // goes out under the same one and each platform counts the two as one.
  it("reports the lead under the event id the form sent", async () => {
    const eventId = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";

    await POST(request({ ...validBody, eventId }, { marketing: true }));
    await runDeferred();

    const [, conversion] = mockReportAdConversion.mock.calls[0];
    expect(conversion).toMatchObject({ event: "account_created", eventId });
  });

  it("refuses a first name that is only whitespace", async () => {
    const response = await POST(request({ ...validBody, firstName: "   " }));

    expect(response.status).toBe(400);
    expect(writes).toEqual([]);
  });

  // -- The happy path --

  it("writes the names, extras and consent-gated attribution, then stamps last", async () => {
    const response = await POST(
      request(
        { ...validBody, homeLocationId: LOCATION_ID },
        { marketing: true },
      ),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    // Registered: the intent the callback kept for the finish page expires.
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("sog_registration_intent=;");
    expect(setCookie).toContain("Max-Age=0");

    const row = profileRow();
    expect(row).toMatchObject({
      first_name: "Marja",
      last_name: "Virtanen",
      home_location_id: LOCATION_ID,
      locale: "fi",
      utm_source: "Lynx",
      utm_medium: "email",
      utm_campaign: "lynx-summer-a",
      utm_content: "hero",
      utm_term: "roblox club",
      registration_marketing_consent: true,
    });
    expect(row).not.toHaveProperty("registration_completed_at");

    const stamp = stampCall();
    expect(stamp?.[0].column).toBe("id");
    expect(stamp?.[0].value).toBe(USER_ID);
    expect(typeof stamp?.[0].row.registration_completed_at).toBe("string");
    // Only a row still owing is stamped, and the route reads back which.
    expect(stamp?.[0].isColumn).toBe("registration_completed_at");
    expect(stamp?.[0].isValue).toBeNull();
    expect(stamp?.[0].columns).toBe("id");

    // The consents are recorded before the stamp, and the stamp is the last
    // write the route makes.
    expect(writes).toEqual(["profile", "record_account_consents", "stamp"]);
    expect(mockAccountConsentRpc).toHaveBeenCalledWith({
      p_customer_id: USER_ID,
      p_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS],
    });
  });

  // -- Phone number --

  it("writes the phone as the digits the column stores", async () => {
    const response = await POST(
      request({ ...validBody, phone: "+358401234567" }),
    );

    expect(response.status).toBe(200);
    expect(profileRow()).toMatchObject({ phone: "358401234567" });
  });

  it.each([
    ["absent", undefined],
    ["empty", ""],
  ])("writes no phone when it is %s", async (_label, phone) => {
    const response = await POST(request({ ...validBody, phone }));

    expect(response.status).toBe(200);
    expect(profileRow()).not.toHaveProperty("phone");
  });

  it("refuses a phone the column cannot store, writing nothing", async () => {
    const response = await POST(request({ ...validBody, phone: "+12" }));

    expect(response.status).toBe(400);
    expect(writes).toEqual([]);
  });

  it("records a marketing refusal when the box was left unticked", async () => {
    await POST(request({ ...validBody, marketingConsent: false }));

    expect(profileRow()).toMatchObject({ registration_marketing_consent: false });
  });

  // -- The signup intent --
  //
  // A Google round trip carries no signup metadata, so the finish route writes
  // the intent as columns, from the finish page's own redirect — and, being
  // first-party, without asking the marketing cookie.

  it("writes the intent the resolver names, whatever the consent cookie says", async () => {
    mockResolveSignUpIntent.mockResolvedValue({
      kind: "municipality_club",
      id: SIGN_UP_PRODUCT_ID,
    });
    const redirect = `/fi/koulut/helsinki/${SIGN_UP_PRODUCT_ID}`;

    await POST(request({ ...validBody, redirect }, { marketing: false }));

    expect(mockResolveSignUpIntent).toHaveBeenCalledWith(redirect);
    expect(profileRow()).toMatchObject({
      signup_intent_kind: "municipality_club",
      signup_intent_id: SIGN_UP_PRODUCT_ID,
    });
  });

  it("writes neither intent column when the resolver names nothing", async () => {
    await POST(request(validBody));

    expect(profileRow()).not.toHaveProperty("signup_intent_kind");
    expect(profileRow()).not.toHaveProperty("signup_intent_id");
  });

  it("omits every attribution column without a marketing grant in the cookie", async () => {
    await POST(request(validBody, { marketing: false }));

    const row = profileRow();
    expect(row).not.toHaveProperty("utm_source");
    expect(row).not.toHaveProperty("utm_medium");
    expect(row).not.toHaveProperty("utm_campaign");
    expect(row).not.toHaveProperty("utm_content");
    expect(row).not.toHaveProperty("utm_term");
  });

  it("omits the attribution when there is no consent cookie at all", async () => {
    await POST(request(validBody));

    expect(profileRow()).not.toHaveProperty("utm_source");
  });

  // -- Google's word on the address --

  it("stamps the address verified, and mails no verification link, when Google verified it", async () => {
    googleIdentity({ email: "Parent@Example.TEST", email_verified: true });

    await POST(request(validBody));

    expect(typeof profileRow().email_verified_at).toBe("string");
    expect(sentHtml()).not.toContain("/verify-email");
  });

  it("leaves the address unverified, and mails a link, when Google did not verify it", async () => {
    googleIdentity({ email: EMAIL, email_verified: false });

    await POST(request(validBody));

    expect(profileRow()).not.toHaveProperty("email_verified_at");
    expect(sentHtml()).toContain(`${ROUTES.verifyEmail}?token=`);
  });

  it("leaves the address unverified when Google's address is a different one", async () => {
    googleIdentity({ email: "someone.else@example.test", email_verified: true });

    await POST(request(validBody));

    expect(profileRow()).not.toHaveProperty("email_verified_at");
    expect(sentHtml()).toContain(`${ROUTES.verifyEmail}?token=`);
  });

  it("leaves the address unverified when the account has no Google identity", async () => {
    googleIdentity(null);

    await POST(request(validBody));

    expect(profileRow()).not.toHaveProperty("email_verified_at");
  });

  // -- Failures --

  it("answers 500 and does not stamp when the terms record fails", async () => {
    mockAccountConsentRpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "boom" },
    });

    const response = await POST(request(validBody));

    expect(response.status).toBe(500);
    expect(stampCall()).toBeUndefined();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(0);
  });

  it("answers 500 and does not stamp when the profile write fails", async () => {
    mockProfileUpdate.mockResolvedValueOnce({
      error: { code: "23503", message: "fk" },
    });

    const response = await POST(request(validBody));

    expect(response.status).toBe(500);
    expect(writes).toEqual(["profile"]);
  });

  it("still completes when the welcome mail fails", async () => {
    mockSendTransactionalEmail.mockRejectedValue(new Error("Brevo down"));

    const response = await POST(request(validBody));

    expect(response.status).toBe(200);
    expect(stampCall()).toBeDefined();
  });

  it("answers 500 when the stamp fails, sending nothing", async () => {
    mockStamp.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "boom" },
    });

    const response = await POST(request(validBody, { marketing: true }));

    expect(response.status).toBe(500);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(0);
  });

  it("answers the guard's 409 when a concurrent submission stamped first", async () => {
    // Both requests passed the guard while the column was NULL; this one's
    // conditional stamp found it set and changed no row.
    mockStamp.mockResolvedValue({ data: [], error: null });

    const response = await POST(request(validBody, { marketing: true }));

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe(REGISTRATION_ALREADY_COMPLETE);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(0);
    expect(mockReportAdConversion).not.toHaveBeenCalled();
  });

  // -- Mail and conversion --

  it("mails the welcome to the profile's address, in the body's locale", async () => {
    await POST(request(validBody));

    expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
    const [sent] = mockSendTransactionalEmail.mock.calls[0];
    expect(sent.toEmail).toBe(EMAIL);
    expect(sent.htmlContent).toContain('lang="fi"');
  });

  it("queues the account-creation conversion after the response", async () => {
    await POST(request(validBody, { marketing: true }));

    expect(deferred).toHaveLength(1);
    expect(mockReportAdConversion).not.toHaveBeenCalled();
    await runDeferred();
    expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
    const [, conversion, account] = mockReportAdConversion.mock.calls[0];
    expect(conversion).toEqual({
      event: "account_created",
      product: undefined,
      sourcePath: ROUTES.register,
    });
    // The signed-in account, read back whole on its own session once the
    // writes have landed.
    expect(mockReadAdProfile).toHaveBeenCalledWith(PARENT_SESSION, USER_ID);
    expect(account).toEqual(PARENT_ACCOUNT);
  });

  // The finish page sends the product page the Google sign-up set out from,
  // and the conversion names that product exactly as the password path does.
  it("names the product page the sign-up started from", async () => {
    mockSignUpProductFor.mockResolvedValue(SIGN_UP_PRODUCT);
    const redirect = `/en/shop/${SIGN_UP_PRODUCT_ID}`;

    await POST(request({ ...validBody, redirect }, { marketing: true }));
    await runDeferred();

    expect(mockSignUpProductFor).toHaveBeenCalledWith(redirect);
    const [, conversion] = mockReportAdConversion.mock.calls[0];
    expect(conversion).toEqual({
      event: "account_created",
      product: SIGN_UP_PRODUCT,
      sourcePath: ROUTES.register,
    });
  });
});
