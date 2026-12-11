import { NextResponse } from "next/server";
import { z } from "zod";
import { defineRoute } from "@/lib/api/define-route";
import { ApiError } from "@/lib/api/api-error";
import { datedSeatRefusal } from "@/lib/products/dated-seat-refusal";
import {
  demoteToWaitlistRpcResult,
  endSeatRpcResult,
  seatActionBody,
} from "@/services/enrollments/enrollments.contracts";

/** Both handlers address one seat on one product, by URL path. */
const routeParams = z.object({
  id: z.string().uuid(),
  seatId: z.string().uuid(),
});

/**
 * DELETE /api/admin/products/[id]/seats/[seatId]
 *
 * Admin-only un-enrollment — the inverse of the comp-enrollment POST on the
 * collection route. Ends the seat through `end_seat` with cause
 * `admin_removed`: the seat is kept as history with its placement ended, and
 * its family_subscriptions row is marked cancelled. On a trial the RPC answers
 * for the session: a booking whose session has not started is cancelled and
 * its seat deleted, and a session under way ends for the gamer now. A place in
 * a waitlist is removed through the waitlist route instead.
 *
 * The write goes through `admin_remove_seat`, an admin-guarded SECURITY
 * DEFINER RPC, because `seats` is grant-locked. Two preconditions live inside
 * it rather than here, and each is safer there than it would be in TypeScript:
 *
 *  - the seat must be on THIS product (an id from another product could
 *    otherwise be ended through this URL);
 *  - a seat with a LIVE Stripe subscription is refused, because ending it
 *    would mark its subscription cancelled here while Stripe keeps billing the
 *    customer, with no refund. In the RPC that check shares a transaction and a
 *    product lock with the ending, so it has no window between checking and
 *    writing. It is what makes removal safe on every product type, including
 *    the paid consumer clubs, so an admin can free a seat in any product a
 *    family has stopped coming to. "Live" means a family_subscriptions row
 *    whose status is anything but `cancelled`; a dunning-dead subscription
 *    does not refuse, or the admin could never free that seat.
 *
 * The live-subscription refusal is an ORDINARY OUTCOME of this route, not a
 * broken invariant, and the status it answers with says so (400, exactly as the
 * PATCH handler's identically-coded demote refusal does). It can be met on any
 * product — including a club that was flipped from paid to free, whose members
 * keep their subscriptions. The panel's seat menu normally draws removal
 * disabled for a subscribed seat; a snapshot older than the subscription (a
 * webhook landing after the panel drew) is what still reaches it.
 *
 * No refund is issued: nothing here calls Stripe.
 */
export const DELETE = defineRoute({
  posture: "role-gated",
  roles: "admin",
  forbiddenMessage: "Only admins can remove gamers from a product",
  params: routeParams,

  // 55000 (object_not_in_prerequisite_state) is the live-subscription refusal,
  // the same code and the same status the PATCH handler answers for the same
  // condition: a request the admin can legitimately make and the database
  // legitimately declines, which is a 400.
  //
  // `no_data_found`: the seat is named by the URL path, so a seat that is not
  // on this product is a missing resource — the shared table's 404.
  errorStatus: { "55000": 400 },

  handler: async ({ supabase, user, params }) => {
    const { id: productId, seatId } = params;

    const { data, error } = await supabase.rpc("admin_remove_seat", {
      p_product_id: productId,
      p_seat_id: seatId,
    });

    if (error) {
      // One code carries copy the admin needs, and the shared table's generic
      // message for the status would not tell them what to do next.
      if (error.code === "55000") {
        console.error(
          JSON.stringify({
            event: "admin_remove_gamer_blocked_live_subscription",
            admin_id: user.id,
            product_id: productId,
            seat_id: seatId,
            detail: error.message,
            at: new Date().toISOString(),
          }),
        );
        return NextResponse.json(
          {
            error:
              "This seat has a live Stripe subscription and can't be removed here. Cancel the subscription first.",
          },
          { status: 400 },
        );
      }
      throw error;
    }

    const parsed = endSeatRpcResult.safeParse(data);
    if (!parsed.success) {
      console.error(
        "admin_remove_seat returned an unexpected shape:",
        parsed.error.message,
      );
      throw new ApiError("Failed to remove gamer", 500);
    }

    // Audit trail — mirrors admin_add_gamer so we can answer "which admin
    // removed this gamer (and was anyone unenrolled who'd paid)?" later. Hosted
    // log aggregation picks this up; no DB write.
    console.info(
      JSON.stringify({
        event: "admin_remove_gamer",
        admin_id: user.id,
        product_id: productId,
        seat_id: seatId,
        result: parsed.data,
        at: new Date().toISOString(),
      }),
    );

    return { ok: true };
  },
});

/**
 * PATCH /api/admin/products/[id]/seats/[seatId]
 *
 * `demote` — a seated gamer dragged onto the waitlist. `demote_to_waitlist`
 * ends the seat (cause `demoted_to_waitlist`) and files a waitlist entry at the
 * back of the line, carrying the seat's booking. On a product that sells seats
 * by session the drop names the date whose line the gamer joins, and a booking
 * whose session has not started is deleted rather than ended.
 *
 * The user-context client against an admin-guarded RPC: it re-checks the
 * caller's role internally (like apply_group_changes, its drag-UI sibling), so
 * it must run with the caller's JWT — a service-role call has no auth.uid() and
 * would be Forbidden.
 *
 * **No product-type gate.** What a gate would protect is one thing — demoting a
 * family whose seat carries a live Stripe subscription, which a later
 * parent-side leave would strand as a still-billing sub on nothing — and
 * `demote_to_waitlist` refuses exactly that, per seat, under the same lock as
 * the write. One predicate, one home: the route reads the RPC's answer rather
 * than keeping a coarser copy of it.
 */
export const PATCH = defineRoute({
  posture: "role-gated",
  roles: "admin",
  forbiddenMessage: "Only admins can change waitlist status",
  params: routeParams,
  body: seatActionBody,

  // `no_data_found` keeps the shared 404: the seat is named by the URL path.
  //
  // 55000 (object_not_in_prerequisite_state) is the live-subscription demote
  // refusal — the same ERRCODE `admin_remove_seat` raises, with the same 400 on
  // both handlers. One condition, one code, one status, wherever it is met: an
  // admin dragging a paying member onto the waitlist (or removing one from the
  // seat menu) is making a request the database declines, not tripping a
  // fault. Normally unreachable — the groups panel's dialog stops the drag
  // first. The handler returns the admin-facing copy itself; this pins the
  // status.
  errorStatus: { "55000": 400 },

  handler: async ({ supabase, user, params, body }) => {
    const { id: productId, seatId } = params;

    // IDOR guard: the seat must belong to THIS product (else a seatId from
    // another product could be demoted via this URL).
    const { data: seat, error: fetchError } = await supabase
      .from("seats")
      .select("id, product_id")
      .eq("id", seatId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!seat || seat.product_id !== productId) {
      return NextResponse.json(
        { error: "Seat not found on this product" },
        { status: 404 },
      );
    }

    const { data, error } = await supabase.rpc("demote_to_waitlist", {
      p_seat_id: seatId,
      p_session_date: body.sessionDate,
    });
    if (error) {
      // The one refusal with copy of its own: demoting would strand a live
      // Stripe subscription on a seat that has ended, still billing.
      if (error.code === "55000") {
        console.error(
          JSON.stringify({
            event: "admin_demote_blocked_live_subscription",
            admin_id: user.id,
            product_id: productId,
            seat_id: seatId,
            detail: error.message,
            at: new Date().toISOString(),
          }),
        );
        return NextResponse.json(
          {
            error:
              "This gamer's seat has a live Stripe subscription, so they can't be moved to the waitlist. Cancel the subscription first.",
          },
          { status: 400 },
        );
      }
      // A date's line is joined through the gates of a date a family could
      // wait for; their refusals say which one said no.
      const dated =
        error.code === "23514" ? datedSeatRefusal(error.message) : null;
      if (dated !== null) {
        return NextResponse.json({ error: dated }, { status: 400 });
      }
      throw error;
    }
    // Parsed so a drifted answer fails here rather than in the panel.
    demoteToWaitlistRpcResult.parse(data);

    // Audit trail — mirrors admin_add_gamer / admin_remove_gamer.
    console.info(
      JSON.stringify({
        event: "admin_waitlist_transition",
        action: body.action,
        admin_id: user.id,
        product_id: productId,
        seat_id: seatId,
        at: new Date().toISOString(),
      }),
    );

    return { ok: true };
  },
});
