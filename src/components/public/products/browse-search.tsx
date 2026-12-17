"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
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
// urgent update the tap makes, before the next paint.
//
// **The write stands only while the router is catching up to it.** Taps
// faster than the router make a chain: each is written over the query before
// it, and Next commits them one at a time, so the router can stop on any
// earlier link before it reaches the last. While the router sits on a link of
// that chain, the last write is shown. The moment it leaves the chain, by
// reaching the last write or by going anywhere else (a link to the bare shop,
// back, forward), the write is dropped and the router is the source again.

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
  // The last write, and the queries the router passes through on its way to
  // it: the router's query at the first write of the chain, then each write
  // before the last.
  const [written, setWritten] = useState<{ query: string; chain: readonly string[] } | null>(
    null,
  );
  const catchingUp = written !== null && written.chain.includes(routerSearch);
  // The router has left the chain, so the write has done its job. Dropped
  // during render, which React restarts before committing, so no render ever
  // shows a stale write.
  if (written !== null && !catchingUp) setWritten(null);
  const search = catchingUp ? written.query : routerSearch;

  const write = (query: string) => {
    setWritten((last) =>
      last === null
        ? { query, chain: [routerSearch] }
        : { query, chain: [...last.chain, last.query] },
    );
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  };

  return (
    <BrowseSearchContext.Provider value={{ search, write }}>{children}</BrowseSearchContext.Provider>
  );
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
