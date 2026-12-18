import type { SupportedLocale } from "@/lib/constants/locales";
import { RETURN_PARAM } from "@/lib/navigation/return-target";

/**
 * The codes the OAuth callback sends back to `/login` as `?error=`, and the
 * only ones the login page will show. Anything else in that param renders
 * nothing: it is a query string anyone can type, and a page that echoed
 * arbitrary codes would let a crafted link put words in our mouth.
 *
 * - `oauth_cancelled` — Google answered `access_denied`: the person backed out.
 * - `auth_callback_error` — anything else going wrong between Google and a
 *   session.
 * - `google_gamer` — the Google identity belongs to a gamer account, which
 *   never signs in that way; the callback has already signed it out again.
 * - `oauth_no_email` — the provider handed over no address, and an account
 *   cannot be created without one.
 * - `sign_up_retry` — the sign-in left an auth row no account may be built on;
 *   the callback deleted it, and pressing the button again starts clean.
 * - `sign_up_expired` — the sign-up page was finished too long after the
 *   provider sign-in.
 */
export const OAUTH_LOGIN_ERRORS = [
  "oauth_cancelled",
  "auth_callback_error",
  "google_gamer",
  "oauth_no_email",
  "sign_up_retry",
  "sign_up_expired",
] as const;

export type OAuthLoginError = (typeof OAUTH_LOGIN_ERRORS)[number];

export function isOAuthLoginError(value: unknown): value is OAuthLoginError {
  return (
    typeof value === "string" &&
    (OAUTH_LOGIN_ERRORS as readonly string[]).includes(value)
  );
}

/**
 * The account a provider sign-in that finds none sets out to create: a
 * parent's, or a Gedu's. Only the Gedu register page asks for a Gedu.
 */
export const SIGN_UP_AS = ["parent", "gedu"] as const;

export type SignUpAs = (typeof SIGN_UP_AS)[number];

/** A caller-supplied `as`, read as a Gedu only when it says so exactly. */
export function readSignUpAs(value: string | null | undefined): SignUpAs {
  return value === "gedu" ? "gedu" : "parent";
}

/**
 * The `redirectTo` handed to `signInWithOAuth`: the callback route on the
 * **current** origin, never the configured site URL. The PKCE verifier is a
 * cookie written on the origin the button was pressed on, and the callback can
 * only exchange the code if it comes back to that same origin to read it.
 *
 * - `target` is the return target, carried as `RETURN_PARAM`, or nothing;
 *   without one the callback routes by role.
 * - `as` is the account a sign-in that finds none sets out to create.
 * - `locale` is the language the button was pressed in, which the sign-up
 *   page is then shown in.
 */
export function googleCallbackUrl(
  origin: string,
  {
    target,
    as,
    locale,
  }: { target: string | null; as: SignUpAs; locale: SupportedLocale },
): string {
  const url = new URL("/api/auth/callback", origin);
  if (target) url.searchParams.set(RETURN_PARAM, target);
  url.searchParams.set("as", as);
  url.searchParams.set("locale", locale);
  return url.toString();
}
