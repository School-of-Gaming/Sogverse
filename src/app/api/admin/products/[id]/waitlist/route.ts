import { NextResponse } from "next/server";
import { z } from "zod";
import { defineRoute } from "@/lib/api/define-route";
import { ApiError } from "@/lib/api/api-error";
import { adminPlaceRefusal } from "@/lib/products/admin-place-refusal";
import {
  adminAddToWaitlistBody,
  adminAddToWaitlistRpcResult,
} from "@/services/enrollments/enrollments.contracts";

/**
 * POST /api/admin/products/[id]/waitlist
 *
 * Admin-only: puts a participant at the back of one date's line on a product
 * that sells seats by session, past a family's own limits as an admin's
 * booking of a date is — no booking horizon, no once-per-trial rule, and the
 * date need not be full. The date must still be one a family could wait for.
 *
 * `waitlist_entries` is grant-locked, so this runs on the user-bound client
 * through `admin_add_to_waitlist`, a SECURITY DEFINER RPC whose first
 * statement is the admin guard; every rule lives there.
 */
export const POST = defineRoute({
  posture: "role-gated",
  roles: "admin",
  forbiddenMessage: "Only admins can add participants to a waitlist",
  params: z.object({ id: z.string().uuid() }),
  body: adminAddToWaitlistBody,

  // `no_data_found` keeps the shared 404: the product is named by the URL.

  handler: async ({ supabase, user, params, body }) => {
    const { data, error } = await supabase.rpc("admin_add_to_waitlist", {
      p_product_id: params.id,
      p_participant_id: body.participantId,
      p_session_date: body.sessionDate,
    });

    if (error) {
      // A gamer holds a booking or one place in line, never both; the two
      // say which they already hold.
      if (error.code === "23505") {
        return NextResponse.json(
          {
            error: error.message.includes("already holds a session")
              ? "This gamer already has a session of this trial booked."
              : "This gamer is already waiting for a session of this trial.",
          },
          { status: 409 },
        );
      }
      if (error.code === "23514") {
        return NextResponse.json(
          {
            error:
              adminPlaceRefusal(error.message) ??
              "This participant cannot be added to this waitlist.",
          },
          { status: 400 },
        );
      }
      throw error;
    }

    const parsed = adminAddToWaitlistRpcResult.safeParse(data);
    if (!parsed.success) {
      console.error(
        "admin_add_to_waitlist returned an unexpected shape:",
        parsed.error.message,
      );
      throw new ApiError("Failed to add to the waitlist", 500);
    }

    // Audit trail — the same shape as the seats route's add.
    console.info(
      JSON.stringify({
        event: "admin_add_to_waitlist",
        admin_id: user.id,
        product_id: params.id,
        participant_id: body.participantId,
        session_date: body.sessionDate,
        customer_id: parsed.data.customer_id,
        waitlist_entry_id: parsed.data.waitlist_entry_id,
        at: new Date().toISOString(),
      }),
    );

    return { waitlist_entry_id: parsed.data.waitlist_entry_id };
  },
});
