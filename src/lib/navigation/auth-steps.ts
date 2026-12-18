import type { StaticAppHref } from "@/lib/constants/routes";

/**
 * Every auth step's page, by step: the one place their paths are written.
 *
 * `ROUTES` does not carry them, so code outside `src/lib/navigation/` reaches
 * an auth step only through `authStepHref()`, `authStepUrl()` or
 * `redirectToSignIn()`, each of which makes the caller state the return target
 * the step carries, `null` when it deliberately carries none. A hand-built link
 * would drop it without a test noticing.
 *
 * This object is the steps as *pages*, for a use that names one without
 * sending anybody there: a list of pages (the sitemap, the PIN gate's
 * exemptions), a page's own metadata, an analytics page path. The ESLint config
 * reads this file as source text and refuses the same paths written as a string
 * anywhere else under `src/`, so a literal cannot stand in for the helpers
 * either. That is why the list stays an object literal whose every value is a
 * string literal: anything else — a computed value, a spread, a constant from
 * elsewhere — makes the lint config throw when it loads.
 */
export const AUTH_STEP_PAGES = {
  login: "/login",
  /** A parent's registration. */
  register: "/register",
  /** A Game Educator's self-registration, the gedu analogue of `register`. */
  registerGedu: "/register-gedu",
  /**
   * Where a provider sign-in that found no account creates one, signed out.
   * The pending sign-up cookie the OAuth callback sets carries the visitor's
   * target, so a link or redirect to this step carries none of its own.
   */
  signUp: "/sign-up",
  /**
   * The parent lock gate: the proxy sends a customer session here until the
   * parent PIN is entered (`src/services/pin/CLAUDE.md`).
   */
  unlock: "/parent/unlock",
} as const satisfies Record<string, StaticAppHref>;
