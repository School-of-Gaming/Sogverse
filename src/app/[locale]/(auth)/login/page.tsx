import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { localizedPageMetadata } from "@/lib/metadata/localized-page";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";
import { LoginForm } from "@/components/auth";
import { isOAuthLoginError } from "@/lib/google-sign-in";
import { readReturnTarget } from "@/lib/navigation/return-target";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("metadata");
  const shared = await localizedPageMetadata(AUTH_STEP_PAGES.login, await getLocale());
  return {
    ...shared,
    title: t("pages.signIn"),
    description: t("descriptions.signIn"),
    // Spread rather than replaced: Next assigns a child's `openGraph` over its
    // parent's wholesale, so a block declared here without the shared one loses
    // the card image and the locale along with it.
    openGraph: {
      ...shared.openGraph,
      title: t("og.pages.signIn.title"),
      description: t("og.pages.signIn.description"),
    },
  };
}

/**
 * The return target is read server-side — see the note on the register page. So is
 * `?error=`, the code the Google sign-in callback bounces a failure back with;
 * only the codes that route sends are passed on, and anything else shows
 * nothing.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const { error } = query;
  return (
    <LoginForm
      resolvedTarget={readReturnTarget(query)}
      oauthError={isOAuthLoginError(error) ? error : null}
    />
  );
}
