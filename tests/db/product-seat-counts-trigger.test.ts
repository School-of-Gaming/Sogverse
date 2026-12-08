import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient, dbTime } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";

/**
 * The product_seat_counts rollup is the single source of truth for
 * Realtime-driven seat counters on parent surfaces (Supabase Realtime
 * filters by RLS, and seats hide other customers' rows, so we can't
 * subscribe directly).
 *
 * Every test asserts the rollup row reflects the new counts *within the
 * same statement* — the trigger is AFTER INSERT/UPDATE/DELETE so it
 * fires synchronously on the same transaction. No timing involved.
 *
 * Counts the rollup tracks:
 *   - active_count     — the seats that hold their place (is_held_seat), the
 *                        rule the seat cap is measured by
 *   - waitlist_count   — the waitlist entries
 */

const PRODUCT_TRIG = "00000000-0000-0000-0000-0000000005c1";

interface RollupRow {
  active_count: number;
  waitlist_count: number;
}

async function readRollup(
  admin: SupabaseClient<Database>,
  productId: string,
): Promise<RollupRow> {
  const { data, error } = await admin
    .from("product_seat_counts")
    .select("active_count, waitlist_count")
    .eq("product_id", productId)
    .single();
  if (error) throw new Error(`readRollup failed: ${error.message}`);
  return data;
}

describe("product_seat_counts trigger", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    await deleteTestProducts(admin, [PRODUCT_TRIG]);
    await createTestProduct({ id: PRODUCT_TRIG, seatCount: 10 });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [PRODUCT_TRIG]);
  });

  beforeEach(async () => {
    await admin.from("waitlist_entries").delete().eq("product_id", PRODUCT_TRIG);
    await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT_TRIG));
  });

  function seat(participantId: string = TEST_IDS.GAMER) {
    return seatFixture(admin, {
      productId: PRODUCT_TRIG,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
    });
  }

  function waitlistEntry(participantId: string = TEST_IDS.GAMER) {
    return waitlistEntryFixture(admin, {
      productId: PRODUCT_TRIG,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
      waitlistedAt: "2020-01-01T00:00:00Z",
    });
  }

  it("seeds the rollup row at product creation with all-zero counts", async () => {
    // The migration's seed insert + the AFTER-INSERT-on-products
    // path both ensure a rollup row exists from the start.
    const counts = await readRollup(admin, PRODUCT_TRIG);
    expect(counts).toEqual({
      active_count: 0,
      waitlist_count: 0,
    });
  });

  it("a seat starting increments active_count", async () => {
    await seat();

    expect(await readRollup(admin, PRODUCT_TRIG)).toEqual({
      active_count: 1,
      waitlist_count: 0,
    });
  });

  it("a waitlist entry increments waitlist_count", async () => {
    await waitlistEntry();

    expect(await readRollup(admin, PRODUCT_TRIG)).toEqual({
      active_count: 0,
      waitlist_count: 1,
    });
  });

  it("a promotion swaps the count", async () => {
    // An admin promotes a waiting gamer into a seat: the entry leaves the
    // line and a seat starts.
    const entryId = await waitlistEntry();
    expect(await readRollup(admin, PRODUCT_TRIG)).toEqual({
      active_count: 0,
      waitlist_count: 1,
    });

    const { error } = await adminAuth.rpc("promote_from_waitlist", {
      p_waitlist_entry_id: entryId,
    });
    expect(error).toBeNull();

    expect(await readRollup(admin, PRODUCT_TRIG)).toEqual({
      active_count: 1,
      waitlist_count: 0,
    });
  });

  it("a seat ending drops active_count", async () => {
    const { seatId } = await seat();

    const { error } = await admin.rpc("end_seat", {
      p_seat_id: seatId,
      p_cause: "admin_removed",
    });
    expect(error).toBeNull();

    expect(await readRollup(admin, PRODUCT_TRIG)).toEqual({
      active_count: 0,
      waitlist_count: 0,
    });
  });

  it("an erased seat drops active_count", async () => {
    const { enrollmentId } = await seat();
    expect((await readRollup(admin, PRODUCT_TRIG)).active_count).toBe(1);

    await eraseEnrollments(admin, (q) => q.eq("id", enrollmentId));

    expect(await readRollup(admin, PRODUCT_TRIG)).toEqual({
      active_count: 0,
      waitlist_count: 0,
    });
  });

  it("counts a seat that holds its place but is not yet live", async () => {
    // A seat dated to start later is not live now, but it holds its place:
    // the counter is measured as the cap is, so it is counted from when it is
    // written. Written straight into the table, since no writer dates a start
    // in the future.
    const { data: enrollment, error: enrollmentError } = await admin
      .from("enrollments")
      .insert({ product_id: PRODUCT_TRIG, participant_id: TEST_IDS.GAMER })
      .select("id")
      .single();
    expect(enrollmentError).toBeNull();
    const { error } = await admin.from("seats").insert({
      enrollment_id: enrollment?.id ?? "",
      product_id: PRODUCT_TRIG,
      participant_id: TEST_IDS.GAMER,
      customer_id: TEST_IDS.CUSTOMER,
      started_at: (await dbTime(86_400_000)).toISOString(),
      start_cause: "admin_enrolled",
    });
    expect(error).toBeNull();

    expect(await readRollup(admin, PRODUCT_TRIG)).toEqual({
      active_count: 1,
      waitlist_count: 0,
    });
  });

  it("counts compose correctly across seats and entries", async () => {
    // One seat, one entry, built up mutation-by-mutation rather than as a bulk
    // insert so the AFTER-INSERT trigger fires on each row.
    await seat(TEST_IDS.GAMER);
    await waitlistEntry(TEST_IDS.GAMER_2);

    expect(await readRollup(admin, PRODUCT_TRIG)).toEqual({
      active_count: 1,
      waitlist_count: 1,
    });
  });
});
