import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BrowseSearchProvider, useBrowseSearch } from "@/components/public/products/browse-search";

/**
 * **A browse write shows at once, and only while the router catches up.**
 *
 * The router's query is driven by hand here, standing in for Next committing
 * each `replaceState` one transition at a time, so every point the router can
 * stop at between two taps is a case of its own.
 */

const router = { search: "" };
vi.mock("next/navigation", () => ({
  usePathname: () => "/shop",
  useSearchParams: () => new URLSearchParams(router.search),
}));

/** A tap for each query the cases write. */
const TAPS = ["type=clubs", "type=camps"];

function Probe() {
  const browse = useBrowseSearch();
  return (
    <>
      {TAPS.map((query) => (
        <button key={query} type="button" onClick={() => browse.write(query)}>
          {query}
        </button>
      ))}
      <output>{browse.searchParams.toString()}</output>
    </>
  );
}

const tap = (query: string) => fireEvent.click(screen.getByRole("button", { name: query }));

function mount() {
  const view = render(
    <BrowseSearchProvider>
      <Probe />
    </BrowseSearchProvider>,
  );
  const routerMovesTo = (search: string) => {
    router.search = search;
    view.rerender(
      <BrowseSearchProvider>
        <Probe />
      </BrowseSearchProvider>,
    );
  };
  return { routerMovesTo };
}

const shown = () => screen.getByRole("status").textContent;

afterEach(() => {
  cleanup();
  router.search = "";
});

describe("BrowseSearchProvider", () => {
  it("shows a write before the router has it", () => {
    mount();
    tap("type=clubs");
    expect(shown()).toBe("type=clubs");
  });

  it("keeps the last of two quick taps while the router stops on the first", () => {
    const { routerMovesTo } = mount();
    tap("type=clubs");
    tap("type=camps");
    routerMovesTo("type=clubs");
    expect(shown()).toBe("type=camps");
    routerMovesTo("type=camps");
    expect(shown()).toBe("type=camps");
  });

  it("follows the router once it has caught up, back to the query a tap was written over", () => {
    const { routerMovesTo } = mount();
    tap("type=clubs");
    routerMovesTo("type=clubs");
    routerMovesTo("");
    expect(shown()).toBe("");
  });

  it("follows the router when it goes somewhere the taps never wrote", () => {
    const { routerMovesTo } = mount();
    tap("type=clubs");
    tap("type=camps");
    routerMovesTo("age=7-9");
    expect(shown()).toBe("age=7-9");
    routerMovesTo("type=clubs");
    expect(shown()).toBe("type=clubs");
  });
});
