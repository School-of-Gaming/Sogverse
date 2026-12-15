import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
} from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  resetFamilySubs,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";

/**
 * Cross-family RLS coverage for a family's places and the money beside them.
 * Several tables share one file so the IDOR shape — "family A must not see
 * family B's row" — is asserted once per table without copying setup.
 *
 * Tables under test:
 *   - enrollments, seats, seat_placements, waitlist_entries — an admin reads
 *     every row; a parent reads the rows of the seats and entries they pay for;
 *     a gamer reads their own; another family, and anon, read none; nobody but
 *     the service role writes (families go through SECURITY DEFINER RPCs)
 *   - payments                — direct customer_id ownership
 *   - family_subscriptions    — direct customer_id ownership
 *   - product_seat_changes    — public-readable signal; anon CAN read
 *   - get_product_seat_counts — the counts derived when read; anon CAN call
 *
 * `family_subscriptions.stripe_customer_id` is the capability the billing
 * portal route turns into a Stripe session carrying saved cards, the full
 * invoice history and the ability to cancel, so reading one row of someone
 * else's is the whole leak. The server-side reads behind that route filter on
 * `customer_id` themselves, so the cases below deliberately drop that filter:
 * what is asserted is that the *policy* refuses the row even when the
 * application forgets to.
 *
 * product_subscription_prices follows the same RLS shape and is covered by the
 * access-control catalog test in tests/db/access-control.test.ts, which fails
 * CI if any table loses RLS coverage.
 */

const PRODUCT_A = "00000000-0000-0000-0000-0000000005b6";
const PRODUCT_B = "00000000-0000-0000-0000-0000000005b7";
const ALL_PRODUCTS = [PRODUCT_A, PRODUCT_B];
const GROUP_A = "00000000-0000-0000-0000-0000000006f3";
const GROUP_B = "00000000-0000-0000-0000-0000000006f4";

// The two families' Stripe customers. Distinct on purpose: the billing-portal
// route turns one of these strings into a portal session, so "can customer A
// read customer B's stripe_customer_id" is the question the policy answers.
const CUSTOMER_STRIPE_ID = "cus_rls_a";
const CUSTOMER_2_STRIPE_ID = "cus_rls_b";

type Client = SupabaseClient<Database>;
type PlaceTable = "enrollments" | "seats" | "seat_placements" | "waitlist_entries";

/**
 * The fixture's places, one row per table each:
 *
 * - `gamer`: CUSTOMER pays for GAMER's seat on PRODUCT_A, placed in GROUP_A,
 *   and GAMER's waitlist entry on PRODUCT_B.
 * - `sibling`: CUSTOMER pays for GAMER_2's seat on PRODUCT_B, placed in
 *   GROUP_B — the same family, another child.
 * - `other`: CUSTOMER_2, another family, holds a seat of their own on
 *   PRODUCT_B, placed in GROUP_B, and a waitlist entry on PRODUCT_A.
 */
type Place = "gamer" | "sibling" | "other";

/** The places in the order a sorted list of them reads. */
const PLACES: readonly Place[] = ["gamer", "other", "sibling"];

describe("enrollments / seats / placements / waitlist / payments / subscriptions RLS", () => {
  let admin: Client;
  let adminClient: Client;
  let customerClient: Client;
  let customer2Client: Client;
  let gamerClient: Client;
  let anonClient: Client;

  /** Each place's row id in each table; a place with no row there is absent. */
  const ids: Record<PlaceTable, Partial<Record<Place, string>>> = {
    enrollments: {},
    seats: {},
    seat_placements: {},
    waitlist_entries: {},
  };
  let customerPaymentId: string;
  let customer2PaymentId: string;
  let customerSubRowId: string;
  let customer2SubRowId: string;

  beforeAll(async () => {
    admin = createAdminTestClient();
    anonClient = createAnonTestClient();
    [adminClient, customerClient, customer2Client, gamerClient] = await Promise.all(
      (["ADMIN", "CUSTOMER", "CUSTOMER_2", "GAMER"] as const).map((role) =>
        createAuthenticatedClient(
          TEST_CREDENTIALS[role].email,
          TEST_CREDENTIALS[role].password,
        ),
      ),
    );

    await admin
      .from("payments")
      .delete()
      .in("stripe_event_id", ["evt_rls_pa", "evt_rls_pb"]);
    // Before the products go, so an aborted run can't leave `sub_rls_a`
    // stranded on some other seat — stripe_subscription_id is UNIQUE
    // account-wide, and the collision would fail setup rather than a test.
    await resetFamilySubs(admin);
    await deleteTestProducts(admin, ALL_PRODUCTS);

    // Both audiences on both products, so a parent's own seat sits beside a
    // child's.
    for (const id of ALL_PRODUCTS) {
      await createTestProduct({ id, seatCount: 10, forGamers: true, forParents: true });
    }
    const groups = await admin.from("product_groups").insert([
      { id: GROUP_A, product_id: PRODUCT_A, name: "RLS group A" },
      { id: GROUP_B, product_id: PRODUCT_B, name: "RLS group B" },
    ]);
    if (groups.error) throw groups.error;

    const seats: Record<Place, Parameters<typeof seatFixture>[1]> = {
      gamer: {
        productId: PRODUCT_A,
        participantId: TEST_IDS.GAMER,
        customerId: TEST_IDS.CUSTOMER,
        groupId: GROUP_A,
      },
      sibling: {
        productId: PRODUCT_B,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
        groupId: GROUP_B,
      },
      other: {
        productId: PRODUCT_B,
        participantId: TEST_IDS.CUSTOMER_2,
        customerId: TEST_IDS.CUSTOMER_2,
        groupId: GROUP_B,
      },
    };
    for (const place of PLACES) {
      const { seatId, enrollmentId } = await seatFixture(admin, seats[place]);
      ids.seats[place] = seatId;
      ids.enrollments[place] = enrollmentId;
      const placement = await admin
        .from("seat_placements")
        .select("id")
        .eq("seat_id", seatId)
        .single();
      if (placement.error) throw placement.error;
      ids.seat_placements[place] = placement.data.id;
    }
    ids.waitlist_entries.gamer = await waitlistEntryFixture(admin, {
      productId: PRODUCT_B,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    });
    ids.waitlist_entries.other = await waitlistEntryFixture(admin, {
      productId: PRODUCT_A,
      participantId: TEST_IDS.CUSTOMER_2,
      customerId: TEST_IDS.CUSTOMER_2,
    });

    // Payments — one each.
    const payments = await admin
      .from("payments")
      .insert([
        {
          customer_id: TEST_IDS.CUSTOMER,
          amount_cents: 1000,
          currency: "eur",
          purpose: "bundle",
          stripe_payment_intent_id: "pi_rls_a",
          stripe_event_id: "evt_rls_pa",
        },
        {
          customer_id: TEST_IDS.CUSTOMER_2,
          amount_cents: 2000,
          currency: "eur",
          purpose: "bundle",
          stripe_payment_intent_id: "pi_rls_b",
          stripe_event_id: "evt_rls_pb",
        },
      ])
      .select("id, customer_id");
    if (payments.error) throw payments.error;
    const paymentOf = (customer: string) =>
      payments.data.find((row) => row.customer_id === customer)?.id ?? "";
    customerPaymentId = paymentOf(TEST_IDS.CUSTOMER);
    customer2PaymentId = paymentOf(TEST_IDS.CUSTOMER_2);

    // family_subscriptions — one per family. The Stripe customer ids are
    // distinct per family, which is what the cross-family cases below key off:
    // reading the other family's row hands over their portal.
    const subs = await admin
      .from("family_subscriptions")
      .insert([
        {
          customer_id: TEST_IDS.CUSTOMER,
          seat_id: ids.seats.gamer ?? "",
          stripe_subscription_id: "sub_rls_a",
          stripe_customer_id: CUSTOMER_STRIPE_ID,
          currency: "eur",
          status: "active",
        },
        {
          customer_id: TEST_IDS.CUSTOMER_2,
          seat_id: ids.seats.other ?? "",
          stripe_subscription_id: "sub_rls_b",
          stripe_customer_id: CUSTOMER_2_STRIPE_ID,
          currency: "eur",
          status: "active",
        },
      ])
      .select("id, customer_id");
    if (subs.error) throw subs.error;
    const subOf = (customer: string) =>
      subs.data.find((row) => row.customer_id === customer)?.id ?? "";
    customerSubRowId = subOf(TEST_IDS.CUSTOMER);
    customer2SubRowId = subOf(TEST_IDS.CUSTOMER_2);
  });

  afterAll(async () => {
    await admin
      .from("payments")
      .delete()
      .in("stripe_event_id", ["evt_rls_pa", "evt_rls_pb"]);
    await resetFamilySubs(admin);
    // Products cascade to their groups; their places go first.
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  // ---------------------------------------------------------------------------
  // enrollments, seats, seat_placements, waitlist_entries
  // ---------------------------------------------------------------------------

  /** The fixture places a client can see in a table, by name. */
  async function visible(client: Client, table: PlaceTable): Promise<Place[]> {
    const { data, error } = await client
      .from(table)
      .select("id")
      .in("id", Object.values(ids[table]));
    expect(error).toBeNull();
    const seen = new Set((data ?? []).map((row) => row.id));
    return PLACES.filter((place) => seen.has(ids[table][place] ?? ""));
  }

  const PLACE_TABLES: PlaceTable[] = [
    "enrollments",
    "seats",
    "seat_placements",
    "waitlist_entries",
  ];

  describe.each(PLACE_TABLES)("%s", (table) => {
    /** Every place the fixture wrote a row for in this table. */
    const written = (): Place[] =>
      PLACES.filter((place) => ids[table][place] !== undefined);

    it("an admin reads every row", async () => {
      expect(await visible(adminClient, table)).toEqual(written());
    });

    it("a parent reads the rows of the places they pay for, and no other family's", async () => {
      expect(await visible(customerClient, table)).toEqual(
        written().filter((place) => place !== "other"),
      );
    });

    it("the other parent reads their own rows only", async () => {
      // The symmetric case catches an over-tight policy refusing everyone.
      expect(await visible(customer2Client, table)).toEqual(
        written().filter((place) => place === "other"),
      );
    });

    it("a gamer reads their own rows, never a sibling's or another family's", async () => {
      expect(await visible(gamerClient, table)).toEqual(
        written().filter((place) => place === "gamer"),
      );
    });

    it("anon reads no rows (RLS, not GRANT, blocks anon)", async () => {
      // anon holds SELECT on the table, and no policy admits it, so the query
      // succeeds with an empty result set.
      expect(await visible(anonClient, table)).toEqual([]);
    });

    it("a parent cannot UPDATE or DELETE their own row directly", async () => {
      const own = ids[table].gamer ?? "";
      // `authenticated` holds SELECT and nothing else, so the refusal is a
      // privilege error. Pinning the code keeps a later write grant from
      // passing this on an unrelated failure.
      const updated = await customerClient
        .from(table)
        .update({ created_at: new Date(0).toISOString() })
        .eq("id", own);
      expect(updated.error?.code).toBe("42501");
      const deleted = await customerClient.from(table).delete().eq("id", own);
      expect(deleted.error?.code).toBe("42501");
      expect(await visible(admin, table)).toEqual(written());
    });
  });

  it("a parent cannot INSERT a seat directly", async () => {
    const { error } = await customerClient.from("seats").insert({
      enrollment_id: ids.enrollments.gamer ?? "",
      product_id: PRODUCT_A,
      participant_id: TEST_IDS.GAMER,
      customer_id: TEST_IDS.CUSTOMER,
      started_at: new Date(0).toISOString(),
      start_cause: "admin_enrolled",
    });
    expect(error?.code).toBe("42501");
  });

  it("a parent cannot INSERT an enrollment or a waitlist entry directly", async () => {
    const enrollment = await customerClient
      .from("enrollments")
      .insert({ product_id: PRODUCT_B, participant_id: TEST_IDS.GAMER_2 });
    expect(enrollment.error?.code).toBe("42501");
    const entry = await customerClient.from("waitlist_entries").insert({
      product_id: PRODUCT_A,
      participant_id: TEST_IDS.GAMER_2,
      customer_id: TEST_IDS.CUSTOMER,
      waitlisted_at: new Date(0).toISOString(),
    });
    expect(entry.error?.code).toBe("42501");
  });

  // ---------------------------------------------------------------------------
  // payments
  // ---------------------------------------------------------------------------

  describe("payments", () => {
    it("customer can SELECT own payment", async () => {
      const { data, error } = await customerClient
        .from("payments")
        .select("id, customer_id, amount_cents")
        .eq("id", customerPaymentId)
        .maybeSingle();
      expect(error).toBeNull();
      expect(data?.amount_cents).toBe(1000);
    });

    it("customer cannot SELECT another customer's payment", async () => {
      const { data, error } = await customerClient
        .from("payments")
        .select("id")
        .eq("id", customer2PaymentId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("anon SELECT returns no rows (RLS blocks)", async () => {
      const { data, error } = await anonClient.from("payments").select("id");
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("customer cannot INSERT a payment directly", async () => {
      const { error } = await customerClient.from("payments").insert({
        customer_id: TEST_IDS.CUSTOMER,
        amount_cents: 99,
        currency: "eur",
        purpose: "bundle",
        stripe_event_id: "evt_rls_forge",
      });
      expect(error).not.toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // family_subscriptions — direct customer_id ownership, and the row the
  // billing-portal route reads to decide which Stripe customer to open
  // ---------------------------------------------------------------------------

  describe("family_subscriptions", () => {
    it("customer can SELECT their own subscription row", async () => {
      const { data, error } = await customerClient
        .from("family_subscriptions")
        .select("id, stripe_customer_id")
        .eq("id", customerSubRowId)
        .maybeSingle();
      expect(error).toBeNull();
      expect(data?.stripe_customer_id).toBe(CUSTOMER_STRIPE_ID);
    });

    it("customer cannot SELECT another customer's subscription row", async () => {
      const { data, error } = await customerClient
        .from("family_subscriptions")
        .select("id")
        .eq("id", customer2SubRowId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("a seat_id lookup cannot reach another customer's row", async () => {
      // The shape the portal route uses to answer "which Stripe customer bills
      // this club?", with its own `customer_id` filter deliberately removed.
      // The policy has to refuse on its own — if it didn't, a parent who
      // guessed or scraped a seat id would get a portal session for the family
      // that owns it.
      const { data, error } = await customerClient
        .from("family_subscriptions")
        .select("stripe_customer_id")
        .eq("seat_id", ids.seats.other ?? "");
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("a stripe_customer_id lookup cannot confirm another customer's id", async () => {
      // The shape behind the "is this Stripe customer mine?" check, again
      // without the app's `customer_id` filter. A hit here would let a tampered
      // request open another family's saved cards and invoice history.
      const { data, error } = await customerClient
        .from("family_subscriptions")
        .select("id")
        .eq("stripe_customer_id", CUSTOMER_2_STRIPE_ID);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("the symmetric assertion holds for customer 2", async () => {
      // Catches an over-tight USING clause that refuses everyone equally.
      const { data, error } = await customer2Client
        .from("family_subscriptions")
        .select("stripe_customer_id")
        .eq("id", customer2SubRowId)
        .maybeSingle();
      expect(error).toBeNull();
      expect(data?.stripe_customer_id).toBe(CUSTOMER_2_STRIPE_ID);
    });

    it("gamer SELECT returns no rows (billing is the parent's alone)", async () => {
      // The gamer dashboard renders the same cards, payment-problem badge
      // included — it must read subscription state through the self-scoping
      // RPC, never off this table.
      const { data, error } = await gamerClient
        .from("family_subscriptions")
        .select("id");
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("anon SELECT returns no rows (RLS blocks)", async () => {
      const { data, error } = await anonClient
        .from("family_subscriptions")
        .select("id");
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("customer cannot UPDATE the Stripe customer on their own row", async () => {
      // Writable `stripe_customer_id` would be self-service IDOR: point your
      // own row at another family's customer, then ask for its portal.
      const { error } = await customerClient
        .from("family_subscriptions")
        .update({ stripe_customer_id: CUSTOMER_2_STRIPE_ID })
        .eq("id", customerSubRowId);
      expect(error?.code).toBe("42501");

      const { data } = await admin
        .from("family_subscriptions")
        .select("stripe_customer_id")
        .eq("id", customerSubRowId)
        .maybeSingle();
      expect(data?.stripe_customer_id).toBe(CUSTOMER_STRIPE_ID);
    });

    it("customer cannot INSERT a subscription row directly", async () => {
      const { error } = await customerClient
        .from("family_subscriptions")
        .insert({
          customer_id: TEST_IDS.CUSTOMER,
          seat_id: ids.seats.sibling ?? "",
          stripe_subscription_id: "sub_rls_forge",
          stripe_customer_id: CUSTOMER_2_STRIPE_ID,
          currency: "eur",
          status: "active",
        });
      expect(error?.code).toBe("42501");
    });
  });

  // ---------------------------------------------------------------------------
  // product_seat_changes — the public signal the live counter subscribes to
  // ---------------------------------------------------------------------------

  describe("product_seat_changes", () => {
    it("anon CAN SELECT the signal row (it's what the live counter hears)", async () => {
      const { data, error } = await anonClient
        .from("product_seat_changes")
        .select("product_id")
        .eq("product_id", PRODUCT_A)
        .maybeSingle();
      expect(error).toBeNull();
      expect(data).toEqual({ product_id: PRODUCT_A });
    });

    it("no role can INSERT into it directly", async () => {
      const { error: anonError } = await anonClient
        .from("product_seat_changes")
        .insert({ product_id: PRODUCT_A, changed_at: "2020-01-01T00:00:00Z" });
      expect(anonError).not.toBeNull();

      const { error: custError } = await customerClient
        .from("product_seat_changes")
        .insert({ product_id: PRODUCT_A, changed_at: "2020-01-01T00:00:00Z" });
      expect(custError).not.toBeNull();
    });

    it("customer cannot UPDATE it", async () => {
      const { error } = await customerClient
        .from("product_seat_changes")
        .update({ changed_at: "2020-01-01T00:00:00Z" })
        .eq("product_id", PRODUCT_A);
      expect(error).not.toBeNull();
    });
  });

  describe("get_product_seat_counts", () => {
    it("answers anon and a customer the same counts of any product", async () => {
      const answers = [];
      for (const client of [anonClient, customerClient]) {
        const { data, error } = await client.rpc("get_product_seat_counts", {
          p_product_ids: [PRODUCT_A, PRODUCT_B],
        });
        expect(error).toBeNull();
        answers.push(data);
      }
      expect(answers[0]).toEqual(answers[1]);
      // PRODUCT_A: GAMER's seat and CUSTOMER_2's place in line.
      // PRODUCT_B: GAMER_2's seat and CUSTOMER_2's own.
      const held = new Map(answers[0]?.map((r) => [r.product_id, r.held_count]));
      expect(held).toEqual(new Map([[PRODUCT_A, 1], [PRODUCT_B, 2]]));
      expect(answers[0]?.find((r) => r.product_id === PRODUCT_A)?.waitlist_count).toBe(1);
    });
  });
});
