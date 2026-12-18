/**
 * Where, and for whom, the advertising scripts and the server's conversion
 * reports may run — every part of that rule except consent.
 *
 * **The viewer: an anonymous visitor or a signed-in parent, and nobody else.**
 * A child (`gamer`) is never an ad audience, and staff (`admin`, `gedu`) are
 * not who the ads are for, so their sessions carry no ad script and send no
 * report. A signed-in session whose role cannot be read is refused too: the
 * one thing known about it is that it is somebody's account, which may be a
 * child's.
 *
 * **The page: any whose address may be reported.** A vendor library reports
 * the page address, and the referrer of the next one, to its platform. A page
 * whose address carries a single-use token or a capability link — a password
 * reset, an email verification, a seat offer, a Discord or Slack link, an
 * OAuth consent, a voice room's share code — would hand that credential to an
 * ad platform, so nothing ad-related loads there. The same goes for a page
 * whose query names such a page as the place to return to (a sign-in bounce
 * off a link page keeps the token in its `?redirect=`), and for an address
 * matching no route at all: a mistyped token link is still a token link.
 *
 * One more address is withheld: an auth step's page — a sign-in page or the
 * parent unlock — whose return target is a page behind the sign-in. The
 * target is that page's whole address, query included (a month, a group's
 * id), and on the auth step's page it is part of the address a vendor
 * reports. A target on a public page, such as a shop or landing page, says
 * nothing the vendor could not have been told on that page itself, so sign-up
 * attribution on those flows is untouched.
 *
 * Templates, not paths: the address is normalised to its internal route
 * template before it is looked up, so one entry covers every locale's slug and
 * every value a dynamic segment can hold.
 *
 * **Consent is not decided here.** It can be given while a document is open,
 * so each caller combines it with this rule at the moment it acts.
 *
 * Pure string and URL work with no runtime of its own: the proxy, the browser
 * and the API routes all read the same rule from here.
 */

import type { InternalPathname } from "@/i18n/pathnames";
import { resolveInternalPath } from "@/lib/navigation/internal-path";
import { normalizeExternalPath } from "@/lib/navigation/locale-path";
import { isPublicPage } from "@/lib/navigation/public-pages";
import { RETURN_PARAM, isAuthStepPath } from "@/lib/navigation/return-target";
import type { UserRole } from "@/types";

/**
 * The request header the proxy sets to tell the root layout that this
 * document may carry the advertising scripts.
 */
export const AD_SCRIPTS_HEADER = "x-ad-scripts";

/**
 * The pages whose address carries a token or a capability link. `/voice/[code]`
 * is not single-use — its code is a room's persistent share link — but anyone
 * holding the address can enter the room, which is the same exposure.
 */
export const TOKEN_PAGES = [
  "/reset-password",
  "/reset-pin",
  "/verify-email",
  "/seat-offer",
  "/link-discord",
  "/link-slack",
  "/oauth/consent",
  "/voice/[code]",
] as const satisfies readonly InternalPathname[];

/**
 * Whether a normalised route template is a token page. A path that matched no
 * template (`null`) counts as one: an unknown address is never reported.
 */
export function isTokenPage(template: InternalPathname | null): boolean {
  if (template === null) return true;
  return (TOKEN_PAGES as readonly string[]).includes(template);
}

/**
 * The query keys that carry an internal path to return to: every auth step's
 * return target, and the voice room's `back`.
 */
const RETURN_PATH_KEYS: ReadonlySet<string> = new Set([RETURN_PARAM, "back"]);

/** Any absolute base: the value has already been resolved to an internal path. */
const PARSE_BASE = "https://internal.invalid";

/**
 * Whether a page address may carry a token, from the raw pathname (locale
 * prefix and translated slug as the address bar has them) and the raw
 * `location.search`.
 *
 * True when the pathname matches no route, when its route is a token page, or
 * when any occurrence of a return-path key names a token page. A return path
 * that does not resolve to an internal path, or names no route, counts too.
 * A return path's own query is checked once more, and a return path nested
 * inside that one refuses rather than recursing further.
 */
export function carriesToken(pathname: string, search: string): boolean {
  if (isTokenPage(normalizeExternalPath(pathname).template)) return true;
  return queryNamesTokenPage(new URLSearchParams(search), 0);
}

/** The depth below which a nested return path is still read rather than refused. */
const MAX_RETURN_PATH_DEPTH = 1;

function queryNamesTokenPage(params: URLSearchParams, depth: number): boolean {
  for (const [key, value] of params) {
    if (!RETURN_PATH_KEYS.has(key)) continue;
    if (depth > MAX_RETURN_PATH_DEPTH) return true;
    if (returnPathCarriesToken(value, depth)) return true;
  }
  return false;
}

function returnPathCarriesToken(value: string, depth: number): boolean {
  const path = resolveInternalPath(value, "");
  if (path === "") return true;
  const target = new URL(path, PARSE_BASE);
  if (isTokenPage(normalizeExternalPath(target.pathname).template)) return true;
  return queryNamesTokenPage(target.searchParams, depth + 1);
}

/**
 * Whether the address is an auth step's page whose return target is anything
 * but a public page. A target that does not resolve, or names no route, is
 * withheld too, as `carriesToken` withholds it.
 */
function returnsBehindSignIn(pathname: string, search: string): boolean {
  if (!isAuthStepPath(normalizeExternalPath(pathname).template)) return false;
  return new URLSearchParams(search).getAll(RETURN_PARAM).some((value) => {
    const path = resolveInternalPath(value, "");
    if (path === "") return true;
    const target = normalizeExternalPath(new URL(path, PARSE_BASE).pathname);
    return !isPublicPage(target.pathname, target.template);
  });
}

/**
 * Whether a page address may be named to an ad platform, from the raw
 * pathname and the raw `location.search`: it carries no token, and it is not
 * an auth step returning to a page behind the sign-in. The one check every
 * caller makes about the page.
 */
export function addressMayBeReported(pathname: string, search: string): boolean {
  return !carriesToken(pathname, search) && !returnsBehindSignIn(pathname, search);
}

/** Who is looking at the page, as far as the advertising rule needs to know. */
export interface AdViewer {
  signedIn: boolean;
  /** The signed-in account's role, or `null` when it could not be read. */
  role: UserRole | null;
}

/**
 * Whether this viewer may be an ad audience at all: anyone signed out, and a
 * signed-in parent. A child, staff, and an account whose role is unknown may
 * not.
 */
export function roleMayBeTracked(viewer: AdViewer): boolean {
  if (!viewer.signedIn) return true;
  return viewer.role === "customer";
}

/**
 * Whether a document may carry the advertising scripts, consent aside: the
 * viewer may be tracked and the address may be reported.
 */
export function mayCarryAdScripts(
  viewer: AdViewer,
  pathname: string,
  search: string,
): boolean {
  return roleMayBeTracked(viewer) && addressMayBeReported(pathname, search);
}
