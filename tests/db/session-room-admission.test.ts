import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient, dbNow } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
  sessionRunningNow,
} from "./product-helpers";

/**
 * Who a session's room admits now (`session_room_placements`): the voice
 * room, its zones and its chat let a seat-holder go at the instant someone
 * ends their place, while a trial seat whose session ran its course keeps
 * the window's tail and a booked one is in from the lead-in. A seat still
 * open, a club's, is unchanged.
 */

const CLUB = "00000000-0000-0000-0000-0000000073c1";
const CLUB_GROUP = "00000000-0000-0000-0000-0000000073c2";
const TRIAL = "00000000-0000-0000-0000-0000000073c3";
const TRIAL_GROUP = "00000000-0000-0000-0000-0000000073c4";
const FORBIDDEN = "42501";

const MINUTE = 60_000;

function at(base: Date, minutes: number): string {
  return new Date(base.getTime() + minutes * MINUTE).toISOString();
}

describe("a session's room admits who is placed in it now", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let gamer: SupabaseClient<Database>;
  let gamer2: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    gamer = await createAuthenticatedClient(
      TEST_CREDENTIALS.GAMER.email,
      TEST_CREDENTIALS.GAMER.password,
    );
    gamer2 = await createAuthenticatedClient(
      TEST_CREDENTIALS.GAMER_2.email,
      TEST_CREDENTIALS.GAMER_2.password,
    );

    await deleteTestProducts(admin, [CLUB, TRIAL]);
    // The club's session started twenty minutes ago and runs an hour, so its
    // window is open for the whole file.
    const running = await sessionRunningNow(20);
    await createTestProduct({
      id: CLUB,
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      startDate: running.startDate,
      slots: [running.slot],
    });
    await createTestProduct({
      id: TRIAL,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      startDate: running.startDate,
      slots: [running.slot],
    });
    const groups = await admin.from("product_groups").insert([
      { id: CLUB_GROUP, product_id: CLUB, name: "Club group" },
      { id: TRIAL_GROUP, product_id: TRIAL, name: "Trial group" },
    ]);
    expect(groups.error).toBeNull();
  });

  afterAll(async () => {
    await admin.from("chat_channels").delete().in("group_id", [CLUB_GROUP, TRIAL_GROUP]);
    await admin.from("voice_zones").delete().in("group_id", [CLUB_GROUP, TRIAL_GROUP]);
    await deleteTestProducts(admin, [CLUB, TRIAL]);
  });

  beforeEach(async () => {
    await admin.from("chat_channels").delete().in("group_id", [CLUB_GROUP, TRIAL_GROUP]);
    await admin.from("voice_zones").delete().in("group_id", [CLUB_GROUP, TRIAL_GROUP]);
    await eraseEnrollments(admin, (q) => q.in("product_id", [CLUB, TRIAL]));
  });

  /** The participants the room of `[opensAt, closesAt)` on `groupId` admits now. */
  async function admitted(groupId: string, opensAt: string, closesAt: string) {
    const { data, error } = await admin.rpc("session_room_placements", {
      p_group_id: groupId,
      p_opens_at: opensAt,
      p_closes_at: closesAt,
    });
    expect(error).toBeNull();
    return (data ?? []).map((row) => row.participant_id).sort();
  }

  /**
   * A trial seat for the session `[startsAt, endsAt)`, placed in the trial's
   * group for the same period, written straight into the tables: no writer
   * dates a seat in the past. `removedAt` brings the end forward, as an
   * admin removing the gamer during the session does.
   */
  async function trialSeat(
    participantId: string,
    startsAt: string,
    endsAt: string,
    removedAt?: string,
  ) {
    const { data: enrollment } = await admin
      .from("enrollments")
      .insert({ product_id: TRIAL, participant_id: participantId })
      .select("id")
      .single();
    const end = removedAt ?? endsAt;
    const { data: seat, error } = await admin
      .from("seats")
      .insert({
        enrollment_id: enrollment!.id,
        product_id: TRIAL,
        participant_id: participantId,
        customer_id: TEST_IDS.CUSTOMER,
        started_at: startsAt,
        ended_at: end,
        end_cause: removedAt === undefined ? "session_over" : "admin_removed",
        start_cause: "booked",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    const placed = await admin.from("seat_placements").insert({
      seat_id: seat!.id,
      group_id: TRIAL_GROUP,
      product_id: TRIAL,
      started_at: startsAt,
      start_cause: "with_seat",
      ended_at: end,
      end_cause: "seat_ended",
    });
    expect(placed.error).toBeNull();
  }

  describe("an admin removing a club gamer mid-session", () => {
    it("cuts them from voice, the zones and the chat at once, and leaves the others in", async () => {
      const now = await dbNow();
      await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        groupId: CLUB_GROUP,
        startedAt: at(now, -60),
      });
      const removed = await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
        groupId: CLUB_GROUP,
        startedAt: at(now, -60),
      });
      const zone = await admin.from("voice_zones").insert({
        group_id: CLUB_GROUP,
        name: "Build zone",
        icon: "ghost",
        color: "12",
        created_by: TEST_IDS.ADMIN,
      });
      expect(zone.error).toBeNull();
      const channel = await gamer.rpc("ensure_chat_channel", { p_group_id: CLUB_GROUP });
      expect(channel.error).toBeNull();
      const channelId = channel.data![0].id;

      // Before: both are in.
      expect((await gamer2.rpc("is_voice_group_member", { p_group_id: CLUB_GROUP })).data).toBe(true);
      expect((await gamer2.from("voice_zones").select("id").eq("group_id", CLUB_GROUP)).data).toHaveLength(1);
      expect((await gamer2.rpc("is_chat_channel_member", { p_channel_id: channelId })).data).toBe(true);

      const ended = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: CLUB,
        p_seat_id: removed.seatId,
      });
      expect(ended.error).toBeNull();

      // After: the removed gamer is out of every surface, at once.
      expect((await gamer2.rpc("is_voice_group_member", { p_group_id: CLUB_GROUP })).data).toBe(false);
      expect((await gamer2.from("voice_zones").select("id").eq("group_id", CLUB_GROUP)).data).toEqual([]);
      expect((await gamer2.rpc("is_chat_channel_member", { p_channel_id: channelId })).data).toBe(false);
      expect((await gamer2.from("chat_channels").select("id").eq("id", channelId)).data).toEqual([]);
      const post = await gamer2.rpc("send_chat_message", {
        p_id: crypto.randomUUID(),
        p_channel_id: channelId,
        p_body: "still here?",
      });
      expect(post.error?.code).toBe(FORBIDDEN);
      const roster = await adminAuth.rpc("get_chat_channel_roster", { p_channel_id: channelId });
      expect(roster.error).toBeNull();
      expect(JSON.stringify(roster.data)).not.toContain(TEST_IDS.GAMER_2);

      // The club gamer whose seat is still open is unchanged.
      expect((await gamer.rpc("is_voice_group_member", { p_group_id: CLUB_GROUP })).data).toBe(true);
      expect((await gamer.from("voice_zones").select("id").eq("group_id", CLUB_GROUP)).data).toHaveLength(1);
      const kept = await gamer.rpc("send_chat_message", {
        p_id: crypto.randomUUID(),
        p_channel_id: channelId,
        p_body: "still here",
      });
      expect(kept.error).toBeNull();
    });

    it("keeps the feedback of a session for a gamer removed during it", async () => {
      // Feedback is about a session they were on: the register's overlap,
      // not the room's rule. Asked of the club's live window, the one the
      // feedback policies can find in the plan.
      const now = await dbNow();
      const removed = await seatFixture(admin, {
        productId: CLUB,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
        groupId: CLUB_GROUP,
        startedAt: at(now, -60),
      });
      const ended = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: CLUB,
        p_seat_id: removed.seatId,
      });
      expect(ended.error).toBeNull();
      const windows = await admin.rpc("group_open_session_windows", { p_group_id: CLUB_GROUP });
      expect(windows.error).toBeNull();
      const feedback = await gamer2.rpc("is_placed_in_planned_session_window", {
        p_group_id: CLUB_GROUP,
        p_opens_at: windows.data![0].opens_at,
      });
      expect(feedback.data).toBe(true);
    });
  });

  describe("a trial", () => {
    it("keeps a session that ran its course in its room and chat until the window closes, and drops one removed", async () => {
      const now = await dbNow();
      // A session that ended ten minutes ago; its window opened five minutes
      // before it and closed five after it, and its chat reads an hour on.
      const startsAt = at(now, -70);
      const endsAt = at(now, -10);
      const opensAt = at(now, -75);
      const closesAt = at(now, -5);
      await trialSeat(TEST_IDS.GAMER, startsAt, endsAt);
      await trialSeat(TEST_IDS.GAMER_2, startsAt, endsAt, at(now, -30));

      // While the window is open: a session that ran its course stays.
      expect(await admitted(TRIAL_GROUP, opensAt, at(now, 3))).toEqual([TEST_IDS.GAMER]);

      const channel = await admin
        .from("chat_channels")
        .insert({
          type: "group_session",
          group_id: TRIAL_GROUP,
          session_opens_at: opensAt,
          session_ends_at: closesAt,
        })
        .select("id")
        .single();
      expect(channel.error).toBeNull();
      const channelId = channel.data!.id;

      expect((await gamer.rpc("is_chat_channel_member", { p_channel_id: channelId })).data).toBe(true);
      const posted = await gamer.rpc("send_chat_message", {
        p_id: crypto.randomUUID(),
        p_channel_id: channelId,
        p_body: "good game",
      });
      expect(posted.error).toBeNull();

      expect((await gamer2.rpc("is_chat_channel_member", { p_channel_id: channelId })).data).toBe(false);
      const refused = await gamer2.rpc("send_chat_message", {
        p_id: crypto.randomUUID(),
        p_channel_id: channelId,
        p_body: "me too",
      });
      expect(refused.error?.code).toBe(FORBIDDEN);
    });

    it("admits a booked session from the lead-in, before its placement starts", async () => {
      const now = await dbNow();
      // The session starts in three minutes: the window opened two minutes ago.
      await trialSeat(TEST_IDS.GAMER, at(now, 3), at(now, 63));
      expect(await admitted(TRIAL_GROUP, at(now, -2), at(now, 68))).toEqual([TEST_IDS.GAMER]);
      // A window that closes before the session starts is not its room.
      expect(await admitted(TRIAL_GROUP, at(now, -10), at(now, 2))).toEqual([]);
    });
  });
});
