import {
  dateTimeInstant,
  nextOccurrenceInstant,
  viewerWeekdayIndex,
} from "@/lib/schedule-occurrence";
import { formatDate, formatDateOnly } from "@/lib/date-format";
import { formattingLocale } from "@/lib/constants/locales";
import type { ProductBrowseRow } from "@/types";

// Schedule formatting for the browse + purchased cards and the detail page's
// "When & where" row.
//
// Per CLAUDE.md "Date & Time Formatting", any value that carries a time of day
// renders in the VIEWER's timezone. Slots are stored as Postgres TIME wall-clock
// in the product's source zone (`product.timezone`, redesign §4.3); we convert
// each to an absolute instant (`@/lib/schedule-occurrence`) and re-derive the
// weekday + clock face in the viewer's zone. A pure calendar date with no time
// (a camp's start/end RANGE) stays UTC-pinned via `formatDateOnly` — converting
// a zoneless date is meaningless. So: schedule TIMES convert (weekday/date may
// shift, e.g. Helsinki Mon 23:30 → Tokyo Tue 06:30); the camp date range does
// not.
//
// Output carries `tzAbbrev` (viewer-local abbrev) + `tzAdjusted` (viewer zone
// differs from source) as structured data — the React consumer composes the
// localised "your time" note, since this module is pure and can't translate.

export type ProductScheduleSummary =
  | {
      kind: "recurring"; // consumer_club / municipality_club
      tzAbbrev: string;
      tzAdjusted: boolean;
      groups: ScheduleTimeGroups;
    }
  | {
      kind: "ranged"; // camp
      tzAbbrev: string;
      tzAdjusted: boolean;
      startDate: string; // UTC-pinned date-only — does NOT shift with viewer
      endDate: string; // UTC-pinned date-only — does NOT shift with viewer
      groups: ScheduleTimeGroups;
    }
  | {
      kind: "single"; // event
      tzAbbrev: string;
      tzAdjusted: boolean;
      date: string; // viewer-local (may shift across the day boundary)
      weekday: string; // viewer-local long weekday of `date`
      time: { start: string; end: string };
    };

/** A schedule's time groups: never empty, since they are grouped from a product's slots. */
export type ScheduleTimeGroups = readonly [ScheduleTimeGroup, ...ScheduleTimeGroup[]];

export interface ScheduleTimeGroup {
  /** Viewer-zone weekdays (0=Mon..6=Sun) sharing this start/end. Sorted ascending. */
  weekdays: number[];
  /**
   * Localised weekday label. Long form ("Monday") when the group has a single
   * weekday, short form ("Mon, Wed") when it has multiple.
   */
  weekdaysLabel: string;
  /** "HH:MM" in the VIEWER's zone. */
  startTime: string;
  /** start + duration_minutes, "HH:MM" in the VIEWER's zone (computed on the instant). */
  endTime: string;
}

/**
 * The structural subset of a product row this formatter reads.
 *
 * Spelled out rather than `Pick`ed off the browse row, because the callers are
 * not one query's shape: every family surface passes a browse or detail
 * row, and the signup confirmation's mail passes a read that selects these five
 * things and nothing else. One rule, whichever query fetched it.
 */
export interface ProductScheduleSubject {
  product_type: ProductBrowseRow["product_type"];
  start_date: string;
  /** Null only on a consumer club: the schema requires it of every other type. */
  end_date: string | null;
  timezone: string;
  schedule_slots: ScheduleSlots<{
    weekday: number;
    start_time: string;
    duration_minutes: number;
  }>;
}

/**
 * A saved product's schedule slots: never empty, because the database refuses
 * to commit a product without one. A form for a product not yet saved holds a
 * plain array, which may be empty; this type is for what was read back.
 */
export type ScheduleSlots<Slot> = readonly [Slot, ...Slot[]];

/**
 * What an empty slot list read back from a saved product is refused with — by
 * `requireScheduleSlots` below, and by a contract handing it to zod's
 * `.nonempty()`, which is the same check made where a read is parsed.
 */
export const SAVED_PRODUCT_SLOTS = { message: "A saved product has no schedule slots" };

/**
 * The read boundary's check that a saved product's slot rows are the non-empty
 * list the database guarantees. Called where a product read shapes its row,
 * never where a schedule renders: the generated types type an embedded list
 * as possibly empty, which is looser than the truth.
 */
export function requireScheduleSlots<Slot>(slots: readonly Slot[]): ScheduleSlots<Slot> {
  if (!isNonEmpty(slots)) throw new Error(SAVED_PRODUCT_SLOTS.message);
  return slots;
}

function isNonEmpty<T>(list: readonly T[]): list is readonly [T, ...T[]] {
  return list.length > 0;
}

/** `map` over a slot list that keeps it typed non-empty, which `Array.map` does not. */
export function mapScheduleSlots<Slot, Out>(
  slots: ScheduleSlots<Slot>,
  toOut: (slot: Slot) => Out,
): ScheduleSlots<Out> {
  const [first, ...rest] = slots;
  return [toOut(first), ...rest.map(toOut)];
}

/** A product row read back from the database, its slot list typed non-empty. */
export type WithScheduleSlots<Row extends { schedule_slots: readonly unknown[] }> = Omit<
  Row,
  "schedule_slots"
> & { schedule_slots: ScheduleSlots<Row["schedule_slots"][number]> };

/** `requireScheduleSlots` over a whole row, for a read that returns rows. */
export function withScheduleSlots<Row extends { schedule_slots: readonly unknown[] }>(
  row: Row,
): WithScheduleSlots<Row> {
  return { ...row, schedule_slots: requireScheduleSlots(row.schedule_slots) };
}

export interface FormatScheduleArgs {
  product: ProductScheduleSubject;
  locale: string;
  /** Viewer's IANA zone — from `useTimezone()` (client) / `getServerTimezone()` (server). */
  timeZone: string;
  /** Stable "now" (from `useNow()`) anchoring recurring next-occurrence conversion. */
  now: Date;
}

// Schema labels Monday as 0 (redesign §5.1: "0=Mon..6=Sun"). Seed a known
// Monday so adding `weekday` walks forward through the week, then ask Intl to
// render the day name in the user's locale.
const WEEKDAY_SEED = new Date(Date.UTC(2024, 0, 1)); // a Monday

export function formatWeekday(
  weekday: number,
  locale: string,
  form: "long" | "short" = "long",
): string {
  const d = new Date(WEEKDAY_SEED);
  d.setUTCDate(WEEKDAY_SEED.getUTCDate() + weekday);
  return new Intl.DateTimeFormat(formattingLocale(locale), { weekday: form }).format(
    d,
  );
}

/**
 * The 24-hour `HH:MM` clock face of an instant as it falls in `timeZone`, as
 * the schedule lines print it. en-GB with hourCycle h23 gives a stable 00–23
 * `HH:MM` whatever the UI locale. Exported for a sentence that states one
 * session's time beside those lines and has to print the same clock face, so
 * one document never states two clock styles.
 *
 * That string is both the key slots are grouped and sorted by and the text the
 * schedule shows. It is fixed rather than the reader's because every formatting
 * locale sets a 24-hour clock today; the day a 12-hour locale (such as `en-us`)
 * is added, the key and the display split, and the display renders through
 * `formattingLocale()`.
 */
export function clockFace(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const hh = parts.find((p) => p.type === "hour")?.value ?? "00";
  const mm = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hh}:${mm}`;
}

/**
 * The zone's short name at that instant, as the schedule lines append it — or
 * the IANA identifier where `Intl` names none. Exported for a sentence that
 * states one session's time beside those lines and has to name its zone the
 * same way.
 */
export function zoneAbbrev(instant: Date, locale: string, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat(formattingLocale(locale), {
      timeZone,
      timeZoneName: "short",
    }).formatToParts(instant);
    return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

interface SlotInstant {
  instant: Date;
  durationMinutes: number;
}

// Group converted slots in VIEWER space. Two source slots that share a Helsinki
// time can land on different viewer weekdays/times (so they split), or two that
// differ at source can coincide for the viewer (so they collapse) — grouping
// after conversion handles both. The end time is computed by adding the
// duration to the INSTANT and re-formatting in the viewer zone; never string-add
// the viewer-local start, or a DST transition inside the session corrupts it.
function buildViewerGroups(
  entries: ScheduleSlots<SlotInstant>,
  locale: string,
  timeZone: string,
): { groups: ScheduleTimeGroups; sample: Date } {
  const faces = mapScheduleSlots(entries, ({ instant, durationMinutes }) => ({
    start: clockFace(instant, timeZone),
    end: clockFace(new Date(instant.getTime() + durationMinutes * 60_000), timeZone),
    weekday: viewerWeekdayIndex(instant, timeZone),
  }));
  type Bucket = { weekdays: Set<number>; start: string; end: string };
  const bucketOf = (face: (typeof faces)[number]): Bucket => ({
    weekdays: new Set([face.weekday]),
    start: face.start,
    end: face.end,
  });
  const [first, ...rest] = faces;
  const buckets: [Bucket, ...Bucket[]] = [bucketOf(first)];
  for (const face of rest) {
    const bucket = buckets.find((b) => b.start === face.start && b.end === face.end);
    if (bucket) bucket.weekdays.add(face.weekday);
    else buckets.push(bucketOf(face));
  }
  buckets.sort((a, b) => Math.min(...a.weekdays) - Math.min(...b.weekdays));

  const groups = mapScheduleSlots(buckets, ({ weekdays, start, end }) => {
    const sorted = [...weekdays].sort((a, b) => a - b);
    const form: "long" | "short" = sorted.length === 1 ? "long" : "short";
    return {
      weekdays: sorted,
      weekdaysLabel: sorted.map((w) => formatWeekday(w, locale, form)).join(", "),
      startTime: start,
      endTime: end,
    };
  });
  return { groups, sample: entries[0].instant };
}

// First calendar date on/after `startDate` whose weekday is `weekday` (0=Mon..
// 6=Sun). Anchors a camp slot's conversion to a concrete in-range date so the
// offset (DST) matches the actual camp, not "next occurrence from now".
function firstDateForWeekday(startDate: string, weekday: number): string {
  const d = new Date(`${startDate}T12:00:00Z`);
  const iso = d.getUTCDay(); // 0=Sun..6=Sat
  const cur = iso === 0 ? 6 : iso - 1; // → 0=Mon..6=Sun
  const daysAhead = (weekday - cur + 7) % 7;
  const target = new Date(d.getTime() + daysAhead * 86_400_000);
  const y = target.getUTCFullYear();
  const m = String(target.getUTCMonth() + 1).padStart(2, "0");
  const day = String(target.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * What separates the parts of one schedule line — the days from the time they
 * run at.
 *
 * A named constant because it is not only decoration: a renderer at rail width
 * splits a line back apart on it to keep a clock face from wrapping across two
 * lines, and a separator agreed on by coincidence between a formatter and a
 * renderer is one edit away from silently disagreeing.
 */
export const SCHEDULE_PART_SEPARATOR = " · ";

// Joins per-time-group entries onto one line ("Mon, Wed · 16:00–17:30,
// Fri · 18:00–19:30"). Shared by every card that renders a single-line summary.
export function joinScheduleGroups(
  groups: readonly ScheduleTimeGroup[],
): string {
  return groups
    .map((g) => `${g.weekdaysLabel}${SCHEDULE_PART_SEPARATOR}${g.startTime}–${g.endTime}`)
    .join(", ");
}

/**
 * When the rendered zone is named beside the times.
 *
 * `whenAdjusted` is the page's answer and the default: a reader looking at
 * times already in their own zone does not need to be told which zone that is,
 * and the abbrev only earns its space when the times have been moved into a
 * zone other than the product's.
 *
 * `always` is the **mail's**, and the difference is not a preference. A page
 * renders in the viewer's zone, which it knows; a mail has no viewer zone —
 * parents store none — so it renders in the *product's* own and the reader has
 * no way to tell which that is. There the abbrev is the whole statement, and
 * omitting it because "the zones match" would be answering a question the
 * reader cannot see the answer to.
 */
export type ScheduleZoneNaming = "always" | "whenAdjusted";

// The tz abbrev to append, or "" where the zone goes unnamed. The abbrev is
// for the zone the times were rendered in — the viewer's on a page, the
// product's own in a mail, since that is the zone the caller passed — and it is
// already locale-formatted by Intl, so no translation is needed: we show the
// bare short zone, e.g. "(GMT+9)". Only time-bearing lines get it (the camp
// date RANGE is UTC-pinned and unadjusted, so it never does).
function tzAbbrevFor(
  schedule: ProductScheduleSummary,
  nameZone: ScheduleZoneNaming,
): string {
  return nameZone === "always" || schedule.tzAdjusted ? schedule.tzAbbrev : "";
}

/**
 * The zone a page names beside a schedule's times, or "" where it names none:
 * the page's terms (`whenAdjusted`), for a surface that composes its own line
 * from the summary's groups rather than taking one of the lines below, and has
 * to name the zone exactly as they do.
 */
export function pageZoneAbbrev(schedule: ProductScheduleSummary): string {
  return tzAbbrevFor(schedule, "whenAdjusted");
}

export function withTz(line: string, abbrev: string): string {
  return abbrev ? `${line} (${abbrev})` : line;
}

// 1-2 schedule lines for a card. The viewer-tz abbrev is appended to the line
// that carries TIMES (not the camp date range).
export function scheduleCardLines(schedule: ProductScheduleSummary): string[] {
  const abbrev = tzAbbrevFor(schedule, "whenAdjusted");
  switch (schedule.kind) {
    case "recurring":
      return [withTz(joinScheduleGroups(schedule.groups), abbrev)];
    case "ranged": {
      const dateLine = `${schedule.startDate} – ${schedule.endDate}`;
      // Always name the weekdays a camp runs. The date range alone never tells a
      // parent *which* days within it have sessions — a single daily time slot
      // could mean every day, or just Mon/Wed/Fri — so the weekday list isn't
      // redundant the way it would be for a true every-day camp.
      return [dateLine, withTz(joinScheduleGroups(schedule.groups), abbrev)];
    }
    case "single":
      return [singleLine(schedule, abbrev)];
  }
}

function singleLine(
  schedule: Extract<ProductScheduleSummary, { kind: "single" }>,
  abbrev: string,
): string {
  return withTz(
    `${schedule.date}${SCHEDULE_PART_SEPARATOR}${schedule.time.start}–${schedule.time.end}`,
    abbrev,
  );
}

// Multi-line schedule for detail surfaces — the parent/gedu "When & where"
// card, the admin product details page, the confirmation page's summary card
// and the signup mail. Breaks each time-group onto its own line; the rendered
// zone's abbrev decorates the first time-bearing line, on the terms `nameZone`
// states.
export function renderScheduleLinesForDetail(
  schedule: ProductScheduleSummary,
  nameZone: ScheduleZoneNaming = "whenAdjusted",
): string[] {
  const abbrev = tzAbbrevFor(schedule, nameZone);
  switch (schedule.kind) {
    case "recurring":
      return schedule.groups.map((g, idx) => {
        const line = `${g.weekdaysLabel}${SCHEDULE_PART_SEPARATOR}${g.startTime}–${g.endTime}`;
        return idx === 0 ? withTz(line, abbrev) : line;
      });
    case "ranged": {
      const dateLine = `${schedule.startDate} – ${schedule.endDate}`;
      const groupLines = schedule.groups.map((g, idx) =>
        withTz(`${g.weekdaysLabel}${SCHEDULE_PART_SEPARATOR}${g.startTime}–${g.endTime}`, idx === 0 ? abbrev : ""),
      );
      return [dateLine, ...groupLines];
    }
    case "single":
      return [singleLine(schedule, abbrev)];
  }
}

export function formatProductSchedule({
  product,
  locale,
  timeZone,
  now,
}: FormatScheduleArgs): ProductScheduleSummary {
  const slots = product.schedule_slots;
  const sourceTz = product.timezone;
  const tzAdjusted = timeZone !== sourceTz;

  switch (product.product_type) {
    case "consumer_club":
    case "municipality_club":
    case "trial": {
      // Recurring: anchor each slot to its next occurrence from `now` (no
      // concrete date exists for an open-ended weekly schedule).
      const entries = mapScheduleSlots(slots, (s) => ({
        instant: nextOccurrenceInstant(s.weekday, s.start_time, sourceTz, now),
        durationMinutes: s.duration_minutes,
      }));
      const { groups, sample } = buildViewerGroups(entries, locale, timeZone);
      return {
        kind: "recurring",
        tzAbbrev: zoneAbbrev(sample, locale, timeZone),
        tzAdjusted,
        groups,
      };
    }
    case "camp": {
      // The column is nullable for consumer clubs alone; the schema requires
      // it of a camp, so a null here is a broken invariant.
      if (product.end_date === null) throw new Error("A camp has no end_date");
      // Camp: anchor each slot to its first in-range date so the offset (DST)
      // matches the actual camp, not "now". The date RANGE stays UTC-pinned.
      const start = product.start_date;
      const entries = mapScheduleSlots(slots, (s) => ({
        instant: dateTimeInstant(
          firstDateForWeekday(start, s.weekday),
          s.start_time,
          sourceTz,
        ),
        durationMinutes: s.duration_minutes,
      }));
      const { groups, sample } = buildViewerGroups(entries, locale, timeZone);
      return {
        kind: "ranged",
        tzAbbrev: zoneAbbrev(sample, locale, timeZone),
        tzAdjusted,
        startDate: formatDateOnly(start, locale),
        endDate: formatDateOnly(product.end_date, locale),
        groups,
      };
    }
    case "event": {
      // The event's date and its slot's time make an instant → render date/
      // weekday/time in viewer zone; the displayed date may shift across the
      // boundary.
      const slot = slots[0];
      const instant = dateTimeInstant(product.start_date, slot.start_time, sourceTz);
      return formatSingleSession({
        startsAt: instant,
        endsAt: new Date(instant.getTime() + slot.duration_minutes * 60_000),
        sourceTimeZone: sourceTz,
        locale,
        timeZone,
      });
    }
  }
}

/**
 * One session by its own instants, as the event's schedule states its one
 * date — the same summary, so `scheduleCardLines` prints it as the same line.
 * For a seat booked for one date, whose session is the plan's row for that
 * date: its card names the session it holds, not the product's cadence.
 */
export function formatSingleSession({
  startsAt,
  endsAt,
  sourceTimeZone,
  locale,
  timeZone,
}: {
  startsAt: Date;
  endsAt: Date;
  /** The zone the product was authored in, to say whether the times moved. */
  sourceTimeZone: string;
  locale: string;
  /** Viewer's IANA zone — the date and the clock faces are stated in it. */
  timeZone: string;
}): Extract<ProductScheduleSummary, { kind: "single" }> {
  return {
    kind: "single",
    tzAbbrev: zoneAbbrev(startsAt, locale, timeZone),
    tzAdjusted: timeZone !== sourceTimeZone,
    date: formatDate(startsAt, locale, { dateStyle: "medium", timeZone }),
    weekday: formatDate(startsAt, locale, { weekday: "long", timeZone }),
    time: { start: clockFace(startsAt, timeZone), end: clockFace(endsAt, timeZone) },
  };
}
