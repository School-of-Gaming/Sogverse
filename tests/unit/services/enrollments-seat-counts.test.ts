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
const SECOND_TRIAL = "c3000000-0000-4000-8000-000000000003";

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
  /** The rows a caller already holds, with the type and cap the counts need. */
  const club = { id: CLUB, product_type: "consumer_club", seat_count: 12 } as const;
  const trial = { id: TRIAL, product_type: "trial", seat_count: 6 } as const;
  const secondTrial = {
    id: SECOND_TRIAL,
    product_type: "trial",
    seat_count: 6,
  } as const;

  let fetchMock: FetchMock;
  let service: EnrollmentsService;
  const trialReads: string[] = [];
  /** Lets the per-session reads answer; each waits for it. */
  let releaseTrialReads: () => void = () => {};

  beforeEach(() => {
    trialReads.length = 0;
    const released = new Promise<void>((resolve) => {
      releaseTrialReads = resolve;
    });
    fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementation(async (input, init) => {
      const url = requestedUrl(input);
      switch (url.pathname) {
        case "/rest/v1/rpc/get_product_seat_counts":
          return postgrestJson([
            { product_id: CLUB, held_count: 7, waitlist_count: 1 },
            // Every booking ahead, across all of the trial's sessions.
            { product_id: TRIAL, held_count: 9, waitlist_count: 0 },
            { product_id: SECOND_TRIAL, held_count: 4, waitlist_count: 0 },
          ]);
        case "/rest/v1/rpc/get_session_seat_counts":
          trialReads.push(String(init?.body));
          await released;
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

  const readPaths = () =>
    fetchMock.mock.calls.map(([input]) => requestedUrl(input).pathname);

  it("reads a trial against its roomiest session, and everything else as held", async () => {
    releaseTrialReads();
    const counts = await service.getSeatCounts([club, trial]);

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

  it("sorts the rows it is handed by their seat shape, and reads no product", async () => {
    releaseTrialReads();
    await service.getSeatCounts([club, trial]);

    // The caller's rows carry the type and the cap, so nothing reads them again.
    expect(readPaths()).not.toContain("/rest/v1/products");
    // The club among them is read whole and never asked per session.
    expect(trialReads).toHaveLength(1);
  });

  it("makes the one counts read when nothing among them sells by session", async () => {
    await service.getSeatCounts([club]);

    expect(readPaths()).toEqual(["/rest/v1/rpc/get_product_seat_counts"]);
  });

  it("asks every trial's sessions at once, beside the counts read", async () => {
    const counting = service.getSeatCounts([trial, secondTrial]);

    // Both per-session reads are in flight before either has answered.
    await vi.waitFor(() => expect(trialReads).toHaveLength(2));
    expect(readPaths()).toContain("/rest/v1/rpc/get_product_seat_counts");
    releaseTrialReads();

    const counts = await counting;
    expect(counts.map(({ heldAgainstCap }) => heldAgainstCap)).toEqual([3, 3]);
    expect(
      trialReads.map((body) => JSON.parse(body).p_product_id).sort(),
    ).toEqual([TRIAL, SECOND_TRIAL].sort());
  });
});
