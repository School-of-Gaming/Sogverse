import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import { syncSeatPauseRpcResult } from "@/services/enrollments/enrollments.contracts";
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
 * (`group_placements_during`). A paused seat still holds its place.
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
  let gamer: SupabaseClient<Database>;
  let customer2: SupabaseClient<Database>;
  /** The database's clock when the test's seat was written. */
  let now: Date;
  let seatId: string;
  let seatStartedAt: string;

  beforeAll(async () => {
    admin = createAdminTestClient();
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

    it("is read by its own family and an admin, and written by nobody signed in", async () => {
      await insertPause({ started_at: at(now, -5 * DAY) });
      const own = await gamer.from("seat_pauses").select("id").eq("seat_id", seatId);
      expect(own.error).toBeNull();
      expect(own.data).toHaveLength(1);
      const other = await customer2.from("seat_pauses").select("id").eq("seat_id", seatId);
      expect(other.data).toEqual([]);

      const written = await gamer
        .from("seat_pauses")
        .insert({ seat_id: seatId, started_at: at(now, -DAY) });
      expect(written.error?.code).toBe("42501");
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
});
