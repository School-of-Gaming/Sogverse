"use client";

import { useMemo } from "react";
import { useLocale } from "next-intl";
import { CalendarClock } from "lucide-react";
import { NavChevron } from "@/components/ui/nav-chevron";
import { ProductBanner } from "@/components/ui/product-banner";
import { cn } from "@/lib/cn";
import { resolveLocale } from "@/lib/constants/locales";
import type { AppHref } from "@/lib/constants/routes";
import { formatDate } from "@/lib/date-format";
import {
  formatProductSchedule,
  pageZoneAbbrev,
  withTz,
  type ProductScheduleSummary,
} from "@/lib/products/format-product-schedule";
import { dateTimeInstant } from "@/lib/schedule-occurrence";
import { useNow, useTimezone } from "@/providers";
import type { SeatCounts } from "@/services/enrollments/enrollments.service";
import type { ProductBrowseRow } from "@/types";
import {
  BrowseFooterLeft,
  StretchedCardLink,
  useBrowseCardShell,
  type BrowseCardShell,
} from "./browse-card-shell";
import { useBrowseCardViewProps } from "./product-browse-card";
import { ProductFacts } from "./product-facts";
import { ScheduleLine } from "./schedule-line";

// The browse surfaces' list rows: the dated rows events are listed in. A row is a card turned on its side. It resolves its product
// through the card's own adapter and decides whether it opens through the
// card's own shell, so a row and a card for one product never disagree about
// what it costs, who it is for, or whether it can be opened.

/** What every row needs from the list it sits in. */
export interface BrowseRowContext {
  countsByProduct: ReadonlyMap<string, SeatCounts>;
  detailHrefFor: (id: string) => AppHref;
  municipalityScoped: boolean;
}

function rowClassName(shell: BrowseCardShell): string {
  return cn(
    // `relative` is what the stretched link is positioned against.
    "relative h-full rounded-lg border border-border bg-card p-3 transition-colors",
    shell.isEnded && "opacity-70 grayscale-[40%]",
    // `group` is what nudges the shared NavChevron on hover and on focus.
    shell.openHref && "group cursor-pointer hover:bg-hover focus-within:bg-hover",
  );
}

/** Top right of a row: a chevron where it opens, the reason in words where it
 *  does not, nothing on a run that has ended. */
function RowCta({ shell }: { shell: BrowseCardShell }) {
  if (shell.cta === null) return null;
  if (shell.openHref) return <NavChevron size="sm" className="text-act" />;
  return (
    <span className="whitespace-nowrap text-xs text-muted-foreground">
      {shell.cta.labelText}
    </span>
  );
}

/** An event's date as a calendar leaf: weekday, day, month, in the viewer's
 *  zone. The formatter reads an event's one time off its first slot (every
 *  product plans at least one), so this does. */
function useEventDate(product: ProductBrowseRow) {
  const locale = resolveLocale(useLocale());
  const timeZone = useTimezone();
  const instant = dateTimeInstant(
    product.start_date,
    product.schedule_slots[0].start_time,
    product.timezone,
  );
  const part = (options: Intl.DateTimeFormatOptions) =>
    formatDate(instant, locale, { ...options, timeZone });
  return {
    weekday: part({ weekday: "short" }),
    day: part({ day: "numeric" }),
    month: part({ month: "short" }),
  };
}

/**
 * An event as a dated row. Events are one-off, so the date is the first thing
 * read, and the row is one grid laid out two ways (owner rulings, 2026-12-14):
 *
 * - **From `sm`**, a calendar leaf and the event's picture side by side on the
 *   left, then the time and the way in, the name, and the facts with the price
 *   at their end.
 * - **On a phone** there is no leaf: a leaf and a picture together made the
 *   left column taller than the words beside it, leaving a hole wherever one
 *   ran out. The picture stands beside the date, the time and the name, which
 *   together are about its height, and the facts and the price run the row's
 *   full width beneath both. The date and the time are two lines, not one
 *   line joined by a separator: at a phone's width the joined line always
 *   wrapped, and a separator then sat at whatever end the break left it.
 *
 * The name gets the whole of its column at every width: the way in and the
 * price ride on the lines beside them rather than taking a column of their own.
 */
function BrowseEventRow({
  product,
  context,
  schedule,
}: {
  product: ProductBrowseRow;
  context: BrowseRowContext;
  schedule: ProductScheduleSummary;
}) {
  const view = useBrowseCardViewProps(
    product,
    context.countsByProduct.get(product.id) ?? null,
    context.detailHrefFor(product.id),
    context.municipalityScoped,
  );
  const shell = useBrowseCardShell(view.state, view.detailHref);
  const date = useEventDate(product);
  // Only an event's schedule is a single date; a club's or a camp's reaching
  // here is a caller handing over the wrong section.
  if (schedule.kind !== "single") {
    throw new Error(`An event row needs a single date, not a ${schedule.kind} schedule`);
  }
  const time = withTz(
    `${schedule.time.start}–${schedule.time.end}`,
    pageZoneAbbrev(schedule),
  );

  return (
    <div
      className={cn(
        rowClassName(shell),
        "grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-2",
        "sm:grid-cols-[3.5rem_6.75rem_minmax(0,1fr)] sm:gap-y-1",
      )}
    >
      {/* A small object on the row, so the lifted grey rather than an edge:
          an edge inside a bordered row would be a box in a box. */}
      <div
        aria-hidden
        className="hidden flex-col items-center justify-center self-start rounded-md bg-lifted py-2 text-center sm:col-start-1 sm:row-span-2 sm:row-start-1 sm:flex"
      >
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {date.weekday}
        </span>
        <span className="text-xl font-semibold leading-tight text-foreground tabular-nums">
          {date.day}
        </span>
        <span className="text-xs text-muted-foreground">{date.month}</span>
      </div>
      {/* From `sm` the picture stands beside the date block, so it is the
          block's height: 72px, which at the picture's 3:2 is 108px wide. On a
          phone it is 96px wide, about the height of the lines beside it. */}
      <ProductBanner
        src={view.imageSrc}
        className="col-start-1 row-start-1 w-24 self-start rounded-md sm:col-start-2 sm:row-span-2 sm:w-27"
        sizes="(min-width: 640px) 108px, 96px"
        zoomOnHover={shell.openHref !== undefined}
      />
      <div className="col-start-2 row-start-1 min-w-0 space-y-1 sm:col-start-3">
        <div className="flex items-start justify-between gap-2">
          <p className="flex min-w-0 flex-1 items-start gap-1.5 text-sm font-semibold text-foreground">
            <CalendarClock
              className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
            {/* A phone has no leaf, so the date is a line of its own over the
                time. From `sm` the leaf shows it, so the line shows the time,
                and still carries the whole date for a screen reader, from
                which the leaf is hidden. */}
            <span className="min-w-0 sm:hidden">
              <span className="block">{`${date.weekday} ${schedule.date}`}</span>
              <span className="block font-normal text-muted-foreground">
                <ScheduleLine line={time} />
              </span>
            </span>
            <span className="hidden min-w-0 sm:inline">
              <span className="sr-only">
                <ScheduleLine line={view.whenLead} />
              </span>
              <span aria-hidden>
                <ScheduleLine line={time} />
              </span>
            </span>
          </p>
          <RowCta shell={shell} />
        </div>
        <p className="line-clamp-2 text-sm text-foreground">{view.name}</p>
      </div>
      {/* The price shares the facts' line while both fit, and drops to a line
          of its own, still at the end, when the facts need the width. */}
      <div className="col-span-2 row-start-2 flex flex-wrap items-end justify-between gap-x-3 gap-y-1 sm:col-span-1 sm:col-start-3">
        <div className="min-w-36 flex-1">
          <ProductFacts
            topicLabel={view.topicLabel}
            spokenLanguageCode={view.spokenLanguageCode}
            whoLabel={view.audienceLabel ?? view.ageLine}
            locationLine={view.locationLine}
            tag={view.tag}
          />
        </div>
        <div className="ml-auto shrink-0">
          <BrowseFooterLeft footerLeft={view.footerLeft} />
        </div>
      </div>
      <StretchedCardLink shell={shell} name={view.name} />
    </div>
  );
}

interface Scheduled {
  product: ProductBrowseRow;
  schedule: ProductScheduleSummary;
}

/** A list's products with their schedule summaries, in the viewer's zone. */
function useScheduled(products: readonly ProductBrowseRow[]): Scheduled[] {
  const locale = resolveLocale(useLocale());
  const timeZone = useTimezone();
  const now = useNow();
  return useMemo(
    () =>
      products.map((product) => ({
        product,
        schedule: formatProductSchedule({ product, locale, timeZone, now }),
      })),
    [products, locale, timeZone, now],
  );
}

/** Events as dated rows, in the order handed in (soonest first). */
export function BrowseEventList({
  products,
  context,
}: {
  products: readonly ProductBrowseRow[];
  context: BrowseRowContext;
}) {
  const scheduled = useScheduled(products);
  return (
    <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      {scheduled.map(({ product, schedule }) => (
        <li key={product.id}>
          <BrowseEventRow product={product} context={context} schedule={schedule} />
        </li>
      ))}
    </ul>
  );
}
