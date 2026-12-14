import "server-only";
import type Stripe from "stripe";
import { getLocale } from "next-intl/server";
import { stripe } from "@/lib/stripe/client";
import { getPortalConfigurationId } from "@/lib/stripe/portal-configuration";
import { getOrigin } from "@/lib/url";
import { stripeLocaleOrAuto } from "@/lib/constants/locales";

/**
 * Open a Stripe Customer Portal session for a parent and hand back its URL.
 *
 * Every portal a parent is sent to is opened the same way, so the routes that
 * send them only decide which customer and, optionally, which task flow. The
 * caller has already proved the customer is the parent's own: a session for
 * someone else's customer is a full billing-data leak.
 *
 * Throws whatever Stripe throws; the caller answers that as an upstream failure.
 */
export async function createParentPortalSessionUrl(
  request: Request,
  customerId: string,
  /**
   * Where in My SOG the portal's way back lands: the Billing section after
   * billing errands, the top of the page after a cancel, where the cancelled
   * place is.
   */
  returnPath: "/parent" | "/parent#billing",
  flowData?: Stripe.BillingPortal.SessionCreateParams.FlowData,
): Promise<string> {
  const locale = await getLocale();

  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    // Our own configuration (not Stripe's dashboard default), so the portal
    // never offers plan switching for tiers we don't sell.
    configuration: await getPortalConfigurationId(),
    // Back to My SOG. `getOrigin` only trusts known hosts, so a spoofed Host
    // can't redirect elsewhere.
    return_url: `${getOrigin(request)}${returnPath}`,
    // The portal's chrome in the parent's app locale, or Stripe's own browser
    // detection for one it can't render (the Klingon easter egg).
    locale: stripeLocaleOrAuto(locale),
    ...(flowData ? { flow_data: flowData } : {}),
  });

  return session.url;
}
