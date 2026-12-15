/**
 * Every reader of seats, and whether it means the seats live now, the seats at
 * a session, or the history.
 *
 * A seat (a `seats` row) is a period within an enrollment that ends and stays,
 * with its subscription beside it, so a read of `seats`, `enrollments` or
 * `family_subscriptions` that never asks about the period sees the families who
 * left as well as the ones still there. This registry is where each read says
 * which it means; `tests/unit/seat-reader-completeness.test.ts` fails on a read
 * missing from it, on an entry whose read is gone, and on a read that does not
 * carry the mark its class requires — in a database reader's definition,
 * comments stripped, or in the TypeScript around the read.
 *
 * A reader that reaches seats only through a seat helper counts as a reader:
 * `count_held_seats` and `holds_place_on_product` are the table read under a
 * rule. One that reaches them through a placement helper (`group_members_now`,
 * `group_placements_during` and the rest) is classified in
 * `tests/helpers/placement-reader-registry.ts`, where that helper is.
 *
 * Waitlist entries are in neither registry: an entry is a place in line, not a
 * period, and its readers say whether they mean the open entries in
 * `tests/helpers/waitlist-reader-registry.ts`.
 *
 * - `now`: the seats live now (`is_live_seat`), or holding their place
 *   (`is_held_seat`) where a writer's gate or capacity asks, and where a seat
 *   booked ahead already counts — a trial's, written at booking with its
 *   session still to come, is in its family's card and its group from then
 *   (`group_members_now`, `get_my_planned_sessions`), as it is on the product for
 *   who staffs it and its Klaviyo profile (`holds_place_on_product`,
 *   `get_klaviyo_parent_snapshots`). A seat whose
 *   period has ended, or not yet begun, read here keeps a family who left in a
 *   roster or a count. Mark: a call to `is_live_seat(` or `is_held_seat(`, or to
 *   a `now` function of either registry; in TypeScript, the query selecting or
 *   filtering on the seat's computed field `is_live` or `is_held` — the
 *   database's answer, so no read decides it on its own clock.
 * - `at-session`: the seats on a session's register — placed in the group at
 *   some point during it. Mark: a call to `group_placements_during(` (the rule),
 *   `group_placements_document(` (every placement with its bounds, which the
 *   session document places through the rule's TypeScript twin) or another
 *   at-session function; in TypeScript, `sessionRegister(` or
 *   `isPlacedDuringSession(` after the read, or the query selecting or
 *   filtering on a computed field that is an at-session function of either
 *   registry — the database's answer, as for `now`.
 * - `history`: deliberately every period, ended ones included; the reason says
 *   why that is the meaning wanted. No mark.
 * - `writer`: starts, ends or guards periods; what it touches is decided by the
 *   caller or the row it was handed. No mark: it reads every period by design.
 * - `by-id`: one row reached by its own id, a Stripe id or the row it hangs off,
 *   whose period is then checked or cannot matter; the reason says which. No
 *   mark.
 */

export type SeatReadKind = "now" | "at-session" | "history" | "writer" | "by-id";

export interface SeatRead {
  kind: SeatReadKind;
  why: string;
}

/**
 * Database readers, keyed `function:<name>`, `view:<name>` or
 * `policy:<table>.<name>`: every one whose definition in `supabase/schema/`
 * names `seats`, `enrollments` or `family_subscriptions`, or calls a seat
 * helper, outside a comment, and every policy on those tables themselves.
 */
export const DB_SEAT_READERS: Record<string, SeatRead> = {
  // --- now -----------------------------------------------------------------
  "function:count_held_seats": { kind: "now", why: "the seat cap is measured against the seats holding their place, asked under the product lock, where a seat another writer started while this one queued must already count" },
  "function:gedu_teaches_gamer": { kind: "now", why: "a gedu teaches a gamer through a seat placed in their group now (group_members_now): an ended seat would keep a gamer who left in reach" },
  "function:get_klaviyo_parent_snapshots": { kind: "now", why: "a profile lists the seats a family holds now, a trial booked ahead from booking (is_held_seat), and the subscriptions not yet ended: an ended seat would keep a family who left on a club's list. Its seat records read every seat on purpose, ended ones included, since an SV Seat record outlives its seat" },
  "function:get_my_enrollment_subscription_states": { kind: "now", why: "the payment badge and the access-until clamp are about the subscription behind the seat live now; an ended seat's subscription is cancelled and says nothing" },
  "function:get_my_planned_sessions": { kind: "now", why: "sessions are planned for the seats holding their place, from booking on a trial, in the placement holding one: an ended seat would keep planning a club the family left" },
  "function:get_product_groups_with_details": { kind: "now", why: "the groups panel edits who is in each group now and the unassigned inbox (group_members_now, unplaced_seats_now)" },
  "function:group_members_now": { kind: "now", why: "the one rule for who is in a group now: a seat holding its place in a placement holding one, started or still to start" },
    "function:is_held": { kind: "now", why: "the seat's computed field for whether it holds its place (is_held_seat), so a TypeScript read takes the database's answer rather than its own clock's" },
  "function:is_live": { kind: "now", why: "the seat's computed field for whether it is live (is_live_seat), so a TypeScript read takes the database's answer rather than its own clock's" },
  "function:get_product_seat_counts": { kind: "now", why: "the parent-facing counter is the seats holding their place now, the number a club's cap is measured against" },
  "function:holds_place_on_product": { kind: "now", why: "whether the caller holds or pays for a seat holding its place on the product, a trial booked ahead included: the policy's gate, which an ended seat must not pass" },
  "function:get_admin_dashboard": { kind: "now", why: "a trial's session chip counts the seats holding their place that overlap the session (count_held_seats), the number its per-session cap is measured against" },
  "function:get_product_sessions_board": { kind: "now", why: "a date's register on the sessions board is the seats holding their place on it, booked ahead included, the seats its held count counts" },
  "function:get_session_seat_counts": { kind: "now", why: "each bookable trial session's count is the seats holding their place that overlap it, the number its cap is measured against" },
  "function:set_group_member_minecraft": { kind: "now", why: "a gedu edits a gamer's account through a seat placed in their group now: an ended seat would let them edit a gamer who left" },
  "function:set_group_member_roblox": { kind: "now", why: "a gedu edits a gamer's account through a seat placed in their group now: an ended seat would let them edit a gamer who left" },
  "function:trial_bookings_off_plan": { kind: "now", why: "the trial seats holding their place whose session left the plan: a booking still to come or under way is what an edit that moves or removes its session must not strand" },
  "function:trial_dates_already_run": { kind: "now", why: "the trial seats holding their place whose session has ended, read before an edit changes the plan, so its refusal names those dates apart" },
  "function:unplaced_seats_now": { kind: "now", why: "the unassigned inbox is the seats holding their place, started or still to start, with no placement holding one: an ended seat would sit in it for ever" },
  "policy:gedu_group_assignments.customers_read_assignments_via_gamers": { kind: "now", why: "a family reads who staffs their gamer's product while they hold a seat on it, from booking (holds_place_on_product)" },

  // --- at-session ----------------------------------------------------------
  "function:group_placements_document": { kind: "at-session", why: "every placement a group has had with its bounds, for the session document to place each session's register by the overlap rule; a live-only read would rewrite past registers with today's roster" },
  "function:group_members_during": { kind: "at-session", why: "the one overlap rule: the seats placed in the group at some point during the session, paused or not, which the register (group_placements_during) narrows and the session report mail asks" },
  "function:session_room_placements": { kind: "at-session", why: "who a session's room admits now: the seats on the window's register (group_placements_during) with a placement nobody ended by now, or a trial's whose session ran its course, which it reads off the seat's end cause" },
  "function:klaviyo_attendance_marked": { kind: "at-session", why: "an attendance mark is attributed to the seat on the session's register, so a gamer who has since left or moved is still the one marked" },
  "function:klaviyo_session_cancellation_changed": { kind: "at-session", why: "files the parents of the seats on the cancelled session's register, so a seat that has since ended or moved still has its first session re-read" },
  "function:was_seated_at_a_session": { kind: "at-session", why: "whether a seat of the enrollment was on the register of a session that has started and ran: a family's card outlives its seats only then" },

  // --- history -------------------------------------------------------------
  "function:enqueue_klaviyo_parents_of_location": { kind: "history", why: "an over-wide fan-out: re-snapshotting a family whose seat ended costs one profile sync and changes nothing" },
  "function:enqueue_klaviyo_parents_of_product": { kind: "history", why: "an over-wide fan-out: re-snapshotting a family whose seat ended costs one profile sync and changes nothing" },
  "function:get_my_family_product_feed": { kind: "history", why: "an enrollment's page shows the group of its latest placement, ended or not, bounded at the instant its last seat ended" },
  "policy:enrollments.customer_select_own_enrollments": { kind: "history", why: "a parent reads every enrollment they paid a seat of: a card never leaves My SOG, and each read on top says which periods it means" },
  "policy:enrollments.gamer_select_own_enrollments": { kind: "history", why: "a gamer reads every enrollment of their own: a card never leaves My SOG, and each read on top says which periods it means" },
  "policy:family_subscriptions.customer_select_own_family_subscriptions": { kind: "history", why: "a parent reads every subscription they pay or paid: billing keeps an ended one's Stripe customer, and each read on top says which it means" },
  "policy:seat_placements.customer_select_own_seat_placements": { kind: "history", why: "a parent reads every placement of a seat they pay for, ended ones included: a card and its page show where the gamer was, and each read on top says which periods it means" },
  "policy:seat_placements.gamer_select_own_seat_placements": { kind: "history", why: "a gamer reads every placement of their own seats, ended ones included, for the same reason as their parent" },
  "policy:seats.customer_select_own_seats": { kind: "history", why: "a parent reads every seat they pay for, ended ones included: their history is theirs, and each read on top says which periods it means" },
  "policy:seats.gamer_select_own_seats": { kind: "history", why: "a gamer reads every seat of their own, ended ones included: their history is theirs, and each read on top says which periods it means" },

  // --- writer --------------------------------------------------------------
  "function:admin_move_dated_seat": { kind: "writer", why: "ends or cancels the dated seat it was handed through end_seat and starts one on the target date in the same enrollment; it refuses a seat that has ended or whose session has" },
  "function:admin_move_seat": { kind: "writer", why: "ends the seat it was handed and starts one on the target; it refuses a seat that has ended, and any seat on a trial" },
  "function:admin_remove_seat": { kind: "writer", why: "hands the seat it was given to end_seat once no live subscription stands behind it, which ends it or, not started yet, cancels it" },
  "function:apply_group_changes": { kind: "writer", why: "regroups the seats the panel named, skipping one that no longer holds its place, so an ended seat keeps the group it ended in" },
  "function:admin_switch_club": { kind: "writer", why: "ends the seat it was handed and starts one on the target club; it refuses a seat that has ended, and any seat on a trial" },
  "function:cancel_my_enrollment": { kind: "writer", why: "ends, or before a trial session cancels, the seat of the caller's enrollment that holds its place" },
  "function:refuse_unmarked_session": { kind: "writer", why: "a gate of the writers of a seat or a place in a date's line, under the product lock: refuses while the participant's last dated seat's session ran unmarked; it reads ended seats for that, because an unmarked session is history" },
  "function:upcoming_seat_id": { kind: "writer", why: "the seat writers' already-enrolled gate under the product lock: a seat holding its place and, if dated, whose session has not ended by the clock" },
  "function:confirm_booking": { kind: "writer", why: "starts the booking's seat, refusing a second held seat on the product" },
  "function:create_booking": { kind: "writer", why: "books a place, refusing a participant who already holds a seat and measuring the cap with count_held_seats" },
  "function:demote_to_waitlist": { kind: "writer", why: "ends the held seat it was handed and files its waitlist entry; a dated seat whose session has ended holds no booking up and is refused" },
  "function:end_passed_dated_seat": { kind: "writer", why: "under the product lock, ends the participant's dated seat that still holds its day after its session ended, before the next is written or a place in line filed" },
  "function:end_seat": { kind: "writer", why: "the one way a seat ends, or, not started yet, is cancelled: it reads the row to answer noop on one already ended" },
  "function:erase_enrollments": { kind: "writer", why: "the one deletion of enrollments and their seats, for erasure" },
  "function:join_waitlist": { kind: "writer", why: "files a waitlist entry, refusing a participant who holds a seat on the product" },
  "function:start_seat": { kind: "writer", why: "the one way a seat starts, in the participant's enrollment, with its placement when a group is chosen" },
  "function:validate_placement_periods": { kind: "writer", why: "the trigger keeping a placement inside its seat's period: it reads the seat's bounds, whatever they are" },
  "function:validate_pause_periods": { kind: "writer", why: "the trigger keeping a pause inside its seat's period: it reads the seat's bounds, whatever they are" },
  "function:sync_seat_pause": { kind: "writer", why: "writes the pause of the seat it was handed, under the product lock; a seat that has ended answers noop (is_held_seat)" },
  "function:validate_seat_periods": { kind: "writer", why: "the trigger refusing overlapping seats of one enrollment: it reads every period, ended ones included, because overlap with history is the defect" },
  "policy:enrollments.admin_full_access_enrollments": { kind: "writer", why: "admits an admin to every row: which periods a read means is the reader's own filter, each classified here" },
  "policy:family_subscriptions.admin_full_access_family_subscriptions": { kind: "writer", why: "admits an admin to every row: which periods a read means is the reader's own filter, each classified here" },
  "policy:seats.admin_full_access_seats": { kind: "writer", why: "admits an admin to every row, any period: which periods a read means is the reader's own filter, each classified here" },

  // --- by-id ---------------------------------------------------------------
  "function:seat_first_session_back_at": { kind: "by-id", why: "the one seat whose pause it reads, by id: its end bounds the sessions it may name, and its period is otherwise its callers' to ask" },
  "function:pause_state": { kind: "by-id", why: "the seat's computed field for its pause as an admin is shown it, reading only the pauses of the seat row it is handed; whether that seat holds its place is the read's own question" },
  "function:klaviyo_seat_placement_changed": { kind: "by-id", why: "the parent of the seat a placement hangs off, to file them for a profile sync; the seat's period cannot matter, since an ended seat's record changes too" },
  "function:resolve_my_enrollment": { kind: "by-id", why: "resolves an enrollment or seat id in a link to its enrollment, whatever the seat's period: an emailed link to an ended seat keeps working" },
};

export interface TsSeatRead extends SeatRead {
  /** The function or handler the read sits in; it must appear before the read. */
  in: string;
}

/**
 * TypeScript readers under `src/`, by file, in the order they appear in it: every
 * `.from()` of `seats`, `enrollments` or `family_subscriptions`, and every embed
 * of one in a select string.
 */
export const TS_SEAT_READERS: Record<string, readonly TsSeatRead[]> = {
  "src/app/api/admin/products/[id]/seats/[seatId]/date/route.ts": [
    { in: "handler", kind: "by-id", why: "the IDOR check that the seat is on this product; admin_move_dated_seat checks its period and its session" },
  ],
  "src/app/api/admin/products/[id]/seats/[seatId]/route.ts": [
    { in: "handler", kind: "by-id", why: "the IDOR check that the seat is on this product; demote_to_waitlist checks its period" },
  ],
  "src/app/api/gedu/sessions/email-report/route.ts": [
    { in: "readMemberSeats", kind: "by-id", why: "the seats group_members_during names as the group's members over the session, by id: that is the at-session read" },
    { in: "readMemberSeats", kind: "by-id", why: "each member seat's own enrollment, for its participant" },
  ],
  "src/app/api/webhooks/stripe/products/route.ts": [
    { in: "handleCheckoutCompleted", kind: "writer", why: "inserts the subscription for the seat just started" },
    { in: "handleInvoicePaid", kind: "by-id", why: "the renewal's own subscription, by its Stripe id" },
    { in: "handleInvoicePaid", kind: "by-id", why: "the product of the seat that subscription pays for" },
    { in: "handleSubscriptionUpdated", kind: "by-id", why: "by Stripe id, and an ended subscription returns before any write" },
    { in: "handleSubscriptionUpdated", kind: "by-id", why: "the product of the seat that subscription pays for, for the resumption payment" },
    { in: "handleSubscriptionUpdated", kind: "writer", why: "updates the row just read" },
    { in: "handleSubscriptionDeleted", kind: "by-id", why: "by Stripe id; ending an already ended seat is a noop" },
  ],
  "src/lib/klaviyo-sync/sync.server.ts": [
    { in: "stillGone", kind: "by-id", why: "whether each seat of a stored SV Seat record still exists, by its id, whatever its period: only a deleted seat's record is deleted, and an ended seat keeps its record" },
  ],
  "src/lib/minecraft/join-check.server.ts": [
    { in: "loadJoinCheck", kind: "now", why: "the gamers' seats that hold their place (is_held), each with whether it is live (is_live), which the join check admits on" },
    { in: "loadJoinCheck", kind: "by-id", why: "each seat's own enrollment, for its product" },
  ],
  "src/services/admin-business/admin-business.service.ts": [
    { in: "readSeats", kind: "history", why: "the business figures are counted over time: each seat is a span, so ended seats are what last month's figures, the stops and a past month's gamers per gedu are made of" },
    { in: "readSubscriptions", kind: "history", why: "recurring revenue at the end of last month counts subscriptions that have ended since" },
  ],
  "src/services/billing/billing.server.ts": [
    { in: "resolveBillingAccountsViaRls", kind: "history", why: "an ended subscription covers nobody and is left out of an account's list, but its Stripe customer stays, its invoices and cards still the family's" },
    { in: "resolveBillingAccountsViaRls", kind: "history", why: "the seat of each subscription, read with it before the ended ones are skipped" },
    { in: "resolveBillingAccountsViaRls", kind: "history", why: "that seat's enrollment, for the child's name and the club's" },
    { in: "resolveSeatStripeCustomerId", kind: "by-id", why: "the Stripe customer behind one seat, which stays the family's after it ends" },
    { in: "ownsStripeCustomer", kind: "history", why: "an ownership proof: any subscription the parent ever had shows the Stripe customer is theirs" },
  ],
  "src/services/enrollments/enrollments.service.ts": [
    { in: "getPauseStatesForSeats", kind: "by-id", why: "the pause of each seat its caller names, by id, for the registrations tool's seats, which the groups snapshot already read as holding their place now; the pause itself is the database's answer now (pause_state)" },
    { in: "getSeatCounts", kind: "now", why: "the picker locks a child out as signed up while a seat holds its place (is_held); an ended seat leaves them free to sign up again" },
    { in: "getConfirmation", kind: "by-id", why: "the seat a confirmation link names, which reads as null unless it holds its place (is_held)" },
    { in: "getConfirmation", kind: "by-id", why: "that seat's own enrollment, for the participant's name" },
    { in: "getConfirmationByCheckoutSession", kind: "by-id", why: "the seat the booking started, which reads as seat_gone unless it holds its place (is_held)" },
    { in: "buildGamerEnrollmentsQuery", kind: "history", why: "the admin user page lists every product a gamer was ever enrolled on" },
    { in: "buildGamerEnrollmentsQuery", kind: "history", why: "every seat of those enrollments, so the page shows each period" },
    { in: "buildMyEnrollmentsQuery", kind: "at-session", why: "My SOG shows one card per enrollment while its seat holds its place (is_held), and once it holds none only if its participant was on a session's register (was_seated_at_a_session); an ended one draws as finished" },
    { in: "buildMyEnrollmentsQuery", kind: "history", why: "every seat of the enrollment, from which the card's current or last seat is picked" },
    { in: "buildMyEnrollmentsQuery", kind: "history", why: "each seat's subscription, for the cancel dialog's payment split, whatever its state" },
  ],
  "src/services/enrollments/move-seat.server.ts": [
    { in: "hasLiveSubscription", kind: "by-id", why: "the subscription of the seat the route names; its Stripe status decides, anything but cancelled" },
    { in: "checkNoSubscriptionMove", kind: "by-id", why: "the seat the route names, refused when it has ended, as the RPC refuses it" },
  ],
  "src/services/enrollments/switch-club.server.ts": [
    { in: "checkSwitchClub", kind: "by-id", why: "the seat the route names, refused when it has ended, as the RPC refuses it" },
    { in: "checkSwitchClub", kind: "by-id", why: "the subscription of that seat; its Stripe status decides, anything but cancelled" },
    { in: "holdsPlaceOnTarget", kind: "now", why: "a seat on the target collides only while it holds its place (is_held); an ended one is the enrollment the new seat joins" },
  ],
  "src/services/leaving-feedback/leaving-feedback.service.ts": [
    { in: "LEAVING_FEEDBACK_COLUMNS", kind: "history", why: "an answer stays whatever became of its seat: whether the place ended is what the admin page shows" },
    { in: "LEAVING_FEEDBACK_COLUMNS", kind: "history", why: "that seat's enrollment, for the product and the child" },
    { in: "LEAVING_FEEDBACK_COLUMNS", kind: "history", why: "the seat's subscription, ended or not, says whether the place is ending" },
  ],
  "src/services/partner/partner-roblox-research.server.ts": [
    { in: "RESEARCH_SEAT_COLUMNS", kind: "by-id", why: "each seat's own enrollment, its path to the Programme scope; the seats query states the period" },
    { in: "fetchPlaces", kind: "now", why: "the research rows are the places live now (is_live)" },
  ],
  "src/services/partner/partner-scope.server.ts": [
    { in: "IN_SCOPE_SEAT_EMBED", kind: "by-id", why: "each seat's own enrollment, its path to the Programme scope; the seats query states the period" },
    { in: "inScopeSeatsQuery", kind: "now", why: "the partner sees the places live now (is_live)" },
  ],
};
