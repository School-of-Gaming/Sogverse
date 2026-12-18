import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { fromZonedTime } from "date-fns-tz";
import { invitationPlanWindow } from "@/lib/email-templates/product-confirmation-invitation";
import { planRows, planSessions } from "../../mocks/planned-sessions";
import { attributionCookie } from "../../mocks/attribution-cookie";

// The confirmation mail's My SOG link comes from getOrigin(), which falls back
// to NEXT_PUBLIC_SITE_URL when the request carries no trusted Host.
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

import { POST } from "@/app/api/checkout/products/create/route";
import { NextResponse } from "next/server";
import type { DeliveryMode, ProductTopic } from "@/types";
import {
  CONSENT_COOKIE_NAME,
  consentForPurposes,
  serialiseConsent,
} from "@/lib/consent";
import { expectLogged } from "../../helpers/console";

// The route builds every absolute URL it emits — the Stripe redirects, the
// metadata links a Stripe Workflow drops into Slack, and the confirmation
// mail's links — via getOrigin(), which falls back to NEXT_PUBLIC_SITE_URL
// for an untrusted Host. A fake value keeps the suite hermetic and gives the
// spoofed-Host test something to assert. The default `localhost:3000` Host
// these mock requests carry is trusted in a non-production build, so every
// other test still sees the localhost origin.
const TRUSTED_ORIGIN = SITE_ORIGIN;
process.env.NEXT_PUBLIC_SITE_URL = TRUSTED_ORIGIN;

// --- Brevo mock ---
//
// The two no-charge outcomes confirm themselves by email; every paid one is
// confirmed from the Stripe webhook instead, once the money has actually
// arrived.

const mockSendTransactionalEmail = vi.fn();
vi.mock("@/lib/brevo", () => ({
  sendTransactionalEmail: (...args: unknown[]) =>
    mockSendTransactionalEmail(...args),
}));

// --- The signup conversions ---
//
// Mocked at their own module boundary: whether a report is actually sent is
// decided inside the reporter, from the request's consent cookie, and that is
// its own suite's subject. What belongs here is which outcome reports what, and
// which outcomes report nothing at all.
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

// --- The post-response hook ---
//
// The seat is committed before the mail is attempted, so the send is handed to
// the platform's post-response hook rather than awaited inside the answer — the
// parent's click never waits on Brevo. Capture the deferred work instead of
// letting the hook run it, so these tests can assert the route deferred and
// then settle the send deliberately.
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

/**
 * Let the eagerly-started deferred send settle. `after()` receives an
 * already-running promise, so anything it rejects with would otherwise surface
 * as an unhandled rejection after the test had already passed — and a send left
 * mid-flight would land its Brevo call in whichever test happens to be running
 * when it resolves, which is why every test drains this in `afterEach`. Work
 * handed over as a function — the conversion, which reads the parent's account
 * first — is run here, as the platform would run it.
 */
async function settleDeferred(): Promise<void> {
  await Promise.all(
    deferred.map((work) => (typeof work === "function" ? work() : work)),
  );
}

// --- Stripe mock ---
//
// The route's direct Stripe calls are all on Checkout Sessions — every paid
// signup (single-payment AND subscription) goes through hosted Checkout. The Stripe
// Product lookup the one-off branch makes is stubbed at its own module
// boundary below, alongside the other I/O helpers.

const { stripeMock } = await vi.hoisted(async () => ({
  stripeMock: (await import("../../mocks/stripe")).createStripeMock(),
}));

vi.mock("stripe", async () =>
  (await import("../../mocks/stripe")).stripeModuleMock(stripeMock),
);

const mockStripeSessionCreate = stripeMock.checkout.sessions.create;
const mockStripeSessionExpire = stripeMock.checkout.sessions.expire;
const mockStripeSessionRetrieve = stripeMock.checkout.sessions.retrieve;

// --- Auth + Supabase admin mocks ---

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockAdminFrom = vi.fn();
const mockAdminRpc = vi.fn();
/**
 * The confirmation mail's plan read, answered apart from the RPCs this file is
 * about so their call counts stay theirs. No planned sessions by default, for
 * the same reason the schedule read below has no slots.
 */
const mockPlannedSessions = vi.fn<(args: unknown) => Promise<{ data: unknown[]; error: null }>>();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: mockAdminFrom,
    rpc: (name: string, args: unknown) =>
      name === "planned_session_dates"
        ? mockPlannedSessions(args)
        : // The mail's holiday-breaks read, kept out of the counts the same way:
          // a club that follows no calendar.
          name === "holiday_breaks_document"
          ? Promise.resolve({ data: [], error: null })
          : mockAdminRpc(name, args),
  })),
}));

// --- product-prices helpers ---
//
// Stub the I/O helpers so we can drive failure paths cleanly.

const mockGetOrCreateStripeCustomer = vi.fn();
const mockGetOrCreateSubscriptionPrice = vi.fn();
const mockComputeSinglePaymentAmount = vi.fn();
const mockEnsureStripeProductForProduct = vi.fn();

vi.mock("@/lib/stripe/product-prices", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/stripe/product-prices")>();
  return {
    ...actual,
    getOrCreateSubscriptionPrice: (...args: unknown[]) =>
      mockGetOrCreateSubscriptionPrice(...args),
    computeSinglePaymentAmount: (...args: unknown[]) =>
      mockComputeSinglePaymentAmount(...args),
    ensureStripeProductForProduct: (...args: unknown[]) =>
      mockEnsureStripeProductForProduct(...args),
  };
});

// getOrCreateStripeCustomer moved to its own module (customer concern, not a
// pricing one); it's the I/O boundary the checkout route hits, so stub it.
vi.mock("@/lib/stripe/customer", () => ({
  getOrCreateStripeCustomer: (...args: unknown[]) =>
    mockGetOrCreateStripeCustomer(...args),
}));

// --- Fixtures ---

const CUSTOMER_ID = "11111111-1111-1111-1111-111111111111";
const CUSTOMER_EMAIL = "parent@example.test";
const PRODUCT_ID = "22222222-2222-2222-2222-222222222222";
const GAMER_ID = "33333333-3333-3333-3333-333333333333";
const SEAT_ID = "44444444-4444-4444-4444-444444444444";
const ENROLLMENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab";
const STRIPE_CUSTOMER_ID = "cus_test_customer";
const STRIPE_PRICE_ID = "price_test_monthly";
const STRIPE_PRODUCT_ID = "prod_test_product";
const GAMER_FIRST_NAME = "Liam";
const BOOKING_ID = "55555555-5555-5555-5555-555555555555";
const SESSION_ID = "cs_test_new";
const SESSION_EXPIRES_AT = 1900000000;
const PENDING_BOOKING = {
  kind: "pending",
  booking_id: BOOKING_ID,
  open_checkout_sessions: [] as string[],
};

/** A Session as Stripe answers `create`, at the URL a test asks for. */
const createdSession = (url: string) => ({
  id: SESSION_ID,
  expires_at: SESSION_EXPIRES_AT,
  url,
});

/** Every write the route made to `bookings`, as (payload, the column it matched on, its value). */
const bookingUpdates: {
  values: Record<string, unknown>;
  column: string;
  value: string;
}[] = [];
let bookingUpdateError: { message: string } | null = null;

type ProductFixture = {
  id: string;
  product_type: "consumer_club" | "municipality_club" | "camp" | "event" | "trial";
  billing_mode: "paid" | "free" | "external_contract";
  // The confirmation mail reads this column to decide which "Before the first
  // session" guide it states: the column is NOT NULL, so a fixture without one
  // is a row the route can never be handed.
  topic: ProductTopic;
  // Read by the same mail, for the "Where" line and the guide's install steps.
  // NOT NULL, like the topic.
  delivery_mode: DeliveryMode;
  seat_count: number | null;
  timezone: string;
  spoken_language_code: string;
  start_date: string | null;
  end_date: string | null;
  product_translations: { locale: string; name: string }[];
  // Read for the advertising report alone: what Stripe charges is priced
  // separately, through the price helpers mocked below.
  product_prices: { currency: string; price_cents: number }[];
};

const PAID_CLUB: ProductFixture = {
  id: PRODUCT_ID,
  product_type: "consumer_club",
  billing_mode: "paid",
  topic: "minecraft_java",
  delivery_mode: "online",
  seat_count: 10,
  timezone: "Europe/Helsinki",
  spoken_language_code: "en",
  // A club's end date is nullable (a check constraint forces one for every
  // other type), which is also the case that has to omit its metadata key.
  //
  // The start date is deliberately in the **past**, and deliberately a fixed
  // one: a consumer club whose start date is still ahead defers its first
  // charge (a billing anchor on the session), so a "future" fixture date would
  // quietly add two parameters to every subscription assertion below — and
  // would flip behaviour the day the wall clock passed it. The deferred cases
  // get their own fixtures and their own frozen clock further down.
  start_date: "2024-09-01",
  end_date: null,
  product_translations: [{ locale: "en", name: "Test Club" }],
  product_prices: [{ currency: "eur", price_cents: 5000 }],
};

const PAID_CAMP: ProductFixture = {
  ...PAID_CLUB,
  product_type: "camp",
  spoken_language_code: "fi",
  start_date: "2026-08-03",
  end_date: "2026-08-07",
};

const FREE_EVENT: ProductFixture = {
  ...PAID_CLUB,
  product_type: "event",
  billing_mode: "free",
};

const MUNI_CLUB: ProductFixture = {
  ...PAID_CLUB,
  product_type: "municipality_club",
  billing_mode: "external_contract",
};

// A municipality club billed free rather than by contract. It exists for one
// assertion: the conversion refusal is keyed on the product, so a municipality
// product that happens to take the free door still reports nothing.
const FREE_MUNI_CLUB: ProductFixture = {
  ...PAID_CLUB,
  product_type: "municipality_club",
  billing_mode: "free",
};

// A consumer club that costs nothing. Billing is a per-product choice on every
// type now, so this combination is ordinary rather than exotic — and it is the
// one that has to be shown passing the route, because the route's two
// *type*-keyed guards both name `consumer_club`.
const FREE_CLUB: ProductFixture = {
  ...PAID_CLUB,
  product_type: "consumer_club",
  billing_mode: "free",
};

// A free trial, capped per session. Booked one session at a time, by date.
const FREE_TRIAL: ProductFixture = {
  ...PAID_CLUB,
  product_type: "trial",
  billing_mode: "free",
  seat_count: 6,
};

// --- Mock builders ---

type AdminMockOptions = {
  product?: ProductFixture | null;
  productErr?: { message: string } | null;
  /** Gamer profile returned for the subscription-description lookup. */
  gamer?: { first_name: string | null } | null;
  /**
   * The product's schedule rows, for the one case that is about the calendar
   * file. One Monday slot by default — see the note on the read below.
   */
  scheduleSlots?: { weekday: number; start_time: string; duration_minutes: number }[];
  /**
   * The child's own contact columns, which decide whether they get a copy of
   * the confirmation. Absent by default: a gamer created the ordinary way
   * signs in by switching from the parent and holds no mailbox at all.
   */
  gamerContact?: { email: string | null; locale: string; sign_in: string } | null;
};

function mockAdmin(opts: AdminMockOptions = {}): void {
  const gamer = opts.gamer ?? { first_name: GAMER_FIRST_NAME };
  const scheduleSlots = opts.scheduleSlots ?? [
    { weekday: 0, start_time: "16:00:00", duration_minutes: 60 },
  ];
  // The fixtures are all online, so only a municipality club names a place:
  // the area it serves.
  const locations =
    opts.product?.product_type === "municipality_club"
      ? { name: "Espoo", name_i18n: null, parent: null, site_details: null }
      : null;
  const gamerContact = opts.gamerContact ?? null;

  mockAdminFrom.mockImplementation((table: string) => {
    if (table === "products") {
      return {
        select: (columns: string) => ({
          eq: () => ({
            // Two reads share this shape: the product the route is built
            // from (it embeds the translations), and the confirmation mail's
            // second read — the schedule and the site its calendar invitation
            // would be composed from.
            //
            // **One slot, the fewest a saved product has.** What this file
            // covers about that mail is who receives it and in what voice; the
            // calendar it composes is the composer suite's subject.
            single: () =>
              Promise.resolve(
                !columns.includes("product_translations")
                  ? {
                      data: { schedule_slots: scheduleSlots, locations },
                      error: null,
                    }
                  : opts.product
                    ? { data: opts.product, error: null }
                    : {
                        data: null,
                        error: opts.productErr ?? { message: "not found" },
                      },
              ),
          }),
        }),
      };
    }
    if (table === "profiles") {
      return {
        select: () => ({
          // Subscription branch looks up the gamer's name for the Stripe sub
          // description (what the parent sees in the billing portal).
          eq: () => ({
            single: () => Promise.resolve({ data: gamer, error: null }),
          }),
          // The confirmation mail reads the payer and the participant in one
          // query — on a self seat they are the same row.
          in: () =>
            Promise.resolve({
              data: [
                {
                  id: CUSTOMER_ID,
                  first_name: "Marja",
                  last_name: "Virtanen",
                  email: "parent@example.test",
                  locale: "en",
                  gamer_profiles: null,
                },
                {
                  id: GAMER_ID,
                  first_name: gamer.first_name ?? GAMER_FIRST_NAME,
                  last_name: "Virtanen",
                  email: gamerContact?.email ?? null,
                  locale: gamerContact?.locale ?? "en",
                  gamer_profiles: gamerContact
                    ? { sign_in: gamerContact.sign_in }
                    : { sign_in: "parent" },
                },
              ],
              error: null,
            }),
        }),
      };
    }
    if (table === "bookings") {
      return {
        update: (values: Record<string, unknown>) => ({
          eq: (column: string, value: string) => {
            bookingUpdates.push({ values, column, value });
            return Promise.resolve({ error: bookingUpdateError });
          },
        }),
      };
    }
    throw new Error(`Unexpected table in admin mock: ${table}`);
  });
}

function mockUnauthenticated() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  );
}

function mockForbidden(role: string) {
  mockRequireRole.mockImplementation(
    (requiredRole: string, options?: { forbiddenMessage?: string }) => {
      if (role !== requiredRole) {
        return Promise.resolve(
          NextResponse.json(
            { error: options?.forbiddenMessage ?? "Forbidden" },
            { status: 403 },
          ),
        );
      }
      return Promise.resolve({
        user: { id: CUSTOMER_ID },
        profile: { role },
        supabase: {},
      });
    },
  );
}

/** The parent's own session client, which their account is read on. */
const PARENT_SESSION = { session: "the parent's" };

function mockAuthenticatedCustomer(locale = "en") {
  mockRequireRole.mockResolvedValue({
    user: { id: CUSTOMER_ID },
    profile: { role: "customer", locale, email: CUSTOMER_EMAIL },
    supabase: PARENT_SESSION,
  });
  mockReadAdProfile.mockResolvedValue({
    role: "customer",
    account: parentAccount(),
  });
}

/** The parent's account as the read answers it. */
function parentAccount() {
  return {
    id: CUSTOMER_ID,
    email: CUSTOMER_EMAIL,
    phone: "358401234567",
    firstName: "Marja",
    lastName: "Virtanen",
    city: "Espoo",
    countryCode: "FI",
  };
}

function createRequest(
  body: unknown,
  {
    rawBody,
    origin = "http://localhost:3000",
    host = "localhost:3000",
  }: { rawBody?: string; origin?: string; host?: string } = {},
): Request {
  return new Request("http://localhost:3000/api/checkout/products/create", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin, host },
    body: rawBody ?? JSON.stringify(body),
  });
}

// Default body is a subscription on the consumer club — most direct-use
// tests mock PAID_CLUB, and subscription_monthly is the valid paid shape
// there. Single-payment tests override purchaseShape + product to a camp.
const VALID_BODY = {
  productId: PRODUCT_ID,
  participantId: GAMER_ID,
  purchaseShape: "subscription_monthly",
  currency: "eur",
};

// --- Tests ---

describe("POST /api/checkout/products/create", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deferred.length = 0;
    bookingUpdates.length = 0;
    bookingUpdateError = null;
    mockStripeSessionExpire.mockReset();
    mockStripeSessionRetrieve.mockReset();
    mockGetOrCreateStripeCustomer.mockResolvedValue(STRIPE_CUSTOMER_ID);
    mockEnsureStripeProductForProduct.mockResolvedValue(STRIPE_PRODUCT_ID);
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "msg-1" });
    mockPlannedSessions.mockResolvedValue({ data: [], error: null });
  });

  afterEach(settleDeferred);

  // ── Auth ──────────────────────────────────────────────────────────

  it("returns 401 when not authenticated", async () => {
    mockUnauthenticated();
    const res = await POST(createRequest(VALID_BODY));
    expect(res.status).toBe(401);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("returns 403 for non-customer roles", async () => {
    for (const role of ["gamer", "gedu", "admin"]) {
      mockForbidden(role);
      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(403);
    }
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  // ── Validation ────────────────────────────────────────────────────

  it("returns 400 on malformed JSON", async () => {
    mockAuthenticatedCustomer();
    const res = await POST(createRequest(null, { rawBody: "{not-json" }));
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe("Invalid JSON body");
  });

  it.each([
    [
      "productId",
      {
        participantId: GAMER_ID,
        purchaseShape: "subscription_monthly",
        currency: "eur",
      },
    ],
    [
      "participantId",
      {
        productId: PRODUCT_ID,
        purchaseShape: "subscription_monthly",
        currency: "eur",
      },
    ],
    [
      "purchaseShape",
      { productId: PRODUCT_ID, participantId: GAMER_ID, currency: "eur" },
    ],
  ])("returns 400 when %s is missing", async (_field, body) => {
    mockAuthenticatedCustomer();
    const res = await POST(createRequest(body));
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toContain("Required");
  });

  it("returns 400 when purchaseShape is not in the allowed set", async () => {
    mockAuthenticatedCustomer();
    // A plausible-looking shape the route does not sell.
    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "bundle_4" }),
    );
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toContain("purchaseShape");
  });

  it("returns 400 when currency is not supported", async () => {
    mockAuthenticatedCustomer();
    const res = await POST(createRequest({ ...VALID_BODY, currency: "jpy" }));
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toContain("currency");
  });

  it("returns 400 when the event id is not a UUID", async () => {
    mockAuthenticatedCustomer();
    const res = await POST(
      createRequest({ ...VALID_BODY, eventId: "not-a-uuid" }),
    );
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toContain("eventId");
  });

  // ── Product lookup / shape × billing_mode × product_type guards ───

  it("returns 404 when the product is not found", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: null });
    const res = await POST(createRequest(VALID_BODY));
    expect(res.status).toBe(404);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when 'free' shape is sent for a paid product", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "free" }),
    );
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe(
      "Only free products accept the 'free' purchase shape",
    );
  });

  it("returns 400 when a paid shape is sent for a free product", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: FREE_EVENT });
    const res = await POST(createRequest(VALID_BODY));
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe("Paid purchase shapes only apply to paid products");
  });

  it("returns 400 when the 'external' shape is sent for a non-external product", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "external" }),
    );
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe(
      "Only externally-contracted products accept the 'external' purchase shape",
    );
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when a paid shape is sent for an external (municipality) product", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: MUNI_CLUB });
    const res = await POST(createRequest(VALID_BODY));
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe("Paid purchase shapes only apply to paid products");
  });

  it("returns 400 when the 'free' shape is sent for an external (municipality) product", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: MUNI_CLUB });
    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "free" }),
    );
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe(
      "Only free products accept the 'free' purchase shape",
    );
  });

  it("returns 400 when single_payment is sent for a consumer_club", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "single_payment" }),
    );
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe(
      "Consumer clubs use subscriptions, not single-payment",
    );
  });

  it("returns 400 when a subscription is sent for a non-club product type", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CAMP });
    const res = await POST(createRequest(VALID_BODY));
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe("Only consumer clubs accept subscriptions");
  });

  // ── RPC outcomes that short-circuit Stripe ────────────────────────

  it("returns status='full' when create_booking reports the seat is gone", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({ data: { kind: "full" }, error: null });

    const res = await POST(createRequest(VALID_BODY));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ status: "full" });
    expect(mockStripeSessionCreate).not.toHaveBeenCalled();
  });

  it("returns status='free_confirmed' when the RPC returns free_active for a free product", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: FREE_EVENT });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
      error: null,
    });

    const res = await POST(
      createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({
      status: "free_confirmed",
      seatId: SEAT_ID,
    });
    expect(mockStripeSessionCreate).not.toHaveBeenCalled();
    expect(mockAdminRpc).toHaveBeenCalledWith("create_booking", {
      p_product_id: PRODUCT_ID,
      p_participant_id: GAMER_ID,
      p_customer_id: CUSTOMER_ID,
      p_purchase_shape: "free",
      p_currency: "eur",
    });
  });

  it("hands the ticked consent documents to the RPC, untouched", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: FREE_EVENT });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
      error: null,
    });

    await POST(
      createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
        consentedDocuments: ["roblox-programme-terms"],
      }),
    );

    // Passed straight through and never checked here: the RPC compares them
    // against the product's requirement set under the same product-gate lock
    // as every other signup rule, and refuses with a check violation naming
    // whatever is missing.
    const args = mockAdminRpc.mock.calls[0][1];
    expect(args.p_consented_documents).toEqual(["roblox-programme-terms"]);
  });

  it("omits the argument when the client sent no consents at all", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: FREE_EVENT });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
      error: null,
    });

    await POST(
      createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
      }),
    );

    // An absent field and an empty array are the same claim, so the omission
    // reaches the RPC's DEFAULT NULL rather than being turned into a 400 that
    // says less than the database's own refusal would.
    const args = mockAdminRpc.mock.calls[0][1];
    expect(args.p_consented_documents).toBeUndefined();
  });

  // ── Free consumer club ────────────────────────────────────────────
  //
  // The route resolves the purchase shape's coherence with `billing_mode`
  // first, and only then branches on `product_type`. That ordering is what
  // makes a free club work without touching either type guard: `free` is
  // neither `single_payment` nor a `subscription_*` shape, so both guards are
  // structurally unreachable on this request. They are still correct for the
  // paid shapes — a *paid* club must be a subscription, and only a club may be
  // one — so they are keyed on type deliberately and must not be re-keyed to
  // billing. These two tests pin that reasoning rather than the outcome alone:
  // the first shows the free club reaching the RPC at all, the second shows the
  // guards' error strings never appearing on the way.

  it("lets a free consumer club through to the RPC and confirms it without Stripe", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: FREE_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
      error: null,
    });

    const res = await POST(
      createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({
      status: "free_confirmed",
      seatId: SEAT_ID,
    });
    // A free signup activates in the RPC and never reaches Stripe — same path
    // a free event takes, because the whole enrollment flow branches on
    // billing_mode, not on product_type.
    expect(mockStripeSessionCreate).not.toHaveBeenCalled();
    expect(mockGetOrCreateStripeCustomer).not.toHaveBeenCalled();
    expect(mockAdminRpc).toHaveBeenCalledWith("create_booking", {
      p_product_id: PRODUCT_ID,
      p_participant_id: GAMER_ID,
      p_customer_id: CUSTOMER_ID,
      p_purchase_shape: "free",
      p_currency: "eur",
    });
  });

  it("never reaches the consumer-club type guards on a free shape", async () => {
    // The inertness stated directly: whatever else could go wrong for a free
    // club, it cannot be either of the sentences those guards produce.
    mockAuthenticatedCustomer();
    mockAdmin({ product: FREE_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
      error: null,
    });

    const res = await POST(
      createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
      }),
    );
    const body = JSON.stringify(await res.json());

    expect(body).not.toContain("Consumer clubs use subscriptions");
    expect(body).not.toContain("Only consumer clubs accept subscriptions");
    // And the guards are still live for the paid shapes on the same type —
    // asserted by the two tests above, which drive them from a paid club.
    expect(mockAdminRpc).toHaveBeenCalledTimes(1);
  });

  it("still refuses a paid shape on a free consumer club", async () => {
    // The coherence check that *does* fire here, and the reason the free branch
    // is safe: a club whose billing is free cannot be bought as a subscription.
    mockAuthenticatedCustomer();
    mockAdmin({ product: FREE_CLUB });

    const res = await POST(createRequest(VALID_BODY));
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data.error).toBe("Paid purchase shapes only apply to paid products");
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("returns status='external_confirmed' for a municipality club, with no Stripe call", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: MUNI_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "external_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
      error: null,
    });

    const res = await POST(
      createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "external",
        currency: "eur",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({
      status: "external_confirmed",
      seatId: SEAT_ID,
    });
    // Municipality clubs are invoiced off-platform — never touch Stripe.
    expect(mockStripeSessionCreate).not.toHaveBeenCalled();
    expect(mockGetOrCreateStripeCustomer).not.toHaveBeenCalled();
    expect(mockAdminRpc).toHaveBeenCalledWith("create_booking", {
      p_product_id: PRODUCT_ID,
      p_participant_id: GAMER_ID,
      p_customer_id: CUSTOMER_ID,
      p_purchase_shape: "external",
      p_currency: "eur",
    });
  });

  it("returns 409 when the RPC raises a unique-violation (23505)", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "23505", message: "duplicate open seat" },
    });

    const res = await POST(createRequest(VALID_BODY));
    const data = await res.json();

    expect(res.status).toBe(409);
    expect(data.error).toBe("duplicate open seat");
    expectLogged("error", "[/api/checkout/products/create] 23505: duplicate open seat");
  });

  it("returns 400 when the RPC errors with another code", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "23514", message: "check_violation: not parent of gamer" },
    });

    const res = await POST(createRequest(VALID_BODY));
    expect(res.status).toBe(400);
    expectLogged("error", "[/api/checkout/products/create] 23514: check_violation: not parent of gamer");
  });

  it("does not disclose the consent refusal, and answers with a code instead", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "23514",
        message:
          "this product requires consent to roblox-privacy-policy before enrolling",
      },
    });

    const res = await POST(createRequest(VALID_BODY));
    const data = await res.json();

    // This route discloses the RPC's refusals verbatim, and this is the one it
    // must not: it names raw document slugs and describes a requirement the
    // parent's screen has not caught up with. The slug in particular must not
    // survive.
    expect(res.status).toBe(400);
    expect(data.error).not.toContain("roblox-privacy-policy");
    expect(data.error).not.toContain("requires consent");
    // The code is what the panel acts on — it refetches the product so the new
    // document appears and the retry is a different request.
    expect(data.code).toBe("consent_documents_required");
    expectLogged("error", "[/api/checkout/products/create] Enrolment conditions were not met");
  });

  // ── Single-payment redirect path ──────────────────────────────────

  it("creates a Stripe Checkout session for a single_payment camp and returns the redirect URL", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CAMP });
    mockAdminRpc.mockResolvedValueOnce({
      data: PENDING_BOOKING,
      error: null,
    });
    mockComputeSinglePaymentAmount.mockResolvedValue(15000);
    mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_camp"));

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "single_payment" }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({
      status: "redirect",
      checkoutUrl: "https://checkout.stripe.com/c/test_camp",
    });

    const params = mockStripeSessionCreate.mock.calls[0][0];
    expect(params.mode).toBe("payment");
    expect(params.customer).toBe(STRIPE_CUSTOMER_ID);
    // Adaptive Pricing presents the customer's local currency; we settle EUR.
    expect(params.adaptive_pricing).toEqual({ enabled: true });
    // Checkout shows the "Add promotion code" field (codes live in the Stripe
    // dashboard).
    expect(params.allow_promotion_codes).toBe(true);
    // One-time payments offer to save the card for future purchases.
    expect(params.saved_payment_method_options).toEqual({
      payment_method_save: "enabled",
    });
    expect(params.line_items).toHaveLength(1);
    // The price stays inline (the amount varies by currency and discount) but
    // it now points at the real Stripe Product rather than carrying an inline
    // product name. That Product is what holds the tax code deciding the VAT
    // rate — without one, Stripe fell back to the account-wide default and
    // charged camps the standard 25.5% instead of the reduced 13.5%.
    expect(params.line_items[0]).toMatchObject({
      quantity: 1,
      price_data: {
        currency: "eur",
        unit_amount: 15000,
        product: STRIPE_PRODUCT_ID,
        tax_behavior: "inclusive",
      },
    });
    expect(params.line_items[0].price_data).not.toHaveProperty("product_data");
    expect(mockEnsureStripeProductForProduct).toHaveBeenCalledWith(PAID_CAMP);
    // The session metadata is the only link between this session and the
    // seat the webhook will start — there is no reservation id,
    // because there is no row yet. Its camelCase keys are read by the webhook
    // and the confirmation page, so the finance keys added below are a separate
    // set on separate objects rather than a rename of these.
    //
    // `productName`, `productType` and the three URLs are read by nothing of
    // ours: a Stripe Workflow builds the internal Slack notification from them.
    // The URLs arrive finished because a Workflow cannot map a product type onto
    // a URL shape — `/admin/camps/[id]` here, and the club case below asserts
    // the *other* shape off the same code, which is what pins the mapping to
    // `ROUTES.admin.product` rather than to a copy in the Dashboard.
    expect(params.metadata).toEqual({
      productId: PRODUCT_ID,
      productName: "Test Club",
      productType: "camp",
      adminProductUrl: `http://localhost:3000/admin/camps/${PRODUCT_ID}`,
      adminUserUrl: `http://localhost:3000/admin/users/${CUSTOMER_ID}`,
      shopProductUrl: `http://localhost:3000/shop/${PRODUCT_ID}`,
    });
    // Stripe metadata does not propagate between objects, and a charge is the
    // one thing that inherits — from its payment intent. So the finance
    // snapshot goes on the intent and, separately, on the invoice.
    const purchaseMetadata = {
      product_id: PRODUCT_ID,
      participant_id: GAMER_ID,
      customer_id: CUSTOMER_ID,
      locale: "en",
      spoken_language_code: "fi",
      delivery_start: "2026-08-03",
      delivery_end: "2026-08-07",
    };
    expect(params.payment_intent_data).toEqual({ metadata: purchaseMetadata });
    // The invoice is the refund fix: a Stripe Refund carries no tax and no
    // discount fields, and a credit note — which carries both — needs an
    // invoice to exist.
    expect(params.invoice_creation).toEqual({
      enabled: true,
      invoice_data: { metadata: purchaseMetadata },
    });
    // Success lands on the confirmation page keyed by the Checkout Session.
    // `{CHECKOUT_SESSION_ID}` is Stripe's literal placeholder and has to reach
    // Stripe unencoded.
    expect(params.success_url).toBe(
      "http://localhost:3000/shop/confirmation?session_id={CHECKOUT_SESSION_ID}",
    );
    // Cancel bounces straight back to the product page so the parent can retry.
    expect(params.cancel_url).toBe(`http://localhost:3000/shop/${PRODUCT_ID}`);
    // `expires_at` pins no reservation lifetime — nothing is held — but it
    // bounds a stale tab, because the Session freezes the amount at
    // creation. Thirty minutes is Stripe's floor; assert the window rather than
    // an exact second, since the clock moves between the call and the assertion.
    const nowSeconds = Math.floor(Date.now() / 1000);
    expect(params.expires_at).toBeGreaterThan(nowSeconds + 29 * 60);
    expect(params.expires_at).toBeLessThanOrEqual(nowSeconds + 30 * 60);
    expect(mockComputeSinglePaymentAmount).toHaveBeenCalledWith(
      expect.anything(),
      PRODUCT_ID,
      "eur",
    );
  });

  it("returns 400 and writes nothing when the product has no price in the requested currency (single_payment)", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CAMP });
    mockAdminRpc
      .mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
    mockComputeSinglePaymentAmount.mockResolvedValue(null);

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "single_payment" }),
    );
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data.error).toBe("Product is not sold in eur");
    expect(mockStripeSessionCreate).not.toHaveBeenCalled();
    // create_booking is the only RPC this route makes: validation wrote
    // nothing, so there is nothing to unwind.
    expect(mockAdminRpc).toHaveBeenCalledTimes(1);
    expectLogged("error", "[/api/checkout/products/create] Product is not sold in eur");
  });

  it("reports a server fault plainly when anything in the checkout block throws", async () => {
    // There is nothing to reclaim on this path; what the block owes the parent is a deliberate status and a message that isn't raw
    // database text (this route discloses its error messages).
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CAMP });
    mockAdminRpc
      .mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
    // Once, not persistently: clearAllMocks() resets calls but keeps
    // implementations, so a lingering rejection would leak into later tests.
    mockComputeSinglePaymentAmount.mockRejectedValueOnce(
      Object.assign(new Error("canceling statement due to statement timeout"), {
        code: "57014",
      }),
    );

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "single_payment" }),
    );
    const data = await res.json();

    expect(mockStripeSessionCreate).not.toHaveBeenCalled();
    // A server fault, reported as one — not the raw database text, and not the
    // misleading status a Postgres error code would otherwise be mapped to.
    expect(res.status).toBe(500);
    expect(data.error).not.toContain("statement timeout");
    expectLogged("error", "[checkout/products] checkout failed: Error: canceling statement due to statement timeout");
    expectLogged("error", "[/api/checkout/products/create] Could not start checkout");
  });

  it("answers 500 without leaking Stripe's text when the session call fails", async () => {
    // The likeliest failure in the block: Stripe outage, rate limit or invalid
    // param.
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CAMP });
    mockAdminRpc
      .mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
    mockComputeSinglePaymentAmount.mockResolvedValue(15000);
    mockStripeSessionCreate.mockRejectedValueOnce(
      Object.assign(new Error("No such customer: cus_missing"), {
        code: "resource_missing",
      }),
    );

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "single_payment" }),
    );
    const data = await res.json();

    expect(res.status).toBe(500);
    expect(data.error).not.toContain("No such customer");
    // The server log keeps the Stripe text the response withholds.
    expectLogged("error", "[checkout/products] checkout failed: Error: No such customer: cus_missing");
    expectLogged("error", "[/api/checkout/products/create] Could not start checkout");
  });

  it("returns 502 when Stripe returns a session without a URL", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CAMP });
    mockAdminRpc
      .mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
    mockComputeSinglePaymentAmount.mockResolvedValue(15000);
    mockStripeSessionCreate.mockResolvedValue({ url: null });

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "single_payment" }),
    );
    const data = await res.json();

    expect(res.status).toBe(502);
    expect(data.error).toBe("Stripe did not return a Checkout URL");
    expect(mockAdminRpc).toHaveBeenCalledTimes(1);
    expectLogged("error", "[/api/checkout/products/create] Stripe did not return a Checkout URL");
  });

  // ── Subscription path — always Stripe Checkout ────────────────────

  it("creates a subscription checkout session for a consumer club", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: PENDING_BOOKING,
      error: null,
    });
    mockGetOrCreateSubscriptionPrice.mockResolvedValue({
      product_id: PRODUCT_ID,
      currency: "eur",
      stripe_price_id: STRIPE_PRICE_ID,
      unit_amount_cents: 5000,
    });
    mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_sub"));

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "subscription_monthly" }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    // Even with a card on file the parent always lands on hosted Checkout.
    expect(data.status).toBe("redirect");

    const params = mockStripeSessionCreate.mock.calls[0][0];
    expect(params.mode).toBe("subscription");
    expect(params.line_items[0]).toEqual({
      quantity: 1,
      price: STRIPE_PRICE_ID,
    });
    // The session and the subscription do not share one metadata object.
    // The session keeps exactly its camelCase keys (the webhook and the
    // confirmation page read those), and the subscription carries them *plus*
    // the finance snapshot — because nothing propagates from a session to the
    // subscription it created. A per-sub description ("{Club} — {Child}") makes
    // each of a family's subs distinguishable in the hosted billing portal.
    //
    // The admin product URL is `/admin/consumer-clubs/[id]` here against the
    // camp case's `/admin/camps/[id]` — same code path, two shapes, which is the
    // assertion that the type→path mapping is still being read out of
    // `ROUTES.admin.product` and not assembled from a template.
    expect(params.metadata).toEqual({
      productId: PRODUCT_ID,
      productName: "Test Club",
      productType: "consumer_club",
      adminProductUrl: `http://localhost:3000/admin/consumer-clubs/${PRODUCT_ID}`,
      adminUserUrl: `http://localhost:3000/admin/users/${CUSTOMER_ID}`,
      shopProductUrl: `http://localhost:3000/shop/${PRODUCT_ID}`,
    });
    expect(params.subscription_data).toEqual({
      metadata: {
        product_id: PRODUCT_ID,
        participant_id: GAMER_ID,
        customer_id: CUSTOMER_ID,
        locale: "en",
        spoken_language_code: "en",
        // A consumer club is the one type whose end date may be null, and a
        // null date omits its key rather than sending an empty one.
        delivery_start: "2024-09-01",
      },
      description: `Test Club — ${GAMER_FIRST_NAME}`,
    });
    // The billing mode is the pinned API version's default, never stated.
    expect(params.subscription_data).not.toHaveProperty("billing_mode");
    expect(params.subscription_data.metadata).not.toHaveProperty(
      "delivery_end",
    );
    // An already-started club charges at checkout, exactly as before deferred
    // billing existed — no anchor, no proration override.
    expect(params.subscription_data).not.toHaveProperty("billing_cycle_anchor");
    expect(params.subscription_data).not.toHaveProperty("proration_behavior");
    // A subscription checkout resolves its Stripe Product through the price
    // cache, which returns early when the cached amount still matches — so the
    // route must not reach for one itself.
    expect(mockEnsureStripeProductForProduct).not.toHaveBeenCalled();
    // Nor does it enable invoice creation: subscriptions already invoice.
    expect(params.invoice_creation).toBeUndefined();
    expect(params.payment_intent_data).toBeUndefined();
    // The parent's app locale is the Stripe chrome's.
    expect(params.locale).toBe("en");
    // Promotion-code entry is enabled on the subscription path too.
    expect(params.allow_promotion_codes).toBe(true);
  });

  it("localizes the Stripe chrome and description to the parent's locale", async () => {
    mockAuthenticatedCustomer("fi");
    mockAdmin({
      product: {
        ...PAID_CLUB,
        product_translations: [
          { locale: "en", name: "Test Club" },
          { locale: "fi", name: "Testikerho" },
        ],
      },
    });
    mockAdminRpc.mockResolvedValueOnce({
      data: PENDING_BOOKING,
      error: null,
    });
    mockGetOrCreateSubscriptionPrice.mockResolvedValue({
      product_id: PRODUCT_ID,
      currency: "eur",
      stripe_price_id: STRIPE_PRICE_ID,
      unit_amount_cents: 5000,
    });
    mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_sub_fi"));

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "subscription_monthly" }),
    );
    expect(res.status).toBe(200);

    const params = mockStripeSessionCreate.mock.calls[0][0];
    // Stripe's own chrome renders in Finnish…
    expect(params.locale).toBe("fi");
    // …and the description we control uses the Finnish product name.
    expect(params.subscription_data.description).toBe(
      `Testikerho — ${GAMER_FIRST_NAME}`,
    );
    // …while the session's `productName` stays the **default-locale** name, for
    // the same Finnish purchase. The two are resolved independently on purpose:
    // the description is read by the parent who bought the seat, the metadata
    // key by staff in one internal Slack channel, where the same product must
    // arrive under the same heading whoever bought it. Asserting the pair is
    // what proves they are independent — either value alone would still pass if
    // the two resolves were collapsed back into one.
    expect(params.metadata.productName).toBe("Test Club");
  });

  it("falls Stripe chrome back to 'auto' for a locale Stripe doesn't speak (Klingon)", async () => {
    mockAuthenticatedCustomer("tlh");
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: PENDING_BOOKING,
      error: null,
    });
    mockGetOrCreateSubscriptionPrice.mockResolvedValue({
      product_id: PRODUCT_ID,
      currency: "eur",
      stripe_price_id: STRIPE_PRICE_ID,
      unit_amount_cents: 5000,
    });
    mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_sub_tlh"));

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "subscription_monthly" }),
    );
    expect(res.status).toBe(200);
    expect(mockStripeSessionCreate.mock.calls[0][0].locale).toBe("auto");
  });

  it("passes French through to the Stripe chrome", async () => {
    mockAuthenticatedCustomer("fr");
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: PENDING_BOOKING,
      error: null,
    });
    mockGetOrCreateSubscriptionPrice.mockResolvedValue({
      product_id: PRODUCT_ID,
      currency: "eur",
      stripe_price_id: STRIPE_PRICE_ID,
      unit_amount_cents: 5000,
    });
    mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_sub_fr"));

    const res = await POST(
      createRequest({ ...VALID_BODY, purchaseShape: "subscription_monthly" }),
    );
    expect(res.status).toBe(200);
    expect(mockStripeSessionCreate.mock.calls[0][0].locale).toBe("fr");
  });

  it("returns 400 when the product is not sold in the requested currency (sub branch)", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc
      .mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
    mockGetOrCreateSubscriptionPrice.mockResolvedValue(null);

    const res = await POST(
      createRequest({
        ...VALID_BODY,
        purchaseShape: "subscription_monthly",
        currency: "eur",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data.error).toBe("Product is not sold in eur");
    expect(mockStripeSessionCreate).not.toHaveBeenCalled();
    expect(mockAdminRpc).toHaveBeenCalledTimes(1);
    expectLogged("error", "[/api/checkout/products/create] Product is not sold in eur");
  });

  // ── Deferred billing on a club that has not started ───────────────
  //
  // A consumer club can now be listed before it opens, and a subscription
  // created through Checkout would otherwise start billing at once — three
  // weeks of paying for nothing. The route defers the first charge with
  // `billing_cycle_anchor` + `proration_behavior: "none"`, which makes the
  // session complete at €0.
  //
  // The clock is frozen for the whole block: the anchor is derived from "now"
  // against the product's start date, so a live clock would make both the
  // deferral and the clamp drift with the calendar and eventually invert.

  describe("deferred first charge", () => {
    // A Wednesday, mid-morning UTC — nowhere near a Helsinki midnight, so no
    // assertion here sits on a day boundary.
    const FROZEN_NOW = new Date("2027-02-03T09:00:00Z");

    /** Product-local midnight in Helsinki, in unix seconds. */
    function helsinkiMidnightSeconds(date: string): number {
      return Math.floor(fromZonedTime(`${date}T00:00:00`, "Europe/Helsinki").getTime() / 1000);
    }

    function subscriptionCheckout(product: ProductFixture) {
      mockAuthenticatedCustomer();
      mockAdmin({ product });
      mockAdminRpc.mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
      mockGetOrCreateSubscriptionPrice.mockResolvedValue({
        product_id: PRODUCT_ID,
        currency: "eur",
        stripe_price_id: STRIPE_PRICE_ID,
        unit_amount_cents: 4500,
      });
      mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_deferred"));
    }

    beforeEach(() => {
      vi.useFakeTimers({ now: FROZEN_NOW });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("anchors the first invoice at the club's own start date", async () => {
      // Three weeks out — inside Stripe's ceiling, so the anchor is the start
      // date itself and the parent is charged the day the club begins.
      const startDate = "2027-02-24";
      subscriptionCheckout({ ...PAID_CLUB, start_date: startDate });

      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(200);

      const params = mockStripeSessionCreate.mock.calls[0][0];
      expect(params.subscription_data.billing_cycle_anchor).toBe(
        helsinkiMidnightSeconds(startDate),
      );
      // Without this the parent would be billed a part-month today; with it the
      // session totals €0 and the first full invoice fires at the anchor.
      expect(params.subscription_data.proration_behavior).toBe("none");
      // No trial anywhere: the anchor is mutually exclusive with one, and a club
      // that starts later is not a free trial.
      expect(params.subscription_data).not.toHaveProperty("trial_end");
      expect(params.subscription_data).not.toHaveProperty("trial_period_days");
    });

    it("clamps a club starting further out than Stripe will accept", async () => {
      // Eight weeks ahead. Stripe rejects an anchor past the next natural
      // billing date, so the charge lands ~four weeks from purchase — before
      // the club starts. Accepted product decision; the shop states the clamped
      // date rather than the start date.
      const startDate = "2027-04-01";
      subscriptionCheckout({ ...PAID_CLUB, start_date: startDate });

      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(200);

      const params = mockStripeSessionCreate.mock.calls[0][0];
      const expected = Math.floor(
        (FROZEN_NOW.getTime() + 28 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000) /
          1000,
      );
      expect(params.subscription_data.billing_cycle_anchor).toBe(expected);
      expect(params.subscription_data.billing_cycle_anchor).toBeLessThan(
        helsinkiMidnightSeconds(startDate),
      );
      expect(params.subscription_data.proration_behavior).toBe("none");
    });

    it("charges immediately for a club that has already started", async () => {
      subscriptionCheckout({ ...PAID_CLUB, start_date: "2027-01-05" });

      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(200);

      const params = mockStripeSessionCreate.mock.calls[0][0];
      expect(params.subscription_data).not.toHaveProperty(
        "billing_cycle_anchor",
      );
      expect(params.subscription_data).not.toHaveProperty("proration_behavior");
    });

    it("charges immediately for a club with no start date at all", async () => {
      subscriptionCheckout({ ...PAID_CLUB, start_date: null });

      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(200);

      const params = mockStripeSessionCreate.mock.calls[0][0];
      expect(params.subscription_data).not.toHaveProperty(
        "billing_cycle_anchor",
      );
      expect(params.subscription_data).not.toHaveProperty("proration_behavior");
      // And no delivery_start key either, which is the pre-existing rule for a
      // null date and is worth keeping visible beside the new one.
      expect(params.subscription_data.metadata).not.toHaveProperty(
        "delivery_start",
      );
    });

    it("never anchors a single-payment session, however far off the camp is", async () => {
      // The anchor is a subscription parameter. A camp is bought outright, so a
      // future start date changes nothing about when the money moves.
      mockAuthenticatedCustomer();
      mockAdmin({ product: { ...PAID_CAMP, start_date: "2027-08-03" } });
      mockAdminRpc.mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
      mockComputeSinglePaymentAmount.mockResolvedValue(25000);
      mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_camp_future"));

      const res = await POST(
        createRequest({ ...VALID_BODY, purchaseShape: "single_payment" }),
      );
      expect(res.status).toBe(200);

      const params = mockStripeSessionCreate.mock.calls[0][0];
      expect(params.mode).toBe("payment");
      expect(params.subscription_data).toBeUndefined();
    });
  });

  // ── Defensive: unexpected RPC return shapes ───────────────────────

  // ── The signup conversions ────────────────────────────────────────
  //
  // Meta optimises a campaign on the event NAME, so the split between these two
  // is the money decision in this area: a parent handed to Stripe has not paid,
  // and reporting that as an enrolment would train the campaign on abandoned
  // checkouts. The seat itself is reported from the webhook the day we report a
  // purchase at all.

  describe("the signup conversions", () => {
    function freeSignup() {
      return createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
      });
    }

    function paidSignupReachesStripe() {
      mockGetOrCreateSubscriptionPrice.mockResolvedValue({
        product_id: PRODUCT_ID,
        currency: "eur",
        stripe_price_id: STRIPE_PRICE_ID,
        unit_amount_cents: 5000,
      });
      mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_sub"));
    }

    it("reports an enrolment when a free signup takes the seat", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(freeSignup());

      expect(res.status).toBe(200);
      await settleDeferred();
      expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
      const [request, conversion, account] =
        mockReportAdConversion.mock.calls[0];
      expect(request).toBeInstanceOf(Request);
      // The signed-in customer's own account, read on their own session —
      // never the participant's.
      expect(mockReadAdProfile).toHaveBeenCalledWith(PARENT_SESSION, CUSTOMER_ID);
      expect(account).toEqual(parentAccount());
      // The product's own public page, stated rather than taken from this
      // route's URL — which is an API path nobody browses.
      // And the product, valued at nothing because nothing was charged.
      expect(conversion).toEqual({
        event: "enrolment",
        outcome: "enrolled",
        product: {
          meta: {
            content_ids: [PRODUCT_ID],
            content_type: "product",
            content_name: "Test Club",
            content_category: "minecraft_java",
            value: 0,
            currency: "EUR",
          },
          reddit: {
            products: [
              { id: PRODUCT_ID, name: "Test Club", category: "minecraft_java" },
            ],
            itemCount: 1,
            value: 0,
            currency: "EUR",
          },
        },
        sourcePath: `/shop/${PRODUCT_ID}`,
      });
    });

    // The panel pushes its own `enrolment` under the id it sent, so the report
    // goes out under the same one and each platform counts the seat once.
    it("reports the enrolment under the event id the panel sent", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });
      const eventId = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";

      await POST(
        createRequest({
          productId: PRODUCT_ID,
          participantId: GAMER_ID,
          purchaseShape: "free",
          currency: "eur",
          eventId,
        }),
      );
      await settleDeferred();

      const [, conversion] = mockReportAdConversion.mock.calls[0];
      expect(conversion).toMatchObject({ event: "enrolment", eventId });
    });

    // The checkout start is the browser's click on the product page, for free
    // and paid products alike; a report from here as well would count every
    // paid attempt twice.
    it("reports nothing to the platforms when handing the parent to Stripe", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: PAID_CLUB });
      mockAdminRpc.mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
      paidSignupReachesStripe();

      const res = await POST(createRequest(VALID_BODY));

      expect(await res.json()).toEqual({
        status: "redirect",
        checkoutUrl: "https://checkout.stripe.com/c/test_sub",
      });
      await settleDeferred();
      expect(mockReportAdConversion).not.toHaveBeenCalled();
    });

    it("reports nothing for a municipality registration", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: MUNI_CLUB });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "external_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(
        createRequest({
          productId: PRODUCT_ID,
          participantId: GAMER_ID,
          purchaseShape: "external",
          currency: "eur",
        }),
      );

      expect(res.status).toBe(200);
      await settleDeferred();
      expect(mockReportAdConversion).not.toHaveBeenCalled();
    });

    // Refused by the product row rather than by which door it came through:
    // a municipality club billed free activates on the free path, and still
    // reports nothing.
    it("reports nothing for a municipality club billed free", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_MUNI_CLUB });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(freeSignup());

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: "free_confirmed" });
      await settleDeferred();
      expect(mockReportAdConversion).not.toHaveBeenCalled();
    });

    it("reports nothing when the seat was already gone", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "full" },
        error: null,
      });

      const res = await POST(freeSignup());

      expect(await res.json()).toEqual({ status: "full" });
      expect(mockReportAdConversion).not.toHaveBeenCalled();
    });
  });

  it("returns 500 when RPC returns free_active without a seat_id", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: FREE_EVENT });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "free_active" },
      error: null,
    });

    const res = await POST(
      createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
      }),
    );
    expect(res.status).toBe(500);
    expectLogged("error", /create_booking returned an unexpected shape:[\s\S]*"seat_id"/);
    expectLogged("error", "[/api/checkout/products/create] Failed to start checkout");
  });

  it("returns 500 when RPC returns external_active without a seat_id", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: MUNI_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "external_active" },
      error: null,
    });

    const res = await POST(
      createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "external",
        currency: "eur",
      }),
    );
    expect(res.status).toBe(500);
    expectLogged("error", /create_booking returned an unexpected shape:[\s\S]*"seat_id"/);
    expectLogged("error", "[/api/checkout/products/create] Failed to start checkout");
  });

  describe("the booking and its Session", () => {
    function paidClub(openCheckoutSessions: string[] = []): void {
      mockAuthenticatedCustomer();
      mockAdmin({ product: PAID_CLUB });
      mockAdminRpc.mockResolvedValueOnce({
        data: { ...PENDING_BOOKING, open_checkout_sessions: openCheckoutSessions },
        error: null,
      });
      mockGetOrCreateStripeCustomer.mockResolvedValue(STRIPE_CUSTOMER_ID);
      mockGetOrCreateSubscriptionPrice.mockResolvedValue({
        product_id: PRODUCT_ID,
        currency: "eur",
        stripe_price_id: STRIPE_PRICE_ID,
        unit_amount_cents: 5000,
      });
      mockStripeSessionCreate.mockResolvedValue(
        createdSession("https://checkout.stripe.com/c/test_sub"),
      );
    }

    it("names the booking on the Session and tells Stripe nothing else about it", async () => {
      paidClub();
      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(200);

      const params = mockStripeSessionCreate.mock.calls[0][0];
      expect(params.client_reference_id).toBe(BOOKING_ID);
      // Exactly the keys the Slack Workflow reads, productId being its trigger.
      expect(Object.keys(params.metadata).sort()).toEqual([
        "adminProductUrl",
        "adminUserUrl",
        "productId",
        "productName",
        "productType",
        "shopProductUrl",
      ]);
    });

    it("gives the subscription the finance snapshot alone", async () => {
      paidClub();
      await POST(createRequest(VALID_BODY));
      const params = mockStripeSessionCreate.mock.calls[0][0];
      expect(Object.keys(params.subscription_data.metadata).sort()).toEqual([
        "customer_id",
        "delivery_start",
        "locale",
        "participant_id",
        "product_id",
        "spoken_language_code",
      ]);
    });

    it("stores the Session on the booking before answering", async () => {
      paidClub();
      const res = await POST(createRequest(VALID_BODY));
      expect(await res.json()).toEqual({
        status: "redirect",
        checkoutUrl: "https://checkout.stripe.com/c/test_sub",
      });
      expect(bookingUpdates).toEqual([
        {
          values: {
            stripe_checkout_session_id: SESSION_ID,
            checkout_closes_at: new Date(SESSION_EXPIRES_AT * 1000).toISOString(),
          },
          column: "id",
          value: BOOKING_ID,
        },
      ]);
    });

    it("answers 500 rather than hand over a Session the booking does not record", async () => {
      paidClub();
      bookingUpdateError = { message: "write failed" };
      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(500);
      expect((await res.json()).checkoutUrl).toBeUndefined();
      expectLogged("error", "[checkout/products] checkout failed: { message: 'write failed' }");
      expectLogged("error", "[/api/checkout/products/create] Could not start checkout");
    });

    it("expires every Session still open for the seat, then opens the new one", async () => {
      paidClub(["cs_open_1", "cs_open_2"]);
      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(200);

      expect(mockStripeSessionExpire.mock.calls.map(([id]) => id)).toEqual([
        "cs_open_1",
        "cs_open_2",
      ]);
      expect(mockStripeSessionExpire.mock.invocationCallOrder[1]).toBeLessThan(
        mockStripeSessionCreate.mock.invocationCallOrder[0],
      );
      expect(
        bookingUpdates
          .filter((update) => update.column === "stripe_checkout_session_id")
          .map((update) => update.value),
      ).toEqual(["cs_open_1", "cs_open_2"]);
      expect(
        bookingUpdates[0].values.checkout_closes_at,
      ).toEqual(expect.any(String));
    });

    it("answers a coded 409 and opens no second Session when the earlier one has completed", async () => {
      paidClub(["cs_paid"]);
      mockStripeSessionExpire.mockRejectedValue(new Error("not open"));
      mockStripeSessionRetrieve.mockResolvedValue({ status: "complete" });

      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("checkout_already_paid");
      expect(mockStripeSessionCreate).not.toHaveBeenCalled();
      expectLogged("error", "[/api/checkout/products/create] This booking's payment is already going through");
    });

    it("carries on when the earlier Session expired by itself", async () => {
      paidClub(["cs_gone"]);
      mockStripeSessionExpire.mockRejectedValue(new Error("not open"));
      mockStripeSessionRetrieve.mockResolvedValue({ status: "expired" });

      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(200);
      expect(mockStripeSessionCreate).toHaveBeenCalledTimes(1);
    });

    it("answers 500 when Stripe refuses to expire a Session that is still open", async () => {
      paidClub(["cs_stuck"]);
      mockStripeSessionExpire.mockRejectedValue(new Error("Stripe is down"));
      mockStripeSessionRetrieve.mockResolvedValue({ status: "open" });

      const res = await POST(createRequest(VALID_BODY));
      expect(res.status).toBe(500);
      expect(mockStripeSessionCreate).not.toHaveBeenCalled();
      expectLogged("error", "[checkout/products] checkout failed: Error: Stripe is down");
      expectLogged("error", "[/api/checkout/products/create] Could not start checkout");
    });

    it("touches no Session on the free path", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(
        createRequest({ ...VALID_BODY, purchaseShape: "free" }),
      );
      expect(await res.json()).toEqual({
        status: "free_confirmed",
        seatId: SEAT_ID,
      });
      expect(mockStripeSessionCreate).not.toHaveBeenCalled();
      expect(mockStripeSessionExpire).not.toHaveBeenCalled();
      expect(bookingUpdates).toEqual([]);
    });
  });

  it("returns 500 when the RPC returns a kind the contract doesn't know", async () => {
    // `reserving` was the paid outcome before the seat moved to payment time.
    // A database still answering with it would be out of step with this route,
    // and the contract parse is what catches that rather than the route quietly
    // sending the parent to Stripe on a stale understanding.
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "reserving" },
      error: null,
    });

    const res = await POST(createRequest(VALID_BODY));
    expect(res.status).toBe(500);
    expect(mockStripeSessionCreate).not.toHaveBeenCalled();
    expectLogged("error", /create_booking returned an unexpected shape:[\s\S]*Invalid discriminator value/);
    expectLogged("error", "[/api/checkout/products/create] Failed to start checkout");
  });

  // ── redirect URLs ─────────────────────────────────────────────────

  it("derives the cancel URL from the product, ignoring any caller-supplied path", async () => {
    // Cancel is not caller-influenced: it's always the product page,
    // built server-side from productId. A stray `returnPath` in the body is
    // ignored, so there's no open-redirect surface to sanitize.
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CAMP });
    mockAdminRpc.mockResolvedValueOnce({
      data: PENDING_BOOKING,
      error: null,
    });
    mockComputeSinglePaymentAmount.mockResolvedValue(15000);
    mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/x"));

    await POST(
      createRequest({
        ...VALID_BODY,
        purchaseShape: "single_payment",
        returnPath: "//evil.com/path",
      }),
    );

    const params = mockStripeSessionCreate.mock.calls[0][0];
    expect(params.success_url).toBe(
      "http://localhost:3000/shop/confirmation?session_id={CHECKOUT_SESSION_ID}",
    );
    expect(params.cancel_url).toBe(`http://localhost:3000/shop/${PRODUCT_ID}`);
  });

  // Regression: every absolute URL this route emits — the two Stripe redirects
  // and the three metadata links a Stripe Workflow puts in an internal Slack
  // message — must be built off the trusted origin and never off the
  // attacker-controllable Host. The exact-shape metadata assertions above cannot
  // see this: they run with `host: localhost:3000` on a `localhost:3000` request
  // URL, where `getOrigin(request)` and `new URL(request.url).origin` agree, so
  // a regression to either raw read would pass them unchanged. The stakes are
  // highest on the Slack links, because staff click those in the channel they
  // trust most.
  it("builds the metadata URLs off the trusted origin, ignoring a spoofed Host", async () => {
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CAMP });
    mockAdminRpc.mockResolvedValueOnce({
      data: PENDING_BOOKING,
      error: null,
    });
    mockComputeSinglePaymentAmount.mockResolvedValue(15000);
    mockEnsureStripeProductForProduct.mockResolvedValue(STRIPE_PRODUCT_ID);
    mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/spoofed_host"));

    // Both the request URL and the Host header carry the attacker value, as a
    // genuinely spoofed request would — `createRequest` can't express that,
    // since it pins the URL to localhost.
    const spoofed = new Request(
      "https://evil.com/api/checkout/products/create",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", host: "evil.com" },
        body: JSON.stringify({
          ...VALID_BODY,
          purchaseShape: "single_payment",
        }),
      },
    );
    const res = await POST(spoofed);
    expect(res.status).toBe(200);

    const params = mockStripeSessionCreate.mock.calls[0][0];
    // The canonical origin from NEXT_PUBLIC_SITE_URL, not "evil.com".
    expect(params.metadata.adminProductUrl).toBe(
      `${TRUSTED_ORIGIN}/admin/camps/${PRODUCT_ID}`,
    );
    expect(params.metadata.adminUserUrl).toBe(
      `${TRUSTED_ORIGIN}/admin/users/${CUSTOMER_ID}`,
    );
    expect(params.metadata.shopProductUrl).toBe(
      `${TRUSTED_ORIGIN}/shop/${PRODUCT_ID}`,
    );
    expect(params.success_url).toBe(
      `${TRUSTED_ORIGIN}/shop/confirmation?session_id={CHECKOUT_SESSION_ID}`,
    );
    expect(params.cancel_url).toBe(`${TRUSTED_ORIGIN}/shop/${PRODUCT_ID}`);
  });

  // ── The participant may be the payer ──────────────────────────────
  //
  // A for-parents product lets a customer buy a seat for themselves, which
  // arrives here as `participantId === user.id`. **The route deliberately does
  // not judge that pair**: audience is a property of the product, and the
  // gate lives in `create_booking` where it can be read under the same
  // lock as the capacity check. What the route does keep is the pinning —
  // `p_customer_id` is always the session user, never anything the body says —
  // so the pair the database is asked about is one the caller could not forge.
  describe("participant identity", () => {
    it("forwards a self seat to the RPC with the customer still pinned", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({
        product: FREE_EVENT,
        gamer: { first_name: "Marja" },
      });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(
        createRequest({
          productId: PRODUCT_ID,
          participantId: CUSTOMER_ID,
          purchaseShape: "free",
          currency: "eur",
        }),
      );
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data).toEqual({
        status: "free_confirmed",
        seatId: SEAT_ID,
      });
      expect(mockAdminRpc).toHaveBeenCalledWith("create_booking", {
        p_product_id: PRODUCT_ID,
        p_participant_id: CUSTOMER_ID,
        p_customer_id: CUSTOMER_ID,
        p_purchase_shape: "free",
        p_currency: "eur",
      });
      // Stripe is never reached on a no-charge shape, self seat or not.
      expect(mockStripeSessionCreate).not.toHaveBeenCalled();
    });

    it("still forwards a child seat unchanged", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(
        createRequest({
          productId: PRODUCT_ID,
          participantId: GAMER_ID,
          purchaseShape: "free",
          currency: "eur",
        }),
      );

      expect(res.status).toBe(200);
      expect(mockAdminRpc).toHaveBeenCalledWith("create_booking", {
        p_product_id: PRODUCT_ID,
        p_participant_id: GAMER_ID,
        p_customer_id: CUSTOMER_ID,
        p_purchase_shape: "free",
        p_currency: "eur",
      });
    });

    it("relays the RPC's refusal when the participant is somebody else's adult", async () => {
      // The route forwards the pair and the database refuses it — an unlinked
      // adult is neither the caller nor one of their children. This is the
      // shape a route-side audience check would have hidden: the refusal has to
      // arrive as the RPC's own message, because that message is what the shop
      // renders beside the signup button.
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      const otherAdult = "99999999-9999-9999-9999-999999999999";
      mockAdminRpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "23514",
          message: `customer ${CUSTOMER_ID} is not the parent of participant ${otherAdult}`,
        },
      });

      const res = await POST(
        createRequest({
          productId: PRODUCT_ID,
          participantId: otherAdult,
          purchaseShape: "free",
          currency: "eur",
        }),
      );
      const data = await res.json();

      expect(res.status).toBe(400);
      expect(data.error).toContain("is not the parent of participant");
      // The route asked about the pair rather than pre-judging it.
      expect(mockAdminRpc).toHaveBeenCalledWith(
        "create_booking",
        expect.objectContaining({
          p_participant_id: otherAdult,
          p_customer_id: CUSTOMER_ID,
        }),
      );
      expectLogged(
        "error",
        `[/api/checkout/products/create] 23514: customer ${CUSTOMER_ID} is not the parent of participant ${otherAdult}`,
      );
    });

    it("relays the RPC's audience refusal on a gamers-only product", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "23514",
          message: "this product is not open to parents",
        },
      });

      const res = await POST(
        createRequest({
          productId: PRODUCT_ID,
          participantId: CUSTOMER_ID,
          purchaseShape: "free",
          currency: "eur",
        }),
      );
      const data = await res.json();

      expect(res.status).toBe(400);
      expect(data.error).toBe("this product is not open to parents");
      expectLogged("error", "[/api/checkout/products/create] 23514: this product is not open to parents");
    });

    it("names the payer in the Stripe subscription description on a self seat", async () => {
      // The description is what the parent reads in the hosted portal when
      // deciding which sub to cancel, so a seat they hold themselves has to
      // carry their own name there like any child's does.
      mockAuthenticatedCustomer();
      mockAdmin({ product: PAID_CLUB, gamer: { first_name: "Marja" } });
      mockAdminRpc.mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
      mockGetOrCreateSubscriptionPrice.mockResolvedValue({
        product_id: PRODUCT_ID,
        currency: "eur",
        stripe_price_id: STRIPE_PRICE_ID,
        unit_amount_cents: 3900,
      });
      mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_self"));

      await POST(createRequest({ ...VALID_BODY, participantId: CUSTOMER_ID }));

      const params = mockStripeSessionCreate.mock.calls[0][0];
      expect(params.subscription_data.description).toBe("Test Club — Marja");
    });
  });

  // ── The product read both branches are built from ─────────────────

  it("hands the subscription price helper the row it already read", async () => {
    // One read is the single source for everything Stripe is told: the Stripe
    // Product's name, tax code and metadata, and the purchase snapshot on the
    // subscription. Two reads could disagree.
    mockAuthenticatedCustomer();
    mockAdmin({ product: PAID_CLUB });
    mockAdminRpc.mockResolvedValueOnce({
      data: PENDING_BOOKING,
      error: null,
    });
    mockGetOrCreateSubscriptionPrice.mockResolvedValue({
      product_id: PRODUCT_ID,
      currency: "eur",
      stripe_price_id: STRIPE_PRICE_ID,
      unit_amount_cents: 5000,
    });
    mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_sub"));

    await POST(createRequest(VALID_BODY));

    expect(mockGetOrCreateSubscriptionPrice).toHaveBeenCalledWith(
      expect.anything(),
      PAID_CLUB,
      "eur",
    );
  });

  // ── The confirmation mail ─────────────────────────────────────────
  //
  // Only the two outcomes that activate a seat *here* send from this route. A
  // paid signup writes nothing yet — the seat is started from the
  // Stripe webhook once the money lands — so its confirmation is that webhook's
  // to send, and a mail from here would be confirming a purchase that has not
  // happened.

  describe("no-charge signups confirm themselves by email", () => {
    function freeSignupRequest() {
      return createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
      });
    }

    it("mails the customer when a free signup activates", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(freeSignupRequest());

      expect(res.status).toBe(200);
      // Both handed to the post-response hook, not awaited inside the answer:
      // the mail, and the enrolment conversion beside it.
      expect(deferred).toHaveLength(2);
      await settleDeferred();
      expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
      const sent = mockSendTransactionalEmail.mock.calls[0][0];
      // The payer's inbox, and only the payer's: the fixture child signs in by
      // switching from the parent, so their profile address is the synthetic
      // handle no inbox answers and no copy is composed for them. The child who
      // does hold a mailbox is two tests below.
      expect(sent.toEmail).toBe("parent@example.test");
      expect(sent.replyToEmail).toBe("help@sog.gg");
      expect(sent.subject).toContain(GAMER_FIRST_NAME);
      expect(sent.htmlContent).toContain(">Price</td>");
      expect(sent.htmlContent).toContain("Free");
      // The trusted origin — here the localhost the request really came from,
      // which `getOrigin` accepts outside production.
      expect(sent.htmlContent).toContain("http://localhost:3000/parent");
    });

    it("builds the My SOG link off the trusted origin, ignoring a spoofed Host", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      await POST(
        createRequest(
          {
            productId: PRODUCT_ID,
            participantId: GAMER_ID,
            purchaseShape: "free",
            currency: "eur",
          },
          { host: "evil.com", origin: "https://evil.com" },
        ),
      );
      await settleDeferred();

      const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
      expect(htmlContent).toContain(`${SITE_ORIGIN}/parent`);
      expect(htmlContent).not.toContain("evil.com");
    });

    // A municipality registration says who bears the cost rather than "Free":
    // some municipalities charge families a small fee of their own, so a "Free"
    // here contradicts what the family was told by their own council. This
    // asserts the negative too — the free-mode wording must not reach a
    // municipality mail.
    it("mails the external-mode confirmation for a municipality registration", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: MUNI_CLUB });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "external_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(
        createRequest({
          productId: PRODUCT_ID,
          participantId: GAMER_ID,
          purchaseShape: "external",
          currency: "eur",
        }),
      );

      expect(res.status).toBe(200);
      expect(deferred).toHaveLength(1);
      await settleDeferred();
      expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
      const sent = mockSendTransactionalEmail.mock.calls[0][0];
      expect(sent.toEmail).toBe("parent@example.test");
      expect(sent.htmlContent).toContain("Paid for by your municipality");
      expect(sent.htmlContent).not.toContain(">Free<");
      expect(sent.htmlContent).not.toContain("nothing to pay for this one");
    });

    it("speaks in the second person when the parent took the seat themselves", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(
        createRequest({
          productId: PRODUCT_ID,
          // The seat is the payer's own — the same test the confirmation page
          // makes on the row, made here from the ids.
          participantId: CUSTOMER_ID,
          purchaseShape: "free",
          currency: "eur",
        }),
      );

      expect(res.status).toBe(200);
      await settleDeferred();
      const { subject } = mockSendTransactionalEmail.mock.calls[0][0];
      expect(subject).toContain("You are");
      expect(subject).not.toContain(GAMER_FIRST_NAME);
    });

    /**
     * **The child's copy, and the file both copies carry.** A gamer whose
     * sign-in is their own email address receives their own render beside the
     * parent's, and the calendar entry goes in it: a child with a mailbox has a
     * calendar, and the sessions in it are theirs. It is one calendar object —
     * the identifier is the seat's — addressed to each reader in turn, which is
     * what lets a client offer each of them the RSVP.
     *
     * This is the one test in the file that gives the product a schedule; every
     * other render here is about who receives the mail and in what voice, and a
     * fixture schedule would drag a document nobody asserts on into all of them.
     */
    it("mails the child their own copy, with the same invite.ics and no price", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({
        product: FREE_CLUB,
        scheduleSlots: [{ weekday: 0, start_time: "16:00:00", duration_minutes: 60 }],
        gamerContact: { email: "aino@example.test", locale: "en", sign_in: "email" },
      });
      // The plan the database would answer for that slot over the span the
      // send reads, off the real clock like the send itself: every Monday.
      const span = invitationPlanWindow({
        now: new Date(),
        timezone: FREE_CLUB.timezone,
        endDate: FREE_CLUB.end_date,
      });
      mockPlannedSessions.mockResolvedValue({
        data: planRows(
          planSessions({
            slots: [{ weekday: 0, startTime: "16:00", durationMinutes: 60 }],
            startDate: span.from,
            endDate: span.to,
            timezone: FREE_CLUB.timezone,
          }),
        ),
        error: null,
      });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(freeSignupRequest());

      expect(res.status).toBe(200);
      await settleDeferred();
      expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(2);
      const [parent, child] = mockSendTransactionalEmail.mock.calls.map(([options]) => options);

      // The parent's, unchanged: their address, their root, the price row.
      expect(parent.toEmail).toBe("parent@example.test");
      expect(parent.htmlContent).toContain("http://localhost:3000/parent");
      expect(parent.htmlContent).toContain(">Price</td>");

      // The child's: their own address, their own root, no price at all.
      expect(child.toEmail).toBe("aino@example.test");
      expect(child.htmlContent).toContain("http://localhost:3000/gamer");
      expect(child.htmlContent).not.toContain("/parent");
      expect(child.htmlContent).not.toContain(">Price</td>");
      expect(child.replyToEmail).toBe("help@sog.gg");

      // One calendar object, in both inboxes, under the seat's own identifier —
      // and each document naming its own reader as the attendee.
      for (const sent of [parent, child]) {
        expect(sent.attachments?.[0].name).toBe("invite.ics");
        expect(sent.attachments?.[0].text).toContain(`UID:${SEAT_ID}@sogverse`);
      }
      expect(parent.attachments[0].text).toContain("parent@example.test");
      expect(child.attachments[0].text).toContain("aino@example.test");
      expect(child.attachments[0].text).not.toContain("parent@example.test");
    });

    it("mails the parent alone for a child who signs in with a username", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({
        product: FREE_EVENT,
        gamerContact: {
          email: "aino@gamer.sogverse.internal",
          locale: "en",
          sign_in: "username",
        },
      });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      await POST(freeSignupRequest());
      await settleDeferred();

      expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
      expect(mockSendTransactionalEmail.mock.calls[0][0].toEmail).toBe("parent@example.test");
    });

    it("sends nothing when the product is full", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "full" },
        error: null,
      });

      const res = await POST(freeSignupRequest());

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "full" });
      // Nothing was even deferred, so no mail can arrive later either.
      expect(deferred).toHaveLength(0);
      expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    });

    it("sends nothing on a paid signup — the webhook confirms that one", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: PAID_CLUB });
      mockAdminRpc.mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
      mockGetOrCreateSubscriptionPrice.mockResolvedValue({
        product_id: PRODUCT_ID,
        currency: "eur",
        stripe_price_id: STRIPE_PRICE_ID,
        unit_amount_cents: 5000,
      });
      mockStripeSessionCreate.mockResolvedValue(createdSession("https://checkout.stripe.com/c/test_sub"));

      const res = await POST(createRequest(VALID_BODY));

      expect(res.status).toBe(200);
      // Nothing deferred at all: the seat does not exist yet, so there is
      // nothing to confirm, and the checkout start is the browser's to report.
      expect(deferred).toHaveLength(0);
      await settleDeferred();
      expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    });

    it("still confirms the signup when the send throws", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });
      mockSendTransactionalEmail.mockRejectedValue(new Error("Brevo 502"));

      const res = await POST(freeSignupRequest());

      // The seat is the outcome the parent asked for and the RPC already
      // committed it; a Brevo outage must not present as a failed signup.
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        status: "free_confirmed",
        seatId: SEAT_ID,
      });
      // The helper swallows its own failure, so the deferred work settles rather
      // than rejecting — which is what makes it safe to hand to `after()` at all.
      await expect(settleDeferred()).resolves.toBeUndefined();
      expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
      expectLogged("error", /\[product-confirmation email\] send failed[\s\S]*Brevo 502/);
    });
  });

  // ── Trials: one session, booked by date ───────────────────────────

  describe("a trial booking", () => {
    const SESSION_DATE = "2026-12-16";

    function trialBooking(extra: Record<string, unknown> = {}) {
      return createRequest({
        productId: PRODUCT_ID,
        participantId: GAMER_ID,
        purchaseShape: "free",
        currency: "eur",
        sessionDate: SESSION_DATE,
        ...extra,
      });
    }

    it("passes the chosen session to the RPC and confirms the seat", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_TRIAL });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      const res = await POST(trialBooking());

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "free_confirmed", seatId: SEAT_ID });
      expect(mockAdminRpc).toHaveBeenCalledWith("create_booking", {
        p_product_id: PRODUCT_ID,
        p_participant_id: GAMER_ID,
        p_customer_id: CUSTOMER_ID,
        p_purchase_shape: "free",
        p_currency: "eur",
        p_session_date: SESSION_DATE,
      });
    });

    it("refuses a trial booked with no session, with a code, before the RPC", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_TRIAL });

      const res = await POST(trialBooking({ sessionDate: undefined }));
      const data = await res.json();

      expect(res.status).toBe(400);
      expect(data.code).toBe("trial_session_required");
      expect(mockAdminRpc).not.toHaveBeenCalled();
      expectLogged("error", "[/api/checkout/products/create] A trial booking names the session it is for");
    });

    it("refuses a session date that is not a calendar date", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_TRIAL });

      for (const sessionDate of ["2026-12-32", "16.12.2026", "2026-12-16T16:00"]) {
        const res = await POST(trialBooking({ sessionDate }));
        expect(res.status).toBe(400);
      }
      expect(mockAdminRpc).not.toHaveBeenCalled();
    });

    it("sends no session for any other product", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });

      await POST(trialBooking({ sessionDate: undefined }));

      expect(mockAdminRpc.mock.calls[0][1]).not.toHaveProperty("p_session_date");
    });

    // The database says each of these about a product id and a date; the
    // parent is answered with a code the panel puts in their words, and none
    // of the database's sentence reaches the wire.
    it.each([
      [
        "no session that day",
        "23514",
        `product ${PRODUCT_ID} has no session planned on ${SESSION_DATE}`,
        400,
        "trial_no_session",
      ],
      [
        "a session already over",
        "23514",
        `the session of trial ${PRODUCT_ID} on ${SESSION_DATE} has already ended`,
        400,
        "trial_session_ended",
      ],
      [
        "a session beyond the horizon",
        "23514",
        `the session of trial ${PRODUCT_ID} on ${SESSION_DATE} is beyond the booking horizon`,
        400,
        "trial_session_beyond_horizon",
      ],
      [
        "a cancelled session",
        "23514",
        `the session of trial ${PRODUCT_ID} on ${SESSION_DATE} is cancelled`,
        400,
        "trial_session_cancelled",
      ],
      [
        "a trial already attended",
        "23514",
        `participant ${GAMER_ID} has already attended trial ${PRODUCT_ID}`,
        400,
        "trial_already_attended",
      ],
      [
        "an earlier session still unmarked",
        "23514",
        `participant ${GAMER_ID} has an earlier session of trial ${PRODUCT_ID} with no attendance mark yet`,
        409,
        "trial_previous_session_unmarked",
      ],
      [
        "a session already booked",
        "23505",
        `gamer ${GAMER_ID} already holds a seat on this product`,
        409,
        "trial_already_booked",
      ],
    ])("answers %s with its code", async (_label, sqlstate, message, status, code) => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_TRIAL });
      mockAdminRpc.mockResolvedValueOnce({
        data: null,
        error: { code: sqlstate, message },
      });

      const res = await POST(trialBooking());
      const data = await res.json();

      expect(res.status).toBe(status);
      expect(data.code).toBe(code);
      expect(data.error).not.toContain(PRODUCT_ID);
      expect(data.error).not.toContain(GAMER_ID);
      expectLogged("error", `[/api/checkout/products/create] ${data.error}`);
    });

    it("leaves the same refusal on any other product as the database wrote it", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_EVENT });
      const message = `gamer ${GAMER_ID} already holds a seat on this product`;
      mockAdminRpc.mockResolvedValueOnce({
        data: null,
        error: { code: "23505", message },
      });

      const res = await POST(trialBooking({ sessionDate: undefined }));
      const data = await res.json();

      expect(res.status).toBe(409);
      expect(data.error).toBe(message);
      expect(data.code).not.toBe("trial_already_booked");
      expectLogged("error", `[/api/checkout/products/create] 23505: ${message}`);
    });

    // A free trial is not a registration for the thing itself, so it is reported as a trial started and never as an enrolment.
    it("reports a trial started, under the panel's id, instead of an enrolment", async () => {
      mockAuthenticatedCustomer();
      mockAdmin({ product: FREE_TRIAL });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });
      const eventId = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";

      await POST(trialBooking({ eventId }));
      await settleDeferred();

      expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
      const [, conversion, account] = mockReportAdConversion.mock.calls[0];
      expect(account).toEqual(parentAccount());
      expect(conversion).toEqual({
        event: "start_trial",
        product: {
          meta: {
            content_ids: [PRODUCT_ID],
            content_type: "product",
            content_name: "Test Club",
            content_category: "minecraft_java",
            value: 0,
            currency: "EUR",
          },
          reddit: {
            products: [
              { id: PRODUCT_ID, name: "Test Club", category: "minecraft_java" },
            ],
            itemCount: 1,
            value: 0,
            currency: "EUR",
          },
        },
        sourcePath: `/shop/${PRODUCT_ID}`,
        eventId,
      });
    });
  });
});

// ── What the seat records beyond who and what ───────────────────────
//
// Two answers ride the booking onto the seat: the attribution cookie's UTM tag,
// written only under marketing cookie consent read off THIS request (src/lib/utm.ts), and
// the parent's answer to the product's School of Gaming mailing box — true,
// false, or absent when the panel did not ask. A free or external seat takes
// them straight into create_booking; a paid one carries them on the
// Checkout Session for the webhook.

describe("POST /api/checkout/products/create — the seat answers", () => {
  const TAG = attributionCookie({
    source: "lynx",
    medium: "email",
    campaign: "lynx-summer-a",
    content: "hero",
    term: "minecraft",
  });

  const UTM_ARGS = [
    "p_utm_source",
    "p_utm_medium",
    "p_utm_campaign",
    "p_utm_content",
    "p_utm_term",
  ];

  function consentCookie(purposes: { analytics: boolean; marketing: boolean }): string {
    const value = serialiseConsent(
      consentForPurposes(purposes, new Date("2026-10-01T10:00:00Z")),
    );
    return `${CONSENT_COOKIE_NAME}=${encodeURIComponent(value)}`;
  }

  function requestWith(body: unknown, cookie?: string): Request {
    return new Request("http://localhost:3000/api/checkout/products/create", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        origin: "http://localhost:3000",
        host: "localhost:3000",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  const FREE_BODY = {
    productId: PRODUCT_ID,
    participantId: GAMER_ID,
    purchaseShape: "free",
    currency: "eur",
  };

  function rpcArgs(): Record<string, unknown> {
    const call = mockAdminRpc.mock.calls.find(
      ([name]) => name === "create_booking",
    );
    if (!call) throw new Error("create_booking was not called");
    const args: Record<string, unknown> = call[1];
    return args;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    deferred.length = 0;
    mockGetOrCreateStripeCustomer.mockResolvedValue(STRIPE_CUSTOMER_ID);
    mockEnsureStripeProductForProduct.mockResolvedValue(STRIPE_PRODUCT_ID);
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "msg-1" });
    mockPlannedSessions.mockResolvedValue({ data: [], error: null });
    mockAuthenticatedCustomer();
  });

  afterEach(settleDeferred);

  function freeSeat(): void {
    mockAdmin({ product: FREE_EVENT });
    mockAdminRpc.mockResolvedValueOnce({
      data: { kind: "free_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
      error: null,
    });
  }

  describe("the School of Gaming box", () => {
    it("stores a ticked box as true", async () => {
      freeSeat();
      const res = await POST(
        requestWith({ ...FREE_BODY, schoolOfGamingMarketingOptIn: true }),
      );
      expect(res.status).toBe(200);
      expect(rpcArgs().p_school_of_gaming_marketing_opt_in).toBe(true);
    });

    it("stores a box shown and left unticked as false", async () => {
      freeSeat();
      await POST(
        requestWith({ ...FREE_BODY, schoolOfGamingMarketingOptIn: false }),
      );
      expect(rpcArgs().p_school_of_gaming_marketing_opt_in).toBe(false);
    });

    it("leaves the argument out when the product did not ask, so the seat stores NULL", async () => {
      freeSeat();
      await POST(requestWith(FREE_BODY));
      expect(rpcArgs()).not.toHaveProperty("p_school_of_gaming_marketing_opt_in");
    });

    it("needs no marketing cookie: the box is the parent's own answer", async () => {
      freeSeat();
      await POST(
        requestWith(
          { ...FREE_BODY, schoolOfGamingMarketingOptIn: true },
          consentCookie({ analytics: false, marketing: false }),
        ),
      );
      expect(rpcArgs().p_school_of_gaming_marketing_opt_in).toBe(true);
    });

    it("stores it on a municipality registration too", async () => {
      mockAdmin({ product: MUNI_CLUB });
      mockAdminRpc.mockResolvedValueOnce({
        data: { kind: "external_active", seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID },
        error: null,
      });
      await POST(
        requestWith({
          ...FREE_BODY,
          purchaseShape: "external",
          schoolOfGamingMarketingOptIn: true,
        }),
      );
      expect(rpcArgs().p_school_of_gaming_marketing_opt_in).toBe(true);
    });

    it("refuses a value that is not a boolean", async () => {
      // No RPC answer queued: the body is refused before the RPC is reached,
      // and a queued answer would leak into the next case.
      mockAdmin({ product: FREE_EVENT });
      const res = await POST(
        requestWith({ ...FREE_BODY, schoolOfGamingMarketingOptIn: "yes" }),
      );
      expect(res.status).toBe(400);
      expect(mockAdminRpc).not.toHaveBeenCalled();
    });
  });

  describe("the UTM tag, gated on marketing cookie consent", () => {
    it("stores the attribution cookie's tag when the request's cookie grants marketing", async () => {
      freeSeat();
      await POST(
        requestWith(
          FREE_BODY,
          `${consentCookie({ analytics: false, marketing: true })}; ${TAG}`,
        ),
      );
      expect(rpcArgs()).toMatchObject({
        p_utm_source: "lynx",
        p_utm_medium: "email",
        p_utm_campaign: "lynx-summer-a",
        p_utm_content: "hero",
        p_utm_term: "minecraft",
      });
    });

    it("stores nothing when there is no consent cookie at all", async () => {
      freeSeat();
      await POST(requestWith(FREE_BODY, TAG));
      for (const key of UTM_ARGS) expect(rpcArgs()).not.toHaveProperty(key);
    });

    it("stores nothing under analytics-only consent", async () => {
      freeSeat();
      await POST(
        requestWith(
          FREE_BODY,
          `${consentCookie({ analytics: true, marketing: false })}; ${TAG}`,
        ),
      );
      for (const key of UTM_ARGS) expect(rpcArgs()).not.toHaveProperty(key);
    });

    it("empties a part the sanitiser refuses and keeps the rest, the tag whole", async () => {
      freeSeat();
      await POST(
        requestWith(
          FREE_BODY,
          `${consentCookie({ analytics: false, marketing: true })}; ${attributionCookie({
            source: "=HYPERLINK()",
            campaign: "lynx-summer-a",
          })}`,
        ),
      );
      expect(rpcArgs()).toMatchObject({
        p_utm_source: "",
        p_utm_medium: "",
        p_utm_campaign: "lynx-summer-a",
        p_utm_content: "",
        p_utm_term: "",
      });
    });

    it("strips a utm field an old bundle still posts, rather than refusing the booking", async () => {
      freeSeat();
      const res = await POST(
        requestWith(
          { ...FREE_BODY, utm: { campaign: "from-an-old-bundle" } },
          consentCookie({ analytics: false, marketing: true }),
        ),
      );
      expect(res.status).toBe(200);
      // Consented with no cookie tag: a tag of five empty parts, never the body's.
      for (const key of UTM_ARGS) expect(rpcArgs()[key]).toBe("");
    });
  });

  // The answers go to the booking and nowhere else: Stripe is told neither.
  describe("a paid seat keeps them off Stripe", () => {
    function paidClub(): void {
      mockAdmin({ product: PAID_CLUB });
      mockAdminRpc.mockResolvedValueOnce({
        data: PENDING_BOOKING,
        error: null,
      });
      mockGetOrCreateSubscriptionPrice.mockResolvedValue({
        product_id: PRODUCT_ID,
        currency: "eur",
        stripe_price_id: STRIPE_PRICE_ID,
        unit_amount_cents: 5000,
      });
      mockStripeSessionCreate.mockResolvedValue(
        createdSession("https://checkout.stripe.com/c/test_sub"),
      );
    }

    // The case the cookie exists for: a parent lands from a campaign, signs in on
    // a full reload that loses everything held in memory, and books. The body
    // says nothing about the tag, as a panel's after a reload does not.
    it("hands the cookie's tag and the answer to the booking, and writes neither onto any Stripe object", async () => {
      paidClub();
      const res = await POST(
        requestWith(
          { ...VALID_BODY, schoolOfGamingMarketingOptIn: false },
          `${consentCookie({ analytics: false, marketing: true })}; ${TAG}`,
        ),
      );
      expect(res.status).toBe(200);
      expect(rpcArgs()).toMatchObject({
        p_utm_source: "lynx",
        p_utm_campaign: "lynx-summer-a",
        p_school_of_gaming_marketing_opt_in: false,
      });

      const params = mockStripeSessionCreate.mock.calls[0][0];
      const sent = JSON.stringify(params);
      expect(sent).not.toContain("lynx");
      expect(sent).not.toContain("schoolOfGamingMarketingOptIn");
    });

    it("carries no tag after that reload without marketing consent", async () => {
      paidClub();
      await POST(requestWith(VALID_BODY, TAG));
      for (const key of UTM_ARGS) expect(rpcArgs()).not.toHaveProperty(key);
    });
  });
});
