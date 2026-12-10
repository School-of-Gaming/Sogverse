import { describe, it, expect } from "vitest";
import {
  deriveRegistrationState,
  registrationCtaKind,
  type RegistrationStateInputs,
} from "@/components/public/products/derive-registration-state";

// Test fixtures only need the columns the deriver reads. Default to a consumer
// club whose term is under way, with registration already open and no caps, so
// each test only has to override the columns it cares about. Its booking window
// closes, as a club's does, at the local midnight after its end date
// (Helsinki is UTC+2 on 1 January).
function product(
  over: Partial<RegistrationStateInputs>,
): RegistrationStateInputs {
  return {
    start_date: "2026-04-01",
    end_date: "2026-12-31",
    timezone: "Europe/Helsinki",
    registration_opens_at: "2026-01-01T00:00:00Z",
    seat_count: null,
    waitlist_enabled: false,
    booking_closes_at: "2026-12-31T22:00:00Z",
    ...over,
  };
}

const NOW = new Date("2026-04-29T12:00:00Z");

// An 18:00–20:00 Helsinki event on 2026-04-29. Helsinki is UTC+3 in April, so
// its session ends at 17:00Z, which is when the database closes its booking
// window. Every `now` below is written as an explicit UTC instant so the
// assertions don't depend on the machine's zone.
const EVENT_DATE = "2026-04-29";
const EVENT_CLOSES_AT = "2026-04-29T17:00:00Z";

function event(over: Partial<RegistrationStateInputs> = {}) {
  return product({
    start_date: EVENT_DATE,
    end_date: EVENT_DATE,
    booking_closes_at: EVENT_CLOSES_AT,
    ...over,
  });
}

// A two-week camp whose last session, on 2026-05-08, ends at 14:00 Helsinki.
function camp(over: Partial<RegistrationStateInputs> = {}) {
  return product({
    start_date: "2026-04-27",
    end_date: "2026-05-08",
    booking_closes_at: "2026-05-08T11:00:00Z",
    ...over,
  });
}

describe("deriveRegistrationState", () => {
  it("ended → completed product (end_date in past)", () => {
    const state = deriveRegistrationState({
      product: product({
        start_date: "2026-01-01",
        end_date: "2026-02-01",
      }),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("ended");
  });

  it("ended → effectiveStatus rolls running into completed once end_date passes", () => {
    const state = deriveRegistrationState({
      product: product({
        start_date: "2026-01-01",
        end_date: "2026-02-01",
      }),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("ended");
  });

  it("closed_pre → registration_opens_at in future", () => {
    const state = deriveRegistrationState({
      product: product({
        registration_opens_at: "2026-05-15T00:00:00Z",
      }),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("closed_pre");
    if (state.kind === "closed_pre") {
      expect(state.opensAt).toBe("2026-05-15T00:00:00Z");
    }
  });

  it("closed_pre carries the seat trio, honestly reduced by comped places", () => {
    // Seat counts are live whatever the registration window is doing: an admin
    // can place someone before the doors open, and the pre-open bar has to say
    // so. 15 seats, 2 already placed → 13 left, before anyone can register.
    const state = deriveRegistrationState({
      product: product({
        registration_opens_at: "2026-05-15T00:00:00Z",
        seat_count: 15,
        waitlist_enabled: true,
      }),
      now: NOW,
      participationsCount: 2,
    });
    expect(state.kind).toBe("closed_pre");
    if (state.kind === "closed_pre") {
      expect(state.seatCount).toBe(15);
      expect(state.seatsLeft).toBe(13);
      expect(state.waitlistEnabled).toBe(true);
    }
  });

  it("closed_pre on an uncapped product reports no capacity at all", () => {
    const state = deriveRegistrationState({
      product: product({
        registration_opens_at: "2026-05-15T00:00:00Z",
        seat_count: null,
      }),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("closed_pre");
    if (state.kind === "closed_pre") {
      expect(state.seatCount).toBeNull();
      expect(state.seatsLeft).toBeNull();
    }
  });

  it("the seat trio is identical either side of the moment registration opens", () => {
    // The layout guarantee, stated as data. The panel renders one seat bar for
    // both states, and the variant swap rides the 30-second clock — so if these
    // two disagreed, the bar would change (or appear) under a cursor already on
    // the CTA. Same row, same count, one second either side of the drop.
    const row = product({
      registration_opens_at: "2026-04-29T12:00:00Z",
      seat_count: 15,
      waitlist_enabled: true,
    });
    const before = deriveRegistrationState({
      product: row,
      now: new Date("2026-04-29T11:59:59Z"),
      participationsCount: 2,
    });
    const after = deriveRegistrationState({
      product: row,
      now: new Date("2026-04-29T12:00:00Z"),
      participationsCount: 2,
    });
    expect(before.kind).toBe("closed_pre");
    expect(after.kind).toBe("open");
    const trio = (s: typeof before) =>
      s.kind === "closed_pre" || s.kind === "open"
        ? {
            seatCount: s.seatCount,
            seatsLeft: s.seatsLeft,
            waitlistEnabled: s.waitlistEnabled,
          }
        : null;
    expect(trio(before)).toEqual(trio(after));
    expect(trio(before)).toEqual({
      seatCount: 15,
      seatsLeft: 13,
      waitlistEnabled: true,
    });
  });

  it("a camp under way still takes signups", () => {
    // NOW is the Wednesday of the camp's first week: it started on Monday, and
    // its last session is a week and a half away.
    const state = deriveRegistrationState({
      product: camp(),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("open");
  });

  it("a camp under way is full as its seats say", () => {
    const withWaitlist = deriveRegistrationState({
      product: camp({ seat_count: 12, waitlist_enabled: true }),
      now: NOW,
      participationsCount: 12,
    });
    expect(withWaitlist.kind).toBe("full_waitlist");
    const without = deriveRegistrationState({
      product: camp({ seat_count: 12, waitlist_enabled: false }),
      now: NOW,
      participationsCount: 12,
    });
    expect(without.kind).toBe("full_closed");
  });

  it("closed_post → a camp at exactly its booking_closes_at", () => {
    // The boundary is inclusive: the server refuses at the instant itself.
    const state = deriveRegistrationState({
      product: camp(),
      now: new Date("2026-05-08T11:00:00Z"),
      participationsCount: 0,
    });
    expect(state).toEqual({ kind: "closed_post" });
  });

  it("closed_post → a camp after its last session, before its day is out", () => {
    const state = deriveRegistrationState({
      product: camp(),
      now: new Date("2026-05-08T15:00:00Z"),
      participationsCount: 0,
    });
    expect(state).toEqual({ kind: "closed_post" });
  });

  it("event stays open on its own day before the session starts", () => {
    // 09:00Z = 12:00 Helsinki, six hours before the 18:00 doors.
    const state = deriveRegistrationState({
      product: event(),
      now: new Date("2026-04-29T09:00:00Z"),
      participationsCount: 0,
    });
    expect(state.kind).toBe("open");
  });

  it("event stays open while the session is running", () => {
    // 16:00Z = 19:00 Helsinki — one hour into an 18:00–20:00 event.
    const state = deriveRegistrationState({
      product: event(),
      now: new Date("2026-04-29T16:00:00Z"),
      participationsCount: 0,
    });
    expect(state.kind).toBe("open");
  });

  it("a full event during its window is full_closed, not open", () => {
    const state = deriveRegistrationState({
      product: event({ seat_count: 10, waitlist_enabled: false }),
      now: new Date("2026-04-29T16:00:00Z"),
      participationsCount: 10,
    });
    expect(state.kind).toBe("full_closed");
  });

  it("a full event during its window offers the waitlist when enabled", () => {
    const state = deriveRegistrationState({
      product: event({ seat_count: 10, waitlist_enabled: true }),
      now: new Date("2026-04-29T16:00:00Z"),
      participationsCount: 10,
    });
    expect(state.kind).toBe("full_waitlist");
  });

  it("closed_post → an event one millisecond before its close is still open", () => {
    const state = deriveRegistrationState({
      product: event(),
      now: new Date(new Date(EVENT_CLOSES_AT).getTime() - 1),
      participationsCount: 0,
    });
    expect(state.kind).toBe("open");
  });

  it("closed_post → an event at exactly its booking_closes_at", () => {
    const state = deriveRegistrationState({
      product: event(),
      now: new Date(EVENT_CLOSES_AT),
      participationsCount: 0,
    });
    expect(state).toEqual({ kind: "closed_post" });
  });

  it("closed_post → an event after it ends, still on its own day", () => {
    // 20:00Z = 23:00 Helsinki — the event is over but end_date hasn't passed
    // locally, so effectiveStatus is still `running` (not `completed`).
    const state = deriveRegistrationState({
      product: event(),
      now: new Date("2026-04-29T20:00:00Z"),
      participationsCount: 0,
    });
    expect(state).toEqual({ kind: "closed_post" });
  });

  it("closed_post wins over full: a closed window has no waitlist to offer", () => {
    const state = deriveRegistrationState({
      product: event({ seat_count: 10, waitlist_enabled: true }),
      now: new Date("2026-04-29T20:00:00Z"),
      participationsCount: 10,
    });
    expect(state).toEqual({ kind: "closed_post" });
  });

  it("closed_post wins over closed_pre: a window that closed before it opened stays closed", () => {
    const state = deriveRegistrationState({
      product: event({ registration_opens_at: "2026-04-30T00:00:00Z" }),
      now: new Date("2026-04-29T20:00:00Z"),
      participationsCount: 0,
    });
    expect(state).toEqual({ kind: "closed_post" });
  });

  it("ended wins over closed_post once the end date is over locally", () => {
    // An event whose session runs past local midnight closes at its end, at
    // 02:00 on the next day, but it is `completed` from midnight, and ended is
    // the first answer.
    const lateNight = event({ booking_closes_at: "2026-04-29T23:00:00Z" });
    // 21:00Z = 00:00 Helsinki on 04-30 — before booking_closes_at.
    const state = deriveRegistrationState({
      product: lateNight,
      now: new Date("2026-04-29T21:00:00Z"),
      participationsCount: 0,
    });
    expect(state.kind).toBe("ended");
  });

  it("an event whose end_date has passed is ended, not closed_post", () => {
    const state = deriveRegistrationState({
      product: event(),
      now: new Date("2026-04-30T09:00:00Z"),
      participationsCount: 0,
    });
    expect(state.kind).toBe("ended");
  });

  it("an open-ended club never closes", () => {
    const state = deriveRegistrationState({
      product: product({ end_date: null, booking_closes_at: null }),
      now: new Date("2031-06-01T12:00:00Z"),
      participationsCount: 0,
    });
    expect(state.kind).toBe("open");
  });

  it("clubs do NOT lock late joins when running — drop in any time", () => {
    const state = deriveRegistrationState({
      product: product({}),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("open");
  });

  it("open → a club whose start date has not arrived yet still takes signups", () => {
    // A pending product is on sale: the doors open at `registration_opens_at`,
    // which the default fixture has long past, and the start date is only
    // about when the sessions begin.
    const state = deriveRegistrationState({
      product: product({
        start_date: "2026-06-01",
        end_date: "2026-08-30",
      }),
      now: NOW,
      participationsCount: 2,
    });
    expect(state.kind).toBe("open");
  });

  it("full_waitlist → seat cap reached and waitlist enabled", () => {
    const state = deriveRegistrationState({
      product: product({
        seat_count: 10,
        waitlist_enabled: true,
      }),
      now: NOW,
      participationsCount: 10,
    });
    expect(state.kind).toBe("full_waitlist");
    if (state.kind === "full_waitlist") {
      expect(state.seatCount).toBe(10);
    }
  });

  it("full_closed → seat cap reached and no waitlist", () => {
    const state = deriveRegistrationState({
      product: product({
        seat_count: 10,
        waitlist_enabled: false,
      }),
      now: NOW,
      participationsCount: 10,
    });
    expect(state.kind).toBe("full_closed");
    if (state.kind === "full_closed") {
      expect(state.seatCount).toBe(10);
    }
  });

  it("full_waitlist → overfull counts as full, with no negative seats to leak", () => {
    // A soft cap on a paid product can be exceeded: the gate refuses new
    // entrants at the cap, but anyone already inside a Stripe Checkout session
    // completes and gets their seat. The state has to read as full rather than
    // as "-2 seats", and there is deliberately no `seatsLeft` on this kind for
    // a negative to hide in — the family-facing bar is handed a flat 0.
    const state = deriveRegistrationState({
      product: product({ seat_count: 20, waitlist_enabled: true }),
      now: NOW,
      participationsCount: 22,
    });
    expect(state.kind).toBe("full_waitlist");
    if (state.kind === "full_waitlist") {
      expect(state.seatCount).toBe(20);
    }
  });

  it("full_closed → overfull with no waitlist is still a dead end", () => {
    const state = deriveRegistrationState({
      product: product({ seat_count: 20, waitlist_enabled: false }),
      now: NOW,
      participationsCount: 25,
    });
    expect(state.kind).toBe("full_closed");
    expect(registrationCtaKind(state)).toBe("disabled");
  });

  it("open → no cap, just available", () => {
    const state = deriveRegistrationState({
      product: product({
        seat_count: null,
        waitlist_enabled: false,
      }),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("open");
    if (state.kind === "open") {
      expect(state.seatCount).toBeNull();
      expect(state.seatsLeft).toBeNull();
      expect(state.waitlistEnabled).toBe(false);
    }
  });

  it("open → with cap reports seatsLeft", () => {
    const state = deriveRegistrationState({
      product: product({
        seat_count: 10,
      }),
      now: NOW,
      participationsCount: 3,
    });
    expect(state.kind).toBe("open");
    if (state.kind === "open") {
      expect(state.seatCount).toBe(10);
      expect(state.seatsLeft).toBe(7);
    }
  });

  it("open → no cap with waitlist enabled (uncommon but legal)", () => {
    const state = deriveRegistrationState({
      product: product({
        seat_count: null,
        waitlist_enabled: true,
      }),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("open");
    if (state.kind === "open") {
      expect(state.waitlistEnabled).toBe(true);
    }
  });

  it("ended takes precedence over closed_post (a finished camp is just ended)", () => {
    const state = deriveRegistrationState({
      product: camp({
        start_date: "2026-01-01",
        end_date: "2026-02-01",
        booking_closes_at: "2026-02-01T11:00:00Z",
      }),
      now: NOW,
      participationsCount: 0,
    });
    expect(state.kind).toBe("ended");
  });

});

describe("registrationCtaKind", () => {
  it("closed_post → disabled (a camp or an event whose last session is over)", () => {
    expect(registrationCtaKind({ kind: "closed_post" })).toBe("disabled");
  });

  it("full_closed → disabled (full with no waitlist is a dead end too)", () => {
    expect(registrationCtaKind({ kind: "full_closed", seatCount: 15 })).toBe(
      "disabled",
    );
  });

  it("ended → no button at all", () => {
    expect(registrationCtaKind({ kind: "ended" })).toBeNull();
  });

  it("open → primary View button", () => {
    expect(
      registrationCtaKind({
        kind: "open",
        seatCount: null,
        seatsLeft: null,
        waitlistEnabled: false,
      }),
    ).toBe("primary");
  });
});
