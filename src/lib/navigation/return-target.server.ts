import "server-only";

import { headers } from "next/headers";
import { getLocale } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import {
  RETURN_TARGET_HEADER,
  authStepHref,
  resolveReturnTarget,
} from "@/lib/navigation/return-target";

/**
 * Send a visitor a server component found signed out to the login page,
 * carrying the page they asked for: the target the proxy stamped on this
 * request, since a server component cannot read its own URL.
 */
export async function redirectToSignIn(): Promise<never> {
  const [requestHeaders, locale] = await Promise.all([headers(), getLocale()]);
  const target = resolveReturnTarget(requestHeaders.get(RETURN_TARGET_HEADER));
  return redirect({ href: authStepHref("login", target), locale });
}
