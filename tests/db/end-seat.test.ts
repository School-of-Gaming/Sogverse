import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { z } from "zod";
import { callServiceRoleRpcRaw, createAdminTestClient } from "./helpers";
import { TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";

/**
 * A seat ends instead of disappearing: end_seat, the delete guard that keeps a
 * seat from being deleted outside an erasure, erase_enrollments, and the
 * terminal state an ended subscription row is held in.
 *
 * Own UUID suffix (…05c2, registered in product-helpers.ts) so rows never
 * collide with another db test file when CI runs the suite in parallel.
 */

const PRODUCT = "00000000-0000-0000-0000-0000000005c2";
const GROUP = "00000000-0000-0000-0000-0000000015c2";

/** What `_test_seat_held_once_ended` saw inside its own transaction. */
const watcherAnswer = z.object({
  transaction_began_at: z.string(),
  ended_at: z.string(),
  held: z.boolean(),
  held_seats: z.number(),
});

describe("end_seat", () => {
  let admin: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    await deleteTestProducts(admin, [PRODUCT]);
    await createTestProduct({ id: PRODUCT, seatCount: 5 });
    const { error } = await admin
      .from("product_groups")
      .insert({ id: GROUP, product_id: PRODUCT, name: "Cohort End" });
    expect(error).toBeNull();
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [PRODUCT]);
  });

  afterEach(async () => {
    await admin.from("waitlist_entries").delete().eq("product_id", PRODUCT);
    await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT));
  });

  async function seat(participantId: string = TEST_IDS.GAMER) {
    return seatFixture(admin, {
      productId: PRODUCT,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
      groupId: GROUP,
    });
  }

  async function subscribe(seatId: string, subId: string) {
    const { error } = await admin.from("family_subscriptions").insert({
      customer_id: TEST_IDS.CUSTOMER,
      seat_id: seatId,
      stripe_subscription_id: subId,
      stripe_customer_id: "cus_end_test",
      stripe_price_id: "price_end_test",
      currency: "eur",
      status: "active",
    });
    expect(error).toBeNull();
  }

  async function readSeat(id: string) {
    const { data } = await admin
      .from("seats")
      .select("ended_at, end_cause, ended_by")
      .eq("id", id)
      .maybeSingle();
    return data;
  }

  async function readPlacements(seatId: string) {
    const { data } = await admin
      .from("seat_placements")
      .select("group_id, ended_at, end_cause, ended_by")
      .eq("seat_id", seatId);
    return data ?? [];
  }

  async function readSub(subId: string) {
    const { data } = await admin
      .from("family_subscriptions")
      .select("status, ended_at")
      .eq("stripe_subscription_id", subId)
      .maybeSingle();
    return data;
  }

  function end(
    id: string,
    cause: "subscription_cancelled" | "admin_removed",
    actorId?: string,
  ) {
    return admin.rpc("end_seat", {
      p_seat_id: id,
      p_cause: cause,
      ...(actorId === undefined ? {} : { p_actor_id: actorId }),
    });
  }

  it("ends a held seat and its placement at one instant, keeps both, and ends its subscription", async () => {
    const { seatId } = await seat();
    await subscribe(seatId, "sub_end_test_1");

    const { data, error } = await end(seatId, "subscription_cancelled");
    expect(error).toBeNull();
    expect(data).toEqual({
      kind: "cancelled",
      product_id: PRODUCT,
      stripe_subscription_id: "sub_end_test_1",
      reason: "subscription_cancelled",
    });

    // The Stripe webhook acts for nobody, so nobody is named.
    const row = await readSeat(seatId);
    expect(row).toMatchObject({ end_cause: "subscription_cancelled", ended_by: null });
    expect(row?.ended_at).not.toBeNull();

    const placements = await readPlacements(seatId);
    expect(placements).toHaveLength(1);
    expect(placements[0]).toMatchObject({
      group_id: GROUP,
      end_cause: "seat_ended",
      ended_by: null,
    });
    expect(new Date(placements[0].ended_at!).getTime()).toBe(
      new Date(row!.ended_at!).getTime(),
    );

    const sub = await readSub("sub_end_test_1");
    expect(sub?.status).toBe("cancelled");
    expect(new Date(sub!.ended_at!).getTime()).toBe(new Date(row!.ended_at!).getTime());
  });

  it("names the actor it is given on the seat and on the placement", async () => {
    const { seatId } = await seat();
    const { error } = await end(seatId, "admin_removed", TEST_IDS.ADMIN);
    expect(error).toBeNull();

    expect((await readSeat(seatId))?.ended_by).toBe(TEST_IDS.ADMIN);
    expect((await readPlacements(seatId))[0].ended_by).toBe(TEST_IDS.ADMIN);
  });

  it("answers noop to an ended seat and to a missing one, writing nothing", async () => {
    const { seatId } = await seat();
    await end(seatId, "admin_removed");
    const before = await readSeat(seatId);

    const again = await end(seatId, "subscription_cancelled");
    expect(again.data).toEqual({ kind: "noop" });
    expect(await readSeat(seatId)).toEqual(before);

    const missing = await end(
      "00000000-0000-0000-0000-000000000ffe",
      "subscription_cancelled",
    );
    expect(missing.data).toEqual({ kind: "noop" });
  });

  it("answers noop to a waitlist entry's id: a place in line is not a seat", async () => {
    const entryId = await waitlistEntryFixture(admin, {
      productId: PRODUCT,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    });
    const { data, error } = await end(entryId, "admin_removed");
    expect(error).toBeNull();
    expect(data).toEqual({ kind: "noop" });
    const { data: entry } = await admin
      .from("waitlist_entries")
      .select("id")
      .eq("id", entryId)
      .maybeSingle();
    expect(entry).not.toBeNull();
  });

  it("lets the participant take a seat on the product again once it has ended, in the same enrollment", async () => {
    const first = await seat();
    await end(first.seatId, "subscription_cancelled");
    const second = await seat();
    expect(second.seatId).not.toBe(first.seatId);
    expect(second.enrollmentId).toBe(first.enrollmentId);
    expect((await readSeat(second.seatId))?.ended_at).toBeNull();
  });

  it("no longer holds its place to a writer whose transaction began before the end committed", async () => {
    // The end is stamped with end_seat's now(), which is later than the
    // watcher's: read against the watcher's own now() the seat would still
    // hold its place. The watcher fixture is in seed.sql.
    const held = await seat(TEST_IDS.GAMER_2);
    const { seatId } = await seat();
    const watcher = callServiceRoleRpcRaw("_test_seat_held_once_ended", {
      p_seat_id: seatId,
    });
    // Awaited below; this keeps a refusal that arrives first from going unhandled.
    void watcher.catch(() => undefined);
    expect(
      await callServiceRoleRpcRaw("_test_await_seat_watcher", { p_seat_id: seatId }),
    ).toBe(true);
    const { error } = await end(seatId, "admin_removed");
    expect(error).toBeNull();

    const seen = watcherAnswer.parse(await watcher);
    expect(new Date(seen.ended_at).getTime()).toBeGreaterThan(
      new Date(seen.transaction_began_at).getTime(),
    );
    expect(seen.held).toBe(false);
    expect(seen.held_seats).toBe(1);
    expect((await readSeat(held.seatId))?.ended_at).toBeNull();
  });

  describe("the delete guard", () => {
    it("refuses to delete a held seat or an ended one", async () => {
      const held = await seat();
      const ended = await seat(TEST_IDS.GAMER_2);
      await end(ended.seatId, "admin_removed");

      for (const id of [held.seatId, ended.seatId]) {
        const { error } = await admin.from("seats").delete().eq("id", id);
        expect(error?.code).toBe("23001");
        expect(await readSeat(id)).not.toBeNull();
      }
    });

    it("refuses the cascade from a product delete too", async () => {
      await seat();
      const { error } = await admin.from("products").delete().eq("id", PRODUCT);
      expect(error?.code).toBe("23001");
    });

    it("lets a waitlist entry go", async () => {
      const entryId = await waitlistEntryFixture(admin, {
        productId: PRODUCT,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
      });
      const { error } = await admin.from("waitlist_entries").delete().eq("id", entryId);
      expect(error).toBeNull();
    });

    it("lets an erasure delete an enrollment with all its seats, subscription and all", async () => {
      const first = await seat();
      await end(first.seatId, "subscription_cancelled");
      const second = await seat();
      await subscribe(second.seatId, "sub_end_test_erase");

      const { data, error } = await admin.rpc("erase_enrollments", {
        p_enrollment_ids: [second.enrollmentId],
      });
      expect(error).toBeNull();
      expect(data).toBe(1);
      expect(await readSeat(first.seatId)).toBeNull();
      expect(await readSeat(second.seatId)).toBeNull();
      expect(await readPlacements(second.seatId)).toEqual([]);
      expect(await readSub("sub_end_test_erase")).toBeNull();
    });
  });

  describe("an ended subscription is terminal", () => {
    it("refuses moving it off cancelled", async () => {
      const { seatId } = await seat();
      await subscribe(seatId, "sub_end_test_terminal");
      await end(seatId, "subscription_cancelled");

      const { error } = await admin
        .from("family_subscriptions")
        .update({ status: "active" })
        .eq("stripe_subscription_id", "sub_end_test_terminal");
      expect(error?.code).toBe("55000");
      expect((await readSub("sub_end_test_terminal"))?.status).toBe("cancelled");
    });

    it("leaves a cancelled row whose seat is still held updatable", async () => {
      const { seatId } = await seat();
      await subscribe(seatId, "sub_end_test_dunning");
      await admin
        .from("family_subscriptions")
        .update({ status: "cancelled" })
        .eq("stripe_subscription_id", "sub_end_test_dunning");

      const { error } = await admin
        .from("family_subscriptions")
        .update({ status: "active" })
        .eq("stripe_subscription_id", "sub_end_test_dunning");
      expect(error).toBeNull();
      expect((await readSub("sub_end_test_dunning"))?.status).toBe("active");
    });
  });
});
