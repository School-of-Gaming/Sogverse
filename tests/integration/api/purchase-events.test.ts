import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectLogged } from "../../helpers/console";
import { NextResponse } from "next/server";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { CONSENT_COOKIE_NAME, serialiseConsent } from "@/lib/consent";
import {
  advertisedProductDetails,
  purchasedProductDetails,
} from "@/lib/marketing-events";

/**
 * ============================================================================
 * POST /api/purchase-events — a paid seat reported as a purchase, once.
 * ============================================================================
 *
 * The reporters are their own suites' subject; here, mocked at the fan-out,
 * only which conversions the route hands over, under which ids and whose
 * account, with what amount, and that the booking's claim is taken only when a
 * report may follow and only once.
 */

const { stripeMock } = await vi.hoisted(async () => ({
  stripeMock: (await import("../../mocks/stripe")).createStripeMock(),
}));
vi.mock("stripe", async () =>
  (await import("../../mocks/stripe")).stripeModuleMock(stripeMock),
);

vi.mock("next/server", async (importOriginal) =>
  (await import("../../mocks/next-after")).nextServerWithImmediateAfter(
    importOriginal,
  ),
);

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockReportAdConversion = vi.fn();
vi.mock("@/lib/ad-conversions.server", () => ({
  reportAdConversion: (...args: unknown[]) => mockReportAdConversion(...args),
}));

const PARENT_ACCOUNT = {
  id: "11111111-1111-1111-1111-111111111111",
  email: "parent@example.test",
  phone: "358401234567",
  firstName: "Marja",
  lastName: "Virtanen",
  city: "Espoo",
  countryCode: "FI",
};
const mockReadAdProfile = vi.fn();
vi.mock("@/lib/ad-account.server", () => ({
  readAdProfile: (...args: unknown[]) => mockReadAdProfile(...args),
}));

// The booking read is the service's own subject (its db test); here only what
// the route asks it and does with its answer.
const mockGetConfirmation = vi.fn();
vi.mock("@/services/enrollments/enrollments.service", () => ({
  EnrollmentsService: class {
    constructor(readonly client: unknown) {}
    getConfirmationByCheckoutSession(id: string) {
      return mockGetConfirmation(this.client, id);
    }
  },
}));

/** The claim and the product read, both on the service role. */
const mockClaim = vi.fn();
const mockProductRead = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table === "bookings") {
        return {
          update: (values: unknown) => ({
            eq: (column: string, id: string) => ({
              is: (unclaimedColumn: string, unclaimed: null) => ({
                select: () =>
                  mockClaim({ values, column, id, unclaimedColumn, unclaimed }),
              }),
            }),
          }),
        };
      }
      if (table === "products") {
        return {
          select: () => ({
            eq: (_column: string, id: string) => ({
              single: () => mockProductRead(id),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import { POST } from "@/app/api/purchase-events/route";
import { settleAfter } from "../../mocks/next-after";

const CUSTOMER_ID = PARENT_ACCOUNT.id;
const PRODUCT_ID = "22222222-2222-2222-2222-222222222222";
const BOOKING_ID = "55555555-5555-4555-8555-555555555555";
const SEAT_ID = "44444444-4444-4444-8444-444444444444";
const SESSION_ID = "cs_test_abc123";
/** The Finnish confirmation page, as the address bar holds it. */
const PAGE = `/fi/kauppa/vahvistus?session_id=${SESSION_ID}`;

const USER_CLIENT = { marker: "the caller's own client" };

const PAID_CLUB = {
  id: PRODUCT_ID,
  product_type: "consumer_club" as const,
  billing_mode: "paid" as const,
  topic: "roblox_studio" as const,
  product_translations: [{ locale: "en", name: "Roblox Studio Club" }],
  product_prices: [{ currency: "eur", price_cents: 4900 }],
};

const SETTLED = {
  state: "settled",
  bookingId: BOOKING_ID,
  currency: "eur",
  confirmation: {
    seatId: SEAT_ID,
    status: "active",
    productId: PRODUCT_ID,
    customerId: CUSTOMER_ID,
    participantName: "Aino",
    isSelfSeat: false,
  },
};

/** A discounted first month, below the club's listed €49. */
const DISCOUNTED_FIRST_MONTH_CENTS = 900;

/** The completed Checkout Session, as far as the route reads it. */
function checkoutSession(amountTotal: number | null, currency = "eur") {
  return { id: SESSION_ID, status: "complete", currency, amount_total: amountTotal };
}

function consentCookie(marketing: boolean): string {
  const value = encodeURIComponent(
    serialiseConsent({
      analytics: true,
      marketing,
      decidedAt: "2026-09-03T10:15:00.000Z",
    }),
  );
  return `${CONSENT_COOKIE_NAME}=${value}`;
}

function post(
  body: unknown,
  { marketing = true }: { marketing?: boolean } = {},
): Request {
  return new Request(`${SITE_ORIGIN}/api/purchase-events`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: consentCookie(marketing),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function send(body: unknown, options?: { marketing?: boolean }) {
  const response = await POST(post(body, options));
  await settleAfter();
  return response;
}

const BODY = { checkoutSessionId: SESSION_ID, pagePath: PAGE };

function asCustomer() {
  mockRequireRole.mockResolvedValue({
    user: { id: CUSTOMER_ID },
    profile: { id: CUSTOMER_ID, role: "customer" },
    supabase: USER_CLIENT,
  });
}

beforeEach(() => {
  mockRequireRole.mockReset();
  mockReportAdConversion.mockReset().mockResolvedValue(undefined);
  mockReadAdProfile
    .mockReset()
    .mockResolvedValue({ role: "customer", account: PARENT_ACCOUNT });
  mockGetConfirmation.mockReset().mockResolvedValue(SETTLED);
  mockClaim.mockReset().mockResolvedValue({ data: [{ id: BOOKING_ID }], error: null });
  mockProductRead.mockReset().mockResolvedValue({ data: PAID_CLUB, error: null });
  stripeMock.checkout.sessions.retrieve.mockReset().mockResolvedValue(
    checkoutSession(DISCOUNTED_FIRST_MONTH_CENTS),
  );
  asCustomer();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/purchase-events — the gate", () => {
  it("refuses an unauthenticated caller", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const response = await send(BODY);

    expect(response.status).toBe(401);
    expect(mockClaim).not.toHaveBeenCalled();
  });

  it("refuses anyone but a customer", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    );

    const response = await send(BODY);

    expect(response.status).toBe(403);
    expect(mockRequireRole).toHaveBeenCalledWith(
      "customer",
      expect.anything(),
    );
    expect(mockClaim).not.toHaveBeenCalled();
  });

  it.each([
    ["a body that is not JSON", "{nope"],
    ["no session id", { pagePath: PAGE }],
    ["no page", { checkoutSessionId: SESSION_ID }],
  ])("refuses %s, claiming nothing", async (_case, body) => {
    const response = await send(body);

    expect(response.status).toBe(400);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockReportAdConversion).not.toHaveBeenCalled();
  });

  it.each([
    ["another page", { ...BODY, pagePath: `/fi/kauppa?session_id=${SESSION_ID}` }],
    [
      "another checkout's confirmation page",
      { ...BODY, pagePath: "/fi/kauppa/vahvistus?session_id=cs_test_other" },
    ],
    [
      "a page that is not in canonical form",
      { ...BODY, pagePath: `/fi/kauppa/../kauppa/vahvistus?session_id=${SESSION_ID}` },
    ],
  ])("refuses %s, claiming nothing", async (_case, body) => {
    const response = await send(body);

    expect(response.status).toBe(400);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockReportAdConversion).not.toHaveBeenCalled();
    expectLogged("error", "[/api/purchase-events] The page is not this checkout's confirmation");
  });

  it("claims nothing without marketing consent, so a later visit with it can still report", async () => {
    const response = await send(BODY, { marketing: false });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ claimed: false });
    expect(mockGetConfirmation).not.toHaveBeenCalled();
    expect(stripeMock.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockReportAdConversion).not.toHaveBeenCalled();
  });

  it("finds nothing for a session id that is someone else's or unknown", async () => {
    mockGetConfirmation.mockResolvedValue(null);

    const response = await send(BODY);

    expect(response.status).toBe(404);
    // Read on the caller's own session, which is what scopes it to them.
    expect(mockGetConfirmation).toHaveBeenCalledWith(USER_CLIENT, SESSION_ID);
    expect(mockClaim).not.toHaveBeenCalled();
    expectLogged("error", "[/api/purchase-events] Booking not found");
  });

  it.each([["pending"], ["duplicate"], ["seat_gone"]])(
    "claims nothing for a %s booking",
    async (state) => {
      mockGetConfirmation.mockResolvedValue({ state });

      const response = await send(BODY);

      expect(await response.json()).toEqual({ claimed: false });
      expect(stripeMock.checkout.sessions.retrieve).not.toHaveBeenCalled();
      expect(mockClaim).not.toHaveBeenCalled();
      expect(mockReportAdConversion).not.toHaveBeenCalled();
    },
  );

  it("leaves the booking unclaimed when Stripe cannot be read, so a reload can report it", async () => {
    stripeMock.checkout.sessions.retrieve.mockRejectedValue(
      new Error("Stripe is unreachable"),
    );

    const response = await send(BODY);

    expect(response.status).toBe(500);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockReportAdConversion).not.toHaveBeenCalled();
    expectLogged("error", "[/api/purchase-events] unhandled failure: Error: Stripe is unreachable");
  });

  it("refuses a Session that states no total, claiming nothing", async () => {
    stripeMock.checkout.sessions.retrieve.mockResolvedValue(checkoutSession(null));

    const response = await send(BODY);

    expect(response.status).toBe(500);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockReportAdConversion).not.toHaveBeenCalled();
    expectLogged("error", `Checkout Session ${SESSION_ID} states no total`);
  });

  it("refuses a Session whose total is not in the booking's currency, claiming nothing", async () => {
    stripeMock.checkout.sessions.retrieve.mockResolvedValue(
      checkoutSession(68_000, "sek"),
    );

    const response = await send(BODY);

    expect(response.status).toBe(500);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockReportAdConversion).not.toHaveBeenCalled();
    expectLogged(
      "error",
      `Checkout Session ${SESSION_ID} states its total in sek, not the booking's eur`,
    );
  });
});

describe("POST /api/purchase-events — the report", () => {
  it("claims the booking and reports the amount charged as the purchase, and the registration, under derived ids", async () => {
    const response = await send(BODY);

    expect(response.status).toBe(200);
    // The amount Stripe charged, answered for the browser's push.
    expect(await response.json()).toEqual({
      claimed: true,
      purchase: { value: 9, currency: "EUR" },
    });
    expect(stripeMock.checkout.sessions.retrieve).toHaveBeenCalledWith(SESSION_ID);

    // Only an unclaimed booking, by its own id.
    expect(mockClaim).toHaveBeenCalledTimes(1);
    expect(mockClaim).toHaveBeenCalledWith({
      values: { ad_purchase_reported_at: expect.any(String) },
      column: "id",
      id: BOOKING_ID,
      unclaimedColumn: "ad_purchase_reported_at",
      unclaimed: null,
    });

    const details = advertisedProductDetails(PAID_CLUB, "eur");
    expect(mockProductRead).toHaveBeenCalledWith(PRODUCT_ID);
    expect(mockReadAdProfile).toHaveBeenCalledWith(USER_CLIENT, CUSTOMER_ID);
    expect(mockReportAdConversion).toHaveBeenCalledTimes(2);
    expect(mockReportAdConversion).toHaveBeenCalledWith(
      expect.any(Request),
      {
        event: "purchase",
        product: purchasedProductDetails(details, { value: 9, currency: "EUR" }),
        sourcePath: PAGE,
        eventId: BOOKING_ID,
      },
      PARENT_ACCOUNT,
    );
    // What was charged, not the listed €49, on both platforms.
    expect(mockReportAdConversion).toHaveBeenCalledWith(
      expect.any(Request),
      expect.objectContaining({
        event: "purchase",
        product: {
          meta: expect.objectContaining({ value: 9, currency: "EUR" }),
          reddit: expect.objectContaining({ value: 9, currency: "EUR" }),
        },
      }),
      PARENT_ACCOUNT,
    );
    expect(mockReportAdConversion).toHaveBeenCalledWith(
      expect.any(Request),
      {
        event: "enrolment",
        outcome: "enrolled",
        product: details,
        sourcePath: PAGE,
        eventId: SEAT_ID,
      },
      PARENT_ACCOUNT,
    );
    // The enrolment describes the product at its listed price, per month for
    // a club, in the booking's currency.
    expect(details.meta).toMatchObject({ value: 49, currency: "EUR" });
  });

  it("reports nothing to a second request, whose claim finds the booking taken", async () => {
    mockClaim.mockResolvedValue({ data: [], error: null });

    const response = await send(BODY);

    expect(await response.json()).toEqual({ claimed: false });
    expect(mockReportAdConversion).not.toHaveBeenCalled();
  });

  it.each([
    ["a municipality club", { product_type: "municipality_club" as const }],
    ["an externally invoiced product", { billing_mode: "external_contract" as const }],
  ])("claims %s and reports it to nobody", async (_case, override) => {
    mockProductRead.mockResolvedValue({
      data: { ...PAID_CLUB, ...override },
      error: null,
    });

    const response = await send(BODY);

    expect(await response.json()).toEqual({
      claimed: true,
      purchase: { value: 9, currency: "EUR" },
    });
    expect(mockClaim).toHaveBeenCalledTimes(1);
    expect(mockReportAdConversion).not.toHaveBeenCalled();
  });

  it("claims a checkout that charged nothing and reports it as the registration alone", async () => {
    // A 100% code, or a club bought before it starts: Checkout completes at €0.
    stripeMock.checkout.sessions.retrieve.mockResolvedValue(checkoutSession(0));

    const response = await send(BODY);

    expect(await response.json()).toEqual({ claimed: true, purchase: null });
    expect(mockClaim).toHaveBeenCalledTimes(1);
    expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
    expect(mockReportAdConversion).toHaveBeenCalledWith(
      expect.any(Request),
      {
        event: "enrolment",
        outcome: "enrolled",
        product: advertisedProductDetails(PAID_CLUB, "eur"),
        sourcePath: PAGE,
        eventId: SEAT_ID,
      },
      PARENT_ACCOUNT,
    );
  });
});
