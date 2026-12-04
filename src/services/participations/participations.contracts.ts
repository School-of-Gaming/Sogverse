import { z } from "zod";
import { SUPPORTED_CURRENCIES } from "@/lib/constants/currency";
import { Constants, type PurchaseShape } from "@/types";
import { conversionEventIdValue } from "@/lib/marketing-events";
import { plannedSessionRow } from "@/lib/planned-sessions";

/**
 * Response of POST /api/checkout/products/create — the signup outcomes: paid
 * (redirect to Stripe Checkout), free (instantly active participation),
 * external/municipality (instantly active, invoiced off-platform), or product
 * full. `free_confirmed` and `external_confirmed` are distinct outcomes but the
 * client treats both the same way — navigate to the confirmation page.
 */
export const createParticipationResponse = z.discriminatedUnion("status", [
  z.object({ status: z.literal("redirect"), checkoutUrl: z.string() }),
  z.object({ status: z.literal("free_confirmed"), participationId: z.string() }),
  z.object({
    status: z.literal("external_confirmed"),
    participationId: z.string(),
  }),
  z.object({ status: z.literal("full") }),
]);

export type CreateParticipationResponse = z.infer<
  typeof createParticipationResponse
>;

/**
 * The 409 the checkout route answers when an earlier Checkout Session for the
 * same seat has already completed: the payment is on its way to the webhook, so
 * a second Session would charge the family twice. It carries a code because the
 * signup panel has a translated sentence for it rather than the route's text.
 */
export const CHECKOUT_ALREADY_PAID_CODE = "checkout_already_paid";

/**
 * The consent documents the parent ticked on their way to this request — the
 * slugs of `consent_documents` rows, one per box. Shared by both enrolment
 * doors, because a place in a queue is held to the same conditions as a seat.
 *
 * **Optional on the wire, and deliberately not validated against anything.**
 * The only authority on what a product requires is the database, and
 * `record_required_consents` inside the enrolment RPC is what compares the two:
 * it refuses with `check_violation` naming every document the caller left out,
 * and both enrolment routes disclose that message verbatim. A shape rule here
 * could only produce a second, vaguer refusal for the same fact — and an
 * *absent* field is the same claim as an empty array, so omitting it reaches
 * the RPC and gets the authoritative answer rather than a 400 that says less.
 *
 * Sending a slug the product does not require is not an error either: the RPC
 * writes one acceptance per REQUIRED document and ignores the rest, so a client
 * holding a stale requirement set records nothing extra.
 */
const consentedDocuments = z.array(z.string()).optional();

/**
 * What both enrolment doors carry for the row they create beyond who and what,
 * because a place in a queue is a booking too.
 */
const seatAnswersBody = {
  /**
   * The parent's answer to the product's School of Gaming mailing box: present
   * exactly when the panel showed it, `false` for a box left unticked. Absent
   * means the box was not asked, which the row stores as NULL.
   */
  schoolOfGamingMarketingOptIn: z.boolean().optional(),
  /**
   * The id the panel pushes its `enrolment` event under, so the route's
   * conversion report for the same seat or queue place shares it and each
   * platform counts the two as one.
   */
  eventId: conversionEventIdValue,
};

// Spelled out rather than derived so the compiler checks it against the shared
// union — adding a shape there fails the build until it is decided here too.
const purchaseShape = z.enum([
  "subscription_monthly",
  "single_payment",
  "free",
  "external",
] as const satisfies readonly PurchaseShape[]);

/**
 * Request body of POST /api/checkout/products/create. The purchase shape and
 * currency are enums rather than free strings so the route never has to ask
 * "is this one of the four we support?" after the fact — and the coherence
 * rules the shape must satisfy against the product's billing mode stay in the
 * route, because they need the product row to decide.
 */
export const createCheckoutBody = z.object({
  productId: z.string().min(1, "productId is required"),
  participantId: z.string().min(1, "participantId is required"),
  purchaseShape,
  currency: z.enum(SUPPORTED_CURRENCIES),
  consentedDocuments,
  ...seatAnswersBody,
});

/**
 * Request body of POST /api/participations/waitlist.
 *
 * `.uuid()` rather than `.min(1)` because these ids go straight into a `uuid`
 * RPC parameter: a merely non-empty string reaches Postgres, fails to cast, and
 * comes back as `22P02` — which is not a status the route maps, so a
 * malformed-input request is logged and answered as a 500 instead of the 400 it
 * is. Rejecting the shape here keeps the classification honest.
 */
export const joinWaitlistBody = z.object({
  productId: z.string().uuid("productId must be a UUID"),
  participantId: z.string().uuid("participantId must be a UUID"),
  consentedDocuments,
  ...seatAnswersBody,
});

/**
 * Request body of DELETE /api/participations/waitlist — giving up a spot. The
 * participation is the only input; who may give it up is decided from
 * `auth.uid()` inside the RPC, never from the body. `.uuid()` for the same
 * 22P02 reason as the join body above.
 */
export const leaveWaitlistBody = z.object({
  participationId: z.string().uuid("participationId must be a UUID"),
});

/**
 * Response of DELETE /api/participations/waitlist. Only the outcome kind
 * crosses the wire: the client's three jobs — stop showing the card, keep the
 * button locked, refetch — are the same for every outcome, and the ids the RPC
 * echoes back are ones the caller already had.
 */
export const leaveWaitlistResponse = z.object({
  kind: z.enum(["left", "noop", "not_found"]),
});

export type LeaveWaitlistResponse = z.infer<typeof leaveWaitlistResponse>;

/** The longest leaving comment the database keeps (chk_leaving_feedback_comment_length). */
export const LEAVING_COMMENT_MAX_LENGTH = 2000;

/**
 * Request body of POST /api/participations/cancel — a parent cancelling a seat
 * they hold, with an optional reason and comment. Who may cancel is decided
 * from `auth.uid()` inside the RPC, never from the body. A blank comment is
 * stored as none.
 */
export const cancelEnrolmentBody = z.object({
  participationId: z.string().uuid("participationId must be a UUID"),
  reason: z.enum(Constants.public.Enums.leaving_reason).optional(),
  comment: z.string().max(LEAVING_COMMENT_MAX_LENGTH).optional(),
});

export type CancelEnrolmentBody = z.infer<typeof cancelEnrolmentBody>;

/**
 * Response of POST /api/participations/cancel.
 *
 * - `ended` — the seat has ended; refetch.
 * - `portal` — the seat has a live subscription and is still held; navigate
 *   the whole page to `url`, Stripe's portal, where the parent cancels it.
 * - `subscription_pending` — the seat's subscription is still being set up by
 *   the payment that bought it; nothing changed, try again shortly.
 * - `not_active` / `not_found` — the seat is no longer one the caller can
 *   cancel (it ended, or is a place in line, or is not theirs); refetch.
 *   Answered as 200s like the waitlist leave, so a prober learns nothing from
 *   a status code.
 */
export const cancelEnrolmentResponse = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ended") }),
  z.object({ kind: z.literal("portal"), url: z.string() }),
  z.object({ kind: z.literal("subscription_pending") }),
  z.object({ kind: z.literal("not_active") }),
  z.object({ kind: z.literal("not_found") }),
]);

export type CancelEnrolmentResponse = z.infer<typeof cancelEnrolmentResponse>;

/**
 * Response of POST /api/participations/waitlist.
 *
 * `idempotent` is the RPC's own flag, relayed to the browser rather than kept
 * on the server. The join is idempotent by design and answers a replay — a
 * stale tab resubmitting, a browser retrying, a second parent joining a gamer
 * who already holds a place — with the existing row, shape-identically to a
 * fresh insert. So the flag is the only thing that tells the two apart, and
 * anything the browser must do exactly once per place in line (the marketing
 * push) has to see it or it counts the replays too. The route already gates its
 * confirmation mail and its server-side conversion on the same flag; this is
 * what lets the browser gate on the same fact rather than a weaker guess.
 *
 * `status` is the row's status and not necessarily `waitlisted` — a second
 * parent joining a gamer who already holds a seat gets `active` back, at
 * position 0. It is the generated enum rather than a bare string so that a
 * caller branching on it is comparing against a member the compiler knows,
 * which is what makes a mistyped branch a build failure instead of a condition
 * that is quietly never true.
 */
export const joinWaitlistResponse = z.object({
  participationId: z.string(),
  waitlistPosition: z.number(),
  status: z.enum(Constants.public.Enums.participation_status),
  /** False when this call created the row; true when it recognised an existing one. */
  idempotent: z.boolean(),
});

export type JoinWaitlistResponse = z.infer<typeof joinWaitlistResponse>;

/**
 * `create_booking` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). The no-charge shapes come back holding the seat
 * they just took. `pending` is the paid outcome: the booking is written and holds
 * nothing, and `open_checkout_sessions` names every Session still open for this
 * (product, participant), which the route expires before opening a new one.
 */
export const createBookingRpcResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("free_active"), participation_id: z.string() }),
  z.object({
    kind: z.literal("external_active"),
    participation_id: z.string(),
  }),
  z.object({
    kind: z.literal("pending"),
    booking_id: z.string(),
    open_checkout_sessions: z.array(z.string()),
  }),
  z.object({ kind: z.literal("full") }),
]);

/** The booking's own facts, which every `confirm_booking` answer carries. */
const confirmedBookingFacts = {
  booking_id: z.string(),
  customer_id: z.string(),
  participant_id: z.string(),
  product_id: z.string(),
  purchase_shape: purchaseShape,
  currency: z.string(),
};

/**
 * `confirm_booking` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). Called from the Stripe webhook once payment lands,
 * and every later write there takes its facts from this answer.
 *
 * `settled` is a seat this booking bought. `participation_id` is NULL on a
 * redelivery after that seat was cancelled: the booking stays settled and the
 * seat does not come back.
 *
 * `duplicate_payment` names the seat that was already there: the parent paid
 * twice for one (product, participant), and the route records the charge and
 * cancels a live subscription rather than writing a second seat. Its ids are NULL
 * on a repeat if that seat has since gone.
 *
 * `idempotent` is the axis a replay is told apart on. Anything that must happen
 * exactly once per seat (a confirmation email) keys on `idempotent === false`.
 */
export const confirmBookingRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("settled"),
    ...confirmedBookingFacts,
    participation_id: z.string().nullable(),
    /** False when this call created the seat; true when it recognised its own. */
    idempotent: z.boolean(),
  }),
  z.object({
    kind: z.literal("duplicate_payment"),
    ...confirmedBookingFacts,
    existing_participation_id: z.string().nullable(),
    existing_status: z.string().nullable(),
  }),
]);

/**
 * `join_waitlist` RPC result (Json in codegen; structure from
 * supabase/schema/functions/).
 *
 * `idempotent` is the same axis, with the same polarity, as
 * `confirm_booking`'s above, and for the same reason: the RPC returns
 * an existing waitlisted or active row shape-identically to a fresh
 * insert, so this flag is the only thing that tells a replay apart. False only
 * on the call that ran the INSERT. Required rather than optional — an optional
 * flag would let `!idempotent` pass vacuously on a shape that had lost it.
 *
 * `status` is the row's status, not necessarily `waitlisted`: a second parent
 * joining a gamer who already holds a seat gets `active` (with position 0)
 * rather than a place in line, which is why anything wording itself as "on the
 * waitlist" has to read this too.
 */
export const joinWaitlistRpcResult = z.object({
  participation_id: z.string(),
  waitlist_position: z.number(),
  status: z.string(),
  /** False when this call created the row; true when it recognised an existing one. */
  idempotent: z.boolean(),
});

/**
 * Body of POST /api/admin/products/[id]/participations — admin comp-enrollment.
 * The product comes from the URL path, so the body names only the participant.
 */
export const adminEnrollParticipantBody = z.object({
  participantId: z.string().min(1, "participantId is required"),
});

/**
 * Body of PATCH /api/admin/products/[id]/participations/[participationId] — the
 * admin waitlist actions on one row.
 *
 * `promote` and `demote` are the groups-panel drag UI: `promote` carries the
 * drop target (`groupId` null = unassigned inbox); `demote` sends an active
 * gamer to the back of the waitlist (no target).
 *
 * `invite` is the seat offer and is a different kind of act, which is
 * why it is a third action rather than a flag on `promote`: it grants nothing.
 * It asks a waitlisted family whether they can still come, and the seat moves
 * only if they say yes. It carries no target because the product it is allowed
 * on has exactly one group by definition — that is the condition that makes the
 * question answerable without asking the family to choose.
 */
export const waitlistTransitionBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("promote"), groupId: z.string().nullable() }),
  z.object({ action: z.literal("demote") }),
  z.object({ action: z.literal("invite") }),
]);

export type WaitlistTransitionBody = z.infer<typeof waitlistTransitionBody>;

/**
 * `get_waitlist_position` RPC result. Codegen types it as a bare `number`, but
 * the function returns NULL when the row is unknown, not waitlisted, or not
 * owned by the caller — so the live shape is nullable. Parsing through this
 * schema restores the truth the generator drops (see supabase/CLAUDE.md).
 */
export const waitlistPositionResult = z.number().int().positive().nullable();

/**
 * `get_my_waitlist_positions` RPC result — the set-valued sibling of the above,
 * one row per waitlisted participation the caller is party to. Codegen types
 * the `RETURNS TABLE` columns as non-null, which the function body does
 * guarantee (`id` is the primary key and the position is a `COUNT`), so this
 * schema is not correcting nullability — it pins the *contents*: a position is
 * a 1-based rank, and a zero or negative one would mean the derivation had gone
 * three-valued against a NULL `waitlisted_at`. The db test parses live RPC
 * output through it.
 */
/**
 * `get_my_planned_sessions` rows: one per (seat, planned session) the caller is
 * party to, each with whether the seat's group cancelled it. Strict, because a
 * family learns only that a date is cancelled — a reason or an author riding
 * along fails the parse. The session itself is parsed by the shared plan row
 * schema, so the cards read the same `PlannedSession` every other reader of the
 * plan does.
 */
export const myPlannedSessions = z.array(
  z
    .object({
      participation_id: z.string(),
      session_date: z.string(),
      starts_at: z.string(),
      ends_at: z.string(),
      cancelled: z.boolean(),
    })
    .strict()
    .transform(({ participation_id, ...session }) => ({
      participationId: participation_id,
      session: plannedSessionRow.parse(session),
    })),
);

export const myWaitlistPositions = z.array(
  z.object({
    participation_id: z.string(),
    waitlist_position: z.number().int().positive(),
  }),
);

/**
 * `leave_my_waitlist_spot` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). `left` when the row was waitlisted and is now
 * gone; `noop` when it had already moved on (an admin promotion landing first);
 * `not_found` when no row with that id belongs to the caller — deliberately the
 * same answer for a stranger's id and a nonexistent one.
 */
export const leaveWaitlistRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("left"),
    participation_id: z.string(),
    product_id: z.string(),
  }),
  z.object({ kind: z.literal("noop"), status: z.string() }),
  z.object({ kind: z.literal("not_found") }),
]);

/**
 * `cancel_my_enrolment` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). `ended` when the seat ended with reason
 * `parent_left`; `subscription` when it carries a live subscription and was
 * left held, with what the portal session needs; `subscription_pending` when
 * its subscription has not been recorded yet; `not_active` when it is not a
 * held seat; `not_found` when no seat with that id belongs to the caller.
 */
export const cancelEnrolmentRpcResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ended"), product_id: z.string() }),
  z.object({
    kind: z.literal("subscription"),
    stripe_subscription_id: z.string(),
    stripe_customer_id: z.string(),
    subscription_status: z.enum(["active", "past_due", "incomplete", "canceling"]),
  }),
  z.object({ kind: z.literal("subscription_pending") }),
  z.object({
    kind: z.literal("not_active"),
    status: z.enum(Constants.public.Enums.participation_status),
  }),
  z.object({ kind: z.literal("not_found") }),
]);

/**
 * `promote_from_waitlist` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). `promoted` on success; `noop` when the row
 * wasn't waitlisted (already seated / cancelled) — the admin UI treats both as
 * success and lets the snapshot refetch reconcile.
 */
export const promoteFromWaitlistRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("promoted"),
    participation_id: z.string(),
    product_id: z.string(),
    group_id: z.string().nullable(),
  }),
  z.object({ kind: z.literal("noop"), status: z.string() }),
]);

/**
 * `demote_to_waitlist` RPC result (Json in codegen; structure from
 * supabase/schema/functions/).
 * `demoted` on success; `noop` when the row was already waitlisted.
 */
export const demoteToWaitlistRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("demoted"),
    participation_id: z.string(),
    product_id: z.string(),
  }),
  z.object({ kind: z.literal("noop"), status: z.string() }),
]);

/**
 * `admin_enroll_participant` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). The customer id is resolved inside the
 * function — from the child's parent link, or from the participant themselves
 * on an adult's own seat — so the route learns it from the result rather than
 * looking it up.
 */
export const adminEnrollParticipantRpcResult = z.object({
  participation_id: z.string(),
  customer_id: z.string(),
});

/**
 * `admin_remove_participation` RPC result. It delegates to `end_participation`
 * with reason `admin_removed`, so the shape is that function's: `cancelled`
 * with the details the audit line needs (the seat is ended and kept, a
 * waitlisted row deleted), or `noop` when the seat had already ended or gone.
 */
export const adminRemoveParticipationRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("cancelled"),
    product_id: z.string(),
    previous_status: z.string(),
    stripe_subscription_id: z.string().nullable(),
    reason: z.string(),
  }),
  z.object({ kind: z.literal("noop") }),
]);

/**
 * `admin_move_participation` RPC result — the ids the club-switch commit route
 * logs. There is no `kind`: the function either moves the seat or raises, so
 * every success has one shape. `group_id` is the admin's chosen group on the
 * target, or null when none was named — the shared placement rule then leaves
 * a seat on the paid target this RPC insists on in the unassigned inbox;
 * `stripe_subscription_id` is the live subscription the seat carried in, echoed
 * back so the audit line names it without a second read.
 */
export const adminMoveParticipationRpcResult = z.object({
  participation_id: z.string(),
  source_product_id: z.string(),
  target_product_id: z.string(),
  group_id: z.string().nullable(),
  stripe_subscription_id: z.string(),
});

/**
 * `admin_move_unsubscribed_participation` RPC result — the move for a seat with
 * nothing to bill. Like the club switch it either moves the seat or raises, so
 * every success has one shape. `group_id` is the admin's placement, or the
 * shared placement rule's answer for the target (null when the seat lands in
 * the unassigned inbox); `customer_id` and `participant_id` are the seat's own,
 * which the route needs to name whose consents were recorded on the target.
 */
export const adminMoveUnsubscribedParticipationRpcResult = z.object({
  participation_id: z.string(),
  source_product_id: z.string(),
  target_product_id: z.string(),
  group_id: z.string().nullable(),
  customer_id: z.string(),
  participant_id: z.string(),
});
