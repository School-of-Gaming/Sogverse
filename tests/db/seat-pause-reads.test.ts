import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import {
  adminSeatPauseState,
  myEnrollmentSubscriptionStates,
  myPlannedSessions,
} from "@/services/enrollments/enrollments.contracts";
import { familyProductFeed } from "@/services/family-product-feed/family-product-feed.contracts";
import { geduGroupFeed } from "@/services/gedu-sessions/gedu-sessions.contracts";
import { geduAssignedProduct } from "@/services/assignments/assignments.contracts";
import { productGroupsSnapshot } from "@/services/groups/groups.contracts";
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
  eraseEnrollments,
  everyWeekday,
  seatFixture,
} from "./product-helpers";
import { seedAssignment } from "./assignment-helpers";

/**
 * What a pause means to the people who read about it: the family's
 * subscription states and plan, the first session back
 * (`seat_first_session_back_at`), what the staff rosters and the admin groups
 * panel leave out, what an admin is told of a seat's pause (the seat's
 * computed field `pause_state`), and the club switch refused while a pause has
 * not ended.
 *
 * Product d03, a paid UTC club meeting every day 10:00–11:00, with its one
 * group d04; d05 a paid club the switch is aimed at (registered in
 * product-helpers.ts). Day 91 of the group's plan is cancelled and day 92 is
 * a holiday, so a pause planned to resume at 12:00 on day 90 comes back on
 * day 93.
 */

const CLUB = "00000000-0000-0000-0000-000000000d03";
const GROUP = "00000000-0000-0000-0000-000000000d04";
const TARGET = "00000000-0000-0000-0000-000000000d05";
const CALENDAR_PREFIX = "seat-pause-reads";
const STRIPE_PREFIX = "pausereads";

const FORBIDDEN = "42501";
const CHECK = "23514";

describe("pause reads", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  let gamer: SupabaseClient<Database>;
  let customer2: SupabaseClient<Database>;
  let gedu: SupabaseClient<Database>;
  /** The database's clock when the file's fixtures were written. */
  let now: Date;
  let seatId: string;
  let enrollmentId: string;

  /** Product-local (UTC) date `n` days from today. */
  const day = (n: number) => utcDayOffset(now, n);
  /** The start instant of day `n`'s session. */
  const sessionStart = (n: number) => `${day(n)}T10:00:00.000Z`;
  const ms = (iso: string | null | undefined) => (iso == null ? null : Date.parse(iso));

  async function removeFixtures() {
    await admin
      .from("family_subscriptions")
      .delete()
      .like("stripe_subscription_id", `sub_${STRIPE_PREFIX}_%`);
    await deleteTestProducts(admin, [CLUB, TARGET]);
    await admin.from("holiday_calendars").delete().like("name", `${CALENDAR_PREFIX}%`);
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    [adminAuth, customer, gamer, customer2, gedu] = await Promise.all([
      createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password),
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER.email, TEST_CREDENTIALS.CUSTOMER.password),
      createAuthenticatedClient(TEST_CREDENTIALS.GAMER.email, TEST_CREDENTIALS.GAMER.password),
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER_2.email, TEST_CREDENTIALS.CUSTOMER_2.password),
      createAuthenticatedClient(TEST_CREDENTIALS.GEDU.email, TEST_CREDENTIALS.GEDU.password),
    ]);
    now = await dbNow();
    await removeFixtures();

    await createTestProduct({
      id: CLUB,
      startDate: day(-120),
      seatCount: 10,
      waitlistEnabled: false,
      slots: everyWeekday("10:00", 60),
    });
    await createTestProduct({ id: TARGET, startDate: day(-120), seatCount: 10 });
    const group = await admin
      .from("product_groups")
      .insert({ id: GROUP, product_id: CLUB, name: "Pause reads group" });
    expect(group.error).toBeNull();
    await seedAssignment(admin, { groupId: GROUP, geduId: TEST_IDS.GEDU, productId: CLUB });

    const cancelled = await admin.from("session_cancellations").insert({
      group_id: GROUP,
      session_date: day(91),
      cancelled_by: TEST_IDS.ADMIN,
    });
    expect(cancelled.error).toBeNull();
    const calendar = await adminAuth.rpc("create_holiday_calendar", {
      p_name: `${CALENDAR_PREFIX} break`,
      p_breaks: [
        {
          start_date: day(92),
          end_date: day(92),
          names: [{ locale: "en", name: "Pause reads break" }],
        },
      ],
    });
    expect(calendar.error).toBeNull();
    const followed = await adminAuth.rpc("set_product_holiday_calendars", {
      p_product_id: CLUB,
      p_calendar_ids: [z.string().parse(calendar.data)],
    });
    expect(followed.error).toBeNull();

    ({ seatId, enrollmentId } = await seatFixture(admin, {
      productId: CLUB,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: GROUP,
      startedAt: `${day(-60)}T00:00:00.000Z`,
    }));
    const subscribed = await admin.from("family_subscriptions").insert({
      customer_id: TEST_IDS.CUSTOMER,
      seat_id: seatId,
      stripe_subscription_id: `sub_${STRIPE_PREFIX}_1`,
      stripe_customer_id: `cus_${STRIPE_PREFIX}_1`,
      stripe_price_id: `price_${STRIPE_PREFIX}_1`,
      currency: "eur",
      // A paused subscription is stored active.
      status: "active",
    });
    expect(subscribed.error).toBeNull();
  });

  afterAll(async () => {
    await removeFixtures();
  });

  beforeEach(async () => {
    const cleared = await admin.from("seat_pauses").delete().eq("seat_id", seatId);
    expect(cleared.error).toBeNull();
  });

  async function pause(row: {
    started_at: string;
    resumes_at?: string | null;
    ended_at?: string | null;
  }) {
    const { error } = await admin.from("seat_pauses").insert({
      seat_id: seatId,
      ...row,
      end_cause: row.ended_at ? "resumed" : null,
    });
    expect(error).toBeNull();
  }

  const underWay = () =>
    pause({ started_at: `${day(-2)}T00:00:00.000Z`, resumes_at: `${day(90)}T12:00:00.000Z` });
  const overdue = () =>
    pause({ started_at: `${day(-30)}T00:00:00.000Z`, resumes_at: `${day(-1)}T12:00:00.000Z` });
  const scheduled = () =>
    pause({ started_at: `${day(5)}T00:00:00.000Z`, resumes_at: `${day(20)}T12:00:00.000Z` });

  async function statesFor(client: SupabaseClient<Database>) {
    const { data, error } = await client.rpc("get_my_enrollment_subscription_states");
    expect(error).toBeNull();
    return myEnrollmentSubscriptionStates.parse(data).filter((s) => s.seat_id === seatId);
  }

  async function planFor(client: SupabaseClient<Database>) {
    const { data, error } = await client.rpc("get_my_planned_sessions");
    expect(error).toBeNull();
    return myPlannedSessions
      .parse(data)
      .filter((row) => row.enrollmentId === enrollmentId)
      .map((row) => row.session);
  }

  /** The seat's pause as an admin reads it (the computed field pause_state). */
  async function adminPauseOf(id: string = seatId) {
    const { data, error } = await adminAuth
      .from("seats")
      .select("pause_state")
      .eq("id", id)
      .single();
    expect(error).toBeNull();
    return adminSeatPauseState.parse(data?.pause_state);
  }

  async function firstBack(id: string = seatId) {
    const { data, error } = await admin.rpc("seat_first_session_back_at", { p_seat_id: id });
    expect(error).toBeNull();
    return data;
  }

  describe("the first session back", () => {
    it("is the first running session after the planned resume, past a cancellation and a holiday", async () => {
      await underWay();
      expect(ms(await firstBack())).toBe(ms(sessionStart(93)));
    });

    it("answers for a pause only scheduled ahead", async () => {
      await scheduled();
      expect(ms(await firstBack())).toBe(ms(sessionStart(21)));
    });

    it("is NULL once the planned resume has passed", async () => {
      await overdue();
      expect(await firstBack()).toBeNull();
    });

    it("is NULL with no planned resume, and with no pause", async () => {
      expect(await firstBack()).toBeNull();
      await pause({ started_at: `${day(-2)}T00:00:00.000Z` });
      expect(await firstBack()).toBeNull();
    });

    it("is NULL for an unplaced seat", async () => {
      const unplaced = await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER_2,
        startedAt: `${day(-60)}T00:00:00.000Z`,
      });
      const { error } = await admin.from("seat_pauses").insert({
        seat_id: unplaced.seatId,
        started_at: `${day(-2)}T00:00:00.000Z`,
        resumes_at: `${day(30)}T12:00:00.000Z`,
      });
      expect(error).toBeNull();
      try {
        expect(await firstBack(unplaced.seatId)).toBeNull();

        // The admin is told it is paused, with no session to come back to.
        const state = await adminPauseOf(unplaced.seatId);
        expect(state).toMatchObject({ paused: true, overdue: false, firstSessionBackAt: null });
        expect(ms(state.startsAt)).toBe(ms(`${day(-2)}T00:00:00.000Z`));
      } finally {
        await eraseEnrollments(admin, (q) => q.eq("id", unplaced.enrollmentId));
      }
    });
  });

  describe("a planned resume just passed, within the grace", () => {
    const HOUR = 3_600_000;

    /** A pause under way since a month ago, planned to resume `ago` ms before the database's now. */
    async function resumedAgo(ago: number) {
      const fresh = await dbNow();
      const resumes = new Date(fresh.getTime() - ago);
      await pause({ started_at: `${day(-30)}T00:00:00.000Z`, resumes_at: resumes.toISOString() });
      return resumes;
    }

    it("is not overdue and still names the first session back, a minute inside the grace", async () => {
      const resumes = await resumedAgo(2 * HOUR - 60_000);
      const [state] = await statesFor(customer);
      expect(state).toMatchObject({ paused: true, payment_problem: false });
      // The first session (each runs an hour) that ends after the planned
      // resume, which the pause
      // no longer covers.
      const back = [-1, 0, 1]
        .map((n) => sessionStart(n))
        .find((start) => Date.parse(start) + HOUR > resumes.getTime());
      expect(ms(state.first_session_back_at)).toBe(ms(back));
      expect(ms(await firstBack())).toBe(ms(back));

      const adminPause = await adminPauseOf();
      expect(adminPause).toMatchObject({ paused: true, overdue: false });
      expect(ms(adminPause.firstSessionBackAt)).toBe(ms(back));
    });

    it("is overdue with no first session back a second past the grace", async () => {
      await resumedAgo(2 * HOUR + 1000);
      const [state] = await statesFor(customer);
      expect(state).toMatchObject({
        paused: true,
        payment_problem: true,
        first_session_back_at: null,
      });
      expect(await firstBack()).toBeNull();
    });
  });

  describe("the family's subscription states", () => {
    it("carry a pause under way, with its first session back, to the parent and the gamer", async () => {
      await underWay();
      for (const client of [customer, gamer]) {
        const states = await statesFor(client);
        expect(states).toHaveLength(1);
        expect(states[0]).toMatchObject({
          enrollment_id: enrollmentId,
          status: "active",
          paused: true,
          payment_problem: false,
        });
        expect(ms(states[0].first_session_back_at)).toBe(ms(sessionStart(93)));
      }
    });

    it("raise a payment problem for an overdue pause, with no first session back", async () => {
      await overdue();
      const [state] = await statesFor(customer);
      expect(state).toMatchObject({
        paused: true,
        payment_problem: true,
        first_session_back_at: null,
      });
    });

    it("say nothing of a pause only scheduled, or one that has ended", async () => {
      await scheduled();
      expect(await statesFor(customer)).toEqual([]);
      await admin.from("seat_pauses").delete().eq("seat_id", seatId);
      await pause({
        started_at: `${day(-30)}T00:00:00.000Z`,
        resumes_at: `${day(-10)}T12:00:00.000Z`,
        ended_at: `${day(-10)}T12:00:00.000Z`,
      });
      expect(await statesFor(customer)).toEqual([]);
    });

    it("reveal another family's paused seat to nobody else", async () => {
      await underWay();
      expect(await statesFor(customer2)).toEqual([]);
    });
  });

  describe("the family's plan", () => {
    it("flags the sessions inside a pause under way and reaches the first session back", async () => {
      await underWay();
      const plan = await planFor(customer);
      const on = (n: number) => plan.find((s) => s.date === day(n));
      expect(on(1)?.paused).toBe(true);
      expect(on(90)?.paused).toBe(true);
      // After the planned resume: not paused, cancelled, and back.
      expect(on(91)).toMatchObject({ paused: false, cancelled: true });
      expect(on(92)).toBeUndefined();
      expect(on(93)?.paused).toBe(false);
    });

    it("flags the sessions inside a pause only scheduled, and none after its planned resume", async () => {
      await scheduled();
      const plan = await planFor(customer);
      const on = (n: number) => plan.find((s) => s.date === day(n));
      expect(on(3)?.paused).toBe(false);
      expect(on(5)?.paused).toBe(true);
      expect(on(20)?.paused).toBe(true);
      expect(on(21)?.paused).toBe(false);
    });

    it("keeps every session paused once an overdue pause's resume has passed", async () => {
      await overdue();
      const plan = await planFor(customer);
      const ahead = plan.filter((s) => s.date > day(0));
      expect(ahead.length).toBeGreaterThan(0);
      expect(ahead.every((s) => s.paused)).toBe(true);
    });

    it("plans nothing of ours for another family", async () => {
      await underWay();
      expect(await planFor(customer2)).toEqual([]);
    });

    it("carries the same flags on the product page's plan, and refuses another family", async () => {
      await underWay();
      const { data, error } = await customer.rpc("get_my_family_product_feed", {
        p_enrollment_id: enrollmentId,
      });
      expect(error).toBeNull();
      const feed = familyProductFeed.parse(data);
      const on = (n: number) => feed.planned_sessions.find((s) => s.date === day(n));
      expect(on(-10)?.paused).toBe(false);
      expect(on(10)?.paused).toBe(true);
      expect(on(93)?.paused).toBe(false);

      const other = await customer2.rpc("get_my_family_product_feed", {
        p_enrollment_id: enrollmentId,
      });
      expect(other.error?.code).toBe(FORBIDDEN);
    });
  });

  describe("the staff's rosters", () => {
    /** Every key a staff roster row carries that speaks of a pause. */
    const PAUSE_KEYS = ["paused", "pause_starts_at", "first_session_back_at", "pause_overdue"];
    const rows = z.array(z.record(z.string(), z.unknown()));

    it("keep a paused member on the gedu's feed and door, with nothing about the pause", async () => {
      await overdue();
      const feed = await gedu.rpc("get_gedu_group_feed", { p_group_id: GROUP });
      expect(feed.error).toBeNull();
      const raw = z
        .object({ roster: rows })
        .parse(feed.data)
        .roster.find((m) => m.participant_id === TEST_IDS.GAMER);
      expect(raw).toBeDefined();
      for (const key of PAUSE_KEYS) expect(raw).not.toHaveProperty(key);
      // The roster parses as the gedu's page reads it.
      expect(
        geduGroupFeed.parse(feed.data).roster.some((m) => m.participant_id === TEST_IDS.GAMER),
      ).toBe(true);

      const door = await gedu.rpc("get_gedu_assigned_product", { p_product_id: CLUB });
      expect(door.error).toBeNull();
      const doorRow = z
        .object({ groups: z.array(z.object({ id: z.string(), roster: rows.nullable() })) })
        .parse(door.data)
        .groups.find((g) => g.id === GROUP)
        ?.roster?.find((m) => m.participant_id === TEST_IDS.GAMER);
      expect(doorRow).toBeDefined();
      for (const key of PAUSE_KEYS) expect(doorRow).not.toHaveProperty(key);
      expect(
        geduAssignedProduct.parse(door.data).groups.find((g) => g.id === GROUP)?.roster,
      ).toBeDefined();
    });

    it("hand the gedu the pause only as a period on the member's placement, for the sessions ahead", async () => {
      await underWay();
      const feed = await gedu.rpc("get_gedu_group_feed", { p_group_id: GROUP });
      expect(feed.error).toBeNull();
      const placement = geduGroupFeed
        .parse(feed.data)
        .placements.find((p) => p.participant_id === TEST_IDS.GAMER);
      expect(placement?.pauses).toHaveLength(1);
      expect(ms(placement?.pauses[0]?.started_at)).toBe(ms(`${day(-2)}T00:00:00.000Z`));
    });

    it("say nothing of a pause on the admin's groups panel either", async () => {
      await underWay();
      const { data, error } = await adminAuth.rpc("get_product_groups_with_details", {
        p_product_id: CLUB,
      });
      expect(error).toBeNull();
      const member = z
        .object({
          groups: z.array(z.object({ id: z.string(), members: rows })),
        })
        .parse(data)
        .groups.find((g) => g.id === GROUP)
        ?.members.find((m) => m.seat_id === seatId);
      expect(member).toBeDefined();
      for (const key of PAUSE_KEYS) expect(member).not.toHaveProperty(key);
      // The snapshot parses as the panel reads it.
      expect(productGroupsSnapshot.parse(data).groups).toBeDefined();
    });
  });

  describe("an admin's read of a seat's pause", () => {
    it("is told a pause under way, with its start and its first session back", async () => {
      await underWay();
      const state = await adminPauseOf();
      expect(state).toMatchObject({ paused: true, overdue: false });
      expect(ms(state.startsAt)).toBe(ms(`${day(-2)}T00:00:00.000Z`));
      expect(ms(state.firstSessionBackAt)).toBe(ms(sessionStart(93)));
    });

    it("is told a pause only scheduled, not paused now, with its start and its first session back", async () => {
      await scheduled();
      const state = await adminPauseOf();
      expect(state).toMatchObject({ paused: false, overdue: false });
      expect(ms(state.startsAt)).toBe(ms(`${day(5)}T00:00:00.000Z`));
      expect(ms(state.firstSessionBackAt)).toBe(ms(sessionStart(21)));
    });

    it("is told a pause is overdue, with its start and no first session back", async () => {
      await overdue();
      const state = await adminPauseOf();
      expect(state).toMatchObject({ paused: true, overdue: true, firstSessionBackAt: null });
      expect(ms(state.startsAt)).toBe(ms(`${day(-30)}T00:00:00.000Z`));
    });

    it("is told nothing of no pause, or of one that has ended", async () => {
      const none = { paused: false, overdue: false, startsAt: null, firstSessionBackAt: null };
      expect(await adminPauseOf()).toEqual(none);
      await pause({
        started_at: `${day(-30)}T00:00:00.000Z`,
        resumes_at: `${day(-10)}T12:00:00.000Z`,
        ended_at: `${day(-10)}T12:00:00.000Z`,
      });
      expect(await adminPauseOf()).toEqual(none);
    });
  });

  describe("the club switch", () => {
    /**
     * Called with a price the subscription is not on, so a seat past the pause
     * guard is refused by the price guard after it: which refusal comes back
     * says whether the pause guard let it through.
     */
    function switchSeat() {
      return adminAuth.rpc("admin_switch_club", {
        p_seat_id: seatId,
        p_target_product_id: TARGET,
        p_stripe_price_id: `price_${STRIPE_PREFIX}_target`,
        p_expected_source_product_id: CLUB,
        p_expected_stripe_price_id: `price_${STRIPE_PREFIX}_not_this_one`,
      });
    }

    it("is refused while a pause is under way", async () => {
      await underWay();
      const { error } = await switchSeat();
      expect(error?.code).toBe(CHECK);
      expect(error?.message).toContain("the seat is paused");
    });

    it("is refused while a pause is only scheduled", async () => {
      await scheduled();
      const { error } = await switchSeat();
      expect(error?.code).toBe(CHECK);
      expect(error?.message).toContain("the seat is paused");
    });

    it("passes the pause once it has ended", async () => {
      await pause({
        started_at: `${day(-30)}T00:00:00.000Z`,
        resumes_at: `${day(-10)}T12:00:00.000Z`,
        ended_at: `${day(-10)}T12:00:00.000Z`,
      });
      const { error } = await switchSeat();
      expect(error?.code).toBe(CHECK);
      expect(error?.message).toContain("the price has changed");
    });
  });
});
