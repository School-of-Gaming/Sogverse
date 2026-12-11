import { describe, it, expect } from "vitest";
import {
  bookedParticipantIds,
  cancelledDatesOf,
  dragSubjectsFrom,
  readDropData,
  resolveDrop,
  seatMenuItems,
  sessionDrop,
  sessionSeatCountsOf,
  soleGroupOf,
  waitingParticipantDates,
  waitlistDrop,
  type DragSubject,
} from "@/components/admin/products/sessions/sessions-rules";
import type { ProductSessionsBoard } from "@/services/groups/groups.contracts";
import type { ProductGroupWithDetails } from "@/types";

/**
 * The sessions board's rules: what a card let go over a date's bookings or its
 * waitlist does, and what a card's menu offers. A booking moves between dates
 * and is sent back to any date's line; a place in line is booked onto any
 * date and moves to another date's line; a drop onto a cancelled date is
 * refused, naming what it asked for.
 */

const MON = "2027-01-11";
const NEXT_MON = "2027-01-18";
const CANCELLED = "2027-01-25";
const NONE_CANCELLED: ReadonlySet<string> = new Set();

const seat: DragSubject = { kind: "seat", seatId: "s1", sessionDate: MON };
const entry: DragSubject = {
  kind: "waitlistEntry",
  waitlistEntryId: "w1",
  sessionDate: MON,
};

describe("readDropData", () => {
  it("reads back what a date's zones register, refusing or not", () => {
    expect(readDropData(sessionDrop(MON))).toEqual({ kind: "session", sessionDate: MON });
    expect(readDropData({ ...waitlistDrop(MON), refuses: true })).toEqual({
      kind: "waitlist",
      sessionDate: MON,
    });
  });

  it("rejects anything else", () => {
    expect(readDropData(null)).toBeNull();
    expect(readDropData({ toGroupId: null })).toBeNull();
    expect(readDropData({ kind: "remove" })).toBeNull();
    expect(readDropData({ kind: "inbox", sessionDate: MON })).toBeNull();
    expect(readDropData({ kind: "session", sessionDate: 7 })).toBeNull();
  });
});

describe("resolveDrop", () => {
  const resolve = (drop: ReturnType<typeof sessionDrop>, subject: DragSubject) => {
    const data = readDropData(drop);
    if (data === null) throw new Error("unreadable drop");
    return resolveDrop(data, subject, new Set([CANCELLED]));
  };

  it("moves a booking dropped on another date's bookings", () => {
    expect(resolve(sessionDrop(NEXT_MON), seat)).toEqual({
      kind: "move",
      seatId: "s1",
      toSessionDate: NEXT_MON,
    });
  });

  it("does nothing with a booking let go on its own date", () => {
    expect(resolve(sessionDrop(MON), seat)).toEqual({ kind: "none" });
  });

  it("sends a booking to the back of the line it is dropped on, its own date's or another's", () => {
    expect(resolve(waitlistDrop(MON), seat)).toEqual({
      kind: "demote",
      seatId: "s1",
      toSessionDate: MON,
    });
    expect(resolve(waitlistDrop(NEXT_MON), seat)).toEqual({
      kind: "demote",
      seatId: "s1",
      toSessionDate: NEXT_MON,
    });
  });

  it("books a place in line onto its own date", () => {
    expect(resolve(sessionDrop(MON), entry)).toEqual({
      kind: "promote",
      waitlistEntryId: "w1",
      toSessionDate: MON,
    });
  });

  it("books a place in line onto another date", () => {
    expect(resolve(sessionDrop(NEXT_MON), entry)).toEqual({
      kind: "promote",
      waitlistEntryId: "w1",
      toSessionDate: NEXT_MON,
    });
  });

  it("moves a place in line to another date's line, and leaves it in its own", () => {
    expect(resolve(waitlistDrop(NEXT_MON), entry)).toEqual({
      kind: "moveEntry",
      waitlistEntryId: "w1",
      toSessionDate: NEXT_MON,
    });
    expect(resolve(waitlistDrop(MON), entry)).toEqual({ kind: "none" });
  });

  it("refuses every drop onto a cancelled date, naming what it asked for", () => {
    expect(resolve(sessionDrop(CANCELLED), seat)).toEqual({
      kind: "blocked",
      reason: "sessionCancelled",
      attempted: "move",
    });
    expect(resolve(waitlistDrop(CANCELLED), seat)).toEqual({
      kind: "blocked",
      reason: "sessionCancelled",
      attempted: "demote",
    });
    expect(resolve(sessionDrop(CANCELLED), entry)).toEqual({
      kind: "blocked",
      reason: "sessionCancelled",
      attempted: "promote",
    });
    expect(resolve(waitlistDrop(CANCELLED), entry)).toEqual({
      kind: "blocked",
      reason: "sessionCancelled",
      attempted: "moveEntry",
    });
  });

  it("takes the same drops on a date nobody cancelled", () => {
    const data = readDropData(sessionDrop(CANCELLED));
    if (data === null) throw new Error("unreadable drop");
    expect(resolveDrop(data, seat, NONE_CANCELLED)).toEqual({
      kind: "move",
      seatId: "s1",
      toSessionDate: CANCELLED,
    });
  });
});

describe("seatMenuItems", () => {
  it("offers a booking Move to waitlist and its removal", () => {
    expect(seatMenuItems(seat, true)).toEqual(["demote", "removeSeat"]);
  });

  it("offers no Move to waitlist on a product without one", () => {
    expect(seatMenuItems(seat, false)).toEqual(["removeSeat"]);
  });

  it("offers a place in line its removal alone", () => {
    expect(seatMenuItems(entry, true)).toEqual(["removeEntry"]);
    expect(seatMenuItems(entry, false)).toEqual(["removeEntry"]);
  });
});

/** A person as the board carries them; only the ids matter here. */
function person(participantId: string) {
  return {
    participant_id: participantId,
    participant_first_name: "Aino",
    participant_birth_year: 2016,
    participant_birth_month: 4,
    participant_gender: null,
    participant_minecraft_username: null,
    participant_minecraft_uuid: null,
    participant_roblox_username: null,
    participant_roblox_user_id: null,
    parent_first_name: "Maija",
    parent_last_name: "Virtanen",
    parent_email: "maija@example.com",
    participant_email: null,
  };
}

const BOARD: ProductSessionsBoard = {
  product_id: "p",
  sessions: [
    {
      session_date: MON,
      starts_at: "2027-01-11T14:00:00+00:00",
      ends_at: "2027-01-11T15:30:00+00:00",
      seat_count: 6,
      cancelled: false,
      held_count: 1,
      waitlist_count: 1,
      live_offer_count: 0,
      register: [
        {
          ...person("gamer-a"),
          seat_id: "s1",
          enrollment_id: "e1",
          seat_started_at: "2027-01-11T00:00:00+00:00",
          start_cause: "booked",
          group_id: null,
        },
      ],
      waitlist: [
        {
          ...person("gamer-b"),
          waitlist_entry_id: "w1",
          session_date: MON,
          waitlisted_at: "2027-01-01T10:00:00+00:00",
          waitlist_position: 1,
          seat_offer_sent_at: null,
          seat_offer_expiry_notified_at: null,
          seat_offer_deadline: null,
        },
      ],
    },
    {
      session_date: NEXT_MON,
      starts_at: "2027-01-18T14:00:00+00:00",
      ends_at: "2027-01-18T15:30:00+00:00",
      seat_count: 6,
      cancelled: true,
      held_count: 0,
      waitlist_count: 0,
      live_offer_count: 0,
      register: [],
      waitlist: [],
    },
  ],
};

describe("the board's reads", () => {
  it("knows every card by its id, with the date it is on", () => {
    const subjects = dragSubjectsFrom(BOARD);
    expect(subjects.get("s1")).toEqual(seat);
    expect(subjects.get("w1")).toEqual(entry);
    expect(subjects.size).toBe(2);
  });

  it("names the dates every group cancelled", () => {
    expect([...cancelledDatesOf(BOARD)]).toEqual([NEXT_MON]);
  });

  it("counts the dates for the picker as the lanes count them", () => {
    expect(sessionSeatCountsOf(BOARD)).toEqual([
      {
        session: {
          date: MON,
          startsAt: new Date("2027-01-11T14:00:00Z"),
          endsAt: new Date("2027-01-11T15:30:00Z"),
          cancelled: false,
        },
        bookedCount: 1,
        waitlistCount: 1,
      },
      {
        session: {
          date: NEXT_MON,
          startsAt: new Date("2027-01-18T14:00:00Z"),
          endsAt: new Date("2027-01-18T15:30:00Z"),
          cancelled: true,
        },
        bookedCount: 0,
        waitlistCount: 0,
      },
    ]);
  });

  it("names the people already booked, and not those waiting", () => {
    expect([...bookedParticipantIds(BOARD)]).toEqual(["gamer-a"]);
  });

  it("names the people waiting, with the date each waits for", () => {
    expect([...waitingParticipantDates(BOARD)]).toEqual([["gamer-b", MON]]);
  });
});

describe("soleGroupOf", () => {
  function group(id: string): ProductGroupWithDetails {
    return {
      id,
      name: null,
      fallback_ordinal: null,
      created_at: "2026-12-01T00:00:00Z",
      gedus: [],
      trainees: [],
      members: [],
    };
  }
  const snapshot = (groups: ProductGroupWithDetails[]) => ({
    product_id: "p",
    groups,
    unassigned: [],
    waitlist: [],
  });

  it("reads the product's one group", () => {
    expect(soleGroupOf(snapshot([group("g1")])).id).toBe("g1");
  });

  it("refuses any other count rather than picking one", () => {
    expect(() => soleGroupOf(snapshot([]))).toThrow(/exactly one group/);
    expect(() => soleGroupOf(snapshot([group("g1"), group("g2")]))).toThrow(
      /exactly one group/,
    );
  });
});
