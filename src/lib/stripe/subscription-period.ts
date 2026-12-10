/**
 * The two places a subscription has carried the end of its current period, and
 * nothing else — so the type is true of a subscription at any API version, and
 * the SDK's own subscription type is assignable to it.
 *
 * A version from `2025-03-31.basil` on puts `current_period_end` on each item
 * and none on the subscription; an earlier one puts it on the subscription and
 * none on its items.
 */
interface SubscriptionPeriodEnd {
  current_period_end?: number;
  items: { data: { current_period_end?: number }[] };
}

/**
 * When the subscription's current period ends, as a unix instant.
 *
 * Outbound reads are pinned to a version that puts the field on the item, so a
 * retrieved subscription always answers from there. A webhook payload answers
 * from wherever the version it was rendered at puts it, so both places are
 * read, item first, and a subscription carrying neither answers null rather
 * than a guess.
 *
 * The subscription-level read stays live whatever the deployed webhook
 * endpoints are pinned to: the Stripe CLI's local listener forwards events at
 * the account's default version, which is an earlier one, and an event created
 * before an endpoint was re-pinned keeps the shape it was created with when it
 * is retried or resent.
 *
 * Shared by the products webhook (which stores it) and the club switch's check
 * (which states when a cancelling subscription runs out), so the two cannot
 * drift into disagreeing about the same subscription.
 */
export function currentPeriodEndOf(sub: SubscriptionPeriodEnd): number | null {
  return (
    sub.items.data[0]?.current_period_end ?? sub.current_period_end ?? null
  );
}
