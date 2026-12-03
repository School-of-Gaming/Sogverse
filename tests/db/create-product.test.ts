import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import { deleteTestProducts } from "./product-helpers";

/**
 * DB-level coverage for create_product().
 *
 * The suite's other product tests seed rows by inserting directly through
 * `createTestProduct`, which is deliberate — they are about what happens to a
 * product, not about how it was born. This file is the one place the create RPC
 * is actually called, and it exists because a column that both writers must
 * carry is only half-proved by the update side: `create_product` has its own
 * INSERT column list, and a column missing from it fails silently as "the new
 * product is untagged", which looks exactly like the ordinary case.
 *
 * Unlike every other file here it reserves no fixture UUIDs: `create_product`
 * mints its own id and takes none, so there is nothing to collide on. The ids
 * it returns are collected and deleted in afterAll instead.
 */

/**
 * The two seeded consent documents. Named here rather than imported from
 * the app's registry map on purpose: what this file asserts is that the RPC
 * wrote the slug it was handed, and a constant shared with the code under test
 * would make a renamed slug pass on both sides at once.
 */
const CONSENT_TERMS = "roblox-programme-terms";
const CONSENT_PRIVACY = "roblox-privacy-policy";
// Only booking judges when registration opens, and nothing here books, so it
// is data: a fixed instant rather than a clock read.
const REGISTRATION_OPENS_AT = "2020-01-01T00:00:00Z";
// Every product has at least one weekly slot, and the RPC refuses a create
// without one; no case here is about which.
const SCHEDULE_SLOTS = [{ weekday: 1, start_time: "16:00", duration_minutes: 60 }];

/**
 * The Fennoa invoice customer this file points a municipality club at.
 *
 * The one fixture UUID this file reserves, and it is not a product: the RPC
 * under test mints its own product ids and accepts none, but a customer has to
 * exist before a club can name one. Its Fennoa number is a value no other file
 * uses, because that column is UNIQUE and two files sharing it would race on an
 * insert rather than on a primary key.
 */
const INVOICE_CUSTOMER = "00000000-0000-0000-0000-00000000080a";
const INVOICE_CUSTOMER_NUMBER = "F980A";

/**
 * The holiday calendar this file points a club at. Minted by its own RPC, so
 * it is found by this name, which no other file uses.
 */
const HOLIDAY_CALENDAR_NAME = "Create-product fixture calendar";

describe("create_product", () => {
  /** Service-role client — bypasses RLS, used to read back and to clean up. */
  let admin: SupabaseClient<Database>;
  /**
   * The RPC caller. create_product is SECURITY INVOKER, so it must be a
   * *signed-in* admin: the guard reads the caller's live role, and a
   * service-role connection has no profiles row to read it from.
   */
  let adminAuth: SupabaseClient<Database>;

  /** Every id the RPC handed back, deleted at the end of the file. */
  const created: string[] = [];
  let holidayCalendar: string;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );

    await admin.from("invoice_customers").delete().eq("id", INVOICE_CUSTOMER);
    await admin
      .from("invoice_customers")
      .delete()
      .eq("fennoa_customer_no", INVOICE_CUSTOMER_NUMBER);
    const buyer = await admin.from("invoice_customers").insert({
      id: INVOICE_CUSTOMER,
      fennoa_customer_no: INVOICE_CUSTOMER_NUMBER,
      invoice_name: "Create-product fixture customer",
      street: "Virastokuja 1",
      postal_code: "02070",
      city: "Espoo",
    });
    expect(buyer.error).toBeNull();

    await admin.from("holiday_calendars").delete().eq("name", HOLIDAY_CALENDAR_NAME);
    const calendar = await adminAuth.rpc("create_holiday_calendar", {
      p_name: HOLIDAY_CALENDAR_NAME,
      p_breaks: [],
    });
    expect(calendar.error).toBeNull();
    holidayCalendar = calendar.data!;
  });

  afterAll(async () => {
    // Products first: the invoice-customer foreign key is ON DELETE RESTRICT,
    // so a customer a club still points at cannot go.
    await deleteTestProducts(admin, created);
    await admin.from("invoice_customers").delete().eq("id", INVOICE_CUSTOMER);
    await admin.from("holiday_calendars").delete().eq("name", HOLIDAY_CALENDAR_NAME);
  });

  /**
   * Every argument the admin form sends, spelled out — an online, free,
   * gamers-only consumer club. Written in full rather than behind a helper
   * because the point of this file is the RPC's own argument list: a parameter
   * that quietly stops being written would otherwise hide behind a default.
   * `p_tag` and `p_region_lock_country` are the arguments each case varies —
   * the two defaulted, CHECK-less columns whose absence from the INSERT list
   * would look exactly like the ordinary "untagged and unlocked" product.
   * `p_required_consent_slugs` is a third of the same kind, and the one
   * that does not land on the parent row at all: it is delegated to
   * set_product_required_consents, so a create that stopped calling that writer
   * would look exactly like the ordinary product requiring nothing.
   */
  async function createProduct(
    tag?: "neuroinclusive" | "beginner" | "advanced",
    regionLockCountry?: string,
    requiredConsentSlugs?: string[],
  ) {
    const { data, error } = await adminAuth.rpc("create_product", {
      p_product_type: "consumer_club",
      p_billing_mode: "free",
      p_translations: [
        { locale: "en", name: "Created", short_description: "Created desc" },
      ],
      p_topic: "minecraft_java",
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_is_visible: false,
      p_waitlist_enabled: false,
      p_seat_count: 10,
      p_schedule_slots: [
        { weekday: 1, start_time: "16:00", duration_minutes: 60 },
      ],
      p_prices: [],
      // Omitted entirely when the caller has no tag — the DEFAULT NULL is what
      // writes "untagged", exactly as the route's `?? undefined` produces.
      ...(tag === undefined ? {} : { p_tag: tag }),
      // Same shape for the region lock, and the same reason: an omitted
      // argument is how "not locked" reaches the column.
      ...(regionLockCountry === undefined
        ? {}
        : { p_region_lock_country: regionLockCountry }),
      // Same shape once more: an omitted argument is how "requires nothing"
      // reaches the join table, which is what almost every product wants.
      ...(requiredConsentSlugs === undefined
        ? {}
        : { p_required_consent_slugs: requiredConsentSlugs }),
    });
    expect(error).toBeNull();
    expect(data).not.toBeNull();
    created.push(data!);
    return data!;
  }

  it("stores the soft age limits it was given, and none when omitted", async () => {
    const { data: id, error } = await adminAuth.rpc("create_product", {
      p_product_type: "consumer_club",
      p_billing_mode: "free",
      p_translations: [{ locale: "en", name: "Soft", short_description: "" }],
      p_topic: "minecraft_java",
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_schedule_slots: SCHEDULE_SLOTS,
      p_start_date: "2099-01-01",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 9,
      p_max_age: 13,
      p_soft_min_age: 8,
      p_soft_max_age: 15,
    });
    expect(error).toBeNull();
    created.push(id!);

    const { data: row } = await admin
      .from("products")
      .select("soft_min_age, soft_max_age")
      .eq("id", id!)
      .single();
    expect(row).toEqual({ soft_min_age: 8, soft_max_age: 15 });

    const hard = await createProduct();
    const { data: hardRow } = await admin
      .from("products")
      .select("soft_min_age, soft_max_age")
      .eq("id", hard)
      .single();
    expect(hardRow).toEqual({ soft_min_age: null, soft_max_age: null });
  });

  it("stores the tag it was given", async () => {
    const id = await createProduct("advanced");

    const { data: row } = await admin
      .from("products")
      .select("tag, for_gamers, for_parents, min_age, max_age")
      .eq("id", id)
      .single();
    expect(row).toMatchObject({
      tag: "advanced",
      for_gamers: true,
      for_parents: false,
      min_age: 7,
      max_age: 12,
    });
  });

  it("creates an untagged product when p_tag is omitted", async () => {
    // Untagged is the ordinary state and must stay reachable without a wire
    // shape for "explicitly null" — which is the whole reason the parameter is
    // defaulted rather than following the audience flags' non-defaulted shape.
    const id = await createProduct();

    const { data: row } = await admin
      .from("products")
      .select("tag")
      .eq("id", id)
      .single();
    expect(row?.tag).toBeNull();
  });

  it("writes the translation set alongside the parent row", async () => {
    // The tag rides on the parent INSERT, so a case that reads the child set
    // back is what proves the rest of the function still ran — otherwise a
    // create that failed halfway would pass the two assertions above.
    const id = await createProduct("beginner");

    const { data: trs } = await admin
      .from("product_translations")
      .select("locale, name")
      .eq("product_id", id);
    expect(trs).toEqual([{ locale: "en", name: "Created" }]);
  });

  it("stores the region lock it was given", async () => {
    const id = await createProduct(undefined, "FI");

    const { data: row } = await admin
      .from("products")
      .select("region_lock_country, tag")
      .eq("id", id)
      .single();
    // The tag stays null in the same read: the two columns are independent
    // dimensions, and a create that crossed them would be caught here.
    expect(row).toMatchObject({ region_lock_country: "FI", tag: null });
  });

  it("creates an unlocked product when p_region_lock_country is omitted", async () => {
    // Unlocked is the ordinary state and must stay reachable without a wire
    // shape for "explicitly null" — the reason the parameter is defaulted.
    const id = await createProduct();

    const { data: row } = await admin
      .from("products")
      .select("region_lock_country")
      .eq("id", id)
      .single();
    expect(row?.region_lock_country).toBeNull();
  });

  it("writes the consent documents enrolling on it will require", async () => {
    // The one child set that does NOT ride on an inline INSERT: create_product
    // is SECURITY INVOKER and product_required_consents carries no write grant
    // for `authenticated`, so the rows can only arrive through the guarded
    // writer. A create that stopped calling it would leave the product
    // requiring nothing, which is indistinguishable from the ordinary case
    // without a read-back like this one.
    const id = await createProduct(undefined, undefined, [
      CONSENT_TERMS,
      CONSENT_PRIVACY,
    ]);

    const { data } = await admin
      .from("product_required_consents")
      .select("document_slug")
      .eq("product_id", id)
      .order("document_slug");
    expect((data ?? []).map((r) => r.document_slug)).toEqual(
      [CONSENT_PRIVACY, CONSENT_TERMS].sort(),
    );
  });

  it("requires nothing when p_required_consent_slugs is omitted", async () => {
    // Requiring nothing is the state of almost every product, and it has to be
    // reachable without a wire shape for "explicitly null" — the same argument
    // the tag and region-lock cases above make about their own defaults.
    const id = await createProduct();

    const { data } = await admin
      .from("product_required_consents")
      .select("document_slug")
      .eq("product_id", id);
    expect(data).toEqual([]);
  });

  it("sets the holiday calendars a club follows, and follows none when p_holiday_calendar_ids is omitted", async () => {
    // A fourth delegated child set: like the consents, it goes through its
    // join table's single guarded writer, so a create that stopped calling it
    // would look exactly like the ordinary club following no calendar.
    const calendarId = holidayCalendar;
    const { data: id, error } = await adminAuth.rpc("create_product", {
      p_product_type: "consumer_club",
      p_billing_mode: "free",
      p_translations: [
        { locale: "en", name: "On holiday", short_description: "" },
      ],
      p_topic: "minecraft_java",
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_schedule_slots: SCHEDULE_SLOTS,
      p_start_date: "2099-01-01",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_holiday_calendar_ids: [calendarId],
    });
    expect(error).toBeNull();
    created.push(id!);

    const { data } = await admin
      .from("product_holiday_calendars")
      .select("calendar_id")
      .eq("product_id", id!);
    expect(data).toEqual([{ calendar_id: calendarId }]);

    const plain = await createProduct();
    const { data: none } = await admin
      .from("product_holiday_calendars")
      .select("calendar_id")
      .eq("product_id", plain);
    expect(none).toEqual([]);
  });

  it("refuses a holiday calendar on a camp", async () => {
    const { data, error } = await adminAuth.rpc("create_product", {
      p_product_type: "camp",
      p_billing_mode: "free",
      p_translations: [
        { locale: "en", name: "Camp on holiday", short_description: "" },
      ],
      p_topic: "minecraft_java",
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_schedule_slots: SCHEDULE_SLOTS,
      p_start_date: "2099-06-01",
      p_end_date: "2099-06-05",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_holiday_calendar_ids: [holidayCalendar],
    });
    // The whole create rolls back, so no camp is left behind.
    expect(data).toBeNull();
    expect(error?.code).toBe("23514");
    // The calendar refusal, not some other CHECK a camp could trip.
    expect(error?.message).toMatch(/holiday calendars/i);
  });

  it("stores the Fennoa invoice customer on a municipality club", async () => {
    // The fourth column of the same kind as `tag` — a defaulted parameter whose
    // absence from the INSERT list would look exactly like the ordinary "no
    // buyer agreed yet" product. A municipality club, because the CHECK refuses
    // the column on every other type, and online against the seeded
    // municipality, which is the only location such a club may carry.
    const { data: newId, error } = await adminAuth.rpc("create_product", {
      p_product_type: "municipality_club",
      p_billing_mode: "external_contract",
      p_translations: [
        { locale: "en", name: "Invoiced", short_description: "Invoiced desc" },
      ],
      p_topic: "minecraft_java",
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_location_id: TEST_IDS.LOCATION_MUNICIPALITY,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_schedule_slots: SCHEDULE_SLOTS,
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_start_date: "2026-01-12",
      p_end_date: "2026-05-29",
      p_invoice_customer_id: INVOICE_CUSTOMER,
    });
    expect(error).toBeNull();
    expect(newId).not.toBeNull();
    created.push(newId!);

    const { data: row } = await admin
      .from("products")
      .select("invoice_customer_id, tag")
      .eq("id", newId!)
      .single();
    // The tag stays null in the same read: the two defaulted columns are
    // independent, and a create that crossed them would be caught here.
    expect(row).toMatchObject({
      invoice_customer_id: INVOICE_CUSTOMER,
      tag: null,
    });
  });

  it("creates a club with no customer when p_invoice_customer_id is omitted", async () => {
    // The ordinary state of a club on the day it is created: the agreement
    // behind it has not been signed, and "no buyer" has to be reachable without
    // a wire shape for "explicitly null" — the same argument the tag and
    // region-lock cases above make about their own defaults.
    const id = await createProduct();

    const { data: row } = await admin
      .from("products")
      .select("invoice_customer_id")
      .eq("id", id)
      .single();
    expect(row?.invoice_customer_id).toBeNull();
  });

  it("refuses an invoice customer on a product that is not a municipality club", async () => {
    // chk_products_invoice_customer_only_for_muni, reached through the RPC
    // rather than through a direct write: a consumer club has no municipality
    // to invoice, so a buyer on one is a row nothing could produce a file from.
    // Loud rather than silently dropped, which is why this is a refusal.
    const { data, error } = await adminAuth.rpc("create_product", {
      p_product_type: "consumer_club",
      p_billing_mode: "free",
      p_translations: [
        { locale: "en", name: "Wrong type", short_description: "" },
      ],
      p_topic: "minecraft_java",
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_schedule_slots: SCHEDULE_SLOTS,
      p_start_date: "2099-01-01",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_invoice_customer_id: INVOICE_CUSTOMER,
    });
    expect(data).toBeNull();
    expect(error?.code).toBe("23514"); // check_violation
    expect(error?.message).toMatch(/invoice_customer/i);
  });

  it("refuses a malformed country code with a CHECK violation", async () => {
    // The database holds the SHAPE invariant and nothing else: which countries
    // may be chosen is application config (`SUPPORTED_COUNTRIES`) and lives in
    // the write contract. What must never reach the column is something that
    // is not a country code at all — a lower-case code included, since the
    // shop compares the stored value against a code that is always upper-case,
    // and 'fi' would be a lock that silently matches nobody. The failure has to
    // be loud, so it is asserted as a refusal rather than as a value read back.
    const { data, error } = await adminAuth.rpc("create_product", {
      p_product_type: "consumer_club",
      p_billing_mode: "free",
      p_translations: [
        { locale: "en", name: "Malformed", short_description: "" },
      ],
      p_topic: "minecraft_java",
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_schedule_slots: SCHEDULE_SLOTS,
      p_start_date: "2099-01-01",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_region_lock_country: "fi",
    });
    expect(data).toBeNull();
    expect(error?.code).toBe("23514"); // check_violation
    expect(error?.message).toMatch(/region_lock_country/i);
  });

  describe("the voice room", () => {
    /**
     * A complete create of an online club, plus whatever voice arguments and
     * translation the case is about. Returns the raw result so refusals can be
     * asserted; a successful id is queued for cleanup.
     */
    async function createWithVoice(
      voice: {
        p_voice_room_mode?: "sogverse" | "external" | "none";
        p_external_voice_url?: string;
        p_delivery_mode?: "online" | "in_person" | "hybrid";
        p_location_id?: string;
      },
      instructions: Record<string, string | null> = {},
    ) {
      const locales = Object.keys(instructions).length
        ? Object.keys(instructions)
        : ["en"];
      const result = await adminAuth.rpc("create_product", {
        p_product_type: "consumer_club",
        p_billing_mode: "free",
        p_translations: locales.map((locale) => ({
          locale,
          name: `Voice ${locale}`,
          short_description: "",
          voice_join_instructions: instructions[locale] ?? null,
        })),
        p_topic: "minecraft_java",
        p_spoken_language_code: "en",
        p_delivery_mode: "online",
        p_timezone: "Europe/Helsinki",
        p_registration_opens_at: REGISTRATION_OPENS_AT,
        p_schedule_slots: SCHEDULE_SLOTS,
        p_start_date: "2099-01-01",
        p_for_gamers: true,
        p_for_parents: false,
        p_min_age: 7,
        p_max_age: 12,
        ...voice,
      });
      if (result.data) created.push(result.data);
      return result;
    }

    it("creates a Sogverse room with no link when the voice arguments are omitted", async () => {
      const { data: id, error } = await createWithVoice({});
      expect(error).toBeNull();
      const { data: row } = await admin
        .from("products")
        .select("voice_room_mode, external_voice_url")
        .eq("id", id!)
        .single();
      expect(row).toEqual({ voice_room_mode: "sogverse", external_voice_url: null });
    });

    it("stores a meeting link on the external mode", async () => {
      const { data: id, error } = await createWithVoice({
        p_voice_room_mode: "external",
        p_external_voice_url: "https://meet.example.com/webinar?pwd=1",
      });
      expect(error).toBeNull();
      const { data: row } = await admin
        .from("products")
        .select("voice_room_mode, external_voice_url")
        .eq("id", id!)
        .single();
      expect(row).toEqual({
        voice_room_mode: "external",
        external_voice_url: "https://meet.example.com/webinar?pwd=1",
      });
    });

    it("refuses the external mode without a link, a link on another mode, and a link that is not http(s)", async () => {
      for (const voice of [
        { p_voice_room_mode: "external" as const },
        {
          p_voice_room_mode: "sogverse" as const,
          p_external_voice_url: "https://meet.example.com/x",
        },
        {
          p_voice_room_mode: "external" as const,
          p_external_voice_url: "javascript:alert(1)",
        },
        {
          p_voice_room_mode: "external" as const,
          p_external_voice_url: "meet.example.com/x",
        },
      ]) {
        const { data, error } = await createWithVoice(voice);
        expect(data).toBeNull();
        expect(error?.code).toBe("23514");
        expect(error?.message).toMatch(/external_voice_url/);
      }
    });

    it("refuses anything but a Sogverse room on an in-person or a hybrid product", async () => {
      for (const p_delivery_mode of ["in_person", "hybrid"] as const) {
        for (const voice of [
          { p_voice_room_mode: "none" as const },
          {
            p_voice_room_mode: "external" as const,
            p_external_voice_url: "https://meet.example.com/x",
          },
        ]) {
          const { data, error } = await createWithVoice(
            {
              p_delivery_mode,
              p_location_id: TEST_IDS.LOCATION_SITE,
              ...voice,
            },
            voice.p_voice_room_mode === "none" ? { en: "Call 0800 123 456." } : {},
          );
          expect(data).toBeNull();
          expect(error?.code).toBe("23514");
          expect(error?.message).toMatch(/sogverse_room_unless_online/);
        }
      }
    });

    it("stores join instructions per locale on the no-room mode", async () => {
      const { data: id, error } = await createWithVoice(
        { p_voice_room_mode: "none" },
        { en: "Call 0800 123 456.", fi: null },
      );
      expect(error).toBeNull();
      const { data: rows } = await admin
        .from("product_translations")
        .select("locale, voice_join_instructions")
        .eq("product_id", id!)
        .order("locale");
      expect(rows).toEqual([
        { locale: "en", voice_join_instructions: "Call 0800 123 456." },
        { locale: "fi", voice_join_instructions: null },
      ]);
    });

    it("refuses the no-room mode with instructions in no locale", async () => {
      const { data, error } = await createWithVoice({ p_voice_room_mode: "none" });
      expect(data).toBeNull();
      expect(error?.code).toBe("23514");
      expect(error?.message).toMatch(/needs join instructions/);
    });

    it("refuses instructions on any other mode", async () => {
      const { data, error } = await createWithVoice(
        { p_voice_room_mode: "sogverse" },
        { en: "Call 0800 123 456." },
      );
      expect(data).toBeNull();
      expect(error?.code).toBe("23514");
      expect(error?.message).toMatch(/belong only to a product with no voice room/);
    });

    it("refuses blank instructions through the column's CHECK", async () => {
      const { data, error } = await createWithVoice(
        { p_voice_room_mode: "none" },
        { en: " \n\t " },
      );
      expect(data).toBeNull();
      expect(error?.code).toBe("23514");
      expect(error?.message).toMatch(/voice_join_instructions/);
    });

    describe("a hybrid product", () => {
      it("is created at a site, on a Sogverse room", async () => {
        const { data: id, error } = await createWithVoice({
          p_delivery_mode: "hybrid",
          p_location_id: TEST_IDS.LOCATION_SITE,
        });
        expect(error).toBeNull();
        const { data: row } = await admin
          .from("products")
          .select("delivery_mode, location_id, voice_room_mode")
          .eq("id", id!)
          .single();
        expect(row).toEqual({
          delivery_mode: "hybrid",
          location_id: TEST_IDS.LOCATION_SITE,
          voice_room_mode: "sogverse",
        });
      });

      it("is refused with no location, because its gamers attend a site", async () => {
        const { data, error } = await createWithVoice({ p_delivery_mode: "hybrid" });
        expect(data).toBeNull();
        expect(error?.code).toBe("23514");
        expect(error?.message).toMatch(/chk_products_in_person_has_location/);
      });

      it("is refused at a location that is not a site", async () => {
        const { data, error } = await createWithVoice({
          p_delivery_mode: "hybrid",
          p_location_id: TEST_IDS.LOCATION_MUNICIPALITY,
        });
        expect(data).toBeNull();
        expect(error?.code).toBe("23514");
        expect(error?.message).toMatch(/must be a site/);
      });
    });
  });

  it("non-admin (customer) is rejected with 42501", async () => {
    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );

    const { error } = await customer.rpc("create_product", {
      p_product_type: "consumer_club",
      p_billing_mode: "free",
      p_translations: [
        { locale: "en", name: "Hacker", short_description: "" },
      ],
      p_topic: "minecraft_java",
      p_spoken_language_code: "en",
      p_delivery_mode: "online",
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_schedule_slots: SCHEDULE_SLOTS,
      p_start_date: "2099-01-01",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_tag: "neuroinclusive",
    });
    expect(error).not.toBeNull();
    expect(error?.code).toBe("42501");
  });
});
