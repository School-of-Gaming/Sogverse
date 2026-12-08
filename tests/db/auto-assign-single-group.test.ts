import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import { createTestProduct, deleteTestProducts, eraseEnrollments } from "./product-helpers";
import { enrolled, kindOnly } from "./seat-rpc-results";

const kindOf = (data: unknown) => kindOnly.parse(data).kind;

/**
 * Automatic placement into a product's single group.
 *
 * The rule under test is one predicate with two halves, and every case below
 * moves exactly one of them: the product charges nothing (billing_mode 'free'
 * or 'external_contract') AND it has exactly one group. Both true and the new
 * seat is placed in that group; either false and it lands in the unassigned
 * inbox (no placement).
 *
 * Both instant-active writers are covered, because they are separate bodies
 * that have to agree: `create_booking` (the family self-enrollment path)
 * and `admin_enroll_participant` (comp-enrollment). The paid case is only
 * meaningful on the admin path — `create_booking` never writes a seat at
 * all for a paid shape, it returns kind='pending' and leaves the seat to the
 * Stripe webhook — so that is where the paid-stays-unassigned case lives.
 *
 * The placement's start is asserted equal to the seat's on an auto-placed
 * seat: the seat is placed from its first instant, in the step that started
 * it, rather than having the placement bolted on afterwards.
 *
 * **`public.is_no_charge` is not called directly here, and that is the design.**
 * Both writers delegate their billing gate to it, but it is granted to nobody:
 * they are SECURITY DEFINER, so they reach it as their owner, and withholding
 * the grant is what keeps it out of the Data API — a function reachable by
 * `authenticated` would owe the authorization spine a classification it has no
 * business earning. So its truth table is pinned through behaviour instead, and
 * the matrix below covers the whole enum: 'free' and 'external_contract' each
 * place a seat, 'paid' leaves one in the inbox. Nothing here asserts the missing
 * grant either — the schema's own end-state block calls the helper across
 * `enum_range` and checks that no Data API role can execute it, which runs
 * against every database built from migrations, this suite's included, and is
 * not at the mercy of how PostgREST words a refusal.
 *
 * Product UUIDs 660-66b (see the product-helpers allocation registry): six
 * products, each with its own groups, because the whole matrix is about how
 * many groups a product has and one shared product could not hold three
 * different answers at once.
 */

const FREE_ONE_GROUP = "00000000-0000-0000-0000-000000000660";
const FREE_NO_GROUPS = "00000000-0000-0000-0000-000000000661";
const FREE_TWO_GROUPS = "00000000-0000-0000-0000-000000000662";
const MUNI_ONE_GROUP = "00000000-0000-0000-0000-000000000663";
const PAID_CAMP_ONE_GROUP = "00000000-0000-0000-0000-000000000664";
const CAPPED_FREE_ONE_GROUP = "00000000-0000-0000-0000-00000000066a";

const GROUP_OF_FREE = "00000000-0000-0000-0000-000000000665";
const GROUP_A_OF_FREE_TWO = "00000000-0000-0000-0000-000000000666";
const GROUP_B_OF_FREE_TWO = "00000000-0000-0000-0000-000000000667";
const GROUP_OF_MUNI = "00000000-0000-0000-0000-000000000668";
const GROUP_OF_PAID_CAMP = "00000000-0000-0000-0000-000000000669";
const GROUP_OF_CAPPED_FREE = "00000000-0000-0000-0000-00000000066b";

const ALL_PRODUCTS = [
  FREE_ONE_GROUP,
  FREE_NO_GROUPS,
  FREE_TWO_GROUPS,
  MUNI_ONE_GROUP,
  PAID_CAMP_ONE_GROUP,
  CAPPED_FREE_ONE_GROUP,
];

// Non-consumer products need a non-null end_date
// (chk_products_non_consumer_has_end_date), and it must not have passed or the
// effective-status gate reads the product as completed and refuses signups.
const FAR_FUTURE = "2099-12-31";

describe("automatic placement into a single group", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;

  /**
   * The seat a participant holds on a product, read past RLS, with the group
   * its placement puts it in (NULL in the unassigned inbox) and when that
   * placement started.
   */
  async function seatOn(productId: string, participantId: string) {
    const { data } = await admin
      .from("seats")
      .select("started_at, ended_at, seat_placements(group_id, started_at, start_cause)")
      .eq("product_id", productId)
      .eq("participant_id", participantId)
      .single();
    if (!data) return null;
    const placement = data.seat_placements.at(0);
    if (placement) {
      expect(placement.start_cause).toBe("with_seat");
      expect(new Date(placement.started_at).getTime()).toBe(
        new Date(data.started_at).getTime(),
      );
    }
    return {
      status: data.ended_at === null ? "held" : "ended",
      group_id: placement?.group_id ?? null,
      group_joined_at: placement?.started_at ?? null,
    };
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);

    // Free consumer clubs — a shape comp-enrollment allows, and the cheapest product
    // to build three times over. seatCount null so no case can be answered by
    // the seat cap instead of by the placement rule.
    for (const id of [FREE_ONE_GROUP, FREE_NO_GROUPS, FREE_TWO_GROUPS]) {
      await createTestProduct({
        id,
        productType: "consumer_club",
        billingMode: "free",
        seatCount: null,
      });
    }

    await createTestProduct({
      id: MUNI_ONE_GROUP,
      productType: "municipality_club",
      billingMode: "external_contract",
      locationId: TEST_IDS.LOCATION_MUNICIPALITY,
      endDate: FAR_FUTURE,
      seatCount: null,
    });

    // The same free club, capped at a single seat: the one product here whose
    // seat cap can be reached, so it is where "the cap answers first" is asked.
    await createTestProduct({
      id: CAPPED_FREE_ONE_GROUP,
      productType: "consumer_club",
      billingMode: "free",
      seatCount: 1,
    });

    // Paid, and comp-enrollable: the refusal in admin_enroll_participant is the
    // pair (consumer_club, paid), so a paid CAMP is the product that reaches
    // the INSERT while still having money on its seat.
    await createTestProduct({
      id: PAID_CAMP_ONE_GROUP,
      productType: "camp",
      billingMode: "paid",
      seatCount: null,
      startDate: "2099-06-01",
      endDate: "2099-06-05",
    });

    const { error } = await admin.from("product_groups").insert([
      { id: GROUP_OF_FREE, product_id: FREE_ONE_GROUP, name: "The only group" },
      { id: GROUP_A_OF_FREE_TWO, product_id: FREE_TWO_GROUPS, name: "Group A" },
      { id: GROUP_B_OF_FREE_TWO, product_id: FREE_TWO_GROUPS, name: "Group B" },
      { id: GROUP_OF_MUNI, product_id: MUNI_ONE_GROUP, name: "The only group" },
      {
        id: GROUP_OF_PAID_CAMP,
        product_id: PAID_CAMP_ONE_GROUP,
        name: "The only group",
      },
      {
        id: GROUP_OF_CAPPED_FREE,
        product_id: CAPPED_FREE_ONE_GROUP,
        name: "The only group",
      },
    ]);
    if (error) throw new Error(`seeding groups failed: ${error.message}`);
  });

  beforeEach(async () => {
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  describe("create_booking — the family self-enrollment path", () => {
    function register(
      productId: string,
      shape: "free" | "external",
      gamerId: string = TEST_IDS.GAMER,
    ) {
      return admin.rpc("create_booking", {
        p_product_id: productId,
        p_participant_id: gamerId,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: shape,
        p_currency: "eur",
      });
    }

    it("places a free signup into the product's only group", async () => {
      const res = await register(FREE_ONE_GROUP, "free");
      expect(res.error).toBeNull();
      expect(kindOf(res.data)).toBe(
        "free_active",
      );

      const seat = await seatOn(FREE_ONE_GROUP, TEST_IDS.GAMER);
      expect(seat?.status).toBe("held");
      expect(seat?.group_id).toBe(GROUP_OF_FREE);
      expect(seat?.group_joined_at).not.toBeNull();
    });

    it("leaves a free signup unassigned when the product has no groups", async () => {
      const res = await register(FREE_NO_GROUPS, "free");
      expect(res.error).toBeNull();

      const seat = await seatOn(FREE_NO_GROUPS, TEST_IDS.GAMER);
      expect(seat?.status).toBe("held");
      expect(seat?.group_id).toBeNull();
      expect(seat?.group_joined_at).toBeNull();
    });

    it("leaves a free signup unassigned when the product has two groups", async () => {
      // Two groups is a real placement decision, and it stays a human's — the
      // inbox is doing its job here rather than being clerical overhead.
      const res = await register(FREE_TWO_GROUPS, "free");
      expect(res.error).toBeNull();

      const seat = await seatOn(FREE_TWO_GROUPS, TEST_IDS.GAMER);
      expect(seat?.status).toBe("held");
      expect(seat?.group_id).toBeNull();
    });

    it("places a municipality (external_contract) signup into the only group", async () => {
      // The half of the rule that matters most in practice: a municipality club
      // takes a whole school year's intake, and every one of those seats was
      // landing in the inbox to be dragged into the single column by hand.
      const res = await register(MUNI_ONE_GROUP, "external");
      expect(res.error).toBeNull();
      expect(kindOf(res.data)).toBe(
        "external_active",
      );

      const seat = await seatOn(MUNI_ONE_GROUP, TEST_IDS.GAMER);
      expect(seat?.group_id).toBe(GROUP_OF_MUNI);
      expect(seat?.group_joined_at).not.toBeNull();
    });

    it("places every signup into the same single group, not just the first", async () => {
      const firstRes = await register(FREE_ONE_GROUP, "free", TEST_IDS.GAMER);
      expect(firstRes.error).toBeNull();
      const secondRes = await register(FREE_ONE_GROUP, "free", TEST_IDS.GAMER_2);
      expect(secondRes.error).toBeNull();

      const first = await seatOn(FREE_ONE_GROUP, TEST_IDS.GAMER);
      const second = await seatOn(FREE_ONE_GROUP, TEST_IDS.GAMER_2);
      expect(first?.group_id).toBe(GROUP_OF_FREE);
      expect(second?.group_id).toBe(GROUP_OF_FREE);
    });

    it("refuses a signup past the seat cap, writing and placing nothing", async () => {
      // The cap gate and the placement on the same product, in that order, and
      // both halves are needed. The first signup is BELOW the cap and is
      // genuinely placed, which is what stops the refusal below from passing on
      // a product where placement is simply broken. The second is AT the cap: it
      // answers 'full', and the product afterwards is exactly what the first
      // signup left — one seat, one placement. So the refusal wrote nothing and
      // placed nobody, which is the whole of what the gate sitting above the
      // group read is observable as.
      const firstRes = await register(
        CAPPED_FREE_ONE_GROUP,
        "free",
        TEST_IDS.GAMER,
      );
      expect(firstRes.error).toBeNull();
      const seat = await seatOn(CAPPED_FREE_ONE_GROUP, TEST_IDS.GAMER);
      expect(seat?.group_id).toBe(GROUP_OF_CAPPED_FREE);
      expect(seat?.group_joined_at).not.toBeNull();

      const secondRes = await register(
        CAPPED_FREE_ONE_GROUP,
        "free",
        TEST_IDS.GAMER_2,
      );
      expect(secondRes.error).toBeNull();
      expect(kindOf(secondRes.data)).toBe(
        "full",
      );

      // Every placement on the product, read past RLS. Asserted as the whole
      // set rather than as a count: a count of one would also be satisfied by
      // the refused signup having placed itself and the seated one having lost
      // its group, and this way the placement is pinned to the one signup that
      // was entitled to it.
      const { data: rows, error } = await admin
        .from("seat_placements")
        .select("group_id, started_at, seats(participant_id)")
        .eq("product_id", CAPPED_FREE_ONE_GROUP);
      expect(error).toBeNull();
      expect(rows).toEqual([
        {
          group_id: GROUP_OF_CAPPED_FREE,
          started_at: seat!.group_joined_at,
          seats: { participant_id: TEST_IDS.GAMER },
        },
      ]);
    });
  });

  describe("admin_enroll_participant — the comp-enrollment path", () => {
    function enroll(productId: string, participantId = TEST_IDS.GAMER) {
      return adminAuth.rpc("admin_enroll_participant", {
        p_product_id: productId,
        p_participant_id: participantId,
      });
    }

    it("places a comp-enrollment into a free product's only group", async () => {
      const { data, error } = await enroll(FREE_ONE_GROUP);
      expect(error).toBeNull();
      expect(enrolled.parse(data).seat_id).toBeTruthy();

      const seat = await seatOn(FREE_ONE_GROUP, TEST_IDS.GAMER);
      expect(seat?.status).toBe("held");
      expect(seat?.group_id).toBe(GROUP_OF_FREE);
      expect(seat?.group_joined_at).not.toBeNull();
    });

    it("leaves a comp-enrollment unassigned when the product has no groups", async () => {
      const { error } = await enroll(FREE_NO_GROUPS);
      expect(error).toBeNull();

      const seat = await seatOn(FREE_NO_GROUPS, TEST_IDS.GAMER);
      expect(seat?.group_id).toBeNull();
      expect(seat?.group_joined_at).toBeNull();
    });

    it("leaves a comp-enrollment unassigned when the product has two groups", async () => {
      const { error } = await enroll(FREE_TWO_GROUPS);
      expect(error).toBeNull();

      const seat = await seatOn(FREE_TWO_GROUPS, TEST_IDS.GAMER);
      expect(seat?.group_id).toBeNull();
    });

    it("places a comp-enrollment onto a municipality club's only group", async () => {
      const { error } = await enroll(MUNI_ONE_GROUP);
      expect(error).toBeNull();

      const seat = await seatOn(MUNI_ONE_GROUP, TEST_IDS.GAMER);
      expect(seat?.group_id).toBe(GROUP_OF_MUNI);
    });

    it("leaves a PAID product's comp-enrollment unassigned, single group or not", async () => {
      // The billing half of the predicate, on the one path that can reach an
      // INSERT with money on the seat. A paid camp with exactly one group is
      // deliberately the same as it always was: the placement rule is keyed to
      // billing_mode, not to how many groups happen to exist.
      const { error } = await enroll(PAID_CAMP_ONE_GROUP);
      expect(error).toBeNull();

      const seat = await seatOn(PAID_CAMP_ONE_GROUP, TEST_IDS.GAMER);
      expect(seat?.status).toBe("held");
      expect(seat?.group_id).toBeNull();
      expect(seat?.group_joined_at).toBeNull();
    });
  });
});
