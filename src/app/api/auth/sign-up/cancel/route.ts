import { NextResponse } from "next/server";
import { isSupportedLocale } from "@/lib/constants/locales";
import {
  RETURN_PARAM,
  authStepUrl,
  resolveReturnTarget,
} from "@/lib/navigation/return-target";
import {
  PENDING_SIGN_UP_COOKIE_NAME,
  pendingSignUpCookieOptions,
} from "@/lib/pending-sign-up";
import { getOrigin } from "@/lib/url";

/**
 * POST /api/auth/sign-up/cancel
 *
 * The sign-up page's "Use another account": drops the pending sign-up and
 * answers a 303 to the login page, which the browser follows as a full-page
 * GET. Nothing else: the auth row the cookie named is left for the next
 * account creation on that address to replace.
 *
 * A form POST rather than a link, so nothing that merely follows links (a
 * prefetch, a crawler) ends a sign-up. Ending one is harmless either way: the
 * person presses the provider's button again.
 */
export async function POST(request: Request) {
  const { locale, target } = await readForm(request);
  const login = authStepUrl("login", target, { locale: locale ?? undefined });
  const response = NextResponse.redirect(`${getOrigin(request)}${login}`, {
    status: 303,
  });
  response.cookies.set(PENDING_SIGN_UP_COOKIE_NAME, "", {
    ...pendingSignUpCookieOptions(),
    maxAge: 0,
  });
  return response;
}

/**
 * What the sign-up page's form posts: the language it was read in, so the
 * login page opens in it too, and the return target, so the login page still
 * leads where the sign-in set out for. Anything that is not a supported
 * locale — a body that is not a form, a missing or made-up value — sends the
 * bare path, which the proxy prefixes by its usual ladder; the target is
 * caller-supplied and read as any return target is.
 */
async function readForm(request: Request) {
  try {
    const form = await request.formData();
    const locale = form.get("locale");
    const target = form.get(RETURN_PARAM);
    return {
      locale: isSupportedLocale(locale) ? locale : null,
      target: resolveReturnTarget(typeof target === "string" ? target : null),
    };
  } catch {
    return { locale: null, target: null };
  }
}
