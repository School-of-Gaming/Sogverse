import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { Constants, type Database } from "@/types";
import type { TablesInsert } from "@/types/database.types";
import {
  adminSubstitutionRequests,
  anonymousSubstitutionRequestDocument,
  substitutionRequestDocument,
  liveSubstitutionRequests,
  openSubstitutionRequests,
  sessionStaffPeriod,
} from "@/services/session-substitution/session-substitution.contracts";
import { substitutionNotificationSnapshot } from "@/lib/substitution-notifications/snapshot.contracts";
import { myAssignedProductRows } from "@/services/assignments/assignments.contracts";
import { geduGroupFeed } from "@/services/gedu-sessions/gedu-sessions.contracts";
import {
  callServiceRoleRpcRaw,
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  dbNow,
  utcDayOffset,
  utcDatesThrough,
  dbInterval,
  dbTime,
  uniqueSuffix,
} from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import { deleteTestProducts, eraseParticipations } from "./product-helpers";
import { seedAssignment, seedAssignments } from "./assignment-helpers";
import { productRequiredQualifications } from "@/lib/products/session-requirements";

/**
 * Session substitutions: who is absent, who stood in, who may reach what, and
 * the mechanical check that keeps the access surface complete.
 *
 * Four things about this file are decisions rather than convenience, and each
 * would otherwise read as a gap:
 *
 * 1. **The derivation and the may-substitute guard are exercised through the ADMIN
 *    client, on purpose.** Both predicates take the gedu as an ARGUMENT rather
 *    than reading `auth.uid()`, because every writer has to ask them about
 *    somebody else, and both are granted to `service_role` alone. So the cases
 *    below name the gedu they are asking about, which is also what makes them
 *    readable: "is A expected on this date" is the claim, not "am I".
 *
 * 2. **The ACCESS predicates are exercised as the gedu, because they answer only
 *    about the caller.** `gedu_substitutes_group` is the one substitution predicate granted
 *    to `authenticated` (the `gedus_read_assigned_groups` policy calls it, and a
 *    policy is evaluated as the querying role), so it is asked through each
 *    gedu's own client. Its sibling `gedu_substitutes_session` is internal and is
 *    observed through the two surfaces that are date-scoped: the voice
 *    predicates and the report-mail claim.
 *
 * 3. **The window fixtures are written straight to the table, not through the
 *    RPCs.** A substitution twenty days in the past is exactly the state the window has
 *    to close on, and no RPC will create one (the gedu path refuses a past date
 *    and the admin path still requires a schedule weekday). Writing the row is
 *    how the boundary gets tested rather than argued about.
 *
 * 4. **Nothing asserts on "today" at a boundary that could move mid-test.** The
 *    two voice predicates hardcode "today in the product's timezone", so a case
 *    that seeded a substitution on today and read the predicate a second later would
 *    flip if the run crossed UTC midnight. The admitting case therefore seeds
 *    substitutions on today AND tomorrow — whichever the database calls today, one
 *    matches — and the refusing case seeds one a week out, which no reading of
 *    "today" can reach. Every other date in this file is at least three days
 *    from a boundary.
 *
 * Layout:
 *   - PRODUCT (remote club, UTC, a slot on every weekday so any date is
 *     writable) carries GROUP_A — assigned to the seeded GEDU, with GAMER on its
 *     roster — and GROUP_B, its sister group with no educator. Two groups
 *     because the whole point of the model is that a gedu may substitute on a group of a
 *     product they already teach, and one group cannot be both.
 *   - SITE_PRODUCT (in-person, at its own SITE) carries GROUP_SITE, so the
 *     location-shaped substitution arm of `set_site_notes` has a building to be about.
 *   - OFF_PRODUCT carries GROUP_OFF, which nobody here teaches or substitutes on.
 *   - LATE_PRODUCT (GROUP_LATE) and ORPHAN_PRODUCT (GROUP_ORPHAN) are the pair
 *     the window's NEAR edge is measured against: an evening slot in a zone
 *     where it is currently midday (see MIDDAY_ZONE), identical but for the one
 *     weekday ORPHAN_PRODUCT's schedule skips.
 *   - MUNI_PRODUCT (GROUP_MUNI) is an untagged municipality club: the one
 *     kind of product that requires no gedu qualification at all.
 *   - SUB and THIRD are minted gedus, certified, holding consumer_products
 *     (every product above but MUNI_PRODUCT is a consumer club), speaking
 *     English (every product above is run in it) and covering the
 *     municipality SITE sits in (SITE_PRODUCT is the one in-person product),
 *     torn down with the file.
 */

const PRODUCT = "00000000-0000-0000-0000-000000000810";
const GROUP_A = "00000000-0000-0000-0000-000000000811";
const GROUP_B = "00000000-0000-0000-0000-000000000812";
const SITE_PRODUCT = "00000000-0000-0000-0000-000000000813";
const SITE = "00000000-0000-0000-0000-000000000814";
const GROUP_SITE = "00000000-0000-0000-0000-000000000815";
const OFF_PRODUCT = "00000000-0000-0000-0000-000000000816";
const GROUP_OFF = "00000000-0000-0000-0000-000000000817";
/** The evening club the 48-hour start is measured against — see MIDDAY_ZONE. */
const LATE_PRODUCT = "00000000-0000-0000-0000-000000000818";
const GROUP_LATE = "00000000-0000-0000-0000-000000000819";
/** Its twin, minus the one weekday, so the same date is an orphan on it. */
const ORPHAN_PRODUCT = "00000000-0000-0000-0000-00000000081a";
const GROUP_ORPHAN = "00000000-0000-0000-0000-00000000081b";
/** The untagged municipality club, which requires no qualification. */
const MUNI_PRODUCT = "00000000-0000-0000-0000-00000000082c";
const GROUP_MUNI = "00000000-0000-0000-0000-00000000082d";

const ALL_PRODUCTS = [
  PRODUCT,
  SITE_PRODUCT,
  OFF_PRODUCT,
  LATE_PRODUCT,
  ORPHAN_PRODUCT,
  MUNI_PRODUCT,
];
const ALL_GROUPS = [
  GROUP_A,
  GROUP_B,
  GROUP_SITE,
  GROUP_OFF,
  GROUP_LATE,
  GROUP_ORPHAN,
  GROUP_MUNI,
];

/** The canonical forbidden SQLSTATE every guard primitive raises. */
const FORBIDDEN = "42501";
/** What the write validators raise: 23514. */
const CHECK_VIOLATION = "23514";

/**
 * The database's clock, read when the file loads (a describe below builds its
 * date then): the calendar dates count from the database's today, in UTC, the
 * products' zone.
 *
 * Refreshed before each test, because the tests judge today themselves — the
 * voice room on today's date, the 48-hour window before a session two days
 * out — and each must count from the day it runs on.
 */
let DB_NOW = await dbNow();
beforeEach(async () => {
  DB_NOW = await dbNow();
});

/**
 * **A zone in which it is currently about midday, picked from the clock rather
 * than fixed.**
 *
 * The 48-hour start is counted back from the session's own START, and the thing
 * it must not be counted back from is product-local midnight of the session
 * date — the two differ by the slot's time of day, so a case telling them apart
 * has to put "now" between the two answers. There is no clock injection in SQL,
 * so the only free variable is where the product's day begins: in a zone where
 * it is midday, a session at 20:00 two local days out opens in about eight
 * hours while that date's local midnight passed about twelve hours ago, and the
 * two rules disagree by the width of the day whatever hour CI started at.
 *
 * A FIXED zone would put the boundary under the assertion for two hours out of
 * every twenty-four, which is a test that fails on its own schedule.
 *
 * `Etc/GMT` names invert their sign (`Etc/GMT-14` is UTC+14), which is why the
 * two branches read backwards.
 */
const MIDDAY_OFFSET_HOURS = 12 - DB_NOW.getUTCHours();
const MIDDAY_ZONE =
  MIDDAY_OFFSET_HOURS === 0
    ? "UTC"
    : MIDDAY_OFFSET_HOURS > 0
      ? `Etc/GMT-${MIDDAY_OFFSET_HOURS}`
      : `Etc/GMT+${-MIDDAY_OFFSET_HOURS}`;

/** The evening slot those two products carry, product-local. */
const LATE_SLOT = "20:00";

/** A calendar date `offset` days from today **as MIDDAY_ZONE is living it**. */
function middayDate(offset: number): string {
  return utcDayOffset(new Date(DB_NOW.getTime() + MIDDAY_OFFSET_HOURS * 3_600_000), offset);
}

/** `schedule_slots.weekday` (0 = Monday) for a bare date, read UTC-pinned. */
function weekdayOf(date: string): number {
  return (new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

/** The scheduled instants for a date, matching the 10:00–11:00 UTC slot. */
function slotInstants(date: string): { starts_at: string; ends_at: string } {
  return {
    starts_at: `${date}T10:00:00.000Z`,
    ends_at: `${date}T11:00:00.000Z`,
  };
}

// ---------------------------------------------------------------------------
// The wire shapes are the app's own, imported rather than restated: every
// assertion below parses real RPC output through the very schemas the client
// parses it through, which is what makes this suite the thing that keeps
// Postgres and TypeScript honest about each other. Only the two shapes with no
// client reader — the catalog rows the completeness check reads — are local.
// ---------------------------------------------------------------------------

const geduFeedSubstitutionHalves = z.object({
  gedus: z.array(sessionStaffPeriod),
  substitutions: z.array(substitutionRequestDocument),
});


const assignmentSummaries = z.array(
  z.object({
    product_id: z.string(),
    group_id: z.string(),
    group_name: z.string(),
    kind: z.enum(["assignment", "substitution"]),
    substitution_date: z.string().nullable(),
    attention_count: z.number(),
  }),
);

const functionSurface = z.array(
  z.object({ function_name: z.string(), body: z.string() }),
);
const policyExpressions = z.array(
  z.object({
    table_name: z.string(),
    policy_name: z.string(),
    expression: z.string(),
  }),
);

describe("session substitutions", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let geduAuth: SupabaseClient<Database>;
  let subAuth: SupabaseClient<Database>;
  let thirdAuth: SupabaseClient<Database>;

  let subId = "";
  let thirdId = "";

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    geduAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.GEDU.email,
      TEST_CREDENTIALS.GEDU.password,
    );

    // Unique per run: CI's database carries the seed fixtures AND whatever a
    // previous run left behind, so a fixed address is a collision waiting to
    // happen.
    const stamp = uniqueSuffix();
    const accounts = [
      { email: `substitution-sub-${stamp}@test.local`, first: "Saku", last: "Substitute" },
      { email: `substitution-third-${stamp}@test.local`, first: "Kolme", last: "Thirdson" },
    ];
    const ids: string[] = [];
    for (const account of accounts) {
      const { data: created, error } = await admin.auth.admin.createUser({
        email: account.email,
        password: "testpassword123",
        email_confirm: true,
        user_metadata: { first_name: account.first, last_name: account.last, locale: "en" },
      });
      expect(error).toBeNull();
      const id = created.user?.id ?? "";
      expect(id).toBeTruthy();
      ids.push(id);
      // handle_new_user lands every signup as a customer; the gedu role and the
      // extension row are an admin's doing, exactly as in the real flow. Both are
      // CERTIFIED, because certification is one of the four may-substitute refusals
      // and the cases that need it absent take it away deliberately.
      await admin.from("profiles").update({ role: "gedu" }).eq("id", id);
      await admin.from("customer_profiles").delete().eq("user_id", id);
      await admin.from("gedu_profiles").insert({ user_id: id, certified: true });
    }
    [subId, thirdId] = ids;

    subAuth = await createAuthenticatedClient(accounts[0].email, "testpassword123");
    thirdAuth = await createAuthenticatedClient(accounts[1].email, "testpassword123");

    // The SEEDED gedu's certification is deliberately never written here, in
    // either direction. gedu-registration.test.ts de-certifies and re-certifies
    // that exact account, and CI runs the files in parallel workers against one
    // database — so a reset of that row would stomp its window. Nothing below
    // depends on the seeded gedu being certified: they file absences (which
    // needs no certification) and hold assignments (likewise), and every case
    // that needs a certified SUBSTITUTION uses one of the two minted accounts.

    await deleteTestProducts(admin, ALL_PRODUCTS);
    await admin.from("locations").delete().eq("id", SITE);
    await admin.from("locations").insert({
      id: SITE,
      name: "Substitution Hall",
      type: "site",
      parent_id: TEST_IDS.LOCATION_MUNICIPALITY,
      country_code: "FI",
    });

    // Written through the fixture rather than createTestProduct: that helper
    // always writes an ONLINE product and takes no fee arguments, and this file
    // needs one of each and the two per-session fees the pool list reports.
    const products = [
      {
        id: PRODUCT,
        product_type: "consumer_club",
        billing_mode: "free",
        topic: "minecraft_java",
        spoken_language_code: "en",
        delivery_mode: "online",
        location_id: null,
        timezone: "UTC",
        registration_opens_at: "2020-01-01T00:00:00Z",
        is_visible: true,
        created_by: TEST_IDS.ADMIN,
        start_date: utcDayOffset(DB_NOW, -60),
        end_date: utcDayOffset(DB_NOW, 60),
        min_age: 8,
        max_age: 18,
        seat_count: null,
        primary_gedu_fee_cents: 5000,
        assistant_gedu_fee_cents: 3000,
      },
      {
        id: SITE_PRODUCT,
        product_type: "consumer_club",
        billing_mode: "free",
        topic: "minecraft_java",
        spoken_language_code: "en",
        delivery_mode: "in_person",
        location_id: SITE,
        timezone: "UTC",
        registration_opens_at: "2020-01-01T00:00:00Z",
        is_visible: true,
        created_by: TEST_IDS.ADMIN,
        start_date: utcDayOffset(DB_NOW, -60),
        end_date: utcDayOffset(DB_NOW, 60),
        min_age: 8,
        max_age: 18,
        seat_count: null,
      },
      {
        id: OFF_PRODUCT,
        product_type: "consumer_club",
        billing_mode: "free",
        topic: "minecraft_java",
        spoken_language_code: "en",
        delivery_mode: "online",
        location_id: null,
        timezone: "UTC",
        registration_opens_at: "2020-01-01T00:00:00Z",
        is_visible: true,
        created_by: TEST_IDS.ADMIN,
        start_date: utcDayOffset(DB_NOW, -60),
        end_date: utcDayOffset(DB_NOW, 60),
        min_age: 8,
        max_age: 18,
        seat_count: null,
      },
      // The two evening clubs the start bound is measured against. They differ
      // in one thing only — whether their schedule projects the weekday the
      // cases below use — so a difference in the answer is a difference in
      // that and nothing else.
      ...[LATE_PRODUCT, ORPHAN_PRODUCT].map((id) => ({
        id,
        product_type: "consumer_club" as const,
        billing_mode: "free" as const,
        topic: "minecraft_java" as const,
        spoken_language_code: "en" as const,
        delivery_mode: "online" as const,
        location_id: null,
        timezone: MIDDAY_ZONE,
        registration_opens_at: "2020-01-01T00:00:00Z",
        is_visible: true,
        created_by: TEST_IDS.ADMIN,
        start_date: middayDate(-60),
        end_date: middayDate(60),
        min_age: 8,
        max_age: 18,
        seat_count: null,
      })),
      {
        id: MUNI_PRODUCT,
        product_type: "municipality_club",
        billing_mode: "external_contract",
        topic: "minecraft_java",
        spoken_language_code: "en",
        delivery_mode: "online",
        location_id: TEST_IDS.LOCATION_MUNICIPALITY,
        timezone: "UTC",
        registration_opens_at: "2020-01-01T00:00:00Z",
        is_visible: true,
        created_by: TEST_IDS.ADMIN,
        start_date: utcDayOffset(DB_NOW, -60),
        end_date: utcDayOffset(DB_NOW, 60),
        min_age: 8,
        max_age: 18,
        seat_count: null,
      },
    ] satisfies (TablesInsert<"products"> & { id: string })[];

    // A slot on every weekday, so `group_session_date_is_writable` accepts any
    // date in the term and no case has to pick its dates around a calendar.
    //
    // The evening clubs' schedules are the whole of what tells them apart: the
    // one used below runs on every weekday, its twin on every weekday BUT
    // the one that date falls on — so on that twin the same date names a day
    // the schedule does not project, which is the orphan case.
    const everyWeekday = [0, 1, 2, 3, 4, 5, 6];
    const orphanedWeekday = weekdayOf(middayDate(2));
    const slotsOf = (id: string) => {
      if (id === LATE_PRODUCT) return everyWeekday.map((weekday) => [weekday, LATE_SLOT] as const);
      if (id === ORPHAN_PRODUCT) {
        return everyWeekday
          .filter((weekday) => weekday !== orphanedWeekday)
          .map((weekday) => [weekday, LATE_SLOT] as const);
      }
      return everyWeekday.map((weekday) => [weekday, "10:00"] as const);
    };
    // Each product with its slots in one request: the database refuses a
    // product with no slot at commit.
    for (const product of products) {
      await callServiceRoleRpcRaw("_test_create_product", {
        p_product: product,
        p_slots: slotsOf(product.id).map(([weekday, start_time]) => ({
          weekday,
          start_time,
          duration_minutes: 60,
        })),
      });
    }

    await admin
      .from("product_translations")
      .insert([
        { product_id: PRODUCT, locale: "en", name: "Substitution Club", short_description: "x" },
      ]);

    await admin.from("product_groups").insert([
      { id: GROUP_A, product_id: PRODUCT, name: "Cohort A" },
      { id: GROUP_B, product_id: PRODUCT, name: "Cohort B" },
      { id: GROUP_SITE, product_id: SITE_PRODUCT, name: "Hall Cohort" },
      { id: GROUP_OFF, product_id: OFF_PRODUCT, name: "Elsewhere" },
      { id: GROUP_LATE, product_id: LATE_PRODUCT, name: "Evening Cohort" },
      { id: GROUP_ORPHAN, product_id: ORPHAN_PRODUCT, name: "Moved Cohort" },
      { id: GROUP_MUNI, product_id: MUNI_PRODUCT, name: "Municipal Cohort" },
    ]);

    await seedAssignments(admin, [
      { groupId: GROUP_A, geduId: TEST_IDS.GEDU, productId: PRODUCT },
      { groupId: GROUP_SITE, geduId: TEST_IDS.GEDU, productId: SITE_PRODUCT },
    ]);

    // One active seat on GROUP_A, because the assignment summaries only count a
    // past session someone was expected at. Its join is backdated a month: the
    // stamping trigger sets `group_joined_at` to now(), which would put the seat
    // in its group after every past occurrence. An UPDATE that does not name
    // `group_id` leaves the trigger silent.
    await admin.from("participations").insert({
      product_id: PRODUCT,
      group_id: GROUP_A,
      participant_id: TEST_IDS.GAMER,
      customer_id: TEST_IDS.CUSTOMER,
      status: "active",
    });
    await admin
      .from("participations")
      .update({ group_joined_at: `${utcDayOffset(DB_NOW, -30)}T00:00:00.000Z` })
      .eq("product_id", PRODUCT);
  });

  afterAll(async () => {
    await eraseParticipations(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    // Assignments hold ON DELETE RESTRICT onto profiles, and so do a substitution
    // request's two people — but requests cascade with their group, which
    // cascades with its product, so deleting the products is the whole of the
    // substitution cleanup. The assignments still have to go before the accounts do.
    await admin.from("gedu_group_assignments").delete().in("gedu_id", [subId, thirdId]);
    await deleteTestProducts(admin, ALL_PRODUCTS);
    await admin.from("site_details").delete().eq("location_id", SITE);
    await admin.from("site_staff_details").delete().eq("location_id", SITE);
    await admin.from("locations").delete().eq("id", SITE);
    await admin.auth.admin.deleteUser(subId);
    await admin.auth.admin.deleteUser(thirdId);
  });

  /** Nothing recorded: every block starts from an unstaffed, uncovered group. */
  beforeEach(async () => {
    await admin.from("session_substitution_requests").delete().in("group_id", ALL_GROUPS);
    await admin.from("group_sessions").delete().in("group_id", ALL_GROUPS);
    await admin
      .from("gedu_profiles")
      .update({ certified: true })
      .in("user_id", [subId, thirdId]);
    await admin
      .from("gedu_group_assignments")
      .delete()
      .in("gedu_id", [subId, thirdId]);
    // Both minted gedus hold consumer_products and nothing else, and the club
    // is untagged: every product but MUNI_PRODUCT is a consumer club, so this
    // is what lets them take a request there at all. The qualification cases
    // take it away or add to it deliberately.
    await admin.from("gedu_qualifications").delete().in("gedu_id", [subId, thirdId]);
    await admin.from("gedu_qualifications").insert(
      [subId, thirdId].map((gedu_id) => ({
        gedu_id,
        qualification: "consumer_products" as const,
      })),
    );
    await admin.from("products").update({ tag: null }).eq("id", PRODUCT);
    // Every product here is run in English, and a gedu who does not speak a
    // session's language can neither see nor offer on its request. The
    // language cases change this deliberately.
    await admin
      .from("profiles")
      .update({ spoken_languages: ["en"] })
      .in("id", [subId, thirdId]);
    // SITE_PRODUCT is in person, and a gedu whose coverage areas do not reach
    // its site can neither see nor offer on its requests. One tick on the
    // municipality SITE sits in reaches it, as a tick claims its subtree. The
    // coverage cases change this deliberately.
    await admin.from("gedu_locations").delete().in("gedu_id", [subId, thirdId]);
    await admin.from("gedu_locations").insert(
      [subId, thirdId].map((gedu_id) => ({
        gedu_id,
        location_id: TEST_IDS.LOCATION_MUNICIPALITY,
      })),
    );
  });

  /**
   * Puts the seeded GEDU back on GROUP_A as one current primary period from
   * long before any date here. A case that ends or splits that period through
   * the writer leaves history rows behind, which no later case expects.
   */
  async function restoreFixtureAssignment() {
    const { error } = await admin
      .from("gedu_group_assignments")
      .delete()
      .eq("group_id", GROUP_A)
      .eq("gedu_id", TEST_IDS.GEDU);
    expect(error).toBeNull();
    await seedAssignment(admin, {
      groupId: GROUP_A,
      geduId: TEST_IDS.GEDU,
      productId: PRODUCT,
    });
  }

  /** Writes a request row straight to the table, bypassing every RPC guard. */
  async function seedRequest(input: {
    groupId?: string;
    date: string;
    absent?: string;
    substituteId?: string | null;
    status?: Database["public"]["Enums"]["substitution_request_status"];
    role?: Database["public"]["Enums"]["gedu_assignment_role"];
    reason?: Database["public"]["Enums"]["substitution_reason"];
  }): Promise<string> {
    const substituted = input.substituteId ?? null;
    const { data, error } = await admin
      .from("session_substitution_requests")
      .insert({
        group_id: input.groupId ?? GROUP_A,
        session_date: input.date,
        requested_by: input.absent ?? TEST_IDS.GEDU,
        role: input.role ?? "primary",
        reason: input.reason ?? "other",
        status: input.status ?? (substituted ? "substituted" : "open"),
        substitute_id: substituted,
        approved_by: substituted ? TEST_IDS.ADMIN : null,
        approved_at: substituted ? "2020-01-01T00:00:00Z" : null,
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    return data?.id ?? "";
  }

  /** Every answer on a request, as (gedu, response), in gedu order. */
  async function answersOn(requestId: string) {
    const { data, error } = await admin
      .from("session_substitution_offers")
      .select("gedu_id, response")
      .eq("request_id", requestId)
      .order("gedu_id");
    expect(error).toBeNull();
    return data ?? [];
  }

  /** One gedu's answer row on a request, or null. */
  async function answerRow(requestId: string, geduId: string) {
    const { data, error } = await admin
      .from("session_substitution_offers")
      .select("id, response, responded_at")
      .eq("request_id", requestId)
      .eq("gedu_id", geduId)
      .maybeSingle();
    expect(error).toBeNull();
    return data;
  }

  async function isExpected(gedu: string, date: string, group = GROUP_A) {
    const { data, error } = await admin.rpc("gedu_is_expected_at_session", {
      p_gedu_id: gedu,
      p_group_id: group,
      p_session_date: date,
    });
    expect(error).toBeNull();
    return data;
  }

  async function maySubstitute(
    gedu: string,
    date: string,
    absent: string,
    group = GROUP_A,
  ) {
    const { data, error } = await admin.rpc("gedu_may_substitute_session", {
      p_gedu_id: gedu,
      p_group_id: group,
      p_session_date: date,
      p_absent_gedu_id: absent,
    });
    expect(error).toBeNull();
    return data;
  }

  async function substitutesGroup(
    client: SupabaseClient<Database>,
    group = GROUP_A,
  ) {
    const { data, error } = await client.rpc("gedu_substitutes_group", {
      p_group_id: group,
    });
    expect(error).toBeNull();
    return data;
  }

  async function statusOf(requestId: string) {
    const { data, error } = await admin
      .from("session_substitution_requests")
      .select("status, substitute_id, approved_by, approved_at")
      .eq("id", requestId)
      .single();
    expect(error).toBeNull();
    return data;
  }

  // -------------------------------------------------------------------------
  // 1. The access surface stays complete
  // -------------------------------------------------------------------------

  describe("the assignment-gate completeness check", () => {
    /**
     * Members whose reference to `gedu_group_assignments` is NOT a gate, each
     * with the reason it is not. The enumeration is a QUERY, not a snapshot: a
     * seventh gate added next year is found by the catalogs, not by memory.
     *
     * A member carrying a substitution branch — a reference to `session_substitution_requests`,
     * `gedu_substitutes_group` or `gedu_substitutes_session` — must NOT appear here, and
     * the second assertion below is what polices that: an annotation left behind
     * on a member that has since been widened reads as coverage while covering
     * nothing, which is how every allowlist design fails.
     *
     * `validate_gedu_assignment_product` is a member of the same set and is
     * deliberately absent: it is a TRIGGER function, and the catalog helper
     * excludes those by design (PostgREST cannot invoke one, so it is not a
     * callable surface). The schema's own end-state block, which reads pg_proc
     * directly, does name it.
     *
     * **Two blind spots this check cannot see, and neither is theoretical.** A
     * function whose body is `BEGIN ATOMIC` has a NULL `prosrc` — the catalogs
     * hold its parse tree instead of its text — so it would arrive with an empty
     * expression and be read as referencing nothing; today there are none, and
     * the schema-wide parse of this file's `functionSurface` (a non-nullable
     * `body`) is what would fail the moment one appeared. And a VIEW that joins
     * `gedu_group_assignments` is not a function or a policy, so it is not a
     * member at all; views are held to the `security_invoker` rule and the
     * spine's own registry instead, which is a different mechanism rather than
     * this one applied more widely.
     */
    const ASSIGNMENT_ONLY: Record<string, string> = {
      "function:chat_channel_roster_ids":
        "LISTS who a channel can name rather than gating on it. Its own comment carries the decision: a substituting gedu becomes mentionable once they send.",
      "function:get_admin_dashboard":
        "COUNTS the groups that have nobody assigned, for the attention queue. Admin-gated, and a substitution branch here would be WRONG rather than missing: a sub does not staff a group, so a group whose only body on the day is a substitute still has no gedu and still belongs on that queue.",
      "function:get_my_family_product_feed":
        "LISTS the group's gedus by first name for a FAMILY. The report attribution chip already names whoever wrote a report, so a family learns nothing new from a substitution — and this is the app's one STRICT client schema, so a widened document would fail the old app's parse rather than be stripped by it.",
      "function:get_trainee_group_feed":
        "LISTS the group's gedus by first name and role for a TRAINEE, the same list their colleagues' workspace shows. Its gate is the trainee seat, not an assignment.",
      "function:get_trainee_assigned_product":
        "LISTS the trainee's own group's gedus by first name and role. Its gate is the trainee seat, not an assignment.",
      "function:get_product_groups_with_details":
        "LISTS a group's gedus for the admin groups panel, which is the PERMANENT assignment editor. Admin-gated, and the list is exactly what that panel edits.",
      "policy:gedu_group_assignments.customers_read_assignments_via_gamers":
        "reads assignment ROWS for a parent whose child is on the product. A read of the rows, not a gate on them.",
      "function:group_assignments_at":
        "the containment rule for assignment periods — who held the group at an instant — and not a gate: it answers about the ASSIGNMENT half only, and every gate composing it adds the substitution half beside it.",
      "function:gedu_holds_unexpired_ended_assignment":
        "the ENDED-ASSIGNMENT arm of a temporary seat, for one date — not a gate on its own: every body composing it carries the substitution half beside it.",
      "function:gedu_unexpired_ended_assignment_dates":
        "the group-wide form of the ended-assignment arm — not a gate on its own: every body composing it carries the substitution half beside it.",
    };

    /**
     * What counts as having been through the substitution question. The fourth
     * predicate — the one asking only whether a substitution has expired — is
     * deliberately NOT here: it is what the dashboard reads ask so a sub can
     * SEE a substitution they cannot yet open, and a gate satisfied by it would be a
     * gate that had dropped the 48-hour start without anything noticing.
     */
    const SUBSTITUTION_BRANCH = [
      "session_substitution_requests",
      "gedu_substitutes_group",
      "gedu_substitutes_session",
      // The substitution half of gedu_substitutes_group, named on its own: an
      // EXISTS over gedu_substitutes_session, so the 48-hour start is in it.
      "gedu_holds_live_substitution_on_group",
    ];

    /**
     * Every function body and every policy expression in `public` — the pool the
     * member set is drawn from, and also what the leaf check below searches for
     * references to an annotated member.
     */
    async function surface() {
      const functions = await admin.rpc("_list_function_authorization_surface");
      expect(functions.error).toBeNull();
      const policies = await admin.rpc("_list_policy_expressions");
      expect(policies.error).toBeNull();

      return [
        ...functionSurface
          .parse(functions.data)
          .map((fn) => ({
            key: `function:${fn.function_name}`,
            expression: fn.body,
          })),
        ...policyExpressions
          .parse(policies.data)
          .map((policy) => ({
            key: `policy:${policy.table_name}.${policy.policy_name}`,
            expression: policy.expression,
          })),
      ];
    }

    async function members() {
      return (await surface()).filter((row) =>
        row.expression.includes("gedu_group_assignments"),
      );
    }

    it("every gate on gedu_group_assignments carries a substitution branch or is annotated", async () => {
      const unbranched = [
        ...new Set(
          (await members())
            .filter(
              (row) => !SUBSTITUTION_BRANCH.some((name) => row.expression.includes(name)),
            )
            .map((row) => row.key),
        ),
      ].sort();

      expect(
        unbranched,
        "a function body or policy expression that references gedu_group_assignments " +
          "must either reference the substitution branch (session_substitution_requests, " +
          "gedu_substitutes_group or gedu_substitutes_session) or be annotated in " +
          "ASSIGNMENT_ONLY above with the reason its reference is not a gate",
      ).toEqual(Object.keys(ASSIGNMENT_ONLY).sort());
    });

    it("no annotation survives the member being widened or removed", async () => {
      // The other direction, and the load-bearing one: allowlist growth is this
      // design's failure mode, and an entry for a member that now carries the
      // branch (or has gone) is an allowlist entry vetting nothing.
      const rows = await members();
      const byKey = new Map(rows.map((row) => [row.key, row.expression]));

      const stale = Object.keys(ASSIGNMENT_ONLY)
        .filter((key) => {
          const expression = byKey.get(key);
          if (expression === undefined) return true;
          return SUBSTITUTION_BRANCH.some((name) => expression.includes(name));
        })
        .sort();

      expect(
        stale,
        "an annotation is stale: its member either no longer references " +
          "gedu_group_assignments at all, or has since gained a substitution branch — " +
          "delete the entry in the same change",
      ).toEqual([]);
    });

    /**
     * The annotated members that are NOT leaves, with every body that composes
     * them — see the test below for why an unlisted composer is a hole.
     */
    const ANNOTATED_COMPOSERS: Record<string, string[]> = {
      "function:chat_channel_roster_ids": [
        "function:chat_body_mentions_are_roster",
        "function:get_chat_channel_roster",
        "function:set_chat_lock",
      ],
      // Each carries the substitution half itself: the seat predicate ORs in a
      // live substitution, and the two writers fall back to the substitution
      // the gedu holds for the role. The ended-assignment arm is annotated in
      // its own right, and its composers are listed below.
      "function:group_assignments_at": [
        "function:file_session_substitution_request",
        "function:gedu_holds_seat_at_session",
        "function:gedu_holds_unexpired_ended_assignment",
        "function:get_admin_session_feedback",
        "function:set_session_substitution",
      ],
      // Each carries the substitution half itself: the group-wide predicate
      // ORs the ended arm with a live substitution, the report claim with
      // gedu_substitutes_session, the session-write gate with a live
      // substitution on the group, the two seat reads draw a substitution arm
      // beside the ended one, and the workspace feed reads the reader's
      // substitutions beside their ended dates.
      "function:gedu_holds_unexpired_ended_assignment": [
        "function:claim_group_session_report_email",
        "function:gedu_assignment_summaries",
        "function:gedu_unexpired_ended_assignment_dates",
        "function:gedu_writes_group_session",
      ],
      "function:gedu_unexpired_ended_assignment_dates": [
        "function:gedu_assigned_products",
        "function:gedu_assignment_summaries",
        "function:gedu_substitutes_group",
        "function:get_gedu_group_feed",
      ],
    };

    it("no annotated member is composed by a body this check never sees", async () => {
      // The hole an annotation can hide in. A member is a body that NAMES
      // gedu_group_assignments, so a helper that names it and is annotated
      // "not a gate" takes its callers out of the set with it: they reference
      // the helper, not the table, so they are never members and never have to
      // carry a substitution branch — and one of them may be exactly the gate the
      // annotation said this one was not.
      //
      // The rule is therefore: an annotated member is a LEAF, or its composers
      // are written down here, because the annotation has to be true of them
      // too. A new composer fails this and is decided by a person.
      const rows = await surface();

      for (const key of Object.keys(ASSIGNMENT_ONLY)) {
        // A policy composes nothing — no expression can name one.
        if (!key.startsWith("function:")) continue;
        const name = key.slice("function:".length);

        const composers = rows
          .filter((row) => row.key !== key && row.expression.includes(name))
          .map((row) => row.key)
          .sort();

        expect(
          composers,
          `${key} is annotated as not-a-gate, and these bodies compose it — ` +
            "each inherits the annotation without being checked for one. Either " +
            "list them in ANNOTATED_COMPOSERS having satisfied yourself the " +
            "reason holds for them too, or widen the member itself",
        ).toEqual((ANNOTATED_COMPOSERS[key] ?? []).slice().sort());
      }
    });

    it("every widened gate names the substitution branch", async () => {
      // Named positively as well, so a gate that was widened and later reverted
      // fails here rather than quietly rejoining the annotated list.
      const branched = new Set(
        (await members())
          .filter((row) => SUBSTITUTION_BRANCH.some((name) => row.expression.includes(name)))
          .map((row) => row.key),
      );

      for (const key of [
        // Not a gate — the assignment writer, which carries the orphan SWEEP:
        // removing an assignment unseats
        // somebody, and every other unseating withdraws the substitution
        // requests it orphans. The reference is real, so the honest answer is
        // that it is branched; it is named here rather than annotated so that
        // losing the sweep fails loudly instead of quietly rejoining the
        // annotated list.
        "function:apply_group_changes",
        "function:gedu_teaches_group",
        "function:gedu_teaches_group_product",
        "function:gedu_writes_group_session",
        "function:is_voice_group_member",
        "function:is_voice_group_moderator",
        "function:claim_group_session_report_email",
        "function:set_group_member_minecraft",
        "function:set_group_member_roblox",
        "function:set_site_notes",
        "function:get_gedu_assigned_product",
        "policy:product_groups.gedus_read_assigned_groups",
      ]) {
        expect(branched.has(key), `${key} has lost its substitution branch`).toBe(true);
      }
    });
  });

  /**
   * The PERMANENT home of the access-posture checks the schema also asserts in
   * its own end-state block. Two things about that copy are worth knowing
   * here, because this is the copy that runs on every build:
   *
   * - **Its grant sweep asks about four privileges** — SELECT, INSERT, UPDATE
   *   and DELETE — and a table can be granted TRUNCATE, REFERENCES or TRIGGER
   *   too. None of the three is a read or a write of rows, but REFERENCES lets a
   *   grantee build a foreign key onto the table (an existence oracle, and a
   *   lock on deletes) and TRIGGER lets them attach code to it. The sweep below
   *   covers all seven, and proves it can SEE all seven rather than asserting an
   *   empty list against a helper that might only ever report four.
   * - **Its role-backfill assertion is vacuous on a fresh database.** "No
   *   assignment has a role other than primary" is true and worth asserting, and
   *   CI builds its database from `migrations/` with no assignments in it, so
   *   that clause proves the backfill nowhere but on staging. The column's
   *   DEFAULT — which is what makes the backfill correct — is asserted from
   *   `information_schema` in the same block and is not vacuous.
   */
  describe("the two substitution tables are off the Data API", () => {
    /** Every privilege `information_schema` can report on a table. */
    const TABLE_PRIVILEGES = [
      "SELECT",
      "INSERT",
      "UPDATE",
      "DELETE",
      "TRUNCATE",
      "REFERENCES",
      "TRIGGER",
    ];
    const SUBSTITUTION_TABLES = ["session_substitution_requests", "session_substitution_offers"];

    async function substitutionTableGrants(grantee: string) {
      const { data, error } = await admin.rpc("_list_table_grants", {
        p_grantee: grantee,
      });
      expect(error).toBeNull();
      return z
        .array(z.object({ table_name: z.string(), privilege_type: z.string() }))
        .parse(data)
        .filter((row) => SUBSTITUTION_TABLES.includes(row.table_name));
    }

    it("neither authenticated nor anon holds any grant on them", async () => {
      for (const grantee of ["authenticated", "anon"]) {
        expect(
          await substitutionTableGrants(grantee),
          `${grantee} can reach a substitution table directly — every read and write ` +
            "goes through a SECURITY DEFINER RPC, the same posture as group_sessions",
        ).toEqual([]);
      }
    });

    it("and the sweep can see every privilege a table can carry", async () => {
      // Without this the assertion above could pass for the wrong reason: a
      // helper that only ever reported the four DML privileges would return an
      // empty list for a table granted TRUNCATE and look like proof. service_role
      // holds GRANT ALL on both tables, so all seven must come back for each.
      const granted = await substitutionTableGrants("service_role");

      for (const table of SUBSTITUTION_TABLES) {
        expect(
          granted
            .filter((row) => row.table_name === table)
            .map((row) => row.privilege_type)
            .sort(),
          `the grant sweep cannot see every privilege type on ${table}, so the ` +
            "empty result it reports for authenticated and anon proves less " +
            "than it appears to",
        ).toEqual([...TABLE_PRIVILEGES].sort());
      }
    });

    it("a gedu's own client cannot read a request row", async () => {
      const date = utcDayOffset(DB_NOW, 4);
      await seedRequest({ date });

      const { data, error } = await geduAuth
        .from("session_substitution_requests")
        .select("id");

      // No grant at all, so PostgREST refuses rather than returning an empty set
      // — which is the fail-closed shape, and the reason the admin-only policy on
      // the table decides nothing today.
      expect(data ?? []).toEqual([]);
      expect(error).not.toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 2. The derivation
  // -------------------------------------------------------------------------

  describe("who is expected at a session", () => {
    it("an assigned gedu is expected, and an unassigned one is not", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(true);
      expect(await isExpected(subId, date)).toBe(false);
    });

    it("an OPEN request takes the requester out", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      await seedRequest({ date });
      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(false);
      // …and only on that date.
      expect(await isExpected(TEST_IDS.GEDU, utcDayOffset(DB_NOW, 6))).toBe(true);
    });

    it("a SUBSTITUTED request puts the sub in and keeps the requester out", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      await seedRequest({ date, substituteId: subId });
      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(false);
      expect(await isExpected(subId, date)).toBe(true);
    });

    it("a CHAIN names only the last sub", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      // A is out, SUB substitutions; SUB is then out too, THIRD substitutions.
      await seedRequest({ date, substituteId: subId });
      await seedRequest({ date, absent: subId, substituteId: thirdId });

      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(false);
      expect(await isExpected(subId, date)).toBe(false);
      expect(await isExpected(thirdId, date)).toBe(true);
    });

    it("an OPEN sub-of-sub request leaves nobody expected", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      await seedRequest({ date, substituteId: subId });
      await seedRequest({ date, absent: subId });

      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(false);
      expect(await isExpected(subId, date)).toBe(false);
      expect(await isExpected(thirdId, date)).toBe(false);
    });

    it("a WITHDRAWN request restores the assigned gedu", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const id = await seedRequest({ date });
      await admin
        .from("session_substitution_requests")
        .update({ status: "withdrawn" })
        .eq("id", id);

      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(true);
    });

    it("a cleared substitution leaves the absence standing", async () => {
      // The distinction the whole model rests on: clearing a substitution reopens the
      // REQUEST, it does not cancel the ABSENCE. Nobody is expected, which is
      // exactly "back in the queue".
      const date = utcDayOffset(DB_NOW, 5);
      const id = await seedRequest({ date, substituteId: subId });

      const { error } = await adminAuth.rpc("clear_session_substitution", {
        p_request_id: id,
      });
      expect(error).toBeNull();

      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(false);
      expect(await isExpected(subId, date)).toBe(false);
    });

    it("answers about the group and the date it was asked about", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      await seedRequest({ date, substituteId: subId });
      // A substitution on GROUP_A says nothing about GROUP_B, and nothing about
      // another date of GROUP_A.
      expect(await isExpected(subId, date, GROUP_B)).toBe(false);
      expect(await isExpected(subId, utcDayOffset(DB_NOW, 6))).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // 3. The access window
  // -------------------------------------------------------------------------

  describe("the substitution access window", () => {
    it("is open before the report is mailed, inside the 15-day fallback", async () => {
      await seedRequest({ date: utcDayOffset(DB_NOW, -3), substituteId: subId });
      expect(await substitutesGroup(subAuth)).toBe(true);
    });

    it("has closed 15 days after the session when no report was ever mailed", async () => {
      await seedRequest({ date: utcDayOffset(DB_NOW, -20), substituteId: subId });
      expect(await substitutesGroup(subAuth)).toBe(false);
    });

    it("is still open on the 14th day and shut on the 16th", async () => {
      // The boundary, walked rather than asserted at one point — the predicate
      // has to be shown FLIPPING, or a body that always answered true would pass
      // the case above.
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, -14), substituteId: subId });
      expect(await substitutesGroup(subAuth)).toBe(true);

      await admin
        .from("session_substitution_requests")
        .update({ session_date: utcDayOffset(DB_NOW, -16) })
        .eq("id", id);
      expect(await substitutesGroup(subAuth)).toBe(false);
    });

    it("closes 24 hours after the report is mailed, however early that is", async () => {
      const date = utcDayOffset(DB_NOW, -3);
      await seedRequest({ date, substituteId: subId });
      await admin.from("group_sessions").insert({
        group_id: GROUP_A,
        session_date: date,
        ...slotInstants(date),
        report: "a report",
        report_emailed_at: (await dbTime(-(24 * 60 * 60_000 - 60_000))).toISOString(),
      });

      // A minute short of 24 hours after the send: the window has not run out,
      // and the mail arm — not the 15-day fallback — is what is deciding.
      expect(await substitutesGroup(subAuth)).toBe(true);

      await admin
        .from("group_sessions")
        .update({
          report_emailed_at: (await dbTime(-(24 * 60 * 60_000 + 1_000))).toISOString(),
        })
        .eq("group_id", GROUP_A)
        .eq("session_date", date);

      // A second past 24 hours after the send, and still eleven days inside the
      // fallback: the mail arm overrides it, which is the whole point of the
      // COALESCE reading the mail stamp first.
      expect(await substitutesGroup(subAuth)).toBe(false);
    });

    it("shuts the moment the holder is de-certified, mid-window", async () => {
      await seedRequest({ date: utcDayOffset(DB_NOW, -3), substituteId: subId });
      expect(await substitutesGroup(subAuth)).toBe(true);

      await admin
        .from("gedu_profiles")
        .update({ certified: false })
        .eq("user_id", subId);

      expect(await substitutesGroup(subAuth)).toBe(false);
    });

    it("answers only about the caller", async () => {
      // The spine classifies gedu_substitutes_group as self-scoping, and this is the
      // scope test it names: the same group id, three callers, three answers.
      await seedRequest({ date: utcDayOffset(DB_NOW, -3), substituteId: subId });

      expect(await substitutesGroup(subAuth)).toBe(true);
      expect(await substitutesGroup(thirdAuth)).toBe(false);
      // The ABSENT gedu does not substitute for their own absence, even though they are
      // the group's assigned educator — this predicate is about substitutions alone.
      expect(await substitutesGroup(geduAuth)).toBe(false);
    });

    it("says nothing about a group the substitution is not on", async () => {
      await seedRequest({ date: utcDayOffset(DB_NOW, -3), substituteId: subId });
      expect(await substitutesGroup(subAuth, GROUP_B)).toBe(false);
      expect(await substitutesGroup(subAuth, GROUP_OFF)).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // 3b. The window's near edge: 48 hours before the session starts
  // -------------------------------------------------------------------------

  describe("the substitution access window opens 48 hours before the session", () => {
    it("is shut three days out and open one day out", async () => {
      // The near boundary, walked rather than asserted at one point, exactly as
      // the far one is: a body that always answered true would pass either half
      // alone. This product runs at 10:00 UTC every weekday, so the opening for
      // a date three days out is tomorrow at 10:00 — still ahead whatever hour
      // this runs at — and the opening for one day out was yesterday at 10:00,
      // which is behind it for the same reason.
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 3), substituteId: subId });
      expect(await substitutesGroup(subAuth)).toBe(false);

      await admin
        .from("session_substitution_requests")
        .update({ session_date: utcDayOffset(DB_NOW, 1) })
        .eq("id", id);
      expect(await substitutesGroup(subAuth)).toBe(true);
    });

    it("counts back from the session's own START, not from product-local midnight", async () => {
      // The two rules differ by the slot's time of day, and this club is in a
      // zone where it is currently midday with a 20:00 slot — so for a date two
      // local days out the session opens in about eight hours while that date's
      // local midnight passed about twelve hours ago. A midnight-based window
      // would already be open; the real one is not.
      await seedRequest({
        groupId: GROUP_LATE,
        date: middayDate(2),
        absent: thirdId,
        substituteId: subId,
      });
      expect(await substitutesGroup(subAuth, GROUP_LATE)).toBe(false);
    });

    it("falls OPEN on a date the schedule no longer projects", async () => {
      // The same zone, the same 20:00 schedule and the same date as the case
      // above — on a club whose slots skip that weekday, which is what an admin
      // moving a group's day leaves behind. There is no start to count back
      // from, so the fallback is product-local midnight and the substitution is open.
      // It has to be: the sub may have run that afternoon and still owe its
      // write-up, and no schedule edit afterwards may take the workspace away
      // from them.
      await seedRequest({
        groupId: GROUP_ORPHAN,
        date: middayDate(2),
        absent: thirdId,
        substituteId: subId,
      });
      expect(await substitutesGroup(subAuth, GROUP_ORPHAN)).toBe(true);
    });

    it("falls OPEN on a date past the end of the term", async () => {
      // The evening club whose start the case above counts back from, with its
      // term ended the day before that date: the plan holds no session there,
      // exactly as on a weekday the schedule dropped, so the same midnight
      // fallback applies. A term cut short after the substitution was arranged
      // must not lock the sub out of a session they ran.
      const date = middayDate(2);
      await admin
        .from("products")
        .update({ end_date: middayDate(1) })
        .eq("id", LATE_PRODUCT);
      try {
        await seedRequest({
          groupId: GROUP_LATE,
          date,
          absent: thirdId,
          substituteId: subId,
        });
        expect(await substitutesGroup(subAuth, GROUP_LATE)).toBe(true);
      } finally {
        await admin
          .from("products")
          .update({ end_date: middayDate(60) })
          .eq("id", LATE_PRODUCT);
      }
    });

    it("opens a retroactive substitution on a past session at once", async () => {
      // The office-arranged path: an admin records a substitution that already
      // happened, and the sub needs the workspace now — the register and the
      // write-up are what they are being given it for. Every past date is past
      // its own opening by construction, so nothing about the start bound
      // reaches this case, which is the property worth pinning.
      const { error } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, -5),
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
        p_reason: "other",
      });
      expect(error).toBeNull();
      expect(await substitutesGroup(subAuth)).toBe(true);
    });

    it("shows a sub a substitution they cannot yet open, and opens nothing else", async () => {
      // The whole feature in one case. A substitution ten days out is on the sub's My
      // SOG — both reads behind the card return it — and every gate that
      // reaches the group refuses, because the workspace opens eight days from
      // now. The two halves are the point: a card with no page behind it yet,
      // rather than no card at all.
      const date = utcDayOffset(DB_NOW, 10);
      await seedRequest({ date, substituteId: subId });
      await seedRequest({ groupId: GROUP_SITE, date, substituteId: subId });

      const rows = await subAuth.rpc("get_my_assigned_products");
      expect(rows.error).toBeNull();
      expect(
        (rows.data ?? []).filter((row) => row.group_id === GROUP_A),
      ).toEqual([
        expect.objectContaining({ kind: "substitution", substitution_date: date }),
      ]);

      const summaries = await subAuth.rpc("get_my_gedu_assignment_summaries", {
        p_epoch_date: utcDayOffset(DB_NOW, -3),
      });
      expect(summaries.error).toBeNull();
      const mine = assignmentSummaries
        .parse(summaries.data)
        .filter((row) => row.group_id === GROUP_A);
      expect(mine.length).toBe(1);
      expect(mine[0].kind).toBe("substitution");
      expect(mine[0].substitution_date).toBe(date);
      // A session that has not run owes nothing, whoever is holding it.
      expect(mine[0].attention_count).toBe(0);

      const feed = await subAuth.rpc("get_gedu_group_feed", {
        p_group_id: GROUP_A,
      });
      expect(feed.error?.code).toBe(FORBIDDEN);

      const workspace = await subAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT,
        p_group_id: GROUP_A,
      });
      expect(workspace.error?.code).toBe(FORBIDDEN);

      const member = await subAuth.rpc("is_voice_group_member", {
        p_group_id: GROUP_A,
      });
      expect(member.error).toBeNull();
      expect(member.data).toBe(false);

      const notes = await subAuth.rpc("set_site_notes", {
        p_location_id: SITE,
        p_public_note: "too early",
        p_gedu_note: "too early",
      });
      expect(notes.error?.code).toBe(FORBIDDEN);
    });
  });

  // -------------------------------------------------------------------------
  // 4. May substitution: the four refusals
  // -------------------------------------------------------------------------

  describe("who may be seated as a sub", () => {
    const date = utcDayOffset(DB_NOW, 5);

    it("refuses the absent gedu themselves", async () => {
      await seedRequest({ date });
      expect(await maySubstitute(TEST_IDS.GEDU, date, TEST_IDS.GEDU)).toBe(false);
    });

    it("refuses an uncertified gedu", async () => {
      await seedRequest({ date });
      expect(await maySubstitute(subId, date, TEST_IDS.GEDU)).toBe(true);

      await admin
        .from("gedu_profiles")
        .update({ certified: false })
        .eq("user_id", subId);

      expect(await maySubstitute(subId, date, TEST_IDS.GEDU)).toBe(false);
    });

    it("refuses somebody already expected at that session", async () => {
      await seedRequest({ date });
      // SUB is seated as the substitution, so SUB is now expected — and cannot also be
      // the answer to a second seat on the same session.
      await admin
        .from("session_substitution_requests")
        .update({
          status: "substituted",
          substitute_id: subId,
          approved_by: TEST_IDS.ADMIN,
          approved_at: "2020-01-01T00:00:00Z",
        })
        .eq("group_id", GROUP_A)
        .eq("session_date", date);

      expect(await maySubstitute(subId, date, TEST_IDS.GEDU)).toBe(false);

      // An ASSIGNED gedu is expected too, and is refused for the same reason
      // rather than for a different one.
      await seedAssignment(admin, {
        groupId: GROUP_A,
        geduId: thirdId,
        productId: PRODUCT,
        role: "assistant",
      });
      expect(await maySubstitute(thirdId, date, TEST_IDS.GEDU)).toBe(false);
    });

    it("refuses somebody holding a non-withdrawn request of their own", async () => {
      await seedRequest({ date, substituteId: subId });
      // SUB, now the substitution, files their own absence. They may no longer be the
      // answer to anybody else's absence on that date either.
      await seedRequest({ date, absent: subId });
      expect(await maySubstitute(subId, date, TEST_IDS.GEDU)).toBe(false);

      // Withdraw it and they are a candidate again — the refusal is about a LIVE
      // request, and a withdrawn row is history.
      await admin
        .from("session_substitution_requests")
        .update({ status: "withdrawn" })
        .eq("requested_by", subId)
        .eq("session_date", date);
      // …still refused, because they remain the substitute_id of a live substitution and
      // are therefore expected. This is condition (3) taking over from (4),
      // which is what the two of them together are for.
      expect(await maySubstitute(subId, date, TEST_IDS.GEDU)).toBe(false);
    });

    it("admits a clean candidate", async () => {
      await seedRequest({ date });
      expect(await maySubstitute(thirdId, date, TEST_IDS.GEDU)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 5. The widened workspace gate
  // -------------------------------------------------------------------------

  describe("the workspace a substitute reaches", () => {
    it("admits a live substitution to the group feed, and shuts again when the window does", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, -3), substituteId: subId });

      const open = await subAuth.rpc("get_gedu_group_feed", {
        p_group_id: GROUP_A,
      });
      expect(open.error).toBeNull();
      expect(open.data).not.toBeNull();

      await admin
        .from("session_substitution_requests")
        .update({ session_date: utcDayOffset(DB_NOW, -20) })
        .eq("id", id);

      const shut = await subAuth.rpc("get_gedu_group_feed", {
        p_group_id: GROUP_A,
      });
      expect(shut.error?.code).toBe(FORBIDDEN);
    });

    it("refuses a gedu with no substitution and no assignment", async () => {
      const { error } = await thirdAuth.rpc("get_gedu_group_feed", {
        p_group_id: GROUP_A,
      });
      expect(error?.code).toBe(FORBIDDEN);
    });

    it("resolves the substituted group when the caller has no assignment on the product", async () => {
      await seedRequest({ groupId: GROUP_B, date: utcDayOffset(DB_NOW, -3), substituteId: subId });

      const { data, error } = await subAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT,
      });
      expect(error).toBeNull();
      expect(z.object({ my_group_id: z.string() }).parse(data).my_group_id).toBe(
        GROUP_B,
      );
    });

    it("takes p_group_id so a substitution on a SISTER group lands in the right workspace", async () => {
      // A gedu assigned to GROUP_A who substitutes on GROUP_B. Without the parameter the
      // assignment wins, which is exactly why the substitution card's link carries the
      // group id. The MINTED account holds both roles here rather than the seeded
      // one, so the case depends on no certification this file does not own.
      await seedAssignment(admin, {
        groupId: GROUP_A,
        geduId: subId,
        productId: PRODUCT,
        role: "assistant",
      });
      await seedRequest({
        groupId: GROUP_B,
        date: utcDayOffset(DB_NOW, -3),
        absent: thirdId,
        substituteId: subId,
      });

      const withoutGroup = await subAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT,
      });
      expect(withoutGroup.error).toBeNull();
      expect(
        z.object({ my_group_id: z.string() }).parse(withoutGroup.data).my_group_id,
      ).toBe(GROUP_A);

      const withGroup = await subAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT,
        p_group_id: GROUP_B,
      });
      expect(withGroup.error).toBeNull();
      expect(
        z.object({ my_group_id: z.string() }).parse(withGroup.data).my_group_id,
      ).toBe(GROUP_B);
    });

    it("refuses a p_group_id the caller neither teaches nor substitutes on", async () => {
      const { error } = await geduAuth.rpc("get_gedu_assigned_product", {
        p_product_id: PRODUCT,
        p_group_id: GROUP_B,
      });
      expect(error?.code).toBe(FORBIDDEN);
    });

    it("admits a live substitution to the site notes of an in-person product at that site", async () => {
      await seedRequest({
        groupId: GROUP_SITE,
        date: utcDayOffset(DB_NOW, -3),
        substituteId: subId,
      });

      const { error } = await subAuth.rpc("set_site_notes", {
        p_location_id: SITE,
        p_public_note: "Door code 1234",
        p_gedu_note: "The lift is out",
      });
      expect(error).toBeNull();

      const refused = await thirdAuth.rpc("set_site_notes", {
        p_location_id: SITE,
        p_public_note: "nope",
        p_gedu_note: "nope",
      });
      expect(refused.error?.code).toBe(FORBIDDEN);
    });
  });

  // -------------------------------------------------------------------------
  // 6. The two date-scoped exceptions
  // -------------------------------------------------------------------------

  describe("the voice room admits a substitution on the substitution date only", () => {
    async function voiceArms() {
      const member = await subAuth.rpc("is_voice_group_member", {
        p_group_id: GROUP_A,
      });
      expect(member.error).toBeNull();
      const moderator = await subAuth.rpc("is_voice_group_moderator", {
        p_group_id: GROUP_A,
      });
      expect(moderator.error).toBeNull();
      return { member: member.data, moderator: moderator.data };
    }

    it("admits a substitution dated YESTERDAY, so a session running past midnight keeps it", async () => {
      // A session dated Monday that runs to 00:30 is still Monday's session at
      // 00:10 on Tuesday, and a 00:10 start has its whole pre-window on Monday.
      // Asking only about today ejected the substitute from the room and the chat at
      // local midnight; the predicates now take today OR yesterday.
      //
      // TWO ROWS, and the second one is not slack — it is what makes this case
      // immune to the run crossing UTC midnight between these two statements.
      // If the database still calls today what the runner does, the -1 row is
      // yesterday and it is the yesterday arm that admits. If midnight has
      // passed, the -1 row is two days back and the +1 row has become today, so
      // the case still passes rather than flaking; the two-days-back case below
      // is deterministic under either reading and is what proves the window is
      // exactly two days wide.
      await seedRequest({ date: utcDayOffset(DB_NOW, -1), substituteId: subId });
      await seedRequest({ date: utcDayOffset(DB_NOW, 1), substituteId: subId });

      expect(await voiceArms()).toEqual({ member: true, moderator: true });
    });

    it("refuses a substitution dated TWO DAYS ago, so the overlap is one day and not a week", async () => {
      // Deterministic however the run straddles midnight: two days back reads as
      // two or three days back, and neither is admitted.
      await seedRequest({ date: utcDayOffset(DB_NOW, -2), substituteId: subId });

      expect(await voiceArms()).toEqual({ member: false, moderator: false });

      // …while the group-wide gate is open on the same fixture — the access
      // window runs fifteen days — which is what makes this case about the DATE
      // arm rather than about the substitution having expired.
      expect(await substitutesGroup(subAuth)).toBe(true);
    });

    it("refuses a substitution whose date is not today", async () => {
      // A week out, so no reading of "today" can reach it however the run
      // straddles UTC midnight.
      await seedRequest({ date: utcDayOffset(DB_NOW, 7), substituteId: subId });

      const member = await subAuth.rpc("is_voice_group_member", {
        p_group_id: GROUP_A,
      });
      expect(member.error).toBeNull();
      expect(member.data).toBe(false);

      const moderator = await subAuth.rpc("is_voice_group_moderator", {
        p_group_id: GROUP_A,
      });
      expect(moderator.error).toBeNull();
      expect(moderator.data).toBe(false);

      // A week out the group-wide gate is shut as well: the access window only
      // opens 48 hours before the session starts. The case above, two days
      // back with that gate open, is the one that separates the DATE arm from
      // the window; this one pins that a future substitution reaches neither.
      expect(await substitutesGroup(subAuth)).toBe(false);
    });

    it("admits a substitution on today", async () => {
      // Seeded on today AND tomorrow: whichever date the database calls today,
      // one of the two rows matches, so this cannot flake at a midnight
      // boundary. Two rows on two dates are legal — the live-seat key is per
      // (group, date, person).
      await seedRequest({ date: utcDayOffset(DB_NOW, 0), substituteId: subId });
      await seedRequest({ date: utcDayOffset(DB_NOW, 1), substituteId: subId });

      const member = await subAuth.rpc("is_voice_group_member", {
        p_group_id: GROUP_A,
      });
      expect(member.error).toBeNull();
      expect(member.data).toBe(true);

      const moderator = await subAuth.rpc("is_voice_group_moderator", {
        p_group_id: GROUP_A,
      });
      expect(moderator.error).toBeNull();
      expect(moderator.data).toBe(true);
    });

    it("leaves the assignment arm product-wide", async () => {
      // The substitution branch ADDS to the existing mobility rather than narrowing it:
      // the seeded gedu is assigned to GROUP_A and reaches GROUP_B's room on any
      // date, as they always did.
      const { data, error } = await geduAuth.rpc("is_voice_group_member", {
        p_group_id: GROUP_B,
      });
      expect(error).toBeNull();
      expect(data).toBe(true);
    });
  });

  describe("the family report mail admits a substitution on the substitution date only", () => {
    it("refuses the claim for a date the substitution is not on", async () => {
      const substituted = utcDayOffset(DB_NOW, -3);
      const other = utcDayOffset(DB_NOW, -4);
      await seedRequest({ date: substituted, substituteId: subId });

      // A report exists on BOTH dates, so the refusal cannot be the "nothing to
      // send" arm standing in for the authorization one.
      for (const date of [substituted, other]) {
        await admin.from("group_sessions").insert({
          group_id: GROUP_A,
          session_date: date,
          ...slotInstants(date),
          report: "a report",
        });
      }

      const wrongDate = await subAuth.rpc("claim_group_session_report_email", {
        p_group_id: GROUP_A,
        p_session_date: other,
      });
      expect(wrongDate.error?.code).toBe(FORBIDDEN);

      const rightDate = await subAuth.rpc("claim_group_session_report_email", {
        p_group_id: GROUP_A,
        p_session_date: substituted,
      });
      expect(rightDate.error).toBeNull();
    });

    it("still admits the group's assigned gedu on any date", async () => {
      const date = utcDayOffset(DB_NOW, -4);
      await admin.from("group_sessions").insert({
        group_id: GROUP_A,
        session_date: date,
        ...slotInstants(date),
        report: "a report",
      });

      const { error } = await geduAuth.rpc("claim_group_session_report_email", {
        p_group_id: GROUP_A,
        p_session_date: date,
      });
      expect(error).toBeNull();
    });

    it("lets a substitution write the report on any date of the group", async () => {
      // Writing is group-wide and only the MAIL is date-scoped, which is the
      // asymmetry the plan is explicit about: a sub may fix a typo, and may not
      // announce a session they did not run.
      await seedRequest({ date: utcDayOffset(DB_NOW, -3), substituteId: subId });

      const { error } = await subAuth.rpc("set_group_session_notes", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, -4),
        p_report: "written by the sub",
        p_gedu_note: "",
      });
      expect(error).toBeNull();
    });

    it("tells the workspace a substitute writes every session and holds only their date", async () => {
      // The page offers Edit, Send and the room from this answer, so it has to
      // be the database's: writes group-wide, Send on the substituted date.
      await seedRequest({ date: utcDayOffset(DB_NOW, -3), substituteId: subId });

      const sub = await subAuth.rpc("get_gedu_group_feed", { p_group_id: GROUP_A });
      expect(sub.error).toBeNull();
      // Their date is also their room, and only theirs: they teach nowhere on
      // the product.
      expect(geduGroupFeed.parse(sub.data).viewer_temporary_seat).toEqual({
        writes_every_session: true,
        session_dates: [utcDayOffset(DB_NOW, -3)],
        voice_dates: [utcDayOffset(DB_NOW, -3)],
        teaches_product: false,
      });

      // The group's own gedu holds it outright.
      const assigned = await geduAuth.rpc("get_gedu_group_feed", { p_group_id: GROUP_A });
      expect(assigned.error).toBeNull();
      expect(geduGroupFeed.parse(assigned.data).viewer_temporary_seat).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 7. The gedu writes
  // -------------------------------------------------------------------------

  describe("filing, withdrawing and offering", () => {
    it("files a request with the filer's assignment role and a trimmed note", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const { data, error } = await geduAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_reason: "sick",
        p_reason_note: "   a note   ",
      });
      expect(error).toBeNull();

      const doc = substitutionRequestDocument.parse(data);
      expect(doc.status).toBe("open");
      expect(doc.role).toBe("primary");
      expect(doc.requested_by).toBe(TEST_IDS.GEDU);
      expect(doc.is_requester).toBe(true);
      expect(doc.offer_count).toBe(0);
      // Admin-only on the wire, present as null so the document keeps one shape.
      expect(doc.reason).toBeNull();
      expect(doc.reason_note).toBeNull();

      const { data: row } = await admin
        .from("session_substitution_requests")
        .select("reason, reason_note")
        .eq("id", doc.id)
        .single();
      expect(row?.reason).toBe("sick");
      expect(row?.reason_note).toBe("a note");
    });

    it("carries the ASSISTANT role when that is the filer's role", async () => {
      await admin
        .from("gedu_group_assignments")
        .update({ role: "assistant" })
        .eq("group_id", GROUP_A)
        .eq("gedu_id", TEST_IDS.GEDU);

      const { data, error } = await geduAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, 5),
        p_reason: "other",
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).role).toBe("assistant");

      await admin
        .from("gedu_group_assignments")
        .update({ role: "primary" })
        .eq("group_id", GROUP_A)
        .eq("gedu_id", TEST_IDS.GEDU);
    });

    it("refuses a gedu who is not expected at that session", async () => {
      const { error } = await subAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, 5),
        p_reason: "sick",
      });
      expect(error?.code).toBe(FORBIDDEN);
    });

    it("lets an approved substitute file their own absence, with the substituted role", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      await seedRequest({ date, substituteId: subId, role: "assistant" });

      const { data, error } = await subAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_reason: "other",
      });
      expect(error).toBeNull();
      const doc = substitutionRequestDocument.parse(data);
      expect(doc.requested_by).toBe(subId);
      expect(doc.role).toBe("assistant");
    });

    it("refuses a past date, a missing reason, and an unscheduled one", async () => {
      const past = await geduAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, -5),
        p_reason: "sick",
      });
      expect(past.error?.code).toBe(CHECK_VIOLATION);

      const noReason = await geduAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, 5),
      });
      expect(noReason.error?.code).toBe(CHECK_VIOLATION);

      // Beyond the term's end date, so the writable-date check refuses it.
      const outsideTerm = await geduAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, 120),
        p_reason: "sick",
      });
      expect(outsideTerm.error?.code).toBe(CHECK_VIOLATION);
    });

    it("withdraws its own open request, and refuses somebody else's", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const mine = await seedRequest({ date });

      const stranger = await subAuth.rpc("withdraw_session_substitution_request", {
        p_request_id: mine,
      });
      expect(stranger.error?.code).toBe(FORBIDDEN);

      const { data, error } = await geduAuth.rpc("withdraw_session_substitution_request", {
        p_request_id: mine,
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).status).toBe("withdrawn");

      // And a withdrawn row does not block a fresh request for the same seat.
      const again = await geduAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_reason: "sick",
      });
      expect(again.error).toBeNull();
    });

    it("refuses to withdraw a request an admin has already substituted", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5), substituteId: subId });
      const { error } = await geduAuth.rpc("withdraw_session_substitution_request", {
        p_request_id: id,
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("offers idempotently, and refuses a candidate the guard turns down", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });

      for (let i = 0; i < 2; i += 1) {
        const { error } = await subAuth.rpc("offer_session_substitution", {
          p_request_id: id,
        });
        expect(error).toBeNull();
      }
      const { count } = await admin
        .from("session_substitution_offers")
        .select("id", { count: "exact", head: true })
        .eq("request_id", id);
      expect(count).toBe(1);

      // The absent gedu cannot offer on their own absence.
      const own = await geduAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(own.error?.code).toBe(FORBIDDEN);
    });

    it("refuses an offer on a past session and on a substituted request", async () => {
      const past = await seedRequest({ date: utcDayOffset(DB_NOW, -5) });
      const pastOffer = await subAuth.rpc("offer_session_substitution", {
        p_request_id: past,
      });
      expect(pastOffer.error?.code).toBe(CHECK_VIOLATION);

      const taken = await seedRequest({ date: utcDayOffset(DB_NOW, 5), substituteId: thirdId });
      const takenOffer = await subAuth.rpc("offer_session_substitution", {
        p_request_id: taken,
      });
      expect(takenOffer.error?.code).toBe(CHECK_VIOLATION);
    });

    it("switches one row between offer and decline, and refuses either once the caller IS the substitute", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });

      const declined = await subAuth.rpc("decline_session_substitution", {
        p_request_id: id,
      });
      expect(declined.error).toBeNull();
      expect(await answersOn(id)).toEqual([{ gedu_id: subId, response: "decline" }]);

      const offered = await subAuth.rpc("offer_session_substitution", {
        p_request_id: id,
      });
      expect(offered.error).toBeNull();
      expect(await answersOn(id)).toEqual([{ gedu_id: subId, response: "offer" }]);

      await admin
        .from("session_substitution_requests")
        .update({
          status: "substituted",
          substitute_id: subId,
          approved_by: TEST_IDS.ADMIN,
          approved_at: "2020-01-01T00:00:00Z",
        })
        .eq("id", id);

      for (const name of [
        "decline_session_substitution",
        "offer_session_substitution",
      ] as const) {
        const late = await subAuth.rpc(name, { p_request_id: id });
        expect(late.error?.code).toBe(CHECK_VIOLATION);
        expect(late.error?.message).toContain("you are the approved substitute");
      }
      expect(await answersOn(id)).toEqual([{ gedu_id: subId, response: "offer" }]);
    });

    it("stamps responded_at when the answer changes, and not when it is repeated", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      const first = await answerRow(id, subId);

      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect((await answerRow(id, subId))?.responded_at).toBe(first?.responded_at);

      await subAuth.rpc("decline_session_substitution", { p_request_id: id });
      const switched = await answerRow(id, subId);
      expect(switched?.id).toBe(first?.id);
      expect(Date.parse(switched?.responded_at ?? "")).toBeGreaterThan(
        Date.parse(first?.responded_at ?? ""),
      );
    });

    it("lets a gedu who could be asked decline without having offered", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      const { error } = await thirdAuth.rpc("decline_session_substitution", {
        p_request_id: id,
      });
      expect(error).toBeNull();
      expect(await answersOn(id)).toEqual([{ gedu_id: thirdId, response: "decline" }]);
    });

    it("lets a gedu who has answered decline after losing their eligibility", async () => {
      // The answer is theirs to take back whatever has changed since: an
      // offerer who is no longer certified — and so could no longer offer —
      // still declines, which is the only way to take the offer off the
      // office's list.
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      await admin.from("gedu_profiles").update({ certified: false }).eq("user_id", subId);

      const { error } = await subAuth.rpc("decline_session_substitution", {
        p_request_id: id,
      });
      expect(error).toBeNull();
      expect(await answersOn(id)).toEqual([{ gedu_id: subId, response: "decline" }]);

      // And having declined, they cannot offer again until they could be asked.
      const offer = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(offer.error?.code).toBe(FORBIDDEN);
    });

    it("never names the absent gedu to the gedu who offers", async () => {
      // The pool list omits the absent person on purpose, and the offer that
      // follows must not hand them over: a document carrying requested_by on
      // every write would make one button-press the whole
      // attack, on any open request in the pool.
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await admin
        .from("session_substitution_requests")
        .update({ reason: "sick", reason_note: "private" })
        .eq("id", id);

      const { data, error } = await subAuth.rpc("offer_session_substitution", {
        p_request_id: id,
      });
      expect(error).toBeNull();

      const doc = anonymousSubstitutionRequestDocument.parse(data);
      expect(doc.requested_by).toBeNull();
      expect(doc.requested_by_first_name).toBeNull();
      expect(doc.is_requester).toBe(false);
      // Nor by any other route off the same document.
      expect(doc.reason).toBeNull();
      expect(doc.reason_note).toBeNull();
      expect(doc.offer_count).toBeNull();
      expect(JSON.stringify(doc)).not.toContain(TEST_IDS.GEDU);
    });

    it("refuses a decline from a gedu who could not be asked and holds no answer, rather than answering with the document", async () => {
      // A decline that may write for anybody would be a free lookup of the
      // request, keyed by its id. 42501 is the answer an unknown id already
      // gets, so it is not an existence oracle either.
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await admin.from("gedu_profiles").update({ certified: false }).eq("user_id", thirdId);

      const { data, error } = await thirdAuth.rpc("decline_session_substitution", {
        p_request_id: id,
      });
      expect(error?.code).toBe(FORBIDDEN);
      expect(data).toBeNull();

      // The absent gedu is not somebody who could be asked either.
      const own = await geduAuth.rpc("decline_session_substitution", { p_request_id: id });
      expect(own.error?.code).toBe(FORBIDDEN);
      expect(await answersOn(id)).toEqual([]);
    });

    it("conceals the absent gedu on a decline", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });

      const { data, error } = await subAuth.rpc("decline_session_substitution", {
        p_request_id: id,
      });
      expect(error).toBeNull();

      const doc = anonymousSubstitutionRequestDocument.parse(data);
      expect(doc.requested_by).toBeNull();
      expect(doc.requested_by_first_name).toBeNull();
      expect(JSON.stringify(doc)).not.toContain(TEST_IDS.GEDU);
    });

    it("refuses a losing offerer's decline once somebody else took the request", async () => {
      // Nothing is left to answer: the request is settled, and "not selected"
      // is derived from it being substituted by somebody else.
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await thirdAuth.rpc("offer_session_substitution", { p_request_id: id });
      await admin
        .from("session_substitution_requests")
        .update({
          status: "substituted",
          substitute_id: subId,
          approved_by: TEST_IDS.ADMIN,
          approved_at: "2020-01-01T00:00:00Z",
        })
        .eq("id", id);

      const { error } = await thirdAuth.rpc("decline_session_substitution", {
        p_request_id: id,
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toContain("no longer taking offers");
      expect(await answersOn(id)).toEqual([{ gedu_id: thirdId, response: "offer" }]);
    });

    it("refuses a decline on a past session", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, -5) });
      const { error } = await subAuth.rpc("decline_session_substitution", {
        p_request_id: id,
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toContain("is in the past");
    });
  });

  describe("the pool list", () => {
    it("carries the request the caller could take, with its role's fee and no absent name", async () => {
      const date = utcDayOffset(DB_NOW, 7);
      const id = await seedRequest({ date });

      const { data, error } = await subAuth.rpc("get_open_substitution_requests");
      expect(error).toBeNull();
      const rows = openSubstitutionRequests.parse(data);
      const mine = rows.find((row) => row.request_id === id);

      expect(mine).toBeDefined();
      expect(mine?.group_name).toBe("Cohort A");
      expect(mine?.session_date).toBe(date);
      expect(mine?.role).toBe("primary");
      expect(mine?.fee_cents).toBe(5000);
      expect(mine?.my_response).toBeNull();
      expect(mine?.product.site_name).toBeNull();
      expect(mine?.product.schedule_slots.length).toBe(7);
      // The absent gedu is not named, anywhere on the row. Naming them
      // half-reveals a private reason.
      expect(JSON.stringify(mine)).not.toContain(TEST_IDS.GEDU);
    });

    it("reports the assistant fee for an assistant seat", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 7), role: "assistant" });
      const { data } = await subAuth.rpc("get_open_substitution_requests");
      const row = openSubstitutionRequests
        .parse(data)
        .find((entry) => entry.request_id === id);
      expect(row?.fee_cents).toBe(3000);
    });

    it("carries the caller's own answer, keeps a declined request listed, and never shows a colleague's", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 7) });
      const myResponse = async (client: SupabaseClient<Database>) => {
        const { data, error } = await client.rpc("get_open_substitution_requests");
        expect(error).toBeNull();
        const row = openSubstitutionRequests
          .parse(data)
          .find((entry) => entry.request_id === id);
        expect(row).toBeDefined();
        return row?.my_response;
      };

      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(await myResponse(subAuth)).toBe("offer");
      // A colleague's answer is not the caller's.
      expect(await myResponse(thirdAuth)).toBeNull();

      await subAuth.rpc("decline_session_substitution", { p_request_id: id });
      expect(await myResponse(subAuth)).toBe("decline");
    });

    it("lists a request however far ahead its session is", async () => {
      // The pool matches the notification DMs, which go out at filing whatever
      // the date — so nothing caps how far ahead it reaches.
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 90) });

      const { data, error } = await subAuth.rpc("get_open_substitution_requests");
      expect(error).toBeNull();
      const ids = openSubstitutionRequests.parse(data).map((row) => row.request_id);
      expect(ids).toContain(id);
    });

    it("excludes the caller's own absence, a substituted request and a past one", async () => {
      const own = await seedRequest({ date: utcDayOffset(DB_NOW, 7) });
      const taken = await seedRequest({
        groupId: GROUP_B,
        date: utcDayOffset(DB_NOW, 7),
        absent: thirdId,
        substituteId: subId,
      });
      const past = await seedRequest({
        groupId: GROUP_SITE,
        date: utcDayOffset(DB_NOW, -7),
      });

      const { data } = await geduAuth.rpc("get_open_substitution_requests");
      const ids = openSubstitutionRequests.parse(data).map((row) => row.request_id);
      expect(ids).not.toContain(own);
      expect(ids).not.toContain(taken);
      expect(ids).not.toContain(past);
    });

    it("is empty for an uncertified gedu rather than a refusal", async () => {
      await seedRequest({ date: utcDayOffset(DB_NOW, 7) });
      await admin
        .from("gedu_profiles")
        .update({ certified: false })
        .eq("user_id", subId);

      const { data, error } = await subAuth.rpc("get_open_substitution_requests");
      expect(error).toBeNull();
      // Scoped to this file's own groups: another worker's fixtures are not this
      // case's business, and an uncertified gedu could only ever see them by the
      // same predicate failing.
      expect(
        openSubstitutionRequests
          .parse(data)
          .filter((row) => ALL_GROUPS.includes(row.group_id)),
      ).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // 7b. Qualifications: a hard gate on the gedu's paths, none on the admin's
  // -------------------------------------------------------------------------

  describe("qualifications gate the pool and the offer, and nothing an admin does", () => {
    async function poolIds(client: SupabaseClient<Database>) {
      const { data, error } = await client.rpc("get_open_substitution_requests");
      expect(error).toBeNull();
      return openSubstitutionRequests.parse(data).map((row) => row.request_id);
    }

    async function setQualification(
      gedu: string,
      qualification: Database["public"]["Enums"]["gedu_qualification"],
      held: boolean,
    ) {
      const { error } = await adminAuth.rpc("set_gedu_qualification", {
        p_gedu_id: gedu,
        p_qualification: qualification,
        p_held: held,
      });
      expect(error).toBeNull();
    }

    it("states the same requirement as the app's mirror, for every product type and tag", async () => {
      const tags = [null, ...Constants.public.Enums.product_tag];
      for (const product_type of Constants.public.Enums.product_type) {
        for (const tag of tags) {
          // An untagged product is the argument left out: its default is NULL.
          const { data, error } = await admin.rpc(
            "product_required_qualifications",
            tag === null
              ? { p_product_type: product_type }
              : { p_product_type: product_type, p_tag: tag },
          );
          expect(error).toBeNull();
          expect({ product_type, tag, required: data }).toEqual({
            product_type,
            tag,
            required: productRequiredQualifications({ product_type, tag }),
          });
        }
      }
    });

    it("keeps a consumer-club request out of the pool of a gedu without consumer_products, until granted", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 7) });
      await setQualification(subId, "consumer_products", false);

      expect(await poolIds(subAuth)).not.toContain(id);

      // Certified and otherwise able to take it: the qualification is the one
      // thing missing, and the refusal says so in its own words.
      const refused = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(refused.error?.code).toBe(FORBIDDEN);
      expect(refused.error?.message).toContain("is not qualified");

      await setQualification(subId, "consumer_products", true);
      expect(await poolIds(subAuth)).toContain(id);
      const offered = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(offered.error).toBeNull();
    });

    it("asks a neuroinclusive product for both of its qualifications", async () => {
      await admin.from("products").update({ tag: "neuroinclusive" }).eq("id", PRODUCT);
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 7) });

      // consumer_products alone is not enough on a neuroinclusive consumer club.
      expect(await poolIds(subAuth)).not.toContain(id);
      const refused = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(refused.error?.message).toContain("is not qualified");

      await setQualification(subId, "neuroinclusive", true);
      expect(await poolIds(subAuth)).toContain(id);

      // And neuroinclusive alone is not enough either.
      await setQualification(subId, "consumer_products", false);
      expect(await poolIds(subAuth)).not.toContain(id);
    });

    it("asks nothing of a gedu on an untagged municipality club", async () => {
      await setQualification(subId, "consumer_products", false);
      const id = await seedRequest({ groupId: GROUP_MUNI, date: utcDayOffset(DB_NOW, 7) });

      expect(await poolIds(subAuth)).toContain(id);
      const { error } = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(error).toBeNull();
    });

    it("lets an admin seat an unqualified gedu directly", async () => {
      await setQualification(subId, "consumer_products", false);

      const { data, error } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, 5),
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
        p_reason: "sick",
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).substitute_id).toBe(subId);
    });

    it("approves an offer whose gedu has since lost the qualification", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      const offered = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(offered.error).toBeNull();
      await setQualification(subId, "consumer_products", false);

      const { data: offer } = await admin
        .from("session_substitution_offers")
        .select("id")
        .eq("request_id", id)
        .eq("gedu_id", subId)
        .single();
      const { data, error } = await adminAuth.rpc("approve_session_substitution_offer", {
        p_offer_id: offer?.id ?? "",
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).substitute_id).toBe(subId);
    });
  });

  // -------------------------------------------------------------------------
  // 7c. Spoken language: the same hard gate on the gedu's paths, none on the
  //     admin's
  // -------------------------------------------------------------------------

  describe("the session's language gates the pool and the offer, and nothing an admin does", () => {
    async function poolIds(client: SupabaseClient<Database>) {
      const { data, error } = await client.rpc("get_open_substitution_requests");
      expect(error).toBeNull();
      return openSubstitutionRequests.parse(data).map((row) => row.request_id);
    }

    async function setSpokenLanguages(
      gedu: string,
      languages: Database["public"]["Enums"]["spoken_language"][],
    ) {
      const { error } = await admin
        .from("profiles")
        .update({ spoken_languages: languages })
        .eq("id", gedu);
      expect(error).toBeNull();
    }

    it("keeps a request out of the pool of a gedu who does not speak its language, until they list it", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 7) });
      await setSpokenLanguages(subId, ["fi", "sv"]);

      expect(await poolIds(subAuth)).not.toContain(id);

      // Certified, qualified and otherwise able to take it: the language is the
      // one thing missing, and the refusal says so in its own words.
      const refused = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(refused.error?.code).toBe(FORBIDDEN);
      expect(refused.error?.message).toContain("does not speak the language");

      await setSpokenLanguages(subId, ["fi", "en"]);
      expect(await poolIds(subAuth)).toContain(id);
      const offered = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(offered.error).toBeNull();
    });

    it("shows a gedu who has listed no language an empty pool", async () => {
      await seedRequest({ date: utcDayOffset(DB_NOW, 7) });
      await seedRequest({ groupId: GROUP_MUNI, date: utcDayOffset(DB_NOW, 8) });
      await setSpokenLanguages(subId, []);

      // Not only this file's requests: no session anywhere is run in a
      // language among none.
      expect(await poolIds(subAuth)).toEqual([]);
    });

    it("lets an admin seat a gedu who does not speak the session's language", async () => {
      await setSpokenLanguages(subId, ["fi"]);

      const { data, error } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, 5),
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
        p_reason: "sick",
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).substitute_id).toBe(subId);
    });

    it("approves an offer whose gedu has since stopped listing the language", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      const offered = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(offered.error).toBeNull();
      await setSpokenLanguages(subId, ["fi"]);

      const { data: offer } = await admin
        .from("session_substitution_offers")
        .select("id")
        .eq("request_id", id)
        .eq("gedu_id", subId)
        .single();
      const { data, error } = await adminAuth.rpc("approve_session_substitution_offer", {
        p_offer_id: offer?.id ?? "",
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).substitute_id).toBe(subId);
    });
  });

  // -------------------------------------------------------------------------
  // 7d. Coverage: an in-person session's site gates the pool and the offer,
  //     and nothing an admin does
  // -------------------------------------------------------------------------

  describe("an in-person session's site gates the pool and the offer, and nothing an admin does", () => {
    async function poolIds(client: SupabaseClient<Database>) {
      const { data, error } = await client.rpc("get_open_substitution_requests");
      expect(error).toBeNull();
      return openSubstitutionRequests.parse(data).map((row) => row.request_id);
    }

    async function setCoverage(gedu: string, locations: string[]) {
      await admin.from("gedu_locations").delete().eq("gedu_id", gedu);
      if (locations.length === 0) return;
      const { error } = await admin
        .from("gedu_locations")
        .insert(locations.map((location_id) => ({ gedu_id: gedu, location_id })));
      expect(error).toBeNull();
    }

    it("keeps an in-person request out of the pool of a gedu whose areas miss its site, until a place above it is ticked", async () => {
      const id = await seedRequest({ groupId: GROUP_SITE, date: utcDayOffset(DB_NOW, 7) });
      // Another site in the same municipality: a sibling, not an ancestor.
      await setCoverage(subId, [TEST_IDS.LOCATION_SITE]);

      expect(await poolIds(subAuth)).not.toContain(id);

      // Certified, qualified, speaking the language: the site is the one thing
      // missing, and the refusal says so in its own words.
      const refused = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(refused.error?.code).toBe(FORBIDDEN);
      expect(refused.error?.message).toContain("does not cover the site");

      // The region, two levels above the site, claims the whole subtree.
      await setCoverage(subId, [TEST_IDS.LOCATION_SITE, TEST_IDS.LOCATION_REGION]);
      expect(await poolIds(subAuth)).toContain(id);
      const offered = await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      expect(offered.error).toBeNull();
    });

    it("counts a tick on the site itself", async () => {
      const id = await seedRequest({ groupId: GROUP_SITE, date: utcDayOffset(DB_NOW, 7) });
      await setCoverage(subId, [SITE]);

      expect(await poolIds(subAuth)).toContain(id);
    });

    it("shows a gedu who has ticked no area the online requests and none in person", async () => {
      const online = await seedRequest({ date: utcDayOffset(DB_NOW, 7) });
      // An online municipality club carries a location; it still asks nothing.
      const onlineMuni = await seedRequest({ groupId: GROUP_MUNI, date: utcDayOffset(DB_NOW, 8) });
      const inPerson = await seedRequest({ groupId: GROUP_SITE, date: utcDayOffset(DB_NOW, 9) });
      await setCoverage(subId, []);

      const pool = await poolIds(subAuth);
      expect(pool).toContain(online);
      expect(pool).toContain(onlineMuni);
      expect(pool).not.toContain(inPerson);
    });

    it("lets an admin seat a gedu whose areas miss the site", async () => {
      await setCoverage(subId, []);

      const { data, error } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_SITE,
        p_session_date: utcDayOffset(DB_NOW, 5),
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
        p_reason: "sick",
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).substitute_id).toBe(subId);
    });

    it("answers the admin picker from the same predicate", async () => {
      await setCoverage(subId, [TEST_IDS.LOCATION_COUNTRY]);
      await setCoverage(thirdId, [TEST_IDS.LOCATION_SITE]);

      const inPerson = await adminAuth.rpc("get_gedus_covering_product", {
        p_product_id: SITE_PRODUCT,
      });
      expect(inPerson.error).toBeNull();
      expect(inPerson.data).toContain(subId);
      expect(inPerson.data).not.toContain(thirdId);

      // Online, every gedu covers it, the one who ticked nothing included.
      await setCoverage(thirdId, []);
      const online = await adminAuth.rpc("get_gedus_covering_product", {
        p_product_id: MUNI_PRODUCT,
      });
      expect(online.error).toBeNull();
      expect(online.data).toEqual(expect.arrayContaining([subId, thirdId]));
    });

    it("asks no coverage of a hybrid product, whose gedu joins online though its gamers are at the site", async () => {
      await setCoverage(subId, []);
      const toHybrid = await admin
        .from("products")
        .update({ delivery_mode: "hybrid" })
        .eq("id", SITE_PRODUCT);
      expect(toHybrid.error).toBeNull();
      try {
        const { data, error } = await adminAuth.rpc("get_gedus_covering_product", {
          p_product_id: SITE_PRODUCT,
        });
        expect(error).toBeNull();
        expect(data).toContain(subId);

        const id = await seedRequest({ groupId: GROUP_SITE, date: utcDayOffset(DB_NOW, 7) });
        expect(await poolIds(subAuth)).toContain(id);
      } finally {
        const back = await admin
          .from("products")
          .update({ delivery_mode: "in_person" })
          .eq("id", SITE_PRODUCT);
        expect(back.error).toBeNull();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 8. The admin writes and their cascades
  // -------------------------------------------------------------------------

  describe("the admin staffing editor", () => {
    it("approves one offer and leaves the others standing", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      await thirdAuth.rpc("offer_session_substitution", { p_request_id: id });

      const { data: offers } = await admin
        .from("session_substitution_offers")
        .select("id, gedu_id")
        .eq("request_id", id);
      const chosen = offers?.find((offer) => offer.gedu_id === subId);
      expect(chosen).toBeDefined();

      const { data, error } = await adminAuth.rpc("approve_session_substitution_offer", {
        p_offer_id: chosen?.id ?? "",
      });
      expect(error).toBeNull();

      const doc = substitutionRequestDocument.parse(data);
      expect(doc.status).toBe("substituted");
      expect(doc.substitute_id).toBe(subId);
      expect(doc.approved_at).not.toBeNull();
      // The admin document carries the reason and the offer count.
      expect(doc.offer_count).toBe(2);

      const { count } = await admin
        .from("session_substitution_offers")
        .select("id", { count: "exact", head: true })
        .eq("request_id", id);
      expect(count).toBe(2);
    });

    it("counts offers and not declines, and refuses to approve a declined answer as not found", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      await thirdAuth.rpc("offer_session_substitution", { p_request_id: id });
      await thirdAuth.rpc("decline_session_substitution", { p_request_id: id });

      const declined = await answerRow(id, thirdId);
      expect(declined?.response).toBe("decline");
      const refused = await adminAuth.rpc("approve_session_substitution_offer", {
        p_offer_id: declined?.id ?? "",
      });
      expect(refused.error?.code).toBe("P0002");
      expect((await statusOf(id))?.status).toBe("open");

      const offered = await answerRow(id, subId);
      const { data, error } = await adminAuth.rpc("approve_session_substitution_offer", {
        p_offer_id: offered?.id ?? "",
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).offer_count).toBe(1);
    });

    it("refuses a second approval on the same request", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      await thirdAuth.rpc("offer_session_substitution", { p_request_id: id });
      const { data: offers } = await admin
        .from("session_substitution_offers")
        .select("id, gedu_id")
        .eq("request_id", id);

      const first = offers?.find((offer) => offer.gedu_id === subId)?.id ?? "";
      const second = offers?.find((offer) => offer.gedu_id === thirdId)?.id ?? "";

      expect(
        (await adminAuth.rpc("approve_session_substitution_offer", { p_offer_id: first }))
          .error,
      ).toBeNull();
      const again = await adminAuth.rpc("approve_session_substitution_offer", {
        p_offer_id: second,
      });
      expect(again.error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses to seat a sub for a requester who no longer holds a seat", async () => {
      // The second line of defence behind the groups panel's own sweep: a
      // request whose requester has been unassigned by any route at all is not
      // an absence anybody can substitute for, and approving it would put a stranger in
      // the group's workspace to stand in for nobody. The row is emptied here
      // by deleting the assignment directly, which is the state the sweep is
      // meant to make impossible — this asserts what happens if it ever is not.
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      const { data: offers } = await admin
        .from("session_substitution_offers")
        .select("id")
        .eq("request_id", id);

      await admin
        .from("gedu_group_assignments")
        .delete()
        .eq("group_id", GROUP_A)
        .eq("gedu_id", TEST_IDS.GEDU);

      const refused = await adminAuth.rpc("approve_session_substitution_offer", {
        p_offer_id: offers?.[0]?.id ?? "",
      });
      expect(refused.error?.code).toBe(CHECK_VIOLATION);
      expect((await statusOf(id))?.status).toBe("open");

      // Restored for the rest of the file: the seeded assignment is fixture,
      // not state this block owns.
      await restoreFixtureAssignment();
    });

    it("sets a sub on a PAST session with no request at all", async () => {
      const date = utcDayOffset(DB_NOW, -5);
      const { data, error } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
        p_reason: "sick",
      });
      expect(error).toBeNull();

      const doc = substitutionRequestDocument.parse(data);
      expect(doc.status).toBe("substituted");
      expect(doc.requested_by).toBe(TEST_IDS.GEDU);
      expect(doc.substitute_id).toBe(subId);
      expect(doc.role).toBe("primary");
      expect(doc.reason).toBe("sick");
    });

    it("refuses a filing with no reason, and keeps the row's reason on a re-point", async () => {
      // Filing on a gedu's behalf states why, exactly as the gedu's own filing
      // does; the refusal is the function's own, raised before any row exists.
      const refusedDate = utcDayOffset(DB_NOW, 5);
      const refused = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: refusedDate,
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
      });
      expect(refused.error?.code).toBe(CHECK_VIOLATION);
      expect(refused.error?.message).toContain("filing one needs a reason");
      const { count } = await admin
        .from("session_substitution_requests")
        .select("id", { count: "exact", head: true })
        .eq("group_id", GROUP_A)
        .eq("session_date", refusedDate);
      expect(count).toBe(0);

      // A re-point is not a filing: the seat's request already says why, and an
      // omitted reason keeps it.
      const date = utcDayOffset(DB_NOW, 6);
      const id = await seedRequest({ date, substituteId: subId, reason: "sick" });
      const { data, error } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: thirdId,
      });
      expect(error).toBeNull();
      const doc = substitutionRequestDocument.parse(data);
      expect(doc.id).toBe(id);
      expect(doc.substitute_id).toBe(thirdId);
      expect(doc.reason).toBe("sick");
    });

    it("fills an OPEN request rather than filing a second one", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const id = await seedRequest({ date });

      const { data, error } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
      });
      expect(error).toBeNull();
      expect(substitutionRequestDocument.parse(data).id).toBe(id);

      const { count } = await admin
        .from("session_substitution_requests")
        .select("id", { count: "exact", head: true })
        .eq("group_id", GROUP_A)
        .eq("session_date", date);
      expect(count).toBe(1);
    });

    it("RE-POINTS an existing substitution, and sweeps the displaced sub's own absence", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const first = await seedRequest({ date, substituteId: subId });
      // The seated sub files their own absence, which only makes sense while they
      // hold the seat.
      const chain = await seedRequest({ date, absent: subId });

      const { data, error } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: thirdId,
      });
      expect(error).toBeNull();

      const doc = substitutionRequestDocument.parse(data);
      expect(doc.id).toBe(first);
      expect(doc.substitute_id).toBe(thirdId);

      // SUB no longer holds a seat there, so their own request is withdrawn and
      // is stripped of any substitution it carried.
      const swept = await statusOf(chain);
      expect(swept?.status).toBe("withdrawn");
      expect(swept?.substitute_id).toBeNull();

      expect(await isExpected(thirdId, date)).toBe(true);
      expect(await isExpected(subId, date)).toBe(false);
    });

    it("does not overwrite the gedu's reason when the admin supplies none", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const { data: seeded } = await geduAuth.rpc("request_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_reason: "sick",
        p_reason_note: "a note",
      });
      expect(substitutionRequestDocument.parse(seeded).status).toBe("open");

      const { data } = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
      });
      const doc = substitutionRequestDocument.parse(data);
      expect(doc.reason).toBe("sick");
      expect(doc.reason_note).toBe("a note");
    });

    it("refuses a sub the guard turns down and an absent gedu who is not expected", async () => {
      const date = utcDayOffset(DB_NOW, 5);

      const notExpected = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_absent_gedu_id: subId,
        p_sub_gedu_id: thirdId,
        p_reason: "other",
      });
      expect(notExpected.error?.code).toBe(CHECK_VIOLATION);

      const selfSubstitution = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: date,
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: TEST_IDS.GEDU,
        p_reason: "other",
      });
      expect(selfSubstitution.error?.code).toBe(CHECK_VIOLATION);
    });

    it("clears a substitution back to open and withdraws the cleared sub's own request", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const first = await seedRequest({ date, substituteId: subId });
      const chain = await seedRequest({ date, absent: subId, substituteId: thirdId });

      const { data, error } = await adminAuth.rpc("clear_session_substitution", {
        p_request_id: first,
      });
      expect(error).toBeNull();

      const doc = substitutionRequestDocument.parse(data);
      expect(doc.status).toBe("open");
      expect(doc.substitute_id).toBeNull();

      // The fixpoint: SUB lost their seat, so SUB's own request goes — and with
      // it THIRD's substitution, which existed only to answer it.
      const swept = await statusOf(chain);
      expect(swept?.status).toBe("withdrawn");
      expect(swept?.substitute_id).toBeNull();
      expect(await isExpected(thirdId, date)).toBe(false);
      expect(await isExpected(subId, date)).toBe(false);
      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(false);
    });

    it("refuses to clear a request that has no substitution", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      const { error } = await adminAuth.rpc("clear_session_substitution", {
        p_request_id: id,
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("withdraws a request as admin and unwinds the substitution", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const first = await seedRequest({ date, substituteId: subId });
      const chain = await seedRequest({ date, absent: subId });

      const { data, error } = await adminAuth.rpc(
        "withdraw_session_substitution_request_as_admin",
        { p_request_id: first },
      );
      expect(error).toBeNull();

      const doc = substitutionRequestDocument.parse(data);
      expect(doc.status).toBe("withdrawn");
      expect(doc.substitute_id).toBeNull();

      expect((await statusOf(chain))?.status).toBe("withdrawn");
      // The absence is off, so the assigned gedu is expected again.
      expect(await isExpected(TEST_IDS.GEDU, date)).toBe(true);
    });

    it("refuses to withdraw an already-withdrawn request", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await admin
        .from("session_substitution_requests")
        .update({ status: "withdrawn" })
        .eq("id", id);

      const { error } = await adminAuth.rpc(
        "withdraw_session_substitution_request_as_admin",
        { p_request_id: id },
      );
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("leaves a request whose requester is still ASSIGNED alone", async () => {
      // The sweep withdraws a request whose requester holds no seat. The
      // assigned gedu always holds one, so their own request survives every
      // cascade — which is what stops a clear from cancelling the absence.
      const date = utcDayOffset(DB_NOW, 5);
      const id = await seedRequest({ date, substituteId: subId });
      await adminAuth.rpc("clear_session_substitution", { p_request_id: id });
      expect((await statusOf(id))?.status).toBe("open");
    });
  });

  // -------------------------------------------------------------------------
  // 9. The widened reads
  // -------------------------------------------------------------------------

  describe("the documents the surfaces read", () => {
    it("the gedu feed carries the group's gedus with roles and its non-withdrawn substitutions", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      const open = await seedRequest({ date });
      const gone = await seedRequest({ date: utcDayOffset(DB_NOW, 6) });
      await admin
        .from("session_substitution_requests")
        .update({ status: "withdrawn" })
        .eq("id", gone);

      const { data, error } = await geduAuth.rpc("get_gedu_group_feed", {
        p_group_id: GROUP_A,
      });
      expect(error).toBeNull();

      const halves = geduFeedSubstitutionHalves.parse(data);
      expect(halves.gedus).toEqual([
        {
          id: TEST_IDS.GEDU,
          first_name: expect.any(String),
          role: "primary",
          started_at: expect.any(String),
          ended_at: null,
        },
      ]);
      expect(halves.substitutions.map((substitution) => substitution.id)).toEqual([open]);
      // The requester sees their own offer count and no reason.
      expect(halves.substitutions[0].is_requester).toBe(true);
      expect(halves.substitutions[0].offer_count).toBe(0);
      expect(halves.substitutions[0].reason).toBeNull();
    });

    it("the gedu feed gives an ADMIN caller the reason and withholds it from a colleague", async () => {
      // Today, so the substitute's window is open: the feed is behind the
      // group-wide gate, and that opens 48 hours before the session starts. A
      // run straddling midnight leaves the row dated yesterday, still inside it.
      const date = utcDayOffset(DB_NOW, 0);
      await seedRequest({ date, substituteId: subId });
      await admin
        .from("session_substitution_requests")
        .update({ reason: "sick", reason_note: "private" })
        .eq("group_id", GROUP_A)
        .eq("session_date", date);

      const asAdmin = await adminAuth.rpc("get_gedu_group_feed", {
        p_group_id: GROUP_A,
      });
      expect(asAdmin.error).toBeNull();
      const adminSubstitutions = geduFeedSubstitutionHalves.parse(asAdmin.data).substitutions;
      expect(adminSubstitutions[0].reason).toBe("sick");
      expect(adminSubstitutions[0].reason_note).toBe("private");
      expect(adminSubstitutions[0].offer_count).toBe(0);

      // The SUBSTITUTE is a colleague on this document, not the requester.
      const asSub = await subAuth.rpc("get_gedu_group_feed", {
        p_group_id: GROUP_A,
      });
      expect(asSub.error).toBeNull();
      const substitutionsAsSub = geduFeedSubstitutionHalves.parse(asSub.data).substitutions;
      expect(substitutionsAsSub[0].reason).toBeNull();
      expect(substitutionsAsSub[0].is_requester).toBe(false);
      expect(substitutionsAsSub[0].offer_count).toBeNull();

      // …and STILL NAMES WHO IS AWAY, to the colleague as much as to the admin.
      // This is the one document that reveals the requester to a non-admin, and
      // it is the line the pool's anonymity is not about: the workspace is
      // reached only by staff on the group, and the session card says "X is
      // away, Y is substituting". Withholding the name here would leave the
      // staffing line undrawable — which is exactly what happened when the
      // concealment was first written against the admin flag alone.
      expect(substitutionsAsSub[0].requested_by).toBe(TEST_IDS.GEDU);
      expect(substitutionsAsSub[0].requested_by_first_name).toBeTruthy();
      expect(adminSubstitutions[0].requested_by).toBe(TEST_IDS.GEDU);
    });

    it("the admin product-session document carries roles and substitutions per group", async () => {
      const date = utcDayOffset(DB_NOW, 5);
      await seedRequest({ date });

      const { data, error } = await adminAuth.rpc("get_admin_product_sessions", {
        p_product_id: PRODUCT,
      });
      expect(error).toBeNull();

      const groups = z
        .object({
          groups: z.array(
            z.object({
              id: z.string(),
              gedus: z.array(
                z.object({
                  id: z.string(),
                  first_name: z.string().nullable(),
                  role: z.enum(Constants.public.Enums.gedu_assignment_role),
                }),
              ),
              substitutions: z.array(substitutionRequestDocument),
            }),
          ),
        })
        .parse(data).groups;

      const a = groups.find((group) => group.id === GROUP_A);
      const b = groups.find((group) => group.id === GROUP_B);
      expect(a?.gedus.map((gedu) => gedu.role)).toEqual(["primary"]);
      expect(a?.substitutions.length).toBe(1);
      // Admin-only end to end, so the reason travels here unconditionally.
      expect(a?.substitutions[0].offer_count).toBe(0);
      expect(b?.gedus).toEqual([]);
      expect(b?.substitutions).toEqual([]);
    });

    it("the admin queue carries the open request with its offers", async () => {
      const date = utcDayOffset(DB_NOW, 7);
      const id = await seedRequest({ date });
      await admin
        .from("session_substitution_requests")
        .update({ reason: "sick", reason_note: "flu" })
        .eq("id", id);
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });

      const { data, error } = await adminAuth.rpc(
        "get_admin_substitution_requests",
      );
      expect(error).toBeNull();

      const mine = adminSubstitutionRequests
        .parse(data)
        .find((row) => row.id === id);
      expect(mine).toBeDefined();
      // An open row keeps the document's one shape: the substitute and approver
      // keys are present and null.
      expect(mine?.status).toBe("open");
      expect(mine?.substitute_id).toBeNull();
      expect(mine?.approved_by).toBeNull();
      expect(mine?.group_name).toBe("Cohort A");
      expect(mine?.reason).toBe("sick");
      expect(mine?.reason_note).toBe("flu");
      // The pool's anonymity is a gedu-facing rule and does not reach here: an
      // admin document names who is away, because it carries the reason already.
      expect(mine?.requested_by).toBe(TEST_IDS.GEDU);
      expect(mine?.requested_by_first_name).toBeTruthy();
      expect(mine?.product.translations.length).toBeGreaterThan(0);
      // The product shell carries the schedule slots beside the timezone, which
      // is the pair a client resolves the session's clock face from — the page
      // states a time, not only a day, and sorts by the instant it computes
      // from them. Seeded as one 10:00 slot of an hour on every weekday, so the
      // request's own date is necessarily projected and the row is never the
      // orphan.
      expect(mine?.product.schedule_slots.length).toBe(7);
      expect(
        mine?.product.schedule_slots.every(
          (slot) => slot.start_time === "10:00:00" && slot.duration_minutes === 60,
        ),
      ).toBe(true);
      expect(
        mine?.product.schedule_slots
          .map((slot) => slot.weekday)
          .sort((a, b) => a - b),
      ).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(mine?.offers.length).toBe(1);
      expect(mine?.offers[0].gedu_id).toBe(subId);
      // A decline is beside the offers, never among them.
      expect(mine?.declines).toEqual([]);
      await thirdAuth.rpc("decline_session_substitution", { p_request_id: id });
      const again = adminSubstitutionRequests
        .parse((await adminAuth.rpc("get_admin_substitution_requests")).data)
        .find((row) => row.id === id);
      expect(again?.offers.map((offer) => offer.gedu_id)).toEqual([subId]);
      expect(again?.declines.map((decline) => decline.gedu_id)).toEqual([thirdId]);
      expect(again?.declines[0].first_name).toBe("Kolme");
    });

    /**
     * The pool, the admin page and the sub's own card describe the session
     * through one database function, so they cannot disagree about it — and the
     * admin page, whose shell once carried no venue, says where an in-person
     * session is exactly as the pool does.
     */
    it("every surface describes the session through the one shell, venue and language included", async () => {
      const open = await seedRequest({ groupId: GROUP_SITE, date: utcDayOffset(DB_NOW, 7) });
      await seedRequest({
        groupId: GROUP_SITE,
        date: utcDayOffset(DB_NOW, 8),
        substituteId: subId,
      });

      const queue = await adminAuth.rpc("get_admin_substitution_requests");
      expect(queue.error).toBeNull();
      const office = adminSubstitutionRequests
        .parse(queue.data)
        .find((row) => row.id === open);
      expect(office?.product).toMatchObject({
        id: SITE_PRODUCT,
        delivery_mode: "in_person",
        site_name: "Substitution Hall",
        topic: "minecraft_java",
        spoken_language_code: "en",
      });

      const pool = await subAuth.rpc("get_open_substitution_requests");
      expect(pool.error).toBeNull();
      const volunteer = openSubstitutionRequests
        .parse(pool.data)
        .find((row) => row.request_id === open);
      expect(volunteer?.product).toEqual(office?.product);

      const seats = await subAuth.rpc("get_my_assigned_products");
      expect(seats.error).toBeNull();
      const card = myAssignedProductRows
        .parse(seats.data)
        .find((row) => row.group_id === GROUP_SITE && row.kind === "substitution");
      expect(card?.product).toEqual(office?.product);
    });

    /**
     * The offer carries a name and the two ids, and **nothing about the
     * offerer's standing** — no certified flag, no criminal-record stamp.
     *
     * An uncertified gedu cannot hold an offer (the may-substitute predicate
     * guards every path that creates one), so a certification flag stated
     * something true by construction; and an extract date is children's-safety
     * data about a contractor, which must not be emitted to a surface that does
     * not act on it. Asserted on the parsed keys rather than on the schema,
     * because a strict schema would refuse the *document* while what this is
     * about is the RPC not putting the field on the wire.
     */
    it("an offer and a decline carry no certification or criminal-record data", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 7) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      await thirdAuth.rpc("decline_session_substitution", { p_request_id: id });

      const { data } = await adminAuth.rpc("get_admin_substitution_requests");
      const answers = z.array(z.record(z.string(), z.unknown()));
      const raw = z
        .array(z.object({ id: z.string(), offers: answers, declines: answers }))
        .parse(data)
        .find((row) => row.id === id);

      expect(raw?.offers.length).toBe(1);
      expect(Object.keys(raw?.offers[0] ?? {}).sort()).toEqual([
        "first_name",
        "gedu_id",
        "id",
        "last_name",
        "responded_at",
      ]);
      expect(raw?.declines.length).toBe(1);
      expect(Object.keys(raw?.declines[0] ?? {}).sort()).toEqual([
        "first_name",
        "gedu_id",
        "last_name",
        "responded_at",
      ]);
    });

    it("the admin queue drops an open request whose date has passed", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, -7) });
      const { data } = await adminAuth.rpc("get_admin_substitution_requests");
      // Unfilled is a derived state of an open request, so the row simply stops
      // being offered — nothing sweeps and no clock runs.
      expect(
        adminSubstitutionRequests.parse(data).map((row) => row.id),
      ).not.toContain(id);
    });

    /**
     * The read answers open AND substituted requests — the page's two sections
     * — and never a withdrawn one, which is history the group's own page
     * carries. A substituted row names its substitute and the admin who seated
     * them, which is what an admin reads to check whom they picked, and carries
     * no offers: the approval answered them.
     */
    it("the admin document carries an upcoming substituted request with its substitute and approver, and no withdrawn one", async () => {
      const substituted = await seedRequest({
        date: utcDayOffset(DB_NOW, 5),
        substituteId: subId,
      });
      const withdrawn = await seedRequest({
        date: utcDayOffset(DB_NOW, 6),
        absent: thirdId,
        status: "withdrawn",
      });

      const { data, error } = await adminAuth.rpc(
        "get_admin_substitution_requests",
      );
      expect(error).toBeNull();
      const rows = adminSubstitutionRequests.parse(data);

      expect(rows.map((row) => row.id)).not.toContain(withdrawn);

      const mine = rows.find((row) => row.id === substituted);
      expect(mine?.status).toBe("substituted");
      if (mine?.status !== "substituted") return;
      expect(mine.substitute_id).toBe(subId);
      expect(mine.substitute_first_name).toBeTruthy();
      expect(mine.approved_by).toBe(TEST_IDS.ADMIN);
      expect(mine.approved_by_first_name).toBeTruthy();
      expect(mine.approved_at).toBeTruthy();
      expect(mine.requested_by).toBe(TEST_IDS.GEDU);
      expect(mine.offers).toEqual([]);
      expect(mine.declines).toEqual([]);
    });

    it("the admin document drops a substituted request whose date has passed", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, -7), substituteId: subId });
      const { data } = await adminAuth.rpc("get_admin_substitution_requests");
      // A past substitution is history the group's own page carries.
      expect(
        adminSubstitutionRequests.parse(data).map((row) => row.id),
      ).not.toContain(id);
    });

    it("get_my_assigned_products discriminates a substitution row from an assignment row", async () => {
      const date = utcDayOffset(DB_NOW, -3);
      await seedRequest({ date, substituteId: subId });

      // Scoped to this file's own product throughout: CI runs the db files in
      // parallel workers against ONE database, and several of them assign the
      // seeded gedu to fixtures of their own, so a whole-result claim about that
      // account would be a claim about whatever else happens to be running.
      const mine = await geduAuth.rpc("get_my_assigned_products");
      expect(mine.error).toBeNull();
      expect(
        myAssignedProductRows
          .parse(mine.data)
          .filter((row) => row.product.id === PRODUCT)
          .map((row) => ({ kind: row.kind, substitution_date: row.substitution_date })),
      ).toEqual([{ kind: "assignment", substitution_date: null }]);

      const theirs = await subAuth.rpc("get_my_assigned_products");
      expect(theirs.error).toBeNull();
      expect(
        myAssignedProductRows
          .parse(theirs.data)
          .filter((row) => row.group_id === GROUP_A),
      ).toEqual([
        expect.objectContaining({
          kind: "substitution",
          substitution_date: date,
          group_id: GROUP_A,
          product: expect.objectContaining({ id: PRODUCT }),
        }),
      ]);
    });

    it("get_my_assigned_products drops a substitution whose window has closed", async () => {
      await seedRequest({ date: utcDayOffset(DB_NOW, -20), substituteId: subId });
      const { data, error } = await subAuth.rpc("get_my_assigned_products");
      expect(error).toBeNull();
      expect((data ?? []).filter((row) => row.group_id === GROUP_A)).toEqual([]);
    });

    it("the summaries carry a substitution row for the substitution date and stop counting the absent gedu's", async () => {
      const date = utcDayOffset(DB_NOW, -3);
      const epoch = utcDayOffset(DB_NOW, -3);

      // The claim is made in ABSOLUTE terms rather than as a before/after
      // difference, and that is what keeps it off a clock: the product has a slot
      // on every weekday, so an occurrence's end instant passes once a day, and a
      // difference measured across that instant would be one out. Absences are
      // filed on EVERY date the epoch admits — today-3, today-2, today-1 and
      // today — so the count is exactly zero whether or not today's occurrence
      // has finished yet.
      const before = await geduAuth.rpc("get_my_gedu_assignment_summaries", {
        p_epoch_date: epoch,
      });
      expect(before.error).toBeNull();
      const baseline = assignmentSummaries
        .parse(before.data)
        .find((row) => row.group_id === GROUP_A);
      expect(baseline?.kind).toBe("assignment");
      expect(baseline?.substitution_date).toBeNull();
      // Three finished occurrences at least, and possibly today's fourth.
      expect(baseline?.attention_count).toBeGreaterThanOrEqual(3);

      await seedRequest({ date, substituteId: subId });
      for (const other of [utcDayOffset(DB_NOW, -2), utcDayOffset(DB_NOW, -1), utcDayOffset(DB_NOW, 0)]) {
        await seedRequest({ date: other });
      }

      const after = await geduAuth.rpc("get_my_gedu_assignment_summaries", {
        p_epoch_date: epoch,
      });
      const reduced = assignmentSummaries
        .parse(after.data)
        .find((row) => row.group_id === GROUP_A);
      // Every date they are absent on is not their work, so nothing is left.
      expect(reduced?.attention_count).toBe(0);

      const theirs = await subAuth.rpc("get_my_gedu_assignment_summaries", {
        p_epoch_date: epoch,
      });
      expect(theirs.error).toBeNull();
      const substitution = assignmentSummaries
        .parse(theirs.data)
        .filter((row) => row.group_id === GROUP_A);
      expect(substitution.length).toBe(1);
      expect(substitution[0].kind).toBe("substitution");
      expect(substitution[0].substitution_date).toBe(date);
      // One date's worth of work, not the group's whole history.
      expect(substitution[0].attention_count).toBe(1);
    });

    it("the product-groups snapshot carries each pill's role", async () => {
      await seedAssignment(admin, {
        groupId: GROUP_B,
        geduId: subId,
        productId: PRODUCT,
        role: "assistant",
      });

      const { data, error } = await adminAuth.rpc(
        "get_product_groups_with_details",
        { p_product_id: PRODUCT },
      );
      expect(error).toBeNull();

      const groups = z
        .object({
          groups: z.array(
            z.object({
              id: z.string(),
              gedus: z.array(
                z.object({
                  id: z.string(),
                  role: z.enum(Constants.public.Enums.gedu_assignment_role),
                }),
              ),
            }),
          ),
        })
        .parse(data).groups;

      expect(
        groups.find((group) => group.id === GROUP_A)?.gedus[0]?.role,
      ).toBe("primary");
      expect(
        groups.find((group) => group.id === GROUP_B)?.gedus[0]?.role,
      ).toBe("assistant");
    });
  });

  // -------------------------------------------------------------------------
  // 9b. Answering from Discord, approving from Slack
  // -------------------------------------------------------------------------

  /**
   * The bot and the Slack app reach the very bodies the web does, through
   * wrappers granted to the service role alone: an answer as the gedu a Discord
   * user acts as, an approval as the admin a Slack user is linked to. What is
   * proved here is that each wrapper reaches its body, surfaces its refusals
   * unchanged, and refuses a caller with no link — the bodies' own rules are
   * the cases above.
   *
   * The Slack admin is minted rather than the seeded one, because
   * slack-link.test.ts wipes the seeded admin's link before each of its cases.
   */
  describe("answering from Discord and approving from Slack", () => {
    const NOT_LINKED_DISCORD = "P0031";
    const NOT_LINKED_SLACK = "P0034";
    /** Discord ids no other suite uses. */
    const DISCORD_SUB = "920000000000000001";
    const DISCORD_NOBODY = "920000000000000002";
    /** Slack ids no other suite uses. */
    const SLACK_ADMIN = "USUBTESTADMIN";
    const SLACK_GEDU = "USUBTESTGEDU";
    const SLACK_NOBODY = "USUBTESTNOBODY";
    const SLACK_TEAM = "TSUBTEST";

    let anon: SupabaseClient<Database>;
    let slackAdminId = "";

    beforeAll(async () => {
      anon = createAnonTestClient();
      const email = `substitution-slack-admin-${uniqueSuffix()}@test.local`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: "testpassword123",
        email_confirm: true,
        user_metadata: { first_name: "Slack", last_name: "Admin", locale: "en" },
      });
      expect(error).toBeNull();
      slackAdminId = data.user?.id ?? "";
      expect(slackAdminId).toBeTruthy();
      await admin.from("profiles").update({ role: "admin" }).eq("id", slackAdminId);
      await admin.from("customer_profiles").delete().eq("user_id", slackAdminId);

      const { error: discordError } = await admin.from("discord_links").upsert({
        profile_id: subId,
        discord_user_id: DISCORD_SUB,
        discord_username: "saku",
      });
      expect(discordError).toBeNull();
      const { error: slackError } = await admin.from("slack_links").upsert([
        {
          profile_id: slackAdminId,
          slack_user_id: SLACK_ADMIN,
          slack_team_id: SLACK_TEAM,
          slack_username: "slack.admin",
        },
        // A Slack user linked to a gedu account: linking is the admin's alone
        // through the RPC, so the row is written here to prove the wrapper asks
        // the role, not merely the link.
        {
          profile_id: thirdId,
          slack_user_id: SLACK_GEDU,
          slack_team_id: SLACK_TEAM,
          slack_username: "kolme",
        },
      ]);
      expect(slackError).toBeNull();
    });

    afterAll(async () => {
      await admin.from("discord_links").delete().eq("profile_id", subId);
      await admin.from("slack_links").delete().in("profile_id", [slackAdminId, thirdId]);
      // A substituted request names its approver, and the approver's profile
      // going would null approved_by against the state check — so the rows go
      // first.
      await admin.from("session_substitution_requests").delete().in("group_id", ALL_GROUPS);
      await admin.auth.admin.deleteUser(slackAdminId);
    });

    it("offers and declines as the gedu the Discord user acts as", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });

      const offered = await admin.rpc("offer_session_substitution_for_discord_user", {
        p_discord_user_id: DISCORD_SUB,
        p_request_id: id,
      });
      expect(offered.error).toBeNull();
      const doc = anonymousSubstitutionRequestDocument.parse(offered.data);
      expect(doc.id).toBe(id);
      expect(doc.requested_by).toBeNull();
      expect(await answersOn(id)).toEqual([{ gedu_id: subId, response: "offer" }]);

      const declined = await admin.rpc("decline_session_substitution_for_discord_user", {
        p_discord_user_id: DISCORD_SUB,
        p_request_id: id,
      });
      expect(declined.error).toBeNull();
      expect(await answersOn(id)).toEqual([{ gedu_id: subId, response: "decline" }]);
    });

    it("refuses a Discord user nobody has linked, and writes nothing", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      for (const name of [
        "offer_session_substitution_for_discord_user",
        "decline_session_substitution_for_discord_user",
      ] as const) {
        const { error } = await admin.rpc(name, {
          p_discord_user_id: DISCORD_NOBODY,
          p_request_id: id,
        });
        expect(error?.code).toBe(NOT_LINKED_DISCORD);
      }
      expect(await answersOn(id)).toEqual([]);
    });

    it("surfaces the answer's own refusals unchanged", async () => {
      const past = await seedRequest({ date: utcDayOffset(DB_NOW, -5) });
      const pastOffer = await admin.rpc("offer_session_substitution_for_discord_user", {
        p_discord_user_id: DISCORD_SUB,
        p_request_id: past,
      });
      expect(pastOffer.error?.code).toBe(CHECK_VIOLATION);
      expect(pastOffer.error?.message).toContain("is in the past");

      await admin.from("profiles").update({ spoken_languages: [] }).eq("id", subId);
      const current = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      const unspoken = await admin.rpc("offer_session_substitution_for_discord_user", {
        p_discord_user_id: DISCORD_SUB,
        p_request_id: current,
      });
      expect(unspoken.error?.code).toBe(FORBIDDEN);
      expect(unspoken.error?.message).toContain("does not speak the language");
    });

    it("approves an offer as the admin the Slack user is linked to", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      const offer = await answerRow(id, subId);

      const { data, error } = await admin.rpc(
        "approve_session_substitution_offer_for_slack_user",
        { p_slack_user_id: SLACK_ADMIN, p_offer_id: offer?.id ?? "" },
      );
      expect(error).toBeNull();
      const doc = substitutionRequestDocument.parse(data);
      expect(doc.status).toBe("substituted");
      expect(doc.substitute_id).toBe(subId);
      // The admin document: the reason travels, as on the web.
      expect(doc.requested_by).toBe(TEST_IDS.GEDU);

      const { data: row } = await admin
        .from("session_substitution_requests")
        .select("approved_by")
        .eq("id", id)
        .single();
      expect(row?.approved_by).toBe(slackAdminId);
    });

    it("refuses a Slack user with no admin link — none at all, or one to a gedu account — and approves nothing", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("offer_session_substitution", { p_request_id: id });
      const offer = await answerRow(id, subId);

      for (const slackUserId of [SLACK_NOBODY, SLACK_GEDU]) {
        const { error } = await admin.rpc(
          "approve_session_substitution_offer_for_slack_user",
          { p_slack_user_id: slackUserId, p_offer_id: offer?.id ?? "" },
        );
        expect(error?.code).toBe(NOT_LINKED_SLACK);
        expect(error?.message).toBe("SLACK_ADMIN_NOT_LINKED");
      }
      expect((await statusOf(id))?.status).toBe("open");
    });

    it("surfaces the approval's own refusals unchanged", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      await subAuth.rpc("decline_session_substitution", { p_request_id: id });
      const declined = await answerRow(id, subId);

      const { error } = await admin.rpc(
        "approve_session_substitution_offer_for_slack_user",
        { p_slack_user_id: SLACK_ADMIN, p_offer_id: declined?.id ?? "" },
      );
      expect(error?.code).toBe("P0002");
      expect((await statusOf(id))?.status).toBe("open");
    });

    /**
     * A call refused at the grant: Postgres answers `permission denied for
     * function`, which shares 42501 with the guard primitives' refusal, so the
     * message is what proves the body never ran.
     */
    function expectDeniedAtTheGrant(error: { code?: string; message?: string } | null) {
      expect(error?.code).toBe(FORBIDDEN);
      expect(error?.message).toContain("permission denied for function");
    }

    it("the wrappers are closed to signed-in and anonymous callers", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      const wrappers = [
        [
          "offer_session_substitution_for_discord_user",
          { p_discord_user_id: DISCORD_SUB, p_request_id: id },
        ],
        [
          "decline_session_substitution_for_discord_user",
          { p_discord_user_id: DISCORD_SUB, p_request_id: id },
        ],
        [
          "approve_session_substitution_offer_for_slack_user",
          { p_slack_user_id: SLACK_ADMIN, p_offer_id: id },
        ],
      ] as const;
      for (const [name, args] of wrappers) {
        for (const client of [subAuth, adminAuth, anon]) {
          expectDeniedAtTheGrant((await client.rpc(name, args)).error);
        }
      }
      expect(await answersOn(id)).toEqual([]);
    });

    it("the bodies behind them are closed to every API role, the service role included", async () => {
      const id = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      const internals = [
        [
          "respond_to_session_substitution",
          { p_gedu_id: subId, p_request_id: id, p_response: "offer" },
        ],
        ["approve_substitution_offer_as", { p_admin_id: slackAdminId, p_offer_id: id }],
        ["require_slack_linked_admin", { p_slack_user_id: SLACK_ADMIN }],
        ["discord_acting_gedu", { p_discord_user_id: DISCORD_SUB }],
      ] as const;
      for (const [name, args] of internals) {
        for (const client of [subAuth, adminAuth, anon, admin]) {
          expectDeniedAtTheGrant((await client.rpc(name, args)).error);
        }
      }
      expect(await answersOn(id)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // 10. Roles through the assignment writer
  // -------------------------------------------------------------------------

  describe("apply_group_changes and the role column", () => {
    /** Every period of one gedu on one group, oldest first. */
    async function periodsOf(gedu: string, group: string) {
      const { data, error } = await admin
        .from("gedu_group_assignments")
        .select("role, started_at, ended_at")
        .eq("group_id", group)
        .eq("gedu_id", gedu)
        .order("started_at");
      expect(error).toBeNull();
      return data ?? [];
    }

    it("a role change ends the period and starts one in the new role", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT,
        p_gedu_assignments_added: [
          { groupId: GROUP_A, geduId: TEST_IDS.GEDU, role: "assistant" },
        ],
      });
      expect(error).toBeNull();

      const periods = await periodsOf(TEST_IDS.GEDU, GROUP_A);
      expect(periods.map((period) => period.role)).toEqual(["primary", "assistant"]);
      expect(Date.parse(periods[0].ended_at ?? "")).toBe(
        Date.parse(periods[1].started_at),
      );
      expect(periods[1].ended_at).toBeNull();

      // A past date keeps the role it was taught in, a future one takes the
      // new role: an admin seating a sub on each snapshots that role.
      const past = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, -5),
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
        p_reason: "sick",
      });
      expect(past.error).toBeNull();
      expect(substitutionRequestDocument.parse(past.data).role).toBe("primary");

      const future = await adminAuth.rpc("set_session_substitution", {
        p_group_id: GROUP_A,
        p_session_date: utcDayOffset(DB_NOW, 5),
        p_absent_gedu_id: TEST_IDS.GEDU,
        p_sub_gedu_id: subId,
        p_reason: "sick",
      });
      expect(future.error).toBeNull();
      expect(substitutionRequestDocument.parse(future.data).role).toBe("assistant");

      await restoreFixtureAssignment();
    });

    it("re-stating the role a gedu already holds changes nothing", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT,
        p_gedu_assignments_added: [
          { groupId: GROUP_A, geduId: TEST_IDS.GEDU, role: "primary" },
        ],
      });
      expect(error).toBeNull();

      const periods = await periodsOf(TEST_IDS.GEDU, GROUP_A);
      expect(periods).toHaveLength(1);
      expect(periods[0].ended_at).toBeNull();
    });

    it("defaults an omitted role to primary", async () => {
      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT,
        p_gedu_assignments_added: [{ groupId: GROUP_B, geduId: subId }],
      });
      expect(error).toBeNull();

      const { data } = await admin
        .from("gedu_group_assignments")
        .select("role")
        .eq("group_id", GROUP_B)
        .eq("gedu_id", subId)
        .single();
      expect(data?.role).toBe("primary");
    });

    it("a REMOVAL withdraws the future requests it orphans and keeps the past ones", async () => {
      // Removing a gedu from a group unseats them from every session starting
      // after the removal without touching a substitution row, so the requests
      // they left on those dates would wait for an admin to answer with a sub
      // for nobody. A session that already started still belongs to the period
      // that just ended, so its request, and the sub seated on it, stand.
      const open = await seedRequest({ date: utcDayOffset(DB_NOW, 5) });
      const substituted = await seedRequest({ date: utcDayOffset(DB_NOW, 6), substituteId: subId });
      const pastOpen = await seedRequest({ date: utcDayOffset(DB_NOW, -5) });
      const pastSubstituted = await seedRequest({ date: utcDayOffset(DB_NOW, -4), substituteId: subId });

      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT,
        p_gedu_assignments_removed: [
          { groupId: GROUP_A, geduId: TEST_IDS.GEDU },
        ],
      });
      expect(error).toBeNull();

      // Both future ones go, and the substituted one is emptied rather than
      // merely closed: a withdrawn row carries no sub, so invoicing finds no
      // phantom substitution for a session nobody was absent from.
      expect((await statusOf(open))?.status).toBe("withdrawn");
      const swept = await statusOf(substituted);
      expect(swept?.status).toBe("withdrawn");
      expect(swept?.substitute_id).toBeNull();
      expect(swept?.approved_by).toBeNull();
      expect(swept?.approved_at).toBeNull();

      expect((await statusOf(pastOpen))?.status).toBe("open");
      const kept = await statusOf(pastSubstituted);
      expect(kept?.status).toBe("substituted");
      expect(kept?.substitute_id).toBe(subId);

      // The period ended rather than disappearing.
      const periods = await periodsOf(TEST_IDS.GEDU, GROUP_A);
      expect(periods).toHaveLength(1);
      expect(periods[0].ended_at).not.toBeNull();

      await restoreFixtureAssignment();
    });

    it("sweeps by the derivation and not by the name in the removal", async () => {
      // The sweep is only correct if it is narrow. It withdraws every request on
      // the touched (group, date) whose requester no longer holds a seat — so a
      // colleague who is still assigned keeps their absence on the very same
      // date, and another group of the same product is not swept at all.
      const date = utcDayOffset(DB_NOW, 5);
      await seedAssignments(admin, [
        { groupId: GROUP_A, geduId: thirdId, productId: PRODUCT, role: "assistant" },
        { groupId: GROUP_B, geduId: subId, productId: PRODUCT },
      ]);

      const removed = await seedRequest({ date });
      const colleague = await seedRequest({ date, absent: thirdId });
      const otherGroup = await seedRequest({
        groupId: GROUP_B,
        date,
        absent: subId,
      });

      const { error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT,
        p_gedu_assignments_removed: [
          { groupId: GROUP_A, geduId: TEST_IDS.GEDU },
        ],
      });
      expect(error).toBeNull();

      expect((await statusOf(removed))?.status).toBe("withdrawn");
      expect((await statusOf(colleague))?.status).toBe("open");
      expect((await statusOf(otherGroup))?.status).toBe("open");

      await restoreFixtureAssignment();
    });

    it("reads an added group's inline gedus with their roles", async () => {
      const { data, error } = await adminAuth.rpc("apply_group_changes", {
        p_product_id: PRODUCT,
        p_added_groups: [
          {
            tempId: "tmp-roles",
            name: "Substitution Roles",
            gedus: [{ geduId: subId, role: "assistant" }],
          },
        ],
      });
      expect(error).toBeNull();

      const rolesGroup = z
        .object({ tempMap: z.record(z.string(), z.string()) })
        .parse(data).tempMap["tmp-roles"];
      expect(rolesGroup).toBeTruthy();

      const { data: rows } = await admin
        .from("gedu_group_assignments")
        .select("gedu_id, role")
        .eq("group_id", rolesGroup);
      expect(rows).toEqual([{ gedu_id: subId, role: "assistant" }]);

      // Created inside the case, so removed inside it: the group these rows
      // hang off is not in ALL_GROUPS and the file's teardown would leave it.
      await admin.from("gedu_group_assignments").delete().eq("group_id", rolesGroup);
      await admin.from("product_groups").delete().eq("id", rolesGroup);
    });
  });

  // -------------------------------------------------------------------------
  // The session's instants, read from the plan
  // -------------------------------------------------------------------------

  describe("every substitution read carries its session's instants from the plan", () => {
    type Window = { starts_at: string | null; ends_at: string | null };

    /** The instants as ISO strings, whatever offset PostgREST rendered them in. */
    function asInstants(window: Window | undefined): Window | undefined {
      if (window === undefined) return undefined;
      return {
        starts_at: window.starts_at === null ? null : new Date(window.starts_at).toISOString(),
        ends_at: window.ends_at === null ? null : new Date(window.ends_at).toISOString(),
      };
    }

    /** The 10:00–11:00 UTC session every UTC club here has on `date`. */
    const planned = (date: string): Window => slotInstants(date);
    const none: Window = { starts_at: null, ends_at: null };

    it("gives the admin queue the planned window, and none for an orphan or a date past the term", async () => {
      const inTerm = utcDayOffset(DB_NOW, 3);
      const pastTerm = utcDayOffset(DB_NOW, 61);
      const orphan = middayDate(2);
      await seedRequest({ date: inTerm });
      await seedRequest({ date: pastTerm });
      await seedRequest({ groupId: GROUP_ORPHAN, date: orphan, absent: thirdId });
      await seedRequest({ groupId: GROUP_LATE, date: orphan, absent: thirdId });

      const { data, error } = await adminAuth.rpc("get_admin_substitution_requests");
      expect(error).toBeNull();
      const windows = new Map(
        adminSubstitutionRequests
          .parse(data)
          .map((row) => [`${row.group_id}:${row.session_date}`, asInstants(row)]),
      );
      expect(windows.get(`${GROUP_A}:${inTerm}`)).toEqual(planned(inTerm));
      // The term ends at utcDayOffset(DB_NOW, 60): the plan has no session after it.
      expect(windows.get(`${GROUP_A}:${pastTerm}`)).toEqual(none);
      // The weekday the twin's schedule skips: the row stays, with no instants.
      expect(windows.get(`${GROUP_ORPHAN}:${orphan}`)).toEqual(none);
      // The same date on the club that does meet then: its evening slot, an
      // hour long, in its own zone.
      const late = windows.get(`${GROUP_LATE}:${orphan}`);
      expect(late?.starts_at).not.toBeNull();
      expect(
        new Date(late?.ends_at ?? 0).getTime() - new Date(late?.starts_at ?? 0).getTime(),
      ).toBe(60 * 60_000);
    });

    it("gives the pool the planned window", async () => {
      const date = utcDayOffset(DB_NOW, 3);
      await seedRequest({ date });
      const { data, error } = await subAuth.rpc("get_open_substitution_requests");
      expect(error).toBeNull();
      const row = openSubstitutionRequests
        .parse(data)
        .find((request) => request.group_id === GROUP_A && request.session_date === date);
      expect(asInstants(row)).toEqual(planned(date));
    });

    it("gives the requester's own live requests the planned window, and none past the term", async () => {
      const inTerm = utcDayOffset(DB_NOW, 3);
      const pastTerm = utcDayOffset(DB_NOW, 61);
      await seedRequest({ date: inTerm });
      await seedRequest({ date: pastTerm });
      const { data, error } = await geduAuth.rpc("get_my_live_substitution_requests");
      expect(error).toBeNull();
      const byDate = new Map(
        liveSubstitutionRequests
          .parse(data)
          .filter((request) => request.group_id === GROUP_A)
          .map((request) => [request.session_date, asInstants(request)]),
      );
      expect(byDate.get(inTerm)).toEqual(planned(inTerm));
      expect(byDate.get(pastTerm)).toEqual(none);
    });

    it("gives the notification snapshot the planned window, and none for an orphan", async () => {
      const date = utcDayOffset(DB_NOW, 3);
      const plannedId = await seedRequest({ date });
      const orphanedId = await seedRequest({
        groupId: GROUP_ORPHAN,
        date: middayDate(2),
        absent: thirdId,
      });
      const read = async (id: string) => {
        const { data, error } = await admin.rpc("get_substitution_notification_snapshot", {
          p_request_id: id,
        });
        expect(error).toBeNull();
        return asInstants(substitutionNotificationSnapshot.parse(data).request);
      };
      expect(await read(plannedId)).toEqual(planned(date));
      expect(await read(orphanedId)).toEqual(none);
    });

    it("gives a substitution seat its session's window and no plan, and an orphan none", async () => {
      const date = utcDayOffset(DB_NOW, 3);
      await seedRequest({ date, substituteId: subId });
      await seedRequest({
        groupId: GROUP_ORPHAN,
        date: middayDate(2),
        absent: thirdId,
        substituteId: subId,
      });

      const { data, error } = await subAuth.rpc("get_my_assigned_products");
      expect(error).toBeNull();
      const seats = myAssignedProductRows
        .parse(data)
        .filter((row) => row.kind === "substitution");
      const seatWindow = (group: string) => {
        const seat = seats.find((row) => row.group_id === group);
        expect(seat).toBeDefined();
        return asInstants({
          starts_at: seat?.substitution_starts_at ?? null,
          ends_at: seat?.substitution_ends_at ?? null,
        });
      };
      expect(seatWindow(GROUP_A)).toEqual(planned(date));
      expect(seatWindow(GROUP_ORPHAN)).toEqual(none);
      // One afternoon, not a run: the seat carries no plan.
      expect(seats.every((row) => row.upcoming_sessions.length === 0)).toBe(true);
    });

    it("gives an assignment seat its group's plan from yesterday to the term's end, flagging only its group's cancellations", async () => {
      const cancelledHere = utcDayOffset(DB_NOW, 2);
      const cancelledOnSister = utcDayOffset(DB_NOW, 4);
      const { error: cancelError } = await admin.from("session_cancellations").insert([
        { group_id: GROUP_A, session_date: cancelledHere, cancelled_by: TEST_IDS.ADMIN },
        { group_id: GROUP_B, session_date: cancelledOnSister, cancelled_by: TEST_IDS.ADMIN },
      ]);
      expect(cancelError).toBeNull();
      try {
        const term = await admin.from("products").select("end_date").eq("id", PRODUCT).single();
        expect(term.error).toBeNull();
        const {
          result: { data, error },
          reads,
        } = await dbInterval(async () => geduAuth.rpc("get_my_assigned_products"));
        expect(error).toBeNull();
        const seat = myAssignedProductRows
          .parse(data)
          .find((row) => row.group_id === GROUP_A && row.kind === "assignment");
        const plan = seat?.upcoming_sessions ?? [];
        // A slot every day: every date from the day before the database's today
        // to the term's last day, one session each. Midnight can pass during
        // the call, so that today is either clock read's day.
        const opening = plan[0].date;
        expect(reads.map((read) => utcDayOffset(read, -1))).toContain(opening);
        expect(plan.map((session) => session.date)).toEqual(
          utcDatesThrough(opening, term.data!.end_date!),
        );
        expect(plan[0].startsAt.toISOString()).toBe(planned(opening).starts_at);
        expect(plan[0].endsAt.toISOString()).toBe(planned(opening).ends_at);
        // The sister group's cancellation is not this group's.
        expect(plan.filter((session) => session.cancelled).map((session) => session.date)).toEqual([
          cancelledHere,
        ]);
        expect(seat?.substitution_starts_at).toBeNull();
        expect(seat?.substitution_ends_at).toBeNull();
      } finally {
        await admin.from("session_cancellations").delete().in("group_id", [GROUP_A, GROUP_B]);
      }
    });
  });
});
