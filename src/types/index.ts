// Re-export the raw generated types (Database, Json, etc.)
// database.types.ts is auto-generated — do not hand-edit.
// After running `supabase gen types`, check whether new tables/enums
// need convenience aliases added below.
export type { Database, Json } from "./database.types";
export { Constants } from "./database.types";

import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database, Json } from "./database.types";
// The one definition of a creation entry, imported rather than restated
// because the hand-written document interfaces below have to carry the same
// shape the zod contracts do. Re-exported further down with the rest of the
// member-flair types.
import type { GamerCreation } from "@/services/member-flair/member-flair.contracts";
import type { GamerBirthMonthYear } from "@/lib/gamer-birth";
import type { PlannedSession } from "@/lib/planned-sessions";
import type { ScheduleSlots } from "@/lib/products/format-product-schedule";

// ---------------------------------------------------------------------------
// Convenience type aliases
// Keep these in sync with the schema. When you add a new table or enum,
// add its alias here so the rest of the codebase imports from "@/types".
// ---------------------------------------------------------------------------

// Enums
export type UserRole = Database["public"]["Enums"]["user_role"];
export type GenderType = Database["public"]["Enums"]["gender_type"];
/**
 * How a child reaches their own account, chosen by their parent: `parent` is
 * switch-only (a synthetic address, no password), `username` is a handle plus a
 * password behind a `<username>@gamer.sogverse.internal` auth email, and `email`
 * is the child's real mailbox with a password they set after verifying it.
 */
export type GamerSignIn = Database["public"]["Enums"]["gamer_sign_in"];
export type LocationType = Database["public"]["Enums"]["location_type"];

/**
 * The two roles whose dashboards list a family's enrollments. Derived from
 * `UserRole` so it stays in sync if the enum ever moves; the family reads and
 * the wrapper components use it to pick the audience filter (the seats the
 * caller pays for vs. `participant_id = auth.uid()`) and the empty-state copy.
 */
export type SessionAudience = Extract<UserRole, "customer" | "gamer">;

// profiles
export type Profile = Database["public"]["Tables"]["profiles"]["Row"];
export type ProfileInsert = Database["public"]["Tables"]["profiles"]["Insert"];
export type ProfileUpdate = Database["public"]["Tables"]["profiles"]["Update"];

/** Type guard: narrows a possibly-nullish `Profile` to a non-null gamer profile. */
export function isGamerProfile(p: Profile | null | undefined): p is Profile & { role: "gamer" } {
  return p?.role === "gamer";
}

// customer_profiles
export type CustomerProfile = Database["public"]["Tables"]["customer_profiles"]["Row"];
export type CustomerProfileUpdate = Database["public"]["Tables"]["customer_profiles"]["Update"];

// gamer_profiles
export type GamerProfile = Database["public"]["Tables"]["gamer_profiles"]["Row"];
export type GamerProfileUpdate = Database["public"]["Tables"]["gamer_profiles"]["Update"];

// gedu_profiles
export type GeduProfile = Database["public"]["Tables"]["gedu_profiles"]["Row"];
export type GeduProfileUpdate = Database["public"]["Tables"]["gedu_profiles"]["Update"];

// gedu_qualification enum
export type GeduQualification = Database["public"]["Enums"]["gedu_qualification"];

// notification_preferences — which notifications each person receives, per
// kind and channel. Row alias only: the table carries no write grant for any
// Data API role, and an answer is written by `set_notification_preference`.
export type NotificationKind = Database["public"]["Enums"]["notification_kind"];
export type NotificationChannel =
  Database["public"]["Enums"]["notification_channel"];
export type NotificationPreference =
  Database["public"]["Tables"]["notification_preferences"]["Row"];

// gedu_contract_versions / gedu_contract_acceptances
//
// No Insert/Update aliases for either: neither table carries a write grant for
// any Data API role. Versions arrive by migration, and an acceptance is written
// only by the RPC that stamps it, so an Insert type here would name a statement
// nothing in the app is allowed to make.
export type GeduContractVersion =
  Database["public"]["Tables"]["gedu_contract_versions"]["Row"];
export type GeduContractAcceptance =
  Database["public"]["Tables"]["gedu_contract_acceptances"]["Row"];

// consent_documents / consent_document_versions / product_required_consents /
// consent_acceptances — the enrolment-consent feature.
//
// Row aliases only, for the same reason the gedu contract has none: not one of
// these four tables carries a write grant for any Data API role. Documents and
// versions arrive by migration, a product's requirement set is written by
// `set_product_required_consents`, and an acceptance is written by
// `record_required_consents` from inside the two enrolment RPCs — so an Insert
// type here would name a statement nothing in the app is allowed to make.
//
// A ConsentAcceptance is a NON-REVOCABLE enrolment condition and carries no
// revoked state by design; the revocable marketing/media consents are a
// separate future system and must not be folded into these types.
export type ConsentDocument =
  Database["public"]["Tables"]["consent_documents"]["Row"];
export type ConsentDocumentVersion =
  Database["public"]["Tables"]["consent_document_versions"]["Row"];
export type ProductRequiredConsent =
  Database["public"]["Tables"]["product_required_consents"]["Row"];
export type ConsentAcceptance =
  Database["public"]["Tables"]["consent_acceptances"]["Row"];

// account_consent_acceptances — the ACCOUNT-level counterpart of the
// four aliases above, and the same system rather than a new one: the documents
// and their versions are that same registry, and a row is the same kind of
// non-revocable statement about the past. What differs is the subject. A
// ConsentAcceptance conditions one seat and carries a participant and a
// product; an AccountConsentAcceptance conditions nothing and belongs to the
// account — what the holder agreed to when they opened it. Nothing should
// widen either into the other.
//
// Row alias only, for the same reason as the block above: the table carries no
// write grant for any Data API role. Rows are written by
// `record_account_consents` from the register route's service-role client, so
// an Insert type here would name a statement nothing in the app is allowed to
// make.
export type AccountConsentAcceptance =
  Database["public"]["Tables"]["account_consent_acceptances"]["Row"];

// gamer_consent_acceptances — the third subject in the same system,
// and the one the guardian declaration belongs to: what an adult stated about
// ONE CHILD at the moment that child's account was created. It is neither of
// the two above. A ConsentAcceptance conditions a seat; an
// AccountConsentAcceptance belongs to the account; this one is about a person
// who is not the person who made it, which is why it carries both ids.
//
// Row alias only, for the same reason: the table carries no write grant for any
// Data API role. Rows are written by `create_gamer`, in the same transaction as
// the gamer, so an Insert type here would name a statement nothing in the app
// is allowed to make on its own.
export type GamerConsentAcceptance =
  Database["public"]["Tables"]["gamer_consent_acceptances"]["Row"];

// marketing_consents / marketing_consent_events / product_marketing_consents
// — the REVOCABLE marketing-consent feature, and deliberately not the
// same system as the four aliases above. A ConsentAcceptance is a
// non-revocable enrolment condition keyed per seat; a MarketingConsent is
// account-level, carries a current state, and can be switched off from
// settings at any time. Nothing should ever widen one set of types into the
// other.
//
// Row aliases only, on the same reasoning as the enrolment-consent block: none
// of these three tables carries a write grant for any Data API role. A parent's
// own answer is written by `set_marketing_consent` (or, at registration, by the
// register route's service-role client), and a product's ask set by
// `admin_set_product_marketing_consents` — so an Insert type here would name a
// statement nothing in the app is allowed to make.
export type MarketingConsentType =
  Database["public"]["Enums"]["marketing_consent_type"];
export type MarketingConsent =
  Database["public"]["Tables"]["marketing_consents"]["Row"];
export type MarketingConsentEvent =
  Database["public"]["Tables"]["marketing_consent_events"]["Row"];
export type ProductMarketingConsent =
  Database["public"]["Tables"]["product_marketing_consents"]["Row"];

// consent_answer_counts — the cookie banner's anonymous tally, not an account's
// consent. The enum alone: the table is the service role's and is read through
// its two functions.
export type ConsentAnswer = Database["public"]["Enums"]["consent_answer"];

// gamer_photo_consents / gamer_photo_consent_events /
// product_gamer_photo_consents — the twin of the three aliases above
// with the SUBJECT changed from an adult's mailbox to a child's image. A
// MarketingConsent is held by the adult it is about; a GamerPhotoConsent is
// held on the GAMER and answered by their parent, which is why the state row
// is keyed on the child and the event row additionally carries `answered_by`.
// The two systems must not be widened into each other any more than either may
// be folded into the enrolment-condition types further up.
//
// Row aliases only, on the same reasoning as both blocks above: none of these
// three tables carries a write grant for any Data API role. A parent's answer
// is written by `set_gamer_photo_consent` and a product's ask set by
// `admin_set_product_gamer_photo_consents`, so an Insert type here would name
// a statement nothing in the app is allowed to make.
export type GamerPhotoConsentType =
  Database["public"]["Enums"]["gamer_photo_consent_type"];
export type GamerPhotoConsent =
  Database["public"]["Tables"]["gamer_photo_consents"]["Row"];
export type GamerPhotoConsentEvent =
  Database["public"]["Tables"]["gamer_photo_consent_events"]["Row"];
export type ProductGamerPhotoConsent =
  Database["public"]["Tables"]["product_gamer_photo_consents"]["Row"];

// minecraft_accounts
export type MinecraftAccount = Database["public"]["Tables"]["minecraft_accounts"]["Row"];
export type MinecraftAccountUpdate = Database["public"]["Tables"]["minecraft_accounts"]["Update"];

// roblox_accounts
export type RobloxAccount = Database["public"]["Tables"]["roblox_accounts"]["Row"];
export type RobloxAccountUpdate = Database["public"]["Tables"]["roblox_accounts"]["Update"];

// parent_gamer
export type ParentGamer = Database["public"]["Tables"]["parent_gamer"]["Row"];
export type ParentGamerInsert = Database["public"]["Tables"]["parent_gamer"]["Insert"];

// help_requests
export type HelpRequest = Database["public"]["Tables"]["help_requests"]["Row"];

// verification_email_requests — the rate-limit ledger behind the
// verification-email send, and the sibling of the table above in every respect
// but one: a help-request row is the request, while these rows exist only to be
// counted by `request_my_verification_email` (which prunes its own expired ones
// on the way past). No application surface reads them; the alias is here
// because the DB test asserts against the row shape.
export type VerificationEmailRequest = Database["public"]["Tables"]["verification_email_requests"]["Row"];

// locations
/**
 * A `locations` row as the application sees it: every column that any surface
 * renders, and nothing else.
 *
 * Four columns are excluded, for two different reasons.
 *
 * `search_blob` is a generated column — the folded search terms the database
 * maintains for the row and the trigram index consumes — and nothing outside
 * Postgres reads it. It is also the largest value on a row, and a browse page
 * is 200 rows, so it is worth not sending.
 *
 * `geonames_id`, `retired_at` and `depth` are the columns the GeoNames data
 * supply runs on, and they are the database's business rather than the
 * application's: the upstream key is used by ingestion and sync migrations,
 * `depth` is maintained by a trigger and consumed by the search function's
 * ranking, and `retired_at` decides which rows a read *offers* — which is a
 * filter, not a value anyone renders. Nothing on any surface displays one, so
 * nothing selects one.
 *
 * Excluding them from the alias is what makes that stick: every read names its
 * columns instead of selecting `*`, and a read that regressed to `*` would be
 * assigning a wider row to this narrower type, which compiles — so the alias is
 * the statement of intent, and the explicit select lists in the service are the
 * enforcement.
 */
export type Location = Omit<
  Database["public"]["Tables"]["locations"]["Row"],
  "search_blob" | "geonames_id" | "retired_at" | "depth"
>;
export type LocationInsert = Database["public"]["Tables"]["locations"]["Insert"];

/**
 * A `postal_codes` row: the fact that one code reaches one municipality.
 *
 * The whole row is the key, so there is nothing to exclude the way `Location`
 * excludes the columns no surface renders. Nothing references this table, which
 * is why a refresh may rebuild it wholesale — see `src/services/locations/`.
 */
export type PostalCode = Database["public"]["Tables"]["postal_codes"]["Row"];

// gedu_locations (a gedu's coverage areas for substitute matching — rows
// can sit at any level of the location hierarchy)
export type GeduLocation = Database["public"]["Tables"]["gedu_locations"]["Row"];
export type GeduLocationInsert = Database["public"]["Tables"]["gedu_locations"]["Insert"];

// ---------------------------------------------------------------------------
// products (see docs/architecture/products.md)
// ---------------------------------------------------------------------------

// Enums
export type ProductType = Database["public"]["Enums"]["product_type"];
export type BillingMode = Database["public"]["Enums"]["billing_mode"];
// Fixed set of product topics — one flat axis, no game/subject split. Display
// labels and per-topic info live in src/lib/products/topics.ts (PRODUCT_TOPICS).
export type ProductTopic = Database["public"]["Enums"]["product_topic"];
// Who a product was *designed* for — a different question from the audience
// flags, which say who may hold a seat. At most one per product: the column is
// nullable and untagged is the ordinary state. This alias is the canonical type;
// the tag module under src/components/public/products/ re-exports it and owns the
// label-key resolution.
export type ProductTag = Database["public"]["Enums"]["product_tag"];
// How a product is delivered: online (a voice room, no site), in person (a
// site, no room) or hybrid (gamers at a site, everyone in the Sogverse voice
// room). Ask it through the helpers in src/lib/products/delivery-mode.ts.
export type DeliveryMode = Database["public"]["Enums"]["delivery_mode"];
// How an online product's sessions are joined: the Sogverse voice room, a link
// to a meeting elsewhere, or no room and written instructions. An in-person or
// hybrid product is always `sogverse` (a CHECK on products).
export type VoiceRoomMode = Database["public"]["Enums"]["voice_room_mode"];
// A human language a club is delivered in / a person speaks — the value in
// `products.spoken_language_code` and each entry of `profiles.spoken_languages`.
// Deliberately NOT the UI locale, which is which translation of the app someone
// sees and is constrained by SUPPORTED_LOCALES in code; see the "Locale vs.
// Spoken Language" rule in CLAUDE.md. The ordered value list and the string
// guard live in src/lib/constants/spoken-languages.ts.
export type SpokenLanguageCode = Database["public"]["Enums"]["spoken_language"];

// products
export type Product = Database["public"]["Tables"]["products"]["Row"];
export type ProductInsert = Database["public"]["Tables"]["products"]["Insert"];
export type ProductUpdate = Database["public"]["Tables"]["products"]["Update"];

// invoice_customers — the Fennoa customers municipality clubs are
// invoiced to. A buyer is a CUSTOMER and not a municipality: one city can be
// two customers, and an association can buy clubs sited in a municipality it is
// not, so the link is per club (`products.invoice_customer_id`) and is never
// derived from a location. The table deliberately holds its own postal address
// rather than pointing at `locations`: location data is geography and has to
// work for every country, while this is Finnish contract data.
//
// Row alias only. The table carries no write grant for any Data API role — the
// only writers are `create_invoice_customer` and `update_invoice_customer` — so
// an Insert type here would name a statement nothing in the app is allowed to
// make. The two write SHAPES live in the feature's own zod contracts, which is
// also where the trimming and country-code rules are stated.
export type InvoiceCustomer =
  Database["public"]["Tables"]["invoice_customers"]["Row"];

// Holiday calendars — Row aliases only, for the same reason as InvoiceCustomer:
// none of the four tables carries a write grant, and the writers are
// create_holiday_calendar, update_holiday_calendar and
// set_product_holiday_calendars.
export type HolidayCalendar =
  Database["public"]["Tables"]["holiday_calendars"]["Row"];
export type HolidayBreak =
  Database["public"]["Tables"]["holiday_breaks"]["Row"];
export type HolidayBreakTranslation =
  Database["public"]["Tables"]["holiday_break_translations"]["Row"];
export type ProductHolidayCalendar =
  Database["public"]["Tables"]["product_holiday_calendars"]["Row"];
/**
 * How often an invoice customer is invoiced: every calendar month, quarter or
 * half-year. The period arithmetic lives in `@/lib/finvoice`.
 */
export type InvoiceBillingCadence =
  Database["public"]["Enums"]["invoice_billing_cadence"];

// team_profiles / team_profile_translations — an admin's or a Gedu's team
// profile, one row per person and one per (person, site locale). Row aliases
// only: neither table carries a write grant for any Data API role, and the only
// writers are `save_team_profile` and `set_team_profile_approval` (an admin
// making a Gedu's profile public or hiding it).
export type TeamProfileRow = Database["public"]["Tables"]["team_profiles"]["Row"];
export type TeamProfileTranslationRow =
  Database["public"]["Tables"]["team_profile_translations"]["Row"];

// discord_links — an admin's or a Gedu's linked Discord account, at most one per
// profile. Row alias only: the table carries no write grant for any Data API
// role, and `consume_discord_link_token` is its only writer.
export type DiscordLink = Database["public"]["Tables"]["discord_links"]["Row"];
// discord_link_tokens — the one-time tokens the Discord bot's webhook inserts
// with the service-role client. Insert alias only: the confirm page reads a row
// read-only, with the service role and past its role gate, to name the account,
// and `consume_discord_link_token` spends it.
export type DiscordLinkTokenInsert =
  Database["public"]["Tables"]["discord_link_tokens"]["Insert"];
// slack_links — an admin's linked Slack account, at most one per profile. Row
// alias only: no write grant for any Data API role, and
// `consume_slack_link_token` is its only writer.
export type SlackLink = Database["public"]["Tables"]["slack_links"]["Row"];
// slack_link_tokens — the one-time tokens the Slack webhook inserts with the
// service-role client, spent by `consume_slack_link_token`.
export type SlackLinkTokenInsert =
  Database["public"]["Tables"]["slack_link_tokens"]["Insert"];

// The Library — `library_articles` is an article's admin-only working copy and
// `library_article_publications` its public published copy, whose row existing
// is the article being live; each copy's text is per language, one row per
// (article, site locale) in its `_translations` table. Row aliases only: no
// Library table carries a write grant for any Data API role, and the library
// RPCs — with the image catalogue's `repoint_library_covers` for covers — are
// the only writers.
// The category enum is the Library's category vocabulary, spelled the same in
// the app and its URLs (`src/components/library/categories.ts`).
export type LibraryCategory =
  Database["public"]["Enums"]["library_article_category"];
export type LibraryArticleRow =
  Database["public"]["Tables"]["library_articles"]["Row"];
export type LibraryArticlePublicationRow =
  Database["public"]["Tables"]["library_article_publications"]["Row"];
export type LibraryArticleTranslationRow =
  Database["public"]["Tables"]["library_article_translations"]["Row"];
export type LibraryArticlePublicationTranslationRow =
  Database["public"]["Tables"]["library_article_publication_translations"]["Row"];

// Spotlights — admin-written notes appended to every parent's session report email:
// the picture and the enabled switch in `spotlights`, the title and body per
// site locale in `spotlight_translations`. Row aliases only: neither table
// carries a write grant for any Data API role, and the spotlight RPCs — with
// the image catalogue's `repoint_spotlight_images` and removal trigger — are
// the only writers. `image_path` is derived from `image_id` by a trigger.
export type SpotlightRow = Database["public"]["Tables"]["spotlights"]["Row"];
export type SpotlightTranslationRow =
  Database["public"]["Tables"]["spotlight_translations"]["Row"];

// Testimonials — Marketing's store: who created and last saved each in
// `testimonials`, and whom it is from and the quote per site locale in
// `testimonial_translations`. Row aliases only: no testimonial table carries
// a write grant for any Data API role.
export type TestimonialRow = Database["public"]["Tables"]["testimonials"]["Row"];
export type TestimonialTranslationRow =
  Database["public"]["Tables"]["testimonial_translations"]["Row"];

// Guides — Marketing's store of PDFs: the label and who created and last
// saved each in `guides`, one file per site locale in `guide_files`. Row
// aliases only: no guide table carries a write grant for any Data API role.
export type GuideRow = Database["public"]["Tables"]["guides"]["Row"];
export type GuideFileRow = Database["public"]["Tables"]["guide_files"]["Row"];

// Landing pages — `landing_pages` is a page's admin-only working copy and
// `landing_page_publications` its public published copy, whose row existing is
// the page being live; the section structure is the copy's, and each copy's
// words are per language, one row per (page, site locale) in its
// `_translations` table. Row aliases only: no landing page table carries a
// write grant for any Data API role, and the landing page RPCs — with the
// image catalogue's `repoint_landing_images` and removal trigger for pictures —
// are the only writers.
export type LandingPageRow = Database["public"]["Tables"]["landing_pages"]["Row"];
export type LandingPagePublicationRow =
  Database["public"]["Tables"]["landing_page_publications"]["Row"];
export type LandingPageTranslationRow =
  Database["public"]["Tables"]["landing_page_translations"]["Row"];
export type LandingPagePublicationTranslationRow =
  Database["public"]["Tables"]["landing_page_publication_translations"]["Row"];

// product_staff_details — the staff-only half of a product, split off `products`
// because that table is readable by anon and by every parent, and PostgREST lets
// a caller pick the columns it wants. Sparse: a product with nothing staff-only
// recorded has no row here.
export type ProductStaffDetails =
  Database["public"]["Tables"]["product_staff_details"]["Row"];
export type ProductStaffDetailsInsert =
  Database["public"]["Tables"]["product_staff_details"]["Insert"];

// schedule_slots
export type ScheduleSlot = Database["public"]["Tables"]["schedule_slots"]["Row"];
export type ScheduleSlotInsert = Database["public"]["Tables"]["schedule_slots"]["Insert"];

// Product translation table — one row per (product_id, locale). Products no
// longer carry name/description directly; the reader resolves a locale via
// resolveTranslation() in src/lib/i18n/resolve-translation.ts. (Topic names
// are not DB-backed — see src/lib/products/topics.ts.)
//
// Two description columns: `short_description` (the teaser
// shown on cards, the detail hero, and admin lists) and `long_description`
// (the optional marketing blurb rendered only on the shop detail page).
//
// `long_description` is **authored markdown** in a `text` column: written in the
// same rich editor the staff-authored feed fields use, read through the shared
// markdown renderer. NULL and the empty string both mean "this locale has no
// long description", and the page renders no card at all for either.
export type ProductTranslation = Database["public"]["Tables"]["product_translations"]["Row"];
export type ProductTranslationInsert = Database["public"]["Tables"]["product_translations"]["Insert"];

// product_prices
export type ProductPrice = Database["public"]["Tables"]["product_prices"]["Row"];
export type ProductPriceInsert = Database["public"]["Tables"]["product_prices"]["Insert"];
export type ProductPriceUpdate = Database["public"]["Tables"]["product_prices"]["Update"];

// catalogue_images — the admin-owned catalogue a product's picture and a
// Library article's cover are chosen from. One row per distinct image per
// purpose, identified by the sha256 of its bytes; `path` is the object key in
// the public bucket of the row's purpose and never
// changes for a given row, so a bucket URL's bytes are immutable by
// construction. `label` is the only mutable column.
//
// A product points at an entry through `products.image_id`, and an article copy
// through `cover_image_id`; `image_path` and `cover_path` are the columns every
// reader paints, DERIVED from the link by a trigger, so nothing in app code
// should ever write them.
export type CatalogueImage = Database["public"]["Tables"]["catalogue_images"]["Row"];
export type CatalogueImageInsert = Database["public"]["Tables"]["catalogue_images"]["Insert"];
export type CatalogueImageUpdate = Database["public"]["Tables"]["catalogue_images"]["Update"];
/** What a catalogue picture is for, which decides its bucket and its exact size. */
export type CatalogueImagePurpose = Database["public"]["Enums"]["catalogue_image_purpose"];

// site_details (member-visible) + site_staff_details (admin + Gedu only)
export type SiteDetails = Database["public"]["Tables"]["site_details"]["Row"];
export type SiteDetailsInsert = Database["public"]["Tables"]["site_details"]["Insert"];
export type SiteStaffDetails = Database["public"]["Tables"]["site_staff_details"]["Row"];
export type SiteStaffDetailsInsert = Database["public"]["Tables"]["site_staff_details"]["Insert"];

// Joined location shape shared by browse rows. The detail / card layers
// only need the name + type plus one level of parent for display
// ("Tapiolan koulu, Espoo"). Walk the chain via `parent` if a deeper
// hierarchy is ever needed — the SELECT only fetches one level today.
export type BrowseRowLocation = {
  id: string;
  name: string;
  name_i18n: Json | null;
  type: LocationType;
  parent: {
    id: string;
    name: string;
    name_i18n: Json | null;
    type: LocationType;
  } | null;
};

// `ProductBrowseRow` is inferred from the browse query in products.service.ts
// (single source of truth — the select string and the row type can't drift).
// Re-exported here so consumers keep importing it from `@/types`.
export type { ProductBrowseRow } from "@/services/products/products.service";

// ---------------------------------------------------------------------------
// products — enrollments, seats, placements, waitlist, payments, family subs
// See docs/architecture/products.md §§ 5.5, 5.7, 5.7a, 5.1a, 6.1.
// ---------------------------------------------------------------------------

// Enums
export type SeatStartCause = Database["public"]["Enums"]["seat_start_cause"];
export type SeatEndCause = Database["public"]["Enums"]["seat_end_cause"];
export type PlacementStartCause = Database["public"]["Enums"]["placement_start_cause"];
export type PlacementEndCause = Database["public"]["Enums"]["placement_end_cause"];
export type LeavingReason = Database["public"]["Enums"]["leaving_reason"];
export type PaymentPurpose = Database["public"]["Enums"]["payment_purpose"];
export type EffectiveProductStatusDB = Database["public"]["Enums"]["effective_product_status"];

// One participant on one product, ever; its seats are the periods it held a
// seat in, and a seat's placements the periods it sat in a group.
export type Enrollment = Database["public"]["Tables"]["enrollments"]["Row"];
export type Seat = Database["public"]["Tables"]["seats"]["Row"];
export type SeatPlacement = Database["public"]["Tables"]["seat_placements"]["Row"];
export type WaitlistEntry = Database["public"]["Tables"]["waitlist_entries"]["Row"];

/**
 * Purchase shape selectors the client sends to the checkout route.
 * Server recomputes prices from the product's stored base price + the
 * pricing constants — clients never send amounts.
 */
export type PurchaseShape =
  | "subscription_monthly"
  | "single_payment"
  | "free"
  // Municipality clubs: invoiced off-platform, so registration is instant and
  // never touches Stripe. See create_booking's external_contract branch.
  | "external";

// bookings — a parent's request, written before Checkout. It holds no seat.
export type Booking = Database["public"]["Tables"]["bookings"]["Row"];
export type BookingStatus = Database["public"]["Enums"]["booking_status"];

// payments
export type Payment = Database["public"]["Tables"]["payments"]["Row"];
export type PaymentInsert = Database["public"]["Tables"]["payments"]["Insert"];

// family_subscriptions — one Stripe subscription per subscribed seat.
// "Family" is historical: a row is one gamer in one club, not a family's whole bill.
export type FamilySubscription = Database["public"]["Tables"]["family_subscriptions"]["Row"];
export type FamilySubscriptionInsert = Database["public"]["Tables"]["family_subscriptions"]["Insert"];

// product_subscription_prices (Stripe Price ID cache; admin-only)
export type ProductSubscriptionPrice = Database["public"]["Tables"]["product_subscription_prices"]["Row"];
export type ProductSubscriptionPriceInsert = Database["public"]["Tables"]["product_subscription_prices"]["Insert"];

// ---------------------------------------------------------------------------
// products — groups & gedu assignments
// See docs/architecture/products.md §4.1, §5.4, §6.1a.
// ---------------------------------------------------------------------------

// product_groups
export type ProductGroup = Database["public"]["Tables"]["product_groups"]["Row"];
export type ProductGroupInsert = Database["public"]["Tables"]["product_groups"]["Insert"];
export type ProductGroupUpdate = Database["public"]["Tables"]["product_groups"]["Update"];

// gedu_group_assignments
export type GeduGroupAssignment = Database["public"]["Tables"]["gedu_group_assignments"]["Row"];
export type GeduGroupAssignmentInsert = Database["public"]["Tables"]["gedu_group_assignments"]["Insert"];

// gedu_group_trainees — trainee seats, written only through apply_group_changes
export type GeduGroupTrainee = Database["public"]["Tables"]["gedu_group_trainees"]["Row"];

// Which capacity an educator holds a group in. A group holds any number
// of each, and the only thing the role decides is pay — the product carries a
// per-session fee for each.
export type GeduAssignmentRole = Database["public"]["Enums"]["gedu_assignment_role"];

// ---------------------------------------------------------------------------
// session substitutions — "I can't make this session", and who stood in
// ---------------------------------------------------------------------------

// session_substitution_requests — one row per (group, session date, ABSENT GEDU). The
// seat is the person rather than the role, because two primaries of one group
// may both be out the same day. Neither table grants anything to
// `authenticated`: every read and write goes through the SECURITY DEFINER RPCs
// in src/services/session-substitution/, so these aliases serve the service-role side
// (db tests, admin tooling) rather than browser queries — the same posture as
// GroupSession above.
export type SessionSubstitutionRequest = Database["public"]["Tables"]["session_substitution_requests"]["Row"];
export type SessionSubstitutionRequestInsert = Database["public"]["Tables"]["session_substitution_requests"]["Insert"];
export type SessionSubstitutionRequestUpdate = Database["public"]["Tables"]["session_substitution_requests"]["Update"];

// session_substitution_offers — a gedu's answer to a request, one row per
// (request, gedu), carrying `offer` or `decline`. Only
// `respond_to_session_substitution` writes it, updating the row when the gedu
// changes their answer, so there is no Update alias worth having.
export type SessionSubstitutionOffer = Database["public"]["Tables"]["session_substitution_offers"]["Row"];
export type SessionSubstitutionOfferInsert = Database["public"]["Tables"]["session_substitution_offers"]["Insert"];
export type SubstitutionOfferResponse = Database["public"]["Enums"]["substitution_offer_response"];

// Why the gedu is away — admin-visible only, and nullable on the row because
// the gedu path requires it (RPC-enforced) while an admin recording an
// off-platform substitution may not know it.
export type SubstitutionReason = Database["public"]["Enums"]["substitution_reason"];
// `open` -> `substituted` (an admin approved someone) or `withdrawn` (the absence is
// off). "Unfilled" is deliberately NOT a value: it is a derived state of an open
// request whose date has passed, and the date already says it.
export type SubstitutionRequestStatus = Database["public"]["Enums"]["substitution_request_status"];

// The notification sync's own tables, all service role only: the outbox of
// requests with something not yet told (worked through the claim and finish
// RPCs, never written directly), the record that a request was announced with
// its Slack message, and each gedu's Discord DM about it.
export type SubstitutionNotificationOutboxRow = Database["public"]["Tables"]["substitution_notification_outbox"]["Row"];
export type SubstitutionNotification = Database["public"]["Tables"]["substitution_notifications"]["Row"];
export type SubstitutionNotificationInsert = Database["public"]["Tables"]["substitution_notifications"]["Insert"];
export type SubstitutionNotificationDm = Database["public"]["Tables"]["substitution_notification_dms"]["Row"];
export type SubstitutionNotificationDmInsert = Database["public"]["Tables"]["substitution_notification_dms"]["Insert"];
// The state a request's messages were last drawn in — open, filled, withdrawn,
// cancelled or past — which the close-out reads to find the passed requests
// still drawn open.
export type SubstitutionNotificationState = Database["public"]["Enums"]["substitution_notification_state"];

// The Klaviyo sync's two outboxes, both service role only and worked through
// their claim and finish RPCs: parents whose Klaviyo profile has something not
// yet told, and things that happened to a parent not yet sent as events.
export type KlaviyoProfileOutboxRow = Database["public"]["Tables"]["klaviyo_profile_outbox"]["Row"];
export type KlaviyoEventOutboxRow = Database["public"]["Tables"]["klaviyo_event_outbox"]["Row"];
export type KlaviyoEventKind = Database["public"]["Enums"]["klaviyo_event_kind"];
// Which Klaviyo profile is each parent's, service role only and written through
// its bind and unbind RPCs.
export type KlaviyoProfileLinkRow = Database["public"]["Tables"]["klaviyo_profile_links"]["Row"];

// ---------------------------------------------------------------------------
// products — session records (the gedu session feed)
// ---------------------------------------------------------------------------

// group_sessions — one lazily materialized row per (group, product-local date).
// Neither table grants anything to `authenticated`: every read and write goes
// through the SECURITY DEFINER RPCs in src/services/gedu-sessions/, so these
// aliases exist for the service-role side (db tests, admin tooling) rather than
// for browser queries.
export type GroupSession = Database["public"]["Tables"]["group_sessions"]["Row"];
export type GroupSessionInsert = Database["public"]["Tables"]["group_sessions"]["Insert"];
export type GroupSessionUpdate = Database["public"]["Tables"]["group_sessions"]["Update"];

// session_cancellations — one row per cancelled (group, date). No client grant
// and RLS on with no policy: written by cancel_session / restore_session and
// read through the feed RPCs, so this alias is for the service-role side.
export type SessionCancellationRow = Database["public"]["Tables"]["session_cancellations"]["Row"];

// session_attendance — one row per explicit mark. A roster member with NO row
// is unanswered, which is why the status column has no "unmarked" member: that
// state is the absence of a row, not a value.
export type SessionAttendance = Database["public"]["Tables"]["session_attendance"]["Row"];
export type SessionAttendanceInsert = Database["public"]["Tables"]["session_attendance"]["Insert"];

// group_session_images — the photos attached to one session's report. Same
// posture as the two tables above (RLS on, zero policies, nothing granted to
// `authenticated`), so these aliases likewise serve the service-role side. The
// row's id is also the object's name in the public `session-images` bucket,
// which is why there is no path column to alias.
export type GroupSessionImage = Database["public"]["Tables"]["group_session_images"]["Row"];
export type GroupSessionImageInsert = Database["public"]["Tables"]["group_session_images"]["Insert"];

// The attendance vocabulary is a text column with a CHECK rather than a
// Postgres enum (adding 'late'/'excused' is expected), so there is no
// Constants entry to derive from — the tuple in the contracts file is the
// code-side source of truth. Re-exported here so consumers keep importing
// their types from "@/types".
export type {
  AttendanceStatus,
  GeduAssignmentSummary,
  GeduFeedRosterEntry,
  GeduFeedSession,
  GeduFeedSite,
  GeduGroupFeed,
  SessionCancellation,
} from "@/services/gedu-sessions/gedu-sessions.contracts";

// ---------------------------------------------------------------------------
// member flair — the two staff-only marks a gedu reads off a roster
// before they read a single name: how new a member is to the group, and what
// the last person to run it wrote down about them.
// ---------------------------------------------------------------------------

// gamer_group_notes — one row per (group, member). No Data API role holds a
// grant on this table and RLS is on with no policy at all: every read rides a
// roster document or `get_group_staff_overlay`, every write goes through
// `set_gamer_group_note`, and all of those are SECURITY DEFINER. So these
// aliases exist for the service-role side (db tests, admin tooling) rather than
// for browser queries — the same arrangement as the session tables above.
//
// No Update alias: the write RPC upserts, and a trimmed-empty save deletes the
// row rather than updating it to an empty string, so nothing in the app makes a
// bare UPDATE statement for one to name.
export type GamerGroupNote = Database["public"]["Tables"]["gamer_group_notes"]["Row"];
export type GamerGroupNoteInsert = Database["public"]["Tables"]["gamer_group_notes"]["Insert"];

// get_group_staff_overlay / set_gamer_group_note — both return JSONB, so the
// generated types are `Json`. The structured shapes are derived from the zod
// contracts the service and the db tests both parse through. Re-exported here so
// consumers keep importing their types from "@/types".
export type {
  GamerGroupNoteResult,
  GroupStaffOverlay,
  GroupStaffOverlayMember,
  TraineeGroupOverlay,
} from "@/services/member-flair/member-flair.contracts";

// ---------------------------------------------------------------------------
// gamer creations — the things a member made during a group's run, as a
// list of {title, url}. The private note's structural twin, with one difference
// that decides nothing here and everything downstream: the gamer's own family
// reads this list, where the note is staff-only forever.
// ---------------------------------------------------------------------------

// gamer_group_creations — one row per (group, member), and the same access
// arrangement as gamer_group_notes above: no Data API role holds a grant, RLS is
// on with no policy at all, every read rides a document RPC and every write goes
// through `set_gamer_group_creations`. So these aliases exist for the
// service-role side (db tests, admin tooling), not for browser queries.
//
// `creations` types as `Json` — the generator cannot see the CHECK that makes it
// an array of {title, url}. The structured shape is the zod contract the service
// and the db tests parse through.
//
// No Update alias: the write RPC upserts, and an empty list deletes the row
// rather than storing [], so nothing in the app makes a bare UPDATE statement
// for one to name.
export type GamerGroupCreations = Database["public"]["Tables"]["gamer_group_creations"]["Row"];
export type GamerGroupCreationsInsert =
  Database["public"]["Tables"]["gamer_group_creations"]["Insert"];

// set_gamer_group_creations returns JSONB and every widened reader emits the
// list as JSONB too, so the generated types are `Json` throughout. The
// structured shapes are the zod contracts the service and the db tests both
// parse through — `GamerCreation` is the entry the four widened documents all
// carry, and its rules are the table's CHECK. Re-exported here so consumers keep
// importing their types from "@/types".
export type {
  GamerCreation,
  GamerCreationList,
  GamerGroupCreationsResult,
} from "@/services/member-flair/member-flair.contracts";

// ---------------------------------------------------------------------------
// voice zones — the persisted half of the discrete-zone voice model.
// See src/components/voice/CLAUDE.md for the discrete-zone voice model.
// Lobby + the 4 Yty zones stay virtual/hardcoded on the client; only these
// mod-created rows persist, tied to a product_group.
// ---------------------------------------------------------------------------

// Icon/color keys are app-owned, not DB enums — the `voice_zones.icon`/`.color`
// columns are plain text and `src/lib/constants/voice-zones.ts` is the source of
// truth for the valid set (so adding/removing one needs no migration). Re-export
// the derived types here so the rest of the app can keep importing from `@/types`.
export type { VoiceZoneIcon, VoiceZoneColor } from "@/lib/constants/voice-zones";

// voice_zones
export type VoiceZone = Database["public"]["Tables"]["voice_zones"]["Row"];
export type VoiceZoneInsert = Database["public"]["Tables"]["voice_zones"]["Insert"];
export type VoiceZoneUpdate = Database["public"]["Tables"]["voice_zones"]["Update"];

// voice_private_zone_occupants — who is currently in a private (locked) zone
// this session window; the server-readable, mod-authored privacy boundary that
// the token endpoint bakes into each joiner's Daily `canReceive`.
export type VoicePrivateZoneOccupant = Database["public"]["Tables"]["voice_private_zone_occupants"]["Row"];
export type VoicePrivateZoneOccupantInsert = Database["public"]["Tables"]["voice_private_zone_occupants"]["Insert"];

// chat — persisted messaging in the scheduled voice rooms. Rows
// only; the transport-free UI shapes (`ChatMessage`, `ChatAccount`) live in
// src/components/chat/ and are deliberately not these.
export type ChatChannelType = Database["public"]["Enums"]["chat_channel_type"];
export type ChatChannel = Database["public"]["Tables"]["chat_channels"]["Row"];
export type ChatMessageRow = Database["public"]["Tables"]["chat_messages"]["Row"];
export type ChatReactionRow = Database["public"]["Tables"]["chat_reactions"]["Row"];
export type ChatChannelLockRow = Database["public"]["Tables"]["chat_channel_locks"]["Row"];

// get_product_groups_with_details — returns JSONB, so the generated type is
// `Json`. The structured shape is derived from the productGroupsSnapshot zod
// contract (the same schema the service and db tests parse through), so the
// wire contract and the type can't drift. Re-exported here so consumers keep
// importing these from `@/types`.
export type {
  GroupGeduDetail,
  GroupMemberDetail,
  GroupPanelPerson,
  GroupSeatDetail,
  GroupTraineeDetail,
  GroupWaitlistEntryDetail,
  ProductGroupWithDetails,
  ProductGroupsSnapshot,
} from "@/services/groups/groups.contracts";

// get_admin_dashboard — the single JSONB document behind the admin dashboard,
// generated as `Json` for the same reason. Same arrangement as above: the
// structured shape is derived from the adminDashboardSnapshot zod contract that
// the service and the db test both parse through.
export type {
  AdminDashboardAttentionProduct,
  AdminDashboardGeduTask,
  AdminDashboardGroupWithoutGedu,
  AdminDashboardScheduleProduct,
  AdminDashboardScheduleSlot,
  AdminDashboardSnapshot,
  AdminDashboardWaitlistPressure,
} from "@/services/admin-dashboard/admin-dashboard.contracts";

// get_gedu_assigned_product — the JSONB document that backs the gedu's
// session-details page (entered from a dashboard session card, but
// product-scoped). Lives at /gedu/clubs/[id], /gedu/camps/[id], or
// /gedu/events/[id] depending on the product's type. The RPC raises 42501
// unless the caller has a gedu_group_assignments row on the product —
// hence the "assigned" name.
//
// Generated as `Json`; pin a structured shape here so consumers don't cast.
// Roster + parent_email are populated only on the caller's own group; sister
// groups carry just participant_count + gedus[] so a gedu can see who they're
// teaching alongside without leaking the sister-group roster.
export interface GeduAssignedProductRosterEntry {
  participant_id: string;
  first_name: string;
  /**
   * The child-shaped facts, null together on an adult seat: an adult has no
   * `gamer_profiles` row and no linked game account. Rendered as a deliberate
   * absence, not as missing data.
   */
  birth_year: number | null;
  birth_month: number | null;
  minecraft_username: string | null;
  /** UUID present only when the account's Minecraft username is *verified*. */
  minecraft_uuid: string | null;
  roblox_username: string | null;
  /**
   * Roblox's int64 account id, present only when a lookup *verified* the
   * handle. A number where the Minecraft key is a string, because the columns
   * are `bigint` and `text` respectively — the two are not one value space.
   */
  roblox_user_id: number | null;
  gender: GenderType | null;
  parent_email: string | null;
  /**
   * The seat-holder's own address, and only theirs: emitted for an adult
   * participant (a parent occupying their own seat) and null for every child
   * row, because a gamer profile's email is the synthetic
   * `@gamer.sogverse.internal` handle rather than a mailbox.
   */
  participant_email: string | null;
  /**
   * When this seat's live placement in **this group** began — not when the
   * seat was taken on the product. A move between two groups of one product
   * starts a new placement, which is the whole claim the newcomer badge makes.
   * Never null: a roster row is a member placed in this group now.
   *
   * Emitted unconditionally, on camps and events too. The timestamp is a
   * **fact**; whether to draw a badge from it is a **presentation** rule, and
   * that rule lives in one place (`showsNewcomerBadge`) rather than in four
   * RPCs.
   */
  placed_at: string;
  /**
   * The staff-only note about this member **in this group**, and null when
   * nobody has written one — the absence of a row is what "no note" means
   * everywhere. It does not follow a member moved to another group.
   */
  note: string | null;
  /**
   * Who last wrote that note, for the "Last edited by {first name}" line. Null
   * with no note, and null alongside one only when the editor's account is gone
   * (the column is ON DELETE SET NULL) — the note stands and the surface shows
   * no editor line.
   */
  note_updated_by_first_name: string | null;
  /**
   * What this member made during the group's run, in the order staff
   * arranged them. Always an array — `[]` is what "no creations" looks like, and
   * the absence of a row is what produces it.
   *
   * The one field on this row that is **not** staff-only: the member's own
   * family reads the same list on their product page. It rides the staff roster
   * because the roster row is where the per-gamer dialog is opened from.
   */
  creations: GamerCreation[];
}

export interface GeduAssignedProductGroupGedu {
  id: string;
  first_name: string;
  /**
   * The assignment role this educator holds on the group — primary or
   * assistant. Every staff read that lists a group's gedus carries it, and the
   * rail's peer-group chips are one of them.
   */
  role: GeduAssignmentRole;
}

export interface GeduAssignedProductGroup {
  id: string;
  name: string;
  created_at: string;
  is_my_group: boolean;
  participant_count: number;
  gedus: GeduAssignedProductGroupGedu[];
  /** Populated only when `is_my_group` is true; null otherwise. */
  roster: GeduAssignedProductRosterEntry[] | null;
}

export interface GeduAssignedProductShell {
  id: string;
  product_type: Database["public"]["Enums"]["product_type"];
  /**
   * What the product is about, and therefore which game identity (if any) its
   * surfaces show — resolved through `platformForTopic` in
   * `src/lib/products/topics`. Non-nullable: every product carries a topic.
   */
  topic: ProductTopic;
  timezone: string;
  start_date: string;
  end_date: string | null;
  delivery_mode: DeliveryMode;
  /**
   * How the sessions are joined, and the meeting link when that is
   * `external`. Folded with each translation's instructions by
   * `productVoiceRoom()` in `src/lib/products/voice-room.ts`.
   */
  voice_room_mode: VoiceRoomMode;
  external_voice_url: string | null;
  /**
   * Does this product contractually require a creation from every
   * member? Staff-facing only, and carried in parity with the gedu group
   * feed's product shell — the page composes both documents.
   */
  requires_gamer_creations: boolean;
  translations: Array<{
    locale: string;
    name: string;
    description: string;
    /** This locale's join instructions when the mode is `none`, else null. */
    voice_join_instructions: string | null;
  }>;
  schedule_slots: ScheduleSlots<{
    weekday: number;
    start_time: string;
    duration_minutes: number;
  }>;
}

export interface GeduAssignedProduct {
  product: GeduAssignedProductShell;
  my_group_id: string;
  groups: GeduAssignedProductGroup[];
  /** The product's planned sessions, soonest first, cancellations unmarked. */
  planned_sessions: PlannedSession[];
  /**
   * The run's last session the reader's group has not cancelled,
   * product-local `YYYY-MM-DD`; null on an open-ended product.
   */
  final_session_date: string | null;
}

// whatsapp_contacts
export type WhatsAppContact = Database["public"]["Tables"]["whatsapp_contacts"]["Row"];

// whatsapp_messages
export type WhatsAppMessage = Database["public"]["Tables"]["whatsapp_messages"]["Row"];
export type WhatsAppMessageUpdate = Database["public"]["Tables"]["whatsapp_messages"]["Update"];

export const WHATSAPP_MESSAGE_STATUS = {
  PENDING: "pending",
  SENT: "sent",
  DELIVERED: "delivered",
  READ: "read",
  FAILED: "failed",
  RECEIVED: "received",
} as const;
export type WhatsAppMessageStatus = (typeof WHATSAPP_MESSAGE_STATUS)[keyof typeof WHATSAPP_MESSAGE_STATUS];

export const WHATSAPP_DIRECTION = {
  INBOUND: "inbound",
  OUTBOUND: "outbound",
} as const;
export type WhatsAppDirection = (typeof WHATSAPP_DIRECTION)[keyof typeof WHATSAPP_DIRECTION];

// session_feedback — the row a gamer writes on the way out of an online
// session: the answers to the leave screen's statements and the note, keyed by
// (group, participant, session window). Named "SessionFeedbackRow" rather than
// "SessionFeedback" so it cannot be confused with the screen's own
// `SessionFeedback*` types under `src/components/voice/feedback/`, which
// describe what the screen collects, not what the table holds. `answers` comes
// back as untyped Json; the feature's contracts file narrows it on read.
export type SessionFeedbackRow = Database["public"]["Tables"]["session_feedback"]["Row"];
export type SessionFeedbackRowInsert =
  Database["public"]["Tables"]["session_feedback"]["Insert"];

// get_my_enrollment_subscription_states RPC — money-free read of the
// caller's past_due/canceling subs feeding the dashboard payment-problem and
// access-until badges. The generator types the RETURNS TABLE columns
// non-nullable from the declaration alone, but both timestamps can be null in
// the table, so the type is loosened to what the read really returns.
// `current_period_end` is returned because the read hands back the whole of
// the subscription state its caller may see; no column constrains it on these
// statuses. `cancel_at` may be null on a past_due row, and a canceling one is
// held to it by chk_family_subscriptions_canceling_has_cancel_at — which
// `isCancelingSubscriptionState` checks, throwing on a row that breaks it.
// Keep adjacent to its source in
// supabase/schema/functions/get_my_enrollment_subscription_states.sql.
type _SubscriptionStateGenerated =
  Database["public"]["Functions"]["get_my_enrollment_subscription_states"]["Returns"][number];
export type EnrollmentSubscriptionState = Omit<
  _SubscriptionStateGenerated,
  "current_period_end" | "cancel_at"
> & {
  current_period_end: string | null;
  cancel_at: string | null;
};

/**
 * A canceling subscription state, whose `cancel_at` is set: the CHECK
 * `chk_family_subscriptions_canceling_has_cancel_at` on family_subscriptions
 * (`status <> 'canceling' OR cancel_at IS NOT NULL`). A canceling row without
 * one breaks that CHECK, so it throws rather than answering false.
 */
export function isCancelingSubscriptionState(
  state: EnrollmentSubscriptionState,
): state is EnrollmentSubscriptionState & {
  status: "canceling";
  cancel_at: string;
} {
  if (state.status !== "canceling") return false;
  if (state.cancel_at === null) {
    throw new Error("A canceling subscription has no cancel_at");
  }
  return true;
}

// ---------------------------------------------------------------------------
// App-level types (not generated)
// ---------------------------------------------------------------------------

/**
 * The identity a locally-verified JWT actually guarantees. `getClaims()`
 * (see docs/architecture/performance.md) yields only the signed claims — `id` (`sub`) and
 * `email` — not the fully-populated GoTrue `User` that `getUser()` returned.
 * Derived from `User` via `Pick` so the field types track the SDK; every
 * server auth helper (`getUser`, `getUserWithProfile`, `requireRole`) and the
 * client auth context return this subset rather than fabricating the missing
 * `User` fields.
 */
export type AuthenticatedUser = Pick<User, "id" | "email">;

/**
 * The Supabase client our server code and service layer use. It is a normal
 * `SupabaseClient<Database>` with one method removed at the type level:
 * `auth.getUser()`.
 *
 * `getUser()` is a GoTrue HTTP round-trip; on the per-request / per-RSC-prefetch
 * server path it fans out into the F1 auth-waterfall (see docs/architecture/performance.md).
 * Server identity must instead come from `auth.getClaims()` (local ES256
 * verification, no round-trip). Subtracting `getUser` from the type makes a
 * server-side `supabase.auth.getUser()` a *compile* error — the structural
 * regression guard, in place of a lint that would nag forever once the codebase
 * is clean.
 *
 * The full browser `SupabaseClient<Database>` (which keeps `getUser`, for the
 * rare client-side case that genuinely needs the live GoTrue `User`) is
 * assignable to this narrower type, so `getClient()` results still flow into
 * service constructors unchanged. The reverse is intentionally not assignable —
 * that's what blocks `getUser` on the server.
 */
export type AppSupabaseClient = Omit<SupabaseClient<Database>, "auth"> & {
  auth: Omit<SupabaseClient<Database>["auth"], "getUser">;
};

export interface CreateGamerInput {
  firstName: string;
  birth: GamerBirthMonthYear;
  gender?: "boy" | "girl" | "non_binary" | null;
  /**
   * How this child will reach their own account. Optional, and absent means
   * `parent` — the switch-only shape every gamer had before the modes existed,
   * which is also what the route defaults to.
   */
  signIn?: GamerSignIn;
  /** Required by `username` mode, forbidden by the other two. */
  username?: string;
  /** Required by `email` mode, forbidden by the other two. */
  email?: string;
  /** Required by `username` mode, forbidden by the other two. */
  password?: string;
  /**
   * The parent's declaration that this child is theirs, or that they are the
   * child's legal guardian, made against the wording the form showed them.
   *
   * Typed `true` rather than `boolean` on purpose: there is no such thing as
   * creating a gamer without it, so a call site holding a false has a bug the
   * compiler can see rather than a 400 it discovers at runtime. The route's
   * schema and `create_gamer` both refuse anything else regardless.
   */
  guardianAttested: true;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  firstName: string;
  lastName?: string;
}

export interface ApiResponse<T> {
  data: T | null;
  error: string | null;
}

export interface PaginatedResponse<T> {
  data: T[];
  count: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
