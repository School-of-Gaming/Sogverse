import type { Country } from "react-phone-number-input";
import type { FlagCountry } from "@/components/ui/flags";

/**
 * The countries listed first in the phone-number field's country dropdown, in
 * this order, above every other country. A convenience for the countries most
 * of our numbers come from — **not an allow-list**: the field accepts a valid
 * number from any country.
 *
 * Typed against `FlagCountry` as well as react-phone-number-input's `Country`
 * because these are the flags the field draws without loading anything (see
 * src/components/ui/flags.ts); every other country's flag is fetched when it is
 * shown.
 *
 * **Deliberately not the locale list.** The two drift on purpose and neither is
 * derived from the other: `US` is here with no matching UI locale, and `tlh` is
 * a UI locale with no country at all. Shipping a new locale therefore does not
 * imply adding its country here.
 */
export const PHONE_COUNTRIES_LISTED_FIRST = [
  "FI",
  "FR",
  "GB",
  "SE",
  "US",
] as const satisfies readonly (FlagCountry & Country)[];

/** Strip the leading '+' from an E.164 phone number for DB storage, or return null if empty. */
export function toE164Digits(phone: string): string | null {
  return phone ? phone.replace(/^\+/, "") : null;
}

/**
 * A phone number a registration form sent, as the `profiles.phone` CHECK
 * stores it (`^\d{7,15}$`): its digits, `""` for no number, or `null` for a
 * number that cannot be stored, which the caller refuses with a 400.
 */
export function phoneDigitsForStorage(phone: string | undefined): string | null {
  if (!phone || !phone.trim()) return "";
  const digits = toE164Digits(phone);
  if (!digits || !/^\d{7,15}$/.test(digits)) return null;
  return digits;
}
