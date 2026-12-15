import { requireScheduleSlots } from "@/lib/products/format-product-schedule";
import { fixtureWireWindowOf } from "@/components/preview/fixture-clock";
import type {
  AdminSubstitutionRequest,
  OpenAdminSubstitutionRequest,
  SubstitutedAdminSubstitutionRequest,
} from "@/services/session-substitution/session-substitution.contracts";

/**
 * Fixtures for the Substitutions preview scene.
 *
 * **They are the wire document, not the view model.** The scene hands them to
 * the live mapping, so the sort, the urgency threshold, the occurrence
 * resolution and the zone line are all the real ones under the preview —
 * a fixture shaped like the already-mapped page would show those four things
 * as whatever it asserted them to be.
 */

export const ADMIN_SUBSTITUTIONS_SCENARIOS = ["queue", "all-clear"] as const;

export type AdminSubstitutionsScenario =
  (typeof ADMIN_SUBSTITUTIONS_SCENARIOS)[number];

export function isAdminSubstitutionsScenario(
  value: string,
): value is AdminSubstitutionsScenario {
  return (ADMIN_SUBSTITUTIONS_SCENARIOS as readonly string[]).includes(value);
}

/**
 * The scene's clock: Monday 17 August 2026, 09:20 in Helsinki — the same
 * instant the admin dashboard scene is pinned to, so the two previews describe
 * one morning.
 *
 * Pinned rather than live because every case on this page is arithmetic against
 * a known instant: which sessions are inside the urgent day, and which order
 * the two same-day requests come out in.
 */
export const ADMIN_SUBSTITUTIONS_NOW = new Date("2026-08-17T09:20:00+03:00");

/** The zone the previewing admin is reading in. */
export const ADMIN_SUBSTITUTIONS_TIMEZONE = "Europe/Helsinki";

/**
 * The people. Real, hardcoded UUIDs: every chip draws an identicon out of the
 * id's hex bytes, so a readable stand-in renders a degenerate face rather than
 * a different one. Never generated at render time.
 */
const PERSON_IDS = {
  miloKorhonen: "dc5d2ed1-5498-450a-8db1-dad9701d10cd",
  siiriLaine: "174ab045-c53d-45e0-86e2-7281d1a7fe24",
  veetiAaltonen: "1832e0a5-1359-49cf-951f-f0507a42e288",
  eeliVirtanen: "2ca12e82-5101-4b6c-aa4d-85867c24fe4c",
  saanaNieminen: "ea0111ac-09ed-438c-85ef-f9f138b00209",
  aaroHeikkila: "6b6dd07a-63be-4292-a320-f4670784c45c",
  ainoLehtonen: "276a69db-d46a-4682-b49d-ecb92a18464e",
  onniMakela: "df521f6c-dbcb-41d6-af88-fa15a22d39fb",
  /** The admin who approved the substitutes already seated. */
  kaisaRantanen: "7a1c1b2d-19ae-4ce7-a3f2-6a92e09a7037",
} as const;

/** The previewing office's admin, who approves anything pressed in the scene too. */
const APPROVER = {
  id: PERSON_IDS.kaisaRantanen,
  firstName: "Kaisa",
  lastName: "Rantanen",
} as const;

/** 0 = Monday, the app's own convention. */
const MON = 0;
const TUE = 1;
const WED = 2;
const FRI = 4;

type WireProduct = AdminSubstitutionRequest["product"];

/**
 * One product shell. `site` is what decides online or in person: `"remote"`,
 * or the building an in-person product is held at.
 */
function product(args: {
  id: string;
  name: string;
  productType: WireProduct["product_type"];
  topic: WireProduct["topic"];
  language: WireProduct["spoken_language_code"];
  site: "remote" | { building: string };
  timezone: string;
  slots: readonly { weekday: number; startTime: string; minutes: number }[];
}): WireProduct {
  return {
    id: args.id,
    product_type: args.productType,
    tag: null,
    topic: args.topic,
    spoken_language_code: args.language,
    timezone: args.timezone,
    delivery_mode: args.site === "remote" ? "online" : "in_person",
    voice_room_mode: "sogverse",
    external_voice_url: null,
    start_date: "2026-08-10",
    end_date: null,
    site_name: args.site === "remote" ? null : args.site.building,
    translations: [{ locale: "en", name: args.name, description: "", voice_join_instructions: null }],
    schedule_slots: requireScheduleSlots(
      args.slots.map((slot) => ({
        weekday: slot.weekday,
        start_time: slot.startTime,
        duration_minutes: slot.minutes,
      })),
    ),
  };
}

const ESPOO_CLUB = product({
  id: "consumer-club-1",
  name: "Minecraft-klubi Espoo",
  productType: "consumer_club",
  topic: "minecraft_java",
  language: "fi",
  site: { building: "Sellon kirjasto, Espoo" },
  timezone: "Europe/Helsinki",
  slots: [{ weekday: MON, startTime: "17:00", minutes: 90 }],
});

/**
 * A club authored in Stockholm, which is what puts the zone line on the page:
 * every time here is the viewer's, and the abbreviation is how the page says
 * so. It is also what makes the sort visible — this club's Monday session
 * starts an hour before Espoo's in the reader's own clock, and the read
 * delivers it second.
 */
const STOCKHOLM_CLUB = product({
  id: "municipality-club-3",
  name: "Roblox-klubben Solna",
  productType: "municipality_club",
  topic: "roblox_studio",
  language: "sv",
  site: "remote",
  timezone: "Europe/Stockholm",
  slots: [{ weekday: MON, startTime: "15:00", minutes: 60 }],
});

const VANTAA_CLUB = product({
  id: "consumer-club-4",
  name: "Fortnite-klubi Vantaa",
  productType: "consumer_club",
  topic: "fortnite",
  language: "fi",
  site: "remote",
  timezone: "Europe/Helsinki",
  slots: [
    { weekday: TUE, startTime: "16:00", minutes: 90 },
    { weekday: FRI, startTime: "16:00", minutes: 90 },
  ],
});

/**
 * The camp whose block runs Monday to Wednesday — which is what makes the
 * orphan an orphan rather than a hand-set flag: the request below is dated on a
 * Tuesday the schedule no longer names, so the occurrence resolves to nothing
 * and the row sits under its day with no time.
 */
const ROBLOX_CAMP = product({
  id: "camp-2",
  name: "Roblox Studio -leiri Espoo",
  productType: "camp",
  topic: "roblox_studio",
  language: "fi",
  site: { building: "Leppävaaran kirjasto, Espoo" },
  timezone: "Europe/Helsinki",
  slots: [
    { weekday: MON, startTime: "10:00", minutes: 300 },
    { weekday: WED, startTime: "10:00", minutes: 300 },
  ],
});

function offer(args: {
  id: string;
  geduId: string;
  first: string;
  last: string;
}): OpenAdminSubstitutionRequest["offers"][number] {
  return {
    id: args.id,
    gedu_id: args.geduId,
    first_name: args.first,
    last_name: args.last,
    responded_at: "2026-08-16T18:05:00+03:00",
  };
}

function decline(args: {
  geduId: string;
  first: string;
  last: string;
}): OpenAdminSubstitutionRequest["declines"][number] {
  return {
    gedu_id: args.geduId,
    first_name: args.first,
    last_name: args.last,
    responded_at: "2026-08-16T18:20:00+03:00",
  };
}

/** What every open row carries where a substituted one names its sub. */
const NOT_SUBSTITUTED = {
  status: "open",
  substitute_id: null,
  substitute_first_name: null,
  substitute_last_name: null,
  approved_at: null,
  approved_by: null,
  approved_by_first_name: null,
  approved_by_last_name: null,
} as const;

/**
 * Four sessions nobody is teaching, holding every state an open row can be in:
 * inside the urgent day and outside it, several offers and none at all, with
 * and without declines (beside offers, and beside none), both roles, and the orphan whose date the schedule no longer projects — and two
 * sessions that already have a substitute, on different days, one approved
 * minutes ago and one the evening before.
 *
 * They sit in one scenario rather than several because the page shows all of
 * them at once, which is the whole reason a scene is worth opening: adjacent
 * states compare themselves, states behind separate links are compared from
 * memory. The only state that cannot coexist with these is the empty page, and
 * that is what `all-clear` is.
 *
 * **In the order the read delivers them** — session date, then product id, then
 * id, open and substituted together — so the mapping's split and its
 * soonest-first sort have something real to do: the two Monday sessions arrive
 * Espoo-then-Solna and are shown the other way round, because Solna's 15:00 is
 * 16:00 where the reader is.
 */
const REQUESTS: readonly AdminSubstitutionRequest[] = [
  {
    ...NOT_SUBSTITUTED,
    id: "substitution-request-1",
    group_id: "group-espoo-a",
    group_name: "Ryhmä A",
    group_fallback_ordinal: null,
    session_date: "2026-08-17",
    role: "primary",
    reason: "sick",
    reason_note: "Flunssa, takaisin maanantaina.",
    created_at: "2026-08-16T20:10:00+03:00",
    requested_by: PERSON_IDS.miloKorhonen,
    requested_by_first_name: "Milo",
    requested_by_last_name: "Korhonen",
    product: ESPOO_CLUB,
    ...fixtureWireWindowOf(ESPOO_CLUB, "2026-08-17"),
    offers: [
      offer({
        id: "substitution-offer-1",
        geduId: PERSON_IDS.eeliVirtanen,
        first: "Eeli",
        last: "Virtanen",
      }),
      offer({
        id: "substitution-offer-2",
        geduId: PERSON_IDS.saanaNieminen,
        first: "Saana",
        last: "Nieminen",
      }),
    ],
    declines: [
      decline({ geduId: PERSON_IDS.ainoLehtonen, first: "Aino", last: "Lehtonen" }),
    ],
  },
  {
    ...NOT_SUBSTITUTED,
    id: "substitution-request-2",
    group_id: "group-solna-b",
    // Unnamed among its product's groups: labelled "Group B".
    group_name: null,
    group_fallback_ordinal: 2,
    session_date: "2026-08-17",
    role: "assistant",
    reason: "other",
    reason_note: null,
    created_at: "2026-08-16T21:40:00+03:00",
    requested_by: PERSON_IDS.siiriLaine,
    requested_by_first_name: "Siiri",
    requested_by_last_name: "Laine",
    product: STOCKHOLM_CLUB,
    ...fixtureWireWindowOf(STOCKHOLM_CLUB, "2026-08-17"),
    offers: [
      offer({
        id: "substitution-offer-3",
        geduId: PERSON_IDS.aaroHeikkila,
        first: "Aaro",
        last: "Heikkilä",
      }),
    ],
    declines: [],
  },
  {
    id: "substitution-request-5",
    status: "substituted",
    group_id: "group-vantaa-c",
    group_name: "Ryhmä C",
    group_fallback_ordinal: null,
    session_date: "2026-08-18",
    role: "primary",
    reason: "sick",
    reason_note: null,
    created_at: "2026-08-15T09:10:00+03:00",
    requested_by: PERSON_IDS.onniMakela,
    requested_by_first_name: "Onni",
    requested_by_last_name: "Mäkelä",
    substitute_id: PERSON_IDS.saanaNieminen,
    substitute_first_name: "Saana",
    substitute_last_name: "Nieminen",
    approved_at: "2026-08-16T19:30:00+03:00",
    approved_by: APPROVER.id,
    approved_by_first_name: APPROVER.firstName,
    approved_by_last_name: APPROVER.lastName,
    product: VANTAA_CLUB,
    ...fixtureWireWindowOf(VANTAA_CLUB, "2026-08-18"),
    offers: [],
    declines: [],
  },
  {
    ...NOT_SUBSTITUTED,
    id: "substitution-request-3",
    group_id: "group-vantaa-c",
    group_name: "Ryhmä C",
    group_fallback_ordinal: null,
    session_date: "2026-08-21",
    role: "primary",
    reason: "other",
    reason_note: "Perhesyy.",
    created_at: "2026-08-15T12:00:00+03:00",
    requested_by: PERSON_IDS.veetiAaltonen,
    requested_by_first_name: "Veeti",
    requested_by_last_name: "Aaltonen",
    product: VANTAA_CLUB,
    ...fixtureWireWindowOf(VANTAA_CLUB, "2026-08-21"),
    offers: [
      offer({
        id: "substitution-offer-4",
        geduId: PERSON_IDS.eeliVirtanen,
        first: "Eeli",
        last: "Virtanen",
      }),
    ],
    declines: [],
  },
  {
    id: "substitution-request-6",
    status: "substituted",
    group_id: "group-espoo-a",
    group_name: "Ryhmä A",
    group_fallback_ordinal: null,
    session_date: "2026-08-24",
    role: "assistant",
    reason: "other",
    reason_note: "Opintomatka.",
    created_at: "2026-08-12T16:45:00+03:00",
    requested_by: PERSON_IDS.ainoLehtonen,
    requested_by_first_name: "Aino",
    requested_by_last_name: "Lehtonen",
    substitute_id: PERSON_IDS.aaroHeikkila,
    substitute_first_name: "Aaro",
    substitute_last_name: "Heikkilä",
    approved_at: "2026-08-17T08:50:00+03:00",
    approved_by: APPROVER.id,
    approved_by_first_name: APPROVER.firstName,
    approved_by_last_name: APPROVER.lastName,
    product: ESPOO_CLUB,
    ...fixtureWireWindowOf(ESPOO_CLUB, "2026-08-24"),
    offers: [],
    declines: [],
  },
  {
    ...NOT_SUBSTITUTED,
    id: "substitution-request-4",
    group_id: "group-roblox-camp-1",
    // The camp's only group, never named: the card names no group.
    group_name: null,
    group_fallback_ordinal: null,
    // A Tuesday, on a camp that meets Monday and Wednesday: the orphan.
    session_date: "2026-08-25",
    role: "primary",
    reason: "sick",
    reason_note: null,
    created_at: "2026-08-14T08:30:00+03:00",
    requested_by: PERSON_IDS.miloKorhonen,
    requested_by_first_name: "Milo",
    requested_by_last_name: "Korhonen",
    product: ROBLOX_CAMP,
    ...fixtureWireWindowOf(ROBLOX_CAMP, "2026-08-25"),
    offers: [],
    declines: [
      decline({ geduId: PERSON_IDS.eeliVirtanen, first: "Eeli", last: "Virtanen" }),
      decline({ geduId: PERSON_IDS.saanaNieminen, first: "Saana", last: "Nieminen" }),
    ],
  },
];

/**
 * The document the read would have returned, for one scenario.
 *
 * `all-clear` is the empty page — no session to staff and none with a
 * substitute — the one state a platform with sessions on both lists has no way
 * to reach.
 */
export function buildAdminSubstitutionsFixture(
  scenario: AdminSubstitutionsScenario,
): AdminSubstitutionRequest[] {
  if (scenario === "all-clear") return [];
  // Copied out rather than handed over: the document's own type is mutable (it
  // is a zod output), and a fixture that let a caller write into the module
  // constant would leak one scene's edits into the next one opened.
  return [...REQUESTS];
}

/**
 * An open fixture request as the read would return it once `sub` had been
 * seated on it — from an offer or from the full list of gedus, which the
 * database records identically: substituted, the scene's admin as approver at
 * the scene's clock, the offers and declines gone, and the reason the gedu
 * gave kept.
 *
 * The scene's stand-in for the refetch, so a seat pressed in the preview moves
 * the session into the second section exactly as the live page does.
 */
export function seatFixtureSubstitute(
  request: OpenAdminSubstitutionRequest,
  sub: { id: string; firstName: string; lastName: string },
): SubstitutedAdminSubstitutionRequest {
  return {
    ...request,
    status: "substituted",
    substitute_id: sub.id,
    substitute_first_name: sub.firstName,
    substitute_last_name: sub.lastName,
    approved_at: ADMIN_SUBSTITUTIONS_NOW.toISOString(),
    approved_by: APPROVER.id,
    approved_by_first_name: APPROVER.firstName,
    approved_by_last_name: APPROVER.lastName,
    offers: [],
    declines: [],
  };
}
