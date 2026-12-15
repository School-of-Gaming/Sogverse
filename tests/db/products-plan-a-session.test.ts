import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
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
  type TestSlot,
} from "./product-helpers";

/**
 * Every product plans a session, checked at commit: one with an end date plans
 * at least one in its term, holidays left out, and an open-ended club has at
 * least one schedule slot.
 *
 * The rule is held by deferred constraint triggers on every table a write to
 * which can empty a plan — products, schedule_slots, product_holiday_calendars
 * and holiday_breaks — and create_product and update_product refuse an empty
 * slot set up front. Each request below is its own transaction, so a refusal
 * here is the commit being refused, which is exactly what any route writing
 * the rows would meet.
 */

const PRODUCT_ID = "00000000-0000-0000-0000-000000000950";
/** Refused at its first commit, so it never exists after that case. */
const SLOTLESS_PRODUCT_ID = "00000000-0000-0000-0000-000000000951";
const OTHER_PRODUCT_ID = "00000000-0000-0000-0000-000000000952";

const MONDAY = { weekday: 0, startTime: "16:00", durationMinutes: 60 };
const WEDNESDAY = { weekday: 2, startTime: "16:00", durationMinutes: 60 };

// Only booking judges when registration opens, and nothing here books.
const REGISTRATION_OPENS_AT = "2020-01-01T00:00:00Z";

/**
 * Gives a fixture product its names, one per locale: the fixture writes none,
 * and a refusal names the product by its English name, else by the name in
 * its first locale.
 */
async function nameProduct(
  admin: SupabaseClient<Database>,
  productId: string,
  names: Readonly<Record<string, string>>,
): Promise<void> {
  const { error } = await admin.from("product_translations").insert(
    Object.entries(names).map(([locale, name]) => ({
      product_id: productId,
      locale,
      name,
      short_description: `${name} desc`,
    })),
  );
  expect(error).toBeNull();
}

describe("an open-ended club needs at least one schedule slot", () => {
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
      expect(error?.message).toMatch(/has no schedule slot/i);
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
      await createTestProduct({ id: PRODUCT_ID, slots: [MONDAY] });

      const { error } = await adminAuth.rpc(
        "update_product",
        updateProductArgs([]),
      );

      expect(error?.code).toBe("23514");
      expect(error?.message).toMatch(/at least one schedule slot is required/i);
      expect(await slotWeekdays(PRODUCT_ID)).toEqual([0]);
    });

    it("deleting a product's last slot on its own, naming the club", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID]);
      await createTestProduct({ id: PRODUCT_ID, slots: [MONDAY] });
      await nameProduct(admin, PRODUCT_ID, { en: "Monday Club" });

      const { error } = await admin
        .from("schedule_slots")
        .delete()
        .eq("product_id", PRODUCT_ID);

      expect(error?.code).toBe("23514");
      expect(error?.message).toContain('"Monday Club" has no schedule slot');
      expect(await slotWeekdays(PRODUCT_ID)).toEqual([0]);
    });

    it("moving a product's last slot to another product", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID, OTHER_PRODUCT_ID]);
      await createTestProduct({ id: PRODUCT_ID, slots: [MONDAY] });
      await createTestProduct({ id: OTHER_PRODUCT_ID, slots: [WEDNESDAY] });
      await nameProduct(admin, PRODUCT_ID, { en: "Monday Club" });

      const { error } = await admin
        .from("schedule_slots")
        .update({ product_id: OTHER_PRODUCT_ID })
        .eq("product_id", PRODUCT_ID);

      expect(error?.code).toBe("23514");
      expect(error?.message).toContain('"Monday Club" has no schedule slot');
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
      await createTestProduct({
        id: PRODUCT_ID,
        slots: [MONDAY, WEDNESDAY],
      });

      expect(await slotWeekdays(PRODUCT_ID)).toEqual([0, 2]);
    });

    it("update_product replacing every slot with a new set", async () => {
      await deleteTestProducts(admin, [PRODUCT_ID]);
      await createTestProduct({ id: PRODUCT_ID, slots: [MONDAY] });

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
      await createTestProduct({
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
      await createTestProduct({ id: PRODUCT_ID, slots: [MONDAY] });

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

/** Refused at its first commit, so it never exists after that case. */
const OFF_DAY_EVENT_ID = "00000000-0000-0000-0000-000000000953";
const CAMP_ID = "00000000-0000-0000-0000-000000000954";
const CLUB_FOLLOWING_ID = "00000000-0000-0000-0000-000000000955";
const CLUB_BREAK_EDITED_ID = "00000000-0000-0000-0000-000000000956";
const OPEN_ENDED_CLUB_ID = "00000000-0000-0000-0000-000000000957";
const CAMP_NAME = "Monday Camp";
const WEEK_CLUB_NAME = "Viikkokerho";
const DATED_PRODUCTS = [
  OFF_DAY_EVENT_ID,
  CAMP_ID,
  CLUB_FOLLOWING_ID,
  CLUB_BREAK_EDITED_ID,
  OPEN_ENDED_CLUB_ID,
];

/** Names the file's holiday calendars, so a run can find and remove its own. */
const CALENDAR_PREFIX = "Plans-a-session test";

// A week far ahead, Monday to Sunday, so nothing here is ever running.
const MON = "2099-01-05";
const TUE = "2099-01-06";
const WED = "2099-01-07";
const THU = "2099-01-08";
const FRI = "2099-01-09";
const SUN = "2099-01-11";

const TUESDAY: TestSlot = { weekday: 1, startTime: "16:00", durationMinutes: 60 };
const FRIDAY: TestSlot = { weekday: 4, startTime: "16:00", durationMinutes: 60 };

/** A break as the calendar writers take one; no id is a new break. */
interface BreakInput {
  id?: string;
  start: string;
  end: string;
}

function breaksPayload(breaks: readonly BreakInput[]): Json {
  return breaks.map((b) => ({
    id: b.id ?? null,
    start_date: b.start,
    end_date: b.end,
    names: [{ locale: "en", name: `Break from ${b.start}` }],
  }));
}

describe("a product with an end date plans at least one session", () => {
  /** Service-role client — bypasses RLS, used to seed, delete and read back. */
  let admin: SupabaseClient<Database>;
  /** The calendar writers and create_product read the caller's role: a signed-in admin. */
  let adminAuth: SupabaseClient<Database>;

  // A calendar a product follows cannot be deleted, so the products go first.
  async function removeFixtures() {
    await deleteTestProducts(admin, DATED_PRODUCTS);
    const { error } = await admin
      .from("holiday_calendars")
      .delete()
      .like("name", `${CALENDAR_PREFIX}%`);
    expect(error).toBeNull();
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    await removeFixtures();
  });

  afterAll(async () => {
    await removeFixtures();
  });

  async function createCalendar(name: string, breaks: readonly BreakInput[]): Promise<string> {
    const { data, error } = await adminAuth.rpc("create_holiday_calendar", {
      p_name: `${CALENDAR_PREFIX} ${name}`,
      p_breaks: breaksPayload(breaks),
    });
    expect(error).toBeNull();
    return z.string().parse(data);
  }

  function follow(productId: string, calendarId: string) {
    return adminAuth.rpc("set_product_holiday_calendars", {
      p_product_id: productId,
      p_calendar_ids: [calendarId],
    });
  }

  async function followedCalendars(productId: string): Promise<string[]> {
    const { data, error } = await admin
      .from("product_holiday_calendars")
      .select("calendar_id")
      .eq("product_id", productId);
    expect(error).toBeNull();
    return (data ?? []).map((row) => row.calendar_id);
  }

  async function breaksOf(calendarId: string) {
    const { data, error } = await admin
      .from("holiday_breaks")
      .select("id, start_date, end_date")
      .eq("calendar_id", calendarId)
      .order("start_date");
    expect(error).toBeNull();
    return data ?? [];
  }

  async function slotWeekdays(productId: string): Promise<number[]> {
    const { data, error } = await admin
      .from("schedule_slots")
      .select("weekday")
      .eq("product_id", productId)
      .order("weekday");
    expect(error).toBeNull();
    return (data ?? []).map((row) => row.weekday);
  }

  async function termOf(productId: string) {
    const { data, error } = await admin
      .from("products")
      .select("start_date, end_date")
      .eq("id", productId)
      .single();
    expect(error).toBeNull();
    return data;
  }

  /**
   * A camp Monday to Wednesday, meeting on Monday and, outside its term,
   * Friday. Named in Finnish and English, so a refusal names it in English.
   */
  async function createCamp() {
    await deleteTestProducts(admin, [CAMP_ID]);
    await createTestProduct({
      id: CAMP_ID,
      productType: "camp",
      startDate: MON,
      endDate: WED,
      slots: [MONDAY, FRIDAY],
    });
    await nameProduct(admin, CAMP_ID, { fi: "Maanantaileiri", en: CAMP_NAME });
  }

  /**
   * A club for one week, meeting on its Monday. Named in Swedish and Finnish,
   * with no English name, so a refusal names it in Finnish, the first of its
   * locales.
   */
  async function createWeekClub(id: string) {
    await deleteTestProducts(admin, [id]);
    await createTestProduct({ id, startDate: MON, endDate: SUN, slots: [MONDAY] });
    await nameProduct(admin, id, { sv: "Veckoklubben", fi: WEEK_CLUB_NAME });
  }

  function expectNoSessionRefusal(
    error: { code?: string; message: string } | null,
    productName: string,
  ) {
    expect(error?.code).toBe("23514"); // check_violation
    expect(error?.message).toContain(`"${productName}" plans no session`);
  }

  describe("refused", () => {
    it("an event whose one slot is not on its date's weekday", async () => {
      await deleteTestProducts(admin, [OFF_DAY_EVENT_ID]);

      await expect(
        createTestProduct({
          id: OFF_DAY_EVENT_ID,
          productType: "event",
          startDate: MON,
          endDate: MON,
          slots: [TUESDAY],
        }),
      ).rejects.toThrow(/plans no session/i);
      const { count } = await admin
        .from("products")
        .select("id", { count: "exact", head: true })
        .eq("id", OFF_DAY_EVENT_ID);
      expect(count).toBe(0);
    });

    it("create_product for that event, so the admin form hears it", async () => {
      const { data, error } = await adminAuth.rpc("create_product", {
        p_product_type: "event",
        p_billing_mode: "free",
        p_translations: [{ locale: "en", name: "Off day", short_description: "Off day desc" }],
        p_topic: "minecraft_java",
        p_spoken_language_code: "en",
        p_delivery_mode: "online",
        p_timezone: "Europe/Helsinki",
        p_registration_opens_at: REGISTRATION_OPENS_AT,
        p_start_date: MON,
        p_end_date: MON,
        p_for_gamers: true,
        p_for_parents: false,
        p_min_age: 8,
        p_max_age: 12,
        p_schedule_slots: [{ weekday: 1, start_time: "16:00", duration_minutes: 60 }],
      });

      expect(data).toBeNull();
      expect(error?.code).toBe("23514");
      expect(error?.message).toContain('"Off day" plans no session from 2099-01-05 to 2099-01-05');
    });

    it("deleting the one slot a camp meets on in its term", async () => {
      await createCamp();

      const { error } = await admin
        .from("schedule_slots")
        .delete()
        .eq("product_id", CAMP_ID)
        .eq("weekday", MONDAY.weekday);

      expectNoSessionRefusal(error, CAMP_NAME);
      expect(await slotWeekdays(CAMP_ID)).toEqual([0, 4]);
    });

    it("moving that slot to a weekday the camp's dates never reach", async () => {
      await createCamp();

      const { error } = await admin
        .from("schedule_slots")
        .update({ weekday: 3 })
        .eq("product_id", CAMP_ID)
        .eq("weekday", MONDAY.weekday);

      expectNoSessionRefusal(error, CAMP_NAME);
      expect(await slotWeekdays(CAMP_ID)).toEqual([0, 4]);
    });

    it("moving the camp's dates off its slots", async () => {
      await createCamp();

      const { error } = await admin
        .from("products")
        .update({ start_date: TUE, end_date: THU })
        .eq("id", CAMP_ID);

      expectNoSessionRefusal(error, CAMP_NAME);
      expect(await termOf(CAMP_ID)).toEqual({ start_date: MON, end_date: WED });
    });

    it("a club starting to follow a calendar whose break covers its whole term", async () => {
      await createWeekClub(CLUB_FOLLOWING_ID);
      const calendarId = await createCalendar("whole term", [{ start: MON, end: SUN }]);

      const { error } = await follow(CLUB_FOLLOWING_ID, calendarId);

      expectNoSessionRefusal(error, WEEK_CLUB_NAME);
      expect(await followedCalendars(CLUB_FOLLOWING_ID)).toEqual([]);
    });

    describe("a break written over the last session of a club following its calendar", () => {
      let calendarId: string;
      let breakId: string;

      beforeAll(async () => {
        await createWeekClub(CLUB_BREAK_EDITED_ID);
        // Tuesday to Sunday: the club's Monday still meets, so the follow is
        // accepted.
        calendarId = await createCalendar("edited", [{ start: TUE, end: SUN }]);
        const { error } = await follow(CLUB_BREAK_EDITED_ID, calendarId);
        expect(error).toBeNull();
        breakId = z.string().parse((await breaksOf(calendarId))[0]?.id);
      });

      function save(breaks: readonly BreakInput[]) {
        return adminAuth.rpc("update_holiday_calendar", {
          p_id: calendarId,
          p_name: `${CALENDAR_PREFIX} edited`,
          p_breaks: breaksPayload(breaks),
        });
      }

      function expectBreakRefusal(
        error: { code?: string; message: string } | null,
        breakStart: string,
        breakEnd: string,
      ) {
        expect(error?.code).toBe("23514");
        expect(error?.message).toContain(
          `holiday break from ${breakStart} to ${breakEnd} would leave "${WEEK_CLUB_NAME}" with no session`,
        );
      }

      it("as a new break", async () => {
        const { error } = await save([
          { id: breakId, start: TUE, end: SUN },
          { start: MON, end: MON },
        ]);

        expectBreakRefusal(error, MON, MON);
        expect(await breaksOf(calendarId)).toEqual([
          { id: breakId, start_date: TUE, end_date: SUN },
        ]);
      });

      it("as a break extended to cover it", async () => {
        const { error } = await save([{ id: breakId, start: MON, end: SUN }]);

        expectBreakRefusal(error, MON, SUN);
        expect(await breaksOf(calendarId)).toEqual([
          { id: breakId, start_date: TUE, end_date: SUN },
        ]);
      });
    });
  });

  describe("accepted", () => {
    it("moving the camp's dates onto another of its slots", async () => {
      await createCamp();

      const { error } = await admin
        .from("products")
        .update({ start_date: THU, end_date: FRI })
        .eq("id", CAMP_ID);

      expect(error).toBeNull();
      expect(await termOf(CAMP_ID)).toEqual({ start_date: THU, end_date: FRI });
    });

    it("an open-ended club following a calendar whose break runs for a year", async () => {
      await deleteTestProducts(admin, [OPEN_ENDED_CLUB_ID]);
      await createTestProduct({ id: OPEN_ENDED_CLUB_ID, startDate: MON, slots: [MONDAY] });
      const calendarId = await createCalendar("long break", [
        { start: "2099-01-01", end: "2099-12-31" },
      ]);

      const { error } = await follow(OPEN_ENDED_CLUB_ID, calendarId);

      expect(error).toBeNull();
      expect(await followedCalendars(OPEN_ENDED_CLUB_ID)).toEqual([calendarId]);
    });
  });
});
