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
import { seedAssignment } from "./assignment-helpers";
import { EnrollmentsService } from "@/services/enrollments/enrollments.service";
import { trialSessionSeatCounts } from "@/services/groups/groups.contracts";
import { klaviyoParentSnapshot } from "@/lib/klaviyo-sync/snapshot.contracts";
import {
  cancelEnrollmentRpcResult,
  endSeatRpcResult,
  TRIAL_SEAT_IS_ONE_SESSION_SQLSTATE,
} from "@/services/enrollments/enrollments.contracts";

/**
 * A trial: a free product a gamer books one upcoming session of. The seat is
 * that session's period, capacity is counted per session, a gamer holds one
 * upcoming session at a time and tries a trial once, and there is no waitlist.
 */

const TRIAL = "00000000-0000-0000-0000-0000000071a1";
const TRIAL_GROUP = "00000000-0000-0000-0000-0000000071a2";
const CLUB = "00000000-0000-0000-0000-0000000071a3";
/** A trial with two groups, so a booking lands in the unassigned inbox. */
const TWO_GROUP_TRIAL = "00000000-0000-0000-0000-0000000071a4";
const TRIAL_GROUP_A = "00000000-0000-0000-0000-0000000071a5";
const TRIAL_GROUP_B = "00000000-0000-0000-0000-0000000071a6";
/** The club's two groups, for the club's own "in the group now". */
const CLUB_GROUP = "00000000-0000-0000-0000-0000000071a7";
const CLUB_GROUP_2 = "00000000-0000-0000-0000-0000000071a8";
const CREATED_TRIALS: string[] = [];

/** The seat a booking or an enrolment started. */
const seatResult = z.object({ seat_id: z.string() });

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const RESTRICT_VIOLATION = "23001";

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

    await deleteTestProducts(admin, [TRIAL, CLUB, TWO_GROUP_TRIAL]);
    await createTestProduct({
      id: TWO_GROUP_TRIAL,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      startDate: addDays(today, -30),
      slots,
    });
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
    const { error } = await admin.from("product_groups").insert([
      { id: TRIAL_GROUP, product_id: TRIAL, name: "Trial group" },
      { id: TRIAL_GROUP_A, product_id: TWO_GROUP_TRIAL, name: "Trial A" },
      { id: TRIAL_GROUP_B, product_id: TWO_GROUP_TRIAL, name: "Trial B" },
      { id: CLUB_GROUP, product_id: CLUB, name: "Club group" },
      { id: CLUB_GROUP_2, product_id: CLUB, name: "Club group 2" },
    ]);
    if (error) throw new Error(`group fixture failed: ${error.message}`);
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [TRIAL, CLUB, TWO_GROUP_TRIAL, ...CREATED_TRIALS]);
  });

  beforeEach(async () => {
    await eraseEnrollments(admin, (q) => q.in("product_id", [TRIAL, CLUB, TWO_GROUP_TRIAL]));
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

    /**
     * The seat of the session on `past`, which ran its course, written
     * straight into the tables — no writer dates a seat in the past — and
     * placed in the trial's group for that session unless `placed` is false.
     */
    async function pastSession({ placed }: { placed: boolean }) {
      const session = await plannedSession(past);
      const { data: enrollment } = await admin
        .from("enrollments")
        .insert({ product_id: TRIAL, participant_id: TEST_IDS.GAMER })
        .select("id")
        .single();
      const { data: seat, error } = await admin
        .from("seats")
        .insert({
          enrollment_id: enrollment!.id,
          product_id: TRIAL,
          participant_id: TEST_IDS.GAMER,
          customer_id: TEST_IDS.CUSTOMER,
          started_at: session.starts_at,
          ended_at: session.ends_at,
          end_cause: "session_over",
          start_cause: "booked",
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      if (!placed) return;
      const placement = await admin.from("seat_placements").insert({
        seat_id: seat!.id,
        group_id: TRIAL_GROUP,
        product_id: TRIAL,
        started_at: session.starts_at,
        start_cause: "with_seat",
        ended_at: session.ends_at,
        end_cause: "seat_ended",
      });
      expect(placement.error).toBeNull();
    }

    describe("while the last session is unmarked", () => {
      it("refuses a booking, on the family's path and the admin's", async () => {
        await pastSession({ placed: true });
        const family = await book(TRIAL, dateA);
        expect(family.error?.code).toBe(CHECK_VIOLATION);
        expect(family.error?.message).toContain("no attendance mark yet");
        const enrolled = await adminAuth.rpc("admin_enroll_participant", {
          p_product_id: TRIAL,
          p_participant_id: TEST_IDS.GAMER,
          p_session_date: dateA,
        });
        expect(enrolled.error?.code).toBe(CHECK_VIOLATION);
        expect(enrolled.error?.message).toContain("no attendance mark yet");
      });

      it("lets them book once they are marked absent", async () => {
        await pastSession({ placed: true });
        await markAttendance("absent");
        expect((await book(TRIAL, dateA)).error).toBeNull();
      });

      it("refuses them once marked present, as the try used", async () => {
        await pastSession({ placed: true });
        await markAttendance("present");
        const { error } = await book(TRIAL, dateA);
        expect(error?.code).toBe(CHECK_VIOLATION);
        expect(error?.message).toContain("already attended");
      });

      it("does not hold a gamer whose session was cancelled for their group", async () => {
        await pastSession({ placed: true });
        const cancelled = await admin.from("session_cancellations").insert({
          group_id: TRIAL_GROUP,
          session_date: past,
          cancelled_by: TEST_IDS.ADMIN,
        });
        expect(cancelled.error).toBeNull();
        expect((await book(TRIAL, dateA)).error).toBeNull();
      });

      it("does not hold a gamer never placed in a group, who was on no register", async () => {
        await pastSession({ placed: false });
        expect((await book(TRIAL, dateA)).error).toBeNull();
      });
    });

    it("is not held up by a booking cancelled before its session", async () => {
      const { data, error } = await book(TRIAL, dateA);
      expect(error).toBeNull();
      const removed = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: TRIAL,
        p_seat_id: seatResult.parse(data).seat_id,
      });
      expect(removed.error).toBeNull();
      expect((await book(TRIAL, dateB)).error).toBeNull();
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

    it("books the session it enrols, settled, with none of a family's answers", async () => {
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: dateA,
      });
      expect(error).toBeNull();
      const seatId = seatResult.parse(data).seat_id;
      const { data: seat } = await admin
        .from("seats")
        .select("booking_id, started_at, start_cause")
        .eq("id", seatId)
        .single();
      expect(seat!.start_cause).toBe("admin_enrolled");
      expect(seat!.booking_id).not.toBeNull();
      const { data: booking } = await admin
        .from("bookings")
        .select("*")
        .eq("id", seat!.booking_id!)
        .single();
      expect(booking).toMatchObject({
        product_id: TRIAL,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        status: "settled",
        session_date: dateA,
        purchase_shape: null,
        currency: null,
        stripe_checkout_session_id: null,
        utm_source: null,
        utm_medium: null,
        utm_campaign: null,
        utm_content: null,
        utm_term: null,
        school_of_gaming_marketing_opt_in: null,
        cancelled_at: null,
      });
      expect(booking!.settled_at).not.toBeNull();

      // Klaviyo hears the enrolment with the booked session's start, and no tag.
      const { data: event } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", `enrolled:${seatId}`)
        .single();
      const facts = z
        .object({
          utm_source: z.null(),
          marketing_opt_in: z.null(),
          session_starts_at: z.string(),
        })
        .parse(event!.facts);
      expect(new Date(facts.session_starts_at)).toEqual(new Date(seat!.started_at));
      await admin.from("klaviyo_event_outbox").delete().eq("source_id", seatId);
    });

    it("writes no booking for a club, whose enrolment carries no session start", async () => {
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CLUB,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(error).toBeNull();
      const seatId = seatResult.parse(data).seat_id;
      const { data: seat } = await admin
        .from("seats")
        .select("booking_id")
        .eq("id", seatId)
        .single();
      expect(seat!.booking_id).toBeNull();
      const { data: event } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", `enrolled:${seatId}`)
        .single();
      expect(event!.facts).toMatchObject({ session_starts_at: null });
      await admin.from("klaviyo_event_outbox").delete().eq("source_id", seatId);
    });

    it("refuses a session booking with no purchase that carries a family's answers", async () => {
      const unbought = {
        product_id: TRIAL,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        status: "settled" as const,
        session_date: dateA,
      };
      const tagged = await admin.from("bookings").insert({
        ...unbought,
        utm_source: "meta",
        utm_medium: "paid",
        utm_campaign: "autumn",
        utm_content: "",
        utm_term: "",
      });
      expect(tagged.error?.code).toBe(CHECK_VIOLATION);
      const answered = await admin.from("bookings").insert({
        ...unbought,
        school_of_gaming_marketing_opt_in: true,
      });
      expect(answered.error?.code).toBe(CHECK_VIOLATION);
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

    it("lists the sessions past the horizon an admin asks for, as the picker reads them", async () => {
      const enrolled = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: beyondHorizon,
      });
      expect(enrolled.error).toBeNull();

      const family = await adminAuth.rpc("get_trial_session_seat_counts", {
        p_product_id: TRIAL,
      });
      const later = await adminAuth.rpc("get_trial_session_seat_counts", {
        p_product_id: TRIAL,
        p_weeks_past_horizon: 4,
      });
      expect(family.error).toBeNull();
      expect(later.error).toBeNull();
      const familyRows = trialSessionSeatCounts.parse(family.data);
      const laterRows = trialSessionSeatCounts.parse(later.data);

      expect(familyRows.some((row) => row.session.date === beyondHorizon)).toBe(false);
      expect(laterRows.find((row) => row.session.date === beyondHorizon)?.bookedCount).toBe(1);
      // The longer list begins with the family's window, unchanged.
      expect(laterRows.slice(0, familyRows.length)).toEqual(familyRows);
      expect(laterRows.length).toBeGreaterThan(familyRows.length);

      const anonLater = await createAnonTestClient().rpc("get_trial_session_seat_counts", {
        p_product_id: TRIAL,
        p_weeks_past_horizon: 4,
      });
      expect(anonLater.data).toEqual(later.data);
    });
  });

  describe("holding a seat on the product", () => {
    async function assignmentCard(groupId: string) {
      const gedu = await createAuthenticatedClient(
        TEST_CREDENTIALS.GEDU.email,
        TEST_CREDENTIALS.GEDU.password,
      );
      const { data, error } = await gedu.rpc("get_my_assigned_products");
      expect(error).toBeNull();
      return data!.find((card) => card.group_id === groupId && card.kind === "assignment");
    }

    it("lets a family booked weeks ahead read who staffs the trial, and counts them on its gedu's card", async () => {
      await seedAssignment(admin, {
        groupId: TRIAL_GROUP_A,
        geduId: TEST_IDS.GEDU,
        productId: TWO_GROUP_TRIAL,
      });
      expect((await book(TWO_GROUP_TRIAL, addDays(today, 21))).error).toBeNull();

      for (const credentials of [TEST_CREDENTIALS.CUSTOMER, TEST_CREDENTIALS.GAMER]) {
        const client = await createAuthenticatedClient(credentials.email, credentials.password);
        const { data: holds } = await client.rpc("holds_place_on_product", {
          p_product_id: TWO_GROUP_TRIAL,
        });
        expect(holds).toBe(true);
      }
      const customer = await createAuthenticatedClient(
        TEST_CREDENTIALS.CUSTOMER.email,
        TEST_CREDENTIALS.CUSTOMER.password,
      );
      const { data: staff } = await customer
        .from("gedu_group_assignments")
        .select("gedu_id")
        .eq("product_id", TWO_GROUP_TRIAL);
      expect(staff).toEqual([{ gedu_id: TEST_IDS.GEDU }]);

      expect((await assignmentCard(TRIAL_GROUP_A))?.participant_count).toBe(1);
    });

    it("is on a club the seats live now and not an ended one, as it always was", async () => {
      await seedAssignment(admin, {
        groupId: CLUB_GROUP,
        geduId: TEST_IDS.GEDU,
        productId: CLUB,
      });
      await seatFixture(admin, {
        productId: CLUB,
        groupId: CLUB_GROUP,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
      });
      const ended = await seatFixture(admin, {
        productId: CLUB,
        groupId: CLUB_GROUP,
        participantId: TEST_IDS.CUSTOMER_2,
        customerId: TEST_IDS.CUSTOMER_2,
      });
      expect(
        (await admin.rpc("end_seat", { p_seat_id: ended.seatId, p_cause: "admin_removed" }))
          .error,
      ).toBeNull();

      for (const [credentials, holds] of [
        [TEST_CREDENTIALS.CUSTOMER, true],
        [TEST_CREDENTIALS.CUSTOMER_2, false],
      ] as const) {
        const client = await createAuthenticatedClient(credentials.email, credentials.password);
        const { data } = await client.rpc("holds_place_on_product", { p_product_id: CLUB });
        expect(data).toBe(holds);
      }
      // The count is the live seats, read as it was before.
      const { data: live } = await admin
        .from("seats")
        .select("id, is_live")
        .eq("product_id", CLUB);
      const liveCount = live!.filter((seat) => seat.is_live === true).length;
      expect(liveCount).toBe(1);
      expect((await assignmentCard(CLUB_GROUP))?.participant_count).toBe(liveCount);
    });

    it("puts a trial booked weeks ahead on the parent's Klaviyo profile from booking", async () => {
      const booked = await book(TRIAL, addDays(today, 21));
      expect(booked.error).toBeNull();
      const ended = await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
      });
      expect(
        (await admin.rpc("end_seat", { p_seat_id: ended.seatId, p_cause: "admin_removed" }))
          .error,
      ).toBeNull();

      const { data, error } = await admin.rpc("get_klaviyo_parent_snapshots", {
        p_customer_ids: [TEST_IDS.CUSTOMER],
      });
      expect(error).toBeNull();
      const snapshot = klaviyoParentSnapshot.parse(data![0].snapshot);
      const products = snapshot.seats.map((seat) => seat.product.id);
      expect(products).toContain(TRIAL);
      expect(products).not.toContain(CLUB);

      await admin
        .from("klaviyo_event_outbox")
        .delete()
        .in("source_id", [seatResult.parse(booked.data).seat_id, ended.seatId]);
    });
  });

  /** The participants group_members_now names for a group. */
  async function membersNow(groupId: string): Promise<string[]> {
    const { data, error } = await admin.rpc("group_members_now", { p_group_id: groupId });
    expect(error).toBeNull();
    return data!.map((m) => m.participant_id).sort();
  }

  /** The participants unplaced_seats_now names for a product. */
  async function unplacedNow(productId: string): Promise<string[]> {
    const { data, error } = await admin.rpc("unplaced_seats_now", { p_product_id: productId });
    expect(error).toBeNull();
    return data!.map((m) => m.participant_id).sort();
  }

  /** A seat's placements, oldest first. */
  async function placementsOf(seatId: string) {
    const { data, error } = await admin
      .from("seat_placements")
      .select("group_id, started_at, ended_at, start_cause, end_cause")
      .eq("seat_id", seatId)
      .order("started_at");
    expect(error).toBeNull();
    return data!;
  }

  function regroup(productId: string, seatId: string, toGroupId: string | null) {
    return adminAuth.rpc("apply_group_changes", {
      p_product_id: productId,
      p_seat_moves: [{ seatId, toGroupId }],
    });
  }

  describe("in the group now", () => {
    it("holds the booked trial's place in its group from booking, weeks before the session", async () => {
      expect((await book(TRIAL, dateA)).error).toBeNull();

      expect(await membersNow(TRIAL_GROUP)).toEqual([TEST_IDS.GAMER]);
      for (const credentials of [TEST_CREDENTIALS.GAMER, TEST_CREDENTIALS.CUSTOMER]) {
        const client = await createAuthenticatedClient(credentials.email, credentials.password);
        const { data: holds } = await client.rpc("holds_place_in_group", {
          p_group_id: TRIAL_GROUP,
        });
        expect(holds).toBe(true);
        // The group policies admit the family on it.
        const { data: group } = await client
          .from("product_groups")
          .select("id")
          .eq("id", TRIAL_GROUP)
          .maybeSingle();
        expect(group?.id).toBe(TRIAL_GROUP);
      }
    });

    it("puts a trial booked on a product with several groups in the inbox from booking", async () => {
      const { error } = await book(TWO_GROUP_TRIAL, dateA);
      expect(error).toBeNull();
      expect(await unplacedNow(TWO_GROUP_TRIAL)).toEqual([TEST_IDS.GAMER]);
      expect(await membersNow(TRIAL_GROUP_A)).toEqual([]);
    });

    it("is on a club exactly the live seats in an open placement, as it always was", async () => {
      // In CLUB_GROUP and staying; moved to CLUB_GROUP_2; in CLUB_GROUP and
      // then ended; never placed.
      await seatFixture(admin, {
        productId: CLUB,
        groupId: CLUB_GROUP,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
      });
      const moved = await seatFixture(admin, {
        productId: CLUB,
        groupId: CLUB_GROUP,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
      });
      const ended = await seatFixture(admin, {
        productId: CLUB,
        groupId: CLUB_GROUP,
        participantId: TEST_IDS.CUSTOMER,
        customerId: TEST_IDS.CUSTOMER,
      });
      await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.CUSTOMER_2,
        customerId: TEST_IDS.CUSTOMER_2,
      });
      expect((await regroup(CLUB, moved.seatId, CLUB_GROUP_2)).error).toBeNull();
      const endedResult = await admin.rpc("end_seat", {
        p_seat_id: ended.seatId,
        p_cause: "admin_removed",
      });
      expect(endedResult.error).toBeNull();

      // The rule before a place could be held ahead of its start: a placement
      // with no end, of a seat live now.
      const { data: open, error } = await admin
        .from("seat_placements")
        .select("group_id, seat:seats!seat_placements_seat_fkey!inner(participant_id, is_live)")
        .eq("product_id", CLUB)
        .is("ended_at", null);
      expect(error).toBeNull();
      const before = (groupId: string) =>
        open!
          .filter((row) => row.group_id === groupId && row.seat.is_live === true)
          .map((row) => row.seat.participant_id)
          .sort();
      const { data: liveSeats } = await admin
        .from("seats")
        .select("id, participant_id, is_live")
        .eq("product_id", CLUB);
      const openSeatIds = new Set(
        (
          await admin.from("seat_placements").select("seat_id").eq("product_id", CLUB).is("ended_at", null)
        ).data!.map((row) => row.seat_id),
      );
      const unplacedBefore = liveSeats!
        .filter((seat) => seat.is_live === true && !openSeatIds.has(seat.id))
        .map((seat) => seat.participant_id)
        .sort();

      expect(await membersNow(CLUB_GROUP)).toEqual(before(CLUB_GROUP));
      expect(await membersNow(CLUB_GROUP_2)).toEqual(before(CLUB_GROUP_2));
      expect(await unplacedNow(CLUB)).toEqual(unplacedBefore);
      // Non-vacuity: each set holds the one seat it should.
      expect(await membersNow(CLUB_GROUP)).toEqual([TEST_IDS.GAMER]);
      expect(await membersNow(CLUB_GROUP_2)).toEqual([TEST_IDS.GAMER_2]);
      expect(await unplacedNow(CLUB)).toEqual([TEST_IDS.CUSTOMER_2]);
    });
  });

  describe("the family's card", () => {
    it("shows a trial booked weeks ahead at once, with the booked session as its plan", async () => {
      const weeksAhead = addDays(today, 21);
      const { error } = await book(TRIAL, weeksAhead);
      expect(error).toBeNull();
      const session = await plannedSession(weeksAhead);

      for (const [credentials, audience] of [
        [TEST_CREDENTIALS.CUSTOMER, "customer"],
        [TEST_CREDENTIALS.GAMER, "gamer"],
      ] as const) {
        const client = await createAuthenticatedClient(credentials.email, credentials.password);
        const rows = await new EnrollmentsService(client).getMyEnrollments(audience);
        const card = rows.find((row) => row.product.id === TRIAL);
        expect(card, `${audience} sees no card`).toBeDefined();
        expect(card!.liveSeatId).not.toBeNull();
        expect(card!.endedAt).toBeNull();
        expect(card!.groupId).toBe(TRIAL_GROUP);
        expect(card!.plan.map((planned) => planned.date)).toEqual([weeksAhead]);
        expect(card!.plan[0].startsAt).toEqual(new Date(session.starts_at));
      }
    });
  });

  describe("regrouping a trial seat", () => {
    it("replaces a placement still to start, keeping the booked session's period", async () => {
      const { data } = await book(TWO_GROUP_TRIAL, dateA);
      const seatId = seatResult.parse(data).seat_id;
      const session = await plannedSession(dateA);

      expect((await regroup(TWO_GROUP_TRIAL, seatId, TRIAL_GROUP_A)).error).toBeNull();
      expect((await regroup(TWO_GROUP_TRIAL, seatId, TRIAL_GROUP_B)).error).toBeNull();
      const placements = await placementsOf(seatId);
      expect(placements).toHaveLength(1);
      expect(placements[0]).toMatchObject({
        group_id: TRIAL_GROUP_B,
        start_cause: "regrouped",
        end_cause: "seat_ended",
      });
      expect(new Date(placements[0].started_at)).toEqual(new Date(session.starts_at));
      expect(new Date(placements[0].ended_at!)).toEqual(new Date(session.ends_at));
      expect(await membersNow(TRIAL_GROUP_B)).toEqual([TEST_IDS.GAMER]);

      expect((await regroup(TWO_GROUP_TRIAL, seatId, null)).error).toBeNull();
      expect(await placementsOf(seatId)).toEqual([]);
      expect(await unplacedNow(TWO_GROUP_TRIAL)).toEqual([TEST_IDS.GAMER]);
    });

    it("ends a placement under way at the move and starts the next to the seat's end", async () => {
      // A trial seat whose session is running, written straight into the
      // tables: no writer dates a seat in the past.
      const now = await dbNow();
      const startedAt = new Date(now.getTime() - 10 * 60_000).toISOString();
      const endsAt = new Date(now.getTime() + 50 * 60_000).toISOString();
      const { data: enrollment } = await admin
        .from("enrollments")
        .insert({ product_id: TWO_GROUP_TRIAL, participant_id: TEST_IDS.GAMER })
        .select("id")
        .single();
      const { data: seat, error: seatError } = await admin
        .from("seats")
        .insert({
          enrollment_id: enrollment!.id,
          product_id: TWO_GROUP_TRIAL,
          participant_id: TEST_IDS.GAMER,
          customer_id: TEST_IDS.CUSTOMER,
          started_at: startedAt,
          ended_at: endsAt,
          end_cause: "session_over",
          start_cause: "booked",
        })
        .select("id")
        .single();
      expect(seatError).toBeNull();
      const placed = await admin.from("seat_placements").insert({
        seat_id: seat!.id,
        group_id: TRIAL_GROUP_A,
        product_id: TWO_GROUP_TRIAL,
        started_at: startedAt,
        start_cause: "with_seat",
        ended_at: endsAt,
        end_cause: "seat_ended",
      });
      expect(placed.error).toBeNull();

      expect((await regroup(TWO_GROUP_TRIAL, seat!.id, TRIAL_GROUP_B)).error).toBeNull();
      const [first, next] = await placementsOf(seat!.id);
      expect(first).toMatchObject({ group_id: TRIAL_GROUP_A, end_cause: "regrouped" });
      expect(next).toMatchObject({ group_id: TRIAL_GROUP_B, end_cause: "seat_ended" });
      expect(next.started_at).toBe(first.ended_at);
      expect(new Date(next.ended_at!)).toEqual(new Date(endsAt));
      expect(await membersNow(TRIAL_GROUP_A)).toEqual([]);
      expect(await membersNow(TRIAL_GROUP_B)).toEqual([TEST_IDS.GAMER]);
    });

    it("refuses moving a placement's end later, or taking it away", async () => {
      const { data } = await book(TRIAL, dateA);
      const seatId = seatResult.parse(data).seat_id;
      const session = await plannedSession(dateA);
      const later = await admin
        .from("seat_placements")
        .update({ ended_at: new Date(Date.parse(session.ends_at) + 60_000).toISOString() })
        .eq("seat_id", seatId);
      expect(later.error?.code).toBe(CHECK_VIOLATION);
      const reopened = await admin
        .from("seat_placements")
        .update({ ended_at: null, end_cause: null })
        .eq("seat_id", seatId);
      expect(reopened.error?.code).toBe(CHECK_VIOLATION);
    });
  });

  describe("a session's room and its feedback", () => {
    it("admits a trial gamer to the window of the session they booked, and no other", async () => {
      expect((await book(TRIAL, dateA)).error).toBeNull();
      const gamer = await createAuthenticatedClient(
        TEST_CREDENTIALS.GAMER.email,
        TEST_CREDENTIALS.GAMER.password,
      );
      const opensAt = async (date: string) =>
        new Date(Date.parse((await plannedSession(date)).starts_at) - 5 * 60_000).toISOString();

      const booked = await gamer.rpc("is_placed_in_planned_session_window", {
        p_group_id: TRIAL_GROUP,
        p_opens_at: await opensAt(dateA),
      });
      expect(booked.data).toBe(true);
      const other = await gamer.rpc("is_placed_in_planned_session_window", {
        p_group_id: TRIAL_GROUP,
        p_opens_at: await opensAt(dateB),
      });
      expect(other.data).toBe(false);
    });

    it("keeps a trial session's feedback open to its gamer after the session ended", async () => {
      // The seat of a session already over, written straight into the tables.
      const session = await plannedSession(past);
      const { data: enrollment } = await admin
        .from("enrollments")
        .insert({ product_id: TRIAL, participant_id: TEST_IDS.GAMER })
        .select("id")
        .single();
      const { data: seat } = await admin
        .from("seats")
        .insert({
          enrollment_id: enrollment!.id,
          product_id: TRIAL,
          participant_id: TEST_IDS.GAMER,
          customer_id: TEST_IDS.CUSTOMER,
          started_at: session.starts_at,
          ended_at: session.ends_at,
          end_cause: "session_over",
          start_cause: "booked",
        })
        .select("id")
        .single();
      const placed = await admin.from("seat_placements").insert({
        seat_id: seat!.id,
        group_id: TRIAL_GROUP,
        product_id: TRIAL,
        started_at: session.starts_at,
        start_cause: "with_seat",
        ended_at: session.ends_at,
        end_cause: "seat_ended",
      });
      expect(placed.error).toBeNull();

      const gamer = await createAuthenticatedClient(
        TEST_CREDENTIALS.GAMER.email,
        TEST_CREDENTIALS.GAMER.password,
      );
      const opensAt = new Date(Date.parse(session.starts_at) - 5 * 60_000).toISOString();
      try {
        const written = await gamer.from("session_feedback").insert({
          group_id: TRIAL_GROUP,
          participant_id: TEST_IDS.GAMER,
          session_opens_at: opensAt,
          answers: { fun: 5 },
        });
        expect(written.error).toBeNull();

        // A session they were not placed for is refused.
        const elsewhere = await gamer.from("session_feedback").insert({
          group_id: TRIAL_GROUP,
          participant_id: TEST_IDS.GAMER,
          session_opens_at: new Date(
            Date.parse((await plannedSession(addDays(past, -2))).starts_at) - 5 * 60_000,
          ).toISOString(),
          answers: { fun: 5 },
        });
        expect(elsewhere.error).not.toBeNull();
      } finally {
        await admin.from("session_feedback").delete().eq("group_id", TRIAL_GROUP);
      }
    });
  });

  describe("cancelling a trial", () => {
    let customer: SupabaseClient<Database>;

    beforeAll(async () => {
      customer = await createAuthenticatedClient(
        TEST_CREDENTIALS.CUSTOMER.email,
        TEST_CREDENTIALS.CUSTOMER.password,
      );
    });

    /** The seat a booking started, with its enrollment and booking. */
    async function bookedSeat(date: string) {
      const { data, error } = await book(TRIAL, date);
      expect(error).toBeNull();
      const seatId = seatResult.parse(data).seat_id;
      const { data: seat } = await admin
        .from("seats")
        .select("id, enrollment_id, booking_id")
        .eq("id", seatId)
        .single();
      return { seatId, enrollmentId: seat!.enrollment_id, bookingId: seat!.booking_id! };
    }

    /**
     * A trial seat on TRIAL with the given period, placed in its group for the
     * same period, written straight into the tables: no writer dates a seat in
     * the past.
     */
    async function writtenSeat(startedAt: string, endsAt: string) {
      const { data: enrollment } = await admin
        .from("enrollments")
        .insert({ product_id: TRIAL, participant_id: TEST_IDS.GAMER })
        .select("id")
        .single();
      const { data: seat, error } = await admin
        .from("seats")
        .insert({
          enrollment_id: enrollment!.id,
          product_id: TRIAL,
          participant_id: TEST_IDS.GAMER,
          customer_id: TEST_IDS.CUSTOMER,
          started_at: startedAt,
          ended_at: endsAt,
          end_cause: "session_over",
          start_cause: "booked",
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      const placed = await admin.from("seat_placements").insert({
        seat_id: seat!.id,
        group_id: TRIAL_GROUP,
        product_id: TRIAL,
        started_at: startedAt,
        start_cause: "with_seat",
        ended_at: endsAt,
        end_cause: "seat_ended",
      });
      expect(placed.error).toBeNull();
      return { seatId: seat!.id, enrollmentId: enrollment!.id };
    }

    /** A seat on TRIAL whose session started ten minutes ago. */
    async function runningSeat() {
      const now = await dbNow();
      return writtenSeat(
        new Date(now.getTime() - 10 * 60_000).toISOString(),
        new Date(now.getTime() + 50 * 60_000).toISOString(),
      );
    }

    async function cancelledEvent(seatId: string) {
      const { data } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", `cancelled:${seatId}`)
        .maybeSingle();
      await admin.from("klaviyo_event_outbox").delete().eq("source_id", seatId);
      return data;
    }

    async function expectCancelledBefore(
      booked: Awaited<ReturnType<typeof bookedSeat>>,
      cancelledBy: string,
      reason: string,
    ) {
      const { data: booking } = await admin
        .from("bookings")
        .select("status, cancelled_at, cancelled_by")
        .eq("id", booked.bookingId)
        .single();
      expect(booking).toMatchObject({ status: "settled", cancelled_by: cancelledBy });
      expect(booking!.cancelled_at).not.toBeNull();

      const seats = await admin.from("seats").select("id").eq("id", booked.seatId);
      expect(seats.data).toEqual([]);
      const placements = await admin
        .from("seat_placements")
        .select("id")
        .eq("seat_id", booked.seatId);
      expect(placements.data).toEqual([]);
      // The enrollment stays, holding no seat.
      const enrollment = await admin
        .from("enrollments")
        .select("id")
        .eq("id", booked.enrollmentId);
      expect(enrollment.data).toHaveLength(1);

      expect(await cancelledEvent(booked.seatId)).toMatchObject({ facts: { reason } });
    }

    it("lets the parent cancel a booking before its session, freeing the place and the try", async () => {
      const booked = await bookedSeat(dateA);

      const { data, error } = await customer.rpc("cancel_my_enrollment", {
        p_enrollment_id: booked.enrollmentId,
        p_reason: "other",
        p_comment: "not this week",
      });
      expect(error).toBeNull();
      expect(data).toEqual({ kind: "booking_cancelled", product_id: TRIAL });
      await expectCancelledBefore(booked, TEST_IDS.CUSTOMER, "parent_left");
      // No leaving feedback is kept: it would name a seat that is gone.
      const feedback = await admin
        .from("leaving_feedback")
        .select("id")
        .eq("seat_id", booked.seatId);
      expect(feedback.data).toEqual([]);

      // The place is free at once: the session's one seat goes to another gamer.
      const other = await admin.rpc("create_booking", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER_2,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
        p_session_date: dateA,
      });
      expect(other.error).toBeNull();
      expect(other.data).toMatchObject({ seat_id: expect.any(String) });

      // And the try is not used: the gamer books again, into the same enrollment.
      const again = await book(TRIAL, dateB);
      expect(again.error).toBeNull();
      const { data: rebooked } = await admin
        .from("seats")
        .select("enrollment_id")
        .eq("id", seatResult.parse(again.data).seat_id)
        .single();
      expect(rebooked!.enrollment_id).toBe(booked.enrollmentId);
    });

    it("lets an admin cancel a booking before its session", async () => {
      const booked = await bookedSeat(dateA);

      const { data, error } = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: TRIAL,
        p_seat_id: booked.seatId,
      });
      expect(error).toBeNull();
      expect(endSeatRpcResult.parse(data)).toEqual({
        kind: "cancelled_before_start",
        product_id: TRIAL,
        reason: "admin_removed",
      });
      await expectCancelledBefore(booked, TEST_IDS.ADMIN, "admin_removed");
    });

    it("records the cancellation of a session an admin enrolled on its booking", async () => {
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: dateA,
      });
      expect(error).toBeNull();
      const seatId = seatResult.parse(data).seat_id;
      const { data: seat } = await admin
        .from("seats")
        .select("enrollment_id, booking_id")
        .eq("id", seatId)
        .single();
      const enrolled = {
        seatId,
        enrollmentId: seat!.enrollment_id,
        bookingId: seat!.booking_id!,
      };

      const removed = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: TRIAL,
        p_seat_id: seatId,
      });
      expect(removed.error).toBeNull();
      expect(endSeatRpcResult.parse(removed.data)).toMatchObject({
        kind: "cancelled_before_start",
      });
      await expectCancelledBefore(enrolled, TEST_IDS.ADMIN, "admin_removed");
    });

    it("refuses the parent once the session has started", async () => {
      const running = await runningSeat();

      const { data, error } = await customer.rpc("cancel_my_enrollment", {
        p_enrollment_id: running.enrollmentId,
      });
      expect(error).toBeNull();
      expect(cancelEnrollmentRpcResult.parse(data)).toEqual({ kind: "session_started" });
      const { data: seat } = await admin
        .from("seats")
        .select("end_cause")
        .eq("id", running.seatId)
        .single();
      expect(seat!.end_cause).toBe("session_over");
    });

    it("lets an admin end a session under way for the gamer now", async () => {
      const running = await runningSeat();

      const { data, error } = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: TRIAL,
        p_seat_id: running.seatId,
      });
      expect(error).toBeNull();
      expect(endSeatRpcResult.parse(data)).toMatchObject({
        kind: "cancelled",
        reason: "admin_removed",
      });

      const now = await dbNow();
      const { data: seat } = await admin
        .from("seats")
        .select("ended_at, end_cause, ended_by")
        .eq("id", running.seatId)
        .single();
      expect(seat).toMatchObject({ end_cause: "admin_removed", ended_by: TEST_IDS.ADMIN });
      expect(Date.parse(seat!.ended_at!)).toBeLessThanOrEqual(now.getTime());
      const { data: placements } = await admin
        .from("seat_placements")
        .select("ended_at, ended_by")
        .eq("seat_id", running.seatId);
      expect(placements).toHaveLength(1);
      expect(new Date(placements![0].ended_at!)).toEqual(new Date(seat!.ended_at!));
      expect(placements![0].ended_by).toBe(TEST_IDS.ADMIN);
      expect(await membersNow(TRIAL_GROUP)).toEqual([]);
      expect(await cancelledEvent(running.seatId)).toMatchObject({
        facts: { reason: "admin_removed" },
      });
    });

    it("leaves a trial seat whose session is over as it ended", async () => {
      const session = await plannedSession(past);
      const over = await writtenSeat(session.starts_at, session.ends_at);

      const removed = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: TRIAL,
        p_seat_id: over.seatId,
      });
      expect(removed.error).toBeNull();
      expect(removed.data).toEqual({ kind: "noop" });
      const cancelled = await customer.rpc("cancel_my_enrollment", {
        p_enrollment_id: over.enrollmentId,
      });
      expect(cancelled.data).toEqual({ kind: "not_active" });
      const { data: seat } = await admin
        .from("seats")
        .select("ended_at, end_cause")
        .eq("id", over.seatId)
        .single();
      expect(seat!.end_cause).toBe("session_over");
      expect(new Date(seat!.ended_at!)).toEqual(new Date(session.ends_at));
    });

    it("refuses deleting a seat that has started, a trial's or a club's", async () => {
      const running = await runningSeat();
      const trialDelete = await admin.from("seats").delete().eq("id", running.seatId);
      expect(trialDelete.error?.code).toBe(RESTRICT_VIOLATION);

      const club = await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
      });
      const clubDelete = await admin.from("seats").delete().eq("id", club.seatId);
      expect(clubDelete.error?.code).toBe(RESTRICT_VIOLATION);
    });

    it("refuses a seat's end moved later, or brought forward past now", async () => {
      const running = await runningSeat();
      const now = await dbNow();
      const later = await admin
        .from("seats")
        .update({ ended_at: new Date(now.getTime() + 120 * 60_000).toISOString() })
        .eq("id", running.seatId);
      expect(later.error?.code).toBe(CHECK_VIOLATION);
      const before = await admin
        .from("seats")
        .update({ ended_at: new Date(now.getTime() - 5 * 60_000).toISOString() })
        .eq("id", running.seatId);
      expect(before.error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses demoting, moving or switching a trial seat with P0036", async () => {
      const booked = await bookedSeat(dateA);

      const demoted = await adminAuth.rpc("demote_to_waitlist", { p_seat_id: booked.seatId });
      expect(demoted.error?.code).toBe(TRIAL_SEAT_IS_ONE_SESSION_SQLSTATE);

      const moved = await adminAuth.rpc("admin_move_seat", {
        p_seat_id: booked.seatId,
        p_target_product_id: CLUB,
        p_expected_source_product_id: TRIAL,
      });
      expect(moved.error?.code).toBe(TRIAL_SEAT_IS_ONE_SESSION_SQLSTATE);

      const switched = await adminAuth.rpc("admin_switch_club", {
        p_seat_id: booked.seatId,
        p_target_product_id: CLUB,
        p_stripe_price_id: "price_unused",
        p_expected_source_product_id: TRIAL,
        p_expected_stripe_price_id: "price_unused",
      });
      expect(switched.error?.code).toBe(TRIAL_SEAT_IS_ONE_SESSION_SQLSTATE);
    });
  });

  it("stamps the enrolled event at booking, not at the session's start", async () => {
    const { data } = await book(TRIAL, dateA);
    const seatId = seatResult.parse(data).seat_id;
    const { data: seat } = await admin
      .from("seats")
      .select("created_at, started_at")
      .eq("id", seatId)
      .single();
    const { data: event, error } = await admin
      .from("klaviyo_event_outbox")
      .select("occurred_at")
      .eq("unique_id", `enrolled:${seatId}`)
      .single();
    expect(error).toBeNull();
    expect(new Date(event!.occurred_at)).toEqual(new Date(seat!.created_at));
    expect(Date.parse(event!.occurred_at)).toBeLessThan(Date.parse(seat!.started_at));
    await admin.from("klaviyo_event_outbox").delete().eq("source_id", seatId);
  });
});
