import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import { createTestProduct, deleteTestProducts, eraseEnrollments } from "./product-helpers";
import {
  bookedSeat,
  cancelResult,
  demoted,
  enrolled,
  joinedLine,
  kindOnly,
  promoted,
  respondResult,
  sendResult,
} from "./seat-rpc-results";

/**
 * Every writer that starts or ends a seat, walked through on one gamer and one
 * product: each start and end records its cause and who acted, every seat of
 * the gamer lands in the one enrollment however they left and came back, and
 * a seat's placement ends at the instant the seat does.
 *
 * Product c01, a free club with its one group c02, so every start is placed
 * automatically or by the writer (see the product-helpers allocation
 * registry). CUSTOMER is the seeded gamer's parent.
 */

const CLUB = "00000000-0000-0000-0000-000000000c01";
const GROUP = "00000000-0000-0000-0000-000000000c02";

describe("the seat writers", () => {
  let admin: SupabaseClient<Database>;
  let adminUser: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    [adminUser, customer] = await Promise.all([
      createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password),
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER.email, TEST_CREDENTIALS.CUSTOMER.password),
    ]);

    await deleteTestProducts(admin, [CLUB]);
    await createTestProduct({
      id: CLUB,
      billingMode: "free",
      seatCount: 5,
      waitlistEnabled: true,
    });
    const { error } = await admin
      .from("product_groups")
      .insert({ id: GROUP, product_id: CLUB, name: "Writers" });
    expect(error).toBeNull();
  });

  afterEach(async () => {
    await admin.from("waitlist_entries").delete().eq("product_id", CLUB);
    await eraseEnrollments(admin, (q) => q.eq("product_id", CLUB));
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [CLUB]);
  });

  async function book() {
    const { data, error } = await admin.rpc("create_booking", {
      p_product_id: CLUB,
      p_participant_id: TEST_IDS.GAMER,
      p_customer_id: TEST_IDS.CUSTOMER,
      p_purchase_shape: "free",
      p_currency: "eur",
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ kind: "free_active" });
    return bookedSeat.parse(data);
  }

  /** The stamp send_seat_offer wrote, which the answer must match. */
  function offeredAt(data: unknown): string {
    const offer = sendResult.parse(data);
    if (offer.kind !== "offered") throw new Error(offer.kind);
    return offer.sent_at;
  }

  async function enrollments() {
    const { data, error } = await admin
      .from("enrollments")
      .select("id")
      .eq("product_id", CLUB)
      .eq("participant_id", TEST_IDS.GAMER);
    expect(error).toBeNull();
    return data!;
  }

  async function seatsOf(enrollmentId: string) {
    const { data, error } = await admin
      .from("seats")
      .select(
        "id, start_cause, started_by, started_at, end_cause, ended_by, ended_at, seat_placements(start_cause, started_by, started_at, end_cause, ended_by, ended_at)",
      )
      .eq("enrollment_id", enrollmentId)
      .order("started_at");
    expect(error).toBeNull();
    return data ?? [];
  }

  it("a gamer who leaves and rejoins has one enrollment and two seats", async () => {
    const first = await book();
    const left = await customer.rpc("cancel_my_enrollment", {
      p_enrollment_id: first.enrollment_id,
    });
    expect(cancelResult.parse(left.data)).toEqual({ kind: "ended", product_id: CLUB });

    const second = await book();
    expect(second.enrollment_id).toBe(first.enrollment_id);
    expect(second.seat_id).not.toBe(first.seat_id);

    expect(await enrollments()).toEqual([{ id: first.enrollment_id }]);
    const seats = await seatsOf(first.enrollment_id);
    expect(seats.map((seat) => seat.id)).toEqual([first.seat_id, second.seat_id]);
    expect(seats[0].ended_at).not.toBeNull();
    expect(seats[1].ended_at).toBeNull();
    // The periods do not overlap: the rejoin starts at or after the leave.
    expect(new Date(seats[1].started_at).getTime()).toBeGreaterThanOrEqual(
      new Date(seats[0].ended_at!).getTime(),
    );
  });

  it("records the cause and the actor of every start and end, all in one enrollment", async () => {
    // A parent's booking, and the parent leaving.
    const booked = await book();
    expect(
      (await customer.rpc("cancel_my_enrollment", { p_enrollment_id: booked.enrollment_id })).error,
    ).toBeNull();

    // An admin's enrolment, and the admin's demotion of it.
    const enrolledSeat = await adminUser.rpc("admin_enroll_participant", {
      p_product_id: CLUB,
      p_participant_id: TEST_IDS.GAMER,
    });
    expect(enrolledSeat.error).toBeNull();
    const demotion = await adminUser.rpc("demote_to_waitlist", {
      p_seat_id: enrolled.parse(enrolledSeat.data).seat_id,
    });
    expect(demotion.error).toBeNull();
    const entryId = demoted.parse(demotion.data).waitlist_entry_id;

    // The parent accepting a seat offer, and Stripe ending it.
    const offered = await admin.rpc("send_seat_offer", { p_waitlist_entry_id: entryId });
    expect(offered.error).toBeNull();
    const accepted = await admin.rpc("respond_seat_offer", {
      p_waitlist_entry_id: entryId,
      p_offer_sent_at: offeredAt(offered.data),
      p_accept: true,
    });
    const acceptance = respondResult.parse(accepted.data);
    if (acceptance.kind !== "accepted") throw new Error(acceptance.kind);
    const ended = await admin.rpc("end_seat", {
      p_seat_id: acceptance.seat_id,
      p_cause: "subscription_cancelled",
    });
    expect(kindOnly.parse(ended.data).kind).toBe("cancelled");

    // The parent queueing, an admin promoting, and the admin removing.
    const joined = await customer.rpc("join_product_waitlist", {
      p_product_id: CLUB,
      p_participant_id: TEST_IDS.GAMER,
    });
    expect(joined.error).toBeNull();
    const promotion = await adminUser.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: joinedLine.parse(joined.data).waitlist_entry_id,
      p_group_id: GROUP,
    });
    expect(promotion.error).toBeNull();
    const removed = await adminUser.rpc("admin_remove_seat", {
      p_product_id: CLUB,
      p_seat_id: promoted.parse(promotion.data).seat_id,
    });
    expect(removed.data).toMatchObject({ kind: "cancelled", reason: "admin_removed" });

    expect(await enrollments()).toEqual([{ id: booked.enrollment_id }]);
    const seats = await seatsOf(booked.enrollment_id);
    const P = TEST_IDS.CUSTOMER;
    const A = TEST_IDS.ADMIN;
    expect(
      seats.map((seat) => [seat.start_cause, seat.started_by, seat.end_cause, seat.ended_by]),
    ).toEqual([
      ["booked", P, "parent_left", P],
      ["admin_enrolled", A, "demoted_to_waitlist", A],
      ["seat_offer_accepted", P, "subscription_cancelled", null],
      ["promoted_from_waitlist", A, "admin_removed", A],
    ]);

    // Every seat was placed in the club's one group from its first instant, by
    // whoever started it, and its placement ended with it, at the same instant
    // and by the same actor.
    for (const seat of seats) {
      expect(seat.seat_placements).toHaveLength(1);
      const placement = seat.seat_placements[0];
      expect(placement).toMatchObject({
        start_cause: "with_seat",
        started_by: seat.started_by,
        end_cause: "seat_ended",
        ended_by: seat.ended_by,
      });
      expect(new Date(placement.started_at).getTime()).toBe(new Date(seat.started_at).getTime());
      expect(new Date(placement.ended_at!).getTime()).toBe(new Date(seat.ended_at!).getTime());
    }
  });
});
