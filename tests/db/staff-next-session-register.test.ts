import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  geduAssignedProduct,
  myAssignedProductRows,
} from "@/services/assignments/assignments.contracts";
import { geduAssignmentSummaries } from "@/services/gedu-sessions/gedu-sessions.contracts";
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
  seatFixture,
  sessionRunningNow,
  type TestSlot,
} from "./product-helpers";
import { seedAssignment } from "./assignment-helpers";

/**
 * The staff headcount — the count on a gedu's dashboard card and on each group
 * of their workspace — is the register of the session the Join names: the
 * group's next session, in progress or the soonest ahead not cancelled, by the
 * overlap rule attendance uses. One rule for every product, so these cases
 * differ only in what the register holds:
 *
 * - a club whose next session is a week ahead, where a gamer who leaves now is
 *   off it;
 * - a club whose session is under way, where a gamer who leaves during it is
 *   still on it, though no longer in the group now;
 * - a trial, which counts the bookings for its next date and not a later one;
 * - a run that has ended, which has no next session and counts 0.
 *
 * Each case reads all three documents that carry the count: the card's summary,
 * the card's product row and the workspace's product read.
 */

/** A club whose last session ended two hours ago, so the next is a week ahead. */
const CLUB_AHEAD = "00000000-0000-0000-0000-00000000c0a1";
const CLUB_AHEAD_GROUP = "00000000-0000-0000-0000-00000000c0a2";
/** A club whose session started twenty minutes ago and runs an hour. */
const CLUB_NOW = "00000000-0000-0000-0000-00000000c0a3";
const CLUB_NOW_GROUP = "00000000-0000-0000-0000-00000000c0a4";
/** A trial meeting every day, two hours from now. */
const TRIAL = "00000000-0000-0000-0000-00000000c0a5";
const TRIAL_GROUP = "00000000-0000-0000-0000-00000000c0a6";
/** A dated club whose run ended ten days ago. */
const ENDED = "00000000-0000-0000-0000-00000000c0a7";
const ENDED_GROUP = "00000000-0000-0000-0000-00000000c0a8";
const ALL_PRODUCTS = [CLUB_AHEAD, CLUB_NOW, TRIAL, ENDED];

describe("the staff headcount is the next session's register", () => {
  let admin: SupabaseClient<Database>;
  let geduAuth: SupabaseClient<Database>;
  let today: string;
  /** The date of CLUB_NOW's session under way. */
  let underWayDate: string;

  /** The headcount of one group, as each of the three documents states it. */
  async function headcounts(productId: string, groupId: string) {
    const summaries = await geduAuth.rpc("get_my_gedu_assignment_summaries", {
      p_epoch_date: today,
    });
    expect(summaries.error).toBeNull();
    const rows = await geduAuth.rpc("get_my_assigned_products");
    expect(rows.error).toBeNull();
    const workspace = await geduAuth.rpc("get_gedu_assigned_product", {
      p_product_id: productId,
      p_group_id: groupId,
    });
    expect(workspace.error).toBeNull();
    return {
      summary: geduAssignmentSummaries
        .parse(summaries.data)
        .find((s) => s.group_id === groupId && s.kind === "assignment")
        ?.group_participant_count,
      card: myAssignedProductRows
        .parse(rows.data)
        .find((r) => r.group_id === groupId && r.kind === "assignment")
        ?.participant_count,
      workspace: geduAssignedProduct
        .parse(workspace.data)
        .groups.find((g) => g.id === groupId)?.participant_count,
    };
  }

  function everyCount(count: number) {
    return { summary: count, card: count, workspace: count };
  }

  async function nextSessionDate(groupId: string): Promise<string | null> {
    const { data, error } = await admin.rpc("group_next_session_date", {
      p_group_id: groupId,
    });
    expect(error).toBeNull();
    return data;
  }

  async function endSeat(seatId: string): Promise<void> {
    const { error } = await admin.rpc("end_seat", {
      p_seat_id: seatId,
      p_cause: "admin_removed",
    });
    expect(error).toBeNull();
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    geduAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.GEDU.email,
      TEST_CREDENTIALS.GEDU.password,
    );
    const now = await dbNow();
    today = utcDayOffset(now, 0);
    await deleteTestProducts(admin, ALL_PRODUCTS);

    const endedAgo = await sessionRunningNow(180);
    await createTestProduct({
      id: CLUB_AHEAD,
      billingMode: "free",
      seatCount: 10,
      startDate: endedAgo.startDate,
      slots: [endedAgo.slot],
    });
    const underWay = await sessionRunningNow(20);
    underWayDate = utcDayOffset(new Date(now.getTime() - 20 * 60_000), 0);
    await createTestProduct({
      id: CLUB_NOW,
      billingMode: "free",
      seatCount: 10,
      startDate: underWay.startDate,
      slots: [underWay.slot],
    });

    // Every day, two hours from now: the next session is unambiguous and
    // still open to booking whenever this runs.
    const inTwoHours = new Date(now.getTime() + 2 * 3_600_000);
    const startTime = `${String(inTwoHours.getUTCHours()).padStart(2, "0")}:${String(
      inTwoHours.getUTCMinutes(),
    ).padStart(2, "0")}`;
    const everyDay: TestSlot[] = Array.from({ length: 7 }, (_, weekday) => ({
      weekday,
      startTime,
      durationMinutes: 60,
    }));
    await createTestProduct({
      id: TRIAL,
      productType: "trial",
      billingMode: "free",
      waitlistEnabled: false,
      seatCount: 5,
      forParents: true,
      startDate: utcDayOffset(now, -30),
      slots: everyDay,
    });

    await createTestProduct({
      id: ENDED,
      billingMode: "free",
      seatCount: 10,
      startDate: utcDayOffset(now, -60),
      endDate: utcDayOffset(now, -10),
    });

    const { error } = await admin.from("product_groups").insert([
      { id: CLUB_AHEAD_GROUP, product_id: CLUB_AHEAD, name: "Ahead" },
      { id: CLUB_NOW_GROUP, product_id: CLUB_NOW, name: "Under way" },
      { id: TRIAL_GROUP, product_id: TRIAL, name: "Trial" },
      { id: ENDED_GROUP, product_id: ENDED, name: "Over" },
    ]);
    if (error) throw new Error(`group fixture failed: ${error.message}`);
    for (const [productId, groupId] of [
      [CLUB_AHEAD, CLUB_AHEAD_GROUP],
      [CLUB_NOW, CLUB_NOW_GROUP],
      [TRIAL, TRIAL_GROUP],
      [ENDED, ENDED_GROUP],
    ] as const) {
      await seedAssignment(admin, { groupId, geduId: TEST_IDS.GEDU, productId });
    }
  });

  afterAll(async () => {
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    await admin.from("bookings").delete().in("product_id", ALL_PRODUCTS);
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  it("counts a club's gamer who leaves before the next session out", async () => {
    for (const participantId of [TEST_IDS.GAMER, TEST_IDS.GAMER_2]) {
      await seatFixture(admin, {
        productId: CLUB_AHEAD,
        groupId: CLUB_AHEAD_GROUP,
        participantId,
        customerId: TEST_IDS.CUSTOMER,
      });
    }
    expect(await headcounts(CLUB_AHEAD, CLUB_AHEAD_GROUP)).toEqual(everyCount(2));

    const leaving = await admin
      .from("seats")
      .select("id")
      .eq("product_id", CLUB_AHEAD)
      .eq("participant_id", TEST_IDS.GAMER_2)
      .single();
    expect(leaving.error).toBeNull();
    await endSeat(leaving.data!.id);

    expect(await headcounts(CLUB_AHEAD, CLUB_AHEAD_GROUP)).toEqual(everyCount(1));
  });

  it("keeps a club's gamer who leaves during the session under way on its register", async () => {
    expect(await nextSessionDate(CLUB_NOW_GROUP)).toBe(underWayDate);
    await seatFixture(admin, {
      productId: CLUB_NOW,
      groupId: CLUB_NOW_GROUP,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    });
    const leaving = await seatFixture(admin, {
      productId: CLUB_NOW,
      groupId: CLUB_NOW_GROUP,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
    });
    await endSeat(leaving.seatId);

    // The group now has one member; the session the Join names had two.
    const { data: members } = await geduAuth.rpc("get_gedu_assigned_product", {
      p_product_id: CLUB_NOW,
      p_group_id: CLUB_NOW_GROUP,
    });
    const own = geduAssignedProduct
      .parse(members)
      .groups.find((g) => g.id === CLUB_NOW_GROUP);
    expect(own?.roster).toHaveLength(1);
    expect(await headcounts(CLUB_NOW, CLUB_NOW_GROUP)).toEqual(everyCount(2));
  });

  it("counts a trial's bookings for its next date and not a later one", async () => {
    const next = await nextSessionDate(TRIAL_GROUP);
    expect(next).not.toBeNull();
    const later = utcDayOffset(new Date(`${next}T00:00:00Z`), 1);

    for (const [participantId, customerId, date] of [
      [TEST_IDS.GAMER, TEST_IDS.CUSTOMER, next!],
      [TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER, next!],
      [TEST_IDS.CUSTOMER_2, TEST_IDS.CUSTOMER_2, later],
    ] as const) {
      const { error } = await admin.rpc("create_booking", {
        p_product_id: TRIAL,
        p_participant_id: participantId,
        p_customer_id: customerId,
        p_purchase_shape: "free",
        p_currency: "eur",
        p_session_date: date,
      });
      expect(error).toBeNull();
    }

    // All three hold a place in the group now; two are booked for the next date.
    const { data: workspace } = await geduAuth.rpc("get_gedu_assigned_product", {
      p_product_id: TRIAL,
      p_group_id: TRIAL_GROUP,
    });
    const own = geduAssignedProduct
      .parse(workspace)
      .groups.find((g) => g.id === TRIAL_GROUP);
    expect(own?.roster).toHaveLength(3);
    expect(await headcounts(TRIAL, TRIAL_GROUP)).toEqual(everyCount(2));
  });

  it("counts 0 for a group with no next session", async () => {
    await seatFixture(admin, {
      productId: ENDED,
      groupId: ENDED_GROUP,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    });
    expect(await nextSessionDate(ENDED_GROUP)).toBeNull();
    expect(await headcounts(ENDED, ENDED_GROUP)).toEqual(everyCount(0));
  });
});
