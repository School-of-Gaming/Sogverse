import { z } from "zod";
import { SUPPORTED_CURRENCIES } from "@/lib/constants/currency";
import { Constants, type PurchaseShape } from "@/types";
import { conversionEventIdValue } from "@/lib/marketing-events";
import { seatPlannedSessionRow } from "@/lib/planned-sessions";

/**
 * Response of POST /api/checkout/products/create — the signup outcomes: paid
 * (redirect to Stripe Checkout), free (a seat started at once),
 * external/municipality (a seat started at once, invoiced off-platform), or
 * product full. `free_confirmed` and `external_confirmed` are distinct outcomes
 * but the client treats both the same way — navigate to the confirmation page
 * for the seat.
 */
export const createBookingResponse = z.discriminatedUnion("status", [
  z.object({ status: z.literal("redirect"), checkoutUrl: z.string() }),
  z.object({ status: z.literal("free_confirmed"), seatId: z.string() }),
  z.object({ status: z.literal("external_confirmed"), seatId: z.string() }),
  z.object({ status: z.literal("full") }),
]);

export type CreateBookingResponse = z.infer<typeof createBookingResponse>;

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
 * What both enrolment doors carry for the booking they write beyond who and
 * what, because a place in a queue is a booking too.
 */
const seatAnswersBody = {
  /**
   * The parent's answer to the product's School of Gaming mailing box: present
   * exactly when the panel showed it, `false` for a box left unticked. Absent
   * means the box was not asked, which the booking stores as NULL.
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
  /**
   * The session a trial is booked for, by its product-local date — the key a
   * session has everywhere. Required for a trial, which the route decides
   * from the product row; any other product names none, and the RPC refuses
   * one that does. A real calendar date, so a malformed one is a 400 here
   * rather than a cast failure in Postgres.
   */
  sessionDate: z.string().date("sessionDate must be a YYYY-MM-DD date").optional(),
  ...seatAnswersBody,
});

/**
 * Request body of POST /api/waitlist.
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
  /**
   * The date whose line to join, on a product selling seats by session, where
   * each date keeps its own waitlist: the product's own date key, as the server
   * listed it, echoed untouched. Absent on every other product.
   */
  sessionDate: z.string().date("sessionDate must be a YYYY-MM-DD date").optional(),
  consentedDocuments,
  ...seatAnswersBody,
});

/**
 * Request body of DELETE /api/waitlist — giving up a spot. The waitlist entry
 * is the only input; who may give it up is decided from `auth.uid()` inside the
 * RPC, never from the body. `.uuid()` for the same 22P02 reason as the join
 * body above.
 */
export const leaveWaitlistBody = z.object({
  waitlistEntryId: z.string().uuid("waitlistEntryId must be a UUID"),
});

/**
 * Response of DELETE /api/waitlist. Only the outcome kind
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
 * Request body of POST /api/enrollments/cancel — a parent ending the live seat
 * of an enrollment they pay for, with an optional reason and comment. Who may
 * cancel is decided from `auth.uid()` inside the RPC, never from the body. A
 * blank comment is stored as none.
 */
export const cancelEnrollmentBody = z.object({
  enrollmentId: z.string().uuid("enrollmentId must be a UUID"),
  reason: z.enum(Constants.public.Enums.leaving_reason).optional(),
  comment: z.string().max(LEAVING_COMMENT_MAX_LENGTH).optional(),
});

export type CancelEnrollmentBody = z.infer<typeof cancelEnrollmentBody>;

/**
 * Response of POST /api/enrollments/cancel.
 *
 * - `ended` — the seat has ended; refetch.
 * - `portal` — the seat has a live subscription and is still held; navigate
 *   the whole page to `url`, Stripe's portal, where the parent cancels it.
 * - `booking_cancelled` — a trial booked for a session still to come is
 *   cancelled and its place is free; refetch.
 * - `session_started` — a trial whose session is under way, which the parent
 *   can no longer cancel; nothing changed.
 * - `subscription_pending` — the seat's subscription is still being set up by
 *   the payment that bought it; nothing changed, try again shortly.
 * - `not_active` / `not_found` — the enrollment has no live seat the caller
 *   can cancel (it ended, or it is not theirs); refetch. Answered as 200s like
 *   the waitlist leave, so a prober learns nothing from a status code.
 */
export const cancelEnrollmentResponse = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ended") }),
  z.object({ kind: z.literal("booking_cancelled") }),
  z.object({ kind: z.literal("session_started") }),
  z.object({ kind: z.literal("portal"), url: z.string() }),
  z.object({ kind: z.literal("subscription_pending") }),
  z.object({ kind: z.literal("not_active") }),
  z.object({ kind: z.literal("not_found") }),
]);

export type CancelEnrollmentResponse = z.infer<typeof cancelEnrollmentResponse>;

/**
 * Response of POST /api/waitlist.
 *
 * `idempotent` is the RPC's own flag, relayed to the browser rather than kept
 * on the server. The join is idempotent by design and answers a replay — a
 * stale tab resubmitting, a browser retrying, a second parent joining a gamer
 * who already holds a place — with the existing place, shape-identically to a
 * fresh insert. So the flag is the only thing that tells the two apart, and
 * anything the browser must do exactly once per place in line (the marketing
 * push) has to see it or it counts the replays too. The route already gates its
 * confirmation mail and its server-side conversion on the same flag; this is
 * what lets the browser gate on the same fact rather than a weaker guess.
 *
 * `status` says what the participant holds and is not necessarily
 * `waitlisted` — a second parent joining a gamer who already holds a seat gets
 * `active` back, naming that seat rather than a place in line. A discriminated
 * union, so a caller branching on it is handed the id that branch has.
 */
export const joinWaitlistResponse = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("waitlisted"),
    waitlistEntryId: z.string(),
    /** The 1-based place in line, as stamped by the join. */
    waitlistPosition: z.number(),
    /** False when this call joined the line; true when it recognised an existing entry. */
    idempotent: z.boolean(),
  }),
  z.object({
    status: z.literal("active"),
    seatId: z.string(),
    /** Always true: a join recognises a seat already held, and never starts one. */
    idempotent: z.boolean(),
  }),
]);

export type JoinWaitlistResponse = z.infer<typeof joinWaitlistResponse>;

/**
 * `create_booking` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). The no-charge shapes come back holding the seat
 * they just took. `pending` is the paid outcome: the booking is written and holds
 * nothing, and `open_checkout_sessions` names every Session still open for this
 * (product, participant), which the route expires before opening a new one.
 */
export const createBookingRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("free_active"),
    seat_id: z.string(),
    enrollment_id: z.string(),
  }),
  z.object({
    kind: z.literal("external_active"),
    seat_id: z.string(),
    enrollment_id: z.string(),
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
 * `settled` is a seat this booking bought, and the enrollment it is in. Both
 * are NULL on a redelivery after that seat ended: the booking stays settled
 * and the seat does not come back.
 *
 * `duplicate_payment` names what the participant already had on the product —
 * a seat that holds its place, or a place in line: the parent paid twice for
 * one (product, participant), and the route records the charge and cancels a
 * live subscription rather than starting a second seat. Both ids are NULL on a
 * repeat once that seat or entry has gone.
 *
 * `idempotent` is the axis a replay is told apart on. Anything that must happen
 * exactly once per seat (a confirmation email) keys on `idempotent === false`.
 */
export const confirmBookingRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("settled"),
    ...confirmedBookingFacts,
    seat_id: z.string().nullable(),
    enrollment_id: z.string().nullable(),
    /** False when this call created the seat; true when it recognised its own. */
    idempotent: z.boolean(),
  }),
  z.object({
    kind: z.literal("duplicate_payment"),
    ...confirmedBookingFacts,
    existing_seat_id: z.string().nullable(),
    existing_waitlist_entry_id: z.string().nullable(),
  }),
]);

/**
 * `join_waitlist` RPC result (Json in codegen; structure from
 * supabase/schema/functions/).
 *
 * `idempotent` is the same axis, with the same polarity, as
 * `confirm_booking`'s above, and for the same reason: the RPC returns an
 * existing entry or seat shape-identically to a fresh insert, so this flag is
 * the only thing that tells a replay apart. False only on the call that ran
 * the INSERT. Required rather than optional — an optional flag would let
 * `!idempotent` pass vacuously on a shape that had lost it.
 *
 * `status` is not necessarily `waitlisted`: a second parent joining a gamer who
 * already holds a seat gets `active`, the seat's id and position 0 rather than
 * a place in line, which is why anything wording itself as "on the waitlist"
 * has to read this too.
 */
export const joinWaitlistRpcResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("waitlisted"),
    waitlist_entry_id: z.string(),
    seat_id: z.null(),
    waitlist_position: z.number().int().positive(),
    /** False when this call joined the line; true when it recognised an existing entry. */
    idempotent: z.boolean(),
  }),
  z.object({
    status: z.literal("active"),
    waitlist_entry_id: z.null(),
    seat_id: z.string(),
    waitlist_position: z.literal(0),
    idempotent: z.literal(true),
  }),
]);

/**
 * Body of POST /api/admin/products/[id]/seats — admin comp-enrollment. The
 * product comes from the URL path, so the body names the participant and, on a
 * trial, the session they are booked onto: its product-local date, the key a
 * session has everywhere. Whether a date is required or refused is the RPC's
 * to say, because it depends on the product's type, which the body cannot see.
 */
export const adminEnrollParticipantBody = z.object({
  participantId: z.string().min(1, "participantId is required"),
  sessionDate: z.string().date("sessionDate must be a YYYY-MM-DD date").optional(),
});

export type AdminEnrollParticipantBody = z.infer<typeof adminEnrollParticipantBody>;

/**
 * Body of POST /api/admin/products/[id]/waitlist — an admin putting a
 * participant at the back of one date's line on a product that sells seats by
 * session. The product comes from the URL path.
 */
export const adminAddToWaitlistBody = z.object({
  participantId: z.string().uuid("participantId must be a UUID"),
  sessionDate: z.string().date("sessionDate must be a YYYY-MM-DD date"),
});

export type AdminAddToWaitlistBody = z.infer<typeof adminAddToWaitlistBody>;

/** What POST /api/admin/products/[id]/waitlist answers: the place it filed. */
export const adminAddToWaitlistResponse = z.object({
  waitlist_entry_id: z.string().uuid(),
});

export type AdminAddToWaitlistResponse = z.infer<typeof adminAddToWaitlistResponse>;

/**
 * Body of PATCH /api/admin/products/[id]/waitlist/[waitlistEntryId] — the
 * admin actions on one place in line.
 *
 * `promote` is the drag of a waitlisted gamer onto the board's seats: it
 * carries the drop target (`groupId` null = unassigned inbox), and on a
 * product that sells seats by session the date the seat is booked onto
 * (`sessionDate`), omitted for the date the place waited for.
 *
 * `invite` is the seat offer and is a different kind of act, which is why it
 * is a second action rather than a flag on `promote`: it grants nothing. It
 * asks a waitlisted family whether they can still come, and a seat starts only
 * if they say yes. It carries no target because the product it is allowed on
 * has exactly one group by definition — that is the condition that makes the
 * question answerable without asking the family to choose.
 *
 * `move` is the sessions-board drag of a place in one date's line onto another
 * date's: the place joins the back of that date's line.
 */
export const waitlistEntryActionBody = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("promote"),
    groupId: z.string().nullable(),
    sessionDate: z.string().date("sessionDate must be a YYYY-MM-DD date").optional(),
  }),
  z.object({ action: z.literal("invite") }),
  z.object({
    action: z.literal("move"),
    sessionDate: z.string().date("sessionDate must be a YYYY-MM-DD date"),
  }),
]);

export type WaitlistEntryActionBody = z.infer<typeof waitlistEntryActionBody>;

/**
 * Body of PATCH /api/admin/products/[id]/seats/[seatId] — the drag of a seated
 * gamer onto the waitlist. `demote` ends the seat and files a waitlist entry
 * at the back of the line. On a product that sells seats by session it names
 * the date whose line the gamer joins (`sessionDate`); on any other it names
 * none, and the database refuses a date there.
 */
export const seatActionBody = z.object({
  action: z.literal("demote"),
  sessionDate: z.string().date("sessionDate must be a YYYY-MM-DD date").optional(),
});

export type SeatActionBody = z.infer<typeof seatActionBody>;

/**
 * `get_waitlist_position` RPC result. Codegen types it as a bare `number`, but
 * the function returns NULL when the entry is unknown or not the caller's — so the live shape is nullable. Parsing through this
 * schema restores the truth the generator drops (see supabase/CLAUDE.md).
 */
export const waitlistPositionResult = z.number().int().positive().nullable();

/**
 * `get_my_planned_sessions` rows: one per (enrollment, planned session) the
 * caller is party to, each with whether the enrollment's group cancelled it
 * and whether the seat is paused throughout it. Strict, because a
 * family learns only that a date is cancelled — a reason or an author riding
 * along fails the parse. The session itself is parsed by the shared plan row
 * schema, so the cards read the same `PlannedSession` every other reader of the
 * plan does.
 */
export const myPlannedSessions = z.array(
  z
    .object({
      enrollment_id: z.string(),
      session_date: z.string(),
      starts_at: z.string(),
      ends_at: z.string(),
      cancelled: z.boolean(),
      paused: z.boolean(),
    })
    .strict()
    .transform(({ enrollment_id, ...session }) => ({
      enrollmentId: enrollment_id,
      session: seatPlannedSessionRow.parse(session),
    })),
);

/**
 * `get_my_enrollment_subscription_states` rows: the subscription behind each
 * live seat the caller pays for or holds, when it is past_due or canceling, or
 * when the seat is paused now — a paused subscription is stored active, so a
 * paused row may carry any status but cancelled. `payment_problem` is a card
 * declined or a pause overdue (its planned resume passed, the resumption
 * payment not made), and `first_session_back_at` the start of the first session
 * the participant can join again, null when not paused or none to name.
 * Codegen types every column non-null
 * from the declaration alone, but both timestamps are nullable in
 * family_subscriptions, so the parse restores that. `cancel_at` is the instant
 * Stripe ends the subscription: a past_due row may carry one or not, and a
 * canceling one always does, which `isCancelingSubscriptionState` holds it to.
 */
export const myEnrollmentSubscriptionStates = z.array(
  z.object({
    enrollment_id: z.string(),
    seat_id: z.string(),
    status: z.enum(["active", "incomplete", "past_due", "canceling"]),
    current_period_end: z.string().nullable(),
    cancel_at: z.string().nullable(),
    paused: z.boolean(),
    payment_problem: z.boolean(),
    first_session_back_at: z.string().nullable(),
  }),
);

export type EnrollmentSubscriptionState = z.infer<
  typeof myEnrollmentSubscriptionStates
>[number];

/**
 * A canceling subscription state, whose `cancel_at` is set: the CHECK
 * `chk_family_subscriptions_canceling_has_cancel_at` on family_subscriptions
 * (`status <> 'canceling' OR cancel_at IS NOT NULL`). A canceling row without
 * one breaks that CHECK, so it throws rather than answering false.
 */
export function isCancelingSubscriptionState(
  state: EnrollmentSubscriptionState,
): state is EnrollmentSubscriptionState & {
  status: "canceling";
  cancel_at: string;
} {
  if (state.status !== "canceling") return false;
  if (state.cancel_at === null) {
    throw new Error("A canceling subscription has no cancel_at");
  }
  return true;
}

/**
 * `get_my_waitlist_positions` RPC result — the set-valued sibling of
 * `get_waitlist_position`, one row per waitlist entry the caller is party to.
 * Codegen types the `RETURNS TABLE` columns as non-null, which the function
 * body does guarantee (`id` is the primary key and the position is a `COUNT`),
 * so this schema is not correcting nullability — it pins the *contents*: a
 * position is a 1-based rank. The db test parses live RPC output through it.
 */
export const myWaitlistPositions = z.array(
  z.object({
    waitlist_entry_id: z.string(),
    waitlist_position: z.number().int().positive(),
  }),
);

/**
 * `leave_my_waitlist_spot` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). `left` when the entry is now gone; `noop` when
 * it left the line a moment earlier by another door (an admin promotion
 * landing first); `not_found` when no entry with that id belongs to the caller
 * — deliberately the same answer for a stranger's id, a nonexistent one and a
 * replay of a leave that already went through.
 */
export const leaveWaitlistRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("left"),
    waitlist_entry_id: z.string(),
    product_id: z.string(),
  }),
  z.object({ kind: z.literal("noop") }),
  z.object({ kind: z.literal("not_found") }),
]);

/**
 * `cancel_my_enrollment` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). `ended` when the enrollment's live seat ended
 * with cause `parent_left`; `booking_cancelled` when it was a trial seat whose
 * session had not started, now deleted with its booking marked cancelled;
 * `session_started` when it is a trial seat whose session is under way, left
 * as it is; `subscription` when that seat carries a live subscription and was
 * left held, with what the portal session needs; `subscription_pending` when
 * its subscription has not been recorded yet; `not_active` when the enrollment
 * has no seat holding its place; `not_found` when no enrollment with that id
 * is the caller's to cancel.
 */
export const cancelEnrollmentRpcResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ended"), product_id: z.string() }),
  z.object({ kind: z.literal("booking_cancelled"), product_id: z.string() }),
  z.object({ kind: z.literal("session_started") }),
  z.object({
    kind: z.literal("subscription"),
    stripe_subscription_id: z.string(),
    stripe_customer_id: z.string(),
    subscription_status: z.enum(["active", "past_due", "incomplete", "canceling"]),
  }),
  z.object({ kind: z.literal("subscription_pending") }),
  z.object({ kind: z.literal("not_active") }),
  z.object({ kind: z.literal("not_found") }),
]);

/**
 * `promote_from_waitlist` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). `promoted` with the seat it started and the
 * enrollment that holds it; `noop` when the entry had already left the line —
 * the admin UI treats both as success and lets the snapshot refetch reconcile.
 */
export const promoteFromWaitlistRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("promoted"),
    seat_id: z.string(),
    enrollment_id: z.string(),
    product_id: z.string(),
    group_id: z.string().nullable(),
    /** The date the seat holds; null on a product that sells no seat by date. */
    session_date: z.string().nullable(),
  }),
  z.object({ kind: z.literal("noop") }),
]);

/**
 * `admin_add_to_waitlist` RPC result (Json in codegen; structure from
 * supabase/schema/functions/): the place it filed, the customer it derived
 * and the place's rank in its date's line.
 */
export const adminAddToWaitlistRpcResult = z.object({
  kind: z.literal("waitlisted"),
  waitlist_entry_id: z.string(),
  customer_id: z.string(),
  waitlist_position: z.number().int().positive(),
});

/**
 * `demote_to_waitlist` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). `demoted` names the seat it ended and the
 * waitlist entry it filed at the back of the line; `noop` when the seat had
 * already been demoted.
 */
export const demoteToWaitlistRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("demoted"),
    seat_id: z.string(),
    waitlist_entry_id: z.string(),
    product_id: z.string(),
  }),
  z.object({ kind: z.literal("noop") }),
]);

/**
 * `admin_move_waitlist_entry` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). `moved` names the place that left its date's
 * line and the new one filed at the back of the other date's; `noop` when the
 * place already waited for that date.
 */
export const moveWaitlistEntryRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("moved"),
    product_id: z.string(),
    from_waitlist_entry_id: z.string(),
    from_session_date: z.string(),
    waitlist_entry_id: z.string(),
    session_date: z.string(),
  }),
  z.object({
    kind: z.literal("noop"),
    waitlist_entry_id: z.string(),
    product_id: z.string(),
  }),
]);

/**
 * `admin_enroll_participant` RPC result (Json in codegen; structure from
 * supabase/schema/functions/). The customer id is resolved inside the
 * function — from the child's parent link, or from the participant themselves
 * on an adult's own seat — so the route learns it from the result rather than
 * looking it up.
 */
export const adminEnrollParticipantRpcResult = z.object({
  seat_id: z.string(),
  enrollment_id: z.string(),
  customer_id: z.string(),
});

/**
 * `end_seat` RPC result, which `admin_remove_seat` answers with too: `cancelled`
 * with the details the audit line and the webhook need (the seat is ended and
 * kept, its live subscription row marked cancelled); `cancelled_before_start`
 * when it was a trial seat whose session had not started, deleted with its
 * placement while its booking records the cancellation; or `noop` when the
 * seat had already ended or gone. `reason` is the cause given.
 */
export const endSeatRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("cancelled"),
    product_id: z.string(),
    stripe_subscription_id: z.string().nullable(),
    reason: z.enum(Constants.public.Enums.seat_end_cause),
  }),
  z.object({
    kind: z.literal("cancelled_before_start"),
    product_id: z.string(),
    reason: z.enum(Constants.public.Enums.seat_end_cause),
  }),
  z.object({ kind: z.literal("noop") }),
]);

/**
 * `sync_seat_pause` RPC result — what the Stripe webhook's report of a
 * subscription's pause did to its seat's pause: `started` (written or turned
 * from scheduled into under way), `resume_changed` (a pause under way took a
 * new planned resume), `scheduled`, `rescheduled` (a pause still to start took
 * new dates), `resumed` (a pause under way ended), `resumed_and_scheduled` (a
 * pause under way ended and another was scheduled), `unscheduled` (a pause
 * still to start was deleted), or `noop` (nothing to change, or the seat has
 * ended or gone).
 */
export const syncSeatPauseRpcResult = z.object({
  kind: z.enum([
    "started",
    "resume_changed",
    "scheduled",
    "rescheduled",
    "resumed",
    "resumed_and_scheduled",
    "unscheduled",
    "noop",
  ]),
  seat_id: z.string(),
});

/**
 * A seat's computed field `pause_state` as an admin reads it (Json in
 * codegen; structure from supabase/schema/functions/). `paused`: the seat is
 * paused now. `overdue`: it is still paused past its planned return because
 * the restart payment failed. `startsAt`: the start of the seat's pause not
 * ended, under way or scheduled ahead (then `paused` is false), null when the
 * seat has none. `firstSessionBackAt`: for that pause, the start of the first
 * session the participant can join again, null when the seat has no pause not
 * ended or when there is none to name. The field is NULL for anyone but an
 * admin, so an admin read parsing a NULL throws rather than read it as not
 * paused.
 */
export const adminSeatPauseState = z
  .object({
    paused: z.boolean(),
    overdue: z.boolean(),
    starts_at: z.string().nullable(),
    first_session_back_at: z.string().nullable(),
  })
  .strict()
  .transform(({ paused, overdue, starts_at, first_session_back_at }) => ({
    paused,
    overdue,
    startsAt: starts_at,
    firstSessionBackAt: first_session_back_at,
  }));

export type AdminSeatPauseState = z.output<typeof adminSeatPauseState>;

/**
 * SQLSTATE `P0036` — `admin_move_seat` or `admin_switch_club` refusing a seat
 * on a trial, which is the one session it was booked for: it moves only to
 * another date of its trial, never to another product.
 */
export const TRIAL_SEAT_IS_ONE_SESSION_SQLSTATE = "P0036";

/**
 * `admin_remove_waitlist_entry` RPC result: `removed` when the entry left the
 * line, or `noop` when it had already gone (a promotion or a leave landing
 * first).
 */
export const adminRemoveWaitlistEntryRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("removed"),
    waitlist_entry_id: z.string(),
    product_id: z.string(),
  }),
  z.object({ kind: z.literal("noop") }),
]);

/**
 * `admin_switch_club` RPC result — the ids the club-switch commit route logs
 * and mails from. There is no `kind`: the function either switches the seat or
 * raises, so every success has one shape. The source seat ends and a target
 * seat starts in the participant's enrollment on the target, at one instant.
 * `group_id` is the admin's chosen group on the target, or null when none was
 * named — the shared placement rule then leaves a seat on the paid target this
 * RPC insists on in the unassigned inbox; `stripe_subscription_id` is the live
 * subscription that now pays for the target seat, echoed back so the audit
 * line names it without a second read.
 */
export const adminSwitchClubRpcResult = z.object({
  source_seat_id: z.string(),
  target_seat_id: z.string(),
  target_enrollment_id: z.string(),
  source_product_id: z.string(),
  target_product_id: z.string(),
  group_id: z.string().nullable(),
  stripe_subscription_id: z.string(),
});

/**
 * `admin_move_seat` RPC result — the move for a seat with nothing to bill.
 * Like the club switch it either moves the seat or raises, so every success
 * has one shape: the source seat ended and the target seat started. `group_id`
 * is the admin's placement, or the shared placement rule's answer for the
 * target (null when the seat lands in the unassigned inbox); `customer_id` and
 * `participant_id` are the seat's own, which the route needs to name whose
 * consents were recorded on the target.
 */
export const adminMoveSeatRpcResult = z.object({
  source_seat_id: z.string(),
  target_seat_id: z.string(),
  target_enrollment_id: z.string(),
  source_product_id: z.string(),
  target_product_id: z.string(),
  group_id: z.string().nullable(),
  customer_id: z.string(),
  participant_id: z.string(),
});
