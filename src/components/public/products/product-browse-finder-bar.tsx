"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Sliders, X } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  useBrowseFilterRows,
  type BrowseFilterRow,
} from "./browse-filter-rows";
import type { BrowseFilterKey, BrowseSurface } from "./browse-surface";
import {
  BrowseChip,
  BrowseFilterGroup,
  ProductBrowseFilters,
} from "./product-browse-filters";
import { useOfferedBrowseFilters } from "./use-browse-filters";

// The filters of a browse page: a bar across the top of the cards holding the
// questions parents arrive with, a sheet holding every other row the page
// offers, and beneath the bar a summary of whatever is narrowing the grid. The
// shop and a school's page both render this one component, driven by the
// surface's offer (`browse-surface.ts`), so the two cannot drift: a row the
// page withholds is in neither the bar nor the sheet.
//
// **The bar's rows are the three a parent comes with, at every width**: how
// old the gamer is, what language they speak, and which days of their week
// are free (owner rulings, 2026-12-14: none of the three may sit behind a
// button). Everything else is in a sheet: from `lg` a "More filters" button
// opens it from the side, and on a phone a "Filters" button opens it from the
// bottom. The sheet's count is of the lit filters inside it, so it never
// repeats a chip lit in plain view on the bar beside it.
//
// **Type is drawn by the shop's doors, never here.** It is still an ordinary
// filter: it lights a chip in the summary like any other, and Clear resets it.
//
// **The summary** is every lit filter, each tappable to drop just that one,
// with Clear at the end. It is what lets a filter set inside a sheet be seen
// and undone without opening the sheet again. It is rendered only while
// something is lit: its arrival is the direct result of the reader lighting a
// filter, and it grows below the bar, so the bar's own chips do not move.

/** The rows the bar itself draws, in the bar's order. Age leads because it is
 *  the one row that fits beside the sheet's button on a phone. */
const BAR_ROWS: readonly BrowseFilterKey[] = ["age", "languages", "days"];

/** The finder bar's element id: where the shop's doors take the reader, so a
 *  door that changes the filters shows what it changed. */
export const FINDER_BAR_ID = "shop-filters";

/** Rows another control on the page draws — the shop's doors. */
const ROWS_DRAWN_ELSEWHERE: readonly BrowseFilterKey[] = ["categories"];

/** The `lg` breakpoint, where the sheet moves from the bottom to the side and
 *  the bar's rows share one line. The literal is Tailwind's `lg`, which the
 *  `lg:` classes below resolve to; the two have to move together. */
const WIDE_QUERY = "(min-width: 1024px)";

export function ProductBrowseFinderBar({
  surface,
}: {
  /** Which page the filters are for — see `browse-surface.ts`. */
  surface: BrowseSurface;
}) {
  const t = useTranslations("productBrowse.filters");
  const rows = useBrowseFilterRows(surface);
  const { clear } = useOfferedBrowseFilters(surface);

  const barRows = BAR_ROWS.flatMap((id) => {
    const row = rows.find((r) => r.id === id);
    return row ? [row] : [];
  });
  // The sheet holds every row the bar and the doors do not draw.
  const sheetRows = rows
    .map((row) => row.id)
    .filter((id) => !BAR_ROWS.includes(id) && !ROWS_DRAWN_ELSEWHERE.includes(id));

  // Every lit chip, in row order, each carrying the row it belongs to so the
  // summary can say "Age 7–9" where the chip alone says "7–9".
  const lit = rows.flatMap((row) =>
    row.chips.filter((chip) => chip.active).map((chip) => ({ row, chip })),
  );
  const litInSheet = lit.filter(({ row }) => sheetRows.includes(row.id)).length;

  const narrowSheet = useSheetSlot();
  const wideSheet = useSheetSlot();

  // Each sheet's button exists only on its own side of the breakpoint, but a
  // window can be resized while a sheet is up. Crossing the breakpoint closes
  // the sheet that no longer has a button, rather than leaving a bottom sheet
  // across a monitor or a side drawer on a phone.
  useCloseOnMediaChange(narrowSheet.open, narrowSheet.close, WIDE_QUERY, true);
  useCloseOnMediaChange(wideSheet.open, wideSheet.close, WIDE_QUERY, false);

  return (
    // Scrolled to by the shop's doors, so it stops clear of the sticky header.
    <div id={FINDER_BAR_ID} className="scroll-mt-[calc(var(--header-height)+1rem)]">
      {/* The bar. Its rows' labels stand above their chips, so the bar is two
          short lines tall rather than one long one, which is what lets Age
          and the button share the 360px line and all three rows share one
          line from 1440px. On a phone Language and Days are ordered after the
          button, so each takes a line of its own under Age and the button
          rather than pushing the button down. It wraps rather than overflowing
          if a locale's words run long. */}
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 border-y border-border py-3">
        {barRows.map((row) => (
          <BrowseFilterGroup
            key={row.id}
            label={row.label}
            className={
              row.id === "age"
                ? undefined
                : row.id === "days"
                  ? "order-1 w-full lg:order-none lg:w-auto"
                  : "order-1 lg:order-none"
            }
            // On a phone the seven days fill the row as a week strip, one
            // equal cell each, so they keep to one line at 360px in every
            // locale; from `lg` they are an ordinary run of chips.
            chipsClassName={
              row.id === "days"
                ? "grid grid-cols-7 gap-1 *:min-w-0 *:px-0 lg:flex lg:gap-1.5 lg:*:min-w-[2.75rem] lg:*:px-3"
                : undefined
            }
          >
            {row.chips.map((chip) => (
              <BrowseChip key={chip.key} chip={chip} />
            ))}
          </BrowseFilterGroup>
        ))}

        <div className="ml-auto">
          <SheetButton
            className="inline-flex lg:hidden"
            label={t("title")}
            count={litInSheet}
            onClick={narrowSheet.openSheet}
          />
          <SheetButton
            className="hidden lg:inline-flex"
            label={t("more")}
            count={litInSheet}
            onClick={wideSheet.openSheet}
          />
        </div>
      </div>

      {lit.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {lit.map(({ row, chip }) => (
            <SummaryChip key={`${row.id}:${chip.key}`} row={row} chip={chip} />
          ))}
          {/* Clear is offered exactly when the summary has a chip in it: both
              read the page's offer, and every value a param can parse to
              lights a chip. */}
          <button
            type="button"
            onClick={clear}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-hover"
          >
            {t("clearAll")}
          </button>
        </div>
      )}

      <FinderSheet
        surface={surface}
        slot={narrowSheet}
        side="bottom"
        title={t("title")}
        rowIds={sheetRows}
      />
      <FinderSheet
        surface={surface}
        slot={wideSheet}
        side="right"
        title={t("more")}
        rowIds={sheetRows}
      />
    </div>
  );
}

function SheetButton({
  className,
  label,
  count,
  onClick,
}: {
  /** Placement only — which side of the breakpoint draws the button. */
  className: string;
  label: string;
  count: number;
  onClick: () => void;
}) {
  const t = useTranslations("productBrowse.filters");
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "shrink-0 items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-hover",
        className,
      )}
    >
      <Sliders className="h-3.5 w-3.5" aria-hidden />
      {label}
      {count > 0 && (
        <>
          <span
            aria-hidden
            className="inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-act px-1 text-[10px] font-semibold tabular-nums text-act-foreground"
          >
            {count}
          </span>
          <span className="sr-only">{t("activeCount", { count })}</span>
        </>
      )}
    </button>
  );
}

function SummaryChip({
  row,
  chip,
}: {
  row: BrowseFilterRow;
  chip: BrowseFilterRow["chips"][number];
}) {
  const t = useTranslations("productBrowse.filters");
  return (
    <button
      type="button"
      onClick={chip.toggle}
      aria-label={t("removeFilter", { label: `${row.label} ${chip.text}` })}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-act px-3 py-1.5 text-xs font-medium text-act-foreground shadow-sm"
    >
      {chip.icon}
      {chip.label ?? chip.text}
      <X className="h-3 w-3" aria-hidden />
    </button>
  );
}

/** One sheet's open state, and whether its rows are mounted in it. */
interface SheetSlot {
  open: boolean;
  /** Whether the rows are in the sheet. It agrees with `open` except for the
   *  length of the slide down, when the sheet is closed but still on its way
   *  off the screen with the rows in it: a panel sliding down empty reads as
   *  something having broken. */
  rowsMounted: boolean;
  openSheet: () => void;
  close: () => void;
  setOpen: (open: boolean) => void;
  onExitComplete: () => void;
}

function useSheetSlot(): SheetSlot {
  const [open, setOpen] = useState(false);
  const [rowsMounted, setRowsMounted] = useState(false);
  const openSheet = useCallback(() => {
    setRowsMounted(true);
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  const onExitComplete = useCallback(() => setRowsMounted(false), []);
  return { open, rowsMounted, openSheet, close, setOpen, onExitComplete };
}

/** Close a sheet when the media query flips to `closeWhenMatches`. */
function useCloseOnMediaChange(
  open: boolean,
  close: () => void,
  query: string,
  closeWhenMatches: boolean,
) {
  useEffect(() => {
    if (!open) return;
    const media = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches === closeWhenMatches) close();
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [open, close, query, closeWhenMatches]);
}

function FinderSheet({
  surface,
  slot,
  side,
  title,
  rowIds,
}: {
  surface: BrowseSurface;
  slot: SheetSlot;
  side: "bottom" | "right";
  title: string;
  rowIds: readonly BrowseFilterKey[];
}) {
  const t = useTranslations("productBrowse.filters");
  const { hasAny: showClear, clear } = useOfferedBrowseFilters(surface);
  return (
    // The sheet stays mounted, so opening and closing it are a change to a
    // panel already on the page — which is what lets it slide in and back
    // out, where mounting it on the tap would have it appear already open.
    // What it holds is mounted only while the rows are in it: a closed sheet
    // waits off the screen, and anything left inside it would be a Close and
    // a Clear a keyboard could tab to without ever seeing them.
    <Sheet
      open={slot.open}
      onOpenChange={slot.setOpen}
      side={side}
      onExitComplete={slot.onExitComplete}
    >
      {slot.rowsMounted && (
        <SheetContent>
          {/* Clear sits beside Close: the summary that carries the other one
              is behind the scrim while the sheet is up. It is rendered only
              while there is something to clear, arriving at the end of the
              line, so the title and Close keep their places. It carries no X —
              in this header an X already means "close the sheet". */}
          <SheetHeader
            className="items-center px-4 py-3"
            onClose={slot.close}
            actions={
              showClear && (
                <button
                  type="button"
                  onClick={clear}
                  className="inline-flex items-center rounded-full border border-border px-2.5 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-hover"
                >
                  {t("clearAll")}
                </button>
              )
            }
          >
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
          {/* Chips apply as they are tapped — no Apply, no Cancel — and the
              grid behind answers at once. From the bottom the rows are capped
              so part of the grid stays visible above the panel, dimmed but
              moving; from the side the panel is already full height and the
              body scrolls within it. */}
          <SheetBody
            className={side === "bottom" ? "max-h-[65vh] px-4" : "px-4"}
          >
            <ProductBrowseFilters surface={surface} rowIds={rowIds} />
          </SheetBody>
        </SheetContent>
      )}
    </Sheet>
  );
}
