import { describe, it, expect, vi, beforeEach } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";

// Both handlers write absolute staff links into the Stripe subscription's
// metadata through getOrigin(), which falls back to NEXT_PUBLIC_SITE_URL when
// the request carries no trusted Host. Set before the imports so nothing can
// capture an unset value.
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

import { NextResponse } from "next/server";
import {
  GET,
  POST,
} from "@/app/api/admin/products/[id]/seats/[seatId]/switch/route";
import { switchClubCommitResponse } from "@/services/enrollments/switch-club.contracts";
import { asObject, asString } from "../../helpers/json";
import { expectLogged } from "../../helpers/console";

/**
 * The admin club switch: one path, two handlers, and the one route on the
 * platform that moves money and a seat in the same request.
 *
 * What this file covers is the route's own job — the role gate, the refusal
 * set the check accumulates from plain reads, and the commit's ORDER: mint,
 * Stripe, then the database, with no compensating Stripe call when the last
 * step fails. The RPC's own rules are covered against a real database in
 * tests/db/; the reads here are stubbed, because what is under test is which
 * refusals the route derives from them and what it does next.
 */

// --- Auth ---

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

// --- Stripe ---

const { stripeMock } = await vi.hoisted(async () => ({
  stripeMock: (await import("../../mocks/stripe")).createStripeMock(),
}));

vi.mock("stripe", async () =>
  (await import("../../mocks/stripe")).stripeModuleMock(stripeMock),
);

const mockSubscriptionRetrieve = stripeMock.subscriptions.retrieve;
const mockSubscriptionUpdate = stripeMock.subscriptions.update;

// --- The service-role client, and the one thing the route uses it for ---

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({ from: vi.fn(), rpc: vi.fn() })),
}));

// --- The confirmation mail ---

/**
 * The purchase confirmation, mocked at its own boundary rather than at Brevo's.
 * A switched seat gets the same mail a bought one gets; what this file is about
 * is *whether* the commit sends it, never what the sender composes — letting it
 * run would make every assertion here depend on a product row and an `.ics`
 * this route has no opinion about.
 */
const mockSendProductConfirmationEmail = vi.fn();
vi.mock("@/services/enrollments/product-confirmation-email.server", () => ({
  sendProductConfirmationEmail: (...args: unknown[]) =>
    mockSendProductConfirmationEmail(...args),
}));

const mockGetOrCreateSubscriptionPrice = vi.fn();
vi.mock("@/lib/stripe/product-prices", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/stripe/product-prices")>();
  return {
    ...actual,
    getOrCreateSubscriptionPrice: (...args: unknown[]) =>
      mockGetOrCreateSubscriptionPrice(...args),
  };
});

// --- Fixtures ---

const PRODUCT_ID = "11111111-1111-1111-1111-111111111111";
const TARGET_PRODUCT_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_SEAT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TARGET_ENROLLMENT_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const SEAT_ID = "44444444-4444-4444-4444-444444444444";
const CUSTOMER_ID = "66666666-6666-4666-8666-666666666666";
const GAMER_ID = "77777777-7777-4777-8777-777777777777";
const OTHER_PLACE_ID = "88888888-8888-4888-8888-888888888888";
/** A group of the target club, and one that belongs to some other product. */
const TARGET_GROUP_ID = "99999999-9999-4999-8999-999999999999";
const FOREIGN_GROUP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SUB_ID = "sub_test_switch";
const ITEM_ID = "si_test_switch";
const SOURCE_PRICE_ID = "price_source_club";
const TARGET_PRICE_ID = "price_target_club";
const REQUEST_ID = "dialog-request-0001";

const params = Promise.resolve({ id: PRODUCT_ID, seatId: SEAT_ID });

/**
 * One PostgREST chain, answering the same stubbed result however it is
 * filtered. The route's reads differ only in their filters, so what a test
 * controls is the row a table hands back — never the chain shape.
 */
function chain(result: unknown) {
  const self: Record<string, unknown> = {};
  for (const method of ["select", "eq", "neq", "in", "is", "order"]) {
    self[method] = () => self;
  }
  self.maybeSingle = () => Promise.resolve(result);
  self.single = () => Promise.resolve(result);
  // The profiles read the description rewrite makes awaits the filter itself
  // rather than a row accessor, so the chain has to be thenable too.
  self.then = (
    resolve: (value: unknown) => unknown,
    reject: (reason: unknown) => unknown,
  ) => Promise.resolve(result).then(resolve, reject);
  return self;
}

interface TableReads {
  /**
   * `seats` is read twice per check — the seat itself, then the participant's
   * seats on the target, to see whether one holds its place — so it takes a
   * queue. Every other table answers the same way however often it is asked.
   */
  seats: unknown[];
  /** The participant's place in the target's line, if any. */
  waitlist_entries: unknown;
  products: unknown;
  family_subscriptions: unknown;
  /** The seat's pause not ended, if it has one. */
  seat_pauses: unknown;
  product_prices: unknown;
  /**
   * The placement pre-flight's one read, filtered on group id AND target
   * product — so "not the target's" and "no such group" reach it as the same
   * empty answer, which is how the RPC answers them too.
   */
  product_groups: unknown;
  profiles: unknown;
}

let reads: TableReads;
const mockRpc = vi.fn();

function userClient() {
  // Snapshotted per client, so a test that rewrites `reads.seats` has to do
  // it BEFORE it mocks the gate — which is also how the route sees it.
  const seats = [...reads.seats];
  return {
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: (table: string) => {
      switch (table) {
        case "seats":
          return chain(seats.length > 1 ? seats.shift() : seats[0]);
        case "waitlist_entries":
          return chain(reads.waitlist_entries);
        case "products":
          return chain(reads.products);
        case "family_subscriptions":
          return chain(reads.family_subscriptions);
        case "seat_pauses":
          return chain(reads.seat_pauses);
        case "product_prices":
          return chain(reads.product_prices);
        case "product_groups":
          return chain(reads.product_groups);
        default:
          return chain(reads.profiles);
      }
    },
  };
}

function mockAuthenticatedAdmin() {
  mockRequireRole.mockResolvedValue({
    user: { id: "admin-user-id" },
    profile: { role: "admin" },
    supabase: userClient(),
  });
}

function mockNonAdmin() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json(
      { error: "Only admins can switch a gamer's club" },
      { status: 403 },
    ),
  );
}

function activeSeat(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      id: SEAT_ID,
      product_id: PRODUCT_ID,
      participant_id: GAMER_ID,
      customer_id: CUSTOMER_ID,
      ended_at: null,
      ...overrides,
    },
    error: null,
  };
}

function paidClub(id: string, overrides: Record<string, unknown> = {}) {
  return {
    data: {
      id,
      product_type: "consumer_club",
      billing_mode: "paid",
      spoken_language_code: "en",
      start_date: "2026-09-01",
      end_date: null,
      product_translations: [{ locale: "en", name: "Minecraft Advanced" }],
      ...overrides,
    },
    error: null,
  };
}

/** A live subscription, and the shape the Stripe read answers with. */
function liveSubscription(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      stripe_subscription_id: SUB_ID,
      currency: "eur",
      // What the RPC is handed as the expected price: the row's own value at
      // the moment the check read it, never the one being moved to.
      stripe_price_id: SOURCE_PRICE_ID,
      ...overrides,
    },
    error: null,
  };
}

function stripeSubscription(
  overrides: {
    items?: {
      id: string;
      price: { id: string; unit_amount: number | null };
      quantity?: number;
    }[];
    status?: string;
    trialEnd?: number | null;
    invoiceStatus?: string;
    amountPaid?: number;
    /** After discounts, before customer balance; defaults to the amount paid. */
    invoiceTotal?: number;
    billingReason?: string;
    currency?: string;
    cancelAt?: number | null;
    cancelAtPeriodEnd?: boolean;
    currentPeriodEnd?: number;
    /** `null` for a subscription that has never raised an invoice. */
    latestInvoice?: null;
  } = {},
) {
  const latestInvoice =
    overrides.latestInvoice !== undefined
      ? overrides.latestInvoice
      : {
          id: "in_test_1",
          status: overrides.invoiceStatus ?? "paid",
          amount_paid: overrides.amountPaid ?? 4900,
          total: overrides.invoiceTotal ?? overrides.amountPaid ?? 4900,
          billing_reason: overrides.billingReason ?? "subscription_cycle",
        };
  return {
    id: SUB_ID,
    status: overrides.status ?? "active",
    trial_end: overrides.trialEnd ?? null,
    // The currency the subscription actually bills in. Stated on the fixture
    // because the check compares it with the row's: leaving it off would make
    // every test a currency mismatch.
    currency: overrides.currency ?? "eur",
    cancel_at: overrides.cancelAt ?? null,
    cancel_at_period_end: overrides.cancelAtPeriodEnd ?? false,
    // A retrieve answers at the pinned outbound version, which carries the
    // period on each item and none on the subscription.
    items: {
      data: (
        overrides.items ?? [
          { id: ITEM_ID, price: { id: SOURCE_PRICE_ID, unit_amount: 4900 } },
        ]
      ).map((item) =>
        overrides.currentPeriodEnd !== undefined
          ? { ...item, current_period_end: overrides.currentPeriodEnd }
          : item,
      ),
    },
    latest_invoice: latestInvoice,
  };
}

/**
 * What Stripe answers a successful plan change with: the subscription carrying
 * the item it was asked to carry. The commit reads this back rather than
 * trusting the call, because a replayed idempotency key answers with the FIRST
 * request's stored response and touches nothing.
 */
function updatedSubscription(priceId: string = TARGET_PRICE_ID) {
  return {
    id: SUB_ID,
    items: { data: [{ id: ITEM_ID, price: { id: priceId } }] },
  };
}

function checkRequest(target: string = TARGET_PRODUCT_ID): Request {
  return new Request(
    `http://localhost/api/admin/products/${PRODUCT_ID}/seats/${SEAT_ID}/switch?target=${target}`,
  );
}

function commitRequest(body: unknown): Request {
  return new Request(
    `http://localhost/api/admin/products/${PRODUCT_ID}/seats/${SEAT_ID}/switch`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

/**
 * Take the route's structured audit line for `event`, and hand back its
 * fields. Matched on the whole field, not a prefix: the attempt line written
 * before the Stripe call starts with the same prefix as the switch's own.
 */
function expectAudit(method: "info" | "error", event: string): Record<string, unknown> {
  const [line] = expectLogged(method, `"event":"${event}"`);
  return asObject(JSON.parse(asString(line)));
}

/** The attempt line, then the database step's failure with the code it gave. */
function expectSwitchDbFailed(code: string): void {
  expectAudit("info", "admin_switch_club_attempt");
  expect(expectAudit("error", "admin_switch_club_db_failed")).toMatchObject({
    seat_id: SEAT_ID,
    stripe_subscription_id: SUB_ID,
    code,
  });
}

/** The attempt line, then the switch's own: the money and the seat both moved. */
function expectSwitched(): void {
  expectAudit("info", "admin_switch_club_attempt");
  expectAudit("info", "admin_switch_club");
}

const commitBody = {
  targetProductId: TARGET_PRODUCT_ID,
  // The dialog's default placement: leave the seat in the target's unassigned
  // inbox, which is exactly where the shared rule would have put it.
  groupId: null,
  requestId: REQUEST_ID,
};

beforeEach(() => {
  vi.clearAllMocks();
  reads = {
    seats: [activeSeat(), { data: [], error: null }],
    waitlist_entries: { data: null, error: null },
    products: paidClub(TARGET_PRODUCT_ID),
    family_subscriptions: liveSubscription(),
    seat_pauses: { data: null, error: null },
    product_prices: { data: { price_cents: 5900 }, error: null },
    product_groups: { data: { id: TARGET_GROUP_ID }, error: null },
    profiles: {
      data: [
        { id: GAMER_ID, first_name: "Aino", locale: "en" },
        { id: CUSTOMER_ID, first_name: "Marja", locale: "fi" },
      ],
      error: null,
    },
  };
  mockSubscriptionRetrieve.mockResolvedValue(stripeSubscription());
  mockSubscriptionUpdate.mockResolvedValue(updatedSubscription());
  mockGetOrCreateSubscriptionPrice.mockResolvedValue({
    product_id: TARGET_PRODUCT_ID,
    currency: "eur",
    stripe_price_id: TARGET_PRICE_ID,
    unit_amount_cents: 5900,
  });
  mockRpc.mockResolvedValue({
    data: {
      source_seat_id: SEAT_ID,
      target_seat_id: TARGET_SEAT_ID,
      target_enrollment_id: TARGET_ENROLLMENT_ID,
      source_product_id: PRODUCT_ID,
      target_product_id: TARGET_PRODUCT_ID,
      group_id: null,
      stripe_subscription_id: SUB_ID,
    },
    error: null,
  });
});

describe("GET …/seats/[seatId]/switch — the check", () => {
  it("refuses a non-admin before reading anything", async () => {
    mockNonAdmin();

    const response = await GET(checkRequest(), { params });

    expect(response.status).toBe(403);
    expect(mockSubscriptionRetrieve).not.toHaveBeenCalled();
  });

  it("answers both amounts and no refusals for a switchable seat", async () => {
    mockAuthenticatedAdmin();

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      kind: "subscription",
      currency: "eur",
      // The item's own amount, not the source club's authored price: a
      // subscriber keeps what they signed up at.
      currentAmountCents: 4900,
      targetAmountCents: 5900,
      refusals: [],
      // Nothing cancelled, so nothing to state — and `currencyMismatch` is
      // absent rather than false, which is what `toEqual` is asserting here.
      subscriptionEndsAt: null,
      // A paid period, so the difference is settled on the next invoice.
      settlement: "prorate",
      nextChargeAt: null,
    });
    // One Stripe read, with the invoice expanded — the check mints nothing.
    expect(mockSubscriptionRetrieve).toHaveBeenCalledTimes(1);
    expect(mockSubscriptionRetrieve).toHaveBeenCalledWith(SUB_ID, {
      expand: ["latest_invoice"],
    });
    expect(mockGetOrCreateSubscriptionPrice).not.toHaveBeenCalled();
  });

  it("refuses a subscription whose latest invoice is not paid", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({ invoiceStatus: "open", amountPaid: 0 }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.refusals).toEqual(["latest_invoice_not_paid"]);
  });

  it("lets a trialing family switch with nothing to settle until the trial ends", async () => {
    mockAuthenticatedAdmin();
    // The real case: a first month discounted to zero, then a trial added by
    // hand, so the latest invoice is a €0 mid-period one. The trial alone
    // decides it.
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        status: "trialing",
        trialEnd: 1_800_000_000,
        currentPeriodEnd: 1_800_000_000,
        amountPaid: 0,
        billingReason: "subscription_update",
      }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.refusals).toEqual([]);
    expect(body.settlement).toBe("nothing_paid");
    expect(body.nextChargeAt).toBe(
      new Date(1_800_000_000 * 1000).toISOString(),
    );
  });

  it("lets a family on a first month discounted to zero switch with nothing to settle", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        amountPaid: 0,
        invoiceTotal: 0,
        billingReason: "subscription_create",
        currentPeriodEnd: 1_800_000_000,
      }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.refusals).toEqual([]);
    expect(body.settlement).toBe("nothing_paid");
    expect(body.nextChargeAt).toBe(
      new Date(1_800_000_000 * 1000).toISOString(),
    );
  });

  it("refuses an active subscription whose latest invoice is a €0 mid-period one", async () => {
    mockAuthenticatedAdmin();
    // A zero plan-change invoice says nothing about whether the period itself
    // was paid, so it is not evidence of a period paid nothing for.
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        amountPaid: 0,
        invoiceTotal: 0,
        billingReason: "subscription_update",
      }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.refusals).toEqual(["latest_invoice_not_paid"]);
    expect(body.settlement).toBeNull();
    expect(body.nextChargeAt).toBeNull();
  });

  it("refuses a subscription carrying more than one item", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        items: [
          { id: ITEM_ID, price: { id: SOURCE_PRICE_ID, unit_amount: 4900 } },
          { id: "si_second", price: { id: "price_other", unit_amount: 100 } },
        ],
      }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.refusals).toEqual(["subscription_not_single_item"]);
    // No single item, so no amount to state.
    expect(body.currentAmountCents).toBeNull();
  });

  it("refuses a target with no authored price in the subscription's currency", async () => {
    mockAuthenticatedAdmin();
    reads.product_prices = { data: null, error: null };

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.refusals).toEqual(["no_target_price_in_currency"]);
    expect(body.targetAmountCents).toBeNull();
  });

  it("refuses a participant who already holds a seat on the target club", async () => {
    reads.seats = [activeSeat(), { data: [{ id: OTHER_PLACE_ID }], error: null }];
    mockAuthenticatedAdmin();

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.refusals).toEqual(["already_on_target"]);
  });

  it("refuses a seat with a pause that has not ended, under way or scheduled", async () => {
    mockAuthenticatedAdmin();
    reads.seat_pauses = { data: { id: "pause-1" }, error: null };

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.refusals).toEqual(["seat_paused"]);
  });

  it("refuses a free club as a target", async () => {
    mockAuthenticatedAdmin();
    reads.products = paidClub(TARGET_PRODUCT_ID, { billing_mode: "free" });

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.refusals).toEqual(["target_not_paid_subscription_club"]);
  });

  it("answers a seat with no live subscription as the no-subscription move, without calling Stripe", async () => {
    mockAuthenticatedAdmin();
    reads.family_subscriptions = { data: null, error: null };
    reads.profiles = { data: { role: "gamer" }, error: null };
    reads.products = paidClub(TARGET_PRODUCT_ID, {
      for_gamers: true,
      for_parents: false,
    });

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    // The kind is the seat's, whatever the sheet thought: a paid switch target
    // is then refused as the subscription club it is, never switched.
    expect(body).toEqual({
      kind: "no_subscription",
      refusals: ["target_is_subscription_club"],
    });
    expect(mockSubscriptionRetrieve).not.toHaveBeenCalled();
  });

  it("404s a seat that is not on this product", async () => {
    reads.seats = [activeSeat({ product_id: TARGET_PRODUCT_ID }), { data: [], error: null }];
    mockAuthenticatedAdmin();

    const response = await GET(checkRequest(), { params });

    expect(response.status).toBe(404);
    expectLogged("error", `seats/${SEAT_ID}/switch] Seat not found on this product`);
  });

  it("refuses a single item billed for more than one seat", async () => {
    mockAuthenticatedAdmin();
    // The plan change swaps the item's PRICE and leaves its quantity alone, so
    // a two-seat item would move one seat and re-price both.
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        items: [
          {
            id: ITEM_ID,
            price: { id: SOURCE_PRICE_ID, unit_amount: 4900 },
            quantity: 2,
          },
        ],
      }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.refusals).toEqual(["subscription_not_single_item"]);
    expect(body.currentAmountCents).toBeNull();
  });

  it("states when a cancelling subscription runs out, and refuses nothing for it", async () => {
    mockAuthenticatedAdmin();
    // The portal on a flexible subscription: the end is the instant in
    // `cancel_at`, and the period-end boolean stays false.
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        cancelAt: 1_800_000_000,
        cancelAtPeriodEnd: false,
        currentPeriodEnd: 1_800_000_000,
      }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(response.status).toBe(200);
    // A fact for the sheet to state, never a gate: an admin may well be
    // switching the club of a family who cancelled and changed their mind.
    expect(body.subscriptionEndsAt).toBe(
      new Date(1_800_000_000 * 1000).toISOString(),
    );
    expect(body.refusals).toEqual([]);
  });

  it("reads the end from cancel_at alone, not the period-end boolean", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        cancelAt: 1_790_000_000,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: 1_800_000_000,
      }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.subscriptionEndsAt).toBe(
      new Date(1_790_000_000 * 1000).toISOString(),
    );
  });

  it("states no end for a subscription with no cancel_at", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({ currentPeriodEnd: 1_800_000_000 }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(body.subscriptionEndsAt).toBeNull();
  });

  it("lets a subscription that has never raised an invoice switch with nothing to settle", async () => {
    mockAuthenticatedAdmin();
    // A club bought before it starts: the first charge waits for the billing
    // date, and until then there may be no invoice at all.
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        latestInvoice: null,
        currentPeriodEnd: 1_800_000_000,
      }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.refusals).toEqual([]);
    expect(body.settlement).toBe("nothing_paid");
    expect(body.nextChargeAt).toBe(
      new Date(1_800_000_000 * 1000).toISOString(),
    );
  });

  it("reports a currency the two records disagree about", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({ currency: "gbp" }),
    );

    const response = await GET(checkRequest(), { params });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.currencyMismatch).toBe(true);
    // Not a refusal: the refusal vocabulary answers "why can this seat not be
    // switched", and this is two records disagreeing about one subscription.
    expect(body.refusals).toEqual([]);
  });
});

describe("POST …/seats/[seatId]/switch — the commit", () => {
  it("refuses a non-admin", async () => {
    mockNonAdmin();

    const response = await POST(commitRequest(commitBody), { params });

    expect(response.status).toBe(403);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("answers 400 with the refusals and touches neither system", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({ invoiceStatus: "open", amountPaid: 0 }),
    );

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.refusals).toEqual(["latest_invoice_not_paid"]);
    expect(mockGetOrCreateSubscriptionPrice).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    // Nothing moved, so there is nothing to confirm to the family.
    expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
  });

  it("refuses to commit a paused seat before Stripe is touched", async () => {
    mockAuthenticatedAdmin();
    reads.seat_pauses = { data: { id: "pause-1" }, error: null };

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.refusals).toEqual(["seat_paused"]);
    expect(mockGetOrCreateSubscriptionPrice).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("names the pause when one started under the write", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message: "seat … has a pause that has not ended — the seat is paused",
      },
    });

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.stripeUpdated).toBe(true);
    expect(body.refusals).toEqual(["seat_paused"]);
    expect(asString(body.error)).toContain("paused");
    expectSwitchDbFailed("23514");
  });

  it("moves Stripe onto the minted price, then the row, and logs the switch", async () => {
    mockAuthenticatedAdmin();
    // Taken inside the Stripe call, so only a line already written before the
    // money moves can satisfy it.
    let attemptBeforeStripe: Record<string, unknown> | undefined;
    mockSubscriptionUpdate.mockImplementationOnce(() => {
      attemptBeforeStripe = expectAudit("info", "admin_switch_club_attempt");
      return Promise.resolve(updatedSubscription());
    });

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(switchClubCommitResponse.safeParse(body).success).toBe(true);
    expect(body).toEqual({
      kind: "subscription",
      sourceSeatId: SEAT_ID,
      targetSeatId: TARGET_SEAT_ID,
      targetEnrollmentId: TARGET_ENROLLMENT_ID,
      sourceProductId: PRODUCT_ID,
      targetProductId: TARGET_PRODUCT_ID,
      groupId: null,
      stripeSubscriptionId: SUB_ID,
      stripePriceId: TARGET_PRICE_ID,
    });

    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(1);
    const [subId, updateParams, options] = mockSubscriptionUpdate.mock.calls[0];
    expect(subId).toBe(SUB_ID);
    expect(updateParams).toMatchObject({
      items: [{ id: ITEM_ID, price: TARGET_PRICE_ID }],
      proration_behavior: "create_prorations",
    });
    // The keys that name a product, and only those.
    expect(updateParams.metadata).toMatchObject({
      productId: TARGET_PRODUCT_ID,
      product_id: TARGET_PRODUCT_ID,
      productName: "Minecraft Advanced",
      productType: "consumer_club",
      spoken_language_code: "en",
      delivery_start: "2026-09-01",
      // Stripe spells "remove this key" as an empty string, and the target has
      // no end date — without this it would inherit the source club's.
      delivery_end: "",
    });
    expect(asString(updateParams.metadata.adminProductUrl)).toContain(
      TARGET_PRODUCT_ID,
    );
    expect(updateParams.description).toBe("Minecraft Advanced — Aino");
    expect(options).toEqual({
      idempotencyKey: `club-switch:${SEAT_ID}:${TARGET_PRODUCT_ID}:${REQUEST_ID}`,
    });

    // The database step runs after the money has moved, with the same price id.
    expect(mockRpc).toHaveBeenCalledWith("admin_switch_club", {
      p_seat_id: SEAT_ID,
      p_target_product_id: TARGET_PRODUCT_ID,
      p_stripe_price_id: TARGET_PRICE_ID,
      // The state the check read, carried into the write: the RPC refuses if
      // the seat left this product or the row was re-priced in between.
      p_expected_source_product_id: PRODUCT_ID,
      p_expected_stripe_price_id: SOURCE_PRICE_ID,
      p_group_id: undefined,
    });
    // `null` placement reaches the RPC as an OMITTED argument, never a named
    // group: the SQL DEFAULT is what falls back to the shared placement rule,
    // and only an absent argument takes it. Asserted through the serialization
    // PostgREST itself does — which drops an undefined value — because the
    // matcher above cannot tell an undefined property from an absent one.
    expect(JSON.stringify(mockRpc.mock.calls[0][1])).not.toContain(
      "p_group_id",
    );

    // The attempt line, written BEFORE the money moves: it is the only record
    // of the request if the process dies inside the Stripe call.
    expect(attemptBeforeStripe).toMatchObject({
      event: "admin_switch_club_attempt",
      admin_id: "admin-user-id",
      seat_id: SEAT_ID,
      source_product_id: PRODUCT_ID,
      target_product_id: TARGET_PRODUCT_ID,
      stripe_subscription_id: SUB_ID,
      stripe_price_id: TARGET_PRICE_ID,
      request_id: REQUEST_ID,
    });

    expect(expectAudit("info", "admin_switch_club")).toMatchObject({
      event: "admin_switch_club",
      admin_id: "admin-user-id",
      source_seat_id: SEAT_ID,
      target_seat_id: TARGET_SEAT_ID,
      source_product_id: PRODUCT_ID,
      target_product_id: TARGET_PRODUCT_ID,
      stripe_subscription_id: SUB_ID,
      stripe_price_id: TARGET_PRICE_ID,
      request_id: REQUEST_ID,
    });

    // The family is told, with the purchase confirmation for the TARGET club —
    // same copy, on the NEW seat, whose id makes the calendar invitation a
    // fresh event: it is a different club.
    expect(mockSendProductConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(mockSendProductConfirmationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        productId: TARGET_PRODUCT_ID,
        seatId: TARGET_SEAT_ID,
        customerId: CUSTOMER_ID,
        participantId: GAMER_ID,
        mode: "subscription",
        currency: "eur",
      }),
    );
    // Only a seat that actually moved is announced, so the send follows the RPC
    // rather than racing it.
    expect(
      mockSendProductConfirmationEmail.mock.invocationCallOrder[0],
    ).toBeGreaterThan(mockRpc.mock.invocationCallOrder[0]);
  });

  it("commits a period paid nothing for with no proration", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        status: "trialing",
        trialEnd: 1_800_000_000,
        amountPaid: 0,
        billingReason: "subscription_update",
      }),
    );

    const response = await POST(commitRequest(commitBody), { params });

    expect(response.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(1);
    const [, updateParams, options] = mockSubscriptionUpdate.mock.calls[0];
    expect(updateParams).toMatchObject({
      items: [{ id: ITEM_ID, price: TARGET_PRICE_ID }],
      proration_behavior: "none",
    });
    // The same key shape as a prorated switch: the settlement changes the
    // body, never the key.
    expect(options).toEqual({
      idempotencyKey: `club-switch:${SEAT_ID}:${TARGET_PRODUCT_ID}:${REQUEST_ID}`,
    });
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expectSwitched();
  });

  it("commits a subscription that has never raised an invoice with no proration", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        latestInvoice: null,
        currentPeriodEnd: 1_800_000_000,
      }),
    );

    const response = await POST(commitRequest(commitBody), { params });

    expect(response.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(1);
    expect(mockSubscriptionUpdate.mock.calls[0][1]).toMatchObject({
      proration_behavior: "none",
    });
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expectSwitched();
  });

  it("refuses to commit on a €0 mid-period invoice of an active subscription", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({
        amountPaid: 0,
        invoiceTotal: 0,
        billingReason: "subscription_update",
      }),
    );

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.refusals).toEqual(["latest_invoice_not_paid"]);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("passes the admin's chosen group through to the RPC", async () => {
    mockAuthenticatedAdmin();

    const response = await POST(
      commitRequest({ ...commitBody, groupId: TARGET_GROUP_ID }),
      { params },
    );

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("admin_switch_club", {
      p_seat_id: SEAT_ID,
      p_target_product_id: TARGET_PRODUCT_ID,
      p_stripe_price_id: TARGET_PRICE_ID,
      p_expected_source_product_id: PRODUCT_ID,
      p_expected_stripe_price_id: SOURCE_PRICE_ID,
      p_group_id: TARGET_GROUP_ID,
    });
    expectSwitched();
  });

  it("answers 400 for a group that is not the target's, before touching Stripe", async () => {
    mockAuthenticatedAdmin();
    // The pre-flight read is filtered on the target too, so a group of another
    // product comes back empty exactly as an unknown id would.
    reads.product_groups = { data: null, error: null };

    const response = await POST(
      commitRequest({ ...commitBody, groupId: FOREIGN_GROUP_ID }),
      { params },
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    // A malformed request from the dialog, not something an admin is told about
    // this seat — so a plain error and no refusal to word.
    expect(body.refusals).toBeUndefined();
    expect(body.stripeUpdated).toBeUndefined();
    expect(mockGetOrCreateSubscriptionPrice).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
  });

  it("answers 500 with stripeUpdated when the database step fails, and never calls Stripe again", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "57014", message: "canceling statement due to timeout" },
    });

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.stripeUpdated).toBe(true);
    // No refusal: an outage is the one failure a second press can fix, and the
    // absent `refusals` is what leaves the dialog's confirm live.
    expect(body.refusals).toBeUndefined();
    expect(asString(body.error)).toContain("press Switch again");
    // The rejected alternative, asserted: no compensating second call.
    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(1);
    // The seat did not move, so the family is not told that it did — whatever
    // Stripe is now billing.
    expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
    expectSwitchDbFailed("57014");
  });

  it("answers 400 with stripeUpdated when the group stopped being the target's under the write", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message:
          "group … is not a group of the target product … — a switched seat can only land in a group of the club it moves to",
      },
    });

    const response = await POST(
      commitRequest({ ...commitBody, groupId: TARGET_GROUP_ID }),
      { params },
    );
    const body = await response.json();

    // A 400 rather than the outage's 500, and refusal-free rather than named:
    // the pair is what tells the sheet this is permanent even though nothing
    // in the refusal vocabulary words it. The money moved, so the admin is
    // told so whatever else is true.
    expect(response.status).toBe(400);
    expect(body.stripeUpdated).toBe(true);
    expect(body.refusals).toBeUndefined();
    expect(asString(body.error)).toContain("not a group of the target club");
    // The rejected alternative, asserted: no compensating second call.
    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(1);
    expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
    expectSwitchDbFailed("23514");
  });

  it("answers 409 when the seat collided on the target under the write", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "23505", message: "duplicate key value" },
    });

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(409);
    // Both, and they answer different questions: the money moved (so the admin
    // has to know), AND the collision is permanent (so the dialog words the
    // reason and kills the confirm instead of inviting a retry forever).
    expect(body.stripeUpdated).toBe(true);
    expect(body.refusals).toEqual(["already_on_target"]);
    expectSwitchDbFailed("23505");
  });

  it("sends the same idempotency key when the same request id is pressed again", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "57014", message: "canceling statement due to timeout" },
    });
    await POST(commitRequest(commitBody), { params });

    // A second press from the same dialog: fresh client stubs, same body.
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: {
        source_seat_id: SEAT_ID,
        target_seat_id: TARGET_SEAT_ID,
        target_enrollment_id: TARGET_ENROLLMENT_ID,
        source_product_id: PRODUCT_ID,
        target_product_id: TARGET_PRODUCT_ID,
        group_id: null,
        stripe_subscription_id: SUB_ID,
      },
      error: null,
    });
    const second = await POST(commitRequest(commitBody), { params });

    expect(second.status).toBe(200);
    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(2);
    const [firstCall, secondCall] = mockSubscriptionUpdate.mock.calls;
    expect(firstCall[2]).toEqual(secondCall[2]);
    // Byte-identical is what Stripe dedupes on, so the payload has to match too.
    expect(firstCall[1]).toEqual(secondCall[1]);
    expectSwitchDbFailed("57014");
    expectSwitched();
  });

  it("answers 400 without touching Stripe when the two records disagree about the currency", async () => {
    mockAuthenticatedAdmin();
    mockSubscriptionRetrieve.mockResolvedValue(
      stripeSubscription({ currency: "gbp" }),
    );

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(asString(body.error)).toContain("currency");
    expect(body.refusals).toBeUndefined();
    expect(mockGetOrCreateSubscriptionPrice).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("answers 409 and never calls the RPC when Stripe did not apply the change", async () => {
    mockAuthenticatedAdmin();
    // What a replayed idempotency key looks like from here: Stripe answers with
    // the stored response of the first request, in which the subscription is
    // still on the OLD price, and the subscription itself was never touched.
    mockSubscriptionUpdate.mockResolvedValue(
      updatedSubscription(SOURCE_PRICE_ID),
    );

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(409);
    // Nothing moved, so the admin must NOT be told the money did.
    expect(body.stripeUpdated).toBeUndefined();
    expect(asString(body.error)).toContain("Stripe did not apply");
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
    expectAudit("info", "admin_switch_club_attempt");
    expect(expectAudit("error", "admin_switch_club_stripe_not_applied")).toMatchObject({
      seat_id: SEAT_ID,
      stripe_subscription_id: SUB_ID,
      stripe_price_id: TARGET_PRICE_ID,
      observed_price_ids: [SOURCE_PRICE_ID],
    });
  });

  it("answers 409 when the seat moved off the source under the write", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message:
          "seat … is on product …, not the … the switch was checked against — the seat has moved",
      },
    });

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    // Permanent, and the money moved: a 409 with no refusal to word, because
    // the refusal vocabulary has nothing for "what you were looking at is gone".
    expect(response.status).toBe(409);
    expect(body.stripeUpdated).toBe(true);
    expect(body.refusals).toBeUndefined();
    expect(asString(body.error)).toContain("no longer on the club");
    expect(asString(body.error)).toContain("Stripe");
    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(1);
    expectSwitchDbFailed("23514");
  });

  it("answers 409 when the subscription was re-priced under the write", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message:
          "subscription … is on price …, not the … the switch was checked against — the price has changed",
      },
    });

    const response = await POST(commitRequest(commitBody), { params });
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.stripeUpdated).toBe(true);
    expect(body.refusals).toBeUndefined();
    expect(asString(body.error)).toContain("price changed");
    expect(mockSubscriptionUpdate).toHaveBeenCalledTimes(1);
    expectSwitchDbFailed("23514");
  });

  it("rejects a request id that is not the shape the dialog mints", async () => {
    mockAuthenticatedAdmin();
    // The value is concatenated into the Stripe idempotency key, so a colon or
    // a newline in it could collide two different commits onto one key.
    const response = await POST(
      commitRequest({ ...commitBody, requestId: "not:a:valid:id" }),
      { params },
    );

    expect(response.status).toBe(400);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("rejects a body without a request id", async () => {
    mockAuthenticatedAdmin();

    const response = await POST(
      commitRequest({ targetProductId: TARGET_PRODUCT_ID, groupId: null }),
      { params },
    );

    expect(response.status).toBe(400);
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
  });
});

/**
 * The same path for a seat no live subscription stands behind. The route reads
 * that from the seat — the `family_subscriptions` read comes back empty — and
 * answers the no-subscription move, which calls no Stripe at all.
 */
describe("the no-subscription move", () => {
  function product(overrides: Record<string, unknown> = {}) {
    return {
      data: {
        id: TARGET_PRODUCT_ID,
        product_type: "municipality_club",
        billing_mode: "external_contract",
        for_gamers: true,
        for_parents: false,
        ...overrides,
      },
      error: null,
    };
  }

  const MOVE_RESULT = {
    source_seat_id: SEAT_ID,
    target_seat_id: TARGET_SEAT_ID,
    target_enrollment_id: TARGET_ENROLLMENT_ID,
    source_product_id: PRODUCT_ID,
    target_product_id: TARGET_PRODUCT_ID,
    group_id: TARGET_GROUP_ID,
    customer_id: CUSTOMER_ID,
    participant_id: GAMER_ID,
  };

  beforeEach(() => {
    reads.family_subscriptions = { data: null, error: null };
    reads.products = product();
    // The seat holder's role, which decides the audience as the RPC decides it.
    reads.profiles = { data: { role: "gamer" }, error: null };
    mockRpc.mockResolvedValue({ data: MOVE_RESULT, error: null });
  });

  function expectNothingTouched() {
    expect(mockSubscriptionRetrieve).not.toHaveBeenCalled();
    expect(mockSubscriptionUpdate).not.toHaveBeenCalled();
    expect(mockGetOrCreateSubscriptionPrice).not.toHaveBeenCalled();
  }

  describe("GET — the check", () => {
    it("answers the no_subscription kind with no refusals for a movable seat", async () => {
      mockAuthenticatedAdmin();

      const response = await GET(checkRequest(), { params });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        kind: "no_subscription",
        refusals: [],
      });
      expectNothingTouched();
    });

    it.each([
      [
        "a club billed monthly",
        () => {
          reads.products = product({
            product_type: "consumer_club",
            billing_mode: "paid",
          });
        },
        ["target_is_subscription_club"],
      ],
      [
        "a child's seat and a product not open to gamers",
        () => {
          reads.products = product({ for_gamers: false, for_parents: true });
        },
        ["target_not_open_to_gamers"],
      ],
      [
        "a parent's own seat and a product not open to parents",
        () => {
          reads.profiles = { data: { role: "customer" }, error: null };
        },
        ["target_not_open_to_parents"],
      ],
      [
        "a seat that is not active",
        () => {
          reads.seats = [
            activeSeat({ ended_at: "2026-08-01T00:00:00Z" }),
            { data: [], error: null },
          ];
        },
        ["seat_not_active"],
      ],
      [
        "a participant already on the target",
        () => {
          reads.waitlist_entries = { data: { id: OTHER_PLACE_ID }, error: null };
        },
        ["already_on_target"],
      ],
    ])("refuses %s", async (_name, arrange, refusals) => {
      arrange();
      mockAuthenticatedAdmin();

      const response = await GET(checkRequest(), { params });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ kind: "no_subscription", refusals });
      expectNothingTouched();
    });

    it("lets a parent's own seat move onto a product open to parents", async () => {
      reads.profiles = { data: { role: "customer" }, error: null };
      reads.products = product({
        product_type: "event",
        billing_mode: "paid",
        for_gamers: false,
        for_parents: true,
      });
      mockAuthenticatedAdmin();

      const body = await (await GET(checkRequest(), { params })).json();

      expect(body.refusals).toEqual([]);
    });

    it("refuses the product the seat is already on", async () => {
      mockAuthenticatedAdmin();

      const body = await (
        await GET(checkRequest(PRODUCT_ID), { params })
      ).json();

      expect(body.refusals).toEqual(["same_product"]);
    });

    it("404s a seat that is not on this product", async () => {
      reads.seats = [activeSeat({ product_id: TARGET_PRODUCT_ID }), { data: [], error: null }];
      mockAuthenticatedAdmin();

      const response = await GET(checkRequest(), { params });

      expect(response.status).toBe(404);
      expectLogged("error", `seats/${SEAT_ID}/switch] Seat not found on this product`);
    });
  });

  describe("POST — the commit", () => {
    const moveBody = { ...commitBody, groupId: TARGET_GROUP_ID };

    it("moves the seat through the RPC, mails the family, and logs the move — with no Stripe call", async () => {
      mockAuthenticatedAdmin();

      const response = await POST(commitRequest(moveBody), { params });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(switchClubCommitResponse.safeParse(body).success).toBe(true);
      expect(body).toEqual({
        kind: "no_subscription",
        sourceSeatId: SEAT_ID,
        targetSeatId: TARGET_SEAT_ID,
        targetEnrollmentId: TARGET_ENROLLMENT_ID,
        sourceProductId: PRODUCT_ID,
        targetProductId: TARGET_PRODUCT_ID,
        groupId: TARGET_GROUP_ID,
      });

      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).toHaveBeenCalledWith(
        "admin_move_seat",
        {
          p_seat_id: SEAT_ID,
          p_target_product_id: TARGET_PRODUCT_ID,
          p_expected_source_product_id: PRODUCT_ID,
          p_group_id: TARGET_GROUP_ID,
        },
      );
      expectNothingTouched();

      expect(mockSendProductConfirmationEmail).toHaveBeenCalledTimes(1);
      expect(mockSendProductConfirmationEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          productId: TARGET_PRODUCT_ID,
          seatId: TARGET_SEAT_ID,
          customerId: CUSTOMER_ID,
          participantId: GAMER_ID,
          mode: "external",
        }),
      );
      expect(
        mockSendProductConfirmationEmail.mock.invocationCallOrder[0],
      ).toBeGreaterThan(mockRpc.mock.invocationCallOrder[0]);

      expect(expectAudit("info", "admin_move_seat")).toMatchObject({
        event: "admin_move_seat",
        admin_id: "admin-user-id",
        source_seat_id: SEAT_ID,
        target_seat_id: TARGET_SEAT_ID,
        source_product_id: PRODUCT_ID,
        target_product_id: TARGET_PRODUCT_ID,
        group_id: TARGET_GROUP_ID,
        request_id: REQUEST_ID,
      });
    });

    it("leaves an unplaced seat to the RPC's placement rule by omitting the group", async () => {
      mockAuthenticatedAdmin();

      await POST(commitRequest(commitBody), { params });

      expect(JSON.stringify(mockRpc.mock.calls[0][1])).not.toContain(
        "p_group_id",
      );
      expectAudit("info", "admin_move_seat");
    });

    it.each([
      ["free", { product_type: "consumer_club", billing_mode: "free" }, "free"],
      [
        "external_contract",
        { product_type: "municipality_club", billing_mode: "external_contract" },
        "external",
      ],
      ["paid", { product_type: "camp", billing_mode: "paid" }, "upfront"],
    ])(
      "mails a %s target the confirmation its own signup sends",
      async (_mode, target, mode) => {
        reads.products = product(target);
        mockAuthenticatedAdmin();

        const response = await POST(commitRequest(moveBody), { params });

        expect(response.status).toBe(200);
        expect(mockSendProductConfirmationEmail).toHaveBeenCalledWith(
          expect.objectContaining({ mode, currency: "eur" }),
        );
        expectAudit("info", "admin_move_seat");
      },
    );

    it("answers 400 with the refusals, and neither moves nor mails", async () => {
      reads.products = product({ for_gamers: false, for_parents: true });
      mockAuthenticatedAdmin();

      const response = await POST(commitRequest(moveBody), { params });
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.refusals).toEqual(["target_not_open_to_gamers"]);
      expect(body.stripeUpdated).toBeUndefined();
      expect(mockRpc).not.toHaveBeenCalled();
      expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
      expectNothingTouched();
    });

    it("answers 400 for a group that is not the target's, before the RPC", async () => {
      reads.product_groups = { data: null, error: null };
      mockAuthenticatedAdmin();

      const response = await POST(
        commitRequest({ ...commitBody, groupId: FOREIGN_GROUP_ID }),
        { params },
      );
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.refusals).toBeUndefined();
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it.each([
      ["P0002", "seat x does not exist", 404, undefined],
      [
        "23514",
        "seat x is already on product y — a move needs a different target (same product)",
        400,
        ["same_product"],
      ],
      [
        "23514",
        "seat x is on product y, not the z the move was checked against — the seat has moved",
        409,
        undefined,
      ],
      [
        "23514",
        "seat x has ended (admin_removed) and is not active — only an active seat can be moved",
        400,
        ["seat_not_active"],
      ],
      [
        "55000",
        "seat x has the live subscription sub_1 — it moves through the club switch",
        409,
        undefined,
      ],
      [
        "23514",
        "product y is a subscription club — a seat there needs a subscription this move cannot create",
        400,
        ["target_is_subscription_club"],
      ],
      ["23514", "product y is not open to parents", 400, ["target_not_open_to_parents"]],
      ["23514", "product y is not open to gamers", 400, ["target_not_open_to_gamers"]],
      [
        "23514",
        "group g is not a group of the target product y — a moved seat can only land in a group of the product it moves to",
        400,
        undefined,
      ],
      [
        "23505",
        'duplicate key value violates unique constraint "uq_seats_open_per_enrollment"',
        409,
        ["already_on_target"],
      ],
      ["08006", "connection failure", 500, undefined],
    ])(
      "maps an RPC %s (%s) to %i",
      async (code, message, status, refusals) => {
        mockRpc.mockResolvedValue({ data: null, error: { code, message } });
        mockAuthenticatedAdmin();

        const response = await POST(commitRequest(moveBody), { params });
        const body = await response.json();

        expect(response.status).toBe(status);
        expect(body.refusals).toEqual(refusals);
        // Nothing moved anywhere, so there is no money to report on.
        expect(body.stripeUpdated).toBeUndefined();
        expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
        expectNothingTouched();
        expect(expectAudit("error", "admin_move_seat_db_failed")).toMatchObject({
          seat_id: SEAT_ID,
          code,
          detail: message,
        });
      },
    );
  });
});
