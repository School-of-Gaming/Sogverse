import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  claimAddressProvenByProvider,
  hasProviderVerifiedAddress,
} from "@/lib/provider-identity.server";
import { ROLE_POST_LOGIN_PATHS } from "@/lib/constants/roles";
import { ROUTES } from "@/lib/constants/routes";
import { isSupportedLocale } from "@/lib/constants/locales";
import { getOrigin } from "@/lib/url";
import {
  readSignUpAs,
  type OAuthLoginError,
  type SignUpAs,
} from "@/lib/google-sign-in";
import { resolveSafeRedirect } from "@/lib/navigation/post-auth-redirect";
import { localizeInternalPath } from "@/lib/navigation/locale-path";
import {
  LOCALE_COOKIE_NAME,
  localeCookieOptions,
} from "@/lib/locale-cookie";
import {
  PENDING_SIGN_UP_COOKIE_NAME,
  mintPendingSignUp,
  pendingSignUpCookieOptions,
} from "@/lib/pending-sign-up";
import { deleteUnusableSignUpRow } from "@/lib/pending-sign-up.server";
import { syncedSignUpRowEmail } from "@/lib/auth-rows.contracts";

type SessionClient = Awaited<ReturnType<typeof createClient>>;

/**
 * The one way into a Google sign-in: Google sends the browser back here with
 * a code (or an error), and this route exchanges it for a session and decides
 * where the person goes next.
 *
 * - **An account exists** (a profile): it is signed in, and lands on `next`
 *   or its role's default — a bare path the proxy puts the locale on by the
 *   cookie ladder, which is why the locale cookie is seeded below.
 * - **No account yet**: the session is not kept. The auth row is checked, and
 *   the person is handed to the sign-up page with a signed pending sign-up
 *   cookie in place of the session, in the language the button was pressed in.
 *
 * Query: `code` (or the provider's `error`), and the button's own `next`,
 * `as` (`gedu` or `parent`) and `locale`.
 */
export async function GET(request: Request) {
  const origin = getOrigin(request);
  const { searchParams } = new URL(request.url);

  const localeParam = searchParams.get("locale");
  const locale = isSupportedLocale(localeParam) ? localeParam : null;

  // In the button's language when it said one; otherwise a bare path the
  // proxy localises.
  const pagePath = (internal: string) =>
    locale ? localizeInternalPath(internal, locale) : internal;

  const toLogin = (error: OAuthLoginError) =>
    NextResponse.redirect(`${origin}${pagePath(ROUTES.login)}?error=${error}`);

  // Google (or GoTrue on its behalf) answers with `?error=` instead of a code
  // when the exchange never started. `access_denied` is the person pressing
  // Cancel on Google's consent screen, which is a choice rather than a fault
  // and is told apart on the login page.
  const providerError = searchParams.get("error");
  if (providerError) {
    return toLogin(
      providerError === "access_denied"
        ? "oauth_cancelled"
        : "auth_callback_error",
    );
  }

  const code = searchParams.get("code");
  if (!code) return toLogin("auth_callback_error");

  // `next` is caller-supplied: it goes through the same allowlist as the login
  // form's `?redirect=`. Anything else is dropped and the role decides.
  const next = resolveSafeRedirect(searchParams.get("next"));
  const signUpAs = readSignUpAs(searchParams.get("as"));

  const supabase = await createClient();
  const { data: exchanged, error } =
    await supabase.auth.exchangeCodeForSession(code);
  if (error) return toLogin("auth_callback_error");

  // Read the just-exchanged session's claims to determine the role.
  // getClaims() verifies the freshly-minted token locally (no GoTrue
  // round-trip) — see docs/architecture/performance.md.
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims.sub;
  if (!userId) return toLogin("auth_callback_error");

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role, locale, email, email_verified_at")
    .eq("id", userId)
    .maybeSingle();

  // **A row that could not be read decides nothing.** Whether an account
  // exists, and every routing decision after that, is read off it, so a
  // session whose read failed is revoked rather than guessed at. `local`
  // scope, for the gamer case's reason.
  if (profileError) {
    await supabase.auth.signOut({ scope: "local" });
    return toLogin("auth_callback_error");
  }

  if (profile === null) {
    return startSignUp(supabase, userId, {
      as: signUpAs,
      redirect: next,
      origin,
      signUpPath: pagePath(ROUTES.signUp),
      toLogin,
    });
  }

  // **A gamer never signs in with Google.** A child's account is reached by
  // username or through the parent's account; a Google identity that lands on
  // one (an address shared with a real mailbox a gamer holds) is refused, and
  // the session the exchange just minted is revoked before anything can use
  // it. Signing out here clears the cookies on this very response. `local`
  // scope, because the default revokes every session the account holds — and
  // the gamer's own sign-ins on other devices did nothing wrong.
  if (profile.role === "gamer") {
    await supabase.auth.signOut({ scope: "local" });
    return toLogin("google_gamer");
  }

  // **A provider sign-in into an account whose address was never proven takes
  // the account over for the prover.** Confirmations are off, so anyone can
  // register a password account under an address that is not theirs, and the
  // provider then links the real owner's identity to it. Any provider
  // identity on the account that verified the account's address is proof
  // enough: which provider this sign-in used cannot be told from the session
  // (`app_metadata.provider` names the account's first one), and an identity
  // already linked proved the same address when it was. `others` scope keeps
  // this session.
  if (
    profile.email_verified_at === null &&
    hasProviderVerifiedAddress(exchanged.user.identities, profile.email)
  ) {
    await claimAddressProvenByProvider(supabase, createAdminClient(), userId);
  }

  // Customers land on /select-profile (the family selector) and other roles
  // go straight to their dashboard, unless `next` named a page.
  const response = NextResponse.redirect(
    `${origin}${next ?? ROLE_POST_LOGIN_PATHS[profile.role]}`,
  );

  // **Signing in seeds the locale cookie from the profile.** The redirect
  // above usually goes to a bare path, which the proxy resolves by the
  // cookie → `Accept-Language` → English ladder — so without this a Finnish
  // reader signing in on a fresh device would land on `/en/parent`. `locale`
  // rides on the profile read that was already happening.
  if (isSupportedLocale(profile.locale)) {
    response.cookies.set(
      LOCALE_COOKIE_NAME,
      profile.locale,
      localeCookieOptions(),
    );
  }

  return response;
}

/**
 * A provider sign-in that found no account. The session is never kept: one
 * with no profile counts as signed out, because anyone can mint one. What
 * carries the sign-in on to the sign-up page is the pending sign-up cookie,
 * minted only for an auth row this route has checked.
 *
 * **Only a clean row is built on**: no password, exactly one identity, that
 * identity a provider's rather than `email`, and the row's address the one the
 * identity reports. Anything else may be a squatter's — someone signs up
 * directly against GoTrue with the victim's address and a password, and GoTrue
 * then links the victim's Google identity into that row when they press the
 * button. Such a row is deleted, which also ends the squatter's sessions, and
 * the person is asked to press the button again, which then creates a clean
 * row. A row the provider gave no address to is deleted too: no account can be
 * made without one.
 *
 * **A row whose address alone is wrong is moved onto the identity's.** GoTrue
 * updates an identity's address when the provider reports a new one on a later
 * sign-in, never the row's, so a pending sign-up whose Google address changed
 * would otherwise be refused on every press. When another user already holds
 * the new address, the row is deleted and the next press resolves it.
 */
async function startSignUp(
  supabase: SessionClient,
  userId: string,
  {
    as,
    redirect,
    origin,
    signUpPath,
    toLogin,
  }: {
    as: SignUpAs;
    redirect: string | null;
    origin: string;
    /** The sign-up page, locale-prefixed when the button said its language. */
    signUpPath: string;
    toLogin: (error: OAuthLoginError) => NextResponse;
  },
): Promise<NextResponse> {
  // Off the session first, whatever happens next: it clears this response's
  // auth cookies and revokes the session the exchange just minted.
  await supabase.auth.signOut({ scope: "local" });

  const admin = createAdminClient();
  const { data: rows, error } = await admin.rpc("auth_user_sign_up_state", {
    p_user_id: userId,
  });
  const state = rows?.[0];
  // No row: the auth user was deleted between the exchange and this read.
  // A profile: an account was created for it in the meantime, by a sign-up
  // in another tab. Neither is a row to build on or to delete.
  if (error || !state || state.has_profile) {
    if (error) {
      console.error(
        `[auth/callback] could not read the sign-up state of ${userId}`,
        error,
      );
    }
    return toLogin("auth_callback_error");
  }

  if (!state.is_clean) {
    const { data: synced, error: syncError } = await admin.rpc(
      "sync_sign_up_row_email",
      { p_user_id: userId },
    );
    // Another user holds the identity's address.
    if (syncError?.code === "23505") {
      await deleteUnusableSignUpRow(admin, userId, "[auth/callback]");
      return toLogin("sign_up_retry");
    }
    if (syncError) {
      // The row stays as it was, so the next press tries again.
      console.error(`[auth/callback] could not sync the address of ${userId}`, syncError);
      return toLogin("auth_callback_error");
    }
    if (syncedSignUpRowEmail.parse(synced) === null) {
      await deleteUnusableSignUpRow(admin, userId, "[auth/callback]");
      return toLogin(state.email ? "sign_up_retry" : "oauth_no_email");
    }
  }

  const response = NextResponse.redirect(`${origin}${signUpPath}`);
  response.cookies.set(
    PENDING_SIGN_UP_COOKIE_NAME,
    await mintPendingSignUp({ authUserId: userId, as, redirect }, Date.now()),
    pendingSignUpCookieOptions(),
  );
  return response;
}
