import { after } from "next/server";
import { defineRoute } from "@/lib/api/define-route";
import { ApiError } from "@/lib/api/api-error";
import { readAdProfile } from "@/lib/ad-account.server";
import { reportAdConversion } from "@/lib/ad-conversions.server";
import { reportablePage } from "@/lib/ad-source-page";
import { parseConsentCookieHeader } from "@/lib/consent";
import type { SupportedCurrency } from "@/lib/constants/currency";
import {
  advertisedProductDetails,
  isAdvertisedProduct,
  purchasedProductDetails,
  reportedAmount,
  type ReportedAmount,
} from "@/lib/marketing-events";
import {
  purchaseEventBody,
  purchaseEventResponse,
  type PurchaseEventResponse,
} from "@/lib/purchase-events.contracts";
import { stripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { ParticipationsService } from "@/services/participations/participations.service";
import type { AppSupabaseClient } from "@/types";

/** The confirmation page's internal path, the only page a purchase is on. */
const CONFIRMATION_PATH = "/shop/confirmation";

/**
 * POST /api/purchase-events
 *
 * **A paid seat, reported to the advertising platforms as a purchase**, from
 * the confirmation page Stripe returns the parent to. The webhook that settles
 * the booking cannot report it: its request carries no consent cookie, IP,
 * user agent or vendor cookie. The parent's own landing carries all of them,
 * so the page asks here once it shows the settled booking, and nothing has to
 * be stored to report later. A parent who pays and closes the tab before the
 * redirect is not reported, which is accepted.
 *
 * **Once per booking, whatever reloads or revisits the page.** The booking
 * carries a claim (`ad_purchase_reported_at`), taken atomically on the service
 * role by an update matching only an unclaimed row; the one request that takes
 * it reports and answers `claimed: true`, after which the browser pushes the
 * same events. Every other request answers `claimed: false`, and neither
 * side reports anything.
 *
 * **Consent is checked first**, on this request's own cookie, so a visit
 * without marketing consent neither asks Stripe nor burns the claim; the
 * reporters check it again. **Stripe is asked before the claim**, so a Stripe
 * failure leaves the booking unclaimed and a reload can try again.
 *
 * **The purchase's value is what Stripe charged at checkout** — the Checkout
 * Session's total, in the booking's currency (Adaptive Pricing converts what
 * the parent sees, but the Session reports our integration currency), never
 * the product's listed price: a discounted first month or a promotion code
 * puts the two apart. The route answers it, so the browser's push states the
 * amount the server's report states. **A checkout that charged nothing is no
 * purchase** — a 100% code, or a club bought before it starts, whose first
 * charge is deferred — and is reported as the registration alone, with the
 * claim still taken.
 *
 * **Two conversions, under ids derived here**, never taken from the body: the
 * purchase under the booking's id, and the seat's registration — the
 * `enrolment` a free seat is reported as, describing the product with its
 * listed price — under the seat's id. A paid seat thereby counts as a
 * registration exactly as a free one does, and additionally as a purchase. A
 * product we do not advertise is claimed and reported to nobody.
 *
 * The page the reports name is the one the browser states, vetted as the
 * page-event route vets its own, and it has to be the confirmation page of
 * this checkout.
 */
export const POST = defineRoute({
  posture: "role-gated",
  roles: "customer",
  forbiddenMessage: "Only customers can report a purchase",
  body: purchaseEventBody,
  response: purchaseEventResponse,

  handler: async ({
    request,
    supabase,
    user,
    body,
  }): Promise<PurchaseEventResponse> => {
    const page = reportablePage(body.pagePath);
    if (
      page === null ||
      page.internalPath !== CONFIRMATION_PATH ||
      new URLSearchParams(page.search).get("session_id") !==
        body.checkoutSessionId
    ) {
      throw new ApiError("The page is not this checkout's confirmation", 400);
    }

    const consent = parseConsentCookieHeader(request.headers.get("cookie"));
    if (consent?.marketing !== true) return { claimed: false };

    // The caller's own booking, through their own session: someone else's
    // session id reads as nothing.
    const booking = await new ParticipationsService(
      supabase,
    ).getConfirmationByCheckoutSession(body.checkoutSessionId);
    if (booking === null) throw new ApiError("Booking not found", 404);
    if (booking.state !== "settled") return { claimed: false };

    const paid = await amountPaid(body.checkoutSessionId, booking.currency);

    const admin = createAdminClient();
    const { data: claimed, error } = await admin
      .from("bookings")
      .update({ ad_purchase_reported_at: new Date().toISOString() })
      .eq("id", booking.bookingId)
      .is("ad_purchase_reported_at", null)
      .select("id");
    if (error) throw error;
    if (claimed.length === 0) return { claimed: false };

    after(async () => {
      try {
        await reportPurchase(request, supabase, user.id, {
          bookingId: booking.bookingId,
          participationId: booking.confirmation.participationId,
          productId: booking.confirmation.productId,
          currency: booking.currency,
          paid,
          sourcePath: body.pagePath,
        });
      } catch (reportError) {
        console.error(
          "[purchase-events] could not report the purchase",
          reportError,
        );
      }
    });

    return { claimed: true, purchase: paid };
  },
});

/**
 * What the checkout charged, or `null` when it charged nothing. A settled
 * booking's Session is complete, and a complete Session states its total, so a
 * missing one is a broken invariant rather than a state to report around.
 *
 * **The Session has to state the booking's currency.** Stripe documents that an
 * Adaptive Pricing Session reports the integration currency, and the total is
 * read as that; a Session answering in the parent's local currency would turn
 * 59 euros into several hundred of something else under a euro label, with
 * nothing to show it. So a mismatch throws, and the booking stays unclaimed.
 */
async function amountPaid(
  checkoutSessionId: string,
  currency: SupportedCurrency,
): Promise<ReportedAmount | null> {
  const { amount_total, currency: sessionCurrency } =
    await stripe.checkout.sessions.retrieve(checkoutSessionId);
  if (amount_total === null) {
    throw new Error(`Checkout Session ${checkoutSessionId} states no total`);
  }
  if (sessionCurrency !== currency) {
    throw new Error(
      `Checkout Session ${checkoutSessionId} states its total in ${String(sessionCurrency)}, not the booking's ${currency}`,
    );
  }
  if (amount_total === 0) return null;
  return reportedAmount(amount_total, currency);
}

/** Report the claimed purchase and the seat's registration, if advertised. */
async function reportPurchase(
  request: Request,
  supabase: AppSupabaseClient,
  customerId: string,
  purchase: {
    bookingId: string;
    participationId: string;
    productId: string;
    currency: SupportedCurrency;
    paid: ReportedAmount | null;
    sourcePath: string;
  },
): Promise<void> {
  const { data: product, error } = await createAdminClient()
    .from("products")
    .select(
      "id, product_type, billing_mode, topic, product_translations(locale, name), product_prices(currency, price_cents)",
    )
    .eq("id", purchase.productId)
    .single();
  if (error) throw error;
  if (!isAdvertisedProduct(product)) return;

  const details = advertisedProductDetails(product, purchase.currency);
  // The signed-in customer's own account, read on their own session — never
  // the participant's.
  const { account } = await readAdProfile(supabase, customerId);
  const { paid, sourcePath } = purchase;

  await Promise.all([
    paid !== null &&
      reportAdConversion(
        request,
        {
          event: "purchase",
          product: purchasedProductDetails(details, paid),
          sourcePath,
          eventId: purchase.bookingId,
        },
        account,
      ),
    reportAdConversion(
      request,
      {
        event: "enrolment",
        outcome: "enrolled",
        product: details,
        sourcePath,
        eventId: purchase.participationId,
      },
      account,
    ),
  ]);
}
