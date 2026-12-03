"use client";

import { useMemo, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { Heading } from "@sog/ui";
import { NavChevron } from "@/components/ui/nav-chevron";
import { ProductBanner } from "@/components/ui/product-banner";
import { cn } from "@/lib/cn";
import { resolveLocale } from "@/lib/constants/locales";
import type { AppHref } from "@/lib/constants/routes";
import { formatDate, formatDateOnly } from "@/lib/date-format";
import {
  formatProductSchedule,
  formatWeekday,
  pageZoneAbbrev,
  withTz,
  type ProductScheduleSummary,
} from "@/lib/products/format-product-schedule";
import { dateTimeInstant } from "@/lib/schedule-occurrence";
import { useNow, useTimezone } from "@/providers";
import type { ParticipationCounts } from "@/services/participations/participations.service";
import type { ProductBrowseRow } from "@/types";
import {
  BrowseFooterLeft,
  StretchedCardLink,
  useBrowseCardShell,
  type BrowseCardFooterLeft,
  type BrowseCardShell,
} from "./browse-card-shell";
import { groupByDay } from "./browse-when";
import { useBrowseCardViewProps } from "./product-browse-card";
import { ProductFacts } from "./product-facts";
import { ProductTypeGlyph, productTypeEdge } from "./product-type-mark";
import { ScheduleLine } from "./schedule-line";

// The browse surfaces' list rows: the By day list of weekly clubs, the dated
// rows events are listed in, and the short list of close matches under an
// empty search. A row is a card turned on its side. It resolves its product
// through the card's own adapter and decides whether it opens through the
// card's own shell, so a row and a card for one product never disagree about
// what it costs, who it is for, or whether it can be opened.

/** What every row needs from the list it sits in. */
export interface BrowseRowContext {
  countsByProduct: ReadonlyMap<string, ParticipationCounts>;
  detailHrefFor: (id: string) => AppHref;
  municipalityScoped: boolean;
}

function rowClassName(shell: BrowseCardShell): string {
  return cn(
    // `relative` is what the stretched link is positioned against.
    "relative flex h-full gap-3 rounded-lg border border-border bg-card p-3 transition-colors",
    shell.isEnded && "opacity-70 grayscale-[40%]",
    shell.openHref && "cursor-pointer hover:bg-hover focus-within:bg-hover",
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

/** The two columns every row shares: what it is on the left, the way in and
 *  the price on the right. */
function RowBody({
  shell,
  footerLeft,
  lead,
  name,
  facts,
}: {
  shell: BrowseCardShell;
  footerLeft: BrowseCardFooterLeft;
  lead: ReactNode;
  name: string;
  facts: ReactNode;
}) {
  return (
    <>
      <div className="min-w-0 flex-1 space-y-1">
        {lead}
        <p className="line-clamp-2 text-sm text-foreground">{name}</p>
        {facts}
      </div>
      <div className="flex shrink-0 flex-col items-end justify-between gap-2">
        <RowCta shell={shell} />
        {/* Bottom right: the price, or how full a school's club is. */}
        <BrowseFooterLeft footerLeft={footerLeft} className="w-28" />
      </div>
    </>
  );
}

/** A row's product picture, small: 96px wide at the picture's own ratio. */
function RowPicture({ src }: { src: string | null }) {
  return <ProductBanner src={src} className="w-24 shrink-0 self-start rounded-md" sizes="96px" />;
}

/**
 * A product as one row: its picture small on the left, then when it runs, its
 * name and its facts. The when line leads with the product type's glyph in its
 * hue, as a card's does (the owner's experiment with product-type colour on
 * public pages, `product-type-mark.tsx`). `when` is the row's first line where the list already
 * says the rest (the By day list states only the time under its weekday); it
 * defaults to the card's own lead.
 */
export function BrowseProductRow({
  product,
  context,
  when,
}: {
  product: ProductBrowseRow;
  context: BrowseRowContext;
  when?: string;
}) {
  const view = useBrowseCardViewProps(
    product,
    context.countsByProduct.get(product.id) ?? null,
    context.detailHrefFor(product.id),
    context.municipalityScoped,
  );
  const shell = useBrowseCardShell(view.state, view.detailHref);
  return (
    <div className={rowClassName(shell)}>
      <RowPicture src={view.imageSrc} />
      <RowBody
        shell={shell}
        footerLeft={view.footerLeft}
        name={view.name}
        lead={
          <p className="flex items-start gap-1.5 text-sm font-semibold text-foreground">
            <ProductTypeGlyph
              productType={view.productType}
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span className="min-w-0">
              <ScheduleLine line={when ?? view.whenLead} />
            </span>
          </p>
        }
        facts={
          <ProductFacts
            topicLabel={null}
            spokenLanguageCode={view.spokenLanguageCode}
            whoLabel={view.audienceLabel ?? view.ageLine}
            locationLine={view.locationLine}
            tag={view.tag}
          />
        }
      />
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

/**
 * Weekly clubs under the days of the week they meet, Monday first.
 *
 * A club meeting on two days is listed under both. Under its day a row states
 * only the time, since the heading already says the day.
 *
 * `headingLevel` is the weekday headings' outline level: an H3 under the
 * section's own H2, an H2 where the section has no heading of its own.
 */
export function BrowseDayList({
  products,
  context,
  headingLevel,
}: {
  products: readonly ProductBrowseRow[];
  context: BrowseRowContext;
  headingLevel: 2 | 3;
}) {
  const locale = useLocale();
  const scheduled = useScheduled(products);
  const days = useMemo(
    () => groupByDay(scheduled, (item) => item.schedule),
    [scheduled],
  );

  return (
    <div className="space-y-6">
      {days.map((day) => (
        <DayGroup
          key={day.weekday}
          heading={formatWeekday(day.weekday, locale, "long")}
          level={headingLevel}
        >
          {day.entries.map(({ item, startTime, endTime }) => (
            <li key={`${item.product.id}:${startTime}`}>
              <BrowseProductRow
                product={item.product}
                context={context}
                // The times are the summary's, so the zone is named on its terms.
                when={withTz(`${startTime}–${endTime}`, pageZoneAbbrev(item.schedule))}
              />
            </li>
          ))}
        </DayGroup>
      ))}
    </div>
  );
}

function DayGroup({
  heading,
  level,
  children,
}: {
  heading: string;
  level: 2 | 3;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <Heading level={level} step="label">
        {heading}
      </Heading>
      <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">{children}</ul>
    </section>
  );
}

/** An event's date as a calendar leaf: weekday, day, month. In the viewer's
 *  zone when the event has a time (an instant), UTC-pinned when it has only a
 *  date, exactly as the schedule formatter decides it. */
function useEventDate(product: ProductBrowseRow) {
  const locale = resolveLocale(useLocale());
  const timeZone = useTimezone();
  const start = product.start_date;
  // The formatter reads an event's one time off its first slot, so this does.
  const instant =
    product.schedule_slots.length > 0
      ? dateTimeInstant(start, product.schedule_slots[0].start_time, product.timezone)
      : null;
  const part = (options: Intl.DateTimeFormatOptions) =>
    instant === null
      ? formatDateOnly(start, locale, options)
      : formatDate(instant, locale, { ...options, timeZone });
  return {
    weekday: part({ weekday: "short" }),
    day: part({ day: "numeric" }),
    month: part({ month: "short" }),
  };
}

/**
 * An event as a dated row: a calendar leaf on the left with the event's
 * picture beside it, then its time, name and facts, its price and the way in
 * on the right. Events are one-off, so the date is the first thing read: the
 * leaf comes first, and below `sm` the picture drops under it rather than
 * beside it, because a leaf, a picture and the price side by side would leave
 * the name almost no width at 360px.
 */
export function BrowseEventRow({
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
  // A listed event always has its one slot: the admin form refuses an event
  // without a time, so a date-only event never reaches the shop.
  if (schedule.kind !== "single" || schedule.time === null) {
    throw new Error("A listed event always has a date and a time");
  }
  const time = withTz(
    `${schedule.time.start}–${schedule.time.end}`,
    pageZoneAbbrev(schedule),
  );

  return (
    <div className={rowClassName(shell)}>
      <div className="flex w-24 shrink-0 flex-col gap-2 self-start sm:w-auto sm:flex-row sm:gap-3">
        {/* A small object on the row, so the lifted grey, edged in the event
            type's hue the way a glyph tile is: the owner's experiment with
            product-type colour on public pages (`product-type-mark.tsx`). */}
        <div
          aria-hidden
          className={cn(
            "flex shrink-0 flex-col items-center justify-center rounded-md border bg-lifted py-2 text-center sm:w-14",
            productTypeEdge(view.productType),
          )}
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {date.weekday}
          </span>
          <span className="text-xl font-semibold leading-tight text-foreground tabular-nums">
            {date.day}
          </span>
          <span className="text-xs text-muted-foreground">{date.month}</span>
        </div>
        <RowPicture src={view.imageSrc} />
      </div>
      <RowBody
        shell={shell}
        footerLeft={view.footerLeft}
        name={view.name}
        // The leaf is hidden from a screen reader, so the row's first line
        // carries the whole date for one: the card's own lead.
        lead={
          <p className="flex items-start gap-1.5 text-sm font-semibold text-foreground">
            <ProductTypeGlyph
              productType={view.productType}
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span className="min-w-0">
              <span className="sr-only">
                <ScheduleLine line={view.whenLead} />
              </span>
              <span aria-hidden>
                <ScheduleLine line={time} />
              </span>
            </span>
          </p>
        }
        facts={
          <ProductFacts
            topicLabel={view.topicLabel}
            spokenLanguageCode={view.spokenLanguageCode}
            whoLabel={view.audienceLabel ?? view.ageLine}
            locationLine={view.locationLine}
            tag={view.tag}
          />
        }
      />
      <StretchedCardLink shell={shell} name={view.name} />
    </div>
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
