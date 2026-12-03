"use client";

import { useMemo, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Heading } from "@sog/ui";
import { FilterChip } from "@/components/ui/filter-chip";
import { resolveLocale } from "@/lib/constants/locales";
import { formatProductSchedule } from "@/lib/products/format-product-schedule";
import { useNow, useTimezone } from "@/providers";
import type {
  SeatCounts,
} from "@/services/enrollments/enrollments.service";
import type { ProductBrowseRow } from "@/types";
import { filterProducts } from "./filter-products";
import type { BrowseSurface } from "./browse-surface";
import { useOfferedBrowseFilters } from "./use-browse-filters";
import { useBrowseView } from "./use-browse-view";
import { withBrowseState } from "./browse-state";
import { ROUTES } from "@/lib/constants/routes";
import { ProductBrowseCard } from "./product-browse-card";
import { ProductBrowseFinderBar } from "./product-browse-finder-bar";
import { BrowseDayList, BrowseEventList, type BrowseRowContext } from "./browse-rows";
import { BrowseEmptyState } from "./browse-empty-state";
import { datedWhenKey, orderByWhen, weeklyWhenKey } from "./browse-when";
import { RegisterInterestProvider, RegisterInterestStrip } from "./register-interest";
import { ProductTypeTile } from "./product-type-mark";
import { CATEGORY_TYPE, type ShopCategory } from "./shop-categories";
import type { AppHrefObject } from "@/lib/constants/routes";

/** One headed block of products. The shop passes one per visible category
 *  (Clubs → Camps → Events, in that fixed order); the municipality page passes
 *  a single unheaded one of clubs. */
export interface ProductBrowseSection {
  /** Stable identity for the block — the shop uses the category name. */
  id: string;
  /** What the block holds, which decides how it is ordered and laid out:
   *  weekly clubs by their day and time, as cards or By day; camps as cards and
   *  events as dated rows, soonest first. */
  kind: ShopCategory;
  /** The block's h2. Omitted where the page's own h1 already names the scope
   *  (the municipality page), so the list stands alone with no redundant
   *  heading above it. */
  heading?: string;
  /** Products in this block, before the chip filters run. */
  products: ProductBrowseRow[];
}

/** Content that is not products, placed among the sections. */
export interface ProductBrowseInterlude {
  /** The section it follows. It holds that place whether or not the chip
   *  filters leave the section anything, because it is not one of them; on a
   *  page that does not hold that section at all it goes after the last. */
  afterSectionId: string;
  content: ReactNode;
}

// The shared body of a browse page: the finder bar, the headed lists, and
// the empty states. The shop (a section per visible product category) and the
// per-municipality page (one municipality's clubs) both render this — they
// differ only in the sections they hand over, the surface they name, which
// decides the filters on offer, and the shop's own lead and interlude. Keeping
// the filters and the lists here is what stops the two pages from drifting: a
// parent arriving from their school's page finds the shop works the same way.
//
// **Every list is in order of when.** Product names repeat (one club runs in
// several languages, for several ages, on several days), so the lists are
// ordered by time and every card and row leads with it, and the repeats read
// as different times to choose between. Weekly clubs go by weekday then start
// time in the viewer's week, Monday first; camps and events soonest first.
//
// Width budget: one centred column, capped at 72rem (`6xl`) from `lg` up, with
// the finder bar across the top of the cards rather than a rail beside them.
// Three columns from `lg`: ~320px a card at 1024, ~362px from ~1184 up, where
// the cap is reached. The cap is what keeps a card under ~370px, past which a
// three-column grid starts reading as a list; a fourth column was tried on the
// old rail layout and reverted (four readable columns put the block near
// 1390px, too wide on an ordinary desktop), so don't widen the cap to reach for
// one. Two columns from `sm` run ~296–460px.
interface ProductBrowseResultsProps {
  /** Sections to render, in display order. A section whose products all fail
   *  the chip filters disappears rather than rendering an empty shell. */
  sections: ProductBrowseSection[];
  /** Seat counts covering every section's products (any order). Built into a
   *  per-id map here so both browse hosts hand this component the raw query
   *  result, not a map. */
  counts: SeatCounts[];
  /** Which page this is. It decides which filters the page offers — which
   *  rows are drawn, which params narrow the grid, and what lights Clear —
   *  and all three read that one decision, in `browse-surface.ts`, where the
   *  reason for each filter a page withholds is written. */
  surface: BrowseSurface;
  /** Whether the page's scope holds any products before *any* filtering —
   *  including the Type narrowing the shop applies while building `sections`.
   *  Distinguishes "nothing here yet" from "no matches": without it, selecting
   *  a type the catalog lacks would read as an empty catalog even though the
   *  lit Type chip is the cause. Omitted where `sections` already carry the
   *  whole scope (the municipality page). */
  scopeHasProducts?: boolean;
  /** Detail-page URL builder for each product. Defaults to the storefront
   *  `/shop/[id]`; the municipality page passes `/schools/<slug>/[id]`.
   *
   *  It supplies the PATH only — the list's live URL state is appended here,
   *  for both surfaces at once, so neither host can forget it and the two
   *  cannot carry different things. */
  productHref?: (id: string) => AppHrefObject;
  /** True on a single-municipality page — drops the redundant municipality name
   *  from online muni cards (see `ProductBrowseCard`). */
  municipalityScoped?: boolean;
  /** What stands above the finder bar, in the same column: the shop's hero and
   *  doors. Passed in rather than wrapped around this so the two share one
   *  width by construction. */
  lead?: ReactNode;
  /** Non-product content placed among the sections — the shop's coming-soon
   *  panels. */
  interlude?: ProductBrowseInterlude;
}

export function ProductBrowseResults({
  sections,
  counts,
  surface,
  scopeHasProducts,
  productHref,
  municipalityScoped = false,
  lead,
  interlude,
}: ProductBrowseResultsProps) {
  // The filters as this page offers them, not as the URL spells them: a param
  // for a row the page does not draw must not empty the grid with nothing on
  // screen to say why.
  const { filters } = useOfferedBrowseFilters(surface);
  // The raw params, not the parsed filters above: what a card carries is the
  // list's URL state verbatim, so the listing the back link rebuilds is the one
  // the reader actually left rather than a re-serialization of it.
  const searchParams = useSearchParams();
  const locale = resolveLocale(useLocale());
  const timeZone = useTimezone();
  const now = useNow();

  const countsByProduct = useMemo(() => {
    const map = new Map<string, SeatCounts>();
    for (const c of counts) {
      map.set(c.productId, c);
    }
    return map;
  }, [counts]);

  // Every card and row's href, with the list's URL state stapled on. The
  // default lives here rather than in the card so that BOTH browse surfaces
  // pick the state up from one place — the shop passes no `productHref` at
  // all, and a card left to fall back on its own `/shop/[id]` would silently
  // drop the filters.
  const rowContext = useMemo<BrowseRowContext>(
    () => ({
      countsByProduct,
      detailHrefFor: (id: string) =>
        withBrowseState(productHref?.(id) ?? ROUTES.shopProduct(id), searchParams),
      municipalityScoped,
    }),
    [countsByProduct, productHref, searchParams, municipalityScoped],
  );

  // A section's products in order of when. A club's place in the week is read
  // off the shared schedule formatter's viewer-space summary, the same one its
  // card prints, so the order and the printed times cannot disagree.
  const ordered = useMemo(() => {
    const order = (kind: ShopCategory, products: readonly ProductBrowseRow[]) =>
      kind === "clubs"
        ? orderByWhen(products, (product) =>
            weeklyWhenKey(formatProductSchedule({ product, locale, timeZone, now })),
          )
        : orderByWhen(products, datedWhenKey);
    return sections.map((section) => ({
      ...section,
      products: order(section.kind, section.products),
    }));
  }, [sections, locale, timeZone, now]);

  // A section that survives the chip filters with nothing left is dropped
  // outright — an empty heading over an empty list says less than its absence
  // does, and the removal is the direct result of the tap that caused it.
  const visibleSections = useMemo(
    () =>
      ordered
        .map((section) => ({
          ...section,
          products: filterProducts(section.products, filters),
        }))
        .filter((section) => section.products.length > 0),
    [ordered, filters],
  );

  // "Nothing here yet" vs "no matches" is decided before *all* filtering, Type
  // included — hence the host-provided `scopeHasProducts` where sections arrive
  // already Type-narrowed (the shop). Falling back to the sections is only
  // right where they carry the whole scope (the municipality page).
  const hasProducts =
    scopeHasProducts ??
    sections.some((section) => section.products.length > 0);

  // The close matches under an empty search look across every section, each
  // already in order of when.
  const scope = useMemo(
    () => ordered.flatMap((section) => section.products),
    [ordered],
  );

  // The interlude goes after its section's place, or after the last section
  // where the page holds no such section.
  const interludeIndex = interlude
    ? sections.findIndex((s) => s.id === interlude.afterSectionId)
    : -1;
  const interludeBlock = interlude && (
    <div key="interlude">{interlude.content}</div>
  );

  const blocks: ReactNode[] = [];
  if (visibleSections.length === 0) {
    blocks.push(
      <BrowseEmptyState
        key="empty"
        surface={surface}
        hasProducts={hasProducts}
        scope={scope}
        context={rowContext}
      />,
    );
    if (interludeBlock) blocks.push(interludeBlock);
  } else {
    sections.forEach((section, index) => {
      const visible = visibleSections.find((s) => s.id === section.id);
      if (visible) {
        blocks.push(
          <BrowseSection key={visible.id} section={visible} context={rowContext} />,
        );
      }
      if (interludeBlock && index === interludeIndex) blocks.push(interludeBlock);
    });
    if (interludeBlock && interludeIndex === -1) blocks.push(interludeBlock);
    blocks.push(<RegisterInterestStrip key="catch-all" />);
  }

  return (
    <RegisterInterestProvider>
      {/* Reserve the document scrollbar gutter: the chip filters can shrink
          the sections back above the fold, flipping the document scrollbar off
          and shifting the centred column sideways — see the html:has() rule in
          globals.css. */}
      <div
        className="container mx-auto px-4 lg:max-w-6xl"
        data-reserve-scroll-gutter
      >
        {lead}
        <ProductBrowseFinderBar surface={surface} />
        <div className="mt-8 space-y-10">{blocks}</div>
      </div>
    </RegisterInterestProvider>
  );
}

/**
 * One section: its heading, and its products laid out for what they are.
 * Weekly clubs carry the Cards | By day switch beside the heading (alone, at
 * the end of the line, where the section has no heading); camps are cards;
 * events are dated rows.
 */
function BrowseSection({
  section,
  context,
}: {
  section: ProductBrowseSection;
  context: BrowseRowContext;
}) {
  const { view, setView } = useBrowseView();
  const isClubs = section.kind === "clubs";

  let body: ReactNode;
  if (section.kind === "events") {
    body = <BrowseEventList products={section.products} context={context} />;
  } else if (isClubs && view === "day") {
    body = (
      <BrowseDayList
        products={section.products}
        context={context}
        headingLevel={section.heading ? 3 : 2}
      />
    );
  } else {
    body = (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {section.products.map((p) => (
          <ProductBrowseCard
            key={p.id}
            product={p}
            counts={context.countsByProduct.get(p.id) ?? null}
            detailHref={context.detailHrefFor(p.id)}
            municipalityScoped={context.municipalityScoped}
          />
        ))}
      </div>
    );
  }

  return (
    <section className="space-y-3">
      {(section.heading || isClubs) && (
        <div className="flex flex-wrap items-end justify-between gap-3">
          {section.heading && (
            // The type's glyph tile beside its heading: the owner's experiment
            // with product-type colour on public pages (`product-type-mark.tsx`).
            <div className="flex items-center gap-3">
              <ProductTypeTile
                productType={CATEGORY_TYPE[section.kind]}
                className="h-8 w-8 rounded-md"
                glyphClassName="h-4.5 w-4.5"
              />
              <Heading level={2} step="section">
                {section.heading}
              </Heading>
            </div>
          )}
          {isClubs && <ViewSwitch view={view} onChange={setView} />}
        </div>
      )}
      {body}
    </section>
  );
}

/** Cards or By day, for the weekly clubs. */
function ViewSwitch({
  view,
  onChange,
}: {
  view: "cards" | "day";
  onChange: (view: "cards" | "day") => void;
}) {
  const t = useTranslations("productBrowse.view");
  return (
    <div role="group" aria-label={t("label")} className="ml-auto flex gap-1.5">
      <FilterChip active={view === "cards"} onClick={() => onChange("cards")}>
        {t("cards")}
      </FilterChip>
      <FilterChip active={view === "day"} onClick={() => onChange("day")}>
        {t("byDay")}
      </FilterChip>
    </div>
  );
}
