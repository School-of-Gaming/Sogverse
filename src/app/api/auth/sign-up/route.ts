import { NextResponse, after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { parseJsonBody } from "@/lib/api/json-body.server";
import { cookieValueFromHeader, parseConsentCookieHeader } from "@/lib/consent";
import {
  PENDING_SIGN_UP_COOKIE_NAME,
  pendingSignUpCookieOptions,
} from "@/lib/pending-sign-up";
import {
  deleteUnusableSignUpRow,
  resolvePendingSignUp,
} from "@/lib/pending-sign-up.server";
import { LOCALE_COOKIE_NAME, localeCookieOptions } from "@/lib/locale-cookie";
import { sendTransactionalEmail } from "@/lib/brevo";
import { SENDER_EMAIL, SENDER_NAME, SUPPORT_EMAIL } from "@/lib/constants/brand";
import { ROUTES } from "@/lib/constants/routes";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";
import { REGISTRATION_CONSENT_DOCUMENTS } from "@/lib/constants/consent-documents";
import { phoneDigitsForStorage } from "@/lib/constants/phone";
import {
  buildWelcomeGeduEmail,
  buildWelcomeParentEmail,
} from "@/lib/email-templates/welcome";
import { getEmailTranslator } from "@/lib/email-templates/translator";
import { createEmailVerificationToken } from "@/lib/email-verification";
import { readAdProfile } from "@/lib/ad-account.server";
import { reportAdConversion } from "@/lib/ad-conversions.server";
import { signUpProductFor } from "@/lib/sign-up-product.server";
import { resolveSignUpIntent } from "@/lib/sign-up-intent.server";
import { utmCreateArgsForConsent, utmFromCookieHeader } from "@/lib/utm";
import { getOrigin } from "@/lib/url";
import {
  createGeduAccount,
  resolveGeduGameHandles,
} from "@/services/gedu/gedu-registration.server";
import {
  ACCOUNT_CREATED_SIGN_IN_FAILED,
  ACCOUNT_EXISTS,
  SIGN_UP_EXPIRED,
  SIGN_UP_RETRY,
  SIGN_UP_ROW_NOT_CLEAN_SQLSTATE,
  providerSignUpBody,
  type ProviderSignUpBody,
} from "@/services/users/provider-sign-up.contracts";

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * POST /api/auth/sign-up
 *
 * Creates the account a provider sign-in found missing, from the sign-up
 * page's form, and signs the person into it.
 *
 * **The pending sign-up cookie is the authorization.** The OAuth callback
 * mints it, signed, for an auth row it checked is clean, and signs the
 * provider's session out, so no session exists here. The row is checked again
 * before anything is written, since it may have changed in the 30 minutes the
 * cookie lives: gone, given a profile by another tab, or made unclean — a
 * password, another identity, an address the identity does not report — and
 * then deleted. The create holds the row to the same rule under a lock, for
 * the address checked here, so nothing can change it between the check and the
 * account.
 *
 * **A session is minted only after the create succeeded**, and only by the
 * request whose create it was: two submits race at the create, and the loser
 * is told the account exists. A failed create leaves the auth row in place,
 * since it is the person's own sign-in and the form can simply be sent again.
 * The session is minted only for the new account: a sign-in link generated
 * for anybody else is never verified.
 *
 * The body says which account to create (`as`): the form the page showed,
 * which the person may have switched from the one the cookie asked for. Both
 * are accounts anyone may open, so the choice grants nothing. The page to land
 * on and the signup intent come from the cookie, which carries the return
 * target already resolved.
 */
export async function POST(request: Request) {
  const cookieHeader = request.headers.get("cookie");

  let state: Awaited<ReturnType<typeof resolvePendingSignUp>>;
  try {
    state = await resolvePendingSignUp(
      cookieValueFromHeader(cookieHeader, PENDING_SIGN_UP_COOKIE_NAME),
    );
  } catch (error) {
    console.error("[auth/sign-up] could not read the pending sign-up", error);
    return failed();
  }

  switch (state.kind) {
    case "expired":
      return refused(401, SIGN_UP_EXPIRED, "The sign-up has expired.");
    case "exists":
      return refused(409, ACCOUNT_EXISTS, "This account already exists.");
    case "retry":
      return retry();
    case "ready":
      break;
  }

  const body = await parseJsonBody(request, providerSignUpBody);
  if (body instanceof NextResponse) return body;

  // `""` is no number; `null` one the profiles CHECK would refuse. Refused
  // before the account exists, while the form is still the person's to correct.
  const phoneDigits = phoneDigitsForStorage(body.phone);
  if (phoneDigits === null) {
    return NextResponse.json({ error: "Invalid phone number" }, { status: 400 });
  }

  const { pending, email } = state;
  const userId = pending.authUserId;
  const admin = createAdminClient();

  // The attribution, gated on THIS request's own marketing consent cookie,
  // exactly as the register routes gate it (`src/lib/utm.ts` has the ruling).
  const utmArgs = utmCreateArgsForConsent(
    parseConsentCookieHeader(cookieHeader),
    utmFromCookieHeader(cookieHeader),
  );

  // The create re-checks the row under a lock it holds until the account is
  // committed, against the address checked above: the check and the create
  // are one step, whatever happened to the row since.
  const { error: createError } =
    body.as === "parent"
      ? await createParent(admin, userId, email, body, phoneDigits, utmArgs, pending.redirect)
      : await createGeduAccount(admin, {
          userId,
          expectedEmail: email,
          fields: {
            firstName: body.firstName,
            lastName: body.lastName,
            spokenLanguages: body.spokenLanguages,
            locationIds: body.locationIds,
          },
          locale: body.locale,
          phoneDigits,
          handles: await resolveGeduGameHandles(body),
          utmArgs,
        });

  if (createError) {
    // Another submit of this sign-up created the account first.
    if (createError.code === "23505") {
      return refused(409, ACCOUNT_EXISTS, "This account already exists.");
    }
    // The auth user went away under the form: a password registration on the
    // same address deletes a profile-less row.
    if (createError.code === "P0002") {
      return refused(401, SIGN_UP_EXPIRED, "The sign-up has expired.");
    }
    // The row stopped being clean after the check above.
    if (createError.code === SIGN_UP_ROW_NOT_CLEAN_SQLSTATE) {
      await deleteUnusableSignUpRow(admin, userId, "[auth/sign-up]");
      return retry();
    }
    // NOT deleted: the row is the person's own provider sign-in, and the
    // create is one transaction, so a retry finds everything as it was.
    console.error(`[auth/sign-up] could not create the account for ${userId}`, createError);
    return failed();
  }

  // The account exists from here, whatever happens to the session, so its
  // welcome and its lead are owed either way.
  const origin = getOrigin(request);
  after(async () => {
    await sendWelcome(admin, { origin, userId, email, body });
    // The account-creation conversion, as the register route reports it:
    // after the response, only with this request's own marketing consent (the
    // reporter decides), naming the advertised product the sign-up started
    // from. A Gedu's sign-up is not a lead.
    if (body.as === "parent") {
      await reportAdConversion(
        request,
        {
          event: "account_created",
          product: await signUpProductFor(pending.redirect ?? undefined),
          sourcePath: AUTH_STEP_PAGES.register,
          eventId: body.eventId,
        },
        (await readAdProfile(admin, userId)).account,
      );
    }
  });

  // The session, now that there is an account to hold it. Generating the link
  // sends nothing; verifying it on the request's cookie-bound client writes the
  // new session's cookies onto this response. The link is minted by address,
  // so the user it was minted for is checked to be this account before it is
  // verified: a link for anybody else mints no session at all.
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkError) return signInFailed(userId, linkError);
  if (link.user.id !== userId) {
    return signInFailed(userId, new Error(`the link was minted for ${link.user.id}`));
  }
  const session = await createClient();
  const { error: verifyError } = await session.auth.verifyOtp({
    token_hash: link.properties.hashed_token,
    type: "magiclink",
  });
  if (verifyError) return signInFailed(userId, verifyError);

  const response = NextResponse.json({ ok: true });
  clearPendingSignUp(response);
  // Signing in seeds the locale cookie, as the callback does for an account
  // that exists: the next bare path resolves to the language of this form.
  response.cookies.set(LOCALE_COOKIE_NAME, body.locale, localeCookieOptions());
  return response;
}

/**
 * The parent's account, whole: the profile, the terms against their current
 * versions, the write-once marketing answer (an absent field read as a no),
 * the attribution and the signup intent, in one transaction.
 */
async function createParent(
  admin: AdminClient,
  userId: string,
  expectedEmail: string,
  body: Extract<ProviderSignUpBody, { as: "parent" }>,
  phoneDigits: string,
  utmArgs: ReturnType<typeof utmCreateArgsForConsent>,
  redirect: string | null,
) {
  const signUpIntent = await resolveSignUpIntent(redirect ?? undefined);
  return admin.rpc("create_parent", {
    p_user_id: userId,
    p_first_name: body.firstName,
    p_last_name: body.lastName,
    p_locale: body.locale,
    p_phone: phoneDigits,
    p_home_location_id: body.homeLocationId,
    p_marketing_consent: body.marketingConsent ?? false,
    ...utmArgs,
    p_signup_intent_kind: signUpIntent?.kind,
    p_signup_intent_id: signUpIntent?.id,
    p_consent_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS],
    p_expected_email: expectedEmail,
  });
}

/**
 * The welcome mail, swallowed on failure like every product send: the account
 * is the outcome, and it exists. It carries a verification link only when the
 * address is still unverified, which `create_*` decided from the provider's
 * word and is read back here.
 */
async function sendWelcome(
  admin: AdminClient,
  {
    origin,
    userId,
    email,
    body,
  }: {
    origin: string;
    userId: string;
    email: string;
    body: Pick<ProviderSignUpBody, "as" | "locale" | "firstName">;
  },
): Promise<void> {
  try {
    const { data: profile, error } = await admin
      .from("profiles")
      .select("email_verified_at")
      .eq("id", userId)
      .single();
    if (error) {
      // An unneeded link is the safe direction to be wrong in.
      console.error(`[auth/sign-up] could not read back ${userId}`, error);
    }
    // The TRUSTED origin, never the raw Host header: the link carries a
    // signed token.
    const verificationUrl = profile?.email_verified_at
      ? undefined
      : `${origin}${ROUTES.verifyEmail}?token=${encodeURIComponent(
          await createEmailVerificationToken(userId, email),
        )}`;
    const t = await getEmailTranslator(body.locale);

    await sendTransactionalEmail({
      fromEmail: SENDER_EMAIL,
      fromName: SENDER_NAME,
      toEmail: email,
      ...(body.as === "parent"
        ? {
            subject: t("welcomeParent.subject"),
            htmlContent: buildWelcomeParentEmail(t, body.locale, {
              firstName: body.firstName,
              verificationUrl,
              dashboardUrl: `${origin}${ROUTES.customer.dashboard}`,
              shopUrl: `${origin}${ROUTES.shop}`,
              settingsUrl: `${origin}${ROUTES.settings}`,
            }),
          }
        : {
            subject: t("welcomeGedu.subject"),
            htmlContent: buildWelcomeGeduEmail(t, body.locale, {
              firstName: body.firstName,
              verificationUrl,
              dashboardUrl: `${origin}${ROUTES.gedu.dashboard}`,
              settingsUrl: `${origin}${ROUTES.settings}`,
            }),
          }),
      // Product mail to a person: a reply is a question for support.
      replyToEmail: SUPPORT_EMAIL,
    });
  } catch (error) {
    console.error("[auth/sign-up] welcome email failed", error);
  }
}

/**
 * A refusal that ends this pending sign-up, so its cookie goes with it: none
 * of them can be answered by sending the form again.
 */
function refused(status: number, code: string, error: string): NextResponse {
  const response = NextResponse.json({ error, code }, { status });
  clearPendingSignUp(response);
  return response;
}

/** The row was not clean and has been deleted: the provider's button again. */
function retry(): NextResponse {
  return refused(401, SIGN_UP_RETRY, "This sign-in cannot open an account.");
}

/** The account exists, but no session for it could be made. */
function signInFailed(userId: string, cause: unknown): NextResponse {
  console.error(`[auth/sign-up] account ${userId} created, but no session`, cause);
  return refused(
    500,
    ACCOUNT_CREATED_SIGN_IN_FAILED,
    "The account was created, but signing in failed.",
  );
}

/** A failure the form may simply send again; the cookie stays. */
function failed(): NextResponse {
  return NextResponse.json(
    { error: "The account could not be created. Please try again." },
    { status: 500 },
  );
}

function clearPendingSignUp(response: NextResponse): void {
  response.cookies.set(PENDING_SIGN_UP_COOKIE_NAME, "", {
    ...pendingSignUpCookieOptions(),
    maxAge: 0,
  });
}
