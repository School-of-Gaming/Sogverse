import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
} from "./product-helpers";
import { seedAssignment } from "./assignment-helpers";
import { getStringRecord } from "../helpers/json";
import { productGroupsSnapshot } from "@/services/groups/groups.contracts";
import { z } from "zod";

/**
 * Tests for apply_group_changes + get_product_groups_with_details.
 * Each describe block uses its own product UUID so CI parallelism doesn't
 * cause cross-file contention.
 */

const PRODUCT_BASIC      = "00000000-0000-0000-0000-0000000007a1";
const PRODUCT_RENAME     = "00000000-0000-0000-0000-0000000007a2";
const PRODUCT_DELETE     = "00000000-0000-0000-0000-0000000007a3";
const PRODUCT_GEDU_SWAP  = "00000000-0000-0000-0000-0000000007a4";
const PRODUCT_MOVES      = "00000000-0000-0000-0000-0000000007a5";
const PRODUCT_VALIDATION = "00000000-0000-0000-0000-0000000007a6";
const PRODUCT_DETAILS    = "00000000-0000-0000-0000-0000000007a7";

const ALL_PRODUCTS = [
  PRODUCT_BASIC,
  PRODUCT_RENAME,
  PRODUCT_DELETE,
  PRODUCT_GEDU_SWAP,
  PRODUCT_MOVES,
  PRODUCT_VALIDATION,
  PRODUCT_DETAILS,
];

// Two Gedus to test multi-Gedu groups. The seed gives us GEDU; ADMIN doubles
// as a second "gedu-shaped" account for assignment uniqueness tests.
const GEDU_A = TEST_IDS.GEDU;
const GEDU_B = TEST_IDS.ADMIN;

describe("apply_group_changes", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    await deleteTestProducts(admin, ALL_PRODUCTS);
    for (const id of ALL_PRODUCTS) {
      await createTestProduct({ id, seatCount: 50 });
    }
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  // ---------------------------------------------------------------------------
  // Adding groups (with and without inline gedus)
  // ---------------------------------------------------------------------------

  describe("adding groups", () => {
    afterEach(async () => {
      await admin
        .from("product_groups")
        .delete()
        .eq("product_id", PRODUCT_BASIC);
    });

    it("creates a group and returns the temp id mapping", async () => {
      const { data, error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_BASIC,
        p_added_groups: [{ tempId: "t1", name: "Group A", gedus: [] }],
      });

      expect(error).toBeNull();
      const tempMap = getStringRecord(data, "tempMap");
      expect(tempMap).toHaveProperty("t1");

      const newId = tempMap.t1;
      const { data: row } = await admin
        .from("product_groups")
        .select("name, product_id")
        .eq("id", newId)
        .single();
      expect(row?.name).toBe("Group A");
      expect(row?.product_id).toBe(PRODUCT_BASIC);
    });

    it("creates a group with inline Gedu assignments", async () => {
      const { data } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_BASIC,
        p_added_groups: [
          {
            tempId: "t1",
            name: "Group A",
            gedus: [
              { geduId: GEDU_A, role: "primary" },
              { geduId: GEDU_B, role: "assistant" },
            ],
          },
        ],
      });
      const newId = getStringRecord(data, "tempMap").t1;

      const { data: assignments } = await admin
        .from("gedu_group_assignments")
        .select("gedu_id, role, ended_at")
        .eq("group_id", newId)
        .order("role");
      expect(assignments).toEqual([
        { gedu_id: GEDU_A, role: "primary", ended_at: null },
        { gedu_id: GEDU_B, role: "assistant", ended_at: null },
      ]);
    });

    it("creates an unnamed group from a null name", async () => {
      const { data, error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_BASIC,
        p_added_groups: [{ tempId: "t1", name: null, gedus: [] }],
      });
      expect(error).toBeNull();

      const { data: row } = await admin
        .from("product_groups")
        .select("name")
        .eq("id", getStringRecord(data, "tempMap").t1)
        .single();
      expect(row).toEqual({ name: null });
    });

    it.each([
      ["an empty", ""],
      ["a blank", "   "],
    ])("rejects %s name", async (_label, name) => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_BASIC,
        p_added_groups: [{ tempId: "t1", name, gedus: [] }],
      });
      expect(error).not.toBeNull();
    });

    it("creates multiple groups in one call", async () => {
      const { data } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_BASIC,
        p_added_groups: [
          { tempId: "t1", name: "Group A", gedus: [] },
          { tempId: "t2", name: "Group B", gedus: [] },
          { tempId: "t3", name: "Group C", gedus: [] },
        ],
      });
      const map = getStringRecord(data, "tempMap");
      const ids = [map.t1, map.t2, map.t3];
      expect(new Set(ids).size).toBe(3);

      const { data: rows } = await admin
        .from("product_groups")
        .select("id, name")
        .in("id", ids);
      expect((rows ?? []).map((r) => r.name).sort()).toEqual([
        "Group A",
        "Group B",
        "Group C",
      ]);
    });

    it("letters unnamed groups added in one call in the order they were listed", async () => {
      // The fallback letters follow (created_at, id). Stamped with the
      // transaction's now(), every group of one call would tie and fall to
      // its random id, so this lists enough of them that a random order would
      // almost never match by chance.
      const tempIds = ["t1", "t2", "t3", "t4", "t5", "t6"];
      const { data, error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_BASIC,
        p_added_groups: tempIds.map((tempId) => ({ tempId, name: null, gedus: [] })),
      });
      expect(error).toBeNull();
      const map = getStringRecord(data, "tempMap");

      const { data: rows, error: readError } = await admin
        .from("product_groups")
        .select("id, name, fallback_ordinal")
        .eq("product_id", PRODUCT_BASIC);
      expect(readError).toBeNull();
      const ordinalById = new Map(
        (rows ?? []).map((row) => [row.id, row.fallback_ordinal]),
      );
      expect(tempIds.map((tempId) => ordinalById.get(map[tempId]))).toEqual([
        1, 2, 3, 4, 5, 6,
      ]);
    });
  });

  // ---------------------------------------------------------------------------
  // Renaming
  // ---------------------------------------------------------------------------

  describe("renaming groups", () => {
    let groupId: string;

    beforeAll(async () => {
      const { data } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_RENAME,
        p_added_groups: [{ tempId: "t1", name: "Initial", gedus: [] }],
      });
      groupId = getStringRecord(data, "tempMap").t1;
    });

    it("updates the name", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_RENAME,
        p_renamed_groups: [{ groupId, name: "Renamed" }],
      });
      expect(error).toBeNull();

      const { data: row } = await admin
        .from("product_groups")
        .select("name")
        .eq("id", groupId)
        .single();
      expect(row?.name).toBe("Renamed");
    });

    it.each([
      ["an empty", ""],
      ["a blank", "   "],
    ])("rejects %s rename via the table-level check constraint", async (_label, name) => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_RENAME,
        p_renamed_groups: [{ groupId, name }],
      });
      expect(error).not.toBeNull();
    });

    it("clears the name on a rename to null", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_RENAME,
        p_renamed_groups: [{ groupId, name: null }],
      });
      expect(error).toBeNull();

      const { data: row } = await admin
        .from("product_groups")
        .select("name")
        .eq("id", groupId)
        .single();
      expect(row).toEqual({ name: null });
    });
  });

  // ---------------------------------------------------------------------------
  // Deleting groups
  // ---------------------------------------------------------------------------

  describe("deleting groups", () => {
    afterEach(async () => {
      await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT_DELETE));
      await admin
        .from("product_groups")
        .delete()
        .eq("product_id", PRODUCT_DELETE);
    });

    it("cascades to gedu assignments", async () => {
      const created = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_DELETE,
        p_added_groups: [{ tempId: "t1", name: "Group A", gedus: [{ geduId: GEDU_A, role: "primary" }] }],
      });
      const groupId = getStringRecord(created.data, "tempMap").t1;

      await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_DELETE,
        p_deleted_group_ids: [groupId],
      });

      const { data: assignments } = await admin
        .from("gedu_group_assignments")
        .select("group_id")
        .eq("group_id", groupId);
      expect(assignments).toEqual([]);
    });

    it("sends its seats back to the unassigned inbox", async () => {
      const created = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_DELETE,
        p_added_groups: [{ tempId: "t1", name: "Group A", gedus: [] }],
      });
      const groupId = getStringRecord(created.data, "tempMap").t1;
      const { seatId } = await seatFixture(admin, {
        productId: PRODUCT_DELETE,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        groupId,
      });

      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_DELETE,
        p_deleted_group_ids: [groupId],
      });
      expect(error).toBeNull();

      // The group's placements go with it, by the foreign key; the seat holds
      // its place, with no live placement — the inbox.
      const { data: placements } = await admin
        .from("seat_placements")
        .select("id")
        .eq("seat_id", seatId);
      expect(placements).toEqual([]);
      const { data: row } = await admin
        .from("seats")
        .select("ended_at")
        .eq("id", seatId)
        .single();
      expect(row?.ended_at).toBeNull();
    });

    it("ignores groups that belong to a different product", async () => {
      // Create a group on PRODUCT_BASIC and try to delete it via PRODUCT_DELETE.
      const created = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_BASIC,
        p_added_groups: [{ tempId: "t1", name: "G", gedus: [] }],
      });
      const otherId = getStringRecord(created.data, "tempMap").t1;

      await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_DELETE,
        p_deleted_group_ids: [otherId],
      });

      // Group still exists.
      const { data: row } = await admin
        .from("product_groups")
        .select("id")
        .eq("id", otherId)
        .maybeSingle();
      expect(row?.id).toBe(otherId);

      // Cleanup.
      await admin.from("product_groups").delete().eq("id", otherId);
    });
  });

  // ---------------------------------------------------------------------------
  // Gedu assignment swap (remove + add in one batch)
  // ---------------------------------------------------------------------------

  describe("Gedu assignment swap across groups", () => {
    afterEach(async () => {
      await admin
        .from("product_groups")
        .delete()
        .eq("product_id", PRODUCT_GEDU_SWAP);
    });

    it("moving a Gedu from group A to group B ends one period where the next begins", async () => {
      const setup = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_GEDU_SWAP,
        p_added_groups: [
          { tempId: "tA", name: "Group A", gedus: [{ geduId: GEDU_A, role: "primary" }] },
          { tempId: "tB", name: "Group B", gedus: [] },
        ],
      });
      const map = getStringRecord(setup.data, "tempMap");
      const groupA = map.tA;
      const groupB = map.tB;

      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_GEDU_SWAP,
        p_gedu_assignments_removed: [{ groupId: groupA, geduId: GEDU_A }],
        p_gedu_assignments_added: [{ groupId: groupB, geduId: GEDU_A }],
      });
      expect(error).toBeNull();

      // Two periods: A's ends at the instant B's begins, and stays.
      const { data: rows } = await admin
        .from("gedu_group_assignments")
        .select("group_id, gedu_id, started_at, ended_at")
        .eq("product_id", PRODUCT_GEDU_SWAP)
        .order("started_at");
      expect(rows?.map((row) => [row.group_id, row.gedu_id])).toEqual([
        [groupA, GEDU_A],
        [groupB, GEDU_A],
      ]);
      const [onA, onB] = rows ?? [];
      expect(onA.ended_at).not.toBeNull();
      expect(Date.parse(onA.ended_at ?? "")).toBe(Date.parse(onB.started_at));
      expect(onB.ended_at).toBeNull();
    });

    it("rejects assigning the same Gedu to two groups in one product", async () => {
      const setup = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_GEDU_SWAP,
        p_added_groups: [
          { tempId: "tA", name: "Group A", gedus: [{ geduId: GEDU_A, role: "primary" }] },
          { tempId: "tB", name: "Group B", gedus: [] },
        ],
      });
      const groupB = getStringRecord(setup.data, "tempMap").tB;

      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_GEDU_SWAP,
        p_gedu_assignments_added: [{ groupId: groupB, geduId: GEDU_A }],
      });
      // The one-live-period-per-product index, not the overlap trigger.
      expect(error?.code).toBe("23505");
    });

    it("can assign Gedus to brand-new groups via temp id resolution", async () => {
      const { data, error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_GEDU_SWAP,
        p_added_groups: [
          { tempId: "tA", name: "Group A", gedus: [] },
        ],
        p_gedu_assignments_added: [{ groupId: "tA", geduId: GEDU_A }],
      });
      expect(error).toBeNull();
      const newId = getStringRecord(data, "tempMap").tA;

      const { data: rows } = await admin
        .from("gedu_group_assignments")
        .select("gedu_id")
        .eq("group_id", newId);
      expect((rows ?? []).map((r) => r.gedu_id)).toEqual([GEDU_A]);
    });
  });

  // ---------------------------------------------------------------------------
  // Seat moves
  // ---------------------------------------------------------------------------

  describe("seat moves", () => {
    let groupA: string;
    let groupB: string;
    let seatId: string;

    /** A seat's placements, oldest first. */
    async function placementsOf(id: string) {
      const { data, error } = await admin
        .from("seat_placements")
        .select("group_id, started_at, start_cause, started_by, ended_at, end_cause, ended_by")
        .eq("seat_id", id)
        .order("started_at");
      expect(error).toBeNull();
      return data ?? [];
    }

    /** The group a seat is placed in now, or null for the inbox. */
    async function liveGroupOf(id: string): Promise<string | null> {
      const live = (await placementsOf(id)).filter((p) => p.ended_at === null);
      expect(live.length).toBeLessThanOrEqual(1);
      return live[0]?.group_id ?? null;
    }

    beforeAll(async () => {
      const setup = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_MOVES,
        p_added_groups: [
          { tempId: "tA", name: "A", gedus: [] },
          { tempId: "tB", name: "B", gedus: [] },
        ],
      });
      const map = getStringRecord(setup.data, "tempMap");
      groupA = map.tA;
      groupB = map.tB;

      ({ seatId } = await seatFixture(admin, {
        productId: PRODUCT_MOVES,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
      }));
    });

    afterAll(async () => {
      await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT_MOVES));
      await admin
        .from("product_groups")
        .delete()
        .eq("product_id", PRODUCT_MOVES);
    });

    it("places a seat from the unassigned inbox in a group", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_MOVES,
        p_seat_moves: [{ seatId, toGroupId: groupA }],
      });
      expect(error).toBeNull();

      expect(await placementsOf(seatId)).toEqual([
        expect.objectContaining({
          group_id: groupA,
          start_cause: "regrouped",
          started_by: TEST_IDS.ADMIN,
          ended_at: null,
        }),
      ]);
    });

    it("a regroup from A to B leaves two placement periods, the first ending where the second begins", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_MOVES,
        p_seat_moves: [{ seatId, toGroupId: groupB }],
      });
      expect(error).toBeNull();

      const [onA, onB, ...rest] = await placementsOf(seatId);
      expect(rest).toEqual([]);
      expect(onA).toMatchObject({
        group_id: groupA,
        end_cause: "regrouped",
        ended_by: TEST_IDS.ADMIN,
      });
      expect(onB).toMatchObject({
        group_id: groupB,
        start_cause: "regrouped",
        started_by: TEST_IDS.ADMIN,
        ended_at: null,
      });
      expect(onA.ended_at).toBe(onB.started_at);
    });

    it("a move to the group the seat is already in writes nothing", async () => {
      const before = await placementsOf(seatId);

      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_MOVES,
        p_seat_moves: [{ seatId, toGroupId: groupB }],
      });
      expect(error).toBeNull();

      expect(await placementsOf(seatId)).toEqual(before);
    });

    it("toGroupId=null ends the placement and leaves the seat in the inbox", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_MOVES,
        p_seat_moves: [{ seatId, toGroupId: null }],
      });
      expect(error).toBeNull();

      const placements = await placementsOf(seatId);
      expect(placements).toHaveLength(2);
      expect(placements[1]).toMatchObject({ group_id: groupB, end_cause: "regrouped" });
      expect(await liveGroupOf(seatId)).toBeNull();
    });

    it("can move a seat to a brand-new group via temp id resolution", async () => {
      const { data, error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_MOVES,
        p_added_groups: [{ tempId: "tNew", name: "Brand New", gedus: [] }],
        p_seat_moves: [{ seatId, toGroupId: "tNew" }],
      });
      expect(error).toBeNull();
      const newId = getStringRecord(data, "tempMap").tNew;

      expect(await liveGroupOf(seatId)).toBe(newId);
    });

    it("rolls back the entire batch if any single statement fails", async () => {
      const before = await placementsOf(seatId);

      // Set up: a second live Gedu assignment will trip the one-live-period
      // index inside the RPC. We pair it with a seat move and expect the move
      // to be rolled back too.
      await seedAssignment(admin, {
        groupId: groupA,
        geduId: GEDU_A,
        productId: PRODUCT_MOVES,
      });

      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_MOVES,
        // Will fail: GEDU_A already assigned to groupA in this product.
        p_gedu_assignments_added: [{ groupId: groupB, geduId: GEDU_A }],
        p_seat_moves: [{ seatId, toGroupId: groupA }],
      });
      expect(error?.code).toBe("23505");

      expect(await placementsOf(seatId)).toEqual(before);

      // Cleanup the seed assignment.
      await admin
        .from("gedu_group_assignments")
        .delete()
        .eq("group_id", groupA)
        .eq("gedu_id", GEDU_A);
    });

    it("leaves an ended seat in the group it ended in", async () => {
      // A panel loaded before the seat ended still offers to move it.
      const { seatId: endedId } = await seatFixture(admin, {
        productId: PRODUCT_MOVES,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
        groupId: groupA,
      });
      const ended = await admin.rpc("end_seat", {
        p_seat_id: endedId,
        p_cause: "admin_removed",
      });
      expect(ended.error).toBeNull();
      const before = await placementsOf(endedId);

      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_MOVES,
        p_seat_moves: [{ seatId: endedId, toGroupId: groupB }],
      });
      expect(error).toBeNull();

      expect(await placementsOf(endedId)).toEqual(before);
      expect(before).toEqual([
        expect.objectContaining({ group_id: groupA, end_cause: "seat_ended" }),
      ]);
    });
  });

  // ---------------------------------------------------------------------------
  // Validation: cross-product moves, missing product, denorm trigger
  // ---------------------------------------------------------------------------

  describe("validation", () => {
    it("returns Forbidden when called by a non-admin", async () => {
      const customerAuth = await createAuthenticatedClient(
        TEST_CREDENTIALS.CUSTOMER.email,
        TEST_CREDENTIALS.CUSTOMER.password,
      );
      const { error } = await customerAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT_VALIDATION,
        p_added_groups: [{ tempId: "t1", name: "X", gedus: [] }],
      });
      expect(error).not.toBeNull();
      expect(error?.code).toBe("42501");
    });

    it("raises P0002 when the product does not exist", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: "00000000-0000-0000-0000-0000000007ff",
        p_added_groups: [{ tempId: "t1", name: "X", gedus: [] }],
      });
      expect(error).not.toBeNull();
    });

    it("denorm trigger rejects a manual insert with mismatched product_id", async () => {
      // Create a group on PRODUCT_BASIC and try to insert an assignment
      // claiming a different product. The trigger should reject it.
      const { data: created } = await adminAuth.rpc(
        "apply_group_changes",
        {
          p_product_id: PRODUCT_VALIDATION,
          p_added_groups: [{ tempId: "t1", name: "G", gedus: [] }],
        },
      );
      const groupId = getStringRecord(created, "tempMap").t1;

      await expect(
        seedAssignment(admin, {
          groupId,
          geduId: GEDU_A,
          productId: PRODUCT_BASIC, // wrong product
        }),
      ).rejects.toThrow();

      // Cleanup.
      await admin
        .from("product_groups")
        .delete()
        .eq("product_id", PRODUCT_VALIDATION);
    });
  });
});

// ===========================================================================
// get_product_groups_with_details
// ===========================================================================

describe("get_product_groups_with_details", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    await deleteTestProducts(admin, [PRODUCT_DETAILS]);
    await createTestProduct({ id: PRODUCT_DETAILS, seatCount: 50 });
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [PRODUCT_DETAILS]);
  });

  // A case that failed part-way leaves its seats open, and the next would
  // collide with them: each case starts from no seat on the product.
  beforeEach(async () => {
    await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT_DETAILS));
  });

  it("returns groups with their gedus and members now, and the unassigned inbox", async () => {
    const setup = await adminAuth.rpc("apply_group_changes", {
      p_product_id: PRODUCT_DETAILS,
      p_added_groups: [
        { tempId: "tA", name: "Alpha", gedus: [{ geduId: GEDU_A, role: "primary" }] },
      ],
    });
    const groupA = getStringRecord(setup.data, "tempMap").tA;

    // One seat in Alpha, one unassigned, and one that ended in Alpha.
    const placed = await seatFixture(admin, {
      productId: PRODUCT_DETAILS,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: groupA,
    });
    const inbox = await seatFixture(admin, {
      productId: PRODUCT_DETAILS,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
    });
    const gone = await seatFixture(admin, {
      productId: PRODUCT_DETAILS,
      participantId: TEST_IDS.CUSTOMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: groupA,
      startedAt: "2020-01-01T00:00:00Z",
    });
    const goneEnd = "2020-02-01T00:00:00Z";
    expect(
      (await admin
        .from("seat_placements")
        .update({ ended_at: goneEnd, end_cause: "seat_ended" })
        .eq("seat_id", gone.seatId)).error,
    ).toBeNull();
    expect(
      (await admin
        .from("seats")
        .update({ ended_at: goneEnd, end_cause: "admin_removed" })
        .eq("id", gone.seatId)).error,
    ).toBeNull();

    const { data, error } = await adminAuth.rpc(
      "get_product_groups_with_details",
      { p_product_id: PRODUCT_DETAILS },
    );
    expect(error).toBeNull();

    // Parse through the production contract schema (not an ad-hoc subset) so
    // this real RPC output is the CI guard that groups.contracts.ts stays true
    // to Postgres. The admin Groups panel calls productGroupsSnapshot.parse()
    // on this exact shape; a drift would throw and blank the whole panel.
    const result = productGroupsSnapshot.parse(data);

    expect(result.product_id).toBe(PRODUCT_DETAILS);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].name).toBe("Alpha");
    expect(result.groups[0].gedus.map((g) => g.id)).toEqual([GEDU_A]);
    // The ended seat is history: in neither the group nor the inbox.
    expect(result.groups[0].members.map((m) => m.seat_id)).toEqual([placed.seatId]);
    expect(result.groups[0].members[0]).toMatchObject({
      participant_id: TEST_IDS.GAMER,
      enrollment_id: placed.enrollmentId,
      has_live_subscription: false,
      // Written with no Checkout Session behind it — the shape a free
      // enrollment produces — so no money ever arrived for it.
      has_payment_marker: false,
    });
    expect(result.unassigned.map((s) => s.seat_id)).toEqual([inbox.seatId]);
    expect(result.unassigned[0]).toMatchObject({
      participant_id: TEST_IDS.GAMER_2,
      has_live_subscription: false,
      has_payment_marker: false,
    });

    await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT_DETAILS));
  });

  it("orders a group's members by when they were placed in it", async () => {
    const setup = await adminAuth.rpc("apply_group_changes", {
      p_product_id: PRODUCT_DETAILS,
      p_added_groups: [{ tempId: "tA", name: "Alpha", gedus: [] }],
    });
    const groupA = getStringRecord(setup.data, "tempMap").tA;

    // GAMER_2 placed first, GAMER after: the order is the placements', not the
    // seats' or the names'.
    await seatFixture(admin, {
      productId: PRODUCT_DETAILS,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
      groupId: groupA,
      startedAt: "2026-01-01T00:00:00Z",
    });
    await seatFixture(admin, {
      productId: PRODUCT_DETAILS,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: groupA,
      startedAt: "2026-02-01T00:00:00Z",
    });

    const { data } = await adminAuth.rpc("get_product_groups_with_details", {
      p_product_id: PRODUCT_DETAILS,
    });
    const result = z
      .object({
        groups: z.array(
          z.object({
            id: z.string(),
            members: z.array(z.object({ participant_id: z.string() })),
          }),
        ),
      })
      .parse(data);
    // A prior test leaves its own group behind, so target the one we created.
    const alpha = result.groups.find((g) => g.id === groupA);
    expect(alpha?.members.map((m) => m.participant_id)).toEqual([
      TEST_IDS.GAMER_2,
      TEST_IDS.GAMER,
    ]);

    await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT_DETAILS));
  });

  it("carries a member's placement and staff-only note, and an inbox seat neither", async () => {
    const setup = await adminAuth.rpc("apply_group_changes", {
      p_product_id: PRODUCT_DETAILS,
      p_added_groups: [{ tempId: "tF", name: "Flair", gedus: [] }],
    });
    const groupF = getStringRecord(setup.data, "tempMap").tF;

    await seatFixture(admin, {
      productId: PRODUCT_DETAILS,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: groupF,
    });
    await seatFixture(admin, {
      productId: PRODUCT_DETAILS,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
    });

    // Written through the real RPC, by an admin — who has full read/write
    // parity with the gedus on the product.
    const write = await adminAuth.rpc("set_gamer_group_note", {
      p_group_id: groupF,
      p_participant_id: TEST_IDS.GAMER,
      p_note: "Sits with the quieter table.",
    });
    expect(write.error).toBeNull();

    const { data } = await adminAuth.rpc("get_product_groups_with_details", {
      p_product_id: PRODUCT_DETAILS,
    });
    const raw = z
      .object({
        groups: z.array(
          z.object({ id: z.string(), members: z.array(z.record(z.string(), z.unknown())) }),
        ),
        unassigned: z.array(z.record(z.string(), z.unknown())),
      })
      .parse(data);

    const noted = raw.groups
      .find((g) => g.id === groupF)
      ?.members.find((m) => m.participant_id === TEST_IDS.GAMER);
    expect(noted?.note).toBe("Sits with the quieter table.");
    expect(noted?.note_updated_by_first_name).toBeTruthy();
    expect(noted?.placed_at).toBeTruthy();

    // A seat in no group has no placement and no note filed under any group:
    // neither key is on it.
    const unassigned = raw.unassigned.find((s) => s.participant_id === TEST_IDS.GAMER_2);
    expect(unassigned).toBeDefined();
    expect(unassigned).not.toHaveProperty("placed_at");
    expect(unassigned).not.toHaveProperty("note");

    // The note row goes with the group, which goes with the product.
    await eraseEnrollments(admin, (q) => q.eq("product_id", PRODUCT_DETAILS));
  });

  it("returns Forbidden when called by a non-admin", async () => {
    const customerAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    const { error } = await customerAuth.rpc(
      "get_product_groups_with_details",
      { p_product_id: PRODUCT_DETAILS },
    );
    expect(error?.code).toBe("42501");
  });
});
