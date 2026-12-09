import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  dbNow,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
  type TestSlot,
} from "./product-helpers";

/**
 * A trial: a free product a gamer books one upcoming session of. The seat is
 * that session's period, capacity is counted per session, a gamer holds one
 * upcoming session at a time and tries a trial once, and there is no waitlist.
 */

const TRIAL = "00000000-0000-0000-0000-0000000071a1";
const TRIAL_GROUP = "00000000-0000-0000-0000-0000000071a2";
const CLUB = "00000000-0000-0000-0000-0000000071a3";
const CREATED_TRIALS: string[] = [];

/** The seat a booking or an enrolment started. */
const seatResult = z.object({ seat_id: z.string() });

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";

/** A calendar date `days` from `from`, both `YYYY-MM-DD`, in UTC. */
function addDays(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Schedule weekday (0 = Monday) of a `YYYY-MM-DD` date. */
function weekdayOf(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

describe("trials", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let today: string;
  /** Planned sessions inside the booking horizon. */
  let dateA: string;
  let dateB: string;
  /** A weekday the trial has no slot on. */
  let unplanned: string;
  /** A planned session past the four-week horizon. */
  let beyondHorizon: string;
  /** A planned session already over. */
  let past: string;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    today = (await dbNow()).toISOString().slice(0, 10);
    dateA = addDays(today, 2);
    dateB = addDays(today, 3);
    unplanned = addDays(today, 4);
    beyondHorizon = addDays(today, 36);
    past = addDays(today, -2);
    // Every weekday but the unplanned date's, so that date is the one the
    // plan holds no session on — and beyondHorizon (32 days after it) is not
    // on the same weekday, so it stays planned.
    const slots: TestSlot[] = Array.from({ length: 7 }, (_, weekday) => ({
      weekday,
      startTime: "10:00",
    })).filter((slot) => slot.weekday !== weekdayOf(unplanned));

    await deleteTestProducts(admin, [TRIAL, CLUB]);
    await createTestProduct({
      id: TRIAL,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 1,
      startDate: addDays(today, -30),
      slots,
    });
    await createTestProduct({
      id: CLUB,
      productType: "consumer_club",
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 1,
      startDate: addDays(today, -30),
    });
    const { error } = await admin
      .from("product_groups")
      .insert({ id: TRIAL_GROUP, product_id: TRIAL, name: "Trial group" });
    if (error) throw new Error(`group fixture failed: ${error.message}`);
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [TRIAL, CLUB, ...CREATED_TRIALS]);
  });

  beforeEach(async () => {
    await eraseEnrollments(admin, (q) => q.in("product_id", [TRIAL, CLUB]));
    await admin.from("group_sessions").delete().eq("group_id", TRIAL_GROUP);
    await admin.from("session_cancellations").delete().eq("group_id", TRIAL_GROUP);
  });

  function book(
    productId: string,
    sessionDate: string | undefined,
    participantId: string = TEST_IDS.GAMER,
  ) {
    return admin.rpc("create_booking", {
      p_product_id: productId,
      p_participant_id: participantId,
      p_customer_id: TEST_IDS.CUSTOMER,
      p_purchase_shape: "free",
      p_currency: "eur",
      ...(sessionDate === undefined ? {} : { p_session_date: sessionDate }),
    });
  }

  async function plannedSession(date: string) {
    const { data, error } = await admin.rpc("planned_session_dates", {
      p_product_id: TRIAL,
      p_from: date,
      p_to: date,
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    return data![0];
  }

  async function markAttendance(status: "present" | "absent") {
    const session = await plannedSession(past);
    const { data: row, error } = await admin
      .from("group_sessions")
      .insert({
        group_id: TRIAL_GROUP,
        session_date: past,
        starts_at: session.starts_at,
        ends_at: session.ends_at,
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    const marked = await admin.from("session_attendance").insert({
      session_id: row!.id,
      participant_id: TEST_IDS.GAMER,
      status,
    });
    expect(marked.error).toBeNull();
  }

  describe("the product", () => {
    it("is created open-ended and free, with no waitlist, by create_product", async () => {
      const { data: id, error } = await adminAuth.rpc("create_product", {
        p_product_type: "trial",
        p_billing_mode: "free",
        p_translations: [{ locale: "en", name: "Trial", short_description: "" }],
        p_topic: "minecraft_java",
        p_spoken_language_code: "en",
        p_delivery_mode: "online",
        p_timezone: "Europe/Helsinki",
        p_registration_opens_at: "2020-01-01T00:00:00Z",
        p_start_date: "2099-01-01",
        p_for_gamers: true,
        p_for_parents: false,
        p_min_age: 7,
        p_max_age: 12,
        p_is_visible: false,
        p_waitlist_enabled: false,
        p_seat_count: 4,
        p_schedule_slots: [{ weekday: 1, start_time: "16:00", duration_minutes: 60 }],
        p_prices: [],
      });
      expect(error).toBeNull();
      CREATED_TRIALS.push(id!);
      const { data: row } = await admin
        .from("products")
        .select("product_type, end_date, billing_mode")
        .eq("id", id!)
        .single();
      expect(row).toEqual({ product_type: "trial", end_date: null, billing_mode: "free" });
    });

    it("refuses a paid trial and a trial with a waitlist at the schema", async () => {
      const paid = await admin
        .from("products")
        .update({ billing_mode: "paid" })
        .eq("id", TRIAL);
      expect(paid.error?.code).toBe(CHECK_VIOLATION);
      expect(paid.error?.message).toContain("chk_products_trial_is_free");

      const waitlist = await admin
        .from("products")
        .update({ waitlist_enabled: true })
        .eq("id", TRIAL);
      expect(waitlist.error?.code).toBe(CHECK_VIOLATION);
      expect(waitlist.error?.message).toContain("chk_products_trial_has_no_waitlist");
    });

    it("requires the qualifications a consumer club requires", async () => {
      const { data, error } = await admin.rpc("product_required_qualifications", {
        p_product_type: "trial",
      });
      expect(error).toBeNull();
      expect(data).toEqual(["consumer_products"]);
    });
  });

  describe("booking a session", () => {
    it("starts a seat for the session's period, placed in the one group for the same period", async () => {
      const { data, error } = await book(TRIAL, dateA);
      expect(error).toBeNull();
      expect(data).toMatchObject({ kind: "free_active" });
      const seatId = seatResult.parse(data).seat_id;

      const session = await plannedSession(dateA);
      const { data: seat } = await admin
        .from("seats")
        .select("started_at, ended_at, end_cause, booking_id")
        .eq("id", seatId)
        .single();
      expect(new Date(seat!.started_at)).toEqual(new Date(session.starts_at));
      expect(new Date(seat!.ended_at!)).toEqual(new Date(session.ends_at));
      expect(seat!.end_cause).toBe("session_over");

      const { data: placements } = await admin
        .from("seat_placements")
        .select("group_id, started_at, ended_at")
        .eq("seat_id", seatId);
      expect(placements).toHaveLength(1);
      expect(placements![0].group_id).toBe(TRIAL_GROUP);
      expect(new Date(placements![0].started_at)).toEqual(new Date(session.starts_at));
      expect(new Date(placements![0].ended_at!)).toEqual(new Date(session.ends_at));

      const { data: booking } = await admin
        .from("bookings")
        .select("session_date, status")
        .eq("id", seat!.booking_id!)
        .single();
      expect(booking).toEqual({ session_date: dateA, status: "settled" });
    });

    it("refuses a trial booking without a session, and a session on any other product", async () => {
      const missing = await book(TRIAL, undefined);
      expect(missing.error?.code).toBe(CHECK_VIOLATION);
      const onClub = await book(CLUB, dateA);
      expect(onClub.error?.code).toBe(CHECK_VIOLATION);
    });

    it.each([
      ["a date the plan holds no session on", () => unplanned],
      ["a session already over", () => past],
      ["a session beyond the booking horizon", () => beyondHorizon],
    ])("refuses %s", async (_label, date) => {
      const { error } = await book(TRIAL, date());
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses a session its one group cancelled", async () => {
      const cancelled = await admin.from("session_cancellations").insert({
        group_id: TRIAL_GROUP,
        session_date: dateA,
        cancelled_by: TEST_IDS.ADMIN,
      });
      expect(cancelled.error).toBeNull();
      const { error } = await book(TRIAL, dateA);
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toContain("cancelled");
    });

    it("holds one upcoming session at a time", async () => {
      expect((await book(TRIAL, dateA)).error).toBeNull();
      const second = await book(TRIAL, dateB);
      expect(second.error?.code).toBe(UNIQUE_VIOLATION);
    });

    it("refuses a gamer marked present at a session of the trial", async () => {
      await markAttendance("present");
      const { error } = await book(TRIAL, dateA);
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toContain("already attended");
    });

    it("lets a gamer marked absent book again", async () => {
      await markAttendance("absent");
      const { error } = await book(TRIAL, dateA);
      expect(error).toBeNull();
    });

    it("lets a gamer who held an earlier session with no mark book again", async () => {
      // Written straight into the tables: no writer dates a seat in the past.
      const session = await plannedSession(past);
      const { data: enrollment } = await admin
        .from("enrollments")
        .insert({ product_id: TRIAL, participant_id: TEST_IDS.GAMER })
        .select("id")
        .single();
      const earlier = await admin.from("seats").insert({
        enrollment_id: enrollment!.id,
        product_id: TRIAL,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        started_at: session.starts_at,
        ended_at: session.ends_at,
        end_cause: "session_over",
        start_cause: "booked",
      });
      expect(earlier.error).toBeNull();
      const { error } = await book(TRIAL, dateA);
      expect(error).toBeNull();
    });
  });

  describe("capacity", () => {
    it("is per session on a trial", async () => {
      expect((await book(TRIAL, dateA, TEST_IDS.GAMER)).error).toBeNull();

      const sameSession = await book(TRIAL, dateA, TEST_IDS.GAMER_2);
      expect(sameSession.error).toBeNull();
      expect(sameSession.data).toEqual({ kind: "full" });

      const otherSession = await book(TRIAL, dateB, TEST_IDS.GAMER_2);
      expect(otherSession.error).toBeNull();
      expect(otherSession.data).toMatchObject({ kind: "free_active" });

      const { data: counts } = await admin.rpc("get_trial_session_seat_counts", {
        p_product_id: TRIAL,
      });
      const byDate = new Map(counts!.map((row) => [row.session_date, row.held_count]));
      expect(byDate.get(dateA)).toBe(1);
      expect(byDate.get(dateB)).toBe(1);
      expect(byDate.get(addDays(today, 5))).toBe(0);
      expect(byDate.has(unplanned)).toBe(false);
      expect(byDate.has(beyondHorizon)).toBe(false);
    });

    it("is unchanged on a club: every held seat counts, a seat still to start included", async () => {
      await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        startedAt: new Date((await dbNow()).getTime() + 86_400_000).toISOString(),
      });
      const now = (await dbNow()).toISOString();
      const { data: held } = await admin.rpc("count_held_seats", {
        p_product_id: CLUB,
        p_starts_at: now,
      });
      expect(held).toBe(1);

      const full = await book(CLUB, undefined, TEST_IDS.GAMER_2);
      expect(full.error).toBeNull();
      expect(full.data).toEqual({ kind: "full" });
    });
  });

  it("refuses joining a trial's waitlist", async () => {
    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    const { error } = await customer.rpc("join_product_waitlist", {
      p_product_id: TRIAL,
      p_participant_id: TEST_IDS.GAMER,
    });
    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("waitlist is not enabled");
  });

  describe("admin enrolment", () => {
    it("enrols a session beyond the family's horizon", async () => {
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: beyondHorizon,
      });
      expect(error).toBeNull();
      const session = await plannedSession(beyondHorizon);
      const { data: seat } = await admin
        .from("seats")
        .select("started_at, ended_at")
        .eq("id", seatResult.parse(data).seat_id)
        .single();
      expect(new Date(seat!.started_at)).toEqual(new Date(session.starts_at));
      expect(new Date(seat!.ended_at!)).toEqual(new Date(session.ends_at));
    });

    it("refuses a trial without a session, a session already over, and a second upcoming one", async () => {
      const missing = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(missing.error?.code).toBe(CHECK_VIOLATION);

      const over = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: past,
      });
      expect(over.error?.code).toBe(CHECK_VIOLATION);

      expect((await book(TRIAL, dateA)).error).toBeNull();
      const second = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: dateB,
      });
      expect(second.error?.code).toBe(UNIQUE_VIOLATION);
    });
  });

  describe("public reads", () => {
    it("answers anon and an admin the same horizon and session counts", async () => {
      expect((await book(TRIAL, dateA)).error).toBeNull();
      const anon = createAnonTestClient();

      const anonHorizon = await anon.rpc("trial_booking_horizon");
      const adminHorizon = await adminAuth.rpc("trial_booking_horizon");
      expect(anonHorizon.error).toBeNull();
      expect(anonHorizon.data).toEqual(adminHorizon.data);
      expect(anonHorizon.data).toBe("28 days");

      const anonCounts = await anon.rpc("get_trial_session_seat_counts", {
        p_product_id: TRIAL,
      });
      const adminCounts = await adminAuth.rpc("get_trial_session_seat_counts", {
        p_product_id: TRIAL,
      });
      expect(anonCounts.error).toBeNull();
      expect(anonCounts.data).toEqual(adminCounts.data);
      expect(anonCounts.data?.length).toBeGreaterThan(0);

      const club = await anon.rpc("get_trial_session_seat_counts", { p_product_id: CLUB });
      expect(club.data).toEqual([]);
    });
  });
});
