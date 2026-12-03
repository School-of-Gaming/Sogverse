import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/database.types";
import {
  callServiceRoleRpcRaw,
  createAdminTestClient,
  createAuthenticatedClient,
} from "./helpers";
import { TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  testProductRow,
} from "./product-helpers";

/**
 * Every product has at least one schedule slot, checked at commit.
 *
 * The rule is held by two deferred constraint triggers — on products after
 * insert, and on schedule_slots after a delete or a move to another product —
 * and create_product and update_product refuse an empty set up front. Each
 * request below is its own transaction, so a refusal here is the commit being
 * refused, which is exactly what any route writing the rows would meet.
 */

const PRODUCT_ID = "00000000-0000-0000-0000-000000000950";
/** Refused at its first commit, so it never exists after that case. */
const SLOTLESS_PRODUCT_ID = "00000000-0000-0000-0000-000000000951";
const OTHER_PRODUCT_ID = "00000000-0000-0000-0000-000000000952";

const MONDAY = { weekday: 0, startTime: "16:00", durationMinutes: 60 };
const WEDNESDAY = { weekday: 2, startTime: "16:00", durationMinutes: 60 };

// Only booking judges when registration opens, and nothing here books.
const REGISTRATION_OPENS_AT = "2020-01-01T00:00:00Z";

describe("a product needs at least one schedule slot", () => {
  /** Service-role client — bypasses RLS, used to seed, delete and read back. */
  let admin: SupabaseClient<Database>;
  /** create_product and update_product read the caller's role: a signed-in admin. */
  let adminAuth: SupabaseClient<Database>;
  /** Every id create_product handed back, deleted at the end of the file. */
  const created: string[] = [];

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [
      PRODUCT_ID,
      SLOTLESS_PRODUCT_ID,
      OTHER_PRODUCT_ID,
      ...created,
    ]);
  });

  async function slotWeekdays(productId: string): Promise<number[]> {
    const { data, error } = await admin
      .from("schedule_slots")
      .select("weekday")
      .eq("product_id", productId)
      .order("weekday");
    expect(error).toBeNull();
    return (data ?? []).map((row) => row.weekday);
  }

  async function productExists(productId: string): Promise<boolean> {
    const { data, error } = await admin
      .from("products")
      .select("id")
      .eq("id", productId);
    expect(error).toBeNull();
    return (data ?? []).length === 1;
  }

  /** The arguments create_product and update_product share, the slots varied. */
  function sharedArgs(scheduleSlots: Json) {
    return {
      p_billing_mode: "free" as const,
      p_translations: [
        { locale: "en", name: "Slots", short_description: "Slots desc" },
      ],
      p_topic: "minecraft_java" as const,
      p_spoken_language_code: "en" as const,
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 8,
      p_max_age: 12,
      p_schedule_slots: scheduleSlots,
    };
  }

  function createProductArgs(scheduleSlots: Json) {
    return { ...sharedArgs(scheduleSlots), p_product_type: "consumer_club" as const };
  }

  function updateProductArgs(scheduleSlots: Json) {
    return { ...sharedArgs(scheduleSlots), p_id: PRODUCT_ID };
  }

  describe("refused", () => {
    it("a product inserted on its own, with no slot in the same commit", async () => {
      await deleteTestProducts(admin, [SLOTLESS_PRODUCT_ID]);

      const { error } = await admin
        .from("products")
        .insert(await testProductRow({ id: SLOTLESS_PRODUCT_ID }));

      expect(error?.code).toBe("23514"); // check_violation
      expect(error?.message).toContain(SLOTLESS_PRODUCT_ID);
      expect(error?.message).toMatch(/no schedule slot/i);
      expect(await productExists(SLOTLESS_PRODUCT_ID)).toBe(false);
    });

    it("the fixture handed an empty slot list", async () => {
      await deleteTestProducts(admin, [SLOTLESS_PRODUCT_ID]);

      await expect(
        callServiceRoleRpcRaw("_test_create_product", {
          p_product: await testProductRow({ id: SLOTLESS_PRODUCT_ID }),
          p_slots: [],
        }),
      ).rejects.toThrow(/no schedule slot/i);
      expect(await productExists(SLOTLESS_PRODUCT_ID)).toBe(false);
    });

    it.each([
      ["NULL", null],
      ["an empty array", []],
    ])("create_product with %s for p_schedule_slots", async (_label, slots) => {
      const { data, error } = await adminAuth.rpc(
        "create_product",
        createProductArgs(slots),
      );

      expect(data).toBeNull();
      expect(error?.code).toBe("23514");
      expect(error?.message).toMatch(/at least one schedule slot is required/i);
    });

    it("update_product with an empty p_schedule_slots, leaving the slots as they were", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID]);
      await createTestProduct(admin, { id: PRODUCT_ID, slots: [MONDAY] });

      const { error } = await adminAuth.rpc(
        "update_product",
        updateProductArgs([]),
      );

      expect(error?.code).toBe("23514");
      expect(error?.message).toMatch(/at least one schedule slot is required/i);
      expect(await slotWeekdays(PRODUCT_ID)).toEqual([0]);
    });

    it("deleting a product's last slot on its own", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID]);
      await createTestProduct(admin, { id: PRODUCT_ID, slots: [MONDAY] });

      const { error } = await admin
        .from("schedule_slots")
        .delete()
        .eq("product_id", PRODUCT_ID);

      expect(error?.code).toBe("23514");
      expect(error?.message).toContain(PRODUCT_ID);
      expect(await slotWeekdays(PRODUCT_ID)).toEqual([0]);
    });

    it("moving a product's last slot to another product", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID, OTHER_PRODUCT_ID]);
      await createTestProduct(admin, { id: PRODUCT_ID, slots: [MONDAY] });
      await createTestProduct(admin, { id: OTHER_PRODUCT_ID, slots: [WEDNESDAY] });

      const { error } = await admin
        .from("schedule_slots")
        .update({ product_id: OTHER_PRODUCT_ID })
        .eq("product_id", PRODUCT_ID);

      expect(error?.code).toBe("23514");
      expect(error?.message).toContain(PRODUCT_ID);
      expect(await slotWeekdays(PRODUCT_ID)).toEqual([0]);
      expect(await slotWeekdays(OTHER_PRODUCT_ID)).toEqual([2]);
    });
  });

  describe("accepted", () => {
    it("create_product with slots", async () => {
      const { data, error } = await adminAuth.rpc(
        "create_product",
        createProductArgs([
          { weekday: 0, start_time: "16:00", duration_minutes: 60 },
          { weekday: 2, start_time: "17:00", duration_minutes: 45 },
        ]),
      );

      expect(error).toBeNull();
      created.push(data!);
      expect(await slotWeekdays(data!)).toEqual([0, 2]);
    });

    it("the fixture, with the product and its slots in one commit", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID]);
      await createTestProduct(admin, {
        id: PRODUCT_ID,
        slots: [MONDAY, WEDNESDAY],
      });

      expect(await slotWeekdays(PRODUCT_ID)).toEqual([0, 2]);
    });

    it("update_product replacing every slot with a new set", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID]);
      await createTestProduct(admin, { id: PRODUCT_ID, slots: [MONDAY] });

      const { data, error } = await adminAuth.rpc(
        "update_product",
        updateProductArgs([
          { weekday: 3, start_time: "18:00", duration_minutes: 60 },
          { weekday: 4, start_time: "18:00", duration_minutes: 60 },
        ]),
      );

      expect(error).toBeNull();
      expect(data).toBe(PRODUCT_ID);
      expect(await slotWeekdays(PRODUCT_ID)).toEqual([3, 4]);
    });

    it("deleting one slot while another remains", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID]);
      await createTestProduct(admin, {
        id: PRODUCT_ID,
        slots: [MONDAY, WEDNESDAY],
      });

      const { error } = await admin
        .from("schedule_slots")
        .delete()
        .eq("product_id", PRODUCT_ID)
        .eq("weekday", 0);

      expect(error).toBeNull();
      expect(await slotWeekdays(PRODUCT_ID)).toEqual([2]);
    });

    it("deleting the product itself, its slots cascading with it", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID]);
      await createTestProduct(admin, { id: PRODUCT_ID, slots: [MONDAY] });

      const { error } = await admin
        .from("products")
        .delete()
        .eq("id", PRODUCT_ID);

      expect(error).toBeNull();
      expect(await productExists(PRODUCT_ID)).toBe(false);
      expect(await slotWeekdays(PRODUCT_ID)).toEqual([]);
    });
  });
});
