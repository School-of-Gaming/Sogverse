import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { myEnrollmentSubscriptionStates } from "@/services/enrollments/enrollments.contracts";
import { createAdminTestClient, createAuthenticatedClient, dbNow, utcDayOffset } from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import { createTestProduct, deleteTestProducts, seatFixture } from "./product-helpers";

/**
 * Behavior of get_my_enrollment_subscription_states (SECURITY DEFINER).
 * It powers both dashboard subscription badges (payment-problem and
 * access-until). The contract the UI leans on:
 *   * Returns only the caller's OWN seats — customer_id = auth.uid() OR
 *     participant_id = auth.uid(). A parent and the gamer on the same
 *     enrollment both see it; another family does not.
 *   * Returns only `past_due` and `canceling` subscriptions, and only on a seat
 *     live now: the badge on an enrollment's card is its live seat's.
 *   * Returns enrollment id, seat id, status, current_period_end and cancel_at
 *     only (no money) — the reason it's safe to grant to gamers, who have no SELECT
 *     access to family_subscriptions.
 *
 * Own UUID suffixes (5c3–5c6, registered in product-helpers.ts) so rows never
 * collide with another db test file when CI runs the suite in parallel.
 */

const PRODUCT_PAST_DUE = "00000000-0000-0000-0000-0000000005c3"; // ours, past_due
const PRODUCT_ACTIVE = "00000000-0000-0000-0000-0000000005c4"; // ours, healthy
const PRODUCT_OTHER_FAMILY = "00000000-0000-0000-0000-0000000005c5"; // CUSTOMER_2
const PRODUCT_CANCELING = "00000000-0000-0000-0000-0000000005c6"; // ours, canceling
const ALL_TEST_PRODUCTS = [
  PRODUCT_PAST_DUE,
  PRODUCT_ACTIVE,
  PRODUCT_OTHER_FAMILY,
  PRODUCT_CANCELING,
];

const CANCEL_PERIOD_END = "2026-06-30T20:59:59.999Z";
// A date staff set in Stripe, past the period end: the access-until date.
const CANCEL_AT = "2026-08-31T20:59:59.999Z";

const DB_NOW = await dbNow();

describe("get_my_enrollment_subscription_states", () => {
  let admin: SupabaseClient<Database>;
  let pastDueEnrollmentId: string;
  let cancelingEnrollmentId: string;
  let cancelingSeatId: string;

  async function subscribe(
    seatId: string,
    customerId: string,
    subStatus: string,
    stripeSuffix: string,
    currentPeriodEnd: string | null = null,
    cancelAt: string | null = null,
  ) {
    const { error } = await admin.from("family_subscriptions").insert({
      customer_id: customerId,
      seat_id: seatId,
      stripe_subscription_id: `sub_ss_${stripeSuffix}`,
      stripe_customer_id: `cus_ss_${stripeSuffix}`,
      stripe_price_id: `price_ss_${stripeSuffix}`,
      currency: "eur",
      status: subStatus,
      current_period_end: currentPeriodEnd,
      cancel_at: cancelAt,
    });
    expect(error).toBeNull();
  }

  async function seedSeat(
    productId: string,
    gamerId: string,
    customerId: string,
    subStatus: string,
    stripeSuffix: string,
    currentPeriodEnd: string | null = null,
    cancelAt: string | null = null,
  ) {
    const seat = await seatFixture(admin, { productId, participantId: gamerId, customerId });
    await subscribe(seat.seatId, customerId, subStatus, stripeSuffix, currentPeriodEnd, cancelAt);
    return seat;
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    await deleteTestProducts(admin, ALL_TEST_PRODUCTS);
    await createTestProduct({ id: PRODUCT_PAST_DUE, seatCount: 5 });
    await createTestProduct({ id: PRODUCT_ACTIVE, seatCount: 5 });
    await createTestProduct({ id: PRODUCT_OTHER_FAMILY, seatCount: 5 });
    await createTestProduct({ id: PRODUCT_CANCELING, seatCount: 5 });

    // Ours, past_due — must surface for both CUSTOMER and GAMER.
    pastDueEnrollmentId = (
      await seedSeat(PRODUCT_PAST_DUE, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "past_due", "pastdue")
    ).enrollmentId;

    // Ours, canceling, on a rejoined enrollment: its first seat ended with a
    // subscription still marked past_due, and only the live seat's canceling
    // one may surface.
    const first = await seatFixture(admin, {
      productId: PRODUCT_CANCELING,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      startedAt: `${utcDayOffset(DB_NOW, -40)}T00:00:00.000Z`,
    });
    await subscribe(first.seatId, TEST_IDS.CUSTOMER, "past_due", "ended");
    const ended = await admin
      .from("seats")
      .update({ ended_at: `${utcDayOffset(DB_NOW, -20)}T00:00:00.000Z`, end_cause: "admin_removed" })
      .eq("id", first.seatId);
    expect(ended.error).toBeNull();
    const live = await seedSeat(
      PRODUCT_CANCELING,
      TEST_IDS.GAMER,
      TEST_IDS.CUSTOMER,
      "canceling",
      "canceling",
      CANCEL_PERIOD_END,
      CANCEL_AT,
    );
    expect(live.enrollmentId).toBe(first.enrollmentId);
    cancelingEnrollmentId = live.enrollmentId;
    cancelingSeatId = live.seatId;

    // Ours, but healthy — must be excluded (status filter).
    await seedSeat(PRODUCT_ACTIVE, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "active", "active");
    // Another family, past_due — must be excluded (ownership scoping).
    await seedSeat(
      PRODUCT_OTHER_FAMILY,
      TEST_IDS.GAMER_2,
      TEST_IDS.CUSTOMER_2,
      "past_due",
      "otherfam",
    );
  });

  afterAll(async () => {
    // The erasure inside takes the seats' family_subscriptions rows with them.
    await deleteTestProducts(admin, ALL_TEST_PRODUCTS);
  });

  it("returns the parent's own past_due and canceling subs on live seats, and only those", async () => {
    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );

    const { data, error } = await customer.rpc("get_my_enrollment_subscription_states");

    expect(error).toBeNull();
    const ours = myEnrollmentSubscriptionStates.parse(data).filter((r) =>
      [pastDueEnrollmentId, cancelingEnrollmentId].includes(r.enrollment_id),
    );
    // Past_due and the live seat's canceling appear, once each; the ended
    // seat's past_due, the healthy sub and the other family's do not.
    expect(ours).toHaveLength(2);
    const byId = new Map(ours.map((r) => [r.enrollment_id, r]));
    expect(byId.get(pastDueEnrollmentId)?.status).toBe("past_due");
    expect(byId.get(cancelingEnrollmentId)?.status).toBe("canceling");
    expect(byId.get(cancelingEnrollmentId)?.seat_id).toBe(cancelingSeatId);
  });

  it("returns cancel_at, beside current_period_end, on the canceling row so the UI can clamp access", async () => {
    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );

    const { data, error } = await customer.rpc("get_my_enrollment_subscription_states");

    expect(error).toBeNull();
    const rows = myEnrollmentSubscriptionStates.parse(data);
    const canceling = rows.find((r) => r.enrollment_id === cancelingEnrollmentId);
    expect(new Date(canceling!.current_period_end!).toISOString()).toBe(CANCEL_PERIOD_END);
    expect(new Date(canceling!.cancel_at!).toISOString()).toBe(CANCEL_AT);
    // A past_due row is not scheduled to end, and says so.
    const pastDue = rows.find((r) => r.enrollment_id === pastDueEnrollmentId);
    expect(pastDue!.cancel_at).toBeNull();
  });

  it("refuses a canceling subscription with no cancel_at", async () => {
    const seat = await seatFixture(admin, {
      productId: PRODUCT_ACTIVE,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER_2,
    });
    const { error } = await admin.from("family_subscriptions").insert({
      customer_id: TEST_IDS.CUSTOMER_2,
      seat_id: seat.seatId,
      stripe_subscription_id: "sub_ss_nocancelat",
      stripe_customer_id: "cus_ss_nocancelat",
      currency: "eur",
      status: "canceling",
      current_period_end: CANCEL_PERIOD_END,
      cancel_at: null,
    });
    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("chk_family_subscriptions_canceling_has_cancel_at");
  });

  it("returns the same rows for the gamer on those enrollments", async () => {
    const gamer = await createAuthenticatedClient(
      TEST_CREDENTIALS.GAMER.email,
      TEST_CREDENTIALS.GAMER.password,
    );

    const { data, error } = await gamer.rpc("get_my_enrollment_subscription_states");

    expect(error).toBeNull();
    const ids = myEnrollmentSubscriptionStates
      .parse(data)
      .map((r) => r.enrollment_id)
      .filter((id) => [pastDueEnrollmentId, cancelingEnrollmentId].includes(id))
      .sort();
    expect(ids).toEqual([pastDueEnrollmentId, cancelingEnrollmentId].sort());
  });

  it("never returns another family's subscriptions", async () => {
    const otherCustomer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER_2.email,
      TEST_CREDENTIALS.CUSTOMER_2.password,
    );

    const { data, error } = await otherCustomer.rpc("get_my_enrollment_subscription_states");

    expect(error).toBeNull();
    // CUSTOMER_2 *does* own a past_due sub here, so they see their own — the
    // point is they never see CUSTOMER's. Assert ours are absent.
    const ids = myEnrollmentSubscriptionStates.parse(data).map((r) => r.enrollment_id);
    expect(ids).not.toContain(pastDueEnrollmentId);
    expect(ids).not.toContain(cancelingEnrollmentId);
  });
});
