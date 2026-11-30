"use client";

import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryProvider } from "./query-provider";
import { AuthProvider } from "./auth-provider";
import { LocaleProvider } from "./locale-provider";
import { TimezoneProvider } from "./timezone-provider";
import { NowProvider } from "./now-provider";
import { UtmProvider } from "./utm-provider";
import { ConsentProvider } from "@/components/consent";
import { LocaleSwitchPathsProvider } from "@/i18n/locale-switch-paths";
import type { ConsentState } from "@/lib/consent";
import type { DocumentAdScripts } from "@/lib/gtm";
import type { Attribution } from "@/lib/utm";
import type { AuthenticatedUser, Profile } from "@/types";
import {
  DEFAULT_TIMEZONE,
  type DetectedLocale,
} from "@/lib/constants/locales";

interface ProvidersProps {
  children: ReactNode;
  initialUser?: AuthenticatedUser | null;
  initialProfile?: Profile | null;
  initialLocale: string;
  /**
   * Server-resolved timezone for the viewer (validated `timezone` cookie or
   * `DEFAULT_TIMEZONE` fallback). Seeds `TimezoneProvider` so the first
   * client render matches SSR; the provider's post-mount detection
   * replaces it if the browser disagrees. See `src/providers/timezone-provider.tsx`.
   */
  initialTimezone: string;
  /**
   * Server's `new Date()` at request time. Seeds `NowProvider` so the first
   * client render matches SSR; the 30s tick takes over after mount.
   */
  initialNow: Date;
  /**
   * The sanitised attribution from this request's `x-utm` header — the five
   * tag fields, each a value or null, and any click ids. Seeds `UtmProvider` once and is never
   * re-synced — a language switch re-runs the document layout against a URL
   * that no longer carries the params. See `src/providers/utm-provider.tsx`.
   */
  initialUtm: Attribution;
  /**
   * The server's parse of the `sog_consent` cookie, or `null` when the visitor
   * has not answered a question of the current version. Seeds `ConsentProvider`
   * so the server render and the first client render agree about which optional
   * scripts exist — anything else would mount or unmount a third-party script
   * at hydration. Never re-synced: the provider is the only writer.
   */
  initialConsent: ConsentState | null;
  /**
   * Set when the proxy issued this document for the advertising scripts (the
   * `x-ad-scripts` request header), with the request's CSP nonce; `null`
   * otherwise. Handed to `ConsentProvider`, where the advertising gate reads
   * it. A per-request fact the document keeps for its whole life.
   */
  adScripts: DocumentAdScripts | null;
  /**
   * What this request's `Accept-Language` header negotiated to, or `"none"`
   * when the browser asked only for languages we don't ship. Read from the
   * header alone — the `locale` cookie and `profiles.locale` are deliberately
   * not consulted — so the analytics events in `LocaleProvider` can compare the
   * browser's guess against what the user is actually looking at.
   *
   * Not `initial*`, unlike its neighbours: those seed mutable client state that
   * legitimately diverges from the server's value afterwards (the timezone
   * provider re-detects, the clock ticks, the UTM attribution has to survive a
   * layout re-run against a URL that no longer carries the params). This is a
   * stable per-request fact with nothing to diverge from — a language switch
   * re-runs the document layout against the same request headers and computes
   * the same value again.
   */
  detectedLocale: DetectedLocale;
  messages: Record<string, unknown>;
}

export function Providers({
  children,
  initialUser,
  initialProfile,
  initialLocale,
  initialTimezone,
  initialNow,
  initialUtm,
  initialConsent,
  adScripts,
  detectedLocale,
  messages,
}: ProvidersProps) {
  return (
    <QueryProvider>
      <AuthProvider initialUser={initialUser} initialProfile={initialProfile}>
        {/* `NextIntlClientProvider` keeps `DEFAULT_TIMEZONE` for now — once
            enough call sites consume `useTimezone()` directly, flip this
            to the viewer's actual zone. Tracked in TODO.md. */}
        <NextIntlClientProvider locale={initialLocale} messages={messages} timeZone={DEFAULT_TIMEZONE}>
          <LocaleProvider detectedLocale={detectedLocale}>
            {/* Holds the current page's own path in each locale, for a page
                whose segment is written per locale. The picker in the header
                reads it and the page writes it, so it wraps both. */}
            <LocaleSwitchPathsProvider>
              <TimezoneProvider initialTimezone={initialTimezone}>
                <NowProvider initialNow={initialNow}>
                  <UtmProvider initialUtm={initialUtm}>
                    {/* Innermost, and inside `NextIntlClientProvider` on
                        purpose: the banner and the footer's Privacy choices
                        link translate their own words, and the footer sits
                        inside `children`. */}
                    <ConsentProvider
                      initial={initialConsent}
                      adScripts={adScripts}
                    >
                      {children}
                    </ConsentProvider>
                  </UtmProvider>
                </NowProvider>
              </TimezoneProvider>
            </LocaleSwitchPathsProvider>
          </LocaleProvider>
        </NextIntlClientProvider>
      </AuthProvider>
    </QueryProvider>
  );
}

export { useAuth, useRequiredAuth } from "./auth-provider";
export { QueryProvider } from "./query-provider";
export { AuthProvider } from "./auth-provider";
export { LocaleProvider, useLocaleControl } from "./locale-provider";
export { TimezoneProvider, useTimezone } from "./timezone-provider";
export { NowProvider, useNow } from "./now-provider";
export { UtmProvider } from "./utm-provider";
// Re-exported here so a consumer asking for "the providers" finds it beside
// its neighbours. It is *defined* in `@/components/consent`, next to the
// banner and the gated scripts it serves, because those three are one feature.
export { ConsentProvider, useConsent } from "@/components/consent";
