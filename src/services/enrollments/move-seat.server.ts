import "server-only";
import type { z } from "zod";
import { ApiError } from "@/lib/api/api-error";
import { isSubscriptionShaped } from "@/lib/constants/billing";
import { DEFAULT_CURRENCY } from "@/lib/constants/currency";
import type { AppSupabaseClient, BillingMode } from "@/types";
import { adminMoveSeatRpcResult } from "@/services/enrollments/enrollments.contracts";
import {
  sendProductConfirmationEmail,
  type ProductConfirmationSendMode,
} from "@/services/enrollments/product-confirmation-email.server";
import type { SwitchClubRefusal } from "@/services/enrollments/switch-club.contracts";
import { holdsPlaceOnTarget } from "@/services/enrollments/switch-club.server";

/**
 * The no-subscription move, server half: an active seat no live subscription
 * stands behind ends, and a seat starts on any product that is not
 * subscription-shaped, in the participant's enrollment there. The
 * sibling of `switch-club.server.ts`, and a file of its own because nothing in
 * it touches Stripe — no price, no plan change, no idempotency key — so the two
 * sequences share only the route they are served from.
 *
 * The check is the whole decision here as it is there: every refusal the RPC
 * raises is pre-flighted with a plain read, so the commit's RPC can fail only on
 * a race or an outage. Nothing has moved anywhere when it does.
 */

/**
 * Whether a live subscription stands behind the seat, in exactly the sense both
 * RPCs mean it: a `family_subscriptions` row whose status is anything but
 * `cancelled`. It is what decides which of the route's two moves a seat gets —
 * read from the seat itself, never from the client's idea of it.
 */
export async function hasLiveSubscription(
  supabase: AppSupabaseClient,
  seatId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("family_subscriptions")
    .select("stripe_subscription_id")
    .eq("seat_id", seatId)
    .neq("status", "cancelled")
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}

/** What the commit needs from the check, present only when nothing refused. */
export interface NoSubscriptionMoveFacts {
  participantId: string;
  customerId: string;
  sourceProductId: string;
  targetBillingMode: BillingMode;
}

export interface NoSubscriptionMoveCheck {
  /** Every refusal that applies; empty means the move is allowed. */
  refusals: SwitchClubRefusal[];
  /** Non-null exactly when `refusals` is empty. */
  commitFacts: NoSubscriptionMoveFacts | null;
  /**
   * The commit named a group that is not the target's. Not a refusal, for the
   * reason the club switch gives: a malformed request from a client the sheet
   * built, answered with a plain 400.
   */
  groupNotOnTarget: boolean;
}

export interface NoSubscriptionMoveCheckInput {
  supabase: AppSupabaseClient;
  /** The product the URL path names — the seat's current home. */
  productId: string;
  seatId: string;
  targetProductId: string;
  /** The commit's placement on the target; the check handler passes none. */
  groupId?: string | null;
}

/**
 * Throws a 404 for the two "this URL names nothing" cases, as the club switch's
 * check does: a seat that is not on this product, or an unknown target.
 */
export async function checkNoSubscriptionMove({
  supabase,
  productId,
  seatId,
  targetProductId,
  groupId,
}: NoSubscriptionMoveCheckInput): Promise<NoSubscriptionMoveCheck> {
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
    .select("id, product_type, billing_mode, for_gamers, for_parents")
    .eq("id", targetProductId)
    .maybeSingle();
  if (targetError) throw targetError;
  if (!target) {
    throw new ApiError("Target product not found", 404);
  }

  // The audience is decided from the participant's ROLE, exactly as the RPC
  // and admin enrolment decide it: a `customer` is an adult on their own
  // account, every other role a child.
  const { data: participant, error: participantError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", seat.participant_id)
    .maybeSingle();
  if (participantError) throw participantError;
  // A seat's participant is a profile by foreign key.
  if (!participant) {
    throw new ApiError("The seat holder's profile could not be read", 500);
  }

  // In the RPC's own firing order, so the list reads the way the database
  // would refuse.
  if (targetProductId === seat.product_id) {
    refusals.push("same_product");
  }
  // The RPC refuses any seat with an end, so the pre-flight does too.
  if (seat.ended_at !== null) refusals.push("seat_not_active");
  if (isSubscriptionShaped(target.product_type, target.billing_mode)) {
    refusals.push("target_is_subscription_club");
  }
  if (participant.role === "customer") {
    if (!target.for_parents) refusals.push("target_not_open_to_parents");
  } else if (!target.for_gamers) {
    refusals.push("target_not_open_to_gamers");
  }

  // The tables' refusal the RPC lets raise rather than pre-checking, asked
  // here so the dialog can say it before the press.
  if (await holdsPlaceOnTarget(supabase, seat, targetProductId)) {
    refusals.push("already_on_target");
  }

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

  return {
    refusals,
    commitFacts:
      refusals.length === 0
        ? {
            participantId: seat.participant_id,
            customerId: seat.customer_id,
            sourceProductId: seat.product_id,
            targetBillingMode: target.billing_mode,
          }
        : null,
    groupNotOnTarget,
  };
}

export interface NoSubscriptionMoveCommitInput {
  supabase: AppSupabaseClient;
  request: Request;
  seatId: string;
  targetProductId: string;
  groupId: string | null;
  facts: NoSubscriptionMoveFacts;
}

export type NoSubscriptionMoveCommitOutcome =
  | {
      kind: "ok";
      result: z.infer<typeof adminMoveSeatRpcResult>;
    }
  | {
      /** The RPC refused or failed. Nothing moved anywhere. */
      kind: "db_failed";
      code: string | null;
      message: string;
    };

/**
 * The confirmation mail's mode for the product the seat landed on, chosen the
 * way a signup onto it would choose: a free product's mail, a municipality
 * club's, or — the only paid shape this move reaches — the paid-once mail of a
 * camp or event.
 */
export function confirmationModeForMove(
  billingMode: BillingMode,
): ProductConfirmationSendMode {
  switch (billingMode) {
    case "free":
      return "free";
    case "external_contract":
      return "external";
    case "paid":
      return "upfront";
  }
}

/**
 * End the seat and start one on the target, then tell the family the way a
 * signup onto the target would.
 */
export async function commitNoSubscriptionMove({
  supabase,
  request,
  seatId,
  targetProductId,
  groupId,
  facts,
}: NoSubscriptionMoveCommitInput): Promise<NoSubscriptionMoveCommitOutcome> {
  const { data, error } = await supabase.rpc("admin_move_seat", {
    p_seat_id: seatId,
    p_target_product_id: targetProductId,
    // The state the check read, so a seat moved by someone else in the gap is
    // refused rather than moved again from wherever it now is.
    p_expected_source_product_id: facts.sourceProductId,
    // `undefined` omits the argument, so the SQL DEFAULT — the shared
    // placement rule — decides where an unplaced seat lands.
    p_group_id: groupId ?? undefined,
  });
  if (error) {
    return { kind: "db_failed", code: error.code, message: error.message };
  }

  const parsed = adminMoveSeatRpcResult.safeParse(data);
  if (!parsed.success) {
    return {
      kind: "db_failed",
      code: null,
      message: `admin_move_seat returned an unexpected shape: ${parsed.error.message}`,
    };
  }

  // The family's mail is the target's own confirmation, unchanged: the one a
  // signup onto it sends. It is for the NEW seat, whose id is the calendar
  // invitation's identity, so the family's calendar gains a fresh event for
  // the product they are now on. Awaited safely — the sender logs and swallows
  // every failure by contract.
  await sendProductConfirmationEmail({
    client: supabase,
    request,
    customerId: parsed.data.customer_id,
    participantId: parsed.data.participant_id,
    productId: targetProductId,
    seatId: parsed.data.target_seat_id,
    mode: confirmationModeForMove(facts.targetBillingMode),
    // A paid camp or event is priced in our integration currency, the one
    // checkout sells in; the no-charge modes never read it.
    currency: DEFAULT_CURRENCY,
  });

  return { kind: "ok", result: parsed.data };
}
