import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { defineRoute } from "@/lib/api/define-route";
import { ApiError } from "@/lib/api/api-error";
import { createParentPortalSessionUrl } from "@/lib/stripe/portal-session";
import {
  cancelEnrollmentBody,
  cancelEnrollmentResponse,
  cancelEnrollmentRpcResult,
  type CancelEnrollmentResponse,
} from "@/services/enrollments/enrollments.contracts";

/**
 * POST /api/enrollments/cancel
 *
 * A parent ends the live seat of an enrollment they pay for, from My SOG,
 * optionally saying why.
 *
 * Model C: the caller's own client calls `cancel_my_enrollment`, a SECURITY
 * DEFINER RPC that reads the actor from `auth.uid()` and matches the live seat
 * on `customer_id`, so the body names an enrollment but never a person, and
 * another family's enrollment id answers `not_found` exactly like one that
 * never existed. The role gate here is the outer of two checks: a gamer is
 * never a seat's customer, so the RPC refuses one even past this gate.
 *
 * A trial booked for a session still to come is cancelled in the RPC, and one
 * whose session has started is refused. A seat with no live subscription ends
 * in the RPC. A seat with one stays held:
 * the parent is sent to Stripe's portal, straight into the cancel flow for that
 * one subscription, and the subscription-deleted webhook ends the seat once
 * Stripe has cancelled it. The portal's customer comes from the subscription's
 * own row, read by the RPC under the caller's ownership check, so it is the
 * parent's by construction.
 */
export const POST = defineRoute({
  posture: "role-gated",
  roles: "customer",
  forbiddenMessage: "Only customers can cancel an enrolment",
  body: cancelEnrollmentBody,
  response: cancelEnrollmentResponse,

  handler: async ({
    request,
    supabase,
    user,
    body,
  }): Promise<CancelEnrollmentResponse | NextResponse> => {
    const { data, error } = await supabase.rpc("cancel_my_enrollment", {
      p_enrollment_id: body.enrollmentId,
      p_reason: body.reason,
      p_comment: body.comment,
    });

    if (error) throw error;

    const parsed = cancelEnrollmentRpcResult.safeParse(data);
    if (!parsed.success) {
      throw new ApiError(
        `cancel_my_enrollment returned an unexpected shape: ${parsed.error.message}`,
        500,
      );
    }
    const result = parsed.data;

    switch (result.kind) {
      case "ended":
        // Audit trail, the parent's counterpart of the admin removal's line.
        // Hosted log aggregation picks it up; the reason itself is in
        // leaving_feedback.
        console.info(
          JSON.stringify({
            event: "parent_cancel_enrolment",
            customer_id: user.id,
            product_id: result.product_id,
            enrollment_id: body.enrollmentId,
            at: new Date().toISOString(),
          }),
        );
        return { kind: "ended" };

      case "booking_cancelled":
        // A trial booking given up before its session: the booking records
        // it, and the audit line is the same parent's cancel.
        console.info(
          JSON.stringify({
            event: "parent_cancel_trial_booking",
            customer_id: user.id,
            product_id: result.product_id,
            enrollment_id: body.enrollmentId,
            at: new Date().toISOString(),
          }),
        );
        return { kind: "booking_cancelled" };

      case "subscription": {
        // A subscription already set to lapse at the period end has nothing
        // left to cancel, so its parent lands on the portal's front page
        // instead, where it shows as ending and can be renewed. Every other
        // live one goes straight into the cancel flow.
        const flowData: Stripe.BillingPortal.SessionCreateParams.FlowData | undefined =
          result.subscription_status !== "canceling"
            ? {
                type: "subscription_cancel",
                subscription_cancel: {
                  subscription: result.stripe_subscription_id,
                },
              }
            : undefined;

        try {
          return {
            kind: "portal",
            url: await createParentPortalSessionUrl(
              request,
              result.stripe_customer_id,
              // The top of My SOG, where the place just cancelled is.
              "/parent",
              flowData,
            ),
          };
        } catch (err) {
          // 502 like the billing-portal route: the failure is upstream at
          // Stripe, and the parent's retry is worth prompting. The feedback is
          // already kept, and the seat is untouched.
          console.error(
            "[enrollments/cancel] Stripe portal session failed",
            err,
          );
          return NextResponse.json(
            { error: "Failed to open billing portal" },
            { status: 502 },
          );
        }
      }

      // Every refusal is a 200 carrying its kind, as the waitlist leave
      // answers: a 404 for `not_found` would confirm to a prober that some
      // other id does exist. `session_started` is a trial whose session is
      // under way, which only an admin can take the gamer out of now.
      case "session_started":
      case "subscription_pending":
      case "not_active":
      case "not_found":
        return { kind: result.kind };
    }
  },
});
