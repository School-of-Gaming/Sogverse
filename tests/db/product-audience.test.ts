import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, TablesInsert } from "@/types/database.types";
import {
  attendanceMarkResult,
  geduGroupFeed,
} from "@/services/gedu-sessions/gedu-sessions.contracts";
import { geduAssignedProduct } from "@/services/assignments/assignments.contracts";
import { productGroupsSnapshot } from "@/services/groups/groups.contracts";
import {
  callRpcRaw,
  callServiceRoleRpcResult,
  createAdminTestClient,
  createAuthenticatedClient,
  dbNow,
  utcDayOffset,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  payForBooking,
  eraseEnrollments,
  seatFixture,
} from "./product-helpers";
import { seedAssignment } from "./assignment-helpers";
import { demoted } from "./seat-rpc-results";

/**
 * A product's AUDIENCE, and the seat a parent may take on their own account.
 *
 * Three things are settled here, and they fail in different ways:
 *
 *   1. **The CHECKs.** At least one audience, and an age range present exactly
 *      when there is a gamer audience. These are the guarantees the generated
 *      TypeScript cannot see — `min_age` reads as merely nullable there — so a
 *      test is the only thing that keeps "null iff no gamer audience" true.
 *   2. **The pre-money gates.** `create_booking`, `join_waitlist` (via
 *      its guarded wrapper) and `admin_enroll_participant` all decide the same two
 *      questions: is this the payer's own seat, and does the product admit that
 *      audience. Each is asserted in BOTH directions, because a gate that
 *      refuses everything passes a one-sided test.
 *   3. **The after-money recorder is deliberately ungated.**
 *      `confirm_booking` records a seat whatever the product's
 *      audience says. That is not an oversight to be tidied up later: an admin
 *      unticking a flag between checkout and webhook would otherwise make the
 *      webhook refuse forever, and the charge would already have happened. The
 *      test below pins the decision so nobody "fixes" it.
 *
 * Plus the roster shape: an adult seat carries the participant's own email and
 * no parent name; a child seat carries the parent's and no participant email.
 * Both are parsed through the same zod contracts the app parses with, which is
 * what makes this file the coverage those contract changes need.
 */

const PRODUCT_GAMERS = "00000000-0000-0000-0000-000000000610";
const PRODUCT_PARENTS = "00000000-0000-0000-0000-000000000611";
const PRODUCT_BOTH = "00000000-0000-0000-0000-000000000612";
const GROUP_ROSTER = "00000000-0000-0000-0000-000000000613";
const PRODUCT_ROSTER = "00000000-0000-0000-0000-000000000614";
const PRODUCT_AGE_PROBE = "00000000-0000-0000-0000-000000000615";

/**
 * The database's clock, read when the file loads: the dates below are built
 * then, and they count from the database's today, the one its functions judge
 * against.
 */
const DB_NOW = await dbNow();

const YESTERDAY = utcDayOffset(DB_NOW, -1);
/**
 * When both roster seats began, placed: before YESTERDAY's session, so each
 * holder is on its register and may be marked there.
 */
const ROSTER_SEATED_AT = `${utcDayOffset(DB_NOW, -7)}T00:00:00.000Z`;

const ALL_PRODUCTS = [
  PRODUCT_GAMERS,
  PRODUCT_PARENTS,
  PRODUCT_BOTH,
  PRODUCT_ROSTER,
  PRODUCT_AGE_PROBE,
];

describe("product audience", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let customerAuth: SupabaseClient<Database>;
  let geduAuth: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    customerAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    geduAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.GEDU.email,
      TEST_CREDENTIALS.GEDU.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);

    // FREE consumer clubs: the free branch of create_booking writes the
    // row immediately, so a gate's verdict is observable without Stripe, and
    // admin_enroll_participant accepts them (it refuses only PAID consumer clubs,
    // whose seat needs a subscription it cannot create). The helper's default
    // start date is in the future, so these derive as `pending` and the gate
    // under test is the only thing that can refuse them.
    const common = {
      productType: "consumer_club" as const,
      billingMode: "free" as const,
      seatCount: null,
      waitlistEnabled: true,
    };

    await createTestProduct({
      ...common,
      id: PRODUCT_GAMERS,
      forGamers: true,
      forParents: false,
    });
    await createTestProduct({
      ...common,
      id: PRODUCT_PARENTS,
      forGamers: false,
      forParents: true,
    });
    await createTestProduct({
      ...common,
      id: PRODUCT_BOTH,
      forGamers: true,
      forParents: true,
    });
    await createTestProduct({
      ...common,
      id: PRODUCT_ROSTER,
      forGamers: true,
      forParents: true,
      startDate: utcDayOffset(DB_NOW, -30),
      // A slot on yesterday's weekday, so the group has one finished session an
      // attendance mark can land on. 09:00 UTC has passed on any day already in
      // the past, which is what record_attendance's roll-call boundary needs.
      slots: [
        {
          weekday: (new Date(`${YESTERDAY}T00:00:00Z`).getUTCDay() + 6) % 7,
          startTime: "09:00",
        },
      ],
    });

    for (const id of ALL_PRODUCTS.filter((p) => p !== PRODUCT_AGE_PROBE)) {
      await admin.from("product_translations").insert({
        product_id: id,
        locale: "en",
        name: "Audience fixture",
        short_description: "Seeded by product-audience.test.ts",
      });
    }

    // The roster fixture: one adult seat and one child seat in the same group,
    // so the two row shapes are compared side by side rather than in isolation.
    await admin
      .from("product_groups")
      .insert({ id: GROUP_ROSTER, product_id: PRODUCT_ROSTER, name: "Mixed" });
    await seedAssignment(admin, { groupId: GROUP_ROSTER, geduId: TEST_IDS.GEDU, productId: PRODUCT_ROSTER });
    await seatFixture(admin, {
      productId: PRODUCT_ROSTER,
      groupId: GROUP_ROSTER,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      startedAt: ROSTER_SEATED_AT,
    });
    // The self seat: participant IS the customer. No CHECK forbids it, and its
    // presence here is the proof of that.
    await seatFixture(admin, {
      productId: PRODUCT_ROSTER,
      groupId: GROUP_ROSTER,
      participantId: TEST_IDS.CUSTOMER,
      customerId: TEST_IDS.CUSTOMER,
      startedAt: ROSTER_SEATED_AT,
    });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  /** Everything except the roster fixture, which the roster block relies on. */
  beforeEach(async () => {
    const products = [PRODUCT_GAMERS, PRODUCT_PARENTS, PRODUCT_BOTH];
    await admin.from("waitlist_entries").delete().in("product_id", products);
    await eraseEnrollments(admin, (q) => q.in("product_id", products));
  });

  // -------------------------------------------------------------------------
  // The CHECKs
  // -------------------------------------------------------------------------

  describe("the audience and age constraints", () => {
    // Every case writes the same id, so each starts from "the row is not
    // there" rather than from whatever the previous case left behind.
    beforeEach(async () => {
      await deleteTestProducts(admin, [PRODUCT_AGE_PROBE]);
    });

    afterAll(async () => {
      await deleteTestProducts(admin, [PRODUCT_AGE_PROBE]);
    });

    /**
     * A products row with everything but the audience/age columns decided. It
     * goes in through the fixture with a slot, since the database refuses a
     * product with no slot at commit, so a CHECK is the only thing that can
     * refuse it.
     */
    function probeRow(fields: {
      for_gamers: boolean;
      for_parents: boolean;
      min_age: number | null;
      max_age: number | null;
    }) {
      return {
        id: PRODUCT_AGE_PROBE,
        product_type: "consumer_club" as const,
        billing_mode: "free" as const,
        topic: "minecraft_java" as const,
        delivery_mode: "online" as const,
        is_visible: false,
        timezone: "UTC",
        // Required by the column. Nothing in these probes turns on it.
        start_date: "2099-01-01",
        spoken_language_code: "en" as const,
        registration_opens_at: "2020-01-01T00:00:00Z",
        created_by: TEST_IDS.ADMIN,
        ...fields,
      };
    }

    /** Writes a probe row with one slot: PostgREST's refusal, or null. */
    async function insertProbe(
      row: TablesInsert<"products">,
    ): Promise<{ message: string | null } | null> {
      const result = await callServiceRoleRpcResult("_test_create_product", {
        p_product: row,
        p_slots: [{ weekday: 0, start_time: "10:00", duration_minutes: 60 }],
      });
      return result.status < 300 ? null : { message: result.message };
    }

    it("refuses a product with no audience at all", async () => {
      const error = await insertProbe(
        probeRow({
          for_gamers: false,
          for_parents: false,
          min_age: null,
          max_age: null,
        }),
      );
      expect(error?.message).toMatch(/chk_products_has_an_audience/);
    });

    it("requires an age range when there is a gamer audience", async () => {
      const error = await insertProbe(
        probeRow({
          for_gamers: true,
          for_parents: false,
          min_age: null,
          max_age: null,
        }),
      );
      expect(error?.message).toMatch(/chk_products_ages_iff_for_gamers/);
    });

    it("refuses half an age range", async () => {
      const error = await insertProbe(
        probeRow({
          for_gamers: true,
          for_parents: false,
          min_age: 7,
          max_age: null,
        }),
      );
      expect(error?.message).toMatch(/chk_products_ages_iff_for_gamers/);
    });

    it("forbids an age range when there is no gamer audience", async () => {
      // The other direction, and the one that keeps "18+" out of the data: an
      // adults-only product says who it is for through its audience, never
      // through an age.
      const error = await insertProbe(
        probeRow({
          for_gamers: false,
          for_parents: true,
          min_age: 18,
          max_age: 99,
        }),
      );
      expect(error?.message).toMatch(/chk_products_ages_iff_for_gamers/);
    });

    it("accepts an adults-only product with no ages", async () => {
      // Without this the four refusals above would be satisfied by a CHECK that
      // rejects everything.
      const error = await insertProbe(
        probeRow({
          for_gamers: false,
          for_parents: true,
          min_age: null,
          max_age: null,
        }),
      );
      expect(error).toBeNull();
    });

    it("still refuses an inverted range on a gamer product", async () => {
      const error = await insertProbe(
        probeRow({
          for_gamers: true,
          for_parents: false,
          min_age: 12,
          max_age: 7,
        }),
      );
      expect(error?.message).toMatch(/chk_products_age_range/);
    });
  });

  // -------------------------------------------------------------------------
  // create_booking — the pre-money signup gate
  // -------------------------------------------------------------------------

  describe("create_booking", () => {
    /**
     * Service-role only, so the admin client is the caller — which is exactly
     * how the checkout route reaches it. There is no auth.uid() inside, so the
     * "self" invariant it can express is participant = p_customer_id, and the
     * route is what pins p_customer_id to the session user.
     */
    function signup(productId: string, participantId: string, customerId: string) {
      return admin.rpc("create_booking", {
        p_product_id: productId,
        p_participant_id: participantId,
        p_customer_id: customerId,
        p_purchase_shape: "free",
        p_currency: "eur",
      });
    }

    it("lets a parent take their own seat on a for-parents product", async () => {
      const { data, error } = await signup(
        PRODUCT_PARENTS,
        TEST_IDS.CUSTOMER,
        TEST_IDS.CUSTOMER,
      );
      expect(error).toBeNull();
      expect(data).toMatchObject({ kind: "free_active" });

      const { data: row } = await admin
        .from("seats")
        .select("participant_id, customer_id")
        .eq("product_id", PRODUCT_PARENTS)
        .single();
      expect(row?.participant_id).toBe(TEST_IDS.CUSTOMER);
      expect(row?.customer_id).toBe(TEST_IDS.CUSTOMER);
    });

    it("refuses a parent's own seat on a gamers-only product", async () => {
      const { error } = await signup(
        PRODUCT_GAMERS,
        TEST_IDS.CUSTOMER,
        TEST_IDS.CUSTOMER,
      );
      expect(error?.message).toMatch(/not open to parents/);
    });

    it("refuses a child's seat on a parents-only product", async () => {
      const { error } = await signup(
        PRODUCT_PARENTS,
        TEST_IDS.GAMER,
        TEST_IDS.CUSTOMER,
      );
      expect(error?.message).toMatch(/not open to gamers/);
    });

    it("refuses enrolling another adult, on any audience", async () => {
      // The parent-link requirement is what makes this impossible, and it is
      // the same for an adult seat — an unlinked adult fails it exactly as an unlinked
      // child does. Asserted on the for-parents product, where the audience
      // itself would not have stopped them.
      const { error } = await signup(
        PRODUCT_PARENTS,
        TEST_IDS.CUSTOMER_2,
        TEST_IDS.CUSTOMER,
      );
      expect(error?.message).toMatch(/is not the parent of/);
    });

    it("still enrolls a child on a gamers-only product", async () => {
      const { data, error } = await signup(
        PRODUCT_GAMERS,
        TEST_IDS.GAMER,
        TEST_IDS.CUSTOMER,
      );
      expect(error).toBeNull();
      expect(data).toMatchObject({ kind: "free_active" });
    });

    it("takes both a parent and a child on a mixed-audience product", async () => {
      const parent = await signup(
        PRODUCT_BOTH,
        TEST_IDS.CUSTOMER,
        TEST_IDS.CUSTOMER,
      );
      const child = await signup(
        PRODUCT_BOTH,
        TEST_IDS.GAMER,
        TEST_IDS.CUSTOMER,
      );
      expect(parent.error).toBeNull();
      expect(child.error).toBeNull();

      // A parent seat consumes a seat like any other, so both are here.
      const { count } = await admin
        .from("seats")
        .select("id", { count: "exact", head: true })
        .eq("product_id", PRODUCT_BOTH);
      expect(count).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // join_waitlist, through its guarded wrapper
  // -------------------------------------------------------------------------

  describe("join_product_waitlist", () => {
    // The engine takes no auth.uid() and has no grants; the wrapper is what
    // pins the customer to the session, so a customer client is the only way
    // to exercise the self case as the product actually meets it.
    it("lets a parent queue for their own seat on a for-parents product", async () => {
      const { data, error } = await customerAuth.rpc("join_product_waitlist", {
        p_product_id: PRODUCT_PARENTS,
        p_participant_id: TEST_IDS.CUSTOMER,
      });
      expect(error).toBeNull();
      expect(data).toMatchObject({ status: "waitlisted", waitlist_position: 1 });

      const { data: row } = await admin
        .from("waitlist_entries")
        .select("participant_id, customer_id")
        .eq("product_id", PRODUCT_PARENTS)
        .single();
      expect(row).toMatchObject({
        participant_id: TEST_IDS.CUSTOMER,
        customer_id: TEST_IDS.CUSTOMER,
      });
    });

    it("refuses a parent's own queue spot on a gamers-only product", async () => {
      const { error } = await customerAuth.rpc("join_product_waitlist", {
        p_product_id: PRODUCT_GAMERS,
        p_participant_id: TEST_IDS.CUSTOMER,
      });
      expect(error?.message).toMatch(/not open to parents/);
    });

    it("refuses a child's queue spot on a parents-only product", async () => {
      const { error } = await customerAuth.rpc("join_product_waitlist", {
        p_product_id: PRODUCT_PARENTS,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(error?.message).toMatch(/not open to gamers/);
    });

    it("still queues a child on a gamers-only product", async () => {
      const { data, error } = await customerAuth.rpc("join_product_waitlist", {
        p_product_id: PRODUCT_GAMERS,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(error).toBeNull();
      expect(data).toMatchObject({ status: "waitlisted" });
    });
  });

  // -------------------------------------------------------------------------
  // NULL ids are nobody — the fail-closed operator, pinned
  // -------------------------------------------------------------------------

  describe("NULL participant/customer ids", () => {
    /**
     * The gates test "self" with plain `=`, chosen over IS NOT DISTINCT FROM
     * precisely so that a NULL id falls through to the parent-link arm and is
     * refused, instead of two NULLs reading as a self seat (the gate itself
     * documents the choice). These cases make that operator swap fail
     * loudly: under IS NOT DISTINCT FROM, both calls below would pass the
     * audience gate as "self seats" rather than raising the parent-link
     * refusal asserted here. Typed clients and the routes already forbid null
     * ids — the raw HTTP caller is the point: the DB gate is the last line,
     * and it must hold for a caller that skips all of them.
     */
    it("create_booking refuses NULL/NULL as nobody's seat", async () => {
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is unset");
      const result = await callRpcRaw(serviceKey, "create_booking", {
        p_product_id: PRODUCT_PARENTS,
        p_participant_id: null,
        p_customer_id: null,
        p_purchase_shape: "free",
        p_currency: "eur",
      });
      expect(result.message).toMatch(/is not the parent of/);
    });

    it("join_product_waitlist refuses a NULL participant", async () => {
      const { data } = await customerAuth.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("customer session has no access token");
      const result = await callRpcRaw(token, "join_product_waitlist", {
        p_product_id: PRODUCT_PARENTS,
        p_participant_id: null,
      });
      expect(result.message).toMatch(/is not the parent of/);
    });
  });

  // -------------------------------------------------------------------------
  // admin_enroll_participant — the comp-enrollment path
  // -------------------------------------------------------------------------

  describe("admin_enroll_participant", () => {
    it("comp-enrolls an adult as their own customer on a for-parents product", async () => {
      // This RPC is told no customer — it derives one. For a `customer` profile
      // that derivation is "themselves", which is the whole self case.
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: PRODUCT_PARENTS,
        p_participant_id: TEST_IDS.CUSTOMER_2,
      });
      expect(error).toBeNull();
      expect(data).toMatchObject({ customer_id: TEST_IDS.CUSTOMER_2 });
    });

    it("refuses an adult on a gamers-only product", async () => {
      const { error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: PRODUCT_GAMERS,
        p_participant_id: TEST_IDS.CUSTOMER_2,
      });
      expect(error?.message).toMatch(/not open to parents/);
    });

    it("refuses a child on a parents-only product", async () => {
      const { error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: PRODUCT_PARENTS,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(error?.message).toMatch(/not open to gamers/);
    });

    it("still resolves a child's customer through the parent link", async () => {
      const { data, error } = await adminAuth.rpc("admin_enroll_participant", {
        p_product_id: PRODUCT_GAMERS,
        p_participant_id: TEST_IDS.GAMER,
      });
      expect(error).toBeNull();
      expect(data).toMatchObject({ customer_id: TEST_IDS.CUSTOMER });
    });
  });

  // -------------------------------------------------------------------------
  // confirm_booking — deliberately ungated
  // -------------------------------------------------------------------------

  describe("confirm_booking", () => {
    it("records a parent's own seat on a GAMERS-ONLY product, with no audience check", async () => {
      // Not a bug, and not an oversight to be fixed by a later change. This is
      // the after-money recorder: it is reached only through the
      // signature-verified Stripe webhook, with metadata our own server wrote
      // after create_booking had already validated the same tuple. An
      // audience gate here would defend against no attacker and would create a
      // charged-without-seat failure the moment an admin edited a flag mid-
      // checkout. The refusal belongs before the money, and it is asserted
      // above; this test exists so nobody adds a second one after it.
      const { data, error } = await payForBooking(admin, PRODUCT_GAMERS, TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER, "cs_test_audience_self_seat");
      expect(error).toBeNull();
      expect(data).toMatchObject({ kind: "settled", idempotent: false });

      const { data: row } = await admin
        .from("seats")
        .select("participant_id, customer_id, ended_at")
        .eq("product_id", PRODUCT_GAMERS)
        .single();
      expect(row).toMatchObject({
        participant_id: TEST_IDS.CUSTOMER,
        customer_id: TEST_IDS.CUSTOMER,
        ended_at: null,
      });
    });
  });

  // -------------------------------------------------------------------------
  // The roster RPCs' contact fields
  // -------------------------------------------------------------------------

  describe("roster contact fields", () => {
    it("gives the gedu feed an own-email for the adult and a parent email for the child", async () => {
      const { data, error } = await geduAuth.rpc("get_gedu_group_feed", {
        p_group_id: GROUP_ROSTER,
      });
      expect(error).toBeNull();

      const feed = geduGroupFeed.parse(data);
      const adult = feed.roster.find((r) => r.participant_id === TEST_IDS.CUSTOMER);
      const child = feed.roster.find((r) => r.participant_id === TEST_IDS.GAMER);

      expect(adult?.participant_email).toBe(TEST_CREDENTIALS.CUSTOMER.email);
      // A gamer's own profile email is the synthetic
      // @gamer.sogverse.internal handle, which is why the field is emitted for
      // adults only rather than for "the participant, whoever they are".
      expect(child?.participant_email).toBeNull();
      expect(child?.parent_email).toBe(TEST_CREDENTIALS.CUSTOMER.email);
    });

    it("carries the same field on the assigned-product roster", async () => {
      const { data, error } = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_ROSTER,
      });
      expect(error).toBeNull();

      const result = geduAssignedProduct.parse(data);
      const mine = result.groups.find((g) => g.id === GROUP_ROSTER);
      const adult = mine?.roster?.find((r) => r.participant_id === TEST_IDS.CUSTOMER);
      const child = mine?.roster?.find((r) => r.participant_id === TEST_IDS.GAMER);

      expect(adult?.participant_email).toBe(TEST_CREDENTIALS.CUSTOMER.email);
      expect(child?.participant_email).toBeNull();
    });

    it("gives the admin groups snapshot an email where a child row has a parent name", async () => {
      const { data, error } = await adminAuth.rpc(
        "get_product_groups_with_details",
        { p_product_id: PRODUCT_ROSTER },
      );
      expect(error).toBeNull();

      const snapshot = productGroupsSnapshot.parse(data);
      const group = snapshot.groups.find((g) => g.id === GROUP_ROSTER);
      const adult = group?.members.find(
        (p) => p.participant_id === TEST_IDS.CUSTOMER,
      );
      const child = group?.members.find(
        (p) => p.participant_id === TEST_IDS.GAMER,
      );

      // An adult has no linked parent, so the two name fields are empty and the
      // email is the only contact the chip can show. The child row is the exact
      // mirror.
      expect(adult?.participant_email).toBe(TEST_CREDENTIALS.CUSTOMER.email);
      expect(adult?.parent_first_name).toBeNull();
      expect(adult?.parent_email).toBeNull();
      expect(child?.participant_email).toBeNull();
      expect(child?.parent_first_name).not.toBeNull();
      expect(child?.parent_email).toBe(TEST_CREDENTIALS.CUSTOMER.email);
    });

    it("carries the parent email on the unassigned and waitlist arms too", async () => {
      /** The two roster seats open now. */
      const rosterSeatIds = async () => {
        const { data, error } = await admin
          .from("seats")
          .select("id")
          .eq("product_id", PRODUCT_ROSTER)
          .in("participant_id", [TEST_IDS.CUSTOMER, TEST_IDS.GAMER])
          .is("ended_at", null);
        expect(error).toBeNull();
        return (data ?? []).map((row) => row.id);
      };
      /** Moves both roster seats through the groups panel's writer. */
      const placeSeats = async (toGroupId: string | null) => {
        const { error } = await adminAuth.rpc("apply_group_changes", {
          p_product_id: PRODUCT_ROSTER,
          p_seat_moves: (await rosterSeatIds()).map((seatId) => ({ seatId, toGroupId })),
        });
        expect(error).toBeNull();
      };
      const snapshot = async () => {
        const { data, error } = await adminAuth.rpc(
          "get_product_groups_with_details",
          { p_product_id: PRODUCT_ROSTER },
        );
        expect(error).toBeNull();
        return productGroupsSnapshot.parse(data);
      };
      const expectContacts = (
        rows: { participant_id: string; parent_email: string | null }[],
      ) => {
        const adult = rows.find((p) => p.participant_id === TEST_IDS.CUSTOMER);
        const child = rows.find((p) => p.participant_id === TEST_IDS.GAMER);
        expect(adult).toBeDefined();
        expect(adult?.parent_email).toBeNull();
        expect(child?.parent_email).toBe(TEST_CREDENTIALS.CUSTOMER.email);
      };

      const entryIds: string[] = [];
      try {
        expect(await rosterSeatIds()).toHaveLength(2);
        await placeSeats(null);
        expectContacts((await snapshot()).unassigned);

        for (const seatId of await rosterSeatIds()) {
          const { data, error } = await adminAuth.rpc("demote_to_waitlist", {
            p_seat_id: seatId,
          });
          expect(error).toBeNull();
          entryIds.push(demoted.parse(data).waitlist_entry_id);
        }
        expectContacts((await snapshot()).waitlist);
      } finally {
        // Back into the group for the blocks that follow: a promotion starts a
        // seat in the participant's enrollment, placed in the group, and a
        // seat never demoted is moved back.
        for (const entryId of entryIds) {
          const { error } = await adminAuth.rpc("promote_from_waitlist", {
            p_waitlist_entry_id: entryId,
            p_group_id: GROUP_ROSTER,
          });
          expect(error).toBeNull();
        }
        await placeSeats(GROUP_ROSTER);
      }
    });

    /**
     * The email arm keys on the ROLE, not on id equality alone.
     *
     * The manual Stripe-sub-adoption process writes seats by hand,
     * so a gamer's id transposed into customer_id is a real input the typed
     * writers cannot produce. Such a row satisfies participant_id = customer_id,
     * so an arm inferring "adult seat" from exactly that equality
     * would emit the gamer's OWN profile email — the synthetic
     * @gamer.sogverse.internal handle, which is not a mailbox — straight into a
     * gedu's copy-all-emails. The role check turns that leak into a NULL, and
     * this transposes the fixture's child row to prove it.
     */
    it("withholds the email for a transposed row where a gamer sits in customer_id", async () => {
      const { data: gamerProfile } = await admin
        .from("profiles")
        .select("email, role")
        .eq("id", TEST_IDS.GAMER)
        .single();
      // The value an equality-only arm WOULD leak: a synthetic handle.
      expect(gamerProfile?.role).toBe("gamer");
      expect(gamerProfile?.email).toContain("@gamer.sogverse.internal");

      await admin
        .from("seats")
        .update({ customer_id: TEST_IDS.GAMER })
        .eq("product_id", PRODUCT_ROSTER)
        .eq("participant_id", TEST_IDS.GAMER);
      try {
        const { data, error } = await geduAuth.rpc("get_gedu_group_feed", {
          p_group_id: GROUP_ROSTER,
        });
        expect(error).toBeNull();

        const feed = geduGroupFeed.parse(data);
        const child = feed.roster.find(
          (r) => r.participant_id === TEST_IDS.GAMER,
        );
        // Positionally an "adult seat" now, but the participant is a gamer, so
        // the address is withheld rather than leaked.
        expect(child?.participant_email).toBeNull();
      } finally {
        // Restore the child seat's customer for the blocks that follow.
        await admin
          .from("seats")
          .update({ customer_id: TEST_IDS.CUSTOMER })
          .eq("product_id", PRODUCT_ROSTER)
          .eq("participant_id", TEST_IDS.GAMER);
      }
    });
  });

  // -------------------------------------------------------------------------
  // The gedu game-account writers refuse a non-gamer target
  // -------------------------------------------------------------------------

  /**
   * The adult sits on GROUP_ROSTER and the gedu teaches it, so the scope check
   * passes and the target-role guard is the only thing left standing. A
   * minecraft_accounts row keyed to a customer is an orphan no surface renders
   * and the admin twin refuses it too.
   *
   * The Roblox writer carries the same guard over the same fixture, and
   * is asserted beside it rather than in the Roblox feature's own file: the two
   * refusals are one rule about who may hold a game identity, and splitting
   * them is how one of them ends up quietly relaxed.
   *
   * The gamer direction is not re-asserted here: gedu-session-feed.test.ts
   * already pins that an assigned gedu may edit a gamer on their roster, and
   * that test continuing to pass is what proves this guard does not refuse
   * everyone.
   */
  describe("gedu game-account writers, target role", () => {
    it("refuses a Minecraft edit aimed at an adult seat", async () => {
      const { error } = await geduAuth.rpc("set_group_member_minecraft", {
        p_participant_id: TEST_IDS.CUSTOMER,
        p_minecraft_username: "AdultShouldFail",
        p_minecraft_uuid: "",
      });
      // check_violation — distinct from the 42501 the scope check raises, which
      // is what proves scope was satisfied and the role guard is what refused.
      expect(error?.code).toBe("23514");

      // Nothing was written: the guard sits before the INSERT.
      const { data } = await admin
        .from("minecraft_accounts")
        .select("user_id")
        .eq("user_id", TEST_IDS.CUSTOMER);
      expect(data ?? []).toEqual([]);
    });

    it("refuses a Roblox edit aimed at an adult seat", async () => {
      const { error } = await geduAuth.rpc("set_group_member_roblox", {
        p_participant_id: TEST_IDS.CUSTOMER,
        p_roblox_username: "AdultShouldFail",
      });
      expect(error?.code).toBe("23514");

      const { data } = await admin
        .from("roblox_accounts")
        .select("user_id")
        .eq("user_id", TEST_IDS.CUSTOMER);
      expect(data ?? []).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Attendance for an adult seat
  // -------------------------------------------------------------------------

  /**
   * A gedu marks an adult present exactly as they mark a child, and the claim
   * is worth a test precisely because **nothing was written to make it true**.
   * `session_attendance` is participant-keyed and `record_attendance`'s target
   * check asks only "is this person on this group's active roster" — no role,
   * no parent link. So the only way this breaks is if someone later adds a
   * branch that assumes a gamer, and this is what would catch them.
   */
  describe("attendance on an adult seat", () => {
    it("records and clears a parent's own mark, with no special case", async () => {
      const marked = await geduAuth.rpc("record_attendance", {
        p_group_id: GROUP_ROSTER,
        p_session_date: YESTERDAY,
        p_participant_id: TEST_IDS.CUSTOMER,
        p_status: "present",
      });
      expect(marked.error).toBeNull();
      // Parsed through the app's own contract, which is what makes this file
      // coverage for the result key's name rather than for the write alone.
      const result = attendanceMarkResult.parse(marked.data);
      expect(result.participant_id).toBe(TEST_IDS.CUSTOMER);
      expect(result.status).toBe("present");

      // The mark reaches the gedu's feed on the same key the roster row is
      // drawn from — the sparse attendance map is participant-keyed too, so an
      // adult's mark is findable by the same lookup a child's is.
      const feed = geduGroupFeed.parse(
        (await geduAuth.rpc("get_gedu_group_feed", { p_group_id: GROUP_ROSTER }))
          .data,
      );
      const session = feed.sessions.find((s) => s.session_date === YESTERDAY);
      expect(session?.attendance[TEST_IDS.CUSTOMER]).toBe("present");

      const cleared = await geduAuth.rpc("record_attendance", {
        p_group_id: GROUP_ROSTER,
        p_session_date: YESTERDAY,
        p_participant_id: TEST_IDS.CUSTOMER,
        p_status: "",
      });
      expect(cleared.error).toBeNull();
      expect(attendanceMarkResult.parse(cleared.data).status).toBeNull();
    });

    it("still refuses a mark aimed at someone off the roster", async () => {
      // The target check is the same one that admits the adult above. If it
      // had been loosened to let adults through, this is the case that would
      // stop failing.
      const { error } = await geduAuth.rpc("record_attendance", {
        p_group_id: GROUP_ROSTER,
        p_session_date: YESTERDAY,
        p_participant_id: TEST_IDS.ADMIN,
        p_status: "present",
      });
      expect(error?.code).toBe("42501");
    });
  });
});
