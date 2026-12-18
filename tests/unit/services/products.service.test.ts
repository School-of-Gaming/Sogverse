import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ProductsService } from "@/services/products/products.service";
import {
  createFetchStubbedClient,
  postgrestError,
  postgrestJson,
  requestedUrl,
  type FetchMock,
} from "../../mocks/postgrest-fetch";

describe("ProductsService.listVisibleByTypes", () => {
  // These tests run the REAL Supabase client over a fake fetch transport (see
  // tests/mocks/postgrest-fetch.ts): the genuine query builder constructs the
  // PostgREST request, the mock answers with canned row JSON, and the client
  // parses it — so the full read path is exercised with no casts.
  let fetchMock: FetchMock;
  let service: ProductsService;

  // Minimal product row carrying only the columns effectiveStatus() reads.
  // (The canned wire JSON doesn't need every ProductBrowseRow column — the
  // runtime filter only ever touches these fields.)
  function row(overrides: {
    id: string;
    end_date: string | null;
    start_date?: string;
    timezone?: string;
    schedule_slots?: { weekday: number; start_time: string }[];
  }) {
    return {
      start_date: "2026-01-01",
      timezone: "Europe/Helsinki",
      schedule_slots: [{ weekday: 3, start_time: "16:00:00" }],
      ...overrides,
    };
  }

  beforeEach(() => {
    // Freeze "now" so end_date comparisons are deterministic. Helsinki is
    // UTC+3 in June, so 09:00Z is the same calendar day (2026-06-04) locally.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-04T09:00:00.000Z"));
    fetchMock = vi.fn<typeof fetch>();
    service = new ProductsService(createFetchStubbedClient(fetchMock));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides running products whose end_date has already passed", async () => {
    const rows = [
      row({ id: "past", start_date: "2026-01-01", end_date: "2026-06-03" }),
      row({ id: "future", start_date: "2026-01-01", end_date: "2026-12-31" }),
      row({ id: "open-ended", start_date: "2026-01-01", end_date: null }),
    ];
    fetchMock.mockResolvedValue(postgrestJson(rows));

    const result = await service.listVisibleByTypes(["consumer_club"]);

    // The real builder issued the browse query with its type + listing filters.
    const url = requestedUrl(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe("/rest/v1/products");
    expect(url.searchParams.get("product_type")).toBe("in.(consumer_club)");
    expect(url.searchParams.get("is_visible")).toBe("eq.true");
    // Soonest first, newest-created first within a day — the order the
    // same-day first-session sort then refines.
    expect(url.searchParams.get("order")).toBe("start_date.asc,created_at.desc");

    expect(result.map((r) => r.id)).toEqual(["future", "open-ended"]);
  });

  it("keeps a product whose end_date is today (ends end-of-day local)", async () => {
    const rows = [
      row({ id: "ends-today", start_date: "2026-01-01", end_date: "2026-06-04" }),
    ];
    fetchMock.mockResolvedValue(postgrestJson(rows));

    const result = await service.listVisibleByTypes(["camp"]);

    expect(result.map((r) => r.id)).toEqual(["ends-today"]);
  });

  it("keeps a product whose start date has not arrived yet", async () => {
    // Only the end date takes a product off the storefront: one that has not
    // begun is exactly what a parent is meant to be able to sign up for.
    const rows = [
      row({ id: "done", start_date: "2026-01-01", end_date: "2026-06-03" }),
      row({
        id: "pending-future",
        start_date: "2026-07-01",
        end_date: "2026-08-01",
      }),
    ];
    fetchMock.mockResolvedValue(postgrestJson(rows));

    const result = await service.listVisibleByTypes(["event"]);

    expect(result.map((r) => r.id)).toEqual(["pending-future"]);
  });

  it("respects the product's own timezone at the day boundary", async () => {
    // Now is 2026-06-04T09:00Z. In Pacific/Kiritimati (UTC+14) it's already
    // 2026-06-04 23:00, so an end_date of 2026-06-03 has clearly passed; in a
    // far-west zone the same instant could still be 2026-06-03. We assert the
    // product's zone is what decides — the Kiritimati row ends 2026-06-04 and
    // must survive (today, not past), the Helsinki row ended 2026-06-03.
    const rows = [
      row({
        id: "kiritimati-today",
        start_date: "2026-01-01",
        end_date: "2026-06-04",
        timezone: "Pacific/Kiritimati",
      }),
      row({
        id: "helsinki-past",
        start_date: "2026-01-01",
        end_date: "2026-06-03",
        timezone: "Europe/Helsinki",
      }),
    ];
    fetchMock.mockResolvedValue(postgrestJson(rows));

    const result = await service.listVisibleByTypes(["consumer_club"]);

    expect(result.map((r) => r.id)).toEqual(["kiritimati-today"]);
  });

  it("orders same-day products by when their first session starts", async () => {
    // 2026-07-01 is a Wednesday (weekday 2). The mock answers in the database's
    // order — start date, then newest-created — and only the same-day run moves.
    const rows = [
      row({
        id: "day-before",
        start_date: "2026-06-30",
        end_date: "2026-12-31",
        schedule_slots: [{ weekday: 1, start_time: "18:00:00" }],
      }),
      row({
        id: "no-slot-newer",
        start_date: "2026-07-01",
        end_date: "2026-12-31",
        schedule_slots: [{ weekday: 0, start_time: "08:00:00" }],
      }),
      row({
        id: "afternoon",
        start_date: "2026-07-01",
        end_date: "2026-12-31",
        schedule_slots: [{ weekday: 2, start_time: "15:00:00" }],
      }),
      row({ id: "no-slot-older", start_date: "2026-07-01", end_date: "2026-12-31" }),
      row({
        id: "morning",
        start_date: "2026-07-01",
        end_date: "2026-12-31",
        schedule_slots: [{ weekday: 2, start_time: "10:00:00" }],
      }),
      row({
        id: "day-after",
        start_date: "2026-07-02",
        end_date: "2026-12-31",
        schedule_slots: [{ weekday: 3, start_time: "08:00:00" }],
      }),
    ];
    fetchMock.mockResolvedValue(postgrestJson(rows));

    const result = await service.listVisibleByTypes(["event"]);

    expect(result.map((r) => r.id)).toEqual([
      "day-before",
      "morning",
      "afternoon",
      "no-slot-newer",
      "no-slot-older",
      "day-after",
    ]);
  });

  it("compares same-day first sessions as instants across time zones", async () => {
    // 11:00 in London is 10:00Z; 12:00 in Helsinki is 09:00Z. The later clock
    // face starts first, so Helsinki leads.
    const rows = [
      row({
        id: "london-11",
        start_date: "2026-07-01",
        end_date: "2026-12-31",
        timezone: "Europe/London",
        schedule_slots: [{ weekday: 2, start_time: "11:00:00" }],
      }),
      row({
        id: "helsinki-12",
        start_date: "2026-07-01",
        end_date: "2026-12-31",
        timezone: "Europe/Helsinki",
        schedule_slots: [{ weekday: 2, start_time: "12:00:00" }],
      }),
    ];
    fetchMock.mockResolvedValue(postgrestJson(rows));

    const result = await service.listVisibleByTypes(["event"]);

    expect(result.map((r) => r.id)).toEqual(["helsinki-12", "london-11"]);
  });

  it("throws when the query errors", async () => {
    fetchMock.mockResolvedValue(postgrestError("boom"));

    await expect(
      service.listVisibleByTypes(["consumer_club"]),
    ).rejects.toThrow();
  });

  // The browse listing is the anon-readable one — an unauthenticated `/shop`
  // visitor is handed exactly what it selects — so what it does *not* ask for
  // is worth pinning. `*` would publish the per-session operating fees and
  // the creating admin's id to the open web, and `product_translations(*)`
  // would ship the authored long description (markdown, once per locale) to a
  // grid of one-line cards. The compiler catches a browse surface reading a
  // column that is gone; only this catches the select quietly widening again.
  it("asks for no column a browse card does not render", async () => {
    fetchMock.mockResolvedValue(postgrestJson([]));

    await service.listVisibleByTypes(["consumer_club"]);

    const select =
      requestedUrl(fetchMock.mock.calls[0][0]).searchParams.get("select") ?? "";

    expect(select).not.toContain("*");
    for (const column of [
      "primary_gedu_fee_cents",
      "assistant_gedu_fee_cents",
      "municipality_fee_cents",
      "created_by",
      "long_description",
    ]) {
      expect(select).not.toContain(column);
    }
    // And it still carries what the card actually paints.
    for (const fragment of [
      "product_translations(locale,name,short_description)",
      "product_prices(currency,price_cents)",
      "schedule_slots(",
      "locations(",
    ]) {
      expect(select).toContain(fragment);
    }
  });

  // The narrow half of the same listing, for a caller that wants only where
  // each product is. Two claims worth pinning: it asks for none of the payload
  // a card renders, and it answers the visibility question identically —
  // "which products are on sale" must not depend on how much of the row was
  // requested.
  describe("listVisibleLocationsByTypes", () => {
    function selectOf(call: number) {
      return (
        requestedUrl(fetchMock.mock.calls[call][0]).searchParams.get("select") ??
        ""
      );
    }

    it("selects the location chain and the lifecycle columns, nothing else", async () => {
      fetchMock.mockResolvedValue(postgrestJson([]));

      await service.listVisibleLocationsByTypes(["municipality_club"]);

      const select = selectOf(0);
      expect(select).toContain("locations(");
      expect(select).toContain("parent:parent_id(");
      for (const column of ["start_date", "end_date", "timezone"]) {
        expect(select).toContain(column);
      }
      // The payload the landing page was paying for and never opened.
      expect(select).not.toContain("*");
      expect(select).not.toContain("product_translations");
      expect(select).not.toContain("product_prices");
      expect(select).not.toContain("schedule_slots");
    });

    it("applies the same visibility filters as the full listing", async () => {
      // A fresh Response per call: both reads consume a body, and a single
      // canned one has its body read once.
      fetchMock.mockImplementation(() => Promise.resolve(postgrestJson([])));

      await service.listVisibleByTypes(["municipality_club"]);
      await service.listVisibleLocationsByTypes(["municipality_club"]);

      const full = requestedUrl(fetchMock.mock.calls[0][0]);
      const narrow = requestedUrl(fetchMock.mock.calls[1][0]);
      for (const param of ["product_type", "is_visible", "order"]) {
        expect(narrow.searchParams.get(param)).toBe(
          full.searchParams.get(param),
        );
      }
    });

    it("drops ended products exactly as the full listing does", async () => {
      const rows = [
        row({ id: "past", start_date: "2026-01-01", end_date: "2026-06-03" }),
        row({ id: "future", start_date: "2026-01-01", end_date: "2026-12-31" }),
      ];
      fetchMock.mockResolvedValue(postgrestJson(rows));

      const result = await service.listVisibleLocationsByTypes([
        "municipality_club",
      ]);

      // `id` isn't in the narrow select, so the surviving row is named by the
      // lifecycle column the filter actually turned on.
      expect(result.map((r) => r.end_date)).toEqual(["2026-12-31"]);
    });

    it("throws when the query errors", async () => {
      fetchMock.mockResolvedValue(postgrestError("boom"));

      await expect(
        service.listVisibleLocationsByTypes(["municipality_club"]),
      ).rejects.toThrow();
    });
  });
});

describe("ProductsService.listVisibleListingByTypes", () => {
  // The listing the sitemap and a product page's robots decision read: the
  // browse query's own filters and ended pass, narrowed to ids and languages.
  let fetchMock: FetchMock;
  let service: ProductsService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-04T09:00:00.000Z"));
    fetchMock = vi.fn<typeof fetch>();
    service = new ProductsService(createFetchStubbedClient(fetchMock));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks the browse query's filters, narrowed to one id when given, and drops an ended product", async () => {
    fetchMock.mockResolvedValue(
      postgrestJson([
        {
          id: "ended",
          start_date: "2026-01-01",
          end_date: "2026-06-03",
          timezone: "Europe/Helsinki",
          product_translations: [{ locale: "en" }],
        },
      ]),
    );

    expect(await service.listVisibleListingByTypes(["consumer_club"], "ended")).toEqual([]);

    const url = requestedUrl(fetchMock.mock.calls[0][0]);
    expect(url.searchParams.get("product_type")).toBe("in.(consumer_club)");
    expect(url.searchParams.get("is_visible")).toBe("eq.true");
    expect(url.searchParams.get("id")).toBe("eq.ended");
  });

  it("reads the whole listing when no id is given", async () => {
    fetchMock.mockResolvedValue(postgrestJson([]));

    await service.listVisibleListingByTypes(["camp"]);

    expect(requestedUrl(fetchMock.mock.calls[0][0]).searchParams.has("id")).toBe(false);
  });
});
