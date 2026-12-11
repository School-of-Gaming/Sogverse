import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import { productGroupsSnapshot } from "@/services/groups/groups.contracts";
import { EnrollmentsService } from "@/services/enrollments/enrollments.service";
import { createAdminTestClient, createAuthenticatedClient, dbNow, dbTime } from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  insertPaidBooking,
  eraseEnrollments,
} from "./product-helpers";

/**
 * The booking is the family's request, written before Checkout; confirm_booking
 * is the one way it becomes a seat. A pending booking holds nothing.
 */

const PAID_CLUB = "00000000-0000-0000-0000-0000000005ba";
const PAID_CAMP = "00000000-0000-0000-0000-0000000005bb";
const FREE_CLUB = "00000000-0000-0000-0000-0000000005bc";
const MUNI_CLUB = "00000000-0000-0000-0000-0000000005bd";
const WAITLIST_CLUB = "00000000-0000-0000-0000-0000000005be";
const ALL_PRODUCTS = [PAID_CLUB, PAID_CAMP, FREE_CLUB, MUNI_CLUB, WAITLIST_CLUB];

const pendingResult = z.object({ booking_id: z.string() });
const seatResult = z.object({ seat_id: z.string(), enrollment_id: z.string() });

describe("bookings", () => {
  let admin: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  let customer2: SupabaseClient<Database>;
  let gamer: SupabaseClient<Database>;
  let adminUser: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    customer2 = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER_2.email,
      TEST_CREDENTIALS.CUSTOMER_2.password,
    );
    gamer = await createAuthenticatedClient(
      TEST_CREDENTIALS.GAMER.email,
      TEST_CREDENTIALS.GAMER.password,
    );
    adminUser = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);
    await createTestProduct({ id: PAID_CLUB, seatCount: 5 });
    await createTestProduct({
      id: PAID_CAMP,
      seatCount: 5,
      productType: "camp",
      endDate: "2099-12-31",
    });
    await createTestProduct({
      id: FREE_CLUB,
      seatCount: 5,
      billingMode: "free",
    });
    await createTestProduct({
      id: MUNI_CLUB,
      seatCount: 5,
      billingMode: "external_contract",
      productType: "municipality_club",
      locationId: TEST_IDS.LOCATION_MUNICIPALITY,
      endDate: "2099-12-31",
    });
    await createTestProduct({
      id: WAITLIST_CLUB,
      seatCount: 1,
      waitlistEnabled: true,
    });
  });

  afterEach(async () => {
    await admin.from("waitlist_entries").delete().in("product_id", ALL_PRODUCTS);
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    // No role can delete a booking, so a case's rows go with the products
    // afterAll. Settling them keeps one case's open Session out of the next.
    await admin
      .from("bookings")
      .update({ status: "settled" })
      .in("product_id", ALL_PRODUCTS)
      .eq("status", "pending");
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  /**
   * A whole UTM tag as the RPCs take it: the routes send all five parts or
   * none, '' for a part the visit did not carry.
   */
  function tagArgs(parts: { p_utm_source?: string; p_utm_campaign?: string }) {
    return {
      p_utm_source: "",
      p_utm_medium: "",
      p_utm_campaign: "",
      p_utm_content: "",
      p_utm_term: "",
      ...parts,
    };
  }

  /** A booking's tag when none was sent. */
  const NO_TAG = {
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_content: null,
    utm_term: null,
  };

  function book(
    productId: string,
    shape: string,
    answers: Partial<Database["public"]["Functions"]["create_booking"]["Args"]> = {},
  ) {
    return admin.rpc("create_booking", {
      p_product_id: productId,
      p_participant_id: TEST_IDS.GAMER,
      p_customer_id: TEST_IDS.CUSTOMER,
      p_purchase_shape: shape,
      p_currency: "eur",
      ...answers,
    });
  }

  async function pendingBooking(productId: string): Promise<string> {
    const { data, error } = await book(productId, "subscription_monthly");
    expect(error).toBeNull();
    expect(data).toMatchObject({ kind: "pending" });
    return pendingResult.parse(data).booking_id;
  }

  async function readBooking(id: string) {
    const { data, error } = await admin
      .from("bookings")
      .select("*")
      .eq("id", id)
      .single();
    if (error) throw new Error(`booking read failed: ${error.message}`);
    return data;
  }

  /** How many bookings a product holds, in any status. */
  async function bookingsOn(productId: string) {
    const { count, error } = await admin
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("product_id", productId);
    expect(error).toBeNull();
    return count;
  }

  /** Every seat a product has had, held or ended, in the order they started. */
  async function seatsOn(productId: string) {
    const { data, error } = await admin
      .from("seats")
      .select("id, enrollment_id, ended_at, booking_id, start_cause, started_by")
      .eq("product_id", productId)
      .order("started_at");
    expect(error).toBeNull();
    return (data ?? []).map((seat) => ({
      ...seat,
      status: seat.ended_at === null ? "held" : "ended",
    }));
  }

  async function entriesOn(productId: string) {
    const { data, error } = await admin
      .from("waitlist_entries")
      .select("id, booking_id")
      .eq("product_id", productId);
    expect(error).toBeNull();
    return data ?? [];
  }

  /** Ends every held seat on a product, as a Stripe deletion would. */
  async function endSeatsOn(productId: string) {
    for (const seat of await seatsOn(productId)) {
      if (seat.status !== "held") continue;
      const { error } = await admin.rpc("end_seat", {
        p_seat_id: seat.id,
        p_cause: "subscription_cancelled",
      });
      expect(error).toBeNull();
    }
  }

  async function paymentMarkers(productId: string) {
    const { data, error } = await adminUser.rpc(
      "get_product_groups_with_details",
      { p_product_id: productId },
    );
    expect(error).toBeNull();
    const snapshot = productGroupsSnapshot.parse(data);
    return [...snapshot.unassigned, ...snapshot.waitlist];
  }

  describe("create_booking", () => {
    it.each(["subscription_monthly", "single_payment"])(
      "writes a pending %s booking and no seat",
      async (shape) => {
        const { data, error } = await book(PAID_CLUB, shape, {
          ...tagArgs({ p_utm_source: "lynx" }),
          p_school_of_gaming_marketing_opt_in: true,
        });
        expect(error).toBeNull();
        expect(data).toMatchObject({
          kind: "pending",
          open_checkout_sessions: [],
        });
        const bookingId = pendingResult.parse(data).booking_id;

        expect(await readBooking(bookingId)).toMatchObject({
          status: "pending",
          purchase_shape: shape,
          currency: "eur",
          utm_source: "lynx",
          utm_medium: "",
          utm_campaign: "",
          utm_content: "",
          utm_term: "",
          school_of_gaming_marketing_opt_in: true,
          stripe_checkout_session_id: null,
          settled_at: null,
        });
        expect(await seatsOn(PAID_CLUB)).toEqual([]);
      },
    );

    it.each([
      [FREE_CLUB, "free", "free_active"],
      [MUNI_CLUB, "external", "external_active"],
    ])("settles a no-charge booking on the spot (%s)", async (productId, shape, kind) => {
      const { data, error } = await book(productId, shape, tagArgs({ p_utm_campaign: "autumn" }));
      expect(error).toBeNull();
      expect(data).toMatchObject({ kind });
      const { seat_id: seatId, enrollment_id: enrollmentId } = seatResult.parse(data);

      const [seat] = await seatsOn(productId);
      // The booking's customer made the booking, so they started the seat.
      expect(seat).toMatchObject({
        id: seatId,
        enrollment_id: enrollmentId,
        status: "held",
        start_cause: "booked",
        started_by: TEST_IDS.CUSTOMER,
      });
      expect(await readBooking(seat.booking_id!)).toMatchObject({
        status: "settled",
        purchase_shape: shape,
        utm_campaign: "autumn",
        stripe_checkout_session_id: null,
      });
      expect((await readBooking(seat.booking_id!)).settled_at).not.toBeNull();
    });

    // A tag is whole or absent (chk_bookings_utm_whole_or_absent): no tag is
    // five NULLs, and part of one is a caller's bug, refused rather than
    // completed.
    it("stores no tag as five NULLs, and refuses part of one", async () => {
      const { data, error } = await book(PAID_CLUB, "single_payment");
      expect(error).toBeNull();
      expect(await readBooking(pendingResult.parse(data).booking_id)).toMatchObject(NO_TAG);

      const before = await bookingsOn(PAID_CLUB);
      const partial = await book(PAID_CLUB, "single_payment", {
        p_utm_source: "lynx",
        p_utm_term: "",
      });
      expect(partial.error?.code).toBe("23514");
      expect(await bookingsOn(PAID_CLUB)).toBe(before);
    });

    it("leaves the seat count where it was while a booking is pending", async () => {
      await admin.from("products").update({ seat_count: 1 }).eq("id", PAID_CAMP);

      await pendingBooking(PAID_CAMP);

      const { data: seats, error } = await admin.rpc("count_held_seats", {
        p_product_id: PAID_CAMP,
        p_starts_at: (await dbNow()).toISOString(),
      });
      expect(error).toBeNull();
      expect(seats).toBe(0);

      // The second family is not refused, because a pending booking holds nothing.
      const second = await admin.rpc("create_booking", {
        p_product_id: PAID_CAMP,
        p_participant_id: TEST_IDS.GAMER_2,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "single_payment",
        p_currency: "eur",
      });
      expect(second.data).toMatchObject({ kind: "pending" });
      await admin.from("products").update({ seat_count: 5 }).eq("id", PAID_CAMP);
    });

    it("lists the other pending bookings' open Sessions, and only those", async () => {
      const open = await pendingBooking(PAID_CLUB);
      await admin
        .from("bookings")
        .update({
          stripe_checkout_session_id: "cs_booking_open",
          checkout_closes_at: (await dbTime(60_000)).toISOString(),
        })
        .eq("id", open);

      const closed = await pendingBooking(PAID_CLUB);
      await admin
        .from("bookings")
        .update({
          stripe_checkout_session_id: "cs_booking_closed",
          checkout_closes_at: (await dbTime(-1_000)).toISOString(),
        })
        .eq("id", closed);

      // Same child on another product is another seat altogether.
      await insertPaidBooking(admin, {
        productId: PAID_CAMP,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        checkoutSessionId: "cs_booking_other_product",
      });

      const { data } = await book(PAID_CLUB, "subscription_monthly");
      expect(data).toMatchObject({
        kind: "pending",
        open_checkout_sessions: ["cs_booking_open"],
      });
    });
  });

  describe("confirm_booking", () => {
    async function paidBooking(session: string, productId = PAID_CLUB) {
      return insertPaidBooking(admin, {
        productId,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        checkoutSessionId: session,
      });
    }

    function confirm(bookingId: string, session: string) {
      return admin.rpc("confirm_booking", {
        p_booking_id: bookingId,
        p_checkout_session_id: session,
      });
    }

    it("seats the participant and returns the booking's facts", async () => {
      const bookingId = await paidBooking("cs_booking_confirm");
      const { data, error } = await confirm(bookingId, "cs_booking_confirm");
      expect(error).toBeNull();

      const [seat] = await seatsOn(PAID_CLUB);
      // Confirmed by the webhook, but started by the parent whose booking it was.
      expect(seat).toMatchObject({
        status: "held",
        booking_id: bookingId,
        start_cause: "booked",
        started_by: TEST_IDS.CUSTOMER,
      });
      expect(data).toEqual({
        kind: "settled",
        idempotent: false,
        seat_id: seat.id,
        enrollment_id: seat.enrollment_id,
        booking_id: bookingId,
        customer_id: TEST_IDS.CUSTOMER,
        participant_id: TEST_IDS.GAMER,
        product_id: PAID_CLUB,
        purchase_shape: "subscription_monthly",
        currency: "eur",
      });
      expect((await readBooking(bookingId)).status).toBe("settled");
    });

    it("refuses a session on a booking that holds none", async () => {
      const bookingId = await pendingBooking(PAID_CLUB);
      const { error } = await confirm(bookingId, "cs_booking_not_held");
      expect(error?.code).toBe("23514");
      expect(await readBooking(bookingId)).toMatchObject({
        status: "pending",
        stripe_checkout_session_id: null,
      });
      expect(await seatsOn(PAID_CLUB)).toEqual([]);
    });

    it("answers a redelivery with the same seat and writes nothing", async () => {
      const bookingId = await paidBooking("cs_booking_replay");
      const first = await confirm(bookingId, "cs_booking_replay");
      const second = await confirm(bookingId, "cs_booking_replay");

      expect(second.data).toMatchObject({
        kind: "settled",
        idempotent: true,
        seat_id: seatResult.parse(first.data).seat_id,
        enrollment_id: seatResult.parse(first.data).enrollment_id,
      });
      expect(await seatsOn(PAID_CLUB)).toHaveLength(1);
    });

    it("does not put an ended seat back on a redelivery", async () => {
      const bookingId = await paidBooking("cs_booking_cancelled");
      await confirm(bookingId, "cs_booking_cancelled");
      await endSeatsOn(PAID_CLUB);

      const { data, error } = await confirm(bookingId, "cs_booking_cancelled");
      expect(error).toBeNull();
      expect(data).toMatchObject({
        kind: "settled",
        idempotent: true,
        seat_id: null,
        enrollment_id: null,
      });
      expect((await seatsOn(PAID_CLUB)).map((seat) => seat.status)).toEqual([
        "ended",
      ]);
    });

    it("marks a payment for a gamer in the line duplicate, naming the entry", async () => {
      await customer.rpc("join_product_waitlist", {
        p_product_id: WAITLIST_CLUB,
        p_participant_id: TEST_IDS.GAMER,
      });
      const [entry] = await entriesOn(WAITLIST_CLUB);

      const bookingId = await paidBooking("cs_booking_in_line", WAITLIST_CLUB);
      const { data, error } = await confirm(bookingId, "cs_booking_in_line");
      expect(error).toBeNull();
      expect(data).toMatchObject({
        kind: "duplicate_payment",
        existing_seat_id: null,
        existing_waitlist_entry_id: entry.id,
      });
      expect(await seatsOn(WAITLIST_CLUB)).toEqual([]);
    });

    it("marks a second payment duplicate and leaves the first seat alone", async () => {
      const firstBooking = await paidBooking("cs_booking_first");
      await confirm(firstBooking, "cs_booking_first");
      const [seat] = await seatsOn(PAID_CLUB);

      const secondBooking = await paidBooking("cs_booking_second");
      const { data, error } = await confirm(secondBooking, "cs_booking_second");
      expect(error).toBeNull();
      expect(data).toMatchObject({
        kind: "duplicate_payment",
        existing_seat_id: seat.id,
        existing_waitlist_entry_id: null,
        booking_id: secondBooking,
        customer_id: TEST_IDS.CUSTOMER,
        purchase_shape: "subscription_monthly",
      });
      expect((await readBooking(secondBooking)).status).toBe("duplicate");
      expect(await seatsOn(PAID_CLUB)).toHaveLength(1);

      // Redelivered once the first seat has ended: still a duplicate, no seat.
      await endSeatsOn(PAID_CLUB);
      const again = await confirm(secondBooking, "cs_booking_second");
      expect(again.data).toMatchObject({
        kind: "duplicate_payment",
        existing_seat_id: null,
        existing_waitlist_entry_id: null,
      });
      expect((await seatsOn(PAID_CLUB)).map((s) => s.status)).toEqual(["ended"]);
    });

    it("seats a family again once their earlier seat has ended", async () => {
      const first = await paidBooking("cs_booking_before_end");
      await confirm(first, "cs_booking_before_end");
      await endSeatsOn(PAID_CLUB);

      const second = await paidBooking("cs_booking_after_end");
      const { data, error } = await confirm(second, "cs_booking_after_end");
      expect(error).toBeNull();
      expect(data).toMatchObject({ kind: "settled", idempotent: false });
      // A second seat in the same enrollment: one card, two periods.
      const seats = await seatsOn(PAID_CLUB);
      expect(seats.map((seat) => seat.status)).toEqual(["ended", "held"]);
      expect(seats[1].enrollment_id).toBe(seats[0].enrollment_id);
    });

    it("refuses a session other than the booking's", async () => {
      const bookingId = await paidBooking("cs_booking_mine");
      const { error } = await confirm(bookingId, "cs_booking_someone_elses");
      expect(error?.code).toBe("23514");
      expect((await readBooking(bookingId)).status).toBe("pending");
      expect(await seatsOn(PAID_CLUB)).toEqual([]);
    });

    it("raises on a booking that does not exist", async () => {
      const { error } = await confirm(
        "00000000-0000-0000-0000-0000000005bf",
        "cs_booking_none",
      );
      expect(error?.code).toBe("P0002");
    });
  });

  describe("a waitlist join", () => {
    function join(
      answers: Partial<Database["public"]["Functions"]["join_product_waitlist"]["Args"]> = {},
    ) {
      return customer.rpc("join_product_waitlist", {
        p_product_id: WAITLIST_CLUB,
        p_participant_id: TEST_IDS.GAMER,
        ...answers,
      });
    }

    it("writes a settled booking with no shape or currency, and links the entry", async () => {
      const { error } = await join({
        ...tagArgs({ p_utm_source: "lynx" }),
        p_school_of_gaming_marketing_opt_in: false,
      });
      expect(error).toBeNull();

      expect(await seatsOn(WAITLIST_CLUB)).toEqual([]);
      const [entry] = await entriesOn(WAITLIST_CLUB);
      expect(await readBooking(entry.booking_id!)).toMatchObject({
        status: "settled",
        purchase_shape: null,
        currency: null,
        utm_source: "lynx",
        school_of_gaming_marketing_opt_in: false,
      });
    });

    it("refuses part of a tag, and stores no tag as five NULLs", async () => {
      const before = await bookingsOn(WAITLIST_CLUB);
      const { error } = await join({ p_utm_source: "lynx" });
      expect(error?.code).toBe("23514");
      expect(await entriesOn(WAITLIST_CLUB)).toEqual([]);
      expect(await bookingsOn(WAITLIST_CLUB)).toBe(before);

      expect((await join()).error).toBeNull();
      const [untagged] = await entriesOn(WAITLIST_CLUB);
      expect(await readBooking(untagged.booking_id!)).toMatchObject(NO_TAG);
    });

    it("writes nothing on a replay", async () => {
      await join();
      const [entry] = await entriesOn(WAITLIST_CLUB);
      const before = await bookingsOn(WAITLIST_CLUB);

      const replay = await join(tagArgs({ p_utm_source: "lynx" }));
      expect(replay.error).toBeNull();
      expect(replay.data).toMatchObject({ waitlist_entry_id: entry.id, idempotent: true });

      expect(await bookingsOn(WAITLIST_CLUB)).toBe(before);
      expect((await readBooking(entry.booking_id!)).utm_source).toBeNull();
    });

    it("keeps its booking through promotion and demotion", async () => {
      await join();
      const [entry] = await entriesOn(WAITLIST_CLUB);

      const promoted = await adminUser.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: entry.id,
      });
      expect(promoted.error).toBeNull();
      const [seat] = await seatsOn(WAITLIST_CLUB);
      expect(seat.booking_id).toBe(entry.booking_id);

      const demoted = await adminUser.rpc("demote_to_waitlist", {
        p_seat_id: seat.id,
      });
      expect(demoted.error).toBeNull();
      expect((await entriesOn(WAITLIST_CLUB))[0].booking_id).toBe(entry.booking_id);
    });

    it("a shape and a currency come together or not at all", async () => {
      const { error } = await admin.from("bookings").insert({
        product_id: WAITLIST_CLUB,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        currency: "eur",
      });
      expect(error?.code).toBe("23514");
    });

    it.each([
      ["pending", { status: "pending" as const }],
      [
        "settled with a session",
        {
          status: "settled" as const,
          stripe_checkout_session_id: "cs_booking_no_shape",
        },
      ],
    ])("a booking with no shape cannot be %s", async (_state, row) => {
      const { error } = await admin.from("bookings").insert({
        product_id: WAITLIST_CLUB,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        ...row,
      });
      expect(error?.code).toBe("23514");
    });
  });

  describe("the payment marker reads a paid shape, not a booking", () => {
    it("is absent on a waitlist join's booking, before and after promotion", async () => {
      await customer.rpc("join_product_waitlist", {
        p_product_id: WAITLIST_CLUB,
        p_participant_id: TEST_IDS.GAMER,
      });
      const [entry] = await entriesOn(WAITLIST_CLUB);
      expect(entry.booking_id).not.toBeNull();
      expect(await paymentMarkers(WAITLIST_CLUB)).toMatchObject([
        { waitlist_entry_id: entry.id, has_payment_marker: false },
      ]);

      await adminUser.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: entry.id,
      });
      const [seat] = await seatsOn(WAITLIST_CLUB);
      expect(await paymentMarkers(WAITLIST_CLUB)).toMatchObject([
        { seat_id: seat.id, has_payment_marker: false },
      ]);
    });

    it("stays on a paid seat demoted to the waitlist", async () => {
      const bookingId = await insertPaidBooking(admin, {
        productId: WAITLIST_CLUB,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        checkoutSessionId: "cs_booking_marker",
      });
      await admin.rpc("confirm_booking", {
        p_booking_id: bookingId,
        p_checkout_session_id: "cs_booking_marker",
      });
      const [seat] = await seatsOn(WAITLIST_CLUB);
      expect(await paymentMarkers(WAITLIST_CLUB)).toMatchObject([
        { seat_id: seat.id, has_payment_marker: true },
      ]);

      const demoted = await adminUser.rpc("demote_to_waitlist", {
        p_seat_id: seat.id,
      });
      expect(demoted.error).toBeNull();
      const [entry] = await entriesOn(WAITLIST_CLUB);
      expect(await paymentMarkers(WAITLIST_CLUB)).toMatchObject([
        { waitlist_entry_id: entry.id, has_payment_marker: true },
      ]);
    });

    it("is absent on a free seat", async () => {
      await book(FREE_CLUB, "free");
      expect(await paymentMarkers(FREE_CLUB)).toMatchObject([
        { has_payment_marker: false },
      ]);
    });
  });

  describe("who reads a booking", () => {
    function ownBooking(): Promise<string> {
      return insertPaidBooking(admin, {
        productId: PAID_CAMP,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        checkoutSessionId: `cs_booking_scope_${crypto.randomUUID()}`,
      });
    }

    it("the parent who booked reads the whole row", async () => {
      const id = await ownBooking();
      const { data, error } = await customer
        .from("bookings")
        .select("*")
        .eq("id", id);
      expect(error).toBeNull();
      expect(data).toHaveLength(1);
      expect(data?.[0].customer_id).toBe(TEST_IDS.CUSTOMER);
    });

    it.each([
      ["another parent", () => customer2],
      ["the gamer the booking is for", () => gamer],
      ["an admin's own session", () => adminUser],
    ])("%s reads nothing", async (_who, client) => {
      const id = await ownBooking();
      const { data, error } = await client()
        .from("bookings")
        .select("id")
        .eq("id", id);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("no signed-in user can write one", async () => {
      const id = await ownBooking();
      const { error } = await customer
        .from("bookings")
        .update({ status: "settled" })
        .eq("id", id);
      expect(error?.code).toBe("42501");
    });
  });

  describe("the confirmation page's read", () => {
    async function settledBooking(): Promise<{
      session: string;
      bookingId: string;
    }> {
      const session = `cs_booking_confirmation_${crypto.randomUUID()}`;
      const bookingId = await insertPaidBooking(admin, {
        productId: PAID_CAMP,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        checkoutSessionId: session,
      });
      const { error } = await admin.rpc("confirm_booking", {
        p_booking_id: bookingId,
        p_checkout_session_id: session,
      });
      expect(error).toBeNull();
      return { session, bookingId };
    }

    it("hands the parent who booked their settled booking's seat", async () => {
      const { session, bookingId } = await settledBooking();
      const [seat] = await seatsOn(PAID_CAMP);

      const answer = await new EnrollmentsService(
        customer,
      ).getConfirmationByCheckoutSession(session);

      expect(answer).toEqual({
        state: "settled",
        bookingId,
        currency: "eur",
        confirmation: {
          status: "active",
          seatId: seat.id,
          productId: PAID_CAMP,
          customerId: TEST_IDS.CUSTOMER,
          participantName: expect.any(String),
          isSelfSeat: false,
        },
      });
    });

    it("reads a seat that has since ended as gone, never as enrolled", async () => {
      const { session } = await settledBooking();
      const [seat] = await seatsOn(PAID_CAMP);
      await endSeatsOn(PAID_CAMP);
      const service = new EnrollmentsService(customer);

      expect(await service.getConfirmationByCheckoutSession(session)).toEqual({
        state: "seat_gone",
      });
      expect(await service.getConfirmation(seat.id)).toBeNull();
    });

    it("hands a different parent nothing", async () => {
      const { session } = await settledBooking();

      const answer = await new EnrollmentsService(
        customer2,
      ).getConfirmationByCheckoutSession(session);

      expect(answer).toBeNull();
    });
  });

  describe("the seat", () => {
    it.each([
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_content",
      "utm_term",
      "school_of_gaming_marketing_opt_in",
    ])("no longer has a %s column", async (column) => {
      const { error } = await admin
        .from("seats")
        .select(column)
        .limit(1);
      expect(error?.code).toBe("42703");
    });
  });
});
