import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enAdmin from "@/../messages/en/admin.json";
import enCommon from "@/../messages/en/common.json";
import {
  PRODUCT_ISSUE_KINDS,
  type ProductAttention,
  type ProductIssue,
} from "@/components/admin/dashboard/admin-dashboard-data";
import {
  ISSUE_PRESENTATION,
  ProductAttentionGrid,
} from "@/components/admin/dashboard/product-attention-grid";
import { TimezoneProvider } from "@/providers";

const messages = { admin: enAdmin, common: enCommon };

/**
 * **The ranking, which is the whole design of the attention queue and until now
 * the only part of it nothing asserted.**
 *
 * `PRODUCT_ISSUE_KINDS` is not a list of kinds, it is an order: the grid sorts a
 * card's lines by a kind's index in it, sorts the products against each other by
 * their worst line's index, and the tone map is read against the same order. So
 * moving one entry changes what every card says about itself and what the page
 * says about which product needs an admin first — a large, entirely silent
 * change. The builder's own tests pin the order it *emits* issues in, and the
 * grid re-sorts underneath them, so they would stay green through all of it.
 *
 * Three things are pinned here, and they are deliberately different in kind:
 *
 *  1. **The order itself, as a blunt equality.** There is nothing to derive it
 *     from — the order *is* the design — so the test is a copy of it, and its
 *     job is to make a reordering something somebody had to type twice.
 *  2. **The prefix invariant** the tone map's doc comment states as a hard rule:
 *     the `warning` kinds are a prefix of the ranking and the `muted` ones are
 *     the rest. Nothing in the type system holds it, so it is written as a
 *     property over both structures rather than as a list of which kind is
 *     which — a new kind has to *satisfy* it rather than be added to it.
 *  3. **The sort as a reader meets it**, by rendering the real grid and reading
 *     the DOM back. The helpers doing the sorting are module-private and worth
 *     keeping that way: what matters is the order of lines on a card and of
 *     cards on the page, and asserting a comparator's return value would leave
 *     a grid that forgot to call it entirely green.
 */

/**
 * The frame the grid needs: one message catalogue, and the reader's zone a
 * dated line words its session's time in.
 */
function renderGrid(products: readonly ProductAttention[]): HTMLElement {
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <ProductAttentionGrid products={products} />
      </TimezoneProvider>
    </NextIntlClientProvider>,
  );
  return container;
}

/** Every card on the page, in the order it is painted. */
function cards(container: HTMLElement): HTMLAnchorElement[] {
  return Array.from(container.querySelectorAll("a"));
}

/**
 * A card's product name. It is the first child of the link — a span holding the
 * type glyph and the name, and the glyph is `aria-hidden` and wordless.
 */
function cardName(card: HTMLAnchorElement): string {
  return card.firstElementChild?.textContent ?? "";
}

/** A card's issue sentences, in the order they are painted. */
function issueLines(card: HTMLAnchorElement): string[] {
  return Array.from(card.querySelectorAll("ul > li")).map(
    (line) => line.textContent,
  );
}

function product(
  productId: string,
  name: string,
  issues: readonly ProductIssue[],
): ProductAttention {
  return {
    productId,
    name,
    productType: "consumer_club",
    href: { pathname: "/admin/consumer-clubs/[id]", params: { id: productId } },
    issues,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("the attention queue's ranking", () => {
  it("is these eight kinds in this order, with the empty group below the waitlists and above the fees", () => {
    expect(PRODUCT_ISSUE_KINDS).toEqual([
      "unassigned-gamers",
      "group-without-gedu",
      "waitlist-open-seats",
      // The same pressure on one date of a product sold a date at a time: the
      // same stakes, so the same rank band, right under the product-wide line.
      "dated-waitlist-open-seats",
      "empty-group-without-gedu",
      "missing-gedu-fee",
      "missing-municipality-fee",
      "missing-invoice-customer",
    ]);
    // Spelled out separately because it is the claim the two unstaffed-group
    // kinds are built on: the same fact about a group ranks near the top when
    // somebody is in it and near the bottom when nobody is.
    expect(PRODUCT_ISSUE_KINDS.indexOf("empty-group-without-gedu")).toBe(4);
    // And the claim the two invoicing kinds are built on: they are the same
    // blank-field omission twice, so they sit together at the bottom with the
    // fee immediately above the customer. Asserted as adjacency rather than as
    // two indexes, because what matters is that nothing gets inserted between
    // them — their own order is the one place in this list nothing turns on.
    expect(PRODUCT_ISSUE_KINDS.indexOf("missing-invoice-customer")).toBe(
      PRODUCT_ISSUE_KINDS.indexOf("missing-municipality-fee") + 1,
    );
    expect(PRODUCT_ISSUE_KINDS.at(-1)).toBe("missing-invoice-customer");
  });

  it("keeps the warning kinds a prefix of the ranking and the muted ones the rest", () => {
    const tones = PRODUCT_ISSUE_KINDS.map(
      (kind) => ISSUE_PRESENTATION[kind].tone,
    );
    const bandBreak = tones.indexOf("muted");

    // Both bands have to be non-empty, or the property below holds vacuously
    // and a map that had quietly become all one tone would pass.
    expect(bandBreak).toBeGreaterThan(0);
    expect(bandBreak).toBeLessThan(tones.length);

    // Rebuilt from where the break actually falls rather than compared against
    // a hand-written list of which kind wears which tone. A new kind has to
    // land on the correct side of the break to pass; adding it to a list here
    // would not be an option, because there is no list.
    expect(tones).toEqual([
      ...tones.slice(0, bandBreak).map(() => "warning"),
      ...tones.slice(bandBreak).map(() => "muted"),
    ]);
  });
});

describe("the attention grid's sort", () => {
  it("paints a card's lines worst first, whatever order they arrive in", () => {
    // Handed over scrambled on purpose: the grid sorts rather than trusting the
    // feed, so a fixture already in rank order could not tell the two apart.
    const container = renderGrid([
      product("club", "Minecraft-klubi Espoo", [
        { id: "a", kind: "missing-municipality-fee" },
        {
          id: "b",
          kind: "empty-group-without-gedu",
          values: {
            group: { name: null, fallbackOrdinal: 3 },
          },
        },
        { id: "c", kind: "unassigned-gamers", values: { count: 1 } },
        { id: "d", kind: "missing-gedu-fee" },
        {
          id: "e",
          kind: "waitlist-open-seats",
          values: { waiting: 3, open: 2, offers: 0 },
        },
        {
          id: "f",
          kind: "group-without-gedu",
          values: {
            group: { name: "Tiistai A", fallbackOrdinal: null },
          },
        },
        { id: "g", kind: "missing-invoice-customer" },
      ]),
    ]);

    expect(issueLines(cards(container)[0])).toEqual([
      "1 unassigned gamer",
      "Tiistai A has no Gedu",
      "3 waitlisted · 2 seats open",
      "Group C is empty and has no Gedu",
      "Gedu fee not set",
      "Municipality fee not set",
      "Invoice customer not set",
    ]);
  });

  it("names a product's only group, unnamed, by the product alone", () => {
    const only = { name: null, fallbackOrdinal: null };
    const container = renderGrid([
      product("club", "Minecraft Club", [
        {
          id: "a",
          kind: "group-without-gedu",
          values: { group: only },
        },
        {
          id: "b",
          kind: "empty-group-without-gedu",
          values: { group: only },
        },
      ]),
    ]);

    expect(issueLines(cards(container)[0])).toEqual([
      "No Gedu yet",
      "Empty, with no Gedu yet",
    ]);
  });

  it("paints the product with the worst single problem first", () => {
    const container = renderGrid([
      product("p-empty", "Espoo", [
        {
          id: "a",
          kind: "empty-group-without-gedu",
          values: {
            group: { name: null, fallbackOrdinal: null },
          },
        },
      ]),
      product("p-fee", "Vantaa", [{ id: "b", kind: "missing-municipality-fee" }]),
      product("p-unassigned", "Helsinki", [
        { id: "c", kind: "unassigned-gamers", values: { count: 2 } },
      ]),
      product("p-group", "Turku", [
        {
          id: "d",
          kind: "group-without-gedu",
          values: {
            group: { name: "Kerho 1", fallbackOrdinal: null },
          },
        },
      ]),
      // The bottom of the ranking: a club whose only gap is the buyer its
      // invoice would be addressed to.
      product("p-customer", "Vaasa", [
        { id: "e", kind: "missing-invoice-customer" },
      ]),
    ]);

    // Worst line first, and nothing else consulted: each product carries one
    // line and the names are in a different order again, so a sort reading the
    // name or the feed's order lands somewhere else.
    expect(cards(container).map(cardName)).toEqual([
      "Helsinki",
      "Turku",
      "Espoo",
      "Vantaa",
      "Vaasa",
    ]);
  });

  it("breaks a tie on the worst line by how many problems a product has, then by name", () => {
    const container = renderGrid([
      product("one-problem-a", "Tampere", [
        { id: "a", kind: "unassigned-gamers", values: { count: 9 } },
      ]),
      product("two-problems", "Oulu", [
        { id: "b", kind: "unassigned-gamers", values: { count: 1 } },
        { id: "c", kind: "missing-gedu-fee" },
      ]),
      product("one-problem-b", "Kuopio", [
        { id: "d", kind: "unassigned-gamers", values: { count: 4 } },
      ]),
    ]);

    // The count on the line is deliberately no help: the product with nine
    // unassigned gamers sorts below the one with one of them and a missing fee,
    // because the queue ranks kinds and never magnitudes.
    expect(cards(container).map(cardName)).toEqual([
      "Oulu",
      "Kuopio",
      "Tampere",
    ]);
  });

  it("names the date of a dated waitlist line, in the reader's zone", () => {
    // The provider replaces its seed with the runtime's zone after mount.
    vi.stubEnv("TZ", "Europe/Helsinki");
    const container = renderGrid([
      product("trial", "Trial", [
        {
          id: "a",
          kind: "dated-waitlist-open-seats",
          values: { startsAt: "2026-11-02T14:00:00Z", waiting: 3, open: 1, offers: 0 },
        },
      ]),
    ]);

    const [line] = issueLines(cards(container)[0]);
    // 14:00 UTC is 16:00 in Helsinki on 2 November.
    expect(line).toMatch(/2 Nov.*16:00: 3 waitlisted · 1 seat open$/);
  });
});
