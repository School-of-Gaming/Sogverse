"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Heading } from "@sog/ui";
import { Button } from "@/components/ui/button";
import { useLanguageNames } from "@/hooks/use-language-names";
import { formattingLocale } from "@/lib/constants/locales";
import { formatWeekday } from "@/lib/products/format-product-schedule";
import type { ProductBrowseRow } from "@/types";
import { useBrowseFilterRows, type BrowseFilterRow } from "./browse-filter-rows";
import { BrowseProductRow, type BrowseRowContext } from "./browse-rows";
import type { BrowseFilterState, BrowseSurface } from "./browse-surface";
import { closeMatches } from "./browse-when";
import { useRegisterInterest } from "./register-interest";
import type { ShopCategory } from "./shop-categories";
import { useOfferedBrowseFilters } from "./use-browse-filters";

const ALL_KINDS: readonly ShopCategory[] = ["clubs", "camps", "events"];

/**
 * What a browse page shows where its lists would be, when it has nothing to
 * list.
 *
 * Two different things, told apart by whether the page's scope holds any
 * products before filtering. **Nothing in the catalogue at all**: a plain line
 * saying so, and the open register-interest form, since there is nothing to
 * clear. **Nothing matching the filters**: a line naming what is missing in
 * the reader's own terms, a way to say they would join it, Clear, and a couple
 * of products that match every filter but one.
 *
 * No box around it: there is nothing for a box to contain, and the vertical
 * room keeps the page from collapsing to a strip under the filters.
 */
export function BrowseEmptyState({
  surface,
  hasProducts,
  scope,
  context,
}: {
  surface: BrowseSurface;
  /** Whether the page's scope holds any product before any filtering. */
  hasProducts: boolean;
  /** Every product in scope, in order of when, for the close matches. */
  scope: readonly ProductBrowseRow[];
  context: BrowseRowContext;
}) {
  const t = useTranslations("productBrowse.empty");
  const tInterest = useTranslations("productBrowse.interest");
  const tFilters = useTranslations("productBrowse.filters");
  const openInterest = useRegisterInterest();
  const { filters, clear } = useOfferedBrowseFilters(surface);
  const rows = useBrowseFilterRows(surface);
  const languageName = useLanguageNames();
  const missing = useMissingSentence(surface, filters, rows);
  const matches = useMemo(() => closeMatches(scope, filters), [scope, filters]);

  if (!hasProducts) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm text-muted-foreground">{t("noProducts")}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={() => openInterest({ kind: "open" })}
        >
          {tInterest("catchAll.action")}
        </Button>
      </div>
    );
  }

  // Each lit filter in the reader's words. A language chip shows its code, so
  // its name stands in for it here, where there is room for a word.
  const wordsOf = (row: BrowseFilterRow) =>
    row.chips
      .filter((chip) => chip.active)
      .map((chip) => (row.id === "languages" ? languageName(chip.key) : chip.text));
  const tags = [...new Set(rows.flatMap(wordsOf))];
  const rowLabel = (key: string) => {
    // A close match only ever drops a lit filter, and a lit filter is one the
    // page offers, so its row is always there.
    const row = rows.find((r) => r.id === key);
    if (row === undefined) throw new Error(`No filter row for ${key}`);
    return `${row.label} ${wordsOf(row).join(", ")}`;
  };

  return (
    <div className="py-12">
      <div className="text-center">
        <p className="text-base font-medium text-foreground">{missing}</p>
        {/* Clear is the way back to everything; joining is what the page is
            asking about here, so it is the affirmative, last and on top. */}
        <div className="mt-4 flex flex-col-reverse items-center justify-center gap-2 sm:flex-row">
          <Button type="button" variant="outline" onClick={clear}>
            {tFilters("clearAll")}
          </Button>
          <Button type="button" onClick={() => openInterest({ kind: "match", tags })}>
            {t("joinThis")}
          </Button>
        </div>
      </div>

      {matches.length > 0 && (
        <section className="mt-10 space-y-4">
          <Heading level={2} step="card-title">
            {t("closeMatches")}
          </Heading>
          {matches.map((match) => (
            <div key={match.without} className="space-y-2">
              <p className="text-xs text-muted-foreground">
                {t("without", { filter: rowLabel(match.without) })}
              </p>
              <ul className="grid gap-3 lg:grid-cols-2">
                {match.products.map((product) => (
                  <li key={product.id}>
                    <BrowseProductRow product={product} context={context} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

/**
 * The empty search, said in the reader's terms: "No Rocket League clubs for
 * ages 9 to 12 in English yet". Built from the lit filters it can put into a
 * sentence (what kind, which game, the age, the language, online or in person,
 * the days); where something lit has no place in it (a design tag, a price, an
 * audience), the sentence would leave a filter out and read as untrue, so the
 * plain no-matches line stands instead.
 */
function useMissingSentence(
  surface: BrowseSurface,
  filters: BrowseFilterState,
  rows: readonly BrowseFilterRow[],
): string {
  const t = useTranslations("productBrowse.empty");
  const locale = useLocale();
  const languageName = useLanguageNames();

  if (filters.tags.length > 0 || filters.price !== null || filters.audiences.length > 0) {
    return t("noMatches");
  }

  const or = (items: string[]) =>
    new Intl.ListFormat(formattingLocale(locale), { type: "disjunction" }).format(items);
  const kindWord = (kind: ShopCategory) => {
    switch (kind) {
      case "clubs":
        return t("kinds.clubs");
      case "camps":
        return t("kinds.camps");
      case "events":
        return t("kinds.events");
    }
  };

  // A school page lists only clubs; the shop's doors say which kinds are lit,
  // and none lit is every kind.
  const kinds =
    surface === "municipality"
      ? (["clubs"] as const)
      : filters.categories.length > 0
        ? filters.categories
        : ALL_KINDS;
  const kind = or(kinds.map(kindWord));
  const games =
    rows
      .find((row) => row.id === "topics")
      ?.chips.filter((chip) => chip.active)
      .map((chip) => chip.text) ?? [];
  const what = games.length > 0 ? t("gameKind", { games: or(games), kind }) : kind;

  const details: string[] = [];
  if (filters.age !== null) {
    details.push(t("forAges", { min: filters.age.min, max: filters.age.max }));
  }
  if (filters.languages.length > 0) {
    details.push(t("inLanguages", { languages: or(filters.languages.map((code) => languageName(code))) }));
  }
  if (filters.format !== null) {
    details.push(filters.format === "online" ? t("online") : t("inPerson"));
  }
  if (filters.days.length > 0) {
    details.push(t("onDays", { days: or(filters.days.map((day) => formatWeekday(day, locale, "long"))) }));
  }

  return details.length > 0
    ? t("missing", { what, details: details.join(" ") })
    : t("missingPlain", { what });
}
