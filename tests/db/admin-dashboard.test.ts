import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAuthenticatedClient,
  createTestAccount,
  dbInterval,
  dbNow,
  utcDatesThrough,
  utcDayOffset,
  uniqueSuffix,
} from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  everyWeekday,
  deleteTestProducts,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";
import { addCalendarDays, addCalendarMonths } from "@/lib/calendar-date";
import {
  adminDashboardSnapshot,
  type AdminDashboardSnapshot,
} from "@/services/admin-dashboard/admin-dashboard.contracts";
import { seedAssignment } from "./assignment-helpers";

/**
 * `get_admin_dashboard` (`supabase/schema/functions/`) — the single JSONB
 * document behind the admin dashboard, parsed through the
 * `adminDashboardSnapshot` contract that the
 * service parses through in the browser. That parse is half the point of this
 * file: the schema is the wire contract's only definition, and CI is where it
 * meets real Postgres.
 *
 * The other half is the *rules* inside the document, none of which a schema can
 * see:
 *   - a stat that is NULL because it has no meaning for a role, versus 0
 *   - an uncertified gedu queued, and a gedu with no `gedu_profiles` row NOT
 *     queued (a data error is excluded, never silently read as uncertified)
 *   - a queued gedu's contract standing against the CURRENT version, where
 *     "accepted an older version" reads the same as "never accepted", either
 *     equally binding LANGUAGE of the current version counts, and a candidate
 *     holding both languages reports the first of the two signatures
 *   - the seven product issues, each flagged only in the situation it names — a
 *     gedu fee of *zero* is a volunteer session, not a missing fee, and the two
 *     municipality-only flags are false on every other product type
 *   - the two unstaffed-group arrays, which are disjoint: a group somebody is in
 *     is in the first, a group nobody is in is in the second, and a group
 *     somebody teaches is in neither. The cases below are what keep the two
 *     halves from collapsing into one
 *   - a live product with nothing wrong is absent from the queue entirely
 *   - a run that ended months ago is in neither product section
 *   - each schedule product's planned sessions, clipped to the window and to
 *     the term, each date naming the groups that cancelled it
 *   - each planned session's seat count, a trial's its own bookings and a
 *     club's the product's held seats
 *
 * **Every assertion is scoped to this file's own fixtures.** CI carries the
 * migrations' data *and* `seed.sql` *and* whatever other test files have seeded
 * in parallel, so "the queue has three entries" is a claim about the whole
 * platform and would be false for reasons that are not bugs. The document is
 * read once, after seeding, and each test looks up its own row in it.
 *
 * Product UUIDs 620-629, plus 80d-80f for the invoice-customer fixtures and
 * 880-884 for the plan fixtures (see the allocation registry in
 * product-helpers.ts).
 */

const P_UNASSIGNED = "00000000-0000-0000-0000-000000000620";
const P_VOLUNTEER = "00000000-0000-0000-0000-000000000621";
const GROUP_NO_GEDU = "00000000-0000-0000-0000-000000000622";
const P_WAITLIST = "00000000-0000-0000-0000-000000000623";
const P_MUNI = "00000000-0000-0000-0000-000000000624";
const P_CLEAN = "00000000-0000-0000-0000-000000000625";
/**
 * The product whose ONLY problem is an empty unstaffed group. Its fee is
 * set and it has no queue, so if it is in the attention list at all, it is there
 * for the one reason this fixture exists to prove.
 */
const P_EMPTY_GROUP = "00000000-0000-0000-0000-000000000626";
const GROUP_EMPTY = "00000000-0000-0000-0000-000000000627";
const P_ENDED = "00000000-0000-0000-0000-000000000628";
/**
 * A group on P_CLEAN with an educator assigned and nobody in it. It is what
 * keeps P_CLEAN clean *for a reason* — an empty group is excused by its
 * staffing and nothing else, so a fixture that left this one unassigned would
 * go on passing while saying nothing.
 */
const GROUP_STAFFED = "00000000-0000-0000-0000-000000000629";
/**
 * A municipality club whose fees are both set and which names no invoice
 * customer. Its presence in the queue is the missing buyer and nothing
 * else, which is what this fixture exists to prove.
 */
const P_MUNI_NO_CUSTOMER = "00000000-0000-0000-0000-00000000080d";
/**
 * The control: the same club with a buyer named. Everything else about it is
 * fine, so it must not be in the queue at all — without it, "the flag is true
 * here" would be provable and "the flag is what put it there" would not.
 */
const P_MUNI_INVOICEABLE = "00000000-0000-0000-0000-00000000080e";
/** The buyer the complete club names. */
const INVOICE_CUSTOMER = "00000000-0000-0000-0000-00000000080f";
/**
 * A number no other file uses. `fennoa_customer_no` is UNIQUE, which makes it
 * the one column where two files sharing a value collide on an insert rather
 * than on a primary key.
 */
const INVOICE_CUSTOMER_NUMBER = "F980F";

/**
 * The plan fixtures: a daily club whose term starts before the window and ends
 * inside it, with two groups so a date can be cancelled by one of them or by
 * both; and an open-ended daily club starting inside the window, which runs to
 * the window's far edge.
 */
const P_PLANNED = "00000000-0000-0000-0000-000000000880";
const GROUP_PLANNED_A = "00000000-0000-0000-0000-000000000881";
const GROUP_PLANNED_B = "00000000-0000-0000-0000-000000000882";
const P_PLANNED_OPEN = "00000000-0000-0000-0000-000000000883";
/**
 * A daily trial with one booking on each of two sessions, so a session's count
 * can be told from the product's: each booked session holds one seat, the
 * product two.
 */
const P_TRIAL = "00000000-0000-0000-0000-000000000884";

/**
 * A contract version this file adds so it can seed an acceptance of something
 * that is NOT current. Its `created_at` is the epoch, which is what keeps it
 * from becoming the current version for every other test running against the
 * same database — current is the greatest `created_at`, and nothing is older
 * than this. It carries a language suffix because every version string does
 * and its BASE is shape-impossible for the same reason the fixture ids
 * are: the whitelist holds document labels, and no document is labelled this.
 */
const OLD_CONTRACT_VERSION = "not-a-version-1970-0000/fi";
const OLD_CONTRACT_CREATED_AT = "1970-01-01T00:00:00Z";

/** The moments the seeded acceptances carry, chosen so none of them can tie. */
const SIGNED_CURRENT_AT = "2026-03-04T09:15:00Z";
const SIGNED_OTHER_LANGUAGE_AT = "2026-03-05T14:20:00Z";
/** The two signatures of the gedu who signed both texts — first, then second. */
const SIGNED_BOTH_FIRST_AT = "2026-02-01T08:00:00Z";
const SIGNED_BOTH_SECOND_AT = "2026-02-02T08:00:00Z";
const SIGNED_OLD_AT = "2025-05-06T11:30:00Z";

const ALL_PRODUCTS = [
  P_UNASSIGNED,
  P_VOLUNTEER,
  P_WAITLIST,
  P_MUNI,
  P_CLEAN,
  P_EMPTY_GROUP,
  P_ENDED,
  P_MUNI_NO_CUSTOMER,
  P_MUNI_INVOICEABLE,
  P_PLANNED,
  P_PLANNED_OPEN,
  P_TRIAL,
];

/**
 * The database's clock, read once before the setup: the fixtures' dates count
 * from it. Every fixture product runs in UTC, the helper's default.
 */
let DB_NOW: Date;
beforeAll(async () => {
  DB_NOW = await dbNow();
});

describe("get_admin_dashboard", () => {
  let admin: SupabaseClient<Database>;
  let adminUser: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  let snapshot: AdminDashboardSnapshot;
  /**
   * The database's clock on either side of the snapshot. Its schedule window
   * counts from the day it judged as today, which is either read's day: one
   * day unless midnight passed during the call.
   */
  let snapshotReads: Date[];

  /** The uncertified gedu that must appear in the queue. Has signed nothing. */
  let queuedGeduId: string | null = null;
  /** A gedu whose `gedu_profiles` row is missing — a data error, not a queue entry. */
  let orphanGeduId: string | null = null;
  /** Queued, and has accepted the language of the current version the ordering picks. */
  let signedGeduId: string | null = null;
  /** Queued, and has accepted the OTHER language of that same current version. */
  let otherLanguageGeduId: string | null = null;
  /** Queued, and has accepted BOTH languages of the current version. */
  let bothLanguagesGeduId: string | null = null;
  /** Queued, and has accepted only a version that is no longer current. */
  let staleGeduId: string | null = null;
  /** Certified, with a team profile marked ready and not yet public. */
  let certifiedWaitingGeduId: string | null = null;
  /** Uncertified, with a team profile marked ready and not yet public. */
  let uncertifiedWaitingGeduId: string | null = null;
  /** Certified, with a team profile that is already public. */
  let certifiedPublicGeduId: string | null = null;
  /** Certified, with a team profile saved but not marked ready. */
  let certifiedNotReadyGeduId: string | null = null;
  /** An admin whose own team profile is marked ready and not yet public. */
  let waitingAdminId: string | null = null;

  function attention(productId: string) {
    return snapshot.attention_products.find((p) => p.id === productId);
  }

  function scheduled(productId: string) {
    return snapshot.schedule_products.find((p) => p.id === productId);
  }

  function email(label: string): string {
    return `admin-dashboard-${label}-${uniqueSuffix()}@test.local`;
  }

  /**
   * A gedu account. Without its extension row when `withProfileRow` is false:
   * create_gedu always writes one, so the row is deleted afterwards to make
   * the broken account the queue has to exclude.
   */
  async function createGedu(
    label: string,
    withProfileRow: boolean,
    { certified = false }: { certified?: boolean } = {},
  ): Promise<string> {
    const userId = await createTestAccount({
      role: "gedu",
      email: email(label),
      firstName: "Dash",
      lastName: label,
      certified,
    });
    if (!withProfileRow) {
      const removed = await admin.from("gedu_profiles").delete().eq("user_id", userId);
      expect(removed.error).toBeNull();
    }
    return userId;
  }

  /**
   * A team profile in one of its three states. Seeded through the service-role
   * client: the writers' own rules are team-profiles.test.ts's job, and what is
   * under test here is which states the dashboard reads as waiting.
   */
  async function seedTeamProfile(
    userId: string,
    state: "not-ready" | "waiting" | "public",
  ) {
    const { error } = await admin.from("team_profiles").insert({
      user_id: userId,
      opted_in: state !== "not-ready",
      approved: state === "public",
      approval_decided_at: state === "public" ? "2020-01-01T00:00:00Z" : null,
    });
    expect(error).toBeNull();
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminUser = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);

    // --- products -----------------------------------------------------------
    //
    // Every one of them is uncapped and waitlist-free unless the case is about
    // seats, so a fixture built for one issue cannot accidentally raise another.
    await createTestProduct({
      id: P_UNASSIGNED,
      seatCount: null,
      waitlistEnabled: false,
    });
    await createTestProduct({
      id: P_VOLUNTEER,
      seatCount: null,
      waitlistEnabled: false,
    });
    await createTestProduct({
      id: P_WAITLIST,
      seatCount: 2,
      waitlistEnabled: true,
    });
    await createTestProduct({
      id: P_MUNI,
      productType: "municipality_club",
      billingMode: "external_contract",
      locationId: TEST_IDS.LOCATION_MUNICIPALITY,
      endDate: utcDayOffset(DB_NOW, 60),
      seatCount: null,
      waitlistEnabled: false,
    });
    await createTestProduct({
      id: P_CLEAN,
      seatCount: null,
      waitlistEnabled: false,
      startDate: utcDayOffset(DB_NOW, -7),
      endDate: utcDayOffset(DB_NOW, 60),
      slots: [{ weekday: 2, startTime: "17:00", durationMinutes: 90 }],
    });
    await createTestProduct({
      id: P_EMPTY_GROUP,
      seatCount: null,
      waitlistEnabled: false,
    });
    // Effectively over: the start and end are both in the past, so this one is
    // neither pending nor running, and its end date is far outside the window
    // the schedule keeps recent runs in.
    await createTestProduct({
      id: P_ENDED,
      seatCount: null,
      waitlistEnabled: false,
      startDate: utcDayOffset(DB_NOW, -200),
      endDate: utcDayOffset(DB_NOW, -100),
    });
    // The invoice-customer pair: two municipality clubs identical in
    // every respect the queue reads except the buyer. One cannot be both, which
    // is why there are two.
    for (const id of [P_MUNI_NO_CUSTOMER, P_MUNI_INVOICEABLE]) {
      await createTestProduct({
        id,
        productType: "municipality_club",
        billingMode: "external_contract",
        locationId: TEST_IDS.LOCATION_MUNICIPALITY,
        endDate: utcDayOffset(DB_NOW, 60),
        seatCount: null,
        waitlistEnabled: false,
      });
    }
    // The plan pair: a term clipped by the window at its start and by its own
    // end inside it, and an open-ended one the window's far edge clips. Both
    // meet every day at 10:00.
    const daily = everyWeekday("10:00", 60);
    await createTestProduct({
      id: P_PLANNED,
      seatCount: null,
      waitlistEnabled: false,
      startDate: utcDayOffset(DB_NOW, -40),
      endDate: utcDayOffset(DB_NOW, 20),
      slots: daily,
    });
    await createTestProduct({
      id: P_PLANNED_OPEN,
      seatCount: null,
      waitlistEnabled: false,
      startDate: utcDayOffset(DB_NOW, 5),
      slots: daily,
    });
    await createTestProduct({
      id: P_TRIAL,
      productType: "trial",
      billingMode: "free",
      seatCount: 4,
      waitlistEnabled: false,
      startDate: utcDayOffset(DB_NOW, -7),
      slots: daily,
    });

    // The buyer. Deleted by id AND by number first, because the number is
    // UNIQUE and a run that died before its teardown would otherwise leave a
    // row this insert collides with.
    await admin.from("invoice_customers").delete().eq("id", INVOICE_CUSTOMER);
    await admin
      .from("invoice_customers")
      .delete()
      .eq("fennoa_customer_no", INVOICE_CUSTOMER_NUMBER);
    const buyer = await admin.from("invoice_customers").insert({
      id: INVOICE_CUSTOMER,
      fennoa_customer_no: INVOICE_CUSTOMER_NUMBER,
      invoice_name: "Admin dashboard fixture customer",
      street: "Virastokuja 1",
      postal_code: "02070",
      city: "Espoo",
    });
    expect(buyer.error).toBeNull();

    const named = await admin
      .from("products")
      .update({ invoice_customer_id: INVOICE_CUSTOMER })
      .eq("id", P_MUNI_INVOICEABLE);
    expect(named.error).toBeNull();

    // Fees. A *set* fee is what makes the "missing fee" flag mean anything, and
    // zero is the case the flag must not fire on.
    const fees = await admin
      .from("products")
      .update({ primary_gedu_fee_cents: 0 })
      .eq("id", P_VOLUNTEER);
    expect(fees.error).toBeNull();

    for (const [id, cents] of [
      [P_WAITLIST, 5000],
      [P_MUNI, 4000],
      [P_CLEAN, 3000],
      [P_EMPTY_GROUP, 3500],
      [P_MUNI_NO_CUSTOMER, 4000],
      [P_MUNI_INVOICEABLE, 4000],
    ] as const) {
      const set = await admin
        .from("products")
        .update({ primary_gedu_fee_cents: cents })
        .eq("id", id);
      expect(set.error).toBeNull();
    }

    // The municipality fee on the invoice-customer pair. Both carry it, so the
    // only thing left that can differ between them is the buyer — which is what
    // makes "the customer is why it is in the queue" a fact about the flag
    // rather than about the fixture happening to be incomplete.
    const muniFees = await admin
      .from("products")
      .update({ municipality_fee_cents: 6000 })
      .in("id", [P_MUNI_NO_CUSTOMER, P_MUNI_INVOICEABLE]);
    expect(muniFees.error).toBeNull();

    // Names live in product_translations, one row per locale, and the RPC ships
    // the whole array — so every fixture needs at least one.
    const names = await admin.from("product_translations").insert(
      ALL_PRODUCTS.map((id) => ({
        product_id: id,
        locale: "en",
        name: `Admin dashboard fixture ${id.slice(-3)}`,
        short_description: "Fixture",
      })),
    );
    expect(names.error).toBeNull();

    // --- groups -------------------------------------------------------------
    //
    // Three, one per answer the pair of group arrays can give: a group with a
    // member and no educator, a group with neither, and a group with an educator
    // and no member. The third is the one that has to be there — it is what
    // makes "in neither array" a fact about the assignment rather than an
    // accident of the fixture being empty.
    const groups = await admin.from("product_groups").insert([
      { id: GROUP_NO_GEDU, product_id: P_VOLUNTEER, name: "Orphaned group" },
      { id: GROUP_EMPTY, product_id: P_EMPTY_GROUP, name: "Empty group" },
      { id: GROUP_STAFFED, product_id: P_CLEAN, name: "Staffed empty group" },
    ]);
    expect(groups.error).toBeNull();

    await seedAssignment(admin, { groupId: GROUP_STAFFED, geduId: TEST_IDS.GEDU, productId: P_CLEAN });
    // The two unstaffed groups each held a gedu once. An ended period staffs
    // nothing now, so both still read as unstaffed below.
    await seedAssignment(admin, {
      groupId: GROUP_NO_GEDU,
      geduId: TEST_IDS.GEDU,
      productId: P_VOLUNTEER,
      endedAt: "2001-01-01T00:00:00Z",
    });
    await seedAssignment(admin, {
      groupId: GROUP_EMPTY,
      geduId: TEST_IDS.GEDU,
      productId: P_EMPTY_GROUP,
      endedAt: "2001-01-01T00:00:00Z",
    });

    // --- seats and the waitlist ---------------------------------------------
    // A live seat in no group at all.
    await seatFixture(admin, {
      productId: P_UNASSIGNED,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    });
    // A group with a member and no educator assigned to it.
    await seatFixture(admin, {
      productId: P_VOLUNTEER,
      groupId: GROUP_NO_GEDU,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
    });
    // A seat that ended in no group: history, which counts for nothing now.
    const ended = await seatFixture(admin, {
      productId: P_UNASSIGNED,
      participantId: TEST_IDS.GAMER_2,
      customerId: TEST_IDS.CUSTOMER,
      startedAt: "2020-01-01T00:00:00Z",
    });
    const endedSeat = await admin
      .from("seats")
      .update({ ended_at: "2020-02-01T00:00:00Z", end_cause: "admin_removed" })
      .eq("id", ended.seatId);
    expect(endedSeat.error).toBeNull();
    // Somebody queueing on a product with both its seats free.
    await waitlistEntryFixture(admin, {
      productId: P_WAITLIST,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      waitlistedAt: "2020-01-01T00:00:00Z",
    });
    // One trial booking on each of two sessions, through the family's path.
    for (const [participantId, days] of [
      [TEST_IDS.GAMER, 2],
      [TEST_IDS.GAMER_2, 3],
    ] as const) {
      const booked = await admin.rpc("create_booking", {
        p_product_id: P_TRIAL,
        p_participant_id: participantId,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
        p_session_date: utcDayOffset(DB_NOW, days),
      });
      expect(booked.error).toBeNull();
      expect(booked.data).toMatchObject({ kind: "free_active" });
    }

    // --- the plan -----------------------------------------------------------
    const plannedGroups = await admin.from("product_groups").insert([
      { id: GROUP_PLANNED_A, product_id: P_PLANNED, name: "Plan group A" },
      { id: GROUP_PLANNED_B, product_id: P_PLANNED, name: "Plan group B" },
    ]);
    expect(plannedGroups.error).toBeNull();
    const plannedCancellations = await admin
      .from("session_cancellations")
      .insert([
        // One of the two groups.
        { group_id: GROUP_PLANNED_B, session_date: utcDayOffset(DB_NOW, 3), cancelled_by: TEST_IDS.ADMIN },
        // Both of them.
        { group_id: GROUP_PLANNED_A, session_date: utcDayOffset(DB_NOW, 4), cancelled_by: TEST_IDS.ADMIN },
        { group_id: GROUP_PLANNED_B, session_date: utcDayOffset(DB_NOW, 4), cancelled_by: TEST_IDS.ADMIN },
      ]);
    expect(plannedCancellations.error).toBeNull();

    // --- gedus --------------------------------------------------------------
    queuedGeduId = await createGedu("queued", true);
    orphanGeduId = await createGedu("orphan", false);
    signedGeduId = await createGedu("signed", true);
    otherLanguageGeduId = await createGedu("otherlang", true);
    bothLanguagesGeduId = await createGedu("bothlang", true);
    staleGeduId = await createGedu("stale", true);
    certifiedWaitingGeduId = await createGedu("certwaiting", true, {
      certified: true,
    });
    uncertifiedWaitingGeduId = await createGedu("uncertwaiting", true);
    certifiedPublicGeduId = await createGedu("certpublic", true, {
      certified: true,
    });
    certifiedNotReadyGeduId = await createGedu("certnotready", true, {
      certified: true,
    });
    waitingAdminId = await createTestAccount({
      role: "admin",
      email: email("waitingadmin"),
      firstName: "Dash",
      lastName: "waitingadmin",
    });

    await seedTeamProfile(certifiedWaitingGeduId, "waiting");
    await seedTeamProfile(uncertifiedWaitingGeduId, "waiting");
    await seedTeamProfile(certifiedPublicGeduId, "public");
    await seedTeamProfile(certifiedNotReadyGeduId, "not-ready");
    await seedTeamProfile(waitingAdminId, "waiting");

    // --- contract standing --------------------------------------------------
    //
    // Seeded through the service-role client rather than by calling the RPC as
    // each gedu, because what is under test here is the dashboard's derivation
    // of "current", and that wants acceptances with chosen timestamps and
    // chosen versions. The RPC's own behaviour is gedu-contract.test.ts's job.
    //
    // A version string is `<base>/<language>`, and the languages of one
    // base are the same agreement published twice — so "current" is a BASE, and
    // both of its texts are it. The rows are read in the RPC's own order, which
    // is what lets the cases below speak of "the language the queue's pick
    // lands on" and "the other one" without hardcoding either.
    const versions = await admin
      .from("gedu_contract_versions")
      .select("version")
      .order("created_at", { ascending: false })
      .order("version", { ascending: false });
    expect(versions.error).toBeNull();
    const currentBase = versions.data![0].version.split("/")[0];
    const currentVersions = versions
      .data!.filter((v) => v.version.split("/")[0] === currentBase)
      .map((v) => v.version);
    // The version in force is published in both Finnish and English, and the
    // cross-language cases below would pass vacuously against one text.
    expect(currentVersions.length).toBeGreaterThanOrEqual(2);

    await admin
      .from("gedu_contract_versions")
      .delete()
      .eq("version", OLD_CONTRACT_VERSION);
    const oldVersion = await admin.from("gedu_contract_versions").insert({
      version: OLD_CONTRACT_VERSION,
      created_at: OLD_CONTRACT_CREATED_AT,
    });
    expect(oldVersion.error).toBeNull();

    const acceptances = await admin.from("gedu_contract_acceptances").insert([
      {
        gedu_id: signedGeduId,
        contract_version: currentVersions[0],
        accepted_at: SIGNED_CURRENT_AT,
        signed_name: "Dash signed",
      },
      // The other equally binding text of the SAME version. A queue comparing
      // whole version strings would read this signature as no signature.
      {
        gedu_id: otherLanguageGeduId,
        contract_version: currentVersions[1],
        accepted_at: SIGNED_OTHER_LANGUAGE_AT,
        signed_name: "Dash otherlang",
      },
      // Both texts of one version — two rows for one agreement, which a scalar
      // subquery would refuse to answer at all. Seeded later-signature-first so
      // the expected answer cannot come from insertion order.
      {
        gedu_id: bothLanguagesGeduId,
        contract_version: currentVersions[1],
        accepted_at: SIGNED_BOTH_SECOND_AT,
        signed_name: "Dash bothlang",
      },
      {
        gedu_id: bothLanguagesGeduId,
        contract_version: currentVersions[0],
        accepted_at: SIGNED_BOTH_FIRST_AT,
        signed_name: "Dash bothlang",
      },
      // The stale gedu signs BOTH an old version and nothing current, which is
      // the case a naive "has this gedu accepted anything" read gets wrong.
      {
        gedu_id: staleGeduId,
        contract_version: OLD_CONTRACT_VERSION,
        accepted_at: SIGNED_OLD_AT,
        signed_name: "Dash stale",
      },
    ]);
    expect(acceptances.error).toBeNull();

    // One read, after everything is in place. Through the admin's own session:
    // the service-role client has no profiles row, so assert_admin refuses it.
    const {
      result: { data, error },
      reads,
    } = await dbInterval(async () => adminUser.rpc("get_admin_dashboard"));
    expect(error).toBeNull();
    snapshot = adminDashboardSnapshot.parse(data);
    snapshotReads = reads;
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
    if (queuedGeduId) await admin.auth.admin.deleteUser(queuedGeduId);
    if (orphanGeduId) await admin.auth.admin.deleteUser(orphanGeduId);
    // Acceptances cascade with the account; the fixture version does not, and
    // leaving it behind would put a nonsense label in every later read of the
    // whitelist.
    if (signedGeduId) await admin.auth.admin.deleteUser(signedGeduId);
    if (otherLanguageGeduId)
      await admin.auth.admin.deleteUser(otherLanguageGeduId);
    if (bothLanguagesGeduId)
      await admin.auth.admin.deleteUser(bothLanguagesGeduId);
    if (staleGeduId) await admin.auth.admin.deleteUser(staleGeduId);
    // Team profiles cascade with their accounts.
    for (const id of [
      certifiedWaitingGeduId,
      uncertifiedWaitingGeduId,
      certifiedPublicGeduId,
      certifiedNotReadyGeduId,
      waitingAdminId,
    ]) {
      if (id) await admin.auth.admin.deleteUser(id);
    }
    await admin
      .from("gedu_contract_versions")
      .delete()
      .eq("version", OLD_CONTRACT_VERSION);
    // After the products, because a club pointing at a customer holds it under
    // an ON DELETE RESTRICT — the delete would refuse while the club stands.
    await admin.from("invoice_customers").delete().eq("id", INVOICE_CUSTOMER);
  });

  it("refuses a non-admin caller", async () => {
    const { error } = await customer.rpc("get_admin_dashboard");
    expect(error?.code).toBe("42501");
  });

  it("counts no users", async () => {
    // The contract schema strips unknown keys, so only the raw document can show
    // a recreated function bringing the per-role counts back.
    const { data, error } = await adminUser.rpc("get_admin_dashboard");
    expect(error).toBeNull();
    expect(data).not.toHaveProperty("users");
  });

  describe("Gedu tasks", () => {
    /** Every entry for one Gedu — a list, so that listing one twice fails. */
    function entries(geduId: string | null) {
      return snapshot.gedu_tasks.filter((g) => g.id === geduId);
    }

    it("lists an uncertified gedu, with the facts the wait is worded from", () => {
      const entry = snapshot.gedu_tasks.find(
        (g) => g.id === queuedGeduId,
      );
      expect(entry).toBeDefined();
      expect(entry?.first_name).toBe("Dash");
      expect(entry?.last_name).toBe("queued");
      expect(Date.parse(entry!.created_at)).not.toBeNaN();
      // Uncertified, with no team profile at all: the certification is open and
      // nothing else is.
      expect(entry?.certification).not.toBeNull();
      expect(entry?.team_profile_awaiting_review).toBe(false);
    });

    it("lists a certified gedu whose team profile is waiting, once, with no certification", () => {
      const listed = entries(certifiedWaitingGeduId);
      expect(listed).toHaveLength(1);
      expect(listed[0].certification).toBeNull();
      expect(listed[0].team_profile_awaiting_review).toBe(true);
    });

    it("lists an uncertified gedu whose team profile is waiting once, carrying both", () => {
      const listed = entries(uncertifiedWaitingGeduId);
      expect(listed).toHaveLength(1);
      expect(listed[0].certification).toEqual({
        contract_accepted_at: null,
        criminal_record_check_at: null,
      });
      expect(listed[0].team_profile_awaiting_review).toBe(true);
    });

    it("leaves out a certified gedu whose team profile is already public", () => {
      expect(entries(certifiedPublicGeduId)).toEqual([]);
    });

    it("leaves out a certified gedu whose team profile is not marked ready", () => {
      expect(entries(certifiedNotReadyGeduId)).toEqual([]);
    });

    it("leaves out an admin whose own team profile is waiting", () => {
      expect(entries(waitingAdminId)).toEqual([]);
    });

    it("excludes a gedu whose gedu_profiles row is missing", () => {
      // A missing extension row is a data error, and the one action this queue
      // offers writes to exactly that row. Reading its absence as "uncertified"
      // would put a broken account in front of an admin with nothing to do
      // about it, so the join excludes it instead.
      const entry = snapshot.gedu_tasks.find(
        (g) => g.id === orphanGeduId,
      );
      expect(entry).toBeUndefined();
    });

    it("carries the moment a candidate accepted the current contract", () => {
      const entry = snapshot.gedu_tasks.find(
        (g) => g.id === signedGeduId,
      );
      expect(entry).toBeDefined();
      // Parsed rather than string-compared: PostgREST renders a timestamptz with
      // a `+00:00` offset, which is the same instant written differently.
      expect(Date.parse(entry!.certification!.contract_accepted_at!)).toBe(
        Date.parse(SIGNED_CURRENT_AT),
      );
    });

    it("carries it for a candidate who signed the other language of that version", () => {
      // The two texts are one agreement, so which one this gedu could read is
      // not a fact about their standing. A comparison on whole version strings
      // would report them as unsigned the day the second text was published.
      const entry = snapshot.gedu_tasks.find(
        (g) => g.id === otherLanguageGeduId,
      );
      expect(entry).toBeDefined();
      expect(Date.parse(entry!.certification!.contract_accepted_at!)).toBe(
        Date.parse(SIGNED_OTHER_LANGUAGE_AT),
      );
    });

    it("reports the first signature for a candidate who signed both languages", () => {
      // Two rows for one agreement is a legitimate state, and the queue has to
      // answer rather than error on it. The answer is the earlier moment: that
      // is when this person agreed to these terms, and countersigning the other
      // text afterwards does not move it.
      const entry = snapshot.gedu_tasks.find(
        (g) => g.id === bothLanguagesGeduId,
      );
      expect(entry).toBeDefined();
      expect(Date.parse(entry!.certification!.contract_accepted_at!)).toBe(
        Date.parse(SIGNED_BOTH_FIRST_AT),
      );
    });

    it("says nothing for a candidate who has signed nothing", () => {
      const entry = snapshot.gedu_tasks.find(
        (g) => g.id === queuedGeduId,
      );
      expect(entry?.certification?.contract_accepted_at).toBeNull();
    });

    it("says nothing for a candidate whose acceptance is of an older version", () => {
      // The queue is about standing against the terms in force TODAY, so an
      // out-of-date signature reads the same as no signature. A read that asked
      // "has this gedu accepted anything" would show a date here and tell an
      // admin the opposite of the truth. The fixture version is encoded like
      // every other, so what excludes it is its BASE and not its shape.
      const entry = snapshot.gedu_tasks.find(
        (g) => g.id === staleGeduId,
      );
      expect(entry).toBeDefined();
      expect(entry?.certification?.contract_accepted_at).toBeNull();
    });
  });

  describe("attention queue", () => {
    it("counts active seats sitting in no group", () => {
      const product = attention(P_UNASSIGNED);
      expect(product?.unassigned_count).toBe(1);
      expect(product?.groups_without_gedu).toEqual([]);
      expect(product?.empty_groups_without_gedu).toEqual([]);
      expect(product?.waitlist).toBeNull();
      expect(product?.product_type).toBe("consumer_club");
      expect(product?.translations).toEqual([
        { locale: "en", name: `Admin dashboard fixture ${P_UNASSIGNED.slice(-3)}` },
      ]);
    });

    it("flags an unset gedu fee, and treats a fee of zero as a decision", () => {
      expect(attention(P_UNASSIGNED)?.missing_gedu_fee).toBe(true);
      // Zero is a volunteer session — somebody chose it. Only NULL is a blank.
      expect(attention(P_VOLUNTEER)?.missing_gedu_fee).toBe(false);
    });

    it("names a group that has members and no educator now, its ended period aside", () => {
      const product = attention(P_VOLUNTEER);
      expect(product?.groups_without_gedu).toEqual([
        { id: GROUP_NO_GEDU, name: "Orphaned group", fallback_ordinal: null },
      ]);
      // Somebody is in it, so it is in one array and not the other. The two
      // halves are told apart by membership and nothing else.
      expect(product?.empty_groups_without_gedu).toEqual([]);
    });

    it("names an empty group with no educator, in its own array", () => {
      // An empty group is reported rather than skipped for having no members:
      // the reasoning that an admin building next term's groups has not made a
      // mistake sets the line's rank on the page instead of hiding the group.
      const product = attention(P_EMPTY_GROUP);
      expect(product?.empty_groups_without_gedu).toEqual([
        { id: GROUP_EMPTY, name: "Empty group", fallback_ordinal: null },
      ]);
      expect(product?.groups_without_gedu).toEqual([]);
    });

    it("puts a product in the queue for an empty unstaffed group alone", () => {
      // Its fee is set, it has no cap and no queue, and nobody is enrolled on
      // it — so its presence here is the empty group and nothing else.
      const product = attention(P_EMPTY_GROUP);
      expect(product).toBeDefined();
      expect(product?.unassigned_count).toBe(0);
      expect(product?.waitlist).toBeNull();
      expect(product?.missing_gedu_fee).toBe(false);
      expect(product?.missing_municipality_fee).toBe(false);
    });

    it("reports a queue against open seats, with the delta", () => {
      expect(attention(P_WAITLIST)?.waitlist).toEqual({
        waitlist_count: 1,
        open_seats: 2,
        // No offer has been sent in this fixture, so the seat-offer work
        // contributes a zero: every open seat still needs an admin.
        live_offer_count: 0,
      });
    });

    it("flags a municipality club with no municipality fee", () => {
      const product = attention(P_MUNI);
      expect(product?.missing_municipality_fee).toBe(true);
      // Its gedu fee is set, so the municipality fee is the only fee wrong; it
      // names no invoice customer either, which the next case covers on its own.
      expect(product?.missing_gedu_fee).toBe(false);
      expect(product?.unassigned_count).toBe(0);
    });

    it("puts a municipality club in the queue for a missing invoice customer alone", () => {
      // Both fees are set, it has no cap, no queue, no groups and nobody
      // enrolled — so the buyer is the only thing it lacks, and its presence
      // here is that and nothing else.
      const product = attention(P_MUNI_NO_CUSTOMER);
      expect(product).toBeDefined();
      expect(product?.missing_invoice_customer).toBe(true);
      expect(product?.missing_municipality_fee).toBe(false);
      expect(product?.missing_gedu_fee).toBe(false);
      expect(product?.unassigned_count).toBe(0);
      expect(product?.groups_without_gedu).toEqual([]);
      expect(product?.empty_groups_without_gedu).toEqual([]);
      expect(product?.waitlist).toBeNull();
    });

    it("says nothing about the same club once it names a customer", () => {
      // The control for the case above, and the reason there are two fixtures:
      // it differs from P_MUNI_NO_CUSTOMER in the buyer and in nothing else, so
      // a flag that fired on every municipality club — or a filter that let one
      // through for some other reason — would fail here rather than pass
      // quietly there.
      expect(attention(P_MUNI_INVOICEABLE)).toBeUndefined();
    });

    it("never flags an invoice customer on a product that cannot have one", () => {
      // The column is CHECKed to municipality clubs, so on a consumer club the
      // question has no answer — and the flag has to be a plain false rather
      // than a NULL the contract would refuse or a true nobody can act on.
      // P_UNASSIGNED is a consumer club already in the queue for another
      // reason, which is what makes this readable at all.
      const product = attention(P_UNASSIGNED);
      expect(product?.product_type).toBe("consumer_club");
      expect(product?.missing_invoice_customer).toBe(false);
      expect(product?.missing_municipality_fee).toBe(false);
    });

    it("says nothing about a live product with nothing wrong", () => {
      // P_CLEAN has a fee, no queue, no unassigned seats — and one group that is
      // empty but ASSIGNED, which is the case both group arrays exclude. That
      // assignment is load-bearing: an empty group with no educator
      // would put this product in the queue.
      expect(attention(P_CLEAN)).toBeUndefined();
    });

    it("says nothing about a run that is over", () => {
      // Its gedu fee is unset, so its absence is the effective-status filter
      // doing the work rather than the product having nothing wrong.
      expect(attention(P_ENDED)).toBeUndefined();
    });
  });

  describe("schedule set", () => {
    it("carries the calendar facts a week resolves from", () => {
      const product = scheduled(P_CLEAN);
      expect(product).toBeDefined();
      expect(product?.timezone).toBe("UTC");
      expect(product?.start_date).toBe(utcDayOffset(DB_NOW, -7));
      expect(product?.end_date).toBe(utcDayOffset(DB_NOW, 60));
      expect(product?.seat_count).toBeNull();
      expect(product?.active_count).toBe(0);
      expect(product?.waitlist_count).toBe(0);
      expect(product?.schedule_slots).toEqual([
        { weekday: 2, start_time: "17:00", duration_minutes: 90 },
      ]);
    });

    it("carries the seat counts a chip is titled with", () => {
      const product = scheduled(P_WAITLIST);
      expect(product?.seat_count).toBe(2);
      expect(product?.active_count).toBe(0);
      expect(product?.waitlist_count).toBe(1);
    });

    it("counts a trial's bookings per session, against its per-session cap", () => {
      const product = scheduled(P_TRIAL);
      expect(product?.seat_count).toBe(4);
      expect(product?.active_count).toBe(2);
      const heldOn = (days: number) =>
        product?.planned_sessions.find(
          (s) => s.session_date === utcDayOffset(DB_NOW, days),
        )?.held_count;
      expect(heldOn(2)).toBe(1);
      expect(heldOn(3)).toBe(1);
      expect(heldOn(4)).toBe(0);
      expect(heldOn(-1)).toBe(0);
    });

    it("counts a club's held seats on every session, as it always has", () => {
      const product = scheduled(P_UNASSIGNED);
      expect(product?.active_count).toBe(1);
      expect(product?.planned_sessions.length).toBeGreaterThan(0);
      expect(
        new Set(product?.planned_sessions.map((s) => s.held_count)),
      ).toEqual(new Set([1]));
    });

    it("omits a run that ended months ago", () => {
      expect(scheduled(P_ENDED)).toBeUndefined();
    });

    it("plans a term from the window's near edge to the term's last day", () => {
      // Started forty days ago, so the window's thirty days back clips it;
      // ends in twenty, inside the window, so its own end clips it there.
      const dates =
        scheduled(P_PLANNED)?.planned_sessions.map((s) => s.session_date) ?? [];
      expect(
        snapshotReads.map((read) => utcDatesThrough(utcDayOffset(read, -30), utcDayOffset(DB_NOW, 20))),
      ).toContainEqual(dates);
    });

    it("plans an open-ended term from its first day to the window's far edge", () => {
      // The window ends, exclusive, four months after today in the product's
      // zone; the plan's last date is the day before.
      const dates =
        scheduled(P_PLANNED_OPEN)?.planned_sessions.map((s) => s.session_date) ??
        [];
      expect(dates[0]).toBe(utcDayOffset(DB_NOW, 5));
      expect(
        snapshotReads.map((read) => addCalendarDays(addCalendarMonths(utcDayOffset(read, 0), 4), -1)),
      ).toContain(dates.at(-1));
    });

    it("carries each session's instants in the product's zone", () => {
      const session = scheduled(P_PLANNED)?.planned_sessions.find(
        (s) => s.session_date === utcDayOffset(DB_NOW, 0),
      );
      expect(new Date(session!.starts_at).toISOString()).toBe(
        `${utcDayOffset(DB_NOW, 0)}T10:00:00.000Z`,
      );
      expect(new Date(session!.ends_at).toISOString()).toBe(
        `${utcDayOffset(DB_NOW, 0)}T11:00:00.000Z`,
      );
    });

    it("names the groups that cancelled each date, one of two or both", () => {
      const product = scheduled(P_PLANNED);
      expect(product?.group_ids).toEqual([GROUP_PLANNED_A, GROUP_PLANNED_B]);
      const cancelledOn = (date: string) =>
        product?.planned_sessions.find((s) => s.session_date === date)
          ?.cancelled_group_ids;
      expect(cancelledOn(utcDayOffset(DB_NOW, 2))).toEqual([]);
      expect(cancelledOn(utcDayOffset(DB_NOW, 3))).toEqual([GROUP_PLANNED_B]);
      expect(cancelledOn(utcDayOffset(DB_NOW, 4))).toEqual([GROUP_PLANNED_A, GROUP_PLANNED_B]);
    });
  });
});
