import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { ApiError } from "@/lib/api/api-error";
import { isSubscriptionShaped } from "@/lib/constants/billing";
import {
  DEFAULT_CURRENCY,
  isSupportedCurrency,
  type SupportedCurrency,
} from "@/lib/constants/currency";
import { DEFAULT_LOCALE, resolveLocale } from "@/lib/constants/locales";
import { ROUTES } from "@/lib/constants/routes";
import { getOrigin } from "@/lib/url";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import { stripe } from "@/lib/stripe/client";
import { currentPeriodEndOf } from "@/lib/stripe/subscription-period";
import {
  getOrCreateSubscriptionPrice,
  type StripeProductSource,
} from "@/lib/stripe/product-prices";
import type {
  AppSupabaseClient,
  BillingMode,
  Database,
  ProductType,
  SpokenLanguageCode,
} from "@/types";
import { adminSwitchClubRpcResult } from "@/services/enrollments/enrollments.contracts";
import { sendProductConfirmationEmail } from "@/services/enrollments/product-confirmation-email.server";
import type {
  SwitchClubSubscriptionCheck,
  SwitchClubRefusal,
  SwitchClubSettlement,
} from "@/services/enrollments/switch-club.contracts";

/**
 * The admin club switch, server half — shared by both handlers of
 * `/api/admin/products/[id]/seats/[seatId]/switch`.
 *
 * The check IS the whole decision: the commit re-runs it and refuses on
 * anything it finds, so by the time Stripe is called every database refusal has
 * already been answered with a plain read. That is what makes "money moves
 * once, ever" true — the database step after the price change can fail only on
 * a genuine outage, and the answer to that is to press commit again rather than
 * to compensate in Stripe.
 *
 * Both halves live here rather than in the route file so the sequence reads as
 * one module and the route stays a declaration of its posture.
 */

/** The target product columns every step of the switch needs. */
const TARGET_PRODUCT_COLUMNS =
  "id, product_type, billing_mode, spoken_language_code, start_date, end_date, product_translations(locale, name)";

/**
 * Stripe's own ceilings on the two free-text fields the rewrite composes: 500
 * characters for a metadata value, and 500 for a subscription's description.
 * Enforced at composition rather than trusted, because both are built from
 * user-authored text — a product translation, a profile's first name — with no
 * ceiling of ours, and Stripe answers an over-long value with a 400 that would
 * land AFTER the check has told the admin the switch is allowed.
 */
const STRIPE_METADATA_VALUE_MAX = 500;
const STRIPE_DESCRIPTION_MAX = 500;

/** Cut to Stripe's ceiling. No ellipsis — these are machine-read fields. */
function truncateForStripe(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

interface TargetProduct extends StripeProductSource {
  product_type: ProductType;
  billing_mode: BillingMode;
  spoken_language_code: SpokenLanguageCode;
}

/**
 * What the commit needs from the check, present only when the check found no
 * refusal at all. Nothing here is re-read by the commit: the two halves of one
 * request must not be able to disagree about which subscription is moving.
 */
export interface SwitchClubCommitFacts {
  participantId: string;
  customerId: string;
  sourceProductId: string;
  currency: SupportedCurrency;
  subscriptionId: string;
  subscriptionItemId: string;
  /**
   * The price id stored on the subscription row at the moment the check read
   * it. The RPC takes it as its expected state and refuses the switch when the
   * row has since been re-priced — which is what stops a stale dialog switching
   * a seat under a subscription that is no longer billing what it thought.
   */
  stripePriceId: string;
  targetProduct: TargetProduct;
  /**
   * Decided by the check from the period the family is in, and sent as is:
   * `none` for a period the family paid nothing for, so nothing is settled
   * for money never taken, and `create_prorations` for a paid one.
   */
  prorationBehavior: Extract<
    Stripe.SubscriptionUpdateParams.ProrationBehavior,
    "create_prorations" | "none"
  >;
}

/**
 * How the rest of the current period would be settled by a price change, or
 * null when the switch must be refused.
 *
 * Stripe credits unused time from what the family was actually charged, so for
 * a period they paid for a proration is always right: the credit and the charge
 * at the new price land on the next invoice. What Stripe cannot know is
 * Sogverse's rule that a family charged nothing for the period in progress is
 * charged nothing more in it — with prorations on, it would charge the rest of
 * that period at the new price — so such a period is switched with no
 * proration at all, and the next charge is at the new price on the unchanged
 * date, less any discount the subscription carries. Anything in between (an
 * open, past due, void or uncollectible invoice) is refused, because no answer
 * about the money would be true. That is why this is a hard gate rather than a
 * picker warning.
 *
 * - A trial is a period paid nothing for, whatever its latest invoice says.
 * - No invoice at all means nothing has ever been charged: a club bought before
 *   it starts defers its first charge to the billing date, and until then the
 *   subscription may carry no invoice.
 * - A paid invoice totalling zero is one only when it OPENED the period — the
 *   first invoice, or a renewal. That covers a 100%-off coupon (one-off or
 *   lasting, when the next charge may be zero too) and a club bought before it
 *   starts whose first invoice is €0. A zero mid-period invoice (a plan change,
 *   a trial added by hand) says nothing about whether the period itself was
 *   paid, so it is refused. `total` is the amount after discounts and before
 *   any customer balance, so an invoice settled from the family's balance is
 *   never mistaken for a period paid nothing for.
 * - A paid invoice with money taken is a paid period.
 *
 * The subscription must have been retrieved with `latest_invoice` expanded; an
 * id in its place is a caller's fault, and throws.
 */
function settlementOf(
  subscription: Stripe.Subscription,
): SwitchClubSettlement | null {
  if (subscription.status === "trialing") return "nothing_paid";

  const invoice = subscription.latest_invoice;
  if (invoice === null) return "nothing_paid";
  if (typeof invoice === "string") {
    throw new Error(
      `switch-club: latest_invoice of ${subscription.id} was not expanded`,
    );
  }
  if (invoice.status !== "paid") return null;

  if (
    invoice.total === 0 &&
    (invoice.billing_reason === "subscription_create" ||
      invoice.billing_reason === "subscription_cycle")
  ) {
    return "nothing_paid";
  }
  return invoice.amount_paid > 0 ? "prorate" : null;
}

export interface SwitchClubCheck
  extends Omit<SwitchClubSubscriptionCheck, "kind"> {
  /** Non-null exactly when `refusals` is empty. */
  commitFacts: SwitchClubCommitFacts | null;
  /**
   * The commit named a group that is not the target club's — false whenever no
   * group was named at all, which is every call the check handler makes.
   *
   * Deliberately NOT a refusal: the refusals are answers about this seat and
   * this target that the dialog words for an admin, whereas a group belonging
   * to another product is a malformed request from a client the dialog itself
   * built. It gets a plain 400, and the enum stays the set of things an admin
   * can be told.
   */
  groupNotOnTarget: boolean;
  /**
   * The live Stripe subscription's currency is not the one the
   * `family_subscriptions` row records. Two records disagreeing about one
   * subscription is not an answer about this seat, so — like a foreign group —
   * it is not a refusal: the commit answers a plain 400 and the sheet says to
   * check the subscription in Stripe.
   */
  currencyMismatch: boolean;
  /**
   * When the family has already cancelled, the instant the subscription runs
   * out; null otherwise. Stated, never gated on — owner's ruling is that an
   * admin may switch a cancelling family's club, and what they need is to know
   * that is what they are doing.
   */
  subscriptionEndsAt: string | null;
}

export interface SwitchClubCheckInput {
  /** The caller's own client. Admin RLS covers every table read below. */
  supabase: AppSupabaseClient;
  /** The product the URL path names — the seat's current home. */
  productId: string;
  seatId: string;
  targetProductId: string;
  /**
   * The commit's chosen placement on the target: one of its groups, or null to
   * leave the seat in its unassigned inbox. The check handler passes none —
   * there is no group in a GET — so this is the commit's own pre-flight, made
   * here with the rest of them and therefore before Stripe is touched.
   */
  groupId?: string | null;
}

/**
 * Every refusal that applies, not the first one found: the dialog lists them,
 * and an admin who fixes one should not have to press again to discover the
 * next.
 *
 * Throws a 404 for the two "this URL names nothing" cases — a seat that is
 * not on this product (the same IDOR guard the sibling route makes) and an
 * unknown target — because those are missing resources rather than answers
 * about a switch.
 */
export async function checkSwitchClub({
  supabase,
  productId,
  seatId,
  targetProductId,
  groupId,
}: SwitchClubCheckInput): Promise<SwitchClubCheck> {
  const refusals: SwitchClubRefusal[] = [];

  const { data: seat, error: seatError } = await supabase
    .from("seats")
    .select("id, product_id, participant_id, customer_id, ended_at")
    .eq("id", seatId)
    .maybeSingle();
  if (seatError) throw seatError;
  if (!seat || seat.product_id !== productId) {
    throw new ApiError("Seat not found on this product", 404);
  }

  const { data: target, error: targetError } = await supabase
    .from("products")
    .select(TARGET_PRODUCT_COLUMNS)
    .eq("id", targetProductId)
    .maybeSingle();
  if (targetError) throw targetError;
  if (!target) {
    throw new ApiError("Target product not found", 404);
  }

  const { data: subscriptionRow, error: subscriptionError } = await supabase
    .from("family_subscriptions")
    .select("stripe_subscription_id, currency, stripe_price_id")
    .eq("seat_id", seatId)
    // "Live" in exactly the sense the RPC means it, and the same predicate
    // admin_remove_seat refuses ON: anything but `cancelled`.
    .neq("status", "cancelled")
    .maybeSingle();
  if (subscriptionError) throw subscriptionError;

  // A pause not ended, under way or scheduled ahead: what a switch does to a
  // pause is not decided, so the RPC refuses the seat, and the pre-flight
  // answers it here, before Stripe is touched.
  const { data: openPause, error: pauseError } = await supabase
    .from("seat_pauses")
    .select("id")
    .eq("seat_id", seatId)
    .is("ended_at", null)
    .maybeSingle();
  if (pauseError) throw pauseError;

  // The RPC refuses any seat with an end, so the pre-flight does too.
  if (seat.ended_at !== null) refusals.push("seat_not_active");
  if (!subscriptionRow) refusals.push("no_live_subscription");
  if (openPause) refusals.push("seat_paused");
  if (targetProductId === seat.product_id) {
    refusals.push("same_product");
  }
  if (
    target.billing_mode !== "paid" ||
    !isSubscriptionShaped(target.product_type, target.billing_mode)
  ) {
    refusals.push("target_not_paid_subscription_club");
  }

  if (await holdsPlaceOnTarget(supabase, seat, targetProductId)) {
    refusals.push("already_on_target");
  }

  // The admin's placement, pre-flighted with the same plain read that answers
  // it in the RPC. The RPC refuses a foreign group with `check_violation`, and
  // reaching that refusal would mean reaching it AFTER the plan change — so it
  // is checked here, where a wrong group costs nothing but a 400.
  let groupNotOnTarget = false;
  if (groupId) {
    const { data: group, error: groupError } = await supabase
      .from("product_groups")
      .select("id")
      .eq("id", groupId)
      .eq("product_id", targetProductId)
      .maybeSingle();
    if (groupError) throw groupError;
    groupNotOnTarget = !group;
  }

  // With no subscription there is no currency to price the target in, so the
  // catalogue is read at the platform currency for DISPLAY only and the
  // currency refusal is withheld — `no_live_subscription` is the answer that
  // seat needs, and a refusal derived from a guessed currency would be noise.
  const currency = subscriptionRow?.currency ?? DEFAULT_CURRENCY;

  const { data: targetPrice, error: targetPriceError } = await supabase
    .from("product_prices")
    .select("price_cents")
    .eq("product_id", targetProductId)
    .eq("currency", currency)
    .maybeSingle();
  if (targetPriceError) throw targetPriceError;
  if (subscriptionRow && !targetPrice) {
    refusals.push("no_target_price_in_currency");
  }

  // ONE Stripe read, and only when there is something to read about. The check
  // mints nothing: browsing targets must not create Stripe objects.
  let currentAmountCents: number | null = null;
  let item: Stripe.SubscriptionItem | null = null;
  let currencyMismatch = false;
  let subscriptionEndsAt: string | null = null;
  let settlement: SwitchClubSettlement | null = null;
  let nextChargeAt: string | null = null;
  if (subscriptionRow) {
    const subscription = await stripe.subscriptions.retrieve(
      subscriptionRow.stripe_subscription_id,
      { expand: ["latest_invoice"] },
    );

    const only =
      subscription.items.data.length === 1 ? subscription.items.data[0] : null;
    // A quantity above one is several seats billed on one item, and the plan
    // change swaps the item's PRICE while leaving its quantity alone — so a
    // switch would move one seat and re-price all of them. `undefined` is
    // Stripe's answer where a quantity does not apply at all, and counts as the
    // single seat this feature is about.
    const singleSeat =
      only !== null && (only.quantity === undefined || only.quantity === 1);
    if (singleSeat) {
      item = only;
      // The item's ACTUAL amount, not the source product's authored price: a
      // subscriber keeps their original amount when an admin later raises a
      // club's price. Null only for a price with no flat amount.
      currentAmountCents = item.price.unit_amount;
    } else {
      refusals.push("subscription_not_single_item");
    }

    // Two records about one subscription, and the currency is the field a swap
    // cannot reconcile: the target price is minted in the ROW's currency, so a
    // disagreement would mint in a currency the subscription does not bill.
    currencyMismatch = subscription.currency !== subscriptionRow.currency;

    // Stated for the sheet, never gated on. Stripe records every scheduled end
    // as the instant in `cancel_at` — a portal cancellation sets it and leaves
    // `cancel_at_period_end` false — so that one field is the answer.
    const endsAtUnix = subscription.cancel_at;
    subscriptionEndsAt =
      endsAtUnix !== null ? new Date(endsAtUnix * 1000).toISOString() : null;

    const decided = settlementOf(subscription);
    if (decided === null) {
      refusals.push("latest_invoice_not_paid");
    } else {
      settlement = decided;
      if (decided === "nothing_paid") {
        // The next charge falls at a trial's `trial_end`, or at any other
        // period's end. The current period's end is the trial's end too while
        // one runs, so the fallback only matters if Stripe ever omits it.
        const endsAtUnix =
          (subscription.status === "trialing" ? subscription.trial_end : null) ??
          currentPeriodEndOf(subscription);
        // Stripe always answers a live subscription with its period's end, so
        // a missing one is a read we cannot trust rather than a period of no
        // length — and the sheet cannot tell the admin when the next charge is.
        if (endsAtUnix === null) {
          throw new ApiError(
            "Stripe returned no period end for this subscription",
            502,
          );
        }
        nextChargeAt = new Date(endsAtUnix * 1000).toISOString();
      }
    }
  }

  // The two narrowings that are NOT refusals. `isSupportedCurrency` is the
  // type-level guard the price cache needs: products are authored in EUR only,
  // so a subscription in a currency it cannot narrow has no authored target
  // price either and `no_target_price_in_currency` has already fired above. A
  // null stored price id is the same shape from the other side — every
  // subscription our checkout creates records one, so a row without it gives
  // the RPC no expected state to be bound to, and the commit declines rather
  // than moving money against an unknown.
  const commitFacts: SwitchClubCommitFacts | null =
    refusals.length === 0 &&
    settlement !== null &&
    subscriptionRow !== null &&
    subscriptionRow.stripe_price_id !== null &&
    item !== null &&
    isSupportedCurrency(subscriptionRow.currency)
      ? {
          participantId: seat.participant_id,
          customerId: seat.customer_id,
          sourceProductId: seat.product_id,
          currency: subscriptionRow.currency,
          subscriptionId: subscriptionRow.stripe_subscription_id,
          subscriptionItemId: item.id,
          stripePriceId: subscriptionRow.stripe_price_id,
          targetProduct: target,
          prorationBehavior:
            settlement === "nothing_paid" ? "none" : "create_prorations",
        }
      : null;

  return {
    currency,
    currentAmountCents,
    targetAmountCents: targetPrice?.price_cents ?? null,
    refusals,
    subscriptionEndsAt,
    settlement,
    nextChargeAt,
    commitFacts,
    groupNotOnTarget,
    currencyMismatch,
  };
}

export interface SwitchClubCommitInput {
  supabase: AppSupabaseClient;
  /** The service-role client, for the price cache alone. */
  admin: SupabaseClient<Database>;
  request: Request;
  seatId: string;
  targetProductId: string;
  /**
   * Where the seat lands on the target: one of its groups, or null for its
   * unassigned inbox. Already pre-flighted by the check, so the RPC's own
   * refusal of a foreign group is a race guard rather than the first line of
   * defence — the same posture the tables' own refusal of a second place is in.
   */
  groupId: string | null;
  /** Minted once per dialog open; derives the Stripe idempotency key. */
  requestId: string;
  /** Who is moving the seat — the attempt log line's subject. */
  adminId: string;
  facts: SwitchClubCommitFacts;
}

export type SwitchClubCommitOutcome =
  | {
      kind: "ok";
      result: z.infer<typeof adminSwitchClubRpcResult>;
      stripePriceId: string;
    }
  | {
      /**
       * The one failure the plan names: Stripe is already on the new price and
       * the database step did not land. Nothing is compensated — re-running the
       * commit sets the item to the price it already holds, which prorates
       * nothing, and then re-runs the RPC.
       */
      kind: "db_failed";
      code: string | null;
      message: string;
      stripePriceId: string;
      stripeSubscriptionId: string;
    }
  | {
      /**
       * Stripe answered without having applied the change. The way this happens
       * in practice is an idempotency REPLAY: a reused key with a
       * byte-identical body returns the stored response of the first request
       * and never touches the subscription — so a dialog left open while the
       * seat was switched back would pass every check, get a replay, and then
       * move the seat under a subscription still on the old price. Nothing has
       * moved, which is why this outcome is not `stripeUpdated`.
       */
      kind: "stripe_not_applied";
      stripePriceId: string;
      stripeSubscriptionId: string;
      /** What the subscription is actually on, for the log. */
      observedPriceIds: string[];
    };

/**
 * Mint the target price, move the Stripe subscription onto it, then move the
 * row. In that order and never the reverse: a database row pointing at a club
 * the subscription does not bill for is the exact state this feature exists to
 * stop being created by hand.
 */
export async function commitSwitchClub({
  supabase,
  admin,
  request,
  seatId,
  targetProductId,
  groupId,
  requestId,
  adminId,
  facts,
}: SwitchClubCommitInput): Promise<SwitchClubCommitOutcome> {
  const priceRow = await getOrCreateSubscriptionPrice(
    admin,
    facts.targetProduct,
    facts.currency,
  );
  // The check has already refused a target with no authored price in this
  // currency, so a null here is the cache failing on a target the catalogue
  // says is for sale — a server fault, not an answer about the switch.
  if (!priceRow) {
    throw new ApiError(
      `Could not mint a ${facts.currency.toUpperCase()} subscription price for the target club`,
      500,
    );
  }

  // The one line written BEFORE money moves, and the reason it exists: every
  // other record of a switch is written after the fact, so a process killed
  // mid-update would leave no trace that this admin asked for this move at all.
  // Same field shape as the success line, so the pair reads as one story in the
  // log search.
  console.info(
    JSON.stringify({
      event: "admin_switch_club_attempt",
      admin_id: adminId,
      seat_id: seatId,
      source_product_id: facts.sourceProductId,
      target_product_id: targetProductId,
      stripe_subscription_id: facts.subscriptionId,
      stripe_price_id: priceRow.stripe_price_id,
      request_id: requestId,
      at: new Date().toISOString(),
    }),
  );

  const updated = await stripe.subscriptions.update(
    facts.subscriptionId,
    {
      items: [
        { id: facts.subscriptionItemId, price: priceRow.stripe_price_id },
      ],
      // Decided by the check. For a paid period Stripe credits the unused time
      // from what was charged and debits the remainder at the new price on the
      // SAME next invoice, so a price difference is settled by the mechanism
      // built for it and no customer balance is created. For a period paid
      // nothing for, nothing is settled: nothing more is charged in it, and the
      // next charge is at the new price, less any discount the subscription
      // carries.
      proration_behavior: facts.prorationBehavior,
      metadata: rewrittenSubscriptionMetadata(request, facts),
      description: await rewrittenSubscriptionDescription(supabase, facts),
    },
    {
      // Deterministic in the three things that identify this commit, so every
      // press inside one dialog replays the first Stripe request rather than
      // prorating again. Stripe dedupes byte-identical requests for about a
      // day, which is why the no-op item update (same price, no proration) is
      // the second line of defence for a retry from a fresh dialog.
      //
      // The one hole, documented rather than handled: if a first attempt minted
      // a NEW Stripe price and then the price-cache write failed, a retry from
      // the same dialog sends this same key with a different `items[0].price`,
      // and Stripe answers a reused key carrying a different body with an
      // `idempotency_error` — a plain 500 here. The same happens when the
      // period turns over between two presses in one dialog (a trial ends, a
      // renewal lands): each press re-runs the check, so the second can send
      // the other `proration_behavior` under the same key. Closing and
      // reopening the dialog mints a fresh request id and recovers either way,
      // so the cost of the rare case is one confusing failure and a reopen.
      idempotencyKey: switchClubIdempotencyKey({
        seatId,
        targetProductId,
        requestId,
      }),
    },
  );

  // THE RETURNED SUBSCRIPTION, not the request we sent. Stripe replays a stored
  // response for a reused idempotency key with a byte-identical body WITHOUT
  // touching the subscription, so "the call succeeded" is not evidence that the
  // subscription moved. Asserting the item we asked for is the only thing that
  // is, and the RPC must not run without it: a seat moved onto a club the
  // subscription does not bill for is exactly the state this feature exists to
  // stop being created.
  const updatedItems = updated.items.data;
  if (
    updatedItems.length !== 1 ||
    updatedItems[0].price.id !== priceRow.stripe_price_id
  ) {
    return {
      kind: "stripe_not_applied",
      stripePriceId: priceRow.stripe_price_id,
      stripeSubscriptionId: facts.subscriptionId,
      observedPriceIds: updatedItems.map((entry) => entry.price.id),
    };
  }

  const { data, error } = await supabase.rpc("admin_switch_club", {
    p_seat_id: seatId,
    p_target_product_id: targetProductId,
    p_stripe_price_id: priceRow.stripe_price_id,
    // The state the check read, carried into the write so the two cannot
    // disagree: the RPC refuses when the seat has moved off this product, or
    // when the subscription row has been re-priced since. Required arguments,
    // because a switch with no expectation at all is the hole they close.
    p_expected_source_product_id: facts.sourceProductId,
    p_expected_stripe_price_id: facts.stripePriceId,
    // The argument carries a SQL DEFAULT, so it is optional in the generated
    // type: `undefined` leaves the placement to the shared rule, which for a
    // paid target is the unassigned inbox. Passing an explicit null would say
    // the same thing, but only `undefined` omits the argument, so the DEFAULT
    // is what decides the placement rather than this call.
    p_group_id: groupId ?? undefined,
  });

  if (error) {
    return {
      kind: "db_failed",
      code: error.code,
      message: error.message,
      stripePriceId: priceRow.stripe_price_id,
      stripeSubscriptionId: facts.subscriptionId,
    };
  }

  const parsed = adminSwitchClubRpcResult.safeParse(data);
  if (!parsed.success) {
    // Same posture as the failure above: Stripe has already moved, so the
    // caller is told the money is where it should be and the retry is the fix.
    return {
      kind: "db_failed",
      code: null,
      message: `admin_switch_club returned an unexpected shape: ${parsed.error.message}`,
      stripePriceId: priceRow.stripe_price_id,
      stripeSubscriptionId: facts.subscriptionId,
    };
  }

  // A seat is on the target now, so the family is told the way a purchase
  // tells them: the SAME confirmation mail, with the target club's schedule and
  // its calendar invitation. No variant of its own — the parent asked for this
  // change, so the mail they expect is the one that arrives when a club is
  // bought, and `mode: "subscription"` is what a paid club purchase sends.
  //
  // The mail is for the NEW seat, whose id is the invitation's identity, so
  // the family's calendar gains a fresh event: it is a different club. The old
  // seat's entry is theirs to delete.
  //
  // Awaited, and safely: the sender never throws by contract — every failure is
  // logged and swallowed inside it — so a Brevo outage cannot turn a committed
  // switch into a failed response. Nothing after this line can fail either.
  await sendProductConfirmationEmail({
    // The admin's own client, like every other send site hands over the one it
    // already has; admin RLS covers every row the mail reads.
    client: supabase,
    request,
    customerId: facts.customerId,
    participantId: facts.participantId,
    // The TARGET — the club the family is now on.
    productId: targetProductId,
    seatId: parsed.data.target_seat_id,
    mode: "subscription",
    // Already narrowed by the check, and the same value the price was minted
    // in, so the mail prices the club in the currency the subscription bills.
    currency: facts.currency,
    // Only the Stripe webhook passes one; it is the only send site that knows
    // the first-charge instant without asking Stripe for it.
  });

  return {
    kind: "ok",
    result: parsed.data,
    stripePriceId: priceRow.stripe_price_id,
  };
}

/** Stripe accepts 255 characters; three ids and a label fit inside it. */
export function switchClubIdempotencyKey({
  seatId,
  targetProductId,
  requestId,
}: {
  seatId: string;
  targetProductId: string;
  requestId: string;
}): string {
  return `club-switch:${seatId}:${targetProductId}:${requestId}`;
}

/**
 * Whether the participant already has a place on the target that a new seat
 * there would collide with: a seat that holds its place, or a waitlist entry —
 * the two the tables refuse a second seat beside. An ended seat there is no
 * collision: the new seat joins that enrollment. Shared by both kinds of move,
 * whose RPCs leave this to the tables and the routes' pre-flight.
 */
export async function holdsPlaceOnTarget(
  supabase: AppSupabaseClient,
  seat: { participant_id: string },
  targetProductId: string,
): Promise<boolean> {
  const [{ data: seats, error }, { data: entry, error: entryError }] =
    await Promise.all([
      supabase
        .from("seats")
        .select("id")
        .eq("product_id", targetProductId)
        .eq("participant_id", seat.participant_id)
        .eq("is_held", true),
      supabase
        .from("waitlist_entries")
        .select("id")
        .eq("product_id", targetProductId)
        .eq("participant_id", seat.participant_id)
        .maybeSingle(),
    ]);
  if (error) throw error;
  if (entryError) throw entryError;
  return entry !== null || seats.length > 0;
}

/**
 * Every subscription metadata key that NAMES a product, rewritten for the
 * target. The checkout route now writes only the snake_case finance snapshot onto
 * `subscription_data.metadata`; the camelCase keys are here for the subscriptions
 * bought before bookings, which carry them and would otherwise go on naming the
 * club the family left. The keys naming the payer, the participant, the purchase
 * shape and the currency are untouched, because none of those moved.
 *
 * Stripe MERGES a metadata update into what is already there, so an absent
 * value has to be sent as `""` — its spelling for "remove this key" — or a
 * target with no delivery dates would silently inherit the source club's.
 */
function rewrittenSubscriptionMetadata(
  request: Request,
  facts: SwitchClubCommitFacts,
): Record<string, string> {
  const target = facts.targetProduct;
  // The staff links a Stripe Workflow drops into Slack. Off getOrigin(), never
  // the raw Host, for the reason the checkout route states: our own purchase
  // alert is the worst place for a spoofed origin.
  const origin = getOrigin(request);
  const defaultLocaleName =
    resolveRequiredTranslation(target.product_translations, DEFAULT_LOCALE).name;

  // Cut to Stripe's ceiling here, at the one place these values are composed,
  // rather than at each key: `productName` is an authored translation and is
  // the value with no length ceiling of its own, but a rule that holds for
  // every value cannot be forgotten when a key is added.
  return Object.fromEntries(
    Object.entries({
      productId: target.id,
      product_id: target.id,
      productName: defaultLocaleName,
      productType: target.product_type,
      adminProductUrl: `${origin}${ROUTES.admin.productPath(target.product_type, target.id)}`,
      shopProductUrl: `${origin}${ROUTES.shopProductPath(target.id)}`,
      spoken_language_code: target.spoken_language_code,
      delivery_start: target.start_date,
      delivery_end: target.end_date ?? "",
    }).map(([key, value]) => [
      key,
      truncateForStripe(value, STRIPE_METADATA_VALUE_MAX),
    ]),
  );
}

/**
 * The label the parent reads in the hosted billing portal, rebuilt for the
 * target: `{club} — {who holds the seat}`. Only the club half changes, but the
 * description is one string, so both halves are resolved the way checkout
 * resolved them — the club in the PAYER's locale, since the payer is who reads
 * it in the portal.
 */
async function rewrittenSubscriptionDescription(
  supabase: AppSupabaseClient,
  facts: SwitchClubCommitFacts,
): Promise<string> {
  const ids = Array.from(new Set([facts.participantId, facts.customerId]));
  const { data, error } = await supabase
    .from("profiles")
    .select("id, first_name, locale")
    .in("id", ids);
  if (error) throw error;

  const participant = data.find((row) => row.id === facts.participantId);
  const customer = data.find((row) => row.id === facts.customerId);
  if (!participant) {
    throw new Error(`switch-club: participant ${facts.participantId} has no profile`);
  }

  const name =
    resolveRequiredTranslation(
      facts.targetProduct.product_translations,
      resolveLocale(customer?.locale),
    ).name;
  const who = participant.first_name;

  // Both halves are user-authored — a product translation and a profile's first
  // name — so the composed string is cut to Stripe's ceiling here rather than
  // discovered to be over it by a 400 arriving after the check said yes.
  return truncateForStripe(`${name} — ${who}`, STRIPE_DESCRIPTION_MAX);
}
