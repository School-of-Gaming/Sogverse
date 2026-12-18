/**
 * The public marketing pages, as route templates — the pages the cookie
 * banner's answer tally (`/api/consent-answers`) records an answer against.
 *
 * Every other page's answers are counted under no page. The tally feeds a
 * partner API and the admin analytics, which compare acceptance on the pages
 * an ad can send a stranger to, so the list is those pages and no wider: a
 * public URL that carries no token and identifies nobody.
 *
 * Templates, not paths: an address is normalised to its internal route
 * template before it is looked up, so one entry covers every locale's slug and
 * every id a dynamic route can carry.
 */

import type { InternalPathname } from "@/i18n/pathnames";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";
import { resolveInternalPath } from "@/lib/navigation/internal-path";
import { normalizeExternalPath } from "@/lib/navigation/locale-path";

export const MARKETING_PAGES = [
  "/",
  "/about",
  "/roblox",
  "/roblox-online",
  "/roblox-all",
  "/shop",
  "/shop/[id]",
  "/discover/[idOrSlug]",
  AUTH_STEP_PAGES.register,
  AUTH_STEP_PAGES.login,
] as const satisfies readonly InternalPathname[];

/** Any absolute base: the value has already been resolved to an internal path. */
const PARSE_BASE = "https://internal.invalid";

/**
 * The internal path — locale stripped, slug untranslated, ids kept — of a raw
 * pathname sent from a browser, when it is one of the marketing pages; `null`
 * otherwise.
 *
 * The banner sends the bare pathname, so a value carrying a query or a
 * fragment, one that is not already an internal path (`resolveInternalPath()`
 * would rewrite it), or one matching no marketing page is refused: a forged
 * value can add a count, but never name a page this list does not.
 */
export function marketingPagePath(value: string): string | null {
  if (value === "" || resolveInternalPath(value, "") !== value) return null;
  const target = new URL(value, PARSE_BASE);
  if (target.search !== "" || target.hash !== "") return null;
  const { pathname, template } = normalizeExternalPath(target.pathname);
  if (template === null) return null;
  return (MARKETING_PAGES as readonly string[]).includes(template)
    ? pathname
    : null;
}
