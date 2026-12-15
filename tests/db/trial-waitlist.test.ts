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
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  type TestSlot,
} from "./product-helpers";
import {
  moveDatedSeatRpcResult,
  productGroupsSnapshot,
  productSessionsBoard,
  sessionSeatCounts,
} from "@/services/groups/groups.contracts";
import { adminDashboardSnapshot } from "@/services/admin-dashboard/admin-dashboard.contracts";
import {
  adminAddToWaitlistRpcResult,
  demoteToWaitlistRpcResult,
  joinWaitlistRpcResult,
  moveWaitlistEntryRpcResult,
  promoteFromWaitlistRpcResult,
} from "@/services/enrollments/enrollments.contracts";
import {
  respondSeatOfferRpcResult,
  sendSeatOfferRpcResult,
} from "@/services/enrollments/seat-offer.contracts";

/**
 * A trial's waitlist is per date: a place waits for one date's session, is
 * ranked in that date's line, and is dead once the session has ended. An offer
 * of it lapses with the session, and accepting it, or an admin promoting it,
 * books the date — or, an admin's promotion, another date they name. An admin
 * moves a booked date to another, sends a booked date to the back of a date's
 * line, moves a place to another date's line, adds a gamer to a date's line
 * past a family's own limits, and reads each upcoming date whole on the
 * sessions board.
 *
 * `waitlist_entry_is_open` and its computed field `is_open` are scoped here:
 * they decide from what they are handed and the plan, so a parent reading
 * `is_open` sees their own entries' answers and never another family's row.
 */

const TRIAL = "00000000-0000-0000-0000-0000000071b1";
const TRIAL_GROUP = "00000000-0000-0000-0000-0000000071b2";
/** A trial in a zone where it is midday, whose session today is under way. */
const UNDERWAY = "00000000-0000-0000-0000-0000000071b3";
const UNDERWAY_GROUP = "00000000-0000-0000-0000-0000000071b4";
/** A trial with two free seats a date, for the dashboard's per-date flag. */
const ROOMY = "00000000-0000-0000-0000-0000000071b5";
const CLUB = "00000000-0000-0000-0000-0000000071b6";
/** A trial in the same zone, whose session today is over. */
const ENDED = "00000000-0000-0000-0000-0000000071b7";
const ALL_PRODUCTS = [TRIAL, UNDERWAY, ROOMY, CLUB, ENDED];

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const FORBIDDEN = "42501";

const seatResult = z.object({ seat_id: z.string() });

/** A calendar date `days` from `from`, both `YYYY-MM-DD`, in UTC. */
function addDays(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

describe("a trial's waitlist, per date", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  /** Sessions inside the booking horizon, within five days of now. */
  let dateA: string;
  let dateB: string;
  /** A session inside the horizon, more than five days ahead. */
  let dateFar: string;
  /** A session already over. */
  let past: string;
  let middayToday: string;
  let middayTomorrow: string;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    const now = await dbNow();
    const today = now.toISOString().slice(0, 10);
    dateA = addDays(today, 2);
    dateB = addDays(today, 3);
    dateFar = addDays(today, 10);
    past = addDays(today, -2);

    await deleteTestProducts(admin, ALL_PRODUCTS);

    const everyDay = (startTime: string, durationMinutes: number): TestSlot[] =>
      Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime, durationMinutes }));
    await createTestProduct({
      id: TRIAL,
      productType: "trial",
      groupId: TRIAL_GROUP,
      billingMode: "free",
      waitlistEnabled: true,
      seatCount: 1,
      startDate: addDays(today, -30),
      slots: everyDay("10:00", 60),
    });
    await createTestProduct({
      id: ROOMY,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: true,
      seatCount: 2,
      startDate: addDays(today, -30),
      slots: everyDay("10:00", 60),
    });
    const midday = middayZone(now);
    middayToday = midday.date(0);
    middayTomorrow = midday.date(1);
    await createTestProduct({
      id: UNDERWAY,
      productType: "trial",
      groupId: UNDERWAY_GROUP,
      billingMode: "free",
      waitlistEnabled: true,
      seatCount: 1,
      timezone: midday.zone,
      startDate: midday.date(-30),
      slots: everyDay("11:00", 180),
    });
    await createTestProduct({
      id: ENDED,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: true,
      seatCount: 1,
      timezone: midday.zone,
      startDate: midday.date(-30),
      slots: everyDay("10:00", 60),
    });
    await createTestProduct({
      id: CLUB,
      productType: "consumer_club",
      billingMode: "free",
      waitlistEnabled: true,
      seatCount: 1,
      startDate: addDays(today, -30),
    });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  beforeEach(async () => {
    await admin.from("waitlist_entries").delete().in("product_id", ALL_PRODUCTS);
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    await admin.from("bookings").delete().in("product_id", ALL_PRODUCTS);
    await admin.from("session_cancellations").delete().eq("group_id", TRIAL_GROUP);
    await admin.from("klaviyo_event_outbox").delete().in("product_id", ALL_PRODUCTS);
  });

  /** An admin's enrolment on a date, past the seat cap. */
  async function enrol(
    date: string,
    participantId: string = TEST_IDS.GAMER,
    productId: string = TRIAL,
  ): Promise<string> {
    const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
      p_product_id: productId,
      p_participant_id: participantId,
      p_session_date: date,
    });
    expect(error).toBeNull();
    return seatResult.parse(data).seat_id;
  }

  /** CUSTOMER's join of a date's line for one of their gamers. */
  function join(date: string | undefined, participantId: string = TEST_IDS.GAMER_2, productId = TRIAL) {
    return customer.rpc("join_product_waitlist", {
      p_product_id: productId,
      p_participant_id: participantId,
      ...(date === undefined ? {} : { p_session_date: date }),
    });
  }

  /** An entry written straight into the table, for a line no join could build. */
  async function entry(
    date: string,
    participantId: string,
    customerId: string,
    productId: string = TRIAL,
  ): Promise<string> {
    const { data, error } = await admin
      .from("waitlist_entries")
      .insert({
        product_id: productId,
        participant_id: participantId,
        customer_id: customerId,
        session_date: date,
        waitlisted_at: (await dbNow()).toISOString(),
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    return data!.id;
  }

  /**
   * GAMER_2's seat on ENDED's today, whose session is over, written straight
   * into the table — no writer dates a seat whose session is over — and in no
   * group, so it was on no register and waits for no mark.
   */
  async function seatOverToday(): Promise<string> {
    const { data: day } = await admin.rpc("dated_seat_period", {
      p_product_id: ENDED,
      p_session_date: middayToday,
    });
    const period = z.object({ starts_at: z.string(), ends_at: z.string() }).parse(day);
    const { data: enrollment } = await admin
      .from("enrollments")
      .upsert(
        { product_id: ENDED, participant_id: TEST_IDS.GAMER_2 },
        { onConflict: "participant_id,product_id" },
      )
      .select("id")
      .single();
    const { data: seat, error } = await admin
      .from("seats")
      .insert({
        enrollment_id: enrollment!.id,
        product_id: ENDED,
        participant_id: TEST_IDS.GAMER_2,
        customer_id: TEST_IDS.CUSTOMER,
        session_date: middayToday,
        started_at: period.starts_at,
        ended_at: period.ends_at,
        end_cause: "session_over",
        start_cause: "booked",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    return seat!.id;
  }

  async function sessionOf(date: string, productId: string = TRIAL) {
    const { data, error } = await admin.rpc("planned_session_dates", {
      p_product_id: productId,
      p_from: date,
      p_to: date,
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    return { startsAt: new Date(data![0].starts_at), endsAt: new Date(data![0].ends_at) };
  }

  describe("joining a date's line", () => {
    it("waits for one full date, ranked in that date's line, with the date on its booking", async () => {
      await enrol(dateA);
      const { data, error } = await join(dateA);
      expect(error).toBeNull();
      const joined = joinWaitlistRpcResult.parse(data);
      expect(joined).toMatchObject({ status: "waitlisted", waitlist_position: 1, idempotent: false });

      const { data: row } = await admin
        .from("waitlist_entries")
        .select("session_date, is_open, booking:bookings!inner(session_date)")
        .eq("product_id", TRIAL)
        .eq("participant_id", TEST_IDS.GAMER_2)
        .single();
      expect(row).toEqual({ session_date: dateA, is_open: true, booking: { session_date: dateA } });

      // Klaviyo hears the session the place waits for, as an enrolment's.
      const { data: event } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", `waitlisted:${joined.waitlist_entry_id}`)
        .single();
      const facts = z.object({ session_starts_at: z.string() }).parse(event!.facts);
      expect(new Date(facts.session_starts_at)).toEqual((await sessionOf(dateA)).startsAt);

      // A replay of the same date is the same place.
      const again = await join(dateA);
      expect(again.error).toBeNull();
      expect(again.data).toMatchObject({ idempotent: true, waitlist_position: 1 });
    });

    it("refuses a date with room, no date on a trial, and a date on a club", async () => {
      const roomy = await join(dateA);
      expect(roomy.error?.code).toBe(CHECK_VIOLATION);
      expect(roomy.error?.message).toMatch(/^the session of trial .+ has room, so it is booked rather than waited for$/);

      const undated = await join(undefined);
      expect(undated.error?.code).toBe(CHECK_VIOLATION);
      expect(undated.error?.message).toContain("names the session");

      const club = await join(dateA, TEST_IDS.GAMER_2, CLUB);
      expect(club.error?.code).toBe(CHECK_VIOLATION);
      expect(club.error?.message).toContain("names no date");
    });

    it("refuses a date whose session is over, as booking it is", async () => {
      const { error } = await join(past);
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/^the session of trial .+ has already ended$/);
    });

    it("waits in one line of the trial at a time", async () => {
      await enrol(dateA);
      expect((await join(dateA)).error).toBeNull();
      // Refused before dateB is asked whether it has room.
      const other = await join(dateB);
      expect(other.error?.code).toBe(UNIQUE_VIOLATION);
      expect(other.error?.message).toMatch(/is already waiting for the session of product .+ on /);
    });

    it("lets a gamer whose session today is over wait for another date, ending today's seat", async () => {
      // GAMER_2 holds today's date, whose session is over though its day runs
      // on, and tomorrow is full.
      const today = await seatOverToday();
      await enrol(middayTomorrow, TEST_IDS.GAMER, ENDED);
      const before = await dbNow();

      const { data, error } = await join(middayTomorrow, TEST_IDS.GAMER_2, ENDED);
      expect(error).toBeNull();
      expect(joinWaitlistRpcResult.parse(data)).toMatchObject({ status: "waitlisted", waitlist_position: 1 });

      const { data: seat } = await admin
        .from("seats")
        .select("ended_at, end_cause, is_held")
        .eq("id", today)
        .single();
      expect(seat).toMatchObject({ end_cause: "session_over", is_held: false });
      expect(Date.parse(seat!.ended_at!)).toBeGreaterThanOrEqual(before.getTime());
    });

    it("never waits beside a booked date of the same gamer", async () => {
      await enrol(dateA);
      await enrol(dateB, TEST_IDS.GAMER_2);
      // GAMER_2 holds dateB, so joining dateA's line answers with that seat.
      const { data, error } = await join(dateA);
      expect(error).toBeNull();
      expect(data).toMatchObject({ status: "active", waitlist_entry_id: null });
    });
  });

  describe("a dead entry", () => {
    it("reads dead once its session has ended, and is left out of every count", async () => {
      const dead = await entry(past, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const mine = await customer
        .from("waitlist_entries")
        .select("id, is_open")
        .eq("id", dead)
        .single();
      expect(mine.data).toEqual({ id: dead, is_open: false });

      const direct = await admin.rpc("waitlist_entry_is_open", {
        p_product_id: TRIAL,
        p_session_date: past,
      });
      expect(direct.data).toBe(false);

      const counts = await admin.rpc("get_product_seat_counts", { p_product_ids: [TRIAL] });
      expect(counts.data).toEqual([{ product_id: TRIAL, held_count: 0, waitlist_count: 0 }]);

      const positions = await customer.rpc("get_my_waitlist_positions");
      expect(positions.data?.map((p) => p.waitlist_entry_id)).not.toContain(dead);
      const position = await customer.rpc("get_waitlist_position", { p_waitlist_entry_id: dead });
      expect(position.data).toBeNull();
    });

    it("gives way to the gamer's next join, and to their booking", async () => {
      const dead = await entry(past, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      await enrol(dateA);
      const joined = await join(dateA);
      expect(joined.error).toBeNull();
      const left = await admin.from("waitlist_entries").select("id").eq("id", dead);
      expect(left.data).toEqual([]);

      await admin.from("waitlist_entries").delete().in("product_id", ALL_PRODUCTS);
      await entry(past, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const booked = await admin.rpc("create_booking", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER_2,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
        p_session_date: dateB,
      });
      expect(booked.error).toBeNull();
      expect(booked.data).toMatchObject({ kind: "free_active" });
    });

    it("reads dead on a date every group cancelled, and waits again once it is restored", async () => {
      const waiting = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const cancelled = await admin.from("session_cancellations").insert({
        group_id: TRIAL_GROUP,
        session_date: dateA,
        cancelled_by: TEST_IDS.ADMIN,
      });
      expect(cancelled.error).toBeNull();

      // One answer for the family and for an admin about the date.
      const asked = { p_product_id: TRIAL, p_session_date: dateA };
      const parentReads = await customer.rpc("product_session_is_cancelled", asked);
      const adminReads = await adminAuth.rpc("product_session_is_cancelled", asked);
      expect(parentReads.error).toBeNull();
      expect(parentReads.data).toBe(true);
      expect(adminReads.data).toBe(parentReads.data);

      const mine = await customer.from("waitlist_entries").select("is_open").eq("id", waiting).single();
      expect(mine.data).toEqual({ is_open: false });
      const { data: dates } = await adminAuth.rpc("get_session_seat_counts", { p_product_id: TRIAL });
      const row = dates!.find((session) => session.session_date === dateA);
      expect(row).toMatchObject({ cancelled: true, waitlist_count: 0 });
      const positions = await customer.rpc("get_my_waitlist_positions");
      expect(positions.data?.map((p) => p.waitlist_entry_id)).not.toContain(waiting);

      await admin.from("session_cancellations").delete().eq("group_id", TRIAL_GROUP);
      const restored = await customer.from("waitlist_entries").select("is_open").eq("id", waiting).single();
      expect(restored.data).toEqual({ is_open: true });
    });

    it("leaves another family's entry unread, whatever is_open would say", async () => {
      const theirs = await entry(dateA, TEST_IDS.CUSTOMER_2, TEST_IDS.CUSTOMER_2);
      const { data } = await customer.from("waitlist_entries").select("id, is_open").eq("id", theirs);
      expect(data).toEqual([]);
    });
  });

  describe("each date's line", () => {
    it("ranks a place among the entries waiting for its own date", async () => {
      const a1 = await entry(dateA, TEST_IDS.CUSTOMER_2, TEST_IDS.CUSTOMER_2);
      const a2 = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const b1 = await entry(dateB, TEST_IDS.GAMER, TEST_IDS.CUSTOMER);

      const { data } = await customer.rpc("get_my_waitlist_positions");
      const positions = new Map((data ?? []).map((p) => [p.waitlist_entry_id, p.waitlist_position]));
      expect(positions.get(a2)).toBe(2);
      expect(positions.get(b1)).toBe(1);
      expect(positions.has(a1)).toBe(false);

      // The bookable dates count their own line.
      const counts = sessionSeatCounts.parse(
        (await createAnonTestClient().rpc("get_session_seat_counts", { p_product_id: TRIAL })).data,
      );
      const byDate = new Map(counts.map((c) => [c.session.date, c.waitlistCount]));
      expect(byDate.get(dateA)).toBe(2);
      expect(byDate.get(dateB)).toBe(1);
      expect(byDate.get(dateFar)).toBe(0);

      // The groups panel lists each date's line as one run, in line order.
      const panel = productGroupsSnapshot.parse(
        (await adminAuth.rpc("get_product_groups_with_details", { p_product_id: TRIAL })).data,
      );
      expect(panel.waitlist.map((w) => [w.waitlist_entry_id, w.session_date])).toEqual([
        [a1, dateA],
        [a2, dateA],
        [b1, dateB],
      ]);
    });
  });

  describe("a seat offer of a date", () => {
    async function offer(entryId: string) {
      const { data, error } = await admin.rpc("send_seat_offer", { p_waitlist_entry_id: entryId });
      expect(error).toBeNull();
      const sent = sendSeatOfferRpcResult.parse(data);
      if (sent.kind !== "offered") throw new Error("expected an offer");
      return sent;
    }

    it("lapses when the date's session ends, if that comes before five days", async () => {
      const soon = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const sent = await offer(soon);
      expect(new Date(sent.deadline)).toEqual((await sessionOf(dateA)).endsAt);

      const later = await entry(dateFar, TEST_IDS.GAMER, TEST_IDS.CUSTOMER);
      const far = await offer(later);
      expect(new Date(far.deadline).getTime()).toBe(
        new Date(far.sent_at).getTime() + 5 * 86_400_000,
      );
    });

    it("books the date it offered when accepted, past the seat cap", async () => {
      await enrol(dateA);
      const waiting = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const sent = await offer(waiting);
      const { data, error } = await admin.rpc("respond_seat_offer", {
        p_waitlist_entry_id: waiting,
        p_offer_sent_at: sent.sent_at,
        p_accept: true,
      });
      expect(error).toBeNull();
      const answer = respondSeatOfferRpcResult.parse(data);
      expect(answer.kind).toBe("accepted");
      if (answer.kind !== "accepted") return;
      expect(answer.group_id).toBe(TRIAL_GROUP);

      const { data: seat } = await admin
        .from("seats")
        .select("session_date, start_cause, is_held")
        .eq("id", answer.seat_id)
        .single();
      expect(seat).toEqual({ session_date: dateA, start_cause: "seat_offer_accepted", is_held: true });

      const { data: event } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", `enrolled:${answer.seat_id}`)
        .single();
      const facts = z.object({ session_starts_at: z.string() }).parse(event!.facts);
      expect(new Date(facts.session_starts_at)).toEqual((await sessionOf(dateA)).startsAt);
    });

    it("answers stale and keeps the place when every group cancelled the date", async () => {
      const waiting = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const sent = await offer(waiting);
      await admin.from("session_cancellations").insert({
        group_id: TRIAL_GROUP,
        session_date: dateA,
        cancelled_by: TEST_IDS.ADMIN,
      });
      const { data, error } = await admin.rpc("respond_seat_offer", {
        p_waitlist_entry_id: waiting,
        p_offer_sent_at: sent.sent_at,
        p_accept: true,
      });
      expect(error).toBeNull();
      expect(data).toEqual({ kind: "stale" });
      const still = await admin.from("waitlist_entries").select("id").eq("id", waiting);
      expect(still.data).toHaveLength(1);
    });
  });

  describe("an admin promoting a date's entry", () => {
    it("books the date it waited for, past the seat cap", async () => {
      await enrol(dateB);
      const waiting = await entry(dateB, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const { data, error } = await adminAuth.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: waiting,
        p_group_id: TRIAL_GROUP,
      });
      expect(error).toBeNull();
      const seatId = seatResult.parse(data).seat_id;
      const { data: seat } = await admin
        .from("seats")
        .select("session_date, start_cause")
        .eq("id", seatId)
        .single();
      expect(seat).toEqual({ session_date: dateB, start_cause: "promoted_from_waitlist" });
    });

    it("refuses an entry whose session has ended", async () => {
      const dead = await entry(past, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const { error } = await adminAuth.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: dead,
        p_group_id: TRIAL_GROUP,
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/has already ended$/);
    });

    it("books another date the admin names, past its cap, in one step", async () => {
      await enrol(dateB);
      const waiting = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const { data, error } = await adminAuth.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: waiting,
        p_session_date: dateB,
      });
      expect(error).toBeNull();
      const promoted = promoteFromWaitlistRpcResult.parse(data);
      if (promoted.kind !== "promoted") throw new Error("expected a promotion");
      expect(promoted).toMatchObject({ session_date: dateB, group_id: TRIAL_GROUP });

      expect((await admin.from("waitlist_entries").select("id").eq("id", waiting)).data).toEqual([]);
      const { data: seat } = await admin
        .from("seats")
        .select("session_date, start_cause")
        .eq("id", promoted.seat_id)
        .single();
      expect(seat).toEqual({ session_date: dateB, start_cause: "promoted_from_waitlist" });

      // Klaviyo hears what a promotion sends: the seat's enrolled event,
      // carrying the session it was booked onto.
      const { data: enrolled } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", `enrolled:${promoted.seat_id}`)
        .single();
      const facts = z.object({ session_starts_at: z.string() }).parse(enrolled?.facts);
      expect(new Date(facts.session_starts_at)).toEqual((await sessionOf(dateB)).startsAt);
    });

    it("refuses another date that is cancelled or over, keeping the place", async () => {
      const waiting = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const cancelled = await admin.from("session_cancellations").insert({
        group_id: TRIAL_GROUP,
        session_date: dateB,
        cancelled_by: TEST_IDS.ADMIN,
      });
      expect(cancelled.error).toBeNull();

      const onCancelled = await adminAuth.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: waiting,
        p_session_date: dateB,
      });
      expect(onCancelled.error?.code).toBe(CHECK_VIOLATION);
      expect(onCancelled.error?.message).toMatch(/is cancelled$/);

      const onPast = await adminAuth.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: waiting,
        p_session_date: past,
      });
      expect(onPast.error?.code).toBe(CHECK_VIOLATION);
      expect(onPast.error?.message).toMatch(/has already ended$/);

      expect(
        (await admin.from("waitlist_entries").select("session_date").eq("id", waiting)).data,
      ).toEqual([{ session_date: dateA }]);
    });

    it("refuses a date for a place that waits for none", async () => {
      const { data: clubEntry, error: insertError } = await admin
        .from("waitlist_entries")
        .insert({
          product_id: CLUB,
          participant_id: TEST_IDS.GAMER_2,
          customer_id: TEST_IDS.CUSTOMER,
          waitlisted_at: (await dbNow()).toISOString(),
        })
        .select("id")
        .single();
      expect(insertError).toBeNull();
      const { error } = await adminAuth.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: clubEntry!.id,
        p_session_date: dateA,
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/waits for no date/);
    });
  });

  describe("an admin adding a gamer to a date's line", () => {
    function add(date: string, participantId: string = TEST_IDS.GAMER_2, productId = TRIAL) {
      return adminAuth.rpc("admin_add_to_waitlist", {
        p_product_id: productId,
        p_participant_id: participantId,
        p_session_date: date,
      });
    }

    it("files the place at the back of the line on the admin's booking, as Klaviyo hears a join", async () => {
      await enrol(dateA);
      const { data, error } = await add(dateA);
      expect(error).toBeNull();
      const added = adminAddToWaitlistRpcResult.parse(data);
      expect(added).toMatchObject({ customer_id: TEST_IDS.CUSTOMER, waitlist_position: 1 });

      const { data: place } = await admin
        .from("waitlist_entries")
        .select("session_date, booking_id, waitlisted_at")
        .eq("id", added.waitlist_entry_id)
        .single();
      expect(place?.session_date).toBe(dateA);
      const { data: booking } = await admin
        .from("bookings")
        .select("status, settled_at, session_date, utm_source, school_of_gaming_marketing_opt_in")
        .eq("id", place!.booking_id!)
        .single();
      expect(booking).toMatchObject({
        status: "settled",
        session_date: dateA,
        utm_source: null,
        school_of_gaming_marketing_opt_in: null,
      });
      expect(new Date(booking!.settled_at!)).toEqual(new Date(place!.waitlisted_at));

      const { data: waitlisted } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", `waitlisted:${added.waitlist_entry_id}`)
        .single();
      const facts = z
        .object({ session_starts_at: z.string(), marketing_opt_in: z.null() })
        .parse(waitlisted?.facts);
      expect(new Date(facts.session_starts_at)).toEqual((await sessionOf(dateA)).startsAt);
    });

    it("overrides a family's limits: a date with room, and one beyond the booking horizon", async () => {
      const withRoom = await add(dateB);
      expect(withRoom.error).toBeNull();

      await admin.from("waitlist_entries").delete().eq("product_id", TRIAL);
      const beyond = addDays(dateA, 40);
      const far = await add(beyond);
      expect(far.error).toBeNull();
      expect(adminAddToWaitlistRpcResult.parse(far.data)).toMatchObject({ waitlist_position: 1 });
    });

    it("refuses a date a family could not wait for", async () => {
      const onPast = await add(past);
      expect(onPast.error?.code).toBe(CHECK_VIOLATION);
      expect(onPast.error?.message).toMatch(/has already ended$/);

      const cancelled = await admin.from("session_cancellations").insert({
        group_id: TRIAL_GROUP,
        session_date: dateB,
        cancelled_by: TEST_IDS.ADMIN,
      });
      expect(cancelled.error).toBeNull();
      const onCancelled = await add(dateB);
      expect(onCancelled.error?.code).toBe(CHECK_VIOLATION);
      expect(onCancelled.error?.message).toMatch(/is cancelled$/);
    });

    it("refuses a product whose waitlist is off, and one that sells no seat by date", async () => {
      const off = await admin.from("products").update({ waitlist_enabled: false }).eq("id", TRIAL);
      expect(off.error).toBeNull();
      try {
        const { error } = await add(dateA);
        expect(error?.code).toBe(CHECK_VIOLATION);
        expect(error?.message).toBe("waitlist is not enabled for this product");
      } finally {
        await admin.from("products").update({ waitlist_enabled: true }).eq("id", TRIAL);
      }

      const club = await add(dateA, TEST_IDS.GAMER_2, CLUB);
      expect(club.error?.code).toBe(CHECK_VIOLATION);
      expect(club.error?.message).toMatch(/does not sell seats by session/);
    });

    it("refuses a gamer who already waits or already holds a date", async () => {
      await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const waiting = await add(dateB);
      expect(waiting.error?.code).toBe(UNIQUE_VIOLATION);
      expect(waiting.error?.message).toMatch(/is already waiting/);

      await enrol(dateA);
      const booked = await add(dateB, TEST_IDS.GAMER);
      expect(booked.error?.code).toBe(UNIQUE_VIOLATION);
      expect(booked.error?.message).toMatch(/already holds a session/);
    });

    it("refuses a gamer whose last session ran with them on its register and is not marked yet", async () => {
      // GAMER_2's seat on `past`, placed in the trial's group for its whole
      // day, written straight into the tables: no writer dates a seat whose
      // session is over. Nobody has marked them at it.
      const { data: day } = await admin.rpc("dated_seat_period", {
        p_product_id: TRIAL,
        p_session_date: past,
      });
      const period = z.object({ starts_at: z.string(), ends_at: z.string() }).parse(day);
      const { data: enrollment } = await admin
        .from("enrollments")
        .upsert(
          { product_id: TRIAL, participant_id: TEST_IDS.GAMER_2 },
          { onConflict: "participant_id,product_id" },
        )
        .select("id")
        .single();
      const { data: seat, error: seatError } = await admin
        .from("seats")
        .insert({
          enrollment_id: enrollment!.id,
          product_id: TRIAL,
          participant_id: TEST_IDS.GAMER_2,
          customer_id: TEST_IDS.CUSTOMER,
          session_date: past,
          started_at: period.starts_at,
          ended_at: period.ends_at,
          end_cause: "session_over",
          start_cause: "booked",
        })
        .select("id")
        .single();
      expect(seatError).toBeNull();
      const placed = await admin.from("seat_placements").insert({
        seat_id: seat!.id,
        group_id: TRIAL_GROUP,
        product_id: TRIAL,
        started_at: period.starts_at,
        start_cause: "with_seat",
        ended_at: period.ends_at,
        end_cause: "seat_ended",
      });
      expect(placed.error).toBeNull();

      const { error } = await add(dateA);
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/has an earlier session of trial .+ with no attendance mark yet$/);
      const { data: places } = await admin
        .from("waitlist_entries")
        .select("id")
        .eq("product_id", TRIAL)
        .eq("participant_id", TEST_IDS.GAMER_2);
      expect(places).toEqual([]);
    });

    it("is the admin's alone", async () => {
      const { error } = await customer.rpc("admin_add_to_waitlist", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER_2,
        p_session_date: dateA,
      });
      expect(error?.code).toBe(FORBIDDEN);
    });
  });

  describe("an admin moving a booked date", () => {
    async function outbox(unique: string) {
      const { data } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", unique)
        .maybeSingle();
      return data;
    }

    it("deletes a booking not yet started and books the new date in the same enrollment, past the cap", async () => {
      const from = await enrol(dateA);
      await enrol(dateB, TEST_IDS.GAMER_2);
      const { data: before } = await admin
        .from("seats")
        .select("enrollment_id, booking_id")
        .eq("id", from)
        .single();

      const { data, error } = await adminAuth.rpc("admin_move_dated_seat", {
        p_seat_id: from,
        p_session_date: dateB,
      });
      expect(error).toBeNull();
      const moved = moveDatedSeatRpcResult.parse(data);
      if (moved.kind !== "moved") throw new Error("expected a move");
      expect(moved).toMatchObject({
        from_session_date: dateA,
        from_deleted: true,
        session_date: dateB,
        enrollment_id: before!.enrollment_id,
        group_id: TRIAL_GROUP,
      });

      expect((await admin.from("seats").select("id").eq("id", from)).data).toEqual([]);
      const { data: seat } = await admin
        .from("seats")
        .select("session_date, start_cause, booking_id")
        .eq("id", moved.seat_id)
        .single();
      expect(seat).toEqual({ session_date: dateB, start_cause: "moved", booking_id: before!.booking_id });
      const { data: booking } = await admin
        .from("bookings")
        .select("cancelled_at, session_date")
        .eq("id", before!.booking_id!)
        .single();
      expect(booking).toEqual({ cancelled_at: null, session_date: dateA });

      // Klaviyo: cancelled as moved, then enrolled with the new session's start.
      const cancelled = await outbox(`cancelled:${from}`);
      expect(cancelled?.facts).toMatchObject({ reason: "moved" });
      const enrolled = await outbox(`enrolled:${moved.seat_id}`);
      const facts = z
        .object({ session_starts_at: z.string(), marketing_opt_in: z.null() })
        .parse(enrolled?.facts);
      expect(new Date(facts.session_starts_at)).toEqual((await sessionOf(dateB)).startsAt);
    });

    it("ends a booking whose session is under way, filing it as moved", async () => {
      const from = await enrol(middayToday, TEST_IDS.GAMER, UNDERWAY);
      const { data, error } = await adminAuth.rpc("admin_move_dated_seat", {
        p_seat_id: from,
        p_session_date: middayTomorrow,
      });
      expect(error).toBeNull();
      const moved = moveDatedSeatRpcResult.parse(data);
      if (moved.kind !== "moved") throw new Error("expected a move");
      expect(moved.from_deleted).toBe(false);

      const { data: old } = await admin
        .from("seats")
        .select("end_cause, is_held")
        .eq("id", from)
        .single();
      expect(old).toEqual({ end_cause: "moved", is_held: false });
      const cancelled = await outbox(`cancelled:${from}`);
      expect(cancelled?.facts).toMatchObject({ reason: "moved" });
      expect(await outbox(`enrolled:${moved.seat_id}`)).not.toBeNull();
    });

    it("refuses a date off the plan or over, and rolls the old date back with it", async () => {
      const from = await enrol(dateA);
      const over = await adminAuth.rpc("admin_move_dated_seat", {
        p_seat_id: from,
        p_session_date: past,
      });
      expect(over.error?.code).toBe(CHECK_VIOLATION);
      const { data: seat } = await admin.from("seats").select("session_date").eq("id", from).single();
      expect(seat).toEqual({ session_date: dateA });

      const same = await adminAuth.rpc("admin_move_dated_seat", {
        p_seat_id: from,
        p_session_date: dateA,
      });
      expect(same.data).toMatchObject({ kind: "noop" });
    });

    it("is the admin's alone", async () => {
      const from = await enrol(dateA);
      const { error } = await customer.rpc("admin_move_dated_seat", {
        p_seat_id: from,
        p_session_date: dateB,
      });
      expect(error?.code).toBe(FORBIDDEN);
    });
  });

  describe("an admin sending a booked date to a date's line", () => {
    async function outbox(unique: string) {
      const { data } = await admin
        .from("klaviyo_event_outbox")
        .select("facts")
        .eq("unique_id", unique)
        .maybeSingle();
      return data;
    }

    function demote(seatId: string, date: string | undefined) {
      return adminAuth.rpc("demote_to_waitlist", {
        p_seat_id: seatId,
        ...(date === undefined ? {} : { p_session_date: date }),
      });
    }

    it("deletes a booking not yet started and files it at the back of that date's line, its booking kept", async () => {
      // GAMER_2 already waits for dateB; GAMER, booked on dateA by the family
      // with a yes to School of Gaming's emails, is sent to dateB's line.
      const booked = await admin.rpc("create_booking", {
        p_product_id: TRIAL,
        p_participant_id: TEST_IDS.GAMER,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
        p_session_date: dateA,
        p_school_of_gaming_marketing_opt_in: true,
      });
      expect(booked.error).toBeNull();
      const from = seatResult.parse(booked.data).seat_id;
      const { data: before } = await admin
        .from("seats")
        .select("booking_id")
        .eq("id", from)
        .single();
      const ahead = await entry(dateB, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);

      const { data, error } = await demote(from, dateB);
      expect(error).toBeNull();
      const demoted = demoteToWaitlistRpcResult.parse(data);
      if (demoted.kind !== "demoted") throw new Error("expected a demotion");

      // The seat went with its placement: nobody was taught in it.
      expect((await admin.from("seats").select("id").eq("id", from)).data).toEqual([]);
      expect(
        (await admin.from("seat_placements").select("id").eq("seat_id", from)).data,
      ).toEqual([]);
      // The family's request goes on in the place in line, uncancelled.
      const { data: booking } = await admin
        .from("bookings")
        .select("cancelled_at")
        .eq("id", before!.booking_id!)
        .single();
      expect(booking).toEqual({ cancelled_at: null });
      const { data: place } = await admin
        .from("waitlist_entries")
        .select("session_date, booking_id")
        .eq("id", demoted.waitlist_entry_id)
        .single();
      expect(place).toEqual({ session_date: dateB, booking_id: before!.booking_id });

      // At the back of dateB's line, behind GAMER_2.
      const { data: line } = await admin
        .from("waitlist_entries")
        .select("id")
        .eq("product_id", TRIAL)
        .eq("session_date", dateB)
        .order("waitlisted_at")
        .order("id");
      expect(line?.map((row) => row.id)).toEqual([ahead, demoted.waitlist_entry_id]);

      // Klaviyo: cancelled as a demotion, not as a parent's cancellation, then
      // waitlisted for dateB's session with no marketing answer sent again.
      const cancelled = await outbox(`cancelled:${from}`);
      expect(cancelled?.facts).toMatchObject({ reason: "demoted_to_waitlist" });
      const waitlisted = await outbox(`waitlisted:${demoted.waitlist_entry_id}`);
      const facts = z
        .object({ session_starts_at: z.string(), marketing_opt_in: z.null() })
        .parse(waitlisted?.facts);
      expect(new Date(facts.session_starts_at)).toEqual((await sessionOf(dateB)).startsAt);
    });

    it("ends a booking whose session is under way, filing it as a demotion", async () => {
      const from = await enrol(middayToday, TEST_IDS.GAMER, UNDERWAY);
      const { data, error } = await demote(from, middayTomorrow);
      expect(error).toBeNull();
      const demoted = demoteToWaitlistRpcResult.parse(data);
      if (demoted.kind !== "demoted") throw new Error("expected a demotion");

      const { data: seat } = await admin
        .from("seats")
        .select("end_cause, ended_by, is_held")
        .eq("id", from)
        .single();
      expect(seat).toEqual({
        end_cause: "demoted_to_waitlist",
        ended_by: TEST_IDS.ADMIN,
        is_held: false,
      });
      const cancelled = await outbox(`cancelled:${from}`);
      expect(cancelled?.facts).toMatchObject({ reason: "demoted_to_waitlist" });
      expect(await outbox(`waitlisted:${demoted.waitlist_entry_id}`)).not.toBeNull();
    });

    it("refuses a date a family could not wait for, and a missing one, keeping the booking", async () => {
      const from = await enrol(dateA);
      const over = await demote(from, past);
      expect(over.error?.code).toBe(CHECK_VIOLATION);
      expect(over.error?.message).toMatch(/has already ended$/);

      const cancelled = await adminAuth.rpc("cancel_session", {
        p_group_id: TRIAL_GROUP,
        p_session_date: dateB,
      });
      expect(cancelled.error).toBeNull();
      const onCancelled = await demote(from, dateB);
      expect(onCancelled.error?.code).toBe(CHECK_VIOLATION);
      expect(onCancelled.error?.message).toMatch(/is cancelled$/);

      expect((await demote(from, undefined)).error?.code).toBe(CHECK_VIOLATION);

      const { data: seat } = await admin
        .from("seats")
        .select("session_date, is_held")
        .eq("id", from)
        .single();
      expect(seat).toEqual({ session_date: dateA, is_held: true });
    });

    it("refuses a booking whose session has already run", async () => {
      const over = await seatOverToday();
      const { error } = await demote(over, middayTomorrow);
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/so it stays as it ran$/);
    });

    it("refuses a date on a product whose line names none", async () => {
      const enrolled = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CLUB,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(enrolled.error).toBeNull();
      const seatId = seatResult.parse(enrolled.data).seat_id;
      const { error } = await demote(seatId, dateA);
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/names no date$/);
    });
  });

  describe("an admin moving a place to another date's line", () => {
    it("files it at the back of the other line, carrying its booking", async () => {
      const ahead = await entry(dateB, TEST_IDS.GAMER, TEST_IDS.CUSTOMER);
      const moving = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);

      const { data, error } = await adminAuth.rpc("admin_move_waitlist_entry", {
        p_waitlist_entry_id: moving,
        p_session_date: dateB,
      });
      expect(error).toBeNull();
      const moved = moveWaitlistEntryRpcResult.parse(data);
      if (moved.kind !== "moved") throw new Error("expected a move");
      expect(moved).toMatchObject({ from_session_date: dateA, session_date: dateB });

      expect(
        (await admin.from("waitlist_entries").select("id").eq("id", moving)).data,
      ).toEqual([]);
      const { data: line } = await admin
        .from("waitlist_entries")
        .select("id")
        .eq("product_id", TRIAL)
        .eq("session_date", dateB)
        .order("waitlisted_at")
        .order("id");
      expect(line?.map((row) => row.id)).toEqual([ahead, moved.waitlist_entry_id]);

      const again = await adminAuth.rpc("admin_move_waitlist_entry", {
        p_waitlist_entry_id: moved.waitlist_entry_id,
        p_session_date: dateB,
      });
      expect(moveWaitlistEntryRpcResult.parse(again.data)).toMatchObject({ kind: "noop" });
    });

    it("refuses a date a family could not wait for, keeping the place", async () => {
      const waiting = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const { error } = await adminAuth.rpc("admin_move_waitlist_entry", {
        p_waitlist_entry_id: waiting,
        p_session_date: past,
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(
        (await admin.from("waitlist_entries").select("session_date").eq("id", waiting)).data,
      ).toEqual([{ session_date: dateA }]);
    });

    it("is the admin's alone", async () => {
      const waiting = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const { error } = await customer.rpc("admin_move_waitlist_entry", {
        p_waitlist_entry_id: waiting,
        p_session_date: dateB,
      });
      expect(error?.code).toBe(FORBIDDEN);
    });
  });

  describe("the sessions board", () => {
    it("reads each upcoming date with who is booked and who waits, in line order", async () => {
      const booked = await enrol(dateA);
      const waiting = await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER);
      const { data, error } = await adminAuth.rpc("get_product_sessions_board", {
        p_product_id: TRIAL,
      });
      expect(error).toBeNull();
      const board = productSessionsBoard.parse(data);
      const a = board.sessions.find((s) => s.session_date === dateA);
      expect(a).toMatchObject({
        seat_count: 1,
        held_count: 1,
        waitlist_count: 1,
        live_offer_count: 0,
        cancelled: false,
      });
      expect(a!.register.map((r) => [r.seat_id, r.participant_id, r.group_id])).toEqual([
        [booked, TEST_IDS.GAMER, TRIAL_GROUP],
      ]);
      expect(a!.register[0].parent_email).not.toBeNull();
      expect(a!.waitlist.map((w) => [w.waitlist_entry_id, w.waitlist_position])).toEqual([
        [waiting, 1],
      ]);
      expect(board.sessions.find((s) => s.session_date === dateB)).toMatchObject({
        held_count: 0,
        register: [],
        waitlist: [],
      });
      expect(board.sessions.some((s) => s.session_date === past)).toBe(false);
    });

    it("is refused to a family and to anon", async () => {
      const family = await customer.rpc("get_product_sessions_board", { p_product_id: TRIAL });
      expect(family.error?.code).toBe(FORBIDDEN);
      const anon = await createAnonTestClient().rpc("get_product_sessions_board", {
        p_product_id: TRIAL,
      });
      expect(anon.error).not.toBeNull();
    });
  });

  describe("the dashboard", () => {
    it("flags a date whose line waits beside a free seat, and not the product", async () => {
      await entry(dateA, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER, ROOMY);
      const { data, error } = await adminAuth.rpc("get_admin_dashboard");
      expect(error).toBeNull();
      const dashboard = adminDashboardSnapshot.parse(data);
      const roomy = dashboard.attention_products.find((p) => p.id === ROOMY);
      expect(roomy?.waitlist).toBeNull();
      expect(roomy?.dated_waitlist).toEqual([
        expect.objectContaining({
          session_date: dateA,
          waitlist_count: 1,
          open_seats: 2,
          live_offer_count: 0,
        }),
      ]);
    });
  });
});
