import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, TablesInsert } from "@/types/database.types";
import {
  callServiceRoleRpcRaw,
  createAdminTestClient,
  createAuthenticatedClient,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import { createTestProduct, deleteTestProducts } from "./product-helpers";

/**
 * DB-level coverage for update_product(). Cousin of the create RPC,
 * tested through the same admin/non-admin / wipe-and-replace lens.
 *
 * What we cover:
 *   - admin happy path: parent fields update; child sets (translations,
 *     prices, schedule slots) wipe-and-replace.
 *   - the design tag round-trips, and an OMITTED p_tag clears it —
 *     the defaulted-parameter half that has no CHECK behind it.
 *   - non-admin denied (customer client gets 42501).
 *   - product_type is NOT mutable through this RPC.
 *   - relaxed locale rule: any single locale is accepted (sv-only is
 *     fine); empty translation set is rejected.
 *   - translation BEFORE-DELETE trigger doesn't trip on wipe-and-replace
 *     (the upsert-then-delete-leftovers ordering is the load-bearing
 *     piece).
 *   - the required-consent set replaces, clears on an empty array, and
 *     clears on an OMITTED argument too — the tag's defaulted-parameter footgun
 *     landing on a legally-loaded field, recorded as such.
 *   - turning the waitlist off deletes the queue behind it, with the
 *     live-subscription carve-out that stops the delete cascading a
 *     subscription Stripe still bills.
 */

const PRODUCT_ID = "00000000-0000-0000-0000-0000000005f1";
// A municipality club, used only by the municipality-fee CHECK tests (the fee
// is meaningless on the consumer-club PRODUCT_ID and rejected by the muni-only
// constraint). Muni clubs need a location, so it points at the seeded one.
const MUNI_PRODUCT_ID = "00000000-0000-0000-0000-0000000005f2";
// Its own product for the waitlist-deletion cases: they seed
// participations (and, in two of them, a family_subscriptions row), which the
// wipe-and-replace cases above have no business seeing.
const WAITLIST_PRODUCT_ID = "00000000-0000-0000-0000-0000000005f7";
// A decoy with its own waitlisted row, asserted untouched by every
// queue-clearing save. This is the only thing anywhere that pins the delete's
// `product_id = p_id` scoping: the migration's DO block checks the
// participation-status predicate and the carve-out but not the product key, so
// without this row a
// predicate that lost its product scoping — one uncap wiping every queue in
// the database — would pass the migration's own assertions and every test.
const DECOY_PRODUCT_ID = "00000000-0000-0000-0000-0000000005f8";
// The two seeded consent documents. Written out rather than imported from
// the app's registry map: what these cases assert is that the RPC stored the
// slug it was handed, and a constant shared with the code under test would let a
// renamed slug pass on both sides at once.
const CONSENT_TERMS = "roblox-programme-terms";
const CONSENT_PRIVACY = "roblox-privacy-policy";
// Only booking judges when registration opens, and nothing here books, so it
// is data: a fixed instant rather than a clock read.
const REGISTRATION_OPENS_AT = "2020-01-01T00:00:00Z";
// A waitlisted row needs the stamp (chk_participations_waitlisted_has_timestamp),
// and nothing here orders the queue or asks the database about it, so it is data
// too.
const WAITLISTED_AT = "2020-01-01T00:00:00Z";
/**
 * The Fennoa invoice customer the municipality club is pointed at.
 *
 * Its own row and its own Fennoa number rather than a shared fixture: that
 * column is UNIQUE, so two files sharing a value would race on an insert rather
 * than on a primary key, and these files run in separate workers.
 */
const INVOICE_CUSTOMER = "00000000-0000-0000-0000-00000000080b";
const INVOICE_CUSTOMER_NUMBER = "F980B";
/**
 * The weekly slot the fixture products are seeded with, and the one every save
 * below hands back unchanged: the RPC refuses a save with no slot, and a case
 * not about the slots should leave them as they were.
 */
const SCHEDULE_SLOTS = [{ weekday: 0, start_time: "16:00", duration_minutes: 60 }];

/**
 * Inserts a fixture products row with `SCHEDULE_SLOTS`, in one request: the
 * database refuses a product with no slot at commit.
 */
async function insertProduct(row: TablesInsert<"products"> & { id: string }) {
  await callServiceRoleRpcRaw("_test_create_product", {
    p_product: row,
    p_slots: SCHEDULE_SLOTS,
  });
}

describe("update_product", () => {
  /** Service-role client — bypasses RLS, used to seed and to read back. */
  let admin: SupabaseClient<Database>;
  /**
   * The RPC caller. It has to be a *signed-in* admin, not the service-role
   * client: the guard reads the caller's live role via get_user_role(), and
   * a caller with no profiles row (which is what a service-role
   * connection is) is refused rather than waved through.
   */
  let adminAuth: SupabaseClient<Database>;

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
      invoice_name: "Update-product fixture customer",
      street: "Virastokuja 1",
      postal_code: "02070",
      city: "Espoo",
    });
    expect(buyer.error).toBeNull();
  });

  afterAll(async () => {
    // Products first: the invoice-customer foreign key is ON DELETE RESTRICT,
    // so a customer a club still points at cannot go.
    await deleteTestProducts(admin, [
      PRODUCT_ID,
      MUNI_PRODUCT_ID,
      WAITLIST_PRODUCT_ID,
      DECOY_PRODUCT_ID,
    ]);
    await admin.from("invoice_customers").delete().eq("id", INVOICE_CUSTOMER);
    await admin
      .from("holiday_calendars")
      .delete()
      .eq("name", "Update-product fixture calendar");
  });

  /**
   * A fresh municipality club, for the cases that need a product the muni-only
   * CHECKs admit. Delete-and-insert like `freshProduct` below, so a case is
   * never reading the residue of the one before it.
   */
  async function freshMuniProduct(): Promise<void> {
    await deleteTestProducts(admin, [MUNI_PRODUCT_ID]);
    await insertProduct({
      id: MUNI_PRODUCT_ID,
      product_type: "municipality_club",
      billing_mode: "external_contract",
      topic: "minecraft_java",
      min_age: 7,
      max_age: 12,
      spoken_language_code: "en",
      delivery_mode: "online" as const,
      // A municipality club needs a location, and an ONLINE one may point only
      // at a country, region or municipality — so the seeded municipality.
      location_id: TEST_IDS.LOCATION_MUNICIPALITY,
      timezone: "Europe/Helsinki",
      start_date: "2099-01-01",
      registration_opens_at: REGISTRATION_OPENS_AT,
      seat_count: 10,
      waitlist_enabled: false,
      // chk_products_non_consumer_has_end_date: a municipality club needs one,
      // always — there is no stored status that exempts a row from it.
      end_date: "2099-12-31",
      is_visible: false,
      created_by: TEST_IDS.ADMIN,
    });
  }

  /**
   * A complete, valid `update_product` call for the municipality club — every
   * non-defaulted argument, plus `p_start_date`, which is defaulted but backed
   * by a NOT NULL column and so has to be passed on every call, and
   * `p_schedule_slots`, which the RPC refuses to take empty, and nothing else. Cases add the one argument they are about, which is what makes an
   * OMISSION assertable: the RPC assigns every editable column on every call,
   * so the omitted arguments here are writing their defaults deliberately.
   */
  function muniUpdateArgs() {
    return {
      p_id: MUNI_PRODUCT_ID,
      p_billing_mode: "external_contract" as const,
      p_translations: [
        { locale: "en", name: "Muni club", short_description: "" },
      ],
      p_topic: "minecraft_java" as const,
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en" as const,
      p_delivery_mode: "online" as const,
      p_location_id: TEST_IDS.LOCATION_MUNICIPALITY,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_end_date: "2099-12-31",
      p_seat_count: 10,
    };
  }

  // Recreate a fresh product before each path so we're testing update,
  // not the residue of a previous test. Bypassing create_product() and
  // inserting through the fixture so we control exactly what's there to wipe.
  async function freshProduct(): Promise<void> {
    await deleteTestProducts(admin, [PRODUCT_ID]);
    await insertProduct({
      id: PRODUCT_ID,
      product_type: "consumer_club",
      billing_mode: "paid",
      topic: "minecraft_java",
      min_age: 7,
      max_age: 12,
      spoken_language_code: "en",
      delivery_mode: "online" as const,
      timezone: "Europe/Helsinki",
      start_date: "2099-01-01",
      registration_opens_at: REGISTRATION_OPENS_AT,
      seat_count: 10,
      waitlist_enabled: true,
      is_visible: false,
      created_by: TEST_IDS.ADMIN,
    });
    // Seed one of every child set so the wipe-and-replace assertions have
    // something to delete.
    await admin.from("product_translations").insert([
      { product_id: PRODUCT_ID, locale: "en", name: "Old", short_description: "Old desc" },
      { product_id: PRODUCT_ID, locale: "fi", name: "Vanha", short_description: "Vanha kuvaus" },
    ]);
    await admin
      .from("product_prices")
      .insert({ product_id: PRODUCT_ID, currency: "eur", price_cents: 4000 });
  }

  it("admin can update parent fields and wipe-and-replace children", async () => {
    await freshProduct();

    const { data, error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [
        { locale: "en", name: "New", short_description: "New desc" },
        { locale: "fi", name: "Uusi", short_description: "Uusi kuvaus" },
      ],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 8,
      p_max_age: 14,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_is_visible: true,
      p_seat_count: 20,
      p_waitlist_enabled: false,
      p_schedule_slots: [
        { weekday: 1, start_time: "17:00", duration_minutes: 90 },
        { weekday: 3, start_time: "17:00", duration_minutes: 90 },
      ],
      p_prices: [
        { currency: "eur", price_cents: 5000 },
        { currency: "gbp", price_cents: 4400 },
        { currency: "usd", price_cents: 5600 },
      ],
    });

    expect(error).toBeNull();
    expect(data).toBe(PRODUCT_ID);

    const { data: row } = await admin
      .from("products")
      .select("min_age, max_age, seat_count, waitlist_enabled, is_visible, product_type")
      .eq("id", PRODUCT_ID)
      .single();
    expect(row).toMatchObject({
      min_age: 8,
      max_age: 14,
      seat_count: 20,
      waitlist_enabled: false,
      is_visible: true,
      product_type: "consumer_club", // immutable
    });

    const { data: trs } = await admin
      .from("product_translations")
      .select("locale, name")
      .eq("product_id", PRODUCT_ID)
      .order("locale", { ascending: true });
    expect(trs).toEqual([
      { locale: "en", name: "New" },
      { locale: "fi", name: "Uusi" },
    ]);

    const { data: slots } = await admin
      .from("schedule_slots")
      .select("weekday, start_time, duration_minutes")
      .eq("product_id", PRODUCT_ID)
      .order("weekday", { ascending: true });
    expect(slots).toEqual([
      { weekday: 1, start_time: "17:00:00", duration_minutes: 90 },
      { weekday: 3, start_time: "17:00:00", duration_minutes: 90 },
    ]);

    const { data: prices } = await admin
      .from("product_prices")
      .select("currency, price_cents")
      .eq("product_id", PRODUCT_ID);
    expect(prices?.length).toBe(3);
  });

  it("non-admin (customer) is rejected with 42501", async () => {
    await freshProduct();
    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );

    const { error } = await customer.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [{ locale: "en", name: "Hacker", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
    });
    expect(error).not.toBeNull();
    expect(error?.code).toBe("42501");
  });

  it("accepts a single non-(en, fi) locale (sv only)", async () => {
    // Confirms the relaxed rule: any single locale is enough. The
    // display fallback chain (preferred → en → first available) means
    // sv-only still resolves for every viewer.
    await freshProduct();

    const { error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [{ locale: "sv", name: "Bara svenska", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
    });
    expect(error).toBeNull();

    const { data: trs } = await admin
      .from("product_translations")
      .select("locale")
      .eq("product_id", PRODUCT_ID);
    expect(trs?.map((t) => t.locale).sort()).toEqual(["sv"]);
  });

  it("rejects an empty translation set", async () => {
    await freshProduct();

    const { error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
    });
    expect(error?.code).toBe("23514"); // check_violation
    expect(error?.message).toMatch(/at least one translation/i);
  });

  it("returns no_data_found for an unknown product id", async () => {
    const fakeId = "00000000-0000-0000-0000-0000000005ff";
    const { error } = await adminAuth.rpc("update_product", {
      p_id: fakeId,
      p_billing_mode: "paid",
      p_translations: [{ locale: "en", name: "Doesn't exist", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
    });
    // SQLSTATE P0002 — PL/pgSQL's `no_data_found` condition (the function
    // uses `USING ERRCODE = 'no_data_found'`, which maps to P0002, not the
    // SQL-standard 02000/no_data). Asserting on the code rather than the
    // message so a copy tweak doesn't break the test.
    expect(error?.code).toBe("P0002");
  });

  it("stores and round-trips a markdown long_description", async () => {
    await freshProduct();

    // Newlines, an escaped character and non-ASCII in one value: the column is
    // text, so all three have to survive the RPC's JSON payload untouched.
    const longDesc =
      "# What you'll learn\n\nBuild a redstone door together — a hidden 3 \\* 3 piston door, and a wheat farm that harvests itself.\n\n- bring a headset\n- bring a mouse";

    const { error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [
        {
          locale: "en",
          name: "New",
          short_description: "Teaser",
          long_description: longDesc,
        },
        // null long_description folds to SQL NULL (no long description).
        { locale: "fi", name: "Uusi", short_description: "", long_description: null },
      ],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
    });
    expect(error).toBeNull();

    const { data: rows } = await admin
      .from("product_translations")
      .select("locale, short_description, long_description")
      .eq("product_id", PRODUCT_ID)
      .order("locale", { ascending: true });
    expect(rows).toEqual([
      { locale: "en", short_description: "Teaser", long_description: longDesc },
      { locale: "fi", short_description: "", long_description: null },
    ]);
  });

  it("rejects a blank long_description via the CHECK constraint", async () => {
    await freshProduct();

    // Direct insert — admin bypasses RLS but not the CHECK. NULL is how a
    // locale says it has no long description, so a whitespace-only string
    // would be a second spelling of the same thing that every reader would
    // then have to know about. The constraint refuses it, and the
    // admin form folds a cleared editor to NULL rather than sending one.
    const { error } = await admin.from("product_translations").insert({
      product_id: PRODUCT_ID,
      locale: "sv",
      name: "Bad",
      short_description: "",
      long_description: "   \n  ",
    });
    expect(error?.code).toBe("23514"); // check_violation
  });

  // Per-session fees. The RPC threads the three columns through; the
  // table CHECKs are the backstop the client form also enforces (gedu >= 0,
  // muni > 0 and muni-only).
  it("round-trips per-session fees through update_product", async () => {
    await freshProduct();

    const { error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [{ locale: "en", name: "Fees", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
      // fee → cents, volunteer → 0. The muni-only column is left unset (the
      // RPC defaults it to NULL); the muni round-trip lives in the muni test.
      p_primary_gedu_fee_cents: 2500,
      p_assistant_gedu_fee_cents: 0,
    });
    expect(error).toBeNull();

    const { data: row } = await admin
      .from("products")
      .select(
        "primary_gedu_fee_cents, assistant_gedu_fee_cents, municipality_fee_cents",
      )
      .eq("id", PRODUCT_ID)
      .single();
    expect(row).toEqual({
      primary_gedu_fee_cents: 2500,
      assistant_gedu_fee_cents: 0,
      municipality_fee_cents: null,
    });
  });

  it("rejects a negative gedu fee via the CHECK constraint", async () => {
    await freshProduct();
    // Direct update — admin bypasses RLS but not products_primary_gedu_fee_cents_check
    // (NULL or >= 0). The form never produces this; the contract now also
    // rejects it, leaving the CHECK as the last line.
    const { error } = await admin
      .from("products")
      .update({ primary_gedu_fee_cents: -1 })
      .eq("id", PRODUCT_ID);
    expect(error?.code).toBe("23514"); // check_violation
  });

  it("rejects a municipality fee on a non-municipality product", async () => {
    await freshProduct(); // consumer_club
    // chk_products_municipality_fee_only_for_muni — the sole server-side guard
    // of the invariant the form enforces by forcing the column to null for
    // every non-muni type.
    const { error } = await admin
      .from("products")
      .update({ municipality_fee_cents: 5000 })
      .eq("id", PRODUCT_ID);
    expect(error?.code).toBe("23514"); // check_violation
  });

  it("accepts a positive but rejects a zero municipality fee on a muni club", async () => {
    await freshMuniProduct();

    const positive = await admin
      .from("products")
      .update({ municipality_fee_cents: 4000 })
      .eq("id", MUNI_PRODUCT_ID);
    expect(positive.error).toBeNull();

    // products_municipality_fee_cents_check — NULL or > 0, never 0 (a
    // municipality always pays).
    const zero = await admin
      .from("products")
      .update({ municipality_fee_cents: 0 })
      .eq("id", MUNI_PRODUCT_ID);
    expect(zero.error?.code).toBe("23514"); // check_violation
  });

  // The Fennoa invoice customer — the municipality fee's neighbour, and
  // `tag`'s shape: a DEFAULTED parameter the RPC assigns on every call, so
  // omitting it unlinks the club rather than leaving it alone.
  it("round-trips an invoice customer through update_product, and unlinks on omission", async () => {
    await freshMuniProduct();

    const linked = await adminAuth.rpc("update_product", {
      ...muniUpdateArgs(),
      p_invoice_customer_id: INVOICE_CUSTOMER,
    });
    expect(linked.error).toBeNull();

    const { data: withBuyer } = await admin
      .from("products")
      .select("invoice_customer_id")
      .eq("id", MUNI_PRODUCT_ID)
      .single();
    expect(withBuyer?.invoice_customer_id).toBe(INVOICE_CUSTOMER);

    // Omitted, which is the only expressible way to unlink one — the same
    // `DEFAULT NULL` half the tag case below pins, and the reason the wire
    // schema requires the field on every save.
    const unlinked = await adminAuth.rpc("update_product", muniUpdateArgs());
    expect(unlinked.error).toBeNull();

    const { data: without } = await admin
      .from("products")
      .select("invoice_customer_id")
      .eq("id", MUNI_PRODUCT_ID)
      .single();
    expect(without?.invoice_customer_id).toBeNull();
  });

  it("rejects an invoice customer on a non-municipality product", async () => {
    await freshProduct(); // consumer_club
    // chk_products_invoice_customer_only_for_muni — the twin of the muni-fee
    // CHECK above, and the sole server-side guard of the invariant the form
    // enforces by forcing the column to null for every non-muni type.
    const { error } = await admin
      .from("products")
      .update({ invoice_customer_id: INVOICE_CUSTOMER })
      .eq("id", PRODUCT_ID);
    expect(error?.code).toBe("23514"); // check_violation
  });

  // Design tag. One nullable enum column, threaded through the RPC the
  // same way the fees above are — with one difference that earns its own case
  // below: `p_tag` is DEFAULTED, so omitting it is not "leave it alone", it is
  // "clear it".
  it("round-trips a tag through update_product", async () => {
    await freshProduct();

    const { error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [{ locale: "en", name: "Tagged", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
      p_tag: "neuroinclusive",
    });
    expect(error).toBeNull();

    const { data: row } = await admin
      .from("products")
      .select("tag")
      .eq("id", PRODUCT_ID)
      .single();
    expect(row?.tag).toBe("neuroinclusive");
  });

  it("clears an existing tag when p_tag is omitted", async () => {
    // The half of `DEFAULT NULL` that has no CHECK behind it, pinned. The RPC
    // assigns every editable column on every call, so an omitted p_tag writes
    // its default and the tag is gone — which is exactly how the admin form
    // clears one (the route maps a null field to `undefined`). What stops it
    // happening by accident is a wire schema that requires the field, and that
    // guard lives in the contract, not here; this case is the reason it has to.
    await freshProduct();
    const seeded = await admin
      .from("products")
      .update({ tag: "advanced" })
      .eq("id", PRODUCT_ID);
    expect(seeded.error).toBeNull();

    const { error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [{ locale: "en", name: "Untagged", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
      // p_tag deliberately absent.
    });
    expect(error).toBeNull();

    const { data: row } = await admin
      .from("products")
      .select("tag")
      .eq("id", PRODUCT_ID)
      .single();
    expect(row?.tag).toBeNull();
  });

  // Soft age limits: two more defaulted, nullable columns the RPC assigns on
  // every call, so they carry the tag's pair of cases — set and read back,
  // cleared by omission — plus the CHECK that keeps each outside the range.
  function softLimitArgs(soft: { min?: number; max?: number }) {
    return {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid" as const,
      p_translations: [{ locale: "en", name: "Soft", short_description: "" }],
      p_topic: "minecraft_java" as const,
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 9,
      p_max_age: 13,
      p_soft_min_age: soft.min,
      p_soft_max_age: soft.max,
      p_spoken_language_code: "en" as const,
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
    };
  }

  async function softLimits() {
    const { data: row } = await admin
      .from("products")
      .select("soft_min_age, soft_max_age")
      .eq("id", PRODUCT_ID)
      .single();
    return row;
  }

  it("round-trips soft age limits, and clears them on omission", async () => {
    await freshProduct();

    const set = await adminAuth.rpc("update_product", softLimitArgs({ min: 8, max: 15 }));
    expect(set.error).toBeNull();
    expect(await softLimits()).toEqual({ soft_min_age: 8, soft_max_age: 15 });

    const cleared = await adminAuth.rpc("update_product", softLimitArgs({}));
    expect(cleared.error).toBeNull();
    expect(await softLimits()).toEqual({ soft_min_age: null, soft_max_age: null });
  });

  it("refuses a soft limit that is not outside its end of the range", async () => {
    await freshProduct();

    const below = await adminAuth.rpc("update_product", softLimitArgs({ min: 9 }));
    expect(below.error?.code).toBe("23514"); // check_violation
    expect(below.error?.message).toMatch(/soft_min_below_range/);

    const above = await adminAuth.rpc("update_product", softLimitArgs({ max: 13 }));
    expect(above.error?.code).toBe("23514");
    expect(above.error?.message).toMatch(/soft_max_above_range/);
  });

  it("refuses a soft limit on a product with no gamer audience", async () => {
    // A soft limit needs its end of the range, and a product with no gamer
    // audience has no range, so the soft limit cannot outlive the audience.
    await freshProduct();

    const { error } = await adminAuth.rpc("update_product", {
      ...softLimitArgs({ min: 8 }),
      p_for_gamers: false,
      p_for_parents: true,
      p_min_age: undefined,
      p_max_age: undefined,
    });
    expect(error?.code).toBe("23514");
    expect(error?.message).toMatch(/soft_min_below_range/);
  });

  // Region lock. Another nullable column on the defaulted tail, so it
  // has the tag's three cases — set it, read it back, clear it by omission —
  // plus one the tag cannot have: the column carries a CHECK, and a value that
  // is not an alpha-2 code has to fail loudly rather than be stored.
  it("round-trips a region lock through update_product", async () => {
    await freshProduct();

    const { error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [{ locale: "en", name: "Locked", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
      p_region_lock_country: "FI",
    });
    expect(error).toBeNull();

    const { data: row } = await admin
      .from("products")
      .select("region_lock_country")
      .eq("id", PRODUCT_ID)
      .single();
    expect(row?.region_lock_country).toBe("FI");
  });

  it("clears an existing region lock when p_region_lock_country is omitted", async () => {
    // The tag's half-of-DEFAULT-NULL case again, with a louder consequence: an
    // omitted argument does not leave the lock alone, it removes it and puts
    // the product on sale everywhere. That is exactly how the admin form
    // unlocks one (the route maps a null field to `undefined`); what stops it
    // happening by accident is a wire schema that requires the field, and that
    // guard lives in the contract, not here — this case is why it has to.
    await freshProduct();
    const seeded = await admin
      .from("products")
      .update({ region_lock_country: "SE" })
      .eq("id", PRODUCT_ID);
    expect(seeded.error).toBeNull();

    const { error } = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [
        { locale: "en", name: "Unlocked", short_description: "" },
      ],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
      // p_region_lock_country deliberately absent.
    });
    expect(error).toBeNull();

    const { data: row } = await admin
      .from("products")
      .select("region_lock_country")
      .eq("id", PRODUCT_ID)
      .single();
    expect(row?.region_lock_country).toBeNull();
  });

  it("rejects a malformed region lock via the CHECK constraint", async () => {
    await freshProduct();

    // chk_products_region_lock_country_shape — the database holds the shape
    // invariant only (two upper-case letters); WHICH countries may be chosen is
    // application config and is enforced by the write contract. Both spellings
    // below are things a hand-written call could produce and neither is a
    // country code the shop could ever match, so the constraint has to refuse
    // them rather than store a lock nobody can pass.
    const throughRpc = await adminAuth.rpc("update_product", {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid",
      p_translations: [{ locale: "en", name: "Bad", short_description: "" }],
      p_topic: "minecraft_java",
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en",
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
      p_region_lock_country: "Finland",
    });
    expect(throughRpc.error?.code).toBe("23514"); // check_violation

    // Direct update — admin bypasses RLS but not the CHECK. Lower case is the
    // dangerous near-miss: it is well-formed as text and matches nothing.
    const direct = await admin
      .from("products")
      .update({ region_lock_country: "fi" })
      .eq("id", PRODUCT_ID);
    expect(direct.error?.code).toBe("23514"); // check_violation

    // And the row is untouched by either attempt.
    const { data: row } = await admin
      .from("products")
      .select("region_lock_country")
      .eq("id", PRODUCT_ID)
      .single();
    expect(row?.region_lock_country).toBeNull();
  });

  // -------------------------------------------------------------------------
  // The consent documents enrolling on the product requires
  // -------------------------------------------------------------------------
  //
  // A child SET rather than a column, so it has the wipe-and-replace shape the
  // translations and prices above have — and the defaulted-parameter shape the
  // tag has, which is what makes the last case here a live footgun rather than
  // a curiosity.

  /**
   * Base arguments for a save that leaves the requirement set alone to vary.
   *
   * `p_start_date` is passed although the parameter is defaulted: the column is
   * NOT NULL, so omitting it fails the write with 23502 rather than leaving the
   * date alone — and the compiler cannot see that, because the argument is
   * optional on the wire.
   */
  function consentUpdateArgs(name: string) {
    return {
      p_id: PRODUCT_ID,
      p_billing_mode: "paid" as const,
      p_translations: [{ locale: "en", name, short_description: "" }],
      p_topic: "minecraft_java" as const,
      p_for_gamers: true,
      p_for_parents: false,
      p_min_age: 7,
      p_max_age: 12,
      p_spoken_language_code: "en" as const,
      p_delivery_mode: "online" as const,
      p_timezone: "Europe/Helsinki",
      p_registration_opens_at: REGISTRATION_OPENS_AT,
      p_start_date: "2099-01-01",
      p_schedule_slots: SCHEDULE_SLOTS,
      p_seat_count: 10,
    };
  }

  async function requiredConsents() {
    const { data } = await admin
      .from("product_required_consents")
      .select("document_slug")
      .eq("product_id", PRODUCT_ID)
      .order("document_slug");
    return (data ?? []).map((r) => r.document_slug);
  }

  it("replaces the requirement set rather than merging into it", async () => {
    await freshProduct();
    const seeded = await admin
      .from("product_required_consents")
      .insert([
        { product_id: PRODUCT_ID, document_slug: CONSENT_TERMS },
        { product_id: PRODUCT_ID, document_slug: CONSENT_PRIVACY },
      ]);
    expect(seeded.error).toBeNull();

    const { error } = await adminAuth.rpc("update_product", {
      ...consentUpdateArgs("Consents replaced"),
      p_required_consent_slugs: [CONSENT_PRIVACY],
    });
    expect(error).toBeNull();

    // The terms are gone, not merged with. A writer that only ever inserted
    // would leave both here and look correct on the case above it.
    expect(await requiredConsents()).toEqual([CONSENT_PRIVACY]);
  });

  it("clears the requirement set when handed an empty array", async () => {
    await freshProduct();
    const seeded = await admin
      .from("product_required_consents")
      .insert({ product_id: PRODUCT_ID, document_slug: CONSENT_TERMS });
    expect(seeded.error).toBeNull();

    const { error } = await adminAuth.rpc("update_product", {
      ...consentUpdateArgs("Consents cleared"),
      p_required_consent_slugs: [],
    });
    expect(error).toBeNull();
    expect(await requiredConsents()).toEqual([]);
  });

  it("ALSO clears the requirement set when p_required_consent_slugs is omitted — a documented live footgun", async () => {
    // This is the tag's footgun on a legally-loaded field, and it is recorded as
    // one deliberately. The parameter is DEFAULTED, this RPC assigns every
    // editable property on every call, and NULL means "requires nothing" — so a
    // save that simply forgets the field silently drops a product's enrolment
    // conditions, and the next family enrols agreeing to nothing at all.
    //
    // It is not fixable at this layer: an omission and an explicit clear are the
    // same call, and the clear has to stay expressible. What stops it happening
    // is the wire schema demanding the field on every update, which is upstream
    // of here — and this case is the reason that demand is load-bearing rather
    // than tidy. Past acceptances are untouched either way: dropping a
    // requirement says nothing about what earlier enrolments agreed to.
    await freshProduct();
    const seeded = await admin
      .from("product_required_consents")
      .insert({ product_id: PRODUCT_ID, document_slug: CONSENT_TERMS });
    expect(seeded.error).toBeNull();

    const { error } = await adminAuth.rpc(
      "update_product",
      // p_required_consent_slugs deliberately absent.
      consentUpdateArgs("Consents forgotten"),
    );
    expect(error).toBeNull();
    expect(await requiredConsents()).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Holiday calendars — the same delegated set, one join table over
  // -------------------------------------------------------------------------

  /** Minted by the RPC; found by this name, which only this file uses. */
  const CALENDAR_NAME = "Update-product fixture calendar";

  async function followedCalendars() {
    const { data } = await admin
      .from("product_holiday_calendars")
      .select("calendar_id")
      .eq("product_id", PRODUCT_ID);
    return (data ?? []).map((r) => r.calendar_id);
  }

  async function fixtureCalendar(): Promise<string> {
    const existing = await admin
      .from("holiday_calendars")
      .select("id")
      .eq("name", CALENDAR_NAME)
      .maybeSingle();
    if (existing.data !== null) return existing.data.id;
    const { data, error } = await adminAuth.rpc("create_holiday_calendar", {
      p_name: CALENDAR_NAME,
      p_breaks: [],
    });
    expect(error).toBeNull();
    if (data === null) throw new Error("no calendar id");
    return data;
  }

  it("sets the holiday calendars a club follows, and clears them when p_holiday_calendar_ids is omitted", async () => {
    // Delegated to set_product_holiday_calendars like the consents above, so
    // the same NULL-clears shape holds — and the same footgun: a save that
    // forgets the field detaches every calendar.
    await freshProduct();
    const calendar = await fixtureCalendar();

    const set = await adminAuth.rpc("update_product", {
      ...consentUpdateArgs("Calendars set"),
      p_holiday_calendar_ids: [calendar],
    });
    expect(set.error).toBeNull();
    expect(await followedCalendars()).toEqual([calendar]);

    const forgotten = await adminAuth.rpc(
      "update_product",
      consentUpdateArgs("Calendars forgotten"),
    );
    expect(forgotten.error).toBeNull();
    expect(await followedCalendars()).toEqual([]);

    // The product goes before the calendar can: the link is ON DELETE RESTRICT.
    await deleteTestProducts(admin, [PRODUCT_ID]);
    await admin.from("holiday_calendars").delete().eq("id", calendar);
  });

  // -------------------------------------------------------------------------
  // Turning the waitlist off deletes the queue behind it
  // -------------------------------------------------------------------------
  //
  // The flag goes off two ways in the admin form, and the RPC sees only one of
  // them: `waitlist = uncapped ? false : checkbox`, so an uncapping save and an
  // unticking save both arrive as p_waitlist_enabled = false. Both are exercised
  // here because they are two different admin actions with one wire shape — a
  // future form change that stops deriving would break the first without
  // touching the second.
  //
  // The seeded family has exactly two gamers (GAMER, GAMER_2), both children of
  // CUSTOMER, and uq_participations_active_or_waitlisted allows one live row per
  // gamer per product — which is why each case seeds at most two rows.
  describe("the voice room", () => {
    function voiceUpdateArgs(instructions: string | null) {
      return {
        p_id: PRODUCT_ID,
        p_billing_mode: "paid" as const,
        p_translations: [
          {
            locale: "en",
            name: "Webinar",
            short_description: "",
            voice_join_instructions: instructions,
          },
        ],
        p_topic: "minecraft_java" as const,
        p_for_gamers: true,
        p_for_parents: false,
        p_min_age: 7,
        p_max_age: 12,
        p_spoken_language_code: "en" as const,
        p_delivery_mode: "online" as const,
        p_timezone: "Europe/Helsinki",
        p_registration_opens_at: REGISTRATION_OPENS_AT,
        p_start_date: "2099-01-01",
        p_schedule_slots: SCHEDULE_SLOTS,
        p_seat_count: 10,
      };
    }

    async function voiceRow() {
      const { data: product } = await admin
        .from("products")
        .select("voice_room_mode, external_voice_url")
        .eq("id", PRODUCT_ID)
        .single();
      const { data: translations } = await admin
        .from("product_translations")
        .select("locale, voice_join_instructions")
        .eq("product_id", PRODUCT_ID)
        .order("locale");
      return { product, translations };
    }

    it("moves a product to no room with instructions, and back to a Sogverse room by omission", async () => {
      await freshProduct();

      const toNone = await adminAuth.rpc("update_product", {
        ...voiceUpdateArgs("Join by phone: 0800 123 456."),
        p_voice_room_mode: "none",
      });
      expect(toNone.error).toBeNull();
      expect(await voiceRow()).toEqual({
        product: { voice_room_mode: "none", external_voice_url: null },
        translations: [
          { locale: "en", voice_join_instructions: "Join by phone: 0800 123 456." },
        ],
      });

      // Omitting both voice arguments is how the RPC hears "a Sogverse room
      // with no link"; the instructions have to go in the same save.
      const back = await adminAuth.rpc("update_product", voiceUpdateArgs(null));
      expect(back.error).toBeNull();
      expect(await voiceRow()).toEqual({
        product: { voice_room_mode: "sogverse", external_voice_url: null },
        translations: [{ locale: "en", voice_join_instructions: null }],
      });
    });

    it("refuses to leave the no-room mode while a translation still carries instructions", async () => {
      await freshProduct();
      const toNone = await adminAuth.rpc("update_product", {
        ...voiceUpdateArgs("Join by phone."),
        p_voice_room_mode: "none",
      });
      expect(toNone.error).toBeNull();

      const { error } = await adminAuth.rpc("update_product", {
        ...voiceUpdateArgs("Join by phone."),
        p_voice_room_mode: "external",
        p_external_voice_url: "https://meet.example.com/x",
      });
      expect(error?.code).toBe("23514");
      expect(error?.message).toMatch(/belong only to a product with no voice room/);
      // The whole save rolled back.
      expect((await voiceRow()).product).toEqual({
        voice_room_mode: "none",
        external_voice_url: null,
      });
    });

    it("refuses the no-room mode once the last instructions are cleared", async () => {
      await freshProduct();
      const { error } = await adminAuth.rpc("update_product", {
        ...voiceUpdateArgs(null),
        p_voice_room_mode: "none",
      });
      expect(error?.code).toBe("23514");
      expect(error?.message).toMatch(/needs join instructions/);
    });

    it("moves an online product to hybrid at a site, and refuses it the no-room mode there", async () => {
      await freshProduct();
      const { error } = await adminAuth.rpc("update_product", {
        ...voiceUpdateArgs(null),
        p_delivery_mode: "hybrid" as const,
        p_location_id: TEST_IDS.LOCATION_SITE,
      });
      expect(error).toBeNull();
      const { data: row } = await admin
        .from("products")
        .select("delivery_mode, location_id, voice_room_mode")
        .eq("id", PRODUCT_ID)
        .single();
      expect(row).toEqual({
        delivery_mode: "hybrid" as const,
        location_id: TEST_IDS.LOCATION_SITE,
        voice_room_mode: "sogverse",
      });

      const refused = await adminAuth.rpc("update_product", {
        ...voiceUpdateArgs("Join by phone."),
        p_delivery_mode: "hybrid" as const,
        p_location_id: TEST_IDS.LOCATION_SITE,
        p_voice_room_mode: "none",
      });
      expect(refused.error?.code).toBe("23514");
      expect(refused.error?.message).toMatch(/sogverse_room_unless_online/);
    });
  });

  describe("waitlist deletion when the flag goes off", () => {
    /**
     * Fresh product + no participations, before every case — plus the decoy
     * product carrying one waitlisted row, which every queue-clearing case
     * asserts survived (see DECOY_PRODUCT_ID).
     */
    async function freshWaitlistProduct(): Promise<void> {
      await deleteTestProducts(admin, [WAITLIST_PRODUCT_ID, DECOY_PRODUCT_ID]);
      await createTestProduct(admin, {
        id: WAITLIST_PRODUCT_ID,
        productType: "consumer_club",
        billingMode: "paid",
        seatCount: 10,
        waitlistEnabled: true,
      });
      await createTestProduct(admin, {
        id: DECOY_PRODUCT_ID,
        productType: "consumer_club",
        billingMode: "paid",
        seatCount: 10,
        waitlistEnabled: true,
      });
      const { error } = await admin.from("participations").insert({
        product_id: DECOY_PRODUCT_ID,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        status: "waitlisted",
        waitlisted_at: WAITLISTED_AT,
      });
      expect(error).toBeNull();
    }

    /** The other product's queue must survive every save of this one. */
    async function expectDecoyQueueUntouched(): Promise<void> {
      const { data } = await admin
        .from("participations")
        .select("participant_id, status")
        .eq("product_id", DECOY_PRODUCT_ID);
      expect(data).toEqual([
        { participant_id: TEST_IDS.GAMER, status: "waitlisted" },
      ]);
    }

    /**
     * Seeds participations directly. Waitlisted rows carry `waitlisted_at`
     * because chk_participations_waitlisted_has_timestamp requires it; the
     * queue's order is derived from that column, never stored.
     */
    async function seedParticipations(
      rows: { gamerId: string; status: "active" | "waitlisted" }[],
    ): Promise<Record<string, string>> {
      const { data, error } = await admin
        .from("participations")
        .insert(
          rows.map((row) => ({
            product_id: WAITLIST_PRODUCT_ID,
            participant_id: row.gamerId,
            customer_id: TEST_IDS.CUSTOMER,
            status: row.status,
            waitlisted_at:
              row.status === "waitlisted" ? WAITLISTED_AT : null,
          })),
        )
        .select("id, participant_id");
      expect(error).toBeNull();
      return Object.fromEntries(data!.map((r) => [r.participant_id, r.id]));
    }

    /**
     * Saves the product through the RPC exactly as the admin form's update
     * route does: an omitted p_seat_count is the uncapped case (the route maps
     * a null seat count to `undefined` so the RPC's DEFAULT NULL clears the
     * column).
     */
    async function saveProduct(fields: {
      seatCount?: number;
      waitlistEnabled: boolean;
    }): Promise<void> {
      const { error } = await adminAuth.rpc("update_product", {
        p_id: WAITLIST_PRODUCT_ID,
        p_billing_mode: "paid",
        p_translations: [{ locale: "en", name: "Queue", short_description: "" }],
        p_topic: "minecraft_java",
        p_for_gamers: true,
        p_for_parents: false,
        p_min_age: 7,
        p_max_age: 12,
        p_spoken_language_code: "en",
        p_delivery_mode: "online" as const,
        p_timezone: "Europe/Helsinki",
        p_registration_opens_at: REGISTRATION_OPENS_AT,
        p_start_date: "2099-01-01",
        p_schedule_slots: SCHEDULE_SLOTS,
        p_seat_count: fields.seatCount,
        p_waitlist_enabled: fields.waitlistEnabled,
      });
      expect(error).toBeNull();
    }

    /** The product's surviving participations, as participant_id → status. */
    async function survivors(): Promise<Record<string, string>> {
      const { data } = await admin
        .from("participations")
        .select("participant_id, status")
        .eq("product_id", WAITLIST_PRODUCT_ID);
      return Object.fromEntries(data!.map((r) => [r.participant_id, r.status]));
    }

    it("uncapping a capped product deletes its waitlisted rows and leaves the active ones", async () => {
      await freshWaitlistProduct();
      await seedParticipations([
        { gamerId: TEST_IDS.GAMER, status: "waitlisted" },
        { gamerId: TEST_IDS.GAMER_2, status: "active" },
      ]);

      // Unlimited seats: the form derives waitlist_enabled false from the same
      // answer, which is what makes uncapping a queue-clearing edit.
      await saveProduct({ waitlistEnabled: false });

      expect(await survivors()).toEqual({ [TEST_IDS.GAMER_2]: "active" });
      await expectDecoyQueueUntouched();

      const { data: row } = await admin
        .from("products")
        .select("seat_count, waitlist_enabled")
        .eq("id", WAITLIST_PRODUCT_ID)
        .single();
      expect(row).toMatchObject({ seat_count: null, waitlist_enabled: false });
    });

    it("unticking the waitlist on a still-capped product does the same", async () => {
      await freshWaitlistProduct();
      await seedParticipations([
        { gamerId: TEST_IDS.GAMER, status: "waitlisted" },
        { gamerId: TEST_IDS.GAMER_2, status: "active" },
      ]);

      await saveProduct({ seatCount: 10, waitlistEnabled: false });

      expect(await survivors()).toEqual({ [TEST_IDS.GAMER_2]: "active" });
      await expectDecoyQueueUntouched();

      const { data: row } = await admin
        .from("products")
        .select("seat_count, waitlist_enabled")
        .eq("id", WAITLIST_PRODUCT_ID)
        .single();
      expect(row).toMatchObject({ seat_count: 10, waitlist_enabled: false });
    });

    it("leaves the queue alone while the waitlist stays on", async () => {
      // The negative half: the delete is keyed to the saved flag, so an
      // ordinary edit of a waitlist-enabled product must not touch the queue.
      await freshWaitlistProduct();
      await seedParticipations([
        { gamerId: TEST_IDS.GAMER, status: "waitlisted" },
        { gamerId: TEST_IDS.GAMER_2, status: "active" },
      ]);

      await saveProduct({ seatCount: 10, waitlistEnabled: true });

      expect(await survivors()).toEqual({
        [TEST_IDS.GAMER]: "waitlisted",
        [TEST_IDS.GAMER_2]: "active",
      });
    });

    it("spares a waitlisted row carrying a live subscription, and deletes its unsubscribed neighbour", async () => {
      // A waitlisted row with a live subscription is a webhook-race ghost (a
      // demote landing between Checkout completing and the webhook's insert, or
      // the manual sub-adoption process). Deleting it would CASCADE
      // family_subscriptions away and orphan billing Stripe still runs — the
      // hazard demote_to_waitlist and admin_remove_participation refuse for.
      await freshWaitlistProduct();
      const ids = await seedParticipations([
        { gamerId: TEST_IDS.GAMER, status: "waitlisted" },
        { gamerId: TEST_IDS.GAMER_2, status: "waitlisted" },
      ]);
      await admin.from("family_subscriptions").insert({
        participation_id: ids[TEST_IDS.GAMER],
        customer_id: TEST_IDS.CUSTOMER,
        stripe_subscription_id: "sub_waitlist_off_live",
        stripe_customer_id: "cus_waitlist_off",
        currency: "eur",
        status: "active",
      });

      await saveProduct({ waitlistEnabled: false });

      expect(await survivors()).toEqual({ [TEST_IDS.GAMER]: "waitlisted" });
      await expectDecoyQueueUntouched();

      // The subscription row is what the carve-out exists to protect, so assert
      // it directly rather than inferring it from the participation surviving.
      const { data: subs } = await admin
        .from("family_subscriptions")
        .select("participation_id")
        .eq("stripe_subscription_id", "sub_waitlist_off_live");
      expect(subs).toEqual([{ participation_id: ids[TEST_IDS.GAMER] }]);
    });

    it("deletes a waitlisted row whose subscription is cancelled", async () => {
      // The liveness predicate, applied to the carve-out: `cancelled` is
      // terminal (a dunning-dead subscription is stored that way and never
      // fires subscription.deleted), so such a row is not protected — otherwise
      // a dead subscription would strand a queue entry forever, the same
      // failure the two admin refusals avoid.
      await freshWaitlistProduct();
      const ids = await seedParticipations([
        { gamerId: TEST_IDS.GAMER, status: "waitlisted" },
      ]);
      await admin.from("family_subscriptions").insert({
        participation_id: ids[TEST_IDS.GAMER],
        customer_id: TEST_IDS.CUSTOMER,
        stripe_subscription_id: "sub_waitlist_off_dead",
        stripe_customer_id: "cus_waitlist_off",
        currency: "eur",
        status: "cancelled",
      });

      await saveProduct({ waitlistEnabled: false });

      expect(await survivors()).toEqual({});
      await expectDecoyQueueUntouched();

      // The dead subscription row went with it, via the ON DELETE CASCADE that
      // makes the live case dangerous in the first place.
      const { data: subs } = await admin
        .from("family_subscriptions")
        .select("participation_id")
        .eq("stripe_subscription_id", "sub_waitlist_off_dead");
      expect(subs).toEqual([]);
    });
  });
});
