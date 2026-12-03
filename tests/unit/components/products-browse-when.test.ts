import { describe, expect, it } from "vitest";
import {
  closeMatches,
  datedWhenKey,
  groupByDay,
  orderByWhen,
  weeklyWhenKey,
} from "@/components/public/products/browse-when";
import { EMPTY_FILTERS } from "@/components/public/products/filter-products";
import { formatProductSchedule } from "@/lib/products/format-product-schedule";
import type { ProductBrowseRow } from "@/types";
import { browseRow } from "../../mocks/product-browse-row";

/**
 * **The browse lists are in order of when, and By day groups by the viewer's
 * week.** Product names repeat, so the order is what tells the repeats apart;
 * these pin that the order and the grouping follow the viewer-space schedule
 * the cards print, not the product's own zone.
 */

const NOW = new Date("2026-12-03T10:00:00Z"); // a Thursday

function club(id: string, slots: { weekday: number; start: string; minutes?: number }[]) {
  return browseRow(id, {
    schedule_slots: slots.map(({ weekday, start, minutes = 90 }) => ({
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

  it("puts a club with no time yet last, keeping arrival order", () => {
    const clubs = [
      club("tbd-a", []),
      club("fri", [{ weekday: 4, start: "15:00" }]),
      club("tbd-b", []),
      club("mon", [{ weekday: 0, start: "15:00" }]),
    ];
    const ordered = orderByWhen(clubs, (p) => weeklyWhenKey(helsinki(p)));
    expect(ids(ordered)).toEqual(["mon", "fri", "tbd-a", "tbd-b"]);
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

describe("By day", () => {
  it("lists a club under each day it meets, each day in order of start", () => {
    const clubs = [
      club("late-mon", [{ weekday: 0, start: "19:00" }]),
      club("mon-and-wed", [
        { weekday: 0, start: "16:00" },
        { weekday: 2, start: "16:00" },
      ]),
      club("tbd", []),
    ];
    const { days, unscheduled } = groupByDay(clubs, scheduleIn("Europe/Helsinki"));
    expect(
      days.map((day) => ({
        weekday: day.weekday,
        entries: day.entries.map((entry) => `${entry.item.id}@${entry.startTime}`),
      })),
    ).toEqual([
      { weekday: 0, entries: ["mon-and-wed@16:00", "late-mon@19:00"] },
      { weekday: 2, entries: ["mon-and-wed@16:00"] },
    ]);
    expect(ids(unscheduled)).toEqual(["tbd"]);
  });

  it("groups under the viewer's weekday", () => {
    const clubs = [club("hel-sun-2330", [{ weekday: 6, start: "23:30" }])];
    const { days } = groupByDay(clubs, scheduleIn("Asia/Tokyo"));
    expect(days.map((day) => day.weekday)).toEqual([0]);
    expect(days[0].entries[0].startTime).toBe("06:30");
  });
});

describe("closeMatches", () => {
  const products = [
    browseRow("en-7", { spoken_language_code: "en", min_age: 7, max_age: 9 }),
    browseRow("fi-10", { spoken_language_code: "fi", min_age: 10, max_age: 12 }),
    browseRow("fr-10", { spoken_language_code: "fr", min_age: 10, max_age: 12 }),
  ];

  it("offers nothing with only one filter lit", () => {
    expect(closeMatches(products, { ...EMPTY_FILTERS, languages: ["sv"] })).toEqual([]);
  });

  it("drops one filter at a time, the language before the age", () => {
    const matches = closeMatches(products, {
      ...EMPTY_FILTERS,
      languages: ["en"],
      age: { min: 10, max: 12 },
    });
    expect(matches.map((m) => ({ without: m.without, ids: ids(m.products) }))).toEqual([
      { without: "languages", ids: ["fi-10", "fr-10"] },
      { without: "age", ids: ["en-7"] },
    ]);
  });

  it("offers a product found by two relaxations only under the first", () => {
    // Only a product matching every filter is found whichever one is dropped:
    // "fi-10" is Finnish and 10–12, so dropping the language finds it and so
    // does dropping the age. It is listed under the language, tried first.
    const matches = closeMatches(
      [
        browseRow("fi-10", { spoken_language_code: "fi", min_age: 10, max_age: 12 }),
        browseRow("en-10", { spoken_language_code: "en", min_age: 10, max_age: 12 }),
        browseRow("fi-7", { spoken_language_code: "fi", min_age: 7, max_age: 9 }),
      ],
      { ...EMPTY_FILTERS, languages: ["fi"], age: { min: 10, max: 12 } },
    );
    expect(matches.map((m) => ({ without: m.without, ids: ids(m.products) }))).toEqual([
      { without: "languages", ids: ["fi-10", "en-10"] },
      { without: "age", ids: ["fi-7"] },
    ]);
  });

  it("caps each group at perFilter, keeping the first ones handed in", () => {
    // Dropping the language finds both 10–12 products; only the first is kept.
    const matches = closeMatches(
      products,
      { ...EMPTY_FILTERS, languages: ["en"], age: { min: 10, max: 12 } },
      { perFilter: 1 },
    );
    expect(matches.map((m) => ({ without: m.without, ids: ids(m.products) }))).toEqual([
      { without: "languages", ids: ["fi-10"] },
      { without: "age", ids: ["en-7"] },
    ]);
  });
});
