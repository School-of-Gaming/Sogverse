import "server-only";
import { headers } from "next/headers";
import { getLocale } from "next-intl/server";
import { LOCALE_CONFIG, resolveLocale } from "@/lib/constants/locales";
import {
  phoneStartCountry,
  VISITOR_COUNTRY_HEADER,
  type PhoneFieldSetup,
} from "@/lib/phone-field-setup";

/**
 * This request's phone-number field setup, for a page that renders the field
 * to pass down.
 *
 * The visitor's country chooses the field's starting flag and nothing else: it
 * is never stored, logged or sent anywhere. Reading it makes the page dynamic,
 * which every page carrying the field already is.
 */
export async function readPhoneFieldSetup(): Promise<PhoneFieldSetup> {
  const [requestHeaders, locale] = await Promise.all([headers(), getLocale()]);
  const loadNames = LOCALE_CONFIG[resolveLocale(locale)].phoneCountryNames;
  return {
    defaultCountry: phoneStartCountry(requestHeaders.get(VISITOR_COUNTRY_HEADER)),
    labels: loadNames ? (await loadNames()).default : undefined,
  };
}
