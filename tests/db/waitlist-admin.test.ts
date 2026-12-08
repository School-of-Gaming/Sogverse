import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  insertPaidBooking,
  seatFixture,
} from "./product-helpers";
import { waitlistPositionResult } from "@/services/participations/participations.contracts";
import { productGroupsSnapshot } from "@/services/groups/groups.contracts";
import {
  bookedSeat,
  demoted as demotedAnswer,
  joinedLine,
  promoted as promotedAnswer,
} from "./seat-rpc-results";

/**
 * Admin waitlist read + promote/demote, and the self-position RPC. Covers:
 *  - get_product_groups_with_details surfaces the waitlist in derived order
 *    (waitlisted_at, id), parsed through the productGroupsSnapshot contract,
 *    carrying the money flags the admin panel decides a drag from:
 *    has_live_subscription on a seat, status-filtered, and has_payment_marker.
 *  - promote_from_waitlist deletes the entry and starts a seat in the
 *    participant's enrollment (capacity override, group placement, the
 *    entry's booking carried, noop once the entry has gone).
 *  - demote_to_waitlist ends a seat and files an entry at the back of the
 *    waitlist, and refuses a seat carrying a live Stripe subscription — on any
 *    product type (the refusal keys on the subscription itself, not on the
 *    product type standing in for it). "Live" means status is anything
 *    but `cancelled`: past_due still refuses, a dunning-dead row does
 *    not, because otherwise the seat could never be freed at all.
 *  - get_waitlist_position returns the owner's 1-based position and NULL for a
 *    non-owner.
 *  - the admin RPCs reject a non-admin caller.
 *
 * Product UUIDs 5c7, 5f6 (see product-helpers allocation registry). The muni
 * product points at LOCATION_MUNICIPALITY to satisfy the online-muni location
 * constraints; the club is a FREE consumer_club — the shape a product-type
 * rule would wrongly refuse, and the reason the refusal keys on the
 * subscription. Both seeded gamers (GAMER, GAMER_2) are children of CUSTOMER.
 */

const PRODUCT_MUNI = "00000000-0000-0000-0000-0000000005c7";
const PRODUCT_FREE_CLUB = "00000000-0000-0000-0000-0000000005f6";
const FAR_FUTURE = "2099-12-31";

describe("waitlist — admin read + promote/demote + self position", () => {
  let admin: SupabaseClient<Database>;
  let adminUser: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  let customer2: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminUser = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    customer2 = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER_2.email,
      TEST_CREDENTIALS.CUSTOMER_2.password,
    );

    await deleteTestProducts(admin, [PRODUCT_MUNI, PRODUCT_FREE_CLUB]);
    await createTestProduct({
      id: PRODUCT_MUNI,
      productType: "municipality_club",
      billingMode: "external_contract",
      locationId: TEST_IDS.LOCATION_MUNICIPALITY,
      endDate: FAR_FUTURE,
      seatCount: 1,
      waitlistEnabled: true,
    });
    await createTestProduct({
      id: PRODUCT_FREE_CLUB,
      productType: "consumer_club",
      billingMode: "free",
      seatCount: null,
      waitlistEnabled: true,
    });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [PRODUCT_MUNI, PRODUCT_FREE_CLUB]);
  });

  afterEach(async () => {
    // Erasing the enrollments takes their seats' family_subscriptions rows
    // with them, which is what the subscribed-demote tests below rely on.
    await admin
      .from("waitlist_entries")
      .delete()
      .in("product_id", [PRODUCT_MUNI, PRODUCT_FREE_CLUB]);
    await eraseEnrollments(admin, (q) =>
      q.in("product_id", [PRODUCT_MUNI, PRODUCT_FREE_CLUB]),
    );
    await admin.from("product_groups").delete().eq("product_id", PRODUCT_MUNI);
    await admin
      .from("products")
      .update({ seat_count: 1 })
      .eq("id", PRODUCT_MUNI);
  });

  /**
   * Adds a gamer to the waitlist; returns the entry's id.
   *
   * Goes through the guarded wrapper rather than the engine: service_role holds
   * no EXECUTE on join_waitlist, so the admin client cannot
   * reach it. CUSTOMER is the parent of both seeded gamers, which is what the
   * engine's parent-of-gamer check wants.
   */
  async function joinWaitlist(gamerId: string): Promise<string> {
    const res = await customer.rpc("join_product_waitlist", {
      p_product_id: PRODUCT_MUNI,
      p_participant_id: gamerId,
    });
    expect(res.error).toBeNull();
    return joinedLine.parse(res.data).waitlist_entry_id;
  }

  /** Registers a gamer on an (external) seat; returns the seat id. */
  async function registerActive(gamerId: string): Promise<string> {
    const res = await admin.rpc("create_booking", {
      p_product_id: PRODUCT_MUNI,
      p_participant_id: gamerId,
      p_customer_id: TEST_IDS.CUSTOMER,
      p_purchase_shape: "external",
      p_currency: "eur",
    });
    expect(res.error).toBeNull();
    const parsed = bookedSeat.parse(res.data);
    if (parsed.kind !== "external_active") throw new Error(parsed.kind);
    return parsed.seat_id;
  }

  async function subscribe(seatId: string, subId: string, status: string) {
    const { error } = await admin.from("family_subscriptions").insert({
      seat_id: seatId,
      customer_id: TEST_IDS.CUSTOMER,
      stripe_subscription_id: subId,
      stripe_customer_id: `cus_${subId}`,
      currency: "eur",
      status,
    });
    expect(error).toBeNull();
  }

  async function seatRow(seatId: string) {
    const { data } = await admin
      .from("seats")
      .select("enrollment_id, booking_id, ended_at, end_cause, ended_by, start_cause, started_by")
      .eq("id", seatId)
      .single();
    return data!;
  }

  async function entryOf(gamerId: string, productId = PRODUCT_MUNI) {
    const { data } = await admin
      .from("waitlist_entries")
      .select("id, booking_id, waitlisted_at")
      .eq("product_id", productId)
      .eq("participant_id", gamerId)
      .maybeSingle();
    return data;
  }

  it("get_product_groups_with_details returns the waitlist in derived order", async () => {
    // GAMER joins first, GAMER_2 second → that's the waitlist order.
    await joinWaitlist(TEST_IDS.GAMER);
    await joinWaitlist(TEST_IDS.GAMER_2);

    const res = await adminUser.rpc("get_product_groups_with_details", {
      p_product_id: PRODUCT_MUNI,
    });
    expect(res.error).toBeNull();

    const snapshot = productGroupsSnapshot.parse(res.data);
    expect(snapshot.waitlist).toHaveLength(2);
    expect(snapshot.waitlist.map((p) => p.participant_id)).toEqual([
      TEST_IDS.GAMER,
      TEST_IDS.GAMER_2,
    ]);
    // Waitlist entries never carry a seat, so none leak into the active lists.
    expect(snapshot.unassigned).toHaveLength(0);
  });

  it("get_product_groups_with_details flags which seats carry a live subscription", async () => {
    // The field exists so the panel's demote dialog can fire from the drag
    // handler without asking the database once per chip. Two members on one
    // product, one of them subscribed: the flag has to separate them.
    const subscribed = await seatFixture(admin, {
      productId: PRODUCT_FREE_CLUB,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    });
    await seatFixture(admin, {
      productId: PRODUCT_FREE_CLUB,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
    });
    await subscribe(subscribed.seatId, "sub_snapshot_flag_test", "active");

    const res = await adminUser.rpc("get_product_groups_with_details", {
      p_product_id: PRODUCT_FREE_CLUB,
    });
    expect(res.error).toBeNull();

    const snapshot = productGroupsSnapshot.parse(res.data);
    const flags = Object.fromEntries(
      snapshot.unassigned.map((p) => [p.participant_id, p.has_live_subscription]),
    );
    expect(flags).toEqual({
      [TEST_IDS.GAMER]: true,
      [TEST_IDS.GAMER_2]: false,
    });
    // Neither seat went through Checkout, so no money ever arrived for either
    // and the payment marker is false on both.
    expect(snapshot.unassigned.every((p) => !p.has_payment_marker)).toBe(true);
  });

  it("get_product_groups_with_details flags which waitlist entries money once arrived for", async () => {
    // The promote dialog's condition. Both entries are otherwise identical; the
    // marker is a booking in a paid shape, which a demotion carries onto the
    // entry it files. So it is what separates a camper who genuinely paid and
    // was later moved to the waitlist — who promotes back with a plain drag —
    // from a family that only ever joined the queue, who gets the dialog.
    const paid = await joinWaitlist(TEST_IDS.GAMER);
    await joinWaitlist(TEST_IDS.GAMER_2);
    const paidBooking = await insertPaidBooking(admin, {
      productId: PRODUCT_MUNI,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      checkoutSessionId: "cs_test_waitlist_marker",
    });
    await admin
      .from("waitlist_entries")
      .update({ booking_id: paidBooking })
      .eq("id", paid);

    const res = await adminUser.rpc("get_product_groups_with_details", {
      p_product_id: PRODUCT_MUNI,
    });
    expect(res.error).toBeNull();

    const snapshot = productGroupsSnapshot.parse(res.data);
    const markers = Object.fromEntries(
      snapshot.waitlist.map((p) => [p.participant_id, p.has_payment_marker]),
    );
    expect(markers).toEqual({
      [TEST_IDS.GAMER]: true,
      [TEST_IDS.GAMER_2]: false,
    });
  });

  it("get_product_groups_with_details treats a cancelled subscription as not live", async () => {
    // A dunning-exhausted subscription (Stripe `unpaid`) is stored as
    // `cancelled` and never fires subscription.deleted, so the row outlives
    // anything Stripe will ever bill. Reporting it as live would make the seat
    // unmovable and unremovable.
    const { seatId } = await seatFixture(admin, {
      productId: PRODUCT_FREE_CLUB,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    });
    await subscribe(seatId, "sub_snapshot_dead", "cancelled");

    const res = await adminUser.rpc("get_product_groups_with_details", {
      p_product_id: PRODUCT_FREE_CLUB,
    });
    expect(res.error).toBeNull();

    const snapshot = productGroupsSnapshot.parse(res.data);
    expect(snapshot.unassigned).toHaveLength(1);
    expect(snapshot.unassigned[0].has_live_subscription).toBe(false);
  });

  it("promote_from_waitlist seats a gamer over a full cap (capacity override)", async () => {
    // 1 seat, taken by GAMER. GAMER_2 waits.
    await registerActive(TEST_IDS.GAMER);
    const waiting = await joinWaitlist(TEST_IDS.GAMER_2);
    const entry = await entryOf(TEST_IDS.GAMER_2);

    const res = await adminUser.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: waiting,
    });
    expect(res.error).toBeNull();
    const promoted = promotedAnswer.parse(res.data);
    expect(promoted).toMatchObject({
      kind: "promoted",
      product_id: PRODUCT_MUNI,
      group_id: null,
    });

    // The entry left the line; the seat carries its booking and says who
    // started it and why.
    expect(await entryOf(TEST_IDS.GAMER_2)).toBeNull();
    expect(await seatRow(promoted.seat_id)).toEqual({
      enrollment_id: promoted.enrollment_id,
      booking_id: entry!.booking_id,
      ended_at: null,
      end_cause: null,
      ended_by: null,
      start_cause: "promoted_from_waitlist",
      started_by: TEST_IDS.ADMIN,
    });
    const { data: placements } = await admin
      .from("seat_placements")
      .select("id")
      .eq("seat_id", promoted.seat_id);
    expect(placements).toEqual([]);

    // Override is real: active_count now exceeds the 1-seat cap.
    const { data: counts } = await admin
      .from("product_seat_counts")
      .select("active_count, waitlist_count")
      .eq("product_id", PRODUCT_MUNI)
      .single();
    expect(counts?.active_count).toBe(2);
    expect(counts?.waitlist_count).toBe(0);
  });

  it("promote_from_waitlist places the gamer into the given group from the seat's first instant", async () => {
    const { data: group } = await admin
      .from("product_groups")
      .insert({ product_id: PRODUCT_MUNI, name: "Group A" })
      .select("id")
      .single();
    const waiting = await joinWaitlist(TEST_IDS.GAMER);

    const res = await adminUser.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: waiting,
      p_group_id: group!.id,
    });
    expect(res.error).toBeNull();
    const promoted = promotedAnswer.parse(res.data);
    expect(promoted.group_id).toBe(group!.id);

    const { data: seat } = await admin
      .from("seats")
      .select("started_at")
      .eq("id", promoted.seat_id)
      .single();
    const { data: placement } = await admin
      .from("seat_placements")
      .select("group_id, started_at, start_cause, started_by, ended_at")
      .eq("seat_id", promoted.seat_id)
      .single();
    expect(placement).toMatchObject({
      group_id: group!.id,
      start_cause: "with_seat",
      started_by: TEST_IDS.ADMIN,
      ended_at: null,
    });
    expect(new Date(placement!.started_at).getTime()).toBe(
      new Date(seat!.started_at).getTime(),
    );
  });

  it("promote_from_waitlist cannot seat the gamer in another product's group", async () => {
    // Refused by the placement's composite foreign key on the promotion's own
    // write, which rolls the whole promotion back.
    const { data: foreign } = await admin
      .from("product_groups")
      .insert({ product_id: PRODUCT_FREE_CLUB, name: "Another product's group" })
      .select("id")
      .single();
    const waiting = await joinWaitlist(TEST_IDS.GAMER);

    try {
      const res = await adminUser.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: waiting,
        p_group_id: foreign!.id,
      });
      expect(res.error?.code).toBe("23503");

      // Nothing moved: the entry is still in line and no seat started.
      expect((await entryOf(TEST_IDS.GAMER))?.id).toBe(waiting);
      const { data: seats } = await admin
        .from("seats")
        .select("id")
        .eq("product_id", PRODUCT_MUNI)
        .eq("participant_id", TEST_IDS.GAMER);
      expect(seats).toEqual([]);
    } finally {
      await admin.from("product_groups").delete().eq("id", foreign!.id);
    }
  });

  it("promote_from_waitlist refuses an id that is no waitlist entry, a seat's included", async () => {
    const seatId = await registerActive(TEST_IDS.GAMER);

    const res = await adminUser.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: seatId,
    });
    expect(res.error?.code).toBe("P0002");
  });

  it("demote_to_waitlist ends the seat and files an entry at the back of the waitlist", async () => {
    // GAMER already waiting (front of the line); GAMER_2 seated, in a group.
    await joinWaitlist(TEST_IDS.GAMER);
    const { data: group } = await admin
      .from("product_groups")
      .insert({ product_id: PRODUCT_MUNI, name: "Group D" })
      .select("id")
      .single();
    const seatId = await registerActive(TEST_IDS.GAMER_2);
    // A single group on a no-charge product: the booking placed the seat.
    // The group was added before the booking, so it is the only one.
    const { data: placedBefore } = await admin
      .from("seat_placements")
      .select("group_id")
      .eq("seat_id", seatId)
      .single();
    expect(placedBefore?.group_id).toBe(group!.id);

    const res = await adminUser.rpc("demote_to_waitlist", { p_seat_id: seatId });
    expect(res.error).toBeNull();
    const demoted = demotedAnswer.parse(res.data);
    expect(demoted).toMatchObject({
      kind: "demoted",
      seat_id: seatId,
      product_id: PRODUCT_MUNI,
    });

    const seat = await seatRow(seatId);
    expect(seat).toMatchObject({ end_cause: "demoted_to_waitlist", ended_by: TEST_IDS.ADMIN });
    expect(seat.ended_at).not.toBeNull();
    const { data: placement } = await admin
      .from("seat_placements")
      .select("ended_at, end_cause, ended_by")
      .eq("seat_id", seatId)
      .single();
    expect(placement).toMatchObject({ end_cause: "seat_ended", ended_by: TEST_IDS.ADMIN });
    expect(new Date(placement!.ended_at!).getTime()).toBe(new Date(seat.ended_at!).getTime());

    // The entry carries the seat's booking and stands behind the gamer already
    // waiting.
    const front = await entryOf(TEST_IDS.GAMER);
    const back = await entryOf(TEST_IDS.GAMER_2);
    expect(back?.id).toBe(demoted.waitlist_entry_id);
    expect(back?.booking_id).toBe(seat.booking_id);
    expect(new Date(back!.waitlisted_at).getTime()).toBeGreaterThan(
      new Date(front!.waitlisted_at).getTime(),
    );

    // A second press on the same chip is answered without an error.
    const again = await adminUser.rpc("demote_to_waitlist", { p_seat_id: seatId });
    expect(again.error).toBeNull();
    expect(again.data).toEqual({ kind: "noop" });
  });

  it("demote_to_waitlist refuses a seat that ended some other way", async () => {
    const seatId = await registerActive(TEST_IDS.GAMER);
    await admin.rpc("end_seat", { p_seat_id: seatId, p_cause: "admin_removed" });

    const res = await adminUser.rpc("demote_to_waitlist", { p_seat_id: seatId });
    expect(res.error?.code).toBe("23514");
    expect(await entryOf(TEST_IDS.GAMER)).toBeNull();
  });

  it("demote_to_waitlist refuses a seat with a live Stripe subscription, whatever the product type", async () => {
    // Ending the seat ends its subscription row while Stripe would go on
    // billing a family who is only waiting.
    //
    // Deliberately staged on the MUNI product: a refusal keyed on product
    // type would let a subscription attached to anything else walk
    // straight through. The refusal keys on the subscription itself, so
    // the type here is exactly the one a type rule would wave past.
    const seatId = await registerActive(TEST_IDS.GAMER);
    await subscribe(seatId, "sub_demote_refusal_test", "active");

    const res = await adminUser.rpc("demote_to_waitlist", { p_seat_id: seatId });

    // The same errcode admin_remove_seat raises for the same condition, so one
    // refusal maps to one message wherever it is reached.
    expect(res.error?.code).toBe("55000");
    // Refused, not partially applied — the member keeps the seat they pay for.
    expect((await seatRow(seatId)).ended_at).toBeNull();
    expect(await entryOf(TEST_IDS.GAMER)).toBeNull();
  });

  it("demote_to_waitlist still refuses a past_due subscription — dunning is not death", async () => {
    // The refusal is "not cancelled", and past_due is the value most likely
    // to be mistaken for dead. It is not: Stripe is still retrying, and the
    // subscription can recover on the next attempt.
    const seatId = await registerActive(TEST_IDS.GAMER);
    await subscribe(seatId, "sub_demote_past_due", "past_due");

    const res = await adminUser.rpc("demote_to_waitlist", { p_seat_id: seatId });

    expect(res.error?.code).toBe("55000");
    expect((await seatRow(seatId)).ended_at).toBeNull();
  });

  it("demote_to_waitlist allows a seat whose subscription is cancelled", async () => {
    // The webhook UPDATES status in place rather than deleting the row, and a
    // subscription Stripe gave up dunning (`unpaid`) lands as `cancelled`
    // without ever firing subscription.deleted. A plain row-existence test
    // would let that dead row refuse the demote forever.
    const seatId = await registerActive(TEST_IDS.GAMER);
    await subscribe(seatId, "sub_demote_dead", "cancelled");

    const res = await adminUser.rpc("demote_to_waitlist", { p_seat_id: seatId });
    expect(res.error).toBeNull();
    expect(demotedAnswer.parse(res.data).kind).toBe("demoted");

    expect((await seatRow(seatId)).end_cause).toBe("demoted_to_waitlist");
    expect(await entryOf(TEST_IDS.GAMER)).not.toBeNull();
  });

  it("demote_to_waitlist demotes a free-club member, which a product-type rule would refuse", async () => {
    // A free club enrolls through create_booking's free branch, exactly
    // as a free event does — no Stripe, so no subscription to leave billing.
    const enrolled = await admin.rpc("create_booking", {
      p_product_id: PRODUCT_FREE_CLUB,
      p_participant_id: TEST_IDS.GAMER,
      p_customer_id: TEST_IDS.CUSTOMER,
      p_purchase_shape: "free",
      p_currency: "eur",
    });
    expect(enrolled.error).toBeNull();
    const parsed = bookedSeat.parse(enrolled.data);
    if (parsed.kind !== "free_active") throw new Error(parsed.kind);

    const res = await adminUser.rpc("demote_to_waitlist", { p_seat_id: parsed.seat_id });
    expect(res.error).toBeNull();
    expect(demotedAnswer.parse(res.data).kind).toBe("demoted");

    expect((await seatRow(parsed.seat_id)).end_cause).toBe("demoted_to_waitlist");
    expect(await entryOf(TEST_IDS.GAMER, PRODUCT_FREE_CLUB)).not.toBeNull();
  });

  it("a demote and a promote back leave one enrollment with two seats, the booking carried throughout", async () => {
    const firstSeat = await registerActive(TEST_IDS.GAMER);
    const first = await seatRow(firstSeat);

    const demoted = demotedAnswer.parse(
      (await adminUser.rpc("demote_to_waitlist", { p_seat_id: firstSeat })).data,
    );
    const promoted = promotedAnswer.parse(
      (
        await adminUser.rpc("promote_from_waitlist", {
          p_waitlist_entry_id: demoted.waitlist_entry_id,
        })
      ).data,
    );

    expect(promoted.kind).toBe("promoted");
    expect(promoted.seat_id).not.toBe(firstSeat);
    expect(promoted.enrollment_id).toBe(first.enrollment_id);
    expect(await entryOf(TEST_IDS.GAMER)).toBeNull();

    const { data: seats } = await admin
      .from("seats")
      .select("id, booking_id, start_cause, end_cause, started_at, ended_at")
      .eq("enrollment_id", first.enrollment_id)
      .order("started_at");
    expect(seats).toHaveLength(2);
    expect(seats![0]).toMatchObject({
      id: firstSeat,
      start_cause: "booked",
      end_cause: "demoted_to_waitlist",
    });
    expect(seats![1]).toMatchObject({
      id: promoted.seat_id,
      start_cause: "promoted_from_waitlist",
      end_cause: null,
      ended_at: null,
    });
    // The booking that confirmed the first seat rode on the entry and back.
    expect(seats![1].booking_id).toBe(first.booking_id);
    expect(new Date(seats![1].started_at).getTime()).toBeGreaterThanOrEqual(
      new Date(seats![0].ended_at!).getTime(),
    );

    const { data: enrollments } = await admin
      .from("enrollments")
      .select("id")
      .eq("product_id", PRODUCT_MUNI)
      .eq("participant_id", TEST_IDS.GAMER);
    expect(enrollments).toHaveLength(1);

    // The booking still confirmed only the first seat, which has ended, so a
    // redelivered confirmation finds nothing to put back.
    const replay = await admin.rpc("confirm_booking", { p_booking_id: first.booking_id! });
    expect(replay.error).toBeNull();
    expect(replay.data).toMatchObject({ kind: "settled", seat_id: null, idempotent: true });
  });

  it("get_waitlist_position returns the owner's 1-based position, NULL for a non-owner", async () => {
    await joinWaitlist(TEST_IDS.GAMER);
    const second = await joinWaitlist(TEST_IDS.GAMER_2);

    // The purchasing parent (CUSTOMER) owns both entries → sees position 2.
    const owned = await customer.rpc("get_waitlist_position", {
      p_waitlist_entry_id: second,
    });
    expect(owned.error).toBeNull();
    expect(waitlistPositionResult.parse(owned.data)).toBe(2);

    // A different parent gets NULL — no leak of another family's queue.
    const foreign = await customer2.rpc("get_waitlist_position", {
      p_waitlist_entry_id: second,
    });
    expect(foreign.error).toBeNull();
    expect(waitlistPositionResult.parse(foreign.data)).toBeNull();
  });

  it("rejects promote/demote from a non-admin caller", async () => {
    const waiting = await joinWaitlist(TEST_IDS.GAMER);

    const promote = await customer.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: waiting,
    });
    expect(promote.error?.code).toBe("42501");

    const seatId = await registerActive(TEST_IDS.GAMER_2);
    const demote = await customer.rpc("demote_to_waitlist", { p_seat_id: seatId });
    expect(demote.error?.code).toBe("42501");
  });

  /**
   * The engine's grant posture. join_waitlist takes the customer id as a
   * parameter, so any role that can execute it could enqueue a gamer on
   * someone else's behalf; no role can. The wrapper (join_product_waitlist)
   * is SECURITY DEFINER and reaches the engine through ownership, so it keeps
   * working — every joinWaitlist() call above proves it.
   */
  describe("join_waitlist engine grants", () => {
    it("authenticated users cannot call join_waitlist directly", async () => {
      const { error } = await customer.rpc("join_waitlist", {
        p_product_id: PRODUCT_MUNI,
        p_participant_id: TEST_IDS.GAMER,
        p_customer_id: TEST_IDS.CUSTOMER,
      });

      expect(error).not.toBeNull();
      expect(error!.message).toMatch(/permission denied/i);
    });

    it("service_role cannot call join_waitlist directly either", async () => {
      const { error } = await admin.rpc("join_waitlist", {
        p_product_id: PRODUCT_MUNI,
        p_participant_id: TEST_IDS.GAMER,
        p_customer_id: TEST_IDS.CUSTOMER,
      });

      expect(error).not.toBeNull();
      expect(error!.message).toMatch(/permission denied/i);
    });
  });
});
