import { formatInTimeZone } from "date-fns-tz";
import { isValidPhoneNumber } from "libphonenumber-js";
import { getPathname } from "@/i18n/navigation";
import { SUPPORTED_CURRENCIES } from "@/lib/constants/currency";
import { resolveLocale, type SupportedLocale } from "@/lib/constants/locales";
import { ROUTES } from "@/lib/constants/routes";
import { resolveTranslation } from "@/lib/i18n/resolve-translation";
import type { KlaviyoEvent, KlaviyoProfileId, KlaviyoPropertyValue } from "@/lib/klaviyo";
import { UTM_FIELDS, utmTagFromColumns, type UtmField, type UtmTag } from "@/lib/utm";
import type {
  KlaviyoEventRow,
  KlaviyoParentSnapshot,
  KlaviyoProduct,
  KlaviyoSeatRecord,
} from "./snapshot.contracts";

/**
 * **The Klaviyo contract: every name Sogverse writes into Klaviyo, and what it
 * holds.** The one place a snapshot becomes a profile, its lists and an event
 * row becomes an event, and the one place the newsletter form's property names
 * live.
 *
 * **These names are public.** Marketing builds segments, flows and templates
 * on them inside Klaviyo, where nothing here can see the dependency, so a
 * rename silently empties a segment. A name changes by adding the new one,
 * sending both, telling marketing, and only then dropping the old. The unit
 * test pins every name and its value type, so a change here fails it until
 * the test is changed with it on purpose.
 *
 * **Sogverse sends facts; Klaviyo derives what its own filters can.** A
 * gamer is a first name, a birth year and a gender, never a computed age; a seat is its
 * product's type, topic and billing mode and who holds it, never "a purchase"
 * or "a first purchase", which a segment over the enrolment events answers by
 * itself.
 *
 * Every custom profile property is `sog_` and a snake_case name, every metric
 * `SV ` and a Title Case name, and an event's own properties are snake_case
 * with no prefix, since the metric carries it. Dates are ISO 8601 strings,
 * which Klaviyo reads as dates for segmenting, and never a countdown, which
 * would be stale the day after it was sent. An absent value is `null`, which
 * clears what Klaviyo held.
 */

export type KlaviyoProperties = Record<string, KlaviyoPropertyValue>;

// ---------------------------------------------------------------- names

export const PROFILE_PROPERTIES = {
  accountCreatedAt: "sog_account_created_at",
  emailVerifiedAt: "sog_email_verified_at",
  /** The app locale the parent reads Sogverse in (`fi`, `en`, `sv`, `fr`). */
  locale: "sog_locale",
  spokenLanguages: "sog_spoken_languages",
  country: "sog_country",
  homeLocation: "sog_home_location",
  homeLocationId: "sog_home_location_id",
  currency: "sog_currency",
  /** The UTM tag of the visit the account was created on. */
  utm: {
    source: "sog_utm_source",
    medium: "sog_utm_medium",
    campaign: "sog_utm_campaign",
    content: "sog_utm_content",
    term: "sog_utm_term",
  } satisfies Record<UtmField, string>,
  /** What the parent set out for: `product`, `municipality_club` or `landing_page`. */
  signupIntent: "sog_signup_intent",
  signupIntentId: "sog_signup_intent_id",
  /**
   * The registration form's mailing-list answer, as a fact. Never consent:
   * consent is Klaviyo's own subscription status, sent once for a yes, with
   * the account's creation event.
   */
  registrationMarketingAnswer: "sog_registration_marketing_answer",
  gamerCount: "sog_gamer_count",
  /**
   * Every gamer's birth year as a string, one entry per gamer (twins twice),
   * sorted. Strings, because Klaviyo matches a list property's items exactly:
   * a segment asks whether it contains `2016`.
   */
  gamerBirthYears: "sog_gamer_birth_years",
  /** The gamers' genders (`boy`, `girl`, `non_binary`), distinct and sorted; a gamer with none adds nothing. */
  gamerGenders: "sog_gamer_genders",
  /** `minecraft`, `roblox`: the game accounts any gamer has linked. */
  linkedGameAccounts: "sog_linked_game_accounts",
  firstPaymentAt: "sog_first_payment_at",
  /** Renewals included. */
  lastPaymentAt: "sog_last_payment_at",
  /**
   * The product types of every seat held now (not waitlisted), whatever its
   * billing mode, from booking: a trial booked weeks ahead is held from then.
   */
  productTypes: "sog_product_types",
  /** The topics of every seat held now (not waitlisted), whatever its billing mode, from booking. */
  productTopics: "sog_product_topics",
  /** The latest date any seat on a paid product is paid to, `YYYY-MM-DD`; null when none is. */
  paidUntil: "sog_paid_until",
  waitlistedProducts: "sog_waitlisted_products",
} as const;

/** `sog_total_paid_eur`, one per supported currency, in major units. */
export function totalPaidProperty(currency: string): string {
  return `sog_total_paid_${currency.toLowerCase()}`;
}

export const EVENT_METRICS = {
  account_created: "SV Account Created",
  /** One per seat held, on a product of any billing mode, and one more each time it moves to another product. */
  enrolled: "SV Enrolled",
  /** One per attendance mark: attended, or marked absent. */
  session: "SV Session",
  waitlisted: "SV Waitlisted",
  seat_offered: "SV Seat Offered",
  /** One per seat that ends, on a product of any billing mode, and one each time it moves off a product: the counterpart of `SV Enrolled`. */
  cancelled: "SV Cancelled",
} as const satisfies Record<KlaviyoEventRow["kind"], string>;

export const EVENT_PROPERTIES = {
  productId: "product_id",
  /** The product's name in the parent's locale. */
  productName: "product_name",
  productType: "product_type",
  topic: "topic",
  /** On an enrolment, a cancellation and a session: `paid`, `free` or `external_contract`. */
  billingMode: "billing_mode",
  /** On an enrolment, a cancellation, a session, a waitlisting and a seat offer: who holds the seat or the place in line, `parent` or `gamer`. */
  seatHolder: "seat_holder",
  /** On the same five: the gamer's first name; null on a parent's own. */
  gamerFirstName: "gamer_first_name",
  /** On the same five: the gamer's birth year; null on a parent's own. */
  gamerBirthYear: "gamer_birth_year",
  /** On the same five: the gamer's gender; null on a parent's own or a gamer with none. */
  gamerGender: "gamer_gender",
  /** On the same five: the id of the seat's SV Seat record; null on a waitlisting and a seat offer, which come before any seat. */
  seatId: "seat_id",
  /** On an enrolment. */
  deliveryMode: "delivery_mode",
  /** On an enrolment: the location's canonical name; null when the product has none. */
  location: "location",
  /** On an enrolment: the spoken language code the product is taught in. */
  spokenLanguage: "spoken_language",
  /** On an enrolment: the absolute address of the product's page, in the parent's locale. */
  productUrl: "product_url",
  /** On an enrolment and a waitlisting: the UTM tag of the visit that led to the booking or the waitlist join. */
  utm: {
    source: "utm_source",
    medium: "utm_medium",
    campaign: "utm_campaign",
    content: "utm_content",
    term: "utm_term",
  } satisfies Record<UtmField, string>,
  /** On a session: whether the seat holder was there. */
  attended: "attended",
  /** On a session: its date in the product's zone, `YYYY-MM-DD`. */
  sessionDate: "session_date",
  /**
   * On a session: its scheduled start, an ISO instant. On an enrolment: a
   * trial's booked session's start, what a reminder before it is built on;
   * null on every other product.
   */
  sessionStartsAt: "session_starts_at",
  /** On a cancellation: why the seat ended, its end cause, or `moved` when it moved to another product (a club switch or a move). */
  reason: "reason",
} as const;

/** The newsletter form's properties: kept apart from the account's `sog_utm_` ones. */
export const NEWSLETTER_PROPERTIES = {
  /** The landing page's id: never changes, so a segment on it outlives a new slug. */
  page: "sog_newsletter_page",
  utm: {
    source: "sog_newsletter_utm_source",
    medium: "sog_newsletter_utm_medium",
    campaign: "sog_newsletter_utm_campaign",
    content: "sog_newsletter_utm_content",
    term: "sog_newsletter_utm_term",
  } satisfies Record<UtmField, string>,
} as const;

/**
 * A landing page's guide claimed by email: one event per claim, on the
 * profile of the address that claimed it, which need not be an account's.
 * Kept apart from `EVENT_METRICS`, whose events the parent sync files.
 */
export const GUIDE_CLAIM_EVENT = {
  metric: "SV Guide Claimed",
  properties: {
    /** The guide's id: never changes, whichever file a reader got. */
    guideId: "guide_id",
    /** The landing page's id it was claimed from. */
    pageId: "page_id",
    /** The page's locale: the language the reader claimed it in. */
    locale: "locale",
  },
} as const;

/**
 * The lists a parent belongs to, each a Klaviyo list whose id is
 * deployment configuration (`lists.server.ts`): `SV Account`, `SV Club`,
 * `SV Camp`, `SV Event` and `SV Municipal club`. Membership is history —
 * added, never removed.
 */
export type KlaviyoList = "account" | "club" | "camp" | "event" | "municipalClub";

/** The source Klaviyo records on the consent a registration's tick gives. */
export const ACCOUNT_REGISTRATION_CUSTOM_SOURCE = "Sogverse account registration";

/** The source Klaviyo records on the consent a yes to a product's mailing ask gives. */
export const PRODUCT_SIGNUP_CUSTOM_SOURCE = "Sogverse product sign-up";

/**
 * The source Klaviyo records when a subscribed parent's consent is carried to
 * the new address their profile moved to: Klaviyo keeps consent with the
 * address, so the move alone would leave them never subscribed.
 */
export const ADDRESS_CHANGE_CUSTOM_SOURCE = "Sogverse address change";

/**
 * A UTM tag under one set of property names, whole or absent like the tag
 * itself: five `null`s for no tag, and five strings for one, `""` for a part
 * the link did not carry. Klaviyo keeps a `""` as `""`, so a segment can tell a
 * visitor who arrived untagged from one whose tag was never captured.
 */
function utmPropertyValues(
  names: Readonly<Record<UtmField, string>>,
  tag: UtmTag | null,
): KlaviyoProperties {
  const properties: KlaviyoProperties = {};
  for (const field of UTM_FIELDS) {
    properties[names[field]] = tag?.[field] ?? null;
  }
  return properties;
}

// ---------------------------------------------------------------- profile

/** The profile a parent's snapshot makes: Klaviyo's own attributes, and ours. */
export interface ParentProfile {
  email: string;
  externalId: string;
  firstName: string;
  lastName: string;
  /** E.164, or null to clear a number Klaviyo would refuse or the parent removed. */
  phoneNumber: string | null;
  locale: string;
  country: string | null;
  properties: KlaviyoProperties;
}

/** The locale product names are written in: the parent's, narrowed to one the app ships. */
function nameLocale(snapshot: KlaviyoParentSnapshot): SupportedLocale {
  return resolveLocale(snapshot.profile.locale);
}

function productName(product: KlaviyoProduct, locale: SupportedLocale): string | null {
  return resolveTranslation(product.names, locale)?.name ?? null;
}

/** The stored digits as E.164, when they make a number Klaviyo will accept. */
function e164(phone: string | null): string | null {
  if (phone === null) return null;
  const number = `+${phone}`;
  return isValidPhoneNumber(number) ? number : null;
}

function distinctSorted<T extends string | number>(values: Iterable<T>): T[] {
  return [...new Set(values)].sort();
}

/**
 * The latest date any seat on a paid product is paid to: a club's, its
 * subscription's paid period end, as a date in the club's own zone; a camp's
 * or an event's, its last day (its first, when it has no end date).
 */
function paidUntil(snapshot: KlaviyoParentSnapshot): string | null {
  const paid = snapshot.seats.filter((p) => p.product.billing_mode === "paid");
  const ends = paid.flatMap((seat) => {
    const { product } = seat;
    if (product.product_type === "camp" || product.product_type === "event") {
      return [product.end_date ?? product.start_date];
    }
    return snapshot.subscriptions.flatMap((s) =>
      s.seat_id === seat.id && s.current_period_end !== null
        ? [formatInTimeZone(new Date(s.current_period_end), product.timezone, "yyyy-MM-dd")]
        : [],
    );
  });
  return ends.sort().at(-1) ?? null;
}

export function klaviyoProfileFor(snapshot: KlaviyoParentSnapshot): ParentProfile {
  const { profile, attribution, gamers, seats, waitlist_entries, payments } = snapshot;
  const locale = nameLocale(snapshot);

  const utm = utmPropertyValues(PROFILE_PROPERTIES.utm, utmTagFromColumns(attribution));

  const totalPaid: KlaviyoProperties = {};
  for (const currency of SUPPORTED_CURRENCIES) {
    totalPaid[totalPaidProperty(currency)] = (payments.lifetime_cents[currency] ?? 0) / 100;
  }

  const country = profile.home_location?.country_code ?? null;

  return {
    email: profile.email,
    externalId: profile.id,
    firstName: profile.first_name,
    lastName: profile.last_name,
    phoneNumber: e164(profile.phone),
    locale: profile.locale,
    country,
    properties: {
      [PROFILE_PROPERTIES.accountCreatedAt]: profile.created_at,
      [PROFILE_PROPERTIES.emailVerifiedAt]: profile.email_verified_at,
      [PROFILE_PROPERTIES.locale]: profile.locale,
      [PROFILE_PROPERTIES.spokenLanguages]: [...profile.spoken_languages].sort(),
      [PROFILE_PROPERTIES.country]: country,
      // The location's canonical name, never the parent's locale's version of
      // it: a segment on "Espoo" must match every parent in Espoo, whichever
      // language they read the site in.
      [PROFILE_PROPERTIES.homeLocation]: profile.home_location?.name ?? null,
      [PROFILE_PROPERTIES.homeLocationId]: profile.home_location?.id ?? null,
      [PROFILE_PROPERTIES.currency]: profile.currency,
      ...utm,
      [PROFILE_PROPERTIES.signupIntent]: attribution.signup_intent_kind,
      [PROFILE_PROPERTIES.signupIntentId]: attribution.signup_intent_id,
      [PROFILE_PROPERTIES.registrationMarketingAnswer]:
        attribution.registration_marketing_consent,
      [PROFILE_PROPERTIES.gamerCount]: gamers.length,
      [PROFILE_PROPERTIES.gamerBirthYears]: gamers.map((g) => String(g.birth_year)).sort(),
      [PROFILE_PROPERTIES.gamerGenders]: distinctSorted(
        gamers.flatMap((g) => (g.gender === null ? [] : [g.gender])),
      ),
      [PROFILE_PROPERTIES.linkedGameAccounts]: [
        ...(gamers.some((g) => g.minecraft) ? ["minecraft"] : []),
        ...(gamers.some((g) => g.roblox) ? ["roblox"] : []),
      ],
      [PROFILE_PROPERTIES.firstPaymentAt]: payments.first_at,
      [PROFILE_PROPERTIES.lastPaymentAt]: payments.last_at,
      ...totalPaid,
      [PROFILE_PROPERTIES.productTypes]: distinctSorted(seats.map((p) => p.product.product_type)),
      [PROFILE_PROPERTIES.productTopics]: distinctSorted(seats.map((p) => p.product.topic)),
      [PROFILE_PROPERTIES.paidUntil]: paidUntil(snapshot),
      [PROFILE_PROPERTIES.waitlistedProducts]: distinctSorted(
        waitlist_entries
          .map((p) => productName(p.product, locale))
          .filter((name): name is string => name !== null),
      ),
    },
  };
}

/**
 * The lists this parent belongs to: `SV Account` always, and for
 * every seat held, whatever its billing mode, its type's list — `SV Club`,
 * `SV Camp`, `SV Event` or `SV Municipal club`. The sync only ever adds, so a
 * seat that has since ended keeps its list.
 */
export function klaviyoListsFor(snapshot: KlaviyoParentSnapshot): KlaviyoList[] {
  const held = new Set(snapshot.seats.map((p) => p.product.product_type));
  return [
    "account",
    ...(held.has("consumer_club") ? (["club"] as const) : []),
    ...(held.has("camp") ? (["camp"] as const) : []),
    ...(held.has("event") ? (["event"] as const) : []),
    ...(held.has("municipality_club") ? (["municipalClub"] as const) : []),
  ];
}

// ---------------------------------------------------------------- events

function productProperties(
  product: KlaviyoProduct | null,
  locale: SupportedLocale,
): KlaviyoProperties {
  return {
    [EVENT_PROPERTIES.productId]: product?.id ?? null,
    [EVENT_PROPERTIES.productName]: product === null ? null : productName(product, locale),
    [EVENT_PROPERTIES.productType]: product?.product_type ?? null,
    [EVENT_PROPERTIES.topic]: product?.topic ?? null,
  };
}

/** Who holds the seat or the place in line an event is about, and the seat's record id when there is a seat. */
function holderProperties(
  properties: Extract<
    KlaviyoEventRow,
    { kind: "enrolled" | "cancelled" | "session" | "waitlisted" | "seat_offered" }
  >["properties"],
): KlaviyoProperties {
  return {
    [EVENT_PROPERTIES.seatHolder]: properties.seat_holder,
    [EVENT_PROPERTIES.gamerFirstName]: properties.gamer_first_name,
    [EVENT_PROPERTIES.gamerBirthYear]: properties.gamer_birth_year,
    [EVENT_PROPERTIES.gamerGender]: properties.gamer_gender,
    [EVENT_PROPERTIES.seatId]: properties.seat_id,
  };
}

/** What an enrolment, a cancellation and a session say about the seat: its product, its billing mode, and who holds it. */
function seatProperties(
  properties: Extract<KlaviyoEventRow, { kind: "enrolled" | "cancelled" | "session" }>["properties"],
  locale: SupportedLocale,
): KlaviyoProperties {
  return {
    ...productProperties(properties.product, locale),
    [EVENT_PROPERTIES.billingMode]: properties.product?.billing_mode ?? null,
    ...holderProperties(properties),
  };
}

/** The UTM tag an enrolment or a waitlisting carries, under its event property names. */
function utmProperties(
  properties: Extract<KlaviyoEventRow, { kind: "enrolled" | "waitlisted" }>["properties"],
): KlaviyoProperties {
  return utmPropertyValues(EVENT_PROPERTIES.utm, utmTagFromColumns(properties));
}

/**
 * The absolute address of the product's page in the parent's locale, on the
 * canonical site origin. It is the shop address for every type: a
 * municipality club's page opens there too, and its town's `/schools/<slug>`
 * address would need the town's name in the parent's locale, which the
 * product document does not carry.
 */
function productUrl(product: KlaviyoProduct, locale: SupportedLocale): string {
  const path = getPathname({ href: ROUTES.shopProduct(product.id), locale });
  return new URL(path, siteUrl()).toString();
}

/** The canonical site origin every address Klaviyo is sent is built on. */
function siteUrl(): string {
  const url = process.env.NEXT_PUBLIC_SITE_URL;
  if (url === undefined || !URL.canParse(url)) {
    throw new Error("NEXT_PUBLIC_SITE_URL is not a URL");
  }
  return url;
}

/**
 * The Klaviyo event an event row makes, worded for the parent it happened to:
 * product names and the product's address in their locale.
 */
export function klaviyoEventFor(
  row: KlaviyoEventRow,
  snapshot: KlaviyoParentSnapshot,
): KlaviyoEvent {
  const locale = nameLocale(snapshot);
  const base = {
    metric: EVENT_METRICS[row.kind],
    uniqueId: row.unique_id,
    time: row.occurred_at,
  };

  switch (row.kind) {
    case "account_created":
      return { ...base, properties: {} };
    case "seat_offered":
      return {
        ...base,
        properties: {
          ...productProperties(row.properties.product, locale),
          ...holderProperties(row.properties),
        },
      };
    case "waitlisted":
      return {
        ...base,
        properties: {
          ...productProperties(row.properties.product, locale),
          ...holderProperties(row.properties),
          [EVENT_PROPERTIES.sessionStartsAt]: row.properties.session_starts_at,
          ...utmProperties(row.properties),
        },
      };
    case "enrolled": {
      const { product } = row.properties;
      return {
        ...base,
        properties: {
          ...seatProperties(row.properties, locale),
          [EVENT_PROPERTIES.deliveryMode]: product?.delivery_mode ?? null,
          [EVENT_PROPERTIES.location]: product?.location_name ?? null,
          [EVENT_PROPERTIES.spokenLanguage]: product?.spoken_language_code ?? null,
          [EVENT_PROPERTIES.productUrl]: product === null ? null : productUrl(product, locale),
          [EVENT_PROPERTIES.sessionStartsAt]: row.properties.session_starts_at,
          ...utmProperties(row.properties),
        },
      };
    }
    case "session":
      return {
        ...base,
        properties: {
          ...seatProperties(row.properties, locale),
          [EVENT_PROPERTIES.attended]: row.properties.attended,
          [EVENT_PROPERTIES.sessionDate]: row.properties.session_date,
          [EVENT_PROPERTIES.sessionStartsAt]: row.properties.session_starts_at,
        },
      };
    case "cancelled":
      return {
        ...base,
        properties: {
          ...seatProperties(row.properties, locale),
          [EVENT_PROPERTIES.reason]: row.properties.reason,
        },
      };
  }
}

/**
 * The custom source of the email-marketing subscription sending this event
 * also makes, or null when it makes none. Two answers subscribe: the
 * registration form's ticked box, sent with the account's creation, and a yes
 * to a product's School of Gaming mailing ask, sent with the event the
 * booking's own insert filed — the seat's enrolment, or the waitlist join.
 * Every other answer — unticked, no, never asked — leaves consent alone.
 */
export function subscriptionSourceOnSend(
  row: KlaviyoEventRow,
  snapshot: KlaviyoParentSnapshot,
): string | null {
  switch (row.kind) {
    case "account_created":
      return snapshot.attribution.registration_marketing_consent === true
        ? ACCOUNT_REGISTRATION_CUSTOM_SOURCE
        : null;
    case "enrolled":
    case "waitlisted":
      return row.properties.marketing_opt_in === true ? PRODUCT_SIGNUP_CUSTOM_SOURCE : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------- the SV Seat object

/** A custom object property's value type, as Klaviyo's object schema names it. */
export type KlaviyoObjectPropertyType = "string" | "int" | "timestamp";

/**
 * **The SV Seat custom object: one record per seat a parent or their gamer has
 * ever held**, ended ones kept and deleted ones (a trial booking cancelled
 * before its session) deleted, related to the parent's profile, so a flow can
 * be timed against a seat's own dates ("3 days before the first session").
 *
 * The record document is flat. The data source's mapping reads the record's id
 * from `recordIdField`, each property from the field of its own name, and the
 * profile it belongs to from `profileIdField`, as a Klaviyo id: the parent's
 * bound one, never an address or an external id. The setup script
 * (`scripts/klaviyo-seat-object.ts`) creates the object and the mapping from
 * this constant, so the two cannot disagree.
 *
 * The property names are public like every other name here. Klaviyo below its
 * Advanced plan allows one object type of fifteen properties, which this is.
 *
 * **A property's `id` is permanent.** Klaviyo identifies a property by it, and
 * the mapping names each property by it, so an id that moved would rename a
 * property in place. Removing a property retires its id into
 * `retiredPropertyIds`, and a new property takes the next id never used, the
 * retired ones counted.
 */
export const SEAT_OBJECT = {
  title: "SV Seat",
  /** The name of the relationship to the parent's profile. */
  profileRelationship: "parent",
  recordIdField: "id",
  profileIdField: "parent_klaviyo_id",
  properties: {
    /** The first session's date in the product's zone, `YYYY-MM-DD`: the date a flow's delay counts from. */
    start_date: { id: 1, type: "timestamp" },
    /** The first session's start, an ISO instant. */
    starts_at: { id: 2, type: "timestamp" },
    /** The first session's start on the product's wall clock, `YYYY-MM-DDTHH:MM:SS`, for a template to print. */
    local_start: { id: 3, type: "string" },
    /**
     * When the seat ends, as stored: null on an open seat, and an instant still
     * to come on a trial whose day has not ended. A flow asks for it empty or
     * in the future.
     */
    ended_at: { id: 4, type: "timestamp" },
    /** Null on a parent's own seat. */
    gamer_first_name: { id: 5, type: "string" },
    gamer_birth_year: { id: 6, type: "int" },
    product_id: { id: 8, type: "string" },
    /** The product's name in the parent's locale. */
    product_name: { id: 9, type: "string" },
    product_type: { id: 10, type: "string" },
    topic: { id: 11, type: "string" },
    billing_mode: { id: 12, type: "string" },
    delivery_mode: { id: 13, type: "string" },
    /** The location's canonical name; null when the product has none. */
    location: { id: 14, type: "string" },
    /** The parent's own page for the seat's enrollment; null until the seat is placed (a trial is from booking), and once it has ended. */
    my_sog_url: { id: 15, type: "string" },
    /** The parent's page for cancelling the seat's enrollment; null exactly when `my_sog_url` is. */
    cancel_url: { id: 16, type: "string" },
  },
  /** Ids of removed properties, never to be given to another. */
  retiredPropertyIds: [
    7, // gamer_gender
  ],
} as const satisfies {
  title: string;
  profileRelationship: string;
  recordIdField: string;
  profileIdField: string;
  properties: Readonly<Record<string, { id: number; type: KlaviyoObjectPropertyType }>>;
  retiredPropertyIds: readonly number[];
};

type SeatObjectProperty = keyof typeof SEAT_OBJECT.properties;

/**
 * The parent's family page for the seat's enrollment, absolute on the bare
 * path, where the site picks the reader's stored language as it does for a
 * mailed link. Only a placed enrollment has a page, so a seat not yet placed
 * gets none; a trial is placed in its product's one group at booking, so it
 * has one from then. `placed` is true only of a seat holding its place, so an
 * ended seat gets none either: its page then shows only the history up to its
 * end, nothing a flow sends a parent to. A trial's day ends by the clock with
 * nobody writing, so its record keeps the page until the parent's next profile
 * sync; a flow filters on `ended_at`, so nothing is sent on it wrongly.
 */
function mySogUrl(record: KlaviyoSeatRecord): string | null {
  if (!record.placed) return null;
  const path = ROUTES.customer.enrollmentPath(record.product.product_type, record.enrollment_id);
  return new URL(path, siteUrl()).toString();
}

/**
 * The cancel page for the seat's enrollment, absolute on the bare path like
 * `mySogUrl`, and null exactly when that is: until the seat is placed, and
 * once it has ended. A monthly seat already set to stop still carries it; the
 * page answers such a click with the date the seat ends.
 */
function cancelUrl(record: KlaviyoSeatRecord): string | null {
  if (!record.placed) return null;
  return new URL(ROUTES.cancelEnrollmentPath(record.enrollment_id), siteUrl()).toString();
}

/**
 * **The SV Seat record a seat makes**, the whole document the data source
 * ingests: its id, the parent's bound Klaviyo id, and every property, an
 * absent one `null`, which clears it. Product names are in the parent's locale.
 */
export function klaviyoSeatRecordDocument(
  record: KlaviyoSeatRecord,
  snapshot: KlaviyoParentSnapshot,
  profileId: KlaviyoProfileId,
): KlaviyoProperties {
  const { product, gamer, first_session } = record;
  const properties: Record<SeatObjectProperty, KlaviyoPropertyValue> = {
    start_date: first_session?.session_date ?? null,
    starts_at: first_session?.starts_at ?? null,
    local_start: first_session?.local_start ?? null,
    ended_at: record.ended_at,
    gamer_first_name: gamer?.first_name ?? null,
    gamer_birth_year: gamer?.birth_year ?? null,
    product_id: product.id,
    product_name: productName(product, nameLocale(snapshot)),
    product_type: product.product_type,
    topic: product.topic,
    billing_mode: product.billing_mode,
    delivery_mode: product.delivery_mode,
    location: product.location_name,
    my_sog_url: mySogUrl(record),
    cancel_url: cancelUrl(record),
  };
  return {
    [SEAT_OBJECT.recordIdField]: record.id,
    [SEAT_OBJECT.profileIdField]: profileId,
    ...properties,
  };
}

// ---------------------------------------------------------------- newsletter

/**
 * The properties a newsletter sign-up writes: the landing page's id, and the
 * visit's UTM tag as the consent gate built it. A sign-up whose visitor gave no
 * marketing cookie consent has no tag and writes none of the five, so a tag an
 * earlier sign-up recorded stands (owner ruling). One that consented but
 * arrived untagged writes five `""`s, replacing an earlier tag: this visit's
 * own answer is that it came untagged.
 */
export function newsletterProperties(pageId: string, tag: UtmTag | null): KlaviyoProperties {
  return {
    [NEWSLETTER_PROPERTIES.page]: pageId,
    ...(tag === null ? {} : utmPropertyValues(NEWSLETTER_PROPERTIES.utm, tag)),
  };
}

/**
 * The event a guide claim records, named by the caller's unique id and the
 * moment it happened. A retry of one claim repeats the id, so Klaviyo keeps
 * one event for it; a new claim brings a new id.
 */
export function guideClaimEvent(claim: {
  guideId: string;
  pageId: string;
  locale: SupportedLocale;
  uniqueId: string;
  time: string;
}): KlaviyoEvent {
  return {
    metric: GUIDE_CLAIM_EVENT.metric,
    uniqueId: claim.uniqueId,
    time: claim.time,
    properties: {
      [GUIDE_CLAIM_EVENT.properties.guideId]: claim.guideId,
      [GUIDE_CLAIM_EVENT.properties.pageId]: claim.pageId,
      [GUIDE_CLAIM_EVENT.properties.locale]: claim.locale,
    },
  };
}
