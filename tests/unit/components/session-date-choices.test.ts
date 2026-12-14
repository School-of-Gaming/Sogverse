import { describe, expect, it } from "vitest";
import { sessionSeatCounts } from "@/services/groups/groups.contracts";
import {
  carriedSessionDate,
  defaultSessionDate,
  initialSessionDate,
  isDateRefusal,
  returnPathWithDate,
  selectedSessionDate,
  sessionDateAction,
  sessionDateChoices,
} from "@/components/public/products/session-date-choices";
import {
  TRIAL_BOOKING_REFUSAL_CODES,
  TRIAL_WAITLIST_REFUSAL_CODES,
} from "@/services/enrollments/trial-booking-refusal";

/**
 * The rows as `get_session_seat_counts` answers them, through the contract the
 * page parses them with, so the module is fed exactly what it gets live.
 */
function rows(
  ...dates: { date: string; held: number; cancelled?: boolean }[]
) {
  return sessionSeatCounts.parse(
    dates.map(({ date, held, cancelled = false }) => ({
      session_date: date,
      starts_at: `${date}T14:00:00+00:00`,
      ends_at: `${date}T15:30:00+00:00`,
      held_count: held,
      waitlist_count: 0,
      cancelled,
    })),
  );
}

const CAPPED = { seatCount: 4, waitlistEnabled: true };

describe("which dates a family is offered", () => {
  it("lists every date the read gives, soonest first, less the cancelled ones", () => {
    const choices = sessionDateChoices(
      rows(
        { date: "2026-01-12", held: 0 },
        { date: "2026-01-19", held: 0, cancelled: true },
        { date: "2026-01-26", held: 0 },
      ),
      CAPPED,
    );
    expect(choices.map(({ date }) => date)).toEqual(["2026-01-12", "2026-01-26"]);
    expect(choices[0].startsAt).toEqual(new Date("2026-01-12T14:00:00Z"));
  });

  it("reads each date's room against the per-date cap", () => {
    const choices = sessionDateChoices(
      rows(
        { date: "2026-01-12", held: 1 },
        { date: "2026-01-19", held: 4 },
        // A paid cap is soft, so a date can hold more than it allows.
        { date: "2026-01-26", held: 6 },
      ),
      CAPPED,
    );
    expect(choices.map(({ availability, seats }) => [availability, seats])).toEqual([
      ["room", { seatCount: 4, seatsLeft: 3 }],
      ["waitlist", { seatCount: 4, seatsLeft: 0 }],
      ["waitlist", { seatCount: 4, seatsLeft: 0 }],
    ]);
  });

  it("offers a full date as full when the product keeps no waitlist", () => {
    const [choice] = sessionDateChoices(rows({ date: "2026-01-12", held: 4 }), {
      seatCount: 4,
      waitlistEnabled: false,
    });
    expect(choice.availability).toBe("full");
  });

  it("always has room with no cap, and counts no places", () => {
    const [choice] = sessionDateChoices(rows({ date: "2026-01-12", held: 40 }), {
      seatCount: null,
      waitlistEnabled: false,
    });
    expect(choice).toMatchObject({ availability: "room", seats: null });
  });
});

describe("the date picked for the parent", () => {
  it("is the soonest with room", () => {
    const choices = sessionDateChoices(
      rows(
        { date: "2026-01-12", held: 4 },
        { date: "2026-01-19", held: 2 },
        { date: "2026-01-26", held: 0 },
      ),
      CAPPED,
    );
    expect(defaultSessionDate(choices)).toBe("2026-01-19");
  });

  it("is none when every date is full, so the parent chooses a line to join", () => {
    const choices = sessionDateChoices(rows({ date: "2026-01-12", held: 4 }), CAPPED);
    expect(defaultSessionDate(choices)).toBeNull();
  });

  it("is none with no dates at all", () => {
    expect(defaultSessionDate([])).toBeNull();
  });
});

describe("a date carried through signing in", () => {
  it("rides on the page's return path, and is read back off its URL", () => {
    const back = returnPathWithDate("/fi/kauppa/abc-123", "2026-01-19");
    expect(back).toBe("/fi/kauppa/abc-123?date=2026-01-19");
    const params = Object.fromEntries(new URL(back, "https://x.invalid").searchParams);
    expect(carriedSessionDate(params)).toBe("2026-01-19");
  });

  it("leaves the return path bare with nothing picked", () => {
    expect(returnPathWithDate("/shop/abc-123", null)).toBe("/shop/abc-123");
    expect(carriedSessionDate({})).toBeNull();
  });

  it("is picked on arrival while it is still listed, ahead of the soonest with room", () => {
    const choices = sessionDateChoices(
      rows({ date: "2026-01-12", held: 0 }, { date: "2026-01-19", held: 0 }),
      CAPPED,
    );
    expect(initialSessionDate(choices, "2026-01-19")).toBe("2026-01-19");
  });

  it("is picked on arrival when it is full and its waitlist is open", () => {
    const choices = sessionDateChoices(
      rows({ date: "2026-01-12", held: 0 }, { date: "2026-01-19", held: 4 }),
      CAPPED,
    );
    expect(initialSessionDate(choices, "2026-01-19")).toBe("2026-01-19");
  });

  it("is ignored when it is no longer listed, or cannot be picked, for the soonest with room", () => {
    const choices = sessionDateChoices(
      rows({ date: "2026-01-12", held: 4 }, { date: "2026-01-19", held: 0 }),
      { seatCount: 4, waitlistEnabled: false },
    );
    expect(initialSessionDate(choices, "2026-02-02")).toBe("2026-01-19");
    expect(initialSessionDate(choices, "2026-01-12")).toBe("2026-01-19");
    expect(initialSessionDate(choices, "not-a-date")).toBe("2026-01-19");
    expect(initialSessionDate(choices, null)).toBe("2026-01-19");
  });
});

describe("the pick, as it can still be acted on", () => {
  const choices = sessionDateChoices(
    rows(
      { date: "2026-01-12", held: 1 },
      { date: "2026-01-19", held: 4 },
    ),
    CAPPED,
  );

  it("books a date with room", () => {
    const choice = selectedSessionDate(choices, "2026-01-12");
    expect(choice?.date).toBe("2026-01-12");
    expect(sessionDateAction(choice)).toBe("book");
  });

  it("joins a full date's own waitlist", () => {
    const choice = selectedSessionDate(choices, "2026-01-19");
    expect(choice?.date).toBe("2026-01-19");
    expect(sessionDateAction(choice)).toBe("waitlist");
  });

  it("lapses when the date leaves the list, rather than moving to another", () => {
    expect(selectedSessionDate(choices, "2026-01-05")).toBeNull();
    expect(sessionDateAction(null)).toBeNull();
  });

  it("lapses when the date fills with no line to join", () => {
    const closed = sessionDateChoices(rows({ date: "2026-01-12", held: 4 }), {
      seatCount: 4,
      waitlistEnabled: false,
    });
    expect(selectedSessionDate(closed, "2026-01-12")).toBeNull();
  });

  it("is none before anything is picked", () => {
    expect(selectedSessionDate(choices, null)).toBeNull();
  });
});

describe("which refusals are about the date", () => {
  it("puts the date's own refusals beside the dates and the gamer's by the button", () => {
    const { alreadyAttended, alreadyBooked, previousSessionUnmarked, ...dateCodes } =
      TRIAL_BOOKING_REFUSAL_CODES;
    for (const code of Object.values(dateCodes)) {
      expect(isDateRefusal(code), code).toBe(true);
    }
    for (const code of [alreadyAttended, alreadyBooked, previousSessionUnmarked]) {
      expect(isDateRefusal(code), code).toBe(false);
    }
    expect(isDateRefusal(TRIAL_WAITLIST_REFUSAL_CODES.sessionHasRoom)).toBe(true);
    expect(
      isDateRefusal(TRIAL_WAITLIST_REFUSAL_CODES.waitingForAnotherSession),
    ).toBe(false);
  });
});
