import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Before the component imports: the picture mocks below read their module
// bodies out of it while the component is loaded.
import { staticImageModule } from "../../mocks/static-image";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enProductBrowse from "@/../messages/en/productBrowse.json";
import enProductAudience from "@/../messages/en/productAudience.json";
import enProductTag from "@/../messages/en/productTag.json";
import enSeatAvailability from "@/../messages/en/seatAvailability.json";
import enCommon from "@/../messages/en/common.json";
import { ProductBrowseBody } from "@/components/public/products/product-browse-page";
import {
  CATEGORY_TYPE,
  SHOP_CATEGORIES,
} from "@/components/public/products/shop-categories";
import { NowProvider, TimezoneProvider } from "@/providers";
import type { ProductBrowseRow } from "@/types";
import { browseRow, emptyCounts } from "../../mocks/product-browse-row";
import { BrowseSearchProvider } from "@/components/public/products/browse-search";

/**
 * **Trials are a shop category of their own, and the free door opens them.**
 * A free product is not a trial: the door narrows to the trial category, as the
 * other category doors narrow to theirs, and leaves the Price row alone.
 */

const messages = {
  productBrowse: enProductBrowse,
  productAudience: enProductAudience,
  productTag: enProductTag,
  seatAvailability: enSeatAvailability,
  common: enCommon,
};

// The doors and panels draw the product team's pictures, which Vitest
// would load as bare URLs with no size.
vi.mock("@/assets/marketing/shop/clubs.jpg", () => staticImageModule("/clubs.jpg", 1200, 900));
vi.mock("@/assets/marketing/shop/camps.jpg", () => staticImageModule("/camps.jpg", 1200, 900));
vi.mock("@/assets/marketing/shop/events.jpg", () => staticImageModule("/events.jpg", 1200, 900));
vi.mock("@/assets/marketing/shop/parties.jpg", () => staticImageModule("/parties.jpg", 1200, 900));
vi.mock("@/assets/marketing/shop/gifts.jpg", () => staticImageModule("/gifts.jpg", 1200, 900));
vi.mock("@/assets/marketing/shop/merch.jpg", () => staticImageModule("/merch.jpg", 1200, 900));
vi.mock("@/assets/marketing/shop/trials.jpg", () => staticImageModule("/trials.jpg", 2400, 877));
vi.mock("@/assets/marketing/shop/parties-panel.jpg", () => staticImageModule("/parties-panel.jpg", 1680, 840));
vi.mock("@/assets/marketing/shop/gifts-panel.jpg", () => staticImageModule("/gifts-panel.jpg", 1680, 840));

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
  usePathname: () => "/shop",
  useSearchParams: () => mockSearch.value,
}));

const TRIAL = browseRow("trial", {
  name: "Roblox Studio: free session",
  product_type: "trial",
  // Thursdays, against the club's Tuesdays (0=Mon).
  schedule_slots: [{ weekday: 3, start_time: "17:00:00", duration_minutes: 60 }],
});
const CLUB = browseRow("club", { name: "Roblox Studio Club" });
const PRODUCTS: ProductBrowseRow[] = [CLUB, TRIAL];

function shop() {
  const sections = SHOP_CATEGORIES.map((category) => ({
    id: category,
    kind: category,
    heading: category,
    products: PRODUCTS.filter((p) => p.product_type === CATEGORY_TYPE[category]),
  }));
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="Europe/Helsinki">
      <BrowseSearchProvider>
        <TimezoneProvider initialTimezone="Europe/Helsinki">
          <NowProvider initialNow={new Date("2026-12-03T10:00:00Z")}>
            <ProductBrowseBody
              sections={sections}
              counts={PRODUCTS.map((p) => emptyCounts(p.id))}
              scopeHasProducts
            />
          </NowProvider>
        </TimezoneProvider>
      </BrowseSearchProvider>
    </NextIntlClientProvider>
  );
}

let replaceState: ReturnType<typeof vi.spyOn>;
/** Which element each scroll was asked of, by id. jsdom has no
 *  `scrollIntoView`, so the doors' scrolls land here. */
let scrolledTo: string[];

beforeEach(() => {
  mockSearch.value = new URLSearchParams();
  replaceState = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
  scrolledTo = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTo.push(this.id);
  };
  // A door scrolls in the frame after its tap; run that frame at once, so the
  // scroll is the tap's, and none is left to fire on a page already torn down.
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => {
    frame(performance.now());
    return 0;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // Not jsdom's own, so restoreAllMocks leaves it: remove it by hand.
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

describe("the shop's trials", () => {
  it("opens the trial category from its door, not the Free price", () => {
    mockSearch.value = new URLSearchParams("price=paid");
    render(shop());
    const doors = screen.getByRole("group", { name: enProductBrowse.doors.label });
    fireEvent.click(
      // A door's name is its title followed by the line under it.
      within(doors).getByRole("button", {
        name: (name) => name.startsWith(enProductBrowse.filters.typeTrials),
      }),
    );
    expect(replaceState).toHaveBeenCalledWith(null, "", "/shop?price=paid&category=trials");
  });

  it("lists trials first, led by their weekly time, free", () => {
    render(shop());
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf("trials")).toBeLessThan(headings.indexOf("clubs"));

    const trialSection = screen.getByRole("heading", { name: "trials" }).closest("section");
    if (trialSection === null) throw new Error("The trial heading sits in its section");
    expect(within(trialSection).getByText(/^Thursdays/)).toBeTruthy();
    expect(within(trialSection).getByText(enProductBrowse.card.free)).toBeTruthy();
  });
});

describe("the shop's doors", () => {
  it("draws free sessions first, then the six tiles", () => {
    render(shop());
    const doors = screen.getByRole("group", { name: enProductBrowse.doors.label });
    const tiles = within(doors).getAllByRole("listitem");
    expect(tiles.map((tile) => tile.textContent)).toEqual([
      expect.stringContaining(enProductBrowse.filters.typeTrials),
      expect.stringContaining(enProductBrowse.filters.typeClubs),
      expect.stringContaining(enProductBrowse.filters.typeCamps),
      expect.stringContaining(enProductBrowse.filters.typeEvents),
      expect.stringContaining(enProductBrowse.comingSoon.parties.name),
      expect.stringContaining(enProductBrowse.comingSoon.gifts.name),
      expect.stringContaining(enProductBrowse.comingSoon.merch.name),
    ]);
    // Free sessions is a door like the others, and words its way in.
    expect(tiles[0].textContent).toContain(enProductBrowse.doors.trialsAction);
    const free = within(doors).getByRole("button", {
      name: (name) => name.startsWith(enProductBrowse.filters.typeTrials),
    });
    expect(free.getAttribute("aria-pressed")).toBe("false");
  });

  it("marks what we do not sell yet as coming soon, and merch goes nowhere", () => {
    render(shop());
    const doors = screen.getByRole("group", { name: enProductBrowse.doors.label });
    const [, , , , parties, gifts, merch] = within(doors).getAllByRole("listitem");
    for (const tile of [parties, gifts, merch]) {
      expect(tile.textContent).toContain(enProductBrowse.doors.comingSoon);
    }
    expect(within(parties).queryByRole("button")).not.toBeNull();
    expect(within(gifts).queryByRole("button")).not.toBeNull();
    // No merch panel to scroll to, so the tile is no button.
    expect(within(merch).queryByRole("button")).toBeNull();
    expect(merch.textContent).toContain(enProductBrowse.comingSoon.merch.line);
  });

  it("lights free sessions while the shop shows only them", () => {
    mockSearch.value = new URLSearchParams("category=trials");
    render(shop());
    const doors = screen.getByRole("group", { name: enProductBrowse.doors.label });
    const free = within(doors).getByRole("button", {
      name: (name) => name.startsWith(enProductBrowse.filters.typeTrials),
    });
    expect(free.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(free);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/shop");
  });

  it("lights the door and its filter in the tap itself", () => {
    // The router's copy of the query is left as it was: what the tap shows has
    // to come from the write, in the same render, not from the router later.
    // (The sections are this render's input here; on the shop they are chosen
    // from the same query, by the page above it.)
    render(shop());
    const doors = screen.getByRole("group", { name: enProductBrowse.doors.label });
    const clubs = within(doors).getByRole("button", {
      name: (name) => name.startsWith(enProductBrowse.filters.typeClubs),
    });
    fireEvent.click(clubs);
    expect(clubs.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getByRole("button", {
        name: `Remove ${enProductBrowse.filters.type} ${enProductBrowse.filters.typeClubs}`,
      }),
    ).toBeTruthy();
  });

  it("takes the reader to what a door changed", () => {
    render(shop());
    const doors = screen.getByRole("group", { name: enProductBrowse.doors.label });
    // A category door changes the filters, so it goes to them.
    fireEvent.click(
      within(doors).getByRole("button", {
        name: (name) => name.startsWith(enProductBrowse.filters.typeClubs),
      }),
    );
    // A door for something we do not sell yet goes to its panel.
    fireEvent.click(
      within(doors).getByRole("button", {
        name: (name) => name.startsWith(enProductBrowse.comingSoon.gifts.name),
      }),
    );
    expect(scrolledTo).toEqual(["shop-filters", "shop-gift-cards"]);
  });
});
