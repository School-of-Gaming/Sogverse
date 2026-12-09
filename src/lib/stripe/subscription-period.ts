import type Stripe from "stripe";

/**
 * A subscription as either webhook endpoint pin delivers it. An endpoint pinned
 * to `2025-02-24.acacia` or earlier carries `current_period_end` on the
 * subscription itself and none on its items; one pinned to `2025-03-31.basil`
 * or later — `2026-11-18.endive` included — carries it on each item and none on
 * the subscription. The SDK types describe only the later shape, so both fields
 * are optional here: the SDK's `Stripe.Subscription` is assignable to this type,
 * and an earlier-shaped payload is described by it truthfully.
 */
type SubscriptionInEitherShape = Omit<Stripe.Subscription, "items"> & {
  current_period_end?: number;
  items: {
    data: (Omit<Stripe.SubscriptionItem, "current_period_end"> & {
      current_period_end?: number;
    })[];
  };
};

/**
 * When the subscription's current period ends, as a unix instant.
 *
 * Outbound reads are pinned to a version that puts the field on the item, so a
 * retrieved subscription always answers from there. A webhook payload answers
 * from wherever its endpoint's pinned version puts it, so both places are read,
 * item first, and a subscription carrying neither answers null rather than a
 * guess.
 *
 * Shared by the products webhook (which stores it) and the club switch's check
 * (which states when a cancelling subscription runs out), so the two cannot
 * drift into disagreeing about the same subscription.
 */
export function currentPeriodEndOf(
  sub: SubscriptionInEitherShape,
): number | null {
  return (
    sub.items.data[0]?.current_period_end ?? sub.current_period_end ?? null
  );
}
