import { z } from "zod";

/**
 * Wire shapes for the seat offer: an admin invites one waitlisted family to a
 * seat that has opened, and they answer from their inbox or from My SOG.
 *
 * The RPC-result schemas here are written from the function bodies in
 * `supabase/schema/functions/` — `send_seat_offer`,
 * `claim_expired_seat_offer_notifications` and `respond_seat_offer`, all of
 * which return `Json` in codegen. The db tests parse real RPC output
 * through them in CI.
 */

/**
 * `send_seat_offer` result.
 *
 * `idempotent` is the same axis, with the same polarity, as `join_waitlist`'s:
 * false only on the call that actually stamped the entry, true when a LIVE offer
 * was already standing. The mail keys on it, because a first send and a replay
 * are otherwise identical answers — and a replay deliberately reports the
 * ORIGINAL `sent_at`, so a second press of Invite cannot move a deadline the
 * family is already reading in their inbox.
 *
 * `noop` is the entry having left the line (promoted, or gone) between the
 * admin's snapshot and the click. The panel refetches rather than arguing.
 */
export const sendSeatOfferRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("offered"),
    waitlist_entry_id: z.string(),
    product_id: z.string(),
    customer_id: z.string(),
    participant_id: z.string(),
    /**
     * The stamp the entry actually holds — never the caller's idea of it. The
     * emailed token is signed over this instant, so a value invented anywhere
     * but inside the RPC would mint a link that can never be redeemed.
     */
    sent_at: z.string(),
    /**
     * When the offer lapses, from the database's `seat_offer_deadline`: five
     * days after `sent_at`, or the moment the product's booking closes, the
     * end of its last planned session, when that is sooner. The family's mail states this
     * instant; nothing on this side works it out.
     */
    deadline: z.string(),
    idempotent: z.boolean(),
  }),
  z.object({ kind: z.literal("noop") }),
]);

export type SendSeatOfferRpcResult = z.infer<typeof sendSeatOfferRpcResult>;

/**
 * `respond_seat_offer` result.
 *
 * Five outcomes, and the split between the last three is what the landing page
 * and the family card both read:
 *
 * - `accepted` — a seat is theirs, started in the participant's enrollment and
 *   placed in the product's single group (or unassigned, if the product stopped
 *   having exactly one while they decided — the seat is granted either way).
 *   The waitlist entry is gone.
 * - `declined` — the entry is gone, and the identifiers ride back because the
 *   staff mail names them and they cannot be read after the delete. Two flags
 *   ride back with them, answering different questions: `within_window` says
 *   the answer beat the deadline, `already_notified` says the entry's expiry had
 *   been claimed and reported before this call read it. The caller mails on
 *   `within_window || !already_notified`, because expiry here is observed
 *   rather than scheduled — an offer nobody looked at between its deadline and
 *   a late answer was never reported to anyone, and the delete takes the last
 *   evidence of it with it. The family reads the same thank-you either way, so
 *   neither flag crosses the public wire.
 * - `expired` — the offer's deadline passed and the answer was ACCEPT. A decline is
 *   honoured however late it is, so this kind never comes back from one.
 * - `stale` — the stamp no longer matches: already answered, superseded by a
 *   re-offer, or an old link. Deliberately one kind rather than three, because
 *   the family-facing answer is the same sentence.
 * - `not_found` — no such waitlist entry. Same shape a stranger's id produces.
 */
export const respondSeatOfferRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("accepted"),
    waitlist_entry_id: z.string(),
    seat_id: z.string(),
    enrollment_id: z.string(),
    product_id: z.string(),
    group_id: z.string().nullable(),
    customer_id: z.string(),
    participant_id: z.string(),
  }),
  z.object({
    kind: z.literal("declined"),
    waitlist_entry_id: z.string(),
    product_id: z.string(),
    customer_id: z.string(),
    participant_id: z.string(),
    /** False when the deadline had already passed. */
    within_window: z.boolean(),
    /**
     * True when this offer's lapse had already been claimed and mailed to
     * staff. Read before the delete, because the delete removes the stamp it
     * comes from — and it is the half of the staff-mail decision that keeps a
     * late no from being quieter than no answer at all.
     */
    already_notified: z.boolean(),
  }),
  z.object({
    kind: z.literal("expired"),
    waitlist_entry_id: z.string(),
    product_id: z.string(),
  }),
  z.object({ kind: z.literal("stale") }),
  z.object({ kind: z.literal("not_found") }),
]);

export type RespondSeatOfferRpcResult = z.infer<
  typeof respondSeatOfferRpcResult
>;

/**
 * `claim_expired_seat_offer_notifications` result — one entry per offer this
 * call claimed, and an empty array whenever another caller got there first.
 * The claim and the mark are one statement, so the array *is* the set this
 * caller owes a mail for.
 */
export const claimedSeatOfferExpiries = z.array(
  z.object({
    waitlist_entry_id: z.string(),
    product_id: z.string(),
    customer_id: z.string(),
    participant_id: z.string(),
    sent_at: z.string(),
  }),
);

export type ClaimedSeatOfferExpiries = z.infer<typeof claimedSeatOfferExpiries>;

/**
 * Body of POST /api/seat-offer/respond — the public, token-authorized answer.
 *
 * The token is the whole credential: it names the waitlist entry and the exact
 * offer, and the reader may be signed out or signed in as somebody else. So the
 * body carries no entry id at all — one that disagreed with the token
 * would just be a second thing to reconcile.
 */
export const seatOfferRespondBody = z.object({
  token: z.string().min(1, "token is required"),
  accept: z.boolean(),
});

/**
 * Body of POST /api/waitlist/seat-offer — the same answer from inside My SOG,
 * where the session is the credential and there is no token. The route proves
 * the waitlist entry belongs to the caller before it reads the stored stamp, so
 * the body names only the entry.
 */
export const inAppSeatOfferRespondBody = z.object({
  waitlistEntryId: z.string().uuid("waitlistEntryId must be a UUID"),
  accept: z.boolean(),
});

/**
 * The answer the IN-APP respond route gives — a parent pressing Accept or
 * Decline on their own card in My SOG, where the session is the credential.
 *
 * `stale` and `not_found` collapse into `invalid`, and here that is not a
 * disclosure decision but a plain description: the caller has already proved
 * the entry is theirs, so the only thing left to say is that the card is showing
 * something no longer true and a refetch is the fix.
 */
export const seatOfferRespondResponse = z.object({
  outcome: z.enum(["accepted", "declined", "expired", "invalid"]),
});

export type SeatOfferRespondResponse = z.infer<typeof seatOfferRespondResponse>;

/**
 * The answer the EMAILED respond route gives, and the states the landing page
 * renders. One outcome wider than the in-app answer, and the signature is what
 * buys the extra width:
 *
 * - `used` — the offer this link was minted for has been consumed. The family
 *   accepted it, an admin drag-promoted them, they declined, they left the
 *   waitlist, or a newer invitation replaced this one. **Which of those it was
 *   is deliberately not said**, and that is the whole design of this outcome: a
 *   parent re-opening the mail of an offer their family already answered must
 *   not read "this expired", but they also do not need the platform narrating
 *   their own history back at them from a page carrying no session. The card
 *   points at My SOG, where the truth of what happened actually lives.
 * - `invalid` stays what it always was: we could not read this link at all.
 *
 * **Telling `used` from `invalid` is a disclosure, and it is in bounds only
 * because the token is verified first.** A valid HMAC proves we minted this
 * exact link for this exact offer, so saying it has been used tells the holder
 * about their own entry and nothing else. Everything with a bad signature — a
 * forged token, a truncated one, a guessed entry id — still gets the one
 * generic `invalid`, so nothing here lets a caller ask which waitlist entry
 * ids exist.
 *
 * `expired` is on both lists and is terminal on neither: a lapsed offer can
 * still be declined, so the page it names is a question rather
 * than a full stop.
 */
export const emailedSeatOfferRespondResponse = z.object({
  outcome: z.enum(["accepted", "declined", "expired", "used", "invalid"]),
});

export type EmailedSeatOfferRespondResponse = z.infer<
  typeof emailedSeatOfferRespondResponse
>;

/**
 * Response of POST /api/admin/seat-offers/sweep. Only the count crosses the
 * wire: the caller's job is to know whether anything happened, and the rows
 * themselves are staff mail rather than data any UI renders.
 */
export const seatOfferSweepResponse = z.object({
  claimed: z.number().int().nonnegative(),
});

export type SeatOfferSweepResponse = z.infer<typeof seatOfferSweepResponse>;
