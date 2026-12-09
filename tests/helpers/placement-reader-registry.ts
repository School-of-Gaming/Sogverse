/**
 * Every reader of seat placements, and whether it means who is in a group now,
 * who was in it at a session, or the history.
 *
 * A placement (a `seat_placements` row) is a period of one seat in one group,
 * and a move or a seat's end ends it and keeps it, so a read that never asks
 * about the period puts a gamer in every group they were ever in. This registry
 * is where each read says which it means;
 * `tests/unit/placement-reader-completeness.test.ts` fails on a read missing from
 * it, on an entry whose read is gone, and on a read that does not carry the mark
 * its class requires.
 *
 * A call to a placement helper counts as a read: `group_members_now`,
 * `unplaced_seats_now`, `has_live_seat_in_group`, `group_placements_during` and
 * `group_placements_document` are the table read under a rule, and most readers
 * reach placements through them rather than by name.
 *
 * - `now`: in the group now — an open placement (`ended_at IS NULL`) of a seat
 *   live now (`is_live_seat`). An open placement alone is not enough: it is
 *   "placed now" only while its seat is live. Mark: both in the definition, or
 *   a call to a `now` function of this registry or the seat registry; in
 *   TypeScript, `openPlacementOf(` after the read, on seats a `now` seat read
 *   already narrowed to live ones (`is_live`, the database's answer).
 * - `at-session`: on a session's register — placed at some point during it.
 *   Mark: a call to `group_placements_during(`, `group_placements_document(` or
 *   another at-session function; in TypeScript, `sessionRegister(` or
 *   `isPlacedDuringSession(` after the read.
 * - `history`: every period, ended ones included; the reason says why. No mark.
 * - `writer`: starts, ends or guards periods. No mark: it reads every period by
 *   design.
 * - `by-id`: one placement reached through the row it hangs off, whose period
 *   is then checked or cannot matter. No mark.
 */

import type { SeatReadKind } from "./seat-reader-registry";

export type PlacementReadKind = SeatReadKind;

export interface PlacementRead {
  kind: PlacementReadKind;
  why: string;
}

/**
 * Database readers, keyed `function:<name>`, `view:<name>` or
 * `policy:<table>.<name>`: every one whose definition in `supabase/schema/`
 * names `seat_placements` or calls a placement helper outside a comment, and
 * every policy on `seat_placements` itself.
 */
export const DB_PLACEMENT_READERS: Record<string, PlacementRead> = {
  // --- now -----------------------------------------------------------------
  "function:chat_channel_roster_ids": { kind: "now", why: "a group chat's members are the seats placed in it now: an ended placement would keep a gamer who moved or left in the channel" },
  "function:gedu_teaches_gamer": { kind: "now", why: "a gedu teaches a gamer placed in their group now: an ended placement would keep a gamer who moved in reach" },
  "function:get_admin_dashboard": { kind: "now", why: "the unassigned and per-group figures are about who is placed now" },
  "function:get_gedu_assigned_product": { kind: "now", why: "member counts and rosters are the seats placed in each group now" },
  "function:get_group_staff_overlay": { kind: "now", why: "the staff overlay covers the group's members now" },
  "function:get_my_planned_sessions": { kind: "now", why: "sessions are planned in the group of a live seat's open placement: an ended placement would plan a group the gamer left" },
  "function:get_product_groups_with_details": { kind: "now", why: "the groups panel edits who is in each group now and the unassigned inbox" },
  "function:get_trainee_assigned_product": { kind: "now", why: "member counts and rosters are the seats placed in each group now" },
  "function:get_trainee_group_feed": { kind: "now", why: "the trainee's roster is the group's members now" },
  "function:get_trainee_group_overlay": { kind: "now", why: "the overlay covers the group's members now" },
  "function:group_members_now": { kind: "now", why: "the one rule for who is in a group now: a live seat in an open placement" },
  "function:has_live_seat_in_group": { kind: "now", why: "whether the caller holds or pays for a seat placed in the group now: the policies' gate, which a family who left must not pass" },
  "function:is_voice_group_member": { kind: "now", why: "voice admits a seat placed in the group now: an ended placement would let a gamer who moved into the old room" },
  "function:set_gamer_group_creations": { kind: "now", why: "staff write only about someone in the group now: an ended placement refuses" },
  "function:set_gamer_group_note": { kind: "now", why: "staff write only about someone in the group now: an ended placement refuses" },
  "function:set_group_member_minecraft": { kind: "now", why: "a gedu reaches a gamer through a seat placed in their group now" },
  "function:set_group_member_roblox": { kind: "now", why: "a gedu reaches a gamer through a seat placed in their group now" },
  "function:unplaced_seats_now": { kind: "now", why: "the unassigned inbox: live seats with no open placement" },
  "policy:product_groups.customers_read_groups_via_gamers": { kind: "now", why: "a family reads a group while their gamer is placed in it now (has_live_seat_in_group)" },
  "policy:product_groups.gamers_read_own_group": { kind: "now", why: "a gamer reads a group while placed in it now (has_live_seat_in_group)" },
  "policy:session_feedback.session_feedback_insert": { kind: "now", why: "a family gives feedback on a group they are placed in now (has_live_seat_in_group)" },
  "policy:session_feedback.session_feedback_select": { kind: "now", why: "a family reads feedback on a group they are placed in now (has_live_seat_in_group)" },
  "policy:session_feedback.session_feedback_update": { kind: "now", why: "a family edits feedback on a group they are placed in now (has_live_seat_in_group)" },

  // --- at-session ----------------------------------------------------------
  "function:gedu_assignment_summaries": { kind: "at-session", why: "expected attendance counts each session's register (group_placements_during); the roster count beside it is the members now (group_members_now)" },
  "function:get_admin_product_sessions": { kind: "at-session", why: "hands every placement with its bounds (group_placements_document), so each session shows its own register; the roster now would rewrite past sessions" },
  "function:get_gedu_group_feed": { kind: "at-session", why: "hands every placement with its bounds (group_placements_document) so each session card shows its register; the roster beside it is the members now (group_members_now)" },
  "function:group_placements_document": { kind: "at-session", why: "every placement a group has had with its bounds, for the session document to place each register by the overlap rule" },
  "function:group_placements_during": { kind: "at-session", why: "the one register rule: placed in the group at some point during the session" },
  "function:klaviyo_attendance_marked": { kind: "at-session", why: "an attendance mark is attributed to the seat on the session's register, whatever became of it since" },
  "function:record_attendance": { kind: "at-session", why: "a mark is accepted for a participant on the session's register: one who has moved since still attended" },
  "function:was_seated_at_a_session": { kind: "at-session", why: "an enrollment's card outlives its seats only when a placement of one was on the register of a session that has started and ran" },

  // --- history -------------------------------------------------------------
  "function:get_my_family_product_feed": { kind: "history", why: "an enrollment's page shows the group of its latest placement, ended or not" },
  "policy:seat_placements.customer_select_own_seat_placements": { kind: "history", why: "a parent reads every placement of a seat they pay for, ended ones included: a card and its page show where the gamer was" },
  "policy:seat_placements.gamer_select_own_seat_placements": { kind: "history", why: "a gamer reads every placement of their own seats, ended ones included" },

  // --- writer --------------------------------------------------------------
  "function:apply_group_changes": { kind: "writer", why: "a move ends the seat's open placement and starts the next at one instant, and a move to the group it is already in writes nothing" },
  "function:end_seat": { kind: "writer", why: "ends the seat's open placement at the instant the seat ends" },
  "function:start_seat": { kind: "writer", why: "starts the new seat's placement when a group is chosen" },
  "function:validate_placement_periods": { kind: "writer", why: "the trigger refusing overlapping placements of one seat: it reads every period, ended ones included, because overlap with history is the defect" },
  "function:validate_seat_end_after_placements": { kind: "writer", why: "the trigger refusing a seat's end while a placement of it is open or ends later: it reads every placement of the seat" },
  "policy:seat_placements.admin_full_access_seat_placements": { kind: "writer", why: "admits an admin to every row, any period: which periods a read means is the reader's own filter, each classified here" },
};

export interface TsPlacementRead extends PlacementRead {
  /** The function or handler the read sits in; it must appear before the read. */
  in: string;
}

/**
 * TypeScript readers under `src/`, by file, in the order they appear in it: every
 * `.from("seat_placements")` and embed of the table in a select string.
 */
export const TS_PLACEMENT_READERS: Record<string, readonly TsPlacementRead[]> = {
  "src/services/admin-business/admin-business.service.ts": [
    { in: "readPlacements", kind: "history", why: "gamers per gedu is counted over past months, so a gamer counts in each group on the days they were placed in it" },
  ],
  "src/services/enrollments/enrollments.service.ts": [
    { in: "buildGamerEnrollmentsQuery", kind: "history", why: "the admin user page names the groups of every seat, ended ones included" },
    { in: "buildMyEnrollmentsQuery", kind: "history", why: "a card shows the group of its seat's latest placement, ended or not" },
  ],
  "src/services/partner/partner-scope.server.ts": [
    { in: "SEAT_PLACEMENTS_EMBED", kind: "now", why: "a live seat's group now is its open placement (openPlacementOf); the seat reads narrow to live seats" },
  ],
};
