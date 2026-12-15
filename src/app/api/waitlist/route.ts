import { after } from "next/server";
import { defineRoute } from "@/lib/api/define-route";
import { ApiError } from "@/lib/api/api-error";
import {
  joinWaitlistBody,
  joinWaitlistRpcResult,
  leaveWaitlistBody,
  leaveWaitlistResponse,
  leaveWaitlistRpcResult,
} from "@/services/enrollments/enrollments.contracts";
import { consentRefusalError } from "@/services/enrollments/consent-refusal";
import { trialWaitlistRefusalError } from "@/services/enrollments/trial-booking-refusal";
import { seatAnswerArgs } from "@/services/enrollments/seat-answers";
import { parseConsentCookieHeader } from "@/lib/consent";
import { utmFromCookieHeader } from "@/lib/utm";
import { sendProductConfirmationEmail } from "@/services/enrollments/product-confirmation-email.server";
import {
  advertisedProductDetails,
  isAdvertisedProduct,
} from "@/lib/marketing-events";
import { readAdProfile } from "@/lib/ad-account.server";
import { reportAdConversion } from "@/lib/ad-conversions.server";
import { ROUTES } from "@/lib/constants/routes";
import type { AppSupabaseClient } from "@/types";

/**
 * POST /api/waitlist
 *
 * Model C: the user-bound client calls a guarded SECURITY DEFINER RPC. The
 * caller's identity is not a parameter — `join_product_waitlist` reads it from
 * `auth.uid()` — so this handler cannot waitlist anyone on behalf of anyone
 * else, and the RPC's own guard refuses a non-customer even if this route's
 * role check were bypassed.
 */
export const POST = defineRoute({
  posture: "role-gated",
  roles: "customer",
  forbiddenMessage: "Only customers can join a waitlist",
  body: joinWaitlistBody,

  // The RPC raises the canonical forbidden code when the caller is not a
  // customer, and a check violation for a request the customer may make but
  // that this data refuses (waitlist disabled, not the gamer's parent) — both
  // already land on the shared table. `no_data_found` is the exception: the
  // RPC raises it for a product that does not exist, which the client treats
  // as bad input rather than a missing endpoint, so it stays a 400 here.
  errorStatus: { P0002: 400 },

  // The RPC's messages are written for the parent to read — "waitlist is not
  // enabled for this product", "product … does not exist" — and the UI shows
  // them verbatim. They name no row the caller was not already holding. The
  // consent refusal is the one exception and is swapped for a code below.
  discloseErrorMessages:
    "the guarded RPC's messages are the user-facing explanation of a refused join",

  handler: async ({ request, supabase, user, profile, body }) => {
    const cookieHeader = request.headers.get("cookie");
    const { data, error } = await supabase.rpc("join_product_waitlist", {
      p_product_id: body.productId,
      p_participant_id: body.participantId,
      // A trial's date, echoed as the server listed it; the RPC refuses one on
      // any other product and requires one on a trial.
      p_session_date: body.sessionDate,
      // Same enrolment conditions as the signup door, enforced in the same
      // shared function the RPC calls — a queue place unconsented would first
      // meet the conditions at promotion, which is the moment a family is least
      // able to decline. Nothing is checked here; the RPC's check violation is
      // the refusal, and this route already discloses its message.
      p_consented_documents: body.consentedDocuments,
      // The place in line records what a seat does: the attribution cookie's
      // UTM tag, GATED ON MARKETING CONSENT read off THIS request's own cookie
      // header, and the parent's answer to the School of Gaming box, passed through as
      // given (absent when the panel did not ask).
      ...seatAnswerArgs(
        parseConsentCookieHeader(cookieHeader),
        utmFromCookieHeader(cookieHeader),
        body.schoolOfGamingMarketingOptIn,
      ),
    });

    // Same one exception the signup door makes, for the same reason: the
    // consent refusal names raw slugs and describes a page the reader is no
    // longer looking at, so it becomes a code the panel refetches on.
    // A date's line is refused by the gates of booking that date, which are
    // swapped for the codes the trial booking route answers with.
    if (error) throw consentRefusalError(error) ?? trialWaitlistRefusalError(error) ?? error;

    const parsed = joinWaitlistRpcResult.safeParse(data);
    if (!parsed.success) {
      throw new ApiError(
        `join_product_waitlist returned an unexpected shape: ${parsed.error.message}`,
        500,
      );
    }

    // The place in line is taken; confirm it by mail, AFTER the response rather
    // than inside it. The spot is already committed and the send cannot change
    // it, so making the parent's click wait on two or three reads plus a Brevo
    // round trip buys nothing — `after()` keeps the function alive for the send
    // once the answer has gone out, the same committed-outcome/follow-up-send
    // shape the Discord webhook uses. Safe to fire and forget: the helper
    // swallows its own failures and cannot throw, and a failed send leaves the
    // spot exactly as it is.
    //
    // On the CALLER'S own client, which is the point — the reads behind the
    // mail (the product, the participant's name) are ones this parent may
    // already make, so the send needs no privilege the join did not already
    // have.
    //
    // The mail deliberately carries no position number. The card in My SOG
    // reads it live, and a number frozen into an inbox goes stale the moment
    // somebody ahead drops out — with no way for the reader to tell.
    //
    // `!idempotent` is the deciding signal for every return shape the RPC has
    // today. The RPC is idempotent by design and returns an existing entry
    // shape-identically to a fresh insert, so without this flag a stale tab
    // resubmitting, or a browser retrying, mails a second "you're on the
    // waitlist" for a place in line that was already taken and already
    // confirmed. The flag is set inside the RPC, under the product gate lock, at
    // the moment the INSERT either ran or did not; recomputing it out here would
    // be a second query racing the first. Every non-`waitlisted` shape the RPC
    // can return — a second parent in the family joining a gamer who already
    // holds a seat gets `active` back, naming the seat — comes back with
    // `idempotent: true`, so the flag alone already excludes it.
    //
    // The status check is what hands this branch the entry; the contract
    // pins `idempotent: true` on the `active` shape, so the flag alone would
    // exclude it too.
    if (parsed.data.status === "waitlisted" && !parsed.data.idempotent) {
      after(
        sendProductConfirmationEmail({
          client: supabase,
          request,
          customerId: profile.id,
          participantId: body.participantId,
          productId: body.productId,
          mode: "waitlist",
        }),
      );

      // The same place in line, reported to the advertising platforms as a
      // conversion — a queue place
      // is a family committing to a product, which is what the enrolment event
      // names. Behind the same two gates the mail is: an entry this call actually
      // wrote, and (inside the helper) a request that carried marketing consent.
      // No role check is needed on this side, because the route is customer-only
      // and a gamer cannot reach it.
      after(
        reportWaitlistConversion(
          request,
          supabase,
          body.productId,
          body.eventId,
          // The signed-in customer, never the participant.
          user.id,
        ),
      );
    }

    // The flag travels on to the browser for the same reason it is read here:
    // a replay is indistinguishable from a fresh join in every other field, and
    // the panel has its own once-per-place-in-line work to gate — the marketing
    // push, which would otherwise count a stale tab's resubmission as a second
    // family joining the queue. Relaying the server's own answer is what keeps
    // the two gates saying the same thing; deriving a second one in the browser
    // would be a guess about a place it never saw.
    return parsed.data.status === "waitlisted"
      ? {
          status: parsed.data.status,
          waitlistEntryId: parsed.data.waitlist_entry_id,
          waitlistPosition: parsed.data.waitlist_position,
          idempotent: parsed.data.idempotent,
        }
      : {
          status: parsed.data.status,
          seatId: parsed.data.seat_id,
          idempotent: parsed.data.idempotent,
        };
  },
});

/**
 * Report a waitlist join, if the product is one we advertise.
 *
 * The product's two advertising columns, and the facts the report names it
 * by, are read here rather than in the
 * handler, because nothing in the answer depends on them: this runs after the
 * response has gone out, on the caller's own client — a parent may read any
 * product they can browse, so the read needs no privilege the join did not
 * already have. **Decided by the product, never by the URL it was reached
 * from.** A read that fails, or a product that has vanished, reports nothing.
 * `eventId` is the one the panel pushes its own `enrolment` under, when it sent
 * one, so the two are one conversion to each platform. The parent's own
 * account is read on the same client, which can read its own profile.
 */
async function reportWaitlistConversion(
  request: Request,
  client: AppSupabaseClient,
  productId: string,
  eventId: string | undefined,
  customerId: string,
): Promise<void> {
  try {
    const { data: product } = await client
      .from("products")
      .select(
        "id, product_type, billing_mode, topic, product_translations(locale, name), product_prices(currency, price_cents)",
      )
      .eq("id", productId)
      .maybeSingle();
    if (!product || !isAdvertisedProduct(product)) return;

    await reportAdConversion(
      request,
      {
        event: "enrolment",
        outcome: "waitlisted",
        // The report drops the price itself: a queue place carries no value.
        product: advertisedProductDetails(product),
        sourcePath: ROUTES.shopProductPath(productId),
        eventId,
      },
      (await readAdProfile(client, customerId)).account,
    );
  } catch (error) {
    console.error(
      "[waitlist] could not report the conversion",
      error,
    );
  }
}

/**
 * DELETE /api/waitlist
 *
 * Give up a spot in line — the same collection the POST above joins. Model C
 * again: the user-bound client calls a SECURITY DEFINER RPC that reads the
 * actor from `auth.uid()`. The body names a waitlist entry but never a person,
 * and `leave_my_waitlist_spot` matches on `customer_id = auth.uid()`, so a
 * parent aiming this at another family's entry id gets the same
 * `not_found` as they would for an id that never existed — the role gate here
 * is the outer of two independent checks, not the only one.
 *
 * Customer-only, matching the card: the corner badge does not render for
 * `audience="gamer"`, because giving up a place in line is a decision for the
 * adult who joined it.
 */
export const DELETE = defineRoute({
  posture: "role-gated",
  roles: "customer",
  forbiddenMessage: "Only customers can leave a waitlist",
  body: leaveWaitlistBody,
  response: leaveWaitlistResponse,

  handler: async ({ supabase, body }) => {
    const { data, error } = await supabase.rpc("leave_my_waitlist_spot", {
      p_waitlist_entry_id: body.waitlistEntryId,
    });

    if (error) throw error;

    const parsed = leaveWaitlistRpcResult.safeParse(data);
    if (!parsed.success) {
      throw new ApiError(
        `leave_my_waitlist_spot returned an unexpected shape: ${parsed.error.message}`,
        500,
      );
    }

    // Every outcome is a 200 carrying its kind, including `not_found`. All
    // three mean the same thing to the caller — this entry is not a waitlist spot
    // of yours any more, refetch — and a 404 would additionally confirm to a
    // prober that some *other* id does exist. The RPC deliberately refuses to
    // distinguish "not yours" from "not real"; answering with a status code
    // would give that distinction back.
    return { kind: parsed.data.kind };
  },
});
