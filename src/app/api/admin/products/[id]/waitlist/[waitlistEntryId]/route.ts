import { NextResponse, after } from "next/server";
import { z } from "zod";
import { defineRoute } from "@/lib/api/define-route";
import { ApiError } from "@/lib/api/api-error";
import { datedSeatRefusal } from "@/lib/products/dated-seat-refusal";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  adminRemoveWaitlistEntryRpcResult,
  moveWaitlistEntryRpcResult,
  promoteFromWaitlistRpcResult,
  waitlistEntryActionBody,
} from "@/services/enrollments/enrollments.contracts";
import { sendSeatOfferRpcResult } from "@/services/enrollments/seat-offer.contracts";
import { sendSeatOfferEmail } from "@/services/enrollments/seat-offer-email.server";

/** Both handlers address one waitlist entry on one product, by URL path. */
const routeParams = z.object({
  id: z.string().uuid(),
  waitlistEntryId: z.string().uuid(),
});

/**
 * DELETE /api/admin/products/[id]/waitlist/[waitlistEntryId]
 *
 * Admin-only: takes a family out of a product's line. The entry is deleted
 * through `admin_remove_waitlist_entry`, an admin-guarded SECURITY DEFINER RPC
 * (`waitlist_entries` is grant-locked), which also refuses an entry that is not
 * on THIS product — an id from another product could otherwise be removed
 * through this URL — with `no_data_found`, the shared table's 404. A place in
 * line holds nothing to bill, so there is no subscription to refuse on.
 */
export const DELETE = defineRoute({
  posture: "role-gated",
  roles: "admin",
  forbiddenMessage: "Only admins can remove gamers from a product",
  params: routeParams,

  handler: async ({ supabase, user, params }) => {
    const { id: productId, waitlistEntryId } = params;

    const { data, error } = await supabase.rpc("admin_remove_waitlist_entry", {
      p_product_id: productId,
      p_waitlist_entry_id: waitlistEntryId,
    });
    if (error) throw error;

    const parsed = adminRemoveWaitlistEntryRpcResult.safeParse(data);
    if (!parsed.success) {
      console.error(
        "admin_remove_waitlist_entry returned an unexpected shape:",
        parsed.error.message,
      );
      throw new ApiError("Failed to remove gamer", 500);
    }

    // Audit trail — the same event the seat route writes, so "which admin
    // removed this gamer?" is one search whichever kind of place it was.
    console.info(
      JSON.stringify({
        event: "admin_remove_gamer",
        admin_id: user.id,
        product_id: productId,
        waitlist_entry_id: waitlistEntryId,
        result: parsed.data,
        at: new Date().toISOString(),
      }),
    );

    return { ok: true };
  },
});

/**
 * PATCH /api/admin/products/[id]/waitlist/[waitlistEntryId]
 *
 * Admin actions on one place in line:
 *  - `promote` — a waitlisted gamer dragged into a group or the unassigned
 *    inbox, or on a product that sells seats by session onto a date's
 *    bookings, its own or another (`sessionDate`). `promote_from_waitlist`
 *    starts a seat in the participant's enrollment (creating it on their first
 *    seat on the product), placed in the group, and deletes the entry, in one
 *    transaction. No seat-count gate — a deliberate admin capacity override.
 *  - `invite` — the seat offer. Grants nothing: it stamps the entry and mails
 *    the family to ask whether they can still come.
 *  - `move` — on a product that sells seats by session, a place in one date's
 *    line dragged onto another date's line. `admin_move_waitlist_entry` takes
 *    it out of its line and files it at the back of the other, in one
 *    transaction, with no mail.
 *
 * `promote` and `move` run on the user-context client against admin-guarded
 * RPCs, which re-check the caller's role internally (like
 * apply_group_changes, their drag-UI sibling), so they must run with the
 * caller's JWT — a service-role call has no auth.uid() and would be Forbidden.
 *
 * **`invite` goes through the admin client, and the reason is not about
 * admins.** `send_seat_offer` is granted to `service_role` alone because its
 * two siblings have to be: the family answers from a PUBLIC landing page with
 * no session for a guard primitive to read, and the three functions share one
 * authorization model rather than splitting the feature across two. The
 * admin's identity is established by this route's own role gate, above, which
 * is where it belongs.
 */
export const PATCH = defineRoute({
  posture: "role-gated",
  roles: "admin",
  forbiddenMessage: "Only admins can change waitlist status",
  params: routeParams,
  body: waitlistEntryActionBody,

  // `no_data_found` keeps the shared 404: the entry is named by the URL path.
  // A group of another product is a foreign-key refusal from the RPC, the
  // shared table's 400.

  handler: async ({ request, supabase, user, params, body }) => {
    const { id: productId, waitlistEntryId } = params;

    // IDOR guard: the entry must belong to THIS product (else an entry from
    // another product could be promoted or offered via this URL).
    const { data: entry, error: fetchError } = await supabase
      .from("waitlist_entries")
      .select("id, product_id")
      .eq("id", waitlistEntryId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!entry || entry.product_id !== productId) {
      return NextResponse.json(
        { error: "Waitlist entry not found on this product" },
        { status: 404 },
      );
    }

    // Dispatch to the matching RPC and validate its Json result shape before
    // responding (the db tests parse real RPC output through the same schemas).
    if (body.action === "invite") {
      const { data, error } = await createAdminClient().rpc("send_seat_offer", {
        p_waitlist_entry_id: waitlistEntryId,
      });
      if (error) throw error;

      const offer = sendSeatOfferRpcResult.safeParse(data);
      if (!offer.success) {
        throw new ApiError(
          `send_seat_offer returned an unexpected shape: ${offer.error.message}`,
          500,
        );
      }

      // The stamp is committed; the mail follows it, after the response rather
      // than inside it, exactly as the waitlist-join confirmation does. The
      // helper swallows its own failures, so a Brevo outage leaves an offer
      // standing with no mail behind it — which the admin can fix by pressing
      // Invite again once the offer lapses, and which is strictly better than
      // handing them a 500 for an entry that was successfully stamped.
      //
      // `!idempotent` is the whole of the double-click protection, and it comes
      // from inside the RPC under the product gate lock rather than from a
      // second query racing the first. A replay reports the ORIGINAL sent_at,
      // so re-mailing would send a second copy of a mail whose deadline had not
      // moved — two inboxes' worth of the same question.
      if (offer.data.kind === "offered" && !offer.data.idempotent) {
        after(
          sendSeatOfferEmail({
            // The admin client, not the caller's: this send reads the family's
            // profile and the product on a path whose whole authorization is
            // this route's role gate.
            client: createAdminClient(),
            request,
            waitlistEntryId,
            customerId: offer.data.customer_id,
            participantId: offer.data.participant_id,
            productId,
            sentAt: offer.data.sent_at,
            deadline: offer.data.deadline,
          }),
        );
      }
    } else if (body.action === "move") {
      const { data, error } = await supabase.rpc("admin_move_waitlist_entry", {
        p_waitlist_entry_id: waitlistEntryId,
        p_session_date: body.sessionDate,
      });
      if (error) {
        // The date the place moves to is held to the gates of a date a family
        // could wait for; their refusals say which one said no.
        const dated =
          error.code === "23514" ? datedSeatRefusal(error.message) : null;
        if (dated !== null) {
          return NextResponse.json({ error: dated }, { status: 400 });
        }
        throw error;
      }
      moveWaitlistEntryRpcResult.parse(data);
    } else {
      const { data, error } = await supabase.rpc("promote_from_waitlist", {
        p_waitlist_entry_id: waitlistEntryId,
        p_group_id: body.groupId ?? undefined,
        p_session_date: body.sessionDate,
      });
      if (error) {
        // A date's entry is promoted into a date — its own, or the one the
        // admin named — through the gates of an admin's booking of it; their
        // refusals say which one said no.
        const dated =
          error.code === "23514" ? datedSeatRefusal(error.message) : null;
        if (dated !== null) {
          return NextResponse.json({ error: dated }, { status: 400 });
        }
        throw error;
      }
      promoteFromWaitlistRpcResult.parse(data);
    }

    // Audit trail — mirrors admin_add_gamer / admin_remove_gamer.
    console.info(
      JSON.stringify({
        event: "admin_waitlist_transition",
        action: body.action,
        admin_id: user.id,
        product_id: productId,
        waitlist_entry_id: waitlistEntryId,
        at: new Date().toISOString(),
      }),
    );

    return { ok: true };
  },
});
