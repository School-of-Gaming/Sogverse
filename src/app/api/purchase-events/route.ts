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
  pricedProductDetails,
} from "@/lib/marketing-events";
import {
  purchaseEventBody,
  purchaseEventResponse,
  type PurchaseEventResponse,
} from "@/lib/purchase-events.contracts";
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
 * same two events. Every other request answers `claimed: false`, and neither
 * side reports anything.
 *
 * **Consent is checked before the claim**, on this request's own cookie, so a
 * visit without marketing consent never burns it; the reporters check it again.
 *
 * **Two conversions, under ids derived here**, never taken from the body: the
 * purchase under the booking's id, with the product's price, and the seat's
 * registration — the `enrolment` a free seat is reported as — under the seat's
 * id. A paid seat thereby counts as a registration exactly as a free one does,
 * and additionally as a purchase. A paid product with no price in the
 * booking's currency states no value, and Meta refuses a `Purchase` without
 * one, so it is reported as the registration alone. A product we do not
 * advertise is claimed and reported to nobody.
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
          sourcePath: body.pagePath,
        });
      } catch (reportError) {
        console.error(
          "[purchase-events] could not report the purchase",
          reportError,
        );
      }
    });

    return { claimed: true };
  },
});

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
  const priced = pricedProductDetails(details);
  // The signed-in customer's own account, read on their own session — never
  // the participant's.
  const { account } = await readAdProfile(supabase, customerId);
  const { sourcePath } = purchase;

  await Promise.all([
    priced !== null &&
      reportAdConversion(
        request,
        {
          event: "purchase",
          product: priced,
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
