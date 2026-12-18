import { ROUTES } from "@/lib/constants/routes";

/**
 * The pages a signed-out visitor may open: the proxy lets them through without
 * a session, and the ad-tracking scope reads the same list to tell a sign-in
 * page returning to a public page from one returning to a page behind the
 * sign-in. One list, so the two can never disagree about which is which.
 *
 * Every entry also covers the paths beneath it (`/shop` covers `/shop/[id]`).
 * The reasons behind the less obvious entries:
 *
 * - `resetPassword` is reached from an emailed link carrying a single-use
 *   token, and the person holding it may be in either auth state: signed out
 *   because they forgot their password, or signed in because they asked for
 *   the mail from their own settings page. An auth route would bounce the
 *   signed-in half to their dashboard, eating the token before the page read
 *   it.
 * - `forgotPassword` is the second half of that story: an expired or used
 *   link's card sends the visitor here for a fresh one, and a signed-in
 *   visitor bounced to their dashboard would have no way to ask. The form is
 *   harmless with a session — it only mails a link to the address typed into
 *   it, and its route answers everyone the same 200.
 * - `verifyEmail` is public rather than an auth route for the same reason as
 *   `resetPassword`: the person clicking a verification link is very often
 *   signed in already.
 * - `seatOffer` likewise, with one thing more: the reader is a parent on a
 *   shared family device, possibly signed in as their own child. The signed
 *   token in the URL is the authorization, the page renders identically in
 *   every auth state, and a gate would only cost the link.
 * - `voice.prefix` is public because instant voice rooms are share-via-link
 *   by design (`src/components/voice/instant/CLAUDE.md`). The group room
 *   beneath the same prefix is held out below.
 * - `schools` covers the per-municipality pages; `library`, `team` and
 *   `discover` cover each article, person and landing page. The admin
 *   previews beneath an article or a landing page are held out below.
 * - `roblox` is the Roblox programme page — public so it can be shared with
 *   Lynx and Roblox, but kept out of robots.txt and the sitemap rather than
 *   gated. `robloxOnline` and `robloxAll` are the same page at addresses the
 *   prefix match does not reach.
 */
const PUBLIC_ROUTES = [
  ROUTES.home,
  ROUTES.shop,
  ROUTES.schools,
  ROUTES.about,
  ROUTES.library,
  ROUTES.team,
  ROUTES.discover,
  ROUTES.privacy,
  ROUTES.termsAndConditions,
  ROUTES.antiBullying,
  ROUTES.attributions,
  ROUTES.docs,
  ROUTES.forgotPassword,
  ROUTES.resetPassword,
  ROUTES.resetPin,
  ROUTES.verifyEmail,
  ROUTES.seatOffer,
  ROUTES.roblox,
  ROUTES.robloxOnline,
  ROUTES.robloxAll,
  ROUTES.voice.prefix,
];

/**
 * The authenticated group voice room, beneath the public `/voice` prefix: a
 * seat-holder joins as a participant, a gedu or an admin as a moderator. Every
 * signed-in role may load the page and the token endpoint decides membership,
 * but a signed-out visitor is sent to sign in rather than onto a page that
 * cannot mint a token.
 */
export const AUTH_REQUIRED_VOICE_PREFIX = ROUTES.voice.groupSessionPrefix;

/**
 * The admin-only pages that live outside `/admin`: the preview scenes, and the
 * previews of a Library article's and a landing page's saved working copy.
 * The two content previews sit beneath the public pages they preview, so they
 * are matched by their own templates and held out of the public list's prefix
 * match.
 *
 * `pathname` is the internal path (locale stripped, slug untranslated) and
 * `template` its route template.
 */
export function isAdminOnlySurface(pathname: string, template: string | null): boolean {
  return (
    pathname.startsWith("/preview/") ||
    template === "/library/[idOrSlug]/preview" ||
    template === "/discover/[idOrSlug]/preview"
  );
}

/**
 * Whether the page at an internal path (locale stripped, slug untranslated)
 * with route template `template` is open to a signed-out visitor.
 */
export function isPublicPage(pathname: string, template: string | null): boolean {
  if (pathname.startsWith(AUTH_REQUIRED_VOICE_PREFIX)) return false;
  if (isAdminOnlySurface(pathname, template)) return false;
  return PUBLIC_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}
