import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  geduAssignedProduct,
  myAssignedProductRows,
} from "@/services/assignments/assignments.contracts";
import { applyGroupChangesResult } from "@/services/groups/groups.contracts";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { SEED, TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseParticipations,
} from "./product-helpers";
import { seedAssignment } from "./assignment-helpers";

/**
 * Auth + return-shape coverage for `get_gedu_assigned_product`. The RPC is
 * SECURITY DEFINER and hands back gamer first names, dates of birth, gender,
 * both game identities (Minecraft and Roblox), AND the primary parent's email
 * — so this file is the regression gate for "who can call it" and, just as
 * important, "whose roster they can see."
 *
 * The two guards being pinned (both raise 42501):
 *   1. role gate     — only `gedu` passes; admin/customer/gamer are refused
 *                      (admin is NOT trusted here — the body hard-requires
 *                      role = 'gedu').
 *   2. assignment gate — a gedu must have a gedu_group_assignments row on
 *                      the product. Wrong product / unknown product → 42501.
 *
 * The privacy invariant being pinned:
 *   - `roster` (names, DOB, gender, both game identities, parent_email) is populated
 *     ONLY for the caller's own group. Every sister group comes back with
 *     `roster: null` even when it has active participants — a gedu can copy
 *     parent emails for the kids they teach, not for a peer's group.
 *
 * Layout:
 *   - PRODUCT_GEDU_ON: GEDU assigned to "Cohort A" (their own group) with
 *     GAMER participating; "Cohort B" is a sister group (no caller
 *     assignment) with GAMER_2 participating.
 *   - PRODUCT_GEDU_OFF: a product GEDU is NOT assigned to — exercises the
 *     assignment-gate 42501 path.
 */

const PRODUCT_GEDU_ON = "00000000-0000-0000-0000-0000000007d1";
const PRODUCT_GEDU_OFF = "00000000-0000-0000-0000-0000000007d2";
const ALL_PRODUCTS = [PRODUCT_GEDU_ON, PRODUCT_GEDU_OFF];

const NONEXISTENT_PRODUCT_ID = "00000000-0000-0000-0000-0000000007df";

const GAMER_MINECRAFT_USERNAME = "TestGamerMC";
const GAMER_MINECRAFT_UUID = "11111111-2222-3333-4444-555555555555";

// The Roblox half of the same identity. Independent of the Minecraft
// pair above — a child may hold one, both or neither — so the fixture gives
// this gamer BOTH, which is what lets one roster row prove the two travel
// side by side rather than one replacing the other.
const GAMER_ROBLOX_USERNAME = "TestGamerRBX";
const GAMER_ROBLOX_USER_ID = 987654321;

describe("get_gedu_assigned_product", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let customerAuth: SupabaseClient<Database>;
  let geduAuth: SupabaseClient<Database>;
  let gamerAuth: SupabaseClient<Database>;

  let myGroupId: string;
  let sisterGroupId: string;
  let parentEmail: string | null;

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
    gamerAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.GAMER.email,
      TEST_CREDENTIALS.GAMER.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);
    // PRODUCT_GEDU_ON's slot makes the RPCs' embedded schedule array non-empty,
    // which is what exercises the nested scheduleSlotSummary element schema
    // against real Postgres output.
    await createTestProduct(admin, {
      id: PRODUCT_GEDU_ON,
      seatCount: 50,
      slots: [{ weekday: 2, startTime: "16:00", durationMinutes: 90 }],
    });
    await createTestProduct(admin, { id: PRODUCT_GEDU_OFF, seatCount: 50 });

    // createTestProduct writes no translation. Give PRODUCT_GEDU_ON one so the
    // embedded productTranslationSummary array is non-empty too. It
    // cascade-deletes with the product in afterAll.
    await admin.from("product_translations").insert({
      product_id: PRODUCT_GEDU_ON,
      locale: "en",
      name: "Gedu Cohort Club",
      short_description: "A club the assigned gedu teaches.",
    });

    // PRODUCT_GEDU_ON: Cohort A owned by GEDU, Cohort B a sister group with
    // no caller assignment.
    const created = await adminAuth.rpc("apply_group_changes", {
      p_product_id: PRODUCT_GEDU_ON,
      p_added_groups: [
        { tempId: "tA", name: "Cohort A", gedus: [{ geduId: TEST_IDS.GEDU, role: "primary" }] },
        { tempId: "tB", name: "Cohort B", gedus: [] },
      ],
    });
    const { tempMap } = applyGroupChangesResult.parse(created.data);
    myGroupId = tempMap.tA;
    sisterGroupId = tempMap.tB;

    // GAMER in the caller's own group; GAMER_2 in the sister group.
    await admin.from("participations").insert([
      {
        product_id: PRODUCT_GEDU_ON,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        status: "active",
        group_id: myGroupId,
      },
      {
        product_id: PRODUCT_GEDU_ON,
        participant_id: TEST_IDS.GAMER_2,
        customer_id: TEST_IDS.CUSTOMER,
        status: "active",
        group_id: sisterGroupId,
      },
    ]);

    // Give GAMER a verified Minecraft account (username + uuid) so the
    // roster's minecraft columns are exercised end-to-end.
    await admin.from("minecraft_accounts").upsert({
      user_id: TEST_IDS.GAMER,
      minecraft_username: GAMER_MINECRAFT_USERNAME,
      minecraft_uuid: GAMER_MINECRAFT_UUID,
    });

    // …and a verified Roblox one beside it, so the roster's roblox columns are
    // exercised end-to-end too.
    await admin.from("roblox_accounts").upsert({
      user_id: TEST_IDS.GAMER,
      roblox_username: GAMER_ROBLOX_USERNAME,
      roblox_user_id: GAMER_ROBLOX_USER_ID,
    });

    // parent_email is resolved from the parent's profile, not hardcoded —
    // fetch the seed value so the assertion can't drift if seed email changes.
    const { data: parent } = await admin
      .from("profiles")
      .select("email")
      .eq("id", TEST_IDS.CUSTOMER)
      .single();
    parentEmail = parent?.email ?? null;
  });

  afterAll(async () => {
    await eraseParticipations(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    await admin
      .from("minecraft_accounts")
      .delete()
      .eq("user_id", TEST_IDS.GAMER);
    await admin
      .from("roblox_accounts")
      .delete()
      .eq("user_id", TEST_IDS.GAMER);
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  // ---------------------------------------------------------------------------
  // Role gate (first guard in the function body)
  // ---------------------------------------------------------------------------

  describe("role gate", () => {
    it("admin gets 42501 (only gedus pass the role check)", async () => {
      const { error } = await adminAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_ON,
      });
      expect(error?.code).toBe("42501");
    });

    it("customer gets 42501", async () => {
      const { error } = await customerAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_ON,
      });
      expect(error?.code).toBe("42501");
    });

    it("gamer gets 42501", async () => {
      const { error } = await gamerAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_ON,
      });
      expect(error?.code).toBe("42501");
    });
  });

  // ---------------------------------------------------------------------------
  // Assignment gate (second guard — same 42501 code, different reason).
  // The product FK on gedu_group_assignments means an unknown id has no
  // assignment row either, so the dedicated P0002 branch is unreachable for
  // legitimate callers; we still pin both shapes refuse access.
  // ---------------------------------------------------------------------------

  describe("assignment gate", () => {
    it("gedu calling for a product they aren't assigned to → 42501", async () => {
      const { error } = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_OFF,
      });
      expect(error?.code).toBe("42501");
    });

    it("gedu whose period on the product ended → 42501, with or without the group", async () => {
      const group = await admin
        .from("product_groups")
        .insert({ product_id: PRODUCT_GEDU_OFF, name: "Former cohort" })
        .select("id")
        .single();
      expect(group.error).toBeNull();
      const formerGroupId = group.data!.id;
      await seedAssignment(admin, {
        groupId: formerGroupId,
        geduId: TEST_IDS.GEDU,
        productId: PRODUCT_GEDU_OFF,
        endedAt: "2001-01-01T00:00:00Z",
      });

      const bare = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_OFF,
      });
      expect(bare.error?.code).toBe("42501");
      const named = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_OFF,
        p_group_id: formerGroupId,
      });
      expect(named.error?.code).toBe("42501");
    });

    it("gedu calling for a non-existent product → 42501 (no assignment row)", async () => {
      const { error } = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: NONEXISTENT_PRODUCT_ID,
      });
      expect(error?.code).toBe("42501");
    });
  });

  // ---------------------------------------------------------------------------
  // get_my_assigned_products contract — reuses this file's gedu/assignment
  // fixture (GEDU owns Cohort A in PRODUCT_GEDU_ON). The gedu dashboard calls
  // myAssignedProductRows.parse() on this RPC's output; parse real output
  // here so a schema/Postgres drift fails CI instead of throwing and blanking
  // the dashboard in production.
  // ---------------------------------------------------------------------------

  describe("get_my_assigned_products", () => {
    it("returns the caller's assigned product, parsed through the contract schema", async () => {
      const { data, error } = await geduAuth.rpc("get_my_assigned_products");
      expect(error).toBeNull();

      const rows = myAssignedProductRows.parse(data);
      const mine = rows.find((r) => r.product.id === PRODUCT_GEDU_ON);
      expect(mine).toBeDefined();
      // The caller owns exactly Cohort A on this product.
      expect(mine?.group_id).toBe(myGroupId);
      // Both groups exist on the product; one active gamer sits in each.
      expect(mine?.group_count).toBe(2);
      expect(mine?.participant_count).toBe(2);
      expect(mine?.product.translations.length).toBeGreaterThan(0);
      expect(mine?.product.schedule_slots.length).toBeGreaterThan(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Happy path — the assigned gedu sees the product they teach
  // ---------------------------------------------------------------------------

  describe("assigned gedu", () => {
    it("returns the product shell, my_group_id, and every group", async () => {
      const { data, error } = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_ON,
      });

      expect(error).toBeNull();
      const result = geduAssignedProduct.parse(data);

      expect(result.product.id).toBe(PRODUCT_GEDU_ON);
      expect(result.my_group_id).toBe(myGroupId);
      expect(result.groups).toHaveLength(2);
      // The topic rides on the shell, and it is the whole of how a
      // gedu surface decides which game identity (if any) to show. The fixture
      // product is a minecraft_java one, which is the "show Minecraft" side of
      // that decision.
      expect(result.product.topic).toBe("minecraft_java");
    });

    it("populates the roster ONLY for the caller's own group", async () => {
      const { data } = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_ON,
      });
      const result = geduAssignedProduct.parse(data);

      const mine = result.groups.find((g) => g.id === myGroupId);
      const sister = result.groups.find((g) => g.id === sisterGroupId);

      // Own group: flagged, roster present with the one active gamer.
      expect(mine?.is_my_group).toBe(true);
      expect(mine?.participant_count).toBe(1);
      expect(mine?.roster).toHaveLength(1);
      expect(mine?.gedus.map((g) => g.id)).toEqual([TEST_IDS.GEDU]);

      // Sister group: NOT flagged, roster withheld even though it has an
      // active participant. This is the privacy guarantee.
      expect(sister?.is_my_group).toBe(false);
      expect(sister?.participant_count).toBe(1);
      expect(sister?.roster).toBeNull();
    });

    it("returns full roster detail (name, DOB, gender, both game identities, parent email) for the own group", async () => {
      const { data } = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_ON,
      });
      const result = geduAssignedProduct.parse(data);
      const mine = result.groups.find((g) => g.id === myGroupId);
      const entry = mine?.roster?.[0];

      expect(entry?.participant_id).toBe(TEST_IDS.GAMER);
      expect(entry?.first_name).toBe("Test");
      expect(entry?.birth_year).toBe(SEED.GAMER_BIRTH.birth_year);
      expect(entry?.birth_month).toBe(SEED.GAMER_BIRTH.birth_month);
      expect(entry?.gender).toBe("boy");
      expect(entry?.minecraft_username).toBe(GAMER_MINECRAFT_USERNAME);
      expect(entry?.minecraft_uuid).toBe(GAMER_MINECRAFT_UUID);
      // Both platforms on one row. The account id arrives as a JSON
      // NUMBER, not a string — Roblox's key is a bigint where Mojang's is a
      // dashed uuid in text — and `toBe` on a number is what pins that: a
      // stringified id would fail here rather than reaching a component.
      expect(entry?.roblox_username).toBe(GAMER_ROBLOX_USERNAME);
      expect(entry?.roblox_user_id).toBe(GAMER_ROBLOX_USER_ID);
      // parent_email comes from the parent's profile (not the gamer's own
      // synthetic email), and is the primary (oldest) parent link.
      expect(entry?.parent_email).toBe(parentEmail);
      expect(entry?.parent_email).not.toBeNull();
    });

    it("excludes non-active participations from the roster and participant_count", async () => {
      // Flip GAMER's own-group participation through every non-active status
      // and assert it disappears. Pins the `status = 'active'` filter shared
      // by the roster sub-aggregate and the participant_count sub-select.
      //
      // A CHECK constraint requires waitlisted to carry a waitlisted_at. The
      // admin (service-role) client bypasses RLS but NOT CHECK constraints.
      const fixtures = [
        {
          status: "waitlisted" as const,
          extras: { waitlisted_at: "2020-01-01T00:00:00Z" },
        },
        {
          status: "ended" as const,
          extras: {
            ended_at: "2020-01-01T00:00:00Z",
            end_reason: "admin_removed" as const,
          },
        },
      ];

      for (const { status, extras } of fixtures) {
        const { error: updateErr } = await admin
          .from("participations")
          .update({ status, ...extras })
          .eq("product_id", PRODUCT_GEDU_ON)
          .eq("participant_id", TEST_IDS.GAMER);
        expect(updateErr).toBeNull();

        const { data, error } = await geduAuth.rpc(
          "get_gedu_assigned_product",
          { p_product_id: PRODUCT_GEDU_ON },
        );
        expect(error).toBeNull();
        const result = geduAssignedProduct.parse(data);
        const mine = result.groups.find((g) => g.id === myGroupId);
        expect(mine?.roster).toEqual([]);
        expect(mine?.participant_count).toBe(0);
      }

      await admin
        .from("participations")
        .update({ status: "active", ended_at: null, end_reason: null })
        .eq("product_id", PRODUCT_GEDU_ON)
        .eq("participant_id", TEST_IDS.GAMER);
    });
  });

  // ---------------------------------------------------------------------------
  // The staff-only flair — group_joined_at, note, note_updated_by_first
  // _name. Widening a document's contract without running real output through it
  // is exactly the gap the contracts convention exists to close, so these parse
  // through `geduAssignedProduct` like everything above.
  //
  // "With a note" and "without one" are two reads of the same member rather than
  // two members: this roster is one seat by construction — the sister group's
  // roster is withheld, which is the privacy guarantee pinned further up — and
  // adding a second seat here would move participant_count under the assertions
  // that pin it.
  // ---------------------------------------------------------------------------

  describe("the staff-only flair", () => {
    /** The one roster entry on the caller's own group. */
    async function ownRosterEntry() {
      const { data, error } = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT_GEDU_ON,
      });
      expect(error).toBeNull();
      const result = geduAssignedProduct.parse(data);
      return result.groups.find((g) => g.id === myGroupId)?.roster?.[0];
    }

    it("carries the join stamp and no note before anything is written", async () => {
      const entry = await ownRosterEntry();

      // Stamped by the trigger when the seat was inserted into a group, and
      // emitted unconditionally: the stamp is a FACT, and the clubs-only
      // newcomer rule is a presentation rule the client applies.
      expect(entry?.group_joined_at).not.toBeNull();
      // Absence of a row is what "no note" means, on every surface.
      expect(entry?.note).toBeNull();
      expect(entry?.note_updated_by_first_name).toBeNull();
    });

    it("carries a note written through the RPC, naming its editor", async () => {
      const { error } = await geduAuth.rpc("set_gamer_group_note", {
        p_group_id: myGroupId,
        p_participant_id: TEST_IDS.GAMER,
        // Untrimmed: the write trims, and the stored value is what renders.
        p_note: "  Bring the spare headset for this one.  ",
      });
      expect(error).toBeNull();

      const entry = await ownRosterEntry();
      expect(entry?.note).toBe("Bring the spare headset for this one.");
      expect(entry?.note_updated_by_first_name).toBeTruthy();
      expect(entry?.group_joined_at).not.toBeNull();
    });

    it("drops the note again on a trimmed-empty save, keeping the stamp", async () => {
      await geduAuth.rpc("set_gamer_group_note", {
        p_group_id: myGroupId,
        p_participant_id: TEST_IDS.GAMER,
        p_note: "   ",
      });

      const entry = await ownRosterEntry();
      expect(entry?.note).toBeNull();
      expect(entry?.note_updated_by_first_name).toBeNull();
      // The clock is not the note's to clear — the two marks are independent.
      expect(entry?.group_joined_at).not.toBeNull();
    });
  });
});
