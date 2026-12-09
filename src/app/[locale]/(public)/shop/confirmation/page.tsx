import type { Metadata } from "next";
import { createClient, getUserWithProfile } from "@/lib/supabase/server";
import {
  EnrollmentsService,
  type CheckoutConfirmation,
} from "@/services/enrollments/enrollments.service";
import { ProductsService } from "@/services/products/products.service";
import {
  PurchaseConfirmationView,
  PurchaseConfirmationFallback,
  PurchaseConfirmationNotice,
  type SignupOutcome,
} from "@/components/public/products/purchase-confirmation-view";
import { PurchaseConfirmationFinalizing } from "@/components/public/products/purchase-confirmation-finalizing";
import { PurchaseAdReport } from "@/components/public/products/purchase-ad-report";
import type { SupportedCurrency } from "@/lib/constants/currency";
import type {
  SignupConfirmation,
} from "@/services/enrollments/enrollments.service";
import type { AppSupabaseClient, ProductBrowseRow } from "@/types";
import { confirmationRecipientEmail } from "./confirmation-recipient";

// Post-signup summary page, reached two ways.
//
//   ?p=<seat or waitlist entry id> — the place already existed when the link
//                               was built: a free event, a municipality
//                               registration, a waitlist join.
//   ?session_id=<checkoutId>  — a paid signup. The seat is started by
//                               the Stripe webhook at payment confirmation, so
//                               when `success_url` was built there was no seat to
//                               name. The booking records the Checkout Session,
//                               and this page reads the booking by it.
//
// Fetched server-side with the viewer's RLS-scoped client so the page renders
// complete on first paint. The one case that can't is a paid signup whose
// webhook has not landed yet — see the finalizing branch below.

// Owner decision (Aug 2026): search engines and AI crawlers may discover only
// the /shop browse surface. A crawler arriving here without params only ever
// sees the fallback, but the ruling is a static rule, so it applies here too.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};
//
// The static `/shop/confirmation` segment outranks the `/shop/[id]` dynamic
// route, so it never collides with a product detail URL.
export default async function ShopConfirmationPage({
  searchParams,
}: {
  searchParams: Promise<{ p?: string; session_id?: string }>;
}) {
  const { p: placeId, session_id: checkoutSessionId } = await searchParams;

  const supabase = await createClient();
  const enrollments = new EnrollmentsService(supabase);

  if (checkoutSessionId) {
    return renderPaidConfirmation(supabase, enrollments, checkoutSessionId);
  }

  if (!placeId) return <PurchaseConfirmationFallback />;

  let confirmation: SignupConfirmation | null = null;
  try {
    confirmation = await enrollments.getConfirmation(placeId);
  } catch {
    // RLS miss / stale id / transient error → render the friendly fallback
    // rather than a 500. A real purchaser effectively never lands here.
    //
    // Honest edge case: a transient DB/network blip is swallowed the same way,
    // so a parent who *just* signed up could momentarily see the "couldn't find
    // that order" copy. We accept it: the failure is rare, the signup is safe
    // (it's in My SOG regardless), and a simple page reload re-fetches and shows
    // the real confirmation. Not worth distinguishing transient errors from
    // genuine misses today.
  }

  return renderConfirmation(supabase, enrollments, confirmation);
}

/**
 * The paid path. The booking answers everything: it is RLS-scoped to the customer
 * who booked, so a session id someone else pasted returns nothing, and its status
 * says what happened without a round trip to Stripe.
 *
 * No booking means someone else's session id or a stale link. A transient read
 * failure lands there too: the same accepted edge case as the `?p=` path,
 * cured by a reload.
 */
async function renderPaidConfirmation(
  supabase: AppSupabaseClient,
  enrollments: EnrollmentsService,
  checkoutSessionId: string,
) {
  let booking: CheckoutConfirmation | null = null;
  try {
    booking =
      await enrollments.getConfirmationByCheckoutSession(checkoutSessionId);
  } catch {
    // Falls through to the fallback below rather than to a 500.
  }

  switch (booking?.state) {
    case "settled":
      return renderConfirmation(supabase, enrollments, booking.confirmation, {
        checkoutSessionId,
        bookingId: booking.bookingId,
        currency: booking.currency,
        seatId: booking.confirmation.seatId,
      });
    case "duplicate":
      return <PurchaseConfirmationNotice kind="duplicatePayment" />;
    case "pending":
      // Stripe waits up to ten seconds on our webhook before redirecting, so
      // getting here needs the endpoint to have failed or run long. Telling a
      // parent who has just been charged that we can't find their order would be
      // both alarming and wrong.
      return (
        <PurchaseConfirmationFinalizing checkoutSessionId={checkoutSessionId} />
      );
  }

  // No booking, or one whose seat has since ended.
  return <PurchaseConfirmationFallback />;
}

/**
 * The shared tail: resolve the product, then render the summary. A paid
 * checkout's settled booking also mounts its purchase report, which renders
 * nothing and asks the server whether this visit reports the purchase.
 */
async function renderConfirmation(
  supabase: AppSupabaseClient,
  enrollments: EnrollmentsService,
  confirmation: SignupConfirmation | null,
  purchase?: {
    checkoutSessionId: string;
    bookingId: string;
    currency: SupportedCurrency;
    /** The seat the booking started — the enrolment's id in every report. */
    seatId: string;
  },
) {
  if (!confirmation) return <PurchaseConfirmationFallback />;

  let product: ProductBrowseRow | null = null;
  let waitlistPosition: number | null = null;
  // A waitlist entry lands on the waitlist summary variant.
  const outcome: SignupOutcome =
    confirmation.status === "waitlisted" ? "waitlisted" : "enrolled";

  try {
    product = await new ProductsService(supabase).getDetailById(
      confirmation.productId,
    );
    // "You're #N" — fetched live (not the stale join-time value) so a parent
    // who revisits sees their position shrink as people ahead leave. Null is
    // tolerated: the view just omits the line.
    if (confirmation.status === "waitlisted") {
      waitlistPosition = await enrollments.getWaitlistPosition(
        confirmation.waitlistEntryId,
      );
    }
  } catch {
    // A friendly fallback beats a 500.
  }

  if (!product) return <PurchaseConfirmationFallback />;

  // Where the confirmation email went — whose address may be shown is the
  // helper's rule. The profile read is the one the root layout already made
  // this render (`cache()`), so it costs no round trip.
  const viewer = await getUserWithProfile();
  const recipientEmail = confirmationRecipientEmail(
    viewer?.profile,
    confirmation.customerId,
  );

  return (
    <>
      <PurchaseConfirmationView
        product={product}
        participantName={confirmation.participantName}
        // Which of the two voices the page speaks in. The row answers it
        // (participant = customer), so the same page is in the second person
        // for a parent's own seat and in the third for a child's, whoever is
        // reading.
        isSelfSeat={confirmation.isSelfSeat}
        outcome={outcome}
        waitlistPosition={waitlistPosition}
        recipientEmail={recipientEmail}
      />
      {purchase && (
        <PurchaseAdReport
          checkoutSessionId={purchase.checkoutSessionId}
          bookingId={purchase.bookingId}
          // A paid booking starts a seat, never a place in line.
          seatId={purchase.seatId}
          currency={purchase.currency}
          product={product}
        />
      )}
    </>
  );
}
