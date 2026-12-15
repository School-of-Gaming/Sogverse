import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import { createTestProduct, deleteTestProducts, seatFixture } from "./product-helpers";

/**
 * A group's computed field `fallback_ordinal`: where an unnamed group stands
 * among its product's groups by (created_at, id), named groups counted, for
 * the letter the app shows in place of a name.
 *
 *   - a product's only group, unnamed: null, since it shows no group name;
 *   - a named group: null, since its name is always shown;
 *   - several groups: an unnamed one's 1-based place by creation order, the
 *     named ones counted, and the id breaking a tie in created_at.
 *
 * It counts siblings the caller cannot read, so a family that sees only its
 * own child's group still reads that group's true place; another family reads
 * no row of it at all, and the answer is the same for everybody who holds the
 * group. The family product feed carries it beside the group's name.
 */

const SOLO = "00000000-0000-0000-0000-000000000b10";
const SOLO_GROUP = "00000000-0000-0000-0000-000000000b11";
const NAMED_SOLO = "00000000-0000-0000-0000-000000000b12";
const NAMED_SOLO_GROUP = "00000000-0000-0000-0000-000000000b13";
const SEVERAL = "00000000-0000-0000-0000-000000000b14";
// Ids in the reverse of the creation order, so the order cannot be the ids'.
const FIRST = "00000000-0000-0000-0000-000000000b19";
const SECOND_NAMED = "00000000-0000-0000-0000-000000000b18";
const THIRD = "00000000-0000-0000-0000-000000000b16";
// Created at the same instant as THIRD, and after it by id.
const FOURTH_TIED = "00000000-0000-0000-0000-000000000b17";

const PRODUCTS = [SOLO, NAMED_SOLO, SEVERAL];

const groupRows = z.array(
  z.object({ id: z.string(), name: z.string().nullable(), fallback_ordinal: z.number().nullable() }),
);

describe("a group's fallback_ordinal", () => {
  const admin = createAdminTestClient();
  let adminUser: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  let customer2: SupabaseClient<Database>;
  let gamer: SupabaseClient<Database>;
  let enrollmentId: string;

  async function ordinals(client: SupabaseClient<Database>, productIds: string[]) {
    const { data, error } = await client
      .from("product_groups")
      .select("id, name, fallback_ordinal")
      .in("product_id", productIds)
      .order("id");
    if (error) throw new Error(`product_groups read failed: ${error.message}`);
    return groupRows.parse(data);
  }

  beforeAll(async () => {
    await deleteTestProducts(admin, PRODUCTS);
    for (const id of PRODUCTS) {
      await createTestProduct({ id, seatCount: 10 });
    }
    const inserted = await admin.from("product_groups").insert([
      // A multi-row insert sends every row's columns, so each states its own.
      { id: SOLO_GROUP, product_id: SOLO, name: null, created_at: "2026-01-01T10:00:00Z" },
      { id: NAMED_SOLO_GROUP, product_id: NAMED_SOLO, name: "Dragons", created_at: "2026-01-01T10:00:00Z" },
      { id: FIRST, product_id: SEVERAL, name: null, created_at: "2026-01-01T10:00:00Z" },
      { id: SECOND_NAMED, product_id: SEVERAL, name: "Creepers", created_at: "2026-01-01T11:00:00Z" },
      { id: THIRD, product_id: SEVERAL, name: null, created_at: "2026-01-01T12:00:00Z" },
      { id: FOURTH_TIED, product_id: SEVERAL, name: null, created_at: "2026-01-01T12:00:00Z" },
    ]);
    if (inserted.error) throw new Error(`groups fixture failed: ${inserted.error.message}`);

    // The child sits in THIRD, so the family can read that one group alone.
    ({ enrollmentId } = await seatFixture(admin, {
      productId: SEVERAL,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: THIRD,
    }));

    adminUser = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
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
  });

  afterAll(async () => {
    await deleteTestProducts(admin, PRODUCTS);
  });

  it("is null on a product's only group, unnamed", async () => {
    expect(await ordinals(adminUser, [SOLO])).toEqual([
      { id: SOLO_GROUP, name: null, fallback_ordinal: null },
    ]);
  });

  it("is null on a named group, alone or among several", async () => {
    const rows = await ordinals(adminUser, [NAMED_SOLO, SEVERAL]);
    expect(rows.filter((row) => row.name !== null)).toEqual([
      { id: NAMED_SOLO_GROUP, name: "Dragons", fallback_ordinal: null },
      { id: SECOND_NAMED, name: "Creepers", fallback_ordinal: null },
    ]);
  });

  it("ranks an unnamed group among several by creation order, the named ones counted", async () => {
    const rows = await ordinals(adminUser, [SEVERAL]);
    expect(Object.fromEntries(rows.map((row) => [row.id, row.fallback_ordinal]))).toEqual({
      [FIRST]: 1,
      [SECOND_NAMED]: null,
      [THIRD]: 3,
      [FOURTH_TIED]: 4,
    });
  });

  it("gives a family that sees only its child's group that group's true place", async () => {
    expect(await ordinals(customer, [SEVERAL])).toEqual([
      { id: THIRD, name: null, fallback_ordinal: 3 },
    ]);
    expect(await ordinals(gamer, [SEVERAL])).toEqual([
      { id: THIRD, name: null, fallback_ordinal: 3 },
    ]);
  });

  it("answers nothing to a family that does not hold the group", async () => {
    expect(await ordinals(customer2, PRODUCTS)).toEqual([]);
  });

  it("travels beside the group's name in the family product feed", async () => {
    const { data, error } = await customer.rpc("get_my_family_product_feed", {
      p_enrollment_id: enrollmentId,
    });
    expect(error).toBeNull();
    const feed = z
      .object({
        group: z.object({ id: z.string(), name: z.string().nullable(), fallback_ordinal: z.number().nullable() }),
      })
      .parse(data);
    expect(feed.group).toEqual({ id: THIRD, name: null, fallback_ordinal: 3 });
  });
});
