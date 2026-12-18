/**
 * Google Tag Manager, loaded from app code rather than from the copy-paste
 * snippet, and the one way the app tells it — and our servers — about a
 * tracked moment.
 *
 * Client-safe and React-free: the loader, and the functions that push an event
 * and send its server twin, so the components above are only the gate and the
 * effects.
 *
 * **Why not the official snippet.** Google's base code is an inline `<script>`
 * that builds `dataLayer` and downloads the container the moment it parses,
 * before anything in the app has asked whether this visitor said yes. Moving
 * the same work into a function the app calls means nothing runs until a
 * caller that has checked the gate calls it.
 *
 * **The container's script element carries the document's CSP nonce.** Under
 * the production CSP (`'nonce-…' 'strict-dynamic'`) the external `gtm.js`
 * would run without one, since trusted app code inserts it — but Tag Manager
 * copies the nonce from its own element onto the inline scripts a Custom HTML
 * tag adds, and an inline script with no nonce is blocked.
 *
 * **The container is the ad team's.** Its tags, triggers and variables are
 * configured in Tag Manager and run as Google designed them; nothing here
 * fences what a tag may do. What this repository decides is who and where:
 * the gate (`@/components/consent/pixel-gates`) — marketing consent, a
 * document the proxy issued for the ad scripts, a viewer who may be tracked —
 * and, at every push, that the page shown carries no token.
 */

import { parentAdUserData, type AdParent } from "@/lib/ad-user-data";
import { addressMayBeReported } from "@/lib/ad-tracking-scope";
import type { ConsentState } from "@/lib/consent";
import {
  GTM_EVENTS,
  vendorEventNames,
  type GtmEvent,
  type GtmProductPageEvent,
  type VendorEventNames,
} from "@/lib/gtm-events";
import {
  gtmMetaProduct,
  metaLeadDetails,
  type MetaLeadDetails,
  type MetaProductDetails,
} from "@/lib/marketing-events";
import { normalizeExternalPath } from "@/lib/navigation/locale-path";
import { sendPageEventTwin } from "@/lib/page-events";

const GTM_SRC = "https://www.googletagmanager.com/gtm.js?id=";

/** `granted` or `denied`, the only two words a consent signal takes. */
type ConsentSignal = "granted" | "denied";

/**
 * The four Consent Mode signals, spelled the way Google reads them.
 *
 * `analytics_storage` covers the measurement cookies; the three `ad_*` signals
 * are advertising, split into storing an identifier at all, sending user data
 * to an ad platform, and using it to personalise. They are three because the
 * platform treats them as three, not because our strip asks three questions —
 * it asks one, and all three follow its answer.
 */
interface ConsentSignals {
  ad_storage: ConsentSignal;
  ad_user_data: ConsentSignal;
  ad_personalization: ConsentSignal;
  analytics_storage: ConsentSignal;
}

/**
 * Everything denied, pushed before the container is appended.
 *
 * This is the state the container starts in no matter what the visitor
 * answered, and the grant below relaxes it a moment later. A tag that fires
 * before it has seen any consent state assumes it may store, and the default
 * is the only way to say otherwise first. Google requires the pair — a
 * default, then an update — for traffic from the EEA and the UK.
 */
const ALL_DENIED: ConsentSignals = {
  ad_storage: "denied",
  ad_user_data: "denied",
  ad_personalization: "denied",
  analytics_storage: "denied",
};

/**
 * What a stored answer grants.
 *
 * Every signal follows marketing, `analytics_storage` included. The container
 * is the marketing purpose's recipient and nothing else: `analytics` covers
 * Vercel's cookieless counting alone, so a visitor who granted marketing
 * without analytics has still agreed to everything the container stores. The
 * container loads only where marketing is granted, so all four are `granted`
 * every time in practice; they are derived from the answer so that what
 * travels to Google is the answer the visitor gave.
 */
function signalsFor(consent: ConsentState): ConsentSignals {
  const granted: ConsentSignal = consent.marketing ? "granted" : "denied";
  return {
    ad_storage: granted,
    ad_user_data: granted,
    ad_personalization: granted,
    analytics_storage: granted,
  };
}

declare global {
  interface Window {
    /**
     * The container's queue. An ordinary array until the container arrives and
     * replaces its `push`, which is why everything below can be pushed before
     * anything has loaded: the container drains the queue when it starts.
     */
    dataLayer?: unknown[];
  }
}

/**
 * Whether the container has been asked for, for the document this module was
 * loaded into. `null` until the first load is asked for; a `dataLayer` left
 * over from an earlier document (tests reset the global) starts the load over.
 */
let containerRequested: Promise<boolean> | null = null;

/**
 * Whether this document has a container coming. Set when the container is
 * requested, and cleared if the request fails: a queue nothing will ever drain
 * is a record of a visit sitting in a global for any later script to read.
 */
let armed = false;

/**
 * Google's `gtag`, in Google's own shape: a function that declares no
 * parameters and hands its `arguments` object straight on.
 *
 * The container recognises a command by the pushed value being an
 * **`arguments` object**; an ordinary array holding the same values is merged
 * into the data model as numbered keys and the command is silently lost.
 * Declaring no parameters is the form Google ships and the form every
 * toolchain leaves alone; the call site takes its typing from the alias below.
 */
function gtagArguments(): IArguments {
  // eslint-disable-next-line prefer-rest-params -- a real `arguments` object is the entire output of this function, and the rest parameters the rule asks for are an Array, which the container merges into its data model instead of reading as a command.
  return arguments;
}

/**
 * The typed front door to the function above. A function of no parameters is
 * assignable to a signature with three, so every call is checked for arity and
 * for the shape of the signals while the function it reaches stays the
 * zero-parameter one.
 */
const gtagCommand: (
  command: "consent",
  stage: "default" | "update",
  signals: ConsentSignals,
) => IArguments = gtagArguments;

/**
 * Install the container and initialise it for `containerId`. Idempotent: a
 * second call returns the first call's promise. Resolves `true` once the
 * container has run, `false` if the browser refused or failed to fetch it (an
 * ad blocker, most often).
 *
 * **The consent default, then the visitor's answer, then the container's start
 * signal, all before the script element** — the order is load-bearing: a tag
 * the container fires before it has read a consent state assumes it may store.
 *
 * **The answer travels with the load and is never sent again.** A container
 * loads only for a visitor who granted marketing, and the one later change it
 * could need to hear is marketing taken away — which reloads the document
 * instead, and the fresh document starts from denied like any other.
 */
export function loadGtm(
  containerId: string,
  consent: ConsentState,
  nonce: string,
): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (window.dataLayer && containerRequested) return containerRequested;

  const dataLayer = (window.dataLayer ??= []);

  dataLayer.push(gtagCommand("consent", "default", ALL_DENIED));
  dataLayer.push(gtagCommand("consent", "update", signalsFor(consent)));
  // The container's own start signal, which the official snippet pushes and
  // which the container's initialisation triggers key on.
  dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });

  const script = document.createElement("script");
  script.async = true;
  script.src = `${GTM_SRC}${encodeURIComponent(containerId)}`;
  // The attribute rather than only the property: Google's own snippet sets the
  // attribute, and the container reads its nonce back off its element.
  script.setAttribute("nonce", nonce);
  containerRequested = new Promise<boolean>((resolve) => {
    script.addEventListener("load", () => resolve(true));
    script.addEventListener("error", () => {
      armed = false;
      resolve(false);
    });
  });
  armed = true;
  document.head.appendChild(script);

  return containerRequested;
}

/**
 * What the root layout knows about a document the proxy issued for the
 * advertising scripts: the request's CSP nonce, which the container's script
 * element carries. A document not issued for them has none of this.
 */
export interface DocumentAdScripts {
  nonce: string;
}

/**
 * Everything advertising needs once the gate has said yes for this render:
 * the container's id (`null` where none is configured, which turns the
 * container off and leaves the server twins running), the document's nonce,
 * the visitor's stored answer the Consent Mode signals are derived from, and —
 * for a signed-in parent only — the profile their `user_data` is built from.
 */
export interface AdSession {
  containerId: string | null;
  nonce: string;
  consent: ConsentState;
  /** The signed-in `customer`'s own profile, or `null` for an anonymous visitor. */
  parent: AdParent | null;
}

/**
 * The parent's `user_data` for this document: `null` until the first push asks
 * for it, then whether it has settled — pushed, or given up on — and the
 * promise every push made before that waits behind.
 */
let identity: { settled: boolean; ready: Promise<void> } | null = null;

/**
 * Start what a document's first push needs: the container, and for a parent,
 * their hashed details. Idempotent.
 *
 * **A parent's `user_data` lands ahead of every event**, so a tag can use it
 * for advanced matching from the first page view on: it is pushed once, when
 * the hashing and the home-location read have settled, and every event pushed
 * before then waits for it in order. A read that fails still settles, with
 * the details it had. An anonymous visitor pushes none and waits for nothing.
 */
function prepareDocument(session: AdSession): void {
  if (session.containerId !== null) {
    void loadGtm(session.containerId, session.consent, session.nonce);
  }
  if (identity !== null) return;
  if (!armed || session.parent === null) {
    identity = { settled: true, ready: Promise.resolve() };
    return;
  }
  const pending = { settled: false, ready: Promise.resolve() };
  pending.ready = parentAdUserData(session.parent)
    .then(
      (userData) => {
        if (armed) window.dataLayer?.push({ user_data: userData });
      },
      (error: unknown) => {
        console.error("[gtm] could not build the parent's user data", error);
      },
    )
    .finally(() => {
      pending.settled = true;
    });
  identity = pending;
}

/**
 * What every event push is preceded by: the fields an event may carry, reset.
 *
 * The container merges each push into one data model that keeps whatever it
 * was last told, so without the reset a field one event leaves out reads the
 * previous event's — a queue place would carry the price of the view before
 * it, and a `begin_checkout` would carry the previous push's vendor event
 * name, and an `advertised: false` would keep every later page view from the
 * advertising tags. Google's own instruction for ecommerce pushes, applied to
 * every field an event may leave out.
 *
 * The rule the type holds: a field every event carries overwrites itself on
 * each push, and any field some event leaves out is reset — so the compiler
 * refuses a field added to one event and missing here, or one listed here that
 * no event carries. The first half is true of a plain value only: the
 * container merges an object key by key, so an object every event carried
 * would still need its place here, which the type would not ask for.
 */
const RESET = {
  ecommerce: null,
  advertised: null,
  outcome: null,
  meta: null,
  meta_event: null,
  reddit_event: null,
  reddit_custom_event_name: null,
  lead_source: null,
  guide_id: null,
} as const satisfies Record<
  Exclude<KeysOfUnion<PushedEvent>, keyof GtmEvent>,
  null
>;

/** Every key any member of a union may carry, where `keyof` gives only the shared ones. */
type KeysOfUnion<T> = T extends unknown ? keyof T : never;

/**
 * The event as pushed: with its vendor names, and `meta` — the custom
 * properties the container's Meta tag sends — beside a product or a lead.
 */
type PushedEvent = GtmEvent &
  Partial<VendorEventNames> & { meta?: MetaProductDetails | MetaLeadDetails };

/**
 * A lead's `meta` is what the server's report of it carries as `custom_data`,
 * built by the same function: Meta keeps one copy of the pair, often the
 * browser's, so both have to carry `lead_source`.
 */
function withVendorFields(event: GtmEvent): PushedEvent {
  const names = vendorEventNames(event.event);
  const pushed: PushedEvent = { ...event, ...names };
  if (event.event === GTM_EVENTS.lead) {
    return { ...pushed, meta: metaLeadDetails(event.lead_source, event.guide_id) };
  }
  if (!("ecommerce" in event) || event.ecommerce === null) return pushed;
  return { ...pushed, meta: gtmMetaProduct(event.ecommerce) };
}

/** Push into the queue, behind the parent's `user_data` while it is pending. */
function pushToDataLayer(event: GtmEvent): void {
  const push = () => {
    if (armed) window.dataLayer?.push({ ...RESET }, withVendorFields(event));
  };
  if (identity === null || identity.settled) push();
  else void identity.ready.then(push);
}

/**
 * The one way a tracked moment leaves the browser: push it, and send its
 * server twin (`@/lib/page-events`). Refused — answering `false` — on a page
 * whose address may not be reported (`@/lib/ad-tracking-scope`), the one check
 * made at the moment of the event rather than once per render, because the
 * gate above it holds for a document and the tab can client-navigate onto such
 * a page.
 *
 * The twin is sent whether or not the container loaded, held for the vendors'
 * browser ids unless `immediately`.
 */
function emit(
  session: AdSession,
  build: (pagePath: string) => GtmEvent,
  { immediately }: { immediately: boolean },
): boolean {
  if (typeof window === "undefined") return false;
  const { pathname, search } = window.location;
  if (!addressMayBeReported(pathname, search)) return false;
  prepareDocument(session);
  const event = build(normalizeExternalPath(pathname).pathname);
  pushToDataLayer(event);
  sendPageEventTwin(event, `${pathname}${search}`, { immediately });
  return true;
}

/**
 * Push an event a caller has built in full — its id minted, its page named —
 * such as a registration form's `sign_up` or the sign-up panel's enrolment.
 * Answers whether it went out.
 */
export function pushAdEvent(session: AdSession, event: GtmEvent): boolean {
  return emit(session, () => event, { immediately: false });
}

/** A page view of the page the tab is on, with a fresh id. */
export function reportPageView(session: AdSession): boolean {
  return emit(
    session,
    (pagePath) => ({
      event: GTM_EVENTS.pageView,
      event_id: crypto.randomUUID(),
      page_path: pagePath,
    }),
    { immediately: false },
  );
}

/** A product page's product view, with a fresh id and the page's own path. */
export function reportProductView(
  session: AdSession,
  event: GtmProductPageEvent,
): boolean {
  return emit(session, productEvent(event), { immediately: false });
}

/**
 * A product page's click into the sign-up flow. The click usually navigates,
 * so its twin is sent at once rather than held for the browser ids.
 */
export function reportCheckoutStart(
  session: AdSession,
  event: GtmProductPageEvent,
): boolean {
  return emit(session, productEvent(event), { immediately: true });
}

function productEvent(event: GtmProductPageEvent) {
  return (pagePath: string): GtmEvent => ({
    ...event,
    event_id: crypto.randomUUID(),
    page_path: pagePath,
  });
}
