import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAuthenticatedClient,
  dbNow,
  utcDayOffset,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  everyWeekday,
  seatFixture,
} from "./product-helpers";

/**
 * An enrollment's computed field `was_seated_at_a_session` says whether its
 * participant was on the register (group_placements_during) of a session of
 * their group that has started and was not cancelled. My SOG keeps the card of
 * an enrollment that holds no seat only while it is true.
 *
 *   - seated through sessions, then demoted onto the waitlist: true, beside
 *     the waitlist entry the demote filed;
 *   - placed only between two sessions: false;
 *   - never placed: false;
 *   - placed over one session only, which was cancelled: false, and true again
 *     once the cancellation is lifted;
 *   - placed on a club whose sessions are all still ahead, then demoted or
 *     removed before the first: false;
 *   - placed during a session under way: true, since it has started.
 *
 * It answers only about an enrollment the caller holds or pays for a seat of:
 * another family never sees the row, and an admin, whose policy shows every
 * row, reads false on each.
 *
 * Seats and placements in the past are written straight into the tables, at
 * instants read from the database's own session starts, because the subject
 * is the reader and no writer dates a period in the past.
 */

const CLUB = "00000000-0000-0000-0000-0000000006f7";
const CLUB_GROUP = "00000000-0000-0000-0000-0000000006f8";
const SOON = "00000000-0000-0000-0000-0000000006f9";
const SOON_GROUP = "00000000-0000-0000-0000-0000000006fa";
const LIVE = "00000000-0000-0000-0000-0000000006fb";
const LIVE_GROUP = "00000000-0000-0000-0000-0000000006fc";

const DB_NOW = await dbNow();
const day = (offset: number) => utcDayOffset(DB_NOW, offset);

const HOUR = 3_600_000;
const MINUTE = 60_000;

const answers = z.array(
  z.object({ participant_id: z.string(), was_seated_at_a_session: z.boolean() }),
);

describe("an enrollment's was_seated_at_a_session", () => {
  const admin = createAdminTestClient();
  let adminUser: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  let customer2: SupabaseClient<Database>;
  let gamer: SupabaseClient<Database>;

  /** The instant a group's session on a date starts, as the register places it. */
  async function sessionStart(groupId: string, date: string): Promise<Date> {
    const { data, error } = await admin.rpc("group_session_starts_at", {
      p_group_id: groupId,
      p_session_date: date,
    });
    if (error) throw new Error(`group_session_starts_at failed: ${error.message}`);
    return new Date(data);
  }

  /** A seat and its one placement over [startedAt, endedAt), written as fixture. */
  async function seatedFor(
    productId: string,
    groupId: string,
    participantId: string,
    startedAt: Date,
    endedAt: Date,
  ): Promise<void> {
    const enrollment = await admin
      .from("enrollments")
      .upsert(
        { product_id: productId, participant_id: participantId },
        { onConflict: "participant_id,product_id" },
      )
      .select("id")
      .single();
    if (enrollment.error) throw enrollment.error;
    const seat = await admin
      .from("seats")
      .insert({
        enrollment_id: enrollment.data.id,
        product_id: productId,
        participant_id: participantId,
        customer_id: participantId === TEST_IDS.CUSTOMER_2 ? participantId : TEST_IDS.CUSTOMER,
        started_at: startedAt.toISOString(),
        start_cause: "admin_enrolled",
        ended_at: endedAt.toISOString(),
        end_cause: "admin_removed",
      })
      .select("id")
      .single();
    if (seat.error) throw seat.error;
    const placement = await admin.from("seat_placements").insert({
      seat_id: seat.data.id,
      group_id: groupId,
      product_id: productId,
      started_at: startedAt.toISOString(),
      start_cause: "with_seat",
      ended_at: endedAt.toISOString(),
      end_cause: "seat_ended",
    });
    if (placement.error) throw placement.error;
  }

  /** The field on each enrollment of a product the client can read, by participant. */
  async function answersOn(
    client: SupabaseClient<Database>,
    productId: string,
  ): Promise<Record<string, boolean>> {
    const { data, error } = await client
      .from("enrollments")
      .select("participant_id, was_seated_at_a_session")
      .eq("product_id", productId);
    expect(error).toBeNull();
    return Object.fromEntries(
      answers.parse(data).map((row) => [row.participant_id, row.was_seated_at_a_session]),
    );
  }

  /** The enrollments of a product a filter on the field keeps, as the caller reads them. */
  async function keptBy(client: SupabaseClient<Database>, productId: string): Promise<string[]> {
    const { data, error } = await client
      .from("enrollments")
      .select("participant_id")
      .eq("product_id", productId)
      .eq("was_seated_at_a_session", true);
    expect(error).toBeNull();
    return (data ?? []).map((row) => row.participant_id).sort();
  }

  async function demote(seatId: string): Promise<void> {
    const { error } = await adminUser.rpc("demote_to_waitlist", { p_seat_id: seatId });
    expect(error).toBeNull();
  }

  /** Whether the customer's read of a participant's enrollment holds a seat now. */
  async function holdsASeat(productId: string, participantId: string): Promise<boolean> {
    const { data, error } = await customer
      .from("enrollments")
      .select("seats!seats_enrollment_fkey(is_held)")
      .eq("product_id", productId)
      .eq("participant_id", participantId)
      .single();
    expect(error).toBeNull();
    return (data?.seats ?? []).some((seat) => seat.is_held === true);
  }

  async function waitlisted(productId: string, participantId: string): Promise<boolean> {
    const { data, error } = await customer
      .from("waitlist_entries")
      .select("id")
      .eq("product_id", productId)
      .eq("participant_id", participantId);
    expect(error).toBeNull();
    return (data ?? []).length === 1;
  }

  beforeAll(async () => {
    [adminUser, customer, customer2, gamer] = await Promise.all([
      createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password),
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER.email, TEST_CREDENTIALS.CUSTOMER.password),
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER_2.email, TEST_CREDENTIALS.CUSTOMER_2.password),
      createAuthenticatedClient(TEST_CREDENTIALS.GAMER.email, TEST_CREDENTIALS.GAMER.password),
    ]);
    await deleteTestProducts(admin, [CLUB, SOON, LIVE]);

    // A daily club, an hour at noon UTC, running for ten days already; one
    // starting the day after tomorrow; and one starting today whose daily
    // session began at the top of the current hour and runs two hours.
    const hour = String(DB_NOW.getUTCHours()).padStart(2, "0");
    await createTestProduct({
      id: CLUB,
      seatCount: null,
      forParents: true,
      startDate: day(-10),
      timezone: "UTC",
      slots: everyWeekday("12:00", 60),
    });
    await createTestProduct({
      id: SOON,
      seatCount: null,
      forParents: true,
      startDate: day(2),
      timezone: "UTC",
      slots: everyWeekday("12:00", 60),
    });
    await createTestProduct({
      id: LIVE,
      seatCount: null,
      startDate: day(0),
      timezone: "UTC",
      slots: everyWeekday(`${hour}:00`, 120),
    });
    const groups = await admin.from("product_groups").insert([
      { id: CLUB_GROUP, product_id: CLUB, name: "Seated club" },
      { id: SOON_GROUP, product_id: SOON, name: "Seated soon" },
      { id: LIVE_GROUP, product_id: LIVE, name: "Seated live" },
    ]);
    if (groups.error) throw groups.error;

    // CLUB. GAMER: placed five days ago and still there (demoted in a case
    // below). GAMER_2: placed only between two sessions. CUSTOMER, in a seat
    // of their own: never placed. CUSTOMER_2, in a seat of their own: placed
    // over the session four days ago and no other.
    const fiveDaysAgo = await sessionStart(CLUB_GROUP, day(-5));
    await seatFixture(admin, {
      productId: CLUB,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: CLUB_GROUP,
      startedAt: new Date(fiveDaysAgo.getTime() - HOUR).toISOString(),
    });
    await seatedFor(
      CLUB,
      CLUB_GROUP,
      TEST_IDS.GAMER_2,
      new Date((await sessionStart(CLUB_GROUP, day(-3))).getTime() + 90 * MINUTE),
      new Date((await sessionStart(CLUB_GROUP, day(-2))).getTime() - HOUR),
    );
    await seatFixture(admin, {
      productId: CLUB,
      participantId: TEST_IDS.CUSTOMER,
      customerId: TEST_IDS.CUSTOMER,
      startedAt: new Date(fiveDaysAgo.getTime() - HOUR).toISOString(),
    });
    const fourDaysAgo = await sessionStart(CLUB_GROUP, day(-4));
    await seatedFor(
      CLUB,
      CLUB_GROUP,
      TEST_IDS.CUSTOMER_2,
      new Date(fourDaysAgo.getTime() - 30 * MINUTE),
      new Date(fourDaysAgo.getTime() + 30 * MINUTE),
    );

    // LIVE. GAMER is placed now, into the session under way.
    await seatFixture(admin, {
      productId: LIVE,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: LIVE_GROUP,
    });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [CLUB, SOON, LIVE]);
  });

  it("is true for a gamer seated through sessions, and stays true once they are demoted onto the waitlist", async () => {
    const { data: seat, error } = await admin
      .from("seats")
      .select("id")
      .eq("product_id", CLUB)
      .eq("participant_id", TEST_IDS.GAMER)
      .single();
    expect(error).toBeNull();
    await demote(seat!.id);

    // The demote leaves both cards: the place in line, and the enrollment the
    // gamer sat sessions in, which no longer holds a seat.
    expect(await waitlisted(CLUB, TEST_IDS.GAMER)).toBe(true);
    expect(await holdsASeat(CLUB, TEST_IDS.GAMER)).toBe(false);
    expect((await answersOn(customer, CLUB))[TEST_IDS.GAMER]).toBe(true);
  });

  it("is false for a placement only between two sessions, and for a seat never placed", async () => {
    const answered = await answersOn(customer, CLUB);
    expect(answered[TEST_IDS.GAMER_2]).toBe(false);
    expect(answered[TEST_IDS.CUSTOMER]).toBe(false);
  });

  it("does not count a cancelled session, and counts it again once the cancellation is lifted", async () => {
    // Non-vacuity: the one session the placement covered counts while it ran.
    expect(await answersOn(customer2, CLUB)).toEqual({ [TEST_IDS.CUSTOMER_2]: true });

    const cancelled = await admin.from("session_cancellations").insert({
      group_id: CLUB_GROUP,
      session_date: day(-4),
      cancelled_by: TEST_IDS.ADMIN,
    });
    expect(cancelled.error).toBeNull();
    expect(await answersOn(customer2, CLUB)).toEqual({ [TEST_IDS.CUSTOMER_2]: false });

    const restored = await admin
      .from("session_cancellations")
      .delete()
      .eq("group_id", CLUB_GROUP)
      .eq("session_date", day(-4));
    expect(restored.error).toBeNull();
    expect(await answersOn(customer2, CLUB)).toEqual({ [TEST_IDS.CUSTOMER_2]: true });
  });

  it("is false on a club whose sessions are all ahead, held, demoted or removed alike", async () => {
    const seated = await Promise.all(
      [TEST_IDS.GAMER, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER].map((participantId) =>
        seatFixture(admin, {
          productId: SOON,
          participantId,
          customerId: TEST_IDS.CUSTOMER,
          groupId: SOON_GROUP,
        }),
      ),
    );
    // GAMER_2 is demoted onto the waitlist, and CUSTOMER's own seat removed,
    // before the first session; GAMER's seat goes on.
    await demote(seated[1].seatId);
    const removed = await adminUser.rpc("admin_remove_seat", {
      p_product_id: SOON,
      p_seat_id: seated[2].seatId,
    });
    expect(removed.error).toBeNull();

    expect(await waitlisted(SOON, TEST_IDS.GAMER_2)).toBe(true);
    expect(await holdsASeat(SOON, TEST_IDS.GAMER)).toBe(true);
    expect(await answersOn(customer, SOON)).toEqual({
      [TEST_IDS.GAMER]: false,
      [TEST_IDS.GAMER_2]: false,
      [TEST_IDS.CUSTOMER]: false,
    });
  });

  it("counts a session that has started, though it has not ended", async () => {
    expect(await answersOn(gamer, LIVE)).toEqual({ [TEST_IDS.GAMER]: true });
  });

  it("can be filtered on, keeping exactly the enrollments it answers true for", async () => {
    expect(await keptBy(customer, CLUB)).toEqual([TEST_IDS.GAMER]);
    expect(await keptBy(customer2, CLUB)).toEqual([TEST_IDS.CUSTOMER_2]);
  });

  it("answers only about the caller's own enrollments", async () => {
    // The seat's child reads their own, the paying parent the seats they pay
    // for, and another family nothing of theirs.
    expect(await answersOn(gamer, CLUB)).toEqual({ [TEST_IDS.GAMER]: true });
    expect(Object.keys(await answersOn(customer, CLUB)).sort()).toEqual(
      [TEST_IDS.CUSTOMER, TEST_IDS.GAMER, TEST_IDS.GAMER_2].sort(),
    );
    expect(Object.keys(await answersOn(customer2, CLUB))).toEqual([TEST_IDS.CUSTOMER_2]);

    // An admin's policy shows every enrollment, but they neither hold nor pay
    // for a seat of any, so the definer answers nothing true about them.
    const asAdmin = await answersOn(adminUser, CLUB);
    expect(Object.keys(asAdmin)).toHaveLength(4);
    expect(Object.values(asAdmin).every((answer) => !answer)).toBe(true);
  });
});
