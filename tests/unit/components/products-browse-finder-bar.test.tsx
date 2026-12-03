import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enProductBrowse from "@/../messages/en/productBrowse.json";
import enProductAudience from "@/../messages/en/productAudience.json";
import enProductTag from "@/../messages/en/productTag.json";
import enCommon from "@/../messages/en/common.json";
import { ProductBrowseFinderBar } from "@/components/public/products/product-browse-finder-bar";
import type { BrowseSurface } from "@/components/public/products/browse-surface";

const messages = {
  productBrowse: enProductBrowse,
  productAudience: enProductAudience,
  productTag: enProductTag,
  common: enCommon,
};

/**
 * **The finder bar: which rows stand where, and the sheets that hold the
 * rest.**
 *
 * Age, Language and Format are the bar's own rows; every other row the page
 * offers is in a sheet, and which sheet depends on the width — the phone's
 * Filters sheet also holds Language and Format, which the bar cannot fit
 * beside Age at 360px. Type is the shop's doors and is in neither.
 *
 * A sheet's rows are mounted only while it is on screen, and ride the panel
 * down when it closes: a closed sheet waits off the screen, and a sheet that
 * dropped its rows the instant it was closed would slide down empty. The rows
 * are stood in for by a component that records which rows it was asked for.
 *
 * The summary and Clear exist only while something is lit.
 */

vi.mock("@/components/public/products/product-browse-filters", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/public/products/product-browse-filters")
  >("@/components/public/products/product-browse-filters");
  function RowsStandIn({ rowIds }: { rowIds: readonly string[] }) {
    return <div data-testid="sheet-rows" data-rows={rowIds.join(",")} />;
  }
  return { ...actual, ProductBrowseFilters: RowsStandIn };
});

// The global setup mocks `useSearchParams` as permanently empty, and the bar's
// summary cannot be tested against an empty URL.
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

// jsdom has no `matchMedia`, and an open sheet listens for the window crossing
// the `lg` breakpoint. The stand-in hands the test the listener, so a test can
// do the resizing.
let resize: ((event: MediaQueryListEvent) => void) | null = null;

function WithMessages({ children }: { children: React.ReactNode }) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      timeZone="Europe/Helsinki"
    >
      {children}
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  mockSearch.value = new URLSearchParams();
  resize = null;
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    addEventListener: (_type: string, listener: typeof resize) => {
      resize = listener;
    },
    removeEventListener: (_type: string, listener: typeof resize) => {
      if (resize === listener) resize = null;
    },
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderBar(query = "", surface: BrowseSurface = "shop") {
  mockSearch.value = new URLSearchParams(query);
  render(<ProductBrowseFinderBar surface={surface} />, { wrapper: WithMessages });
}

const moreLabel = messages.productBrowse.filters.more;
const clearLabel = messages.productBrowse.filters.clearAll;

// The buttons' names start with their labels and go on to the count.
const filtersButton = () => screen.getByRole("button", { name: /^Filters/ });
const moreButton = () => screen.getByRole("button", { name: /^More filters/ });
const sheetRows = () => screen.queryByTestId("sheet-rows");
const sheetRowIds = () => sheetRows()?.getAttribute("data-rows")?.split(",");

function closeSheet() {
  fireEvent.click(screen.getByRole("button", { name: messages.common.close }));
}

/** The sheet's sliding panel: the portal's child that holds the rows. */
function slidingPanel(): HTMLElement {
  let node: HTMLElement | null = screen.getByTestId("sheet-rows");
  while (node && node.parentElement?.parentElement !== document.body) {
    node = node.parentElement;
  }
  if (!node) throw new Error("the sheet's rows are not inside its portal");
  return node;
}

/** A transition on `target` finishing, as the browser reports it. */
function endTransition(target: Element, propertyName: string) {
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: propertyName });
  act(() => {
    target.dispatchEvent(event);
  });
}

/** The query of the URL last written through the History API. */
function writtenParams(replaceState: {
  mock: { calls: readonly (readonly unknown[])[] };
}): URLSearchParams {
  const call = replaceState.mock.calls.at(-1);
  if (!call) throw new Error("nothing was written to the URL");
  return new URL(String(call[2]), "http://localhost").searchParams;
}

/** The labels of the row groups the bar itself draws. */
function barGroups(): string[] {
  return screen
    .getAllByRole("group")
    .map((group) => group.getAttribute("aria-labelledby"))
    .map((id) => (id ? document.getElementById(id)?.textContent ?? "" : ""));
}

describe("which rows stand where", () => {
  const f = messages.productBrowse.filters;

  it("draws Age, Language and Format in the bar on both pages", () => {
    renderBar();
    expect(barGroups()).toEqual([f.age, f.language, f.format]);
    cleanup();
    renderBar("", "municipality");
    expect(barGroups()).toEqual([f.age, f.language, f.format]);
  });

  it("puts every other row the shop offers in the wide sheet, Type left to the doors", () => {
    renderBar();
    fireEvent.click(moreButton());
    expect(sheetRowIds()).toEqual(["audiences", "tags", "topics", "price", "days"]);
  });

  it("adds Language and Format to the phone's sheet", () => {
    renderBar();
    fireEvent.click(filtersButton());
    expect(sheetRowIds()).toEqual([
      "audiences",
      "tags",
      "topics",
      "format",
      "price",
      "languages",
      "days",
    ]);
  });

  it("holds only what a school page offers in its sheets", () => {
    renderBar("", "municipality");
    fireEvent.click(moreButton());
    expect(sheetRowIds()).toEqual(["tags", "topics", "days"]);
  });

  it("counts on each button only the lit filters its own sheet holds", () => {
    renderBar("age=7-9&lang=fi&days=0&category=clubs");
    // The phone's sheet holds Language and Days; Age is in the bar beside it
    // and Type is the doors.
    expect(within(filtersButton()).getByText("2 filters active")).toBeTruthy();
    // The wide sheet holds Days alone.
    expect(within(moreButton()).getByText("1 filter active")).toBeTruthy();
  });
});

describe("a sheet's rows across its open, slide down and close", () => {
  it("are not mounted while the sheet is closed", () => {
    renderBar();
    expect(sheetRows()).toBeNull();
    // Nothing of the sheet's own is there to be tabbed to either.
    expect(
      screen.queryByRole("button", { name: messages.common.close }),
    ).toBeNull();
  });

  it("ride the panel down, and leave when its slide ends", () => {
    renderBar();
    fireEvent.click(filtersButton());
    expect(document.documentElement.style.overflow).toBe("hidden");

    closeSheet();
    // Closed, so the page scrolls again at once — but still in the sheet.
    expect(document.documentElement.style.overflow).toBe("");
    expect(sheetRows()).not.toBeNull();

    const panel = slidingPanel();
    // A transition finishing on something inside the panel, or on some other
    // property of the panel, is not the slide.
    endTransition(screen.getByTestId("sheet-rows"), "translate");
    endTransition(panel, "opacity");
    expect(sheetRows()).not.toBeNull();

    endTransition(panel, "translate");
    expect(sheetRows()).toBeNull();
  });

  it("leave when the slide never reports its end", () => {
    vi.useFakeTimers();
    renderBar();
    fireEvent.click(filtersButton());
    closeSheet();

    // Well past the slide's own length, the rows are still in the sheet: a
    // slide started late by a long frame may still be on screen.
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(sheetRows()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(sheetRows()).toBeNull();
  });

  it("stay in a sheet reopened before its slide down had finished", () => {
    vi.useFakeTimers();
    renderBar();
    fireEvent.click(filtersButton());
    closeSheet();
    act(() => {
      vi.advanceTimersByTime(100);
    });

    fireEvent.click(filtersButton());
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(sheetRows()).not.toBeNull();
    expect(document.documentElement.style.overflow).toBe("hidden");
  });

  it("leave with the scroll lock when Escape closes the sheet", () => {
    vi.useFakeTimers();
    renderBar();
    fireEvent.click(filtersButton());

    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.documentElement.style.overflow).toBe("");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(sheetRows()).toBeNull();
  });

  it.each([
    ["the phone's sheet", "widens past", true],
    ["the wide sheet", "narrows below", false],
  ])(
    "leave %s when the window %s the breakpoint",
    (_sheet, _direction, matches) => {
      vi.useFakeTimers();
      renderBar();
      fireEvent.click(matches ? filtersButton() : moreButton());
      expect(resize).not.toBeNull();

      act(() => {
        resize?.(
          Object.assign(new Event("change"), {
            matches,
            media: "(min-width: 1024px)",
          }),
        );
      });
      expect(document.documentElement.style.overflow).toBe("");

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(sheetRows()).toBeNull();
    },
  );
});

describe("the summary", () => {
  it("is absent with nothing lit, and holds no Clear", () => {
    renderBar();
    expect(screen.queryByRole("button", { name: clearLabel })).toBeNull();
    expect(screen.queryAllByRole("button", { name: /^Remove / })).toEqual([]);
  });

  it("lists every lit filter in row order, Clear at its end", () => {
    renderBar("category=clubs&topic=fortnite&age=7-9&days=0");

    const chips = screen.getAllByRole("button", { name: /^Remove / });
    expect(chips.map((chip) => chip.getAttribute("aria-label"))).toEqual([
      "Remove Type Weekly clubs",
      "Remove Topic Fortnite",
      "Remove Age 7–9",
      "Remove Days Monday",
    ]);
    const summary = chips[0].parentElement;
    for (const chip of chips) expect(chip.parentElement).toBe(summary);
    const clearButton = screen.getByRole("button", { name: clearLabel });
    expect(clearButton.parentElement).toBe(summary);
    expect(summary?.lastElementChild).toBe(clearButton);
  });

  it("drops a filter when its chip is tapped", () => {
    renderBar("days=0&topic=fortnite&mock=1");
    const replaceState = vi
      .spyOn(window.history, "replaceState")
      .mockImplementation(() => {});

    fireEvent.click(screen.getByRole("button", { name: "Remove Days Monday" }));
    // Only the tapped filter goes: the other lit one and a param that is no
    // filter at all are written back untouched.
    const params = writtenParams(replaceState);
    expect(params.has("days")).toBe(false);
    expect(params.get("topic")).toBe("fortnite");
    expect(params.get("mock")).toBe("1");
    replaceState.mockRestore();
  });
});

describe("the sheet's header", () => {
  const closeButton = () =>
    screen.getByRole("button", { name: messages.common.close });

  it("holds no Clear while nothing is lit", () => {
    renderBar();
    fireEvent.click(filtersButton());
    expect(screen.queryByRole("button", { name: clearLabel })).toBeNull();
  });

  it("puts Clear beside Close, not on a line under the title", () => {
    renderBar("days=0");
    fireEvent.click(moreButton());

    const closeGroup = closeButton().parentElement;
    if (!closeGroup) throw new Error("Close has no group");
    const headerClear = within(closeGroup).getByRole("button", {
      name: clearLabel,
    });
    // The title is on the same line, not in the group with it.
    expect(within(closeGroup).queryByRole("heading")).toBeNull();
    expect(closeGroup.parentElement).toBe(
      screen.getByRole("heading", { name: moreLabel }).parentElement
        ?.parentElement,
    );
    // An X in this header means "close the sheet"; Clear does not wear one.
    expect(headerClear.querySelector("svg")).toBeNull();
  });

  it("clears every filter, Type included, when its Clear is tapped", () => {
    renderBar("category=clubs&topic=fortnite&days=0&price=paid&mock=1");
    fireEvent.click(filtersButton());
    const replaceState = vi
      .spyOn(window.history, "replaceState")
      .mockImplementation(() => {});

    const closeGroup = closeButton().parentElement;
    if (!closeGroup) throw new Error("Close has no group");
    fireEvent.click(within(closeGroup).getByRole("button", { name: clearLabel }));
    expect([...writtenParams(replaceState).entries()]).toEqual([["mock", "1"]]);
    replaceState.mockRestore();
  });
});
