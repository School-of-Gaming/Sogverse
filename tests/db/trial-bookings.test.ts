import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  dbNow,
  middayZone,
} from "./helpers";
import { SEED, TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
  type TestSlot,
} from "./product-helpers";
import { seedAssignment } from "./assignment-helpers";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { EnrollmentsService } from "@/services/enrollments/enrollments.service";
import { sessionSeatCounts } from "@/services/groups/groups.contracts";
import { klaviyoParentSnapshot } from "@/lib/klaviyo-sync/snapshot.contracts";
import {
  cancelEnrollmentRpcResult,
  endSeatRpcResult,
  TRIAL_SEAT_IS_ONE_SESSION_SQLSTATE,
} from "@/services/enrollments/enrollments.contracts";

/**
 * A trial: a free product that sells its seats by session. A gamer is booked
 * for one date of it, and the seat holds that date's product-local day — from
 * its start, or from the moment it is written on the day itself, to its end.
 * Capacity is counted per date, and a gamer holds one date whose session has
 * not ended at a time and tries a trial once. The per-date waitlist is
 * trial-waitlist.test.ts's.
 */

const TRIAL = "00000000-0000-0000-0000-0000000071a1";
const TRIAL_GROUP = "00000000-0000-0000-0000-0000000071a2";
const CLUB = "00000000-0000-0000-0000-0000000071a3";
/** A trial with five seats a date, and its one group. */
const ROOMY_TRIAL = "00000000-0000-0000-0000-0000000071a4";
const ROOMY_GROUP = "00000000-0000-0000-0000-0000000071a5";
/** The club's two groups, for the club's own "in the group now". */
const CLUB_GROUP = "00000000-0000-0000-0000-0000000071a7";
const CLUB_GROUP_2 = "00000000-0000-0000-0000-0000000071a8";
/** A trial in a zone where it is midday, whose session today is under way. */
const UNDERWAY = "00000000-0000-0000-0000-0000000071a9";
const UNDERWAY_GROUP = "00000000-0000-0000-0000-0000000071aa";
/** A trial in the same zone, whose session today is over. */
const ENDED = "00000000-0000-0000-0000-0000000071ab";
const ENDED_GROUP = "00000000-0000-0000-0000-0000000071ac";
/** A Helsinki trial meeting at 01:00 on its local Monday. */
const FAR = "00000000-0000-0000-0000-0000000071ad";
const FAR_GROUP = "00000000-0000-0000-0000-0000000071ae";
/**
 * Trials in the midday zone whose session started at 11:00 yesterday and runs
 * past midnight into today, the second with its term ending yesterday.
 */
const PAST_MIDNIGHT = "00000000-0000-0000-0000-0000000071af";
const PAST_MIDNIGHT_ENDED_TERM = "00000000-0000-0000-0000-0000000071b0";
const ALL_PRODUCTS = [
  TRIAL,
  CLUB,
  ROOMY_TRIAL,
  UNDERWAY,
  ENDED,
  FAR,
  PAST_MIDNIGHT,
  PAST_MIDNIGHT_ENDED_TERM,
];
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
  /** Today in the midday zone of UNDERWAY and ENDED, and the day after. */
  let middayToday: string;
  let middayTomorrow: string;
  let middayYesterday: string;
  /** The Monday FAR is booked for, and the Sunday before it. */
  let farMonday: string;
  let farSunday: string;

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

    await deleteTestProducts(admin, ALL_PRODUCTS);

    // Every day at 11:00 for three hours, and every day at 10:00 for one, in a
    // zone where it is now 12:00 to 12:59: today's session of the first is
    // under way, the second's over.
    const midday = middayZone(await dbNow());
    middayToday = midday.date(0);
    middayTomorrow = midday.date(1);
    middayYesterday = midday.date(-1);
    const everyDay = (startTime: string, durationMinutes: number): TestSlot[] =>
      Array.from({ length: 7 }, (_, weekday) => ({
        weekday,
        startTime,
        durationMinutes,
      }));
    await createTestProduct({
      id: UNDERWAY,
      productType: "trial",
      groupId: UNDERWAY_GROUP,
      billingMode: "free",
      waitlistEnabled: false,
      timezone: midday.zone,
      startDate: midday.date(-30),
      slots: everyDay("11:00", 180),
    });
    await createTestProduct({
      id: ENDED,
      productType: "trial",
      groupId: ENDED_GROUP,
      billingMode: "free",
      waitlistEnabled: false,
      timezone: midday.zone,
      startDate: midday.date(-30),
      slots: everyDay("10:00", 60),
    });

    // Yesterday's session ran from 11:00 for 27 hours: it is under way until
    // 14:00 today, though yesterday's day ended at midnight.
    const pastMidnight = [
      { weekday: weekdayOf(middayYesterday), startTime: "11:00", durationMinutes: 27 * 60 },
    ];
    await createTestProduct({
      id: PAST_MIDNIGHT,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: false,
      timezone: midday.zone,
      startDate: midday.date(-30),
      slots: pastMidnight,
    });
    await createTestProduct({
      id: PAST_MIDNIGHT_ENDED_TERM,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: false,
      timezone: midday.zone,
      startDate: midday.date(-30),
      endDate: middayYesterday,
      slots: pastMidnight,
    });

    // A Monday at least two days and at most three weeks ahead, in Helsinki,
    // where FAR meets at 01:00 — still Sunday afternoon in Los Angeles.
    farMonday = addDays(today, 2);
    while (weekdayOf(farMonday) !== 0) farMonday = addDays(farMonday, 1);
    farSunday = addDays(farMonday, -1);
    await createTestProduct({
      id: FAR,
      productType: "trial",
      groupId: FAR_GROUP,
      billingMode: "free",
      waitlistEnabled: false,
      timezone: "Europe/Helsinki",
      startDate: addDays(today, -30),
      slots: [{ weekday: 0, startTime: "01:00", durationMinutes: 60 }],
    });
    await createTestProduct({
      id: ROOMY_TRIAL,
      productType: "trial",
      groupId: ROOMY_GROUP,
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      startDate: addDays(today, -30),
      slots,
    });
    await createTestProduct({
      id: TRIAL,
      productType: "trial",
      groupId: TRIAL_GROUP,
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
    // A trial is born with its one group; the club's are rows of their own.
    const { error } = await admin.from("product_groups").insert([
      { id: CLUB_GROUP, product_id: CLUB, name: "Club group" },
      { id: CLUB_GROUP_2, product_id: CLUB, name: "Club group 2" },
    ]);
    if (error) throw new Error(`group fixture failed: ${error.message}`);
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [...ALL_PRODUCTS, ...CREATED_TRIALS]);
  });

  beforeEach(async () => {
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    await admin.from("bookings").delete().in("product_id", ALL_PRODUCTS);
    await admin
      .from("group_sessions")
      .delete()
      .in("group_id", [TRIAL_GROUP, ENDED_GROUP, ROOMY_GROUP]);
    await admin
      .from("session_cancellations")
      .delete()
      .in("group_id", [TRIAL_GROUP, ROOMY_GROUP]);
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

  async function plannedSession(date: string, productId: string = TRIAL) {
    const { data, error } = await admin.rpc("planned_session_dates", {
      p_product_id: productId,
      p_from: date,
      p_to: date,
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    return data![0];
  }

  /** The product-local day a date names, as the database draws it. */
  async function dayOf(date: string, productId: string = TRIAL) {
    const { data, error } = await admin.rpc("dated_seat_period", {
      p_product_id: productId,
      p_session_date: date,
    });
    expect(error).toBeNull();
    const day = z.object({ starts_at: z.string(), ends_at: z.string() }).parse(data);
    return { startsAt: new Date(day.starts_at), endsAt: new Date(day.ends_at) };
  }

  /**
   * A dated seat on `date`, holding that day from `startedAt` (default its
   * start) to its end, written straight into the tables — no writer dates a
   * seat whose session is over — and placed in `groupId` for the same period
   * unless it is null.
   */
  async function datedSeat({
    productId = TRIAL,
    groupId = TRIAL_GROUP,
    date,
    startedAt,
  }: {
    productId?: string;
    groupId?: string | null;
    date: string;
    startedAt?: string;
  }) {
    const day = await dayOf(date, productId);
    const start = startedAt ?? day.startsAt.toISOString();
    const { data: enrollment } = await admin
      .from("enrollments")
      .upsert(
        { product_id: productId, participant_id: TEST_IDS.GAMER },
        { onConflict: "participant_id,product_id" },
      )
      .select("id")
      .single();
    const { data: seat, error } = await admin
      .from("seats")
      .insert({
        enrollment_id: enrollment!.id,
        product_id: productId,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        session_date: date,
        started_at: start,
        ended_at: day.endsAt.toISOString(),
        end_cause: "session_over",
        start_cause: "booked",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    if (groupId !== null) {
      const placed = await admin.from("seat_placements").insert({
        seat_id: seat!.id,
        group_id: groupId,
        product_id: productId,
        started_at: start,
        start_cause: "with_seat",
        ended_at: day.endsAt.toISOString(),
        end_cause: "seat_ended",
      });
      expect(placed.error).toBeNull();
    }
    return { seatId: seat!.id, enrollmentId: enrollment!.id };
  }

  async function markAttendance(
    status: "present" | "absent",
    { date = past, productId = TRIAL, groupId = TRIAL_GROUP } = {},
  ) {
    const session = await plannedSession(date, productId);
    const { data: row, error } = await admin
      .from("group_sessions")
      .insert({
        group_id: groupId,
        session_date: date,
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
      // Born with its one group, unnamed: a product's only group shows no name.
      const { data: groups } = await admin
        .from("product_groups")
        .select("name")
        .eq("product_id", id!);
      expect(groups).toEqual([{ name: null }]);
    });

    it("refuses a paid trial at the schema", async () => {
      const paid = await admin
        .from("products")
        .update({ billing_mode: "paid" })
        .eq("id", TRIAL);
      expect(paid.error?.code).toBe(CHECK_VIOLATION);
      expect(paid.error?.message).toContain("chk_products_trial_is_free");
    });

    it("requires the qualifications a consumer club requires", async () => {
      const { data, error } = await admin.rpc("product_required_qualifications", {
        p_product_type: "trial",
      });
      expect(error).toBeNull();
      expect(data).toEqual(["consumer_products"]);
    });
  });

  /**
   * A trial has exactly one group, created with it and never added to or taken
   * away: its sessions, not groups, divide its gamers (owner ruling,
   * 2026-12-11). The group still carries the staffing.
   */
  describe("its one group", () => {
    async function groupsOf(productId: string) {
      const { data, error } = await admin
        .from("product_groups")
        .select("id")
        .eq("product_id", productId);
      expect(error).toBeNull();
      return data!.map((group) => group.id);
    }

    it("refuses a second group, and taking its group away, at commit whoever writes", async () => {
      const added = await admin
        .from("product_groups")
        .insert({ product_id: TRIAL, name: "A second group" });
      expect(added.error?.code).toBe(CHECK_VIOLATION);
      expect(added.error?.message).toMatch(/would have 2 groups: a trial has exactly one/);

      const removed = await admin.from("product_groups").delete().eq("id", TRIAL_GROUP);
      expect(removed.error?.code).toBe(CHECK_VIOLATION);
      expect(removed.error?.message).toMatch(/would have 0 groups/);

      expect(await groupsOf(TRIAL)).toEqual([TRIAL_GROUP]);
    });

    it("refuses making a product with two groups a trial", async () => {
      const { error } = await admin
        .from("products")
        .update({ product_type: "trial" })
        .eq("id", CLUB);
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/would have 2 groups/);
    });

    it("refuses adding or deleting a group in the group editor, which renames and staffs its one group", async () => {
      const add = await adminAuth.rpc("apply_group_changes", {
        p_product_id: TRIAL,
        p_added_groups: [{ tempId: "second", name: "A second group" }],
      });
      expect(add.error?.code).toBe(CHECK_VIOLATION);
      expect(add.error?.message).toMatch(/^A trial has exactly one group, created with it/);
      const remove = await adminAuth.rpc("apply_group_changes", {
        p_product_id: TRIAL,
        p_deleted_group_ids: [TRIAL_GROUP],
      });
      expect(remove.error?.code).toBe(CHECK_VIOLATION);
      expect(await groupsOf(TRIAL)).toEqual([TRIAL_GROUP]);

      try {
        const staffed = await adminAuth.rpc("apply_group_changes", {
          p_product_id: TRIAL,
          p_renamed_groups: [{ groupId: TRIAL_GROUP, name: "Tuesdays" }],
          p_gedu_assignments_added: [{ groupId: TRIAL_GROUP, geduId: TEST_IDS.GEDU }],
        });
        expect(staffed.error).toBeNull();
        const { data: group } = await admin
          .from("product_groups")
          .select("name")
          .eq("id", TRIAL_GROUP)
          .single();
        expect(group).toEqual({ name: "Tuesdays" });

        const unstaffed = await adminAuth.rpc("apply_group_changes", {
          p_product_id: TRIAL,
          p_gedu_assignments_removed: [{ groupId: TRIAL_GROUP, geduId: TEST_IDS.GEDU }],
        });
        expect(unstaffed.error).toBeNull();
        const { data: periods } = await admin
          .from("gedu_group_assignments")
          .select("end_cause")
          .eq("group_id", TRIAL_GROUP);
        expect(periods).toEqual([{ end_cause: "unassigned" }]);
      } finally {
        await admin.from("gedu_group_assignments").delete().eq("group_id", TRIAL_GROUP);
        await admin.from("product_groups").update({ name: null }).eq("id", TRIAL_GROUP);
      }
    });

    it("goes with its trial when the trial is deleted", async () => {
      const id = await createTestProduct({
        productType: "trial",
        billingMode: "free",
        waitlistEnabled: false,
      });
      CREATED_TRIALS.push(id);
      expect(await groupsOf(id)).toHaveLength(1);
      expect((await admin.from("products").delete().eq("id", id)).error).toBeNull();
      expect(await groupsOf(id)).toEqual([]);
    });
  });

  describe("booking a session", () => {
    it("starts a seat for the date's whole day, placed in the one group for the same period", async () => {
      const { data, error } = await book(TRIAL, dateA);
      expect(error).toBeNull();
      expect(data).toMatchObject({ kind: "free_active" });
      const seatId = seatResult.parse(data).seat_id;

      // TRIAL keeps UTC, so its day is the UTC calendar day.
      const day = await dayOf(dateA);
      expect(day.startsAt).toEqual(new Date(`${dateA}T00:00:00Z`));
      expect(day.endsAt).toEqual(new Date(`${addDays(dateA, 1)}T00:00:00Z`));
      const { data: seat } = await admin
        .from("seats")
        .select("session_date, started_at, ended_at, end_cause, booking_id")
        .eq("id", seatId)
        .single();
      expect(seat!.session_date).toBe(dateA);
      expect(new Date(seat!.started_at)).toEqual(day.startsAt);
      expect(new Date(seat!.ended_at!)).toEqual(day.endsAt);
      expect(seat!.end_cause).toBe("session_over");

      const { data: placements } = await admin
        .from("seat_placements")
        .select("group_id, started_at, ended_at")
        .eq("seat_id", seatId);
      expect(placements).toHaveLength(1);
      expect(placements![0].group_id).toBe(TRIAL_GROUP);
      expect(new Date(placements![0].started_at)).toEqual(day.startsAt);
      expect(new Date(placements![0].ended_at!)).toEqual(day.endsAt);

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

    /** The seat of the session on `past`, which ran its course. */
    async function pastSession({ placed }: { placed: boolean }) {
      await datedSeat({ date: past, groupId: placed ? TRIAL_GROUP : null });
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

      const { data: counts } = await admin.rpc("get_session_seat_counts", {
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
    it("enrols a session beyond the family's horizon, and past the seat limit", async () => {
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: beyondHorizon,
      });
      expect(error).toBeNull();
      const day = await dayOf(beyondHorizon);
      const { data: seat } = await admin
        .from("seats")
        .select("started_at, ended_at")
        .eq("id", seatResult.parse(data).seat_id)
        .single();
      expect(new Date(seat!.started_at)).toEqual(day.startsAt);
      expect(new Date(seat!.ended_at!)).toEqual(day.endsAt);

      // TRIAL has one seat a date, and it is taken: an admin still enrols.
      const second = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER_2,
        p_session_date: beyondHorizon,
      });
      expect(second.error).toBeNull();
      const { data: counts } = await admin.rpc("get_session_seat_counts", {
        p_product_id: TRIAL,
        p_weeks_past_horizon: 4,
      });
      expect(counts!.find((row) => row.session_date === beyondHorizon)?.held_count).toBe(2);
    });

    it("enrols a gamer marked present at the trial before, as the try is the family's limit", async () => {
      await markAttendance("present");
      const { error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: dateA,
      });
      expect(error).toBeNull();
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
      // The booked session's start, from the plan: the seat holds the whole day.
      const session = await plannedSession(dateA);
      expect(new Date(facts.session_starts_at)).toEqual(new Date(session.starts_at));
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

      const anonCounts = await anon.rpc("get_session_seat_counts", {
        p_product_id: TRIAL,
      });
      const adminCounts = await adminAuth.rpc("get_session_seat_counts", {
        p_product_id: TRIAL,
      });
      expect(anonCounts.error).toBeNull();
      expect(anonCounts.data).toEqual(adminCounts.data);
      expect(anonCounts.data?.length).toBeGreaterThan(0);

      const club = await anon.rpc("get_session_seat_counts", { p_product_id: CLUB });
      expect(club.data).toEqual([]);
    });

    it("answers anon and an admin the same instant a date's booking closes", async () => {
      const anon = createAnonTestClient();
      const args = { p_product_id: TRIAL, p_session_date: dateA };
      const anonCloses = await anon.rpc("dated_booking_closes_at", args);
      const adminCloses = await adminAuth.rpc("dated_booking_closes_at", args);
      expect(anonCloses.error).toBeNull();
      expect(anonCloses.data).toEqual(adminCloses.data);
      // A session well inside its day closes when it ends.
      expect(new Date(anonCloses.data!)).toEqual(new Date((await plannedSession(dateA)).ends_at));

      const unplannedCloses = await anon.rpc("dated_booking_closes_at", {
        p_product_id: TRIAL,
        p_session_date: unplanned,
      });
      expect(unplannedCloses.error).toBeNull();
      expect(unplannedCloses.data).toBeNull();
    });

    it("lists the sessions past the horizon an admin asks for, as the picker reads them", async () => {
      const enrolled = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: beyondHorizon,
      });
      expect(enrolled.error).toBeNull();

      const family = await adminAuth.rpc("get_session_seat_counts", {
        p_product_id: TRIAL,
      });
      const later = await adminAuth.rpc("get_session_seat_counts", {
        p_product_id: TRIAL,
        p_weeks_past_horizon: 4,
      });
      expect(family.error).toBeNull();
      expect(later.error).toBeNull();
      const familyRows = sessionSeatCounts.parse(family.data);
      const laterRows = sessionSeatCounts.parse(later.data);

      expect(familyRows.some((row) => row.session.date === beyondHorizon)).toBe(false);
      expect(laterRows.find((row) => row.session.date === beyondHorizon)?.bookedCount).toBe(1);
      // The longer list begins with the family's window, unchanged.
      expect(laterRows.slice(0, familyRows.length)).toEqual(familyRows);
      expect(laterRows.length).toBeGreaterThan(familyRows.length);

      const anonLater = await createAnonTestClient().rpc("get_session_seat_counts", {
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

    it("lets a family booked weeks ahead read who staffs the trial, and leaves them off its gedu's count until their date is next", async () => {
      await seedAssignment(admin, {
        groupId: ROOMY_GROUP,
        geduId: TEST_IDS.GEDU,
        productId: ROOMY_TRIAL,
      });
      expect((await book(ROOMY_TRIAL, addDays(today, 21))).error).toBeNull();

      for (const credentials of [TEST_CREDENTIALS.CUSTOMER, TEST_CREDENTIALS.GAMER]) {
        const client = await createAuthenticatedClient(credentials.email, credentials.password);
        const { data: holds } = await client.rpc("holds_place_on_product", {
          p_product_id: ROOMY_TRIAL,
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
        .eq("product_id", ROOMY_TRIAL);
      expect(staff).toEqual([{ gedu_id: TEST_IDS.GEDU }]);

      // The card counts the register of the group's next session, and this
      // booking is three weeks out.
      expect((await assignmentCard(ROOMY_GROUP))?.participant_count).toBe(0);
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

    it("gives a trial's SV Seat record its booked date's session, placed from booking", async () => {
      const date = addDays(today, 21);
      const booked = await book(TRIAL, date);
      expect(booked.error).toBeNull();
      const seatId = seatResult.parse(booked.data).seat_id;

      const { data, error } = await admin.rpc("get_klaviyo_parent_snapshots", {
        p_customer_ids: [TEST_IDS.CUSTOMER],
      });
      expect(error).toBeNull();
      const snapshot = klaviyoParentSnapshot.parse(data![0].snapshot);
      const record = snapshot.seat_records.find((r) => r.id === seatId);
      const session = await plannedSession(date);
      const day = await dayOf(date);
      // ended_at as stored: the end of the booked day, still to come.
      expect(new Date(record!.ended_at!)).toEqual(day.endsAt);
      expect(record!.placed).toBe(true);
      expect(record!.first_session?.session_date).toBe(date);
      expect(new Date(record!.first_session!.starts_at)).toEqual(new Date(session.starts_at));

      await admin.from("klaviyo_event_outbox").delete().eq("source_id", seatId);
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

    it("places every booking in the trial's one group, so none waits in the inbox", async () => {
      expect((await book(ROOMY_TRIAL, dateA)).error).toBeNull();
      expect((await book(ROOMY_TRIAL, dateA, TEST_IDS.GAMER_2)).error).toBeNull();
      expect(await unplacedNow(ROOMY_TRIAL)).toEqual([]);
      expect(await membersNow(ROOMY_GROUP)).toEqual([TEST_IDS.GAMER, TEST_IDS.GAMER_2].sort());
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
    // A trial has one group, so a regroup takes a seat out of it into the
    // inbox and back: the moves a group editor can still make there.
    it("replaces a placement still to start, out of the group and back, keeping the booked day", async () => {
      const { data } = await book(ROOMY_TRIAL, dateA);
      const seatId = seatResult.parse(data).seat_id;
      const day = await dayOf(dateA, ROOMY_TRIAL);

      expect((await regroup(ROOMY_TRIAL, seatId, null)).error).toBeNull();
      expect(await placementsOf(seatId)).toEqual([]);
      expect(await unplacedNow(ROOMY_TRIAL)).toEqual([TEST_IDS.GAMER]);

      expect((await regroup(ROOMY_TRIAL, seatId, ROOMY_GROUP)).error).toBeNull();
      const placements = await placementsOf(seatId);
      expect(placements).toHaveLength(1);
      expect(placements[0]).toMatchObject({
        group_id: ROOMY_GROUP,
        start_cause: "regrouped",
        end_cause: "seat_ended",
      });
      expect(new Date(placements[0].started_at)).toEqual(day.startsAt);
      expect(new Date(placements[0].ended_at!)).toEqual(day.endsAt);
      expect(await membersNow(ROOMY_GROUP)).toEqual([TEST_IDS.GAMER]);
      expect(await unplacedNow(ROOMY_TRIAL)).toEqual([]);
    });

    it("ends a placement under way at the move, and a move back runs to the seat's end", async () => {
      // A seat for today, whose day has begun.
      const seat = {
        id: (
          await datedSeat({
            productId: ROOMY_TRIAL,
            groupId: ROOMY_GROUP,
            date: today,
          })
        ).seatId,
      };
      const endsAt = (await dayOf(today, ROOMY_TRIAL)).endsAt.toISOString();

      expect((await regroup(ROOMY_TRIAL, seat.id, null)).error).toBeNull();
      expect(await membersNow(ROOMY_GROUP)).toEqual([]);
      expect(await unplacedNow(ROOMY_TRIAL)).toEqual([TEST_IDS.GAMER]);

      expect((await regroup(ROOMY_TRIAL, seat.id, ROOMY_GROUP)).error).toBeNull();
      const [first, next] = await placementsOf(seat.id);
      expect(first).toMatchObject({
        group_id: ROOMY_GROUP,
        end_cause: "regrouped",
      });
      expect(next).toMatchObject({
        group_id: ROOMY_GROUP,
        start_cause: "regrouped",
        end_cause: "seat_ended",
      });
      expect(new Date(next.started_at).getTime()).toBeGreaterThanOrEqual(
        new Date(first.ended_at!).getTime(),
      );
      expect(new Date(next.ended_at!)).toEqual(new Date(endsAt));
      expect(await membersNow(ROOMY_GROUP)).toEqual([TEST_IDS.GAMER]);
    });

    it("refuses moving a placement's end later, or taking it away", async () => {
      const { data } = await book(TRIAL, dateA);
      const seatId = seatResult.parse(data).seat_id;
      const day = await dayOf(dateA);
      const later = await admin
        .from("seat_placements")
        .update({ ended_at: new Date(day.endsAt.getTime() + 60_000).toISOString() })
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
      // The seat of a session already over.
      const session = await plannedSession(past);
      await datedSeat({ date: past });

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
     * A seat on UNDERWAY for today, whose session is under way: an admin may
     * still enrol a gamer on it, and the seat starts at that moment.
     */
    async function runningSeat() {
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: UNDERWAY,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: middayToday,
      });
      expect(error).toBeNull();
      const seatId = seatResult.parse(data).seat_id;
      const { data: seat } = await admin
        .from("seats")
        .select("enrollment_id")
        .eq("id", seatId)
        .single();
      return { seatId, enrollmentId: seat!.enrollment_id };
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

    it("files the parent of a booking cancelled before its session, and names its seat and gamer on the cancellation", async () => {
      const booked = await bookedSeat(dateA);
      await admin.from("klaviyo_profile_outbox").delete().eq("customer_id", TEST_IDS.CUSTOMER);

      const { error } = await customer.rpc("cancel_my_enrollment", {
        p_enrollment_id: booked.enrollmentId,
        p_reason: "other",
        p_comment: "not this week",
      });
      expect(error).toBeNull();

      // The seat is gone, so the parent's next profile sync finds its SV Seat
      // record no longer in the snapshot and deletes it.
      const { data: filed } = await admin
        .from("klaviyo_profile_outbox")
        .select("customer_id")
        .eq("customer_id", TEST_IDS.CUSTOMER);
      expect(filed).toHaveLength(1);
      const { data: snapshot } = await admin.rpc("get_klaviyo_parent_snapshots", {
        p_customer_ids: [TEST_IDS.CUSTOMER],
      });
      const records = klaviyoParentSnapshot.parse(snapshot![0].snapshot).seat_records;
      expect(records.map((r) => r.id)).not.toContain(booked.seatId);

      expect(await cancelledEvent(booked.seatId)).toMatchObject({
        facts: {
          seat_id: booked.seatId,
          seat_holder: "gamer",
          gamer_first_name: SEED.GAMER_FIRST_NAME,
          reason: "parent_left",
        },
      });
    });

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
        p_product_id: UNDERWAY,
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
      expect(await membersNow(UNDERWAY_GROUP)).toEqual([]);
      expect(await cancelledEvent(running.seatId)).toMatchObject({
        facts: { reason: "admin_removed" },
      });
    });

    it("leaves a seat whose session is over to end with its day", async () => {
      // Today's, on ENDED, still holding its day; and one on an earlier date,
      // whose day is over too.
      const onToday = await datedSeat({ productId: ENDED, groupId: ENDED_GROUP, date: middayToday });
      const earlier = await datedSeat({ date: past });

      for (const [productId, seat, cancelKind] of [
        [ENDED, onToday, "session_started"],
        [TRIAL, earlier, "not_active"],
      ] as const) {
        const removed = await adminAuth.rpc("admin_remove_seat", {
          p_product_id: productId,
          p_seat_id: seat.seatId,
        });
        expect(removed.error).toBeNull();
        expect(removed.data).toEqual({ kind: "noop" });
        const cancelled = await customer.rpc("cancel_my_enrollment", {
          p_enrollment_id: seat.enrollmentId,
        });
        expect(cancelled.data).toEqual({ kind: cancelKind });
        const { data: row } = await admin
          .from("seats")
          .select("ended_at, end_cause, session_date")
          .eq("id", seat.seatId)
          .single();
        expect(row!.end_cause).toBe("session_over");
        expect(new Date(row!.ended_at!)).toEqual(
          (await dayOf(row!.session_date!, productId)).endsAt,
        );
      }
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
      const dayEnd = (await dayOf(middayToday, UNDERWAY)).endsAt;
      const later = await admin
        .from("seats")
        .update({ ended_at: new Date(dayEnd.getTime() + 60_000).toISOString() })
        .eq("id", running.seatId);
      expect(later.error?.code).toBe(CHECK_VIOLATION);
      const before = await admin
        .from("seats")
        .update({ ended_at: new Date(now.getTime() - 5 * 60_000).toISOString() })
        .eq("id", running.seatId);
      expect(before.error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses moving or switching a trial seat to another product with P0036", async () => {
      const booked = await bookedSeat(dateA);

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

  it("files the parent waiting in a date's line when that date is cancelled or restored, and not for another date", async () => {
    // A cancelled date's place in line is no longer open, and the parent's
    // Klaviyo profile counts only open places.
    const entry = await admin
      .from("waitlist_entries")
      .insert({
        product_id: ROOMY_TRIAL,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        session_date: dateA,
        waitlisted_at: (await dbNow()).toISOString(),
      })
      .select("id")
      .single();
    expect(entry.error).toBeNull();
    const entryId = entry.data!.id;
    await admin.from("klaviyo_profile_outbox").delete().eq("customer_id", TEST_IDS.CUSTOMER);
    async function seq() {
      const { data, error } = await admin
        .from("klaviyo_profile_outbox")
        .select("seq")
        .eq("customer_id", TEST_IDS.CUSTOMER)
        .maybeSingle();
      expect(error).toBeNull();
      return data?.seq;
    }

    const cancel = (date: string) =>
      admin.from("session_cancellations").insert({
        group_id: ROOMY_GROUP,
        session_date: date,
        cancelled_by: TEST_IDS.ADMIN,
      });
    expect((await cancel(dateB)).error).toBeNull();
    expect(await seq()).toBeUndefined();

    expect((await cancel(dateA)).error).toBeNull();
    expect(await seq()).toBe(1);

    const restored = await admin
      .from("session_cancellations")
      .delete()
      .match({ group_id: ROOMY_GROUP, session_date: dateA });
    expect(restored.error).toBeNull();
    expect(await seq()).toBe(2);

    expect((await admin.from("waitlist_entries").delete().eq("id", entryId)).error).toBeNull();
    await admin.from("klaviyo_profile_outbox").delete().eq("customer_id", TEST_IDS.CUSTOMER);
    await admin.from("klaviyo_event_outbox").delete().eq("source_id", entryId);
  });

  describe("a dated seat holds its day, and its session decides", () => {
    it("frees a gamer marked at today's ended session to book again at once, while its day runs on", async () => {
      await datedSeat({ productId: ENDED, groupId: ENDED_GROUP, date: middayToday });

      const unmarked = await book(ENDED, middayTomorrow);
      expect(unmarked.error?.code).toBe(CHECK_VIOLATION);
      expect(unmarked.error?.message).toContain("no attendance mark yet");

      await markAttendance("absent", { date: middayToday, productId: ENDED, groupId: ENDED_GROUP });
      const again = await book(ENDED, middayTomorrow);
      expect(again.error).toBeNull();
      expect(again.data).toMatchObject({ kind: "free_active" });
    });

    it("refuses a session that has ended, to the family and to an admin alike", async () => {
      const family = await book(ENDED, middayToday);
      expect(family.error?.code).toBe(CHECK_VIOLATION);
      expect(family.error?.message).toContain("has already ended");
      const enrolled = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: ENDED,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: middayToday,
      });
      expect(enrolled.error?.code).toBe(CHECK_VIOLATION);
      expect(enrolled.error?.message).toContain("has already ended");
    });

    it("books a session under way from the moment of writing to the day's end", async () => {
      const before = await dbNow();
      const { data, error } = await book(UNDERWAY, middayToday);
      expect(error).toBeNull();
      const day = await dayOf(middayToday, UNDERWAY);
      const { data: seat } = await admin
        .from("seats")
        .select("started_at, ended_at")
        .eq("id", seatResult.parse(data).seat_id)
        .single();
      expect(Date.parse(seat!.started_at)).toBeGreaterThan(day.startsAt.getTime());
      expect(Date.parse(seat!.started_at)).toBeGreaterThanOrEqual(before.getTime());
      expect(new Date(seat!.ended_at!)).toEqual(day.endsAt);
    });

    it("lets an admin add a gamer again on the day they were removed from it", async () => {
      const enrol = () =>
        adminAuth.rpc("admin_enroll_participant", {
          p_product_id: UNDERWAY,
          p_participant_id: TEST_IDS.GAMER,
          p_session_date: middayToday,
        });
      const first = await enrol();
      expect(first.error).toBeNull();
      const removed = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: UNDERWAY,
        p_seat_id: seatResult.parse(first.data).seat_id,
      });
      expect(endSeatRpcResult.parse(removed.data)).toMatchObject({ kind: "cancelled" });

      const second = await enrol();
      expect(second.error).toBeNull();
      const { data: seats } = await admin
        .from("seats")
        .select("started_at, ended_at, end_cause")
        .eq("product_id", UNDERWAY)
        .order("started_at");
      expect(seats).toHaveLength(2);
      const [ended, current] = seats!;
      expect(ended.end_cause).toBe("admin_removed");
      expect(current.end_cause).toBe("session_over");
      expect(Date.parse(current.started_at)).toBeGreaterThanOrEqual(Date.parse(ended.ended_at!));
      expect(await membersNow(UNDERWAY_GROUP)).toEqual([TEST_IDS.GAMER]);
    });

    describe("booking again after today's session ended", () => {
      async function bookAgain() {
        const today = await datedSeat({ productId: ENDED, groupId: ENDED_GROUP, date: middayToday });
        await markAttendance("absent", { date: middayToday, productId: ENDED, groupId: ENDED_GROUP });
        const again = await book(ENDED, middayTomorrow);
        expect(again.error).toBeNull();
        return { ...today, nextSeatId: seatResult.parse(again.data).seat_id };
      }

      it("ends today's seat, so one seat holds its place", async () => {
        const before = await dbNow();
        const { seatId, enrollmentId, nextSeatId } = await bookAgain();

        const { data: held } = await admin
          .from("seats")
          .select("id")
          .eq("enrollment_id", enrollmentId)
          .eq("is_held", true);
        expect(held!.map((seat) => seat.id)).toEqual([nextSeatId]);

        const { data: ended } = await admin
          .from("seats")
          .select("ended_at, end_cause, ended_by")
          .eq("id", seatId)
          .single();
        expect(ended).toMatchObject({ end_cause: "session_over", ended_by: null });
        expect(Date.parse(ended!.ended_at!)).toBeGreaterThanOrEqual(before.getTime());
        expect(new Date(ended!.ended_at!).getTime()).toBeLessThan(
          (await dayOf(middayToday, ENDED)).endsAt.getTime(),
        );
        const { data: placements } = await admin
          .from("seat_placements")
          .select("ended_at, end_cause")
          .eq("seat_id", seatId);
        expect(placements).toEqual([{ ended_at: ended!.ended_at, end_cause: "seat_ended" }]);

        // One row for the gamer in the group: tomorrow's place, not today's too.
        expect(await membersNow(ENDED_GROUP)).toEqual([TEST_IDS.GAMER]);
      });

      it("keeps the gamer on today's register", async () => {
        await bookAgain();
        const { data: size, error } = await admin.rpc("group_session_register_size", {
          p_group_id: ENDED_GROUP,
          p_session_date: middayToday,
        });
        expect(error).toBeNull();
        expect(size).toBe(1);
      });

      it("lets the parent cancel the new booking", async () => {
        const { seatId, enrollmentId } = await bookAgain();
        const customer = await createAuthenticatedClient(
          TEST_CREDENTIALS.CUSTOMER.email,
          TEST_CREDENTIALS.CUSTOMER.password,
        );
        const { data, error } = await customer.rpc("cancel_my_enrollment", {
          p_enrollment_id: enrollmentId,
        });
        expect(error).toBeNull();
        expect(cancelEnrollmentRpcResult.parse(data)).toMatchObject({ kind: "booking_cancelled" });
        const { data: left } = await admin
          .from("seats")
          .select("id")
          .eq("enrollment_id", enrollmentId);
        expect(left!.map((seat) => seat.id)).toEqual([seatId]);
      });
    });

    it("does not hold a gamer regrouped out of its group before today's session", async () => {
      const { seatId } = await datedSeat({ productId: ENDED, groupId: null, date: middayToday });
      // Placed from the day's start, and moved to the inbox an hour before the
      // session: on no register, so no mark can ever come.
      const day = await dayOf(middayToday, ENDED);
      const session = await plannedSession(middayToday, ENDED);
      const placed = await admin.from("seat_placements").insert({
        seat_id: seatId,
        group_id: ENDED_GROUP,
        product_id: ENDED,
        started_at: day.startsAt.toISOString(),
        start_cause: "with_seat",
        ended_at: new Date(Date.parse(session.starts_at) - 3_600_000).toISOString(),
        end_cause: "regrouped",
      });
      expect(placed.error).toBeNull();

      const again = await book(ENDED, middayTomorrow);
      expect(again.error).toBeNull();
    });
  });

  describe("a session running past midnight", () => {
    it("stops taking bookings when its day ends, with the session-over refusal", async () => {
      const session = await plannedSession(middayYesterday, PAST_MIDNIGHT);
      const day = await dayOf(middayYesterday, PAST_MIDNIGHT);
      // Still under way, though its day is over.
      expect(Date.parse(session.ends_at)).toBeGreaterThan((await dbNow()).getTime());

      const { data: closes } = await admin.rpc("dated_booking_closes_at", {
        p_product_id: PAST_MIDNIGHT,
        p_session_date: middayYesterday,
      });
      expect(new Date(closes!)).toEqual(day.endsAt);

      const family = await book(PAST_MIDNIGHT, middayYesterday);
      expect(family.error?.code).toBe(CHECK_VIOLATION);
      expect(family.error?.message).toContain("has already ended");
      const enrolled = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: PAST_MIDNIGHT,
        p_participant_id: TEST_IDS.GAMER,
        p_session_date: middayYesterday,
      });
      expect(enrolled.error?.code).toBe(CHECK_VIOLATION);
      expect(enrolled.error?.message).toContain("has already ended");

      // Not listed, and a place in its line waits for nothing.
      const { data: listed } = await adminAuth.rpc("get_session_seat_counts", {
        p_product_id: PAST_MIDNIGHT,
      });
      expect(listed!.map((row) => row.session_date)).not.toContain(middayYesterday);
      const { data: open } = await admin.rpc("waitlist_entry_is_open", {
        p_product_id: PAST_MIDNIGHT,
        p_session_date: middayYesterday,
      });
      expect(open).toBe(false);
    });

    it("closes a term ending on it at the end of that day", async () => {
      const { data: product } = await admin
        .from("products")
        .select("booking_closes_at")
        .eq("id", PAST_MIDNIGHT_ENDED_TERM)
        .single();
      expect(new Date(product!.booking_closes_at!)).toEqual(
        (await dayOf(middayYesterday, PAST_MIDNIGHT_ENDED_TERM)).endsAt,
      );
    });
  });

  describe("a viewer far from the product's zone", () => {
    it("books the date as the product lists it, and the seat is the product's day", async () => {
      const { data: listed, error } = await createAnonTestClient().rpc("get_session_seat_counts", {
        p_product_id: FAR,
      });
      expect(error).toBeNull();
      const session = listed!.find((row) => row.session_date === farMonday);
      expect(session).toBeDefined();
      // In Los Angeles the session starts on the Sunday before.
      expect(
        formatInTimeZone(
          new Date(session!.starts_at),
          "America/Los_Angeles",
          "yyyy-MM-dd",
        ),
      ).toBe(farSunday);

      const viewerLocal = await book(FAR, farSunday);
      expect(viewerLocal.error?.code).toBe(CHECK_VIOLATION);
      expect(viewerLocal.error?.message).toContain("has no session planned on");

      const asListed = await book(FAR, farMonday);
      expect(asListed.error).toBeNull();
      const { data: seat } = await admin
        .from("seats")
        .select("session_date, started_at, ended_at")
        .eq("id", seatResult.parse(asListed.data).seat_id)
        .single();
      expect(seat!.session_date).toBe(farMonday);
      expect(new Date(seat!.started_at)).toEqual(
        fromZonedTime(`${farMonday}T00:00:00`, "Europe/Helsinki"),
      );
      expect(new Date(seat!.ended_at!)).toEqual(
        fromZonedTime(`${addDays(farMonday, 1)}T00:00:00`, "Europe/Helsinki"),
      );
    });
  });

  describe("the family's page", () => {
    it("holds the family's own date alone, never another session of the group", async () => {
      // An earlier session of the group, written up for the families at it.
      const earlier = await plannedSession(past);
      const written = await admin.from("group_sessions").insert({
        group_id: TRIAL_GROUP,
        session_date: past,
        starts_at: earlier.starts_at,
        ends_at: earlier.ends_at,
        report: "Another family's session",
      });
      expect(written.error).toBeNull();

      const { data } = await book(TRIAL, dateA);
      const { data: seat } = await admin
        .from("seats")
        .select("enrollment_id")
        .eq("id", seatResult.parse(data).seat_id)
        .single();
      const own = await plannedSession(dateA);
      const ours = await admin.from("group_sessions").insert({
        group_id: TRIAL_GROUP,
        session_date: dateA,
        starts_at: own.starts_at,
        ends_at: own.ends_at,
        report: "Ours",
      });
      expect(ours.error).toBeNull();

      const customer = await createAuthenticatedClient(
        TEST_CREDENTIALS.CUSTOMER.email,
        TEST_CREDENTIALS.CUSTOMER.password,
      );
      const { data: feed, error } = await customer.rpc("get_my_family_product_feed", {
        p_enrollment_id: seat!.enrollment_id,
      });
      expect(error).toBeNull();
      const page = z
        .object({
          sessions: z.array(z.object({ session_date: z.string() })),
          planned_sessions: z.array(z.object({ session_date: z.string() })),
        })
        .parse(feed);
      expect(page.sessions.map((row) => row.session_date)).toEqual([dateA]);
      expect(page.planned_sessions.map((row) => row.session_date)).toEqual([dateA]);
    });

    it("holds only the dates the gamer was on its group's register, never the group's session on a date they were regrouped out of it or never in it", async () => {
      // A trial has one group, so a date off its register is one the gamer
      // was taken out of the group before, or never placed in at all: the
      // earliest date in no group, the next placed in the group and moved to
      // the inbox an hour before its session, and the booked date in it.
      const unplacedDate = addDays(past, -2);
      await datedSeat({ productId: ROOMY_TRIAL, groupId: null, date: unplacedDate });
      const regroupedOut = await datedSeat({ productId: ROOMY_TRIAL, groupId: null, date: past });
      const pastDay = await dayOf(past, ROOMY_TRIAL);
      const pastSession = await plannedSession(past, ROOMY_TRIAL);
      const placed = await admin.from("seat_placements").insert({
        seat_id: regroupedOut.seatId,
        group_id: ROOMY_GROUP,
        product_id: ROOMY_TRIAL,
        started_at: pastDay.startsAt.toISOString(),
        start_cause: "with_seat",
        ended_at: new Date(Date.parse(pastSession.starts_at) - 3_600_000).toISOString(),
        end_cause: "regrouped",
      });
      expect(placed.error).toBeNull();
      const { enrollmentId } = await datedSeat({
        productId: ROOMY_TRIAL,
        groupId: ROOMY_GROUP,
        date: dateB,
      });

      // The group met other families on the two earlier dates, and wrote them
      // up or called one off; the gamer's own date is written up too.
      for (const [date, report] of [
        [unplacedDate, "Another family's"],
        [past, "Another family's too"],
        [dateB, "Ours"],
      ]) {
        const session = await plannedSession(date, ROOMY_TRIAL);
        const written = await admin.from("group_sessions").insert({
          group_id: ROOMY_GROUP,
          session_date: date,
          starts_at: session.starts_at,
          ends_at: session.ends_at,
          report,
        });
        expect(written.error).toBeNull();
      }
      const cancelled = await admin.from("session_cancellations").insert({
        group_id: ROOMY_GROUP,
        session_date: unplacedDate,
        cancelled_by: TEST_IDS.ADMIN,
      });
      expect(cancelled.error).toBeNull();

      const customer = await createAuthenticatedClient(
        TEST_CREDENTIALS.CUSTOMER.email,
        TEST_CREDENTIALS.CUSTOMER.password,
      );
      const { data: feed, error } = await customer.rpc("get_my_family_product_feed", {
        p_enrollment_id: enrollmentId,
      });
      expect(error).toBeNull();
      const page = z
        .object({
          group: z.object({ id: z.string() }),
          sessions: z.array(z.object({ session_date: z.string(), report: z.string().nullable() })),
          cancellations: z.array(z.object({ session_date: z.string() })),
          planned_sessions: z.array(z.object({ session_date: z.string() })),
        })
        .parse(feed);
      expect(page.group.id).toBe(ROOMY_GROUP);
      expect(page.sessions.map((row) => [row.session_date, row.report])).toEqual([[dateB, "Ours"]]);
      expect(page.cancellations).toEqual([]);
      expect(page.planned_sessions.map((row) => row.session_date)).toEqual([dateB]);
    });
  });
});
