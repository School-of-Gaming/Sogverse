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
 * `seat_paused_throughout` are the table read under a rule, and
 * `is_seat_pause_overdue`, `seat_first_session_back_at` and
 * `seat_pause_roster_document` are readers built on them, and
 * `seat_pauses_document` hands a seat's pauses to a document.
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
  "function:is_paused": { kind: "now", why: "the seat's computed field for whether it is paused now (is_seat_paused), answered to an admin alone, so a TypeScript read takes the database's answer rather than its own clock's" },
  "function:session_room_placements": { kind: "now", why: "a session's room admits a seat on the window's register only while it is not paused now (is_seat_paused), so a paused child is out at once and in again the instant the pause ends" },
  "function:is_seat_pause_overdue": { kind: "now", why: "paused now (is_seat_paused) with the planned resume passed: the resumption payment outstanding, a payment problem derived when read" },
  "function:seat_pause_roster_document": { kind: "now", why: "a roster member is marked paused while the seat is paused now (is_seat_paused), with the first session back beside it" },
  "function:get_my_enrollment_subscription_states": { kind: "now", why: "a card is marked paused, and its payment problem raised for an overdue pause, while the seat is paused now (is_seat_paused, is_seat_pause_overdue)" },
  "function:get_gedu_group_feed": { kind: "now", why: "each roster member, the group now, carries whether they are paused now (seat_pause_roster_document)" },
  "function:get_gedu_assigned_product": { kind: "now", why: "the roster, in parity with the feed's, carries whether each member is paused now (seat_pause_roster_document)" },
  "function:get_trainee_group_feed": { kind: "now", why: "the trainee's roster carries whether each member is paused now, as the gedu's does (seat_pause_roster_document), and each member's pauses for the registers built from it (seat_pauses_document)" },
  "function:get_trainee_assigned_product": { kind: "now", why: "the trainee's roster on the product door, in parity with the trainee feed (seat_pause_roster_document)" },
  "function:get_product_groups_with_details": { kind: "now", why: "each member and inbox seat carries whether it is paused now and whether the pause is overdue (seat_pause_roster_document, is_seat_pause_overdue), for an admin answering a family" },

  // --- at-session ----------------------------------------------------------
  "function:seat_paused_throughout": { kind: "at-session", why: "the one rule for paused at a session: one pause covering the whole window by its effective end (seat_pause_effective_end)" },
  "function:group_placements_during": { kind: "at-session", why: "the register leaves off a seat one pause covers for the whole session (seat_paused_throughout)" },
  "function:group_placements_document": { kind: "at-session", why: "hands every pause of each placement's seat (seat_pauses_document), for the session document to place each register by the rule's TypeScript twin" },
  "function:seat_pauses_document": { kind: "at-session", why: "hands every pause of a seat with its start and its effective end by the database's clock (seat_pause_effective_end), ended and scheduled ones included, for the client to place each register by the rule's TypeScript twin" },
  "function:seat_first_session_back_at": { kind: "at-session", why: "the first session back is the first planned session after the pause's start that the pause does not cover (seat_paused_throughout), read only for a pause not ended whose planned resume is ahead" },
  "function:get_my_planned_sessions": { kind: "at-session", why: "each planned session says whether the seat is paused throughout it (seat_paused_throughout), and the plan reaches the first session back" },
  "function:get_my_family_product_feed": { kind: "at-session", why: "each plan row says whether the page's seat is paused throughout it (seat_paused_throughout), and the plan reaches the first session back" },

  // --- history -------------------------------------------------------------
  "policy:seat_pauses.admin_select_seat_pauses": { kind: "history", why: "admits an admin to read every pause, any period: which periods a read means is the reader's own filter, each classified here" },

  // --- writer --------------------------------------------------------------
  "function:sync_seat_pause": { kind: "writer", why: "reconciles the seat's pause not yet ended with Stripe's report, and reads the ended ones so a stale report never re-opens a pause already ended" },
  "function:end_seat": { kind: "writer", why: "ends the seat's started pause at the seat's end and deletes one still to start" },
  "function:validate_pause_periods": { kind: "writer", why: "the trigger refusing overlapping pauses of one seat: it reads every period, ended ones included, because overlap with history is the defect" },
  "function:validate_seat_end_after_pauses": { kind: "writer", why: "the trigger refusing a seat's end while a pause of it has not ended or ends later: it reads every pause of the seat" },
  "function:admin_switch_club": { kind: "writer", why: "refuses to switch a seat with a pause not ended, under way or scheduled ahead: what a switch does to a pause is not decided" },
};

export interface TsPauseRead extends PauseRead {
  /** The function or handler the read sits in; it must appear before the read. */
  in: string;
}

/**
 * TypeScript readers under `src/`, by file, in the order they appear in it:
 * every `.from("seat_pauses")` and embed of the table in a select string.
 */
export const TS_PAUSE_READERS: Record<string, readonly TsPauseRead[]> = {
  "src/app/api/webhooks/stripe/products/route.ts": [
    { kind: "writer", in: "reconcileSeatPause", why: "whether the seat holds a pause not ended, started or scheduled, so an update with no other sign of a pause still reconciles it through sync_seat_pause; the period is not asked, since any pause not ended is one the update may end" },
  ],
  "src/services/admin-business/admin-business.service.ts": [
    { in: "readPauses", kind: "history", why: "the business figures are counted over time: each pause is a period, so ended ones are what last month's figures, a past month's paying families and its gamers per gedu are made of, and the build asks which cover an instant itself" },
  ],
  "src/services/enrollments/switch-club.server.ts": [
    { kind: "writer", in: "checkSwitchClub", why: "the switch's pre-flight of admin_switch_club's refusal: a seat with a pause not ended, started or scheduled, is not switched, so the period is not asked" },
  ],
};
