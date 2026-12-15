/**
 * Every reader of waitlist entries, and whether it means the open entries.
 *
 * A waitlist entry is a place in line, deleted when it leaves the line. On a
 * product selling seats by session it waits for one date, and once that date's
 * session has ended it waits for nothing: it is dead, and nothing sweeps it
 * away — the participant's next join or booking deletes it. So a read of
 * `waitlist_entries` that never asks counts a family in a line for a session
 * that is over. This registry is where each read says which it means;
 * `tests/unit/waitlist-reader-completeness.test.ts` fails on a read missing
 * from it, on an entry whose read is gone, and on an `open` read that does not
 * carry its mark.
 *
 * - `open`: the entries still waiting for something. Mark: a call to
 *   `waitlist_entry_is_open(`, or to an `open` function of this registry; in
 *   TypeScript, the query selecting or filtering on the entry's computed field
 *   `is_open` — the database's answer, so no read decides it on its own clock.
 * - `by-id`: one entry reached by its own id, the row handed to a computed
 *   field, or the one entry of a participant on a product whose entries cannot
 *   die; the reason says why its standing is checked elsewhere or cannot
 *   matter. No mark.
 * - `writer`: writes or deletes entries, or guards their writes; what it
 *   touches is decided by the caller or the row it was handed. No mark.
 * - `fan-out`: files every parent an entry names for a Klaviyo refresh, dead
 *   ones included, since the refresh reads the snapshot, which asks. No mark.
 * - `every`: deliberately every entry, dead ones included; the reason says
 *   why. No mark.
 */

export type WaitlistReadKind = "open" | "by-id" | "writer" | "fan-out" | "every";

export interface WaitlistRead {
  kind: WaitlistReadKind;
  why: string;
}

/**
 * Database readers, keyed `function:<name>`, `view:<name>` or
 * `policy:<table>.<name>`: every one whose definition in `supabase/schema/`
 * names `waitlist_entries` outside a comment, and every policy on the table.
 */
export const DB_WAITLIST_READERS: Record<string, WaitlistRead> = {
  // --- open ----------------------------------------------------------------
  "function:get_admin_dashboard": { kind: "open", why: "the waitlist attention flag counts the families still waiting, per product or, on a product selling seats by session, per date, and the live offers among them" },
  "function:get_klaviyo_parent_snapshots": { kind: "open", why: "a parent's Klaviyo profile lists the places in line they hold now: a place whose session is over is none" },
  "function:get_my_waitlist_positions": { kind: "open", why: "a family's cards show each place they hold in its line; a dead entry holds no place and has no card" },
  "function:get_product_groups_with_details": { kind: "open", why: "the groups panel's waitlist column is who an admin can still promote or offer a seat to" },
  "function:get_product_seat_counts": { kind: "open", why: "the public waitlist count is the families still waiting" },
  "function:get_product_sessions_board": { kind: "open", why: "each date's line on the board is who still waits for it, in order, with the live offers among them" },
  "function:get_session_seat_counts": { kind: "open", why: "each bookable date's line size is the entries still waiting for it" },
  "function:get_waitlist_position": { kind: "open", why: "an entry's place in its line, through waitlist_position, which a dead entry does not have" },
  "function:waitlist_position": { kind: "open", why: "the one count of a place in its line: none for a dead entry, and a date's entries are open or dead together, so no open entry counts a dead one" },

  // --- by-id ---------------------------------------------------------------
  "function:is_open": { kind: "by-id", why: "the computed field deciding the standing of the row it is handed: it is the open rule, not a reader of the line" },
  "function:seat_offer_deadline": { kind: "by-id", why: "the computed field deciding the offer deadline of the row it is handed, which on a date's entry is its session's end, so a dead entry's offer has lapsed" },

  // --- writer --------------------------------------------------------------
  "function:admin_add_to_waitlist": { kind: "writer", why: "files a place for a date refuse_closed_date holds open, once drop_dead_waitlist_entry has deleted the participant's dead one, so any entry it then finds is open and refuses the add" },
  "function:admin_move_waitlist_entry": { kind: "writer", why: "deletes the entry it was handed, dead or not, and files it again for another date, one refuse_closed_date holds open" },
  "function:admin_remove_waitlist_entry": { kind: "writer", why: "deletes the entry it was handed, dead or not: an admin clearing a dead place is clearing it" },
  "function:claim_expired_seat_offer_notifications": { kind: "writer", why: "claims lapsed offers, a dead entry's included: its offer lapsed with its session unanswered, which staff hear about like any other" },
  "function:confirm_booking": { kind: "writer", why: "the duplicate check reads the participant's entry on the product: a dated booking reaches it from create_booking, which dropped a dead one first, and a paid product's entries carry no date and never die" },
  "function:create_booking": { kind: "writer", why: "the already-enrolled gate, read after drop_dead_waitlist_entry deleted the participant's dead entry under the product lock, so every entry it sees is open" },
  "function:demote_to_waitlist": { kind: "writer", why: "files the entry of a seat it ends, for a date refuse_closed_date holds open on a product selling seats by session" },
  "function:drop_dead_waitlist_entry": { kind: "writer", why: "deletes the participant's dead entry, the one way a dead entry leaves" },
  "function:join_waitlist": { kind: "writer", why: "files an entry, after deleting the participant's dead one; its idempotency read then sees only an open entry" },
  "function:leave_my_waitlist_spot": { kind: "writer", why: "deletes the family's own entry they named, dead or not" },
  "function:promote_from_waitlist": { kind: "writer", why: "deletes the entry it was handed and starts its seat; the date it is booked onto, its own or another, is refused by bookable_dated_seat once its session has ended" },
  "function:respond_seat_offer": { kind: "writer", why: "answers the entry it was handed; a dead entry's offer lapsed with its session, so an accept answers expired" },
  "function:send_seat_offer": { kind: "writer", why: "stamps an offer on the entry it was handed; a dead entry's deadline is already past, which refuses the offer" },
  "function:update_product": { kind: "writer", why: "deletes every entry of a product whose waitlist is turned off, dead ones with them" },
  "function:validate_seat_has_no_waitlist_entry": { kind: "writer", why: "the trigger refusing a seat beside any entry of the participant on the product, dead or not: the seat writers drop a dead entry first (drop_dead_waitlist_entry)" },
  "policy:waitlist_entries.admin_full_access_waitlist_entries": { kind: "writer", why: "admits an admin to every row: which entries a read means is the reader's own filter, each classified here" },

  // --- fan-out -------------------------------------------------------------
  "function:enqueue_klaviyo_parents_of_location": { kind: "fan-out", why: "files every parent holding an entry on a product at the location for a profile refresh" },
  "function:enqueue_klaviyo_parents_of_product": { kind: "fan-out", why: "files every parent holding an entry on the product for a profile refresh" },
  "function:klaviyo_session_cancellation_changed": { kind: "fan-out", why: "files every parent holding an entry for the cancelled or restored date, whose openness the cancellation decides" },

  // --- every ---------------------------------------------------------------
  "policy:waitlist_entries.customer_select_own_waitlist_entries": { kind: "every", why: "a parent reads every entry they hold, dead ones included: whether one still waits is the reader's question, asked through is_open" },
  "policy:waitlist_entries.gamer_select_own_waitlist_entries": { kind: "every", why: "a gamer reads every entry of their own, dead ones included, for the reason the parent's policy does" },
};

export interface TsWaitlistRead extends WaitlistRead {
  /** The function or handler the read sits in; it must appear before the read. */
  in: string;
}

/**
 * TypeScript readers under `src/`, by file, in the order they appear in it:
 * every `.from("waitlist_entries")` and embed of the table in a select string.
 */
export const TS_WAITLIST_READERS: Record<string, readonly TsWaitlistRead[]> = {
  "src/app/api/admin/products/[id]/waitlist/[waitlistEntryId]/route.ts": [
    { in: "handler", kind: "by-id", why: "the IDOR guard: the entry the URL names is on the product it names; the RPC it then calls decides its standing" },
  ],
  "src/app/api/waitlist/seat-offer/route.ts": [
    { in: "handler", kind: "by-id", why: "the family's own entry with its offer stamp; respond_seat_offer checks the deadline, which a dead entry has passed" },
  ],
  "src/lib/seat-offer.server.ts": [
    { in: "resolveSeatOfferLink", kind: "by-id", why: "the entry the signed link names, classified by its offer deadline, which a dead entry has passed" },
    { in: "resolveSeatOfferDeadEnd", kind: "by-id", why: "the entry the refused link names, classified the same way" },
  ],
  "src/services/admin-business/admin-business.service.ts": [
    { in: "readWaitlistPlaces", kind: "open", why: "the waitlist places held now, for the engagement figures" },
  ],
  "src/services/enrollments/enrollments.service.ts": [
    { in: "getSeatCounts", kind: "open", why: "a child the shop shows as waitlisted is one still waiting; a dead place leaves them free to sign up" },
    { in: "getConfirmation", kind: "by-id", why: "the confirmation page of the place a family just took, by its id, moments after joining" },
    { in: "buildGamerWaitlistQuery", kind: "open", why: "the admin user page lists the places a gamer still holds" },
    { in: "buildMyWaitlistQuery", kind: "open", why: "a family's waitlist cards are the places they still hold" },
  ],
  "src/services/enrollments/switch-club.server.ts": [
    { in: "holdsPlaceOnTarget", kind: "by-id", why: "the participant's one entry on the target club, a product that takes no date, so its entries never die" },
  ],
  "src/services/partner/partner-roblox-research.server.ts": [
    { in: "readRobloxResearch", kind: "open", why: "the research rows are the places children hold now" },
  ],
  "src/services/partner/partner-scope.server.ts": [
    { in: "inScopeWaitlistQuery", kind: "open", why: "the partner sees the places in line held now" },
  ],
};
