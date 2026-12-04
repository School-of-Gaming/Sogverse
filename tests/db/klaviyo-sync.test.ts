import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  klaviyoEventRow,
  klaviyoParentSnapshotRow,
} from "@/lib/klaviyo-sync/snapshot.contracts";
import { REGISTRATION_CONSENT_DOCUMENTS } from "@/lib/constants/consent-documents";
import { adminKlaviyoProfileId } from "@/services/users/users.contracts";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  dbInterval,
  dbNow,
  uniqueSuffix,
} from "./helpers";
import { SEED, TEST_CREDENTIALS, TEST_IDS } from "./constants";
import { createTestProduct, deleteTestProducts, eraseParticipations } from "./product-helpers";

/**
 * Parents announce their changes to Klaviyo: the triggers that file a parent in
 * the profile outbox and an event in the event outbox, the lease the sync works
 * both under, and the two reads it sends from.
 *
 * The kick cannot be seen from here: it reads its URL and secret from Vault,
 * which is empty on every local stack and in CI, so it returns before queueing
 * anything. What these cases prove about it is that every write reaching it
 * still succeeds.
 *
 * Other suites write to the seeded families all the time, so every case clears
 * the outbox rows it is about before it acts, and claims only the parents it
 * names.
 *
 * Products 930-933 (see the product-helpers allocation registry): CLUB, a club
 * starting tomorrow, ENDED, one that ended long ago,
 * FREE, a free club, and MUNI, a municipality club on an external contract.
 */

const CLUB = "00000000-0000-0000-0000-000000000930";
const ENDED = "00000000-0000-0000-0000-000000000931";
const FREE = "00000000-0000-0000-0000-000000000932";
const MUNI = "00000000-0000-0000-0000-000000000933";
const PRODUCTS = [CLUB, ENDED, FREE, MUNI];

const FORBIDDEN = "42501";
const CHECK_VIOLATION = "23514";

/** A past instant that is only data: nothing judges it against the clock. */
const SOME_PAST = "2020-01-01T00:00:00Z";

/** What every enrolled event of the seeded gamer's seat says about who holds it, with no booking tag. */
const GAMER_SEAT_UNTAGGED = {
  seat_holder: "gamer",
  gamer_birth_year: SEED.GAMER_BIRTH.birth_year,
  gamer_gender: "boy",
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  utm_content: null,
  utm_term: null,
  marketing_opt_in: null,
};

/** What a waitlisted event with no booking tag and no answer says, and all it says. */
const WAITLISTED_UNTAGGED = {
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  utm_content: null,
  utm_term: null,
  marketing_opt_in: null,
};

/**
 * A tag is whole or absent, so a seat writer handed one gets all five parts:
 * these are the parts a case leaves empty, as the routes send them, and how a
 * booking's event then records them.
 */
const EMPTY_TAG_ARGS = {
  p_utm_source: "",
  p_utm_medium: "",
  p_utm_campaign: "",
  p_utm_content: "",
  p_utm_term: "",
};
const EMPTY_TAG_FACTS = {
  utm_source: "",
  utm_medium: "",
  utm_campaign: "",
  utm_content: "",
  utm_term: "",
};

type ProfileOutbox = Database["public"]["Tables"]["klaviyo_profile_outbox"]["Row"];
type EventOutbox = Database["public"]["Tables"]["klaviyo_event_outbox"]["Row"];
type EventKind = Database["public"]["Enums"]["klaviyo_event_kind"];

describe("the Klaviyo sync", () => {
  let admin: SupabaseClient<Database>;
  let anon: SupabaseClient<Database>;
  let customer: SupabaseClient<Database>;
  const paymentIds: string[] = [];

  async function profileRow(customerId: string): Promise<ProfileOutbox | null> {
    const { data, error } = await admin
      .from("klaviyo_profile_outbox")
      .select("*")
      .eq("customer_id", customerId)
      .maybeSingle();
    expect(error).toBeNull();
    return data;
  }

  async function eventRow(kind: EventKind, sourceId: string): Promise<EventOutbox | null> {
    const { data, error } = await admin
      .from("klaviyo_event_outbox")
      .select("*")
      .eq("kind", kind)
      .eq("source_id", sourceId)
      .maybeSingle();
    expect(error).toBeNull();
    return data;
  }

  async function clearProfiles(customerIds: string[]) {
    const { error } = await admin
      .from("klaviyo_profile_outbox")
      .delete()
      .in("customer_id", customerIds);
    expect(error).toBeNull();
  }

  async function clearEvents(customerIds: string[]) {
    const { error } = await admin
      .from("klaviyo_event_outbox")
      .delete()
      .in("customer_id", customerIds);
    expect(error).toBeNull();
  }

  async function clearLinks(customerIds: string[]) {
    const { error } = await admin
      .from("klaviyo_profile_links")
      .delete()
      .in("customer_id", customerIds);
    expect(error).toBeNull();
  }

  /** Binds the parent to a Klaviyo id no other case uses, and answers it. */
  async function bind(customerId: string): Promise<string> {
    const klaviyoId = `klaviyo-${uniqueSuffix()}`;
    const { data, error } = await admin.rpc("bind_klaviyo_profile", {
      p_customer_id: customerId,
      p_klaviyo_profile_id: klaviyoId,
    });
    expect(error).toBeNull();
    expect(data).toBe(klaviyoId);
    return klaviyoId;
  }

  async function claimEvents(customerIds: string[]) {
    const { data, error } = await admin.rpc("claim_klaviyo_event_jobs", {
      p_limit: 10,
      p_customer_ids: customerIds,
    });
    expect(error).toBeNull();
    return data ?? [];
  }

  async function seat(
    productId: string,
    status: "active" | "waitlisted",
  ): Promise<string> {
    const { data, error } = await admin
      .from("participations")
      .insert({
        product_id: productId,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        status,
        ...(status === "waitlisted" ? { waitlisted_at: (await dbNow()).toISOString() } : {}),
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    return data?.id ?? "";
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    anon = createAnonTestClient();
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    await deleteTestProducts(admin, PRODUCTS);
    await createTestProduct({ id: CLUB, seatCount: null, topic: "roblox_studio" });
    await createTestProduct({ id: FREE, seatCount: null, billingMode: "free" });
    await createTestProduct({
      id: MUNI,
      seatCount: null,
      productType: "municipality_club",
      billingMode: "external_contract",
      locationId: TEST_IDS.LOCATION_MUNICIPALITY,
      endDate: "2099-06-01",
      startDate: "2099-01-01",
    });
    await createTestProduct({
      id: ENDED,
      seatCount: null,
      productType: "camp",
      startDate: "2020-01-01",
      endDate: "2020-01-05",
    });
    const { error } = await admin.from("product_translations").insert([
      { product_id: CLUB, locale: "en", name: "Klaviyo Club", short_description: "A club." },
      { product_id: CLUB, locale: "fi", name: "Klaviyo-kerho", short_description: "Kerho." },
    ]);
    expect(error).toBeNull();
  });

  afterAll(async () => {
    await deleteTestProducts(admin, PRODUCTS);
    if (paymentIds.length > 0) await admin.from("payments").delete().in("id", paymentIds);
    await admin.from("gamer_profiles").update({ gender: "boy" }).eq("user_id", TEST_IDS.GAMER);
    await admin.from("minecraft_accounts").delete().eq("user_id", TEST_IDS.GAMER);
    await admin.from("roblox_accounts").delete().eq("user_id", TEST_IDS.GAMER);
    await clearProfiles([TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2]);
    await clearEvents([TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2]);
    await clearLinks([TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2]);
  });

  // -------------------------------------------------------------------------
  // Access
  // -------------------------------------------------------------------------

  describe("access", () => {
    it("tells no browser role anything about either outbox or the binding", async () => {
      for (const client of [anon, customer]) {
        expect((await client.from("klaviyo_profile_outbox").select("customer_id")).error).not.toBeNull();
        expect((await client.from("klaviyo_event_outbox").select("id")).error).not.toBeNull();
        expect((await client.from("klaviyo_profile_links").select("customer_id")).error).not.toBeNull();
        expect(
          (await client.from("klaviyo_profile_links").insert({ customer_id: TEST_IDS.CUSTOMER, klaviyo_profile_id: "browser" })).error,
        ).not.toBeNull();
      }
    });

    it("keeps the sync's functions to the service role", async () => {
      const calls = [
        customer.rpc("claim_klaviyo_profile_jobs", { p_limit: 1 }),
        customer.rpc("claim_klaviyo_event_jobs", { p_limit: 1 }),
        customer.rpc("finish_klaviyo_profile_job", { p_customer_id: TEST_IDS.CUSTOMER, p_seq: 1 }),
        customer.rpc("finish_klaviyo_event_job", { p_event_id: TEST_IDS.CUSTOMER }),
        customer.rpc("get_klaviyo_parent_snapshots", { p_customer_ids: [TEST_IDS.CUSTOMER] }),
        customer.rpc("get_klaviyo_events", { p_event_ids: [] }),
        anon.rpc("get_klaviyo_parent_snapshots", { p_customer_ids: [TEST_IDS.CUSTOMER] }),
        customer.rpc("get_klaviyo_profile_links", { p_customer_ids: [TEST_IDS.CUSTOMER] }),
        customer.rpc("bind_klaviyo_profile", { p_customer_id: TEST_IDS.CUSTOMER, p_klaviyo_profile_id: "browser" }),
        customer.rpc("unbind_klaviyo_profile", { p_customer_id: TEST_IDS.CUSTOMER, p_klaviyo_profile_id: "browser" }),
        anon.rpc("bind_klaviyo_profile", { p_customer_id: TEST_IDS.CUSTOMER, p_klaviyo_profile_id: "browser" }),
        customer.rpc("file_unbound_klaviyo_parents_with_due_events"),
        customer.rpc("file_unbound_klaviyo_parents", { p_customer_ids: [TEST_IDS.CUSTOMER] }),
        customer.rpc("enqueue_klaviyo_profiles", { p_customer_ids: [TEST_IDS.CUSTOMER] }),
        customer.rpc("record_klaviyo_consent_carry", { p_customer_id: TEST_IDS.CUSTOMER }),
        customer.rpc("settle_klaviyo_consent_carry", { p_customer_id: TEST_IDS.CUSTOMER }),
      ];
      for (const { error } of await Promise.all(calls)) {
        expect(error?.code).toBe(FORBIDDEN);
      }
    });
  });

  // -------------------------------------------------------------------------
  // What files a parent
  // -------------------------------------------------------------------------

  describe("the profile outbox", () => {
    it("files the parent when a column the snapshot reads changes, and bumps the seq on the next", async () => {
      await clearProfiles([TEST_IDS.CUSTOMER]);
      expect((await admin.from("profiles").update({ phone: "358401234567" }).eq("id", TEST_IDS.CUSTOMER)).error).toBeNull();
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);

      expect((await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.CUSTOMER)).error).toBeNull();
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(2);
    });

    it("files nothing for a write that changes nothing the snapshot reads", async () => {
      await clearProfiles([TEST_IDS.CUSTOMER]);
      const { data: before } = await admin.from("profiles").select("first_name, registration_completed_at").eq("id", TEST_IDS.CUSTOMER).single();
      // The same name again, and the bookkeeping stamp.
      await admin
        .from("profiles")
        .update({
          first_name: before?.first_name ?? "",
          registration_completed_at: before?.registration_completed_at ?? null,
        })
        .eq("id", TEST_IDS.CUSTOMER);
      expect(await profileRow(TEST_IDS.CUSTOMER)).toBeNull();
    });

    it("files nobody for a write to an account that is not a parent", async () => {
      await clearProfiles([TEST_IDS.GEDU, TEST_IDS.ADMIN]);
      await admin.from("profiles").update({ phone: "358401234567" }).eq("id", TEST_IDS.GEDU);
      await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.GEDU);
      expect(await profileRow(TEST_IDS.GEDU)).toBeNull();
    });

    it("files each parent of a gamer whose gender or linked games change, and not for a name", async () => {
      await clearProfiles([TEST_IDS.CUSTOMER]);
      // Klaviyo holds no gamer's name, so a rename tells it nothing.
      const { data: gamer } = await admin.from("profiles").select("first_name").eq("id", TEST_IDS.GAMER).single();
      await admin.from("profiles").update({ first_name: "Renamed" }).eq("id", TEST_IDS.GAMER);
      expect(await profileRow(TEST_IDS.CUSTOMER)).toBeNull();
      await admin.from("profiles").update({ first_name: gamer?.first_name ?? "" }).eq("id", TEST_IDS.GAMER);

      await admin.from("gamer_profiles").update({ gender: "girl" }).eq("user_id", TEST_IDS.GAMER);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      await admin.from("gamer_profiles").update({ gender: "boy" }).eq("user_id", TEST_IDS.GAMER);

      await admin.from("roblox_accounts").delete().eq("user_id", TEST_IDS.GAMER);
      await clearProfiles([TEST_IDS.CUSTOMER]);
      const linked = await admin
        .from("roblox_accounts")
        .insert({ user_id: TEST_IDS.GAMER, roblox_username: SEED.ROBLOX_USERNAME_GAMER });
      expect(linked.error).toBeNull();
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      await admin.from("roblox_accounts").delete().eq("user_id", TEST_IDS.GAMER);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(2);
    });

    it("files every parent with a seat in a product whose name, topic or billing change", async () => {
      const participationId = await seat(CLUB, "active");
      await clearProfiles([TEST_IDS.CUSTOMER]);

      await admin.from("product_translations").update({ name: "Klaviyo Club II" }).eq("product_id", CLUB).eq("locale", "en");
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      await admin.from("products").update({ topic: "minecraft_java" }).eq("id", CLUB);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(2);
      await admin.from("products").update({ billing_mode: "free" }).eq("id", CLUB);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(3);
      await admin.from("products").update({ billing_mode: "paid" }).eq("id", CLUB);

      await eraseParticipations(admin, (q) => q.eq("id", participationId));
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(5);
    });

    it("files every parent with a seat in a product whose language or location's name changes", async () => {
      const clubSeat = await seat(CLUB, "active");
      const muniSeat = await seat(MUNI, "active");
      await clearProfiles([TEST_IDS.CUSTOMER]);

      await admin.from("products").update({ spoken_language_code: "fi" }).eq("id", CLUB);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      await admin.from("products").update({ spoken_language_code: "en" }).eq("id", CLUB);

      // The municipality club is at the seeded municipality.
      const { data: location } = await admin.from("locations").select("name").eq("id", TEST_IDS.LOCATION_MUNICIPALITY).single();
      await admin.from("locations").update({ name: "Klaviyo Helsinki" }).eq("id", TEST_IDS.LOCATION_MUNICIPALITY);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(3);
      await admin.from("locations").update({ name: location?.name ?? "" }).eq("id", TEST_IDS.LOCATION_MUNICIPALITY);

      await eraseParticipations(admin, (q) => q.in("id", [clubSeat, muniSeat]));
      await clearProfiles([TEST_IDS.CUSTOMER]);
    });
  });

  // -------------------------------------------------------------------------
  // Only a registered parent reaches Klaviyo
  // -------------------------------------------------------------------------

  describe("who reaches Klaviyo", () => {
    /** A fresh password account: a customer row, registered at creation. */
    async function newCustomer(label: string): Promise<string> {
      const { data, error } = await admin.auth.admin.createUser({
        email: `klaviyo-${label}-${uniqueSuffix()}@test.local`,
        password: "testpassword123",
        email_confirm: true,
        user_metadata: { first_name: "Klaviyo", last_name: label, locale: "en" },
      });
      expect(error).toBeNull();
      return data.user?.id ?? "";
    }

    /** As a Google sign-up arrives: a customer row still owing its registration. */
    async function newUnregisteredCustomer(label: string): Promise<string> {
      const userId = await newCustomer(label);
      const owed = await admin.from("profiles").update({ registration_completed_at: null }).eq("id", userId);
      expect(owed.error).toBeNull();
      return userId;
    }

    async function snapshotIds(customerIds: string[]): Promise<string[]> {
      const { data, error } = await admin.rpc("get_klaviyo_parent_snapshots", { p_customer_ids: customerIds });
      expect(error).toBeNull();
      return (data ?? []).map((row) => row.customer_id);
    }

    async function remove(userId: string) {
      expect((await admin.auth.admin.deleteUser(userId)).error).toBeNull();
      await clearProfiles([userId]);
    }

    it("gives a customer who has not finished registering no snapshot, so they never reach Klaviyo", async () => {
      const userId = await newUnregisteredCustomer("unregistered");
      // The OAuth callback's verified-address stamp files them, and the
      // snapshot's silence is what keeps them out.
      await admin.from("profiles").update({ email_verified_at: SOME_PAST }).eq("id", userId);
      expect((await profileRow(userId))?.seq).toBeGreaterThanOrEqual(1);
      expect(await snapshotIds([userId])).toEqual([]);
      await remove(userId);
    });

    it("files the parent when their registration completes, and the snapshot then answers", async () => {
      const userId = await newUnregisteredCustomer("completes");
      await clearProfiles([userId]);

      const stamped = await admin
        .from("profiles")
        .update({ registration_completed_at: SOME_PAST })
        .eq("id", userId);
      expect(stamped.error).toBeNull();
      expect((await profileRow(userId))?.seq).toBe(1);
      expect(await snapshotIds([userId])).toEqual([userId]);
      await remove(userId);
    });

    it("leaves a Google parent's account opening unclaimed until their registration is stamped", async () => {
      const userId = await newUnregisteredCustomer("google-parent");
      // The finish page records the terms first and stamps the registration last.
      const terms = await admin.rpc("record_account_consents", {
        p_customer_id: userId,
        p_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS],
      });
      expect(terms.error).toBeNull();
      expect(await eventRow("account_created", userId)).not.toBeNull();

      expect(await claimEvents([userId])).toEqual([]);
      // Nothing can bind them yet, which is what holds the event back.
      const refused = await admin.rpc("bind_klaviyo_profile", {
        p_customer_id: userId,
        p_klaviyo_profile_id: `klaviyo-${uniqueSuffix()}`,
      });
      expect(refused.error).not.toBeNull();

      // The stamp files them; the event still waits for the profile sync.
      await admin.from("profiles").update({ registration_completed_at: SOME_PAST }).eq("id", userId);
      expect(await profileRow(userId)).not.toBeNull();
      expect(await claimEvents([userId])).toEqual([]);

      // The profile sync binds them and finishes their row.
      await bind(userId);
      await clearProfiles([userId]);
      expect(await claimEvents([userId])).toEqual([
        expect.objectContaining({ kind: "account_created", customer_id: userId }),
      ]);
      await remove(userId);
      await clearLinks([userId]);
    });

    it("files a customer promoted to gedu one last time, with no snapshot, so their Klaviyo profile is deleted", async () => {
      const userId = await newCustomer("promoted");
      // The account was a registered customer, so Klaviyo may hold it.
      expect(await snapshotIds([userId])).toEqual([userId]);
      await clearProfiles([userId]);

      const promoted = await admin.rpc("register_gedu", {
        p_user_id: userId,
        p_first_name: "Klaviyo",
        p_last_name: "Gedu",
        p_locale: "en",
        p_phone: "",
        p_spoken_languages: [],
        p_location_ids: [],
        p_minecraft_username: "",
        p_minecraft_uuid: "",
        p_roblox_username: "",
        p_roblox_user_id: "",
      });
      expect(promoted.error).toBeNull();
      expect((await profileRow(userId))?.seq).toBe(1);
      expect(await snapshotIds([userId])).toEqual([]);

      // A gedu is never filed again.
      await clearProfiles([userId]);
      await admin.from("profiles").update({ phone: "358401234569" }).eq("id", userId);
      expect(await profileRow(userId)).toBeNull();
      await remove(userId);
    });

    it("files every registered parent at a location whose name or country changes, and sends its canonical name alone", async () => {
      const { data: location, error } = await admin
        .from("locations")
        .insert({
          name: "Klaviyo Town",
          type: "municipality",
          parent_id: TEST_IDS.LOCATION_REGION,
          country_code: "FI",
          name_i18n: { sv: "Klaviyostad" },
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      const locationId = location?.id ?? "";
      const { data: before } = await admin.from("profiles").select("home_location_id").eq("id", TEST_IDS.CUSTOMER_2).single();
      await admin.from("profiles").update({ home_location_id: locationId }).eq("id", TEST_IDS.CUSTOMER_2);

      await clearProfiles([TEST_IDS.CUSTOMER_2]);
      await admin.from("locations").update({ name: "Klaviyo City" }).eq("id", locationId);
      expect((await profileRow(TEST_IDS.CUSTOMER_2))?.seq).toBe(1);
      await admin.from("locations").update({ country_code: "SE" }).eq("id", locationId);
      expect((await profileRow(TEST_IDS.CUSTOMER_2))?.seq).toBe(2);

      const { data } = await admin.rpc("get_klaviyo_parent_snapshots", { p_customer_ids: [TEST_IDS.CUSTOMER_2] });
      // Exactly these three keys: the translations stay out of Klaviyo.
      expect(data?.[0]?.snapshot).toEqual(
        expect.objectContaining({
          profile: expect.objectContaining({
            home_location: { id: locationId, name: "Klaviyo City", country_code: "SE" },
          }),
        }),
      );

      await admin.from("profiles").update({ home_location_id: before?.home_location_id ?? null }).eq("id", TEST_IDS.CUSTOMER_2);
      await admin.from("locations").delete().eq("id", locationId);
      await clearProfiles([TEST_IDS.CUSTOMER_2]);
    });
  });

  // -------------------------------------------------------------------------
  // What files an event
  // -------------------------------------------------------------------------

  describe("the event outbox", () => {
    it("files the account opening on a parent's first terms acceptance, and never on the bare insert", async () => {
      const { data, error } = await admin.auth.admin.createUser({
        email: `klaviyo-new-parent-${uniqueSuffix()}@test.local`,
        password: "testpassword123",
        email_confirm: true,
        user_metadata: { first_name: "Klaviyo", last_name: "Parent", locale: "en" },
      });
      expect(error).toBeNull();
      const userId = data.user?.id ?? "";

      // Every gamer and gedu is a customer row for a moment, so the insert
      // alone says nothing about being a parent.
      expect(await profileRow(userId)).toBeNull();
      expect(await eventRow("account_created", userId)).toBeNull();

      const terms = await admin.rpc("record_account_consents", {
        p_customer_id: userId,
        p_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS],
      });
      expect(terms.error).toBeNull();
      expect((await profileRow(userId))?.seq).toBe(1);
      const event = await eventRow("account_created", userId);
      expect(event).toMatchObject({ customer_id: userId, product_id: null, facts: {} });

      // Deleted: still filed, so the sync deletes the Klaviyo profile; its
      // waiting event is gone with it; and the snapshot says nothing.
      expect((await admin.auth.admin.deleteUser(userId)).error).toBeNull();
      expect((await profileRow(userId))?.seq).toBe(2);
      expect(await eventRow("account_created", userId)).toBeNull();
      const snapshots = await admin.rpc("get_klaviyo_parent_snapshots", { p_customer_ids: [userId] });
      expect(snapshots.error).toBeNull();
      expect(snapshots.data).toEqual([]);
      await clearProfiles([userId]);
    });

    it("files an enrolment, a waitlist joined and a seat offered, once each", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const active = await seat(CLUB, "active");
      const enrolled = await eventRow("enrolled", active);
      expect(enrolled).toMatchObject({
        product_id: CLUB,
        unique_id: `enrolled:${active}`,
        facts: GAMER_SEAT_UNTAGGED,
      });

      const waiting = await seat(ENDED, "waitlisted");
      const waitlisted = await eventRow("waitlisted", waiting);
      expect(waitlisted?.product_id).toBe(ENDED);
      expect(waitlisted?.facts).toEqual(WAITLISTED_UNTAGGED);
      expect(await eventRow("enrolled", waiting)).toBeNull();

      const offeredAt = SOME_PAST;
      await admin.from("participations").update({ seat_offer_sent_at: offeredAt }).eq("id", waiting);
      const offered = await eventRow("seat_offered", waiting);
      expect(new Date(offered?.occurred_at ?? "").getTime()).toBe(new Date(offeredAt).getTime());

      // Off the waitlist into the seat: that is an enrolment too.
      await admin.from("participations").update({ status: "active", seat_offer_sent_at: null }).eq("id", waiting);
      expect(await eventRow("enrolled", waiting)).toMatchObject({ product_id: ENDED, facts: GAMER_SEAT_UNTAGGED });

      await eraseParticipations(admin, (q) => q.in("id", [active, waiting]));
    });

    it("files an enrolment for a seat on a free product and on a municipality's contract", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const free = await seat(FREE, "active");
      const muni = await seat(MUNI, "active");
      expect(await eventRow("enrolled", free)).toMatchObject({ product_id: FREE, facts: GAMER_SEAT_UNTAGGED });
      expect(await eventRow("enrolled", muni)).toMatchObject({ product_id: MUNI, facts: GAMER_SEAT_UNTAGGED });
      await eraseParticipations(admin, (q) => q.in("id", [free, muni]));
    });

    it("records the booking's UTM tag and School of Gaming answer the seat writer was handed", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const { data, error } = await admin.rpc("create_booking", {
        p_product_id: FREE,
        p_participant_id: TEST_IDS.GAMER,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
        ...EMPTY_TAG_ARGS,
        p_utm_source: "lynx",
        p_utm_medium: "email",
        p_utm_campaign: "lynx-autumn",
        p_school_of_gaming_marketing_opt_in: true,
      });
      expect(error).toBeNull();
      const participationId = z.object({ participation_id: z.string() }).parse(data).participation_id;

      const { data: written } = await admin
        .from("participations")
        .select("booking:bookings(utm_source, utm_medium, utm_campaign, utm_content, utm_term, school_of_gaming_marketing_opt_in)")
        .eq("id", participationId)
        .single();
      expect(written?.booking).toEqual({
        utm_source: "lynx",
        utm_medium: "email",
        utm_campaign: "lynx-autumn",
        utm_content: "",
        utm_term: "",
        school_of_gaming_marketing_opt_in: true,
      });
      expect(await eventRow("enrolled", participationId)).toMatchObject({
        facts: {
          ...GAMER_SEAT_UNTAGGED,
          ...EMPTY_TAG_FACTS,
          utm_source: "lynx",
          utm_medium: "email",
          utm_campaign: "lynx-autumn",
          marketing_opt_in: true,
        },
      });

      await eraseParticipations(admin, (q) => q.eq("id", participationId));
    });

    it("carries the School of Gaming answer only with the booking, never with a later re-activation", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const adminUser = await createAuthenticatedClient(
        TEST_CREDENTIALS.ADMIN.email,
        TEST_CREDENTIALS.ADMIN.password,
      );
      const { data, error } = await admin.rpc("create_booking", {
        p_product_id: FREE,
        p_participant_id: TEST_IDS.GAMER,
        p_customer_id: TEST_IDS.CUSTOMER,
        p_purchase_shape: "free",
        p_currency: "eur",
        ...EMPTY_TAG_ARGS,
        p_utm_source: "lynx",
        p_school_of_gaming_marketing_opt_in: true,
      });
      expect(error).toBeNull();
      const participationId = z.object({ participation_id: z.string() }).parse(data).participation_id;
      expect(await eventRow("enrolled", participationId)).toMatchObject({
        facts: { utm_source: "lynx", marketing_opt_in: true },
      });

      // The booking's event has been sent, so the next activation files anew.
      await clearEvents([TEST_IDS.CUSTOMER]);
      const demoted = await adminUser.rpc("demote_to_waitlist", { p_participation_id: participationId });
      expect(demoted.error).toBeNull();
      const promoted = await adminUser.rpc("promote_from_waitlist", { p_participation_id: participationId });
      expect(promoted.error).toBeNull();

      // The booking still holds the parent's answer; the re-activation does not repeat it.
      expect(await eventRow("enrolled", participationId)).toMatchObject({
        facts: { ...GAMER_SEAT_UNTAGGED, ...EMPTY_TAG_FACTS, utm_source: "lynx", marketing_opt_in: null },
      });

      await eraseParticipations(admin, (q) => q.eq("id", participationId));
    });

    it("carries a waitlist join's campaign tag on every waitlisted event, and its School of Gaming answer only on the join", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const adminUser = await createAuthenticatedClient(
        TEST_CREDENTIALS.ADMIN.email,
        TEST_CREDENTIALS.ADMIN.password,
      );
      const { data, error } = await customer.rpc("join_product_waitlist", {
        p_product_id: FREE,
        p_participant_id: TEST_IDS.GAMER,
        ...EMPTY_TAG_ARGS,
        p_utm_source: "lynx",
        p_utm_campaign: "lynx-autumn",
        p_school_of_gaming_marketing_opt_in: true,
      });
      expect(error).toBeNull();
      const participationId = z.object({ participation_id: z.string() }).parse(data).participation_id;

      const { data: written } = await admin
        .from("participations")
        .select("booking:bookings(utm_source, utm_campaign, school_of_gaming_marketing_opt_in)")
        .eq("id", participationId)
        .single();
      expect(written?.booking).toEqual({
        utm_source: "lynx",
        utm_campaign: "lynx-autumn",
        school_of_gaming_marketing_opt_in: true,
      });
      expect((await eventRow("waitlisted", participationId))?.facts).toEqual({
        ...WAITLISTED_UNTAGGED,
        ...EMPTY_TAG_FACTS,
        utm_source: "lynx",
        utm_campaign: "lynx-autumn",
        marketing_opt_in: true,
      });

      // Promoted into the seat: the enrolment keeps the tag but not the answer.
      const promoted = await adminUser.rpc("promote_from_waitlist", { p_participation_id: participationId });
      expect(promoted.error).toBeNull();
      expect(await eventRow("enrolled", participationId)).toMatchObject({
        facts: {
          ...GAMER_SEAT_UNTAGGED,
          ...EMPTY_TAG_FACTS,
          utm_source: "lynx",
          utm_campaign: "lynx-autumn",
          marketing_opt_in: null,
        },
      });

      // Demoted back onto the waitlist: that waitlisted event keeps the tag of
      // the visit that made the booking, but carries no answer.
      await clearEvents([TEST_IDS.CUSTOMER]);
      const demoted = await adminUser.rpc("demote_to_waitlist", { p_participation_id: participationId });
      expect(demoted.error).toBeNull();
      expect((await eventRow("waitlisted", participationId))?.facts).toEqual({
        ...WAITLISTED_UNTAGGED,
        ...EMPTY_TAG_FACTS,
        utm_source: "lynx",
        utm_campaign: "lynx-autumn",
      });

      await eraseParticipations(admin, (q) => q.eq("id", participationId));
    });

    it("tells a parent's own seat apart from their gamer's", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const { data, error } = await admin
        .from("participations")
        .insert({ product_id: FREE, participant_id: TEST_IDS.CUSTOMER, customer_id: TEST_IDS.CUSTOMER, status: "active" })
        .select("id")
        .single();
      expect(error).toBeNull();
      const own = data?.id ?? "";
      expect(await eventRow("enrolled", own)).toMatchObject({
        facts: { ...GAMER_SEAT_UNTAGGED, seat_holder: "parent", gamer_birth_year: null, gamer_gender: null },
      });
      await eraseParticipations(admin, (q) => q.eq("id", own));
    });

    describe("attendance", () => {
      const GROUP = "00000000-0000-0000-0000-000000000934";
      let sessionId = "";
      let groupSeat = "";

      async function sessionEvents(): Promise<EventOutbox[]> {
        const { data, error } = await admin
          .from("klaviyo_event_outbox")
          .select("*")
          .eq("kind", "session")
          .eq("customer_id", TEST_IDS.CUSTOMER)
          .order("enqueued_at");
        expect(error).toBeNull();
        return data ?? [];
      }

      beforeAll(async () => {
        expect((await admin.from("product_groups").insert({ id: GROUP, product_id: CLUB, name: "Klaviyo crew" })).error).toBeNull();
        const placed = await admin
          .from("participations")
          .insert({ product_id: CLUB, participant_id: TEST_IDS.GAMER, customer_id: TEST_IDS.CUSTOMER, status: "active", group_id: GROUP })
          .select("id")
          .single();
        expect(placed.error).toBeNull();
        groupSeat = placed.data?.id ?? "";
        const session = await admin
          .from("group_sessions")
          .insert({
            group_id: GROUP,
            session_date: "2026-10-28",
            starts_at: "2026-10-28T15:30:00Z",
            ends_at: "2026-10-28T16:30:00Z",
          })
          .select("id")
          .single();
        expect(session.error).toBeNull();
        sessionId = session.data?.id ?? "";
      });

      afterAll(async () => {
        await eraseParticipations(admin, (q) => q.eq("id", groupSeat));
        await admin.from("product_groups").delete().eq("id", GROUP);
      });

      it("files one session event per mark and per status it is corrected to, and nothing for a deleted mark", async () => {
        await clearEvents([TEST_IDS.CUSTOMER]);
        const marked = await admin
          .from("session_attendance")
          .insert({ session_id: sessionId, participant_id: TEST_IDS.GAMER, status: "present" })
          .select("id, recorded_at")
          .single();
        expect(marked.error).toBeNull();
        const markId = marked.data?.id ?? "";

        const [present] = await sessionEvents();
        expect(present).toMatchObject({
          source_id: markId,
          product_id: CLUB,
          unique_id: `session:${sessionId}:${TEST_IDS.GAMER}:present`,
          facts: {
            seat_holder: "gamer",
            gamer_birth_year: SEED.GAMER_BIRTH.birth_year,
            gamer_gender: "boy",
            attended: true,
            session_date: "2026-10-28",
          },
        });
        expect(new Date(present.occurred_at).getTime()).toBe(new Date(marked.data?.recorded_at ?? "").getTime());

        // The same status again is no new mark.
        await admin.from("session_attendance").update({ status: "present" }).eq("id", markId);
        expect(await sessionEvents()).toHaveLength(1);

        await admin.from("session_attendance").update({ status: "absent" }).eq("id", markId);
        const events = await sessionEvents();
        expect(events).toHaveLength(2);
        expect(events[1]).toMatchObject({
          unique_id: `session:${sessionId}:${TEST_IDS.GAMER}:absent`,
          facts: { attended: false },
        });

        const { data, error } = await admin.rpc("get_klaviyo_events", { p_event_ids: events.map((e) => e.id) });
        expect(error).toBeNull();
        const rows = (data ?? []).map((row) => klaviyoEventRow.parse(row));
        expect(new Set(rows.map((row) => row.unique_id)).size).toBe(2);
        const absent = rows.find((row) => row.unique_id.endsWith(":absent"));
        expect(absent?.kind === "session" && absent.properties.session_starts_at).toBeTruthy();

        await admin.from("session_attendance").delete().eq("id", markId);
        expect(await sessionEvents()).toHaveLength(2);
        await clearEvents([TEST_IDS.CUSTOMER]);
      });

      it("files nothing for a mark nobody holds a seat for", async () => {
        await clearEvents([TEST_IDS.CUSTOMER_2]);
        const marked = await admin
          .from("session_attendance")
          .insert({ session_id: sessionId, participant_id: TEST_IDS.GAMER_2, status: "present" })
          .select("id")
          .single();
        expect(marked.error).toBeNull();
        const { data } = await admin.from("klaviyo_event_outbox").select("id").eq("source_id", marked.data?.id ?? "");
        expect(data).toEqual([]);
        await admin.from("session_attendance").delete().eq("id", marked.data?.id ?? "");
      });
    });

    describe("the School of Gaming ask", () => {
      it("may be put on a product's signup panel, while set_marketing_consent still refuses the answer", async () => {
        const staff = await createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password);
        const asked = await staff.rpc("admin_set_product_marketing_consents", {
          p_product_id: FREE,
          p_consent_types: ["school_of_gaming", "lynx_educate"],
        });
        expect(asked.error).toBeNull();
        const { data } = await admin.from("product_marketing_consents").select("consent_type").eq("product_id", FREE);
        expect((data ?? []).map((row) => row.consent_type).sort()).toEqual(["lynx_educate", "school_of_gaming"]);

        const answered = await customer.rpc("set_marketing_consent", {
          p_consent_type: "school_of_gaming",
          p_granted: true,
          p_source: "enrolment",
        });
        expect(answered.error?.code).toBe(CHECK_VIOLATION);

        expect((await staff.rpc("admin_set_product_marketing_consents", { p_product_id: FREE, p_consent_types: [] })).error).toBeNull();
      });
    });

    it("files the parent for a payment, and no event", async () => {
      await clearProfiles([TEST_IDS.CUSTOMER]);
      await clearEvents([TEST_IDS.CUSTOMER]);
      const { data, error } = await admin
        .from("payments")
        .insert({
          customer_id: TEST_IDS.CUSTOMER,
          amount_cents: 4900,
          currency: "eur",
          purpose: "single_payment",
          stripe_event_id: `evt_klaviyo_${uniqueSuffix()}_a`,
          metadata: { productId: CLUB },
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      paymentIds.push(data?.id ?? "");

      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      const events = await admin.from("klaviyo_event_outbox").select("id").eq("customer_id", TEST_IDS.CUSTOMER);
      expect(events.data).toEqual([]);
    });

    it("files nothing for a subscription asked to cancel, and one cancelled event when its seat ends", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const participationId = await seat(CLUB, "active");
      const { data, error } = await admin
        .from("family_subscriptions")
        .insert({
          customer_id: TEST_IDS.CUSTOMER,
          participation_id: participationId,
          stripe_subscription_id: `sub_klaviyo_${uniqueSuffix()}`,
          stripe_customer_id: "cus_klaviyo",
          currency: "eur",
          status: "active",
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      const subscriptionId = data?.id ?? "";

      await clearEvents([TEST_IDS.CUSTOMER]);
      await admin.from("family_subscriptions").update({ status: "canceling" }).eq("id", subscriptionId);
      const asked = await admin.from("klaviyo_event_outbox").select("id").eq("customer_id", TEST_IDS.CUSTOMER);
      expect(asked.data).toEqual([]);

      const ended = await admin.rpc("end_participation", {
        p_participation_id: participationId,
        p_reason: "subscription_cancelled",
      });
      expect(ended.error).toBeNull();
      const { data: endedSeat } = await admin
        .from("participations")
        .select("ended_at")
        .eq("id", participationId)
        .single();

      const all = await admin.from("klaviyo_event_outbox").select("*").eq("customer_id", TEST_IDS.CUSTOMER);
      expect(all.data).toHaveLength(1);
      const event = all.data?.[0];
      expect(event).toMatchObject({
        kind: "cancelled",
        source_id: participationId,
        product_id: CLUB,
        unique_id: `cancelled:${participationId}`,
      });
      expect(event?.facts).toEqual({
        seat_holder: "gamer",
        gamer_birth_year: SEED.GAMER_BIRTH.birth_year,
        gamer_gender: "boy",
        reason: "subscription_cancelled",
      });
      expect(new Date(event?.occurred_at ?? "").getTime()).toBe(new Date(endedSeat?.ended_at ?? "").getTime());

      const read = await admin.rpc("get_klaviyo_events", { p_event_ids: [event?.id ?? ""] });
      expect(read.error).toBeNull();
      const [row] = (read.data ?? []).map((r) => klaviyoEventRow.parse(r));
      expect(row).toMatchObject({ kind: "cancelled", properties: { reason: "subscription_cancelled" } });
      expect(row.properties.product?.billing_mode).toBe("paid");

      // A redelivered end writes nothing, so nothing is filed again.
      await clearEvents([TEST_IDS.CUSTOMER]);
      expect((await admin.rpc("end_participation", {
        p_participation_id: participationId,
        p_reason: "subscription_cancelled",
      })).error).toBeNull();
      expect(await eventRow("cancelled", participationId)).toBeNull();

      await admin.from("family_subscriptions").delete().eq("id", subscriptionId);
      await eraseParticipations(admin, (q) => q.eq("id", participationId));
      await clearEvents([TEST_IDS.CUSTOMER]);
    });

    it("files a cancelled event for an admin's removal of a parent's own seat on a free product", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const { data, error } = await admin
        .from("participations")
        .insert({ product_id: FREE, participant_id: TEST_IDS.CUSTOMER, customer_id: TEST_IDS.CUSTOMER, status: "active" })
        .select("id")
        .single();
      expect(error).toBeNull();
      const own = data?.id ?? "";
      const staff = await createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password);
      const removed = await staff.rpc("admin_remove_participation", { p_product_id: FREE, p_participation_id: own });
      expect(removed.error).toBeNull();

      expect(await eventRow("cancelled", own)).toMatchObject({
        product_id: FREE,
        facts: { seat_holder: "parent", gamer_birth_year: null, gamer_gender: null, reason: "admin_removed" },
      });

      await eraseParticipations(admin, (q) => q.eq("id", own));
      await clearEvents([TEST_IDS.CUSTOMER]);
    });

    it("files no cancelled event for a waitlisted row leaving the line", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const waiting = await seat(FREE, "waitlisted");
      expect((await admin.rpc("end_participation", {
        p_participation_id: waiting,
        p_reason: "admin_removed",
      })).error).toBeNull();
      expect(await eventRow("cancelled", waiting)).toBeNull();
      await clearEvents([TEST_IDS.CUSTOMER]);
    });

    describe("a seat moved to another product", () => {
      /** A move's unique id: the kind, the seat, the product the event names and the moment, in UTC to the microsecond. */
      const MOVE_ID = /^(cancelled|enrolled):([0-9a-f-]{36}):([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)$/;

      async function seatEvents(seatId: string): Promise<EventOutbox[]> {
        const { data, error } = await admin
          .from("klaviyo_event_outbox")
          .select("*")
          .eq("source_id", seatId)
          .order("occurred_at")
          // A move's pair shares its moment; its ids put the cancellation first.
          .order("unique_id");
        expect(error).toBeNull();
        return data ?? [];
      }

      async function move(seatId: string, from: string, to: string) {
        const staff = await createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password);
        const { error } = await staff.rpc("admin_move_unsubscribed_participation", {
          p_participation_id: seatId,
          p_target_product_id: to,
          p_expected_source_product_id: from,
        });
        expect(error).toBeNull();
      }

      it("files a cancelled event on the product it left and an enrolled one on the product it joined, at one moment", async () => {
        const seatId = await seat(FREE, "active");
        await clearEvents([TEST_IDS.CUSTOMER]);

        await move(seatId, FREE, MUNI);

        const events = await seatEvents(seatId);
        expect(events.map((e) => [e.kind, e.product_id])).toEqual([
          ["cancelled", FREE],
          ["enrolled", MUNI],
        ]);
        const [cancelled, enrolled] = events;
        expect(cancelled.facts).toEqual({
          seat_holder: "gamer",
          gamer_birth_year: SEED.GAMER_BIRTH.birth_year,
          gamer_gender: "boy",
          reason: "moved",
        });
        expect(enrolled.facts).toEqual(GAMER_SEAT_UNTAGGED);
        expect(cancelled.occurred_at).toBe(enrolled.occurred_at);

        const cancelledId = MOVE_ID.exec(cancelled.unique_id);
        const enrolledId = MOVE_ID.exec(enrolled.unique_id);
        expect(cancelledId?.slice(1, 4)).toEqual(["cancelled", seatId, FREE]);
        expect(enrolledId?.slice(1, 4)).toEqual(["enrolled", seatId, MUNI]);
        expect(cancelledId?.[4]).toBe(enrolledId?.[4]);
        expect(new Date(cancelledId?.[4] ?? "").getTime()).toBe(new Date(cancelled.occurred_at).getTime());

        // The drain reads the move's reason through the contract.
        const read = await admin.rpc("get_klaviyo_events", { p_event_ids: [cancelled.id] });
        expect(read.error).toBeNull();
        const [row] = (read.data ?? []).map((r) => klaviyoEventRow.parse(r));
        expect(row).toMatchObject({ kind: "cancelled", properties: { reason: "moved", product: { id: FREE } } });

        await eraseParticipations(admin, (q) => q.eq("id", seatId));
        await clearEvents([TEST_IDS.CUSTOMER]);
      });

      it("carries a booked seat's campaign tag onto the product it joined, and never its School of Gaming answer", async () => {
        await clearEvents([TEST_IDS.CUSTOMER]);
        const { data, error } = await admin.rpc("create_booking", {
          p_product_id: FREE,
          p_participant_id: TEST_IDS.GAMER,
          p_customer_id: TEST_IDS.CUSTOMER,
          p_purchase_shape: "free",
          p_currency: "eur",
          ...EMPTY_TAG_ARGS,
          p_utm_source: "lynx",
          p_utm_campaign: "lynx-autumn",
          p_school_of_gaming_marketing_opt_in: true,
        });
        expect(error).toBeNull();
        const seatId = z.object({ participation_id: z.string() }).parse(data).participation_id;
        await clearEvents([TEST_IDS.CUSTOMER]);

        await move(seatId, FREE, MUNI);

        const enrolled = (await seatEvents(seatId)).find((e) => e.kind === "enrolled");
        expect(enrolled?.product_id).toBe(MUNI);
        expect(enrolled?.facts).toEqual({
          ...GAMER_SEAT_UNTAGGED,
          ...EMPTY_TAG_FACTS,
          utm_source: "lynx",
          utm_campaign: "lynx-autumn",
          marketing_opt_in: null,
        });

        await eraseParticipations(admin, (q) => q.eq("id", seatId));
        await clearEvents([TEST_IDS.CUSTOMER]);
      });

      it("files its own pair for every move, back and forth, and its end under the seat's own id", async () => {
        const seatId = await seat(FREE, "active");
        await clearEvents([TEST_IDS.CUSTOMER]);

        await move(seatId, FREE, MUNI);
        await move(seatId, MUNI, FREE);
        await move(seatId, FREE, MUNI);
        await move(seatId, MUNI, FREE);

        const events = await seatEvents(seatId);
        expect(events.map((e) => [e.kind, e.product_id])).toEqual([
          ["cancelled", FREE], ["enrolled", MUNI],
          ["cancelled", MUNI], ["enrolled", FREE],
          ["cancelled", FREE], ["enrolled", MUNI],
          ["cancelled", MUNI], ["enrolled", FREE],
        ]);
        expect(events.every((e) => MOVE_ID.test(e.unique_id))).toBe(true);
        expect(new Set(events.map((e) => e.unique_id)).size).toBe(8);
        expect(new Set(events.map((e) => e.occurred_at)).size).toBe(4);

        // Ending the seat is not a move: it files what it always has, under the seat's own id.
        await clearEvents([TEST_IDS.CUSTOMER]);
        expect((await admin.rpc("end_participation", {
          p_participation_id: seatId,
          p_reason: "admin_removed",
        })).error).toBeNull();
        expect(await seatEvents(seatId)).toEqual([
          expect.objectContaining({
            kind: "cancelled",
            product_id: FREE,
            unique_id: `cancelled:${seatId}`,
            facts: {
              seat_holder: "gamer",
              gamer_birth_year: SEED.GAMER_BIRTH.birth_year,
              gamer_gender: "boy",
              reason: "admin_removed",
            },
          }),
        ]);

        await eraseParticipations(admin, (q) => q.eq("id", seatId));
        await clearEvents([TEST_IDS.CUSTOMER]);
      });
    });
  });

  // -------------------------------------------------------------------------
  // The lease
  // -------------------------------------------------------------------------

  describe("the lease", () => {
    it("claims a due row once, and a finish against a moved seq hands it back", async () => {
      await clearProfiles([TEST_IDS.CUSTOMER_2]);
      await admin.from("profiles").update({ phone: "358401234568" }).eq("id", TEST_IDS.CUSTOMER_2);

      const claimed = await admin.rpc("claim_klaviyo_profile_jobs", { p_limit: 10, p_customer_ids: [TEST_IDS.CUSTOMER_2] });
      expect(claimed.error).toBeNull();
      expect(claimed.data).toEqual([{ customer_id: TEST_IDS.CUSTOMER_2, seq: 1, consent_carry_owed: false }]);
      // Leased: a second claim skips it.
      const again = await admin.rpc("claim_klaviyo_profile_jobs", { p_limit: 10, p_customer_ids: [TEST_IDS.CUSTOMER_2] });
      expect(again.data).toEqual([]);

      // The parent changes mid-sync: the finish answers "run it again".
      await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.CUSTOMER_2);
      const moved = await admin.rpc("finish_klaviyo_profile_job", { p_customer_id: TEST_IDS.CUSTOMER_2, p_seq: 1 });
      expect(moved.data).toBe(true);
      expect((await profileRow(TEST_IDS.CUSTOMER_2))?.leased_until).toBeNull();

      const rerun = await admin.rpc("claim_klaviyo_profile_jobs", { p_limit: 10, p_customer_ids: [TEST_IDS.CUSTOMER_2] });
      expect(rerun.data).toEqual([{ customer_id: TEST_IDS.CUSTOMER_2, seq: 2, consent_carry_owed: false }]);
      const done = await admin.rpc("finish_klaviyo_profile_job", { p_customer_id: TEST_IDS.CUSTOMER_2, p_seq: 2 });
      expect(done.data).toBe(false);
      expect(await profileRow(TEST_IDS.CUSTOMER_2)).toBeNull();
    });

    it("backs a failure off, parks it after twelve, and an enqueue re-arms it", async () => {
      await clearProfiles([TEST_IDS.CUSTOMER_2]);
      await admin.from("profiles").update({ phone: "358401234568" }).eq("id", TEST_IDS.CUSTOMER_2);
      await admin.rpc("claim_klaviyo_profile_jobs", { p_limit: 10, p_customer_ids: [TEST_IDS.CUSTOMER_2] });

      const { notBefore, notAfter } = await dbInterval(async () =>
        admin.rpc("finish_klaviyo_profile_job", { p_customer_id: TEST_IDS.CUSTOMER_2, p_seq: 1, p_error: "Klaviyo said 503" }),
      );
      const backedOff = await profileRow(TEST_IDS.CUSTOMER_2);
      expect(backedOff).toMatchObject({ attempts: 1, last_error: "Klaviyo said 503", leased_until: null });
      // 2^1 minutes from the finish, on the database's clock.
      const nextAttempt = new Date(backedOff?.next_attempt_at ?? "").getTime();
      expect(nextAttempt).toBeGreaterThanOrEqual(notBefore.getTime() + 2 * 60_000);
      expect(nextAttempt).toBeLessThanOrEqual(notAfter.getTime() + 2 * 60_000);

      await admin.from("klaviyo_profile_outbox").update({ attempts: 12 }).eq("customer_id", TEST_IDS.CUSTOMER_2);
      await admin.rpc("finish_klaviyo_profile_job", { p_customer_id: TEST_IDS.CUSTOMER_2, p_seq: 1, p_error: "again" });
      expect((await profileRow(TEST_IDS.CUSTOMER_2))?.next_attempt_at).toBe("infinity");

      await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.CUSTOMER_2);
      const rearmed = await profileRow(TEST_IDS.CUSTOMER_2);
      expect(rearmed).toMatchObject({ seq: 2, attempts: 0 });
      // Due by the database's own clock: the claim takes it.
      const reclaimed = await admin.rpc("claim_klaviyo_profile_jobs", { p_limit: 10, p_customer_ids: [TEST_IDS.CUSTOMER_2] });
      expect(reclaimed.data).toEqual([{ customer_id: TEST_IDS.CUSTOMER_2, seq: 2, consent_carry_owed: false }]);
      await clearProfiles([TEST_IDS.CUSTOMER_2]);
    });

    describe("a consent carry", () => {
      async function claimProfile() {
        const { data, error } = await admin.rpc("claim_klaviyo_profile_jobs", {
          p_limit: 10,
          p_customer_ids: [TEST_IDS.CUSTOMER_2],
        });
        expect(error).toBeNull();
        return data ?? [];
      }

      async function finish(seq: number, error?: string) {
        const finished = await admin.rpc("finish_klaviyo_profile_job", {
          p_customer_id: TEST_IDS.CUSTOMER_2,
          p_seq: seq,
          ...(error === undefined ? {} : { p_error: error }),
        });
        expect(finished.error).toBeNull();
        return finished.data;
      }

      async function record() {
        const recorded = await admin.rpc("record_klaviyo_consent_carry", { p_customer_id: TEST_IDS.CUSTOMER_2 });
        expect(recorded.error).toBeNull();
      }

      async function settle() {
        const settled = await admin.rpc("settle_klaviyo_consent_carry", { p_customer_id: TEST_IDS.CUSTOMER_2 });
        expect(settled.error).toBeNull();
      }

      /** Files CUSTOMER_2 afresh: a row at seq 1, due, owing nothing. */
      beforeEach(async () => {
        await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.CUSTOMER_2);
        await clearProfiles([TEST_IDS.CUSTOMER_2]);
        await admin.from("profiles").update({ phone: "358401234568" }).eq("id", TEST_IDS.CUSTOMER_2);
      });

      afterAll(async () => {
        await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.CUSTOMER_2);
        await clearProfiles([TEST_IDS.CUSTOMER_2]);
      });

      it("is refused for a parent with no row to keep it on, and settling one is a no-op", async () => {
        await clearProfiles([TEST_IDS.CUSTOMER_2]);
        const refused = await admin.rpc("record_klaviyo_consent_carry", { p_customer_id: TEST_IDS.CUSTOMER_2 });
        expect(refused.error?.code).toBe("P0002");
        await settle();
        expect(await profileRow(TEST_IDS.CUSTOMER_2)).toBeNull();
      });

      it("survives a failure, its backoff, parking and a fresh filing, and the claim hands it on", async () => {
        await claimProfile();
        await record();
        expect(await finish(1, "Klaviyo said 503")).toBe(false);
        expect(await profileRow(TEST_IDS.CUSTOMER_2)).toMatchObject({ consent_carry_owed: true, attempts: 1 });

        await admin.from("klaviyo_profile_outbox").update({ attempts: 12 }).eq("customer_id", TEST_IDS.CUSTOMER_2);
        await finish(1, "again");
        expect(await profileRow(TEST_IDS.CUSTOMER_2)).toMatchObject({
          consent_carry_owed: true,
          next_attempt_at: "infinity",
        });

        // The parent changes again: the seq moves, the row re-arms, and the carry stays owed.
        await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.CUSTOMER_2);
        expect(await profileRow(TEST_IDS.CUSTOMER_2)).toMatchObject({ seq: 2, attempts: 0, consent_carry_owed: true });
        expect(await claimProfile()).toEqual([
          { customer_id: TEST_IDS.CUSTOMER_2, seq: 2, consent_carry_owed: true },
        ]);
      });

      it("keeps the row a successful sync finishes while the carry is owed, and finishes it once settled", async () => {
        await claimProfile();
        await record();

        // A sync that finished without carrying — one running alongside after its lease lapsed.
        expect(await finish(1)).toBe(true);
        expect(await profileRow(TEST_IDS.CUSTOMER_2)).toMatchObject({ consent_carry_owed: true, leased_until: null });

        expect(await claimProfile()).toEqual([
          { customer_id: TEST_IDS.CUSTOMER_2, seq: 1, consent_carry_owed: true },
        ]);
        await settle();
        expect(await finish(1)).toBe(false);
        expect(await profileRow(TEST_IDS.CUSTOMER_2)).toBeNull();
      });
    });

    it("claims, sends and finishes an event", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const participationId = await seat(CLUB, "active");
      // The parent's profile is bound and current.
      await clearLinks([TEST_IDS.CUSTOMER]);
      await bind(TEST_IDS.CUSTOMER);
      await clearProfiles([TEST_IDS.CUSTOMER]);
      const claimed = await claimEvents([TEST_IDS.CUSTOMER]);
      expect(claimed).toHaveLength(1);
      const eventId = claimed[0]?.event_id ?? "";
      expect(claimed[0]).toMatchObject({ kind: "enrolled", customer_id: TEST_IDS.CUSTOMER });

      const failed = await admin.rpc("finish_klaviyo_event_job", { p_event_id: eventId, p_error: "boom" });
      expect(failed.error).toBeNull();
      expect(await eventRow("enrolled", participationId)).toMatchObject({ attempts: 1, last_error: "boom" });

      await admin.rpc("finish_klaviyo_event_job", { p_event_id: eventId });
      expect(await eventRow("enrolled", participationId)).toBeNull();
      await eraseParticipations(admin, (q) => q.eq("id", participationId));
      await clearLinks([TEST_IDS.CUSTOMER]);
    });
  });

  // -------------------------------------------------------------------------
  // The binding
  // -------------------------------------------------------------------------

  describe("the binding", () => {
    /** A parent id no profile row carries: the binding has no foreign key. */
    function goneParent(): string {
      return crypto.randomUUID();
    }

    async function links(customerIds: string[]) {
      const { data, error } = await admin.rpc("get_klaviyo_profile_links", { p_customer_ids: customerIds });
      expect(error).toBeNull();
      return data ?? [];
    }

    it("binds a parent once, answering the id already bound to a second bind", async () => {
      const parent = goneParent();
      const first = await bind(parent);

      const again = await admin.rpc("bind_klaviyo_profile", {
        p_customer_id: parent,
        p_klaviyo_profile_id: `klaviyo-${uniqueSuffix()}`,
      });
      expect(again.error).toBeNull();
      expect(again.data).toBe(first);
      expect(await links([parent])).toEqual([{ customer_id: parent, klaviyo_profile_id: first }]);
      await clearLinks([parent]);
    });

    it("refuses to bind a Klaviyo profile another parent holds", async () => {
      const [holder, other] = [goneParent(), goneParent()];
      const klaviyoId = await bind(holder);

      const refused = await admin.rpc("bind_klaviyo_profile", {
        p_customer_id: other,
        p_klaviyo_profile_id: klaviyoId,
      });
      expect(refused.error?.code).toBe("23505");
      expect(await links([holder, other])).toEqual([{ customer_id: holder, klaviyo_profile_id: klaviyoId }]);
      await clearLinks([holder]);
    });

    it("reads only the named parents that are bound", async () => {
      const [bound, unbound] = [goneParent(), goneParent()];
      const klaviyoId = await bind(bound);
      expect(await links([bound, unbound])).toEqual([{ customer_id: bound, klaviyo_profile_id: klaviyoId }]);
      await clearLinks([bound]);
    });

    it("unbinds only while the binding still names the given Klaviyo id", async () => {
      const parent = goneParent();
      const klaviyoId = await bind(parent);

      const stale = await admin.rpc("unbind_klaviyo_profile", {
        p_customer_id: parent,
        p_klaviyo_profile_id: `klaviyo-${uniqueSuffix()}`,
      });
      expect(stale.error).toBeNull();
      expect(stale.data).toBe(false);
      expect(await links([parent])).toHaveLength(1);

      const cleared = await admin.rpc("unbind_klaviyo_profile", {
        p_customer_id: parent,
        p_klaviyo_profile_id: klaviyoId,
      });
      expect(cleared.data).toBe(true);
      expect(await links([parent])).toEqual([]);

      const again = await admin.rpc("unbind_klaviyo_profile", {
        p_customer_id: parent,
        p_klaviyo_profile_id: klaviyoId,
      });
      expect(again.data).toBe(false);
    });

    it("files a parent it unbinds who is still a customer, so the next profile sync binds them afresh", async () => {
      await clearLinks([TEST_IDS.CUSTOMER]);
      const klaviyoId = await bind(TEST_IDS.CUSTOMER);
      await clearProfiles([TEST_IDS.CUSTOMER]);

      const stale = await admin.rpc("unbind_klaviyo_profile", {
        p_customer_id: TEST_IDS.CUSTOMER,
        p_klaviyo_profile_id: `klaviyo-${uniqueSuffix()}`,
      });
      expect(stale.data).toBe(false);
      expect(await profileRow(TEST_IDS.CUSTOMER)).toBeNull();

      const unbound = await admin.rpc("unbind_klaviyo_profile", {
        p_customer_id: TEST_IDS.CUSTOMER,
        p_klaviyo_profile_id: klaviyoId,
      });
      expect(unbound.data).toBe(true);
      expect(await profileRow(TEST_IDS.CUSTOMER)).not.toBeNull();
      await clearProfiles([TEST_IDS.CUSTOMER]);
    });

    describe("an admin's read of a parent's Klaviyo id", () => {
      it("answers the bound id to an admin, and NULL for a parent who is not bound", async () => {
        const adminUser = await createAuthenticatedClient(
          TEST_CREDENTIALS.ADMIN.email,
          TEST_CREDENTIALS.ADMIN.password,
        );
        await clearLinks([TEST_IDS.CUSTOMER]);
        const klaviyoId = await bind(TEST_IDS.CUSTOMER);

        const bound = await adminUser.rpc("get_admin_klaviyo_profile_id", { p_customer_id: TEST_IDS.CUSTOMER });
        expect(bound.error).toBeNull();
        expect(adminKlaviyoProfileId.parse(bound.data)).toBe(klaviyoId);

        const unbound = await adminUser.rpc("get_admin_klaviyo_profile_id", { p_customer_id: goneParent() });
        expect(unbound.error).toBeNull();
        expect(adminKlaviyoProfileId.parse(unbound.data)).toBeNull();
        await clearLinks([TEST_IDS.CUSTOMER]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
      });

      it("files a registered parent it finds unbound for the sync that binds them, once", async () => {
        const adminUser = await createAuthenticatedClient(
          TEST_CREDENTIALS.ADMIN.email,
          TEST_CREDENTIALS.ADMIN.password,
        );
        await clearLinks([TEST_IDS.CUSTOMER]);
        await clearProfiles([TEST_IDS.CUSTOMER]);

        const first = await adminUser.rpc("get_admin_klaviyo_profile_id", { p_customer_id: TEST_IDS.CUSTOMER });
        expect(first.error).toBeNull();
        expect(adminKlaviyoProfileId.parse(first.data)).toBeNull();
        expect(await profileRow(TEST_IDS.CUSTOMER)).toMatchObject({ seq: 1, attempts: 0 });

        // Looking again leaves the filing as it was, its backoff included.
        await admin
          .from("klaviyo_profile_outbox")
          .update({ attempts: 3 })
          .eq("customer_id", TEST_IDS.CUSTOMER);
        const again = await adminUser.rpc("get_admin_klaviyo_profile_id", { p_customer_id: TEST_IDS.CUSTOMER });
        expect(again.error).toBeNull();
        expect(await profileRow(TEST_IDS.CUSTOMER)).toMatchObject({ seq: 1, attempts: 3 });
        await clearProfiles([TEST_IDS.CUSTOMER]);
      });

      it("answers how many it filed, to the service role the Settings route reads with", async () => {
        await clearLinks([TEST_IDS.CUSTOMER]);
        await clearProfiles([TEST_IDS.CUSTOMER]);

        const filed = await admin.rpc("file_unbound_klaviyo_parents", { p_customer_ids: [TEST_IDS.CUSTOMER] });
        expect(filed.error).toBeNull();
        expect(filed.data).toBe(1);
        expect(await profileRow(TEST_IDS.CUSTOMER)).not.toBeNull();

        const again = await admin.rpc("file_unbound_klaviyo_parents", { p_customer_ids: [TEST_IDS.CUSTOMER] });
        expect(again.data).toBe(0);
        await clearProfiles([TEST_IDS.CUSTOMER]);
      });

      it("files nobody bound, nobody owing their registration and nobody who is not a parent", async () => {
        const adminUser = await createAuthenticatedClient(
          TEST_CREDENTIALS.ADMIN.email,
          TEST_CREDENTIALS.ADMIN.password,
        );
        const looked = [TEST_IDS.CUSTOMER, TEST_IDS.GOOGLE_CUSTOMER, TEST_IDS.GEDU];
        await clearLinks([TEST_IDS.CUSTOMER]);
        await bind(TEST_IDS.CUSTOMER);
        await clearProfiles(looked);

        for (const customerId of looked) {
          const { error } = await adminUser.rpc("get_admin_klaviyo_profile_id", { p_customer_id: customerId });
          expect(error).toBeNull();
          expect(await profileRow(customerId)).toBeNull();
        }
        await clearLinks([TEST_IDS.CUSTOMER]);
      });

      it("refuses a parent, a gedu and anyone signed out", async () => {
        const gedu = await createAuthenticatedClient(TEST_CREDENTIALS.GEDU.email, TEST_CREDENTIALS.GEDU.password);
        for (const client of [customer, gedu, anon]) {
          const { data, error } = await client.rpc("get_admin_klaviyo_profile_id", {
            p_customer_id: TEST_IDS.CUSTOMER,
          });
          expect(error?.code).toBe(FORBIDDEN);
          expect(data).toBeNull();
        }
      });
    });

    it("files nobody for a gone parent it unbinds", async () => {
      const parent = goneParent();
      const klaviyoId = await bind(parent);
      const unbound = await admin.rpc("unbind_klaviyo_profile", {
        p_customer_id: parent,
        p_klaviyo_profile_id: klaviyoId,
      });
      expect(unbound.data).toBe(true);
      expect(await profileRow(parent)).toBeNull();
    });

    describe("files a registered parent with a due event and no binding, whom the claim would never take", () => {
      const gone = goneParent();
      let participationId = "";

      /** Everyone filed in the profile outbox: the filing reads the whole table. */
      async function filedParents(): Promise<string[]> {
        const { data, error } = await admin.from("klaviyo_profile_outbox").select("customer_id");
        expect(error).toBeNull();
        return (data ?? []).map((row) => row.customer_id);
      }

      /** Files, and answers who it filed and the count it reported. */
      async function fileUnbound(): Promise<{ count: number; filed: string[] }> {
        const before = new Set(await filedParents());
        const { data, error } = await admin.rpc("file_unbound_klaviyo_parents_with_due_events");
        expect(error).toBeNull();
        const filed = (await filedParents()).filter((id) => !before.has(id));
        // The suite leaves the outbox as it found it, whoever else was filed.
        await clearProfiles(filed);
        return { count: data ?? -1, filed };
      }

      beforeAll(async () => {
        await clearEvents([TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2]);
        participationId = await seat(CLUB, "active");
        // A bound parent, and a gone one, each with a due event.
        const filed = await admin.from("klaviyo_event_outbox").insert(
          [TEST_IDS.CUSTOMER_2, gone].map((customerId) => ({
            kind: "account_created" as const,
            source_id: customerId,
            customer_id: customerId,
            occurred_at: SOME_PAST,
            unique_id: `account_created:${customerId}:${uniqueSuffix()}`,
          })),
        );
        expect(filed.error).toBeNull();
        await clearLinks([TEST_IDS.CUSTOMER_2]);
        await bind(TEST_IDS.CUSTOMER_2);
      });

      afterAll(async () => {
        await eraseParticipations(admin, (q) => q.eq("id", participationId));
        await clearEvents([TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2, gone]);
        await clearProfiles([TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2]);
        await clearLinks([TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2]);
      });

      beforeEach(async () => {
        await clearLinks([TEST_IDS.CUSTOMER]);
        await clearProfiles([TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2]);
      });

      it("files the unbound parent, and neither the bound one nor the gone one, counting whom it filed", async () => {
        const { count, filed } = await fileUnbound();
        expect(filed).toContain(TEST_IDS.CUSTOMER);
        expect(filed).not.toContain(TEST_IDS.CUSTOMER_2);
        expect(filed).not.toContain(gone);
        expect(count).toBe(filed.length);
      });

      it("files nobody already filed, and bumps no seq", async () => {
        await admin.from("klaviyo_profile_outbox").insert({ customer_id: TEST_IDS.CUSTOMER });
        await fileUnbound();
        expect(await profileRow(TEST_IDS.CUSTOMER)).toMatchObject({ seq: 1 });
      });

      it("files nobody whose events are backing off or leased", async () => {
        const deferred = await admin
          .from("klaviyo_event_outbox")
          .update({ next_attempt_at: "infinity" })
          .eq("customer_id", TEST_IDS.CUSTOMER);
        expect(deferred.error).toBeNull();
        expect((await fileUnbound()).filed).not.toContain(TEST_IDS.CUSTOMER);

        const leased = await admin
          .from("klaviyo_event_outbox")
          .update({ next_attempt_at: SOME_PAST, leased_until: "infinity" })
          .eq("customer_id", TEST_IDS.CUSTOMER);
        expect(leased.error).toBeNull();
        expect((await fileUnbound()).filed).not.toContain(TEST_IDS.CUSTOMER);

        await admin
          .from("klaviyo_event_outbox")
          .update({ leased_until: null })
          .eq("customer_id", TEST_IDS.CUSTOMER);
      });
    });

    describe("holds a parent's events back until their profile is bound and current", () => {
      let participationId = "";

      beforeAll(async () => {
        await clearEvents([TEST_IDS.CUSTOMER]);
        participationId = await seat(CLUB, "active");
      });

      afterAll(async () => {
        await eraseParticipations(admin, (q) => q.eq("id", participationId));
        await clearEvents([TEST_IDS.CUSTOMER]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
        await clearLinks([TEST_IDS.CUSTOMER]);
      });

      it("does not claim an unbound parent's event", async () => {
        await clearLinks([TEST_IDS.CUSTOMER]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
        expect(await eventRow("enrolled", participationId)).not.toBeNull();
        expect(await claimEvents([TEST_IDS.CUSTOMER])).toEqual([]);
      });

      it("does not claim a bound parent's event while their profile row waits, is leased or is parked", async () => {
        await clearLinks([TEST_IDS.CUSTOMER]);
        await bind(TEST_IDS.CUSTOMER);
        await clearProfiles([TEST_IDS.CUSTOMER]);
        await admin.from("profiles").update({ phone: "358401234567" }).eq("id", TEST_IDS.CUSTOMER);
        await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.CUSTOMER);
        expect(await profileRow(TEST_IDS.CUSTOMER)).not.toBeNull();
        expect(await claimEvents([TEST_IDS.CUSTOMER])).toEqual([]);

        const leased = await admin.rpc("claim_klaviyo_profile_jobs", { p_limit: 10, p_customer_ids: [TEST_IDS.CUSTOMER] });
        expect(leased.data).toHaveLength(1);
        expect(await claimEvents([TEST_IDS.CUSTOMER])).toEqual([]);

        const parked = await admin
          .from("klaviyo_profile_outbox")
          .update({ leased_until: null, next_attempt_at: "infinity" })
          .eq("customer_id", TEST_IDS.CUSTOMER);
        expect(parked.error).toBeNull();
        expect(await claimEvents([TEST_IDS.CUSTOMER])).toEqual([]);
      });

      it("claims a bound parent's event once their profile row is finished", async () => {
        await clearLinks([TEST_IDS.CUSTOMER]);
        await bind(TEST_IDS.CUSTOMER);
        await clearProfiles([TEST_IDS.CUSTOMER]);
        expect(await claimEvents([TEST_IDS.CUSTOMER])).toEqual([
          expect.objectContaining({ kind: "enrolled", customer_id: TEST_IDS.CUSTOMER }),
        ]);
      });
    });

    it("claims the event of a parent who is gone, bound or not, so the sync drops it", async () => {
      const [unbound, bound] = [goneParent(), goneParent()];
      await bind(bound);
      // The profile row the parent's deletion filed, still waiting.
      expect((await admin.from("klaviyo_profile_outbox").insert({ customer_id: bound })).error).toBeNull();
      const filed = await admin.from("klaviyo_event_outbox").insert(
        [unbound, bound].map((customerId) => ({
          kind: "account_created" as const,
          source_id: customerId,
          customer_id: customerId,
          occurred_at: SOME_PAST,
          unique_id: `account_created:${customerId}`,
        })),
      );
      expect(filed.error).toBeNull();

      const claimed = await claimEvents([unbound, bound]);
      expect(claimed.map((job) => job.customer_id).sort()).toEqual([unbound, bound].sort());

      await clearEvents([unbound, bound]);
      await clearProfiles([bound]);
      await clearLinks([bound]);
    });
  });

  // -------------------------------------------------------------------------
  // The reads
  // -------------------------------------------------------------------------

  describe("the reads", () => {
    it("snapshots an existing parent through the contract, and nobody else", async () => {
      const active = await seat(CLUB, "active");
      const past = await seat(ENDED, "active");
      const muni = await seat(MUNI, "active");
      await admin.from("minecraft_accounts").delete().eq("user_id", TEST_IDS.GAMER);
      await admin.from("roblox_accounts").delete().eq("user_id", TEST_IDS.GAMER);
      const minecraft = await admin
        .from("minecraft_accounts")
        .insert({ user_id: TEST_IDS.GAMER, minecraft_username: SEED.MINECRAFT_USERNAME_GAMER });
      expect(minecraft.error).toBeNull();

      const { data, error } = await admin.rpc("get_klaviyo_parent_snapshots", {
        p_customer_ids: [TEST_IDS.CUSTOMER, TEST_IDS.GAMER, TEST_IDS.GEDU],
      });
      expect(error).toBeNull();
      const rows = (data ?? []).map((row) => klaviyoParentSnapshotRow.parse(row));
      expect(rows.map((row) => row.customer_id)).toEqual([TEST_IDS.CUSTOMER]);

      const snapshot = rows[0].snapshot;
      expect(snapshot.profile.id).toBe(TEST_IDS.CUSTOMER);
      // A gamer is their birth year, gender and linked games: no name, no birth month.
      const raw = z
        .object({ gamers: z.array(z.record(z.string(), z.unknown())) })
        .parse(data?.[0]?.snapshot);
      for (const gamer of raw.gamers) {
        expect(Object.keys(gamer).sort()).toEqual(["birth_year", "gender", "minecraft", "roblox"]);
      }
      expect(snapshot.gamers).toContainEqual({
        birth_year: SEED.GAMER_BIRTH.birth_year,
        gender: "boy",
        minecraft: true,
        roblox: false,
      });

      const byId = new Map(snapshot.participations.map((p) => [p.id, p]));
      expect(byId.get(active)?.product).toMatchObject({
        billing_mode: "paid",
        product_type: "consumer_club",
        delivery_mode: "online",
        spoken_language_code: "en",
        location_name: null,
      });
      expect(byId.get(past)?.product).toMatchObject({ product_type: "camp", end_date: "2020-01-05" });
      expect(byId.get(muni)?.product).toMatchObject({ billing_mode: "external_contract", location_name: "Helsinki" });
      expect(byId.get(active)?.product.names).toEqual(
        expect.arrayContaining([expect.objectContaining({ locale: "fi", name: "Klaviyo-kerho" })]),
      );

      await eraseParticipations(admin, (q) => q.in("id", [active, past, muni]));
      await admin.from("minecraft_accounts").delete().eq("user_id", TEST_IDS.GAMER);
    });

    it("leaves an ended seat and its ended subscription out of the snapshot", async () => {
      const held = await seat(MUNI, "active");
      const left = await seat(CLUB, "active");
      const sub = await admin.from("family_subscriptions").insert({
        customer_id: TEST_IDS.CUSTOMER,
        participation_id: left,
        stripe_subscription_id: "sub_klaviyo_ended",
        stripe_customer_id: "cus_klaviyo_ended",
        currency: "eur",
        status: "active",
        current_period_end: SOME_PAST,
      });
      expect(sub.error).toBeNull();
      const ended = await admin.rpc("end_participation", {
        p_participation_id: left,
        p_reason: "subscription_cancelled",
      });
      expect(ended.error).toBeNull();

      const { data, error } = await admin.rpc("get_klaviyo_parent_snapshots", {
        p_customer_ids: [TEST_IDS.CUSTOMER],
      });
      expect(error).toBeNull();
      const snapshot = klaviyoParentSnapshotRow.parse(data?.[0]).snapshot;
      expect(snapshot.participations.map((p) => p.id)).toEqual([held]);
      expect(snapshot.subscriptions).toEqual([]);

      await eraseParticipations(admin, (q) => q.in("id", [held, left]));
    });

    it("reads a claimed event through the contract, with its unique id and product", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const participationId = await seat(CLUB, "active");
      const event = await eventRow("enrolled", participationId);

      const { data, error } = await admin.rpc("get_klaviyo_events", { p_event_ids: [event?.id ?? ""] });
      expect(error).toBeNull();
      const rows = (data ?? []).map((row) => klaviyoEventRow.parse(row));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: "enrolled",
        unique_id: `enrolled:${participationId}`,
        customer_id: TEST_IDS.CUSTOMER,
        properties: { source_id: participationId, ...GAMER_SEAT_UNTAGGED },
      });
      expect(rows[0].properties.product?.id).toBe(CLUB);

      await eraseParticipations(admin, (q) => q.eq("id", participationId));
      await clearEvents([TEST_IDS.CUSTOMER]);
    });
  });
});
