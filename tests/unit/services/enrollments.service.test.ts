import { describe, it, expect, vi, beforeEach } from "vitest";
import { EnrollmentsService } from "@/services/enrollments/enrollments.service";
import {
  createFetchStubbedClient,
  postgrestError,
  postgrestJson,
  requestedUrl,
  type FetchMock,
} from "../../mocks/postgrest-fetch";
import { expectLogged } from "../../helpers/console";

// These tests run the REAL Supabase client over a fake fetch transport (see
// tests/mocks/postgrest-fetch.ts): the genuine query builder constructs the
// PostgREST request, the mock answers with canned wire responses, and the
// client parses them — so the full read path is exercised with no casts.

/** Canned getClaims() success for the spied auth client. */
function claimsFor(sub: string) {
  return {
    data: {
      claims: {
        iss: "http://localhost:54321/auth/v1",
        sub,
        aud: "authenticated",
        exp: 4102444800,
        iat: 1735689600,
        role: "authenticated",
        aal: "aal1" as const,
        session_id: "session-1",
      },
      header: { alg: "ES256" as const, kid: "test-key", typ: "JWT" },
      signature: new Uint8Array(),
    },
    error: null,
  };
}

const PRODUCT_CHROME = {
  id: "prod-1",
  product_type: "camp",
  product_translations: [{ locale: "en", name: "Summer Camp" }],
};

/** A seat's computed field pause_state, as an admin is answered for a seat not paused. */
const NOT_PAUSED = { paused: false, overdue: false, starts_at: null, first_session_back_at: null };

describe("EnrollmentsService.getPlacesForGamers", () => {
  let fetchMock: FetchMock;
  let service: EnrollmentsService;

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    service = new EnrollmentsService(createFetchStubbedClient(fetchMock));
  });

  /** Answers the enrollment read and the waitlist read by table. */
  function mockBackend(enrollments: unknown[], entries: unknown[]) {
    fetchMock.mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url.pathname === "/rest/v1/enrollments") {
        return Promise.resolve(postgrestJson(enrollments));
      }
      if (url.pathname === "/rest/v1/waitlist_entries") {
        return Promise.resolve(postgrestJson(entries));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url.pathname}`));
    });
  }

  it("returns [] for empty input without touching the database", async () => {
    const result = await service.getPlacesForGamers([]);
    expect(result).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("states each enrollment by its current seat and its pause, and each waitlist entry, newest first per gamer", async () => {
    mockBackend(
      [
        {
          id: "enr-1",
          participant_id: "g1",
          product: PRODUCT_CHROME,
          seats: [
            // An earlier seat, ended; the later one is the current seat.
            {
              started_at: "2026-01-01T00:00:00Z",
              ended_at: "2026-02-01T00:00:00Z",
              is_held: false,
              pause_state: NOT_PAUSED,
              seat_placements: [
                {
                  started_at: "2026-01-01T00:00:00Z",
                  ended_at: "2026-02-01T00:00:00Z",
                  group: { name: "Old group", fallback_ordinal: null },
                },
              ],
            },
            {
              started_at: "2026-03-01T00:00:00Z",
              ended_at: null,
              is_held: true,
              pause_state: {
                paused: true,
                overdue: true,
                starts_at: "2026-03-15T00:00:00+00:00",
                first_session_back_at: null,
              },
              seat_placements: [
                {
                  started_at: "2026-03-01T00:00:00Z",
                  ended_at: null,
                  group: { name: "Group A", fallback_ordinal: null },
                },
              ],
            },
          ],
        },
        {
          id: "enr-2",
          participant_id: "g1",
          product: { ...PRODUCT_CHROME, id: "prod-2" },
          seats: [
            {
              started_at: "2025-09-01T00:00:00Z",
              ended_at: "2025-12-01T00:00:00Z",
              is_held: false,
              pause_state: NOT_PAUSED,
              seat_placements: [],
            },
          ],
        },
      ],
      [
        {
          id: "wl-1",
          participant_id: "g1",
          waitlisted_at: "2026-04-01T00:00:00Z",
          product: { ...PRODUCT_CHROME, id: "prod-3" },
        },
      ],
    );

    const result = await service.getPlacesForGamers(["g1", "g2"]);

    const urls = fetchMock.mock.calls.map(([input]) => requestedUrl(input));
    for (const url of urls) {
      expect(url.searchParams.get("participant_id")).toBe("in.(g1,g2)");
    }
    expect(result.map(({ id, state, group, pause }) => ({ id, state, group, pause }))).toEqual([
      { id: "wl-1", state: "waitlisted", group: null, pause: null },
      {
        id: "enr-1",
        state: "seated",
        group: { name: "Group A", fallbackOrdinal: null },
        pause: {
          paused: true,
          overdue: true,
          startsAt: "2026-03-15T00:00:00+00:00",
          firstSessionBackAt: null,
        },
      },
      {
        id: "enr-2",
        state: "ended",
        group: null,
        pause: { paused: false, overdue: false, startsAt: null, firstSessionBackAt: null },
      },
    ]);
  });

  it("throws rather than read a seat's unanswered pause as not paused", async () => {
    // pause_state is NULL for anyone but an admin: on this admin read, a NULL
    // is a broken read, never "not paused".
    mockBackend(
      [
        {
          id: "enr-1",
          participant_id: "g1",
          product: PRODUCT_CHROME,
          seats: [
            {
              started_at: "2026-03-01T00:00:00Z",
              ended_at: null,
              is_held: true,
              pause_state: null,
              seat_placements: [],
            },
          ],
        },
      ],
      [],
    );

    await expect(service.getPlacesForGamers(["g1"])).rejects.toThrow();
  });

  it("carries an unnamed group's placement as a group, never as no placement", async () => {
    // A seated place in a product's only group, unnamed, has a null name — and
    // is placed all the same, so it must not read as waiting for a group.
    mockBackend(
      [
        {
          id: "enr-1",
          participant_id: "g1",
          product: PRODUCT_CHROME,
          seats: [
            {
              started_at: "2026-03-01T00:00:00Z",
              ended_at: null,
              is_held: true,
              pause_state: NOT_PAUSED,
              seat_placements: [
                {
                  started_at: "2026-03-01T00:00:00Z",
                  ended_at: null,
                  group: { name: null, fallback_ordinal: null },
                },
              ],
            },
          ],
        },
        {
          id: "enr-2",
          participant_id: "g1",
          product: { ...PRODUCT_CHROME, id: "prod-2" },
          seats: [
            {
              started_at: "2026-02-01T00:00:00Z",
              ended_at: null,
              is_held: true,
              pause_state: NOT_PAUSED,
              seat_placements: [
                {
                  started_at: "2026-02-01T00:00:00Z",
                  ended_at: null,
                  group: { name: null, fallback_ordinal: 2 },
                },
              ],
            },
          ],
        },
      ],
      [],
    );

    const result = await service.getPlacesForGamers(["g1"]);

    expect(result.map(({ id, group }) => ({ id, group }))).toEqual([
      { id: "enr-1", group: { name: null, fallbackOrdinal: null } },
      { id: "enr-2", group: { name: null, fallbackOrdinal: 2 } },
    ]);
  });

  it("throws when a read errors", async () => {
    fetchMock.mockResolvedValue(postgrestError("boom"));

    await expect(service.getPlacesForGamers(["g1"])).rejects.toThrow();
  });
});

describe("EnrollmentsService.getPauseStatesForSeats", () => {
  let fetchMock: FetchMock;
  let service: EnrollmentsService;

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    service = new EnrollmentsService(createFetchStubbedClient(fetchMock));
  });

  it("reads each seat's pause_state by id, and keys the parsed pause by seat", async () => {
    fetchMock.mockResolvedValue(
      postgrestJson([
        {
          id: "seat-1",
          pause_state: {
            paused: true,
            overdue: false,
            starts_at: "2026-10-16T14:00:00+00:00",
            first_session_back_at: "2026-11-16T14:00:00+00:00",
          },
        },
        { id: "seat-2", pause_state: NOT_PAUSED },
        {
          // A pause only scheduled ahead: not paused now, its start set.
          id: "seat-3",
          pause_state: {
            paused: false,
            overdue: false,
            starts_at: "2026-12-01T14:00:00+00:00",
            first_session_back_at: "2027-01-05T14:00:00+00:00",
          },
        },
      ]),
    );

    const states = await service.getPauseStatesForSeats(["seat-1", "seat-2", "seat-3"]);

    const url = requestedUrl(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe("/rest/v1/seats");
    expect(url.searchParams.get("select")).toBe("id,pause_state");
    expect(url.searchParams.get("id")).toBe("in.(seat-1,seat-2,seat-3)");
    expect(Object.fromEntries(states)).toEqual({
      "seat-1": {
        paused: true,
        overdue: false,
        startsAt: "2026-10-16T14:00:00+00:00",
        firstSessionBackAt: "2026-11-16T14:00:00+00:00",
      },
      "seat-2": { paused: false, overdue: false, startsAt: null, firstSessionBackAt: null },
      "seat-3": {
        paused: false,
        overdue: false,
        startsAt: "2026-12-01T14:00:00+00:00",
        firstSessionBackAt: "2027-01-05T14:00:00+00:00",
      },
    });
  });

  it("throws rather than read a seat's unanswered pause as not paused", async () => {
    fetchMock.mockResolvedValue(postgrestJson([{ id: "seat-1", pause_state: null }]));

    await expect(service.getPauseStatesForSeats(["seat-1"])).rejects.toThrow();
  });

  it("throws when the read errors", async () => {
    fetchMock.mockResolvedValue(postgrestError("boom"));

    await expect(service.getPauseStatesForSeats(["seat-1"])).rejects.toThrow();
  });
});

describe("EnrollmentsService.getMyEnrollments", () => {
  const RPC_PATH = "/rest/v1/rpc/get_my_enrollment_subscription_states";
  const PLAN_PATH = "/rest/v1/rpc/get_my_planned_sessions";

  let fetchMock: FetchMock;
  let service: EnrollmentsService;

  /**
   * Routes the three concurrent backend calls the method makes: the
   * enrollments select, the subscription-state RPC and the planned-sessions
   * RPC (no sessions planned unless a case says otherwise).
   */
  function mockBackend(
    enrollments: unknown[],
    subscriptionStates: { rows: unknown[] } | { errorMessage: string },
    plan: { rows: unknown[] } | { errorMessage: string } = {
      rows: [],
    },
  ) {
    fetchMock.mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url.pathname === RPC_PATH) {
        return Promise.resolve(
          "rows" in subscriptionStates
            ? postgrestJson(subscriptionStates.rows)
            : postgrestError(subscriptionStates.errorMessage),
        );
      }
      if (url.pathname === PLAN_PATH) {
        return Promise.resolve(
          "rows" in plan
            ? postgrestJson(plan.rows)
            : postgrestError(plan.errorMessage),
        );
      }
      if (url.pathname === "/rest/v1/enrollments") {
        return Promise.resolve(postgrestJson(enrollments));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url.pathname}`));
    });
  }

  /** A seat live since January, placed in `group-1` from its start. */
  function liveSeat(id: string) {
    return {
      id,
      customer_id: "user-1",
      started_at: "2026-01-05T10:00:00Z",
      ended_at: null,
      is_held: true,
      // A seat taken free: no booking and no subscription behind it.
      booking: null,
      subscription: null,
      seat_placements: [
        { group_id: "group-1", started_at: "2026-01-05T10:00:00Z", ended_at: null },
      ],
    };
  }

  function rawRow(
    id: string,
    participantFirstName: string,
    seats: unknown[] = [liveSeat(`seat-${id}`)],
    wasSeatedAtASession = false,
  ) {
    return {
      id,
      participant_id: `gamer-${id}`,
      was_seated_at_a_session: wasSeatedAtASession,
      product: {
        id: "prod-1",
        product_type: "consumer_club",
        topic: "minecraft_java",
        timezone: "UTC",
        start_date: "2026-01-05",
        end_date: null,
        delivery_mode: "online",
        voice_room_mode: "sogverse",
        external_voice_url: null,
        product_translations: [],
        schedule_slots: [{ weekday: 0, start_time: "16:00:00", duration_minutes: 90 }],
        location: null,
      },
      participant: { first_name: participantFirstName },
      seats,
    };
  }

  /** The same row on an in-person product, with the site the embed returns. */
  function inPersonRawRow(id: string, participantFirstName: string) {
    const row = rawRow(id, participantFirstName);
    return {
      ...row,
      product: {
        ...row.product,
        delivery_mode: "in_person",
        location: { name: "Kirjasto Oodi", name_i18n: { fi: "Oodi" } },
      },
    };
  }

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    const supabase = createFetchStubbedClient(fetchMock);
    // The method derives the user id from getClaims(); a signature-verified
    // session is out of scope here, so pin the claims on this test's client.
    vi.spyOn(supabase.auth, "getClaims").mockResolvedValue(
      claimsFor("user-1"),
    );
    service = new EnrollmentsService(supabase);
  });

  it("derives the payment-problem flag from past_due rows of the subscription-state RPC", async () => {
    mockBackend([rawRow("e1", "Alex"), rawRow("e2", "Bobby")], {
      rows: [
        {
          enrollment_id: "e1",
          seat_id: "seat-e1",
          status: "past_due",
          current_period_end: null,
          cancel_at: null,
          paused: false,
          payment_problem: true,
          first_session_back_at: null,
        },
      ],
    });

    const result = await service.getMyEnrollments("customer");

    const urls = fetchMock.mock.calls.map(([input]) => requestedUrl(input));
    expect(urls.some((u) => u.pathname === RPC_PATH)).toBe(true);
    // The 'customer' audience keys the select off the seats the user pays for.
    const enrollmentsUrl = urls.find(
      (u) => u.pathname === "/rest/v1/enrollments",
    );
    expect(enrollmentsUrl?.searchParams.get("seats.customer_id")).toBe(
      "eq.user-1",
    );

    const alex = result.find((r) => r.participant.firstName === "Alex");
    const bobby = result.find((r) => r.participant.firstName === "Bobby");
    expect(alex?.paymentProblem).toBe(true);
    expect(alex?.subscriptionEndsAt).toBeNull();
    expect(bobby?.paymentProblem).toBe(false);
    // The live seat's id has to survive the mapping — it's what lets the badge
    // open the portal for the failing subscription's own Stripe customer
    // rather than the parent's default one.
    expect(alex?.enrollmentId).toBe("e1");
    expect(alex?.liveSeatId).toBe("seat-e1");
  });

  it("keys the select off participant_id for the gamer audience, and hands the gamer no payment", async () => {
    mockBackend([rawRow("e1", "Alex")], { rows: [] });

    const result = await service.getMyEnrollments("gamer");

    const enrollmentsUrl = fetchMock.mock.calls
      .map(([input]) => requestedUrl(input))
      .find((u) => u.pathname === "/rest/v1/enrollments");
    expect(enrollmentsUrl?.searchParams.get("participant_id")).toBe("eq.user-1");
    expect(enrollmentsUrl?.searchParams.get("seats.customer_id")).toBeNull();
    expect(result[0].seatPayment).toBeNull();
  });

  it("is one card per enrollment, stated by its current seat, whatever seats came before", async () => {
    // Left and rejoined: the first seat ended in another group, the second is
    // live and placed.
    mockBackend(
      [
        rawRow("e1", "Alex", [
          {
            ...liveSeat("seat-old"),
            started_at: "2025-09-01T10:00:00Z",
            ended_at: "2025-12-01T10:00:00Z",
            is_held: false,
            seat_placements: [
              {
                group_id: "group-old",
                started_at: "2025-09-01T10:00:00Z",
                ended_at: "2025-12-01T10:00:00Z",
              },
            ],
          },
          {
            ...liveSeat("seat-new"),
            started_at: "2026-01-05T10:00:00Z",
            seat_placements: [
              { group_id: "group-1", started_at: "2026-01-12T10:00:00Z", ended_at: null },
            ],
          },
        ]),
      ],
      { rows: [] },
    );

    const result = await service.getMyEnrollments("customer");

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      enrollmentId: "e1",
      liveSeatId: "seat-new",
      groupId: "group-1",
      seatStartedAt: new Date("2026-01-05T10:00:00Z"),
      placedAt: new Date("2026-01-12T10:00:00Z"),
      endedAt: null,
      seatPayment: "none",
    });
  });

  /** An enrollment whose one seat, placed in `group-1`, ended in March. */
  function finishedRow(id: string, firstName: string, wasSeatedAtASession: boolean) {
    return rawRow(
      id,
      firstName,
      [
        {
          ...liveSeat(`seat-${id}`),
          ended_at: "2026-03-01T10:00:00Z",
          is_held: false,
          seat_placements: [
            {
              group_id: "group-1",
              started_at: "2026-01-05T10:00:00Z",
              ended_at: "2026-03-01T10:00:00Z",
            },
          ],
        },
      ],
      wasSeatedAtASession,
    );
  }

  it("draws a finished enrollment from its last seat, keeping the group that seat ended in", async () => {
    mockBackend([finishedRow("e1", "Alex", true)], { rows: [] });

    const [row] = await service.getMyEnrollments("customer");

    expect(row).toMatchObject({
      liveSeatId: null,
      groupId: "group-1",
      endedAt: new Date("2026-03-01T10:00:00Z"),
    });
  });

  it("selects whether each enrollment was seated at a session, the database's answer", async () => {
    mockBackend([], { rows: [] });

    await service.getMyEnrollments("customer");

    const enrollmentsUrl = fetchMock.mock.calls
      .map(([input]) => requestedUrl(input))
      .find((u) => u.pathname === "/rest/v1/enrollments");
    expect(enrollmentsUrl?.searchParams.get("select")).toMatch(/\bwas_seated_at_a_session\b/);
  });

  it("keeps a card that holds no seat only when its participant was seated at a session", async () => {
    // Demoted after sitting sessions, and given up before the first one.
    mockBackend([finishedRow("e1", "Alex", true), finishedRow("e2", "Bobby", false)], {
      rows: [],
    });

    const result = await service.getMyEnrollments("customer");

    expect(result.map((row) => row.enrollmentId)).toEqual(["e1"]);
  });

  it("keeps a card while its seat holds its place, before any session has been sat", async () => {
    mockBackend([rawRow("e1", "Alex", undefined, false)], { rows: [] });

    const result = await service.getMyEnrollments("gamer");

    expect(result.map((row) => row.enrollmentId)).toEqual(["e1"]);
    expect(result[0].liveSeatId).toBe("seat-e1");
  });

  it("refuses a read that answered nothing about a card holding no seat", async () => {
    const row = { ...finishedRow("e1", "Alex", true), was_seated_at_a_session: null };
    mockBackend([row], { rows: [] });

    await expect(service.getMyEnrollments("customer")).rejects.toThrow();
  });

  it("leaves a live seat nobody has placed unassigned", async () => {
    mockBackend(
      [rawRow("e1", "Alex", [{ ...liveSeat("seat-1"), seat_placements: [] }])],
      { rows: [] },
    );

    const [row] = await service.getMyEnrollments("customer");

    expect(row.groupId).toBeNull();
    expect(row.placedAt).toBeNull();
  });

  it("derives subscriptionEndsAt from canceling rows (and never flags them as a payment problem)", async () => {
    mockBackend([rawRow("e1", "Alex")], {
      rows: [
        {
          enrollment_id: "e1",
          seat_id: "seat-e1",
          status: "canceling",
          current_period_end: "2026-06-30T20:59:59.999Z",
          cancel_at: "2026-06-30T20:59:59.999Z",
          paused: false,
          payment_problem: false,
          first_session_back_at: null,
        },
      ],
    });

    const result = await service.getMyEnrollments("customer");

    expect(result[0].paymentProblem).toBe(false);
    expect(result[0].subscriptionEndsAt).toEqual(
      new Date("2026-06-30T20:59:59.999Z"),
    );
  });

  it("takes subscriptionEndsAt from cancel_at when staff set an end past the period end", async () => {
    mockBackend([rawRow("e1", "Alex")], {
      rows: [
        {
          enrollment_id: "e1",
          seat_id: "seat-e1",
          status: "canceling",
          current_period_end: "2026-06-30T20:59:59.999Z",
          cancel_at: "2026-08-31T20:59:59.999Z",
          paused: false,
          payment_problem: false,
          first_session_back_at: null,
        },
      ],
    });

    const result = await service.getMyEnrollments("customer");

    expect(result[0].subscriptionEndsAt).toEqual(
      new Date("2026-08-31T20:59:59.999Z"),
    );
  });

  it("throws on a canceling row with no cancel_at, which the table's CHECK refuses", async () => {
    mockBackend([rawRow("e1", "Alex")], {
      rows: [
        {
          enrollment_id: "e1",
          seat_id: "seat-e1",
          status: "canceling",
          current_period_end: "2026-06-30T20:59:59.999Z",
          cancel_at: null,
          paused: false,
          payment_problem: false,
          first_session_back_at: null,
        },
      ],
    });

    await expect(service.getMyEnrollments("customer")).rejects.toThrow(
      "A canceling subscription has no cancel_at",
    );
  });

  it("degrades to no signals (and does not throw) when the RPC errors", async () => {
    mockBackend([rawRow("e1", "Alex")], { errorMessage: "boom" });

    const result = await service.getMyEnrollments("customer");

    expect(result[0].paymentProblem).toBe(false);
    expect(result[0].subscriptionEndsAt).toBeNull();
    expectLogged("error", "[getMyEnrollments] subscription-state signals failed: { message: 'boom'");
  });

  /** One `get_my_planned_sessions` row, as PostgREST renders it. */
  function planRow(enrollmentId: string, date: string, cancelled = false) {
    return {
      enrollment_id: enrollmentId,
      session_date: date,
      starts_at: `${date}T17:00:00+00:00`,
      ends_at: `${date}T18:30:00+00:00`,
      cancelled,
      paused: false,
    };
  }

  it("hands each enrollment its own planned sessions, with their cancellations", async () => {
    mockBackend([rawRow("e1", "Alex"), rawRow("e2", "Bobby")], { rows: [] }, {
      rows: [
        planRow("e1", "2026-10-13", true),
        planRow("e1", "2026-10-20"),
        // An enrollment the caller is party to in the other role: the read
        // answers for it, and no row of this audience picks it up.
        planRow("e9", "2026-10-13"),
      ],
    });

    const result = await service.getMyEnrollments("customer");

    const alex = result.find((r) => r.enrollmentId === "e1");
    const bobby = result.find((r) => r.enrollmentId === "e2");
    expect(alex?.plan).toEqual([
      {
        date: "2026-10-13",
        startsAt: new Date("2026-10-13T17:00:00Z"),
        endsAt: new Date("2026-10-13T18:30:00Z"),
        cancelled: true,
        paused: false,
      },
      {
        date: "2026-10-20",
        startsAt: new Date("2026-10-20T17:00:00Z"),
        endsAt: new Date("2026-10-20T18:30:00Z"),
        cancelled: false,
        paused: false,
      },
    ]);
    expect(bobby?.plan).toEqual([]);
  });

  it("marks a paused card with its first session back, and an overdue pause as a payment problem", async () => {
    mockBackend([rawRow("e1", "Alex"), rawRow("e2", "Bobby")], {
      rows: [
        {
          enrollment_id: "e1",
          seat_id: "seat-e1",
          // A paused subscription is stored active.
          status: "active",
          current_period_end: null,
          cancel_at: null,
          paused: true,
          payment_problem: false,
          first_session_back_at: "2027-03-01T17:00:00+00:00",
        },
        {
          enrollment_id: "e2",
          seat_id: "seat-e2",
          status: "active",
          current_period_end: null,
          cancel_at: null,
          paused: true,
          payment_problem: true,
          first_session_back_at: null,
        },
      ],
    });

    const result = await service.getMyEnrollments("customer");

    const alex = result.find((r) => r.enrollmentId === "e1");
    const bobby = result.find((r) => r.enrollmentId === "e2");
    expect(alex).toMatchObject({
      paused: true,
      paymentProblem: false,
      firstSessionBackAt: new Date("2027-03-01T17:00:00Z"),
      subscriptionEndsAt: null,
    });
    expect(bobby).toMatchObject({
      paused: true,
      paymentProblem: true,
      firstSessionBackAt: null,
    });
  });

  // Unlike the badges, the plan is what every card's session comes from: an
  // empty one would tell a family nothing is ahead of them.
  it("throws when the planned-sessions read errors", async () => {
    mockBackend([rawRow("e1", "Alex")], { rows: [] }, { errorMessage: "boom" });

    await expect(service.getMyEnrollments("customer")).rejects.toThrow();
  });

  // A family learns only that a date is cancelled; a reason riding along
  // fails the parse rather than reaching the card.
  it("refuses a plan row carrying anything beyond the session and its flag", async () => {
    mockBackend([rawRow("e1", "Alex")], { rows: [] }, {
      rows: [{ ...planRow("e1", "2026-10-13", true), reason: "Holiday" }],
    });

    await expect(service.getMyEnrollments("customer")).rejects.toThrow();
  });

  it("carries the site on an in-person product, raw for the viewer's locale", async () => {
    mockBackend([inPersonRawRow("e1", "Alex")], { rows: [] });

    const result = await service.getMyEnrollments("customer");

    // Unresolved on purpose: resolving here would put the viewer's locale in
    // the query cache key, so switching language would refetch a row whose only
    // locale-dependent part is a string lookup.
    expect(result[0].product.site).toEqual({
      name: "Kirjasto Oodi",
      name_i18n: { fi: "Oodi" },
    });
  });

  it("keeps the site on a hybrid product, whose gamers attend it", async () => {
    const hybrid = inPersonRawRow("e1", "Alex");
    hybrid.product.delivery_mode = "hybrid";

    mockBackend([hybrid], { rows: [] });

    const result = await service.getMyEnrollments("customer");

    expect(result[0].product.site).toEqual({
      name: "Kirjasto Oodi",
      name_i18n: { fi: "Oodi" },
    });
  });

  it("drops the site on an online product even when a location row comes back", async () => {
    // The gate is the delivery mode, not "did the join find a row" — an online
    // municipality club carries a `location_id` for the municipality that
    // commissioned it, which is an administrative fact and not a building
    // anybody travels to.
    const remoteWithLocation = inPersonRawRow("e1", "Alex");
    remoteWithLocation.product.delivery_mode = "online";

    mockBackend([remoteWithLocation], { rows: [] });

    const result = await service.getMyEnrollments("customer");

    expect(result[0].product.site).toBeNull();
  });
});

describe("EnrollmentsService.getMyWaitlistEntries", () => {
  const RPC_PATH = "/rest/v1/rpc/get_my_waitlist_positions";

  let fetchMock: FetchMock;
  let service: EnrollmentsService;

  const PLAN_PATH = "/rest/v1/rpc/planned_session_dates";

  /**
   * Routes the two concurrent calls, the entries select and the position RPC,
   * and the plan read a dated entry makes after them.
   */
  function mockBackend(
    entries: unknown[],
    positions: { rows: unknown[] } | { errorMessage: string },
    plan: unknown[] = [],
  ) {
    fetchMock.mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url.pathname === PLAN_PATH) {
        return Promise.resolve(postgrestJson(plan));
      }
      if (url.pathname === RPC_PATH) {
        return Promise.resolve(
          "rows" in positions
            ? postgrestJson(positions.rows)
            : postgrestError(positions.errorMessage),
        );
      }
      if (url.pathname === "/rest/v1/waitlist_entries") {
        return Promise.resolve(postgrestJson(entries));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url.pathname}`));
    });
  }

  /**
   * The waitlist select's row, carrying the product shell a queue place needs
   * as a card in the same list as every enrollment: the type eyebrow, the
   * slots and the zone they are wall-clock times in, and the date bounds a
   * dated run's schedule sentence needs. What is deliberately absent is
   * everything only a *seat* produces — no group, no subscription state, no
   * site.
   */
  function rawRow(id: string, participantFirstName: string) {
    return {
      id,
      participant_id: `gamer-${id}`,
      session_date: null as string | null,
      seat_offer_sent_at: null,
      seat_offer_deadline: null,
      product: {
        id: `product-${id}`,
        product_type: "consumer_club",
        topic: "minecraft_java",
        timezone: "Europe/Helsinki",
        start_date: "2026-01-12",
        end_date: null,
        delivery_mode: "online",
        voice_room_mode: "sogverse",
        external_voice_url: null,
        product_translations: [{ locale: "en", name: `Club ${id}` }],
        schedule_slots: [
          { weekday: 1, start_time: "17:00:00", duration_minutes: 90 },
        ],
      },
      participant: { first_name: participantFirstName },
    };
  }

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    const supabase = createFetchStubbedClient(fetchMock);
    vi.spyOn(supabase.auth, "getClaims").mockResolvedValue(claimsFor("user-1"));
    service = new EnrollmentsService(supabase);
  });

  it("joins each waitlist entry to its live position, keyed off the customer column", async () => {
    mockBackend([rawRow("w1", "Alex"), rawRow("w2", "Bobby")], {
      rows: [
        { waitlist_entry_id: "w1", waitlist_position: 3 },
        { waitlist_entry_id: "w2", waitlist_position: 1 },
      ],
    });

    const result = await service.getMyWaitlistEntries("customer");

    const urls = fetchMock.mock.calls.map(([input]) => requestedUrl(input));
    expect(urls.some((u) => u.pathname === RPC_PATH)).toBe(true);
    const selectUrl = urls.find(
      (u) => u.pathname === "/rest/v1/waitlist_entries",
    );
    expect(selectUrl?.searchParams.get("customer_id")).toBe("eq.user-1");
    // Oldest wait first, so the cards' order is stable across refetches.
    expect(selectUrl?.searchParams.get("order")).toBe(
      "waitlisted_at.asc,id.asc",
    );

    expect(result).toMatchObject([
      {
        waitlistEntryId: "w1",
        participant: { id: "gamer-w1", firstName: "Alex" },
        product: {
          type: "consumer_club",
          timezone: "Europe/Helsinki",
          startDate: "2026-01-12",
          endDate: null,
          deliveryMode: "online",
          translations: [{ locale: "en", name: "Club w1" }],
        },
        slots: [{ weekday: 1, startTime: "17:00:00", durationMinutes: 90 }],
        position: 3,
        seatOfferSentAt: null,
        seatOfferDeadline: null,
      },
      { waitlistEntryId: "w2", position: 1 },
    ]);
    // Nothing only a seat produces reaches a place in line.
    expect(result[0]).not.toHaveProperty("groupId");
    expect(result[0].product).not.toHaveProperty("site");
    // An undated entry waits for no session, so the plan is never read.
    expect(result[0]).toMatchObject({ sessionDate: null, plan: [] });
    expect(urls.some((u) => u.pathname === PLAN_PATH)).toBe(false);
  });

  it("reads a dated entry's session from the plan for its date", async () => {
    const dated = {
      ...rawRow("w1", "Alex"),
      session_date: "2026-12-19",
      product: { ...rawRow("w1", "Alex").product, product_type: "trial" },
    };
    mockBackend(
      [dated],
      { rows: [{ waitlist_entry_id: "w1", waitlist_position: 2 }] },
      [
        {
          session_date: "2026-12-19",
          starts_at: "2026-12-19T15:00:00+00:00",
          ends_at: "2026-12-19T16:00:00+00:00",
          holiday_break_id: null,
        },
      ],
    );

    const [row] = await service.getMyWaitlistEntries("customer");

    const planCall = fetchMock.mock.calls.find(
      ([input]) => requestedUrl(input).pathname === PLAN_PATH,
    );
    expect(JSON.parse(String(planCall?.[1]?.body))).toEqual({
      p_product_id: "product-w1",
      p_from: "2026-12-19",
      p_to: "2026-12-19",
    });
    expect(row.sessionDate).toBe("2026-12-19");
    expect(row.plan).toEqual([
      {
        date: "2026-12-19",
        startsAt: new Date("2026-12-19T15:00:00Z"),
        endsAt: new Date("2026-12-19T16:00:00Z"),
        cancelled: false,
      },
    ]);
  });

  it("keys the select off participant_id for the gamer audience", async () => {
    mockBackend([rawRow("w1", "Alex")], {
      rows: [{ waitlist_entry_id: "w1", waitlist_position: 1 }],
    });

    await service.getMyWaitlistEntries("gamer");

    const selectUrl = fetchMock.mock.calls
      .map(([input]) => requestedUrl(input))
      .find((u) => u.pathname === "/rest/v1/waitlist_entries");
    expect(selectUrl?.searchParams.get("participant_id")).toBe("eq.user-1");
    expect(selectUrl?.searchParams.get("customer_id")).toBeNull();
  });

  it("drops an entry the position RPC no longer ranks (a promotion landing mid-read)", async () => {
    // The two calls run concurrently, so the select can still return an entry
    // after the RPC has stopped ranking it. That family now holds a seat; a
    // card at a fabricated position would be worse than no card.
    mockBackend([rawRow("w1", "Alex"), rawRow("w2", "Bobby")], {
      rows: [{ waitlist_entry_id: "w2", waitlist_position: 1 }],
    });

    const result = await service.getMyWaitlistEntries("customer");

    expect(result.map((r) => r.waitlistEntryId)).toEqual(["w2"]);
  });

  it("throws rather than degrading when the position RPC fails", async () => {
    // Unlike the enrollment read's badge signals, the position IS the card —
    // there is no reduced-but-honest card to fall back to.
    mockBackend([rawRow("w1", "Alex")], { errorMessage: "boom" });

    await expect(service.getMyWaitlistEntries("customer")).rejects.toThrow();
  });

  it("returns [] without touching the database when there is no session", async () => {
    const supabase = createFetchStubbedClient(fetchMock);
    vi.spyOn(supabase.auth, "getClaims").mockResolvedValue({
      data: null,
      error: null,
    });
    const anonymous = new EnrollmentsService(supabase);

    expect(await anonymous.getMyWaitlistEntries("customer")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("EnrollmentsService.getConfirmation", () => {
  let fetchMock: FetchMock;
  let service: EnrollmentsService;

  /** Answers the seat read and the waitlist entry read by table. */
  function mockBackend(seat: unknown, entry: unknown) {
    fetchMock.mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url.pathname === "/rest/v1/seats") {
        return Promise.resolve(postgrestJson(seat));
      }
      if (url.pathname === "/rest/v1/waitlist_entries") {
        return Promise.resolve(postgrestJson(entry));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url.pathname}`));
    });
  }

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    service = new EnrollmentsService(createFetchStubbedClient(fetchMock));
  });

  it("confirms a live seat by its id", async () => {
    mockBackend(
      {
        id: "seat-1",
        product_id: "prod-1",
        participant_id: "g1",
        customer_id: "c1",
        is_held: true,
        enrollment: { participant: { first_name: "Aino" } },
      },
      null,
    );

    expect(await service.getConfirmation("seat-1")).toEqual({
      status: "active",
      seatId: "seat-1",
      productId: "prod-1",
      customerId: "c1",
      participantName: "Aino",
      isSelfSeat: false,
    });
  });

  it("confirms a place in line by the waitlist entry's id", async () => {
    mockBackend(null, {
      id: "wl-1",
      product_id: "prod-1",
      participant_id: "c1",
      customer_id: "c1",
      participant: { first_name: "Maria" },
    });

    expect(await service.getConfirmation("wl-1")).toEqual({
      status: "waitlisted",
      waitlistEntryId: "wl-1",
      productId: "prod-1",
      customerId: "c1",
      participantName: "Maria",
      isSelfSeat: true,
    });
  });

  it("reads an ended seat as nothing to confirm", async () => {
    mockBackend(
      {
        id: "seat-1",
        product_id: "prod-1",
        participant_id: "g1",
        customer_id: "c1",
        is_held: false,
        enrollment: { participant: { first_name: "Aino" } },
      },
      null,
    );

    expect(await service.getConfirmation("seat-1")).toBeNull();
  });
});
