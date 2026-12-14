import type { ProductScheduleSummary } from "@/lib/products/format-product-schedule";
import { dateTimeInstant } from "@/lib/schedule-occurrence";
import type { ProductBrowseRow } from "@/types";

// The browse surfaces order and group products by when they run, because a
// name does not tell products apart: the same club runs in several languages,
// for several ages, on several days. Read in order of time, the repeats are
// different times to choose between rather than the same thing listed again.
//
// Everything here is pure. The time maths is not: what runs on which weekday
// at what clock face in the viewer's zone is the shared schedule formatter's
// answer (`format-product-schedule.ts`), handed in as its summary, so this
// module only compares what that formatter already derived.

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
