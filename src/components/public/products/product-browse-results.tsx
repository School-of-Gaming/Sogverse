"use client";

import { useMemo, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type {
  SeatCounts,
} from "@/services/enrollments/enrollments.service";
import type { ProductBrowseRow } from "@/types";
import { filterProducts } from "./filter-products";
import type { BrowseSurface } from "./browse-surface";
import { useOfferedBrowseFilters } from "./use-browse-filters";
import { withBrowseState } from "./browse-state";
import { ROUTES } from "@/lib/constants/routes";
import { ProductBrowseCard } from "./product-browse-card";
import { ProductBrowseFinderBar } from "./product-browse-finder-bar";
import type { AppHrefObject } from "@/lib/constants/routes";
import { Heading } from "@sog/ui";

/** One headed block of cards. The shop passes one per visible category (Clubs →
 *  Camps → Events, in that fixed order); the municipality page passes a single
 *  unheaded one, which renders as a plain grid. */
export interface ProductBrowseSection {
  /** Stable identity for the block — the shop uses the category name. */
  id: string;
  /** The block's h2. Omitted where the page's own h1 already names the scope
   *  (the municipality page), so the grid stands alone with no redundant
   *  heading above it. */
  heading?: string;
  /** Products in this block, before the chip filters run. */
  products: ProductBrowseRow[];
}

/** Content that is not cards, placed among the sections. */
export interface ProductBrowseInterlude {
  /** The section it follows. It holds that place whether or not the chip
   *  filters leave the section any cards, because it is not one of them; on a
   *  page that does not hold that section at all it goes after the last. */
  afterSectionId: string;
  content: ReactNode;
}

// The shared body of a browse page: the finder bar, the headed card grids, and
// the empty states. The shop (a section per visible product category) and the
// per-municipality page (one municipality's clubs) both render this — they
// differ only in the sections they hand over, the surface they name, which
// decides the filters on offer, and the shop's own lead and interlude. Keeping
// the filters and the grids here is what stops the two pages from drifting: a
// parent arriving from their school's page finds the shop works the same way.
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
  /** Detail-page URL builder for each card. Defaults to the storefront
   *  `/shop/[id]`; the municipality page passes `/schools/<slug>/[id]`.
   *
   *  It supplies the PATH only — the grid's live filter state is appended here,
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
  /** Non-card content placed among the sections — the shop's coming-soon
   *  panels. */
  interlude?: ProductBrowseInterlude;
}

export function ProductBrowseResults({
  sections,
  counts,
  surface,
  scopeHasProducts,
  productHref,
  municipalityScoped,
  lead,
  interlude,
}: ProductBrowseResultsProps) {
  const t = useTranslations("productBrowse");
  // The empty state's clear affordance is the summary's button in another
  // place, so it reuses that button's label rather than authoring a second
  // word for the same action.
  const tFilters = useTranslations("productBrowse.filters");
  // The filters as this page offers them, not as the URL spells them: a param
  // for a row the page does not draw must not empty the grid with nothing on
  // screen to say why.
  const { filters, clear } = useOfferedBrowseFilters(surface);
  // The raw params, not the parsed filters above: what a card carries is the
  // grid's URL state verbatim, so the listing the back link rebuilds is the one
  // the reader actually left rather than a re-serialization of it.
  const searchParams = useSearchParams();

  // A card's href, with the grid's filter state stapled on. The default lives
  // here rather than in the card so that BOTH browse surfaces pick the state up
  // from one place — the shop passes no `productHref` at all, and a card left to
  // fall back on its own `/shop/[id]` would silently drop the filters.
  const detailHrefFor = (id: string) =>
    withBrowseState(productHref?.(id) ?? ROUTES.shopProduct(id), searchParams);

  const countsByProduct = useMemo(() => {
    const map = new Map<string, SeatCounts>();
    for (const c of counts) {
      map.set(c.productId, c);
    }
    return map;
  }, [counts]);

  // A section that survives the chip filters with nothing left is dropped
  // outright — an empty heading over an empty grid says less than its absence
  // does, and the removal is the direct result of the tap that caused it.
  const visibleSections = useMemo(
    () =>
      sections
        .map((section) => ({
          ...section,
          products: filterProducts(section.products, filters),
        }))
        .filter((section) => section.products.length > 0),
    [sections, filters],
  );

  // "Nothing here yet" vs "no matches" is decided before *all* filtering, Type
  // included — hence the host-provided `scopeHasProducts` where sections arrive
  // already Type-narrowed (the shop). Falling back to the sections is only
  // right where they carry the whole scope (the municipality page).
  const hasProducts =
    scopeHasProducts ??
    sections.some((section) => section.products.length > 0);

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
      /* No box: a card is a container for something, and an empty grid has
         nothing for it to contain — the border only draws attention to the
         absence. Plain centred text instead, with the vertical room a grid of
         cards would have had so the page doesn't collapse to a strip under
         the filters. Nothing survives the swap between the grid and this (or
         between its two messages), so there is no position to preserve. */
      <div key="empty" className="py-16 text-center">
        <p className="text-sm text-muted-foreground">
          {hasProducts ? t("empty.noMatches") : t("empty.noProducts")}
        </p>
        {/* Only on "no matches": the filters are what hid the cards, so the
            summary's own Clear — the same `clear` from the same hook — is
            worth repeating where the reader is actually looking. On an empty
            scope there is nothing for it to reveal, and a button that changes
            nothing is a control lying. */}
        {hasProducts && (
          <Button
            type="button"
            variant="link"
            // `sm` for the 36px tap target a phone wants, with the body's
            // text size back on top of it — the size's own `text-xs` reads
            // as fine print under a line it is the answer to.
            size="sm"
            className="mt-1 text-sm"
            onClick={clear}
          >
            {tFilters("clearAll")}
          </Button>
        )}
      </div>,
    );
    if (interludeBlock) blocks.push(interludeBlock);
  } else {
    sections.forEach((section, index) => {
      const visible = visibleSections.find((s) => s.id === section.id);
      if (visible) {
        blocks.push(
          <section key={visible.id} className="space-y-3">
            {visible.heading && (
              <Heading level={2} step="section">
                {visible.heading}
              </Heading>
            )}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {visible.products.map((p) => (
                <ProductBrowseCard
                  key={p.id}
                  product={p}
                  counts={countsByProduct.get(p.id) ?? null}
                  detailHref={detailHrefFor(p.id)}
                  municipalityScoped={municipalityScoped}
                />
              ))}
            </div>
          </section>,
        );
      }
      if (interludeBlock && index === interludeIndex) blocks.push(interludeBlock);
    });
    if (interludeBlock && interludeIndex === -1) blocks.push(interludeBlock);
  }

  return (
    // Reserve the document scrollbar gutter: the chip filters can shrink the
    // sections back above the fold, flipping the document scrollbar off and
    // shifting the centred column sideways — see the html:has() rule in
    // globals.css.
    <div
      className="container mx-auto px-4 lg:max-w-6xl"
      data-reserve-scroll-gutter
    >
      {lead}
      <ProductBrowseFinderBar surface={surface} />
      <div className="mt-8 space-y-10">{blocks}</div>
    </div>
  );
}
