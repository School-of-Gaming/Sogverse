import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { z } from "zod";
import {
  createAdminTestClient,
  createAuthenticatedClient,
  dbNow,
  middayZone,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  everyWeekday,
  seatFixture,
} from "./product-helpers";
import {
  TRIAL_BOOKINGS_OFF_PLAN_SQLSTATE,
  trialBookingsOffPlanDates,
} from "@/services/products/trial-bookings-off-plan";

/**
 * Nothing takes a booked date away under its booking. Each of the four writers
 * that can — the product edit, a session's cancellation, a holiday calendar
 * attached to the trial, and an edit of a followed calendar's breaks — refuses
 * with P0037 naming the dates while a booking would be stranded, goes through
 * with no booking, and goes through when the change leaves the booked date in
 * the plan. A session moved to another time of its day keeps its date, so its
 * bookings carry over. On the evening after today's session, its bookings
 * still hold the day, and the refusal names today apart, as already run.
 */

const TRIAL = "00000000-0000-0000-0000-0000000072b1";
const TRIAL_GROUP = "00000000-0000-0000-0000-0000000072b2";
const CLUB = "00000000-0000-0000-0000-0000000072b3";
const CLUB_GROUP = "00000000-0000-0000-0000-0000000072b4";
/** A trial in a zone where it is midday, whose session today ran 10:00–11:00. */
const EVENING = "00000000-0000-0000-0000-0000000072b5";
const EVENING_GROUP = "00000000-0000-0000-0000-0000000072b6";
const ALL_PRODUCTS = [TRIAL, CLUB, EVENING];
const NAME_PREFIX = "Trial-stays-put test";
const SLOTS = everyWeekday("10:00");
const RPC_SLOTS = SLOTS.map((slot) => ({
  weekday: slot.weekday,
  start_time: slot.startTime,
  duration_minutes: 60,
}));

type UpdateArgs = Database["public"]["Functions"]["update_product"]["Args"];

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

/** One break, named in English. */
function oneBreak(start: string, end: string) {
  return { start_date: start, end_date: end, names: [{ locale: "en", name: "Break" }] };
}

describe("a booked trial session stays put", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let startDate: string;
  /** The booked session. */
  let dateA: string;
  /** Another planned session, on another weekday. */
  let dateB: string;
  /** EVENING's zone, and today and tomorrow there. */
  let eveningZone: string;
  let eveningToday: string;
  let eveningTomorrow: string;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    const now = await dbNow();
    const today = now.toISOString().slice(0, 10);
    startDate = addDays(today, -30);
    dateA = addDays(today, 2);
    dateB = addDays(today, 3);
    const midday = middayZone(now);
    eveningZone = midday.zone;
    eveningToday = midday.date(0);
    eveningTomorrow = midday.date(1);

    await deleteTestProducts(admin, ALL_PRODUCTS);
    await removeCalendars();
    await createTestProduct({
      id: EVENING,
      productType: "trial",
      groupId: EVENING_GROUP,
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      timezone: eveningZone,
      startDate: midday.date(-30),
      slots: SLOTS,
    });
    await createTestProduct({
      id: TRIAL,
      productType: "trial",
      groupId: TRIAL_GROUP,
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      startDate,
      slots: SLOTS,
    });
    await createTestProduct({
      id: CLUB,
      productType: "consumer_club",
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      startDate,
      slots: SLOTS,
    });
    const groups = await admin.from("product_groups").insert([
      { id: CLUB_GROUP, product_id: CLUB, name: "Club group" },
    ]);
    expect(groups.error).toBeNull();
  });

  afterAll(async () => {
    // Products first: the link to a calendar is ON DELETE RESTRICT.
    await deleteTestProducts(admin, ALL_PRODUCTS);
    await removeCalendars();
  });

  beforeEach(async () => {
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    await admin.from("bookings").delete().in("product_id", ALL_PRODUCTS);
    await admin
      .from("session_cancellations")
      .delete()
      .in("group_id", [TRIAL_GROUP, CLUB_GROUP, EVENING_GROUP]);
    // Through its one writer, which no Data API role bypasses; with no
    // booking left there is nothing for it to refuse.
    const detached = await adminAuth.rpc("set_product_holiday_calendars", {
      p_product_id: TRIAL,
      p_calendar_ids: [],
    });
    expect(detached.error).toBeNull();
    await removeCalendars();
  });

  async function removeCalendars() {
    await admin.from("holiday_calendars").delete().like("name", `${NAME_PREFIX}%`);
  }

  async function bookA() {
    const { error } = await admin.rpc("create_booking", {
      p_product_id: TRIAL,
      p_participant_id: TEST_IDS.GAMER,
      p_customer_id: TEST_IDS.CUSTOMER,
      p_purchase_shape: "free",
      p_currency: "eur",
      p_session_date: dateA,
    });
    expect(error).toBeNull();
  }

  function expectStranded(
    error: { code: string; message: string } | null,
    upcoming: string[],
    alreadyRun: string[] = [],
  ) {
    expect(error?.code).toBe(TRIAL_BOOKINGS_OFF_PLAN_SQLSTATE);
    expect(trialBookingsOffPlanDates(error)).toEqual({ upcoming, alreadyRun });
  }

  function saveTrial(overrides: Partial<UpdateArgs> = {}) {
    return adminAuth.rpc("update_product", {
      p_id: TRIAL,
      p_billing_mode: "free",
      p_translations: [{ locale: "en", name: "Trial", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 17,
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_timezone: "UTC",
      p_registration_opens_at: "2020-01-01T00:00:00Z",
      p_start_date: startDate,
      p_is_visible: true,
      p_seat_count: 5,
      p_waitlist_enabled: false,
      p_schedule_slots: RPC_SLOTS,
      p_prices: [],
      p_holiday_calendar_ids: [],
      ...overrides,
    });
  }

  async function createCalendar(name: string, breaks: ReturnType<typeof oneBreak>[]) {
    const { data, error } = await adminAuth.rpc("create_holiday_calendar", {
      p_name: `${NAME_PREFIX} ${name}`,
      p_breaks: breaks,
    });
    expect(error).toBeNull();
    if (data === null) throw new Error("no calendar id");
    return data;
  }

  describe("update_product", () => {
    const changes: [string, () => Partial<UpdateArgs>][] = [
      [
        "the booked weekday's slot removed",
        () => ({
          p_schedule_slots: RPC_SLOTS.filter((slot) => slot.weekday !== weekdayOf(dateA)),
        }),
      ],
      ["the end date moved before it", () => ({ p_end_date: addDays(dateA, -1) })],
      ["the start date moved after it", () => ({ p_start_date: addDays(dateA, 1) })],
    ];

    it.each(changes)("refuses %s while the session is booked", async (_label, change) => {
      await bookA();
      const { error } = await saveTrial(change());
      expectStranded(error, [dateA]);
      // Refused whole: the plan still holds the booked session.
      const slots = await admin.from("schedule_slots").select("id").eq("product_id", TRIAL);
      expect(slots.data).toHaveLength(7);
    });

    it.each(changes)("allows %s with no booking", async (_label, change) => {
      const { error } = await saveTrial(change());
      expect(error).toBeNull();
      // Put the plan back for the next case.
      expect((await saveTrial()).error).toBeNull();
    });

    it("allows a change that leaves the booked session where it was", async () => {
      await bookA();
      const { error } = await saveTrial({
        p_schedule_slots: RPC_SLOTS.map((slot) =>
          slot.weekday === weekdayOf(dateB) ? { ...slot, start_time: "12:00" } : slot,
        ),
        p_end_date: addDays(dateA, 0),
      });
      expect(error).toBeNull();
      expect((await saveTrial()).error).toBeNull();
    });

    it("carries the booking over when the session moves to another time of its day", async () => {
      await bookA();
      const { data: before } = await admin
        .from("seats")
        .select("id, started_at, ended_at")
        .eq("product_id", TRIAL)
        .single();
      const { error } = await saveTrial({
        p_schedule_slots: RPC_SLOTS.map((slot) =>
          slot.weekday === weekdayOf(dateA) ? { ...slot, start_time: "15:00", duration_minutes: 90 } : slot,
        ),
      });
      expect(error).toBeNull();
      // The seat is the day, so it stays as it was, and its session moved.
      const { data: after } = await admin
        .from("seats")
        .select("id, started_at, ended_at")
        .eq("product_id", TRIAL)
        .single();
      expect(after).toEqual(before);
      const { data: session } = await admin.rpc("planned_session_dates", {
        p_product_id: TRIAL,
        p_from: dateA,
        p_to: dateA,
      });
      expect(new Date(session![0].starts_at)).toEqual(new Date(`${dateA}T15:00:00Z`));
      expect((await saveTrial()).error).toBeNull();
    });

    it("names every booked date it would take away", async () => {
      await bookA();
      const second = await admin.rpc("create_booking", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER_2,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
        p_session_date: dateB,
      });
      expect(second.error).toBeNull();
      const { error } = await saveTrial({
        p_schedule_slots: RPC_SLOTS.filter(
          (slot) => slot.weekday !== weekdayOf(dateA) && slot.weekday !== weekdayOf(dateB),
        ),
      });
      expectStranded(error, [dateA, dateB]);
    });
  });

  describe("cancel_session", () => {
    function cancel(groupId: string, date: string) {
      return adminAuth.rpc("cancel_session", { p_group_id: groupId, p_session_date: date });
    }

    it("refuses a trial session with a booking", async () => {
      await bookA();
      expectStranded((await cancel(TRIAL_GROUP, dateA)).error, [dateA]);
      const rows = await admin
        .from("session_cancellations")
        .select("group_id")
        .eq("group_id", TRIAL_GROUP);
      expect(rows.data).toEqual([]);
    });

    it("allows a trial session with no booking", async () => {
      expect((await cancel(TRIAL_GROUP, dateA)).error).toBeNull();
    });

    it("allows another session of a trial that has a booking", async () => {
      await bookA();
      expect((await cancel(TRIAL_GROUP, dateB)).error).toBeNull();
    });

    it("leaves a club alone: its seats carry no session", async () => {
      await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        groupId: CLUB_GROUP,
      });
      expect((await cancel(CLUB_GROUP, dateA)).error).toBeNull();
    });
  });

  describe("set_product_holiday_calendars", () => {
    function attach(calendarId: string) {
      return adminAuth.rpc("set_product_holiday_calendars", {
        p_product_id: TRIAL,
        p_calendar_ids: [calendarId],
      });
    }

    it("refuses a calendar whose break withdraws a booked session", async () => {
      await bookA();
      const calendar = await createCalendar("over A", [oneBreak(dateA, dateA)]);
      expectStranded((await attach(calendar)).error, [dateA]);
      // And through the product form's save, which replaces the set too.
      expectStranded((await saveTrial({ p_holiday_calendar_ids: [calendar] })).error, [dateA]);
    });

    it("allows that calendar with no booking", async () => {
      const calendar = await createCalendar("over A", [oneBreak(dateA, dateA)]);
      expect((await attach(calendar)).error).toBeNull();
    });

    it("allows a calendar whose breaks miss the booked session", async () => {
      await bookA();
      const calendar = await createCalendar("over B", [oneBreak(dateB, dateB)]);
      expect((await attach(calendar)).error).toBeNull();
    });
  });

  describe("update_holiday_calendar", () => {
    async function followedCalendar() {
      const calendar = await createCalendar("followed", [
        oneBreak(addDays(dateA, 60), addDays(dateA, 60)),
      ]);
      const attached = await adminAuth.rpc("set_product_holiday_calendars", {
        p_product_id: TRIAL,
        p_calendar_ids: [calendar],
      });
      expect(attached.error).toBeNull();
      return calendar;
    }

    function edit(calendarId: string, start: string, end: string) {
      return adminAuth.rpc("update_holiday_calendar", {
        p_id: calendarId,
        p_name: `${NAME_PREFIX} followed`,
        p_breaks: [oneBreak(start, end)],
      });
    }

    it("refuses an edit whose break withdraws a booked session of a trial following it", async () => {
      const calendar = await followedCalendar();
      await bookA();
      expectStranded((await edit(calendar, dateA, dateA)).error, [dateA]);
      // Refused whole: the stored break is the one it had.
      const breaks = await admin
        .from("holiday_breaks")
        .select("start_date")
        .eq("calendar_id", calendar);
      expect(breaks.data).toEqual([{ start_date: addDays(dateA, 60) }]);
    });

    it("allows that edit with no booking", async () => {
      const calendar = await followedCalendar();
      expect((await edit(calendar, dateA, dateA)).error).toBeNull();
    });

    it("allows an edit whose breaks miss the booked session", async () => {
      const calendar = await followedCalendar();
      await bookA();
      expect((await edit(calendar, dateB, dateB)).error).toBeNull();
    });
  });

  describe("on the evening after today's session", () => {
    /**
     * GAMER's seat on EVENING's today, whose session ran this morning, written
     * straight into the table — no writer dates a seat whose session is over.
     * It holds the day until midnight.
     */
    async function seatOverToday() {
      const { data: day } = await admin.rpc("dated_seat_period", {
        p_product_id: EVENING,
        p_session_date: eveningToday,
      });
      const period = z.object({ starts_at: z.string(), ends_at: z.string() }).parse(day);
      const { data: enrollment } = await admin
        .from("enrollments")
        .upsert(
          { product_id: EVENING, participant_id: TEST_IDS.GAMER },
          { onConflict: "participant_id,product_id" },
        )
        .select("id")
        .single();
      const { error } = await admin.from("seats").insert({
        enrollment_id: enrollment!.id,
        product_id: EVENING,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        session_date: eveningToday,
        started_at: period.starts_at,
        ended_at: period.ends_at,
        end_cause: "session_over",
        start_cause: "booked",
      });
      expect(error).toBeNull();
    }

    function saveEvening(slots: typeof RPC_SLOTS) {
      return saveTrial({
        p_id: EVENING,
        p_timezone: eveningZone,
        p_start_date: addDays(eveningToday, -30),
        p_schedule_slots: slots,
      });
    }

    it("names today's session as already run when a cancellation would take it away", async () => {
      await seatOverToday();
      const { error } = await adminAuth.rpc("cancel_session", {
        p_group_id: EVENING_GROUP,
        p_session_date: eveningToday,
      });
      expectStranded(error, [], [eveningToday]);
    });

    it("names today's session apart from an upcoming booking a weekday change would take away", async () => {
      await seatOverToday();
      const booked = await admin.rpc("create_booking", {
        p_product_id: EVENING,
        p_participant_id: TEST_IDS.GAMER_2,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
        p_session_date: eveningTomorrow,
      });
      expect(booked.error).toBeNull();

      const { error } = await saveEvening(
        RPC_SLOTS.filter(
          (slot) =>
            slot.weekday !== weekdayOf(eveningToday) &&
            slot.weekday !== weekdayOf(eveningTomorrow),
        ),
      );
      expectStranded(error, [eveningTomorrow], [eveningToday]);
    });

    it("names today's session as already run when a calendar covering it is attached", async () => {
      await seatOverToday();
      const calendar = await createCalendar("over today", [
        oneBreak(eveningToday, eveningToday),
      ]);
      const { error } = await adminAuth.rpc("set_product_holiday_calendars", {
        p_product_id: EVENING,
        p_calendar_ids: [calendar],
      });
      expectStranded(error, [], [eveningToday]);
    });
  });
});
