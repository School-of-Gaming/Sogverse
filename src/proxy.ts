import { createServerClient } from "@supabase/ssr";
import createIntlMiddleware from "next-intl/middleware";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/types/database.types";

import { ROUTES } from "@/lib/constants/routes";
import { LOCALE_COOKIE_NAME } from "@/lib/locale-cookie";
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  matchLocaleFromHeader,
  type SupportedLocale,
} from "@/lib/constants/locales";
import { ROLE_DASHBOARD_PATHS } from "@/lib/constants/roles";
import { routing } from "@/i18n/routing";
import {
  canonicalPathForForeignSlug,
  decodeExternalPathname,
  localizeInternalPath,
  normalizeExternalPath,
} from "@/lib/navigation/locale-path";
import { PIN_COOKIE_NAME, isPinTokenValid } from "@/lib/pin-session";
import { COMPLETE_REGISTRATION_GEDU_QUERY } from "@/lib/navigation/post-auth-redirect";
import { CONSENT_COOKIE_NAME, parseConsentCookie } from "@/lib/consent";
import { AD_SCRIPTS_HEADER, mayCarryAdScripts } from "@/lib/ad-tracking-scope";
import { GOOGLE_COUNTRY_HOSTS } from "@/lib/google-country-hosts";
import {
  UTM_COOKIE_NAME,
  UTM_HEADER,
  attributionCookieAfterLanding,
  readAttributionFromSearchParams,
  serialiseAttribution,
  utmCookieOptions,
} from "@/lib/utm";

/**
 * next-intl's rewrite, composed rather than hand-rolled.
 *
 * Verified against the installed implementation (4.9.x): its `next()` builds
 * the rewrite from `new Headers(request.headers)`, so the nonce this proxy
 * stamps onto the request survives into the SSR pipeline. That is the property
 * the whole composition rests on — a rewrite that dropped it would render every
 * production page with a nonce the pipeline never saw, and `strict-dynamic`
 * would block every script.
 *
 * It never sees a bare path: the ladder below has already redirected those, so
 * next-intl's own redirect-to-prefix cannot fire on a page route. What it is
 * here for is the external → internal rewrite (`/fi/kauppa/x` → `/fi/shop/x`)
 * and the `x-next-intl-locale` header the request config reads.
 */
const intlMiddleware = createIntlMiddleware(routing);

/**
 * Which locale a **bare** path should be served in: the stored preference
 * first, then what the browser asked for, then English. Identical to the ladder
 * the app has always run — `profiles.locale` participates through the cookie
 * the picker and the sign-in flows write, which keeps the SSR path DB-free.
 */
function localeForBarePath(request: NextRequest): SupportedLocale {
  const cookieLocale = request.cookies.get(LOCALE_COOKIE_NAME)?.value;
  if (isSupportedLocale(cookieLocale)) return cookieLocale;
  return (
    matchLocaleFromHeader(request.headers.get("accept-language")) ??
    DEFAULT_LOCALE
  );
}

/**
 * **Not a page route** — outside the intl system entirely, in one predicate
 * both the bare-path ladder and the rewrite read, because a path the ladder
 * 307s and the rewrite then cannot serve is a 404 nobody chose.
 *
 * `/api/*` is the reason the predicate exists: an API response has no locale,
 * and a 307'd `fetch` would break every client-side API call for a
 * non-English user. The other two are files a page happens to request —
 * Vercel's Analytics and Speed Insights scripts, and the `/.well-known/*`
 * documents (Apple/Android app association, `security.txt`) whose URLs are
 * fixed by their own specifications and cannot carry a prefix. The matcher
 * excludes neither, so without this a Finnish visit would ask for
 * `/fi/_vercel/insights/script.js` and get a 404 instead of analytics.
 *
 * A locked customer's PIN gate reads it too: a script tag is not a surface a
 * parent can act through, so bouncing it to the unlock page would only break
 * the page it was requested from.
 */
const NON_PAGE_PREFIXES = ["/api/", "/_vercel/", "/.well-known/"];

function isNonPagePath(pathname: string): boolean {
  return NON_PAGE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

// Paths a LOCKED customer session may still reach (so the parent-PIN gate
// doesn't trap them). `/api/*` is owned by requireRole(); auth routes are the
// sign-in/out flow; the rest are the gate itself, the profile chooser (where
// they can drop to a gamer or choose to enter the PIN), and the landing pages
// an emailed link points at. `verifyEmail` is exempt for the same reason
// `resetPin` is: the signed token in the URL is the authorization, the page
// grants nothing a parent's session would have granted, and bouncing a parent
// who opened their inbox on a locked device to the PIN pad would just lose the
// link.
//
// `resetPassword` and `forgotPassword` are exempt on exactly that reasoning,
// and the "lose the link" half is literal rather than figurative here: the
// bounce below redirects to the unlock gate carrying `?redirect=<pathname>`,
// and a pathname has no query string — so `?token_hash=…` is dropped on the
// way, and entering the PIN then lands the parent on a bare /reset-password
// that can only tell them their link expired. The gate buys nothing in return.
// Both pages are public, so a signed-out visitor walks onto them regardless,
// and the reset is authorized by possession of the mailbox, not by the parent
// session — a locked session reaching them is no more than a locked one
// could already do by signing out first. The settings-page flow makes this the common
// case rather than the edge one: the parent presses the button while unlocked,
// then opens the mail an hour later, or on their phone, where the session has
// re-locked or never existed.
//
// `completeRegistration` is exempt because the account it is for owes its
// registration and so has no PIN yet — the unlock gate would be asking for
// four digits that do not exist. The page creates no PIN; it sends a visitor
// who has already registered on to where their role belongs.
function isPinExemptPath(pathname: string, isAuthRoute: boolean): boolean {
  if (isNonPagePath(pathname) || isAuthRoute) return true;
  const exempt = [
    ROUTES.customer.unlock,
    ROUTES.selectProfile,
    ROUTES.resetPin,
    ROUTES.verifyEmail,
    ROUTES.seatOffer,
    ROUTES.forgotPassword,
    ROUTES.resetPassword,
    ROUTES.completeRegistration,
  ];
  return exempt.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

// Routes that don't require authentication
// resetPassword is public (not an auth route) because the page is reached from
// an emailed link carrying a single-use token, and the person holding that link
// may be in EITHER auth state: signed out because they forgot their password,
// or signed in because they asked for the mail from their own settings page. An
// auth route bounces the signed-in half to their dashboard, which would eat the
// token before the page read it.
// forgotPassword is public for the second half of that same story: when a link
// is expired or already used, the dead-link card sends the visitor here for a
// fresh one, and a signed-in visitor bounced to their dashboard has no way to
// ask for one. The form is harmless with a session — it only mails a link to
// the address typed into it, and the route behind it answers the same 200 to
// everyone regardless.
// ROUTES.voice.prefix is public because instant voice rooms are share-via-link
// by design — see src/components/voice/instant/CLAUDE.md. The authenticated group voice
// room at /voice/group/[id] is carved back out below — it shares the prefix
// but must require a session.
// ROUTES.shop covers the storefront and its product-detail pages (/shop/[id])
// via the prefix match below.
// ROUTES.schools is the public municipality-club discovery page; the prefix
// match also covers the per-municipality pages (/schools/[slug]).
// ROUTES.roblox is the Roblox programme landing page — public so it can be
// shared with Lynx and Roblox, but kept out of robots.txt and the sitemap
// rather than gated. ROUTES.robloxOnline and ROUTES.robloxAll are the same page
// at their own addresses, which the prefix match below does not reach.
// ROUTES.verifyEmail is public rather than an AUTH_ROUTE: an auth route bounces
// a signed-in visitor to their dashboard, and the person clicking a
// verification link is very often already signed in — that bounce would eat the
// token before the page ever read it.
// ROUTES.seatOffer is public on the same reasoning, with one thing more: the
// reader is a parent on a shared family device, so they may be signed in as
// their own child. The signed token in the URL is the authorization, the page
// renders identically in every auth state, and a gate would only cost the link.
// ROUTES.library is the Library index, and its prefix match covers each
// article (/library/[idOrSlug]). The admin's preview beneath an article is held out
// of that match by `isAdminOnlySurface` below.
// ROUTES.team is the Team index, and its prefix match covers each person's
// page at either address (/team/[idOrSlug]).
// ROUTES.discover is the landing pages' index, and its prefix match covers
// each landing page (/discover/[idOrSlug]). The admin's preview beneath a page
// is held out of that match by `isAdminOnlySurface` below.
// ROUTES.oauthConsent is where an AI app sends an admin to approve it, and it
// is listed here only because the login bounce below keeps the pathname alone:
// it would drop `?authorization_id=`, which is the whole of the request. The
// page gates itself — signed out to login with the full path and query, anyone
// but an admin refused — so being public here grants nothing.
// ROUTES.linkDiscord is the same shape: the Discord bot's `/link` reply sends a
// Gedu or an admin there with a one-time `?token=` the login bounce would drop.
// The page gates itself, and spending the token is a role-gated POST.
// ROUTES.linkSlack is the Slack app's twin of it, for admins.
const PUBLIC_ROUTES = [ROUTES.home, ROUTES.shop, ROUTES.schools, ROUTES.about, ROUTES.library, ROUTES.team, ROUTES.discover, ROUTES.privacy, ROUTES.termsAndConditions, ROUTES.antiBullying, ROUTES.attributions, ROUTES.docs, ROUTES.forgotPassword, ROUTES.resetPassword, ROUTES.resetPin, ROUTES.verifyEmail, ROUTES.seatOffer, ROUTES.roblox, ROUTES.robloxOnline, ROUTES.robloxAll, ROUTES.voice.prefix, ROUTES.oauthConsent, ROUTES.linkDiscord, ROUTES.linkSlack];

// The /voice/* prefix is public for instant rooms, but /voice/group/[id] is
// the authenticated group voice room — seat-holders (a gamer, or a parent on
// their own seat) join as participants, gedus and admins as moderators. Every
// signed-in role may load the page; the token endpoint enforces membership and
// decides moderator rights. (A locked customer is still bounced to the PIN
// unlock screen by the parent-PIN gate below, like anywhere else.) We still
// gate at the proxy so unauthenticated visitors get redirected
// to /login instead of landing on a page that can't mint a token. Pulled
// from `ROUTES.voice.groupSessionPrefix` so a rename of the route helper
// stays in sync with the proxy carve-out.
const AUTH_REQUIRED_VOICE_PREFIX = ROUTES.voice.groupSessionPrefix;

// Routes for authentication (login, register, etc.)
const AUTH_ROUTES = [ROUTES.login, ROUTES.register, ROUTES.registerGedu];

// The crawlers that fetch a pasted link to draw its preview card, matched on the
// token each one's User-Agent carries: Slack, WhatsApp, Discord, Telegram, Meta's
// (Facebook and Messenger, and iMessage, which borrows its UA), LinkedIn, X and
// Microsoft Teams. A preview fetched by the sender's own app, as Signal's is,
// arrives as an ordinary browser and cannot be told apart.
const LINK_PREVIEW_CRAWLER =
  /Slackbot|WhatsApp|Discordbot|TelegramBot|facebookexternalhit|Facebot|LinkedInBot|Twitterbot|SkypeUriPreview|MicrosoftPreview/i;

// Pulled from NEXT_PUBLIC_SUPABASE_URL at module load so we don't hardcode the
// project ref in CSP. Falls back to the wildcard host when the env var is
// missing (e.g. early in test setup) — production builds always have it set.
const SUPABASE_HOST = (() => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) return "https://*.supabase.co";
  try {
    return new URL(url).origin;
  } catch {
    return "https://*.supabase.co";
  }
})();
// The same origin with a websocket scheme, for Realtime. Against a hosted
// project both are inside the wildcards below; against a worktree's local stack
// (an http://127.0.0.1 origin) they are the only entries that admit it.
const SUPABASE_WS_HOST = SUPABASE_HOST.replace(/^http/, "ws");

/**
 * The hosts the three approved ad platforms — Google Tag Manager with Google
 * Analytics 4 and Google Ads, Meta's pixel and Reddit's pixel — need to work
 * the way their vendors design them, directive by directive. Only the open
 * policy names any of them (`buildCspHeader`); nothing else the app loads is
 * served from one of these hosts.
 *
 * No production `script-src` entry: `strict-dynamic` trusts a script element
 * created by code that was itself trusted, and every advertising script is
 * inserted that way — the container and Reddit's library by the app's own
 * bundle, Meta's library and Tag Manager's Preview mode by the container — and
 * so is everything those load in turn. Development has no nonce and no
 * `strict-dynamic`, so there the hosts that serve gtm.js, the Preview mode
 * scripts, fbevents.js, pixel.js and Reddit's event setup tool are named.
 *
 * `img-src`, `connect-src`, `frame-src`, `style-src` and `font-src` are not
 * reached by `strict-dynamic`, so these lists are needed in production, and a
 * host missing from one stops that vendor's measurement silently there and
 * nowhere else.
 *
 * Each list follows the vendor's published CSP guidance in the vendor's own
 * pattern form — Google's "Use Tag Manager with a Content Security Policy"
 * (developers.google.com/tag-platform/security/guides/csp), the Content
 * Security Policy section of Meta's advanced pixel docs, and the wildcard
 * option of Reddit's "About the Reddit Pixel" — because a vendor's tag picks
 * among the hosts its pattern covers, and a narrower host chosen here is
 * blocked the day the tag sends somewhere else. A wildcard such as
 * `*.google.com` matches every subdomain at any depth but never the bare
 * domain. A host the vendor does not document is kept only with the reason it
 * is needed written beside it.
 */
const AD_PLATFORM_SOURCES = {
  // Google's script hosts for Tag Manager, its Preview mode and an Ads tag;
  // Meta's connect.facebook.net; Reddit's *.redditstatic.com. ads.reddit.com,
  // which Reddit does not document, serves its point-and-click event setup tool.
  devScript: [
    "https://www.googletagmanager.com",
    "https://tagmanager.google.com",
    "https://www.googleadservices.com",
    "https://www.google.com",
    "https://connect.facebook.net",
    "https://*.redditstatic.com",
    "https://ads.reddit.com",
  ],
  // Tag Manager's Preview mode draws its debug badge and panel with the
  // stylesheets and the font Google serves for it; Reddit's pixel takes its
  // styles from *.redditstatic.com.
  style: [
    "https://www.googletagmanager.com",
    "https://tagmanager.google.com",
    "https://fonts.googleapis.com",
    "https://*.redditstatic.com",
  ],
  font: ["https://fonts.gstatic.com", "data:"],
  // Image beacons, as each vendor documents them:
  // - www.googletagmanager.com: the container's own image transport, and
  //   Preview mode's images with ssl.gstatic.com and www.gstatic.com.
  // - *.google-analytics.com and *.google.com: GA4's collectors and the Ads
  //   endpoints on Google's own domain. *.google.com covers analytics.google.com
  //   and its regional subdomains (region1.analytics.google.com), which GA4
  //   picks for itself, and www.google.com.
  // - *.google.<country TLD>: the analytics tag's audience sync and an Ads
  //   conversion go to the visitor's own country's Google domain. A policy
  //   allows no wildcard on a TLD, so every one is named, from the list
  //   generated out of Google's published file of its domains.
  // - *.g.doubleclick.net (googleads., stats.), www.googleadservices.com and
  //   pagead2.googlesyndication.com: an Ads conversion, remarketing and an
  //   analytics property's advertising features.
  // - td.doubleclick.net, which Google's guidance does not name: the
  //   conversion linker's own host, which it reaches by image, fetch and frame.
  // - www.facebook.com, which Meta's guidance does not name: its pixel reports
  //   by requesting /tr/ as an image.
  // - *.reddit.com: Reddit's pixel reports by requesting alb.reddit.com/rp.gif.
  img: [
    "https://www.googletagmanager.com",
    "https://ssl.gstatic.com",
    "https://www.gstatic.com",
    "https://*.google-analytics.com",
    "https://*.google.com",
    ...GOOGLE_COUNTRY_HOSTS,
    "https://*.g.doubleclick.net",
    "https://www.googleadservices.com",
    "https://pagead2.googlesyndication.com",
    "https://td.doubleclick.net",
    "https://www.facebook.com",
    "https://*.reddit.com",
  ],
  // Fetches and beacons: the same Google patterns as above, whose pings the
  // tag sends by fetch or beacon where the browser offers one, the container
  // fetching its own configuration from www.googletagmanager.com, and
  // ad.doubleclick.net for an Ads conversion. www.facebook.com takes the
  // pixel's events by fetch beside its image beacon. *.reddit.com and
  // *.redditstatic.com are Reddit's: its events to alb.reddit.com, the
  // configuration set in its Events Manager from pixel-config.reddit.com, and
  // its event setup tool talking to ads.reddit.com.
  //
  // The on.aws and cloud.run hosts are Meta's hosted Conversions API for the
  // live pixel ("Conversions API with Meta" in the dataset's settings): once
  // that is switched on in Meta's dashboard, the pixel posts a copy of every
  // event to a server Meta runs for that one dataset, on the on.aws host, and
  // on the cloud.run one when the first fails. They are exact hosts and stay
  // exact: on.aws and cloud.run are public clouds, where a wildcard at any
  // depth would admit anyone's app. Meta picks the hosts, so
  // if the console reports a blocked host of this kind, the current pair is in
  // the pixel's settings file, connect.facebook.net/signals/config/<pixel id>,
  // in its "openbridge" entry, as `endpoint` and `fallbackDomain`.
  connect: [
    "https://www.googletagmanager.com",
    "https://*.google-analytics.com",
    "https://*.google.com",
    ...GOOGLE_COUNTRY_HOSTS,
    "https://*.g.doubleclick.net",
    "https://www.googleadservices.com",
    "https://pagead2.googlesyndication.com",
    "https://ad.doubleclick.net",
    "https://td.doubleclick.net",
    "https://www.facebook.com",
    "https://*.reddit.com",
    "https://*.redditstatic.com",
    "https://od-18c216b54e2045bdbb2d2f70bc4834b0.ecs.us-east-2.on.aws",
    "https://snofje0za8n8.cloud.run",
  ],
  // A conversion linker writes its cookie from a hidden iframe, and a
  // remarketing tag injects one: www.googletagmanager.com is the host Google
  // documents for it, td.doubleclick.net the conversion linker's own.
  // ads.reddit.com, which Reddit does not document, is its event setup tool,
  // which draws itself over the page it is configuring. www.facebook.com,
  // which Meta does not document, is how its pixel reports an event too long
  // for an image address: it posts a form into a hidden iframe on that host,
  // which is every event from a signed-in parent once the tag sends their
  // hashed details (advanced matching).
  frame: [
    "https://www.googletagmanager.com",
    "https://td.doubleclick.net",
    "https://ads.reddit.com",
    "https://www.facebook.com",
  ],
} as const satisfies Record<string, readonly string[]>;

/**
 * Build the Content-Security-Policy header value, in one of two shapes.
 *
 * **Open** (`adScripts`), for a response whose document may load the Tag
 * Manager container: production `script-src` adds `'unsafe-eval'`, which the
 * container's Custom JavaScript variables need, and the other directives name
 * every ad platform host above. **Strict**, for everything else: no
 * `'unsafe-eval'` in production and no ad platform host in the image, connect,
 * frame, style or font lists, so a gamer's, a staff member's or a token page's
 * document can load no image, open no fetch or beacon connection, frame
 * nothing and take no style or font from those hosts, and cannot `eval`. It is
 * not a second gate on script loading: `'strict-dynamic'` lets a script that
 * trusted code inserts load from any host. That gate is the app never
 * inserting the container into such a document.
 *
 * In production, a per-request nonce means only scripts tagged by Next.js's SSR
 * pipeline run, plus what they insert (`'strict-dynamic'`), which blocks
 * injected inline scripts — the main XSS vector CSP exists to stop. In
 * development, both shapes fall back to `'unsafe-inline' 'unsafe-eval'`,
 * because Next.js HMR injects scripts outside the SSR pipeline that cannot
 * receive the nonce.
 *
 * Every host outside the ad platform lists is the app's own and is in both
 * shapes: Supabase, Daily.co (with its bundled Sentry reporting), Stripe,
 * the avatar renders and Vercel's analytics.
 */
function buildCspHeader(nonce: string, adScripts: boolean): string {
  const isProd = process.env.NODE_ENV === "production";
  const ad = (hosts: readonly string[]): string =>
    adScripts ? ` ${hosts.join(" ")}` : "";

  return [
    "default-src 'self'",
    isProd
      ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${adScripts ? " 'unsafe-eval'" : ""}`
      : `script-src 'self' 'unsafe-inline' 'unsafe-eval' https://va.vercel-scripts.com https://c.daily.co${ad(AD_PLATFORM_SOURCES.devScript)}`,
    `style-src 'self' 'unsafe-inline'${ad(AD_PLATFORM_SOURCES.style)}`,
    // mc-heads.net renders the Minecraft skin body, which the shared game-account
    // row derives straight from a username — so it loads anywhere an identity is
    // shown (settings, rosters, the admin panel, the voice room).
    // tr.rbxcdn.com serves the Roblox avatar bust render — the thumbnails API hands back that one
    // host for every completed render, so it is named rather than wildcarded across *.rbxcdn.com.
    `img-src 'self' data: blob: ${SUPABASE_HOST} https://mc-heads.net https://tr.rbxcdn.com${ad(AD_PLATFORM_SOURCES.img)}`,
    `font-src 'self'${ad(AD_PLATFORM_SOURCES.font)}`,
    // wss: Supabase Realtime, Daily.co signaling; sentry: Daily.co's bundled
    // error reporting. Our own server-side conversion reports go to
    // graph.facebook.com and Reddit's API and are named nowhere here: they
    // leave a route handler, not the document.
    `connect-src 'self' ${SUPABASE_HOST} ${SUPABASE_WS_HOST} https://*.supabase.co wss://*.supabase.co https://*.daily.co wss://*.daily.co https://*.ingest.sentry.io${ad(AD_PLATFORM_SOURCES.connect)}`,
    `frame-src 'self' https://*.daily.co https://*.stripe.com${ad(AD_PLATFORM_SOURCES.frame)}`,
    // blob: workers used by Daily.co for WebRTC media processing
    "worker-src 'self' blob:",
    "frame-ancestors 'self'",
  ].join("; ");
}

export async function proxy(request: NextRequest) {
  // Generate a per-request nonce for CSP. Setting it on the request headers
  // lets Next.js's SSR pipeline read the nonce and apply it to every <script>
  // tag it renders (including next/script components like SpeedInsights).
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  // The strict policy until this request is known to be one whose document may
  // load the ad scripts — which takes the role, so it is decided further down,
  // once the role is settled. Every response built before then carries this
  // one, and every one built after reads the variable again.
  let cspHeader = buildCspHeader(nonce, false);

  request.headers.set("x-nonce", nonce);
  // The forwarded request always carries the strict shape, even where the
  // response is given the open one. Next.js reads one thing from the request's
  // policy, the script nonce, and both shapes carry the same nonce, so the open
  // shape's host lists would only lengthen an internal header nothing reads.
  request.headers.set("Content-Security-Policy", cspHeader);
  // The root layout reads this header to decide whether the document may ever
  // load the Tag Manager container, so only this proxy may set it: a header the
  // browser sent itself is deleted here, above every branch, and set again
  // only where the policy is opened.
  request.headers.delete(AD_SCRIPTS_HEADER);

  // UTM attribution: `utm_source` / `utm_medium` / `utm_campaign` /
  // `utm_content` / `utm_term` on the landing URL, with Meta's `fbclid` and
  // Reddit's `rdt_cid` beside them, each stamped with this request's time as its
  // landing time, sanitised here and handed
  // to the root layout, which seeds them into a client context provider for
  // the consent banner, and kept in the attribution cookie when this request
  // already carries marketing consent (`keepAttribution` below). See
  // src/lib/utm.ts for the constraints this feature is built to — including
  // why reading the query string here is itself the moment ePrivacy
  // engages, whatever we do with the value afterwards.
  //
  // **Delete unconditionally, then set conditionally.** A browser can send its
  // own `x-utm:` header, and an incoming request header reaches the layout
  // untouched on any request the proxy does not overwrite it on — so a bare
  // conditional `set` would leave a forgeable path. The harm is small (anyone
  // can type `?utm_campaign=` themselves, and the layout and the
  // profile-creation trigger both re-sanitise regardless), but this is the
  // difference between "the value always came through our own sanitiser" being
  // true and merely being intended.
  //
  // **A value over the byte budget is dropped, not truncated**, and the budget
  // lives in the module with the rest of the rules — `serialiseAttribution`
  // answers null for a tag past `UTM_HEADER_MAX_LENGTH`, so it arrives here as
  // the same "nothing to send" the no-attribution case produces and needs no
  // branch of its own (a click id that does not fit beside the tag is dropped
  // there too, alone).
  // The point of enforcing it at all is that a header a stranger controls
  // through the query string must not be able to push a request past a hop's
  // own per-header ceiling: that turns into a 502 nobody chose, where dropping
  // the attribution costs one visit's marketing data. The cookie has a budget of
  // its own, which `attributionCookieAfterLanding` answers null past in the same
  // way, and a null leaves any cookie already there as it is. That function also
  // merges the landing into the cookie this request carried, part by part — a
  // landing replaces only the tag or the click ids it carries.
  //
  // This runs above every branch and early return, like the two sets above, so
  // no path bypasses it. The repeated-param rule and the sanitiser both live in
  // the module, so this file holds no copy of either.
  request.headers.delete(UTM_HEADER);
  const landedAt = Date.now();
  const landing = readAttributionFromSearchParams(request.nextUrl.searchParams, landedAt);
  const utm = serialiseAttribution(landing);
  if (utm !== null) {
    request.headers.set(UTM_HEADER, utm);
  }
  const attributionToKeep =
    parseConsentCookie(request.cookies.get(CONSENT_COOKIE_NAME)?.value)?.marketing === true
      ? attributionCookieAfterLanding(request.headers.get("cookie"), landing, landedAt)
      : null;

  // The URL as the visitor typed it: locale-prefixed, with that locale's slug.
  // Only two things use it — the bare-path ladder below, and the `?redirect=`
  // values a bounce carries, which must return the reader to the localized page
  // they were actually on rather than to its English internal twin.
  const externalPathname = request.nextUrl.pathname;

  // **A pathname this proxy cannot read is refused, not guessed at.** Next
  // hands the path still percent-encoded and next-intl opens by decoding it,
  // so every check below runs on the decoded form (the normalizer does it) —
  // and when the decode is impossible, next-intl forwards to Next.js for a
  // 400. Mirroring that here keeps the two ends agreeing on the one case where
  // there is no string to agree on: the alternative is gating a raw path the
  // rewrite would have read differently.
  if (decodeExternalPathname(externalPathname) === null) {
    const malformed = new NextResponse(null, { status: 400 });
    malformed.headers.set("Content-Security-Policy", cspHeader);
    return malformed;
  }

  // Not a page route (`/api/*`, `/_vercel/*`, `/.well-known/*`): no locale
  // prefix, no rewrite, no ladder — see the predicate.
  const isNonPage = isNonPagePath(externalPathname);

  let supabaseResponse = NextResponse.next({
    request,
  });
  supabaseResponse.headers.set("Content-Security-Policy", cspHeader);

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          // Re-apply CSP after Supabase cookie handling recreates the response
          supabaseResponse.headers.set("Content-Security-Policy", cspHeader);
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Verify (and refresh, if near expiry) the session — must happen before any
  // other logic. getClaims() verifies the JWT locally against the project's
  // ES256 JWKS, so there's no GoTrue round-trip on the hot path. The
  // getSession() it calls internally still refreshes the token when it's within
  // the expiry margin — writing new cookies via the handler above — so the
  // proxy remains the single token-refresh point. See docs/architecture/performance.md.
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims.sub ?? null;
  const sessionId = claimsData?.claims.session_id ?? null;

  // Resolved further down, once the ladder has run; declared here because
  // `keepAttribution` reads it from every response.
  let userRole: Database["public"]["Enums"]["user_role"] | null = null;

  // Helper: keep the landing link's tag on the response actually being
  // returned. `setAll` above replaces `supabaseResponse`, so it is set here, on
  // the final response, and `redirect` and `proceed` both call this: a bounce
  // such as the home page's or the PIN gate's drops the query, and this is the
  // tag's only chance to be kept. The two responses that skip it serve no page.
  //
  // **Never for a signed-in gamer, nor for a session whose role is not known**,
  // the same doubt the advertising gates resolve the same way. A redirect ahead
  // of the role lookup therefore writes nothing for a signed-in visitor, which
  // costs nothing: the bare-path and foreign-slug redirects keep the query, so
  // the next hop writes it with the role in hand.
  function keepAttribution(response: NextResponse) {
    if (attributionToKeep === null) return;
    if (userId !== null && (userRole === null || userRole === "gamer")) return;
    response.cookies.set(UTM_COOKIE_NAME, attributionToKeep, utmCookieOptions());
  }

  // Helper: create a redirect that preserves refreshed auth cookies and CSP.
  //
  // **The whole cookie, attributes included.** `set(name, value)` writes a
  // cookie with none of the ones Supabase chose — no `Max-Age`, no `Secure`,
  // no `HttpOnly`, no `SameSite`, and above all no `Path`, which then defaults
  // to the request's own directory. Every page URL carries a locale now, so
  // that directory is `/fi`, and a refreshed session would be re-issued as a
  // second, locale-scoped, script-readable cookie shadowing the real one.
  function redirect(url: URL) {
    const redirectResponse = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie);
    });
    keepAttribution(redirectResponse);
    redirectResponse.headers.set("Content-Security-Policy", cspHeader);
    return redirectResponse;
  }

  // Helper: the pass-through response. Every page route goes through
  // next-intl's rewrite so the `[locale]` tree is what actually renders, and
  // both things this proxy owns — the refreshed auth cookies and the CSP whose
  // nonce the SSR pipeline is about to use — are re-applied to whatever
  // response shape comes back. Cookies are copied whole, for the reason given
  // on `redirect` above.
  function proceed() {
    if (isNonPage) return supabaseResponse;
    const intlResponse = intlMiddleware(request);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      intlResponse.cookies.set(cookie);
    });
    keepAttribution(intlResponse);
    intlResponse.headers.set("Content-Security-Policy", cspHeader);
    return intlResponse;
  }

  // --- The bare-path locale ladder ------------------------------------------
  //
  // A bare path is never a page: it is the detector. It runs here — after the
  // claims/refresh step, so a refreshed cookie is never dropped, and before
  // every PIN/auth/role gate below, so each of those fires on an
  // already-localized request and its own bounce is already in the right
  // language. The extra hop is paid only on bare entry; once inside, wrapped
  // links emit prefixed hrefs.
  //
  // A path matching no route template is prefixed anyway, so a Finnish visitor
  // gets a Finnish 404 rather than an English one.
  const {
    locale: urlLocale,
    pathname,
    template,
  } = normalizeExternalPath(externalPathname);
  if (!isNonPage && urlLocale === null) {
    const target = new URL(
      localizeInternalPath(pathname, localeForBarePath(request)),
      request.url,
    );
    target.search = request.nextUrl.search;
    return redirect(target);
  }

  // --- A slug this locale does not serve -------------------------------------
  //
  // `/sv/kauppa` is the Finnish slug under the Swedish prefix. It normalizes to
  // `/kauppa`, which matches no route at all — so without this branch the
  // request's fate depended on who was asking: an anonymous reader failed the
  // public-route list and was bounced to login, while a signed-in one reached
  // the rewrite, where next-intl redirected them to `/sv/butik`. One URL, two
  // behaviours, and the anonymous half is the one that reads as a broken site.
  //
  // So the redirect is issued here instead, ahead of every gate, in the
  // locale the URL itself named. Only a translated public route can ever be
  // this shape — dashboards, auth and settings declare one slug for all
  // locales — so this can never stand in front of a gate.
  const foreignSlugTarget =
    template === null ? canonicalPathForForeignSlug(externalPathname) : null;
  if (foreignSlugTarget !== null) {
    const target = new URL(foreignSlugTarget, request.url);
    target.search = request.nextUrl.search;
    return redirect(target);
  }

  // Every check below matches the **internal** pathname — locale prefix
  // stripped, slug untranslated. Unstripped, `/fi/admin` sails past the
  // `/admin` role gate; untranslated, `/fr/boutique` never matches the
  // public-route list.
  const requestLocale = urlLocale ?? DEFAULT_LOCALE;

  // A proxy-issued bounce stays in the locale the request was made in —
  // otherwise every bounce costs a second hop back through the ladder.
  function localizedUrl(internalPath: string): URL {
    return new URL(
      localizeInternalPath(internalPath, requestLocale),
      request.url,
    );
  }

  // The admin-only pages that live outside `/admin`: the preview scenes, and
  // the previews of a Library article's and a landing page's saved working
  // copy. The article preview sits under the public `/library/[idOrSlug]` it
  // previews, so it is matched by its own template and held out of the
  // public-route list below, whose `/library` prefix match would otherwise
  // reach it.
  const isAdminOnlySurface =
    pathname.startsWith("/preview/") ||
    template === "/library/[idOrSlug]/preview" ||
    template === "/discover/[idOrSlug]/preview";

  // Check if route is public. A non-page path always passes (an API handler
  // owns its own auth; a `/_vercel/*` or `/.well-known/*` file has none).
  // The /voice/group/[id] branch is excluded so its public-prefix match here
  // can't shadow the authenticated-route handling below.
  const isPublicRoute =
    isNonPagePath(pathname) ||
    (!pathname.startsWith(AUTH_REQUIRED_VOICE_PREFIX) &&
      !isAdminOnlySurface &&
      PUBLIC_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`)));

  // Check if route is for authentication
  const isAuthRoute = AUTH_ROUTES.some((route) => pathname.startsWith(route));

  // Resolve the caller's role once (when authenticated) and reuse it for every
  // routing decision below. A valid PIN-unlock cookie is itself proof of a
  // verified customer, so it lets us skip the profile lookup entirely — that's
  // the short-circuit that keeps logged-out and already-unlocked traffic on
  // public pages (e.g. /shop) from paying for a query.
  //
  // Note this treats cookie validity as proof of *current* customer role, not
  // just unlock state — the token is an unforgeable HMAC over (userId,
  // session_id), so only a genuine customer who unlocked THIS session could hold
  // it. Not a security concern: the worst a stale cookie buys is acting as the
  // account it was already minted for. The one theoretical gap is a mid-session
  // role change (customer → gedu) leaving the old cookie treating them as a
  // customer until re-login — and we treat role changes as a thing that doesn't
  // happen mid-session. Privileged routes (`/admin`) are role-gated below
  // regardless, so this never grants access the role itself wouldn't.
  if (userId) {
    const pinVerified =
      sessionId !== null &&
      (await isPinTokenValid(request.cookies.get(PIN_COOKIE_NAME)?.value, userId, sessionId));

    if (pinVerified) {
      userRole = "customer";
    } else {
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("role, registration_completed_at")
        .eq("id", userId)
        .single();
      if (!profileError) userRole = profile.role;

      // Registration gate: an account created through Google owes its name,
      // the terms and the consents until the finish page has them, and it is
      // sent there from every protected page. Only a customer can owe — every
      // account is born one, and completing is what promotes a gedu. The
      // unlock-cookie short-circuit above never skips an owing session, and
      // that holds because the API refuses to mint one: requireRole answers
      // an owing customer REGISTRATION_REQUIRED on every route but the two
      // that finish the registration, the PIN routes included, so no unlock
      // cookie can exist before the stamp does. An owing account has no PIN,
      // which is why this runs instead of the PIN gate rather than after it.
      // Public pages stay readable, because the finish page links to the terms
      // it asks them to accept; `/api/*` is public here, so the sign-out form
      // and the completion routes are never caught.
      const registrationOwed =
        !profileError &&
        profile.role === "customer" &&
        profile.registration_completed_at === null;

      if (registrationOwed) {
        if (!isPublicRoute && pathname !== ROUTES.completeRegistration) {
          const finishUrl = localizedUrl(ROUTES.completeRegistration);
          // Bounced off the Gedu register page (its Google button pressed a
          // second time): the Gedu form, said on the address as well as in
          // the intent cookie the callback set.
          if (pathname === ROUTES.registerGedu) {
            for (const [key, value] of Object.entries(COMPLETE_REGISTRATION_GEDU_QUERY)) {
              finishUrl.searchParams.set(key, value);
            }
          }
          return redirect(finishUrl);
        }
      } else if (userRole === "customer" && !isPinExemptPath(pathname, isAuthRoute)) {
        // Parent-PIN gate: a locked customer session may not act as the parent
        // ANYWHERE — including public pages like /shop — so this runs before the
        // public-route early return. The boundary is the session's state, not the
        // route. API routes are gated separately in requireRole().
        const unlockUrl = localizedUrl(ROUTES.customer.unlock);
        // The **raw external** path — what was in the address bar — so a parent
        // bounced off `/fi/kauppa` returns to `/fi/kauppa`, not to English
        // `/shop`. Consumers that match this value against route shapes
        // normalize it themselves.
        unlockUrl.searchParams.set("redirect", externalPathname);
        return redirect(unlockUrl);
      }
    }
  }

  // The role is settled here for every request that is still going, so this is
  // where the policy's shape is chosen. Consent plays no part: a visitor can
  // accept the banner inside a document whose policy was already issued, and
  // the container then loads in that same document, so the open shape goes to
  // every document that could come to load it — by role and page. The raw
  // pathname and query are what the rule reads, locale prefix included, so a
  // sign-in bounce off a token page stays strict through its `?redirect=`.
  // Only the response's policy opens: the forwarded request keeps the strict
  // shape set above, which is all the SSR pipeline needs for the nonce.
  //
  // A response the browser fetched for a script — the router's in-app
  // navigations and prefetches — keeps the strict policy: a policy governs the
  // document it is delivered with, never the document that called `fetch()`,
  // so the open shape's long host lists would be sent there for nothing.
  // `Sec-Fetch-Dest` is the browser's own statement of what the response is
  // for, and only its `empty` value marks a fetch; a request without the header
  // (plain-HTTP origins, older Safari) is treated as a document. The ad-scripts
  // header is set either way, because a flight render of the root layout must
  // be told what a document render of the same page is told.
  const isDeclaredFetch = request.headers.get("sec-fetch-dest") === "empty";
  if (
    mayCarryAdScripts(
      { signedIn: userId !== null, role: userRole },
      externalPathname,
      request.nextUrl.search,
    )
  ) {
    if (!isDeclaredFetch) {
      cspHeader = buildCspHeader(nonce, true);
    }
    request.headers.set(AD_SCRIPTS_HEADER, "1");
  }

  // Logged-in users on auth routes go to their dashboard.
  if (userId && isAuthRoute && userRole) {
    return redirect(localizedUrl(ROLE_DASHBOARD_PATHS[userRole]));
  }

  // Signed-in users visiting the home page get bounced to their dashboard, so
  // the home page isn't a dead-end once you're logged in. Mirrors the SOG-logo
  // behavior, which links to the dashboard for every role.
  if (userId && userRole && pathname === ROUTES.home) {
    return redirect(localizedUrl(ROLE_DASHBOARD_PATHS[userRole]));
  }

  // If public route or auth route, allow access
  if (isPublicRoute || isAuthRoute) {
    return proceed();
  }

  // For protected routes, require authentication
  if (!userId) {
    // A link-preview crawler gets a 404 rather than the login bounce: followed,
    // the bounce previews every gated link as the sign-in page's card, and with
    // nothing to fetch the app draws no card at all. These paths are already
    // disallowed to crawlers in robots.txt, which Slack at least does not honour
    // across the redirect; a human still gets the bounce with `?redirect=`.
    if (LINK_PREVIEW_CRAWLER.test(request.headers.get("user-agent") ?? "")) {
      const notFound = new NextResponse(null, { status: 404 });
      notFound.headers.set("Content-Security-Policy", cspHeader);
      return notFound;
    }
    const loginUrl = localizedUrl(ROUTES.login);
    loginUrl.searchParams.set("redirect", externalPathname);
    return redirect(loginUrl);
  }

  // Protected route but the role lookup failed → bounce to login.
  if (!userRole) {
    return redirect(localizedUrl(ROUTES.login));
  }

  // /settings is shared across roles — accessible to any authenticated user.
  if (pathname.startsWith(ROUTES.settings)) {
    return proceed();
  }

  // /preview/* are admin-only mock surfaces indexed on /admin/ui-previews:
  // full pages rendered from fixtures, each composing the chrome of the role
  // whose page it mocks. The Library article and landing page previews are
  // the same kind of page over a real, unpublished working copy. Only admins
  // should be able to reach any of them. Non-admins bounce to their own
  // dashboard; unauthenticated users were already redirected to /login above.
  // The prefix match covers every future scene.
  if (isAdminOnlySurface && userRole !== "admin") {
    return redirect(localizedUrl(ROLE_DASHBOARD_PATHS[userRole]));
  }

  // Check if user has access to the requested route
  for (const [role, basePath] of Object.entries(ROLE_DASHBOARD_PATHS)) {
    if (pathname.startsWith(basePath)) {
      if (role !== userRole) {
        const correctDashboard = ROLE_DASHBOARD_PATHS[userRole];
        return redirect(localizedUrl(correctDashboard));
      }
      break;
    }
  }

  return proceed();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder files
     * - Next.js metadata file conventions (opengraph-image, sitemap.xml, robots.txt)
     * - llms.txt — a route handler, not a file convention, but the same shape:
     *   a bare public URL answered from the deployed catalog and marked
     *   publicly cacheable, so it is excluded for the reason spelled out below
     * - indexnow-key.txt — the IndexNow key file, a bare root URL by the
     *   protocol, rewritten to its route in next.config.ts; it carries no
     *   locale, and the proxy has nothing to do for it
     * - api/locations/search — see below, this one is load-bearing
     * - api/team/photos/ — the public team page's photos, marked publicly
     *   cacheable for the same reason as the location search
     * - media/ — the public folder's video, which next.config.ts serves
     *   `immutable`, so it is public cacheable output the rule below binds.
     *   Excluded by prefix rather than by extension so the rule holds for
     *   every file type kept there; without it, a `/media/*.mp4` is
     *   locale-redirected to a page that does not exist
     *
     * **Rule: a route whose response is marked publicly cacheable must not pass
     * through here.** This proxy refreshes a near-expiry session and writes the
     * new auth cookies onto whatever response it is handling. The location
     * search route answers with `s-maxage=300` because its body depends only on
     * the URL — but if the proxy attached a `Set-Cookie` to that same response,
     * a shared cache holding it would hand one signed-in user's refreshed
     * session to every anonymous requester of that URL. Concretely: a gedu
     * whose token is inside the refresh margin types in the coverage picker,
     * and the reply carries both their cookies and permission to cache.
     *
     * Vercel declines to cache a response carrying `Set-Cookie`, so this has
     * never been reachable in production — but that is one vendor's behaviour
     * standing between us and session disclosure, not a decision this repo
     * made. Excluding the path makes it ours. The route needs nothing from the
     * proxy anyway: it reads no cookies and builds its own anonymous client.
     */
    "/((?!_next/static|_next/image|favicon.ico|opengraph-image|sitemap\\.xml|robots\\.txt|llms\\.txt|indexnow-key\\.txt|api/locations/search|api/team/photos/|media/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
