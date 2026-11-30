import type { PhoneFieldSetup } from "@/lib/phone-field-setup";

/**
 * The phone field's setup with no visitor country and the library's English
 * names — what a page renders when the request carries no country header.
 */
export const NO_COUNTRY_PHONE_FIELD: PhoneFieldSetup = {
  defaultCountry: undefined,
  labels: undefined,
};
