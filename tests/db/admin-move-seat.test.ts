import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  insertPaidBooking,
  seatFixture,
} from "./product-helpers";
import { movedSeat } from "./seat-rpc-results";

/**
 * `admin_move_seat` — an admin moves a seat with nothing to bill (a free or
 * municipality seat, or a paid one-time camp or event) to any product that is
 * not subscription-shaped: the seat ends and one starts on the target, in the
 * participant's enrollment there. No money moves, so the whole move is this
 * one call.
 *
 * The role gate is covered fixture-free by the spine's role × RPC matrix. What
 * needs fixtures is the two periods it writes, the automatic placement on the
 * target, the target's required consents recorded on the family's behalf, and
 * the refusals that keep the function off a seat with a subscription and off a
 * product whose seats need one.
 *
 * Product UUIDs 6e0-6e4, groups 6e5-6e7 (see the product-helpers allocation
 * registry).
 */

/** Free club open to gamers AND parents, so either kind of seat can start here. */
const SOURCE = "00000000-0000-0000-0000-0000000006e0";
/** Free club, gamers and parents, ONE group, and two required consents. */
const FREE_TARGET = "00000000-0000-0000-0000-0000000006e1";
/** Paid one-time camp, gamers only, ONE group — which a paid product never auto-places into. */
const PAID_CAMP = "00000000-0000-0000-0000-0000000006e2";
/** Paid consumer club: subscription-shaped, the refused target. */
const SUBSCRIPTION_CLUB = "00000000-0000-0000-0000-0000000006e3";
/** Free camp open to parents only. */
const PARENTS_ONLY = "00000000-0000-0000-0000-0000000006e4";

const ALL_PRODUCTS = [SOURCE, FREE_TARGET, PAID_CAMP, SUBSCRIPTION_CLUB, PARENTS_ONLY];

const FREE_TARGET_GROUP = "00000000-0000-0000-0000-0000000006e5";
const PAID_CAMP_GROUP = "00000000-0000-0000-0000-0000000006e6";
const SOURCE_GROUP = "00000000-0000-0000-0000-0000000006e7";

const TERMS = "roblox-programme-terms";
const PRIVACY = "roblox-privacy-policy";

const CHECK_VIOLATION = "23514";

const CHECKOUT_SESSION_PREFIX = "cs_test_admin_move_seat_";

describe("admin_move_seat", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let seatCounter = 0;
  const seatBookings = new Map<string, string>();

  async function clearRows() {
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    await admin.from("consent_acceptances").delete().in("product_id", ALL_PRODUCTS);
  }

  /**
   * Writes a seat directly, carrying a booking so the case can see it stay
   * on the seat it bought and ride onto the one the move starts. A gamer's
   * seat names the seeded parent as its customer; a customer's own seat names
   * the customer twice.
   */
  async function seat(
    productId: string,
    participantId: string = TEST_IDS.GAMER,
    groupId: string | null = null,
  ): Promise<string> {
    seatCounter += 1;
    const bookingId = await insertPaidBooking(admin, {
      productId,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
      checkoutSessionId: `${CHECKOUT_SESSION_PREFIX}${seatCounter}`,
    });
    const { seatId } = await seatFixture(admin, {
      productId,
      participantId,
      customerId: TEST_IDS.CUSTOMER,
      groupId,
      bookingId,
      startCause: "booked",
    });
    seatBookings.set(seatId, bookingId);
    return seatId;
  }

  async function readSeat(seatId: string) {
    const { data, error } = await admin
      .from("seats")
      .select(
        "enrollment_id, product_id, participant_id, customer_id, booking_id, started_at, start_cause, started_by, ended_at, end_cause, ended_by",
      )
      .eq("id", seatId)
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  async function placementsOf(seatId: string) {
    const { data, error } = await admin
      .from("seat_placements")
      .select("group_id, started_at, start_cause, ended_at, end_cause")
      .eq("seat_id", seatId)
      .order("started_at");
    if (error) throw new Error(error.message);
    return data;
  }

  /** The open seats on a product. */
  async function openSeatsOn(productId: string) {
    const { data, error } = await admin
      .from("seats")
      .select("id")
      .eq("product_id", productId)
      .is("ended_at", null);
    if (error) throw new Error(error.message);
    return data.map((row) => row.id);
  }

  async function acceptancesOn(productId: string) {
    const { data, error } = await admin
      .from("consent_acceptances")
      .select("document_slug, customer_id, participant_id, accepted_by")
      .eq("product_id", productId)
      .order("document_slug");
    if (error) throw new Error(error.message);
    return data;
  }

  /** The seat is still open where it was, and the move left nothing behind. */
  async function expectNotMoved(seatId: string, target: string) {
    expect((await readSeat(seatId)).ended_at).toBeNull();
    expect(await openSeatsOn(target)).toEqual([]);
  }

  function move(
    seatId: string,
    targetProductId: string,
    options: { expectedSource?: string; groupId?: string } = {},
  ) {
    return adminAuth.rpc("admin_move_seat", {
      p_seat_id: seatId,
      p_target_product_id: targetProductId,
      p_expected_source_product_id: options.expectedSource ?? SOURCE,
      p_group_id: options.groupId,
    });
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);
    // Uncapped: the seat cap is deliberately not enforced by this RPC.
    await createTestProduct({ id: SOURCE, billingMode: "free", forParents: true, seatCount: null });
    await createTestProduct({
      id: FREE_TARGET,
      billingMode: "free",
      forParents: true,
      seatCount: null,
    });
    await createTestProduct({
      id: PAID_CAMP,
      productType: "camp",
      billingMode: "paid",
      endDate: "2099-12-31",
      seatCount: null,
    });
    await createTestProduct({
      id: SUBSCRIPTION_CLUB,
      productType: "consumer_club",
      billingMode: "paid",
      seatCount: null,
    });
    await createTestProduct({
      id: PARENTS_ONLY,
      productType: "camp",
      billingMode: "free",
      forGamers: false,
      forParents: true,
      endDate: "2099-12-31",
      seatCount: null,
    });

    const { error: groupError } = await admin.from("product_groups").insert([
      { id: FREE_TARGET_GROUP, product_id: FREE_TARGET, name: "Target group" },
      { id: PAID_CAMP_GROUP, product_id: PAID_CAMP, name: "Camp group" },
      { id: SOURCE_GROUP, product_id: SOURCE, name: "Source group" },
    ]);
    if (groupError) throw new Error(`group fixtures failed: ${groupError.message}`);

    const { error: consentError } = await admin.from("product_required_consents").insert([
      { product_id: FREE_TARGET, document_slug: TERMS },
      { product_id: FREE_TARGET, document_slug: PRIVACY },
    ]);
    if (consentError) {
      throw new Error(`consent fixtures failed: ${consentError.message}`);
    }
  });

  beforeEach(clearRows);
  afterAll(async () => {
    await clearRows();
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  it("ends the seat, starts one on the target's enrollment and returns both", async () => {
    const seatId = await seat(SOURCE, TEST_IDS.GAMER, SOURCE_GROUP);

    const { data, error } = await move(seatId, FREE_TARGET);

    expect(error).toBeNull();
    const parsed = movedSeat.parse(data);
    expect(parsed).toMatchObject({
      source_seat_id: seatId,
      source_product_id: SOURCE,
      target_product_id: FREE_TARGET,
      // The shared placement rule: a no-charge target with exactly one group.
      group_id: FREE_TARGET_GROUP,
      customer_id: TEST_IDS.CUSTOMER,
      participant_id: TEST_IDS.GAMER,
    });

    const old = await readSeat(seatId);
    expect(old).toMatchObject({
      product_id: SOURCE,
      end_cause: "moved",
      ended_by: TEST_IDS.ADMIN,
      // The booking stays with the seat it bought.
      booking_id: seatBookings.get(seatId),
    });
    expect(await placementsOf(seatId)).toEqual([
      expect.objectContaining({ group_id: SOURCE_GROUP, ended_at: old.ended_at, end_cause: "seat_ended" }),
    ]);

    const started = await readSeat(parsed.target_seat_id);
    expect(started).toMatchObject({
      enrollment_id: parsed.target_enrollment_id,
      product_id: FREE_TARGET,
      participant_id: TEST_IDS.GAMER,
      customer_id: TEST_IDS.CUSTOMER,
      // The booking travels with the family onto the new seat, as on the old.
      booking_id: seatBookings.get(seatId),
      start_cause: "moved",
      started_by: TEST_IDS.ADMIN,
      ended_at: null,
    });
    expect(started.started_at).toBe(old.ended_at);
    expect(await placementsOf(parsed.target_seat_id)).toEqual([
      expect.objectContaining({
        group_id: FREE_TARGET_GROUP,
        started_at: old.ended_at,
        start_cause: "with_seat",
        ended_at: null,
      }),
    ]);
  });

  it("records the target's required consents on the family's behalf, stamped with the admin", async () => {
    const seatId = await seat(SOURCE);

    const { error } = await move(seatId, FREE_TARGET);

    expect(error).toBeNull();
    expect(await acceptancesOn(FREE_TARGET)).toEqual([
      {
        document_slug: PRIVACY,
        customer_id: TEST_IDS.CUSTOMER,
        participant_id: TEST_IDS.GAMER,
        accepted_by: TEST_IDS.ADMIN,
      },
      {
        document_slug: TERMS,
        customer_id: TEST_IDS.CUSTOMER,
        participant_id: TEST_IDS.GAMER,
        accepted_by: TEST_IDS.ADMIN,
      },
    ]);
  });

  it("moves a seat to a paid camp and leaves it in the unassigned inbox", async () => {
    // The camp has exactly one group, so NULL here is the money deciding it,
    // not an empty group list.
    const seatId = await seat(SOURCE);

    const { data, error } = await move(seatId, PAID_CAMP);

    expect(error).toBeNull();
    const parsed = movedSeat.parse(data);
    expect(parsed.target_product_id).toBe(PAID_CAMP);
    expect(parsed.group_id).toBeNull();
    expect(await placementsOf(parsed.target_seat_id)).toEqual([]);
    // A target requiring nothing writes no acceptance.
    expect(await acceptancesOn(PAID_CAMP)).toEqual([]);
  });

  it("places the seat in the group the admin names", async () => {
    const seatId = await seat(SOURCE);

    const { data, error } = await move(seatId, PAID_CAMP, { groupId: PAID_CAMP_GROUP });

    expect(error).toBeNull();
    const parsed = movedSeat.parse(data);
    expect(parsed.group_id).toBe(PAID_CAMP_GROUP);
    expect((await placementsOf(parsed.target_seat_id)).map((p) => p.group_id)).toEqual([
      PAID_CAMP_GROUP,
    ]);
  });

  it("moves a paid camp seat onward to a free product — the source's billing is not asked", async () => {
    const seatId = await seat(PAID_CAMP);

    const { error } = await move(seatId, FREE_TARGET, { expectedSource: PAID_CAMP });

    expect(error).toBeNull();
    expect(await openSeatsOn(FREE_TARGET)).toHaveLength(1);
    expect(await openSeatsOn(PAID_CAMP)).toEqual([]);
  });

  it("moves a parent's own seat to a product open to parents", async () => {
    const seatId = await seat(SOURCE, TEST_IDS.CUSTOMER);

    const { data, error } = await move(seatId, PARENTS_ONLY);

    expect(error).toBeNull();
    const parsed = movedSeat.parse(data);
    expect(parsed.participant_id).toBe(TEST_IDS.CUSTOMER);
    expect(parsed.customer_id).toBe(TEST_IDS.CUSTOMER);
    expect((await readSeat(parsed.target_seat_id)).product_id).toBe(PARENTS_ONLY);
  });

  it("refuses a gamer's seat on a product not open to gamers", async () => {
    const seatId = await seat(SOURCE, TEST_IDS.GAMER);

    const { error } = await move(seatId, PARENTS_ONLY);

    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("not open to gamers");
    await expectNotMoved(seatId, PARENTS_ONLY);
  });

  it("refuses a parent's own seat on a product not open to parents", async () => {
    const seatId = await seat(SOURCE, TEST_IDS.CUSTOMER);

    const { error } = await move(seatId, PAID_CAMP);

    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("not open to parents");
    await expectNotMoved(seatId, PAID_CAMP);
  });

  it("refuses a target that is the source", async () => {
    const seatId = await seat(SOURCE);

    const { error } = await move(seatId, SOURCE);

    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("(same product)");
  });

  it("refuses a seat that has ended", async () => {
    const seatId = await seat(SOURCE);
    const ended = await admin.rpc("end_seat", { p_seat_id: seatId, p_cause: "admin_removed" });
    expect(ended.error).toBeNull();

    const { error } = await move(seatId, FREE_TARGET);

    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("not active");
    expect(await openSeatsOn(FREE_TARGET)).toEqual([]);
  });

  it("refuses a seat that has already moved — a stale sheet pressed again", async () => {
    const seatId = await seat(SOURCE);
    expect((await move(seatId, PAID_CAMP)).error).toBeNull();

    const { error } = await move(seatId, FREE_TARGET);

    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("the seat has moved");
    expect(await openSeatsOn(FREE_TARGET)).toEqual([]);
    expect(await openSeatsOn(PAID_CAMP)).toHaveLength(1);
  });

  it("refuses a seat with a live subscription — it moves through the club switch", async () => {
    const seatId = await seat(SOURCE);
    const { error: subError } = await admin.from("family_subscriptions").insert({
      seat_id: seatId,
      customer_id: TEST_IDS.CUSTOMER,
      stripe_subscription_id: "sub_admin_move_seat_live",
      stripe_customer_id: "cus_admin_move_seat_live",
      stripe_price_id: "price_admin_move_seat_live",
      currency: "eur",
      status: "active",
    });
    if (subError) throw new Error(subError.message);

    const { error } = await move(seatId, FREE_TARGET);

    expect(error?.code).toBe("55000");
    await expectNotMoved(seatId, FREE_TARGET);
  });

  it("moves a seat whose subscription is cancelled — that is no live subscription", async () => {
    const seatId = await seat(SOURCE);
    const { error: subError } = await admin.from("family_subscriptions").insert({
      seat_id: seatId,
      customer_id: TEST_IDS.CUSTOMER,
      stripe_subscription_id: "sub_admin_move_seat_cancelled",
      stripe_customer_id: "cus_admin_move_seat_cancelled",
      stripe_price_id: "price_admin_move_seat_cancelled",
      currency: "eur",
      status: "cancelled",
    });
    if (subError) throw new Error(subError.message);

    const { error } = await move(seatId, FREE_TARGET);

    expect(error).toBeNull();
    expect(await openSeatsOn(FREE_TARGET)).toHaveLength(1);
    // The cancelled row stays on the seat it belonged to.
    const { data: sub } = await admin
      .from("family_subscriptions")
      .select("seat_id")
      .eq("stripe_subscription_id", "sub_admin_move_seat_cancelled")
      .single();
    expect(sub?.seat_id).toBe(seatId);
  });

  it("refuses a subscription-shaped target", async () => {
    const seatId = await seat(SOURCE);

    const { error } = await move(seatId, SUBSCRIPTION_CLUB);

    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("is a subscription club");
    await expectNotMoved(seatId, SUBSCRIPTION_CLUB);
  });

  it("refuses a group of the source — the mistake a sheet opened there makes", async () => {
    const seatId = await seat(SOURCE);

    const { error } = await move(seatId, FREE_TARGET, { groupId: SOURCE_GROUP });

    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("is not a group of the target");
    await expectNotMoved(seatId, FREE_TARGET);
    // The statement rolled back whole: no acceptance outlives the refusal.
    expect(await acceptancesOn(FREE_TARGET)).toEqual([]);
  });

  it("refuses a seat that is not on the product the sheet read it on", async () => {
    const seatId = await seat(SOURCE);

    const { error } = await move(seatId, FREE_TARGET, { expectedSource: PAID_CAMP });

    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(error?.message).toContain("the seat has moved");
    await expectNotMoved(seatId, FREE_TARGET);
  });

  it("is refused by the tables when the participant already holds a seat on the target", async () => {
    // A second open seat in the participant's enrollment on the target. Not
    // pre-checked: the table is the answer.
    const seatId = await seat(SOURCE);
    const heldOnTarget = await seat(FREE_TARGET);

    const { error } = await move(seatId, FREE_TARGET);

    expect(error?.code).toBe("23505");
    expect((await readSeat(seatId)).ended_at).toBeNull();
    expect(await openSeatsOn(FREE_TARGET)).toEqual([heldOnTarget]);
    expect(await acceptancesOn(FREE_TARGET)).toEqual([]);
  });

  it("refuses an unknown seat", async () => {
    const { error } = await move("00000000-0000-0000-0000-00000000dead", FREE_TARGET);

    expect(error?.code).toBe("P0002");
  });

  it("refuses an unknown target product", async () => {
    const seatId = await seat(SOURCE);

    const { error } = await move(seatId, "00000000-0000-0000-0000-00000000dead");

    expect(error?.code).toBe("P0002");
    expect((await readSeat(seatId)).ended_at).toBeNull();
  });
});
