"use client";

import { useId } from "react";
import { FilterChip } from "@/components/ui/filter-chip";
import { cn } from "@/lib/cn";
import { useBrowseFilterRows, type BrowseFilterChip } from "./browse-filter-rows";
import type { BrowseFilterKey, BrowseSurface } from "./browse-surface";

// The filter rows as a stack — the body of the sheet the finder bar opens (see
// `<ProductBrowseFinderBar>`). What the rows *are* lives in
// `browse-filter-rows.tsx`; this file decides only how they are drawn. Chips
// are pill-shaped with a clear active state (filled act) so taps register on
// small phone screens.
//
// Each row takes its own line, the label above its chips and every chip
// wrapping onto further lines rather than scrolling out of reach: the sheet has
// the vertical room to spend, and a chip that has scrolled out of sight is an
// option the reader never learns exists.
//
// The component holds no state of its own — every filter it draws lives in the
// URL — so the bar's chips and a sheet's chips are two views of one state and
// cannot disagree.
//
// Format, Price and Age are single-valued — toggling the active chip clears the
// filter back to "either" / "any price" / "any age". The rest are inclusive.
//
// No match-count display: the visible card grids already convey that
// information at a glance.
interface ProductBrowseFiltersProps {
  /** Which page the rows are for: it decides which rows are drawn. The
   *  decision, and the reason for each filter a page withholds, live in
   *  `browse-surface.ts`. */
  surface: BrowseSurface;
  /** The rows to draw, by id, in the row list's own order. A row the page
   *  does not offer is not drawn whatever this says. */
  rowIds: readonly BrowseFilterKey[];
}

export function ProductBrowseFilters({
  surface,
  rowIds,
}: ProductBrowseFiltersProps) {
  const rows = useBrowseFilterRows(surface).filter((row) =>
    rowIds.includes(row.id),
  );

  return (
    <div className="space-y-4">
      {rows.map((row) => (
        <BrowseFilterGroup key={row.id} label={row.label}>
          {row.chips.map((chip) => (
            <BrowseChip key={chip.key} chip={chip} />
          ))}
        </BrowseFilterGroup>
      ))}
    </div>
  );
}

/**
 * One row's chips under its label, wrapping. Shared by the sheet's stack and
 * the finder bar, so a row reads the same in both places.
 */
export function BrowseFilterGroup({
  label,
  className,
  chipsClassName,
  children,
}: {
  label: string;
  /** Placement only — which viewports draw the group. */
  className?: string;
  /** How the chips are laid out, where a group is drawn differently from the
   *  default wrapping run. */
  chipsClassName?: string;
  children: React.ReactNode;
}) {
  // Grouped for assistive tech: without `role="group"` + `aria-labelledby`,
  // the rows read as one undifferentiated run of toggle buttons — the visual
  // label ("Age", "Days") never reaches a screen reader.
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={cn("flex flex-col items-stretch gap-1.5", className)}
    >
      <span
        id={labelId}
        className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
      >
        {label}
      </span>
      <div className={cn("flex flex-wrap gap-1.5", chipsClassName)}>{children}</div>
    </div>
  );
}

export function BrowseChip({ chip }: { chip: BrowseFilterChip }) {
  return (
    <FilterChip
      active={chip.active}
      onClick={chip.toggle}
      icon={chip.icon}
      // A chip drawn from a richer label is named by its plain text, which is
      // written to contain whatever the label shows; one drawn from the text
      // is already named by it.
      ariaLabel={chip.label === undefined ? undefined : chip.text}
      className={chip.className}
    >
      {chip.label ?? chip.text}
    </FilterChip>
  );
}
