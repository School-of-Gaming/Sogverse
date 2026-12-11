import { describe, it, expect } from "vitest";
import {
  bookedDrop,
  bookedParticipantIds,
  readSessionDrop,
  REMOVE_DROP,
  resolveSessionDrop,
  sessionCardSubjects,
  sessionSeatCountsOf,
  soleGroupOf,
  waitingParticipantDates,
  waitlistDrop,
  type SessionCardSubject,
} from "@/components/admin/products/sessions/sessions-rules";
import type { ProductSessionsBoard } from "@/services/groups/groups.contracts";
import type { ProductGroupWithDetails } from "@/types";

/**
 * The sessions board's rules: what a card let go over a date's bookings, its
 * waitlist or the remove zone does. A booking moves between dates and is sent
 * back to any date's line; a place in line is booked onto its own date only,
 * and moves to another date's line; the remove zone takes either away.
 */

const MON = "2027-01-11";
const NEXT_MON = "2027-01-18";

const seat: SessionCardSubject = { kind: "seat", seatId: "s1", sessionDate: MON };
const entry: SessionCardSubject = {
  kind: "entry",
  waitlistEntryId: "w1",
  sessionDate: MON,
};

describe("readSessionDrop", () => {
  it("reads back what a date's zones register", () => {
    expect(readSessionDrop(bookedDrop(MON))).toEqual({ sessionDate: MON, area: "booked" });
    expect(readSessionDrop({ ...waitlistDrop(MON), refuses: true })).toEqual({
      sessionDate: MON,
      area: "waitlist",
    });
    expect(readSessionDrop({ ...REMOVE_DROP, refuses: true })).toEqual(REMOVE_DROP);
  });

  it("rejects anything else", () => {
    expect(readSessionDrop(null)).toBeNull();
    expect(readSessionDrop({ toGroupId: null })).toBeNull();
    expect(readSessionDrop({ sessionDate: MON, area: "inbox" })).toBeNull();
    expect(readSessionDrop({ sessionDate: 7, area: "booked" })).toBeNull();
  });
});

describe("resolveSessionDrop", () => {
  it("moves a booking dropped on another date's bookings", () => {
    expect(resolveSessionDrop(bookedDrop(NEXT_MON), seat)).toEqual({
      kind: "move",
      seatId: "s1",
      toSessionDate: NEXT_MON,
    });
  });

  it("does nothing with a booking let go on its own date", () => {
    expect(resolveSessionDrop(bookedDrop(MON), seat)).toEqual({ kind: "none" });
  });

  it("sends a booking to the back of the line it is dropped on, its own date's or another's", () => {
    expect(resolveSessionDrop(waitlistDrop(MON), seat)).toEqual({
      kind: "demote",
      seatId: "s1",
      toSessionDate: MON,
    });
    expect(resolveSessionDrop(waitlistDrop(NEXT_MON), seat)).toEqual({
      kind: "demote",
      seatId: "s1",
      toSessionDate: NEXT_MON,
    });
  });

  it("books a place in line onto its own date", () => {
    expect(resolveSessionDrop(bookedDrop(MON), entry)).toEqual({
      kind: "promote",
      waitlistEntryId: "w1",
    });
  });

  it("books a place in line onto no other date", () => {
    expect(resolveSessionDrop(bookedDrop(NEXT_MON), entry)).toEqual({ kind: "none" });
  });

  it("moves a place in line to another date's line, and leaves it in its own", () => {
    expect(resolveSessionDrop(waitlistDrop(NEXT_MON), entry)).toEqual({
      kind: "moveEntry",
      waitlistEntryId: "w1",
      toSessionDate: NEXT_MON,
    });
    expect(resolveSessionDrop(waitlistDrop(MON), entry)).toEqual({ kind: "none" });
  });

  it("removes whatever is dropped on the remove zone", () => {
    expect(resolveSessionDrop(REMOVE_DROP, seat)).toEqual({ kind: "remove", subject: seat });
    expect(resolveSessionDrop(REMOVE_DROP, entry)).toEqual({ kind: "remove", subject: entry });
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
    const subjects = sessionCardSubjects(BOARD);
    expect(subjects.get("s1")).toEqual(seat);
    expect(subjects.get("w1")).toEqual(entry);
    expect(subjects.size).toBe(2);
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
      name: id,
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
