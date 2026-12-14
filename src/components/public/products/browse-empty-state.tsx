"use client";

import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useLanguageNames } from "@/hooks/use-language-names";
import { formattingLocale } from "@/lib/constants/locales";
import { formatWeekday } from "@/lib/products/format-product-schedule";
import { useBrowseFilterRows, type BrowseFilterRow } from "./browse-filter-rows";
import type { BrowseFilterState, BrowseSurface } from "./browse-surface";
import { SHOP_CATEGORIES, type ShopCategory } from "./shop-categories";
import { useOfferedBrowseFilters } from "./use-browse-filters";

/**
 * What a browse page shows where its lists would be, when it has nothing to
 * list.
 *
 * Two different things, told apart by whether the page's scope holds any
 * products before filtering. **Nothing in the catalogue at all**: a plain line
 * saying so, since there is nothing to clear. **Nothing matching the
 * filters**: a line naming what is missing in the reader's own terms, and
 * Clear.
 *
 * No box around it: there is nothing for a box to contain, and the vertical
 * room keeps the page from collapsing to a strip under the filters.
 */
export function BrowseEmptyState({
  surface,
  hasProducts,
}: {
  surface: BrowseSurface;
  /** Whether the page's scope holds any product before any filtering. */
  hasProducts: boolean;
}) {
  const t = useTranslations("productBrowse.empty");
  const tFilters = useTranslations("productBrowse.filters");
  const { filters, clear } = useOfferedBrowseFilters(surface);
  const rows = useBrowseFilterRows(surface);
  const missing = useMissingSentence(surface, filters, rows);

  if (!hasProducts) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm text-muted-foreground">{t("noProducts")}</p>
      </div>
    );
  }

  return (
    <div className="py-12 text-center">
      <p className="text-base font-medium text-foreground">{missing}</p>
      <Button type="button" variant="outline" className="mt-4" onClick={clear}>
        {tFilters("clearAll")}
      </Button>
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
      case "trials":
        return t("kinds.trials");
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
        : SHOP_CATEGORIES;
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
