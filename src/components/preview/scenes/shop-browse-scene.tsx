"use client";

import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import {
  buildBrowseCounts,
  buildBrowseFixture,
  SHOP_SCENE_TAGGED_CATALOG,
} from "@/components/public/products/mock-detail-fixtures";
import { useNow } from "@/providers";
import { type ProductBrowseSection } from "@/components/public/products/product-browse-results";
import {
  ProductBrowseBody,
  sectionHeading,
} from "@/components/public/products/product-browse-page";
import {
  CATEGORY_TYPE,
  SHOP_CATEGORIES,
  visibleCategories,
  type ShopCategory,
} from "@/components/public/products/shop-categories";
import { BrowseSearchProvider } from "@/components/public/products/browse-search";
import { useShopCategories } from "@/components/public/products/use-shop-categories";
import { previewSceneHref } from "../href";
import type { AppHrefObject } from "@/lib/constants/routes";
import { ROUTES } from "@/lib/constants/routes";

/**
 * Which category a product type belongs under. Read from `CATEGORY_TYPE`
 * rather than restated, so a category that changes what it holds changes here
 * too.
 */
function categoryOf(productType: string): ShopCategory | undefined {
  return SHOP_CATEGORIES.find(
    (category) => CATEGORY_TYPE[category] === productType,
  );
}

/**
 * The shop storefront, over fixtures.
 *
 * It renders the same `ProductBrowseBody` the live `/shop` renders — the lead
 * and its doors, the finder bar, the width budget, the headed grids, the
 * coming-soon panels and the cards themselves. The live route's own shell does the fetching and the Type
 * narrowing above it; here the sections are handed over directly, which is the
 * one honest difference.
 *
 * The chip filters genuinely work: they live in the URL and `filterProducts`
 * runs client-side over these rows, so the audience and design-tag rows can be
 * toggled against a grid that actually answers — the one grid carries every tag
 * value, all three audiences, and a handful of products answering neither. It
 * answers the price row too: the catalogue mixes free clubs and events with
 * paid ones, so both chips leave cards standing.
 *
 * It is also where the two shapes of the finder bar are seen. Narrow the
 * window past `lg` and Language and Days drop to lines of their own under Age
 * and the Filters button, whose sheet opens from the bottom. That is the whole
 * reason this scene is worth opening on a phone viewport rather than judged
 * from a component demo: what the bar is worth is how much of the first screen
 * the cards get back.
 *
 * The one price shape this grid cannot show is a product that states no price
 * at all and so answers neither chip — a school's municipality-funded club.
 * The storefront does not surface those (they are found from `/schools`), and
 * a scene carrying one would be showing a card the real page cannot produce.
 *
 * Cards open the matching product-detail scene rather than `/shop/<id>`, which
 * no fixture id resolves to. Everything else about a card — its picture, its
 * tag, its audience — comes off the row.
 *
 * It takes no scenario, because there is one storefront grid and nothing
 * branches on the slug. The renderer still validates the URL segment against
 * `isShopBrowseScenario` before mounting this — that check is about what the
 * registry declares, not about what the body needs.
 */
export function ShopBrowseScene() {
  return (
    <BrowseSearchProvider>
      <ShopBrowseSceneBody />
    </BrowseSearchProvider>
  );
}

function ShopBrowseSceneBody() {
  const t = useTranslations("productBrowse");
  // The Type row is an ordinary filter living in its own URL param, and the
  // live storefront expands an empty selection into every category before
  // handing sections down. Reading it here is what keeps those chips honest —
  // a rendered control that did nothing would be the scene simulating chrome
  // rather than composing it.
  const { categories } = useShopCategories();
  const visible = visibleCategories(categories);

  // The fixtures are anchored once, on the first `useNow()` value, and held —
  // the same arrangement every other scene uses. The card keeps deriving its
  // state from the ticking clock; what is frozen is the calendar it derives
  // against, so a card cannot drift from open to ended while someone looks.
  const liveNow = useNow();
  const [anchorNow] = useState(() => liveNow);

  const { sections, counts, hrefById } = useMemo(() => {
    const products = SHOP_SCENE_TAGGED_CATALOG.map((entry) => ({
      entry,
      product: buildBrowseFixture(entry.slug, anchorNow, {
        // The grid replaces both halves of a card's copy: real names, with the
        // scenario descriptor moved down into the description, so the titles
        // sit the way a real catalogue's would.
        name: entry.nameOverride,
        description: entry.descriptionOverride,
      }),
    }));
    // Fixture ids resolve to no real product, so a card must open its own
    // detail scene rather than `/shop/<id>`.
    const hrefs = new Map<string, AppHrefObject>(
      products.map(({ entry, product }) => [
        product.id,
        previewSceneHref("products", entry.slug),
      ]),
    );
    const built: ProductBrowseSection[] = visible.map((category) => ({
      id: category,
      kind: category,
      heading: sectionHeading(t, category),
      products: products
        .filter(({ product }) => categoryOf(product.product_type) === category)
        .map(({ product }) => product),
    }));
    return {
      sections: built,
      // Counts synthesized from each scenario's authored state, so a card's
      // derived fullness agrees with the label on its name.
      counts: products.map(({ entry, product }) =>
        buildBrowseCounts(entry.slug, product.id),
      ),
      hrefById: hrefs,
    };
  }, [anchorNow, t, visible]);

  // Every fixture id is in the map by construction; the fallback is the shop's
  // own listing rather than an inert `#`, because a card whose href is not a
  // route has nowhere for the typed link to go.
  const productHref = useCallback(
    (id: string) => hrefById.get(id) ?? { pathname: ROUTES.shop },
    [hrefById],
  );

  return (
    <ProductBrowseBody
      sections={sections}
      counts={counts}
      scopeHasProducts
      productHref={productHref}
    />
  );
}
