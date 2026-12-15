import { NextResponse } from "next/server";
import { z } from "zod";
import { defineRoute } from "@/lib/api/define-route";
import { ApiError } from "@/lib/api/api-error";
import { datedSeatRefusal } from "@/lib/products/dated-seat-refusal";
import {
  moveDatedSeatBody,
  moveDatedSeatRpcResult,
} from "@/services/groups/groups.contracts";

/**
 * POST /api/admin/products/[id]/seats/[seatId]/date
 *
 * The sessions board's move of a booking to another date of its product, on a
 * product that sells seats by session. `admin_move_dated_seat` ends the old
 * date's seat (deleted while its session has not started) and starts one on
 * the new date in the same enrollment, carrying the booking and the group, in
 * one transaction under the product lock. The new date is held to the gates of
 * an admin's booking of it — no seat cap and no booking horizon.
 *
 * The user-context client against an admin-guarded RPC: it re-checks the
 * caller's role itself, so it must run with the caller's JWT.
 */
export const POST = defineRoute({
  posture: "role-gated",
  roles: "admin",
  forbiddenMessage: "Only admins can move a booking",
  params: z.object({
    id: z.string().uuid(),
    seatId: z.string().uuid(),
  }),
  body: moveDatedSeatBody,

  // `no_data_found` keeps the shared 404: the seat is named by the URL path.
  // A gamer who already holds another date is the shared 409.

  handler: async ({ supabase, user, params, body }) => {
    const { id: productId, seatId } = params;

    // IDOR guard: the seat must belong to THIS product, else a seat of another
    // product could be moved through this URL.
    const { data: seat, error: fetchError } = await supabase
      .from("seats")
      .select("id, product_id")
      .eq("id", seatId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!seat || seat.product_id !== productId) {
      return NextResponse.json(
        { error: "Booking not found on this product" },
        { status: 404 },
      );
    }

    const { data, error } = await supabase.rpc("admin_move_dated_seat", {
      p_seat_id: seatId,
      p_session_date: body.sessionDate,
    });
    if (error) {
      // The refusals are `check_violation`, which the shared table renders as
      // a bare "Invalid request"; the admin needs to know which gate said no.
      // The raw text interpolates ids, so it is translated, never passed on.
      if (error.code === "23514") {
        return NextResponse.json(
          {
            error:
              datedSeatRefusal(error.message) ??
              "This booking can't be moved to that date.",
          },
          { status: 400 },
        );
      }
      throw error;
    }

    const parsed = moveDatedSeatRpcResult.safeParse(data);
    if (!parsed.success) {
      throw new ApiError(
        `admin_move_dated_seat returned an unexpected shape: ${parsed.error.message}`,
        500,
      );
    }

    // Audit trail — mirrors the other admin seat transitions.
    console.info(
      JSON.stringify({
        event: "admin_move_dated_seat",
        admin_id: user.id,
        product_id: productId,
        seat_id: seatId,
        session_date: body.sessionDate,
        result: parsed.data,
        at: new Date().toISOString(),
      }),
    );

    return { ok: true };
  },
});
