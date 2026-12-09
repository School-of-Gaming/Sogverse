import type { SupportedCurrency } from "@/lib/constants/currency";
import { DEFAULT_PRODUCT_TIMEZONE } from "@/lib/constants/location-hierarchies";
import {
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@/lib/constants/locales";
import type { AuthoredBodies } from "@/lib/authored-bodies";
import {
  newLocaleTabs,
  sameLocaleDrafts,
  type LocaleTabState,
} from "@/lib/i18n/locale-tabs";
import { gamersAttendSite } from "@/lib/products/delivery-mode";
import type {
  DeliveryMode,
  ProductTag,
  ProductTopic,
  SpokenLanguageCode,
  VoiceRoomMode,
} from "@/types";
import type { AttachableMarketingConsentType } from "@/lib/constants/marketing-consents";
import type { AttachableGamerPhotoConsentType } from "@/lib/constants/gamer-photo-consents";
import { NEW_PRODUCT_AGE_RANGE } from "./age-gate";
import { effectiveBillingMode } from "./product-type-config";
import type { PaidMode, ProductTypeConfig } from "./product-type-config";
import type { ScheduleSlotDraft } from "./schedule-slots-editor";

// Module-level constants — listed here rather than inline so the lint rule
// against literal strings (i18n) doesn't fire for these structural keys.
// (The free/paid chooser's tuple is the one exception: it lives in
// product-type-config.ts alongside the derivation that reads it.)
export const REGISTRATION_OPENS_MODE_VALUES = [
  "immediately",
  "scheduled",
] as const;
// Seat-limit chooser values. "limited" pairs with a seat-count input;
// "unlimited" means no seat cap (seat_count = null). Maps to the `uncapped`
// boolean: unlimited ⇔ uncapped. Offered for every type but municipality clubs
// — see `offersUncapped`.
export const SEAT_LIMIT_MODE_VALUES = ["limited", "unlimited"] as const;
// End-date chooser values for consumer clubs (the only ongoing type). "ongoing"
// means no end date (end_date = null); "dated" pairs with a date input. Maps to
// the `hasEndDate` boolean: dated ⇔ hasEndDate. A mutually-exclusive radio
// instead of a "leave blank for ongoing" date input — Safari's native date
// field won't accept an empty value, so "blank means ongoing" wasn't reachable.
export const END_DATE_MODE_VALUES = ["ongoing", "dated"] as const;

// Per-session fee selectors. Each fee is one EUR amount the DB stores as
// integer cents, with state DERIVED from the value (null = unknown/none,
// 0 = volunteer, > 0 = fee). The form makes the human pick that state
// explicitly — a select, never an empty box or a typed 0 — so these are the
// allowed select values per fee. The amount input only shows for "fee".
//   primary gedu:  unknown | volunteer | fee   (default unknown; always shown)
//   assistant:     none    | volunteer | fee   (default none; always shown)
//   municipality:  unknown | fee               (default unknown; muni clubs only)
export const PRIMARY_GEDU_FEE_STATUS_VALUES = [
  "unknown",
  "volunteer",
  "fee",
] as const;
export const ASSISTANT_GEDU_FEE_STATUS_VALUES = [
  "none",
  "volunteer",
  "fee",
] as const;
export const MUNICIPALITY_FEE_STATUS_VALUES = ["unknown", "fee"] as const;

export type PrimaryGeduFeeStatus =
  (typeof PRIMARY_GEDU_FEE_STATUS_VALUES)[number];
export type AssistantGeduFeeStatus =
  (typeof ASSISTANT_GEDU_FEE_STATUS_VALUES)[number];
export type MunicipalityFeeStatus =
  (typeof MUNICIPALITY_FEE_STATUS_VALUES)[number];

// A fee's form state: the chosen status plus the decimal-string amount, which
// is only meaningful (and only collected) when status is "fee".
export type FeeDraft<S> = { status: S; amount: string };

// The time picker's grid, shared by the schedule-slots editor and the
// registration-opens field. It is a pair of selects rather than a native
// <input type="time"> for two reasons that both still hold: Chrome's native
// picker ignores `step` in its dropdown, so it cannot express a grid at all,
// and admins told us free entry of any minute gave them more choice than was
// useful. What did not hold was the quarter-hour step — real club times are not
// all quarter-hour aligned (a school slot starting at 14:20), and a time the
// picker cannot offer is worse than a longer list: a select whose value matches
// no option shows the admin the first one while state holds something else, so
// an off-grid product read as :00 and "correcting" it wrote a different time.
export const MINUTE_STEP = 5;

export const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) =>
  String(i).padStart(2, "0"),
);
export const MINUTE_OPTIONS = Array.from(
  { length: 60 / MINUTE_STEP },
  (_, i) => String(i * MINUTE_STEP).padStart(2, "0"),
);

export type RegistrationOpensMode =
  (typeof REGISTRATION_OPENS_MODE_VALUES)[number];
export type SeatLimitMode = (typeof SEAT_LIMIT_MODE_VALUES)[number];

// Per-locale draft. `shortDescription` is the required teaser (the old single
// `description`); `longDescription` is the optional marketing blurb, authored
// as markdown in the rich-text editor. A blank `longDescription` means "no long
// description" and submits as SQL NULL — the column's CHECK refuses an empty
// string, so the payload builder folds one rather than sending it.
//
// `voiceJoinInstructions` is plain text, written only for a product with no
// voice room; a blank one submits as SQL NULL, and under any other mode it is
// not sent at all (`draftsForMode`).
export type TranslationDraft = {
  name: string;
  shortDescription: string;
  longDescription: string;
  voiceJoinInstructions: string;
};

export const EMPTY_TRANSLATION: TranslationDraft = {
  name: "",
  shortDescription: "",
  longDescription: "",
  voiceJoinInstructions: "",
};

/**
 * Whether the voice-room choice is offered at all. Only an online product may
 * be joined through a meeting elsewhere or by written instructions; an
 * in-person product has no room and a hybrid one always has the Sogverse room,
 * so both are saved as `sogverse` whatever the hidden choice holds.
 */
export function offersVoiceRoomChoice(deliveryMode: DeliveryMode): boolean {
  return deliveryMode === "online";
}

/** Whether the join instructions are asked for at all: an online product with no voice room. */
export function asksJoinInstructions(state: {
  deliveryMode: DeliveryMode;
  voiceRoomMode: VoiceRoomMode;
}): boolean {
  return offersVoiceRoomChoice(state.deliveryMode) && state.voiceRoomMode === "none";
}

/**
 * The translation drafts as the save sees them: under any mode but "no voice
 * room" the instructions field is hidden and not sent, so it is blanked here —
 * which also keeps a tab holding nothing but stale instructions from counting
 * as a written, incomplete language.
 */
export function draftsForMode(
  state: Pick<FormState, "translations" | "deliveryMode" | "voiceRoomMode">,
): FormState["translations"]["drafts"] {
  const { drafts } = state.translations;
  if (asksJoinInstructions(state)) return drafts;
  const blanked: FormState["translations"]["drafts"] = {};
  for (const locale of SUPPORTED_LOCALES) {
    const draft = drafts[locale];
    if (draft) blanked[locale] = { ...draft, voiceJoinInstructions: "" };
  }
  return blanked;
}

/** A complete language: a name and a short description. The long one is optional. */
export function isCompleteTranslation(draft: TranslationDraft): boolean {
  return draft.name.trim() !== "" && draft.shortDescription.trim() !== "";
}

export interface FormState {
  // Per-locale name + descriptions, behind the shared language tabs
  // (`@/lib/i18n/locale-tabs`). Admin starts with one tab (their UI locale) and
  // can add more. Submission writes one product_translations row per tab with
  // anything written in it; a tab left blank is not saved. At least one
  // complete locale is required (any).
  translations: LocaleTabState<TranslationDraft>;

  // Identity (non-translated). `topic` is the fixed product_topic enum; ""
  // is the unselected state the create form starts in.
  topic: ProductTopic | "";
  // Lesson material for whoever teaches this product. Staff-facing: it is
  // rendered in the gedu group workspace and on no family surface at all.
  materialUrl: string;
  // The catalogue entry this product's picture comes from, or null for no
  // picture. An **id and nothing else**: the entry's label and the picture
  // itself are derived, never held here — at load from the admin detail read's
  // `catalogue_images` embed, and after that from whatever the catalogue surface
  // last saw. Holding a copy is what would let a rename or a replace made
  // elsewhere leave a stale label sitting in a half-filled form.
  imageId: string | null;

  // Audience
  //
  // Who may occupy a seat, edited as the Audience section's checkbox pair. Both
  // flags are loaded and sent back on every save because the update RPC assigns
  // every editable column on every call: a product's audience has to survive an
  // edit that was about something else, and the only way it can is by riding in
  // state. Hardcoding the defaults in the payload builder instead would reset
  // every product an admin so much as renamed.
  forGamers: boolean;
  forParents: boolean;
  // The gamer audience's core age range, as the age line writes it
  // (`age-gate.ts`). Null on a product loaded without a gamer audience, until
  // switching that audience on seeds a range. The database takes NULL exactly
  // when `forGamers` is false, so the payload builder derives the pair from the
  // flag rather than copying it. Unticking For gamers hides the line without
  // emptying the range, so a mis-click costs nothing for as long as the form
  // stays open.
  minAge: number | null;
  maxAge: number | null;
  // The soft limits of the age gate (`age-gate.ts`), each strictly outside the
  // range above, or `null` for a hard end. Saved with the range, and dropped
  // the same way when the product has no gamer audience.
  softMinAge: number | null;
  softMaxAge: number | null;
  // Who the product was *designed* for, as the one optional badge families see
  // on the shop card and detail page. A different question from the audience
  // flags above — an audience says who may hold the seat, a tag says who the
  // sessions were built for — which is why it sits beside them rather than in
  // its own section. `null` is untagged: the default on create, the ordinary
  // stored state, and the value that renders nothing anywhere.
  //
  // Freely editable for the product's whole life: the picker deliberately takes
  // no part in the form-lock machinery, because retagging a running club has no
  // consequence for anyone already enrolled.
  tag: ProductTag | null;
  // The one country whose families may enrol, as an ISO 3166-1 alpha-2 code, or
  // `null` for no lock — the default and the ordinary state. Sits beside the
  // audience because it narrows the same question (who may take a seat) and not
  // the "Where" fields, which say where the product runs: a fully remote club is
  // as lockable as an in-person one.
  //
  // Offered only for types whose config sets `regionLockable`, which excludes
  // municipality clubs — their country is settled by the separate `countryBound`
  // mechanism. Freely editable for a product's whole life, live ones included,
  // because the lock gates future enrolments and never revisits a held seat, and
  // enforced by the shop UI alone (a family's location is self-attested).
  regionLockCountry: string | null;
  // The spoken_language enum, with the same `""` unselected sentinel `topic`
  // above uses — a new product starts with no language chosen, and validate()
  // is what turns that into an error rather than a silent default.
  spokenLanguageCode: SpokenLanguageCode | "";

  // Where
  deliveryMode: DeliveryMode;
  locationId: string | null;
  // How an online product's sessions are joined: the Sogverse voice room, a
  // link to a meeting held elsewhere, or no room and join instructions, which
  // are written per locale on the translation drafts. Offered only while the
  // product is online (`offersVoiceRoomChoice`); an in-person or hybrid product
  // is saved as `sogverse` whatever this holds, and the link and the
  // instructions are sent only with the mode they belong to. Both stay as typed
  // while hidden, so flipping to another delivery mode or another room mode and
  // back loses nothing for as long as the form stays open.
  voiceRoomMode: VoiceRoomMode;
  externalVoiceUrl: string;

  // When
  //
  // The IANA zone every wall clock on this form is entered in — the schedule
  // slots and the scheduled registration drop alike. It is a real field rather
  // than a constant because a product's sessions happen where the product does,
  // and the platform now runs in four countries; it stays editable on the edit
  // form because the schedule is stored as wall clock, so changing it re-resolves
  // every session the schedule still projects to that same clock face in the new
  // zone, which is exactly the correction an admin who picked the wrong zone
  // needs. What it does not move is a session already recorded: a session row is
  // written lazily, only once a report, a note or an attendance mark needs
  // somewhere to live, and it snapshots its start and end at that moment and
  // never re-derives them. So history keeps the times it was held at while the
  // rest of the term follows the new zone — which is what the edit form's hint
  // tells the admin, and why that hint is not simply "every session moves".
  timezone: string;
  startDate: string;
  // Whether a consumer club has a fixed end date. `false` ⇒ ongoing (end_date
  // null), `endDate` is ignored. Only the consumer-club form surfaces this
  // choice; other types always require an end date, so the flag is unused for
  // them. See END_DATE_MODE_VALUES.
  hasEndDate: boolean;
  endDate: string;
  scheduleSlots: ScheduleSlotDraft[];

  // Capacity & billing
  paidMode: PaidMode;
  // Per-currency price map. The platform is EUR-only (see
  // src/lib/constants/currency.ts), so this currently holds a single `eur`
  // row — the shape is kept currency-keyed so re-enabling currencies is a
  // matter of widening SUPPORTED_CURRENCIES, not reshaping form state.
  prices: Record<SupportedCurrency, { session: string; month: string }>;
  seatCount: string;
  uncapped: boolean;
  waitlistEnabled: boolean;

  // Per-session operating fees. `municipalityFee` is only surfaced for
  // municipality clubs; for other types it's kept at its default and forced
  // to null at build time (the DB CHECK rejects a muni fee on a non-muni
  // product).
  primaryGeduFee: FeeDraft<PrimaryGeduFeeStatus>;
  assistantGeduFee: FeeDraft<AssistantGeduFeeStatus>;
  municipalityFee: FeeDraft<MunicipalityFeeStatus>;

  // The Fennoa customer a municipality club is invoiced to, as that customer's
  // row id, or null where nobody has agreed who pays yet. Surfaced only for
  // municipality clubs, exactly like `municipalityFee` above; for every other
  // type it stays at its default and is forced to null at build time, because
  // the database refuses a customer on any product that is not a municipality
  // club.
  invoiceCustomerId: string | null;

  // The holiday calendars a club follows, as calendar row ids, in the order
  // they were picked. Surfaced only where the type config's
  // `followsHolidayCalendars` says so; for every other type it stays empty and
  // is sent empty, because the database refuses a calendar on a camp or event.
  holidayCalendarIds: string[];

  // Registration timing — `immediately` accepts signups as soon as the
  // product is published; `scheduled` opens at the picked date+time, read as a
  // wall clock in the product's own `timezone` above. The date/hour/minute
  // fields are kept around even when mode is `immediately` so toggling back
  // doesn't lose what was typed.
  registrationOpensMode: RegistrationOpensMode;
  registrationOpensDate: string;
  registrationOpensHour: string;
  registrationOpensMinute: string;

  // Required consents
  //
  // The consent documents a parent must agree to before enrolling, as the slugs
  // of `consent_documents` rows. A Set because the control is a list of
  // independent checkboxes and the payload builder flattens it with
  // `Array.from`.
  //
  // Offered on every product type, deliberately: the mechanism is generic — a
  // product requires whichever published documents it requires — and a per-type
  // flag would be inventing a rule the database does not have. Empty is the
  // ordinary state and the default.
  requiredConsentSlugs: Set<string>;

  // Optional marketing asks
  //
  // The marketing consents this product's signup panel ASKS a parent about,
  // as `marketing_consent_type` values. A Set for the same reason the slugs
  // above are one, and — despite looking like the same field — a completely
  // different kind of answer: a row here never blocks an enrolment, and the
  // consent it names is account-level and revocable from settings, whereas a
  // required document is a per-seat, non-revocable condition. Empty on almost
  // every product and the default.
  // Narrowed to the types a form can actually offer rather than to the whole
  // enum, so a state can only hold what a screen can show.
  marketingConsentTypes: Set<AttachableMarketingConsentType>;

  // Optional gamer photo asks
  //
  // The photo consents this product's signup panel ASKS a parent about, as
  // `gamer_photo_consent_type` values. The marketing set's twin in every
  // structural respect — a Set, never a gate on the seat, replaced wholesale on
  // every save — and its twin in the one that matters least and reads most:
  // what it is about. A marketing answer is about the answering adult's
  // mailbox; this one is about a *child's image*, so the stored answer is keyed
  // per gamer rather than per account, and the panel only asks it when the seat
  // being taken is a child's.
  //
  // Narrowed to the attachable types for the same reason the marketing set is,
  // even though today's enum has nothing else in it: what a product may store
  // is a database question and what a form may offer is a product decision.
  gamerPhotoConsentTypes: Set<AttachableGamerPhotoConsentType>;

  // Does this product's final session owe a creation — a link to the thing a
  // gamer made — from every member its register marks present? An admin
  // decision, never derived from `topic`: not every Roblox-Studio product is
  // sponsored, and the obligation comes from a contract rather than from the
  // subject matter.
  //
  // Staff-facing in every direction: a family sees nothing different on a
  // flagged product, and no family document carries the column. What the flag
  // changes is *signals* — the final session's completeness gains a fourth
  // condition — never the authoring surface, which is the same on every
  // product.
  //
  // Round-tripped from state on every save like the audience pair above,
  // because `update_product` assigns every editable column on every call and
  // the parameter defaults to FALSE: an omitted answer would unflag the
  // product rather than preserve it.
  requiresGamerCreations: boolean;

  // Visibility
  isVisible: boolean;
}

function defaultSlots(config: ProductTypeConfig): ScheduleSlotDraft[] {
  if (config.scheduleShape === "multi_day_bounded") {
    return [
      { weekday: 0, start_time: "10:00", duration_minutes: 180 },
      { weekday: 2, start_time: "10:00", duration_minutes: 180 },
      { weekday: 4, start_time: "10:00", duration_minutes: 180 },
    ];
  }
  if (config.scheduleShape === "single_date") {
    return [{ weekday: 0, start_time: "18:00", duration_minutes: 90 }];
  }
  return [{ weekday: 1, start_time: "16:00", duration_minutes: 90 }];
}

export function initialState(
  config: ProductTypeConfig,
  uiLocale: SupportedLocale,
): FormState {
  // The type's own default billing mode, folded into the form's free/paid
  // chooser. Events start free; clubs and camps start paid; municipality clubs
  // have no choice to make and the pick is ignored for them.
  const initialPaidMode = defaultPaidMode(config);
  const startsCapped = capacityDefaultsToCapped(config, initialPaidMode);
  return {
    translations: newLocaleTabs(uiLocale, EMPTY_TRANSLATION),
    topic: "",
    materialUrl: "",
    imageId: null,
    // A new product is for children until somebody says otherwise — the shape
    // every product has today, and the only one the form can currently express.
    forGamers: true,
    forParents: false,
    minAge: NEW_PRODUCT_AGE_RANGE.min,
    maxAge: NEW_PRODUCT_AGE_RANGE.max,
    softMinAge: null,
    softMaxAge: null,
    // Untagged until somebody decides otherwise. There is no sensible default
    // design tag — a wrong one advertises a promise to families we did not make.
    tag: null,
    // Unlocked until somebody decides otherwise. A default lock would quietly
    // hide a new product from every family outside one country.
    regionLockCountry: null,
    spokenLanguageCode: "",
    deliveryMode: "online",
    locationId: null,
    // A Sogverse room until somebody says otherwise: the other two are a
    // stopgap for audiences larger than a room holds.
    voiceRoomMode: "sogverse",
    externalVoiceUrl: "",
    // Finland unless the admin says otherwise — most of what we run is Finnish,
    // and every product that predates the picker carries this zone.
    timezone: DEFAULT_PRODUCT_TIMEZONE,
    // Blank on every type, consumer clubs included: a club may now start on a
    // future date (billing defers to it), so there is no safe date to pin and
    // `startDateRequired` makes the admin choose one.
    startDate: "",
    hasEndDate: false,
    endDate: "",
    scheduleSlots: defaultSlots(config),
    paidMode: initialPaidMode,
    prices: {
      eur: { session: "", month: "" },
    },
    // Always blank — there's no sensible default capacity. An admin who opts
    // into a seat cap must type the real number; nothing to skip past.
    seatCount: "",
    // Fees start in their "not yet known" state so the admin product list
    // alerts until they're filled (primary gedu + muni). Assistant defaults to
    // "none" — an assistant educator is the exception, not the norm.
    primaryGeduFee: { status: "unknown", amount: "" },
    assistantGeduFee: { status: "none", amount: "" },
    municipalityFee: { status: "unknown", amount: "" },
    // No buyer until somebody says who it is. A club is created before the
    // agreement behind it is signed, so the resting state is unlinked — and the
    // invoicing page is what flags it, at the point a file would be produced.
    invoiceCustomerId: null,
    // No breaks until somebody picks a calendar. A default calendar would pause
    // a club on dates nobody chose for it.
    holidayCalendarIds: [],
    // Capacity defaults — see `capacityDefaultsToCapped` for who caps and why.
    uncapped: !startsCapped,
    // The waitlist only exists behind a cap, so it follows the same answer —
    // on a type that offers one at all.
    waitlistEnabled: startsCapped && config.offersWaitlist,
    registrationOpensMode: "immediately",
    registrationOpensDate: "",
    registrationOpensHour: "10",
    registrationOpensMinute: "00",
    // Nothing required until somebody says otherwise. A default requirement
    // would put a legal condition in front of families nobody decided to ask.
    requiredConsentSlugs: new Set(),
    // Nothing asked until somebody says otherwise. A default ask would put a
    // partner's marketing question in front of families nobody decided to ask.
    marketingConsentTypes: new Set(),
    // Nothing asked until somebody says otherwise, for the same reason: a
    // default ask would put a question about photographing a child in front of
    // families nobody decided to ask.
    gamerPhotoConsentTypes: new Set(),
    // Nothing owed until somebody says otherwise. The obligation comes from a
    // sponsor's contract, so it is stated per product rather than defaulted —
    // and false being the resting state is what makes flagging the opt-in.
    requiresGamerCreations: false,
    isVisible: false,
  };
}

// ===== Derivations =====
//
// Multi-line and/or used by both the parent (validate/submit) and individual
// section components. Single-line booleans like `usesDate` are derived inline
// where they're consumed.

export function effectivePricingShape(
  config: ProductTypeConfig,
): "monthly" | "upfront_total" {
  return config.pricingShape === "monthly" ? "monthly" : "upfront_total";
}

// ===== Capacity =====
//
// Three rules, all keyed to the money rather than the product type, because
// what a cap *means* is keyed to the money: on a no-charge signup the RPC
// validates the cap and writes the seat in one locked transaction, so the cap
// is hard; on a paid one the seat arrives with the payment, so the cap is soft
// and deliberately opt-in.

/** The free/paid pick a brand-new product of this type starts on. */
export function defaultPaidMode(config: ProductTypeConfig): PaidMode {
  return config.defaultBillingMode === "free" ? "free" : "paid";
}

/**
 * Whether "no seat limit" is on offer at all. Municipality clubs are contracted
 * for a specific number of places, so they are the one type where it is not:
 * their form drops the chooser and asks for the number outright.
 *
 * `initialState` and `existingFormState` both pin `uncapped` to false for them,
 * so the rest of the form (which reads the flag, not the type) needs no second
 * special case — and a stored uncapped muni row heals on its next save, with
 * validation demanding the number before the payload is built.
 */
export function offersUncapped(config: ProductTypeConfig): boolean {
  return config.productType !== "municipality_club";
}

/**
 * Whether a fresh product starts capped. Municipality clubs must be (above),
 * and **no-charge products default to it** so "forgot to cap" cannot happen:
 * the admin either types a number or actively picks "no seat limit". Paid
 * products default uncapped — a soft cap is a deliberate choice, not something
 * to opt out of.
 */
export function capacityDefaultsToCapped(
  config: ProductTypeConfig,
  paidMode: PaidMode,
): boolean {
  if (!offersUncapped(config)) return true;
  return effectiveBillingMode(config, paidMode) === "free";
}

/**
 * Apply a free/paid change to the whole form state, capacity included.
 *
 * Flipping **to free** turns the cap on if the form is currently uncapped —
 * same "cannot forget" rule the initial state applies, arriving at the same
 * place by a different route — and takes the waitlist to its free default of
 * on. Flipping **to paid** leaves capacity entirely alone: caps and waitlists
 * are legal on both sides, so there is nothing to clear.
 *
 * Neither direction touches a seat count the admin already typed. That matters
 * most on the edit form, where flipping a capped paid product to free must keep
 * its stored cap rather than blanking it and demanding the number again.
 */
export function withPaidMode(state: FormState, paidMode: PaidMode): FormState {
  if (paidMode !== "free" || !state.uncapped) return { ...state, paidMode };
  return { ...state, paidMode, uncapped: false, waitlistEnabled: true };
}

export function locationPickerMode(
  config: ProductTypeConfig,
  deliveryMode: DeliveryMode,
): "site" | "municipality" | null {
  // A product gamers attend — in person or hybrid — always picks a site.
  // Online products only need a location picker for municipality clubs
  // (they anchor to the funding municipality).
  if (gamersAttendSite(deliveryMode)) return "site";
  return config.requiresMunicipalityWhenOnline ? "municipality" : null;
}

/**
 * Whether the form holds exactly what `baseline` — the state it opened with —
 * holds: what decides whether leaving it loses anything.
 *
 * The languages are compared as the shared per-locale comparison judges them —
 * trimmed, blank tabs ignored, the tab being shown left out, and a long
 * description also unchanged when it is the rich editor's own respelling of the
 * one it opened with (`bodies`). Every other field is compared by value, all of
 * them, so a field added to the form is covered without a line here.
 *
 * Form state rather than the payload a save would send: the payload cannot be
 * built from a form that would not pass `validate()`, and an opening time of
 * "immediately" resolves to the moment of the save.
 */
export function sameFormState(
  form: FormState,
  baseline: FormState,
  bodies: AuthoredBodies,
): boolean {
  const { translations, ...rest } = form;
  const { translations: openedTranslations, ...openedRest } = baseline;
  return (
    sameLocaleDrafts(translations.drafts, openedTranslations.drafts, {
      fields: ["longDescription"],
      bodies,
    }) && sameValue(rest, openedRest)
  );
}

/** Structural equality over what form state is made of: primitives, arrays, sets and plain records. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Set && b instanceof Set) {
    return a.size === b.size && [...a].every((item) => b.has(item));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => sameValue(a[key], b[key]));
  }
  return false;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}
