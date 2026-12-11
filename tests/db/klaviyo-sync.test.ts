import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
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
  createTestAccount,
  dbInterval,
  uniqueSuffix,
} from "./helpers";
import { SEED, TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";
import {
  bookedSeat,
  demoted as demotedAnswer,
  joinedLine,
  movedSeat,
  promoted as promotedAnswer,
} from "./seat-rpc-results";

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
 * Products 930-933 and 935 (see the product-helpers allocation registry):
 * CLUB, a club starting tomorrow, ENDED, one that ended long ago,
 * FREE, a free club, MUNI, a municipality club on an external contract, and
 * PLANNED, a Helsinki club meeting on Mondays since 2026-01-05, whose seat
 * records' first session is known to the minute. 936 and 939 are PLANNED's
 * groups, and 937 and 938 are CLUB's groups for the placement cases.
 */

const CLUB = "00000000-0000-0000-0000-000000000930";
const ENDED = "00000000-0000-0000-0000-000000000931";
const FREE = "00000000-0000-0000-0000-000000000932";
const MUNI = "00000000-0000-0000-0000-000000000933";
const PLANNED = "00000000-0000-0000-0000-000000000935";
const PRODUCTS = [CLUB, ENDED, FREE, MUNI, PLANNED];
const PLANNED_GROUP = "00000000-0000-0000-0000-000000000936";
const PLANNED_OTHER_GROUP = "00000000-0000-0000-0000-000000000939";
const CLUB_GROUP = "00000000-0000-0000-0000-000000000937";
const CLUB_OTHER_GROUP = "00000000-0000-0000-0000-000000000938";

/** Names the file's holiday calendar, so a run can find and remove its own. */
const CALENDAR_PREFIX = "Klaviyo-sync test";

const FORBIDDEN = "42501";
const CHECK_VIOLATION = "23514";

/** A past instant that is only data: nothing judges it against the clock. */
const SOME_PAST = "2020-01-01T00:00:00Z";

/** Who holds the seeded gamer's seat or place in line, as every event about it says. */
const GAMER_HOLDER = {
  seat_holder: "gamer",
  gamer_first_name: SEED.GAMER_FIRST_NAME,
  gamer_birth_year: SEED.GAMER_BIRTH.birth_year,
  gamer_gender: "boy",
};

/** Who holds a parent's own seat or place in line: nothing of a gamer. */
const PARENT_HOLDER = {
  seat_holder: "parent",
  gamer_first_name: null,
  gamer_birth_year: null,
  gamer_gender: null,
};

/**
 * What every enrolled event of the seeded gamer's seat says about who holds it,
 * with no booking tag, on a product that is not a trial and so has no booked
 * session start. The seat's own id, seat_id, is added where the case knows it.
 */
const GAMER_SEAT_UNTAGGED = {
  seat_holder: "gamer",
  gamer_first_name: SEED.GAMER_FIRST_NAME,
  gamer_birth_year: SEED.GAMER_BIRTH.birth_year,
  gamer_gender: "boy",
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  utm_content: null,
  utm_term: null,
  marketing_opt_in: null,
  session_starts_at: null,
};

/**
 * What a waitlisted event of the seeded gamer with no booking tag and no answer
 * says, and all it says: a place in line holds no seat.
 */
const WAITLISTED_UNTAGGED = {
  ...GAMER_HOLDER,
  seat_id: null,
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  utm_content: null,
  utm_term: null,
  marketing_opt_in: null,
  session_starts_at: null,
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
  let staff: SupabaseClient<Database>;
  let calendarId = "";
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

  /** A seat the seeded gamer holds now on a product; answers the seat's id. */
  async function seat(
    productId: string,
    options: { groupId?: string; startedAt?: string; participantId?: string } = {},
  ): Promise<string> {
    const { seatId } = await seatFixture(admin, {
      productId,
      participantId: options.participantId ?? TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
      groupId: options.groupId ?? null,
      startedAt: options.startedAt,
    });
    return seatId;
  }

  /** Ends the seat's open placement at `at` and places it in `groupId` from then: a regroup. */
  async function regroup(seatId: string, groupId: string, at: string) {
    const ended = await admin
      .from("seat_placements")
      .update({ ended_at: at, end_cause: "regrouped" })
      .eq("seat_id", seatId)
      .is("ended_at", null)
      .select("product_id")
      .single();
    expect(ended.error).toBeNull();
    const started = await admin.from("seat_placements").insert({
      seat_id: seatId,
      group_id: groupId,
      product_id: ended.data?.product_id ?? "",
      started_at: at,
      start_cause: "regrouped",
    });
    expect(started.error).toBeNull();
  }

  /** The seeded gamer's place in a product's waitlist; answers the entry's id. */
  async function waitlist(productId: string): Promise<string> {
    return waitlistEntryFixture(admin, {
      productId,
      participantId: TEST_IDS.GAMER,
      customerId: TEST_IDS.CUSTOMER,
    });
  }

  /** Erases the enrollments the named seats are periods of, seats and all. */
  async function eraseSeats(seatIds: string[]) {
    const { data, error } = await admin.from("seats").select("enrollment_id").in("id", seatIds);
    expect(error).toBeNull();
    await eraseEnrollments(admin, (q) => q.in("id", (data ?? []).map((row) => row.enrollment_id)));
  }

  async function deleteEntries(entryIds: string[]) {
    expect((await admin.from("waitlist_entries").delete().in("id", entryIds)).error).toBeNull();
  }

  // A calendar a product follows cannot be deleted, so the products go first.
  async function removeFixtures() {
    await deleteTestProducts(admin, PRODUCTS);
    await admin.from("holiday_calendars").delete().like("name", `${CALENDAR_PREFIX}%`);
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    anon = createAnonTestClient();
    customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    staff = await createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password);
    await removeFixtures();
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
    // Mondays at 16:00 Helsinki time, 14:00 UTC in winter.
    await createTestProduct({
      id: PLANNED,
      seatCount: null,
      timezone: "Europe/Helsinki",
      startDate: "2026-01-05",
      slots: [{ weekday: 0, startTime: "16:00", durationMinutes: 60 }],
    });
    const { error } = await admin.from("product_translations").insert([
      { product_id: CLUB, locale: "en", name: "Klaviyo Club", short_description: "A club." },
      { product_id: CLUB, locale: "fi", name: "Klaviyo-kerho", short_description: "Kerho." },
    ]);
    expect(error).toBeNull();
    const groups = await admin.from("product_groups").insert([
      { id: PLANNED_GROUP, product_id: PLANNED, name: "Klaviyo Mondays" },
      { id: PLANNED_OTHER_GROUP, product_id: PLANNED, name: "Klaviyo other Mondays" },
      { id: CLUB_GROUP, product_id: CLUB, name: "Klaviyo placed" },
      { id: CLUB_OTHER_GROUP, product_id: CLUB, name: "Klaviyo regrouped" },
    ]);
    expect(groups.error).toBeNull();
    // Followed by nobody until a case follows it: PLANNED's first week off.
    const calendar = await staff.rpc("create_holiday_calendar", {
      p_name: `${CALENDAR_PREFIX} break`,
      p_breaks: [
        {
          start_date: "2026-01-05",
          end_date: "2026-01-11",
          names: [{ locale: "en", name: "Klaviyo-sync break" }],
        },
      ],
    });
    expect(calendar.error).toBeNull();
    calendarId = z.string().parse(calendar.data);
  });

  afterAll(async () => {
    await removeFixtures();
    await admin.from("profiles").update({ first_name: SEED.GAMER_FIRST_NAME, last_name: "Gamer" }).eq("id", TEST_IDS.GAMER);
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

    it("keeps the SV Seat records to the service role, which reads and writes them with no foreign key", async () => {
      // Ids nothing else holds: a row names a seat and a parent that may be gone.
      const seatId = crypto.randomUUID();
      const customerId = crypto.randomUUID();
      const participantId = crypto.randomUUID();
      const row = {
        seat_id: seatId,
        customer_id: customerId,
        participant_id: participantId,
        document_hash: "hash-1",
        sent_at: SOME_PAST,
      };
      for (const client of [anon, customer]) {
        expect((await client.from("klaviyo_seat_records").select("seat_id")).error).not.toBeNull();
        expect((await client.from("klaviyo_seat_records").insert(row)).error).not.toBeNull();
      }

      expect((await admin.from("klaviyo_seat_records").upsert(row)).error).toBeNull();
      expect(
        (await admin.from("klaviyo_seat_records").upsert({ ...row, document_hash: "hash-2" })).error,
      ).toBeNull();
      const read = await admin.from("klaviyo_seat_records").select("*").eq("customer_id", customerId);
      expect(read.error).toBeNull();
      expect(read.data).toEqual([
        expect.objectContaining({ seat_id: seatId, document_hash: "hash-2", deleted_at: null }),
      ]);
      // An erasure finds the row by the seat's holder too.
      const held = await admin.from("klaviyo_seat_records").select("seat_id").eq("participant_id", participantId);
      expect(held.error).toBeNull();
      expect(held.data).toEqual([{ seat_id: seatId }]);

      // The sync stamps a row whose record it asked Klaviyo to delete, and a
      // later write of the record — from a sync running alongside on an older
      // snapshot — clears the stamp, as the sync's upsert does, so the next
      // sync deletes the record again.
      expect(
        (await admin.from("klaviyo_seat_records").update({ deleted_at: SOME_PAST }).eq("seat_id", seatId)).error,
      ).toBeNull();
      expect(
        (await admin.from("klaviyo_seat_records").upsert({ ...row, document_hash: "hash-3", deleted_at: null })).error,
      ).toBeNull();
      const rewritten = await admin.from("klaviyo_seat_records").select("document_hash, deleted_at").eq("seat_id", seatId);
      expect(rewritten.error).toBeNull();
      expect(rewritten.data).toEqual([{ document_hash: "hash-3", deleted_at: null }]);

      expect((await admin.from("klaviyo_seat_records").delete().eq("seat_id", seatId)).error).toBeNull();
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
      const { data: before } = await admin.from("profiles").select("first_name").eq("id", TEST_IDS.CUSTOMER).single();
      // The same name again, which still moves updated_at.
      await admin
        .from("profiles")
        .update({ first_name: before?.first_name ?? "" })
        .eq("id", TEST_IDS.CUSTOMER);
      expect(await profileRow(TEST_IDS.CUSTOMER)).toBeNull();
    });

    it("files nobody for a write to an account that is not a parent", async () => {
      await clearProfiles([TEST_IDS.GEDU, TEST_IDS.ADMIN]);
      await admin.from("profiles").update({ phone: "358401234567" }).eq("id", TEST_IDS.GEDU);
      await admin.from("profiles").update({ phone: null }).eq("id", TEST_IDS.GEDU);
      expect(await profileRow(TEST_IDS.GEDU)).toBeNull();
    });

    it("files each parent of a gamer whose first name, gender or linked games change, and not for a last name", async () => {
      await clearProfiles([TEST_IDS.CUSTOMER]);
      // A seat record carries the gamer's first name and nothing of the rest.
      await admin.from("profiles").update({ last_name: "Renamed" }).eq("id", TEST_IDS.GAMER);
      expect(await profileRow(TEST_IDS.CUSTOMER)).toBeNull();
      await admin.from("profiles").update({ last_name: "Gamer" }).eq("id", TEST_IDS.GAMER);

      await admin.from("profiles").update({ first_name: "Renamed" }).eq("id", TEST_IDS.GAMER);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      // The same name again changes nothing.
      await admin.from("profiles").update({ first_name: "Renamed" }).eq("id", TEST_IDS.GAMER);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      await admin.from("profiles").update({ first_name: SEED.GAMER_FIRST_NAME }).eq("id", TEST_IDS.GAMER);
      await clearProfiles([TEST_IDS.CUSTOMER]);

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
      const sourceId = await seat(CLUB);
      await clearProfiles([TEST_IDS.CUSTOMER]);

      await admin.from("product_translations").update({ name: "Klaviyo Club II" }).eq("product_id", CLUB).eq("locale", "en");
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      await admin.from("products").update({ topic: "minecraft_java" }).eq("id", CLUB);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(2);
      await admin.from("products").update({ billing_mode: "free" }).eq("id", CLUB);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(3);
      await admin.from("products").update({ billing_mode: "paid" }).eq("id", CLUB);

      await eraseSeats([sourceId]);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(5);
    });

    it("files every parent with a seat in a product whose language or location's name changes", async () => {
      const clubSeat = await seat(CLUB);
      const muniSeat = await seat(MUNI);
      await clearProfiles([TEST_IDS.CUSTOMER]);

      await admin.from("products").update({ spoken_language_code: "fi" }).eq("id", CLUB);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(1);
      await admin.from("products").update({ spoken_language_code: "en" }).eq("id", CLUB);

      // The municipality club is at the seeded municipality.
      const { data: location } = await admin.from("locations").select("name").eq("id", TEST_IDS.LOCATION_MUNICIPALITY).single();
      await admin.from("locations").update({ name: "Klaviyo Helsinki" }).eq("id", TEST_IDS.LOCATION_MUNICIPALITY);
      expect((await profileRow(TEST_IDS.CUSTOMER))?.seq).toBe(3);
      await admin.from("locations").update({ name: location?.name ?? "" }).eq("id", TEST_IDS.LOCATION_MUNICIPALITY);

      await eraseSeats([clubSeat, muniSeat]);
      await clearProfiles([TEST_IDS.CUSTOMER]);
    });

    // A seat record's first session is read from the product's plan and the
    // cancellations of the seat's group, and it says whether the seat is
    // placed, so each of those files the parent too.
    describe("what a seat record reads", () => {
      async function seq(): Promise<number | undefined> {
        return (await profileRow(TEST_IDS.CUSTOMER))?.seq;
      }

      it("files every parent who held a seat in a product, an ended one included, when its schedule changes", async () => {
        const left = await seat(CLUB);
        expect((await admin.rpc("end_seat", { p_seat_id: left, p_cause: "admin_removed" })).error).toBeNull();
        await clearProfiles([TEST_IDS.CUSTOMER]);

        // Wednesdays, beside the default Saturday.
        const slot = await admin
          .from("schedule_slots")
          .insert({ product_id: CLUB, weekday: 2, start_time: "10:00", duration_minutes: 60 })
          .select("id")
          .single();
        expect(slot.error).toBeNull();
        const slotId = slot.data?.id ?? "";
        expect(await seq()).toBe(1);

        await admin.from("schedule_slots").update({ start_time: "11:00" }).eq("id", slotId);
        expect(await seq()).toBe(2);
        // The same time again moves nothing in the plan.
        await admin.from("schedule_slots").update({ start_time: "11:00" }).eq("id", slotId);
        expect(await seq()).toBe(2);

        await admin.from("schedule_slots").delete().eq("id", slotId);
        expect(await seq()).toBe(3);

        await eraseSeats([left]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
      });

      it("files nobody for a product saved with its schedule as it was, and every parent when a slot changes", async () => {
        const held = await seat(CLUB);
        const product = await admin.from("products").select("*").eq("id", CLUB).single();
        expect(product.error).toBeNull();
        const slots = await admin
          .from("schedule_slots")
          .select("weekday, start_time, duration_minutes")
          .eq("product_id", CLUB);
        expect(slots.error).toBeNull();
        const translations = await admin
          .from("product_translations")
          .select("locale, name, short_description")
          .eq("product_id", CLUB);
        expect(translations.error).toBeNull();
        const saved = slots.data ?? [];

        /** Saves CLUB through the admin's edit as it stands, with these slots. */
        async function save(scheduleSlots: typeof saved) {
          const row = product.data;
          if (row === null) throw new Error("CLUB is gone");
          const { error } = await staff.rpc("update_product", {
            p_id: CLUB,
            p_billing_mode: row.billing_mode,
            p_translations: translations.data ?? [],
            p_topic: row.topic,
            p_spoken_language_code: row.spoken_language_code,
            p_delivery_mode: row.delivery_mode,
            p_timezone: row.timezone,
            p_registration_opens_at: row.registration_opens_at,
            p_for_gamers: row.for_gamers,
            p_for_parents: row.for_parents,
            p_min_age: row.min_age ?? undefined,
            p_max_age: row.max_age ?? undefined,
            p_soft_min_age: row.soft_min_age ?? undefined,
            p_soft_max_age: row.soft_max_age ?? undefined,
            p_tag: row.tag ?? undefined,
            p_region_lock_country: row.region_lock_country ?? undefined,
            p_requires_gamer_creations: row.requires_gamer_creations,
            p_voice_room_mode: row.voice_room_mode,
            p_external_voice_url: row.external_voice_url ?? undefined,
            p_location_id: row.location_id ?? undefined,
            p_start_date: row.start_date,
            p_end_date: row.end_date ?? undefined,
            p_seat_count: row.seat_count ?? undefined,
            p_waitlist_enabled: row.waitlist_enabled,
            p_is_visible: row.is_visible,
            p_schedule_slots: scheduleSlots,
          });
          expect(error).toBeNull();
        }

        await clearProfiles([TEST_IDS.CUSTOMER]);
        await save(saved);
        expect(await seq()).toBeUndefined();

        await save(saved.map((slot) => ({ ...slot, start_time: "09:30:00" })));
        expect(await seq()).toBeDefined();

        await save(saved);
        await eraseSeats([held]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
      });

      it("files every parent with a seat in a club whose holiday calendars or their breaks change", async () => {
        const held = await seat(CLUB);
        await clearProfiles([TEST_IDS.CUSTOMER]);

        const followed = await staff.rpc("set_product_holiday_calendars", {
          p_product_id: CLUB,
          p_calendar_ids: [calendarId],
        });
        expect(followed.error).toBeNull();
        expect(await seq()).toBe(1);

        const added = await admin
          .from("holiday_breaks")
          .insert({ calendar_id: calendarId, start_date: "2027-03-01", end_date: "2027-03-07" })
          .select("id")
          .single();
        expect(added.error).toBeNull();
        const breakId = added.data?.id ?? "";
        expect(await seq()).toBe(2);
        await admin.from("holiday_breaks").update({ end_date: "2027-03-08" }).eq("id", breakId);
        expect(await seq()).toBe(3);
        await admin.from("holiday_breaks").delete().eq("id", breakId);
        expect(await seq()).toBe(4);

        const unfollowed = await staff.rpc("set_product_holiday_calendars", {
          p_product_id: CLUB,
          p_calendar_ids: [],
        });
        expect(unfollowed.error).toBeNull();
        expect(await seq()).toBe(5);

        // A break of a calendar the parent's club no longer follows files nobody.
        const unread = await admin
          .from("holiday_breaks")
          .insert({ calendar_id: calendarId, start_date: "2027-04-01", end_date: "2027-04-02" })
          .select("id")
          .single();
        expect(unread.error).toBeNull();
        expect(await seq()).toBe(5);
        await admin.from("holiday_breaks").delete().eq("id", unread.data?.id ?? "");

        await eraseSeats([held]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
      });

      it("files the parent of a seat placed, regrouped or unplaced, and of one placed in a group whose session is cancelled or restored", async () => {
        // In the past throughout, so every period is judged as history by now.
        const held = await seat(CLUB, { startedAt: "2026-01-01T00:00:00Z" });
        await clearProfiles([TEST_IDS.CUSTOMER]);

        // A session cancelled for a group the seat is not placed in reads nothing.
        const elsewhere = { group_id: CLUB_GROUP, session_date: "2027-01-02", cancelled_by: TEST_IDS.ADMIN };
        expect((await admin.from("session_cancellations").insert(elsewhere)).error).toBeNull();
        expect(await seq()).toBeUndefined();
        expect(
          (await admin.from("session_cancellations").delete().eq("group_id", CLUB_GROUP)).error,
        ).toBeNull();

        const placed = await admin
          .from("seat_placements")
          .insert({
            seat_id: held,
            group_id: CLUB_GROUP,
            product_id: CLUB,
            started_at: "2026-02-01T00:00:00Z",
            start_cause: "with_seat",
          })
          .select("id")
          .single();
        expect(placed.error).toBeNull();
        expect(await seq()).toBe(1);

        expect((await admin.from("session_cancellations").insert(elsewhere)).error).toBeNull();
        expect(await seq()).toBe(2);
        expect(
          (await admin.from("session_cancellations").delete().eq("group_id", CLUB_GROUP)).error,
        ).toBeNull();
        expect(await seq()).toBe(3);

        // A regroup ends one placement and starts the next.
        const ended = await admin
          .from("seat_placements")
          .update({ ended_at: "2026-03-01T00:00:00Z", end_cause: "regrouped" })
          .eq("id", placed.data?.id ?? "");
        expect(ended.error).toBeNull();
        expect(await seq()).toBe(4);
        const regrouped = await admin.from("seat_placements").insert({
          seat_id: held,
          group_id: CLUB_OTHER_GROUP,
          product_id: CLUB,
          started_at: "2026-03-01T00:00:00Z",
          start_cause: "regrouped",
        });
        expect(regrouped.error).toBeNull();
        expect(await seq()).toBe(5);

        // Deleting the group deletes its placement, which leaves the seat unplaced.
        expect((await admin.from("product_groups").delete().eq("id", CLUB_OTHER_GROUP)).error).toBeNull();
        expect(await seq()).toBe(6);
        expect(
          (await admin.from("product_groups").insert({ id: CLUB_OTHER_GROUP, product_id: CLUB, name: "Klaviyo regrouped" })).error,
        ).toBeNull();

        await eraseSeats([held]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
      });

      it("files the parent of a seat on a cancelled session's register, one that has left the group since included", async () => {
        // In the first group for January's Mondays, in the other from February.
        const left = await seat(PLANNED, { groupId: PLANNED_GROUP, startedAt: "2026-01-01T00:00:00Z" });
        await regroup(left, PLANNED_OTHER_GROUP, "2026-02-01T00:00:00Z");
        await clearProfiles([TEST_IDS.CUSTOMER]);

        // A January Monday of the group it has left: on that session's register.
        const january = { group_id: PLANNED_GROUP, session_date: "2026-01-12", cancelled_by: TEST_IDS.ADMIN };
        expect((await admin.from("session_cancellations").insert(january)).error).toBeNull();
        expect(await seq()).toBe(1);
        // A February Monday of that group: on no register of its.
        const february = { group_id: PLANNED_GROUP, session_date: "2026-02-16", cancelled_by: TEST_IDS.ADMIN };
        expect((await admin.from("session_cancellations").insert(february)).error).toBeNull();
        expect(await seq()).toBe(1);
        // Restoring the January Monday files it again.
        const restored = await admin
          .from("session_cancellations")
          .delete()
          .match({ group_id: PLANNED_GROUP, session_date: "2026-01-12" });
        expect(restored.error).toBeNull();
        expect(await seq()).toBe(2);

        await admin.from("session_cancellations").delete().eq("group_id", PLANNED_GROUP);
        await eraseSeats([left]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
      });
    });
  });

  // -------------------------------------------------------------------------
  // Who reaches Klaviyo
  // -------------------------------------------------------------------------

  describe("who reaches Klaviyo", () => {
    function email(label: string): string {
      return `klaviyo-${label}-${uniqueSuffix()}@test.local`;
    }

    /** A fresh parent, created as the register route creates one. */
    async function newCustomer(label: string): Promise<string> {
      return createTestAccount({ role: "customer", email: email(label), firstName: "Klaviyo", lastName: label });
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

    it("files a parent at creation, and the snapshot answers for them at once", async () => {
      const userId = await newCustomer("created");
      expect((await profileRow(userId))?.seq).toBeGreaterThanOrEqual(1);
      expect(await snapshotIds([userId])).toEqual([userId]);
      await remove(userId);
    });

    it("claims a parent's account opening once the profile sync has bound them, which it may at once", async () => {
      const userId = await newCustomer("opening");
      const terms = await admin.rpc("record_account_consents", {
        p_customer_id: userId,
        p_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS],
      });
      expect(terms.error).toBeNull();

      // Filed at creation and not yet bound, so the event waits.
      expect(await profileRow(userId)).not.toBeNull();
      expect(await claimEvents([userId])).toEqual([]);

      // The profile sync binds them and finishes their row: the profile and
      // the terms committed together, so nothing else is owed first.
      await bind(userId);
      await clearProfiles([userId]);
      expect(await claimEvents([userId])).toEqual([
        expect.objectContaining({ kind: "account_created", customer_id: userId }),
      ]);
      await remove(userId);
      await clearLinks([userId]);
    });

    it("never files a gedu, at creation or after", async () => {
      const userId = await createTestAccount({ role: "gedu", email: email("gedu"), firstName: "Klaviyo", lastName: "Gedu" });
      expect(await profileRow(userId)).toBeNull();

      await admin.from("profiles").update({ phone: "358401234569" }).eq("id", userId);
      expect(await profileRow(userId)).toBeNull();
      expect(await snapshotIds([userId])).toEqual([]);
      await remove(userId);
    });

    it("files every parent at a location whose name or country changes, and sends its canonical name alone", async () => {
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
    it("files the account opening on a parent's first terms acceptance, and never without one", async () => {
      // A parent created without terms (an account adopted from outside the
      // sign-up forms) is filed, but has opened nothing.
      const userId = await createTestAccount({
        role: "customer",
        email: `klaviyo-new-parent-${uniqueSuffix()}@test.local`,
        firstName: "Klaviyo",
        lastName: "Parent",
      });
      expect(await eventRow("account_created", userId)).toBeNull();
      await clearProfiles([userId]);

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
      const active = await seat(CLUB);
      const enrolled = await eventRow("enrolled", active);
      expect(enrolled).toMatchObject({
        product_id: CLUB,
        unique_id: `enrolled:${active}`,
        facts: { ...GAMER_SEAT_UNTAGGED, seat_id: active },
      });

      const waiting = await waitlist(ENDED);
      const waitlisted = await eventRow("waitlisted", waiting);
      expect(waitlisted?.product_id).toBe(ENDED);
      expect(waitlisted?.facts).toEqual(WAITLISTED_UNTAGGED);
      expect(await eventRow("enrolled", waiting)).toBeNull();

      const offeredAt = SOME_PAST;
      await admin.from("waitlist_entries").update({ seat_offer_sent_at: offeredAt }).eq("id", waiting);
      const offered = await eventRow("seat_offered", waiting);
      expect(new Date(offered?.occurred_at ?? "").getTime()).toBe(new Date(offeredAt).getTime());
      // An offer comes before any seat, so it names none.
      expect(offered?.facts).toEqual({ ...GAMER_HOLDER, seat_id: null });

      // Off the waitlist into a seat: that is an enrolment too, of the new seat.
      await deleteEntries([waiting]);
      const seated = await seat(ENDED);
      expect(await eventRow("enrolled", seated)).toMatchObject({ product_id: ENDED, facts: GAMER_SEAT_UNTAGGED });

      await eraseSeats([active, seated]);
    });

    it("files an enrolment for a seat on a free product and on a municipality's contract", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const free = await seat(FREE);
      const muni = await seat(MUNI);
      expect(await eventRow("enrolled", free)).toMatchObject({ product_id: FREE, facts: GAMER_SEAT_UNTAGGED });
      expect(await eventRow("enrolled", muni)).toMatchObject({ product_id: MUNI, facts: GAMER_SEAT_UNTAGGED });
      await eraseSeats([free, muni]);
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
      const sourceId = bookedSeat.parse(data).seat_id;

      const { data: written } = await admin
        .from("seats")
        .select("booking:bookings(utm_source, utm_medium, utm_campaign, utm_content, utm_term, school_of_gaming_marketing_opt_in)")
        .eq("id", sourceId)
        .single();
      expect(written?.booking).toEqual({
        utm_source: "lynx",
        utm_medium: "email",
        utm_campaign: "lynx-autumn",
        utm_content: "",
        utm_term: "",
        school_of_gaming_marketing_opt_in: true,
      });
      expect(await eventRow("enrolled", sourceId)).toMatchObject({
        facts: {
          ...GAMER_SEAT_UNTAGGED,
          ...EMPTY_TAG_FACTS,
          utm_source: "lynx",
          utm_medium: "email",
          utm_campaign: "lynx-autumn",
          marketing_opt_in: true,
        },
      });

      await eraseSeats([sourceId]);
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
      const sourceId = bookedSeat.parse(data).seat_id;
      expect(await eventRow("enrolled", sourceId)).toMatchObject({
        facts: { utm_source: "lynx", marketing_opt_in: true },
      });

      // The booking's event has been sent; a demote and a promotion end that
      // seat and start another, which files its own enrolment.
      await clearEvents([TEST_IDS.CUSTOMER]);
      const demoted = await adminUser.rpc("demote_to_waitlist", { p_seat_id: sourceId });
      expect(demoted.error).toBeNull();
      const entryId = demotedAnswer.parse(demoted.data).waitlist_entry_id;
      const promoted = await adminUser.rpc("promote_from_waitlist", { p_waitlist_entry_id: entryId });
      expect(promoted.error).toBeNull();
      const reseated = promotedAnswer.parse(promoted.data).seat_id;

      // The booking still holds the parent's answer; the new seat does not repeat it.
      expect(await eventRow("enrolled", reseated)).toMatchObject({
        facts: { ...GAMER_SEAT_UNTAGGED, ...EMPTY_TAG_FACTS, utm_source: "lynx", marketing_opt_in: null },
      });

      await eraseSeats([sourceId, reseated]);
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
      const sourceId = joinedLine.parse(data).waitlist_entry_id;

      const { data: written } = await admin
        .from("waitlist_entries")
        .select("booking:bookings(utm_source, utm_campaign, school_of_gaming_marketing_opt_in)")
        .eq("id", sourceId)
        .single();
      expect(written?.booking).toEqual({
        utm_source: "lynx",
        utm_campaign: "lynx-autumn",
        school_of_gaming_marketing_opt_in: true,
      });
      expect((await eventRow("waitlisted", sourceId))?.facts).toEqual({
        ...WAITLISTED_UNTAGGED,
        ...EMPTY_TAG_FACTS,
        utm_source: "lynx",
        utm_campaign: "lynx-autumn",
        marketing_opt_in: true,
      });

      // Promoted into a seat: the enrolment keeps the tag but not the answer.
      const promoted = await adminUser.rpc("promote_from_waitlist", { p_waitlist_entry_id: sourceId });
      expect(promoted.error).toBeNull();
      const seatId = promotedAnswer.parse(promoted.data).seat_id;
      expect(await eventRow("enrolled", seatId)).toMatchObject({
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
      const demoted = await adminUser.rpc("demote_to_waitlist", { p_seat_id: seatId });
      expect(demoted.error).toBeNull();
      const entryId = demotedAnswer.parse(demoted.data).waitlist_entry_id;
      expect((await eventRow("waitlisted", entryId))?.facts).toEqual({
        ...WAITLISTED_UNTAGGED,
        ...EMPTY_TAG_FACTS,
        utm_source: "lynx",
        utm_campaign: "lynx-autumn",
      });

      await deleteEntries([entryId]);
      await eraseSeats([seatId]);
    });

    it("tells a parent's own seat apart from their gamer's", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const own = await seat(FREE, { participantId: TEST_IDS.CUSTOMER });
      expect((await eventRow("enrolled", own))?.facts).toEqual({ ...GAMER_SEAT_UNTAGGED, ...PARENT_HOLDER, seat_id: own });
      await eraseSeats([own]);

      // A parent's own place in line, and the offer made to it, likewise.
      const ownPlace = await waitlistEntryFixture(admin, {
        productId: FREE,
        participantId: TEST_IDS.CUSTOMER,
        customerId: TEST_IDS.CUSTOMER,
      });
      expect((await eventRow("waitlisted", ownPlace))?.facts).toEqual({ ...WAITLISTED_UNTAGGED, ...PARENT_HOLDER });
      await admin.from("waitlist_entries").update({ seat_offer_sent_at: SOME_PAST }).eq("id", ownPlace);
      expect((await eventRow("seat_offered", ownPlace))?.facts).toEqual({ ...PARENT_HOLDER, seat_id: null });
      await deleteEntries([ownPlace]);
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
        // Placed before the session, so the seat is on its register.
        groupSeat = await seat(CLUB, { groupId: GROUP, startedAt: "2026-10-01T00:00:00Z" });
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
        await eraseSeats([groupSeat]);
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
            ...GAMER_HOLDER,
            seat_id: groupSeat,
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
      const sourceId = await seat(CLUB);
      const { data, error } = await admin
        .from("family_subscriptions")
        .insert({
          customer_id: TEST_IDS.CUSTOMER,
          seat_id: sourceId,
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
      const canceling = await admin
        .from("family_subscriptions")
        .update({ status: "canceling", cancel_at: "2099-01-01T00:00:00.000Z" })
        .eq("id", subscriptionId);
      expect(canceling.error).toBeNull();
      const asked = await admin.from("klaviyo_event_outbox").select("id").eq("customer_id", TEST_IDS.CUSTOMER);
      expect(asked.data).toEqual([]);

      const ended = await admin.rpc("end_seat", {
        p_seat_id: sourceId,
        p_cause: "subscription_cancelled",
      });
      expect(ended.error).toBeNull();
      const { data: endedSeat } = await admin
        .from("seats")
        .select("ended_at")
        .eq("id", sourceId)
        .single();

      const all = await admin.from("klaviyo_event_outbox").select("*").eq("customer_id", TEST_IDS.CUSTOMER);
      expect(all.data).toHaveLength(1);
      const event = all.data?.[0];
      expect(event).toMatchObject({
        kind: "cancelled",
        source_id: sourceId,
        product_id: CLUB,
        unique_id: `cancelled:${sourceId}`,
      });
      expect(event?.facts).toEqual({
        ...GAMER_HOLDER,
        seat_id: sourceId,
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
      expect((await admin.rpc("end_seat", {
        p_seat_id: sourceId,
        p_cause: "subscription_cancelled",
      })).error).toBeNull();
      expect(await eventRow("cancelled", sourceId)).toBeNull();

      await admin.from("family_subscriptions").delete().eq("id", subscriptionId);
      await eraseSeats([sourceId]);
      await clearEvents([TEST_IDS.CUSTOMER]);
    });

    it("files a cancelled event for an admin's removal of a parent's own seat on a free product", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const own = await seat(FREE, { participantId: TEST_IDS.CUSTOMER });
      const staff = await createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password);
      const removed = await staff.rpc("admin_remove_seat", { p_product_id: FREE, p_seat_id: own });
      expect(removed.error).toBeNull();

      expect(await eventRow("cancelled", own)).toMatchObject({
        product_id: FREE,
        facts: { ...PARENT_HOLDER, seat_id: own, reason: "admin_removed" },
      });

      await eraseSeats([own]);
      await clearEvents([TEST_IDS.CUSTOMER]);
    });

    it("files no cancelled event for a waitlist entry leaving the line", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const waiting = await waitlist(FREE);
      await deleteEntries([waiting]);
      expect(await eventRow("cancelled", waiting)).toBeNull();
      await clearEvents([TEST_IDS.CUSTOMER]);
    });

    describe("a seat moved to another product", () => {
      beforeEach(async () => {
        await eraseEnrollments(admin, (q) => q.in("product_id", PRODUCTS));
      });

      async function seatEvents(seatIds: string[]): Promise<EventOutbox[]> {
        const { data, error } = await admin
          .from("klaviyo_event_outbox")
          .select("*")
          .in("source_id", seatIds)
          .order("occurred_at")
          // A move's pair shares its moment; the enum puts cancelled after enrolled.
          .order("kind", { ascending: false });
        expect(error).toBeNull();
        return data ?? [];
      }

      /** Moves a seat; a move ends it and starts one on the other product, whose id it answers. */
      async function move(seatId: string, from: string, to: string): Promise<string> {
        const staff = await createAuthenticatedClient(TEST_CREDENTIALS.ADMIN.email, TEST_CREDENTIALS.ADMIN.password);
        const { data, error } = await staff.rpc("admin_move_seat", {
          p_seat_id: seatId,
          p_target_product_id: to,
          p_expected_source_product_id: from,
        });
        expect(error).toBeNull();
        return movedSeat.parse(data).target_seat_id;
      }

      it("files a cancelled event for the seat it ended and an enrolled one for the seat it started, at one moment", async () => {
        const seatId = await seat(FREE);
        await clearEvents([TEST_IDS.CUSTOMER]);

        const moved = await move(seatId, FREE, MUNI);

        const events = await seatEvents([seatId, moved]);
        expect(events.map((e) => [e.kind, e.source_id, e.product_id])).toEqual([
          ["cancelled", seatId, FREE],
          ["enrolled", moved, MUNI],
        ]);
        const [cancelled, enrolled] = events;
        expect(cancelled.facts).toEqual({ ...GAMER_HOLDER, seat_id: seatId, reason: "moved" });
        expect(enrolled.facts).toEqual({ ...GAMER_SEAT_UNTAGGED, seat_id: moved });
        expect(cancelled.occurred_at).toBe(enrolled.occurred_at);
        expect(cancelled.unique_id).toBe(`cancelled:${seatId}`);
        expect(enrolled.unique_id).toBe(`enrolled:${moved}`);

        // The drain reads the move's reason through the contract.
        const read = await admin.rpc("get_klaviyo_events", { p_event_ids: [cancelled.id] });
        expect(read.error).toBeNull();
        const [row] = (read.data ?? []).map((r) => klaviyoEventRow.parse(r));
        expect(row).toMatchObject({ kind: "cancelled", properties: { reason: "moved", product: { id: FREE } } });

        await eraseSeats([seatId, moved]);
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
        const seatId = bookedSeat.parse(data).seat_id;
        await clearEvents([TEST_IDS.CUSTOMER]);

        const moved = await move(seatId, FREE, MUNI);

        const enrolled = (await seatEvents([moved])).find((e) => e.kind === "enrolled");
        expect(enrolled?.product_id).toBe(MUNI);
        expect(enrolled?.facts).toEqual({
          ...GAMER_SEAT_UNTAGGED,
          ...EMPTY_TAG_FACTS,
          seat_id: moved,
          utm_source: "lynx",
          utm_campaign: "lynx-autumn",
          marketing_opt_in: null,
        });

        await eraseSeats([seatId, moved]);
        await clearEvents([TEST_IDS.CUSTOMER]);
      });

      it("files its own pair for every move, back and forth, and the last seat's end under its own id", async () => {
        const first = await seat(FREE);
        await clearEvents([TEST_IDS.CUSTOMER]);

        const second = await move(first, FREE, MUNI);
        const third = await move(second, MUNI, FREE);
        const fourth = await move(third, FREE, MUNI);
        const fifth = await move(fourth, MUNI, FREE);
        const seats = [first, second, third, fourth, fifth];

        const events = await seatEvents(seats);
        expect(events.map((e) => [e.kind, e.source_id, e.product_id])).toEqual([
          ["cancelled", first, FREE], ["enrolled", second, MUNI],
          ["cancelled", second, MUNI], ["enrolled", third, FREE],
          ["cancelled", third, FREE], ["enrolled", fourth, MUNI],
          ["cancelled", fourth, MUNI], ["enrolled", fifth, FREE],
        ]);
        expect(new Set(events.map((e) => e.unique_id)).size).toBe(8);
        expect(new Set(events.map((e) => e.occurred_at)).size).toBe(4);

        // Ending the last seat is not a move: it files what any end does, under the seat's own id.
        await clearEvents([TEST_IDS.CUSTOMER]);
        expect((await admin.rpc("end_seat", {
          p_seat_id: fifth,
          p_cause: "admin_removed",
        })).error).toBeNull();
        expect(await seatEvents([fifth])).toEqual([
          expect.objectContaining({
            kind: "cancelled",
            product_id: FREE,
            unique_id: `cancelled:${fifth}`,
            facts: { ...GAMER_HOLDER, seat_id: fifth, reason: "admin_removed" },
          }),
        ]);

        await eraseSeats(seats);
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
      const sourceId = await seat(CLUB);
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
      expect(await eventRow("enrolled", sourceId)).toMatchObject({ attempts: 1, last_error: "boom" });

      await admin.rpc("finish_klaviyo_event_job", { p_event_id: eventId });
      expect(await eventRow("enrolled", sourceId)).toBeNull();
      await eraseSeats([sourceId]);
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

      it("files a parent it finds unbound for the sync that binds them, once", async () => {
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

      it("files nobody bound, nobody without an account and nobody who is not a parent", async () => {
        const adminUser = await createAuthenticatedClient(
          TEST_CREDENTIALS.ADMIN.email,
          TEST_CREDENTIALS.ADMIN.password,
        );
        const looked = [TEST_IDS.CUSTOMER, TEST_IDS.GOOGLE_LEFTOVER, TEST_IDS.GEDU];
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

    describe("files a parent with a due event and no binding, whom the claim would never take", () => {
      const gone = goneParent();
      let sourceId = "";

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
        sourceId = await seat(CLUB);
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
        await eraseSeats([sourceId]);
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
      let sourceId = "";

      beforeAll(async () => {
        await clearEvents([TEST_IDS.CUSTOMER]);
        sourceId = await seat(CLUB);
      });

      afterAll(async () => {
        await eraseSeats([sourceId]);
        await clearEvents([TEST_IDS.CUSTOMER]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
        await clearLinks([TEST_IDS.CUSTOMER]);
      });

      it("does not claim an unbound parent's event", async () => {
        await clearLinks([TEST_IDS.CUSTOMER]);
        await clearProfiles([TEST_IDS.CUSTOMER]);
        expect(await eventRow("enrolled", sourceId)).not.toBeNull();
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
    // A case that failed part-way leaves its seat open, and the next would
    // collide with it: each case here starts from no seat on these products.
    beforeEach(async () => {
      await eraseEnrollments(admin, (q) => q.in("product_id", PRODUCTS));
    });

    it("snapshots an existing parent through the contract, and nobody else", async () => {
      const active = await seat(CLUB);
      const past = await seat(ENDED);
      const muni = await seat(MUNI);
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

      const byId = new Map(snapshot.seats.map((p) => [p.id, p]));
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

      await eraseSeats([active, past, muni]);
      await admin.from("minecraft_accounts").delete().eq("user_id", TEST_IDS.GAMER);
    });

    it("leaves an ended seat and its ended subscription out of the snapshot", async () => {
      const held = await seat(MUNI);
      const left = await seat(CLUB);
      const sub = await admin.from("family_subscriptions").insert({
        customer_id: TEST_IDS.CUSTOMER,
        seat_id: left,
        stripe_subscription_id: "sub_klaviyo_ended",
        stripe_customer_id: "cus_klaviyo_ended",
        currency: "eur",
        status: "active",
        current_period_end: SOME_PAST,
      });
      expect(sub.error).toBeNull();
      const ended = await admin.rpc("end_seat", {
        p_seat_id: left,
        p_cause: "subscription_cancelled",
      });
      expect(ended.error).toBeNull();

      const { data, error } = await admin.rpc("get_klaviyo_parent_snapshots", {
        p_customer_ids: [TEST_IDS.CUSTOMER],
      });
      expect(error).toBeNull();
      const snapshot = klaviyoParentSnapshotRow.parse(data?.[0]).snapshot;
      expect(snapshot.seats.map((p) => p.id)).toEqual([held]);
      expect(snapshot.subscriptions).toEqual([]);

      await eraseSeats([held, left]);
    });

    describe("seat records", () => {
      /** The parent's seat records as the snapshot returns them, raw and through the contract. */
      async function seatRecords() {
        const { data, error } = await admin.rpc("get_klaviyo_parent_snapshots", {
          p_customer_ids: [TEST_IDS.CUSTOMER],
        });
        expect(error).toBeNull();
        const raw = z
          .object({ seat_records: z.array(z.record(z.string(), z.unknown())) })
          .parse(data?.[0]?.snapshot);
        const snapshot = klaviyoParentSnapshotRow.parse(data?.[0]).snapshot;
        return { raw: raw.seat_records, snapshot };
      }

      afterEach(async () => {
        await admin.from("session_cancellations").delete().eq("group_id", PLANNED_GROUP);
        expect(
          (await staff.rpc("set_product_holiday_calendars", { p_product_id: PLANNED, p_calendar_ids: [] })).error,
        ).toBeNull();
      });

      it("records every seat the parent has had, an ended one and their own included, with who holds it", async () => {
        // Placed since before the club's first Monday.
        const planned = await seat(PLANNED, { groupId: PLANNED_GROUP, startedAt: "2026-01-01T00:00:00Z" });
        // Ran from before the club's first Monday until now: it keeps that Monday.
        const ran = await seat(PLANNED, { participantId: TEST_IDS.GAMER_2, startedAt: "2026-01-02T00:00:00Z" });
        expect((await admin.rpc("end_seat", { p_seat_id: ran, p_cause: "admin_removed" })).error).toBeNull();
        // Ended before the club, which starts tomorrow, held a session: none.
        const left = await seat(CLUB);
        expect((await admin.rpc("end_seat", { p_seat_id: left, p_cause: "admin_removed" })).error).toBeNull();
        const own = await seat(FREE, { participantId: TEST_IDS.CUSTOMER });
        // A camp long over: no session after the seat started.
        const past = await seat(ENDED);
        const { data: leftRow } = await admin.from("seats").select("ended_at, enrollment_id").eq("id", left).single();

        const { raw, snapshot } = await seatRecords();
        // Every seat ever, in start order; the profile's seats are the live ones only.
        expect(snapshot.seat_records.map((r) => r.id)).toEqual([planned, ran, left, own, past]);
        expect(snapshot.seats.map((s) => s.id)).toEqual([planned, own, past]);
        for (const record of raw) {
          expect(Object.keys(record).sort()).toEqual([
            "ended_at",
            "enrollment_id",
            "first_session",
            "gamer",
            "id",
            "participant_id",
            "placed",
            "product",
            "started_at",
          ]);
        }

        const byId = new Map(snapshot.seat_records.map((r) => [r.id, r]));
        // A gamer is their first name, birth year and gender: no last name, no birth month.
        const gamer = z.record(z.string(), z.unknown()).parse(raw[0].gamer);
        expect(Object.keys(gamer).sort()).toEqual(["birth_year", "first_name", "gender"]);
        expect(byId.get(planned)).toMatchObject({
          gamer: { first_name: SEED.GAMER_FIRST_NAME, birth_year: SEED.GAMER_BIRTH.birth_year, gender: "boy" },
          placed: true,
          ended_at: null,
          product: { id: PLANNED, timezone: "Europe/Helsinki" },
        });
        expect(new Date(byId.get(planned)?.started_at ?? "").toISOString()).toBe("2026-01-01T00:00:00.000Z");

        expect(byId.get(left)).toMatchObject({ enrollment_id: leftRow?.enrollment_id, placed: false, first_session: null });
        expect(byId.get(ran)?.first_session).toMatchObject({
          session_date: "2026-01-05",
          local_start: "2026-01-05T16:00:00",
        });
        expect(new Date(byId.get(left)?.ended_at ?? "").getTime()).toBe(new Date(leftRow?.ended_at ?? "").getTime());
        expect(byId.get(own)).toMatchObject({ participant_id: TEST_IDS.CUSTOMER, gamer: null });
        expect(byId.get(ran)?.participant_id).toBe(TEST_IDS.GAMER_2);
        expect(byId.get(past)).toMatchObject({ placed: false, first_session: null });

        await eraseSeats([planned, ran, left, own, past]);
      });

      it("dates a seat's first session from the plan, past its holidays and its group's cancelled sessions", async () => {
        const planned = await seat(PLANNED, { groupId: PLANNED_GROUP, startedAt: "2026-01-01T00:00:00Z" });
        const unplaced = await seat(PLANNED, {
          participantId: TEST_IDS.GAMER_2,
          startedAt: "2026-01-01T00:00:00Z",
        });

        async function firstSession(seatId: string) {
          const { snapshot } = await seatRecords();
          const first = snapshot.seat_records.find((r) => r.id === seatId)?.first_session;
          return first && { ...first, starts_at: new Date(first.starts_at).toISOString() };
        }

        // The club's first Monday, 16:00 in Helsinki.
        expect(await firstSession(planned)).toEqual({
          session_date: "2026-01-05",
          starts_at: "2026-01-05T14:00:00.000Z",
          local_start: "2026-01-05T16:00:00",
        });

        // Its first week is a holiday break: the next Monday.
        const followed = await staff.rpc("set_product_holiday_calendars", {
          p_product_id: PLANNED,
          p_calendar_ids: [calendarId],
        });
        expect(followed.error).toBeNull();
        expect(await firstSession(planned)).toMatchObject({ session_date: "2026-01-12" });

        // That Monday is cancelled for the seat's group: the one after. A seat
        // placed in no group has nothing cancelled for it.
        const cancelled = await admin
          .from("session_cancellations")
          .insert({ group_id: PLANNED_GROUP, session_date: "2026-01-12", cancelled_by: TEST_IDS.ADMIN });
        expect(cancelled.error).toBeNull();
        expect(await firstSession(planned)).toEqual({
          session_date: "2026-01-19",
          starts_at: "2026-01-19T14:00:00.000Z",
          local_start: "2026-01-19T16:00:00",
        });
        expect(await firstSession(unplaced)).toMatchObject({ session_date: "2026-01-12" });

        await eraseSeats([planned, unplaced]);
      });

      it("skips a session cancelled for the group the seat was in at that session, whatever became of the seat since", async () => {
        const stayed = await seat(PLANNED, { groupId: PLANNED_GROUP, startedAt: "2026-01-01T00:00:00Z" });
        // Moved to the other group before the first Monday, which that group ran.
        const movedBefore = await seat(PLANNED, {
          groupId: PLANNED_GROUP,
          participantId: TEST_IDS.GAMER_2,
          startedAt: "2026-01-01T00:00:00Z",
        });
        await regroup(movedBefore, PLANNED_OTHER_GROUP, "2026-01-03T00:00:00Z");

        async function startDate(seatId: string) {
          const { snapshot } = await seatRecords();
          return snapshot.seat_records.find((r) => r.id === seatId)?.first_session?.session_date;
        }

        // The first Monday is cancelled for the first group.
        const cancelled = await admin
          .from("session_cancellations")
          .insert({ group_id: PLANNED_GROUP, session_date: "2026-01-05", cancelled_by: TEST_IDS.ADMIN });
        expect(cancelled.error).toBeNull();
        expect(await startDate(stayed)).toBe("2026-01-12");
        expect(await startDate(movedBefore)).toBe("2026-01-05");

        // Moved to the other group since, and then ended: the cancelled Monday
        // was still its group's, so the date stays.
        await regroup(stayed, PLANNED_OTHER_GROUP, "2026-02-01T00:00:00Z");
        expect(await startDate(stayed)).toBe("2026-01-12");
        expect((await admin.rpc("end_seat", { p_seat_id: stayed, p_cause: "admin_removed" })).error).toBeNull();
        expect(await startDate(stayed)).toBe("2026-01-12");

        await eraseSeats([stayed, movedBefore]);
      });
    });

    it("reads a claimed event through the contract, with its unique id and product", async () => {
      await clearEvents([TEST_IDS.CUSTOMER]);
      const sourceId = await seat(CLUB);
      const event = await eventRow("enrolled", sourceId);

      const { data, error } = await admin.rpc("get_klaviyo_events", { p_event_ids: [event?.id ?? ""] });
      expect(error).toBeNull();
      const rows = (data ?? []).map((row) => klaviyoEventRow.parse(row));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: "enrolled",
        unique_id: `enrolled:${sourceId}`,
        customer_id: TEST_IDS.CUSTOMER,
        properties: { source_id: sourceId, ...GAMER_SEAT_UNTAGGED },
      });
      expect(rows[0].properties.product?.id).toBe(CLUB);

      await eraseSeats([sourceId]);
      await clearEvents([TEST_IDS.CUSTOMER]);
    });
  });
});
