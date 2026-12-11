"use client";

import { useMemo, type ComponentProps } from "react";
import { useTranslations } from "next-intl";
import {
  useVisibleProductsByTypes,
} from "@/services/products/products.queries";
import {
  useSeatCounts,
} from "@/services/enrollments/enrollments.queries";
import {
  type SeatCounts,
} from "@/services/enrollments/enrollments.service";
import type { ProductBrowseRow } from "@/types";
import {
  CATEGORY_TYPE,
  SHOP_PRODUCT_TYPES,
  type ShopCategory,
} from "./shop-categories";
import { ProductBrowseResults } from "./product-browse-results";
import { ShopComingSoonPanels, ShopLead } from "./shop-storefront";

interface ProductBrowsePageProps {
  /** Categories to render as sections, in display order — already expanded
   *  from the URL selection by `<ShopBrowse>`, so an empty selection arrives
   *  here as every category rather than as nothing. */
  categories: readonly ShopCategory[];
  /** Server-prefetched product list (every shop type) — see `shop/page.tsx`. */
  initialProducts: ProductBrowseRow[];
  /** Server-prefetched seat counts keyed on the prefetched products' ids. */
  initialCounts: SeatCounts[];
}

// Section heading copy lives under productBrowse.sections, keyed on the shop
// category. We resolve to literal keys here (rather than templating with the
// category name) so next-intl's typed t() call narrows to a known message path.
//
// Exported because the shop's preview scene builds the same sections from
// fixtures and must head them with the same words — a scene that re-authored
// its own headings would be a second copy of this mapping, free to drift.
export function sectionHeading(
  t: ReturnType<typeof useTranslations<"productBrowse">>,
  category: ShopCategory,
): string {
  switch (category) {
    case "trials":
      return t("sections.trials");
    case "clubs":
      return t("sections.clubs");
    case "camps":
      return t("sections.camps");
    case "events":
      return t("sections.events");
  }
}

/** The section the coming-soon panels follow. */
const PANELS_FOLLOW: ShopCategory = "clubs";

/**
 * The storefront's presentational shell — the vertical rhythm wrapper, and the
 * shop's own lead (title, trust list, doors, merch strip) and coming-soon
 * panels — over `<ProductBrowseResults>`, which owns the width budget and the
 * filters for both browse surfaces.
 *
 * One body, two shells: the live route's data shell below and the shop preview
 * scene both render this, so the storefront cannot fork.
 *
 * The coming-soon panels follow the weekly clubs. With a door narrowing the
 * page to another category there are no clubs to follow, and they go after
 * whatever is shown.
 */
export function ProductBrowseBody(
  props: Omit<
    ComponentProps<typeof ProductBrowseResults>,
    "surface" | "lead" | "interlude" | "municipalityScoped"
  >,
) {
  return (
    <div className="py-8 sm:py-12">
      <ProductBrowseResults
        {...props}
        surface="shop"
        lead={<ShopLead />}
        interlude={{
          afterSectionId: PANELS_FOLLOW,
          content: <ShopComingSoonPanels />,
        }}
      />
    </div>
  );
}

export function ProductBrowsePage({
  categories,
  initialProducts,
  initialCounts,
}: ProductBrowsePageProps) {
  const t = useTranslations("productBrowse");

  // Load every shop-surfaced type in one fetch; the selected categories are
  // applied client-side below, so toggling a Type chip is instant (no refetch).
  // Counts (keyed on these ids) likewise cover all types at once.
  // `initialProducts` is server-prefetched (shop/page.tsx), so `data` is
  // populated on the first frame and there's no loading state to gate on; the
  // hook still refetches on mount.
  const { data: products } = useVisibleProductsByTypes(SHOP_PRODUCT_TYPES, {
    initialData: initialProducts,
  });
  // The filter chips are a fixed list (PRODUCT_TOPICS) — no query to await.

  // Pre-fetch seat counts for every product in one query so each
  // card doesn't issue its own request. Cards read counts via the shared
  // map below — the counts query is the single source of truth.
  const { data: counts } = useSeatCounts(products ?? [], {
    initialData: initialCounts,
  });

  // The Type filter is just a client-side narrowing of the all-types fetch into
  // one section per visible category. The chip filters apply on top, across
  // every section, inside <ProductBrowseResults>.
  const sections = useMemo(
    () =>
      categories.map((category) => ({
        id: category,
        kind: category,
        heading: sectionHeading(t, category),
        products: (products ?? []).filter(
          (p) => p.product_type === CATEGORY_TYPE[category],
        ),
      })),
    [categories, products, t],
  );

  return (
    <ProductBrowseBody
      sections={sections}
      counts={counts ?? []}
      // From the un-narrowed fetch: `sections` only cover the selected
      // categories, and an empty catalog must not be conflated with a Type
      // selection the catalog lacks.
      scopeHasProducts={(products ?? []).length > 0}
    />
  );
}
