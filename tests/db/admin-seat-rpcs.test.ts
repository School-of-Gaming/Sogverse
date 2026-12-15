import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  waitlistEntryFixture,
} from "./product-helpers";
import { enrolled, kindOnly } from "./seat-rpc-results";

/**
 * `admin_enroll_participant`, `admin_remove_seat` and
 * `admin_remove_waitlist_entry` — the RPCs the admin comp-enroll and un-enroll
 * routes call with the admin's own session.
 *
 * The role gate itself is covered fixture-free by the spine's role × RPC matrix.
 * What needs fixtures — and therefore lives here — is the product-membership
 * check that stops an id from another product being removed through the wrong
 * URL, the parent resolution, and the two refusals keyed off the subscription
 * rather than the product type — enrollment refuses a *paid* consumer club (the
 * one seat that needs a subscription this RPC cannot create), and removal
 * refuses only a live subscription, so ending the seat can never leave one
 * billing. "Live" means live: a family_subscriptions row whose status is
 * anything but `cancelled`. A dunning-dead row must not refuse, because removal
 * is the only exit a seat behind one has.
 *
 * Product UUIDs 5c8-5ca (see the product-helpers allocation registry).
 */

const CAMP = "00000000-0000-0000-0000-0000000005c8";
const CLUB = "00000000-0000-0000-0000-0000000005c9";
const FREE_CLUB = "00000000-0000-0000-0000-0000000005ca";

describe("admin seat RPCs", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;

  async function clearSeats() {
    await admin
      .from("waitlist_entries")
      .delete()
      .in("product_id", [CAMP, CLUB, FREE_CLUB]);
    await eraseEnrollments(admin, (q) =>
      q.in("product_id", [CAMP, CLUB, FREE_CLUB]),
    );
  }

  /** The seats a gamer has had on a product, read past RLS. */
  async function seatsOn(productId: string, gamerId: string) {
    const { data } = await admin
      .from("seats")
      .select("id, ended_at, end_cause")
      .eq("product_id", productId)
      .eq("participant_id", gamerId);
    return data ?? [];
  }

  async function seatRow(seatId: string) {
    const { data } = await admin
      .from("seats")
      .select("ended_at, end_cause, ended_by")
      .eq("id", seatId)
      .maybeSingle();
    return data;
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );

    await deleteTestProducts(admin, [CAMP, CLUB, FREE_CLUB]);
    await createTestProduct({
      id: CAMP,
      productType: "camp",
      seatCount: null,
      startDate: "2099-06-01",
      endDate: "2099-06-05",
    });
    await createTestProduct({
      id: CLUB,
      productType: "consumer_club",
      seatCount: null,
    });
    // The shape the subscription-keyed refusal allows: a consumer club billed
    // free. It has no subscription behind any seat, so neither RPC has
    // anything to protect.
    await createTestProduct({
      id: FREE_CLUB,
      productType: "consumer_club",
      billingMode: "free",
      seatCount: null,
    });
  });

  beforeEach(clearSeats);
  afterAll(async () => {
    await deleteTestProducts(admin, [CAMP, CLUB, FREE_CLUB]);
  });

  describe("admin_enroll_participant", () => {
    it("starts a seat in a new enrollment and resolves the customer from the parent link", async () => {
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CAMP,
        p_participant_id: TEST_IDS.GAMER,
      });

      expect(error).toBeNull();
      const result = enrolled.parse(data);
      expect(result.customer_id).toBe(TEST_IDS.CUSTOMER);

      const { data: row } = await admin
        .from("seats")
        .select(
          "enrollment_id, customer_id, participant_id, product_id, ended_at, start_cause, started_by",
        )
        .eq("id", result.seat_id)
        .single();

      expect(row).toEqual({
        enrollment_id: result.enrollment_id,
        customer_id: TEST_IDS.CUSTOMER,
        participant_id: TEST_IDS.GAMER,
        product_id: CAMP,
        ended_at: null,
        start_cause: "admin_enrolled",
        started_by: TEST_IDS.ADMIN,
      });
    });

    it("refuses a PAID consumer club — the seat there needs a subscription", async () => {
      // The refusal is the pair (consumer_club, paid), not the type: that is
      // the only combination whose seat cannot exist without a Stripe
      // subscription, and comp-enrollment has no way to create one.
      const { error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CLUB,
        p_participant_id: TEST_IDS.GAMER,
      });

      expect(error?.code).toBe("23514");
      expect(await seatsOn(CLUB, TEST_IDS.GAMER)).toEqual([]);
    });

    it("enrolls onto a FREE consumer club, exactly like a free camp or event", async () => {
      // The other half of the same rule. Refusing on the product type alone
      // would make comp-enrollment impossible on a whole
      // product shape for no reason a free event does not share.
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: FREE_CLUB,
        p_participant_id: TEST_IDS.GAMER,
      });

      expect(error).toBeNull();
      const result = enrolled.parse(data);
      expect(result.customer_id).toBe(TEST_IDS.CUSTOMER);

      const { data: row } = await admin
        .from("seats")
        .select("ended_at, product_id")
        .eq("id", result.seat_id)
        .single();
      expect(row).toEqual({ ended_at: null, product_id: FREE_CLUB });
    });

    it("refuses an unknown product", async () => {
      const { error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: "00000000-0000-0000-0000-00000000dead",
        p_participant_id: TEST_IDS.GAMER,
      });

      expect(error?.code).toBe("P0002");
    });

    it("refuses a gamer with no linked parent", async () => {
      // The admin account has no parent_gamer row, which is the same shape as an
      // orphaned gamer: there is no customer to attribute the seat to.
      const { error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CAMP,
        p_participant_id: TEST_IDS.ADMIN,
      });

      expect(error?.code).toBe("23514");
    });

    it("refuses a second enrollment of the same gamer", async () => {
      await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CAMP,
        p_participant_id: TEST_IDS.GAMER,
      });

      const { error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CAMP,
        p_participant_id: TEST_IDS.GAMER,
      });

      // The one-open-seat-per-enrollment index is the source of truth, not a
      // re-check in the body — so the refusal is a constraint violation, and
      // it is race-free.
      expect(error?.code).toBe("23505");
      expect(await seatsOn(CAMP, TEST_IDS.GAMER)).toHaveLength(1);
    });

    it("refuses a gamer waiting on the product's waitlist", async () => {
      await waitlistEntryFixture(admin, {
        productId: CAMP,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
      });

      const { error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CAMP,
        p_participant_id: TEST_IDS.GAMER,
      });

      expect(error?.code).toBe("23505");
      expect(await seatsOn(CAMP, TEST_IDS.GAMER)).toEqual([]);
    });
  });

  describe("admin_remove_seat", () => {
    async function seatTheGamer(): Promise<string> {
      const { data } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CAMP,
        p_participant_id: TEST_IDS.GAMER,
      });
      return enrolled.parse(data).seat_id;
    }

    it("ends the seat, keeping it, names the admin, and reports what it removed", async () => {
      const seatId = await seatTheGamer();

      const { data, error } = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: CAMP,
        p_seat_id: seatId,
      });

      expect(error).toBeNull();
      expect(data).toEqual({
        kind: "cancelled",
        product_id: CAMP,
        stripe_subscription_id: null,
        reason: "admin_removed",
      });

      expect(await seatRow(seatId)).toMatchObject({
        end_cause: "admin_removed",
        ended_by: TEST_IDS.ADMIN,
      });
      expect((await seatRow(seatId))?.ended_at).not.toBeNull();
    });

    it("refuses a seat that is not on the named product", async () => {
      const seatId = await seatTheGamer();

      // The whole reason the product id is a parameter: without the pair check,
      // this call would end a seat belonging to another product.
      const { error } = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: CLUB,
        p_seat_id: seatId,
      });

      expect(error?.code).toBe("P0002");
      expect((await seatRow(seatId))?.ended_at).toBeNull();
    });

    it("refuses an unknown seat, a waitlist entry's id among them", async () => {
      const entryId = await waitlistEntryFixture(admin, {
        productId: CAMP,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
      });
      for (const id of ["00000000-0000-0000-0000-00000000dead", entryId]) {
        const { error } = await adminAuth.rpc("admin_remove_seat", {
          p_product_id: CAMP,
          p_seat_id: id,
        });
        expect(error?.code).toBe("P0002");
      }
    });

    it("removes a seat from a free consumer club", async () => {
      // A free enrollment has no parent-facing cancel — there is no
      // subscription to cancel — so admin removal is the only exit, and a
      // hard-capped free club could otherwise never free a seat.
      const { data } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: FREE_CLUB,
        p_participant_id: TEST_IDS.GAMER,
      });
      const seatId = enrolled.parse(data).seat_id;

      const { error } = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: FREE_CLUB,
        p_seat_id: seatId,
      });

      expect(error).toBeNull();
      expect((await seatRow(seatId))?.end_cause).toBe("admin_removed");
    });

    /** Seats the gamer and hangs a subscription row in `status` off the seat. */
    async function seatWithSubscription(status: string): Promise<string> {
      const seatId = await seatTheGamer();
      const { error } = await admin.from("family_subscriptions").insert({
        seat_id: seatId,
        customer_id: TEST_IDS.CUSTOMER,
        stripe_subscription_id: `sub_admin_rpc_${status}`,
        stripe_customer_id: `cus_admin_rpc_${status}`,
        currency: "eur",
        status,
      });
      expect(error).toBeNull();
      return seatId;
    }

    it("refuses a seat with a live Stripe subscription", async () => {
      // This is the ONLY thing standing between an admin and an end, on every
      // product type — no product-type check shadows it. The failure mode it
      // prevents is a subscription that keeps billing behind an ended seat.
      const seatId = await seatWithSubscription("active");

      const { error } = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: CAMP,
        p_seat_id: seatId,
      });

      expect(error?.code).toBe("55000");
      expect((await seatRow(seatId))?.ended_at).toBeNull();
    });

    it("still refuses a past_due subscription — Stripe has not given up on it", async () => {
      // "Live" is "status is not cancelled", and past_due is the value most
      // likely to be mistaken for dead. Stripe is still retrying it and it can
      // recover.
      const seatId = await seatWithSubscription("past_due");

      const { error } = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: CAMP,
        p_seat_id: seatId,
      });

      expect(error?.code).toBe("55000");
      expect((await seatRow(seatId))?.ended_at).toBeNull();
    });

    it("removes a seat whose subscription is cancelled", async () => {
      // When Stripe exhausts dunning it moves the subscription to `unpaid`,
      // which we store as `cancelled`, and it never fires
      // subscription.deleted — so the row survives with nothing left to bill.
      // Removal is the only exit such a seat has.
      const seatId = await seatWithSubscription("cancelled");

      const { data, error } = await adminAuth.rpc("admin_remove_seat", {
        p_product_id: CAMP,
        p_seat_id: seatId,
      });

      expect(error).toBeNull();
      expect(kindOnly.parse(data).kind).toBe("cancelled");
      expect((await seatRow(seatId))?.end_cause).toBe("admin_removed");
      const { data: sub } = await admin
        .from("family_subscriptions")
        .select("status, ended_at")
        .eq("seat_id", seatId)
        .single();
      expect(sub?.status).toBe("cancelled");
      expect(sub?.ended_at).not.toBeNull();
    });
  });

  describe("admin_remove_waitlist_entry", () => {
    async function queueTheGamer(): Promise<string> {
      return waitlistEntryFixture(admin, {
        productId: CAMP,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
      });
    }

    async function entryExists(id: string) {
      const { data } = await admin
        .from("waitlist_entries")
        .select("id")
        .eq("id", id)
        .maybeSingle();
      return data !== null;
    }

    it("deletes the entry: a place in line keeps no history", async () => {
      const entryId = await queueTheGamer();

      const { data, error } = await adminAuth.rpc("admin_remove_waitlist_entry", {
        p_product_id: CAMP,
        p_waitlist_entry_id: entryId,
      });

      expect(error).toBeNull();
      expect(data).toEqual({
        kind: "removed",
        waitlist_entry_id: entryId,
        product_id: CAMP,
      });
      expect(await entryExists(entryId)).toBe(false);
    });

    it("refuses an entry that is not on the named product, and a seat's id", async () => {
      const entryId = await queueTheGamer();
      const { error } = await adminAuth.rpc("admin_remove_waitlist_entry", {
        p_product_id: FREE_CLUB,
        p_waitlist_entry_id: entryId,
      });
      expect(error?.code).toBe("P0002");
      expect(await entryExists(entryId)).toBe(true);

      const { data } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: CAMP,
        p_participant_id: TEST_IDS.GAMER_2,
      });
      const seat = await adminAuth.rpc("admin_remove_waitlist_entry", {
        p_product_id: CAMP,
        p_waitlist_entry_id: enrolled.parse(data).seat_id,
      });
      expect(seat.error?.code).toBe("P0002");
    });
  });
});
