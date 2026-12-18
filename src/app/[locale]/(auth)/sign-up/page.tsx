import type { Metadata } from "next";
import { cookies } from "next/headers";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { authStepHref } from "@/lib/navigation/return-target";
import { PENDING_SIGN_UP_COOKIE_NAME } from "@/lib/pending-sign-up";
import { resolvePendingSignUp } from "@/lib/pending-sign-up.server";
import { namesFromProviderMetadata } from "@/lib/provider-identity.server";
import type { OAuthLoginError, SignUpAs } from "@/lib/google-sign-in";
import { readPhoneFieldSetup } from "@/lib/phone-field-setup.server";
import { ProviderSignUpForm } from "@/components/auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("metadata.pages");
  return {
    title: t("createAccount"),
    robots: { index: false, follow: false },
  };
}

/**
 * Where a provider sign-in that found no account creates one. The visitor is
 * signed out: what carries the sign-in here is the pending sign-up cookie the
 * OAuth callback set, checked against its auth row before the form is shown.
 *
 * The form is the account the sign-in set out to create, unless `?as=parent`
 * or `?as=gedu` asks for the other one: the Gedu form links to the parent
 * form that way.
 */
export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ as?: string | string[] }>;
}) {
  const [{ as: asParam }, cookieStore, locale] = await Promise.all([
    searchParams,
    cookies(),
    getLocale(),
  ]);

  // Every way out to login carries the page the sign-in set out for.
  const toLogin = (target: string | null, error?: OAuthLoginError) => {
    redirect({
      href: authStepHref("login", target, error ? { error } : {}),
      locale,
    });
  };

  const state = await resolvePendingSignUp(
    cookieStore.get(PENDING_SIGN_UP_COOKIE_NAME)?.value,
  );
  switch (state.kind) {
    case "expired":
      toLogin(state.redirect, "sign_up_expired");
      return null;
    // The account exists now: signing in reaches it.
    case "exists":
      toLogin(state.redirect);
      return null;
    case "retry":
      toLogin(state.redirect, "sign_up_retry");
      return null;
    case "ready":
      break;
  }

  const phoneField = await readPhoneFieldSetup();
  const { firstName, lastName } = namesFromProviderMetadata(state.userMetadata);

  return (
    <ProviderSignUpForm
      variant={variantFor(asParam, state.pending.as)}
      email={state.email}
      initialFirstName={firstName}
      initialLastName={lastName}
      resolvedTarget={state.pending.redirect}
      phoneField={phoneField}
    />
  );
}

/** The address's `as` when it names a variant exactly, else the cookie's. */
function variantFor(param: string | string[] | undefined, pending: SignUpAs): SignUpAs {
  return param === "parent" || param === "gedu" ? param : pending;
}
