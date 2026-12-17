import { describe, it, expect, vi, beforeEach } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { advertisedProductDetails } from "@/lib/marketing-events";

// Parent self-registration: the second-highest-value public route on the
// surface, and the twin of the educator one. It creates an account with no
// session in play, from a body a stranger controls, and then sends mail to the
// address in that body. So what this file covers is the shape of that power —
// the account it creates is never privileged, `create_parent` is handed every
// field the account is made of, a failed creation leaves no sign-in behind, the
// welcome mail is bound to the address Supabase actually stored, and a send
// that fails costs the registration nothing. It also covers the write-once
// answers only this route's service-role client can make: the registration's
// marketing answer and the signup intent the parent set out from.

// The verification token is an HMAC over PIN_COOKIE_SECRET, read lazily at mint
// time — set before the route is imported.
process.env.PIN_COOKIE_SECRET = "route-test-parent-register-secret";
// The mail's links come from getOrigin(), which falls back to
// NEXT_PUBLIC_SITE_URL when the request carries no trusted Host (these mock
// requests don't). A fake value keeps the suite hermetic and exercises the
// production-representative path.
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockCreateUser = vi.fn();
const mockDeleteUser = vi.fn();
const mockCreateParent = vi.fn();
const mockLeftoverDelete = vi.fn();
// Who holds the address, profile or not, asked after a failed create or
// address change that freed nothing: NULL, nobody, unless a test says so.
const mockHolderLookup = vi.fn(
  async (_args: unknown): Promise<{ data: string | null; error: null }> => ({
    data: null,
    error: null,
  }),
);

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        createUser: (...args: unknown[]) => mockCreateUser(...args),
        deleteUser: (...args: unknown[]) => mockDeleteUser(...args),
      },
    },
    // No table at all: the account is made whole by one function, so a
    // `from(...)` write here would be a second, non-atomic half of it.
    from: (table: string) => {
      throw new Error(`Unexpected table in admin mock: ${table}`);
    },
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "create_parent") return mockCreateParent(args);
      // Deletes a profile-less row holding the address, in one locked step;
      // asked after any failed create.
      if (fn === "delete_leftover_auth_user") return mockLeftoverDelete(args);
      // Who holds the address, asked when the delete freed nothing.
      if (fn === "auth_user_for_email") return mockHolderLookup(args);
      throw new Error(`Unexpected rpc in admin mock: ${fn}`);
    },
  }),
}));

const mockSendTransactionalEmail = vi.fn();
vi.mock("@/lib/brevo", () => ({
  sendTransactionalEmail: (...args: unknown[]) =>
    mockSendTransactionalEmail(...args),
}));

// The account-creation conversion, mocked at its own module boundary. What this
// suite is about is WHETHER the route reports and with what — the decision to
// send, the consent gate and the request's own headers are the reporter's
// subject, and it has a suite of its own.
const mockReportAdConversion = vi.fn();
vi.mock("@/lib/ad-conversions.server", () => ({
  reportAdConversion: (...args: unknown[]) => mockReportAdConversion(...args),
}));

// The new account is read back by its own module; here only which client and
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
// only what the route hands it and does with its answer. The column shaping is
// the real one.
const mockResolveSignUpIntent = vi.fn();
vi.mock("@/lib/sign-up-intent.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sign-up-intent.server")>();
  return {
    ...actual,
    resolveSignUpIntent: (...args: unknown[]) => mockResolveSignUpIntent(...args),
  };
});

const LANDING_PAGE_ID = "3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a";

/** The advertised product a sign-up started from, as the resolver answers it. */
const SIGN_UP_PRODUCT_ID = "0f8b6c1e-3c2a-4d5e-9f60-7a8b9c0d1e2f";
const SIGN_UP_PRODUCT = advertisedProductDetails({
  id: SIGN_UP_PRODUCT_ID,
  topic: "roblox_studio",
  billing_mode: "paid",
  product_translations: [{ locale: "en", name: "Roblox Studio Club" }],
  product_prices: [{ currency: "eur", price_cents: 4900 }],
});

// The report is handed to the platform's post-response hook, so the parent's
// registration never waits on an ad platform. Capture the deferred work instead of letting
// the hook run it — outside a request scope there is nothing to keep alive.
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

import { POST } from "@/app/api/auth/register/route";
import { REGISTER_WEAK_PASSWORD } from "@/services/users/parent-registration.contracts";
import { REGISTRATION_CONSENT_DOCUMENTS } from "@/lib/constants/consent-documents";
import { verifyEmailVerificationToken } from "@/lib/email-verification";
import { CONSENT_COOKIE_NAME } from "@/lib/consent";
import { attributionCookie } from "../../mocks/attribution-cookie";
import { asObject } from "../../helpers/json";
import { expectLogged } from "../../helpers/console";

const NEW_USER_ID = "88888888-8888-4888-8888-888888888888";
const LOCATION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

/** The new account as the read-back answers it. */
const NEW_ACCOUNT = {
  id: NEW_USER_ID,
  email: "parent@example.test",
  phone: "358401234567",
  firstName: "Marja",
  lastName: "Virtanen",
  city: "Espoo",
  countryCode: "FI",
};

const validBody = {
  email: "parent@example.test",
  password: "a-long-enough-password",
  firstName: "Marja",
  lastName: "Virtanen",
  locale: "en",
  // Required by the contract, so it belongs in the body every other case
  // starts from: a registration without it is refused before anything is
  // created, which is what the acknowledgement cases below assert on their own.
  acceptedTerms: true,
};

function registerRequest(body: unknown, rawBody?: string): Request {
  return new Request("http://localhost:3000/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody ?? JSON.stringify(body),
  });
}

/**
 * A registration arriving with a given `sog_consent` cookie already set.
 *
 * `version` is the version stamp the cookie was written under, and it defaults
 * to the current one. It is a literal rather than the exported constant on
 * purpose: these cases are about the bytes a browser actually carries, so a
 * future bump to the question has to be written here by hand and thought about,
 * not followed silently.
 */
function registerRequestWithConsent(
  consent: {
    analytics: boolean;
    marketing: boolean;
  },
  body: unknown = validBody,
  version = 2,
  attribution = "",
): Request {
  const value = encodeURIComponent(
    JSON.stringify({
      v: version,
      at: "2026-09-03T10:15:00.000Z",
      analytics: consent.analytics,
      marketing: consent.marketing,
    }),
  );
  return new Request("http://localhost:3000/api/auth/register", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `locale=en; ${CONSENT_COOKIE_NAME}=${value}; ${attribution}`,
    },
    body: JSON.stringify(body),
  });
}

/** A registration whose browser carries the given cookies and no consent one. */
function registerRequestCarrying(cookie: string, body: unknown = validBody): Request {
  return new Request("http://localhost:3000/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

/** The metadata handed to the Auth Admin API. */
function signupMetadata(): Record<string, unknown> {
  return asObject(asObject(mockCreateUser.mock.calls[0][0]).user_metadata);
}

/** The arguments the account was created with. */
function createArgs(): Record<string, unknown> {
  expect(mockCreateParent).toHaveBeenCalledTimes(1);
  return asObject(mockCreateParent.mock.calls[0][0]);
}

const UTM_ARGS = [
  "p_utm_source",
  "p_utm_medium",
  "p_utm_campaign",
  "p_utm_content",
  "p_utm_term",
] as const;

/** Whether no attribution argument reached the account creation. */
function expectNoUtmArgs(): void {
  const args = createArgs();
  for (const key of UTM_ARGS) {
    expect(args[key], key).toBeUndefined();
  }
}

/** The single link the welcome mail carries a signed token on. */
function sentVerificationUrl(): string {
  const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
  const match = /https:\/\/[^"']*\/verify-email\?token=[^"'&]*/.exec(htmlContent);
  expect(match, "no verification link in the sent mail").not.toBeNull();
  return match![0];
}

describe("POST /api/auth/register", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deferred.length = 0;
    mockSignUpProductFor.mockResolvedValue(undefined);
    mockReadAdProfile.mockResolvedValue({
      role: "customer",
      account: NEW_ACCOUNT,
    });
    mockCreateUser.mockResolvedValue({
      data: { user: { id: NEW_USER_ID, email: "parent@example.test" } },
      error: null,
    });
    mockDeleteUser.mockResolvedValue({ data: { user: null }, error: null });
    mockCreateParent.mockResolvedValue({ data: null, error: null });
    mockLeftoverDelete.mockResolvedValue({ data: null, error: null });
    mockResolveSignUpIntent.mockResolvedValue(null);
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "msg-1" });
  });

  // -- Public posture --

  it("registers with no session and never consults the role gate", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(mockRequireRole).not.toHaveBeenCalled();
  });

  // -- Input --

  it("returns 400 for malformed JSON", async () => {
    const response = await POST(registerRequest(null, "{not-json"));

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for a body that fails the contract schema", async () => {
    const response = await POST(
      registerRequest({ ...validBody, email: "not-an-email" }),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("email");
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for an address in our own synthetic gamer domain", async () => {
    // `@gamer.sogverse.internal` is the namespace a child's username-mode
    // account lives in, and GoTrue's uniqueness on the address is what makes a
    // username unique. A stranger registering there would squat the handle a
    // family later picks for their child — so a PUBLIC registration refuses the
    // domain outright, before anything is created.
    const response = await POST(
      registerRequest({ ...validBody, email: "aino@gamer.sogverse.internal" }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for a password below the contract minimum", async () => {
    const response = await POST(
      registerRequest({ ...validBody, password: "short" }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for a first name that is only whitespace", async () => {
    const response = await POST(registerRequest({ ...validBody, firstName: "   " }));

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for a home location that is not a uuid", async () => {
    const response = await POST(
      registerRequest({ ...validBody, homeLocationId: "not-a-uuid" }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  // -- Happy path --

  it("creates the auth user and returns only the new id", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: NEW_USER_ID });
    expect(mockCreateUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "parent@example.test",
        password: "a-long-enough-password",
        email_confirm: true,
      }),
    );
  });

  // -- The account-creation conversion --
  //
  // Reported to Meta from here, after the response, rather than by a script on
  // the next page the browser loads: this handler is the only place that knows
  // an account was created, exactly once. The marker cookie this replaced had to
  // survive a redirect and a page load to be read at all.
  //
  // The route reports unconditionally and the reporter decides whether to send,
  // from the consent cookie the request actually carried — so what is pinned
  // here is the handoff and the event, and the gate is pinned where it lives.

  it("reports the account creation, after the response and never in it", async () => {
    const response = await POST(
      registerRequestWithConsent({ analytics: true, marketing: true }),
    );

    expect(response.status).toBe(200);
    // Handed to the post-response hook, not awaited inside the answer.
    expect(deferred).toHaveLength(1);
    expect(mockReportAdConversion).not.toHaveBeenCalled();
    expect(mockSignUpProductFor).not.toHaveBeenCalled();
    await runDeferred();
    expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
    const [request, conversion, account] =
      mockReportAdConversion.mock.calls[0];
    expect(request).toBeInstanceOf(Request);
    // The account this request just created, read back whole with the
    // service role — no session exists yet to read it with.
    expect(mockReadAdProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({ admin: expect.anything() }),
      }),
      NEW_USER_ID,
    );
    expect(account).toEqual(NEW_ACCOUNT);
    // A bare account is a lead — someone reachable who has committed to
    // nothing — and the page it happened on is the registration form, stated
    // rather than taken from this route's own URL.
    expect(conversion).toEqual({
      event: "account_created",
      product: undefined,
      sourcePath: "/register",
    });
    // The body is unchanged by any of this.
    expect(await response.json()).toEqual({ userId: NEW_USER_ID });
  });

  // A sign-up that started from a product page names that product, so a
  // dataset filtering on its topic sees the lead. The route hands the body's
  // redirect to the resolver untouched — the resolver is what distrusts it —
  // and reports whatever product it answers; the reporter drops the price.
  it("names the product page the sign-up started from", async () => {
    mockSignUpProductFor.mockResolvedValue(SIGN_UP_PRODUCT);
    const redirect = `/fi/kauppa/${SIGN_UP_PRODUCT_ID}`;

    const response = await POST(
      registerRequestWithConsent(
        { analytics: true, marketing: true },
        { ...validBody, redirect },
      ),
    );
    await runDeferred();

    expect(response.status).toBe(200);
    expect(mockSignUpProductFor).toHaveBeenCalledWith(redirect);
    const [, conversion] = mockReportAdConversion.mock.calls[0];
    expect(conversion).toEqual({
      event: "account_created",
      product: SIGN_UP_PRODUCT,
      sourcePath: "/register",
    });
  });

  // The form pushes its own `sign_up` under the id it sent, so the lead must go
  // out under the same one for each platform to count the two as one.
  it("reports the lead under the event id the form sent", async () => {
    const eventId = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";

    await POST(
      registerRequestWithConsent(
        { analytics: true, marketing: true },
        { ...validBody, eventId },
      ),
    );
    await runDeferred();

    const [, conversion] = mockReportAdConversion.mock.calls[0];
    expect(conversion).toMatchObject({ event: "account_created", eventId });
  });

  // Our own form mints a UUID, so anything else is a malformed request, and the
  // id is never passed on to a platform in a shape nobody minted.
  it("refuses an event id that is not a UUID, and creates nothing", async () => {
    const response = await POST(
      registerRequestWithConsent(
        { analytics: true, marketing: true },
        { ...validBody, eventId: "not-a-uuid" },
      ),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(mockReportAdConversion).not.toHaveBeenCalled();
  });

  // The redirect is a hint for a report, never a reason to refuse an account:
  // whatever a client puts there, the registration goes through.
  it("registers whatever the redirect says", async () => {
    const response = await POST(
      registerRequestWithConsent(
        { analytics: true, marketing: true },
        { ...validBody, redirect: "https://evil.example/shop/x" },
      ),
    );
    await runDeferred();

    expect(response.status).toBe(200);
    expect(mockSignUpProductFor).toHaveBeenCalledWith(
      "https://evil.example/shop/x",
    );
  });

  // Nothing on this response tells a page script that a registration
  // happened, because nothing in a page needs to be told.
  it("sets no conversion cookie on the response", async () => {
    const response = await POST(
      registerRequestWithConsent({ analytics: true, marketing: true }),
    );

    expect(response.headers.get("set-cookie") ?? "").not.toContain(
      "sog_conversion",
    );
  });

  it("reports nothing when the account could not be created", async () => {
    mockCreateUser.mockResolvedValue({
      data: { user: null },
      error: { code: "email_exists", message: "already registered" },
    });

    const response = await POST(
      registerRequestWithConsent({ analytics: true, marketing: true }),
    );

    expect(response.status).toBe(409);
    expectLogged("error", /createUser failed \{\s*code: 'email_exists'/);
    expect(mockReportAdConversion).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(0);
  });

  // The auth user is only the sign-in: nothing reads its metadata to build the
  // account, so it carries the dashboard label and nothing a caller could
  // hope to have honoured.
  it("sends only the dashboard label as signup metadata", async () => {
    await POST(registerRequest(validBody));

    expect(signupMetadata()).toEqual({ display_name: "Marja Virtanen" });
  });

  it("creates the account whole with the form's fields", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(createArgs()).toEqual({
      p_user_id: NEW_USER_ID,
      p_first_name: "Marja",
      p_last_name: "Virtanen",
      p_locale: "en",
      p_phone: "",
      p_home_location_id: undefined,
      p_marketing_consent: false,
      p_signup_intent_kind: undefined,
      p_signup_intent_id: undefined,
      p_consent_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS],
    });
  });

  // The account exists only once `create_parent` has run, so the mail and the
  // conversion follow it.
  it("creates the account before mailing or reporting it", async () => {
    await POST(registerRequest(validBody));

    expect(mockCreateParent.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockCreateUser.mock.invocationCallOrder[0],
    );
    expect(mockSendTransactionalEmail.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockCreateParent.mock.invocationCallOrder[0],
    );
  });

  it("trims the names before they reach the account", async () => {
    await POST(
      registerRequest({ ...validBody, firstName: "  Marja  ", lastName: " Virtanen " }),
    );

    expect(createArgs()).toMatchObject({
      p_first_name: "Marja",
      p_last_name: "Virtanen",
    });
  });

  // `create_parent` writes the customer role itself, and takes no role
  // argument — so nothing the body says can reach a grant.
  it("never lets the body name its own privileges", async () => {
    await POST(
      registerRequest({ ...validBody, role: "admin", isVerified: true }),
    );

    expect(JSON.stringify(createArgs())).not.toContain("admin");
    expect(JSON.stringify(signupMetadata())).not.toContain("admin");
  });

  it("creates the account in the registration locale", async () => {
    const response = await POST(registerRequest({ ...validBody, locale: "fi" }));

    expect(response.status).toBe(200);
    expect(createArgs().p_locale).toBe("fi");
  });

  // -- Home location --

  it("passes the optional home location to the account creation", async () => {
    const response = await POST(
      registerRequest({ ...validBody, homeLocationId: LOCATION_ID }),
    );

    expect(response.status).toBe(200);
    expect(createArgs().p_home_location_id).toBe(LOCATION_ID);
  });

  // -- Phone number --

  it("passes the phone as the digits the column stores", async () => {
    const response = await POST(
      registerRequest({ ...validBody, phone: "+358401234567" }),
    );

    expect(response.status).toBe(200);
    expect(createArgs().p_phone).toBe("358401234567");
  });

  it.each([
    ["absent", undefined],
    ["empty", ""],
  ])("passes no phone when it is %s", async (_label, phone) => {
    const response = await POST(registerRequest({ ...validBody, phone }));

    expect(response.status).toBe(200);
    // The empty string is the function's "no phone", stored as NULL.
    expect(createArgs().p_phone).toBe("");
  });

  // Refused before `createUser`, so a number the profiles CHECK would reject
  // never leaves an account behind without it.
  it("returns 400 for a phone the column cannot store, and creates nothing", async () => {
    const response = await POST(
      registerRequest({ ...validBody, phone: "+12" }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(mockCreateParent).not.toHaveBeenCalled();
  });

  // -- UTM attribution --
  //
  // Counsel — SOG's and Lynx's both — reads the UTM parameters on a landing
  // link as tracking, and Lynx's places it under the MARKETING purpose rather
  // than analytics. So the five `profiles.utm_*` columns are filled only for a
  // visitor whose own consent cookie granted marketing, and the decision is
  // made HERE, on the server, from the `Cookie` header this request carried —
  // never from anything the body claims. What follows are the four answers a
  // banner can be in and what each one persists.

  const GRANTED = { analytics: true, marketing: true };
  const ATTRIBUTION = attributionCookie({
    source: "Lynx",
    medium: "email",
    campaign: "lynx-summer-a",
    content: "hero",
    term: "roblox club",
  });

  it("passes valid utm values to the account creation when marketing consent was granted", async () => {
    await POST(registerRequestWithConsent(GRANTED, validBody, 2, ATTRIBUTION));

    expect(createArgs()).toMatchObject({
      p_utm_source: "Lynx",
      p_utm_medium: "email",
      p_utm_campaign: "lynx-summer-a",
      p_utm_content: "hero",
      p_utm_term: "roblox club",
    });
    // The sign-in carries none of it.
    expect(signupMetadata()).not.toHaveProperty("utm_campaign");
  });

  it("drops every utm argument when the attribution cookie arrives with no consent cookie", async () => {
    // No cookie is not an answer, and an unanswered banner is not consent — so
    // the account is created and all five columns stay NULL, whatever else the
    // browser still holds.
    const response = await POST(registerRequestCarrying(ATTRIBUTION));

    expect(response.status).toBe(200);
    expectNoUtmArgs();
  });

  it("drops every utm argument on analytics-only, which is the case the ruling turns on", async () => {
    // The one answer that would look like consent if the purpose had been read
    // as analytics. It was not: a parent who agreed to measurement and refused
    // advertising produces no attribution tag.
    const response = await POST(
      registerRequestWithConsent(
        { analytics: true, marketing: false },
        validBody,
        1,
        ATTRIBUTION,
      ),
    );

    expect(response.status).toBe(200);
    expectNoUtmArgs();
  });

  it("drops every utm argument when the parent rejected the banner outright", async () => {
    await POST(
      registerRequestWithConsent(
        { analytics: false, marketing: false },
        validBody,
        1,
        ATTRIBUTION,
      ),
    );

    expectNoUtmArgs();
  });

  it("drops every utm argument when the stored answer is from a superseded version of the question", async () => {
    // The one refusal the gate cannot express on its own: the version stamp
    // never reaches the gate, because the parser collapses a cookie written
    // under an earlier version of the banner into the same `null` that "no
    // cookie at all" produces. So it can only be exercised here, from the
    // route, with the bytes a returning visitor's browser would actually carry
    // — a grant on every purpose, stamped with a version we no longer honour.
    const response = await POST(
      registerRequestWithConsent({ analytics: true, marketing: true }, validBody, 0, ATTRIBUTION),
    );

    expect(response.status).toBe(200);
    expectNoUtmArgs();
  });

  it("ignores the body's own marketing checkbox, which answers a different question", async () => {
    // `marketingConsent` is the mailing-list tick on the form. It is not the
    // banner's answer, it arrives in a body a stranger controls, and it must
    // not be able to buy an attribution the cookie refused.
    await POST(
      registerRequestCarrying(ATTRIBUTION, { ...validBody, marketingConsent: true }),
    );

    expectNoUtmArgs();
  });

  it("registers successfully with the part emptied when a value is malformed", async () => {
    // A 400 here would let whoever authored the marketing link break somebody
    // else's registration. The parts are independent, so the well-formed
    // campaign beside the refused source still lands, and the tag stays whole:
    // the refused part reaches the function as '', never as the junk its CHECK
    // would refuse with the whole account.
    const response = await POST(
      registerRequestWithConsent(
        GRANTED,
        validBody,
        2,
        attributionCookie({ source: "=SUM(A1)", campaign: "lynx-summer-a" }),
      ),
    );

    expect(response.status).toBe(200);
    expect(createArgs()).toMatchObject({
      p_utm_source: "",
      p_utm_campaign: "lynx-summer-a",
    });
  });

  // A tab open across the deploy still posts the tag it held in memory. It must
  // be neither refused nor believed.
  it("ignores a utm field in the body", async () => {
    const response = await POST(
      registerRequestWithConsent(GRANTED, {
        ...validBody,
        utm: { campaign: "from-an-old-bundle" },
      }),
    );

    expect(response.status).toBe(200);
    expect(createArgs().p_utm_campaign).toBe("");
  });

  // Marketing cookies accepted is a captured tag, even of nothing: five empty
  // parts, which create_parent stores as five '' rather than five NULLs.
  it("passes a tag of five empty parts when the parent arrived without any", async () => {
    await POST(registerRequestWithConsent(GRANTED));

    expect(createArgs()).toMatchObject({
      p_utm_source: "",
      p_utm_medium: "",
      p_utm_campaign: "",
      p_utm_content: "",
      p_utm_term: "",
    });
  });

  // -- The registration's marketing answer --
  //
  // School of Gaming's own mailing-list consent lives in Klaviyo; what Sogverse
  // keeps is the write-once record of what this form was told, on the profile,
  // written at the account's creation.

  it("records a ticked opt-in on the new account", async () => {
    const response = await POST(
      registerRequest({ ...validBody, marketingConsent: true }),
    );

    expect(response.status).toBe(200);
    expect(createArgs().p_marketing_consent).toBe(true);
  });

  // NULL would mean "never asked"; this form asked, so a parent who left the
  // box alone gets a recorded `false`.
  it("records a decline when the body carries no answer at all", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(createArgs().p_marketing_consent).toBe(false);
  });

  // -- The signup intent --
  //
  // Which of our pages the parent set out to reach, as the resolver decides it
  // from the row — handed to `create_parent`, so the column is written once at
  // creation.

  it("hands the redirect to the resolver and its answer to the account creation", async () => {
    mockResolveSignUpIntent.mockResolvedValue({
      kind: "landing_page",
      id: LANDING_PAGE_ID,
    });
    const redirect = "/fi/tutustu/minecraft-kerho";

    const response = await POST(registerRequest({ ...validBody, redirect }));

    expect(response.status).toBe(200);
    expect(mockResolveSignUpIntent).toHaveBeenCalledWith(redirect);
    expect(createArgs()).toMatchObject({
      p_signup_intent_kind: "landing_page",
      p_signup_intent_id: LANDING_PAGE_ID,
    });
  });

  // First-party, so unlike the utm_* arguments it is not gated on the
  // marketing cookie: a visitor who refused marketing still has an intent
  // recorded.
  it("records the intent whatever the consent cookie says", async () => {
    mockResolveSignUpIntent.mockResolvedValue({
      kind: "product",
      id: SIGN_UP_PRODUCT_ID,
    });

    await POST(
      registerRequestWithConsent(
        { analytics: false, marketing: false },
        { ...validBody, redirect: `/en/shop/${SIGN_UP_PRODUCT_ID}` },
      ),
    );

    expect(createArgs()).toMatchObject({
      p_signup_intent_kind: "product",
      p_signup_intent_id: SIGN_UP_PRODUCT_ID,
    });
  });

  it("passes neither intent argument when the resolver names nothing", async () => {
    await POST(registerRequest({ ...validBody, redirect: "/en/somewhere" }));

    expect(createArgs().p_signup_intent_kind).toBeUndefined();
    expect(createArgs().p_signup_intent_id).toBeUndefined();
  });

  // -- The acknowledgement the account is opened under --
  //
  // The terms bind only if they were accepted before the contract was
  // concluded, and the guardian declaration is the effort Article 8 asks of us
  // before an adult starts creating child accounts. So unlike the marketing
  // answer above, this one is a precondition of the account rather than a
  // preference recorded alongside it — refused at the schema, and then written
  // in the same transaction as the account, against the version of each
  // document that was current.

  it("returns 400 when the acknowledgement is missing", async () => {
    const { acceptedTerms: _omitted, ...withoutTerms } = validBody;
    const response = await POST(registerRequest(withoutTerms));

    expect(response.status).toBe(400);
    // Nothing is created, so there is no account we cannot say was opened on
    // any terms — which is the whole reason this is a schema refusal and not a
    // best-effort write after the fact.
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(mockCreateParent).not.toHaveBeenCalled();
  });

  it("returns 400 when the acknowledgement is explicitly false", async () => {
    // `false` is not a lesser answer to be recorded. It is the absence of the
    // agreement, and it is refused by exactly the rule that refuses an omitted
    // field — the opposite of how the marketing box's silence is read.
    const response = await POST(
      registerRequest({ ...validBody, acceptedTerms: false }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(mockCreateParent).not.toHaveBeenCalled();
  });

  it("records both documents with the account, by slug alone", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    // The route names the set, and nothing else: the VERSION of each document
    // is resolved inside the function, so nothing a caller sends can claim an
    // acceptance of a text that was never on screen.
    expect(createArgs().p_consent_document_slugs).toEqual([
      ...REGISTRATION_CONSENT_DOCUMENTS,
    ]);
  });

  it("returns 400 for a marketing answer that is not a boolean", async () => {
    const response = await POST(
      registerRequest({ ...validBody, marketingConsent: "yes" }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  // -- The welcome mail --

  it("mails a link whose token verifies against the address Supabase stored", async () => {
    await POST(registerRequest(validBody));

    const url = new URL(sentVerificationUrl());
    const token = url.searchParams.get("token") ?? "";
    await expect(
      verifyEmailVerificationToken(token, "parent@example.test"),
    ).resolves.toBe(NEW_USER_ID);
  });

  // GoTrue normalises the address on the way in, so a token minted against the
  // string the parent typed would never verify against the profile row.
  it("binds the token to the stored address, not the one that was typed", async () => {
    mockCreateUser.mockResolvedValue({
      data: { user: { id: NEW_USER_ID, email: "parent@example.test" } },
      error: null,
    });

    await POST(registerRequest({ ...validBody, email: "Parent@Example.Test" }));

    const token =
      new URL(sentVerificationUrl()).searchParams.get("token") ?? "";
    await expect(
      verifyEmailVerificationToken(token, "parent@example.test"),
    ).resolves.toBe(NEW_USER_ID);
    expect(mockSendTransactionalEmail.mock.calls[0][0].toEmail).toBe(
      "parent@example.test",
    );
  });

  it("sends under the shared sender identity, replying to the support inbox", async () => {
    await POST(registerRequest(validBody));

    expect(mockSendTransactionalEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "parent@example.test",
        fromEmail: "sogverse@sog.gg",
        fromName: "School of Gaming",
        replyToEmail: "help@sog.gg",
        subject: "Welcome to School of Gaming",
      }),
    );
  });

  it("carries the parent's own way onward — shop, My SOG and settings", async () => {
    await POST(registerRequest(validBody));

    const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
    expect(htmlContent).toContain(`${SITE_ORIGIN}/shop`);
    expect(htmlContent).toContain(`${SITE_ORIGIN}/parent`);
    expect(htmlContent).toContain(`${SITE_ORIGIN}/settings`);
  });

  it("renders the mail in the locale the form was being read in", async () => {
    await POST(
      registerRequest({ ...validBody, locale: "fi" }),
    );

    const { subject } = mockSendTransactionalEmail.mock.calls[0][0];
    expect(subject).not.toBe("Welcome to School of Gaming");
  });

  it("returns 400 for a body naming no locale, before an account exists", async () => {
    const { locale: _omitted, ...noLocale } = validBody;
    const response = await POST(registerRequest(noLocale));

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  // Regression guard: the emailed link carries a signed token, so an origin
  // taken from the attacker-controllable Host would turn it into a phishing URL
  // the recipient has every reason to trust.
  it("builds the links off the trusted origin, ignoring a spoofed Host", async () => {
    await POST(
      new Request("https://evil.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", host: "evil.com" },
        body: JSON.stringify(validBody),
      }),
    );

    const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
    expect(htmlContent).toContain(`${SITE_ORIGIN}/verify-email?token=`);
    expect(htmlContent).not.toContain("evil.com");
  });

  // The account is the primary outcome; a Brevo error must not undo it, and a
  // fresh verification link is one button away in settings.
  it("succeeds when the send throws, and keeps the account", async () => {
    mockSendTransactionalEmail.mockRejectedValue(new Error("Brevo 502"));

    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expectLogged("error", "[auth/register] welcome email failed Error: Brevo 502");
    expect(await response.json()).toEqual({ userId: NEW_USER_ID });
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  // -- Failure --

  it("answers 409 for an address that already has an account", async () => {
    mockCreateUser.mockResolvedValue({
      data: null,
      error: {
        code: "email_exists",
        message: "A user with this email address has already been registered",
      },
    });

    const response = await POST(registerRequest(validBody));

    // The status is what the form keys on to offer the sign-in link, so it is
    // part of the contract rather than an incidental choice.
    expect(response.status).toBe(409);
    expectLogged("error", /createUser failed \{\s*code: 'email_exists'/);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  // An address held by an account refuses; one held only by a profile-less
  // leftover — a sign-in that never became an account — does not.
  it("asks whether the taken address is a leftover, and answers 409 when it is an account", async () => {
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { code: "email_exists", message: "already registered" },
    });

    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(409);
    expectLogged("error", /createUser failed \{\s*code: 'email_exists'/);
    expect(mockLeftoverDelete).toHaveBeenCalledWith({
      p_email: "parent@example.test",
    });
    expect(mockDeleteUser).not.toHaveBeenCalled();
    expect(mockCreateParent).not.toHaveBeenCalled();
  });

  it("replaces a leftover sign-in holding the address with a fresh one, never adopting it", async () => {
    const LEFTOVER_ID = "99999999-9999-4999-8999-999999999999";
    mockCreateUser
      .mockResolvedValueOnce({
        data: null,
        error: { code: "email_exists", message: "already registered" },
      })
      .mockResolvedValueOnce({
        data: { user: { id: NEW_USER_ID, email: "parent@example.test" } },
        error: null,
      });
    mockLeftoverDelete.mockResolvedValue({ data: LEFTOVER_ID, error: null });

    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expectLogged("warn", "[auth-email] deleted leftover auth user 99999999-9999-4999-8999-999999999999");
    expect(await response.json()).toEqual({ userId: NEW_USER_ID });
    expect(mockDeleteUser).not.toHaveBeenCalled();
    expect(mockCreateUser).toHaveBeenCalledTimes(2);
    // The account is created on the fresh row, not the leftover.
    expect(createArgs().p_user_id).toBe(NEW_USER_ID);
  });

  // The auth user exists by the time the account creation can fail, so it is
  // deleted again: a failed registration leaves no sign-in without an account.
  it("deletes the new sign-in and answers 500 when the account cannot be created", async () => {
    mockCreateParent.mockResolvedValue({
      data: null,
      error: { code: "23514", message: "profiles_phone_check" },
    });

    const response = await POST(registerRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(500);
    expectLogged("error", "[auth/register] create_parent failed { code: '23514', message: 'profiles_phone_check' }");
    expect(data.error).not.toContain("profiles_phone_check");
    expect(mockDeleteUser).toHaveBeenCalledWith(NEW_USER_ID);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(0);
  });

  it("recognises the duplicate from the message when no code is sent", async () => {
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { message: "User already registered" },
    });

    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(409);
    expectLogged("error", "[auth/register] createUser failed { message: 'User already registered' }");
  });

  // A rejected password is a 400 like any other refusal, but it carries a code,
  // because the generic answer points the wrong way: it ends "if you already
  // have an account, sign in instead", and no account exists — the fix is one
  // field away. The form branches on the code to say so in the parent's
  // language.
  it("answers 400 with a distinguishable code when the password is refused", async () => {
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { code: "weak_password", message: "Password is known to be leaked" },
    });

    const response = await POST(registerRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(400);
    expectLogged("error", "[auth/register] createUser failed { code: 'weak_password'");
    expect(data.code).toBe(REGISTER_WEAK_PASSWORD);
    // Still not the provider's own sentence: it is raw English and sometimes
    // names the check that fired.
    expect(data.error).not.toContain("leaked");
    // And it must not send the parent looking for a sign-in they never made.
    expect(data.error).not.toMatch(/sign in/i);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("answers 400 without echoing the auth provider's message on any other refusal", async () => {
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { code: "unexpected_failure", message: "database is on fire" },
    });

    const response = await POST(registerRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(400);
    expectLogged("error", "[auth/register] createUser failed { code: 'unexpected_failure', message: 'database is on fire' }");
    expect(data.error).not.toContain("fire");
    // No code: nothing here is actionable, so the generic sentence stands.
    expect(data.code).toBeUndefined();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });
});
