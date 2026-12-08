import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  insertPaidBooking,
  seatFixture,
} from "./product-helpers";
import { switchedClub } from "./seat-rpc-results";

/**
 * `admin_switch_club` — the database half of the admin club switch: an open,
 * subscribed seat on one paid consumer club ends, a seat on another starts in
 * the participant's enrollment there, and the subscription row moves to the new
 * seat with the price the route has already moved the Stripe subscription onto.
 *
 * The role gate itself is covered fixture-free by the spine's role × RPC matrix;
 * one non-admin case lives here anyway, because this RPC moves money's anchor
 * and "who may call it" is worth asserting where the fixtures are.
 *
 * What needs fixtures is everything else: the two periods it writes (and what
 * stays on the old one), the refusals that keep it off a seat with nothing to
 * bill, the tables refusing a second open seat rather than a pre-check, and the
 * lock ordering — two admins switching in opposite directions at the same
 * moment must queue, not deadlock.
 *
 * Product UUIDs 6d0-6d4 (see the product-helpers allocation registry).
 */

const CLUB_A = "00000000-0000-0000-0000-0000000006d0";
const CLUB_B = "00000000-0000-0000-0000-0000000006d1";
const FREE_CLUB = "00000000-0000-0000-0000-0000000006d2";

/** One group on each paid club: the admin's placement, and its opposite. */
const GROUP_ON_B = "00000000-0000-0000-0000-0000000006d3";
const GROUP_ON_A = "00000000-0000-0000-0000-0000000006d4";
/** A group id no product has, for the refusal that is not about the source. */
const UNKNOWN_GROUP = "00000000-0000-0000-0000-0000000006df";

const PRICE_A = "price_test_move_source";
const PRICE_B = "price_test_move_target";

/** Each seat carries its own paid booking, so the case can see where it goes. */
const CHECKOUT_SESSION_PREFIX = "cs_test_admin_switch_";

describe("admin_switch_club", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let customerAuth: SupabaseClient<Database>;
  let subCounter = 0;
  let seatCounter = 0;
  const seatBookings = new Map<string, string>();

  /**
   * Writes a seat directly. A paid consumer club is exactly the shape
   * `admin_enroll_participant` refuses — its seat needs a subscription that RPC
   * cannot create — so the fixtures this file needs cannot be built through it.
   */
  async function seat(
    productId: string,
    participantId: string = TEST_IDS.GAMER,
    groupId: string | null = null,
  ): Promise<string> {
    seatCounter += 1;
    const bookingId = await insertPaidBooking(admin, {
      productId,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
      checkoutSessionId: `${CHECKOUT_SESSION_PREFIX}${seatCounter}`,
    });
    const { seatId } = await seatFixture(admin, {
      productId,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
      groupId,
      bookingId,
      startCause: "booked",
    });
    seatBookings.set(seatId, bookingId);
    return seatId;
  }

  /** Hangs a subscription row in `status` off a seat, priced at the source. */
  async function subscribe(seatId: string, status = "active"): Promise<string> {
    subCounter += 1;
    const subscriptionId = `sub_admin_switch_${subCounter}`;
    const { error } = await admin.from("family_subscriptions").insert({
      seat_id: seatId,
      customer_id: TEST_IDS.CUSTOMER,
      stripe_subscription_id: subscriptionId,
      stripe_customer_id: `cus_admin_switch_${subCounter}`,
      stripe_price_id: PRICE_A,
      currency: "eur",
      status,
    });
    if (error) throw new Error(`subscribe failed: ${error.message}`);
    return subscriptionId;
  }

  /** A seated, subscribed gamer on CLUB_A — the shape a switch starts from. */
  async function subscribedSeatOnA(
    participantId: string = TEST_IDS.GAMER,
    groupId: string | null = null,
  ): Promise<{ seatId: string; subscriptionId: string }> {
    const seatId = await seat(CLUB_A, participantId, groupId);
    return { seatId, subscriptionId: await subscribe(seatId) };
  }

  function switchClub(
    seatId: string,
    options: {
      client?: SupabaseClient<Database>;
      target?: string;
      price?: string;
      expectedSource?: string;
      expectedPrice?: string;
      groupId?: string;
    } = {},
  ) {
    return (options.client ?? adminAuth).rpc("admin_switch_club", {
      p_seat_id: seatId,
      p_target_product_id: options.target ?? CLUB_B,
      p_stripe_price_id: options.price ?? PRICE_B,
      p_expected_source_product_id: options.expectedSource ?? CLUB_A,
      p_expected_stripe_price_id: options.expectedPrice ?? PRICE_A,
      p_group_id: options.groupId,
    });
  }

  async function readSeat(seatId: string) {
    const { data, error } = await admin
      .from("seats")
      .select(
        "enrollment_id, product_id, participant_id, customer_id, booking_id, started_at, start_cause, started_by, ended_at, end_cause, ended_by",
      )
      .eq("id", seatId)
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  async function placementsOf(seatId: string) {
    const { data, error } = await admin
      .from("seat_placements")
      .select("group_id, started_at, start_cause, started_by, ended_at, end_cause, ended_by")
      .eq("seat_id", seatId)
      .order("started_at");
    if (error) throw new Error(error.message);
    return data;
  }

  /** The seats on a product, ended ones included. */
  async function seatsOn(productId: string) {
    const { data, error } = await admin
      .from("seats")
      .select("id, enrollment_id, ended_at")
      .eq("product_id", productId)
      .order("started_at");
    if (error) throw new Error(error.message);
    return data;
  }

  /** A subscription row, found by its Stripe id, since its seat is what moves. */
  async function readSubscription(subscriptionId: string) {
    const { data, error } = await admin
      .from("family_subscriptions")
      .select("seat_id, stripe_price_id, status, ended_at")
      .eq("stripe_subscription_id", subscriptionId)
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  /** What a refused call must leave as it found: the seat open, the price at the source, nothing on CLUB_B. */
  async function expectUntouched(seatId: string, subscriptionId: string) {
    const row = await readSeat(seatId);
    expect(row.ended_at).toBeNull();
    expect(row.product_id).toBe(CLUB_A);
    expect(await readSubscription(subscriptionId)).toMatchObject({
      seat_id: seatId,
      stripe_price_id: PRICE_A,
    });
    expect(await seatsOn(CLUB_B)).toEqual([]);
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    customerAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );

    await deleteTestProducts(admin, [CLUB_A, CLUB_B, FREE_CLUB]);
    // Uncapped on purpose: the cap is deliberately NOT enforced by this RPC, so
    // a fixture that could hit one would be asserting on a rule that is not
    // there.
    await createTestProduct({ id: CLUB_A, productType: "consumer_club", seatCount: null });
    await createTestProduct({ id: CLUB_B, productType: "consumer_club", seatCount: null });
    await createTestProduct({
      id: FREE_CLUB,
      productType: "consumer_club",
      billingMode: "free",
      seatCount: null,
    });

    // One group per paid club, which is the whole point of the pair: the
    // placement argument has to be told apart from a group of the club the seat
    // is LEAVING, and that is the mistake a dialog opened on the source makes.
    const { error } = await admin.from("product_groups").insert([
      { id: GROUP_ON_B, product_id: CLUB_B, name: "Target group" },
      { id: GROUP_ON_A, product_id: CLUB_A, name: "Source group" },
    ]);
    if (error) throw new Error(`group fixtures failed: ${error.message}`);
  });

  // family_subscriptions cascade from seats, so this clears both.
  beforeEach(async () => {
    await eraseEnrollments(admin, (q) => q.in("product_id", [CLUB_A, CLUB_B, FREE_CLUB]));
  });
  afterAll(async () => {
    await deleteTestProducts(admin, [CLUB_A, CLUB_B, FREE_CLUB]);
  });

  it("refuses a non-admin", async () => {
    const { seatId, subscriptionId } = await subscribedSeatOnA();

    const { error } = await switchClub(seatId, { client: customerAuth });

    expect(error?.code).toBe("42501");
    await expectUntouched(seatId, subscriptionId);
  });

  it("ends the seat and starts one on the other club's enrollment, and the subscription follows", async () => {
    const { seatId, subscriptionId } = await subscribedSeatOnA();

    const { data, error } = await switchClub(seatId);

    expect(error).toBeNull();
    const parsed = switchedClub.parse(data);
    expect(parsed).toMatchObject({
      source_seat_id: seatId,
      source_product_id: CLUB_A,
      target_product_id: CLUB_B,
      // The shared placement rule applied to the target: a PAID product always
      // lands its seat in the unassigned inbox, whatever its group list holds.
      group_id: null,
      stripe_subscription_id: subscriptionId,
    });
    expect(parsed.target_seat_id).not.toBe(seatId);

    // The old seat ends, by the admin, for the switch, and keeps the booking
    // that bought it.
    const old = await readSeat(seatId);
    expect(old).toMatchObject({
      product_id: CLUB_A,
      end_cause: "club_switched",
      ended_by: TEST_IDS.ADMIN,
      booking_id: seatBookings.get(seatId),
    });
    expect(old.ended_at).not.toBeNull();

    // The new seat starts at that instant on CLUB_B, in the enrollment the
    // answer names — a different product, so a different enrollment.
    const started = await readSeat(parsed.target_seat_id);
    expect(started).toMatchObject({
      enrollment_id: parsed.target_enrollment_id,
      product_id: CLUB_B,
      participant_id: TEST_IDS.GAMER,
      customer_id: TEST_IDS.CUSTOMER,
      // The booking travels with the family onto the new seat, as on the old.
      booking_id: seatBookings.get(seatId),
      start_cause: "club_switched",
      started_by: TEST_IDS.ADMIN,
      ended_at: null,
    });
    expect(started.started_at).toBe(old.ended_at);
    expect(parsed.target_enrollment_id).not.toBe(old.enrollment_id);
    const { data: enrollment } = await admin
      .from("enrollments")
      .select("product_id, participant_id")
      .eq("id", parsed.target_enrollment_id)
      .single();
    expect(enrollment).toEqual({ product_id: CLUB_B, participant_id: TEST_IDS.GAMER });

    // The subscription row is the new seat's now, re-priced and still live:
    // ending the old seat did not cancel it.
    expect(await readSubscription(subscriptionId)).toEqual({
      seat_id: parsed.target_seat_id,
      stripe_price_id: PRICE_B,
      status: "active",
      ended_at: null,
    });
  });

  it("adds the seat to the enrollment the participant already has on the target", async () => {
    // A gamer who was on CLUB_B before and left: the switch back is a rejoin,
    // one enrollment with two seats, never a second card.
    const earlier = await seat(CLUB_B);
    const ended = await admin.rpc("end_seat", { p_seat_id: earlier, p_cause: "admin_removed" });
    expect(ended.error).toBeNull();
    const { enrollment_id: enrollmentOnB } = await readSeat(earlier);
    const { seatId } = await subscribedSeatOnA();

    const { data, error } = await switchClub(seatId);

    expect(error).toBeNull();
    const parsed = switchedClub.parse(data);
    expect(parsed.target_enrollment_id).toBe(enrollmentOnB);
    expect((await seatsOn(CLUB_B)).map((s) => s.id)).toEqual([earlier, parsed.target_seat_id]);
    const { count } = await admin
      .from("enrollments")
      .select("id", { count: "exact", head: true })
      .eq("product_id", CLUB_B)
      .eq("participant_id", TEST_IDS.GAMER);
    expect(count).toBe(1);
  });

  it("places the new seat in the group the admin names, and ends the old placement with the old seat", async () => {
    // The whole reason the argument exists: without it a paid target always
    // resolves to the unassigned inbox and the admin has a second job.
    const { seatId } = await subscribedSeatOnA(TEST_IDS.GAMER, GROUP_ON_A);

    const { data, error } = await switchClub(seatId, { groupId: GROUP_ON_B });

    expect(error).toBeNull();
    const parsed = switchedClub.parse(data);
    expect(parsed.group_id).toBe(GROUP_ON_B);

    const old = await readSeat(seatId);
    expect(await placementsOf(seatId)).toEqual([
      expect.objectContaining({
        group_id: GROUP_ON_A,
        ended_at: old.ended_at,
        end_cause: "seat_ended",
        ended_by: TEST_IDS.ADMIN,
      }),
    ]);
    expect(await placementsOf(parsed.target_seat_id)).toEqual([
      expect.objectContaining({
        group_id: GROUP_ON_B,
        started_at: old.ended_at,
        start_cause: "with_seat",
        started_by: TEST_IDS.ADMIN,
        ended_at: null,
      }),
    ]);
  });

  it("refuses a group of the SOURCE club — the mistake a dialog opened there makes", async () => {
    const { seatId, subscriptionId } = await subscribedSeatOnA();

    const { error } = await switchClub(seatId, { groupId: GROUP_ON_A });

    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("not a group of the target");
    // The statement rolled back whole: the seat did not end and the
    // subscription was not re-priced either.
    await expectUntouched(seatId, subscriptionId);
  });

  it("refuses a group id no product has", async () => {
    const { seatId, subscriptionId } = await subscribedSeatOnA();

    const { error } = await switchClub(seatId, { groupId: UNKNOWN_GROUP });

    // The same refusal as a foreign group, deliberately: the function asks one
    // question — is this a group OF THE TARGET — and "no row" is the answer to
    // it whether the row is elsewhere or nowhere.
    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("not a group of the target");
    await expectUntouched(seatId, subscriptionId);
  });

  it("refuses a seat that is not on the product the check read it on", async () => {
    const { seatId, subscriptionId } = await subscribedSeatOnA();

    const { error } = await switchClub(seatId, {
      target: FREE_CLUB,
      expectedSource: CLUB_B,
    });

    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("the seat has moved");
    await expectUntouched(seatId, subscriptionId);
  });

  it("refuses the same switch pressed again — the seat has moved", async () => {
    // The stale-dialog case: the sheet was opened on the seat, another admin
    // switched it, and the press arrives naming the seat that has since ended.
    // By then the route has moved the money, so the only honest answer is the
    // refusal it answers with a conflict.
    const { seatId, subscriptionId } = await subscribedSeatOnA();
    const first = await switchClub(seatId);
    expect(first.error).toBeNull();
    const { target_seat_id: targetSeatId } = switchedClub.parse(first.data);

    const { error } = await switchClub(seatId);

    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("the seat has moved");
    expect((await seatsOn(CLUB_B)).map((s) => s.id)).toEqual([targetSeatId]);
    expect((await readSubscription(subscriptionId)).seat_id).toBe(targetSeatId);
  });

  it("refuses a subscription that has been re-priced since the check", async () => {
    // What a Stripe idempotency key cannot catch: a replayed update answers
    // with the FIRST request's stored response without touching the
    // subscription, so the route can believe it moved a price that has since
    // become something else. The expected price is what makes the RPC the
    // second line of that defence.
    const { seatId, subscriptionId } = await subscribedSeatOnA();
    const { error: repriceError } = await admin
      .from("family_subscriptions")
      .update({ stripe_price_id: "price_somebody_else_moved_it" })
      .eq("seat_id", seatId);
    if (repriceError) throw new Error(repriceError.message);

    const { error } = await switchClub(seatId);

    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("the price has changed");
    expect((await readSeat(seatId)).ended_at).toBeNull();
    expect((await readSubscription(subscriptionId)).stripe_price_id).toBe(
      "price_somebody_else_moved_it",
    );
  });

  it("refuses a seat with no subscription row at all", async () => {
    const seatId = await seat(CLUB_A);

    const { error } = await switchClub(seatId);

    expect(error?.code).toBe("55000");
    expect((await readSeat(seatId)).ended_at).toBeNull();
  });

  it("refuses a seat whose subscription is cancelled — that is no live subscription", async () => {
    // The same predicate admin_remove_seat refuses ON, read from the opposite
    // side: a dunning-dead subscription is stored as `cancelled` and has no
    // price left to swap. Such a seat leaves through removal.
    const seatId = await seat(CLUB_A);
    const subscriptionId = await subscribe(seatId, "cancelled");

    const { error } = await switchClub(seatId);

    expect(error?.code).toBe("55000");
    expect((await readSeat(seatId)).ended_at).toBeNull();
    expect((await readSubscription(subscriptionId)).stripe_price_id).toBe(PRICE_A);
  });

  it("refuses a target that is the source", async () => {
    const { seatId, subscriptionId } = await subscribedSeatOnA();

    const { error } = await switchClub(seatId, { target: CLUB_A });

    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("(same product)");
    await expectUntouched(seatId, subscriptionId);
  });

  it("refuses a no-charge target — there is no subscription price to move to", async () => {
    const { seatId, subscriptionId } = await subscribedSeatOnA();

    const { error } = await switchClub(seatId, { target: FREE_CLUB });

    expect(error?.code).toBe("23514");
    await expectUntouched(seatId, subscriptionId);
  });

  it("refuses a seat that has ended", async () => {
    const seatId = await seat(CLUB_A);
    const ended = await admin.rpc("end_seat", { p_seat_id: seatId, p_cause: "admin_removed" });
    expect(ended.error).toBeNull();

    const { error } = await switchClub(seatId);

    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("not active");
    expect(await seatsOn(CLUB_B)).toEqual([]);
  });

  it("refuses an unknown seat", async () => {
    const { error } = await switchClub("00000000-0000-0000-0000-00000000dead");

    expect(error?.code).toBe("P0002");
  });

  it("refuses an unknown target product", async () => {
    const { seatId, subscriptionId } = await subscribedSeatOnA();

    const { error } = await switchClub(seatId, {
      target: "00000000-0000-0000-0000-00000000dead",
    });

    expect(error?.code).toBe("P0002");
    await expectUntouched(seatId, subscriptionId);
  });

  it("is refused by the tables when the participant already holds a seat on the target", async () => {
    // A child who already sits in the target club cannot have a second open
    // seat in their enrollment there. Deliberately NOT pre-checked in SQL: the
    // commit route pre-flights it with a plain read before touching Stripe,
    // and the table is what makes the remaining race safe.
    const { seatId, subscriptionId } = await subscribedSeatOnA();
    const heldOnB = await seat(CLUB_B);

    const { error } = await switchClub(seatId);

    expect(error?.code).toBe("23505");
    // The whole statement rolled back: the seat is open, the price stands, and
    // the seat on CLUB_B is the only one there.
    expect((await readSeat(seatId)).ended_at).toBeNull();
    expect((await readSubscription(subscriptionId)).stripe_price_id).toBe(PRICE_A);
    expect((await seatsOn(CLUB_B)).map((s) => [s.id, s.ended_at])).toEqual([[heldOnB, null]]);
  });

  it("lets two admins switch in opposite directions at once without deadlocking", async () => {
    // The reason both product rows are locked in ONE statement ORDERED BY id.
    // Locked in the order each call happens to name them, these two transactions
    // would each hold what the other wants; ordered by id they queue on the same
    // row first and one simply waits.
    //
    // This case DOCUMENTS that intent rather than guaranteeing it is exercised:
    // two fast PostgREST calls under `Promise.all` overlap for microseconds, so
    // a dropped ORDER BY would pass here nearly always. PostgREST offers no
    // barrier — no shared session to hold a transaction open across the two
    // calls — so there is nothing to make the overlap deterministic. It fails
    // loudly if the ordering is dropped AND the two happen to collide, and it
    // is here so a reader of the function knows why the ORDER BY is load-bearing.
    const aToB = await subscribedSeatOnA(TEST_IDS.GAMER);
    const bToA = await seat(CLUB_B, TEST_IDS.GAMER_2);
    const bToASubscription = await subscribe(bToA);

    const [first, second] = await Promise.all([
      switchClub(aToB.seatId),
      switchClub(bToA, { target: CLUB_A, price: PRICE_A, expectedSource: CLUB_B }),
    ]);

    // 40P01 is the failure this ordering exists to rule out; naming it makes a
    // regression readable rather than "one of them errored".
    expect(first.error?.code).not.toBe("40P01");
    expect(second.error?.code).not.toBe("40P01");
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();

    const toB = switchedClub.parse(first.data);
    const toA = switchedClub.parse(second.data);
    expect((await readSeat(toB.target_seat_id)).product_id).toBe(CLUB_B);
    expect((await readSeat(toA.target_seat_id)).product_id).toBe(CLUB_A);
    expect(await readSubscription(aToB.subscriptionId)).toMatchObject({
      seat_id: toB.target_seat_id,
      stripe_price_id: PRICE_B,
    });
    expect(await readSubscription(bToASubscription)).toMatchObject({
      seat_id: toA.target_seat_id,
      stripe_price_id: PRICE_A,
    });
  });
});
