import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import {
  adminSeatPauseState,
  syncSeatPauseRpcResult,
} from "@/services/enrollments/enrollments.contracts";
import { groupPlacementEntry } from "@/services/gedu-sessions/gedu-sessions.contracts";
import { createAdminTestClient, createAuthenticatedClient, dbNow } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
} from "./product-helpers";

/**
 * A parent's pause of a club subscription is a period on the seat
 * (`seat_pauses`): its validity rules, the webhook's writer `sync_seat_pause`,
 * `end_seat` ending it with the seat, and the two questions it answers — paused
 * now, which keeps a child out of a session's room (`session_room_placements`),
 * and paused for a whole session, which leaves them off its register
 * (`group_placements_during`). A paused seat still holds its place, and is
 * still among the group's members over a session (`group_members_during`).
 *
 * Product d01, a free club with its one group d02 (registered in
 * product-helpers.ts).
 */

const CLUB = "00000000-0000-0000-0000-000000000d01";
const GROUP = "00000000-0000-0000-0000-000000000d02";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

const CHECK = "23514";
const EXCLUSION = "23P01";
const UNIQUE = "23505";

function at(base: Date, ms: number): string {
  return new Date(base.getTime() + ms).toISOString();
}

describe("seat pauses", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  let gamer: SupabaseClient<Database>;
  let customer2: SupabaseClient<Database>;
  /** The database's clock when the test's seat was written. */
  let now: Date;
  let seatId: string;
  let seatStartedAt: string;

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
    gamer = await createAuthenticatedClient(
      TEST_CREDENTIALS.GAMER.email,
      TEST_CREDENTIALS.GAMER.password,
    );
    customer2 = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER_2.email,
      TEST_CREDENTIALS.CUSTOMER_2.password,
    );
    await deleteTestProducts(admin, [CLUB]);
    await createTestProduct({
      id: CLUB,
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
    });
    const group = await admin
      .from("product_groups")
      .insert({ id: GROUP, product_id: CLUB, name: "Pause group" });
    expect(group.error).toBeNull();
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [CLUB]);
  });

  beforeEach(async () => {
    await eraseEnrollments(admin, (q) => q.eq("product_id", CLUB));
    now = await dbNow();
    seatStartedAt = at(now, -60 * DAY);
    ({ seatId } = await seatFixture(admin, {
      productId: CLUB,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: GROUP,
      startedAt: seatStartedAt,
    }));
  });

  async function insertPause(row: {
    started_at: string;
    resumes_at?: string | null;
    ended_at?: string | null;
    end_cause?: Database["public"]["Enums"]["pause_end_cause"] | null;
  }) {
    return admin
      .from("seat_pauses")
      .insert({ seat_id: seatId, ...row })
      .select("id")
      .single();
  }

  async function pauses() {
    const { data, error } = await admin
      .from("seat_pauses")
      .select("id, started_at, resumes_at, ended_at, end_cause")
      .eq("seat_id", seatId)
      .order("started_at");
    expect(error).toBeNull();
    return data ?? [];
  }

  async function sync(report: {
    pausedSince?: string;
    scheduledFor?: string;
    resumesAt?: string;
  }) {
    const { data, error } = await admin.rpc("sync_seat_pause", {
      p_seat_id: seatId,
      p_paused_since: report.pausedSince,
      p_scheduled_for: report.scheduledFor,
      p_resumes_at: report.resumesAt,
    });
    expect(error).toBeNull();
    const result = syncSeatPauseRpcResult.parse(data);
    expect(result.seat_id).toBe(seatId);
    return result.kind;
  }

  const ms = (iso: string | null) => (iso === null ? null : Date.parse(iso));

  describe("a pause is a valid period of its seat", () => {
    it("starts no earlier than its seat", async () => {
      const { error } = await insertPause({ started_at: at(now, -61 * DAY) });
      expect(error?.code).toBe(CHECK);
    });

    it("never overlaps another pause of its seat, and only one has not ended", async () => {
      const ended = await insertPause({
        started_at: at(now, -20 * DAY),
        ended_at: at(now, -10 * DAY),
        end_cause: "resumed",
      });
      expect(ended.error).toBeNull();
      const overlapping = await insertPause({ started_at: at(now, -15 * DAY) });
      expect(overlapping.error?.code).toBe(EXCLUSION);

      expect((await insertPause({ started_at: at(now, -5 * DAY) })).error).toBeNull();
      const second = await insertPause({ started_at: at(now, 5 * DAY) });
      expect(second.error?.code).toBe(UNIQUE);
    });

    it("keeps its start once started, ends once, and never ends ahead of the clock", async () => {
      const { data } = await insertPause({ started_at: at(now, -5 * DAY) });
      const id = data!.id;
      const moved = await admin
        .from("seat_pauses")
        .update({ started_at: at(now, -4 * DAY) })
        .eq("id", id);
      expect(moved.error?.code).toBe(CHECK);

      const ahead = await admin
        .from("seat_pauses")
        .update({ ended_at: at(now, DAY), end_cause: "resumed" })
        .eq("id", id);
      expect(ahead.error?.code).toBe(CHECK);

      const ended = await admin
        .from("seat_pauses")
        .update({ ended_at: at(now, -DAY), end_cause: "resumed" })
        .eq("id", id);
      expect(ended.error).toBeNull();
      const again = await admin
        .from("seat_pauses")
        .update({ ended_at: at(now, -2 * DAY) })
        .eq("id", id);
      expect(again.error?.code).toBe(CHECK);
    });

    it("resumes after it starts, and carries an end cause exactly when ended", async () => {
      expect(
        (await insertPause({ started_at: at(now, -5 * DAY), resumes_at: at(now, -5 * DAY) })).error
          ?.code,
      ).toBe(CHECK);
      expect(
        (await insertPause({ started_at: at(now, -5 * DAY), ended_at: at(now, -DAY) })).error?.code,
      ).toBe(CHECK);
      expect(
        (await insertPause({ started_at: at(now, -5 * DAY), end_cause: "resumed" })).error?.code,
      ).toBe(CHECK);
    });

    it("holds its seat's end back until the pause has ended", async () => {
      await insertPause({ started_at: at(now, -5 * DAY) });
      const ended = await admin
        .from("seats")
        .update({ ended_at: at(now, -DAY), end_cause: "admin_removed" })
        .eq("id", seatId);
      expect(ended.error?.code).toBe(CHECK);
      expect(ended.error?.message).toContain("pause");
    });

    it("is read directly by an admin alone, and written by nobody signed in", async () => {
      await insertPause({ started_at: at(now, -5 * DAY) });
      const byAdmin = await adminAuth.from("seat_pauses").select("id").eq("seat_id", seatId);
      expect(byAdmin.error).toBeNull();
      expect(byAdmin.data).toHaveLength(1);
      // The seat's own family reads no row: a family learns of a pause only
      // through the functions that tell it the sessions it covers.
      for (const client of [customer, gamer, customer2]) {
        const read = await client.from("seat_pauses").select("id").eq("seat_id", seatId);
        expect(read.error).toBeNull();
        expect(read.data).toEqual([]);
      }

      const written = await gamer
        .from("seat_pauses")
        .insert({ seat_id: seatId, started_at: at(now, -DAY) });
      expect(written.error?.code).toBe("42501");
    });

    it("is told to an admin by the seat's computed field pause_state, and NULL to anybody else", async () => {
      // Scope test for pause_state in the authorization spine.
      const gedu = await createAuthenticatedClient(
        TEST_CREDENTIALS.GEDU.email,
        TEST_CREDENTIALS.GEDU.password,
      );
      /** The seat's field as the client reads it: undefined when no row comes back. */
      async function stateAs(client: SupabaseClient<Database>) {
        const { data, error } = await client
          .from("seats")
          .select("pause_state")
          .eq("id", seatId)
          .maybeSingle();
        expect(error).toBeNull();
        return data === null ? undefined : data.pause_state;
      }
      /** The admin's answer, through the contract the admin user page parses it with. */
      async function adminState() {
        return adminSeatPauseState.parse(await stateAs(adminAuth));
      }

      expect(await adminState()).toEqual({
        paused: false,
        overdue: false,
        startsAt: null,
        firstSessionBackAt: null,
      });

      // A pause with a planned return still ahead: paused, not overdue, and the
      // first session back is the database's own answer.
      const { data: pause } = await insertPause({
        started_at: at(now, -5 * DAY),
        resumes_at: at(now, 7 * DAY),
      });
      const back = await admin.rpc("seat_first_session_back_at", { p_seat_id: seatId });
      expect(back.error).toBeNull();
      const ahead = await adminState();
      expect(ahead.paused).toBe(true);
      expect(ahead.overdue).toBe(false);
      expect(ahead.startsAt === null ? null : Date.parse(ahead.startsAt)).toBe(
        Date.parse(at(now, -5 * DAY)),
      );
      expect(
        ahead.firstSessionBackAt === null ? null : Date.parse(ahead.firstSessionBackAt),
      ).toBe(back.data === null ? null : Date.parse(back.data));

      // The paying parent and the child read the seat, and are answered NULL:
      // not theirs to ask, never "not paused".
      expect(await stateAs(customer)).toBeNull();
      expect(await stateAs(gamer)).toBeNull();
      // A gedu off the group and another family see no row, or NULL on one.
      for (const client of [gedu, customer2]) {
        expect([undefined, null]).toContain(await stateAs(client));
      }

      // The planned return a day past, the pause not ended: the restart
      // payment failed, and there is no session back to name.
      const lapsed = await admin
        .from("seat_pauses")
        .update({ resumes_at: at(now, -DAY) })
        .eq("id", pause!.id);
      expect(lapsed.error).toBeNull();
      const overdue = await adminState();
      expect(overdue.paused).toBe(true);
      expect(overdue.overdue).toBe(true);
      expect(overdue.startsAt === null ? null : Date.parse(overdue.startsAt)).toBe(
        Date.parse(at(now, -5 * DAY)),
      );
      expect(overdue.firstSessionBackAt).toBeNull();

      // The rules themselves stay the readers' own, out of a browser's reach.
      const asked = await customer.rpc("is_seat_paused", { p_seat_id: seatId });
      expect(asked.error?.code).toBe("42501");

      const ended = await admin
        .from("seat_pauses")
        .update({ ended_at: at(now, -DAY), end_cause: "resumed" })
        .eq("id", pause!.id);
      expect(ended.error).toBeNull();
      expect(await adminState()).toEqual({
        paused: false,
        overdue: false,
        startsAt: null,
        firstSessionBackAt: null,
      });
    });
  });

  describe("sync_seat_pause reconciles Stripe's report", () => {
    it("writes a pause under way once, however often the report is replayed", async () => {
      const since = at(now, -2 * DAY);
      const resumes = at(now, 20 * DAY);
      expect(await sync({ pausedSince: since, resumesAt: resumes })).toBe("started");
      expect(await sync({ pausedSince: since, resumesAt: resumes })).toBe("noop");
      const [row] = await pauses();
      expect(ms(row.started_at)).toBe(ms(since));
      expect(ms(row.resumes_at)).toBe(ms(resumes));
      expect(row.ended_at).toBeNull();
    });

    it("keeps the stored resume when a still-paused report carries none, and takes a new one", async () => {
      const resumes = at(now, -DAY);
      await insertPause({ started_at: at(now, -5 * DAY), resumes_at: resumes });
      expect(await sync({ pausedSince: at(now, -5 * DAY) })).toBe("noop");
      expect(ms((await pauses())[0].resumes_at)).toBe(ms(resumes));

      const later = at(now, 10 * DAY);
      expect(await sync({ pausedSince: at(now, -5 * DAY), resumesAt: later })).toBe(
        "resume_changed",
      );
      const [row] = await pauses();
      expect(ms(row.resumes_at)).toBe(ms(later));
      expect(ms(row.started_at)).toBe(ms(at(now, -5 * DAY)));
    });

    it("ends a pause under way when Stripe reports none, at the writer's now", async () => {
      await sync({ pausedSince: at(now, -2 * DAY) });
      const before = await dbNow();
      expect(await sync({})).toBe("resumed");
      const [row] = await pauses();
      expect(row.end_cause).toBe("resumed");
      expect(ms(row.ended_at)).toBeGreaterThanOrEqual(before.getTime() - 1000);
      expect(await sync({})).toBe("noop");
    });

    it("schedules, re-dates and removes a pause still to start, which leaves nothing", async () => {
      const from = at(now, 3 * DAY);
      const to = at(now, 10 * DAY);
      expect(await sync({ scheduledFor: from, resumesAt: to })).toBe("scheduled");
      expect(await sync({ scheduledFor: from, resumesAt: to })).toBe("noop");
      expect(await sync({ scheduledFor: at(now, 4 * DAY), resumesAt: to })).toBe("rescheduled");
      const [row] = await pauses();
      expect(ms(row.started_at)).toBe(ms(at(now, 4 * DAY)));

      expect(await sync({})).toBe("unscheduled");
      expect(await pauses()).toEqual([]);
    });

    it("takes Stripe's start when a scheduled pause is reported under way", async () => {
      const resumes = at(now, 10 * DAY);
      await sync({ scheduledFor: at(now, 3 * DAY), resumesAt: resumes });
      const since = at(now, -MINUTE);
      expect(await sync({ pausedSince: since })).toBe("started");
      const rows = await pauses();
      expect(rows).toHaveLength(1);
      expect(ms(rows[0].started_at)).toBe(ms(since));
      expect(ms(rows[0].resumes_at)).toBe(ms(resumes));
    });

    it("ends a pause under way when the report is of another pause scheduled ahead", async () => {
      await sync({ pausedSince: at(now, -5 * DAY) });
      expect(await sync({ scheduledFor: at(now, 3 * DAY), resumesAt: at(now, 6 * DAY) })).toBe(
        "resumed_and_scheduled",
      );
      const [ended, scheduled] = await pauses();
      expect(ended.end_cause).toBe("resumed");
      expect(scheduled.ended_at).toBeNull();
      expect(ms(scheduled.started_at)).toBe(ms(at(now, 3 * DAY)));
    });

    it("keeps a scheduled pause whose start has passed when Stripe still reports it scheduled", async () => {
      // We hold the pause scheduled for T; the clock has passed T, and Stripe
      // has not yet moved the subscription to paused: its report still says
      // "scheduled for T". That is the pause we hold, not a resume.
      const start = at(now, -10 * MINUTE);
      const resumes = at(now, 10 * DAY);
      await insertPause({ started_at: start, resumes_at: resumes });
      expect(await sync({ scheduledFor: start, resumesAt: resumes })).toBe("noop");
      const later = at(now, 12 * DAY);
      expect(await sync({ scheduledFor: start, resumesAt: later })).toBe("resume_changed");
      const rows = await pauses();
      expect(rows).toHaveLength(1);
      expect(rows[0].ended_at).toBeNull();
      expect(ms(rows[0].started_at)).toBe(ms(start));
      expect(ms(rows[0].resumes_at)).toBe(ms(later));
    });

    it("takes nothing from a schedule older than the pause under way", async () => {
      // Stripe moved the pause to paused a moment after its scheduled instant;
      // a late report of the schedule names the earlier instant.
      await insertPause({ started_at: at(now, -10 * MINUTE), resumes_at: at(now, 10 * DAY) });
      expect(
        await sync({ scheduledFor: at(now, -11 * MINUTE), resumesAt: at(now, 20 * DAY) }),
      ).toBe("noop");
      const [row] = await pauses();
      expect(row.ended_at).toBeNull();
      expect(ms(row.resumes_at)).toBe(ms(at(now, 10 * DAY)));
    });

    it("starts the next scheduled pause no earlier than the end of the one it ends", async () => {
      // A later schedule whose instant has itself passed: the pause under way
      // ends at the writer's clock, and the next starts there, not before.
      await insertPause({ started_at: at(now, -5 * DAY) });
      const before = await dbNow();
      expect(await sync({ scheduledFor: at(now, -DAY), resumesAt: at(now, 6 * DAY) })).toBe(
        "resumed_and_scheduled",
      );
      const [ended, next] = await pauses();
      expect(ms(ended.ended_at)).toBeGreaterThanOrEqual(before.getTime() - 1000);
      expect(ms(next.started_at)).toBe(ms(ended.ended_at));
      expect(ms(next.resumes_at)).toBe(ms(at(now, 6 * DAY)));
    });

    it("does not re-open a pause already ended on a stale report of it", async () => {
      // A delivery that read Stripe while still paused, processed after one
      // that read it after the resume and ended the pause.
      const since = at(now, -20 * DAY);
      await insertPause({
        started_at: since,
        resumes_at: at(now, -10 * DAY),
        ended_at: at(now, -10 * DAY),
        end_cause: "resumed",
      });
      expect(await sync({ pausedSince: since, resumesAt: at(now, -10 * DAY) })).toBe("noop");
      expect(await sync({ scheduledFor: since })).toBe("noop");
      expect(await pauses()).toHaveLength(1);
    });

    it("leaves a pause scheduled ahead alone on a stale report of the one before", async () => {
      const since = at(now, -20 * DAY);
      await insertPause({ started_at: since, ended_at: at(now, -10 * DAY), end_cause: "resumed" });
      await insertPause({ started_at: at(now, 3 * DAY), resumes_at: at(now, 9 * DAY) });
      expect(await sync({ pausedSince: since })).toBe("noop");
      const [, scheduled] = await pauses();
      expect(ms(scheduled.started_at)).toBe(ms(at(now, 3 * DAY)));
    });

    it("writes a second pause that took effect after the first ended", async () => {
      await insertPause({
        started_at: at(now, -55 * DAY),
        ended_at: at(now, -45 * DAY),
        end_cause: "resumed",
      });
      const since = at(now, -2 * DAY);
      expect(await sync({ pausedSince: since, resumesAt: at(now, 30 * DAY) })).toBe("started");
      const [first, second] = await pauses();
      expect(first.end_cause).toBe("resumed");
      expect(second.ended_at).toBeNull();
      expect(ms(second.started_at)).toBe(ms(since));
    });

    it("drops a planned resume not after the start, in every branch, rather than refusing", async () => {
      // Scheduled ahead: written, and re-dated.
      expect(await sync({ scheduledFor: at(now, 3 * DAY), resumesAt: at(now, 3 * DAY) })).toBe(
        "scheduled",
      );
      expect((await pauses())[0].resumes_at).toBeNull();
      expect(await sync({ scheduledFor: at(now, 4 * DAY), resumesAt: at(now, 2 * DAY) })).toBe(
        "rescheduled",
      );
      expect((await pauses())[0].resumes_at).toBeNull();

      // Under way: a resume at its start changes nothing.
      expect(await sync({ pausedSince: at(now, -DAY), resumesAt: at(now, 5 * DAY) })).toBe(
        "started",
      );
      expect(await sync({ pausedSince: at(now, -DAY), resumesAt: at(now, -DAY) })).toBe("noop");
      expect(ms((await pauses())[0].resumes_at)).toBe(ms(at(now, 5 * DAY)));

      // Ended and another scheduled: the new one's resume before its start.
      expect(await sync({ scheduledFor: at(now, 3 * DAY), resumesAt: at(now, 2 * DAY) })).toBe(
        "resumed_and_scheduled",
      );
      const rows = await pauses();
      expect(rows).toHaveLength(2);
      expect(rows[1].resumes_at).toBeNull();
    });

    it("starts a pause no earlier than its seat", async () => {
      expect(await sync({ pausedSince: at(now, -90 * DAY) })).toBe("started");
      expect(ms((await pauses())[0].started_at)).toBe(ms(seatStartedAt));
    });

    it("refuses a report that is both under way and scheduled", async () => {
      const { error } = await admin.rpc("sync_seat_pause", {
        p_seat_id: seatId,
        p_paused_since: at(now, -DAY),
        p_scheduled_for: at(now, DAY),
      });
      expect(error?.code).toBe("22023");
    });

    it("writes nothing for a seat that has ended", async () => {
      const ended = await admin.rpc("end_seat", { p_seat_id: seatId, p_cause: "admin_removed" });
      expect(ended.error).toBeNull();
      expect(await sync({ pausedSince: at(now, -DAY) })).toBe("noop");
      expect(await pauses()).toEqual([]);
    });
  });

  describe("end_seat takes the pause with the seat", () => {
    it("ends a pause under way at the seat's end", async () => {
      await sync({ pausedSince: at(now, -2 * DAY) });
      const ended = await admin.rpc("end_seat", { p_seat_id: seatId, p_cause: "admin_removed" });
      expect(ended.error).toBeNull();
      const { data: seat } = await admin
        .from("seats")
        .select("ended_at")
        .eq("id", seatId)
        .single();
      const [row] = await pauses();
      expect(row.end_cause).toBe("seat_ended");
      expect(ms(row.ended_at)).toBe(ms(seat!.ended_at));
    });

    it("deletes a pause still to start", async () => {
      await sync({ scheduledFor: at(now, 3 * DAY), resumesAt: at(now, 6 * DAY) });
      const ended = await admin.rpc("end_seat", { p_seat_id: seatId, p_cause: "admin_removed" });
      expect(ended.error).toBeNull();
      expect(await pauses()).toEqual([]);
    });
  });

  describe("the room admits nobody paused now", () => {
    async function admitted() {
      const { data, error } = await admin.rpc("session_room_placements", {
        p_group_id: GROUP,
        p_opens_at: at(now, -30 * MINUTE),
        p_closes_at: at(now, 30 * MINUTE),
      });
      expect(error).toBeNull();
      return (data ?? []).map((row) => row.participant_id);
    }

    it("keeps a paused child out, even with a resume planned inside the window", async () => {
      await insertPause({ started_at: at(now, -5 * DAY), resumes_at: at(now, 10 * MINUTE) });
      expect(await admitted()).toEqual([]);
    });

    it("lets them in the instant the pause has ended, mid-window", async () => {
      await insertPause({
        started_at: at(now, -5 * DAY),
        ended_at: at(now, -10 * MINUTE),
        end_cause: "resumed",
      });
      expect(await admitted()).toEqual([TEST_IDS.GAMER]);
    });

    it("admits a child whose pause is only scheduled", async () => {
      await insertPause({ started_at: at(now, DAY), resumes_at: at(now, 5 * DAY) });
      expect(await admitted()).toEqual([TEST_IDS.GAMER]);
    });
  });

  describe("the register leaves off a child paused for the whole session", () => {
    async function onRegister(startsAt: string, endsAt: string) {
      const { data, error } = await admin.rpc("group_placements_during", {
        p_group_id: GROUP,
        p_starts_at: startsAt,
        p_ends_at: endsAt,
      });
      expect(error).toBeNull();
      return (data ?? []).some((row) => row.participant_id === TEST_IDS.GAMER);
    }

    it("keeps a past session inside an ended pause off for good", async () => {
      await insertPause({
        started_at: at(now, -20 * DAY),
        ended_at: at(now, -10 * DAY),
        end_cause: "resumed",
      });
      expect(await onRegister(at(now, -15 * DAY), at(now, -15 * DAY + 60 * MINUTE))).toBe(false);
      // A session the pause starts or ends in, the child was on.
      expect(await onRegister(at(now, -20 * DAY - 30 * MINUTE), at(now, -20 * DAY + 30 * MINUTE))).toBe(true);
      expect(await onRegister(at(now, -10 * DAY - 30 * MINUTE), at(now, -10 * DAY + 30 * MINUTE))).toBe(true);
      // A session that is one instant: inside the pause, or at its end.
      expect(await onRegister(at(now, -15 * DAY), at(now, -15 * DAY))).toBe(false);
      expect(await onRegister(at(now, -10 * DAY), at(now, -10 * DAY))).toBe(true);
    });

    it("puts a session after a planned resume still ahead back on", async () => {
      await insertPause({ started_at: at(now, -5 * DAY), resumes_at: at(now, 2 * DAY) });
      expect(await onRegister(at(now, DAY), at(now, DAY + 60 * MINUTE))).toBe(false);
      expect(await onRegister(at(now, 3 * DAY), at(now, 3 * DAY + 60 * MINUTE))).toBe(true);
    });

    it("keeps every session off once a planned resume passed with the pause still on", async () => {
      await insertPause({ started_at: at(now, -5 * DAY), resumes_at: at(now, -2 * DAY) });
      expect(await onRegister(at(now, -DAY), at(now, -DAY + 60 * MINUTE))).toBe(false);
      expect(await onRegister(at(now, 5 * DAY), at(now, 5 * DAY + 60 * MINUTE))).toBe(false);
    });

    it("leaves off the sessions a scheduled pause will cover", async () => {
      await insertPause({ started_at: at(now, DAY), resumes_at: at(now, 5 * DAY) });
      expect(await onRegister(at(now, 2 * DAY), at(now, 2 * DAY + 60 * MINUTE))).toBe(false);
      expect(await onRegister(at(now, 6 * DAY), at(now, 6 * DAY + 60 * MINUTE))).toBe(true);
    });
  });

  describe("the group's membership over a session keeps a paused child", () => {
    type Window = [string, string];

    async function seatsBy(fn: "group_members_during" | "group_placements_during", [startsAt, endsAt]: Window) {
      const { data, error } = await admin.rpc(fn, {
        p_group_id: GROUP,
        p_starts_at: startsAt,
        p_ends_at: endsAt,
      });
      expect(error).toBeNull();
      return (data ?? []).map((row) => `${row.seat_id}/${row.participant_id}`).sort();
    }

    const member = () => `${seatId}/${TEST_IDS.GAMER}`;

    it("returns a seat paused for the whole session, which the register leaves off", async () => {
      await insertPause({ started_at: at(now, -5 * DAY), resumes_at: at(now, 10 * DAY) });
      const session: Window = [at(now, DAY), at(now, DAY + 60 * MINUTE)];
      expect(await seatsBy("group_members_during", session)).toEqual([member()]);
      expect(await seatsBy("group_placements_during", session)).toEqual([]);
    });

    it("leaves out a placement that ended before the session, as the register does", async () => {
      const ended = await admin.rpc("end_seat", { p_seat_id: seatId, p_cause: "admin_removed" });
      expect(ended.error).toBeNull();
      const later: Window = [at(now, DAY), at(now, DAY + 60 * MINUTE)];
      expect(await seatsBy("group_members_during", later)).toEqual([]);
      expect(await seatsBy("group_placements_during", later)).toEqual([]);
      // A session before the placement started is in neither.
      const before: Window = [at(now, -70 * DAY), at(now, -70 * DAY + 60 * MINUTE)];
      expect(await seatsBy("group_members_during", before)).toEqual([]);
      expect(await seatsBy("group_placements_during", before)).toEqual([]);
    });

    it("is the register exactly, plus the seats paused throughout", async () => {
      await insertPause({
        started_at: at(now, -20 * DAY),
        ended_at: at(now, -10 * DAY),
        end_cause: "resumed",
      });
      const sessions: Window[] = [
        [at(now, -15 * DAY), at(now, -15 * DAY + 60 * MINUTE)], // inside the pause
        [at(now, -20 * DAY - 30 * MINUTE), at(now, -20 * DAY + 30 * MINUTE)], // the pause starts in it
        [at(now, -10 * DAY), at(now, -10 * DAY)], // one instant, at the pause's end
        [at(now, -5 * DAY), at(now, -5 * DAY + 60 * MINUTE)], // after the pause
      ];
      for (const session of sessions) {
        const members = await seatsBy("group_members_during", session);
        const register = await seatsBy("group_placements_during", session);
        const { data: paused, error } = await admin.rpc("seat_paused_throughout", {
          p_seat_id: seatId,
          p_starts_at: session[0],
          p_ends_at: session[1],
        });
        expect(error).toBeNull();
        expect(members).toEqual([member()]);
        expect(register).toEqual(paused ? [] : members);
      }
    });
  });

  it("still counts a paused seat toward the product's capacity", async () => {
    await insertPause({ started_at: at(now, -5 * DAY) });
    const { data, error } = await admin.rpc("get_product_seat_counts", {
      p_product_ids: [CLUB],
    });
    expect(error).toBeNull();
    expect(data?.[0].held_count).toBe(1);
  });

  it("hands each placement's seat's pauses to the session document with their effective end", async () => {
    await insertPause({
      started_at: at(now, -20 * DAY),
      ended_at: at(now, -10 * DAY),
      end_cause: "resumed",
    });
    await insertPause({ started_at: at(now, DAY), resumes_at: at(now, 5 * DAY) });
    const { data, error } = await admin.rpc("group_placements_document", { p_group_id: GROUP });
    expect(error).toBeNull();
    const [placement] = z.array(groupPlacementEntry).parse(data);
    // An ended pause ends where it ended; one not ended at its planned resume
    // while that is ahead.
    expect(placement.pauses.map((p) => [ms(p.started_at), ms(p.until)])).toEqual([
      [ms(at(now, -20 * DAY)), ms(at(now, -10 * DAY))],
      [ms(at(now, DAY)), ms(at(now, 5 * DAY))],
    ]);
  });

  it("gives a pause with no end in sight no until in the session document", async () => {
    // Planned to resume, but the resume passed without the pause ending.
    await insertPause({ started_at: at(now, -5 * DAY), resumes_at: at(now, -2 * DAY) });
    const { data, error } = await admin.rpc("group_placements_document", { p_group_id: GROUP });
    expect(error).toBeNull();
    const [placement] = z.array(groupPlacementEntry).parse(data);
    expect(placement.pauses.map((p) => [ms(p.started_at), p.until])).toEqual([
      [ms(at(now, -5 * DAY)), null],
    ]);
  });

  describe("a planned resume just passed is still on time for two hours", () => {
    const HOUR = 60 * MINUTE;

    async function untilOf() {
      const { data, error } = await admin.rpc("group_placements_document", { p_group_id: GROUP });
      expect(error).toBeNull();
      const [placement] = z.array(groupPlacementEntry).parse(data);
      return placement.pauses.map((p) => ms(p.until));
    }

    async function onRegister(startsAt: string, endsAt: string) {
      const { data, error } = await admin.rpc("group_placements_during", {
        p_group_id: GROUP,
        p_starts_at: startsAt,
        p_ends_at: endsAt,
      });
      expect(error).toBeNull();
      return (data ?? []).some((row) => row.participant_id === TEST_IDS.GAMER);
    }

    it("ends the pause at its planned resume inside the grace, and puts sessions after it back", async () => {
      // A minute inside the grace by the database's clock now.
      const fresh = await dbNow();
      const resumes = at(fresh, -2 * HOUR + MINUTE);
      await insertPause({ started_at: at(fresh, -5 * DAY), resumes_at: resumes });
      expect(await untilOf()).toEqual([ms(resumes)]);
      expect(await onRegister(at(fresh, DAY), at(fresh, DAY + HOUR))).toBe(true);
      // Still paused now: the room waits for the pause to end.
      const { data: paused } = await admin.rpc("is_seat_paused", { p_seat_id: seatId });
      expect(paused).toBe(true);
    });

    it("reads no end in sight once the grace has run out", async () => {
      const fresh = await dbNow();
      await insertPause({
        started_at: at(fresh, -5 * DAY),
        resumes_at: at(fresh, -2 * HOUR - 1000),
      });
      expect(await untilOf()).toEqual([null]);
      expect(await onRegister(at(fresh, DAY), at(fresh, DAY + HOUR))).toBe(false);
    });
  });
});
