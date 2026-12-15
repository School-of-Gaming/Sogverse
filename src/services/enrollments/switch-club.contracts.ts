import { z } from "zod";

/**
 * Contracts for the admin's seat move, in its two kinds (docs/architecture/
 * products.md, "Billing"): the club switch, which moves a subscribed seat to
 * another consumer club and swaps its Stripe subscription onto that club's
 * canonical price, and the no-subscription move, which moves a seat nothing
 * bills monthly onto any product that is not subscription-shaped, with no money
 * moving. Either kind ends the seat and starts one on the target, in the
 * participant's enrollment there. The route decides the kind from the seat. Two
 * handlers share one path, `/api/admin/products/[id]/seats/[seatId]/switch`:
 *
 * - `GET ?target=<productId>` is the check: what the dialog shows, and whether
 *   the commit is allowed. It mints nothing in Stripe.
 * - `POST` is the commit: the same checks re-run, then — for a subscribed seat
 *   — the Stripe plan change, then the RPC that ends one seat and starts the
 *   other.
 *
 * The dialog and the routes are built against this file, so a field added here
 * is a field both sides agree on.
 */

/**
 * The hard refusals, shared by both kinds of move. Every one is a "nothing is
 * written to either system" answer; the soft gates (capacity, age range, region
 * lock, consents, not started) are picker warnings derived client-side and
 * never appear here.
 *
 * The first three come from Stripe and the authored price table; the rest are
 * the RPCs' own refusals pre-flighted with plain reads, so the database step
 * can fail only on a race or a genuine outage. `seat_not_active`,
 * `same_product` and `already_on_target` mean the same in both moves; the last
 * three belong to the no-subscription move alone.
 */
export const SWITCH_CLUB_REFUSALS = [
  /**
   * The family is in neither a paid period nor one paid nothing for: the latest
   * invoice is open, past due, void or uncollectible, or it is a €0
   * mid-period invoice that proves nothing about whether the period itself was
   * paid.
   */
  "latest_invoice_not_paid",
  /** The subscription does not carry exactly one item, so there is no single price to swap. */
  "subscription_not_single_item",
  /** No authored `product_prices` row for the target in the subscription's currency. */
  "no_target_price_in_currency",
  /** The seat has ended. */
  "seat_not_active",
  /** No live (non-cancelled) `family_subscriptions` row for the seat. */
  "no_live_subscription",
  /**
   * The seat has a pause that has not ended, under way or scheduled ahead.
   * What a switch does to a pause is not decided, so it waits for the pause to
   * end or be removed.
   */
  "seat_paused",
  /** The target is not a paid, subscription-shaped product. */
  "target_not_paid_subscription_club",
  /** The target is the product the seat is already on. */
  "same_product",
  /**
   * The participant already holds a seat on the target that holds its place,
   * or a place in its waitlist. An ended seat there leaves them free: the new
   * seat joins that enrollment.
   */
  "already_on_target",
  /**
   * The no-subscription move only: the target is a club billed monthly, where
   * a seat cannot exist without the subscription this move has no way to create.
   */
  "target_is_subscription_club",
  /** The no-subscription move only: an adult's seat, and a target not open to parents. */
  "target_not_open_to_parents",
  /** The no-subscription move only: a child's seat, and a target not open to gamers. */
  "target_not_open_to_gamers",
] as const;

export const switchClubRefusal = z.enum(SWITCH_CLUB_REFUSALS);
export type SwitchClubRefusal = z.infer<typeof switchClubRefusal>;

/**
 * How the rest of the current period is settled by a switch.
 *
 * - `prorate` — the family paid for this period, so the next invoice adds or
 *   refunds the price difference for what is left of it.
 * - `nothing_paid` — the family paid nothing for this period (a trial, a
 *   period-opening invoice discounted to zero by a 100%-off coupon, or a club
 *   bought before it starts, whose first charge is still to come), so nothing
 *   is settled: nothing more is charged before the next billing date, and that
 *   charge is at the new price, less any discount the subscription carries.
 */
export const SWITCH_CLUB_SETTLEMENTS = ["prorate", "nothing_paid"] as const;

export const switchClubSettlement = z.enum(SWITCH_CLUB_SETTLEMENTS);
export type SwitchClubSettlement = z.infer<typeof switchClubSettlement>;

/** Query of the check handler: `?target=<product id>`. */
export const switchClubCheckQuery = z.object({
  target: z.string().uuid(),
});

/**
 * The check's answer for a subscribed seat — the paid club switch (200
 * whether or not the switch is allowed — a refusal is an answer, not an
 * error).
 *
 * `currentAmountCents` is the subscription item's actual unit amount read from
 * Stripe, not the source product's authored price: a subscriber keeps their
 * original amount when an admin later raises a club's price. It is null only
 * when the item carries no flat amount (a tiered price), which no club price
 * is today. `targetAmountCents` is the target's authored monthly price in the
 * subscription's currency, null when there is none — in which case
 * `no_target_price_in_currency` is among the refusals.
 */
export const switchClubSubscriptionCheck = z.object({
  kind: z.literal("subscription"),
  /** The subscription row's currency, lower-case ISO code. */
  currency: z.string(),
  currentAmountCents: z.number().int().nullable(),
  targetAmountCents: z.number().int().nullable(),
  /** Empty means the commit is allowed. */
  refusals: z.array(switchClubRefusal),
  /**
   * When the family has already cancelled — at period end, or at a named
   * instant — this is when the subscription runs out; null otherwise.
   *
   * Deliberately NOT a refusal: an admin may well be switching the club of a
   * family who cancelled and changed their mind, and owner's ruling is that the
   * flexibility stays. It is a FACT the sheet states, so the admin knows the
   * subscription they are re-pricing is on its way out and can say so to the
   * parent. The commit does not gate on it.
   */
  subscriptionEndsAt: z.string().datetime().nullable(),
  /**
   * How the rest of the current period is settled; null when the check found
   * no subscription to read, or the latest invoice refused the switch.
   */
  settlement: switchClubSettlement.nullable(),
  /**
   * The end of the current billing period (a trial's end while one runs) —
   * the date of the next charge, which is at the new club's price less any
   * discount the subscription carries. Non-null exactly when `settlement` is
   * `nothing_paid`.
   */
  nextChargeAt: z.string().datetime().nullable(),
  /**
   * The live Stripe subscription's currency disagrees with the
   * `family_subscriptions` row's. Present only when true, and never a refusal:
   * like a group that is not the target's, it is a records disagreement rather
   * than an answer about this seat, so the commit answers it with a plain 400
   * that says to check the subscription in Stripe.
   */
  currencyMismatch: z.boolean().optional(),
});

export type SwitchClubSubscriptionCheck = z.infer<
  typeof switchClubSubscriptionCheck
>;

/**
 * The check's answer for an active seat no live subscription stands behind:
 * the no-subscription move, onto any product that is not billed monthly. Only
 * the seat moves and no money is charged or refunded by the move, so the
 * answer is the refusals alone — empty means the move is allowed.
 */
export const switchClubNoSubscriptionCheck = z.object({
  kind: z.literal("no_subscription"),
  /** Empty means the commit is allowed. */
  refusals: z.array(switchClubRefusal),
});

export type SwitchClubNoSubscriptionCheck = z.infer<
  typeof switchClubNoSubscriptionCheck
>;

/**
 * Response of the check handler, split by what stands behind the seat: a live
 * subscription (`subscription`, the paid club switch) or none
 * (`no_subscription`, the move). The sheet branches on `kind` for what its
 * second stage says about money.
 */
export const switchClubCheckResponse = z.discriminatedUnion("kind", [
  switchClubSubscriptionCheck,
  switchClubNoSubscriptionCheck,
]);

export type SwitchClubCheckResponse = z.infer<typeof switchClubCheckResponse>;

/**
 * Body of the commit handler. `requestId` is minted once per dialog open and
 * reused for every press in that dialog: together with the seat and
 * target ids it derives the Stripe idempotency key, so a retry after a timeout
 * or a failed database step replays the same Stripe request rather than
 * prorating twice. The no-subscription move calls nothing idempotent, so there
 * it only ties the audit line to the dialog that pressed.
 *
 * `groupId` is the admin's placement on the target: a group of the target
 * club, or null to leave the seat in the target's unassigned inbox (which is
 * where the shared placement rule puts a paid seat anyway). The RPC refuses a
 * group that is not the target's.
 */
export const switchClubCommitBody = z.object({
  targetProductId: z.string().uuid(),
  groupId: z.string().uuid().nullable(),
  // Bounded and alphabet-restricted because this value is concatenated into the
  // Stripe idempotency key: a caller-supplied string that could carry a colon,
  // a newline or unbounded length would let two different commits collide on
  // one key — the one place in this feature where money would move for the
  // wrong seat. The dialog mints `crypto.randomUUID()`, which conforms.
  requestId: z
    .string()
    .min(8)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
});

export type SwitchClubCommitBody = z.infer<typeof switchClubCommitBody>;

/**
 * The ids every successful commit answers with, whichever kind of move it was:
 * the seat that ended, and the seat that started on the target in the
 * participant's enrollment there.
 */
const committedMove = {
  sourceSeatId: z.string(),
  targetSeatId: z.string(),
  targetEnrollmentId: z.string(),
  sourceProductId: z.string(),
  targetProductId: z.string(),
  /** Where the seat landed: the admin's group, the placement rule's, or null = unassigned. */
  groupId: z.string().nullable(),
};

/**
 * Response of a successful commit (200), split by `kind` exactly as the check
 * is. The route decides the kind from the seat itself; only the paid switch has
 * a subscription and a price to name.
 */
export const switchClubCommitResponse = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("subscription"),
    ...committedMove,
    stripeSubscriptionId: z.string(),
    stripePriceId: z.string(),
  }),
  z.object({
    kind: z.literal("no_subscription"),
    ...committedMove,
  }),
]);

export type SwitchClubCommitResponse = z.infer<typeof switchClubCommitResponse>;

/**
 * Error body of both handlers (4xx/5xx). `error` is always present and is the
 * fallback wording; the other two are what the dialog branches on, and they are
 * independent because the two questions they answer are:
 *
 * - `refusals` — WHY, in words the dialog owns. Present whenever the answer is
 *   one of the hard refusals above, whether the check found it or the write
 *   raced into it. Its presence means pressing again cannot help, so the
 *   confirm dies.
 * - `stripeUpdated` — whether the money already moved. True on every failure
 *   after the plan change, including the races, because an admin has to know
 *   the subscription is on the new price however the seat ended up.
 *
 * Both together is the worst case and a real one: the subscription bills for
 * the new club while the seat could not follow, and the fix is in Stripe, not
 * in another press. `stripeUpdated` alone is the retryable case the plan names.
 */
export const switchClubErrorResponse = z.object({
  error: z.string(),
  refusals: z.array(switchClubRefusal).optional(),
  stripeUpdated: z.boolean().optional(),
});

export type SwitchClubErrorResponse = z.infer<typeof switchClubErrorResponse>;
