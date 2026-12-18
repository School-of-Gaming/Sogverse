"use client";

import { useState } from "react";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Heading } from "@sog/ui";
import { z } from "zod";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from "@/components/ui/card";
import { useAdEventPush } from "@/components/consent/google-tag-manager";
import { GTM_EVENTS } from "@/lib/gtm-events";
import { gtmSignUpProduct } from "@/lib/gtm-sign-up";
import type { OAuthLoginError } from "@/lib/google-sign-in";
import { readApiError } from "@/lib/api/json-response";
import { useAuthRedirect } from "@/hooks/use-auth-redirect";
import type { PhoneFieldSetup } from "@/lib/phone-field-setup";
import {
  ACCOUNT_CREATED_SIGN_IN_FAILED,
  ACCOUNT_EXISTS,
  SIGN_UP_EXPIRED,
  SIGN_UP_RETRY,
  type ProviderSignUpRequest,
} from "@/services/users/provider-sign-up.contracts";
import { resolveLocale, type SupportedLocale } from "@/lib/constants/locales";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";
import {
  RETURN_PARAM,
  authStepHref,
  authStepUrl,
} from "@/lib/navigation/return-target";
import { GeduProfileFields, useGeduProfileFields } from "./gedu-profile-fields";
import { NameFields, useNameSchemaFields } from "./name-fields";
import { ParentAccountFields, useParentAccountFields } from "./parent-account-fields";

/** The name rules the register forms hold a parent and a Gedu to. */
function useNamesSchema() {
  return z.object(useNameSchemaFields());
}

/** The route the form posts to, and the one its way out posts to. */
const SIGN_UP_API = "/api/auth/sign-up";
const CANCEL_API = "/api/auth/sign-up/cancel";

export interface ProviderSignUpFormProps {
  /** Which account this form creates. */
  variant: "parent" | "gedu";
  /** The address the provider sign-in used, shown read-only. */
  email: string;
  /** The provider's name for the person, split into its halves, or empty strings. */
  initialFirstName: string;
  initialLastName: string;
  /**
   * The page the sign-in set out for, to land on once the account exists in
   * place of the variant's own landing, and to carry to login on every way
   * out. Already resolved: the callback read it with `readReturnTarget()`
   * before the signed pending sign-up cookie carried it here.
   */
  resolvedTarget: string | null;
  /** The phone field's starting country and country names, from the page. */
  phoneField: PhoneFieldSetup;
}

/**
 * Where a provider sign-in that found no account creates one: the fields its
 * register page would have asked for, minus the address and password the
 * provider already supplied.
 *
 * One component with two bodies, because the frame is the same statement for
 * both: there is no account for this sign-in yet, here is the address it used
 * and the way out if that is the wrong account, and below is what creates it.
 */
export function ProviderSignUpForm(props: ProviderSignUpFormProps) {
  return props.variant === "gedu" ? (
    <GeduSignUp {...props} />
  ) : (
    <ParentSignUp {...props} />
  );
}

/**
 * A full-page move to the login page, carrying the sentence it should show and
 * the return target, in the language this page is read in. A bare path would
 * fall back to the browser's language: a reader mid-sign-up has no stored one
 * yet.
 */
function leaveForLogin(
  locale: SupportedLocale,
  target: string | null,
  error: OAuthLoginError,
) {
  window.location.href = authStepUrl("login", target, { locale, query: { error } });
}

/**
 * What a refused sign-up does. The refusals that end the pending sign-up go
 * to the login page, where it starts again or the account is signed into; an
 * account that exists but has no session yet stays here with a sentence
 * saying so, the button still disabled, since sending again would be
 * refused. Anything else is a try-again: the form has already checked every
 * field the route would refuse, and the route's own English goes to the
 * console.
 */
type Refusal =
  | { kind: "left" }
  | { kind: "message"; key: "alreadyExists" | "signInFailed" | "failed"; retry: boolean };

async function handleRefusal(
  response: Response,
  locale: SupportedLocale,
  target: string | null,
): Promise<Refusal> {
  const error = await readApiError(response, "sign-up refused");
  switch (error.code) {
    case SIGN_UP_EXPIRED:
      leaveForLogin(locale, target, "sign_up_expired");
      return { kind: "left" };
    case SIGN_UP_RETRY:
      leaveForLogin(locale, target, "sign_up_retry");
      return { kind: "left" };
    case ACCOUNT_EXISTS:
      return { kind: "message", key: "alreadyExists", retry: false };
    case ACCOUNT_CREATED_SIGN_IN_FAILED:
      return { kind: "message", key: "signInFailed", retry: false };
    default:
      console.error("[provider-sign-up-form] sign-up refused:", response.status, error.message);
      return { kind: "message", key: "failed", retry: true };
  }
}

/**
 * The Gedu form's line under the submit, back to the parent form. It asks for
 * the parent variant outright, since an address that says nothing shows the
 * form the sign-in asked for, which is the Gedu one. The parent form has no
 * line the other way: a Gedu is registered from the Gedu registration page.
 */
function VariantSwitch() {
  const t = useTranslations("auth.signUp");

  return (
    <p className="text-center text-sm text-muted-foreground">
      {t.rich("switchToParent", {
        link: (chunks) => (
          <Link
            href={authStepHref("signUp", null, { as: "parent" })}
            className="text-act hover:underline"
          >
            {chunks}
          </Link>
        ),
      })}
    </p>
  );
}

/** The sentence a refused sign-up shows, in an alert above the fields. */
function RefusalMessage({
  refusal,
  target,
}: {
  refusal: Extract<Refusal, { kind: "message" }>;
  target: string | null;
}) {
  const t = useTranslations("auth.signUp");

  if (refusal.key === "failed") return <>{t("failed")}</>;
  return (
    <>
      {t.rich(refusal.key, {
        link: (chunks) => (
          <Link href={authStepHref("login", target)} className="font-medium underline">
            {chunks}
          </Link>
        ),
      })}
    </>
  );
}

function SignUpShell({
  title,
  email,
  target,
  alert,
  refusal,
  error,
  isLoading,
  onSubmit,
  variantSwitch,
  children,
}: {
  title: string;
  email: string;
  /** The return target, carried by every way out to login. */
  target: string | null;
  alert: React.ReactNode;
  refusal: Extract<Refusal, { kind: "message" }> | null;
  /** A refusal the form found itself, before posting. */
  error: string | null;
  isLoading: boolean;
  onSubmit: (e: React.FormEvent) => void;
  /** The Gedu form's way back to the parent one, a muted line under the submit. */
  variantSwitch?: React.ReactNode;
  children: React.ReactNode;
}) {
  const t = useTranslations("auth.signUp");
  const a = useTranslations("auth");
  const c = useTranslations("common");
  const locale = useLocale();

  return (
    <Card className="w-full max-w-2xl">
      <CardHeader className="space-y-1">
        <Heading level={1} step="section" align="center">{title}</Heading>
        <CardDescription className="text-center">{t("description")}</CardDescription>
      </CardHeader>
      {/* The address, and the way out, sit outside the form: the way out is a
          form of its own (a POST the server answers with a redirect), and
          forms do not nest. */}
      <div className="px-6 pb-4">
        <Field
          label={c("email")}
          htmlFor="email"
          labelAction={
            <form method="post" action={CANCEL_API} className="text-sm">
              {/* So the login page it lands on opens in this page's language,
                  and still leads to the page the sign-in set out for. */}
              <input type="hidden" name="locale" value={locale} />
              {target !== null && (
                <input type="hidden" name={RETURN_PARAM} value={target} />
              )}
              <span className="text-muted-foreground">{t("notYou")} </span>
              <Button
                type="submit"
                variant="link"
                className="h-auto p-0 text-sm"
                disabled={isLoading}
              >
                {t("useAnotherAccount")}
              </Button>
            </form>
          }
        >
          {/* Drawn exactly as the settings page draws a parent's address:
              disabled, on the lifted background. Nothing on this page changes
              the address; the link beside it is how a different one is
              chosen. */}
          <Input
            id="email"
            type="email"
            value={email}
            disabled
            className="bg-lifted"
          />
        </Field>
      </div>
      <form onSubmit={onSubmit}>
        <CardContent className="space-y-4">
          {alert}
          {(error || refusal) && (
            <Alert variant="destructive">
              <AlertDescription>
                {refusal ? <RefusalMessage refusal={refusal} target={target} /> : error}
              </AlertDescription>
            </Alert>
          )}
          {children}
        </CardContent>
        <CardFooter className="flex flex-col space-y-4">
          <Button type="submit" className="w-full" disabled={isLoading}>
            {isLoading ? a("register.creatingAccount") : c("createAccount")}
          </Button>
          {variantSwitch}
        </CardFooter>
      </form>
    </Card>
  );
}

/**
 * The submit both variants share, once each has built its body: the post, the
 * refusals and the busy flag. `onCreated` runs on success and leaves the page.
 */
function useSignUpSubmit(target: string | null) {
  const c = useTranslations("common");
  const locale = resolveLocale(useLocale());
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Extract<Refusal, { kind: "message" }> | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const submit = async (
    body: ProviderSignUpRequest,
    onCreated: () => Promise<void> | void,
  ) => {
    // Synchronously, before any await: the button must not re-enable between
    // the click and the navigation that follows success.
    setIsLoading(true);

    try {
      const response = await fetch(SIGN_UP_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const outcome = await handleRefusal(response, locale, target);
        // Leaving: still busy, the document is about to unload.
        if (outcome.kind === "left") return;
        setRefusal(outcome);
        // Only a try-again re-enables the button; an account that exists must
        // not be sent again.
        if (outcome.retry) setIsLoading(false);
        return;
      }

      // The document is unloading: leave isLoading set.
      await onCreated();
    } catch {
      setError(c("unexpectedError"));
      setIsLoading(false);
    }
  };

  /** Clears what the last attempt showed, before a new one is checked. */
  const reset = () => {
    setError(null);
    setRefusal(null);
  };

  return { error, setError, refusal, isLoading, submit, reset };
}

function ParentSignUp({
  email,
  initialFirstName,
  initialLastName,
  resolvedTarget: target,
  phoneField,
}: ProviderSignUpFormProps) {
  const t = useTranslations("auth");
  const locale = resolveLocale(useLocale());
  const { completeSignIn } = useAuthRedirect(target);
  const adEvents = useAdEventPush();
  const [firstName, setFirstName] = useState(initialFirstName);
  const [lastName, setLastName] = useState(initialLastName);
  const account = useParentAccountFields();
  const namesSchema = useNamesSchema();
  const { error, setError, refusal, isLoading, submit, reset } = useSignUpSubmit(target);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    reset();

    // Before the busy flag, so a refused submit leaves the form as usable as
    // it was.
    const accountError = account.validate();
    if (accountError) {
      setError(accountError);
      return;
    }

    const names = namesSchema.safeParse({ firstName, lastName });
    if (!names.success) {
      setError(names.error.errors[0].message);
      return;
    }

    // The `sign_up` below and the route's lead share this id, and the product
    // that push names is read beside the post, as on the register form.
    const eventId = crypto.randomUUID();
    const signUpProduct = adEvents.isOpen
      ? gtmSignUpProduct(target)
      : Promise.resolve(null);

    await submit(
      {
        as: "parent",
        firstName: names.data.firstName,
        lastName: names.data.lastName,
        ...account.requestBody,
        locale,
        eventId,
      },
      async () => {
        // The register form's event, from the register form's page: the same
        // account creation, begun with a provider instead of a password.
        adEvents.push({
          event: GTM_EVENTS.accountCreated,
          event_id: eventId,
          ecommerce: await signUpProduct,
          page_path: AUTH_STEP_PAGES.register,
        });
        // Full-page: the response signed this browser in, and the browser's
        // Supabase client only learns that from a fresh document.
        completeSignIn("customer");
      },
    );
  };

  return (
    <SignUpShell
      title={t("signUp.title")}
      email={email}
      target={target}
      error={error}
      refusal={refusal}
      isLoading={isLoading}
      onSubmit={handleSubmit}
      alert={
        <Alert variant="info">
          <div>
            <AlertTitle sentence>{t("register.parentAccountAlertTitle")}</AlertTitle>
            <AlertDescription>{t("register.parentAccountAlertDescription")}</AlertDescription>
          </div>
        </Alert>
      }
    >
      <NameFields
        firstLabel={t("register.parentFirstName")}
        lastLabel={t("register.parentLastName")}
        firstName={firstName}
        lastName={lastName}
        setFirstName={setFirstName}
        setLastName={setLastName}
        disabled={isLoading}
      />
      <ParentAccountFields fields={account} phoneField={phoneField} disabled={isLoading} />
    </SignUpShell>
  );
}

function GeduSignUp({
  email,
  initialFirstName,
  initialLastName,
  resolvedTarget: target,
  phoneField,
}: ProviderSignUpFormProps) {
  const t = useTranslations("auth");
  const c = useTranslations("common");
  const locale = resolveLocale(useLocale());
  const { completeSignIn } = useAuthRedirect(target);
  const [firstName, setFirstName] = useState(initialFirstName);
  const [lastName, setLastName] = useState(initialLastName);
  const profile = useGeduProfileFields();
  const namesSchema = useNamesSchema();

  const { error, setError, refusal, isLoading, submit, reset } = useSignUpSubmit(target);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    reset();

    const names = namesSchema.safeParse({ firstName, lastName });
    if (!names.success) {
      setError(names.error.errors[0].message);
      return;
    }

    const profileError = profile.validate();
    if (profileError) {
      setError(profileError);
      return;
    }

    await submit(
      {
        as: "gedu",
        firstName: names.data.firstName,
        lastName: names.data.lastName,
        ...profile.requestBody,
        locale,
      },
      // Full-page: the response signed this browser in as a Gedu, and the
      // root layout has to re-run to know it.
      () => completeSignIn("gedu"),
    );
  };

  return (
    <SignUpShell
      title={t("signUp.geduTitle")}
      email={email}
      target={target}
      error={error}
      refusal={refusal}
      isLoading={isLoading}
      onSubmit={handleSubmit}
      variantSwitch={<VariantSwitch />}
      alert={
        <Alert variant="info">
          <div>
            <AlertTitle sentence>{t("registerGedu.certificationAlertTitle")}</AlertTitle>
            <AlertDescription>{t("registerGedu.certificationAlertDescription")}</AlertDescription>
          </div>
        </Alert>
      }
    >
      <NameFields
        firstLabel={c("firstName")}
        lastLabel={c("lastName")}
        firstName={firstName}
        lastName={lastName}
        setFirstName={setFirstName}
        setLastName={setLastName}
        disabled={isLoading}
      />
      <GeduProfileFields fields={profile} phoneField={phoneField} disabled={isLoading} />
    </SignUpShell>
  );
}
