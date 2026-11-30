import { isSupportedCountry } from "libphonenumber-js";
import type { Country, Labels } from "react-phone-number-input";

/**
 * What a phone-number field needs from the request that renders it: the
 * country an empty field starts on, and the country names its dropdown shows.
 * Resolved by the page on the server and passed down, so the field paints in
 * its final state and only the page's own language of country names ships.
 */
export interface PhoneFieldSetup {
  /** `undefined` starts the field in international format, on no country. */
  defaultCountry: Country | undefined;
  /** `undefined` is the field library's own English names. */
  labels: Labels | undefined;
}

/**
 * The request header Vercel's edge sets to the visitor's country, as an
 * ISO 3166-1 alpha-2 code worked out from their IP address.
 */
export const VISITOR_COUNTRY_HEADER = "x-vercel-ip-country";

/**
 * The country an empty phone-number field starts on, from the visitor-country
 * header's value: that country when the field knows its dialling code, else
 * none.
 *
 * With no country the field starts in international format and the visitor
 * types their calling code or picks a flag. There is deliberately no fallback
 * from the page's language — a language does not name a country — so a
 * missing header (local development, previews) and a value the field cannot
 * use (Vercel's `XX` for unknown, anything but an upper-case code) both answer
 * `undefined`.
 */
export function phoneStartCountry(
  headerValue: string | null | undefined,
): Country | undefined {
  return headerValue && isSupportedCountry(headerValue) ? headerValue : undefined;
}
