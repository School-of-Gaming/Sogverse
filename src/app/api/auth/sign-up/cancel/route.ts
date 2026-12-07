import { NextResponse } from "next/server";
import { ROUTES } from "@/lib/constants/routes";
import { isSupportedLocale } from "@/lib/constants/locales";
import { localizeInternalPath } from "@/lib/navigation/locale-path";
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
  const locale = await readLocale(request);
  const login = locale ? localizeInternalPath(ROUTES.login, locale) : ROUTES.login;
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
 * The language the sign-up page was read in, posted by its form so the login
 * page opens in it too. Anything that is not a supported locale — a body that
 * is not a form, a missing or made-up value — sends the bare path, which the
 * proxy prefixes by its usual ladder.
 */
async function readLocale(request: Request) {
  try {
    const candidate = (await request.formData()).get("locale");
    return isSupportedLocale(candidate) ? candidate : null;
  } catch {
    return null;
  }
}
