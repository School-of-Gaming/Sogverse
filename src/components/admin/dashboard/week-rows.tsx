"use client";

import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle, CalendarOff, CalendarX } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatDateOnly } from "@/lib/date-format";
import type {
  DateCancellation,
  ScheduleChip,
  ScheduleWeek,
} from "./admin-dashboard-data";
import { addCalendarDays, formatDayMonth } from "@/lib/calendar-date";
import { PRODUCT_TYPE_PRESENTATION } from "@/lib/products/product-type-presentation";

/** The seven rows, Monday first — the order, not the names. */
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/**
 * The week as seven stacked rows, Monday first.
 *
 * It was seven *columns* first, and columns lost on the only measure that
 * mattered: a seventh of the page is about a hundred and fifty pixels, and
 * almost every real club name — "Minecraft-kerho Kalasataman peruskoulu" —
 * truncated inside it. A schedule whose entries cannot be read is not a schedule.
 *
 * Rows invert the constraint. A row is as wide as the page, chips flow along it
 * and wrap, and each chip takes exactly the width its own name needs, so nothing
 * is ever cut. The comparison a grid was for survives in a different form: a
 * heavy Wednesday is a row three lines deep beside a Monday that is one, which
 * reads as "busy" at a glance just as a tall column did.
 *
 * The two questions the row is built to answer, in the order it answers them:
 * **what runs today** (the chip's time, tinted type glyph and full name) and
 * **does it need me** (the dot, the same fact as the queue at the top of the
 * page). It briefly answered a third — how full each session was — and that is
 * gone; see the chip below.
 */
export function WeekRows({
  week,
  todayIso,
}: {
  week: ScheduleWeek;
  /**
   * Today's calendar date, or `null` when the visible week is not the current
   * one. Passed in rather than computed so the highlight follows the page's
   * single `now` and cannot drift from the rest of the dashboard.
   */
  todayIso: string | null;
}) {
  const t = useTranslations("admin.dashboard.schedule");
  const locale = useLocale();

  const rows = WEEKDAYS.map((weekday) => {
    const date = addCalendarDays(week.weekStart, weekday);
    return {
      weekday,
      // The weekday name is date *formatting*, not copy: `Intl` in the reader's
      // locale, off the row's own UTC-pinned calendar date.
      label: formatDateOnly(date, locale, { weekday: "short" }),
      date,
      isToday: date === todayIso,
      chips: week.chips
        .filter((chip) => chip.weekday === weekday)
        .sort(byStartTimeThenName),
    };
  });

  return (
    <ul className="space-y-1.5">
      {rows.map((row) => (
        <li
          key={row.date}
          className={cn(
            // Today is marked by a 2px act edge down its leading side, and the
            // edge is drawn on every row from the start — in `border` where the
            // day is not today — so the mark costs no layout when the week
            // rolls over under a reader.
            "flex flex-col gap-2 rounded-lg border border-l-2 border-border bg-card p-2 sm:flex-row sm:gap-3",
            row.isToday && "border-l-act",
          )}
        >
          <div className="flex shrink-0 items-baseline gap-2 px-1 sm:w-24 sm:flex-col sm:items-start sm:gap-0">
            <span
              className={cn(
                "text-sm font-semibold",
                row.isToday ? "text-act" : "text-foreground",
              )}
            >
              {row.label}
            </span>
            <span className="text-xs tabular-nums text-muted-foreground">
              {formatDayMonth(row.date, locale)}
            </span>
          </div>

          {row.chips.length === 0 ? (
            // No placeholder and no reserved height: an empty Sunday is a fact
            // about the week, and a ghost chip there would read as something
            // that failed to load.
            <p className="px-1 text-xs text-muted-foreground">
              {t("nothingOn")}
            </p>
          ) : (
            <ul className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {row.chips.map((chip) => (
                <li key={chip.id}>
                  <SessionChip chip={chip} />
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * One session. Nothing on it is abbreviated: the name is whole, because the row
 * it sits in has the width of the page to give it and wrapping costs a line
 * rather than a fact.
 *
 * **The chip carries no seat figure.** A row holds fifteen to twenty of these,
 * and twenty healthy "12/16"s are twenty numbers the eye reads and discards on
 * the way to the name it came for. A signal-only version was built and cut too:
 * a figure that appears on a few chips and not the rest is a rule the reader has
 * to learn before the row means anything, which is a lot to charge for a number
 * nobody had asked for. The counts stay in the chip's `title`, where they cost
 * nothing and are there for anyone who wants one.
 *
 * The type is one mark rather than two: the sidebar's own glyph for that type,
 * tinted with that type's colour. At this density a bar plus a glyph would be
 * two marks saying one thing and would push the name a further pixel-eighth
 * along on every chip in the row.
 */
function SessionChip({ chip }: { chip: ScheduleChip }) {
  const t = useTranslations("admin.dashboard.schedule");
  const tType = useTranslations("admin.products.types");
  const presentation = PRODUCT_TYPE_PRESENTATION[chip.productType];
  const Icon = presentation.icon;

  const title = t("chipTitle", {
    type: tType(`${presentation.i18nKey}.label`),
    name: chip.productName,
    time: chip.startTime,
    minutes: chip.durationMinutes,
    // `9` for an uncapped product, `9/12` for a capped one — two numerals and a
    // slash, so it reads the same in every locale and stays out of the catalog.
    counts:
      chip.seatCount === null
        ? String(chip.activeCount)
        : `${chip.activeCount}/${chip.seatCount}`,
  });

  // A session a holiday break withdrew reads as a cancelled one does — muted,
  // its time struck — because for the week's purposes it is the same fact: on
  // the row, and not happening.
  const cancelled =
    chip.cancellation.kind === "all" || chip.holidayBreak !== null;

  return (
    <Link
      href={chip.href}
      title={title}
      className={cn(
        "flex items-center gap-1.5 rounded border border-border py-1 pl-1.5 pr-2 text-xs leading-tight transition-colors hover:bg-hover",
        cancelled && "text-muted-foreground",
      )}
    >
      <Icon
        className={cn("h-3.5 w-3.5 shrink-0", presentation.text)}
        aria-hidden
      />
      <span
        className={cn(
          "shrink-0 font-medium tabular-nums text-muted-foreground",
          cancelled && "line-through",
        )}
      >
        {chip.startTime}
      </span>
      <span className="whitespace-nowrap">{chip.productName}</span>
      <DateCancellationNote cancellation={chip.cancellation} />
      {chip.holidayBreak !== null && <BreakNote name={chip.holidayBreak} />}
      {chip.needsAttention && <AttentionMark />}
    </Link>
  );
}

/**
 * What a date's cancellations say beside its name: nothing when no group
 * cancelled, the feeds' own neutral "Cancelled" when every group did, and a
 * count when only some did — that date still runs for the rest, so it is a note
 * rather than a state.
 *
 * Neutral ink either way. A cancellation is news, not a fault, and the row
 * already has one mark that means "needs you"; this must not compete with it.
 * Shared with the coming-up feed, whose lines name the same dates — and which
 * passes its own words for the all-cancelled case, because beside "starts" a
 * bare "Cancelled" reads as the whole club being called off.
 */
export function DateCancellationNote({
  cancellation,
  allLabel,
}: {
  cancellation: DateCancellation;
  /** What to say when every group cancelled; the feeds' "Cancelled" when absent. */
  allLabel?: string;
}) {
  const b = useTranslations("sessionBadge");
  const t = useTranslations("admin.dashboard.cancellation");

  if (cancellation.kind === "none") return null;

  if (cancellation.kind === "all") {
    return (
      <span
        title={t("allTitle")}
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-muted-foreground"
      >
        <CalendarX className="h-3 w-3 shrink-0" aria-hidden />
        {allLabel ?? b("cancelled")}
      </span>
    );
  }

  return (
    <span className="shrink-0 whitespace-nowrap text-muted-foreground">
      {t("some", {
        cancelled: cancellation.cancelled,
        groups: cancellation.groups,
      })}
    </span>
  );
}

/**
 * "This session is not happening because the club is on a holiday break."
 *
 * The same quiet grammar as the all-cancelled note beside it — a neutral glyph
 * and a short word in muted ink — because a break is news, not a fault. The
 * row carries the generic word and the break's own name rides in the `title`:
 * a week of chips each spelling out "Syysloma" would make the row's least
 * actionable fact its loudest text. The glyph is the one the session feeds
 * draw a break with.
 */
function BreakNote({ name }: { name: string }) {
  const t = useTranslations("admin.dashboard.schedule");

  return (
    <span
      title={t("holidayTitle", { name })}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-muted-foreground"
    >
      <CalendarOff className="h-3 w-3 shrink-0" aria-hidden />
      {t("holiday")}
    </span>
  );
}

/**
 * "This one is in the queue at the top of the page."
 *
 * It was a bare act dot, which needed a key entry to mean anything — and a
 * mark that cannot be read without a key is a mark that is not read. The
 * replacement borrows the grammar the family surfaces already use to tell a
 * parent something is wrong with an enrollment (`PaymentProblemBadge`): a
 * `destructive`-coloured `AlertTriangle`, non-interactive, `role="img"` with the
 * explanation in its `aria-label` and `title`. A triangle is read as "problem"
 * by anyone who has used a computer; a dot is read as a dot.
 *
 * **Only the frame is left behind.** That badge is a solid `destructive` disc
 * straddling a card's top-right corner (`BADGE_FRAME`, 28px, half hanging off
 * the edge, with a background-coloured ring cutting it out). A chip in these
 * rows is about 22px tall and sits in a wrapping row of twenty, so a disc on its
 * corner would overlap its neighbours and outweigh the name beside it. The icon
 * and the colour — the two halves that carry the meaning — come across intact
 * at the chip's own scale; the disc was always geometry for a card.
 *
 * The `title` sits on a wrapping span rather than on the icon: an SVG ignores a
 * `title` *attribute* (it wants a `<title>` child), so putting it on the element
 * would have produced a tooltip that silently never appeared.
 */
function AttentionMark() {
  const t = useTranslations("admin.dashboard.schedule");
  const label = t("needsAttention");

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex shrink-0"
    >
      <AlertTriangle className="h-3.5 w-3.5 text-destructive" aria-hidden />
    </span>
  );
}

function byStartTimeThenName(a: ScheduleChip, b: ScheduleChip): number {
  if (a.startTime !== b.startTime) return a.startTime < b.startTime ? -1 : 1;
  return a.productName.localeCompare(b.productName);
}
