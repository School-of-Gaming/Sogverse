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
  middayZone,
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
 * Every type closes when its last planned session ends, holidays left out; a
 * term that plans none, when its end date is over in its own zone; an
 * open-ended club never. A Checkout begun before the close and paid after it
 * still settles.
 */

const EVENT_UNDER_WAY = "00000000-0000-0000-0000-000000000970";
const EVENT_OVER = "00000000-0000-0000-0000-000000000971";
const CAMP_UNDER_WAY = "00000000-0000-0000-0000-000000000972";
const CAMP_OVER = "00000000-0000-0000-0000-000000000973";
const CLUB_LAST_SESSION_OVER = "00000000-0000-0000-0000-000000000974";
const CLUB_ENDED = "00000000-0000-0000-0000-000000000975";
const CLUB_OPEN_ENDED = "00000000-0000-0000-0000-000000000976";
const QUEUE_OPEN = "00000000-0000-0000-0000-000000000977";
const QUEUE_CLOSED = "00000000-0000-0000-0000-000000000978";
const LATE_CHECKOUT = "00000000-0000-0000-0000-000000000979";
const EVENT_UNPLANNED = "00000000-0000-0000-0000-00000000097a";
const CLUB_LAST_SESSION_UNDER_WAY = "00000000-0000-0000-0000-00000000097b";
const CLUB_ALL_HOLIDAY = "00000000-0000-0000-0000-00000000097c";
const CLUB_HOLIDAY_AT_END = "00000000-0000-0000-0000-00000000097d";
const ALL_PRODUCTS = [
  EVENT_UNDER_WAY,
  EVENT_OVER,
  CAMP_UNDER_WAY,
  CAMP_OVER,
  CLUB_LAST_SESSION_OVER,
  CLUB_ENDED,
  CLUB_OPEN_ENDED,
  QUEUE_OPEN,
  QUEUE_CLOSED,
  LATE_CHECKOUT,
  EVENT_UNPLANNED,
  CLUB_LAST_SESSION_UNDER_WAY,
  CLUB_ALL_HOLIDAY,
  CLUB_HOLIDAY_AT_END,
];

/** Names the file's holiday calendar, so a run can find and remove its own. */
const CALENDAR_PREFIX = "Booking-close test";

/**
 * Every fixture runs in a zone where it is about midday when the file loads.
 * Every case here sits between a session's end and the local midnight after
 * it, or inside a session, so "now" has to be hours away from both: a
 * 10:00–14:00 session is under way and an 08:00–09:00 one is over, with hours
 * to spare either side.
 */
const MIDDAY = middayZone(await dbNow());

/** `schedule_slots.weekday` (0 = Monday) of a bare date. */
function weekdayOf(date: string): number {
  return (new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

const TODAY = MIDDAY.date(0);

/** Today's session, under way while the file runs. */
const UNDER_WAY: TestSlot = { weekday: weekdayOf(TODAY), startTime: "10:00", durationMinutes: 240 };
/** Today's session, over before the file runs. */
const OVER: TestSlot = { weekday: weekdayOf(TODAY), startTime: "08:00", durationMinutes: 60 };

describe("booking closes", () => {
  let admin: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;

  // A calendar a product follows cannot be deleted, so the products go first.
  async function removeFixtures() {
    await deleteTestProducts(admin, ALL_PRODUCTS);
    await admin.from("holiday_calendars").delete().like("name", `${CALENDAR_PREFIX}%`);
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    const adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    await removeFixtures();

    const event = { productType: "event" as const, timezone: MIDDAY.zone, startDate: TODAY, endDate: TODAY };
    // A camp whose last day is today, with a session every day of it.
    const camp = {
      productType: "camp" as const,
      timezone: MIDDAY.zone,
      startDate: MIDDAY.date(-2),
      endDate: TODAY,
    };
    const club = { productType: "consumer_club" as const, timezone: MIDDAY.zone, startDate: MIDDAY.date(-30) };

    await createTestProduct({ id: EVENT_UNDER_WAY, ...event, slots: [UNDER_WAY] });
    await createTestProduct({ id: EVENT_OVER, ...event, slots: [OVER] });
    await createTestProduct({ id: CAMP_UNDER_WAY, ...camp, slots: everyWeekday("10:00", 240) });
    await createTestProduct({ id: CAMP_OVER, ...camp, slots: everyWeekday("08:00", 60) });
    await createTestProduct({ id: CLUB_LAST_SESSION_OVER, ...club, endDate: TODAY, slots: [OVER] });
    await createTestProduct({
      id: CLUB_LAST_SESSION_UNDER_WAY,
      ...club,
      endDate: TODAY,
      slots: [UNDER_WAY],
    });
    // Its weekly session last met a week ago.
    await createTestProduct({ id: CLUB_ENDED, ...club, endDate: MIDDAY.date(-1), slots: [OVER] });
    await createTestProduct({ id: CLUB_OPEN_ENDED, ...club, endDate: null, slots: [OVER] });
    await createTestProduct({ id: QUEUE_OPEN, ...event, slots: [UNDER_WAY] });
    await createTestProduct({ id: QUEUE_CLOSED, ...event, slots: [OVER] });
    await createTestProduct({ id: LATE_CHECKOUT, ...event, slots: [UNDER_WAY] });
    // Its one slot is on tomorrow's weekday, so its date plans no session.
    await createTestProduct({
      id: EVENT_UNPLANNED,
      ...event,
      slots: [{ ...OVER, weekday: weekdayOf(MIDDAY.date(1)) }],
    });

    // A break over the last week up to today: it takes the whole term of a
    // club that began inside it, and the final session of one that began a
    // month ago.
    await createTestProduct({
      id: CLUB_ALL_HOLIDAY,
      ...club,
      startDate: MIDDAY.date(-6),
      endDate: TODAY,
      slots: [OVER],
    });
    await createTestProduct({ id: CLUB_HOLIDAY_AT_END, ...club, endDate: TODAY, slots: [OVER] });
    const calendar = await adminAuth.rpc("create_holiday_calendar", {
      p_name: `${CALENDAR_PREFIX} break`,
      p_breaks: [
        {
          start_date: MIDDAY.date(-6),
          end_date: TODAY,
          names: [{ locale: "en", name: "Booking-close break" }],
        },
      ],
    });
    expect(calendar.error).toBeNull();
    const calendarId = z.string().parse(calendar.data);
    for (const productId of [CLUB_ALL_HOLIDAY, CLUB_HOLIDAY_AT_END]) {
      const followed = await adminAuth.rpc("set_product_holiday_calendars", {
        p_product_id: productId,
        p_calendar_ids: [calendarId],
      });
      expect(followed.error).toBeNull();
    }
  });

  afterAll(async () => {
    await removeFixtures();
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
      expect(await closesAt(EVENT_UNDER_WAY)).toBe(MIDDAY.instant(TODAY, "14:00"));
      await expectBookable(EVENT_UNDER_WAY);
    });

    it("refuses one once its session has ended, though its day is still running", async () => {
      expect(await closesAt(EVENT_OVER)).toBe(MIDDAY.instant(TODAY, "09:00"));
      // The lifecycle still says running, which is what the old gate accepted.
      const status = await admin.rpc("effective_status", { p_product_id: EVENT_OVER });
      expect(status.error).toBeNull();
      expect(status.data).toBe("running");
      await expectClosed(EVENT_OVER);
    });
  });

  it("closes an event with no planned session at the end of its date", async () => {
    expect(await closesAt(EVENT_UNPLANNED)).toBe(MIDDAY.instant(MIDDAY.date(1), "00:00"));
    await expectBookable(EVENT_UNPLANNED);
  });

  describe("a camp", () => {
    it("takes a booking while its last session is under way", async () => {
      expect(await closesAt(CAMP_UNDER_WAY)).toBe(MIDDAY.instant(TODAY, "14:00"));
      await expectBookable(CAMP_UNDER_WAY);
    });

    it("refuses one once its last session has ended", async () => {
      expect(await closesAt(CAMP_OVER)).toBe(MIDDAY.instant(TODAY, "09:00"));
      await expectClosed(CAMP_OVER);
    });
  });

  describe("a club", () => {
    it("takes a booking while its last session is under way", async () => {
      expect(await closesAt(CLUB_LAST_SESSION_UNDER_WAY)).toBe(MIDDAY.instant(TODAY, "14:00"));
      await expectBookable(CLUB_LAST_SESSION_UNDER_WAY);
    });

    it("refuses one once its last session has ended, though its last day is still running", async () => {
      expect(await closesAt(CLUB_LAST_SESSION_OVER)).toBe(MIDDAY.instant(TODAY, "09:00"));
      const status = await admin.rpc("effective_status", { p_product_id: CLUB_LAST_SESSION_OVER });
      expect(status.error).toBeNull();
      expect(status.data).toBe("running");
      await expectClosed(CLUB_LAST_SESSION_OVER);
    });

    it("refuses one once its end date is over", async () => {
      expect(await closesAt(CLUB_ENDED)).toBe(MIDDAY.instant(MIDDAY.date(-7), "09:00"));
      await expectClosed(CLUB_ENDED);
    });

    it("never closes with no end date", async () => {
      expect(await closesAt(CLUB_OPEN_ENDED)).toBeNull();
      await expectBookable(CLUB_OPEN_ENDED);
    });

    it("closes at its last session before a break that runs to its end date", async () => {
      expect(await closesAt(CLUB_HOLIDAY_AT_END)).toBe(MIDDAY.instant(MIDDAY.date(-7), "09:00"));
      await expectClosed(CLUB_HOLIDAY_AT_END);
    });

    it("closes at the end of its date when a break takes its whole term", async () => {
      expect(await closesAt(CLUB_ALL_HOLIDAY)).toBe(MIDDAY.instant(MIDDAY.date(1), "00:00"));
      await expectBookable(CLUB_ALL_HOLIDAY);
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
  // answered identically — holiday breaks included.
  it("answers anon exactly as it answers the service role", async () => {
    const anon = createAnonTestClient();
    const products = [
      CAMP_UNDER_WAY,
      CLUB_LAST_SESSION_OVER,
      CLUB_OPEN_ENDED,
      CLUB_ALL_HOLIDAY,
      CLUB_HOLIDAY_AT_END,
    ];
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
