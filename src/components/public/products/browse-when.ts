import type { ProductScheduleSummary } from "@/lib/products/format-product-schedule";
import { dateTimeInstant } from "@/lib/schedule-occurrence";
import type { ProductBrowseRow } from "@/types";
import {
  EMPTY_FILTERS,
  filterProducts,
  type BrowseFilters,
} from "./filter-products";

// The browse surfaces order and group products by when they run, because a
// name does not tell products apart: the same club runs in several languages,
// for several ages, on several days. Read in order of time, the repeats are
// different times to choose between rather than the same thing listed again.
//
// Everything here is pure. The time maths is not: what runs on which weekday
// at what clock face in the viewer's zone is the shared schedule formatter's
// answer (`format-product-schedule.ts`), handed in as its summary, so this
// module only compares and groups what that formatter already derived.

type WhenSubject = Pick<
  ProductBrowseRow,
  "product_type" | "start_date" | "end_date" | "timezone" | "schedule_slots"
>;

const MINUTES_PER_DAY = 24 * 60;

function clockMinutes(clock: string): number {
  const [hours, minutes] = clock.split(":").map(Number);
  return hours * 60 + minutes;
}

/**
 * Where in the week a weekly club first meets: minutes since Monday 00:00 in
 * the viewer's zone, read off the schedule summary's viewer-space groups. Null
 * for a club with no time yet, which every ordering puts last.
 */
export function weeklyWhenKey(schedule: ProductScheduleSummary): number | null {
  if (schedule.kind !== "recurring") return null;
  let earliest: number | null = null;
  for (const group of schedule.groups) {
    for (const weekday of group.weekdays) {
      const key = weekday * MINUTES_PER_DAY + clockMinutes(group.startTime);
      if (earliest === null || key < earliest) earliest = key;
    }
  }
  return earliest;
}

/**
 * When a camp or an event starts, as a number to sort by. Every product has a
 * start date (the column is NOT NULL), so every camp and event has a key.
 *
 * A camp sorts by its first date, a bare calendar date read at UTC midnight
 * like every other zoneless date. An event with a time sorts by the instant it
 * starts, resolved through the same helper the schedule formatter uses; one
 * without a time sorts by its date.
 */
export function datedWhenKey(product: WhenSubject): number {
  if (product.product_type === "event" && product.schedule_slots.length > 0) {
    const slot = product.schedule_slots[0];
    return dateTimeInstant(product.start_date, slot.start_time, product.timezone).getTime();
  }
  return Date.parse(`${product.start_date}T00:00:00Z`);
}

/**
 * The items in order of their key, ascending, with every keyless item after
 * them. Stable: items sharing a key, and the keyless ones, keep the order they
 * arrived in.
 */
export function orderByWhen<T>(
  items: readonly T[],
  keyOf: (item: T) => number | null,
): T[] {
  return items
    .map((item, index) => ({ item, index, key: keyOf(item) }))
    .sort((a, b) => {
      if (a.key === null || b.key === null) {
        if (a.key === b.key) return a.index - b.index;
        return a.key === null ? 1 : -1;
      }
      return a.key - b.key || a.index - b.index;
    })
    .map(({ item }) => item);
}

/** One weekly meeting of a club, under the day it falls on. */
export interface ByDayEntry<T> {
  item: T;
  /** "HH:MM" in the viewer's zone, as the summary states it. */
  startTime: string;
  endTime: string;
}

export interface ByDayGroup<T> {
  /** 0=Mon..6=Sun, in the viewer's zone. */
  weekday: number;
  entries: ByDayEntry<T>[];
}

/**
 * Weekly clubs under the days they meet, Monday first, each day in order of
 * start time.
 *
 * A club meeting on two days appears under each of them, because a parent
 * reading Wednesday needs to see it there. The days are the viewer's, so a
 * Helsinki Monday evening read from Tokyo sits under Tuesday. A club with no
 * time yet has no day to sit under and comes back in `unscheduled`, in the
 * order it arrived.
 */
export function groupByDay<T>(
  items: readonly T[],
  scheduleOf: (item: T) => ProductScheduleSummary,
): { days: ByDayGroup<T>[]; unscheduled: T[] } {
  const byWeekday = new Map<number, ByDayEntry<T>[]>();
  const unscheduled: T[] = [];
  for (const item of items) {
    const schedule = scheduleOf(item);
    if (schedule.kind !== "recurring") {
      unscheduled.push(item);
      continue;
    }
    for (const group of schedule.groups) {
      for (const weekday of group.weekdays) {
        const entries = byWeekday.get(weekday) ?? [];
        entries.push({ item, startTime: group.startTime, endTime: group.endTime });
        byWeekday.set(weekday, entries);
      }
    }
  }
  const days = [...byWeekday.entries()]
    .sort(([a], [b]) => a - b)
    .map(([weekday, entries]) => ({
      weekday,
      // `sort` is stable, so clubs starting together keep their arrival order.
      entries: entries.sort(
        (a, b) =>
          clockMinutes(a.startTime) - clockMinutes(b.startTime) ||
          clockMinutes(a.endTime) - clockMinutes(b.endTime),
      ),
    }));
  return { days, unscheduled };
}

/** A filter the close matches may drop, in the order they try dropping them. */
export type RelaxableFilter = keyof BrowseFilters;

/**
 * The order filters are dropped in when looking for something close: the
 * ones a family can most easily bend first (a day, the format), the ones they
 * cannot last (the language a child speaks, the child's age).
 */
const RELAX_ORDER: readonly RelaxableFilter[] = [
  "days",
  "format",
  "price",
  "tags",
  "audiences",
  "topics",
  "languages",
  "age",
];

function isLit(filters: BrowseFilters, key: RelaxableFilter): boolean {
  const value = filters[key];
  return Array.isArray(value) ? value.length > 0 : value !== null;
}

export interface CloseMatch {
  /** The one filter dropped to find these. */
  without: RelaxableFilter;
  products: ProductBrowseRow[];
}

/**
 * Products that match every lit filter but one, for an empty grid.
 *
 * Only where two or more filters are lit: with one lit, "all but one" is the
 * whole catalogue, which is not close to anything. Each product is offered
 * once, under the first filter whose dropping finds it, and the products keep
 * the order they were handed in, so a caller passing them in order of time
 * gets the soonest of them.
 */
export function closeMatches(
  products: readonly ProductBrowseRow[],
  filters: BrowseFilters,
  { perFilter = 2, maxGroups = 2 }: { perFilter?: number; maxGroups?: number } = {},
): CloseMatch[] {
  const lit = RELAX_ORDER.filter((key) => isLit(filters, key));
  if (lit.length < 2) return [];
  const shown = new Set<string>();
  const matches: CloseMatch[] = [];
  for (const key of lit) {
    if (matches.length >= maxGroups) break;
    const relaxed: BrowseFilters = { ...filters, [key]: EMPTY_FILTERS[key] };
    const found = filterProducts(products, relaxed)
      .filter((product) => !shown.has(product.id))
      .slice(0, perFilter);
    if (found.length === 0) continue;
    for (const product of found) shown.add(product.id);
    matches.push({ without: key, products: found });
  }
  return matches;
}
