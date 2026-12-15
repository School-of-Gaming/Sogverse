import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  dbTime,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";

/**
 * A product's seat counts are derived when read (get_product_seat_counts), and
 * the parent-facing counter hears that they may have changed from
 * product_seat_changes, a row per product the seat and waitlist triggers stamp
 * — Supabase Realtime filters by RLS, and seats hide other customers' rows, so
 * the counter cannot subscribe to them directly.
 *
 * Counts:
 *   - held_count     — the seats that hold their place now (is_held_seat), the
 *                      rule a club's seat cap is measured by
 *   - waitlist_count — the waitlist entries
 */

const PRODUCT_COUNTS = "00000000-0000-0000-0000-0000000005c1";

interface Counts {
  held_count: number;
  waitlist_count: number;
}

async function readCounts(
  client: SupabaseClient<Database>,
  productId: string,
): Promise<Counts> {
  const { data, error } = await client.rpc("get_product_seat_counts", {
    p_product_ids: [productId],
  });
  if (error) throw new Error(`readCounts failed: ${error.message}`);
  expect(data).toHaveLength(1);
  const [row] = data;
  return { held_count: row.held_count, waitlist_count: row.waitlist_count };
}

async function readChangedAt(
  client: SupabaseClient<Database>,
  productId: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("product_seat_changes")
    .select("changed_at")
    .eq("product_id", productId)
    .maybeSingle();
  if (error) throw new Error(`readChangedAt failed: ${error.message}`);
  return data?.changed_at ?? null;
}

describe("product seat counts", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    await deleteTestProducts(admin, [PRODUCT_COUNTS]);
    await createTestProduct({ id: PRODUCT_COUNTS, seatCount: 10 });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [PRODUCT_COUNTS]);
  });

  beforeEach(async () => {
    await admin.from("waitlist_entries").delete().eq("product_id", PRODUCT_COUNTS);
    await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT_COUNTS));
  });

  function seat(participantId: string = TEST_IDS.GAMER) {
    return seatFixture(admin, {
      productId: PRODUCT_COUNTS,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
    });
  }

  function waitlistEntry(participantId: string = TEST_IDS.GAMER) {
    return waitlistEntryFixture(admin, {
      productId: PRODUCT_COUNTS,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
      waitlistedAt: "2020-01-01T00:00:00Z",
    });
  }

  it("answers zeroes for a product nobody has booked, and nothing for one that does not exist", async () => {
    expect(await readCounts(admin, PRODUCT_COUNTS)).toEqual({
      held_count: 0,
      waitlist_count: 0,
    });
    const { data, error } = await admin.rpc("get_product_seat_counts", {
      p_product_ids: ["00000000-0000-0000-0000-00000000dead"],
    });
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("counts a seat starting, and stamps the change", async () => {
    const before = await readChangedAt(admin, PRODUCT_COUNTS);
    await seat();

    expect(await readCounts(admin, PRODUCT_COUNTS)).toEqual({
      held_count: 1,
      waitlist_count: 0,
    });
    const after = await readChangedAt(admin, PRODUCT_COUNTS);
    expect(after).not.toBeNull();
    expect(after).not.toEqual(before);
  });

  it("counts a waitlist entry", async () => {
    await waitlistEntry();

    expect(await readCounts(admin, PRODUCT_COUNTS)).toEqual({
      held_count: 0,
      waitlist_count: 1,
    });
  });

  it("a promotion swaps the count", async () => {
    const entryId = await waitlistEntry();
    const { error } = await adminAuth.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: entryId,
    });
    expect(error).toBeNull();

    expect(await readCounts(admin, PRODUCT_COUNTS)).toEqual({
      held_count: 1,
      waitlist_count: 0,
    });
  });

  it("a seat ending drops the count and stamps the change", async () => {
    const { seatId } = await seat();
    const before = await readChangedAt(admin, PRODUCT_COUNTS);

    const { error } = await admin.rpc("end_seat", {
      p_seat_id: seatId,
      p_cause: "admin_removed",
    });
    expect(error).toBeNull();

    expect(await readCounts(admin, PRODUCT_COUNTS)).toEqual({
      held_count: 0,
      waitlist_count: 0,
    });
    expect(await readChangedAt(admin, PRODUCT_COUNTS)).not.toEqual(before);
  });

  it("an erased seat drops the count", async () => {
    const { enrollmentId } = await seat();
    await eraseEnrollments(admin, (q) => q.eq("id", enrollmentId));

    expect(await readCounts(admin, PRODUCT_COUNTS)).toEqual({
      held_count: 0,
      waitlist_count: 0,
    });
  });

  it("counts a seat that holds its place but is not yet live, and not one whose end has passed", async () => {
    // Written straight into the table: a seat dated to start later holds its
    // place from when it is written, and one whose end has passed holds
    // nothing, with no write in between to tell a stored count so.
    const { data: enrollment, error: enrollmentError } = await admin
      .from("enrollments")
      .insert({ product_id: PRODUCT_COUNTS, participant_id: TEST_IDS.GAMER })
      .select("id")
      .single();
    expect(enrollmentError).toBeNull();
    const { error: pastError } = await admin.from("seats").insert({
      enrollment_id: enrollment?.id ?? "",
      product_id: PRODUCT_COUNTS,
      participant_id: TEST_IDS.GAMER,
      customer_id: TEST_IDS.CUSTOMER,
      started_at: (await dbTime(-2 * 3_600_000)).toISOString(),
      ended_at: (await dbTime(-3_600_000)).toISOString(),
      end_cause: "session_over",
      start_cause: "admin_enrolled",
    });
    expect(pastError).toBeNull();
    const { error } = await admin.from("seats").insert({
      enrollment_id: enrollment?.id ?? "",
      product_id: PRODUCT_COUNTS,
      participant_id: TEST_IDS.GAMER,
      customer_id: TEST_IDS.CUSTOMER,
      started_at: (await dbTime(86_400_000)).toISOString(),
      start_cause: "admin_enrolled",
    });
    expect(error).toBeNull();

    expect(await readCounts(admin, PRODUCT_COUNTS)).toEqual({
      held_count: 1,
      waitlist_count: 0,
    });
  });

  it("answers anon the same numbers as an admin", async () => {
    await seat(TEST_IDS.GAMER);
    await waitlistEntry(TEST_IDS.GAMER_2);

    const anon = createAnonTestClient();
    expect(await readCounts(anon, PRODUCT_COUNTS)).toEqual({
      held_count: 1,
      waitlist_count: 1,
    });
    expect(await readCounts(adminAuth, PRODUCT_COUNTS)).toEqual({
      held_count: 1,
      waitlist_count: 1,
    });
    expect(await readChangedAt(anon, PRODUCT_COUNTS)).toEqual(
      await readChangedAt(admin, PRODUCT_COUNTS),
    );
  });
});
