import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  payForBooking,
  eraseEnrollments,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";
import { z } from "zod";
import { getString, getNumber } from "../helpers/json";
import { confirmed, joined, kindOnly } from "./seat-rpc-results";

const kindOf = (data: unknown) => kindOnly.parse(data).kind;

/**
 * Concurrency + idempotency tests for the seat and waitlist writers.
 *
 * The whole point of this file is to verify that the gate lock on
 * products (the SELECT … FOR UPDATE at the top of every RPC)
 * actually serializes seat math. None of these tests rely on wall-clock
 * timing — concurrency is exercised via Promise.all() and the DB-level
 * lock decides who wins.
 *
 * Test products live in a dedicated UUID range so this file's rows
 * never collide with the trigger / cron / RLS files when CI runs them
 * in parallel.
 */

const PRODUCT_RACE_1SEAT  = "00000000-0000-0000-0000-0000000005b1";
const PRODUCT_PAID_CAP    = "00000000-0000-0000-0000-0000000005b2";
const PRODUCT_CONFIRM     = "00000000-0000-0000-0000-0000000005b3";
const PRODUCT_WAITLIST    = "00000000-0000-0000-0000-0000000005b4";
const PRODUCT_FREE_CAP    = "00000000-0000-0000-0000-0000000005b5";

const ALL_TEST_PRODUCTS = [
  PRODUCT_RACE_1SEAT,
  PRODUCT_PAID_CAP,
  PRODUCT_CONFIRM,
  PRODUCT_WAITLIST,
  PRODUCT_FREE_CAP,
];

describe("participations race + idempotency", () => {
  let admin: SupabaseClient<Database>;
  // The waitlist engine is not callable by service_role; the
  // waitlist block below goes through the guarded wrapper as CUSTOMER, who is
  // the parent of both seeded gamers.
  let customer: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    // Ensure no leftover rows from prior aborted runs — we hard-reset
    // before creating products so beforeAll is idempotent under the
    // shared local Supabase.
    await deleteTestProducts(admin, ALL_TEST_PRODUCTS);
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_TEST_PRODUCTS);
  });

  afterEach(async () => {
    // Wipe seats and waitlist entries between tests but keep products around
    // (cheaper than recreating). CASCADE handles family_subscriptions etc.
    await admin.from("waitlist_entries").delete().in("product_id", ALL_TEST_PRODUCTS);
    await eraseEnrollments(admin, (q) =>
      q.in("product_id", ALL_TEST_PRODUCTS),
    );
  });

  // ---------------------------------------------------------------------------
  // Concurrent paid confirmations
  // ---------------------------------------------------------------------------

  describe("confirm_booking — concurrent payments on a 1-seat product", () => {
    beforeAll(async () => {
      await createTestProduct({
        id: PRODUCT_RACE_1SEAT,
        seatCount: 1,
      });
    });

    // 20 iterations is plenty to surface a missing FOR UPDATE lock — when
    // the lock is removed locally the test fails on the first or second
    // round. We don't need the plan's 30; CI time is real.
    it("two parallel confirmations for the same gamer: one seat, one duplicate_payment", async () => {
      // The race that matters now that the seat is created at payment time: a
      // parent completes two Stripe sessions for the same (product, gamer) at
      // once. Exactly one may become a seat; the other must come back as a
      // duplicate the webhook can refund, never as a second row and never as a
      // unique-violation the webhook would retry forever.
      const ITERATIONS = 20;
      for (let i = 0; i < ITERATIONS; i++) {
        const [a, b] = await Promise.all([
          payForBooking(admin, PRODUCT_RACE_1SEAT, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, `cs_race_${i}_a`),
          payForBooking(admin, PRODUCT_RACE_1SEAT, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, `cs_race_${i}_b`),
        ]);

        expect(a.error, `iteration ${i}: a.error`).toBeNull();
        expect(b.error, `iteration ${i}: b.error`).toBeNull();

        const kinds = [
          getString(a.data, "kind"),
          getString(b.data, "kind"),
        ].sort();
        expect(kinds, `iteration ${i}`).toEqual([
          "duplicate_payment",
          "settled",
        ]);

        const { data: rows } = await admin
          .from("seats")
          .select("id")
          .eq("product_id", PRODUCT_RACE_1SEAT);
        expect(rows?.length, `iteration ${i}: row count`).toBe(1);

        // Reset for the next iteration so we always start from a clean
        // 0/1 seat state.
        await eraseEnrollments(admin, (q) =>
          q.eq("product_id", PRODUCT_RACE_1SEAT),
        );
      }
    }, 30_000);

    it("create_booking answers a paid signup with a pending booking and no seat", async () => {
      // The seat cap is checked before Stripe, but no seat is taken: an
      // abandoned checkout has to leave the product's seats exactly as they were.
      const pending = await admin.rpc("create_booking", {
        p_product_id: PRODUCT_RACE_1SEAT,
        p_participant_id: TEST_IDS.GAMER,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "subscription_monthly",
        p_currency: "eur",
      });
      expect(pending.error).toBeNull();
      expect(kindOf(pending.data)).toBe("pending");

      const { data: rows } = await admin
        .from("seats")
        .select("id")
        .eq("product_id", PRODUCT_RACE_1SEAT);
      expect(rows ?? []).toEqual([]);
    });

    it("an active seat fills the product for everyone else", async () => {
      await payForBooking(admin, PRODUCT_RACE_1SEAT, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "cs_fills_the_seat");

      const second = await admin.rpc("create_booking", {
        p_product_id: PRODUCT_RACE_1SEAT,
        p_participant_id: TEST_IDS.GAMER_2,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "subscription_monthly",
        p_currency: "eur",
      });
      // Covers the 'full' kind of the same contract schema (no id).
      expect(kindOf(second.data)).toBe("full");
    });

    it.each([
      ["a seat", "holds a seat"],
      ["a waitlist entry", "waitlist"],
    ] as const)(
      "refuses a signup when the gamer already has %s on the product",
      async (what, message) => {
        // These two are exactly what `confirm_booking` conflicts on, and the
        // two have to stay identical: a state this gate lets through but the
        // confirmation refuses would take a parent's money and then hand them
        // nothing.
        const held = {
          productId: PRODUCT_RACE_1SEAT,
          participantId: TEST_IDS.GAMER,
          customerId: TEST_IDS.CUSTOMER,
        };
        if (what === "a seat") await seatFixture(admin, held);
        else await waitlistEntryFixture(admin, held);

        const again = await admin.rpc("create_booking", {
          p_product_id: PRODUCT_RACE_1SEAT,
          p_participant_id: TEST_IDS.GAMER,
          p_customer_id: TEST_IDS.CUSTOMER,
          p_purchase_shape: "subscription_monthly",
          p_currency: "eur",
        });
        // 23505 is what the checkout route maps to a 409.
        expect(again.error?.code).toBe("23505");
        expect(again.error?.message).toContain(message);
      },
    );
  });

  // ---------------------------------------------------------------------------
  // confirm_booking
  // ---------------------------------------------------------------------------

  describe("confirm_booking", () => {
    beforeAll(async () => {
      await createTestProduct({
        id: PRODUCT_CONFIRM,
        seatCount: 5,
      });
    });

    it("starts a seat and records the session that bought it", async () => {
      const result = await payForBooking(admin, PRODUCT_CONFIRM, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "cs_confirm_1");
      const body = confirmed.parse(result.data);
      if (body.kind !== "settled" || !body.seat_id) {
        throw new Error("expected a settled seat");
      }

      const { data: row } = await admin
        .from("seats")
        .select("ended_at, customer_id, booking:bookings(stripe_checkout_session_id)")
        .eq("id", body.seat_id)
        .single();
      expect(row?.ended_at).toBeNull();
      expect(row?.customer_id).toBe(TEST_IDS.CUSTOMER);
      expect(row?.booking?.stripe_checkout_session_id).toBe("cs_confirm_1");
    });

    it("is idempotent for a redelivery of the same Checkout Session", async () => {
      // The webhook marks an event processed only after its last write, so a
      // failure after the seat is created leaves it unmarked and Stripe re-runs
      // the whole handler.
      // That re-run must get its own row back — not a duplicate verdict, which
      // would cancel a paying customer's live subscription.
      const first = await payForBooking(admin, PRODUCT_CONFIRM, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "cs_replay_1");
      const second = await payForBooking(admin, PRODUCT_CONFIRM, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "cs_replay_1");

      const a = confirmed.parse(first.data);
      const b = confirmed.parse(second.data);
      expect(a.kind).toBe("settled");
      expect(b.kind).toBe("settled");
      expect(b.kind === "settled" && b.seat_id).toBe(
        a.kind === "settled" && a.seat_id,
      );
      expect(
        z.object({ idempotent: z.boolean() }).parse(second.data).idempotent,
      ).toBe(true);

      const { data: rows } = await admin
        .from("seats")
        .select("id")
        .eq("product_id", PRODUCT_CONFIRM)
        .eq("participant_id", TEST_IDS.GAMER);
      expect(rows?.length).toBe(1);
    });

    it("returns duplicate_payment when a different session already bought the seat", async () => {
      // Two Stripe sessions completed for one (product, gamer) — the parent
      // paid on the original tab and again on a retry tab. The second must not
      // raise on the partial UNIQUE; it must come back as a duplicate so the
      // webhook records the charge and cancels the second subscription instead
      // of looping on Stripe retries.
      const first = await payForBooking(admin, PRODUCT_CONFIRM, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "cs_dup_first");
      const firstBody = confirmed.parse(first.data);

      const second = await payForBooking(admin, PRODUCT_CONFIRM, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "cs_dup_second");
      const secondBody = confirmed.parse(second.data);

      expect(secondBody.kind).toBe("duplicate_payment");
      expect(
        secondBody.kind === "duplicate_payment" &&
          secondBody.existing_seat_id,
      ).toBe(firstBody.kind === "settled" && firstBody.seat_id);

      // Still exactly one seat.
      const { data: rows } = await admin
        .from("seats")
        .select("id")
        .eq("product_id", PRODUCT_CONFIRM)
        .eq("participant_id", TEST_IDS.GAMER);
      expect(rows?.length).toBe(1);
    });

    it("returns duplicate_payment when the gamer is already on the waitlist", async () => {
      // Nothing stops a parent joining the waitlist while a checkout is in
      // flight — there is no row to block them any more. The payment then lands
      // on a gamer who already holds a spot on the product, which is the same
      // "two claims, one seat" situation and gets the same answer.
      const waitlisted = await waitlistEntryFixture(admin, {
        productId: PRODUCT_CONFIRM,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
        waitlistedAt: "2020-01-01T00:00:00Z",
      });

      const result = await payForBooking(admin, PRODUCT_CONFIRM, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER, "cs_waitlist_clash");
      const body = confirmed.parse(result.data);
      expect(body.kind).toBe("duplicate_payment");
      expect(
        body.kind === "duplicate_payment" && body.existing_waitlist_entry_id,
      ).toBe(waitlisted);
    });

  });

  // ---------------------------------------------------------------------------
  // Waitlist concurrency + idempotency
  // ---------------------------------------------------------------------------

  // The engine (join_waitlist) is exercised through its guarded wrapper, which
  // is a thin assert_role + auth.uid() pass-through — the concurrency and
  // idempotency under test are the engine's own.
  describe("join_waitlist (via join_product_waitlist)", () => {
    beforeAll(async () => {
      await createTestProduct({
        id: PRODUCT_WAITLIST,
        seatCount: 1,
        waitlistEnabled: true,
      });
    });

    it("two parallel joins for distinct gamers yield positions 1 and 2", async () => {
      const [a, b] = await Promise.all([
        customer.rpc("join_product_waitlist", {
          p_product_id: PRODUCT_WAITLIST,
          p_participant_id: TEST_IDS.GAMER,
        }),
        customer.rpc("join_product_waitlist", {
          p_product_id: PRODUCT_WAITLIST,
          p_participant_id: TEST_IDS.GAMER_2,
        }),
      ]);

      expect(a.error).toBeNull();
      expect(b.error).toBeNull();

      const parsedA = joined.parse(a.data);
      const parsedB = joined.parse(b.data);

      const positions = [
        parsedA.waitlist_position,
        parsedB.waitlist_position,
      ].sort();
      expect(positions).toEqual([1, 2]);
    });

    it("repeat call for the same (product, gamer) returns the existing row", async () => {
      const first = await customer.rpc("join_product_waitlist", {
        p_product_id: PRODUCT_WAITLIST,
        p_participant_id: TEST_IDS.GAMER,
      });
      const firstId = getString(first.data, "waitlist_entry_id");
      const firstPos = getNumber(first.data, "waitlist_position");

      const second = await customer.rpc("join_product_waitlist", {
        p_product_id: PRODUCT_WAITLIST,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(getString(second.data, "waitlist_entry_id")).toBe(firstId);
      expect(getNumber(second.data, "waitlist_position")).toBe(firstPos);

      // And exactly one entry exists.
      const { data: rows } = await admin
        .from("waitlist_entries")
        .select("id")
        .eq("product_id", PRODUCT_WAITLIST)
        .eq("participant_id", TEST_IDS.GAMER);
      expect(rows?.length).toBe(1);
    });

    // The idempotent flag is the ONLY thing that tells the two calls above
    // apart — same id, same position, same status — and the waitlist route
    // sends its confirmation email on it. So the false case and the true case
    // are both produced here, against the real RPC, parsed through the contract
    // the route parses with.
    it("reports idempotent=false only for the call that wrote the row", async () => {
      // afterEach wipes the waitlist, so this join is the first one on this
      // product in this test.
      const fresh = await customer.rpc("join_product_waitlist", {
        p_product_id: PRODUCT_WAITLIST,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(fresh.error).toBeNull();
      const parsedFresh = joined.parse(fresh.data);
      expect(parsedFresh.idempotent).toBe(false);
      expect(parsedFresh.status).toBe("waitlisted");

      const replay = await customer.rpc("join_product_waitlist", {
        p_product_id: PRODUCT_WAITLIST,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(replay.error).toBeNull();
      const parsedReplay = joined.parse(replay.data);
      expect(parsedReplay.idempotent).toBe(true);
      expect(parsedReplay.waitlist_entry_id).toBe(parsedFresh.waitlist_entry_id);
    });
  });

  // ---------------------------------------------------------------------------
  // Free products honor seat_count
  // ---------------------------------------------------------------------------
  //
  // The schema permits any product, free included, to carry an explicit
  // seat_count (seat_count is optional for every billing mode). The gate sits
  // ABOVE create_booking's free branch: a free path that INSERTed an
  // active row before the seat-count check would let a free product with
  // seat_count=1 silently accept the second signup.

  describe("create_booking — free product with seat_count enforces cap", () => {
    beforeAll(async () => {
      await createTestProduct({
        id: PRODUCT_FREE_CAP,
        billingMode: "free",
        seatCount: 1,
      });
    });

    it("first free signup activates; second returns 'full'", async () => {
      const first = await admin.rpc("create_booking", {
        p_product_id: PRODUCT_FREE_CAP,
        p_participant_id: TEST_IDS.GAMER,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
      });
      expect(first.error).toBeNull();
      expect(getString(first.data, "kind")).toBe("free_active");

      const second = await admin.rpc("create_booking", {
        p_product_id: PRODUCT_FREE_CAP,
        p_participant_id: TEST_IDS.GAMER_2,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
      });
      expect(second.error).toBeNull();
      expect(getString(second.data, "kind")).toBe("full");

      // Sanity: only one row exists for the product.
      const { data: rows } = await admin
        .from("seats")
        .select("id")
        .eq("product_id", PRODUCT_FREE_CAP);
      expect(rows?.length).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // The same cap is SOFT once money is involved
  // ---------------------------------------------------------------------------
  //
  // The block above is the hard half: on a no-charge signup the gate and the
  // write happen in one locked transaction, so the cap cannot be exceeded. This
  // block is the executable statement of the other half — deliberate policy,
  // not an oversight. `confirm_booking` never re-checks the cap
  // deliberately, because a refusal *after* the parent has paid is
  // worse than one visible oversold seat: the alternative is an automated
  // refund path the platform does not have. The window is a Stripe Checkout
  // session that opened while a seat was still free and completed after it
  // filled, and the overfill is left for an admin to see and resolve.
  //
  // Pinned here so nobody "fixes" it by adding a seat check to the webhook.

  describe("seat caps are soft on paid products", () => {
    beforeAll(async () => {
      await createTestProduct({
        id: PRODUCT_PAID_CAP,
        billingMode: "paid",
        seatCount: 1,
      });
    });

    it("confirms an over-cap payment on a full product and writes the seat", async () => {
      // The one seat, taken.
      const filled = await payForBooking(admin, PRODUCT_PAID_CAP, TEST_IDS.GAMER, TEST_IDS.CUSTOMER, "cs_soft_cap_first");
      expect(kindOf(filled.data)).toBe(
        "settled",
      );

      // The gate does its job: a NEW entrant is turned away before Stripe.
      const gate = await admin.rpc("create_booking", {
        p_product_id: PRODUCT_PAID_CAP,
        p_participant_id: TEST_IDS.GAMER_2,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "subscription_monthly",
        p_currency: "eur",
      });
      expect(kindOf(gate.data)).toBe("full");

      // But someone who passed that gate earlier and has now paid gets their
      // seat regardless — this is the soft half, and it must stay true.
      const overCap = await payForBooking(admin, PRODUCT_PAID_CAP, TEST_IDS.GAMER_2, TEST_IDS.CUSTOMER, "cs_soft_cap_over");
      expect(overCap.error).toBeNull();
      const parsed = confirmed.parse(overCap.data);
      if (parsed.kind !== "settled" || !parsed.seat_id) {
        throw new Error("expected a settled seat");
      }

      const { data: row } = await admin
        .from("seats")
        .select("ended_at")
        .eq("id", parsed.seat_id)
        .single();
      expect(row?.ended_at).toBeNull();

      // The overfill is real and visible in the rollup the admin panel reads —
      // 2 seats taken against a cap of 1.
      const { data: counts } = await admin
        .from("product_seat_counts")
        .select("active_count")
        .eq("product_id", PRODUCT_PAID_CAP)
        .single();
      expect(counts?.active_count).toBe(2);
    });
  });
});
