import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  dbNow,
  dbTime,
  utcDayOffset,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  everyWeekday,
  type TestSlot,
} from "./product-helpers";

/**
 * When a product stops taking bookings: `booking_closes_at`, and the two doors
 * a family signs up through that ask it, `create_booking` and `join_waitlist`.
 * A camp or an event closes when its last session ends; a club when its end
 * date is over in its own zone, and never when it has none. A Checkout begun
 * before the close and paid after it still settles.
 */

const EVENT_UNDER_WAY = "00000000-0000-0000-0000-000000000970";
const EVENT_OVER = "00000000-0000-0000-0000-000000000971";
const CAMP_UNDER_WAY = "00000000-0000-0000-0000-000000000972";
const CAMP_OVER = "00000000-0000-0000-0000-000000000973";
const CLUB_LAST_DAY = "00000000-0000-0000-0000-000000000974";
const CLUB_ENDED = "00000000-0000-0000-0000-000000000975";
const CLUB_OPEN_ENDED = "00000000-0000-0000-0000-000000000976";
const QUEUE_OPEN = "00000000-0000-0000-0000-000000000977";
const QUEUE_CLOSED = "00000000-0000-0000-0000-000000000978";
const LATE_CHECKOUT = "00000000-0000-0000-0000-000000000979";
const EVENT_UNPLANNED = "00000000-0000-0000-0000-00000000097a";
const ALL_PRODUCTS = [
  EVENT_UNDER_WAY,
  EVENT_OVER,
  CAMP_UNDER_WAY,
  CAMP_OVER,
  CLUB_LAST_DAY,
  CLUB_ENDED,
  CLUB_OPEN_ENDED,
  QUEUE_OPEN,
  QUEUE_CLOSED,
  LATE_CHECKOUT,
  EVENT_UNPLANNED,
];

/** The database's clock when the file loads, which places every fixture. */
const DB_NOW = await dbNow();

/**
 * **A zone in which it is currently about midday, picked from the clock rather
 * than fixed.** Every case here sits between a session's end and the local
 * midnight after it, or inside a session, so "now" has to be hours away from
 * both whatever hour the suite runs at. A fixed zone would put a boundary under
 * an assertion for some hours of every day. Local time is 12:00 to 12:59 when
 * the file loads, so a 10:00–14:00 session is under way and an 08:00–09:00
 * one is over, with hours to spare either side.
 *
 * `Etc/GMT` names invert their sign (`Etc/GMT-14` is UTC+14), which is why the
 * two branches read backwards.
 */
const MIDDAY_OFFSET_HOURS = 12 - DB_NOW.getUTCHours();
const MIDDAY_ZONE =
  MIDDAY_OFFSET_HOURS === 0
    ? "UTC"
    : MIDDAY_OFFSET_HOURS > 0
      ? `Etc/GMT-${MIDDAY_OFFSET_HOURS}`
      : `Etc/GMT+${-MIDDAY_OFFSET_HOURS}`;

/** A calendar date `offset` days from today as MIDDAY_ZONE is living it. */
function localDate(offset: number): string {
  return utcDayOffset(new Date(DB_NOW.getTime() + MIDDAY_OFFSET_HOURS * 3_600_000), offset);
}

/** The instant a MIDDAY_ZONE wall clock reads `time` on `date`, as ISO. */
function localInstant(date: string, time: string): string {
  return new Date(
    Date.parse(`${date}T${time}:00.000Z`) - MIDDAY_OFFSET_HOURS * 3_600_000,
  ).toISOString();
}

/** `schedule_slots.weekday` (0 = Monday) of a bare date. */
function weekdayOf(date: string): number {
  return (new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

const TODAY = localDate(0);

/** Today's session, under way while the file runs. */
const UNDER_WAY: TestSlot = { weekday: weekdayOf(TODAY), startTime: "10:00", durationMinutes: 240 };
/** Today's session, over before the file runs. */
const OVER: TestSlot = { weekday: weekdayOf(TODAY), startTime: "08:00", durationMinutes: 60 };

describe("booking closes", () => {
  let admin: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    await deleteTestProducts(admin, ALL_PRODUCTS);

    const event = { productType: "event" as const, timezone: MIDDAY_ZONE, startDate: TODAY, endDate: TODAY };
    // A camp whose last day is today, with a session every day of it.
    const camp = {
      productType: "camp" as const,
      timezone: MIDDAY_ZONE,
      startDate: localDate(-2),
      endDate: TODAY,
    };
    const club = { productType: "consumer_club" as const, timezone: MIDDAY_ZONE, startDate: localDate(-30) };

    await createTestProduct({ id: EVENT_UNDER_WAY, ...event, slots: [UNDER_WAY] });
    await createTestProduct({ id: EVENT_OVER, ...event, slots: [OVER] });
    await createTestProduct({ id: CAMP_UNDER_WAY, ...camp, slots: everyWeekday("10:00", 240) });
    await createTestProduct({ id: CAMP_OVER, ...camp, slots: everyWeekday("08:00", 60) });
    await createTestProduct({ id: CLUB_LAST_DAY, ...club, endDate: TODAY, slots: [OVER] });
    await createTestProduct({ id: CLUB_ENDED, ...club, endDate: localDate(-1), slots: [OVER] });
    await createTestProduct({ id: CLUB_OPEN_ENDED, ...club, endDate: null, slots: [OVER] });
    await createTestProduct({ id: QUEUE_OPEN, ...event, slots: [UNDER_WAY] });
    await createTestProduct({ id: QUEUE_CLOSED, ...event, slots: [OVER] });
    await createTestProduct({ id: LATE_CHECKOUT, ...event, slots: [UNDER_WAY] });
    // Its one slot is on tomorrow's weekday, so its date plans no session.
    await createTestProduct({
      id: EVENT_UNPLANNED,
      ...event,
      slots: [{ ...OVER, weekday: weekdayOf(localDate(1)) }],
    });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  function book(productId: string) {
    return admin.rpc("create_booking", {
      p_product_id: productId,
      p_participant_id: TEST_IDS.GAMER,
      p_customer_id: TEST_IDS.CUSTOMER,
      p_purchase_shape: "single_payment",
      p_currency: "eur",
    });
  }

  /** The product's booking_closes_at as ISO, or null when it never closes. */
  async function closesAt(productId: string): Promise<string | null> {
    const { data, error } = await admin
      .from("products")
      .select("booking_closes_at")
      .eq("id", productId)
      .single();
    if (error) throw new Error(`booking_closes_at read failed: ${error.message}`);
    // PostgREST writes an offset rather than Z, so it is compared as an instant.
    return data.booking_closes_at === null
      ? null
      : new Date(data.booking_closes_at).toISOString();
  }

  async function expectBookable(productId: string) {
    const { data, error } = await book(productId);
    expect(error).toBeNull();
    expect(data).toMatchObject({ kind: "pending" });
  }

  async function expectClosed(productId: string) {
    const { error } = await book(productId);
    expect(error?.code).toBe("23514");
    expect(error?.message).toBe("product is not accepting signups: booking has closed");
  }

  describe("an event", () => {
    it("takes a booking while its session is under way", async () => {
      expect(await closesAt(EVENT_UNDER_WAY)).toBe(localInstant(TODAY, "14:00"));
      await expectBookable(EVENT_UNDER_WAY);
    });

    it("refuses one once its session has ended, though its day is still running", async () => {
      expect(await closesAt(EVENT_OVER)).toBe(localInstant(TODAY, "09:00"));
      // The lifecycle still says running, which is what the old gate accepted.
      const status = await admin.rpc("effective_status", { p_product_id: EVENT_OVER });
      expect(status.error).toBeNull();
      expect(status.data).toBe("running");
      await expectClosed(EVENT_OVER);
    });
  });

  it("closes an event with no planned session as a club, at the end of its date", async () => {
    expect(await closesAt(EVENT_UNPLANNED)).toBe(localInstant(localDate(1), "00:00"));
    await expectBookable(EVENT_UNPLANNED);
  });

  describe("a camp", () => {
    it("takes a booking while its last session is under way", async () => {
      expect(await closesAt(CAMP_UNDER_WAY)).toBe(localInstant(TODAY, "14:00"));
      await expectBookable(CAMP_UNDER_WAY);
    });

    it("refuses one once its last session has ended", async () => {
      expect(await closesAt(CAMP_OVER)).toBe(localInstant(TODAY, "09:00"));
      await expectClosed(CAMP_OVER);
    });
  });

  describe("a club", () => {
    it("takes a booking through the whole of its last day, its session there over", async () => {
      expect(await closesAt(CLUB_LAST_DAY)).toBe(localInstant(localDate(1), "00:00"));
      await expectBookable(CLUB_LAST_DAY);
    });

    it("refuses one once its end date is over", async () => {
      expect(await closesAt(CLUB_ENDED)).toBe(localInstant(TODAY, "00:00"));
      await expectClosed(CLUB_ENDED);
    });

    it("never closes with no end date", async () => {
      expect(await closesAt(CLUB_OPEN_ENDED)).toBeNull();
      await expectBookable(CLUB_OPEN_ENDED);
    });
  });

  describe("a waitlist join", () => {
    function join(productId: string) {
      return customer.rpc("join_product_waitlist", {
        p_product_id: productId,
        p_participant_id: TEST_IDS.GAMER,
      });
    }

    it("is taken before the close", async () => {
      const { data, error } = await join(QUEUE_OPEN);
      expect(error).toBeNull();
      expect(data).toMatchObject({ status: "waitlisted", idempotent: false });
    });

    it("is refused after it", async () => {
      const { error } = await join(QUEUE_CLOSED);
      expect(error?.code).toBe("23514");
      expect(error?.message).toBe("product is not accepting signups: booking has closed");
      const { count } = await admin
        .from("waitlist_entries")
        .select("id", { count: "exact", head: true })
        .eq("product_id", QUEUE_CLOSED);
      expect(count).toBe(0);
    });
  });

  it("settles a Checkout begun before the close and paid after it", async () => {
    const { data, error } = await book(LATE_CHECKOUT);
    expect(error).toBeNull();
    const bookingId = z.object({ booking_id: z.string() }).parse(data).booking_id;
    const updated = await admin
      .from("bookings")
      .update({
        stripe_checkout_session_id: "cs_booking_close_late",
        checkout_closes_at: (await dbTime(1_800_000)).toISOString(),
      })
      .eq("id", bookingId);
    expect(updated.error).toBeNull();

    // The session moves to earlier today, so the event closed while the
    // parent was paying.
    const moved = await admin
      .from("schedule_slots")
      .update({ start_time: OVER.startTime, duration_minutes: OVER.durationMinutes })
      .eq("product_id", LATE_CHECKOUT);
    expect(moved.error).toBeNull();
    const closed = z.string().parse(await closesAt(LATE_CHECKOUT));
    expect(Date.parse(closed)).toBeLessThan((await dbNow()).getTime());

    const confirmed = await admin.rpc("confirm_booking", {
      p_booking_id: bookingId,
      p_checkout_session_id: "cs_booking_close_late",
    });
    expect(confirmed.error).toBeNull();
    expect(confirmed.data).toMatchObject({ kind: "settled", idempotent: false });
  });

  // The scope test for booking_closes_at's self-scoping classification: it
  // reads only what every caller reads alike, so anon and the service role are
  // answered identically.
  it("answers anon exactly as it answers the service role", async () => {
    const anon = createAnonTestClient();
    const products = [CAMP_UNDER_WAY, CLUB_LAST_DAY, CLUB_OPEN_ENDED];
    const read = (client: SupabaseClient<Database>) =>
      client.from("products").select("id, booking_closes_at").in("id", products).order("id");

    const asAnon = await read(anon);
    const asServiceRole = await read(admin);
    expect(asAnon.error).toBeNull();
    expect(asServiceRole.error).toBeNull();
    expect(asAnon.data).toHaveLength(products.length);
    expect(asAnon.data).toEqual(asServiceRole.data);
  });
});
