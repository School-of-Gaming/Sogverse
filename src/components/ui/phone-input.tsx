"use client";

import { Suspense, use, type ComponentProps } from "react";
import { useLocale } from "next-intl";
import PhoneInput, { type Country, type FlagProps } from "react-phone-number-input";
import "react-phone-number-input/style.css";
import { FLAGS } from "@/components/ui/flags";
import { PHONE_FLAG_LOADERS } from "@/components/ui/phone-flag-loaders";
import { formattingLocale } from "@/lib/constants/locales";
import { PHONE_COUNTRIES_LISTED_FIRST } from "@/lib/constants/phone";
import type { PhoneFieldSetup } from "@/lib/phone-field-setup";
import { isKeyOf } from "@/lib/type-guards";

/**
 * The dropdown's order: "International" first, then our listed-first
 * countries, a divider, and every other country alphabetically by its name in
 * the page's language. `🌐` is the library's token for the International
 * option. Module scope, so the prop keeps a stable identity.
 */
const countryOptionsOrder: NonNullable<
  ComponentProps<typeof PhoneInput>["countryOptionsOrder"]
> = ["🌐", ...PHONE_COUNTRIES_LISTED_FIRST, "|"];

/**
 * Each country's flag SVG markup, loaded once per country on first show and
 * kept, so a promise `use()` reads keeps its identity across renders.
 */
const flagSvgs = new Map<Country, Promise<string | null>>();

/**
 * `null` when the flag's chunk failed to load — a dropped connection, or a
 * page from before a deploy asking for a chunk that is gone. The slot stays
 * empty rather than taking the form down with it, and the failure is kept so
 * a re-render does not retry in a loop.
 */
function loadFlagSvg(country: Country): Promise<string | null> {
  let svg = flagSvgs.get(country);
  if (!svg) {
    svg = PHONE_FLAG_LOADERS[country]().then(
      (flagModule) => flagModule.default,
      () => null,
    );
    flagSvgs.set(country, svg);
  }
  return svg;
}

function LoadedFlag({ country, countryName }: FlagProps) {
  const svg = use(loadFlagSvg(country));
  if (svg === null) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a data: URI of a bundled SVG; next/image has nothing to fetch or optimise
    <img
      src={`data:image/svg+xml,${encodeURIComponent(svg)}`}
      alt={countryName}
      className="block h-full w-full"
    />
  );
}

/**
 * The selected country's flag. The listed-first countries' flags are in the
 * bundle and draw at once; any other country's is fetched the first time it is
 * shown — never from the library's default flag CDN. The library's icon slot
 * already has its final size, so a flag arriving late fills it without moving
 * anything.
 */
function PhoneFieldFlag({ country, countryName }: FlagProps) {
  if (isKeyOf(FLAGS, country)) {
    const Flag = FLAGS[country];
    return <Flag title={countryName} />;
  }
  return (
    <Suspense fallback={null}>
      <LoadedFlag country={country} countryName={countryName} />
    </Suspense>
  );
}

/**
 * International phone input. Accepts a number from any country and outputs
 * E.164 (e.g. "+358401234567").
 *
 * `defaultCountry` and `labels` come from the page's `PhoneFieldSetup`, and
 * both are required so no caller silently falls back to a hard-coded country:
 * an empty field starts on the visitor's country, or on none. A non-empty value
 * keeps its own country whatever `defaultCountry` says.
 */
export function InternationalPhoneInput({
  value,
  onChange,
  defaultCountry,
  labels,
  id,
  className,
}: PhoneFieldSetup & {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  id?: string;
  className?: string;
}) {
  // The library sorts the country names with `localeCompare`; left to the
  // runtime's default locale, the server and a Finnish or Swedish browser order
  // Å, Ä and Ö differently and the dropdown fails to hydrate.
  const locale = useLocale();
  return (
    <PhoneInput
      id={id}
      international
      defaultCountry={defaultCountry}
      labels={labels}
      locales={formattingLocale(locale)}
      countryOptionsOrder={countryOptionsOrder}
      addInternationalOption={true}
      flagComponent={PhoneFieldFlag}
      value={value}
      onChange={onChange}
      className={
        className ??
        // text-base (16px): matches the shared Input — a sub-16px field makes
        // iOS Safari auto-zoom on focus and horizontal-scroll the page.
        "flex h-10 w-full rounded-md border border-border bg-background px-3 py-2 text-base ring-offset-background focus-within:ring-2 focus-within:ring-act focus-within:ring-offset-2"
      }
    />
  );
}
