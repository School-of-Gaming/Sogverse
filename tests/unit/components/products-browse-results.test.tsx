import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enProductBrowse from "@/../messages/en/productBrowse.json";
import enProductAudience from "@/../messages/en/productAudience.json";
import enProductTag from "@/../messages/en/productTag.json";
import enSeatAvailability from "@/../messages/en/seatAvailability.json";
import enCommon from "@/../messages/en/common.json";
import { ProductBrowseResults } from "@/components/public/products/product-browse-results";
import { NowProvider, TimezoneProvider } from "@/providers";
import type { ProductBrowseRow } from "@/types";
import { browseRow, emptyCounts } from "../../mocks/product-browse-row";

/**
 * **The browse body lists by when, switches the weekly clubs to By day in the
 * URL, and turns an empty search into a sentence naming what is missing.**
 * Rendered as a school page, whose one section is clubs, so the shop's lead and
 * doors stay out of it.
 */

const messages = {
  productBrowse: enProductBrowse,
  productAudience: enProductAudience,
  productTag: enProductTag,
  seatAvailability: enSeatAvailability,
  common: enCommon,
};

const mockSearch = { value: new URLSearchParams() };
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => "/schools/espoo",
  useSearchParams: () => mockSearch.value,
}));

function club(id: string, weekday: number, start: string): ProductBrowseRow {
  return browseRow(id, {
    name: "Minecraft Builders",
    product_type: "municipality_club",
    spoken_language_code: "en",
    min_age: 7,
    max_age: 9,
    schedule_slots: [{ weekday, start_time: `${start}:00`, duration_minutes: 90 }],
    // An online municipality club is filed under the municipality it serves.
    locations: {
      id: "3d9b6f0e-5a41-4c2e-9f7d-8e1b2a3c4d5e",
      name: "Espoo",
      name_i18n: null,
      type: "municipality",
      parent: null,
    },
  });
}

// Handed over out of order: the list puts Monday first.
const CLUBS = [club("thu", 3, "18:00"), club("mon", 0, "16:00")];

function page(products: ProductBrowseRow[] = CLUBS) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="Europe/Helsinki">
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <NowProvider initialNow={new Date("2026-12-03T10:00:00Z")}>
          <ProductBrowseResults
            sections={[{ id: "clubs", kind: "clubs", products }]}
            counts={products.map((p) => emptyCounts(p.id))}
            surface="municipality"
            municipalityScoped
          />
        </NowProvider>
      </TimezoneProvider>
    </NextIntlClientProvider>
  );
}

function renderResults() {
  return render(page());
}

let replaceState: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mockSearch.value = new URLSearchParams();
  replaceState = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the browse body", () => {
  it("leads each card with its day and time, earliest in the week first", () => {
    renderResults();
    const leads = screen.getAllByText(/^(Mondays|Thursdays)$/).map((node) => node.textContent);
    expect(leads).toEqual(["Mondays", "Thursdays"]);
  });

  it("writes By day into the URL and lists the clubs under their days", () => {
    const { rerender } = renderResults();
    fireEvent.click(screen.getByRole("button", { name: "By day" }));
    expect(replaceState).toHaveBeenCalledWith(null, "", "/schools/espoo?view=day");

    mockSearch.value = new URLSearchParams("view=day");
    rerender(page());
    // The section has no heading of its own, so the days are H2s.
    const days = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(days).toEqual(["Monday", "Thursday"]);
    expect(screen.getByRole("button", { name: "By day" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("names an empty search in the reader's terms, with a way to clear it", () => {
    mockSearch.value = new URLSearchParams("lang=fr&age=10-12");
    renderResults();
    const sentence = screen.getByText("No clubs for ages 10 to 12 in French yet");
    // The finder bar has a Clear of its own; this is the one under the sentence.
    const block = sentence.parentElement;
    if (block === null) throw new Error("The sentence sits in the empty state");
    expect(
      within(block).getByRole("button", { name: enProductBrowse.filters.clearAll }),
    ).toBeTruthy();
  });

  it("tells an empty school page apart from an empty search", () => {
    render(page([]));
    const line = screen.getByText(enProductBrowse.empty.noProducts);
    // Nothing to clear: the line stands alone.
    expect(line.parentElement?.querySelector("button")).toBeNull();
  });
});
