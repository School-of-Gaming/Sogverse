import { ROLE_DASHBOARD_PATHS, type UserRole } from "@/lib/constants/roles";
import { ROUTES, type AppHrefObject } from "@/lib/constants/routes";
import type { SupportedLocale } from "@/lib/constants/locales";
import {
  internalPathname,
  internalSearchParams,
  resolveInternalPath,
} from "@/lib/navigation/internal-path";
import {
  localizeInternalPath,
  normalizeExternalPath,
  toInternalPathname,
} from "@/lib/navigation/locale-path";

/**
 * The return target: the page a visitor was on when an auth step stood in
 * their way, and where they go once it is done.
 *
 * **One invariant holds the whole flow together: an auth step never chains to
 * another step.** Signing in, registering, a Google sign-in or sign-up, and the
 * parent-PIN unlock each finish with a full-page navigation to the one target,
 * and the proxy then decides whether another step stands in the way — sign-in
 * lands on the target, the proxy sends a locked parent from it to the unlock
 * page carrying the same target, and the unlock lands on it. No step needs to
 * know about any other.
 *
 * A target is the **raw external** path and query the visitor was on
 * (`/fi/kauppa/<id>?date=2026-12-26`), so they come back to the URL they left
 * in the language they were reading. It is never an allowlist: every page is a
 * valid target, because a refused one is a same-origin page the visitor could
 * open by a direct link anyway, and refusing it only strands them on their
 * dashboard. What is refused is what is not a page to return to at all.
 */

/** The one query parameter a return target travels in, wherever it travels. */
export const RETURN_PARAM = "redirect";

/**
 * The request header the proxy stamps on every page request with that page's
 * own return target, so a server component that finds no session can bounce
 * to sign-in carrying it — a server component cannot see its own URL.
 */
export const RETURN_TARGET_HEADER = "x-return-target";

/**
 * The longest target carried. A target rides inside the login URL, inside
 * Supabase's `redirectTo` and inside the pending sign-up cookie, growing with
 * each layer of encoding, so it is held well under what a URL or a 4 KB cookie
 * can take. A request longer than this keeps its path and drops its query: a
 * bounce never fails over its target.
 */
const RETURN_TARGET_MAX_LENGTH = 1500;

/** The auth steps a link or a bounce sends a visitor to with a target. */
const AUTH_STEP_ROUTES = {
  login: ROUTES.login,
  register: ROUTES.register,
  registerGedu: ROUTES.registerGedu,
  unlock: ROUTES.customer.unlock,
} as const;

export type AuthStep = keyof typeof AUTH_STEP_ROUTES;

/**
 * Every auth step's page: the steps above, and the provider sign-up page,
 * which a visitor reaches from the provider's callback rather than by a link,
 * carrying their target in the pending sign-up cookie. None is ever a return
 * target — landing on one after finishing it would start it over, and a
 * target inside a target is how bounces nest.
 */
const AUTH_STEP_PATHS: readonly string[] = [...Object.values(AUTH_STEP_ROUTES), ROUTES.signUp];

/**
 * The pages that sign a visitor in: every auth step's page but the unlock,
 * which a signed-in parent opens. The proxy treats them as auth routes: a
 * signed-out visitor may open them, and a signed-in one is sent on.
 */
export const SIGN_IN_PATHS: readonly string[] = AUTH_STEP_PATHS.filter(
  (path) => path !== AUTH_STEP_ROUTES.unlock,
);

/**
 * Whether an internal path (locale stripped, slug untranslated) is an auth
 * step's page.
 */
export function isAuthStepPath(internalPathname: string | null): boolean {
  return internalPathname !== null && AUTH_STEP_PATHS.includes(internalPathname);
}

/**
 * A caller-supplied return target, or `null` when there is none to go to. The
 * only reader of a return target, wherever one arrives.
 *
 * Refused: anything `resolveInternalPath()` refuses (every off-origin variant);
 * a path matching no page (`/api/*`, `/_next/*`, a file, a typo); an auth step;
 * a target whose own query carries a target; and one over the length cap.
 * Anything else comes back as the URL parser normalises it — dot segments
 * resolved (`/fi/login/../parent` is `/fi/parent`), and so judged as the page
 * it really names — with its locale, translated slug and query kept.
 */
export function resolveReturnTarget(candidate: string | null | undefined): string | null {
  const path = resolveInternalPath(candidate, "");
  if (!path || path.length > RETURN_TARGET_MAX_LENGTH) return null;
  const { template } = normalizeExternalPath(internalPathname(path));
  if (template === null || isAuthStepPath(template)) return null;
  if (internalSearchParams(path).has(RETURN_PARAM)) return null;
  return path;
}

/**
 * The return target a query string, a posted form or a page's `searchParams`
 * carries, resolved, or `null` when it carries none to go to. A parameter
 * given more than once names no single page, so it reads as none in every
 * form.
 */
export function readReturnTarget(
  source: URLSearchParams | FormData | Readonly<Record<string, string | string[] | undefined>>,
): string | null {
  const values =
    source instanceof URLSearchParams || source instanceof FormData
      ? source.getAll(RETURN_PARAM)
      : [source[RETURN_PARAM] ?? []].flat();
  const [value] = values;
  return values.length === 1 && typeof value === "string" ? resolveReturnTarget(value) : null;
}

/**
 * The place a request for `externalPathname` + `search` comes back to, or
 * `null` when it names none.
 *
 * A request for an auth step that carries a target — a session that expired
 * on the unlock page, a stale login link — comes back to that target, never to
 * the step, so a bounce off it carries the target it already had.
 */
export function requestedTarget(externalPathname: string, search: string): string | null {
  if (isAuthStepPath(toInternalPathname(externalPathname))) {
    return readReturnTarget(new URLSearchParams(search));
  }
  return (
    resolveReturnTarget(`${externalPathname}${search}`) ??
    resolveReturnTarget(externalPathname)
  );
}

function stepQuery(
  target: string | null,
  query: Record<string, string>,
): Record<string, string> {
  return target === null ? query : { ...query, [RETURN_PARAM]: target };
}

/**
 * The URL of an auth step carrying `target`, as a string: for a full-page
 * navigation, a server redirect or a form field. Locale-prefixed when `locale`
 * is given; otherwise a bare path the proxy prefixes by its usual ladder.
 * `query` is the step's own parameters, such as the login page's `error`.
 */
export function authStepUrl(
  step: AuthStep,
  target: string | null,
  { locale, query = {} }: { locale?: SupportedLocale; query?: Record<string, string> } = {},
): string {
  const path = AUTH_STEP_ROUTES[step];
  const search = new URLSearchParams(stepQuery(target, query)).toString();
  return `${locale ? localizeInternalPath(path, locale) : path}${search ? `?${search}` : ""}`;
}

/** The same auth step as a typed href, for the wrapped `Link` and `redirect`. */
export function authStepHref(
  step: AuthStep,
  target: string | null,
  query: Record<string, string> = {},
): AppHrefObject {
  return { pathname: AUTH_STEP_ROUTES[step], query: stepQuery(target, query) };
}

/**
 * Where a sign-in by `role` goes: the target, unless it is one the role has no
 * use for, which counts as no target and lands the role where a sign-in
 * without one does.
 *
 * - **The role's own dashboard root.** A parent bounced off `/parent` still
 *   meets the profile picker their role lands on first — the target only said
 *   "somewhere in my account", which is what the picker is the way into.
 * - **A page under another role's dashboard**, by the same path prefix the
 *   proxy gates roles by. The proxy would only send the visitor on to their
 *   own dashboard — for a parent, by way of the PIN — so a parent who signed
 *   in from a gamer's club link lands on the picker, which is where that
 *   gamer's page is reached from.
 */
export function signInTarget(target: string | null, role: UserRole): string | null {
  if (target === null) return null;
  const path = toInternalPathname(internalPathname(target));
  if (path === ROLE_DASHBOARD_PATHS[role]) return null;
  const anotherRoles = Object.entries(ROLE_DASHBOARD_PATHS).some(
    ([owner, dashboard]) => owner !== role && path.startsWith(dashboard),
  );
  return anotherRoles ? null : target;
}

/**
 * The end of every auth step in the browser: a full-page navigation to the
 * target, or to `fallback` when there is none. A full-page one, because the
 * step changed the session and the browser's Supabase client only learns that
 * from a fresh document.
 */
export function completeAuthStep(target: string | null, fallback: string): void {
  window.location.href = target ?? fallback;
}
