import { describe, it, expect } from "vitest";

import {
  IN_SCOPE_SEAT_FILTER,
  IN_SCOPE_WAITLIST_FILTER,
  readEffectiveStatuses,
  readInScopeSeats,
  readProgrammeProductIds,
} from "@/services/partner/partner-scope.server";
import { createFetchStubbedClient, requestedUrl } from "../../../mocks/postgrest-fetch";
import {
  placeTables,
  postgrestTables,
  readsOf,
  type PlaceFixture,
} from "../../../mocks/partner-api";

const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const GAMER = "20000000-0000-4000-8000-000000000001";
const PARENT = "30000000-0000-4000-8000-000000000001";

const G1 = "50000000-0000-4000-8000-000000000001";
const G2 = "50000000-0000-4000-8000-000000000002";

function seat(id: string, overrides: Partial<PlaceFixture> = {}): PlaceFixture {
  return {
    id,
    product_id: P1,
    group_id: null,
    participant_id: GAMER,
    customer_id: PARENT,
    status: "active",
    signed_up_at: "2026-09-01T10:00:00+00:00",
    programme: { programme_terms: [{ document_slug: "roblox-programme-terms" }] },
    ...overrides,
  };
}

describe("readProgrammeProductIds", () => {
  it("reads the products that require the Programme's terms, in id order", async () => {
    const fetch = postgrestTables({
      product_required_consents: () => [{ product_id: P1 }, { product_id: P2 }],
    });
    const ids = await readProgrammeProductIds(createFetchStubbedClient(fetch));

    expect(ids).toEqual([P1, P2]);
    const url = requestedUrl(fetch.mock.calls[0][0]);
    expect(url.searchParams.get("document_slug")).toBe("eq.roblox-programme-terms");
    expect(url.searchParams.get("order")).toBe("product_id.asc");
  });
});

describe("readInScopeSeats", () => {
  it("scopes to live seats and waitlist entries on Programme products through the inner embeds", async () => {
    const fetch = postgrestTables(
      placeTables([
        seat("40000000-0000-4000-8000-000000000003", { group_id: G1 }),
        seat("40000000-0000-4000-8000-000000000001", {
          status: "waitlisted",
          signed_up_at: "2026-09-02T10:00:00+00:00",
        }),
        seat("40000000-0000-4000-8000-000000000002", { status: "ended" }),
      ]),
    );
    const seats = await readInScopeSeats(createFetchStubbedClient(fetch));

    // One id space across the two tables, in id order; the ended seat is out.
    expect(seats).toEqual([
      {
        id: "40000000-0000-4000-8000-000000000001",
        product_id: P1,
        group_id: null,
        participant_id: GAMER,
        customer_id: PARENT,
        status: "waitlisted",
        signed_up_at: "2026-09-02T10:00:00+00:00",
      },
      {
        id: "40000000-0000-4000-8000-000000000003",
        product_id: P1,
        group_id: G1,
        participant_id: GAMER,
        customer_id: PARENT,
        status: "active",
        signed_up_at: "2026-09-01T10:00:00+00:00",
      },
    ]);
    const [seatRead] = readsOf(fetch, "seats");
    expect(seatRead.searchParams.get("select")).toContain(
      "scope:enrollments!inner(programme:products!inner(programme_terms:product_required_consents!inner(document_slug)))",
    );
    expect(seatRead.searchParams.get(IN_SCOPE_SEAT_FILTER)).toBe("eq.roblox-programme-terms");
    expect(seatRead.searchParams.get("is_live")).toBe("eq.true");
    const [waitlistRead] = readsOf(fetch, "waitlist_entries");
    expect(waitlistRead.searchParams.get("select")).toContain(
      "programme:products!inner(programme_terms:product_required_consents!inner(document_slug))",
    );
    expect(waitlistRead.searchParams.get(IN_SCOPE_WAITLIST_FILTER)).toBe(
      "eq.roblox-programme-terms",
    );
  });

  it("narrows by participant and by customer, returning a seat matching both once", async () => {
    const shared = seat("40000000-0000-4000-8000-000000000002");
    const other = seat("40000000-0000-4000-8000-000000000001", { participant_id: PARENT });
    const fetch = postgrestTables({
      seats: (url) =>
        placeTables(
          url.searchParams.has("participant_id") ? [shared] : [other, shared],
        ).seats(url),
      waitlist_entries: () => [],
    });
    const seats = await readInScopeSeats(createFetchStubbedClient(fetch), {
      participantIds: [GAMER],
      customerIds: [PARENT],
    });

    expect(seats.map((s) => s.id)).toEqual([other.id, shared.id]);
    const urls = fetch.mock.calls.map(([input]) => requestedUrl(input));
    expect(urls.map((url) => url.pathname.split("/").at(-1))).toEqual([
      "seats",
      "waitlist_entries",
      "seats",
      "waitlist_entries",
    ]);
    expect(urls[0].searchParams.get("participant_id")).toBe(`in.(${GAMER})`);
    expect(urls[2].searchParams.get("customer_id")).toBe(`in.(${PARENT})`);
  });

  it("reads nothing for empty key lists", async () => {
    const fetch = postgrestTables({});
    expect(
      await readInScopeSeats(createFetchStubbedClient(fetch), { participantIds: [] }),
    ).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("throws on a seat with two held placements, which a held seat never has", async () => {
    const fetch = postgrestTables({
      seats: () => [
        {
          id: "40000000-0000-4000-8000-000000000001",
          product_id: P1,
          participant_id: GAMER,
          customer_id: PARENT,
          started_at: "2026-09-01T10:00:00+00:00",
          ended_at: null,
          placements: [
            { group_id: G1, ended_at: null },
            { group_id: G1, ended_at: null },
          ],
        },
      ],
      waitlist_entries: () => [],
    });
    await expect(readInScopeSeats(createFetchStubbedClient(fetch))).rejects.toThrow(
      /2 held placements/,
    );
  });

  /**
   * A trial seat is its booked session, both ends set at booking, and its
   * placement runs to the seat's end; a regroup's earlier placement ends
   * before it. Decided from the two rows' instants, never a clock here.
   */
  it("places a seat whose end is set in the placement running to that end", async () => {
    const fetch = postgrestTables({
      seats: () => [
        {
          id: "40000000-0000-4000-8000-000000000001",
          product_id: P1,
          participant_id: GAMER,
          customer_id: PARENT,
          started_at: "2026-09-01T10:00:00+00:00",
          ended_at: "2026-09-01T11:00:00+00:00",
          placements: [
            { group_id: G1, ended_at: "2026-09-01T10:20:00+00:00" },
            { group_id: G2, ended_at: "2026-09-01T11:00:00+00:00" },
          ],
        },
      ],
      waitlist_entries: () => [],
    });
    const [only] = await readInScopeSeats(createFetchStubbedClient(fetch));
    expect(only.group_id).toBe(G2);
    const [seatRead] = readsOf(fetch, "seats");
    expect(seatRead.searchParams.get("select")).toContain("ended_at");
  });
});

describe("readEffectiveStatuses", () => {
  it("derives each product's status from its own two dates", async () => {
    const fetch = postgrestTables({
      products: () => [
        // Started and finished, both in the product's own zone → completed.
        { id: P1, start_date: "2026-06-01", end_date: "2026-08-31", timezone: "Europe/Paris" },
        // Start date still ahead of `now` → pending.
        { id: P2, start_date: "2026-11-01", end_date: "2026-12-31", timezone: "Europe/Paris" },
      ],
    });
    const statuses = await readEffectiveStatuses(
      createFetchStubbedClient(fetch),
      [P1, P2, P1],
      new Date("2026-09-17T12:00:00Z"),
    );
    expect(statuses).toEqual(
      new Map([
        [P1, "completed"],
        [P2, "pending"],
      ]),
    );
  });
});
