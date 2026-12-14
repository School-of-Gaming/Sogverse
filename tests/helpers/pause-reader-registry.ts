/**
 * Every reader of seat pauses, and whether it means a participant paused now,
 * paused at a session, or the history.
 *
 * A pause (a `seat_pauses` row) is a period of one seat during which its
 * participant is paused; it ends and stays, and one may be scheduled ahead, so
 * a read that never asks about the period cuts a child off for a pause long
 * over, or one not yet begun. This registry is where each read says which it
 * means; `tests/unit/pause-reader-completeness.test.ts` fails on a read missing
 * from it, on an entry whose read is gone, and on a read that does not carry
 * the mark its class requires.
 *
 * A call to a pause helper counts as a read: `is_seat_paused` and
 * `seat_paused_throughout` are the table read under a rule.
 *
 * - `now`: paused now — a pause that has started and not ended
 *   (`is_seat_paused`), which is how a session's room keeps a paused child
 *   out. Mark: a call to `is_seat_paused(` or another `now` function of this
 *   registry. A TypeScript read has no mark it can carry: it would decide
 *   "now" on its own clock, so a TypeScript `now` read fails until the
 *   database answers it for the read.
 * - `at-session`: paused for a whole session — one pause covering it
 *   (`seat_paused_throughout`), which is how a paused child is left off its
 *   register. Mark: a call to `seat_paused_throughout(`, to
 *   `group_placements_during(` (the register, which asks it) or another
 *   at-session function; in TypeScript, `sessionRegister(` or
 *   `isPlacedDuringSession(` after the read.
 * - `history`: every period, ended ones and ones scheduled ahead included;
 *   the reason says why. No mark.
 * - `writer`: starts, ends or guards periods. No mark: it reads every period
 *   by design.
 * - `by-id`: one pause reached through the row it hangs off, whose period is
 *   then checked or cannot matter. No mark.
 */

import type { SeatReadKind } from "./seat-reader-registry";

export type PauseReadKind = SeatReadKind;

export interface PauseRead {
  kind: PauseReadKind;
  why: string;
}

/**
 * Database readers, keyed `function:<name>`, `view:<name>` or
 * `policy:<table>.<name>`: every one whose definition in `supabase/schema/`
 * names `seat_pauses` or calls a pause helper outside a comment, and every
 * policy on `seat_pauses` itself.
 */
export const DB_PAUSE_READERS: Record<string, PauseRead> = {
  // --- now -----------------------------------------------------------------
  "function:is_seat_paused": { kind: "now", why: "the one rule for paused now: a pause that has started by now() and not ended" },
  "function:session_room_placements": { kind: "now", why: "a session's room admits a seat on the window's register only while it is not paused now (is_seat_paused), so a paused child is out at once and in again the instant the pause ends" },

  // --- at-session ----------------------------------------------------------
  "function:seat_paused_throughout": { kind: "at-session", why: "the one rule for paused at a session: one pause covering the whole window, by its end, its planned resume while ahead, or neither" },
  "function:group_placements_during": { kind: "at-session", why: "the register leaves off a seat one pause covers for the whole session (seat_paused_throughout)" },
  "function:group_placements_document": { kind: "at-session", why: "hands every pause of each placement's seat with its bounds, ended and scheduled ones included, for the session document to place each register by the rule's TypeScript twin" },

  // --- history -------------------------------------------------------------
  "policy:seat_pauses.admin_select_seat_pauses": { kind: "history", why: "admits an admin to read every pause, any period: which periods a read means is the reader's own filter, each classified here" },
  "policy:seat_pauses.customer_select_own_seat_pauses": { kind: "history", why: "a parent reads every pause of a seat they pay for, ended and scheduled ones included, as they read its placements" },
  "policy:seat_pauses.gamer_select_own_seat_pauses": { kind: "history", why: "a gamer reads every pause of their own seats, for the same reason as their parent" },

  // --- writer --------------------------------------------------------------
  "function:sync_seat_pause": { kind: "writer", why: "reconciles the seat's pause not yet ended with Stripe's report, and reads the ended ones for the earliest a new pause may start" },
  "function:end_seat": { kind: "writer", why: "ends the seat's started pause at the seat's end and deletes one still to start" },
  "function:validate_pause_periods": { kind: "writer", why: "the trigger refusing overlapping pauses of one seat: it reads every period, ended ones included, because overlap with history is the defect" },
  "function:validate_seat_end_after_pauses": { kind: "writer", why: "the trigger refusing a seat's end while a pause of it has not ended or ends later: it reads every pause of the seat" },
};

export interface TsPauseRead extends PauseRead {
  /** The function or handler the read sits in; it must appear before the read. */
  in: string;
}

/**
 * TypeScript readers under `src/`, by file, in the order they appear in it:
 * every `.from("seat_pauses")` and embed of the table in a select string.
 */
export const TS_PAUSE_READERS: Record<string, readonly TsPauseRead[]> = {};
