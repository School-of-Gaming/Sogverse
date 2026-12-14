import { ROUTES } from "@/lib/constants/routes";
import { resolveInternalPath } from "@/lib/navigation/internal-path";
import { normalizeExternalPath } from "@/lib/navigation/locale-path";

/**
 * Where a sign-in may land when the caller named the destination: the one
 * allowlist behind the login form's `?redirect=` and the OAuth callback's
 * `?next=`, so the two cannot drift apart.
 */

// `resolveInternalPath` hands back a path with its query and hash still on it,
// and only the pathname is a route. Any absolute base works to split them; the
// value has already been proved same-origin by the time it gets here.
const SENTINEL = "https://internal.invalid";

// Allowlisted prefixes for post-auth redirects. Anything else is dropped
// and the user lands on the fallback (their dashboard). Public product detail
// pages — which expose the "Sign in to enroll" CTA — live at `/shop/[id]` and
// at `/schools/[municipalityName]/[id]` (the municipality-club variant; both
// render the same ProductDetailPage), so both prefixes are allowlisted and
// sign-in returns the user to the product they came from. A trailing slash is
// required on each so the bare `/shop` / `/schools` root isn't itself a valid
// target and so `/shopxyz`-style prefix confusion can't sneak through.
// `/shop/` resolves to exactly the product pages; `/schools/` also admits the
// per-municipality listing (`/schools/[municipalityName]`) since it shares the
// segment — that's a harmless internal landing spot, and the destination is
// guaranteed internal by `resolveInternalPath` regardless.
const SAFE_REDIRECT_PREFIXES: readonly string[] = [
  `${ROUTES.shop}/`, // /shop/[id]
  `${ROUTES.schools}/`, // /schools/[municipalityName]/[id]
];

// A live landing page, which a link to register or sign in may name to bring
// the reader back once they have an account — a call to action an admin
// writes, or an ad pointed straight at registration. Matched by
// its exact template rather than by prefix, so the admin-only preview beneath
// it is not a destination.
const LANDING_PAGE_TEMPLATE = ROUTES.landingPage("").pathname;

// The page an emailed cancel link opens. It needs the parent signed in, so the
// login bounce carries its path here and the parent comes back to the place
// they set out to cancel. Matched by its exact template, like the landing page.
const CANCEL_ENROLLMENT_TEMPLATE = ROUTES.cancelEnrollment("").pathname;

/**
 * Returns `redirect` if it points to a known safe destination, else `null`.
 *
 * Two-stage check: first normalize the candidate through `resolveInternalPath`
 * (WHATWG URL parser — collapses `..`, rejects every off-origin variant), then
 * apply the allowlist to the *normalized* path. Normalizing first is
 * load-bearing: a raw `startsWith("/shop/")` passes `/shop/../admin`, which
 * the browser then navigates to `/admin` — the prefix check and the real
 * destination would disagree. Checking the post-normalization path closes that
 * gap while keeping the narrow intent.
 */
export function resolveSafeRedirect(redirect: string | null): string | null {
  const path = resolveInternalPath(redirect, "");
  if (!path) return null;
  // **Matched on the internal pathname, navigated to raw.** The value arrives
  // as the external URL the reader was actually on (`/fi/kauppa/<id>`), which
  // no bare `/shop/` prefix would ever match — so the allowlist would silently
  // drop it and strand a buyer on their dashboard. The normalizer strips the
  // locale prefix and untranslates the slug for the *check*; what is returned
  // is the original path, so the reader returns to the page they left, in the
  // language they were reading it in.
  const { pathname: internal, template } = normalizeExternalPath(
    new URL(path, SENTINEL).pathname,
  );
  // The OAuth consent page, exactly: an admin signed out when their AI app
  // sent them there signs in and comes back to the same authorization, whose
  // id rides on the query this path keeps.
  if (internal === ROUTES.oauthConsent) return path;
  // The Discord and Slack link pages, exactly, on the same reasoning: their
  // one-time token rides on the query this path keeps.
  if (internal === ROUTES.linkDiscord || internal === ROUTES.linkSlack) return path;
  if (template === LANDING_PAGE_TEMPLATE) return path;
  if (template === CANCEL_ENROLLMENT_TEMPLATE) return path;
  return SAFE_REDIRECT_PREFIXES.some((p) => internal.startsWith(p))
    ? path
    : null;
}
