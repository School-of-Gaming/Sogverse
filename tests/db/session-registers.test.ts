import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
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
  everyWeekday,
  seatFixture,
} from "./product-helpers";
import { placementPeriod } from "./seat-rpc-results";

/**
 * A session's register is everybody placed in its group at some point during
 * it (group_placements_during), whether or not they are in the group now. Two
 * consequences are pinned here, through the writer that enforces the register
 * (record_attendance accepts a mark only for somebody on it) and the document
 * the client places registers from (the gedu feed's `placements`):
 *
 *   - a member who moved from one group to another is on the OLD group's
 *     sessions from before the move and not on the NEW group's;
 *   - a member placed while a session was under way is on that session's
 *     register, and not on the one before it.
 *
 * Every seat and placement is written straight into the tables at instants
 * read from the database's own session start, because the subject is the
 * readers, and no writer dates a period in the past.
 */

const PRODUCT = "00000000-0000-0000-0000-0000000006f0";
const GROUP_A = "00000000-0000-0000-0000-0000000006f1";
const GROUP_B = "00000000-0000-0000-0000-0000000006f2";

const DB_NOW = await dbNow();
const day = (offset: number) => utcDayOffset(DB_NOW, offset);

const HOUR = 3_600_000;
const MINUTE = 60_000;

describe("a session's register follows placement periods", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;

  /** The instant a group's session on a date starts, as the database places it. */
  async function sessionStart(groupId: string, date: string): Promise<Date> {
    const { data, error } = await admin.rpc("group_session_starts_at", {
      p_group_id: groupId,
      p_session_date: date,
    });
    if (error) {
      throw new Error(`group_session_starts_at failed: ${error.message}`);
    }
    return new Date(data);
  }

  async function mark(groupId: string, date: string, participantId: string) {
    return adminAuth.rpc("record_attendance", {
      p_group_id: groupId,
      p_session_date: date,
      p_participant_id: participantId,
      p_status: "present",
    });
  }

  /** Places a seat in a group over [startedAt, endedAt), written as fixture. */
  async function place(
    seatId: string,
    groupId: string,
    startedAt: Date,
    endedAt: Date | null,
  ) {
    const { error } = await admin.from("seat_placements").insert({
      seat_id: seatId,
      group_id: groupId,
      product_id: PRODUCT,
      started_at: startedAt.toISOString(),
      start_cause: "regrouped",
      ended_at: endedAt?.toISOString() ?? null,
      end_cause: endedAt === null ? null : "regrouped",
    });
    if (error) throw new Error(`placement fixture failed: ${error.message}`);
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );

    // A daily club, an hour long at noon UTC, running for a month already.
    await createTestProduct({
      id: PRODUCT,
      startDate: day(-30),
      timezone: "UTC",
      slots: everyWeekday("12:00", 60),
    });
    await admin.from("product_groups").insert([
      { id: GROUP_A, product_id: PRODUCT, name: "Registers A" },
      { id: GROUP_B, product_id: PRODUCT, name: "Registers B" },
    ]);
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [PRODUCT]);
  });

  it("keeps a member who moved on the old group's earlier sessions, and off the new group's", async () => {
    // GAMER held a seat from twenty days ago: in group A until five days ago,
    // in group B since.
    const moved = new Date((await sessionStart(GROUP_A, day(-5))).getTime() - 2 * HOUR);
    const { seatId } = await seatFixture(admin, {
      productId: PRODUCT,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      startedAt: new Date((await sessionStart(GROUP_A, day(-20))).getTime() - HOUR).toISOString(),
    });
    const placedInA = new Date((await sessionStart(GROUP_A, day(-20))).getTime() - HOUR);
    await place(seatId, GROUP_A, placedInA, moved);
    await place(seatId, GROUP_B, moved, null);

    // Ten days ago they were in A: A's register has them, B's does not.
    expect((await mark(GROUP_A, day(-10), TEST_IDS.GAMER)).error).toBeNull();
    expect((await mark(GROUP_B, day(-10), TEST_IDS.GAMER)).error?.code).toBe("42501");

    // Yesterday they were in B: the other way round.
    expect((await mark(GROUP_B, day(-1), TEST_IDS.GAMER)).error).toBeNull();
    expect((await mark(GROUP_A, day(-1), TEST_IDS.GAMER)).error?.code).toBe("42501");

    // The feed both groups' pages render carries both periods, the ended one
    // included, so the client places the same registers.
    const { data, error } = await adminAuth.rpc("get_gedu_group_feed", {
      p_group_id: GROUP_A,
    });
    expect(error).toBeNull();
    const feed = z
      .object({
        roster: z.array(z.object({ participant_id: z.string() })),
        placements: z.array(placementPeriod),
      })
      .parse(data);
    // Group A's roster is the group now, which no longer holds them ...
    expect(feed.roster).toEqual([]);
    // ... while its placements still do.
    expect(feed.placements).toEqual([
      expect.objectContaining({
        participant_id: TEST_IDS.GAMER,
        started_at: expect.any(String),
        ended_at: expect.any(String),
      }),
    ]);
  });

  it("counts a member placed while a session was under way for that session", async () => {
    // GAMER_2 is placed in A a quarter of an hour into yesterday's session.
    const start = await sessionStart(GROUP_A, day(-1));
    const placedAt = new Date(start.getTime() + 15 * MINUTE);
    const { seatId } = await seatFixture(admin, {
      productId: PRODUCT,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
      startedAt: placedAt.toISOString(),
    });
    await place(seatId, GROUP_A, placedAt, null);

    expect((await mark(GROUP_A, day(-1), TEST_IDS.GAMER_2)).error).toBeNull();
    // The session before it had ended before they arrived.
    expect((await mark(GROUP_A, day(-2), TEST_IDS.GAMER_2)).error?.code).toBe("42501");
  });
});
