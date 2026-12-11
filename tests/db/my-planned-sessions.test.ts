import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { myPlannedSessions } from "@/services/enrollments/enrollments.contracts";
import { createAdminTestClient, createAuthenticatedClient, dbNow, utcDayOffset } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  everyWeekday,
  deleteTestProducts,
  seatFixture,
} from "./product-helpers";

/**
 * `get_my_planned_sessions`: the plan behind the family My SOG cards, one per
 * enrollment.
 *
 * What the cards lean on, in order: the read answers only for the caller's own
 * live seats, in either role, keyed by their enrollment; each span starts the
 * day before the earlier of today and the day the live seat was placed in its
 * group (its own start when unplaced), and ends at the plan's horizon for its
 * group raised to a cancelled membership's paid-through date; a date the seat's
 * group cancelled is flagged, and never on an unplaced seat; and a seat placed
 * just now still has the two sessions its prep window counts.
 *
 * Layout, all in UTC so a calendar date is the date the assertions read:
 *
 * - DAILY runs a 23:00 hour every day, open-ended, started thirty days ago.
 *   The seeded gamer holds a seat bought twenty-five days ago and placed in its
 *   group twenty days ago, so the span reaches back past today, to the
 *   placement.
 * - WEEKLY runs one 23:00 hour a week on tomorrow's weekday, open-ended. The
 *   seeded gamer holds a seat placed just now, on a membership set to end
 *   twelve weeks out (its cancel_at) — past the plan's eight-session horizon,
 *   and past its current period's end. The second family holds an unplaced
 *   seat on it.
 *
 * Own ids 870–877, registered in product-helpers.ts.
 */

const DAILY = "00000000-0000-0000-0000-000000000870";
const DAILY_GROUP = "00000000-0000-0000-0000-000000000871";
const DAILY_SEAT = "00000000-0000-0000-0000-000000000872";
const WEEKLY = "00000000-0000-0000-0000-000000000873";
const WEEKLY_GROUP = "00000000-0000-0000-0000-000000000874";
const WEEKLY_SEAT = "00000000-0000-0000-0000-000000000875";
const UNPLACED_SEAT = "00000000-0000-0000-0000-000000000876";
const ALL_PRODUCTS = [DAILY, WEEKLY];

/**
 * The database's clock, read when the file loads: the dates below are built
 * then, and they count from the database's today, the one its functions judge
 * against. A run crossing midnight leaves them right: TOMORROW names WEEKLY's
 * first session after its placement, which the span reaches from either day.
 */
const DB_NOW = await dbNow();

/** 0 = Monday, matching `schedule_slots.weekday`. */
function weekdayOf(date: string): number {
  return (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
}

const TODAY = utcDayOffset(DB_NOW, 0);
const TOMORROW = utcDayOffset(DB_NOW, 1);
/**
 * Twelve weeks after tomorrow: the WEEKLY membership's paid-through date, the
 * subscription's cancel_at.
 */
const PAID_THROUGH = utcDayOffset(DB_NOW, 85);
/** Its current period's end, well before that and inside the plain horizon. */
const PERIOD_END = utcDayOffset(DB_NOW, 20);

describe("get_my_planned_sessions", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let gamerAuth: SupabaseClient<Database>;
  let customerAuth: SupabaseClient<Database>;
  let stranger: SupabaseClient<Database>;
  /** When WEEKLY_SEAT became the family's — the instant it was placed. */
  let weeklySeatMoment: Date;
  let dailyEnrollment = "";
  let weeklyEnrollment = "";
  let unplacedEnrollment = "";

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    gamerAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.GAMER.email,
      TEST_CREDENTIALS.GAMER.password,
    );
    customerAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    stranger = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER_2.email,
      TEST_CREDENTIALS.CUSTOMER_2.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);

    await createTestProduct({
      id: DAILY,
      seatCount: null,
      startDate: utcDayOffset(DB_NOW, -30),
      slots: everyWeekday("23:00", 60),
    });

    await createTestProduct({
      id: WEEKLY,
      seatCount: null,
      startDate: utcDayOffset(DB_NOW, -30),
      slots: [{ weekday: weekdayOf(TOMORROW), startTime: "23:00", durationMinutes: 60 }],
    });

    const groups = await admin.from("product_groups").insert([
      { id: DAILY_GROUP, product_id: DAILY, name: "Planned daily cohort" },
      { id: WEEKLY_GROUP, product_id: WEEKLY, name: "Planned weekly cohort" },
    ]);
    expect(groups.error).toBeNull();

    // DAILY_SEAT was bought twenty-five days ago and placed twenty days ago:
    // the span counts from its placement, not from the seat's start.
    const twentyDaysAgo = `${utcDayOffset(DB_NOW, -20)}T09:00:00.000Z`;
    ({ enrollmentId: dailyEnrollment } = await seatFixture(admin, {
      id: DAILY_SEAT,
      productId: DAILY,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      startedAt: `${utcDayOffset(DB_NOW, -25)}T09:00:00.000Z`,
    }));
    const placed = await admin.from("seat_placements").insert({
      seat_id: DAILY_SEAT,
      group_id: DAILY_GROUP,
      product_id: DAILY,
      started_at: twentyDaysAgo,
      start_cause: "regrouped",
    });
    expect(placed.error).toBeNull();
    ({ enrollmentId: weeklyEnrollment } = await seatFixture(admin, {
      id: WEEKLY_SEAT,
      productId: WEEKLY,
      groupId: WEEKLY_GROUP,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    }));
    ({ enrollmentId: unplacedEnrollment } = await seatFixture(admin, {
      id: UNPLACED_SEAT,
      productId: WEEKLY,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER_2,
    }));

    // The fixture places WEEKLY_SEAT at the instant its seat starts.
    const weeklyPlacement = await admin
      .from("seat_placements")
      .select("started_at")
      .eq("seat_id", WEEKLY_SEAT)
      .single();
    expect(weeklyPlacement.error).toBeNull();
    weeklySeatMoment = new Date(weeklyPlacement.data!.started_at);

    const sub = await admin.from("family_subscriptions").insert({
      customer_id: TEST_IDS.CUSTOMER,
      seat_id: WEEKLY_SEAT,
      stripe_subscription_id: "sub_mps_weekly",
      stripe_customer_id: "cus_mps_weekly",
      stripe_price_id: "price_mps_weekly",
      currency: "eur",
      status: "canceling",
      // Staff set the end in Stripe past the paid period: the plan follows
      // cancel_at, and the period end inside the plain horizon says nothing.
      current_period_end: `${PERIOD_END}T12:00:00.000Z`,
      cancel_at: `${PAID_THROUGH}T12:00:00.000Z`,
    });
    expect(sub.error).toBeNull();
  });

  afterAll(async () => {
    await admin
      .from("session_cancellations")
      .delete()
      .in("group_id", [DAILY_GROUP, WEEKLY_GROUP]);
    // Enrollments go first inside the helper, and their seats' subscriptions
    // cascade with them.
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  beforeEach(async () => {
    await admin
      .from("session_cancellations")
      .delete()
      .in("group_id", [DAILY_GROUP, WEEKLY_GROUP]);
  });

  /** The caller's plan rows for one seat, parsed through the app's contract. */
  async function planFor(
    client: SupabaseClient<Database>,
    enrollmentId: string,
  ) {
    const { data, error } = await client.rpc("get_my_planned_sessions");
    expect(error).toBeNull();
    return myPlannedSessions
      .parse(data)
      .filter((row) => row.enrollmentId === enrollmentId)
      .map((row) => row.session);
  }

  async function horizon(productId: string, groupId: string | null) {
    const { data, error } = await admin.rpc("session_plan_horizon", {
      p_product_id: productId,
      p_group_id: groupId ?? undefined,
    });
    expect(error).toBeNull();
    return data;
  }

  /**
   * DAILY_SEAT's plan, beside DAILY's group horizon read on either side of it.
   * The horizon is the eighth session that has not ended, and DAILY's 23:00
   * session ends at midnight UTC, so a midnight passing during the read moves
   * it a day on: the plan ends at one of the two.
   */
  async function dailyPlanWithin(client: SupabaseClient<Database>) {
    const opening = await horizon(DAILY, DAILY_GROUP);
    const plan = await planFor(client, dailyEnrollment);
    const closing = await horizon(DAILY, DAILY_GROUP);
    return { plan, horizons: [opening, closing] };
  }

  it("answers the seat's child and paying parent alike, and another family not at all", async () => {
    // WEEKLY_SEAT's span runs from the day before its placement to its
    // paid-through date, neither of which moves with the clock, so two reads
    // agree whenever they run.
    const asGamer = await planFor(gamerAuth, weeklyEnrollment);
    const asParent = await planFor(customerAuth, weeklyEnrollment);
    expect(asGamer.length).toBeGreaterThan(0);
    expect(asParent).toEqual(asGamer);

    expect(await planFor(stranger, dailyEnrollment)).toEqual([]);
    expect(await planFor(stranger, weeklyEnrollment)).toEqual([]);
    // The other direction: the second family's own unplaced seat is theirs,
    // and the first family never sees it.
    expect((await planFor(stranger, unplacedEnrollment)).length).toBeGreaterThan(0);
    expect(await planFor(customerAuth, unplacedEnrollment)).toEqual([]);
  });

  it("spans from the day before the seat became theirs to the group's horizon", async () => {
    const { plan, horizons } = await dailyPlanWithin(customerAuth);
    const dates = plan.map((session) => session.date);

    // Placed twenty days ago, five days after the seat began: the span opens the
    // day before the placement, not the seat's start, and not the day before
    // today.
    expect(dates[0]).toBe(utcDayOffset(DB_NOW, -21));
    expect(horizons).toContain(dates.at(-1));
    // Every day in between, once, soonest first: the club runs daily.
    expect(new Set(dates).size).toBe(dates.length);
    expect([...dates].sort()).toEqual(dates);
    expect(plan.every((session) => !session.cancelled)).toBe(true);
  });

  it("flags the dates the seat's group cancelled, and reads past them to the horizon", async () => {
    const before = await horizon(DAILY, DAILY_GROUP);
    const cancelled = await adminAuth.rpc("cancel_session", {
      p_group_id: DAILY_GROUP,
      p_session_date: TOMORROW,
    });
    expect(cancelled.error).toBeNull();

    const { plan, horizons: after } = await dailyPlanWithin(gamerAuth);
    expect(
      plan.filter((session) => session.cancelled).map((s) => s.date),
    ).toEqual([TOMORROW]);
    // The horizon skips the group's cancelled session, so the span reaches one
    // day further and the card still has eight sessions that run.
    expect(after).not.toContain(before);
    expect(after).toContain(plan.at(-1)?.date);
  });

  it("never flags an unplaced seat, whatever another group cancelled", async () => {
    const cancelled = await adminAuth.rpc("cancel_session", {
      p_group_id: WEEKLY_GROUP,
      p_session_date: TOMORROW,
    });
    expect(cancelled.error).toBeNull();

    const placed = await planFor(customerAuth, weeklyEnrollment);
    expect(placed.find((s) => s.date === TOMORROW)?.cancelled).toBe(true);

    const unplaced = await planFor(stranger, unplacedEnrollment);
    expect(unplaced.find((s) => s.date === TOMORROW)?.cancelled).toBe(false);
    expect(unplaced.every((session) => !session.cancelled)).toBe(true);
    // No group, no group horizon: the product's own.
    expect(unplaced.at(-1)?.date).toBe(await horizon(WEEKLY, null));
  });

  it("reaches a cancelled membership's cancel_at beyond the eighth session and its period end", async () => {
    const plan = await planFor(customerAuth, weeklyEnrollment);
    const upcoming = plan.filter((session) => session.date >= TODAY);

    // Weekly from tomorrow to twelve weeks after it: thirteen sessions, where
    // the plain horizon stops at the eighth.
    expect(upcoming).toHaveLength(13);
    expect(upcoming[0].date).toBe(TOMORROW);
    expect(plan.at(-1)?.date).toBe(PAID_THROUGH);
    expect(PAID_THROUGH > (await horizon(WEEKLY, WEEKLY_GROUP))!).toBe(true);
    // The last date is the paid-through DAY: its 23:00 session starts after
    // the 12:00 instant access ends, and the card filters it out by instant.
    expect(plan.at(-1)!.startsAt.getTime()).toBeGreaterThan(
      Date.parse(`${PAID_THROUGH}T12:00:00.000Z`),
    );
  });

  it("holds the prep window's two sessions for a seat placed just now", async () => {
    const plan = await planFor(gamerAuth, weeklyEnrollment);

    // Placed today, so nothing from before yesterday: the first weekly session
    // in the span is tomorrow's.
    expect(plan[0].date).toBe(TOMORROW);
    const theirs = plan.filter(
      (session) => session.startsAt.getTime() > weeklySeatMoment.getTime(),
    );
    expect(theirs.length).toBeGreaterThanOrEqual(2);
  });
});
