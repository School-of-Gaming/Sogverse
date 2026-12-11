import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient, dbTime } from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  insertPaidBooking,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";
import {
  EnrollmentsService,
  type SeatPayment,
} from "@/services/enrollments/enrollments.service";
import { cancelResult } from "./seat-rpc-results";

/**
 * A parent cancelling an enrollment, the seat of it they hold now:
 * `cancel_my_enrollment` and the `leaving_feedback` table it writes.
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

describe("cancel_my_enrollment", () => {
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
    await admin.from("waitlist_entries").delete().in("product_id", PRODUCTS);
    await eraseEnrollments(admin, (q) => q.in("product_id", PRODUCTS));
  });

  /** A seat the seeded gamer holds now; answers the seat and its enrollment. */
  async function seat(
    productId: string,
    bookingId: string | null = null,
  ): Promise<{ seatId: string; enrollmentId: string }> {
    return seatFixture(admin, {
      productId,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      bookingId,
    });
  }

  async function subscribe(
    seatId: string,
    status: FamilySubscriptionStatus,
  ): Promise<string> {
    const subId = `sub_cancel_mine_${++subCounter}_${seatId.slice(-4)}`;
    const { error } = await admin.from("family_subscriptions").insert({
      customer_id: TEST_IDS.CUSTOMER,
      seat_id: seatId,
      stripe_subscription_id: subId,
      stripe_customer_id: "cus_cancel_mine",
      stripe_price_id: "price_cancel_mine",
      currency: "eur",
      status,
      // A canceling row carries the instant Stripe ends it; nothing here reads it.
      cancel_at: status === "canceling" ? "2099-01-01T00:00:00.000Z" : null,
    });
    expect(error).toBeNull();
    return subId;
  }

  async function cancel(
    client: SupabaseClient<Database>,
    enrollmentId: string,
    reason?: Database["public"]["Enums"]["leaving_reason"],
    comment?: string,
  ) {
    const res = await client.rpc("cancel_my_enrollment", {
      p_enrollment_id: enrollmentId,
      p_reason: reason,
      p_comment: comment,
    });
    return { error: res.error, data: res.error ? null : cancelResult.parse(res.data) };
  }

  async function readSeat(id: string) {
    const { data } = await admin
      .from("seats")
      .select("ended_at, end_cause, ended_by")
      .eq("id", id)
      .maybeSingle();
    return data;
  }

  const HELD = { ended_at: null, end_cause: null, ended_by: null };

  /** The end a parent's own cancel leaves: theirs, and why. */
  async function expectLeft(seatId: string) {
    const row = await readSeat(seatId);
    expect(row).toMatchObject({ end_cause: "parent_left", ended_by: TEST_IDS.CUSTOMER });
    expect(row?.ended_at).not.toBeNull();
  }

  async function readFeedback(seatId: string) {
    const { data, error } = await admin
      .from("leaving_feedback")
      .select("reason, comment, given_by")
      .eq("seat_id", seatId);
    expect(error).toBeNull();
    return data!;
  }

  // -------------------------------------------------------------------------
  // Scope
  // -------------------------------------------------------------------------

  describe("scope", () => {
    it("answers another family's enrollment not_found and touches nothing", async () => {
      const { seatId, enrollmentId } = await seat(FREE_CLUB);

      const res = await cancel(customer2, enrollmentId, "other", "not mine");
      expect(res.error).toBeNull();
      expect(res.data).toEqual({ kind: "not_found" });

      expect(await readSeat(seatId)).toEqual(HELD);
      expect(await readFeedback(seatId)).toEqual([]);
    });

    it("answers an enrollment that does not exist exactly as another family's", async () => {
      const res = await cancel(customer, MISSING);
      expect(res.error).toBeNull();
      expect(res.data).toEqual({ kind: "not_found" });
    });

    it("answers a seat's id not_found: the argument is the enrollment", async () => {
      const { seatId } = await seat(FREE_CLUB);
      const res = await cancel(customer, seatId);
      expect(res.data).toEqual({ kind: "not_found" });
      expect(await readSeat(seatId)).toEqual(HELD);
    });

    it("refuses the gamer on their own enrollment, who never holds a seat as its customer", async () => {
      const { seatId, enrollmentId } = await seat(FREE_CLUB);

      const res = await cancel(gamer, enrollmentId, "outgrown");
      expect(res.error).toBeNull();
      expect(res.data).toEqual({ kind: "not_found" });

      expect(await readSeat(seatId)).toEqual(HELD);
      expect(await readFeedback(seatId)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Out of scope: places in line and seats already over
  // -------------------------------------------------------------------------

  describe("enrollments with no seat held", () => {
    it("leaves a place in line alone: it is no enrollment at all", async () => {
      const entryId = await waitlistEntryFixture(admin, {
        productId: FREE_CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
      });

      const res = await cancel(customer, entryId, "outgrown");
      expect(res.data).toEqual({ kind: "not_found" });

      const { data } = await admin
        .from("waitlist_entries")
        .select("id")
        .eq("id", entryId)
        .maybeSingle();
      expect(data).not.toBeNull();
    });

    it("leaves an enrollment whose seat has ended alone, keeping how it ended", async () => {
      const { seatId, enrollmentId } = await seat(FREE_CLUB);
      const ended = await admin.rpc("end_seat", {
        p_seat_id: seatId,
        p_cause: "admin_removed",
      });
      expect(ended.error).toBeNull();

      const res = await cancel(customer, enrollmentId, "outgrown");
      expect(res.data).toEqual({ kind: "not_active" });

      expect(await readSeat(seatId)).toMatchObject({ end_cause: "admin_removed", ended_by: null });
      expect(await readFeedback(seatId)).toEqual([]);
    });

    it("ends the seat held now when the enrollment has ended ones before it", async () => {
      const first = await seat(FREE_CLUB);
      await admin.rpc("end_seat", { p_seat_id: first.seatId, p_cause: "admin_removed" });
      const second = await seat(FREE_CLUB);
      expect(second.enrollmentId).toBe(first.enrollmentId);

      const res = await cancel(customer, first.enrollmentId);
      expect(res.data).toEqual({ kind: "ended", product_id: FREE_CLUB });
      await expectLeft(second.seatId);
      expect((await readSeat(first.seatId))?.end_cause).toBe("admin_removed");
    });
  });

  // -------------------------------------------------------------------------
  // A live subscription: reported, not ended
  // -------------------------------------------------------------------------

  describe("a seat with a live subscription", () => {
    it("is left held, answered with the subscription, and the feedback is kept", async () => {
      const { seatId, enrollmentId } = await seat(PAID_CLUB);
      const subId = await subscribe(seatId, "active");

      const res = await cancel(customer, enrollmentId, "schedule_doesnt_fit", "  Tuesdays clash  ");
      expect(res.error).toBeNull();
      expect(res.data).toEqual({
        kind: "subscription",
        stripe_subscription_id: subId,
        stripe_customer_id: "cus_cancel_mine",
        subscription_status: "active",
      });

      expect(await readSeat(seatId)).toEqual(HELD);
      expect(await readFeedback(seatId)).toEqual([
        {
          reason: "schedule_doesnt_fit",
          comment: "Tuesdays clash",
          given_by: TEST_IDS.CUSTOMER,
        },
      ]);
    });

    it("reports a subscription already set to end with its status, so the portal opens without the cancel flow", async () => {
      const { seatId, enrollmentId } = await seat(PAID_CLUB);
      await subscribe(seatId, "canceling");

      const res = await cancel(customer, enrollmentId);
      expect(res.data).toMatchObject({ kind: "subscription", subscription_status: "canceling" });
      expect(await readSeat(seatId)).toEqual(HELD);
    });

    it("ends a seat whose subscription Stripe gave up on, which bills nobody", async () => {
      const { seatId, enrollmentId } = await seat(PAID_CLUB);
      await subscribe(seatId, "cancelled");

      const res = await cancel(customer, enrollmentId, "other");
      expect(res.data).toEqual({ kind: "ended", product_id: PAID_CLUB });
      await expectLeft(seatId);
    });

    it("refuses while a subscription Checkout's row has not landed, and keeps no feedback", async () => {
      const bookingId = await insertPaidBooking(admin, {
        productId: PAID_CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        checkoutSessionId: `cs_cancel_mine_${++subCounter}`,
      });
      const { seatId, enrollmentId } = await seat(PAID_CLUB, bookingId);

      const res = await cancel(customer, enrollmentId, "outgrown");
      expect(res.data).toEqual({ kind: "subscription_pending" });
      expect(await readSeat(seatId)).toEqual(HELD);
      expect(await readFeedback(seatId)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Everything else ends here
  // -------------------------------------------------------------------------

  describe("a seat with nothing to cancel at Stripe", () => {
    it("ends a seat on a free product, its placement with it, keeping the feedback", async () => {
      const { data: group, error: groupError } = await admin
        .from("product_groups")
        .insert({ product_id: FREE_CLUB, name: "Cancel group" })
        .select("id")
        .single();
      expect(groupError).toBeNull();
      const { seatId, enrollmentId } = await seatFixture(admin, {
        productId: FREE_CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        groupId: group!.id,
      });

      const res = await cancel(customer, enrollmentId, "outgrown");
      expect(res.data).toEqual({ kind: "ended", product_id: FREE_CLUB });

      await expectLeft(seatId);
      const { data: placement } = await admin
        .from("seat_placements")
        .select("end_cause, ended_by")
        .eq("seat_id", seatId)
        .single();
      expect(placement).toEqual({ end_cause: "seat_ended", ended_by: TEST_IDS.CUSTOMER });
      expect(await readFeedback(seatId)).toEqual([
        { reason: "outgrown", comment: null, given_by: TEST_IDS.CUSTOMER },
      ]);

      await eraseEnrollments(admin, (q) => q.eq("id", enrollmentId));
      await admin.from("product_groups").delete().eq("id", group!.id);
    });

    it("ends a seat on a municipality contract, and writes no feedback when none was given", async () => {
      const { seatId, enrollmentId } = await seat(MUNI_CLUB);

      const res = await cancel(customer, enrollmentId);
      expect(res.data).toEqual({ kind: "ended", product_id: MUNI_CLUB });

      await expectLeft(seatId);
      expect(await readFeedback(seatId)).toEqual([]);
    });

    it("ends a seat an admin gave on a paid club", async () => {
      const { seatId, enrollmentId } = await seat(PAID_CLUB);

      const res = await cancel(customer, enrollmentId, undefined, "We found another club");
      expect(res.data).toEqual({ kind: "ended", product_id: PAID_CLUB });

      await expectLeft(seatId);
      expect(await readFeedback(seatId)).toEqual([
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
      const { seatId, enrollmentId } = await seat(PAID_CAMP, booking!.id);

      const res = await cancel(customer, enrollmentId, "not_what_we_expected");
      expect(res.data).toEqual({ kind: "ended", product_id: PAID_CAMP });
      await expectLeft(seatId);
    });

    it("treats a blank comment as none", async () => {
      const { seatId, enrollmentId } = await seat(FREE_CLUB);

      await cancel(customer, enrollmentId, undefined, "   ");

      await expectLeft(seatId);
      expect(await readFeedback(seatId)).toEqual([]);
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

    async function monthlySeat(status: FamilySubscriptionStatus | null) {
      const made = await seat(PAID_CLUB, await book(PAID_CLUB, "subscription_monthly"));
      if (status !== null) await subscribe(made.seatId, status);
      return made;
    }

    const SHAPES: {
      name: string;
      make: () => Promise<{ seatId: string; enrollmentId: string }>;
      payment: SeatPayment;
      kind: string;
    }[] = [
      { name: "a free club", make: () => seat(FREE_CLUB), payment: "none", kind: "ended" },
      { name: "a municipality contract", make: () => seat(MUNI_CLUB), payment: "none", kind: "ended" },
      { name: "a seat comped on a paid club", make: () => seat(PAID_CLUB), payment: "none", kind: "ended" },
      {
        name: "a camp paid once",
        make: async () => seat(PAID_CAMP, await book(PAID_CAMP, "single_payment")),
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
      const { seatId, enrollmentId } = await make();

      const rows = await new EnrollmentsService(customer).getMyEnrollments("customer");
      const row = rows.find((r) => r.liveSeatId === seatId);
      expect(row?.seatPayment).toBe(payment);

      const res = await cancel(customer, enrollmentId);
      expect(res.error).toBeNull();
      expect(res.data?.kind).toBe(kind);
      expect(CANCEL_KINDS[payment]).toContain(res.data?.kind);
    });
  });

  // -------------------------------------------------------------------------
  // leaving_feedback access
  // -------------------------------------------------------------------------

  describe("leaving_feedback", () => {
    it("is read by admins and by nobody else, and written only through the RPC", async () => {
      const { seatId, enrollmentId } = await seat(FREE_CLUB);
      await cancel(customer, enrollmentId, "moving_to_another_club");

      const asAdmin = await adminUser
        .from("leaving_feedback")
        .select("reason")
        .eq("seat_id", seatId);
      expect(asAdmin.error).toBeNull();
      expect(asAdmin.data).toEqual([{ reason: "moving_to_another_club" }]);

      for (const client of [customer, customer2, gamer]) {
        const read = await client
          .from("leaving_feedback")
          .select("id")
          .eq("seat_id", seatId);
        expect(read.error).toBeNull();
        expect(read.data).toEqual([]);
      }

      const insert = await customer.from("leaving_feedback").insert({
        seat_id: seatId,
        reason: "other",
        given_by: TEST_IDS.CUSTOMER,
      });
      expect(insert.error?.code).toBe("42501");
    });

    it("refuses a row that says nothing", async () => {
      const { seatId } = await seat(FREE_CLUB);

      const { error } = await admin
        .from("leaving_feedback")
        .insert({ seat_id: seatId, given_by: TEST_IDS.CUSTOMER });
      expect(error?.code).toBe("23514");
    });
  });
});
