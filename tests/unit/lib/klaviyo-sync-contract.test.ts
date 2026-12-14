import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import {
  ADDRESS_CHANGE_CUSTOM_SOURCE,
  EVENT_METRICS,
  guideClaimEvent,
  klaviyoEventFor,
  klaviyoListsFor,
  klaviyoProfileFor,
  klaviyoSeatRecordDocument,
  newsletterProperties,
  SEAT_OBJECT,
  subscriptionSourceOnSend,
} from "@/lib/klaviyo-sync/contract";
import {
  klaviyoEventRow,
  type KlaviyoEventRow,
  type KlaviyoParentSnapshot,
  type KlaviyoProduct,
  type KlaviyoSeatRecord,
} from "@/lib/klaviyo-sync/snapshot.contracts";
import { klaviyoProfileId } from "@/lib/klaviyo";

// An enrolment's `product_url` is the locale-prefixed, translated address the
// real path builder makes, which the setup's stub flattens; `next/navigation`
// comes with it, since the setup's partial mock would starve next-intl.
vi.unmock("@/i18n/navigation");
vi.unmock("next/navigation");

/**
 * **The Klaviyo contract is public, and these snapshots are its lock.**
 * Marketing builds segments, flows and templates on every name below inside
 * Klaviyo, where nothing in this repo can see them, so a renamed property or
 * metric silently empties whatever was built on it. Updating a snapshot here
 * is therefore a decision, not a chore: a rename ships as the new name sent
 * beside the old one, marketing is told, and the old one goes later
 * (`src/lib/klaviyo-sync/CLAUDE.md`).
 */

const PARENT = "6f2b8a7c-0d3e-4f51-9a6b-2c4d8e1f3a57";

const CLUB: KlaviyoProduct = {
  id: "0c8e5d1a-7b42-4e93-a6f0-3d9b2c7e8f14",
  names: [
    { locale: "en", name: "Minecraft Club Espoo" },
    { locale: "fi", name: "Minecraft-kerho Espoo" },
  ],
  topic: "minecraft_java",
  product_type: "consumer_club",
  billing_mode: "paid",
  delivery_mode: "in_person",
  spoken_language_code: "fi",
  location_name: "Espoo",
  start_date: "2026-09-01",
  end_date: "2027-05-31",
  timezone: "Europe/Helsinki",
};

const CAMP: KlaviyoProduct = {
  ...CLUB,
  id: "4a7f2e9c-1b53-4d86-b0e2-8c5f3a1d6e97",
  names: [{ locale: "en", name: "Roblox Summer Camp" }],
  topic: "roblox_studio",
  product_type: "camp",
  start_date: "2026-06-01",
  end_date: "2026-06-05",
};

const EVENT: KlaviyoProduct = {
  ...CAMP,
  id: "2f6a9d3e-8c14-4b70-a5e1-6d0b3c8f7a29",
  names: [{ locale: "en", name: "Fortnite Event" }],
  topic: "fortnite",
  product_type: "event",
  start_date: "2026-12-12",
  end_date: null,
};

const MUNICIPAL: KlaviyoProduct = {
  ...CLUB,
  id: "7d1e4b8a-3c62-4f95-9a0d-5e8b2c6f1a33",
  names: [{ locale: "en", name: "Vantaa Club" }],
  topic: "digital_safety",
  product_type: "municipality_club",
  billing_mode: "external_contract",
};

const FULL: KlaviyoParentSnapshot = {
  profile: {
    id: PARENT,
    email: "parent@example.com",
    first_name: "Aino",
    last_name: "Virtanen",
    phone: "358401234567",
    locale: "fi",
    spoken_languages: ["fi", "en"],
    currency: "eur",
    created_at: "2026-08-01T10:00:00+00:00",
    email_verified_at: "2026-08-01T10:05:00+00:00",
    home_location: {
      id: "9e3c1b7a-2d58-4f04-8a6e-5b1c7d3f9e20",
      name: "Espoo",
      country_code: "FI",
    },
  },
  attribution: {
    utm_source: "meta",
    utm_medium: "paid",
    utm_campaign: "autumn",
    utm_content: "video",
    utm_term: "minecraft",
    signup_intent_kind: "product",
    signup_intent_id: CLUB.id,
    registration_marketing_consent: true,
  },
  gamers: [{ birth_year: 2016, gender: "boy", minecraft: true, roblox: false }],
  seats: [
    { id: "p1", enrollment_id: "e1", product: CLUB },
    { id: "p2", enrollment_id: "e2", product: CAMP },
    { id: "p4", enrollment_id: "e4", product: MUNICIPAL },
  ],
  seat_records: [
    {
      id: "p1",
      enrollment_id: "e1",
      participant_id: "g1",
      started_at: "2026-08-20T10:00:00+00:00",
      ended_at: null,
      product: CLUB,
      gamer: { first_name: "Eetu", birth_year: 2016 },
      placed: true,
      first_session: {
        session_date: "2026-09-02",
        starts_at: "2026-09-02T14:00:00+00:00",
        local_start: "2026-09-02T17:00:00",
      },
    },
  ],
  waitlist_entries: [{ id: "w3", product: EVENT }],
  subscriptions: [
    // 23:30 UTC is already the next day in Helsinki.
    { seat_id: "p1", current_period_end: "2026-11-02T23:30:00+00:00" },
  ],
  payments: {
    first_at: "2026-05-02T10:00:00+00:00",
    last_at: "2026-10-02T10:00:00+00:00",
    lifetime_cents: { eur: 15_900 },
  },
};

const EMPTY: KlaviyoParentSnapshot = {
  ...FULL,
  profile: { ...FULL.profile, phone: null, home_location: null },
  attribution: {
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_content: null,
    utm_term: null,
    signup_intent_kind: null,
    signup_intent_id: null,
    registration_marketing_consent: null,
  },
  gamers: [],
  seats: [],
  seat_records: [],
  waitlist_entries: [],
  subscriptions: [],
  payments: { first_at: null, last_at: null, lifetime_cents: {} },
};

/** Each property's value type, so the snapshot pins names and shapes, not values. */
function shapes(properties: object): Record<string, string> {
  return Object.fromEntries(
    Object.entries(properties).map(([name, value]) => [name, shapeOf(value)]),
  );
}

function shapeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    if (first === undefined) return "array";
    return typeof first === "object" && first !== null
      ? `array<${JSON.stringify(shapes(first))}>`
      : `array<${typeof first}>`;
  }
  return typeof value;
}

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_ORIGIN));
afterEach(() => vi.unstubAllEnvs());

describe("the profile", () => {
  it("names every property and its value type", () => {
    expect(shapes(klaviyoProfileFor(FULL).properties)).toMatchInlineSnapshot(`
      {
        "sog_account_created_at": "string",
        "sog_country": "string",
        "sog_currency": "string",
        "sog_email_verified_at": "string",
        "sog_first_payment_at": "string",
        "sog_gamer_birth_years": "array<string>",
        "sog_gamer_count": "number",
        "sog_gamer_genders": "array<string>",
        "sog_home_location": "string",
        "sog_home_location_id": "string",
        "sog_last_payment_at": "string",
        "sog_linked_game_accounts": "array<string>",
        "sog_locale": "string",
        "sog_paid_until": "string",
        "sog_product_topics": "array<string>",
        "sog_product_types": "array<string>",
        "sog_registration_marketing_answer": "boolean",
        "sog_signup_intent": "string",
        "sog_signup_intent_id": "string",
        "sog_spoken_languages": "array<string>",
        "sog_total_paid_eur": "number",
        "sog_utm_campaign": "string",
        "sog_utm_content": "string",
        "sog_utm_medium": "string",
        "sog_utm_source": "string",
        "sog_utm_term": "string",
        "sog_waitlisted_products": "array<string>",
      }
    `);
  });

  it("carries Klaviyo's own attributes, the phone as E.164", () => {
    const { properties, ...attributes } = klaviyoProfileFor(FULL);
    void properties;
    expect(attributes).toEqual({
      email: "parent@example.com",
      externalId: PARENT,
      firstName: "Aino",
      lastName: "Virtanen",
      phoneNumber: "+358401234567",
      locale: "fi",
      country: "FI",
    });
  });

  it("lists every held seat's type and topic, and is paid until the latest paid seat's end", () => {
    const { properties } = klaviyoProfileFor(FULL);
    expect(properties).toMatchObject({
      sog_locale: "fi",
      sog_utm_source: "meta",
      // The municipality's contracted seat counts; the waitlisted event does not.
      sog_product_types: ["camp", "consumer_club", "municipality_club"],
      sog_product_topics: ["digital_safety", "minecraft_java", "roblox_studio"],
      // The club's paid period, as a Helsinki date; the camp ended in June,
      // and the municipality's seat is not paid.
      sog_paid_until: "2026-11-03",
      sog_waitlisted_products: ["Fortnite Event"],
      sog_total_paid_eur: 159,
      sog_registration_marketing_answer: true,
    });
  });

  it("is paid until an event without an end date's first day", () => {
    const { properties } = klaviyoProfileFor({
      ...FULL,
      seats: [{ id: "p3", enrollment_id: "e3", product: EVENT }],
    });
    expect(properties.sog_paid_until).toBe("2026-12-12");
  });

  it("is paid until nothing on free seats alone", () => {
    const { properties } = klaviyoProfileFor({
      ...FULL,
      seats: [{ id: "p3", enrollment_id: "e3", product: { ...EVENT, billing_mode: "free" } }],
    });
    expect(properties.sog_paid_until).toBeNull();
    expect(properties.sog_product_types).toEqual(["event"]);
  });

  it("lists one birth year per gamer, twins twice, and each gender once", () => {
    const { properties } = klaviyoProfileFor({
      ...FULL,
      gamers: [
        { birth_year: 2019, gender: null, minecraft: false, roblox: true },
        { birth_year: 2016, gender: "girl", minecraft: false, roblox: false },
        { birth_year: 2016, gender: "girl", minecraft: false, roblox: false },
        { birth_year: 2014, gender: "boy", minecraft: true, roblox: false },
      ],
    });
    expect(properties).toMatchObject({
      sog_gamer_count: 4,
      sog_gamer_birth_years: ["2014", "2016", "2016", "2019"],
      sog_gamer_genders: ["boy", "girl"],
      sog_linked_game_accounts: ["minecraft", "roblox"],
    });
  });

  it("sends the same names with nothing to say, clearing what Klaviyo held", () => {
    const profile = klaviyoProfileFor(EMPTY);
    expect(Object.keys(profile.properties)).toEqual(
      Object.keys(klaviyoProfileFor(FULL).properties),
    );
    expect(profile.phoneNumber).toBeNull();
    expect(profile.country).toBeNull();
    expect(profile.properties.sog_paid_until).toBeNull();
    expect(profile.properties.sog_gamer_birth_years).toEqual([]);
    expect(profile.properties.sog_gamer_genders).toEqual([]);
    expect(profile.properties.sog_total_paid_eur).toBe(0);
  });

  it("clears a stored number Klaviyo would refuse", () => {
    const profile = klaviyoProfileFor({ ...FULL, profile: { ...FULL.profile, phone: "0401234" } });
    expect(profile.phoneNumber).toBeNull();
  });
});

describe("the lists", () => {
  it("puts every parent on the account list, and a seat's kind on its own", () => {
    expect(klaviyoListsFor(FULL)).toEqual(["account", "club", "camp", "municipalClub"]);
    expect(klaviyoListsFor(EMPTY)).toEqual(["account"]);
  });

  it("counts a seat whatever its billing mode, an event included", () => {
    expect(
      klaviyoListsFor({
        ...FULL,
        seats: [
          { id: "p1", enrollment_id: "e1", product: { ...CLUB, billing_mode: "free" } },
          { id: "p3", enrollment_id: "e3", product: { ...EVENT, billing_mode: "free" } },
        ],
      }),
    ).toEqual(["account", "club", "event"]);
  });

  it("does not count a place in a waitlist", () => {
    expect(
      klaviyoListsFor({
        ...FULL,
        seats: [],
        waitlist_entries: [{ id: "w2", product: CAMP }],
      }),
    ).toEqual(["account"]);
  });
});

describe("the events", () => {
  const base = {
    event_id: "e1",
    customer_id: PARENT,
    occurred_at: "2026-10-01T09:00:00+00:00",
  };
  const gamer = {
    seat_holder: "gamer" as const,
    gamer_first_name: "Eetu",
    gamer_birth_year: 2016,
    gamer_gender: "boy" as const,
  };
  const gamerSeat = { ...gamer, seat_id: "p1" };
  const gamerInLine = { ...gamer, seat_id: null };
  const enrolled = {
    ...base,
    kind: "enrolled",
    unique_id: "enrolled:p1",
    properties: {
      source_id: "p1",
      product: CLUB,
      ...gamerSeat,
      utm_source: "meta",
      utm_medium: "paid",
      utm_campaign: "autumn",
      utm_content: "",
      utm_term: "",
      marketing_opt_in: true,
      session_starts_at: null,
    },
  } satisfies KlaviyoEventRow;
  const rows: KlaviyoEventRow[] = [
    {
      ...base,
      kind: "account_created",
      unique_id: `account_created:${PARENT}`,
      properties: { source_id: PARENT, product: null },
    },
    enrolled,
    {
      ...base,
      kind: "session",
      unique_id: "session:s1:p1:present",
      properties: {
        source_id: "a1",
        product: CLUB,
        ...gamerSeat,
        attended: true,
        session_date: "2026-09-02",
        session_starts_at: "2026-09-02T14:00:00+00:00",
      },
    },
    {
      ...base,
      kind: "waitlisted",
      unique_id: "waitlisted:p3",
      properties: {
        source_id: "p3",
        product: EVENT,
        ...gamerInLine,
        utm_source: "meta",
        utm_medium: "paid",
        utm_campaign: "autumn",
        utm_content: "",
        utm_term: "",
        marketing_opt_in: true,
        session_starts_at: null,
      },
    },
    {
      ...base,
      kind: "seat_offered",
      unique_id: "seat_offered:p3",
      properties: { source_id: "p3", product: EVENT, ...gamerInLine },
    },
    {
      ...base,
      kind: "cancelled",
      unique_id: "cancelled:p1",
      properties: {
        source_id: "p1",
        product: CLUB,
        ...gamerSeat,
        reason: "subscription_cancelled",
      },
    },
  ];

  it("names every metric", () => {
    expect(EVENT_METRICS).toMatchInlineSnapshot(`
      {
        "account_created": "SV Account Created",
        "cancelled": "SV Cancelled",
        "enrolled": "SV Enrolled",
        "seat_offered": "SV Seat Offered",
        "session": "SV Session",
        "waitlisted": "SV Waitlisted",
      }
    `);
  });

  it("names every event's properties and their value types", () => {
    expect(
      Object.fromEntries(
        rows.map((row) => {
          const event = klaviyoEventFor(row, FULL);
          return [event.metric, shapes(event.properties)];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "SV Account Created": {},
        "SV Cancelled": {
          "billing_mode": "string",
          "gamer_birth_year": "number",
          "gamer_first_name": "string",
          "gamer_gender": "string",
          "product_id": "string",
          "product_name": "string",
          "product_type": "string",
          "reason": "string",
          "seat_holder": "string",
          "seat_id": "string",
          "topic": "string",
        },
        "SV Enrolled": {
          "billing_mode": "string",
          "delivery_mode": "string",
          "gamer_birth_year": "number",
          "gamer_first_name": "string",
          "gamer_gender": "string",
          "location": "string",
          "product_id": "string",
          "product_name": "string",
          "product_type": "string",
          "product_url": "string",
          "seat_holder": "string",
          "seat_id": "string",
          "session_starts_at": "null",
          "spoken_language": "string",
          "topic": "string",
          "utm_campaign": "string",
          "utm_content": "string",
          "utm_medium": "string",
          "utm_source": "string",
          "utm_term": "string",
        },
        "SV Seat Offered": {
          "gamer_birth_year": "number",
          "gamer_first_name": "string",
          "gamer_gender": "string",
          "product_id": "string",
          "product_name": "string",
          "product_type": "string",
          "seat_holder": "string",
          "seat_id": "null",
          "topic": "string",
        },
        "SV Session": {
          "attended": "boolean",
          "billing_mode": "string",
          "gamer_birth_year": "number",
          "gamer_first_name": "string",
          "gamer_gender": "string",
          "product_id": "string",
          "product_name": "string",
          "product_type": "string",
          "seat_holder": "string",
          "seat_id": "string",
          "session_date": "string",
          "session_starts_at": "string",
          "topic": "string",
        },
        "SV Waitlisted": {
          "gamer_birth_year": "number",
          "gamer_first_name": "string",
          "gamer_gender": "string",
          "product_id": "string",
          "product_name": "string",
          "product_type": "string",
          "seat_holder": "string",
          "seat_id": "null",
          "session_starts_at": "null",
          "topic": "string",
          "utm_campaign": "string",
          "utm_content": "string",
          "utm_medium": "string",
          "utm_source": "string",
          "utm_term": "string",
        },
      }
    `);
  });

  it("keeps the row's unique id and time, and words the product for the parent's locale", () => {
    expect(klaviyoEventFor(enrolled, FULL)).toEqual({
      metric: "SV Enrolled",
      uniqueId: "enrolled:p1",
      time: "2026-10-01T09:00:00+00:00",
      properties: {
        product_id: CLUB.id,
        product_name: "Minecraft-kerho Espoo",
        product_type: "consumer_club",
        topic: "minecraft_java",
        billing_mode: "paid",
        seat_holder: "gamer",
        gamer_first_name: "Eetu",
        gamer_birth_year: 2016,
        gamer_gender: "boy",
        seat_id: "p1",
        delivery_mode: "in_person",
        location: "Espoo",
        spoken_language: "fi",
        product_url: `${SITE_ORIGIN}/fi/kauppa/${CLUB.id}`,
        session_starts_at: null,
        utm_source: "meta",
        utm_medium: "paid",
        utm_campaign: "autumn",
        utm_content: "",
        utm_term: "",
      },
    });
  });

  // What a "your free session is tomorrow" flow is built on: the booked
  // session's start, an ISO instant, and null on every seat but a trial's.
  it("sends a trial enrolment's booked session start", () => {
    const trial = klaviyoEventFor(
      {
        ...enrolled,
        properties: {
          ...enrolled.properties,
          product: { ...CLUB, product_type: "trial", billing_mode: "free" },
          session_starts_at: "2026-10-08T14:00:00+00:00",
        },
      },
      FULL,
    );
    expect(trial.properties).toMatchObject({
      product_type: "trial",
      session_starts_at: "2026-10-08T14:00:00+00:00",
    });
  });

  // A place in a trial date's line is a place for that one session, so a
  // flow can be built on its start as on an enrolment's.
  it("sends the session a trial date's place in line waits for", () => {
    const waitlisted = rows.find((row) => row.kind === "waitlisted");
    if (waitlisted?.kind !== "waitlisted") throw new Error("fixture has no waitlisted row");
    const trial = klaviyoEventFor(
      {
        ...waitlisted,
        properties: {
          ...waitlisted.properties,
          product: { ...EVENT, product_type: "trial", billing_mode: "free" },
          session_starts_at: "2026-10-08T14:00:00+00:00",
        },
      },
      FULL,
    );
    expect(trial.properties).toMatchObject({
      product_type: "trial",
      session_starts_at: "2026-10-08T14:00:00+00:00",
    });
  });

  // A tag is whole or absent: a booking with none sends five nulls, and a
  // captured tag sends an empty part as "" rather than clearing it.
  it("sends a booking's tag whole, or five nulls when none was captured", () => {
    const untagged = klaviyoEventFor(
      {
        ...enrolled,
        properties: {
          ...enrolled.properties,
          utm_source: null,
          utm_medium: null,
          utm_campaign: null,
          utm_content: null,
          utm_term: null,
        },
      },
      FULL,
    );
    expect(untagged.properties).toMatchObject({
      utm_source: null,
      utm_medium: null,
      utm_campaign: null,
      utm_content: null,
      utm_term: null,
    });
    expect(klaviyoEventFor(enrolled, FULL).properties).toMatchObject({
      utm_source: "meta",
      utm_content: "",
      utm_term: "",
    });
  });

  it("refuses a row carrying part of a tag, which the schema rules out", () => {
    expect(() =>
      klaviyoEventFor(
        { ...enrolled, properties: { ...enrolled.properties, utm_term: null } },
        FULL,
      ),
    ).toThrow();
  });

  it("links a municipality club's enrolment to its page at the shop address", () => {
    const event = klaviyoEventFor(
      { ...enrolled, properties: { ...enrolled.properties, product: MUNICIPAL } },
      { ...FULL, profile: { ...FULL.profile, locale: "en" } },
    );
    expect(event.properties.product_url).toBe(`${SITE_ORIGIN}/en/shop/${MUNICIPAL.id}`);
  });

  it("says nothing of a product that is gone, and of a parent's own seat's gamer", () => {
    const event = klaviyoEventFor(
      {
        ...enrolled,
        properties: {
          ...enrolled.properties,
          product: null,
          seat_holder: "parent",
          gamer_first_name: null,
          gamer_birth_year: null,
          gamer_gender: null,
        },
      },
      FULL,
    );
    expect(event.properties).toMatchObject({
      product_id: null,
      billing_mode: null,
      product_url: null,
      seat_holder: "parent",
      gamer_first_name: null,
      gamer_birth_year: null,
      gamer_gender: null,
      seat_id: "p1",
    });
  });

  it("subscribes a ticked account creation, and an enrolment or a waitlist join that said yes, each under its own source", () => {
    const [created, , session] = rows;
    const waitlisted = rows.find((row) => row.kind === "waitlisted");
    if (waitlisted?.kind !== "waitlisted") throw new Error("fixture has no waitlisted row");
    const joined = (answer: boolean | null): KlaviyoEventRow => ({
      ...waitlisted,
      properties: { ...waitlisted.properties, marketing_opt_in: answer },
    });
    const answered = (answer: boolean | null): KlaviyoParentSnapshot => ({
      ...FULL,
      attribution: { ...FULL.attribution, registration_marketing_consent: answer },
    });
    const optIn = (answer: boolean | null): KlaviyoEventRow => ({
      ...enrolled,
      properties: { ...enrolled.properties, marketing_opt_in: answer },
    });
    expect(subscriptionSourceOnSend(created, answered(true))).toBe("Sogverse account registration");
    expect(subscriptionSourceOnSend(created, answered(false))).toBeNull();
    expect(subscriptionSourceOnSend(created, answered(null))).toBeNull();
    expect(subscriptionSourceOnSend(optIn(true), answered(null))).toBe("Sogverse product sign-up");
    expect(subscriptionSourceOnSend(optIn(false), answered(true))).toBeNull();
    expect(subscriptionSourceOnSend(optIn(null), answered(true))).toBeNull();
    expect(subscriptionSourceOnSend(joined(true), answered(null))).toBe("Sogverse product sign-up");
    expect(subscriptionSourceOnSend(joined(false), answered(true))).toBeNull();
    expect(subscriptionSourceOnSend(joined(null), answered(true))).toBeNull();
    expect(subscriptionSourceOnSend(session, answered(true))).toBeNull();
  });

  it("carries a subscribed parent's consent to a new address under its own source", () => {
    expect(ADDRESS_CHANGE_CUSTOM_SOURCE).toBe("Sogverse address change");
  });

  it("reads a cancellation's reason as an end cause or a move, and nothing else", () => {
    const cancelled = rows.find((row) => row.kind === "cancelled");
    if (cancelled === undefined) throw new Error("fixture has no cancelled row");
    const withReason = (reason: string) => ({
      ...cancelled,
      properties: { ...cancelled.properties, reason },
    });
    for (const reason of [
      "subscription_cancelled",
      "admin_removed",
      "parent_left",
      "demoted_to_waitlist",
      "moved",
    ]) {
      const row = klaviyoEventRow.parse(withReason(reason));
      expect(klaviyoEventFor(row, FULL)).toMatchObject({
        metric: "SV Cancelled",
        properties: { reason },
      });
    }
    expect(klaviyoEventRow.safeParse(withReason("expired")).success).toBe(false);
    // A switch and a move both go out as `moved`; their own causes never do.
    expect(klaviyoEventRow.safeParse(withReason("club_switched")).success).toBe(false);
  });

  it("never sends the waitlist join's answer as an event property", () => {
    const waitlisted = rows.find((row) => row.kind === "waitlisted");
    if (waitlisted === undefined) throw new Error("fixture has no waitlisted row");
    expect(klaviyoEventFor(waitlisted, FULL).properties).not.toHaveProperty("marketing_opt_in");
  });
});

describe("the SV Seat object", () => {
  const PROFILE_ID = klaviyoProfileId.parse("01KLAVIYOPROFILE");
  const [seat] = FULL.seat_records;
  const document = (record: Partial<KlaviyoSeatRecord>, snapshot = FULL) =>
    klaviyoSeatRecordDocument({ ...seat, ...record }, snapshot, PROFILE_ID);

  it("names the object, its relationship, the document's id fields and every property's id and type", () => {
    expect(SEAT_OBJECT).toMatchInlineSnapshot(`
      {
        "profileIdField": "parent_klaviyo_id",
        "profileRelationship": "parent",
        "properties": {
          "billing_mode": {
            "id": 12,
            "type": "string",
          },
          "cancel_url": {
            "id": 16,
            "type": "string",
          },
          "delivery_mode": {
            "id": 13,
            "type": "string",
          },
          "ended_at": {
            "id": 4,
            "type": "timestamp",
          },
          "gamer_birth_year": {
            "id": 6,
            "type": "int",
          },
          "gamer_first_name": {
            "id": 5,
            "type": "string",
          },
          "local_start": {
            "id": 3,
            "type": "string",
          },
          "location": {
            "id": 14,
            "type": "string",
          },
          "my_sog_url": {
            "id": 15,
            "type": "string",
          },
          "product_id": {
            "id": 8,
            "type": "string",
          },
          "product_name": {
            "id": 9,
            "type": "string",
          },
          "product_type": {
            "id": 10,
            "type": "string",
          },
          "start_date": {
            "id": 1,
            "type": "timestamp",
          },
          "starts_at": {
            "id": 2,
            "type": "timestamp",
          },
          "topic": {
            "id": 11,
            "type": "string",
          },
        },
        "recordIdField": "id",
        "retiredPropertyIds": [
          7,
        ],
        "title": "SV Seat",
      }
    `);
  });

  describe("its property ids, which Klaviyo and the mapping know each property by", () => {
    const ids = Object.values(SEAT_OBJECT.properties).map((p) => p.id);
    const retired: readonly number[] = SEAT_OBJECT.retiredPropertyIds;

    it("are positive integers, each property's its own", () => {
      for (const id of ids) {
        expect(Number.isInteger(id) && id > 0, `id ${id}`).toBe(true);
      }
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("never reuse a retired id", () => {
      expect(ids.filter((id) => retired.includes(id))).toEqual([]);
    });

    it("stay within the fifteen properties Klaviyo's plan allows an object", () => {
      expect(ids.length).toBeLessThanOrEqual(15);
    });
  });

  it("sends every property and nothing else, the id and the parent's Klaviyo id beside them", () => {
    expect(Object.keys(document({})).sort()).toEqual(
      ["id", "parent_klaviyo_id", ...Object.keys(SEAT_OBJECT.properties)].sort(),
    );
  });

  it("dates a gamer's placed club seat by its first session, and links to the parent's pages for its enrollment", () => {
    expect(document({})).toEqual({
      id: "p1",
      parent_klaviyo_id: "01KLAVIYOPROFILE",
      start_date: "2026-09-02",
      starts_at: "2026-09-02T14:00:00+00:00",
      local_start: "2026-09-02T17:00:00",
      ended_at: null,
      gamer_first_name: "Eetu",
      gamer_birth_year: 2016,
      product_id: CLUB.id,
      product_name: "Minecraft-kerho Espoo",
      product_type: "consumer_club",
      topic: "minecraft_java",
      billing_mode: "paid",
      delivery_mode: "in_person",
      location: "Espoo",
      // The bare path: the site picks the reader's language, as for a mailed link.
      my_sog_url: `${SITE_ORIGIN}/parent/clubs/e1`,
      cancel_url: `${SITE_ORIGIN}/cancel/e1`,
    });
  });

  it("links a camp, an event and a municipality club to the page of their own kind", () => {
    expect(document({ product: CAMP }).my_sog_url).toBe(`${SITE_ORIGIN}/parent/camps/e1`);
    expect(document({ product: EVENT }).my_sog_url).toBe(`${SITE_ORIGIN}/parent/events/e1`);
    expect(document({ product: MUNICIPAL })).toMatchObject({
      product_type: "municipality_club",
      billing_mode: "external_contract",
      my_sog_url: `${SITE_ORIGIN}/parent/clubs/e1`,
    });
  });

  it("names the product in the parent's locale", () => {
    const english = { ...FULL, profile: { ...FULL.profile, locale: "en" } };
    expect(document({}, english).product_name).toBe("Minecraft Club Espoo");
  });

  it("says nothing of a gamer on the parent's own seat", () => {
    expect(document({ gamer: null })).toMatchObject({
      gamer_first_name: null,
      gamer_birth_year: null,
    });
  });

  it("keeps an ended seat, with its end and no link", () => {
    expect(document({ ended_at: "2026-11-30T22:00:00+00:00", placed: false })).toMatchObject({
      ended_at: "2026-11-30T22:00:00+00:00",
      start_date: "2026-09-02",
      my_sog_url: null,
      cancel_url: null,
    });
  });

  it("links nowhere until the seat is placed", () => {
    expect(document({ placed: false })).toMatchObject({ my_sog_url: null, cancel_url: null });
  });

  it("clears the dates of a seat whose product plans no session", () => {
    expect(document({ first_session: null })).toMatchObject({
      start_date: null,
      starts_at: null,
      local_start: null,
    });
  });
});

describe("the newsletter", () => {
  it("names the page and the visit's UTM tag apart from the account's", () => {
    expect(
      newsletterProperties("page-id", {
        source: "meta",
        medium: "",
        campaign: "",
        content: "",
        term: "roblox",
      }),
    ).toMatchInlineSnapshot(`
      {
        "sog_newsletter_page": "page-id",
        "sog_newsletter_utm_campaign": "",
        "sog_newsletter_utm_content": "",
        "sog_newsletter_utm_medium": "",
        "sog_newsletter_utm_source": "meta",
        "sog_newsletter_utm_term": "roblox",
      }
    `);
  });

  it("sends none of the tag when none was captured, so an earlier sign-up's stands", () => {
    expect(newsletterProperties("page-id", null)).toEqual({ sog_newsletter_page: "page-id" });
  });
});

describe("a guide claim", () => {
  it("names its metric and its properties, keeping the claim's unique id and time", () => {
    expect(
      guideClaimEvent({
        guideId: "guide-id",
        pageId: "page-id",
        locale: "fi",
        uniqueId: "claim-id",
        time: "2026-12-01T10:00:00.000Z",
      }),
    ).toMatchInlineSnapshot(`
      {
        "metric": "SV Guide Claimed",
        "properties": {
          "guide_id": "guide-id",
          "locale": "fi",
          "page_id": "page-id",
        },
        "time": "2026-12-01T10:00:00.000Z",
        "uniqueId": "claim-id",
      }
    `);
  });
});
