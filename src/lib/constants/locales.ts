// =============================================================================
// UI LOCALE constants (next-intl)
// =============================================================================
//
// This file owns the **UI locale** system — which translation of the web app
// the user sees (English, Finnish, Swedish, French, Klingon, ...). It backs:
//   - the `[locale]` URL segment (the authority — a prefixed URL renders in
//                                 its own locale, whatever is stored)
//   - profiles.locale            (DB column)
//   - the `locale` cookie        (the hint the bare-path redirect ladder reads;
//                                 written by the picker and the sign-in flows)
//   - the LocalePicker dropdown in the header
//   - next-intl's getTranslations / useTranslations
//
// **Not the same as spoken languages.** "Spoken languages" are the human
// languages a user speaks / a club is delivered in (Finnish, English, Swedish,
// ...) — the `spoken_language` enum, stored in `products.spoken_language_code`
// and the `profiles.spoken_languages` array. That system is owned by
// ./spoken-languages.ts, this file's sibling.
//
// We use the word **locale** for UI translation (matches next-intl's
// `useLocale()` and Unicode/ICU terminology) and **spoken language** for human
// fluency. They are deliberately named differently — see CLAUDE.md and
// src/i18n/CLAUDE.md.
//
// Adding a locale is a checklist, not a one-liner: `LOCALE_CONFIG` entry → flag
// registration → messages loader → the `messages/<code>/` directory → a slug
// column in the pathnames map → the indexed-or-not decision → the phone
// field's country names and listed-first countries. The full checklist lives in src/i18n/CLAUDE.md ("Adding a locale").
// The translation-completeness CI script discovers each locale directory under
// `messages/` on its own and needs no edit.

import type Stripe from "stripe";
import type { Labels } from "react-phone-number-input";
import type { FlagCountry } from "@/components/ui/flags";

/**
 * The Stripe locale codes we may hand to *either* Stripe surface we localize —
 * Checkout sessions and the Billing Portal. The two enums are close but not
 * identical (the portal ships extra English regions), so the intersection is
 * the only set safe to use from one config field. `import type` keeps the
 * Stripe SDK out of every bundle that reads a locale label.
 */
type StripeLocale = Stripe.Checkout.SessionCreateParams.Locale &
  Stripe.BillingPortal.SessionCreateParams.Locale;

interface LocaleDefinition {
  /** English name of the language, for admin-facing UI. */
  label: string;
  /** The language's own name, for the user-facing picker. */
  nativeLabel: string;
  /**
   * Flag rendered beside the locale. `FlagCountry` is the registry in
   * src/components/ui/flags.ts, so a locale whose flag was never imported fails
   * to compile. `"KLINGON"` is the one non-country value — the picker draws it
   * inline rather than from country-flag-icons.
   */
  country: FlagCountry | "KLINGON";
  /**
   * Locale to render Stripe's own chrome in. `"auto"` means "let Stripe read
   * the browser's Accept-Language" — the honest answer for a locale Stripe does
   * not speak, rather than silently picking the wrong language.
   */
  stripe: StripeLocale;
  /**
   * The BCP 47 tag every `Intl` API and `toLocale*String` call formats with for
   * this locale — the one place a locale's date, clock, list and number
   * conventions are decided. It is separate from the locale code because a bare
   * code such as `en` means US conventions to `Intl`, while our English is UK
   * English. A regional locale added later gets its own entry with its own tag
   * (`en-us` → `"en-US"`).
   */
  formatting: string;
  /**
   * The phone-number field's translated country names, from the field
   * library's own label files, or `null` for the library's built-in English
   * names. A loader, so a page loads only its own locale's file.
   */
  phoneCountryNames: (() => Promise<{ default: Labels }>) | null;
}

/**
 * Every supported locale, **in picker order — Klingon always last.** `tlh` is a
 * novelty easter egg, so it never sits among the languages someone might
 * actually need; real locales go before it. A unit test pins
 * `SUPPORTED_LOCALES.at(-1) === "tlh"`.
 *
 * **Codes are bare language subtags** (`fr`, not `fr-FR`), **and a bare code is
 * never renamed.** A bare code is the generic variant of its language and
 * serves every speaker with no closer match; a regional variant is added
 * *beside* it as lowercase `lang-region` (`/es-mx/` next to `/es/`) — one entry
 * here, one catalog, one column in every translated entry of the pathnames map,
 * and the `hreflang` set, the sitemap and the robots disallow all iterate this
 * list. Nothing is redirected or renamed to make room for a region, so a URL
 * that worked keeps working. Two things that follow: the `locale` column and
 * cookie carry the longer code, and **nothing may assume a locale segment is
 * two letters** — the URL prefix matcher and the path normalizer test
 * membership in this list, never a shape. `detectLocaleFromHeader` already
 * prefers an exact tag match over a language-subtag one.
 *
 * Written out as a literal tuple rather than derived from `LOCALE_CONFIG`'s
 * keys: `Object.keys` is typed `string[]`, and narrowing it back to this tuple
 * would take exactly the kind of type assertion the lint config bans. The tuple
 * is what lets `z.enum(SUPPORTED_LOCALES)` compile at its call sites, and the
 * two stay in lockstep anyway — `LOCALE_CONFIG` below `satisfies` a record
 * keyed by this union, so a locale here with no config (or a config with no
 * locale here) fails the build, and a unit test pins the order.
 */
export const SUPPORTED_LOCALES = ["en", "fi", "sv", "fr", "tlh"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/**
 * The single definition of everything that varies per locale. Nothing
 * downstream keeps a parallel map — the Stripe checkout and billing-portal
 * routes used to hand-maintain one each, and a new locale meant remembering
 * both.
 *
 * Keep the entries in `SUPPORTED_LOCALES` order (the compiler enforces that the
 * key *sets* match; only the order is on the author).
 */
export const LOCALE_CONFIG = {
  en: {
    label: "English",
    nativeLabel: "English",
    country: "GB",
    stripe: "en",
    formatting: "en-GB",
    phoneCountryNames: null,
  },
  fi: {
    label: "Finnish",
    nativeLabel: "Suomi",
    country: "FI",
    stripe: "fi",
    formatting: "fi",
    phoneCountryNames: () => import("react-phone-number-input/locale/fi.json"),
  },
  sv: {
    label: "Swedish",
    nativeLabel: "Svenska",
    country: "SE",
    stripe: "sv",
    formatting: "sv",
    phoneCountryNames: () => import("react-phone-number-input/locale/sv.json"),
  },
  fr: {
    label: "French",
    nativeLabel: "Français",
    country: "FR",
    stripe: "fr",
    formatting: "fr",
    phoneCountryNames: () => import("react-phone-number-input/locale/fr.json"),
  },
  // Klingon stays last — see the ordering rule on SUPPORTED_LOCALES.
  tlh: {
    label: "Klingon",
    nativeLabel: "Klingon",
    country: "KLINGON",
    stripe: "auto",
    // Klingon formats its dates, clocks and lists as English.
    formatting: "en-GB",
    phoneCountryNames: null,
  },
} as const satisfies Record<SupportedLocale, LocaleDefinition>;

export const DEFAULT_LOCALE: SupportedLocale = "en";

// Server-side default for next-intl's date/time formatters (useFormatter).
// Not auto-detected from the browser — HTTP headers don't carry timezone.
// Only affects next-intl formatters, not date-fns-tz which handles its own
// timezone logic. Helsinki chosen as most users are in Finland/Sweden (±1h).
// Used in both src/i18n/request.ts (server) and src/providers/index.tsx (client).
export const DEFAULT_TIMEZONE = "Europe/Helsinki";

/**
 * Walk an Accept-Language header in priority order and return the first
 * supported locale, or `null` when the header asked for nothing we ship (and
 * when there is no header at all).
 *
 * Handles the full ranked header so users whose primary language is
 * unsupported but who list a supported language lower in the preference
 * list still get a match. Also accepts a single tag like "fi-FI"
 * (navigator.language) — treated as a one-entry list with implicit q=1.
 *
 * Each entry is tried as a whole tag first, then truncated to its language
 * subtag (RFC 4647 "lookup"). Today every supported locale is a bare language
 * code, so the exact pass never decides anything — it exists so that the day we
 * ship a region-qualified locale (see the tripwire on `LOCALE_CONFIG`), a
 * browser asking for `fr-CA` gets `fr-CA` instead of falling through to `fr`.
 *
 * Quality order stays the outer loop: a caller's higher-ranked language beats a
 * lower-ranked exact tag, because "the language I actually want" outranks "the
 * region variant you happen to have".
 *
 * Most callers want `detectLocaleFromHeader` below, which folds the no-match
 * case into `DEFAULT_LOCALE`. Reach for this one only when "we could not match
 * this browser" has to stay distinguishable from "this browser asked for
 * English" — measurement being the case in hand: a German-only visitor picking
 * French is a missing-locale finding, not us guessing English wrongly, and the
 * two are the same value once the fallback is applied.
 */
export function matchLocaleFromHeader(
  header: string | null,
): SupportedLocale | null {
  if (!header) return null;

  // Parse into { tag, q } entries sorted by descending quality
  const entries: { tag: string; q: number }[] = [];
  for (const entry of header.split(",")) {
    const parts = entry.trim().split(";");
    const tag = parts[0].trim();
    if (!tag) continue;

    let q = 1;
    for (let i = 1; i < parts.length; i++) {
      const param = parts[i].trim();
      if (param.startsWith("q=")) {
        q = parseFloat(param.slice(2));
        if (isNaN(q)) q = 0;
      }
    }
    entries.push({ tag, q });
  }

  entries.sort((a, b) => b.q - a.q);

  for (const { tag } of entries) {
    // Language tags are case-insensitive per RFC 5646; our codes are lowercase.
    const full = tag.toLowerCase();
    if (isSupportedLocale(full)) return full;

    const lang = full.split("-")[0];
    if (isSupportedLocale(lang)) return lang;
  }

  return null;
}

/**
 * The locale to *render* for a request carrying this Accept-Language header:
 * the best supported match, or `DEFAULT_LOCALE` when there is none. Serving a
 * page has to name some locale, so every no-match path — no header, an empty
 * one, a browser asking only for languages we don't ship — resolves to English
 * here.
 */
export function detectLocaleFromHeader(
  header: string | null,
): SupportedLocale {
  return matchLocaleFromHeader(header) ?? DEFAULT_LOCALE;
}

/**
 * What a request's `Accept-Language` header negotiated to — a supported locale,
 * or `"none"` when the browser asked only for languages we don't ship (or sent
 * no header at all).
 *
 * `"none"` is a distinct value on purpose. The render path folds every no-match
 * case into `DEFAULT_LOCALE`, but for measurement that conflation is fatal: a
 * German-only visitor switching to French would otherwise read as "overrode a
 * correct English guess", when the finding is really "we don't ship their
 * language". One is a detection bug, the other is a roadmap item.
 *
 * Lives here rather than beside the analytics events that carry it: it is a
 * fact about locale detection, and the server components that read it must not
 * be one deleted `type` keyword away from pulling the client analytics module
 * into their bundle.
 */
export type DetectedLocale = SupportedLocale | "none";

/**
 * The `DetectedLocale` for a request carrying this `Accept-Language` header —
 * `matchLocaleFromHeader` with the no-match case named. The `"none"` sentinel
 * is declared directly above, so the coercion into it belongs here too rather
 * than being spelled out at each call site.
 */
export function toDetectedLocale(header: string | null): DetectedLocale {
  return matchLocaleFromHeader(header) ?? "none";
}

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return (
    typeof value === "string" &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

/**
 * Validate a user-supplied locale value and fall back to `DEFAULT_LOCALE`. Use
 * this when reading `profiles.locale` or a locale from a request body — it
 * narrows `unknown` to `SupportedLocale` in one step without per-call-site
 * casts.
 *
 * Where a request's `Accept-Language` should be tried before English, don't use
 * this: narrow with `isSupportedLocale` and fall through to
 * `detectLocaleFromHeader` at the call site.
 */
export function resolveLocale(value: unknown): SupportedLocale {
  return isSupportedLocale(value) ? value : DEFAULT_LOCALE;
}

/**
 * The Stripe locale to render Stripe's own chrome in, for a locale value we do
 * not trust yet (a stored `profiles.locale`, a resolved request locale).
 *
 * Anything we don't recognise — including a locale Stripe has no translation
 * for — becomes `"auto"`, which tells Stripe to read the browser's
 * Accept-Language. Both Stripe surfaces we localize (Checkout, Billing Portal)
 * call this, so the mapping is stated once in `LOCALE_CONFIG`.
 */
export function stripeLocaleOrAuto(value: unknown): StripeLocale {
  return isSupportedLocale(value) ? LOCALE_CONFIG[value].stripe : "auto";
}

/**
 * The `Intl` locale tag to format with for an app locale. Every `Intl.*`
 * constructor and `toLocale*String` call that renders for a reader takes this,
 * never the app locale itself. Takes a plain string because next-intl's
 * `useLocale()` returns one; anything unsupported formats as `DEFAULT_LOCALE`.
 */
export function formattingLocale(locale: string): string {
  return LOCALE_CONFIG[resolveLocale(locale)].formatting;
}
