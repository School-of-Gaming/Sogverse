import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAuthenticatedClient,
  dbNow,
} from "./helpers";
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
 * ends their place. A trial seat holds its date's whole day, so a booked gamer
 * is in from the lead-in, and one whose day ended inside a window — a session
 * running past midnight — keeps that window's tail. A seat still open, a
 * club's, is unchanged.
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
  /** The UTC date of the trial's session running now, and its start. */
  let sessionDate: string;
  let trialStartedAt: Date;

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
    // The trial meets every day for an hour, today's session having started
    // up to twenty minutes ago but never before today's UTC midnight, so the
    // seat of today's date holds its day for the whole session.
    const now = await dbNow();
    const minutesToday = now.getUTCHours() * 60 + now.getUTCMinutes();
    trialStartedAt = new Date(
      Date.parse(now.toISOString().slice(0, 16) + ":00.000Z") -
        Math.min(20, minutesToday) * MINUTE,
    );
    sessionDate = trialStartedAt.toISOString().slice(0, 10);
    await createTestProduct({
      id: TRIAL,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      startDate: running.startDate,
      slots: Array.from({ length: 7 }, (_, weekday) => ({
        weekday,
        startTime: trialStartedAt.toISOString().slice(11, 16),
        durationMinutes: 60,
      })),
    });
    const groups = await admin.from("product_groups").insert([
      { id: CLUB_GROUP, product_id: CLUB, name: "Club group" },
      { id: TRIAL_GROUP, product_id: TRIAL, name: "Trial group" },
    ]);
    expect(groups.error).toBeNull();
  });

  afterAll(async () => {
    await admin
      .from("chat_channels")
      .delete()
      .in("group_id", [CLUB_GROUP, TRIAL_GROUP]);
    await admin
      .from("voice_zones")
      .delete()
      .in("group_id", [CLUB_GROUP, TRIAL_GROUP]);
    await deleteTestProducts(admin, [CLUB, TRIAL]);
  });

  beforeEach(async () => {
    await admin
      .from("chat_channels")
      .delete()
      .in("group_id", [CLUB_GROUP, TRIAL_GROUP]);
    await admin
      .from("voice_zones")
      .delete()
      .in("group_id", [CLUB_GROUP, TRIAL_GROUP]);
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
   * A trial seat for `date`, holding that UTC day, placed in the trial's group
   * for the same period, written straight into the tables, as a booking or an
   * admin's enrolment ahead of the day writes it.
   */
  async function trialSeat(participantId: string, date: string) {
    const { data: enrollment } = await admin
      .from("enrollments")
      .insert({ product_id: TRIAL, participant_id: participantId })
      .select("id")
      .single();
    const startsAt = `${date}T00:00:00.000Z`;
    const endsAt = new Date(Date.parse(startsAt) + 1440 * MINUTE).toISOString();
    const { data: seat, error } = await admin
      .from("seats")
      .insert({
        enrollment_id: enrollment!.id,
        product_id: TRIAL,
        participant_id: participantId,
        customer_id: TEST_IDS.CUSTOMER,
        session_date: date,
        started_at: startsAt,
        ended_at: endsAt,
        end_cause: "session_over",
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
      ended_at: endsAt,
      end_cause: "seat_ended",
    });
    expect(placed.error).toBeNull();
    return { seatId: seat!.id, endsAt };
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
      const channel = await gamer.rpc("ensure_chat_channel", {
        p_group_id: CLUB_GROUP,
      });
      expect(channel.error).toBeNull();
      const channelId = channel.data![0].id;

      // Before: both are in.
      expect(
        (await gamer2.rpc("is_voice_group_member", { p_group_id: CLUB_GROUP }))
          .data,
      ).toBe(true);
      expect(
        (
          await gamer2
            .from("voice_zones")
            .select("id")
            .eq("group_id", CLUB_GROUP)
        ).data,
      ).toHaveLength(1);
      expect(
        (
          await gamer2.rpc("is_chat_channel_member", {
            p_channel_id: channelId,
          })
        ).data,
      ).toBe(true);

      const ended = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: CLUB,
        p_seat_id: removed.seatId,
      });
      expect(ended.error).toBeNull();

      // After: the removed gamer is out of every surface, at once.
      expect(
        (await gamer2.rpc("is_voice_group_member", { p_group_id: CLUB_GROUP }))
          .data,
      ).toBe(false);
      expect(
        (
          await gamer2
            .from("voice_zones")
            .select("id")
            .eq("group_id", CLUB_GROUP)
        ).data,
      ).toEqual([]);
      expect(
        (
          await gamer2.rpc("is_chat_channel_member", {
            p_channel_id: channelId,
          })
        ).data,
      ).toBe(false);
      expect(
        (await gamer2.from("chat_channels").select("id").eq("id", channelId))
          .data,
      ).toEqual([]);
      const post = await gamer2.rpc("send_chat_message", {
        p_id: crypto.randomUUID(),
        p_channel_id: channelId,
        p_body: "still here?",
      });
      expect(post.error?.code).toBe(FORBIDDEN);
      const roster = await adminAuth.rpc("get_chat_channel_roster", {
        p_channel_id: channelId,
      });
      expect(roster.error).toBeNull();
      expect(JSON.stringify(roster.data)).not.toContain(TEST_IDS.GAMER_2);

      // The club gamer whose seat is still open is unchanged.
      expect(
        (await gamer.rpc("is_voice_group_member", { p_group_id: CLUB_GROUP }))
          .data,
      ).toBe(true);
      expect(
        (
          await gamer
            .from("voice_zones")
            .select("id")
            .eq("group_id", CLUB_GROUP)
        ).data,
      ).toHaveLength(1);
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
      const windows = await admin.rpc("group_open_session_windows", {
        p_group_id: CLUB_GROUP,
      });
      expect(windows.error).toBeNull();
      const feedback = await gamer2.rpc("is_placed_in_planned_session_window", {
        p_group_id: CLUB_GROUP,
        p_opens_at: windows.data![0].opens_at,
      });
      expect(feedback.data).toBe(true);
    });
  });

  describe("a trial", () => {
    it("admits the gamers booked for the date to its room and chat, and drops one removed", async () => {
      // The session runs an hour from trialStartedAt: its window opens five
      // minutes before it and closes five after it.
      const opensAt = at(trialStartedAt, -5);
      const closesAt = at(trialStartedAt, 65);
      await trialSeat(TEST_IDS.GAMER, sessionDate);
      const removed = await trialSeat(TEST_IDS.GAMER_2, sessionDate);
      const ended = await admin.rpc("end_seat", {
        p_seat_id: removed.seatId,
        p_cause: "admin_removed",
      });
      expect(ended.error).toBeNull();

      expect(await admitted(TRIAL_GROUP, opensAt, closesAt)).toEqual([
        TEST_IDS.GAMER,
      ]);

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

      expect(
        (await gamer.rpc("is_chat_channel_member", { p_channel_id: channelId }))
          .data,
      ).toBe(true);
      const posted = await gamer.rpc("send_chat_message", {
        p_id: crypto.randomUUID(),
        p_channel_id: channelId,
        p_body: "good game",
      });
      expect(posted.error).toBeNull();

      expect(
        (
          await gamer2.rpc("is_chat_channel_member", {
            p_channel_id: channelId,
          })
        ).data,
      ).toBe(false);
      const refused = await gamer2.rpc("send_chat_message", {
        p_id: crypto.randomUUID(),
        p_channel_id: channelId,
        p_body: "me too",
      });
      expect(refused.error?.code).toBe(FORBIDDEN);
    });

    it("keeps a gamer whose day ended inside a window to its close, as a session past midnight runs", async () => {
      const today = (await dbNow()).toISOString().slice(0, 10);
      const yesterday = new Date(
        Date.parse(`${today}T00:00:00Z`) - 1440 * MINUTE,
      )
        .toISOString()
        .slice(0, 10);
      const seat = await trialSeat(TEST_IDS.GAMER, yesterday);
      const midnight = new Date(seat.endsAt);

      // A window straddling the midnight the seat's day ended at.
      expect(
        await admitted(TRIAL_GROUP, at(midnight, -30), at(midnight, 30)),
      ).toEqual([TEST_IDS.GAMER]);
      // A window opening after that midnight is the next day's.
      expect(
        await admitted(TRIAL_GROUP, at(midnight, 5), at(midnight, 65)),
      ).toEqual([]);
    });
  });
});
