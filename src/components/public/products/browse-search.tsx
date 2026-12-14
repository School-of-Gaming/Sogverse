"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";

// A browse page's filters live in its URL, so a reload or a shared link shows
// the same products. A tap writes them with `window.history.replaceState`,
// never `router.replace`: the page's server data does not depend on them, and
// a navigation would refetch it before the chip could light.
//
// **A write is read back at once, not when the router catches up.** Next.js
// carries a `replaceState` into `useSearchParams()` inside a transition, so
// read from there alone, a tap's new filters arrive one low-priority render
// later than the tap itself: measured on the shop, about 200ms in development,
// with the door's scroll already under way and the chips and the products
// changing beneath it. This provider shows what was last written for as long
// as the router still holds the query it held at the write, so a tap's every
// consequence (the lit door, the chips, the products) renders in the one
// urgent update the tap makes, before the next paint. The moment the router's
// query moves, to the write or anywhere else (back, forward), it is the source
// again: nothing has to notice the catch-up and clear the write.

interface BrowseSearch {
  /** The browse URL's query, without its `?`. */
  search: string;
  /** Replace the query, keeping the path the reader is on. */
  write: (query: string) => void;
}

const BrowseSearchContext = createContext<BrowseSearch | null>(null);

export function BrowseSearchProvider({ children }: { children: ReactNode }) {
  const routerSearch = useSearchParams().toString();
  // **Raw `next/navigation`, deliberately**: this pathname is embedded in the
  // URL written back, so it must be the locale-prefixed, translated path the
  // reader is on (`src/i18n/CLAUDE.md`).
  const pathname = usePathname();
  // The last write, and the router's query when it was made. Taps written
  // before the router catches up are each made over the same router query, so
  // the latest stands until the router moves.
  const [written, setWritten] = useState<{ query: string; over: string } | null>(null);
  const search = written !== null && written.over === routerSearch ? written.query : routerSearch;

  const write = useCallback(
    (query: string) => {
      setWritten({ query, over: routerSearch });
      window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
    },
    [pathname, routerSearch],
  );

  const value = useMemo(() => ({ search, write }), [search, write]);
  return <BrowseSearchContext.Provider value={value}>{children}</BrowseSearchContext.Provider>;
}

/** The browse page's query as last written, and the write. */
export function useBrowseSearch() {
  const context = useContext(BrowseSearchContext);
  if (context === null) {
    throw new Error("useBrowseSearch needs a <BrowseSearchProvider> above it.");
  }
  const { search, write } = context;
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  return { searchParams, write };
}
