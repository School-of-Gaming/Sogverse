import { describe, expect, it } from "vitest";
import {
  datedWhenKey,
  orderByWhen,
  weeklyWhenKey,
} from "@/components/public/products/browse-when";
import {
  formatProductSchedule,
  mapScheduleSlots,
  type ScheduleSlots,
} from "@/lib/products/format-product-schedule";
import type { ProductBrowseRow } from "@/types";
import { browseRow } from "../../mocks/product-browse-row";

/**
 * **The browse lists are in order of when.** Product names repeat, so the
 * order is what tells the repeats apart; these pin that the order follows the
 * viewer-space schedule the cards print, not the product's own zone.
 */

const NOW = new Date("2026-12-03T10:00:00Z"); // a Thursday

type SlotSpec = { weekday: number; start: string; minutes?: number };

function club(id: string, slots: ScheduleSlots<SlotSpec>) {
  return browseRow(id, {
    schedule_slots: mapScheduleSlots(slots, ({ weekday, start, minutes = 90 }) => ({
      weekday,
      start_time: `${start}:00`,
      duration_minutes: minutes,
    })),
  });
}

function scheduleIn(timeZone: string) {
  return (product: ProductBrowseRow) =>
    formatProductSchedule({ product, locale: "en", timeZone, now: NOW });
}

const ids = (products: readonly ProductBrowseRow[]) => products.map((p) => p.id);

describe("weekly clubs in order of when", () => {
  const helsinki = scheduleIn("Europe/Helsinki");

  it("orders by weekday, then start time, Monday first", () => {
    const clubs = [
      club("thu-18", [{ weekday: 3, start: "18:00" }]),
      club("mon-19", [{ weekday: 0, start: "19:30" }]),
      club("sun-12", [{ weekday: 6, start: "12:00" }]),
      club("mon-18", [{ weekday: 0, start: "18:00" }]),
    ];
    const ordered = orderByWhen(clubs, (p) => weeklyWhenKey(helsinki(p)));
    expect(ids(ordered)).toEqual(["mon-18", "mon-19", "thu-18", "sun-12"]);
  });

  it("places a club by its earliest meeting in the week", () => {
    const clubs = [
      club("tue", [{ weekday: 1, start: "17:00" }]),
      club("wed-and-mon", [
        { weekday: 2, start: "16:00" },
        { weekday: 0, start: "20:00" },
      ]),
    ];
    const ordered = orderByWhen(clubs, (p) => weeklyWhenKey(helsinki(p)));
    expect(ids(ordered)).toEqual(["wed-and-mon", "tue"]);
  });

  it("orders in the viewer's week, not the product's", () => {
    // Helsinki Sunday 23:30 is Monday 06:30 in Tokyo, earlier in a Tokyo
    // viewer's week than Helsinki Monday 18:00 (Tuesday 01:00 there).
    const clubs = [
      club("hel-mon-18", [{ weekday: 0, start: "18:00" }]),
      club("hel-sun-2330", [{ weekday: 6, start: "23:30" }]),
    ];
    const tokyo = scheduleIn("Asia/Tokyo");
    expect(ids(orderByWhen(clubs, (p) => weeklyWhenKey(helsinki(p))))).toEqual([
      "hel-mon-18",
      "hel-sun-2330",
    ]);
    expect(ids(orderByWhen(clubs, (p) => weeklyWhenKey(tokyo(p))))).toEqual([
      "hel-sun-2330",
      "hel-mon-18",
    ]);
  });
});

describe("camps and events, soonest first", () => {
  it("orders camps by their first date", () => {
    const camps = [
      browseRow("jan", { product_type: "camp", start_date: "2027-01-02", end_date: "2027-01-04" }),
      browseRow("dec", { product_type: "camp", start_date: "2026-12-27", end_date: "2026-12-30" }),
    ];
    expect(ids(orderByWhen(camps, datedWhenKey))).toEqual(["dec", "jan"]);
  });

  it("orders events on one day by the instant they start", () => {
    const event = (id: string, start: string, timezone = "Europe/Helsinki") =>
      browseRow(id, {
        product_type: "event",
        start_date: "2026-12-05",
        end_date: "2026-12-05",
        timezone,
        schedule_slots: [{ weekday: 5, start_time: `${start}:00`, duration_minutes: 60 }],
      });
    // 12:00 in London is 14:00 in Helsinki, so it follows a Helsinki 13:00.
    const events = [event("london-12", "12:00", "Europe/London"), event("helsinki-13", "13:00")];
    expect(ids(orderByWhen(events, datedWhenKey))).toEqual(["helsinki-13", "london-12"]);
  });
});
