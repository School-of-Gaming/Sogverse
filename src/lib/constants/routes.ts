import type { Database } from "@/types/database.types";
import type { getPathname } from "@/i18n/navigation";
import type { LibraryCategory } from "@/types";
import {
  PRODUCT_LIST_TYPE_PARAM,
  adminProductSlug,
  type AdminProductSlug,
} from "@/lib/products/admin-product-list-type";

type ProductType = Database["public"]["Enums"]["product_type"];

/**
 * Any href the app's navigation APIs accept: an internal pathname with no
 * params, or an object naming one plus its `params` and `query`. Intermediate
 * data structures that carry a destination (a dashboard row, a fixture, a
 * card's detail link) hold this rather than a string.
 *
 * Taken from `getPathname`'s parameter rather than `Link`'s prop, because the
 * two differ: `Link` additionally accepts the whole of Node's `UrlObject`
 * (a `hash`, a nullable `query`), which `getPathname` does not. The narrower
 * type is assignable to the wider one, so one value serves both — and the
 * hash-bearing targets this excludes are handled at their call sites anyway,
 * since a fragment is not part of a route.
 */
export type AppHref = Parameters<typeof getPathname>[0]["href"];

/**
 * The object half of `AppHref`. Helpers that add a query to a destination they
 * were handed take this: a bare string href names a route with no params, and
 * spreading a query onto it is the same operation either way — but only the
 * object form can be spread without losing which route it was.
 */
export type AppHrefObject = Exclude<AppHref, string>;

/**
 * A route that takes no params, so its href *is* its pathname. It is the one
 * form usable as both a typed href and an ordinary string — which is what a
 * nav item needs, since the same value is rendered as a link and compared
 * against the current pathname.
 */
export type StaticAppHref = Extract<AppHref, string>;

/**
 * The href a link renders when there is nowhere to go — an in-person product's
 * Join button, a roll-up row whose room could not be resolved. It is a bare
 * fragment, so it is not a route and cannot be localized: a call site holding
 * one renders a plain anchor that cancels its own click, rather than handing
 * `"#"` to the wrapped `Link` and hoping it passes through.
 */
export const INERT_HREF = "#";

/** A destination that may be the inert `#` — see `INERT_HREF`. */
export type MaybeInertHref = AppHref | typeof INERT_HREF;

/**
 * The same, restricted to the object form — for a link that adds a query to
 * whatever destination it was handed (the voice Join's `?back=`).
 */
export type MaybeInertHrefObject = AppHrefObject | typeof INERT_HREF;

// ---------------------------------------------------------------------------
// The dual-form convention
// ---------------------------------------------------------------------------
//
// **The object form is canonical and keeps the builder's name.** next-intl
// types a wrapped `Link`'s href against the pathnames map's keys, and a dynamic
// route has to be passed as `{ pathname, params }` rather than a built string —
// which is exactly what makes the compiler surface a missed call site instead
// of shipping a `[id]` in someone's address bar. A builder that used to bake a
// query string into its return value carries it as the href object's separate
// `query` field.
//
// **String variants carry a `Path` suffix and exist only where a string is
// genuinely needed** — an absolute URL built server-side for an email or for
// Stripe, a `window.location` assignment, a value compared against a route
// shape. Those consumers cannot take an href object, and giving them one would
// mean re-deriving the path at the call site.
//
// **The Stripe success-URL builder stays string-only forever**: it embeds
// Stripe's literal `{CHECKOUT_SESSION_ID}` placeholder, which must never pass
// through a locale-aware path builder.


/**
 * Picks the gedu session-details URL prefix from a product's type. All three
 * routes (`/gedu/clubs/[id]`, `/gedu/camps/[id]`, `/gedu/events/[id]`) render
 * the same page; the prefix matches the gedu's mental model of what they're
 * about to teach. Consumer + municipality clubs collapse into `/clubs/`, and
 * so does a trial: a gedu runs it exactly as a club.
 */
function geduProductSegment(productType: ProductType): "clubs" | "camps" | "events" {
  switch (productType) {
    case "consumer_club":
    case "municipality_club":
    case "trial":
      return "clubs";
    case "camp":
      return "camps";
    case "event":
      return "events";
  }
}

// Every builder below answers with a `switch` returning one whole href object
// per branch, rather than by indexing a segment → pathname map. The map form
// produces `{ pathname: A | B | C; params }`, which is not the same type as
// `{ pathname: A; params } | { pathname: B; params } | …` and cannot be handed
// to a route-typed `Link`: the href union correlates each pathname with the
// params that route actually declares, and a widened pathname loses exactly
// that correlation.
function geduAssignedProductHref(productType: ProductType, productId: string) {
  const params = { id: productId };
  switch (geduProductSegment(productType)) {
    case "clubs":
      return { pathname: "/gedu/clubs/[id]", params } as const;
    case "camps":
      return { pathname: "/gedu/camps/[id]", params } as const;
    case "events":
      return { pathname: "/gedu/events/[id]", params } as const;
  }
}

/** The string form, for the absolute URLs the session-report mail builds. */
function geduAssignedProductPath(
  productType: ProductType,
  productId: string,
): string {
  return `/gedu/${geduProductSegment(productType)}/${productId}`;
}

/**
 * The URL segment a family's enrollment page sits under, from the product's
 * type — the family analogue of the gedu prefix above, and the same collapse:
 * consumer and municipality clubs are both "clubs" to the people in them.
 *
 * Shared by both roles, because the taxonomy is a fact about the product rather
 * than about who is reading it. All that differs is the role root, which is why
 * the two `ROUTES` entries below are separate rather than one taking a role.
 */
function familyEnrollmentSegment(
  productType: ProductType,
): "clubs" | "camps" | "events" | "trials" {
  switch (productType) {
    case "consumer_club":
    case "municipality_club":
      return "clubs";
    case "camp":
      return "camps";
    case "event":
      return "events";
    case "trial":
      return "trials";
  }
}

/**
 * A family's page for **one enrollment**, under the given role root.
 *
 * **Keyed by enrollment id, not product id** — the load-bearing difference
 * from every other product href in this file. A family product page is
 * gamer-scoped: two siblings in one club get two pages, because everything the
 * page carries (attendance today, per-child notes tomorrow) is per-child. The
 * enrollment *is* the (gamer × product) pair, so it is the only id that names
 * the page unambiguously — and it is what the dashboard card already holds.
 *
 * Only an enrollment that has been **placed** has a page behind this URL. A
 * waitlist place and an unplaced seat have no group, so they have no feed and
 * nothing to render; both render no link at all rather than one landing on a
 * not-found card. A link naming one of the enrollment's seat ids instead — an
 * older email's — still lands: the route resolves it to the enrollment and
 * redirects there.
 */
function familyEnrollmentHref(
  root: "/parent" | "/gamer",
  productType: ProductType,
  enrollmentId: string,
) {
  const params = { id: enrollmentId };
  const segment = familyEnrollmentSegment(productType);
  if (root === "/parent") {
    switch (segment) {
      case "clubs":
        return { pathname: "/parent/clubs/[id]", params } as const;
      case "camps":
        return { pathname: "/parent/camps/[id]", params } as const;
      case "events":
        return { pathname: "/parent/events/[id]", params } as const;
      case "trials":
        return { pathname: "/parent/trials/[id]", params } as const;
    }
  }
  switch (segment) {
    case "clubs":
      return { pathname: "/gamer/clubs/[id]", params } as const;
    case "camps":
      return { pathname: "/gamer/camps/[id]", params } as const;
    case "events":
      return { pathname: "/gamer/events/[id]", params } as const;
    case "trials":
      return { pathname: "/gamer/trials/[id]", params } as const;
  }
}

/** The string form, for the absolute URLs the session-report mail builds. */
function familyEnrollmentPath(
  root: "/parent" | "/gamer",
  productType: ProductType,
  enrollmentId: string,
): string {
  return `${root}/${familyEnrollmentSegment(productType)}/${enrollmentId}`;
}

/**
 * Public storefront detail URL for a product. A single `/shop/[id]` route
 * serves every product type — the page derives the type from the fetched row.
 * The URL ends in an opaque product id, so a per-type segment (`/shop/clubs/…`)
 * would add nesting without improving readability; keep it flat.
 */
function publicProductHref(productId: string) {
  return { pathname: "/shop/[id]", params: { id: productId } } as const;
}

/**
 * Public storefront browse URL for a product's type — the "back to listing"
 * target from a detail page. Lands on `/shop` with the matching category
 * pre-selected; the shop's Type filter is a multi-select, so this single value
 * reads there as a selection of one. The `category` query param name and values
 * mirror `shop-categories.ts` (the parser) — keep the two in sync.
 *
 * `municipality_club` and `trial` are the types the shop has no category for,
 * so they fall back to the bare `/shop`. A muni club opened from its `/schools/<slug>` listing
 * overrides the back link to return there (see the municipality branch in
 * `product-detail-page-body.tsx`); this fallback only applies to a muni club
 * reached by a bare `/shop/<id>` link with no municipality context.
 */
function shopBrowseHref(productType: ProductType) {
  switch (productType) {
    case "consumer_club":
      return { pathname: "/shop", query: { category: "clubs" } } as const;
    case "camp":
      return { pathname: "/shop", query: { category: "camps" } } as const;
    case "event":
      return { pathname: "/shop", query: { category: "events" } } as const;
    case "municipality_club":
    case "trial":
      return { pathname: "/shop" } as const;
  }
}

/**
 * Picks the admin product-details URL from a product's type. Unlike the gedu
 * routes, each product type has its own admin surface, so consumer and
 * municipality clubs do NOT collapse — they map to distinct edit pages
 * (`/admin/consumer-clubs/[id]` vs `/admin/municipality-clubs/[id]`). Used to
 * link a gamer's/parent's assigned products from the admin user-detail page.
 */
function adminProductHref(productType: ProductType, productId: string) {
  const params = { id: productId };
  switch (adminProductSlug(productType)) {
    case "consumer-clubs":
      return { pathname: "/admin/consumer-clubs/[id]", params } as const;
    case "municipality-clubs":
      return { pathname: "/admin/municipality-clubs/[id]", params } as const;
    case "camps":
      return { pathname: "/admin/camps/[id]", params } as const;
    case "events":
      return { pathname: "/admin/events/[id]", params } as const;
    case "trials":
      return { pathname: "/admin/trials/[id]", params } as const;
  }
}

function adminProductEditHref(productType: ProductType, productId: string) {
  const params = { id: productId };
  switch (adminProductSlug(productType)) {
    case "consumer-clubs":
      return { pathname: "/admin/consumer-clubs/[id]/edit", params } as const;
    case "municipality-clubs":
      return {
        pathname: "/admin/municipality-clubs/[id]/edit",
        params,
      } as const;
    case "camps":
      return { pathname: "/admin/camps/[id]/edit", params } as const;
    case "events":
      return { pathname: "/admin/events/[id]/edit", params } as const;
    case "trials":
      return { pathname: "/admin/trials/[id]/edit", params } as const;
  }
}

function adminProductCloneHref(
  productType: ProductType,
  sourceProductId: string,
) {
  const query = { cloneFrom: sourceProductId };
  switch (adminProductSlug(productType)) {
    case "consumer-clubs":
      return { pathname: "/admin/consumer-clubs/new", query } as const;
    case "municipality-clubs":
      return { pathname: "/admin/municipality-clubs/new", query } as const;
    case "camps":
      return { pathname: "/admin/camps/new", query } as const;
    case "events":
      return { pathname: "/admin/events/new", query } as const;
    case "trials":
      return { pathname: "/admin/trials/new", query } as const;
  }
}

function adminProductGroupHref(
  productType: ProductType,
  productId: string,
  groupId: string,
) {
  const params = { id: productId, groupId };
  switch (adminProductSlug(productType)) {
    case "consumer-clubs":
      return {
        pathname: "/admin/consumer-clubs/[id]/groups/[groupId]",
        params,
      } as const;
    case "municipality-clubs":
      return {
        pathname: "/admin/municipality-clubs/[id]/groups/[groupId]",
        params,
      } as const;
    case "camps":
      return { pathname: "/admin/camps/[id]/groups/[groupId]", params } as const;
    case "events":
      return {
        pathname: "/admin/events/[id]/groups/[groupId]",
        params,
      } as const;
    case "trials":
      return {
        pathname: "/admin/trials/[id]/groups/[groupId]",
        params,
      } as const;
  }
}

/** A page's `searchParams` without the keys it types as absent. */
function definedQuery(
  query: Readonly<Record<string, string | string[] | undefined>>,
): Record<string, string | string[]> {
  const defined: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) defined[key] = value;
  }
  return defined;
}

/** The string form, for the absolute URLs the notification mails build. */
function adminProductPath(productType: ProductType, productId: string): string {
  return `/admin/${adminProductSlug(productType)}/${productId}`;
}

/** What the admin feedback pages can be opened on, as the routes spell it. */
type FeedbackRouteList = "product" | "gedu";
type FeedbackRouteKind = FeedbackRouteList | "group" | "gamer";

const ADMIN_FEEDBACK_LIST_PATHNAMES = {
  product: "/admin/feedback/products",
  gedu: "/admin/feedback/gedus",
} as const satisfies Record<FeedbackRouteList, string>;

const ADMIN_FEEDBACK_DETAIL_PATHNAMES = {
  product: "/admin/feedback/products/[id]",
  group: "/admin/feedback/groups/[id]",
  gedu: "/admin/feedback/gedus/[id]",
  gamer: "/admin/feedback/gamers/[id]",
} as const satisfies Record<FeedbackRouteKind, string>;

/**
 * A product type's admin create form — the one of its surfaces that takes no
 * params, so a plain pathname is the whole href.
 *
 * Keyed by `adminProductSlug` rather than built from it at the call sites: a
 * `/admin/${slug}/…` template string cannot be handed to the router, because a
 * typed href names a declared route and a concatenated segment names none.
 */
const ADMIN_PRODUCT_NEW_PATHNAMES = {
  "consumer-clubs": "/admin/consumer-clubs/new",
  "municipality-clubs": "/admin/municipality-clubs/new",
  camps: "/admin/camps/new",
  events: "/admin/events/new",
  trials: "/admin/trials/new",
} as const satisfies Record<AdminProductSlug, string>;

/** Centralized route paths — import and reference instead of hardcoding string literals. */
export const ROUTES = {
  home: "/",
  shop: "/shop",
  /** Public storefront product-detail URL (`/shop/[id]`, any product type). */
  shopProduct: publicProductHref,
  /** The string form, for absolute URLs built server-side (Stripe, email). */
  shopProductPath: (productId: string) => `/shop/${productId}`,
  /**
   * Post-signup confirmation page, keyed by the seat or waitlist entry the
   * signup already made — free events, municipality registrations, and
   * waitlist joins. The
   * static `/shop/confirmation` segment outranks the `/shop/[id]` dynamic
   * route in the App Router, so the opaque product ids it serves never collide.
   */
  shopConfirmation: (seatOrWaitlistEntryId: string) =>
    ({
      pathname: "/shop/confirmation",
      query: { p: seatOrWaitlistEntryId },
    }) as const,
  /**
   * The same page for a paid signup, keyed by the Stripe Checkout Session
   * instead. A paid seat starts only once payment is confirmed, so there is no
   * seat id to put in `success_url` at the moment the session is built — the
   * session id is the only handle that exists then, and the page resolves it
   * back to the seat. Build the `success_url` with Stripe's
   * literal `{CHECKOUT_SESSION_ID}` placeholder, which Stripe substitutes on
   * redirect.
   */
  shopPaidConfirmation: (sessionId: string) =>
    `/shop/confirmation?session_id=${sessionId}`,
  /** "Back to listing" URL — `/shop` with the type's category pre-selected. */
  shopBrowse: shopBrowseHref,
  docs: "/docs",
  login: "/login",
  register: "/register",
  /** Public gedu self-registration page (the gedu analogue of /register). */
  registerGedu: "/register-gedu",
  /**
   * Where a provider sign-in that found no account creates one, signed out:
   * the OAuth callback hands it the pending sign-up cookie instead of a
   * session. An auth route, so a signed-in visitor is sent to their dashboard.
   */
  signUp: "/sign-up",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
  // Landing page for the parent-PIN reset email link. Public (no session): the
  // user arrives from their inbox carrying a standalone signed token in a
  // `?token=` query param (NOT a Supabase recovery hash like resetPassword). The
  // token is single-use — bound to the current PIN hash; see pin-session.ts.
  resetPin: "/reset-pin",
  /**
   * Landing page for the email-verification link. Public and session-agnostic:
   * the signed `?token=` carried from the recipient's inbox IS the
   * authorization, so the page must render the same for a signed-in reader, a
   * signed-out one, and a locked parent (it is PIN-exempt in the proxy for
   * exactly that reason — a parent clicking the link on their phone would
   * otherwise be bounced to the PIN pad and never verify).
   */
  verifyEmail: "/verify-email",
  /**
   * Landing page for the seat-offer email link. Public and session-agnostic for
   * the same reason `verifyEmail` is, with one extra: the person clicking is a
   * parent on a family device, so they may well be signed in as their own
   * child. The signed `?token=` names the offer and IS the authorization, and
   * an auth-gated route would bounce that reader somewhere before the token was
   * ever read.
   *
   * Unlike `verifyEmail`, nothing here acts on the GET. Accepting a seat is not
   * idempotent and it grants something, so the page only renders and the two
   * answers are POSTs behind buttons — an inbox scanner following the link must
   * never take a seat on a family's behalf.
   */
  seatOffer: "/seat-offer",
  /**
   * Landing page for the emailed cancel link, keyed by the enrollment it
   * cancels. Not public: it requires sign-in as the parent who holds the
   * enrollment, and the parent PIN (it is not PIN-exempt in the proxy). It sits
   * outside the role prefixes on purpose, so a parent signed in as their own
   * child reaches it — and is asked to switch back — rather than being bounced
   * to the child's dashboard. The id is in the path, not the query, because the
   * proxy's login and unlock bounces keep only the pathname.
   *
   * Nothing happens on the GET; cancelling is a POST behind a button.
   */
  cancelEnrollment: (enrollmentId: string) =>
    ({ pathname: "/cancel/[id]", params: { id: enrollmentId } }) as const,
  /** The string form, for the absolute URL synced to Klaviyo. */
  cancelEnrollmentPath: (enrollmentId: string) => `/cancel/${enrollmentId}`,
  selectProfile: "/select-profile",
  /**
   * Where Supabase Auth's OAuth server sends an admin to approve an AI app
   * connecting to the MCP endpoint, carrying `?authorization_id=`. The path is
   * fixed by `[auth.oauth_server]` in `supabase/config.toml` (and the hosted
   * projects' Auth settings), so it is not translated. Public to the proxy,
   * because the proxy's login bounce keeps only the pathname and would drop the
   * id; the page gates itself.
   */
  oauthConsent: "/oauth/consent",
  /**
   * Where the Discord bot's `/link` reply sends a Gedu or an admin to link
   * their Discord account, carrying the one-time `?token=`. Public to the proxy
   * for the same reason as `oauthConsent`: its login bounce would drop the
   * token. The page gates itself, and only its button spends the token.
   */
  linkDiscord: "/link-discord",
  /**
   * Where the Slack app's link command sends an admin to link their Slack
   * account, carrying the one-time `?token=`. Public to the proxy for the same
   * reason as `linkDiscord`; the page gates itself to admins, and only its
   * button spends the token.
   */
  linkSlack: "/link-slack",
  /**
   * Public identity page — who School of Gaming is, what Yty is, and the
   * public FAQ. Reached from the header in both auth states: it is the one
   * page carrying this copy, and the home page it used to live on is
   * unreachable for a signed-in reader (the proxy bounces `/` to their
   * dashboard).
   *
   * Deliberately **not** PIN-exempt: a locked customer session meets the
   * parent-PIN pad here exactly as it does at `/shop`.
   */
  about: "/about",
  /**
   * The Library — School of Gaming's articles for parents. Public and
   * promoted (`docs/architecture/site-quality.md`).
   */
  library: "/library",
  /** The index filtered to one category — what a category eyebrow links to. */
  libraryCategory: (category: LibraryCategory) =>
    ({ pathname: "/library", query: { category } }) as const,
  /**
   * One published article, at either of its two addresses: its id, which
   * resolves in every locale, or the slug of its title in the locale's own
   * version, which is the one to share and the canonical. Build the segment
   * with the Library's address helpers (`src/components/library/`), which
   * know when an older article's title takes the slug first.
   */
  libraryArticle: (idOrSlug: string) =>
    ({ pathname: "/library/[idOrSlug]", params: { idOrSlug } }) as const,
  /**
   * An article's saved working copy as a parent would meet it if it were
   * published now, in the public chrome — what the editor's Preview opens.
   * Admin-only, though it sits under the page it previews: the proxy gates it
   * on the admin role, and the page answers not-found to anyone else.
   */
  libraryArticlePreview: (id: string) =>
    ({ pathname: "/library/[idOrSlug]/preview", params: { idOrSlug: id } }) as const,
  /**
   * The landing pages' index — every live landing page, listed. Public and
   * promoted (`docs/architecture/site-quality.md`).
   */
  discover: "/discover",
  /**
   * A live landing page, at either of its two addresses: its id, which
   * resolves in every locale, or the slug its version in the locale stores,
   * which is the one to share and the canonical. Public and promoted
   * (`docs/architecture/site-quality.md`). Build the segment with the address
   * helpers in `src/components/landing-pages/`, which know which address a
   * locale has.
   */
  landingPage: (idOrSlug: string) =>
    ({ pathname: "/discover/[idOrSlug]", params: { idOrSlug } }) as const,
  /**
   * The string form of a landing page's id address, which resolves in every
   * locale — for a path stated server-side, such as an advertising report's.
   */
  landingPageIdPath: (id: string) => `/discover/${id}`,
  /**
   * A landing page's saved working copy as a reader would meet it if it were
   * published now — what the admin status page's and the MCP tools' preview
   * links open. Admin-only, gated like the Library article preview.
   */
  landingPagePreview: (id: string) =>
    ({ pathname: "/discover/[idOrSlug]/preview", params: { idOrSlug: id } }) as const,
  /**
   * The Team — every public profile, leadership first, then the Game
   * Educators. Public and promoted (`docs/architecture/site-quality.md`).
   */
  team: "/team",
  /**
   * One person's public profile, at either of their two addresses: their id,
   * or the slug of their first name and nickname, which is the one to share
   * and the canonical. Build the segment with `teamMemberAddress`, which knows
   * when a person's slug is taken by an older profile.
   */
  teamMember: (idOrSlug: string) =>
    ({ pathname: "/team/[idOrSlug]", params: { idOrSlug } }) as const,
  /** Public municipality-club discovery page — list + search of Finnish municipalities. */
  schools: "/schools",
  /**
   * Per-municipality schools page, keyed by a name slug (`municipalitySlug`),
   * e.g. `/schools/helsinki`. Resolves the canonical and every alternate-locale
   * slug back to the same municipality (see `findMunicipalityBySlug`).
   */
  schoolMunicipality: (slug: string) =>
    ({
      pathname: "/schools/[municipalityName]",
      params: { municipalityName: slug },
    }) as const,
  /**
   * A municipality club's detail page reached from its `/schools/<slug>`
   * listing — same detail UI as `/shop/[id]`, but nested under the slug so the
   * back link can return to that municipality. Build the href with the slug the
   * user is currently on (the URL param), not the canonical one, so the child
   * URL stays in the same slug namespace as its parent.
   */
  /**
   * The string form. The one consumer is the admin panel's shareable public
   * URL, which is copied out of the product and sent to a family — so it stays
   * a **bare** path deliberately: prefixed with the admin's own locale it would
   * pin their language onto whoever opens it, where a bare path runs the
   * recipient's own ladder.
   */
  schoolMunicipalityProductPath: (slug: string, productId: string) =>
    `/schools/${slug}/${productId}`,
  schoolMunicipalityProduct: (slug: string, productId: string) =>
    ({
      pathname: "/schools/[municipalityName]/[id]",
      params: { municipalityName: slug, id: productId },
    }) as const,
  /**
   * Public landing page for the Roblox Studio programme — run with our partner
   * Lynx Educate, in collaboration with Roblox — running in France. Placeholder
   * content while the programme is being finalised: reachable by anyone who has
   * the URL (so it can be shared with Lynx and Roblox) but deliberately
   * undiscoverable — no nav link, excluded from the
   * sitemap, and noindex via its own metadata. NOT disallowed in robots.txt,
   * on purpose: a disallowed URL is never crawled, so the noindex tag would
   * never be read and the bare URL could still be indexed off an external
   * link (the page's own metadata comment explains the same). Flip the nav,
   * sitemap and noindex together when the content is ready to be found.
   *
   * `/roblox` shows the in-person events; the two pages below are the same page
   * for the online events and for every event, sharing this posture exactly.
   * Those two carry translated slugs; these are their internal paths.
   */
  roblox: "/roblox",
  robloxOnline: "/roblox-online",
  robloxAll: "/roblox-all",
  /**
   * The Programme's own slice of the storefront, one per programme page: free
   * Roblox Studio products, in that page's format. This is where every
   * "register" / "get started" CTA on a programme page lands — the programme has
   * no storefront of its own, so the shop filtered down to it *is* its
   * catalogue, and one URL is shared by a page's hero, its closing CTA and the
   * link under its events rail so all three promise the same page — the slice
   * the rail itself shows (`programme-filters.ts`).
   *
   * The `topic`, `price` and `format` param names, and their grammar, are the
   * browse-filter hook's (`use-browse-filters.ts`); the values are the
   * `product_topic` enum's own and the price and format rows'. Keep the two in
   * sync — same arrangement as `shopBrowse` and the `category` param above. An
   * unrecognised value there reads as no selection rather than an empty grid,
   * so a stale link degrades to a wider shop rather than to nothing.
   */
  robloxShop: {
    in_person: {
      pathname: "/shop",
      query: { topic: "roblox_studio", price: "free", format: "in_person" },
    },
    online: {
      pathname: "/shop",
      query: { topic: "roblox_studio", price: "free", format: "online" },
    },
    all: {
      pathname: "/shop",
      query: { topic: "roblox_studio", price: "free" },
    },
  },
  /**
   * The parent-facing half of the same slice — free products whose audience is
   * parents rather than their teens, which is what the programme's
   * digital-safety sessions for parents are. Deliberately not topic-filtered:
   * a parent session is about online safety, not about Roblox Studio.
   */
  robloxParentSessions: {
    pathname: "/shop",
    query: { audience: "parents", price: "free" },
  },
  /**
   * The Programme's own privacy policy, supplementing the platform one at
   * `/privacy`. Shares `/roblox`'s unpublished posture exactly — noindex, no
   * sitemap entry, no nav link — and flips to published in the same change that
   * publishes the programme pages. It is reached from them and from the
   * general privacy policy's section on the Creator Academy, which links it for
   * everything that section does not itself state; being linked from a
   * published page changes nothing about the noindex posture, which is the
   * page's own and not a consequence of who points at it.
   */
  robloxPrivacy: "/roblox/privacy",
  /**
   * The Programme's joint child safeguarding policy, held by Lynx Educate and
   * School of Gaming together. Same posture as `robloxPrivacy` above — noindex,
   * no sitemap entry, no nav link, reachable only from the programme pages — and
   * flips to published in the same change that publishes the programme pages.
   */
  robloxSafeguarding: "/roblox/safeguarding",
  /**
   * The Programme's own terms, supplementing the platform ones at
   * `/terms-and-conditions`. Same posture as `robloxPrivacy` above — noindex,
   * no sitemap entry, no nav link, reachable only from the programme pages — and
   * flips to published in the same change that publishes the programme pages.
   */
  robloxTerms: "/roblox/terms",
  privacy: "/privacy",
  termsAndConditions: "/terms-and-conditions",
  antiBullying: "/anti-bullying-and-discipline",
  /**
   * Every credit the product owes — the data sources behind the location tree
   * and the services that render game-account art. Linked from the footer's
   * legal row and published like the pages beside it (indexed, in the sitemap):
   * it is site-wide compliance, not part of any one programme.
   */
  attributions: "/attributions",
  settings: "/settings",
  /**
   * Where an admin or a Gedu edits their own public team profile. Under
   * settings, beside the account facts the profile shows but does not edit;
   * the proxy lets every signed-in role into `/settings`, so the page itself
   * answers not-found to any other role.
   */
  settingsTeamProfile: "/settings/profile",
  /**
   * Voice rooms. Two shapes share the `/voice` prefix:
   * - `forCode(code)` → `/voice/<code>` — public on-the-fly instant rooms,
   *   share-via-link by design (see src/components/voice/instant/CLAUDE.md).
   * - `groupSession(groupId)` → `/voice/group/<id>` — authenticated group
   *   voice room used by seat-holders (a gamer, or a parent on their own
   *   seat) as participants and gedus/admins as moderators; the page does no
   *   authorization of its own — membership and moderator rights are decided
   *   by `/api/voice/token`. The proxy gates this branch behind auth even
   *   though the rest of `/voice/*` is public — it imports
   *   `groupSessionPrefix` so the carve-out can't drift from the route.
   * `prefix` is the route base used for proxy matching.
   */
  voice: {
    prefix: "/voice",
    forCode: (code: string) =>
      ({ pathname: "/voice/[code]", params: { code } }) as const,
    /** The string form — the shareable room URL a chip copies to the clipboard. */
    forCodePath: (code: string) => `/voice/${code}`,
    groupSessionPrefix: "/voice/group/",
    groupSession: (groupId: string) =>
      ({ pathname: "/voice/group/[id]", params: { id: groupId } }) as const,
  },
  admin: {
    dashboard: "/admin",
    users: "/admin/users",
    user: (id: string) =>
      ({ pathname: "/admin/users/[id]", params: { id } }) as const,
    /** The string form, for absolute URLs built server-side (email). */
    userPath: (id: string) => `/admin/users/${id}`,
    /** An admin editing another admin's or a Gedu's team profile. */
    userTeamProfile: (id: string) =>
      ({ pathname: "/admin/users/[id]/profile", params: { id } }) as const,
    product: adminProductHref,
    /** The string form, for absolute URLs built server-side (email). */
    productPath: adminProductPath,
    /** Every club, camp and event in one list, narrowed by its `type` param. */
    products: "/admin/products",
    /**
     * The product list narrowed to one type (`/admin/products?type=camps`).
     * `carry` is any other query to keep — an old list URL's own filters — and
     * the type is written over whatever `type` it holds.
     */
    productList: (
      productType: ProductType,
      carry: Readonly<Record<string, string | string[] | undefined>> = {},
    ) =>
      ({
        pathname: "/admin/products",
        query: {
          ...definedQuery(carry),
          [PRODUCT_LIST_TYPE_PARAM]: adminProductSlug(productType),
        },
      }) as const,
    /** The create form for a product type (`/admin/camps/new`). */
    productNew: (productType: ProductType) =>
      ADMIN_PRODUCT_NEW_PATHNAMES[adminProductSlug(productType)],
    /** The edit form for one product. */
    productEdit: adminProductEditHref,
    /** The create form, seeded from an existing product. */
    productClone: adminProductCloneHref,
    /** One group's detail page under its product. */
    productGroup: adminProductGroupHref,
    /**
     * The month a municipality is invoiced for: every club it runs, how many
     * sessions each ran, and what that comes to. A read-only report over the
     * municipality clubs, which is why it is a page of its own rather than
     * something under one club — it is about a month, not about one club. It
     * is the first tab of the invoicing hub, where the rail's Invoicing entry
     * opens.
     */
    municipalityInvoicing: "/admin/municipality-invoicing",
    /**
     * The month each gedu invoices School of Gaming for: every session they
     * recorded (a stored session row), in which role, and what that comes to at
     * the product's current fee. The admin's read of every gedu; the gedu's own
     * month is `ROUTES.gedu.invoicing`.
     */
    geduInvoicing: "/admin/gedu-invoicing",
    /**
     * What gamers say about their sessions, over the whole history: the
     * overview, with no lists on it. The lists, the details and the notes hang
     * off it below.
     */
    feedback: "/admin/feedback",
    /** One dimension's list, worst first (`/admin/feedback/gedus`). */
    feedbackList: (dimension: FeedbackRouteList) => ADMIN_FEEDBACK_LIST_PATHNAMES[dimension],
    /** One product's, group's, Gedu's or gamer's feedback. */
    feedbackDetail: (kind: FeedbackRouteKind, id: string) =>
      ({ pathname: ADMIN_FEEDBACK_DETAIL_PATHNAMES[kind], params: { id } }) as const,
    /** Every response, worth reading first. */
    feedbackResponses: "/admin/feedback/responses",
    /** Why parents cancelled, newest first. */
    feedbackLeaving: "/admin/feedback/leaving",
    /**
     * The Fennoa customers a municipality club can be invoiced to — the contract
     * parties the CFO's monthly files are addressed to.
     *
     * A collection of its own rather than a field on a club, because a customer
     * is bought from by several clubs and is not a place: one city can be two
     * customers, and an association can buy clubs running in a municipality it
     * is not. It sits beside the invoicing ledger because that is the page its
     * gaps are reported on.
     */
    invoiceCustomers: "/admin/invoice-customers",
    /** The create form. */
    invoiceCustomerNew: "/admin/invoice-customers/new",
    /**
     * One customer's page, which is its edit form — there is no read-only
     * detail page between the list and the form, because a customer is eight
     * fields and the list already shows the ones that tell two apart.
     */
    invoiceCustomer: (id: string) =>
      ({ pathname: "/admin/invoice-customers/[id]", params: { id } }) as const,
    /**
     * The holiday calendars clubs follow — named lists of breaks whose dates
     * are missing from every following club's plan. A collection of its own
     * because one calendar (a city's school holidays) is followed by many clubs.
     */
    holidayCalendars: "/admin/holiday-calendars",
    /** The create form. */
    holidayCalendarNew: "/admin/holiday-calendars/new",
    /** One calendar: the clubs following it, and its edit form. */
    holidayCalendar: (id: string) =>
      ({ pathname: "/admin/holiday-calendars/[id]", params: { id } }) as const,
    /** The Library's articles, published or not, and where they are written. */
    library: "/admin/library",
    /** The form a new article is written in. */
    libraryArticleNew: "/admin/library/new",
    /** One article's editor, where it is also published. */
    libraryArticle: (id: string) =>
      ({ pathname: "/admin/library/[id]", params: { id } }) as const,
    /** Every testimonial — real words from parents, gamers and gedus. */
    testimonials: "/admin/testimonials",
    /** The form a new testimonial is written in. */
    testimonialNew: "/admin/testimonials/new",
    /** One testimonial's editor. */
    testimonial: (id: string) =>
      ({ pathname: "/admin/testimonials/[id]", params: { id } }) as const,
    /** Every guide — the PDFs landing pages hand out, one file per language. */
    guides: "/admin/guides",
    /** Where a new guide is created with its first file. */
    guideNew: "/admin/guides/new",
    /** One guide: its label, its file in each language, and where it is used. */
    guide: (id: string) => ({ pathname: "/admin/guides/[id]", params: { id } }) as const,
    /**
     * Every spotlight, switched on or not — the notes with a picture appended
     * to every parent's session report email — and where each is switched on and off.
     */
    spotlights: "/admin/spotlights",
    /** The form a new spotlight is written in. */
    spotlightNew: "/admin/spotlights/new",
    /** One spotlight's editor. */
    spotlight: (id: string) =>
      ({ pathname: "/admin/spotlights/[id]", params: { id } }) as const,
    /** Every landing page, live or not. They are written through the MCP server alone. */
    landingPages: "/admin/landing-pages",
    /**
     * One landing page's status: each language's state, its preview and live
     * links, and where the page is published and unpublished.
     */
    landingPage: (id: string) =>
      ({ pathname: "/admin/landing-pages/[id]", params: { id } }) as const,
    /**
     * The site's traffic from Vercel Web Analytics — pageviews and visitors —
     * over a range of UTC days the address names (`?range=30`, or
     * `?from=…&to=…`).
     */
    analytics: "/admin/analytics",
    /**
     * How School of Gaming is doing, by Helsinki month: paying families,
     * recurring revenue, revenue and families by month, and Gedu capacity.
     */
    business: "/admin/business",
    /**
     * The big picture of Sogverse: the vision board an admin is sent to when
     * they ask what the dream is. Static prose and artwork, English only.
     */
    platformVision: "/admin/platform-vision",
    /**
     * Every site on the platform — the `site` rows of the location tree, listed
     * and edited as things in their own right rather than as a field on
     * whichever product happens to run there.
     *
     * Sites are still *created* from a product's site picker and nowhere else,
     * which is why there is no "new site" route here: a site exists to be
     * pointed at, and the flow that needs one is the flow that names it.
     */
    sites: "/admin/sites",
    site: (id: string) =>
      ({ pathname: "/admin/sites/[id]", params: { id } }) as const,
    /**
     * Sessions somebody cannot make, and the offers to stand in — the office's
     * staffing queue, and only that: what has been settled is off it.
     *
     * A page of its own rather than a band on the dashboard: every row is work
     * an admin can finish here and now, and a session nobody has been found for
     * is too easy to scroll past on a board of standing information.
     */
    substitutions: "/admin/substitutions",
    /**
     * Platform-operations tools that belong to no one product — the instant
     * voice room and the Minecraft Education password reset, both shared by
     * admins and certified gedus. The gedu half lives on their dashboard's
     * Tools section rather than at a URL of its own; a gedu has no sidebar to
     * reach one with. `/admin/voice` used to hold the room card and now only
     * redirects here.
     */
    tools: "/admin/tools",
    uiComponents: "/admin/ui-components",
    uiPreviews: "/admin/ui-previews",
    testing: "/admin/testing",
    whatsapp: "/admin/whatsapp",
  },
  customer: {
    dashboard: "/parent",
    /**
     * One child's page under the parent root. There is no `/parent/gamers`
     * index — the parent dashboard is that list — so this is a builder rather
     * than a prefix a call site appends an id to.
     */
    gamer: (gamerId: string) =>
      ({ pathname: "/parent/gamers/[id]", params: { id: gamerId } }) as const,
    // Lock gate: a customer session is redirected here until the parent PIN is
    // entered (see src/proxy.ts and src/services/pin/CLAUDE.md).
    unlock: "/parent/unlock",
    // Authenticated "Change PIN" flow, reached from the settings security card.
    // Gated like the rest of /parent — only an unlocked customer can reach it.
    changePin: "/parent/change-pin",
    /**
     * The parent's page for one of their children's enrollments
     * (`/parent/{clubs,camps,events}/[id]`, the enrollment's id). See
     * `familyEnrollmentHref` for why it is keyed by enrollment.
     */
    enrollment: (productType: ProductType, enrollmentId: string) =>
      familyEnrollmentHref("/parent", productType, enrollmentId),
    /** The string form, for absolute URLs built server-side (email). */
    enrollmentPath: (productType: ProductType, enrollmentId: string) =>
      familyEnrollmentPath("/parent", productType, enrollmentId),
  },
  gamer: {
    dashboard: "/gamer",
    /** The same page in the child's own root — their copy of one enrollment. */
    enrollment: (productType: ProductType, enrollmentId: string) =>
      familyEnrollmentHref("/gamer", productType, enrollmentId),
    /** The string form, for absolute URLs built server-side (email). */
    enrollmentPath: (productType: ProductType, enrollmentId: string) =>
      familyEnrollmentPath("/gamer", productType, enrollmentId),
  },
  gedu: {
    dashboard: "/gedu",
    /** The terms a Game Educator works under, and where they are accepted. */
    contract: "/gedu/contract",
    /** The sessions looking for a stand-in, and the ones this gedu took. */
    substitutions: "/gedu/substitutions",
    /**
     * The month this gedu invoices School of Gaming for — reached from the
     * account menu, which is why it carries its own nav item.
     */
    invoicing: "/gedu/invoicing",
    assignedProduct: geduAssignedProductHref,
    /** The string form, for absolute URLs built server-side (email). */
    assignedProductPath: geduAssignedProductPath,
  },
} as const;
