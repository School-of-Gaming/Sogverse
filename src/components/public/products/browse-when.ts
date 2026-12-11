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
 * The summary's weekly times. Only a club's or a trial's schedule is weekly, so
 * a camp's or an event's reaching here is a caller handing over the wrong
 * section.
 */
function weeklyGroups(schedule: ProductScheduleSummary) {
  if (schedule.kind !== "recurring") {
    throw new Error(`Only a club or a trial meets weekly, not a ${schedule.kind} schedule`);
  }
  return schedule.groups;
}

/**
 * Where in the week a weekly club or trial first meets: minutes since Monday 00:00 in
 * the viewer's zone, read off the schedule summary's viewer-space groups.
 */
export function weeklyWhenKey(schedule: ProductScheduleSummary): number {
  let earliest = Infinity;
  for (const group of weeklyGroups(schedule)) {
    for (const weekday of group.weekdays) {
      earliest = Math.min(earliest, weekday * MINUTES_PER_DAY + clockMinutes(group.startTime));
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
 * The items in order of their key, ascending. Stable: items sharing a key keep
 * the order they arrived in.
 */
export function orderByWhen<T>(items: readonly T[], keyOf: (item: T) => number): T[] {
  return items
    .map((item) => ({ item, key: keyOf(item) }))
    .sort((a, b) => a.key - b.key)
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
 * Helsinki Monday evening read from Tokyo sits under Tuesday.
 */
export function groupByDay<T>(
  items: readonly T[],
  scheduleOf: (item: T) => ProductScheduleSummary,
): ByDayGroup<T>[] {
  const byWeekday = new Map<number, ByDayEntry<T>[]>();
  for (const item of items) {
    for (const group of weeklyGroups(scheduleOf(item))) {
      for (const weekday of group.weekdays) {
        const entries = byWeekday.get(weekday) ?? [];
        entries.push({ item, startTime: group.startTime, endTime: group.endTime });
        byWeekday.set(weekday, entries);
      }
    }
  }
  return [...byWeekday.entries()]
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
