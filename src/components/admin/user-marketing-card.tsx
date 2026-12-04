"use client";

import { ExternalLink, Megaphone } from "lucide-react";
import { Heading } from "@sog/ui";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  useMarketingConsentsForCustomer,
} from "@/services/marketing-consents/marketing-consents.queries";
import { useTimezone } from "@/providers";
import { formatDate } from "@/lib/date-format";
import { UTM_FIELDS, UTM_QUERY_PARAMS, type UtmTag } from "@/lib/utm";
import type { MarketingConsent, MarketingConsentType } from "@/types";

/**
 * The consents shown, in order, written out rather than derived: Postgres
 * orders an enum by declaration order and a select returns rows in no order at
 * all, so neither says anything about how a person should read them. The same
 * list the parent sees on their own settings page — the partner's alone, since
 * School of Gaming's own mailing list is answered in Klaviyo.
 */
const CONSENT_ORDER = [
  "lynx_educate",
] as const satisfies readonly MarketingConsentType[];

/**
 * Everything the admin detail page has to say about marketing, in one card:
 * where the account came from, and what its holder has since agreed to.
 *
 * **One card because they are one subject, not because they share a shape.**
 * They are read together — an admin looking at a campaign's accounts and an
 * admin answering "why am I still getting mail" are the same person on the same
 * page — and the attribution used to sit inside the profile summary card, where
 * it was the only marketing fact on the page filed under identity.
 *
 * ---------------------------------------------------------------------------
 * ATTRIBUTION
 * ---------------------------------------------------------------------------
 *
 * Where the account came from: the UTM tag a marketing link carried, captured
 * once at registration, whole or not at all (`src/lib/utm.ts`).
 *
 * **Read-only, and structurally so.** The five columns have no UPDATE grant,
 * so an admin cannot change them through the app whatever this page offered —
 * see `src/lib/utm.ts` for the constraints the whole feature is built to, of
 * which write-once is one.
 *
 * **No tag is one line, "Cookies declined"**: none was captured, which in
 * practice means the visitor had not accepted marketing cookies, so there are
 * no parts to list. **A tag is all five rows, always, in the order a campaign
 * link spells them, empty ones included** — a part the link did not carry
 * reads "Not set". This is the admin details-page rule doing its work: a
 * property nobody can see is a property nobody audits, and a block that hid the
 * empty parts made "this link had no medium" and "this page does not show
 * mediums" look identical. Gamer rows hold no tag by construction, which is why
 * a gamer never sees this card at all.
 *
 * ---------------------------------------------------------------------------
 * PREFERENCES
 * ---------------------------------------------------------------------------
 *
 * What a parent currently says about marketing.
 *
 * **Read-only, and that is the design rather than a first cut.** The consent
 * belongs to whoever owns the mailbox: `set_marketing_consent` takes no subject
 * parameter and is guard-first on `assert_role('customer')`, so an admin has no
 * way to answer on a family's behalf and no UI here should imply one. What an
 * admin needs is to be able to *see* the answer — when a parent phones to ask
 * why they are still getting mail, or why they are not — and the admin SELECT
 * policy on `marketing_consents` is what makes that readable.
 *
 * **An absent row reads as not granted.** The two states differ in the database
 * (never asked, versus answered no) and they do not differ in what may be sent,
 * which is the question this block answers. The `since` line is what separates
 * them on screen without a second label: a row carries the moment the parent
 * last moved the toggle, and no row carries nothing.
 *
 * **Absent entirely for a gedu.** Only a customer can hold a marketing consent,
 * so an educator's card is the attribution block alone — an empty pair of tiles
 * would be a question we never asked them rather than an answer they never
 * gave.
 *
 * ---------------------------------------------------------------------------
 * KLAVIYO
 * ---------------------------------------------------------------------------
 *
 * A link to the parent's profile in Klaviyo, where School of Gaming's own
 * mailing list and everything the sync sends about them live, opened in a new
 * tab since it is another site. A parent the sync has not bound to a profile
 * yet says so, quietly, rather than dropping the row: the admin details-page
 * rule again. A customer's only, like the preferences: Sogverse sends no one
 * else to Klaviyo.
 */
export function UserMarketingCard({
  attribution,
  customerId,
  klaviyoProfileId,
}: {
  /** The tag the account's five UTM columns store, or null when none was captured. */
  attribution: UtmTag | null;
  /**
   * Whose consents to show, or `null` for a role that holds none. The gate is
   * on the id rather than on a separate flag so there is no way to ask for the
   * block without naming whose answer it is.
   */
  customerId: string | null;
  /**
   * The Klaviyo profile the parent is bound to, as the server read it; null
   * for a parent not bound yet, and unread for a role with no `customerId`.
   */
  klaviyoProfileId: string | null;
}) {
  const t = useTranslations("admin.users.marketing");
  const c = useTranslations("common");
  const locale = useLocale();
  const timeZone = useTimezone();
  // The hook already declines to fetch without an id (`enabled: !!customerId`),
  // so the empty string is a query that never runs rather than a query for
  // nobody — and the block it feeds is not rendered in that case either.
  const { data: consents } = useMarketingConsentsForCustomer(customerId ?? "");

  const labels: Record<(typeof CONSENT_ORDER)[number], string> = {
    lynx_educate: t("lynxEducate"),
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Megaphone className="h-5 w-5 text-act" />
          <Heading level={2} step="card-title">{t("title")}</Heading>
        </div>
      </CardHeader>
      <CardContent className="@container space-y-6">
        <section>
          <Heading level={3} step="label">
            {t("attribution")}
          </Heading>
          {attribution === null ? (
            <p className="mt-2 text-sm text-muted-foreground">
              {t("cookiesDeclined")}
            </p>
          ) : (
            <dl className="mt-2 flex flex-col gap-1.5">
              {UTM_FIELDS.map((field) => {
                const value = attribution[field];
                return (
                  <div key={field} className="flex items-center gap-2 text-sm">
                    {/* The tag itself, untranslated, is the label: it is the
                        name a marketer types into a link and reads in every
                        tool, in every language, and the name the column and
                        the partner API carry too. A friendlier word would be
                        ours alone, and would need translating. */}
                    <dt className="font-mono text-muted-foreground">
                      {UTM_QUERY_PARAMS[field]}
                    </dt>
                    {value === "" ? (
                      <dd className="text-muted-foreground">{c("notSet")}</dd>
                    ) : (
                      // Value-chip treatment matching the instant voice room's
                      // compact RoomLinkChip, so machine-authored values read
                      // as machine-authored site-wide. `break-all` because a
                      // UTM value can be an expanded ad name of up to 200
                      // characters with no break opportunity in it.
                      <dd className="break-all rounded-md border border-border bg-lifted px-2 py-0.5 font-mono font-bold">
                        {value}
                      </dd>
                    )}
                  </div>
                );
              })}
            </dl>
          )}
        </section>

        {customerId !== null && (
          <section>
            <Heading level={3} step="label">
              {t("preferences")}
            </Heading>
            <div className="mt-2 grid gap-3">
              {CONSENT_ORDER.map((consentType) => {
                // Keyed rather than compared with `===`: the enum has one
                // member today, so a comparison between two of its values is
                // always true and the linter refuses it; a lookup keyed at the
                // enum asks the question honestly when a second joins.
                const row = new Map<MarketingConsentType, MarketingConsent>(
                  (consents ?? []).map((candidate) => [candidate.consent_type, candidate]),
                ).get(consentType);
                return (
                  <div
                    key={consentType}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"
                  >
                    <p className="min-w-0 truncate text-sm font-medium">
                      {labels[consentType]}
                    </p>
                    {/* The answer is one right-packed group and the row's height
                        is already set by the label, so this arriving a round
                        trip after first paint grows leftward into the row's own
                        slack and moves nothing. That is why nothing is rendered
                        here while the read is unresolved: a card that said "not
                        granted" and then corrected itself would be stating a
                        fact it did not have. */}
                    {consents !== undefined && (
                      <div className="flex shrink-0 items-center gap-2">
                        {row && (
                          <span className="text-xs text-muted-foreground">
                            {t("since", {
                              // A timestamptz instant, so it renders in the
                              // viewer's own zone rather than the runtime
                              // default.
                              date: formatDate(row.updated_at, locale, {
                                dateStyle: "medium",
                                timeZone,
                              }),
                            })}
                          </span>
                        )}
                        <Badge
                          variant="outline"
                          className={
                            row?.granted
                              ? "text-success"
                              : "text-muted-foreground"
                          }
                        >
                          {row?.granted ? t("granted") : t("notGranted")}
                        </Badge>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {customerId !== null && (
          <section>
            <Heading level={3} step="label">
              {t("klaviyo")}
            </Heading>
            <p className="mt-2 text-sm">
              {klaviyoProfileId === null ? (
                <span className="text-muted-foreground">{t("klaviyoNotYet")}</span>
              ) : (
                // A raw anchor: another site's page, which the wrapped
                // navigation module has no route for.
                <a
                  href={`https://www.klaviyo.com/profile/${encodeURIComponent(klaviyoProfileId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-act underline-offset-4 hover:underline"
                >
                  {t("klaviyoProfile")}
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  <span className="sr-only">{t("opensInNewTab")}</span>
                </a>
              )}
            </p>
          </section>
        )}
      </CardContent>
    </Card>
  );
}
