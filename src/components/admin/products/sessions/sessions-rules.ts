import type { GamePlatform } from "@/lib/constants/game-platforms";
import { plannedSessionRow } from "@/lib/planned-sessions";
import type {
  ProductSessionsBoard,
  SessionSeatCount,
} from "@/services/groups/groups.contracts";
import type { ProductGroupsSnapshot, ProductGroupWithDetails } from "@/types";

/**
 * The sessions board's rules, pure: what a drop on it means, which card is
 * which, and the reads the board's neighbours take off the same document.
 *
 * The board is one lane per upcoming date. A lane's own surface is the date's
 * bookings, and inside it sits the date's waitlist, a zone of its own. While a
 * card is dragged, the header's Add participant gives way to a remove zone.
 */

/**
 * Where on the board a card was let go: a date's bookings, a date's waitlist,
 * or the remove zone, which belongs to no date.
 */
export type SessionDrop =
  | { area: "booked" | "waitlist"; sessionDate: string }
  | { area: "remove" };

/** The payload a date's bookings register as a drop zone. */
export function bookedDrop(sessionDate: string): SessionDrop {
  return { sessionDate, area: "booked" };
}

/** The payload a date's waitlist registers as a drop zone. */
export function waitlistDrop(sessionDate: string): SessionDrop {
  return { sessionDate, area: "waitlist" };
}

/** The payload the remove zone registers. */
export const REMOVE_DROP: SessionDrop = { area: "remove" };

/**
 * Reads a zone's payload back. dnd-kit hands it over untyped, so the fields
 * are checked for real; anything else is null and the drop does nothing.
 */
export function readSessionDrop(value: unknown): SessionDrop | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("area" in value)) return null;
  const { area } = value;
  if (area === "remove") return REMOVE_DROP;
  if (area !== "booked" && area !== "waitlist") return null;
  if (!("sessionDate" in value) || typeof value.sessionDate !== "string") {
    return null;
  }
  return { sessionDate: value.sessionDate, area };
}

/** A card on the board: a booking of one date, or a place in one date's line. */
export type SessionCardSubject =
  | { kind: "seat"; seatId: string; sessionDate: string }
  | { kind: "entry"; waitlistEntryId: string; sessionDate: string };

/** Every card on the board by its id — a seat's id or an entry's. */
export function sessionCardSubjects(
  board: ProductSessionsBoard | undefined,
): Map<string, SessionCardSubject> {
  const subjects = new Map<string, SessionCardSubject>();
  if (!board) return subjects;
  for (const session of board.sessions) {
    for (const seat of session.register) {
      subjects.set(seat.seat_id, {
        kind: "seat",
        seatId: seat.seat_id,
        sessionDate: session.session_date,
      });
    }
    for (const entry of session.waitlist) {
      subjects.set(entry.waitlist_entry_id, {
        kind: "entry",
        waitlistEntryId: entry.waitlist_entry_id,
        sessionDate: session.session_date,
      });
    }
  }
  return subjects;
}

/** What a drop does. */
export type SessionDropOutcome =
  | { kind: "none" }
  | { kind: "move"; seatId: string; toSessionDate: string }
  | { kind: "promote"; waitlistEntryId: string }
  | { kind: "demote"; seatId: string; toSessionDate: string }
  | { kind: "moveEntry"; waitlistEntryId: string; toSessionDate: string }
  | { kind: "remove"; subject: SessionCardSubject };

/**
 * What a card let go over a zone does.
 *
 * - A booking dropped on another date's bookings moves there.
 * - A place in a date's line dropped on that date's bookings is booked onto it
 *   — the promotion. A place waits for its own date, so another date's
 *   bookings take nothing from it.
 * - A booking dropped on any date's waitlist — its own date's or another's —
 *   is sent to the back of that date's line.
 * - A place dropped on another date's waitlist moves to the back of that
 *   line; on its own date's it stays where it is.
 * - Anything dropped on the remove zone is removed, after the same confirm its
 *   menu's removal asks.
 */
export function resolveSessionDrop(
  drop: SessionDrop,
  subject: SessionCardSubject,
): SessionDropOutcome {
  if (drop.area === "remove") return { kind: "remove", subject };
  if (drop.area === "waitlist") {
    if (subject.kind === "seat") {
      return { kind: "demote", seatId: subject.seatId, toSessionDate: drop.sessionDate };
    }
    return drop.sessionDate === subject.sessionDate
      ? { kind: "none" }
      : {
          kind: "moveEntry",
          waitlistEntryId: subject.waitlistEntryId,
          toSessionDate: drop.sessionDate,
        };
  }
  if (subject.kind === "seat") {
    return drop.sessionDate === subject.sessionDate
      ? { kind: "none" }
      : { kind: "move", seatId: subject.seatId, toSessionDate: drop.sessionDate };
  }
  return drop.sessionDate === subject.sessionDate
    ? { kind: "promote", waitlistEntryId: subject.waitlistEntryId }
    : { kind: "none" };
}

/**
 * The board's dates as the participant picker counts them, so its date select
 * offers the lanes the admin is looking at, with the same counts.
 */
export function sessionSeatCountsOf(
  board: ProductSessionsBoard | undefined,
): SessionSeatCount[] {
  if (!board) return [];
  return board.sessions.map((session) => ({
    session: plannedSessionRow.parse({
      session_date: session.session_date,
      starts_at: session.starts_at,
      ends_at: session.ends_at,
      cancelled: session.cancelled,
    }),
    bookedCount: session.held_count,
    waitlistCount: session.waitlist_count,
  }));
}

/** Everyone holding a date on the board: the picker's already-added people. */
export function bookedParticipantIds(
  board: ProductSessionsBoard | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const session of board?.sessions ?? []) {
    for (const seat of session.register) ids.add(seat.participant_id);
  }
  return ids;
}

/**
 * Everyone waiting on the board, with the date they wait for: the picker's
 * waiting people. A gamer holds a seat or one place in line, never both, so a
 * participant waits for one date at most.
 */
export function waitingParticipantDates(
  board: ProductSessionsBoard | undefined,
): Map<string, string> {
  const dates = new Map<string, string>();
  for (const session of board?.sessions ?? []) {
    for (const entry of session.waitlist) {
      dates.set(entry.participant_id, session.session_date);
    }
  }
  return dates;
}

/**
 * The one group of a product that sells its seats by session. The database
 * creates it with the product and refuses adding or removing one, so any other
 * count is a broken invariant, said loudly rather than drawn around.
 */
export function soleGroupOf(
  snapshot: ProductGroupsSnapshot,
): ProductGroupWithDetails {
  if (snapshot.groups.length !== 1) {
    throw new Error(
      `A product selling seats by session has exactly one group; product ${snapshot.product_id} has ${snapshot.groups.length}.`,
    );
  }
  return snapshot.groups[0];
}

/** Every Roblox account on the board, for the one batched lookup. */
export function sessionsRobloxIds(
  board: ProductSessionsBoard | undefined,
  platform: GamePlatform | null,
): number[] {
  if (platform !== "roblox" || !board) return [];
  const ids: number[] = [];
  for (const session of board.sessions) {
    for (const person of [...session.register, ...session.waitlist]) {
      if (person.participant_roblox_user_id !== null) {
        ids.push(person.participant_roblox_user_id);
      }
    }
  }
  return ids;
}
