import type { GamePlatform } from "@/lib/constants/game-platforms";
import { plannedSessionRow } from "@/lib/planned-sessions";
import type {
  ProductSessionsBoard,
  SessionSeatCount,
} from "@/services/groups/groups.contracts";
import type { ProductGroupsSnapshot, ProductGroupWithDetails } from "@/types";

/**
 * The sessions board's pure rules, in the groups panel's shape
 * (`groups/panel-rules.ts`): how a drop payload is read, what a drop resolves
 * to, which rows a card's menu offers, and the reads the board's neighbours
 * take off the same document.
 *
 * The board is one lane per upcoming date. A lane's own surface is the date's
 * bookings, and inside it, while somebody waits, sits the date's waitlist, a
 * zone of its own. Every card is a BOOKING of one date or a PLACE in one
 * date's line; its id is the seat's or the entry's, and the subject read off
 * the board says which.
 */

// ---------------------------------------------------------------------------
// The drop payload reader. A droppable's `data.current` is an untyped record,
// so this narrows it by checking the fields for real. An unknown shape returns
// null and the drop does nothing — a drag must never throw.
// ---------------------------------------------------------------------------

/** Where on the board a card was let go: a date's bookings, or its waitlist. */
export type DropData = { kind: "session" | "waitlist"; sessionDate: string };

/** The payload a date's bookings register as a drop zone. */
export function sessionDrop(sessionDate: string): Record<string, unknown> {
  return { kind: "session", sessionDate };
}

/** The payload a date's waitlist registers as a drop zone. */
export function waitlistDrop(sessionDate: string): Record<string, unknown> {
  return { kind: "waitlist", sessionDate };
}

export function readDropData(value: unknown): DropData | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("kind" in value)) return null;
  const { kind } = value;
  if (kind !== "session" && kind !== "waitlist") return null;
  if (!("sessionDate" in value) || typeof value.sessionDate !== "string") {
    return null;
  }
  return { kind, sessionDate: value.sessionDate };
}

// ---------------------------------------------------------------------------
// Drop resolution
// ---------------------------------------------------------------------------

/** A card on the board: a booking of one date, or a place in one date's line. */
export type DragSubject =
  | { kind: "seat"; seatId: string; sessionDate: string }
  | { kind: "waitlistEntry"; waitlistEntryId: string; sessionDate: string };

/** Every card on the board by its id — a seat's id or an entry's. */
export function dragSubjectsFrom(
  board: ProductSessionsBoard | undefined,
): Map<string, DragSubject> {
  const subjects = new Map<string, DragSubject>();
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
        kind: "waitlistEntry",
        waitlistEntryId: entry.waitlist_entry_id,
        sessionDate: session.session_date,
      });
    }
  }
  return subjects;
}

/** The dates on the board every group has cancelled. */
export function cancelledDatesOf(
  board: ProductSessionsBoard | undefined,
): Set<string> {
  return new Set(
    (board?.sessions ?? [])
      .filter((session) => session.cancelled)
      .map((session) => session.session_date),
  );
}

/** A drop that writes something, and so may be refused. */
export type DropAction =
  | { kind: "move"; seatId: string; toSessionDate: string }
  | { kind: "promote"; waitlistEntryId: string; toSessionDate: string }
  | { kind: "demote"; seatId: string; toSessionDate: string }
  | { kind: "moveEntry"; waitlistEntryId: string; toSessionDate: string };

/**
 * Why a drop wrote nothing, decided before anything is written. A cancelled
 * date's lane takes no drop: nobody is booked onto it or waits for it.
 */
export type BlockedDropReason = "sessionCancelled";

export type DropOutcome =
  /** Nothing to do: dropped back where it started. */
  | { kind: "none" }
  | DropAction
  | {
      kind: "blocked";
      reason: BlockedDropReason;
      /** What the drop asked for, which names the refusal. */
      attempted: DropAction["kind"];
    };

/**
 * What a card let go over a zone does.
 *
 * - A booking dropped on another date's bookings moves there; on its own,
 *   nothing.
 * - A booking dropped on any date's waitlist, its own or another's, is sent to
 *   the back of that date's line.
 * - A place in line dropped on any date's bookings is booked onto that date:
 *   its own date's promotion, or another date's.
 * - A place dropped on another date's waitlist moves to the back of that line;
 *   on its own, nothing.
 *
 * Any of these onto a cancelled date is refused. The lane of a cancelled date
 * refuses the same drops (it is drawn from the same board), so the board hands
 * them over as refused and this is what names why.
 */
export function resolveDrop(
  drop: DropData,
  subject: DragSubject,
  cancelledDates: ReadonlySet<string>,
): DropOutcome {
  const action = dropAction(drop, subject);
  if (action === null) return { kind: "none" };
  if (cancelledDates.has(drop.sessionDate)) {
    return { kind: "blocked", reason: "sessionCancelled", attempted: action.kind };
  }
  return action;
}

function dropAction(drop: DropData, subject: DragSubject): DropAction | null {
  const toSessionDate = drop.sessionDate;
  const ownDate = toSessionDate === subject.sessionDate;
  if (subject.kind === "seat") {
    if (drop.kind === "waitlist") {
      return { kind: "demote", seatId: subject.seatId, toSessionDate };
    }
    return ownDate ? null : { kind: "move", seatId: subject.seatId, toSessionDate };
  }
  if (drop.kind === "session") {
    return { kind: "promote", waitlistEntryId: subject.waitlistEntryId, toSessionDate };
  }
  return ownDate
    ? null
    : { kind: "moveEntry", waitlistEntryId: subject.waitlistEntryId, toSessionDate };
}

// ---------------------------------------------------------------------------
// The seat menu
// ---------------------------------------------------------------------------

/**
 * What a card's menu offers, below the link to the person's user page the
 * board draws on every menu:
 *
 *  - `demote` — a booking sent to the back of its own date's line, on a
 *    product whose waitlist is on.
 *  - `removeSeat` — the booking cancelled, after a confirm.
 *  - `removeEntry` — the place in line given up, after a confirm.
 *
 * Moving a booking or a place to another date is a drag, and the menu does not
 * repeat it.
 */
export type SeatMenuAction = "demote" | "removeSeat" | "removeEntry";

/** The rows of one card's menu, in the order they are drawn. */
export function seatMenuItems(
  subject: DragSubject,
  waitlistEnabled: boolean,
): SeatMenuAction[] {
  if (subject.kind === "waitlistEntry") return ["removeEntry"];
  return waitlistEnabled ? ["demote", "removeSeat"] : ["removeSeat"];
}

// ---------------------------------------------------------------------------
// The board's neighbours
// ---------------------------------------------------------------------------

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
