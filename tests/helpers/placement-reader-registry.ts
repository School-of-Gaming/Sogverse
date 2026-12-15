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
 * `unplaced_seats_now`, `holds_place_in_group`, `group_placements_during`,
 * `group_placements_document`, `group_session_register_size`,
 * `session_room_placements`, `is_placed_in_session_window` and
 * `is_placed_in_planned_session_window` are the table read under a rule, and
 * most readers reach placements through them rather than by name.
 *
 * - `now`: in the group now — a placement holding its seat's place
 *   (`is_held_placement`: not ended by the clock, whether it has started or is
 *   still to start), the placement twin of a seat's `is_held_seat`. A dated
 *   seat's placement holds its booked date's product-local day, written at
 *   booking with both ends ahead when the date is a later one, so asking for
 *   one that has started would leave a gamer who booked out of their group
 *   until the day began. Never `ended_at IS NULL` alone, since
 *   a placement may end at an instant still to come. Mark: a call to
 *   `is_held_placement(`, or to a `now` function of this registry or the seat
 *   registry; in TypeScript, `openPlacementOf(` after the read, on seats a
 *   `now` seat read already narrowed to live ones (`is_live`, the database's
 *   answer).
 * - `at-session`: on a session's register — placed at some point during it,
 *   or during its voice window, which is how the feedback left on a session
 *   admits people, and, less the placements someone ended before now, how its
 *   room and its chat do. Mark: a call to
 *   `group_placements_during(`, `group_placements_document(` or another
 *   at-session function; in TypeScript, `sessionRegister(` or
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
  "function:gedu_teaches_gamer": { kind: "now", why: "a gedu teaches a gamer placed in their group now: an ended placement would keep a gamer who moved in reach" },
  "function:seat_first_session_back_at": { kind: "now", why: "the first session back is in the group of the placement holding the seat's place now: an ended placement names a group the gamer left" },
  "function:get_admin_dashboard": { kind: "now", why: "the unassigned and per-group figures are about who is placed now" },
  "function:get_gedu_assigned_product": { kind: "now", why: "the roster is the seats placed in the group now; each group's count beside it is its next session's register (group_session_register_size)" },
  "function:get_group_staff_overlay": { kind: "now", why: "the staff overlay covers the group's members now" },
  "function:get_klaviyo_parent_snapshots": { kind: "now", why: "a seat record says whether the seat is placed now, from booking on a trial: an ended placement would report a gamer who moved as still in the group they left. Its first session reads each session's register instead (group_placements_during), skipping one cancelled for a group the seat was placed in during it, so a regroup or an end since never moves it" },
  "function:get_my_planned_sessions": { kind: "now", why: "sessions are planned in the group of the placement holding the seat's place, from booking on a trial: an ended placement would plan a group the gamer left" },
  "function:get_product_sessions_board": { kind: "now", why: "each booked seat on the sessions board names the group its placement holding a place is in now, the group an admin moves it within" },
  "function:get_product_groups_with_details": { kind: "now", why: "the groups panel edits who is in each group now and the unassigned inbox" },
  "function:get_trainee_assigned_product": { kind: "now", why: "the roster is the seats placed in the group now; the count beside it is its next session's register (group_session_register_size)" },
  "function:get_trainee_group_feed": { kind: "now", why: "the trainee's roster is the group's members now" },
  "function:get_trainee_group_overlay": { kind: "now", why: "the overlay covers the group's members now" },
  "function:group_members_now": { kind: "now", why: "the one rule for who is in a group now: a placement holding its place, started or still to start, of a seat holding its place" },
  "function:holds_place_in_group": { kind: "now", why: "whether the caller holds or pays for a seat holding a place in the group now, from booking on a trial: the policies' gate, which a family who left must not pass" },
  "function:set_gamer_group_creations": { kind: "now", why: "staff write only about someone in the group now: an ended placement refuses" },
  "function:set_gamer_group_note": { kind: "now", why: "staff write only about someone in the group now: an ended placement refuses" },
  "function:set_group_member_minecraft": { kind: "now", why: "a gedu reaches a gamer through a seat placed in their group now" },
  "function:set_group_member_roblox": { kind: "now", why: "a gedu reaches a gamer through a seat placed in their group now" },
  "function:trial_bookings_off_plan": { kind: "now", why: "a trial seat holding its place is stranded when the group its placement holds a place in cancelled the session: a placement the seat left is not where it is booked" },
  "function:unplaced_seats_now": { kind: "now", why: "the unassigned inbox: seats holding their place, started or still to start, with no placement holding one, so a trial booked on a product with several groups is in it from booking" },
  "policy:product_groups.customers_read_groups_via_gamers": { kind: "now", why: "a family reads a group while their gamer holds a place in it, from booking on a trial (holds_place_in_group)" },
  "policy:product_groups.gamers_read_own_group": { kind: "now", why: "a gamer reads a group while holding a place in it, from booking on a trial (holds_place_in_group)" },

  // --- at-session ----------------------------------------------------------
  "function:chat_channel_roster_ids": { kind: "at-session", why: "a session chat's roster is the seats its room admits over the channel's own window (session_room_placements), the people is_chat_channel_member admits: the group now would list a trial gamer booked for another session and drop one whose session just ended" },
  "function:is_chat_channel_member": { kind: "at-session", why: "a family reads a session's chat while its room admits them over that channel's stored window (is_placed_in_session_window): a trial's chat outlives a session that ran its course, never a placement someone ended" },
  "function:is_placed_in_planned_session_window": { kind: "at-session", why: "the feedback policies' gate: placed during the planned window that opens at the instant a feedback row names (group_placements_during), so a child keeps the feedback of a session they were on whatever became of their seat since" },
  "function:is_placed_in_session_window": { kind: "at-session", why: "the one seat question of a session's room, for the caller: admitted to the window by session_room_placements" },
  "function:is_voice_group_member": { kind: "at-session", why: "voice admits a seat the room of a window open now admits (is_placed_in_session_window): a trial gamer from the lead-in to the window's close, and a gamer someone removed or moved only until that instant" },
  "function:gedu_assignment_summaries": { kind: "at-session", why: "expected attendance counts each session's register (group_placements_during), and the card's headcount is the register of the session its Join names (group_session_register_size); a creation is owed only by a member still in the group (group_members_now)" },
  "function:gedu_assigned_products": { kind: "at-session", why: "a card's headcount is the register of the session it names (group_session_register_size): the group's next one, or the date a substitution or an ended assignment is for" },
  "function:get_admin_product_sessions": { kind: "at-session", why: "hands every placement with its bounds (group_placements_document), so each session shows its own register; the roster now would rewrite past sessions" },
  "function:get_gedu_group_feed": { kind: "at-session", why: "hands every placement with its bounds (group_placements_document) so each session card shows its register; the roster beside it is the members now (group_members_now)" },
  "function:group_placements_document": { kind: "at-session", why: "every placement a group has had with its bounds, for the session document to place each register by the overlap rule" },
  "function:group_members_during": { kind: "at-session", why: "the one overlap rule: the seats placed in the group at some point during the session, paused or not — the group's membership over it, which the session report mail asks" },
  "function:group_placements_during": { kind: "at-session", why: "the one register rule: the membership over the session (group_members_during) less the seats paused for the whole of it" },
  "function:group_session_register_size": { kind: "at-session", why: "how many are on a session's register (group_placements_during): the staff headcount, which on a session sold by date is its bookings and on a club the group at that session" },
  "function:session_room_placements": { kind: "at-session", why: "who a session's room admits now: placed in the group during its window (group_placements_during), by a placement nobody ended by now or one that ended with its trial session, of a seat not paused now" },
  "function:klaviyo_attendance_marked": { kind: "at-session", why: "an attendance mark is attributed to the seat on the session's register, whatever became of it since" },
  "function:klaviyo_session_cancellation_changed": { kind: "at-session", why: "a cancellation moves the first session of the seats on that session's register (group_placements_during), whatever became of them since: the group now would miss a seat that has left it and file one that joined after" },
  "function:record_attendance": { kind: "at-session", why: "a mark is accepted for a participant on the session's register: one who has moved since still attended" },
  "function:was_seated_at_a_session": { kind: "at-session", why: "an enrollment's card outlives its seats only when a placement of one was on the register of a session that has started and ran" },
  "policy:session_feedback.session_feedback_insert": { kind: "at-session", why: "a child gives feedback on a session they were placed in the group during (is_placed_in_planned_session_window), so a trial session's feedback is open after it ended" },
  "policy:session_feedback.session_feedback_select": { kind: "at-session", why: "a child reads their feedback on a session they were placed in the group during (is_placed_in_planned_session_window)" },
  "policy:session_feedback.session_feedback_update": { kind: "at-session", why: "a child edits their feedback on a session they were placed in the group during (is_placed_in_planned_session_window)" },

  // --- history -------------------------------------------------------------
  "function:get_my_family_product_feed": { kind: "history", why: "an enrollment's page shows the group of its latest placement, ended or not" },
  "policy:seat_placements.customer_select_own_seat_placements": { kind: "history", why: "a parent reads every placement of a seat they pay for, ended ones included: a card and its page show where the gamer was" },
  "policy:seat_placements.gamer_select_own_seat_placements": { kind: "history", why: "a gamer reads every placement of their own seats, ended ones included" },

  // --- writer --------------------------------------------------------------
  "function:refuse_unmarked_session": { kind: "writer", why: "a gate of the writers of a seat or a place in a date's line: a trial booking or place waits while the participant's last session is unmarked, which is only owed where an ended seat had a placement in a group that ran it" },
  "function:apply_group_changes": { kind: "writer", why: "a move ends the placement holding the seat's place and starts the next at one instant, replacing one not yet started, and a move to the group it is already in writes nothing" },
  "function:end_seat": { kind: "writer", why: "ends the seat's placement holding a place at the instant the seat ends, bringing a trial's end forward; one of a seat not started yet goes with the seat" },
  "function:end_passed_dated_seat": { kind: "writer", why: "ends the placement of the dated seat it ends, at the seat's new end" },
  "function:start_seat": { kind: "writer", why: "starts the new seat's placement in the group chosen, and a dated seat's in its product's one group" },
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
    { in: "buildMyEnrollmentsQuery", kind: "history", why: "a card shows the group of its seat's latest placement: on a held seat while it is open or runs to the seat's own end, as a trial's does, and on an ended seat whatever it was" },
  ],
  "src/services/partner/partner-scope.server.ts": [
    { in: "SEAT_PLACEMENTS_EMBED", kind: "now", why: "a live seat's group now is its open placement (openPlacementOf); the seat reads narrow to live seats" },
  ],
};
