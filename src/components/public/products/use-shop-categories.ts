"use client";

import { useCallback, useMemo } from "react";
import { useBrowseSearch } from "./browse-search";
import {
  CATEGORY_PARAM,
  parseCategories,
  SHOP_CATEGORIES,
  type ShopCategory,
} from "./shop-categories";

// The category constants + parser live in the non-client `shop-categories.ts`
// so the shop page's Server Component can import SHOP_PRODUCT_TYPES for its
// prefetch (a "use client" module's runtime values don't survive import into a
// Server Component). Import them from there, not from here: this module only
// exports the hook, so nothing pure ever ends up behind its "use client"
// boundary by accident.
export function useShopCategories() {
  const { searchParams, write } = useBrowseSearch();

  // The selected categories, empty when the parent hasn't narrowed — which is
  // the default "everything" view, not an empty result set. Callers that need
  // the rendered set expand it through `visibleCategories`.
  const categories = useMemo(
    () => parseCategories(searchParams.get(CATEGORY_PARAM)),
    [searchParams],
  );

  // Toggling a category preserves the other query params (the topic/format/
  // language/age/day filter chips) — those filters are shared across product
  // types, so a chip stays meaningful across the switch. Turning the last
  // selected category off drops the param entirely, returning to all types and
  // keeping `/shop` as the canonical URL.
  //
  // This is not the only writer of the param: the filters' "Clear"
  // resets Type along with the chips, and deletes `category` from inside
  // `useBrowseFilters`'s own write so the whole reset is one `replaceState`
  // (two sequential writes would each rebuild the query string from the same
  // pre-clear snapshot). Anything that changes the param's name or encoding has
  // to look there too.
  //
  // Written through the page's `BrowseSearchProvider`, as the chip filters
  // are: the category only narrows an already-fetched set, and the door, the
  // chip and the sections all read the write back in the render the tap makes.
  const toggleCategory = useCallback(
    (value: ShopCategory) => {
      // Rebuilt from SHOP_CATEGORIES rather than appended to, so the param
      // stays in canonical order however the chips were tapped.
      const next = SHOP_CATEGORIES.filter((c) =>
        c === value ? !categories.includes(c) : categories.includes(c),
      );
      const params = new URLSearchParams(searchParams.toString());
      if (next.length === 0) params.delete(CATEGORY_PARAM);
      else params.set(CATEGORY_PARAM, next.join(","));
      write(params.toString());
    },
    [categories, searchParams, write],
  );

  // The shop's doors pick one category outright rather than adding to the
  // selection: a door is "show me just this", and tapping Camps while Clubs is
  // lit means camps instead, not both. Same write as the toggle above, for the
  // same reasons.
  const showOnly = useCallback(
    (value: ShopCategory) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set(CATEGORY_PARAM, value);
      write(params.toString());
    },
    [searchParams, write],
  );

  return { categories, toggleCategory, showOnly };
}
