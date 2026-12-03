import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient, dbTime } from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseParticipations,
  insertPaidBooking,
} from "./product-helpers";
import { cancelEnrolmentRpcResult } from "@/services/participations/participations.contracts";
import {
  ParticipationsService,
  type SeatPayment,
} from "@/services/participations/participations.service";

/**
 * A parent cancelling a seat they hold: `cancel_my_enrolment` and the
 * `leaving_feedback` table it writes.
 *
 * This is the scope test the authorization spine names for the RPC, so the
 * cases that matter most prove it refuses to act on anyone else's seat — and
 * that a gamer, who is never a seat's customer, is refused like a stranger.
 * The rest pins which seats end here (everything without a live subscription)
 * and which are only reported back for the portal (a live one).
 *
 * Products 960–963 (see the product-helpers allocation registry): a free club,
 * a municipality club on an external contract, a paid club and a paid camp.
 * Both seeded gamers are children of CUSTOMER, so CUSTOMER_2 is the other
 * family throughout.
 *
 * It also pins the cancel dialog's payment split, which the parent's dashboard
 * read derives in TypeScript, to the split this RPC makes in SQL.
 */

const FREE_CLUB = "00000000-0000-0000-0000-000000000960";
const MUNI_CLUB = "00000000-0000-0000-0000-000000000961";
const PAID_CLUB = "00000000-0000-0000-0000-000000000962";
const PAID_CAMP = "00000000-0000-0000-0000-000000000963";
const PRODUCTS = [FREE_CLUB, MUNI_CLUB, PAID_CLUB, PAID_CAMP];
const FAR_FUTURE = "2099-12-31";
const MISSING = "00000000-0000-0000-0000-0000000009ff";

type FamilySubscriptionStatus = "active" | "past_due" | "cancelled" | "incomplete" | "canceling";

describe("cancel_my_enrolment", () => {
  let admin: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  let customer2: SupabaseClient<Database>;
  let gamer: SupabaseClient<Database>;
  let adminUser: SupabaseClient<Database>;
  let subCounter = 0;

  beforeAll(async () => {
    admin = createAdminTestClient();
    [customer, customer2, gamer, adminUser] = await Promise.all([
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER.email, TEST_CREDENTIALS.CUSTOMER.password),
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER_2.email, TEST_CREDENTIALS.CUSTOMER_2.password),
      createAuthenticatedClient(TEST_CREDENTIALS.GAMER.email, TEST_CREDENTIALS.GAMER.password),
      createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password),
    ]);

    await deleteTestProducts(admin, PRODUCTS);
    await createTestProduct({ id: FREE_CLUB, billingMode: "free", seatCount: 5 });
    await createTestProduct({
      id: MUNI_CLUB,
      productType: "municipality_club",
      billingMode: "external_contract",
      locationId: TEST_IDS.LOCATION_MUNICIPALITY,
      endDate: FAR_FUTURE,
      seatCount: 5,
    });
    await createTestProduct({ id: PAID_CLUB, seatCount: 5 });
    await createTestProduct({
      id: PAID_CAMP,
      productType: "camp",
      endDate: FAR_FUTURE,
      seatCount: 5,
    });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, PRODUCTS);
  });

  afterEach(async () => {
    // Feedback rows cascade with the seats they name.
    await eraseParticipations(admin, (q) => q.in("product_id", PRODUCTS));
  });

  async function seat(
    productId: string,
    status: "active" | "waitlisted" = "active",
    bookingId: string | null = null,
  ): Promise<string> {
    const { data, error } = await admin
      .from("participations")
      .insert({
        product_id: productId,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        status,
        waitlisted_at: status === "waitlisted" ? "2020-01-01T00:00:00Z" : null,
        booking_id: bookingId,
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    return data!.id;
  }

  async function subscribe(
    participationId: string,
    status: FamilySubscriptionStatus,
  ): Promise<string> {
    const subId = `sub_cancel_mine_${++subCounter}_${participationId.slice(-4)}`;
    const { error } = await admin.from("family_subscriptions").insert({
      customer_id: TEST_IDS.CUSTOMER,
      participation_id: participationId,
      stripe_subscription_id: subId,
      stripe_customer_id: "cus_cancel_mine",
      stripe_price_id: "price_cancel_mine",
      currency: "eur",
      status,
    });
    expect(error).toBeNull();
    return subId;
  }

  function cancel(
    client: SupabaseClient<Database>,
    participationId: string,
    reason?: Database["public"]["Enums"]["leaving_reason"],
    comment?: string,
  ) {
    return client.rpc("cancel_my_enrolment", {
      p_participation_id: participationId,
      p_reason: reason,
      p_comment: comment,
    });
  }

  async function readSeat(id: string) {
    const { data } = await admin
      .from("participations")
      .select("status, end_reason")
      .eq("id", id)
      .maybeSingle();
    return data;
  }

  async function readFeedback(participationId: string) {
    const { data, error } = await admin
      .from("leaving_feedback")
      .select("reason, comment, given_by")
      .eq("participation_id", participationId);
    expect(error).toBeNull();
    return data!;
  }

  // -------------------------------------------------------------------------
  // Scope
  // -------------------------------------------------------------------------

  describe("scope", () => {
    it("answers another family's seat not_found and touches nothing", async () => {
      const id = await seat(FREE_CLUB);

      const res = await cancel(customer2, id, "other", "not mine");
      expect(res.error).toBeNull();
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({ kind: "not_found" });

      expect(await readSeat(id)).toEqual({ status: "active", end_reason: null });
      expect(await readFeedback(id)).toEqual([]);
    });

    it("answers a seat that does not exist exactly as another family's", async () => {
      const res = await cancel(customer, MISSING);
      expect(res.error).toBeNull();
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({ kind: "not_found" });
    });

    it("refuses the gamer on their own seat, who never holds it as its customer", async () => {
      const id = await seat(FREE_CLUB);

      const res = await cancel(gamer, id, "lost_interest");
      expect(res.error).toBeNull();
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({ kind: "not_found" });

      expect(await readSeat(id)).toEqual({ status: "active", end_reason: null });
      expect(await readFeedback(id)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Out of scope: places in line and seats already over
  // -------------------------------------------------------------------------

  describe("seats that are not held", () => {
    it("leaves a place in line alone", async () => {
      const id = await seat(FREE_CLUB, "waitlisted");

      const res = await cancel(customer, id, "lost_interest");
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "not_active",
        status: "waitlisted",
      });

      expect(await readSeat(id)).toEqual({ status: "waitlisted", end_reason: null });
      expect(await readFeedback(id)).toEqual([]);
    });

    it("leaves an ended seat alone, keeping how it ended", async () => {
      const id = await seat(FREE_CLUB);
      const ended = await admin.rpc("end_participation", {
        p_participation_id: id,
        p_reason: "admin_removed",
      });
      expect(ended.error).toBeNull();

      const res = await cancel(customer, id, "lost_interest");
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "not_active",
        status: "ended",
      });

      expect(await readSeat(id)).toEqual({ status: "ended", end_reason: "admin_removed" });
      expect(await readFeedback(id)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // A live subscription: reported, not ended
  // -------------------------------------------------------------------------

  describe("a seat with a live subscription", () => {
    it("is left held, answered with the subscription, and the feedback is kept", async () => {
      const id = await seat(PAID_CLUB);
      const subId = await subscribe(id, "active");

      const res = await cancel(customer, id, "schedule_doesnt_fit", "  Tuesdays clash  ");
      expect(res.error).toBeNull();
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "subscription",
        stripe_subscription_id: subId,
        stripe_customer_id: "cus_cancel_mine",
        subscription_status: "active",
      });

      expect(await readSeat(id)).toEqual({ status: "active", end_reason: null });
      expect(await readFeedback(id)).toEqual([
        {
          reason: "schedule_doesnt_fit",
          comment: "Tuesdays clash",
          given_by: TEST_IDS.CUSTOMER,
        },
      ]);
    });

    it("reports a subscription already set to end with its status, so the portal opens without the cancel flow", async () => {
      const id = await seat(PAID_CLUB);
      await subscribe(id, "canceling");

      const res = await cancel(customer, id);
      const parsed = cancelEnrolmentRpcResult.parse(res.data);
      expect(parsed).toMatchObject({ kind: "subscription", subscription_status: "canceling" });
      expect(await readSeat(id)).toEqual({ status: "active", end_reason: null });
    });

    it("ends a seat whose subscription Stripe gave up on, which bills nobody", async () => {
      const id = await seat(PAID_CLUB);
      await subscribe(id, "cancelled");

      const res = await cancel(customer, id, "other");
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "ended",
        product_id: PAID_CLUB,
      });
      expect(await readSeat(id)).toEqual({ status: "ended", end_reason: "parent_left" });
    });

    it("refuses while a subscription Checkout's row has not landed, and keeps no feedback", async () => {
      const bookingId = await insertPaidBooking(admin, {
        productId: PAID_CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        checkoutSessionId: `cs_cancel_mine_${++subCounter}`,
      });
      const id = await seat(PAID_CLUB, "active", bookingId);

      const res = await cancel(customer, id, "lost_interest");
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "subscription_pending",
      });
      expect(await readSeat(id)).toEqual({ status: "active", end_reason: null });
      expect(await readFeedback(id)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Everything else ends here
  // -------------------------------------------------------------------------

  describe("a seat with nothing to cancel at Stripe", () => {
    it("ends a seat on a free product, keeping the feedback", async () => {
      const id = await seat(FREE_CLUB);

      const res = await cancel(customer, id, "lost_interest");
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "ended",
        product_id: FREE_CLUB,
      });

      expect(await readSeat(id)).toEqual({ status: "ended", end_reason: "parent_left" });
      expect(await readFeedback(id)).toEqual([
        { reason: "lost_interest", comment: null, given_by: TEST_IDS.CUSTOMER },
      ]);
    });

    it("ends a seat on a municipality contract, and writes no feedback when none was given", async () => {
      const id = await seat(MUNI_CLUB);

      const res = await cancel(customer, id);
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "ended",
        product_id: MUNI_CLUB,
      });

      expect(await readSeat(id)).toEqual({ status: "ended", end_reason: "parent_left" });
      expect(await readFeedback(id)).toEqual([]);
    });

    it("ends a seat an admin gave on a paid club", async () => {
      const id = await seat(PAID_CLUB);

      const res = await cancel(customer, id, undefined, "We found another club");
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "ended",
        product_id: PAID_CLUB,
      });

      expect(await readSeat(id)).toEqual({ status: "ended", end_reason: "parent_left" });
      expect(await readFeedback(id)).toEqual([
        { reason: null, comment: "We found another club", given_by: TEST_IDS.CUSTOMER },
      ]);
    });

    it("ends a camp seat paid once", async () => {
      const { data: booking, error } = await admin
        .from("bookings")
        .insert({
          product_id: PAID_CAMP,
          participant_id: TEST_IDS.GAMER,
          customer_id: TEST_IDS.CUSTOMER,
          purchase_shape: "single_payment",
          currency: "eur",
          stripe_checkout_session_id: `cs_cancel_mine_${++subCounter}`,
          checkout_closes_at: (await dbTime(1_800_000)).toISOString(),
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      const id = await seat(PAID_CAMP, "active", booking!.id);

      const res = await cancel(customer, id, "not_what_we_expected");
      expect(cancelEnrolmentRpcResult.parse(res.data)).toEqual({
        kind: "ended",
        product_id: PAID_CAMP,
      });
      expect(await readSeat(id)).toEqual({ status: "ended", end_reason: "parent_left" });
    });

    it("treats a blank comment as none", async () => {
      const id = await seat(FREE_CLUB);

      await cancel(customer, id, undefined, "   ");

      expect(await readSeat(id)).toEqual({ status: "ended", end_reason: "parent_left" });
      expect(await readFeedback(id)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // The dialog's payment split agrees with the cancel
  // -------------------------------------------------------------------------

  /**
   * The cancel dialog is chosen from the seat's payment as the parent's own
   * dashboard read derives it, and the cancel then decides for itself in SQL.
   * Each shape is read through the real service as the parent, then cancelled,
   * so the two splits cannot drift apart unnoticed.
   */
  describe("the dashboard's payment split", () => {
    const CANCEL_KINDS: Record<SeatPayment, readonly string[]> = {
      none: ["ended"],
      once: ["ended"],
      subscription: ["subscription", "subscription_pending"],
    };

    async function book(
      productId: string,
      shape: "subscription_monthly" | "single_payment",
    ): Promise<string> {
      const { data, error } = await admin
        .from("bookings")
        .insert({
          product_id: productId,
          participant_id: TEST_IDS.GAMER,
          customer_id: TEST_IDS.CUSTOMER,
          purchase_shape: shape,
          currency: "eur",
          stripe_checkout_session_id: `cs_cancel_mine_${++subCounter}`,
          checkout_closes_at: (await dbTime(1_800_000)).toISOString(),
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      return data!.id;
    }

    async function monthlySeat(status: FamilySubscriptionStatus | null): Promise<string> {
      const id = await seat(PAID_CLUB, "active", await book(PAID_CLUB, "subscription_monthly"));
      if (status !== null) await subscribe(id, status);
      return id;
    }

    const SHAPES: {
      name: string;
      make: () => Promise<string>;
      payment: SeatPayment;
      kind: string;
    }[] = [
      { name: "a free club", make: () => seat(FREE_CLUB), payment: "none", kind: "ended" },
      { name: "a municipality contract", make: () => seat(MUNI_CLUB), payment: "none", kind: "ended" },
      { name: "a seat comped on a paid club", make: () => seat(PAID_CLUB), payment: "none", kind: "ended" },
      {
        name: "a camp paid once",
        make: async () => seat(PAID_CAMP, "active", await book(PAID_CAMP, "single_payment")),
        payment: "once",
        kind: "ended",
      },
      { name: "a live subscription", make: () => monthlySeat("active"), payment: "subscription", kind: "subscription" },
      { name: "a canceling subscription", make: () => monthlySeat("canceling"), payment: "subscription", kind: "subscription" },
      { name: "a subscription Stripe gave up on", make: () => monthlySeat("cancelled"), payment: "none", kind: "ended" },
      {
        name: "a monthly booking whose subscription has not landed",
        make: () => monthlySeat(null),
        payment: "subscription",
        kind: "subscription_pending",
      },
    ];

    it.each(SHAPES)("$name", async ({ make, payment, kind }) => {
      const id = await make();

      const rows = await new ParticipationsService(customer).getMyUpcomingSessions("customer");
      const row = rows.find((r) => r.participationId === id);
      expect(row?.seatPayment).toBe(payment);

      const res = await cancel(customer, id);
      expect(res.error).toBeNull();
      const parsed = cancelEnrolmentRpcResult.parse(res.data);
      expect(parsed.kind).toBe(kind);
      expect(CANCEL_KINDS[payment]).toContain(parsed.kind);
    });
  });

  // -------------------------------------------------------------------------
  // leaving_feedback access
  // -------------------------------------------------------------------------

  describe("leaving_feedback", () => {
    it("is read by admins and by nobody else, and written only through the RPC", async () => {
      const id = await seat(FREE_CLUB);
      await cancel(customer, id, "moving_to_another_club");

      const asAdmin = await adminUser
        .from("leaving_feedback")
        .select("reason")
        .eq("participation_id", id);
      expect(asAdmin.error).toBeNull();
      expect(asAdmin.data).toEqual([{ reason: "moving_to_another_club" }]);

      for (const client of [customer, customer2, gamer]) {
        const read = await client
          .from("leaving_feedback")
          .select("id")
          .eq("participation_id", id);
        expect(read.error).toBeNull();
        expect(read.data).toEqual([]);
      }

      const insert = await customer.from("leaving_feedback").insert({
        participation_id: id,
        reason: "other",
        given_by: TEST_IDS.CUSTOMER,
      });
      expect(insert.error?.code).toBe("42501");
    });

    it("refuses a row that says nothing", async () => {
      const id = await seat(FREE_CLUB);

      const { error } = await admin
        .from("leaving_feedback")
        .insert({ participation_id: id, given_by: TEST_IDS.CUSTOMER });
      expect(error?.code).toBe("23514");
    });
  });
});
