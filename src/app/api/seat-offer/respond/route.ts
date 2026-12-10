import { defineRoute } from "@/lib/api/define-route";
import { createAdminClient } from "@/lib/supabase/admin";
import { readSeatOfferToken } from "@/lib/seat-offer-token";
import { resolveSeatOfferDeadEnd } from "@/lib/seat-offer.server";
import {
  emailedSeatOfferRespondResponse,
  seatOfferRespondBody,
} from "@/services/enrollments/seat-offer.contracts";
import { settleSeatOfferAnswer } from "@/services/enrollments/seat-offer-answer.server";

/**
 * POST /api/seat-offer/respond — a family answering a seat offer from the link
 * in their inbox.
 *
 * **A POST behind two buttons, and never a GET.** The verification link one
 * page over acts during its own render, because that write is idempotent and
 * grants nothing; this one grants a seat and removes a family from a waitlist,
 * so an inbox scanner following the link must not be able to answer on their
 * behalf. The mail's buttons land on `/seat-offer`, which only renders; this
 * route is what the page's own buttons call.
 *
 * **The signature is the line, and the disclosure sits on one side of it.** A
 * token we cannot read is answered `invalid` and told nothing else, which is
 * what stops this endpoint from confirming to an unauthenticated prober that
 * any given waitlist entry id exists. A token whose HMAC checks out is one we
 * minted for one exact offer, so its holder may be told that offer is over:
 * every consumed shape — accepted, promoted, declined, withdrawn, superseded —
 * comes back as the single `used`, which says the link is spent without
 * narrating the family's history back at them from a page carrying no session.
 *
 * **A late DECLINE is honoured, and only a late ACCEPT is refused.** The
 * deadline exists to stop a seat being claimed after we have offered it
 * elsewhere, so it binds one direction. Which side of it an answer falls on is
 * the RPC's to say, from the database's `seat_offer_deadline`: the token
 * carries no expiry of its own. What the answer then owes staff — the declined
 * arm's mail, and the sweep a lapsed accept triggers, scoped to the entry the
 * token names — is settled with the in-app route's, in
 * `seat-offer-answer.server.ts`.
 */
export const POST = defineRoute({
  posture: "public",
  reason:
    "the signed token in the body IS the authorization, and the reader has no usable session: a parent opens this from their inbox on the family tablet, where they are as likely to be signed in as their own child as signed in as themselves. The token names one waitlist entry and one exact offer instant, both HMAC'd, and the RPC behind it compares that instant against the row before writing — so possession of the link authorizes exactly one answer to exactly one offer, and nothing else. Every unrecognised token gets one generic answer, so the route confirms nothing about which ids exist",
  body: seatOfferRespondBody,
  response: emailedSeatOfferRespondResponse,

  handler: async ({ request, body }) => {
    const claims = await readSeatOfferToken(body.token);
    if (!claims) return { outcome: "invalid" as const };

    const admin = createAdminClient();

    // The instant the token was signed over, back as an ISO string. It survives
    // the round trip only because `send_seat_offer` truncates the stamp to
    // milliseconds when it writes it. The staff mail reads the same value
    // for the line an admin places the offer by.
    const sentAt = new Date(claims.sentAtMs).toISOString();

    const { data, error } = await admin.rpc("respond_seat_offer", {
      p_waitlist_entry_id: claims.waitlistEntryId,
      p_offer_sent_at: sentAt,
      p_accept: body.accept,
    });
    if (error) throw error;

    // Everything the answer owes staff, and the sweep a lapsed one triggers,
    // decided in the one place both respond routes share.
    const settled = settleSeatOfferAnswer({
      client: admin,
      request,
      data,
      waitlistEntryId: claims.waitlistEntryId,
      sentAt,
    });
    if (settled) return { outcome: settled };

    // `stale` or `not_found`: the compare-and-swap refused. The reader pressed
    // from a tab that was live when it rendered, so the panel they land on
    // should say what re-opening the mail would have said — which is the same
    // read the landing page does, and the same three answers, so the two
    // surfaces cannot disagree about one link.
    const outcome = await resolveSeatOfferDeadEnd(claims, admin);
    return { outcome };
  },
});
