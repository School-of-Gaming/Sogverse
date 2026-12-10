import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  EnrollmentsService,
  trialHeldAgainstCap,
} from "@/services/enrollments/enrollments.service";
import {
  createFetchStubbedClient,
  postgrestJson,
  requestedUrl,
  type FetchMock,
} from "../../mocks/postgrest-fetch";

/**
 * **The count a product's sign-up state is read from.** Every product's cap is
 * measured against the seats that hold their place on it, except a trial's,
 * which caps each session: a trial is open while any session a family may book
 * now has room, and full when none has. So the shop's card and page, and the
 * admin AI tools, read a trial as its roomiest bookable session.
 */

const CLUB = "c3000000-0000-4000-8000-000000000001";
const TRIAL = "c3000000-0000-4000-8000-000000000002";

/** A session as `get_session_seat_counts` answers it. */
function sessionRow(date: string, held: number, cancelled = false) {
  return {
    session_date: date,
    starts_at: `${date}T14:00:00+00:00`,
    ends_at: `${date}T15:30:00+00:00`,
    held_count: held,
    waitlist_count: 0,
    cancelled,
  };
}

/** A session as the service hands it to the cap helper. */
function session(bookedCount: number, cancelled = false) {
  return {
    session: {
      date: "2026-12-16",
      startsAt: new Date("2026-12-16T14:00:00Z"),
      endsAt: new Date("2026-12-16T15:30:00Z"),
      cancelled,
    },
    bookedCount,
  };
}

describe("trialHeldAgainstCap", () => {
  it("is the fewest booked on a session that is not cancelled", () => {
    expect(trialHeldAgainstCap(6, [session(6), session(2), session(4)])).toBe(2);
  });

  it("passes over a cancelled session, however empty", () => {
    expect(trialHeldAgainstCap(6, [session(0, true), session(5)])).toBe(5);
  });

  it("reads a capped trial with nothing to book as full", () => {
    expect(trialHeldAgainstCap(6, [])).toBe(6);
    expect(trialHeldAgainstCap(6, [session(0, true)])).toBe(6);
  });

  it("leaves a trial with no cap with nothing to fill", () => {
    expect(trialHeldAgainstCap(null, [])).toBe(0);
  });
});

describe("EnrollmentsService.getSeatCounts", () => {
  let fetchMock: FetchMock;
  let service: EnrollmentsService;
  const trialReads: string[] = [];

  beforeEach(() => {
    trialReads.length = 0;
    fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementation(async (input, init) => {
      const url = requestedUrl(input);
      switch (url.pathname) {
        case "/rest/v1/rpc/get_product_seat_counts":
          return postgrestJson([
            { product_id: CLUB, held_count: 7, waitlist_count: 1 },
            // Every booking ahead, across all of the trial's sessions.
            { product_id: TRIAL, held_count: 9, waitlist_count: 0 },
          ]);
        case "/rest/v1/products":
          return postgrestJson([
            { id: CLUB, product_type: "consumer_club", seat_count: 12 },
            { id: TRIAL, product_type: "trial", seat_count: 6 },
          ]);
        case "/rest/v1/rpc/get_session_seat_counts":
          trialReads.push(String(init?.body));
          return postgrestJson([
            sessionRow("2026-12-16", 6),
            sessionRow("2026-12-23", 3),
          ]);
        default:
          return Promise.reject(new Error(`Unexpected fetch: ${url.pathname}`));
      }
    });
    const supabase = createFetchStubbedClient(fetchMock);
    vi.spyOn(supabase.auth, "getClaims").mockResolvedValue({
      data: null,
      error: null,
    });
    service = new EnrollmentsService(supabase);
  });

  it("reads a trial against its roomiest session, and everything else as held", async () => {
    const counts = await service.getSeatCounts([CLUB, TRIAL]);

    expect(counts).toEqual([
      {
        productId: CLUB,
        activeCount: 7,
        heldAgainstCap: 7,
        waitlistCount: 1,
        myGamerStates: {},
      },
      {
        productId: TRIAL,
        activeCount: 9,
        heldAgainstCap: 3,
        waitlistCount: 0,
        myGamerStates: {},
      },
    ]);
    // One per-session read, for the trial alone.
    expect(trialReads).toHaveLength(1);
    expect(JSON.parse(trialReads[0])).toMatchObject({ p_product_id: TRIAL });
  });

  it("sorts the ids by the seat-shape map, not by naming a type in the read", async () => {
    await service.getSeatCounts([CLUB, TRIAL]);

    const productsRead = fetchMock.mock.calls
      .map(([input]) => requestedUrl(input))
      .find((url) => url.pathname === "/rest/v1/products");
    expect(productsRead?.searchParams.get("select")).toContain("product_type");
    expect(productsRead?.searchParams.has("product_type")).toBe(false);
    // The club among them is read whole and never asked per session.
    expect(trialReads).toHaveLength(1);
  });
});
