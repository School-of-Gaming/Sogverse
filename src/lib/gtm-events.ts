/**
 * What the browser pushes into `dataLayer`, named once so the app and the
 * container agree about the same word.
 *
 * **The container is where every browser advertising tag is built**, so these
 * events are the whole funnel, each one complete enough for a tag to be made
 * from it without asking the app for anything: the page, the product view, the
 * click into the sign-up flow, the account, an address left on a landing
 * page, a child added, the enrolment or the trial booked and the Stripe handoff, each with its own id and, where there is one, the product.
 *
 * **The `event` field holds Google's names**, because Google reads its own
 * dictionary: a tag built on `sign_up` or `begin_checkout` is recognised by
 * GA4's reporting and by Ads conversion import. **Each push also carries Meta's
 * and Reddit's names for the same moment** (`vendorEventNames()` below), taken
 * from the constants our servers report under, so a Meta or Reddit tag reads
 * the name off the push and the browser and server can never use two words for
 * one moment. Their checkout words do not name Google's checkout moment:
 * `begin_checkout` is the handoff to Stripe and has no vendor name, while
 * Meta's `InitiateCheckout` and Reddit's `AddToCart` are the click into the
 * sign-up flow before it, which is `add_to_cart` here.
 *
 * Client-safe and React-free: the components that push these import it directly.
 *
 * **Every product event is pushed, including the ones no conversion is reported
 * for.** Meta is told only about advertised products, because a conversion for a
 * product nobody advertised is noise a campaign would be optimised against. That
 * reasoning belongs to an advertising platform and not to analytics, where
 * leaving them out would make the numbers disagree with our own database. So the
 * decision travels *with* the event as `advertised`, and which vendor acts on it
 * is decided per tag in the container: analytics counts them all, an advertising
 * tag takes the subset. One event, two readings, and the rule stated once in the
 * data rather than twice in two places that can drift.
 */

import {
  META_CONVERSION_EVENTS,
  REDDIT_CONVERSION_EVENTS,
  REDDIT_CUSTOM_CONVERSION_EVENTS,
  type EnrolmentOutcome,
  type GtmEcommerce,
  type LeadSource,
  type ReportedAmount,
} from "./marketing-events";

/**
 * The event names, in Google's taxonomy.
 *
 *   - `page_view` — a page was reached: once per page, on every page that may
 *     carry the advertising scripts. Pushed by us so that it states its own
 *     `event_id` and `page_path`, which the server's twin of it shares.
 *   - `view_item` — a product page showed its product. GA4's recommended name
 *     for exactly that, and Meta's `ViewContent`.
 *   - `add_to_cart` — the parent clicked into the sign-up flow from a product's
 *     page: Meta's `InitiateCheckout`, Reddit's `AddToCart`. GA4 has no word for
 *     stepping into a sign-up, and `begin_checkout` is the Stripe handoff below
 *     and keeps that meaning. `add_to_cart` is GA4's recommended name for the
 *     step its own funnel puts between those two — `view_item`, `add_to_cart`,
 *     `begin_checkout` — and it fits for the reasons it is Reddit's word: it
 *     commits nothing, it names one product, and it comes before the checkout.
 *     A custom name would have cost GA4's funnel report its middle step.
 *   - `sign_up` — a parent account now exists and nothing has been signed up
 *     *for*. GA4's recommended name for exactly that.
 *   - `generate_lead` — a reader left their address on a landing page's email
 *     form, for the newsletter or for a guide's PDF, and the sign-up route
 *     accepted it. GA4's recommended name for a lead; Meta's `Lead` and
 *     Reddit's `Lead`, the names `sign_up` also goes by on those platforms
 *     (`@/lib/marketing-events` says why).
 *   - `child_added` — a parent added a child from a product's sign-up panel.
 *     Custom, as GA4's list has nothing between an account and a purchase;
 *     Meta's and Reddit's `ChildProfileCreated`. A child added outside a
 *     product's sign-up panel — on the family's own pages — pushes nothing and
 *     is reported by our servers alone.
 *   - `enrolment` — a seat or a queue place was taken. Custom rather than
 *     recommended: GA4's list has no word for registering for a thing, and
 *     `purchase` would be a lie about the free ones.
 *   - `start_trial` — a free trial session was booked, pushed *instead of*
 *     `enrolment`: a trial is not a registration for the thing itself. Custom,
 *     as GA4's list has no trial event; Meta's `StartTrial`, and Reddit's
 *     custom `StartTrial`, Reddit having no trial event of its own.
 *   - `begin_checkout` — the parent has been handed to Stripe and has paid
 *     nothing yet. Reporting this as an enrolment would teach an ad platform to
 *     find people who *start* paying.
 *   - `purchase` — the parent paid, pushed from the confirmation page Stripe
 *     returns them to, beside that seat's `enrolment`. GA4's recommended name,
 *     with the booking's id as its `transaction_id`; Meta's and Reddit's
 *     `Purchase`.
 */
export const GTM_EVENTS = {
  pageView: "page_view",
  productView: "view_item",
  checkoutStart: "add_to_cart",
  accountCreated: "sign_up",
  lead: "generate_lead",
  childAdded: "child_added",
  enrolment: "enrolment",
  startTrial: "start_trial",
  checkout: "begin_checkout",
  purchase: "purchase",
} as const;

export type GtmEventName = (typeof GTM_EVENTS)[keyof typeof GTM_EVENTS];

/** What every push carries: its name, its own id, and the path it happened on. */
interface GtmEventBase {
  event: GtmEventName;
  /**
   * This event's own id, a fresh `crypto.randomUUID()` for every push.
   *
   * **It is what lets one moment be reported twice and counted once.** A
   * platform deduplicates a browser event against a server report of the same
   * name by this id. For the moments our servers commit — `sign_up`,
   * `generate_lead`, `child_added`, a free seat or queue place's
   * `enrolment` and a trial's `start_trial` — the browser mints it, sends it to
   * the route that commits the action, and pushes under the same id once the
   * route has answered. For the browser's own three — `page_view`, `view_item`
   * and `add_to_cart` — it pushes and posts the same moment, id and all, to
   * `/api/page-events` (`@/lib/page-events`). Either way the server hands it
   * to each platform as that platform's dedup key. A `begin_checkout` carries
   * one too, so a tag built on any event has an id to send without anybody
   * deciding which events deserve one.
   *
   * Minted per push, never per page or per product: a second view of the same
   * page is a second event, and an id shared with the first would have the
   * platform discard it as a duplicate.
   */
  event_id: string;
  /**
   * The internal path: locale prefix removed and the slug untranslated, but the
   * record's own id kept — `/shop/abc123`, never the address bar's
   * `/fi/kauppa/abc123` and never the `/shop/[id]` template.
   *
   * One page is one row in every language, so a view and the enrolment that
   * followed it meet in one funnel; the id stays because a template would
   * collapse every product the shop has into one row.
   */
  page_path: string;
}

/** The product a product event is about, and whether we advertise it. */
interface GtmProductFields {
  /**
   * In GA4's ecommerce shape, built by `gtmEcommerce()` — which says why that
   * shape — from the same facts the server reports read.
   */
  ecommerce: GtmEcommerce;
  /**
   * The product-row rule our servers apply, stated rather than deciding whether
   * the event is pushed: analytics counts every product, an advertising tag
   * fires only where this is `true`.
   */
  advertised: boolean;
}

/** A page was reached. */
export interface GtmPageViewEvent extends GtmEventBase {
  event: typeof GTM_EVENTS.pageView;
}

/**
 * A product page showed its product: once per product page reached, once the
 * product has been read.
 */
export interface GtmProductViewEvent extends GtmEventBase, GtmProductFields {
  event: typeof GTM_EVENTS.productView;
}

/**
 * The click into the sign-up flow from a product's page — creating an account
 * there while signed out, or the button that enrols — once per product page
 * reached, pushed inside the click.
 */
export interface GtmCheckoutStartEvent extends GtmEventBase, GtmProductFields {
  event: typeof GTM_EVENTS.checkoutStart;
}

/**
 * A parent account was created. `ecommerce` names the product whose page the
 * sign-up started from when that was an advertised product's page — exactly
 * the product the server's lead names, and unpriced as it is — and is `null`
 * otherwise.
 *
 * No `advertised` here, deliberately: the server reports a lead whatever page
 * it started from, so the browser twin of it has to fire on every `sign_up`,
 * and the product rule has already decided which product, if any, it names.
 */
export interface GtmSignUpEvent extends GtmEventBase {
  event: typeof GTM_EVENTS.accountCreated;
  ecommerce: GtmEcommerce | null;
}

/**
 * A reader left their address on a landing page's email form and the route
 * accepted it — pushed once the route has answered, under the id the route's
 * own report went out under. `lead_source` says what the form gave them, and
 * `guide_id` names the guide where that was one, `null` for the newsletter.
 * `page_path` is the landing page the form is on.
 *
 * Nothing about the person is in it: their address and names went to Klaviyo
 * and stop there. No `ecommerce` and no `advertised`: a lead names no product,
 * and the server reports every one.
 */
export interface GtmLeadEvent extends GtmEventBase {
  event: typeof GTM_EVENTS.lead;
  lead_source: LeadSource;
  guide_id: string | null;
}

/**
 * A parent added a child from a product's sign-up panel. `ecommerce` names that
 * product when it is an advertised one — exactly the product the server's
 * report names, and unpriced as it is, since adding a child commits no money —
 * and is `null` otherwise. Nothing about the child is in it: not their name,
 * age, id or how many the family now has.
 *
 * No `advertised` here, for the reason `sign_up` has none: the server reports
 * every child added, so the browser twin of it has to fire on every
 * `child_added`, and the product rule has already decided which product, if
 * any, it names.
 */
export interface GtmChildAddedEvent extends GtmEventBase {
  event: typeof GTM_EVENTS.childAdded;
  ecommerce: GtmEcommerce | null;
}

/**
 * A signup attempt ended in something worth reporting.
 *
 * `outcome` is drawn from the same three words the Meta side uses, so a reader
 * comparing the two platforms is not also translating. Meta is sent only two
 * of them: `sent_to_checkout` is pushed here, while Meta's checkout start is
 * the earlier click into the flow. A queue place carries no value, by the rule
 * the server's report applies.
 */
export interface GtmEnrolmentEvent extends GtmEventBase, GtmProductFields {
  event: typeof GTM_EVENTS.enrolment | typeof GTM_EVENTS.checkout;
  outcome: EnrolmentOutcome;
}

/**
 * A free trial session booked, pushed in place of the `enrolment` the same
 * seat would otherwise be, under the id the route's `StartTrial` report went
 * out under. The product as an enrolment names it, valued at nothing, and no
 * `outcome`: a trial keeps no queue and is never handed to Stripe.
 */
export interface GtmStartTrialEvent extends GtmEventBase, GtmProductFields {
  event: typeof GTM_EVENTS.startTrial;
}

/**
 * A paid seat, pushed once — only when `/api/purchase-events` answers that
 * this visit claimed the booking's report, so a reload or a later visit pushes
 * nothing. `event_id` and `transaction_id` are both the booking's id, which the
 * server's `Purchase` report goes out under. Its value, currency and item price
 * are the amount Stripe charged at checkout, as the route answered it, so the
 * push and the server's report state one amount. A checkout that charged
 * nothing is reported to no platform as a purchase, so it is not pushed as one
 * either.
 */
export interface GtmPurchaseEvent extends GtmEventBase {
  event: typeof GTM_EVENTS.purchase;
  ecommerce: GtmEcommerce & ReportedAmount & { transaction_id: string };
  advertised: boolean;
}

export type GtmEvent =
  | GtmPageViewEvent
  | GtmProductViewEvent
  | GtmCheckoutStartEvent
  | GtmSignUpEvent
  | GtmLeadEvent
  | GtmChildAddedEvent
  | GtmEnrolmentEvent
  | GtmStartTrialEvent
  | GtmPurchaseEvent;

/**
 * A product event as a product page hands it over: everything but the id,
 * which is minted at the moment of pushing, and the path, which is the page
 * the tab is on at that moment.
 */
export type GtmProductPageEvent =
  | Omit<GtmProductViewEvent, "event_id" | "page_path">
  | Omit<GtmCheckoutStartEvent, "event_id" | "page_path">;

/**
 * Meta's and Reddit's names for one pushed moment, as plain fields on the push
 * so a vendor tag reads its event name from a Data Layer Variable.
 *
 * `meta_event` is the name Meta's Conversions API is sent for the same moment,
 * so the browser event and the server one deduplicate. `reddit_event` is
 * Reddit's browser pixel spelling of the name its Conversions API is sent —
 * the same word in PascalCase (`PAGE_VISIT` is `PageVisit`, `ADD_TO_CART` is
 * `AddToCart`), derived here rather than written twice. A custom event is
 * `reddit_event: "Custom"` with its name in `reddit_custom_event_name`, which
 * is how Reddit's pixel takes one.
 */
export interface VendorEventNames {
  meta_event: string;
  reddit_event: string;
  reddit_custom_event_name?: string;
}

/** Reddit's Conversions API `tracking_type` as its browser pixel spells it. */
function redditPixelName(trackingType: string): string {
  return trackingType
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

/** The tracking type Reddit's Conversions API gives every custom event. */
const REDDIT_CUSTOM_TRACKING_TYPE = "CUSTOM";

const VENDOR_EVENT_NAMES: Record<GtmEventName, VendorEventNames | null> = {
  [GTM_EVENTS.pageView]: {
    meta_event: META_CONVERSION_EVENTS.pageView,
    reddit_event: redditPixelName(REDDIT_CONVERSION_EVENTS.pageView),
  },
  [GTM_EVENTS.productView]: {
    meta_event: META_CONVERSION_EVENTS.productView,
    reddit_event: redditPixelName(REDDIT_CONVERSION_EVENTS.productView),
  },
  [GTM_EVENTS.checkoutStart]: {
    meta_event: META_CONVERSION_EVENTS.checkoutStart,
    reddit_event: redditPixelName(REDDIT_CONVERSION_EVENTS.checkoutStart),
  },
  [GTM_EVENTS.accountCreated]: {
    meta_event: META_CONVERSION_EVENTS.accountCreated,
    reddit_event: redditPixelName(REDDIT_CONVERSION_EVENTS.accountCreated),
  },
  [GTM_EVENTS.lead]: {
    meta_event: META_CONVERSION_EVENTS.lead,
    reddit_event: redditPixelName(REDDIT_CONVERSION_EVENTS.lead),
  },
  [GTM_EVENTS.childAdded]: {
    meta_event: META_CONVERSION_EVENTS.childAdded,
    reddit_event: redditPixelName(REDDIT_CUSTOM_TRACKING_TYPE),
    reddit_custom_event_name: REDDIT_CUSTOM_CONVERSION_EVENTS.childAdded,
  },
  [GTM_EVENTS.enrolment]: {
    meta_event: META_CONVERSION_EVENTS.enrolment,
    reddit_event: redditPixelName(REDDIT_CONVERSION_EVENTS.enrolment),
  },
  [GTM_EVENTS.startTrial]: {
    meta_event: META_CONVERSION_EVENTS.startTrial,
    reddit_event: redditPixelName(REDDIT_CUSTOM_TRACKING_TYPE),
    reddit_custom_event_name: REDDIT_CUSTOM_CONVERSION_EVENTS.startTrial,
  },
  // The handoff to Stripe: every platform's checkout start is the earlier
  // click, so a vendor name here would count every paid attempt twice.
  [GTM_EVENTS.checkout]: null,
  [GTM_EVENTS.purchase]: {
    meta_event: META_CONVERSION_EVENTS.purchase,
    reddit_event: redditPixelName(REDDIT_CONVERSION_EVENTS.purchase),
  },
};

/** The vendors' names for a pushed event, or `null` where it has none. */
export function vendorEventNames(event: GtmEventName): VendorEventNames | null {
  return VENDOR_EVENT_NAMES[event];
}

/**
 * A container id is `GTM-` and a run of capitals and digits.
 *
 * Checked rather than assumed, and for the same reason the pixel id is: an unset
 * variable is the ordinary case — the container is off, which is what every
 * environment but Preview and Production gets — and a variable still holding the
 * placeholder from `.env.local.example` must read as off rather than as a
 * container that will 404 on every page.
 */
export function isValidGtmContainerId(id: string | undefined): id is string {
  return id !== undefined && /^GTM-[A-Z0-9]{4,20}$/.test(id);
}
