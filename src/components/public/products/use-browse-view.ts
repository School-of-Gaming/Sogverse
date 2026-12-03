"use client";

import { useCallback } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { VIEW_PARAM } from "./browse-state";

/**
 * How the weekly clubs are laid out: the card grid, or one list grouped under
 * the days of the week.
 *
 * **Cards are the default on every surface and at every width.** The cards
 * carry the pictures and the sign-up state a parent meeting us for the first
 * time decides on, while By day is a tool for a parent who already knows they
 * are fitting a club into a week. One default for all widths also means the
 * server renders the same layout the browser keeps, with no media query to
 * settle after the page arrives.
 */
export type BrowseView = "cards" | "day";

/** The param's one non-default value; anything else reads as the cards. */
const DAY_VIEW = "day";

/**
 * The layout as the URL states it, and the write that changes it.
 *
 * Written the way the filter params are (`use-browse-filters.ts`): through the
 * History API, so switching layout triggers no server round trip, keeps every
 * other param, and leaves the choice in the address for the back button and a
 * shared link. **Raw `next/navigation` for the pathname, deliberately**: it is
 * embedded in the URL written back, so it must be the locale-prefixed path the
 * reader is on, not the wrapped hook's internal form.
 */
export function useBrowseView() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const view: BrowseView =
    searchParams.get(VIEW_PARAM) === DAY_VIEW ? "day" : "cards";

  const setView = useCallback(
    (next: BrowseView) => {
      const params = new URLSearchParams(searchParams.toString());
      if (next === "day") params.set(VIEW_PARAM, DAY_VIEW);
      else params.delete(VIEW_PARAM);
      const qs = params.toString();
      window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
    },
    [pathname, searchParams],
  );

  return { view, setView };
}
