import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { z } from "zod";
import {
  callServiceRoleRpcRaw,
  createAdminTestClient,
  createAuthenticatedClient,
  dbNow,
  dbTime,
} from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";
import { productGroupsSnapshot } from "@/services/groups/groups.contracts";
import { adminDashboardSnapshot } from "@/services/admin-dashboard/admin-dashboard.contracts";
import { claimedOffers, kindOnly, respondResult, sendResult } from "./seat-rpc-results";

// A club offer's length: five days from the send, the plain case of
// seat_offer_deadline, which these tests pin from both sides.
const SEAT_OFFER_WINDOW_MS = 5 * 24 * 60 * 60 * 1000;

/**
 * The seat offer: the three service-role RPCs, the CHECK constraint behind
 * them, and the two readers that carry it.
 *
 * Product UUIDs 670-67f (see the product-helpers allocation registry). Ten
 * differently-shaped products rather than one that gets reconfigured, because
 * every refusal here is about a shape — a paid product, a product with two
 * groups, a product with none, an event that is over — and a case proving a
 * refusal must not be reachable only while some earlier case has left the
 * fixture in the right state.
 *
 * The three RPCs are granted to `service_role` alone, so every call in this
 * file goes through the admin client. That is not the spine's business — it
 * classifies what `authenticated` can reach, and none of these are — but it is
 * why nothing here signs in to call them.
 */

const P_CLUB = "00000000-0000-0000-0000-000000000670";
const GROUP_CLUB = "00000000-0000-0000-0000-000000000671";
const P_PAID = "00000000-0000-0000-0000-000000000672";
const GROUP_PAID = "00000000-0000-0000-0000-000000000673";
const P_TWO_GROUPS = "00000000-0000-0000-0000-000000000674";
const GROUP_TWO_A = "00000000-0000-0000-0000-000000000675";
const GROUP_TWO_B = "00000000-0000-0000-0000-000000000676";
const P_NO_GROUPS = "00000000-0000-0000-0000-000000000677";
const P_DASHBOARD = "00000000-0000-0000-0000-000000000678";
/**
 * An event whose one two-hour session began an hour before the suite did, so
 * it is running and booking is open until it ends.
 */
const P_EVENT_RUNNING = "00000000-0000-0000-0000-000000000679";
/** An event whose one two-hour session ended a second before the suite started. */
const P_EVENT_ENDED = "00000000-0000-0000-0000-00000000067a";
const GROUP_EVENT_RUNNING = "00000000-0000-0000-0000-00000000067b";
/** An event that was over a week before the suite started. */
const P_EVENT_OVER = "00000000-0000-0000-0000-00000000067c";
const GROUP_EVENT_OVER = "00000000-0000-0000-0000-00000000067d";
/**
 * A four-day camp whose first session starts half an hour after the suite
 * does, so its last ends three days and an hour and a half after it.
 */
const P_CAMP = "00000000-0000-0000-0000-00000000067e";
/**
 * A free club with an end date, meeting on the camp's four days, so its
 * booking closes when the camp's does: a club's offer follows its booking
 * window as a camp's does.
 */
const P_DATED_CLUB = "00000000-0000-0000-0000-00000000067f";

const ALL_PRODUCTS = [
  P_CLUB,
  P_PAID,
  P_TWO_GROUPS,
  P_NO_GROUPS,
  P_DASHBOARD,
  P_EVENT_RUNNING,
  P_EVENT_ENDED,
  P_EVENT_OVER,
  P_CAMP,
  P_DATED_CLUB,
];

/**
 * An instant inside the window, and one a second past its end, on the
 * database's clock, which is the one the window is judged by.
 */
const LIVE_AT = () => dbTime(-60_000);
const LAPSED_AT = () => dbTime(-SEAT_OFFER_WINDOW_MS - 1_000);
/**
 * A minute short of the deadline — the window's *far* edge, from inside.
 *
 * `LAPSED_AT` alone only proves the SQL window is no longer than the TypeScript
 * constant. This one proves it is no shorter, and the pair is what actually
 * holds the two literals in lockstep: between them the interval in the three
 * functions is bracketed to `SEAT_OFFER_WINDOW_MS` within a minute, so a
 * migration that moved `interval '5 days'` to four days or six without moving
 * the constant fails here rather than in somebody's inbox.
 */
const ALMOST_LAPSED_AT = () => dbTime(-SEAT_OFFER_WINDOW_MS + 60_000);

/** A past instant that is only data: no window or ordering reads it. */
const SOME_PAST = "2020-01-01T00:00:00Z";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long before a dated product's session its offer is stamped: inside five days. */
const SENT_BEFORE_SESSION_MS = 2 * DAY_MS;

/** The length of each event session, in minutes. */
const EVENT_SESSION_MINUTES = 120;

/** An instant with its milliseconds dropped, so a slot's wall clock can name it. */
function wholeSecond(instant: Date): Date {
  return new Date(Math.floor(instant.getTime() / 1000) * 1000);
}

/** Two instants as the same moment, whatever spelling each timestamp came in. */
function sameInstant(a: string | null, b: Date): void {
  expect(a).not.toBeNull();
  expect(new Date(a!).getTime()).toBe(b.getTime());
}

describe("seat offers", () => {
  let admin: SupabaseClient<Database>;
  let adminUser: SupabaseClient<Database>;

  /** When the running event's session started, and when it ends. */
  let runningStart: Date;
  let runningEnd: Date;
  /** When the ended event's session started, and when it ended. */
  let endedStart: Date;
  let endedEnd: Date;
  /** When the camp's last session ends: booking on it closes then. */
  let campLastEnd: Date;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminUser = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);

    // The dated products sit in a zone where it is about midday on the
    // database's clock, so a session within a few hours of now is on today's
    // local date whatever hour the suite runs at, and both of today's events
    // are running products rather than over or not yet started. `Etc/GMT` names invert
    // their sign (`Etc/GMT-3` is UTC+3).
    const now = await dbNow();
    const offsetHours = 12 - now.getUTCHours();
    const timezone =
      offsetHours === 0
        ? "UTC"
        : offsetHours > 0
          ? `Etc/GMT-${offsetHours}`
          : `Etc/GMT+${-offsetHours}`;
    /** An instant's product-local date, weekday (0 = Monday) and wall clock. */
    const local = (instant: Date, durationMinutes: number) => {
      const wall = new Date(instant.getTime() + offsetHours * 3_600_000);
      return {
        date: wall.toISOString().slice(0, 10),
        slot: {
          weekday: (wall.getUTCDay() + 6) % 7,
          startTime: wall.toISOString().slice(11, 19),
          durationMinutes,
        },
      };
    };
    const sessionMs = EVENT_SESSION_MINUTES * 60_000;

    runningStart = wholeSecond(new Date(now.getTime() - 60 * 60_000));
    runningEnd = new Date(runningStart.getTime() + sessionMs);
    endedEnd = wholeSecond(new Date(now.getTime() - 1_000));
    endedStart = new Date(endedEnd.getTime() - sessionMs);
    const campStart = wholeSecond(new Date(now.getTime() + 30 * 60_000));
    const campDays = [0, 1, 2, 3].map((day) =>
      local(new Date(campStart.getTime() + day * DAY_MS), 60),
    );
    campLastEnd = new Date(campStart.getTime() + 3 * DAY_MS + 60 * 60_000);

    for (const [id, at] of [
      [P_EVENT_RUNNING, local(runningStart, EVENT_SESSION_MINUTES)],
      [P_EVENT_ENDED, local(endedStart, EVENT_SESSION_MINUTES)],
      [P_EVENT_OVER, local(new Date(now.getTime() - 7 * DAY_MS), EVENT_SESSION_MINUTES)],
    ] as const) {
      await createTestProduct({
        id,
        productType: "event",
        billingMode: "free",
        seatCount: 2,
        waitlistEnabled: true,
        timezone,
        startDate: at.date,
        endDate: at.date,
        slots: [at.slot],
      });
    }
    await createTestProduct({
      id: P_CAMP,
      productType: "camp",
      billingMode: "free",
      seatCount: 2,
      waitlistEnabled: true,
      timezone,
      startDate: campDays[0].date,
      endDate: campDays[3].date,
      slots: campDays.map((day) => day.slot),
    });
    await createTestProduct({
      id: P_DATED_CLUB,
      billingMode: "free",
      seatCount: 2,
      waitlistEnabled: true,
      timezone,
      startDate: campDays[0].date,
      endDate: campDays[3].date,
      slots: campDays.map((day) => day.slot),
    });

    // The offerable shape: no charge, capped, waitlist on, exactly one group.
    await createTestProduct({
      id: P_CLUB,
      billingMode: "free",
      seatCount: 1,
      waitlistEnabled: true,
    });
    await createTestProduct({
      id: P_PAID,
      billingMode: "paid",
      seatCount: 1,
      waitlistEnabled: true,
    });
    await createTestProduct({
      id: P_TWO_GROUPS,
      billingMode: "free",
      seatCount: 1,
      waitlistEnabled: true,
    });
    await createTestProduct({
      id: P_NO_GROUPS,
      billingMode: "free",
      seatCount: 1,
      waitlistEnabled: true,
    });
    // Capped, queued, group-less, and with its gedu fee set, so the waitlist
    // flag is the only attention issue it can raise.
    await createTestProduct({
      id: P_DASHBOARD,
      billingMode: "free",
      seatCount: 2,
      waitlistEnabled: true,
    });
    const fee = await admin
      .from("products")
      .update({ primary_gedu_fee_cents: 5000 })
      .eq("id", P_DASHBOARD);
    expect(fee.error).toBeNull();

    const groups = await admin.from("product_groups").insert([
      { id: GROUP_CLUB, product_id: P_CLUB, name: "Club group" },
      { id: GROUP_PAID, product_id: P_PAID, name: "Paid group" },
      { id: GROUP_TWO_A, product_id: P_TWO_GROUPS, name: "Two A" },
      { id: GROUP_TWO_B, product_id: P_TWO_GROUPS, name: "Two B" },
      { id: GROUP_EVENT_RUNNING, product_id: P_EVENT_RUNNING, name: "Event running group" },
      { id: GROUP_EVENT_OVER, product_id: P_EVENT_OVER, name: "Event over group" },
    ]);
    expect(groups.error).toBeNull();
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  afterEach(async () => {
    await admin.from("waitlist_entries").delete().in("product_id", ALL_PRODUCTS);
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
  });

  // -------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------

  /** A waitlist entry on `productId`, returned by id. */
  async function queue(
    productId: string,
    participantId: string = TEST_IDS.GAMER,
  ): Promise<string> {
    return waitlistEntryFixture(admin, {
      productId,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
    });
  }

  /**
   * Stamp an offer directly, for the cases whose whole point is a state
   * `send_seat_offer` will not produce — a lapsed offer, or an offer on a
   * product it would refuse.
   */
  async function stamp(
    entryId: string,
    sentAt: Date,
    notifiedAt: string | null = null,
  ): Promise<string> {
    const res = await admin
      .from("waitlist_entries")
      .update({
        seat_offer_sent_at: sentAt.toISOString(),
        seat_offer_expiry_notified_at: notifiedAt,
      })
      .eq("id", entryId)
      .select("seat_offer_sent_at")
      .single();
    expect(res.error).toBeNull();
    return res.data!.seat_offer_sent_at!;
  }

  /**
   * Put a queued entry at a known place in the line. `queue` stamps the
   * database's clock, so two entries inserted back to back can tie; the one
   * case that asserts an ordering sets both positions explicitly rather than
   * trusting insertion order to have separated them.
   */
  async function setQueuePosition(
    entryId: string,
    waitlistedAt: Date,
  ): Promise<void> {
    const res = await admin
      .from("waitlist_entries")
      .update({ waitlisted_at: waitlistedAt.toISOString() })
      .eq("id", entryId);
    expect(res.error).toBeNull();
  }

  /** The entry, or null once it has left the line. */
  async function readRow(entryId: string) {
    const res = await admin
      .from("waitlist_entries")
      .select("booking_id, waitlisted_at, seat_offer_sent_at, seat_offer_expiry_notified_at")
      .eq("id", entryId)
      .maybeSingle();
    expect(res.error).toBeNull();
    return res.data;
  }

  /** The seats a gamer holds on a product now, with their placements. */
  async function seatsHeld(productId: string, participantId: string = TEST_IDS.GAMER) {
    const res = await admin
      .from("seats")
      .select(
        "id, booking_id, start_cause, started_by, seat_placements(group_id, start_cause, started_by)",
      )
      .eq("product_id", productId)
      .eq("participant_id", participantId)
      .is("ended_at", null);
    expect(res.error).toBeNull();
    return res.data!;
  }

  /** send_seat_offer's raw answer, for the cases about its refusals. */
  function send(entryId: string) {
    return admin.rpc("send_seat_offer", { p_waitlist_entry_id: entryId });
  }

  /** An offer send_seat_offer made, or a failed case. */
  async function offer(entryId: string) {
    const res = await send(entryId);
    expect(res.error).toBeNull();
    const parsed = sendResult.parse(res.data);
    if (parsed.kind !== "offered") throw new Error(parsed.kind);
    return parsed;
  }

  async function respond(entryId: string, sentAt: string, accept: boolean) {
    const res = await admin.rpc("respond_seat_offer", {
      p_waitlist_entry_id: entryId,
      p_offer_sent_at: sentAt,
      p_accept: accept,
    });
    expect(res.error).toBeNull();
    return respondResult.parse(res.data);
  }

  /** The entry's seat_offer_deadline, read as the computed field beside its row. */
  async function deadlineOf(entryId: string): Promise<string | null> {
    const res = await admin
      .from("waitlist_entries")
      .select("seat_offer_deadline")
      .eq("id", entryId)
      .single();
    expect(res.error).toBeNull();
    return z.object({ seat_offer_deadline: z.string().nullable() }).parse(res.data)
      .seat_offer_deadline;
  }

  // -------------------------------------------------------------------------
  // send_seat_offer
  // -------------------------------------------------------------------------

  it("stamps the entry and reports the stamp it actually wrote", async () => {
    const entry = await queue(P_CLUB);

    const parsed = await offer(entry);
    expect(parsed.waitlist_entry_id).toBe(entry);
    expect(parsed.idempotent).toBe(false);
    expect(parsed.customer_id).toBe(TEST_IDS.CUSTOMER);
    expect(parsed.participant_id).toBe(TEST_IDS.GAMER);

    const row = await readRow(entry);
    expect(row!.seat_offer_sent_at).toBe(parsed.sent_at);
    // A club's offer runs its five days, and the answer says until when.
    sameInstant(parsed.deadline, new Date(new Date(parsed.sent_at).getTime() + SEAT_OFFER_WINDOW_MS));
  });

  /**
   * The token is signed over this instant and compared back through a
   * JavaScript Date, which cannot hold microseconds. A raw `now()` stamp would
   * mint links that can never be redeemed, and the failure would look like
   * "accept does nothing" rather than like a precision bug.
   */
  it("stamps at millisecond precision, so a JavaScript Date can reproduce it", async () => {
    const entry = await queue(P_CLUB);
    const parsed = await offer(entry);

    const roundTripped = new Date(parsed.sent_at).toISOString();
    // `stale` here would mean the round trip lost precision.
    expect((await respond(entry, roundTripped, true)).kind).toBe("accepted");
  });

  it("reports a replay without moving the deadline", async () => {
    const entry = await queue(P_CLUB);
    const first = await offer(entry);

    const second = await offer(entry);
    expect(second.idempotent).toBe(true);
    // A family reading a date in their inbox must not have it moved by an
    // admin pressing the button twice.
    expect(second.sent_at).toBe(first.sent_at);
    expect(second.deadline).toBe(first.deadline);
  });

  /**
   * A running event can still be booked until its session ends, so it can
   * still be offered, and the offer lives until then rather than five days.
   */
  it("offers a seat on a running event until its session ends", async () => {
    const entry = await queue(P_EVENT_RUNNING);
    const parsed = await offer(entry);
    expect(parsed.idempotent).toBe(false);
    sameInstant(parsed.deadline, runningEnd);
  });

  /**
   * An event whose last session has ended has nothing to invite a family to.
   * The refusal rolls back the stamp it was about to write, so no offer is ever
   * born lapsed and no mail goes out for one.
   */
  it("refuses an event that is already over, and leaves no stamp", async () => {
    const entry = await queue(P_EVENT_OVER);
    const res = await send(entry);
    expect(res.error?.code).toBe("23514");
    expect(res.error?.message).toContain("no session left");
    expect((await readRow(entry))!.seat_offer_sent_at).toBeNull();
  });

  it("refuses a product that charges the family", async () => {
    const res = await send(await queue(P_PAID));
    expect(res.error?.code).toBe("23514");
    expect(res.error?.message).toContain("no-charge");
  });

  it("refuses a product with more than one group", async () => {
    const res = await send(await queue(P_TWO_GROUPS));
    expect(res.error?.code).toBe("23514");
    expect(res.error?.message).toContain("groups");
  });

  it("refuses a product with no groups at all", async () => {
    const res = await send(await queue(P_NO_GROUPS));
    expect(res.error?.code).toBe("23514");
  });

  it("raises for an entry that has left the line, and for one that never existed", async () => {
    const entry = await queue(P_CLUB);
    const promoted = await adminUser.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: entry,
    });
    expect(promoted.error).toBeNull();

    expect((await send(entry)).error?.code).toBe("P0002");
    // A shape no fixture can hold: all-f is outside every allocated range.
    expect((await send("ffffffff-ffff-4fff-8fff-ffffffffffff")).error?.code).toBe("P0002");
  });

  /**
   * The family did not answer, the seat is still open, and asking again is the
   * whole point. The old notification stamp goes with it, so a second silence
   * notifies staff a second time.
   */
  it("re-offers an expired offer with a fresh stamp and clears the old notice", async () => {
    const entry = await queue(P_CLUB);
    const old = await stamp(entry, await LAPSED_AT(), SOME_PAST);

    const parsed = await offer(entry);
    expect(parsed.idempotent).toBe(false);
    expect(parsed.sent_at).not.toBe(old);

    const row = await readRow(entry);
    expect(row!.seat_offer_expiry_notified_at).toBeNull();
  });

  // -------------------------------------------------------------------------
  // respond_seat_offer — accept
  // -------------------------------------------------------------------------

  it("accepting deletes the entry and starts the family's seat in the single group", async () => {
    const entry = await queue(P_CLUB);
    const booking = (await readRow(entry))!.booking_id;
    const sentAt = await stamp(entry, await LIVE_AT());

    const parsed = await respond(entry, sentAt, true);
    if (parsed.kind !== "accepted") throw new Error(parsed.kind);
    expect(parsed.group_id).toBe(GROUP_CLUB);
    expect(parsed.waitlist_entry_id).toBe(entry);

    expect(await readRow(entry)).toBeNull();
    // The family accepted, so the family started the seat — and it carries the
    // entry's booking, placed from its first instant.
    expect(await seatsHeld(P_CLUB)).toEqual([
      {
        id: parsed.seat_id,
        booking_id: booking,
        start_cause: "seat_offer_accepted",
        started_by: TEST_IDS.CUSTOMER,
        seat_placements: [
          { group_id: GROUP_CLUB, start_cause: "with_seat", started_by: TEST_IDS.CUSTOMER },
        ],
      },
    ]);
  });

  /**
   * The deliberate capacity override, and it has a stronger claim behind it
   * than the drag-promote one: this seat was offered by name and accepted. A
   * product that refilled while the family was deciding goes one over rather
   * than taking back an invitation.
   */
  it("honours an accepted offer on a product that has since filled up", async () => {
    // seat_count is 1, and this takes it.
    await seatFixture(admin, {
      productId: P_CLUB,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
      groupId: GROUP_CLUB,
    });

    const entry = await queue(P_CLUB, TEST_IDS.GAMER);
    const sentAt = await stamp(entry, await LIVE_AT());

    expect((await respond(entry, sentAt, true)).kind).toBe("accepted");
    expect(await seatsHeld(P_CLUB)).toHaveLength(1);
  });

  /**
   * The placement question is resolved again at answer time, not trusted from
   * send time. If it is no longer unambiguous the seat is still granted and
   * lands unassigned — a placement question is ours, and not a reason to
   * withdraw an invitation a family has just accepted.
   */
  it("still seats the family when the product no longer has exactly one group", async () => {
    const entry = await queue(P_TWO_GROUPS);
    const sentAt = await stamp(entry, await LIVE_AT());

    const parsed = await respond(entry, sentAt, true);
    if (parsed.kind !== "accepted") throw new Error(parsed.kind);
    expect(parsed.group_id).toBeNull();
    const held = await seatsHeld(P_TWO_GROUPS);
    expect(held).toHaveLength(1);
    expect(held[0].seat_placements).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // respond_seat_offer — decline, and the ways an answer is refused
  // -------------------------------------------------------------------------

  it("declining deletes the entry and hands back what the staff mail names", async () => {
    const entry = await queue(P_CLUB);
    const sentAt = await stamp(entry, await LIVE_AT());

    const parsed = await respond(entry, sentAt, false);
    if (parsed.kind !== "declined") throw new Error(parsed.kind);
    // Read before the delete, because they cannot be read after it.
    expect(parsed.waitlist_entry_id).toBe(entry);
    expect(parsed.customer_id).toBe(TEST_IDS.CUSTOMER);
    expect(parsed.participant_id).toBe(TEST_IDS.GAMER);
    expect(parsed.product_id).toBe(P_CLUB);

    expect(await readRow(entry)).toBeNull();
    expect(await seatsHeld(P_CLUB)).toEqual([]);
  });

  /**
   * The compare-and-swap, and the whole of this feature's replay protection.
   * A used link, a stale tab and a superseded offer all fail here.
   */
  it("refuses an answer whose stamp does not match the entry", async () => {
    const entry = await queue(P_CLUB);
    const sentAt = await stamp(entry, await LIVE_AT());

    expect(await respond(entry, SOME_PAST, true)).toEqual({ kind: "stale" });
    // Nothing moved.
    expect((await readRow(entry))!.seat_offer_sent_at).toBe(sentAt);
    expect(await seatsHeld(P_CLUB)).toEqual([]);
  });

  it("refuses an answer on an entry carrying no offer", async () => {
    const entry = await queue(P_CLUB);
    expect(await respond(entry, SOME_PAST, true)).toEqual({ kind: "stale" });
  });

  it("answers a used link not_found once its entry has left the line", async () => {
    const entry = await queue(P_CLUB);
    const sentAt = await stamp(entry, await LIVE_AT());
    expect((await respond(entry, sentAt, true)).kind).toBe("accepted");

    expect(await respond(entry, sentAt, true)).toEqual({ kind: "not_found" });
    expect(await seatsHeld(P_CLUB)).toHaveLength(1);
  });

  /**
   * An answer carrying no stamp at all, which is the input the first line of
   * the compare-and-swap exists for.
   *
   * `IS DISTINCT FROM` is what makes a mismatched stamp a refusal rather than a
   * NULL swallowing the test three-valued — but `NULL IS DISTINCT FROM NULL` is
   * FALSE, so an entry carrying no offer, answered with no stamp, compares
   * EQUAL on a value neither side has and would fall straight through to
   * acceptance. The IS NULL clause is what refuses that first, and the
   * un-offered entry is the only shape that reaches it: against an entry that
   * IS holding an offer the mismatch clause has already caught the same NULL.
   *
   * Both halves in one case, because they pin different clauses and only the
   * second one is load-bearing.
   *
   * Called past the generated types, which type every RPC argument as
   * non-nullable and so cannot express the value under test.
   */
  it("refuses an answer with no stamp, both against a live offer and against none", async () => {
    const offered = await queue(P_CLUB, TEST_IDS.GAMER);
    const sentAt = await stamp(offered, await LIVE_AT());
    const unoffered = await queue(P_CLUB, TEST_IDS.GAMER_2);

    const againstOffer = await callServiceRoleRpcRaw("respond_seat_offer", {
      p_waitlist_entry_id: offered,
      p_offer_sent_at: null,
      p_accept: true,
    });
    expect(againstOffer).toEqual({ kind: "stale" });
    // Still queued, still holding the offer it was invited on.
    expect((await readRow(offered))!.seat_offer_sent_at).toBe(sentAt);

    const withoutOffer = await callServiceRoleRpcRaw("respond_seat_offer", {
      p_waitlist_entry_id: unoffered,
      p_offer_sent_at: null,
      p_accept: true,
    });
    expect(withoutOffer).toEqual({ kind: "stale" });
    // The half that matters: without the NULL clause this gamer would now hold
    // a seat granted on a stamp nobody ever wrote.
    expect((await readRow(unoffered))!.seat_offer_sent_at).toBeNull();
    expect(await seatsHeld(P_CLUB, TEST_IDS.GAMER_2)).toEqual([]);
  });

  /**
   * The window is enforced here as well as in the token, because the in-app
   * path carries no token at all — and the window binds ACCEPT and nothing
   * else, which is why this case names the answer it is refusing.
   *
   * The stamp surviving is the load-bearing half. It is what the emailed link
   * is signed over, so leaving it in place is what keeps the late decline below
   * answerable and what lets the landing page tell a lapsed offer apart from a
   * spent one.
   */
  it("refuses an ACCEPT after the window has closed, and moves nothing", async () => {
    const entry = await queue(P_CLUB);
    const sentAt = await stamp(entry, await LAPSED_AT());

    expect(await respond(entry, sentAt, true)).toEqual({
      kind: "expired",
      waitlist_entry_id: entry,
      product_id: P_CLUB,
    });

    expect((await readRow(entry))!.seat_offer_sent_at).toBe(sentAt);
    expect(await seatsHeld(P_CLUB)).toEqual([]);
  });

  /**
   * The other direction through the same closed window.
   * The deadline exists to stop a seat being CLAIMED after we have
   * offered it elsewhere; none of that reasoning reaches a family telling us
   * they cannot come, and that is the one answer that frees a place. So a
   * decline lands for as long as the entry exists, however late it is.
   */
  it("honours a DECLINE after the window has closed, and deletes the entry", async () => {
    const entry = await queue(P_CLUB);
    const sentAt = await stamp(entry, await LAPSED_AT());

    const parsed = await respond(entry, sentAt, false);
    if (parsed.kind !== "declined") throw new Error(parsed.kind);
    // Same four identifiers as an in-window decline: the staff mail's builder
    // does not know which kind of decline it is looking at, and must not have
    // to.
    expect(parsed.customer_id).toBe(TEST_IDS.CUSTOMER);
    expect(parsed.participant_id).toBe(TEST_IDS.GAMER);
    expect(parsed.product_id).toBe(P_CLUB);

    expect(await readRow(entry)).toBeNull();
  });

  /**
   * `within_window` tells the two declines apart, and the pair is asserted in
   * one case because the flag means nothing alone: an in-window no is news an
   * admin is waiting for, a late one is not necessarily.
   *
   * Neither entry here has been swept, so `already_notified` is false on both:
   * the flag is the OTHER half of the mail decision and is asserted on
   * its own below.
   */
  it("reports whether a decline beat the deadline", async () => {
    const inTime = await queue(P_CLUB, TEST_IDS.GAMER);
    const inTimeSentAt = await stamp(inTime, await LIVE_AT());
    const late = await queue(P_DASHBOARD, TEST_IDS.GAMER_2);
    const lateSentAt = await stamp(late, await LAPSED_AT());

    const first = await respond(inTime, inTimeSentAt, false);
    if (first.kind !== "declined") throw new Error(first.kind);
    expect(first.within_window).toBe(true);
    expect(first.already_notified).toBe(false);

    const second = await respond(late, lateSentAt, false);
    if (second.kind !== "declined") throw new Error(second.kind);
    expect(second.within_window).toBe(false);
    expect(second.already_notified).toBe(false);
  });

  /**
   * The hole the notified stamp closes, seen from the database.
   *
   * Expiry here is OBSERVED, not scheduled: the no-response mail goes out the
   * first time somebody opens a page that would care. So "late" is no evidence
   * at all that staff were told — if nobody looked between the fifth day and
   * the family's answer, nobody was told, and the DELETE removes the only
   * column that could ever have said so. `already_notified` is that column,
   * read before the entry goes.
   *
   * Both halves in one case, because either alone passes while the rule is half
   * implemented.
   */
  it("reports whether staff had already been told, reading it before the delete", async () => {
    const unswept = await queue(P_CLUB, TEST_IDS.GAMER);
    const unsweptSentAt = await stamp(unswept, await LAPSED_AT());
    const swept = await queue(P_DASHBOARD, TEST_IDS.GAMER_2);
    const sweptSentAt = await stamp(swept, await LAPSED_AT(), SOME_PAST);

    const first = await respond(unswept, unsweptSentAt, false);
    if (first.kind !== "declined") throw new Error(first.kind);
    // Nobody has heard about this offer at all. The route mails on this.
    expect(first.already_notified).toBe(false);
    expect(await readRow(unswept)).toBeNull();

    const second = await respond(swept, sweptSentAt, false);
    if (second.kind !== "declined") throw new Error(second.kind);
    // Staff already have a mail about this one, so the route stays quiet — and
    // the flag survived the delete that took the stamp behind it.
    expect(second.already_notified).toBe(true);
    expect(await readRow(swept)).toBeNull();
  });

  /**
   * The other side of the same window, and the reason both cases exist. The
   * refusal above says the offer is dead five days and a second after it was
   * sent; this one says it is alive a minute short of five days, which is what
   * makes a shortened SQL interval fail rather than pass quietly.
   */
  it("still honours an answer a minute before the window closes", async () => {
    const entry = await queue(P_CLUB);
    const sentAt = await stamp(entry, await ALMOST_LAPSED_AT());

    expect((await respond(entry, sentAt, true)).kind).toBe("accepted");
    expect(await seatsHeld(P_CLUB)).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // seat_offer_deadline — booking closing cuts the five days short
  // -------------------------------------------------------------------------

  it("gives an open-ended club's offer exactly five days, whatever its sessions", async () => {
    const entry = await queue(P_CLUB);
    const sentAt = await stamp(entry, await LIVE_AT());
    sameInstant(await deadlineOf(entry), new Date(new Date(sentAt).getTime() + SEAT_OFFER_WINDOW_MS));
  });

  it("gives an entry never offered a seat no deadline", async () => {
    expect(await deadlineOf(await queue(P_EVENT_RUNNING))).toBeNull();
  });

  /**
   * Sent two days before the event: five days would run three days past it.
   * The deadline is the end of its session, when booking on it closes, and an
   * accept after the session has started but before it ends is honoured.
   */
  it("ends an event offer when its session ends, and honours an accept while it runs", async () => {
    const entry = await queue(P_EVENT_RUNNING);
    const sentAt = await stamp(entry, new Date(runningStart.getTime() - SENT_BEFORE_SESSION_MS));

    sameInstant(await deadlineOf(entry), runningEnd);
    expect((await respond(entry, sentAt, true)).kind).toBe("accepted");
    expect(await seatsHeld(P_EVENT_RUNNING)).toHaveLength(1);
  });

  /**
   * The same offer on an event whose session ended a second ago: five days
   * from the stamp are three days off, but booking has closed, so the accept
   * is refused and the offer is lapsed for the expiry claim too.
   */
  it("refuses an accept once the event's session has ended, and counts the offer lapsed", async () => {
    const entry = await queue(P_EVENT_ENDED);
    const sentAt = await stamp(entry, new Date(endedStart.getTime() - SENT_BEFORE_SESSION_MS));

    sameInstant(await deadlineOf(entry), endedEnd);
    expect(await respond(entry, sentAt, true)).toEqual({
      kind: "expired",
      waitlist_entry_id: entry,
      product_id: P_EVENT_ENDED,
    });
    expect(await seatsHeld(P_EVENT_ENDED)).toEqual([]);
    expect((await claim(entry)).map((row) => row.waitlist_entry_id)).toEqual([entry]);
  });

  /**
   * A camp's booking closes when its LAST session ends, not its first: an
   * offer sent now runs until then, inside its five days, and is honoured.
   */
  it("ends a camp offer when the camp's last session ends", async () => {
    const entry = await queue(P_CAMP);
    const sentAt = await stamp(entry, await LIVE_AT());

    sameInstant(await deadlineOf(entry), campLastEnd);
    expect((await respond(entry, sentAt, true)).kind).toBe("accepted");
  });

  /**
   * A club with an end date closes for booking when its last session ends, as
   * a camp does, and its offer with it.
   */
  it("ends a dated club's offer when the club's last session ends", async () => {
    const entry = await queue(P_DATED_CLUB);
    await stamp(entry, await LIVE_AT());

    sameInstant(await deadlineOf(entry), campLastEnd);
  });

  /** Five days still bind a camp offer whose camp closes later than they do. */
  it("ends a camp offer after five days when they run out before the camp closes", async () => {
    const entry = await queue(P_CAMP);
    const sentAt = await stamp(entry, new Date(campLastEnd.getTime() - SEAT_OFFER_WINDOW_MS - 60 * 60_000));

    sameInstant(await deadlineOf(entry), new Date(new Date(sentAt).getTime() + SEAT_OFFER_WINDOW_MS));
  });

  /**
   * The scope test for seat_offer_deadline's self-scoping classification in the
   * authorization spine: read as a computed field by each parent, it comes back
   * only beside the entries their own RLS shows them.
   */
  it("answers a parent only about the entries their own RLS shows them", async () => {
    // A dated product, so the field reads the catalogue as the parent does.
    const own = await queue(P_EVENT_RUNNING, TEST_IDS.GAMER);
    await stamp(own, new Date(runningStart.getTime() - SENT_BEFORE_SESSION_MS));
    const others = await waitlistEntryFixture(admin, {
      productId: P_DASHBOARD,
      participantId: TEST_IDS.CUSTOMER_2,
      customerId: TEST_IDS.CUSTOMER_2,
    });
    const othersSentAt = await stamp(others, await LAPSED_AT());

    const [customer, customer2] = await Promise.all([
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER.email, TEST_CREDENTIALS.CUSTOMER.password),
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER_2.email, TEST_CREDENTIALS.CUSTOMER_2.password),
    ]);
    const answers = z.array(z.object({ id: z.string(), seat_offer_deadline: z.string().nullable() }));
    async function readBy(client: typeof customer) {
      const { data, error } = await client
        .from("waitlist_entries")
        .select("id, seat_offer_deadline")
        .in("product_id", ALL_PRODUCTS);
      expect(error).toBeNull();
      return answers.parse(data);
    }

    const mine = await readBy(customer);
    expect(mine.map((row) => row.id)).toEqual([own]);
    sameInstant(mine[0].seat_offer_deadline, runningEnd);

    const theirs = await readBy(customer2);
    expect(theirs.map((row) => row.id)).toEqual([others]);
    sameInstant(theirs[0].seat_offer_deadline, new Date(new Date(othersSentAt).getTime() + SEAT_OFFER_WINDOW_MS));
  });

  it("answers not_found for an entry that does not exist", async () => {
    expect(
      await respond("ffffffff-ffff-4fff-8fff-ffffffffffff", SOME_PAST, true),
    ).toEqual({ kind: "not_found" });
  });

  // -------------------------------------------------------------------------
  // claim_expired_seat_offer_notifications
  // -------------------------------------------------------------------------

  async function claim(entryId?: string) {
    const res = await admin.rpc(
      "claim_expired_seat_offer_notifications",
      entryId === undefined ? {} : { p_waitlist_entry_id: entryId },
    );
    expect(res.error).toBeNull();
    return claimedOffers.parse(res.data);
  }

  it("claims the lapsed, un-notified offers and marks them in the same statement", async () => {
    const lapsed = await queue(P_CLUB, TEST_IDS.GAMER);
    await stamp(lapsed, await LAPSED_AT());
    const live = await queue(P_DASHBOARD, TEST_IDS.GAMER_2);
    await stamp(live, await LIVE_AT());

    const claimed = await claim();
    const ids = claimed.map((row) => row.waitlist_entry_id);
    expect(ids).toContain(lapsed);
    // A live offer is not something anybody has failed to answer yet.
    expect(ids).not.toContain(live);

    const row = claimed.find((entry) => entry.waitlist_entry_id === lapsed)!;
    expect(row.customer_id).toBe(TEST_IDS.CUSTOMER);
    expect(row.product_id).toBe(P_CLUB);
    expect((await readRow(lapsed))!.seat_offer_expiry_notified_at).not.toBeNull();

    // The second call is what makes the mail exactly-once: the claim and the
    // mark are one statement, so a concurrent sweep sees nothing left.
    expect((await claim()).map((r) => r.waitlist_entry_id)).not.toContain(lapsed);
  });

  /**
   * The unscoped mode, stated as its own case rather than left implied by the
   * one above: an omitted argument claims across products, which is what an
   * admin's sweep-on-mount is for.
   */
  it("claims across every product when no entry is named", async () => {
    const here = await queue(P_CLUB, TEST_IDS.GAMER);
    await stamp(here, await LAPSED_AT());
    const elsewhere = await queue(P_DASHBOARD, TEST_IDS.GAMER);
    await stamp(elsewhere, await LAPSED_AT());

    const ids = (await claim()).map((row) => row.waitlist_entry_id);
    expect(ids).toContain(here);
    expect(ids).toContain(elsewhere);
  });

  /**
   * The scoped mode, and the security boundary behind it. A family-triggered
   * observation arrives on a credential naming exactly one entry — an emailed
   * link whose signature never expires, or a session that has just proved
   * ownership of that entry — so it may claim that entry and nothing else. A
   * global claim behind a link that never stops validating is a permanent,
   * unthrottled trigger for a platform-wide write.
   */
  it("claims only the named entry, leaving another product's lapsed offer alone", async () => {
    const named = await queue(P_CLUB, TEST_IDS.GAMER);
    await stamp(named, await LAPSED_AT());
    const stranger = await queue(P_DASHBOARD, TEST_IDS.GAMER);
    await stamp(stranger, await LAPSED_AT());

    expect((await claim(named)).map((row) => row.waitlist_entry_id)).toEqual([named]);

    expect((await readRow(named))!.seat_offer_expiry_notified_at).not.toBeNull();
    // The other family's offer is still un-notified, waiting for somebody
    // entitled to observe the whole platform.
    expect((await readRow(stranger))!.seat_offer_expiry_notified_at).toBeNull();
  });

  /**
   * Silence costs the place in line, and the claim is where it is spent.
   * Asserted as a REORDERING against a family who was behind, because
   * that is the only form the cost has. The two offer stamps are checked as
   * survivors in the same case, because they are what the cost is NOT allowed
   * to take with it: the offer stamp is what the emailed link compares against.
   */
  it("moves a silent family behind the one that was queued after them", async () => {
    const silent = await queue(P_CLUB, TEST_IDS.GAMER);
    const behind = await queue(P_CLUB, TEST_IDS.GAMER_2);
    // Explicit positions rather than insertion order.
    await setQueuePosition(silent, new Date("2020-01-01T00:00:00Z"));
    await setQueuePosition(behind, new Date("2020-01-01T01:00:00Z"));

    const sentAt = await stamp(silent, await LAPSED_AT());

    const silentBefore = (await readRow(silent))!.waitlisted_at;
    const behindBefore = (await readRow(behind))!.waitlisted_at;
    expect(new Date(silentBefore).getTime()).toBeLessThan(new Date(behindBefore).getTime());

    expect((await claim(silent)).map((row) => row.waitlist_entry_id)).toEqual([silent]);

    const after = (await readRow(silent))!;
    const other = (await readRow(behind))!;
    // The whole point: the order has flipped.
    expect(new Date(after.waitlisted_at).getTime()).toBeGreaterThan(
      new Date(other.waitlisted_at).getTime(),
    );
    // And only the claimed entry moved.
    expect(other.waitlisted_at).toBe(behindBefore);

    // Still queued, still holding the offer it was invited on, and now marked
    // as reported.
    expect(after.seat_offer_sent_at).toBe(sentAt);
    expect(after.seat_offer_expiry_notified_at).not.toBeNull();
  });

  /**
   * Scoping narrows the set; it does not relax the predicate. An entry named by
   * a caller whose offer is still live is not something anybody has failed to
   * answer, so there is nothing to claim.
   */
  it("claims nothing when the named entry has not lapsed", async () => {
    const live = await queue(P_CLUB, TEST_IDS.GAMER);
    await stamp(live, await LIVE_AT());

    expect(await claim(live)).toEqual([]);
    expect((await readRow(live))!.seat_offer_expiry_notified_at).toBeNull();
  });

  // -------------------------------------------------------------------------
  // The constraint, and the transition that ends an offer by hand
  // -------------------------------------------------------------------------

  it("refuses a notification stamp with no offer behind it", async () => {
    const entry = await queue(P_CLUB);
    const res = await admin
      .from("waitlist_entries")
      .update({ seat_offer_expiry_notified_at: SOME_PAST })
      .eq("id", entry);
    expect(res.error?.code).toBe("23514");
  });

  /**
   * An admin dragging an invited entry into a group is honouring that offer by
   * hand, so the offer ends with the entry, and the emailed link stops
   * validating because its entry is gone.
   */
  it("promote_from_waitlist ends the offer it is honouring", async () => {
    const entry = await queue(P_CLUB);
    const sentAt = await stamp(entry, await LIVE_AT(), null);

    const res = await adminUser.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: entry,
      p_group_id: GROUP_CLUB,
    });
    expect(res.error).toBeNull();
    expect(kindOnly.parse(res.data).kind).toBe("promoted");

    expect(await readRow(entry)).toBeNull();
    expect(await respond(entry, sentAt, true)).toEqual({ kind: "not_found" });
  });

  // -------------------------------------------------------------------------
  // The two readers that carry the offer
  // -------------------------------------------------------------------------

  it("the groups snapshot carries the offer stamps on the waitlist arm", async () => {
    const offered = await queue(P_CLUB, TEST_IDS.GAMER);
    const sentAt = await stamp(offered, await LIVE_AT());
    const unoffered = await queue(P_CLUB, TEST_IDS.GAMER_2);

    const res = await adminUser.rpc("get_product_groups_with_details", {
      p_product_id: P_CLUB,
    });
    expect(res.error).toBeNull();

    const snapshot = productGroupsSnapshot.parse(res.data);
    const withOffer = snapshot.waitlist.find((p) => p.waitlist_entry_id === offered)!;
    const without = snapshot.waitlist.find((p) => p.waitlist_entry_id === unoffered)!;
    expect(withOffer.seat_offer_sent_at).toBe(sentAt);
    expect(withOffer.seat_offer_expiry_notified_at).toBeNull();
    sameInstant(withOffer.seat_offer_deadline, new Date(new Date(sentAt).getTime() + SEAT_OFFER_WINDOW_MS));
    // Null rather than absent on an entry never offered a seat.
    expect(without.seat_offer_sent_at).toBeNull();
    expect(without.seat_offer_deadline).toBeNull();
  });

  it("a seated chip carries no offer keys: an offer is made to a waitlist entry, never to a seat", async () => {
    const { seatId } = await seatFixture(admin, {
      productId: P_CLUB,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: GROUP_CLUB,
    });

    const res = await adminUser.rpc("get_product_groups_with_details", {
      p_product_id: P_CLUB,
    });
    expect(res.error).toBeNull();
    const raw = z
      .object({
        groups: z.array(z.object({ members: z.array(z.record(z.string(), z.unknown())) })),
      })
      .parse(res.data);
    const chip = raw.groups
      .flatMap((group) => group.members)
      .find((m) => m.seat_id === seatId);
    expect(chip).toBeDefined();
    expect(chip).not.toHaveProperty("seat_offer_sent_at");
    expect(chip).not.toHaveProperty("seat_offer_expiry_notified_at");
  });

  /**
   * The attention queue asks whether there is something for an admin to DO. A
   * queue beside open seats is a job; a queue beside open seats that have all
   * been offered is a wait. The flag comes back on its own when an offer
   * lapses, which is the whole reason the count is derived rather than stored.
   */
  it("the dashboard stops flagging a waitlist once every open seat is offered", async () => {
    const first = await queue(P_DASHBOARD, TEST_IDS.GAMER);
    const second = await queue(P_DASHBOARD, TEST_IDS.GAMER_2);

    async function waitlistItem() {
      const res = await adminUser.rpc("get_admin_dashboard");
      expect(res.error).toBeNull();
      const snapshot = adminDashboardSnapshot.parse(res.data);
      return snapshot.attention_products.find((p) => p.id === P_DASHBOARD);
    }

    // Two open seats, two queueing, nobody asked.
    expect((await waitlistItem())?.waitlist).toMatchObject({
      waitlist_count: 2,
      open_seats: 2,
      live_offer_count: 0,
    });

    // One asked: one seat still needs an admin.
    await stamp(first, await LIVE_AT());
    expect((await waitlistItem())?.waitlist).toMatchObject({
      open_seats: 2,
      live_offer_count: 1,
    });

    // Both asked: nothing to do, and the waitlist flag was this product's only
    // issue, so it leaves the list entirely.
    await stamp(second, await LIVE_AT());
    expect(await waitlistItem()).toBeUndefined();

    // The first offer lapses and the job comes back.
    await stamp(first, await LAPSED_AT());
    expect((await waitlistItem())?.waitlist).toMatchObject({
      open_seats: 2,
      live_offer_count: 1,
    });
  });

  /**
   * Two events, each offer sent two days before its session: five days from
   * either stamp are still ahead. The offer on the event still running is live
   * and counted; the one on the event whose session has ended is lapsed and is
   * not.
   */
  it("the dashboard stops counting an event offer once the event's session has ended", async () => {
    const running = await queue(P_EVENT_RUNNING);
    await stamp(running, new Date(runningStart.getTime() - SENT_BEFORE_SESSION_MS));
    const ended = await queue(P_EVENT_ENDED);
    await stamp(ended, new Date(endedStart.getTime() - SENT_BEFORE_SESSION_MS));

    const res = await adminUser.rpc("get_admin_dashboard");
    expect(res.error).toBeNull();
    const snapshot = adminDashboardSnapshot.parse(res.data);
    const item = (id: string) => snapshot.attention_products.find((p) => p.id === id);

    expect(item(P_EVENT_RUNNING)?.waitlist).toMatchObject({ open_seats: 2, live_offer_count: 1 });
    expect(item(P_EVENT_ENDED)?.waitlist).toMatchObject({ live_offer_count: 0 });
  });
});
