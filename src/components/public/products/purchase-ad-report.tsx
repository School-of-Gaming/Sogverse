"use client";

import { useEffect, useRef } from "react";
import { useAdEventPush } from "@/components/consent/google-tag-manager";
import { parseJsonResponse } from "@/lib/api/json-response";
import type { SupportedCurrency } from "@/lib/constants/currency";
import { GTM_EVENTS } from "@/lib/gtm-events";
import {
  gtmEcommerce,
  gtmPurchaseEcommerce,
  isAdvertisedProduct,
} from "@/lib/marketing-events";
import { normalizeExternalPath } from "@/lib/navigation/locale-path";
import {
  purchaseEventResponse,
  type PurchaseEventBody,
  type PurchaseEventResponse,
} from "@/lib/purchase-events.contracts";

/** A product as the purchase and enrolment pushes read it. */
type ReportedProduct = Parameters<typeof gtmEcommerce>[0] &
  Parameters<typeof isAdvertisedProduct>[0];

/**
 * A paid seat's purchase, pushed for the container from the confirmation page
 * once the booking has settled. Renders nothing.
 *
 * **Asks the server first, and pushes only on its yes.** `/api/purchase-events`
 * claims the booking's one report and sends the server's own `Purchase` and
 * registration; only the request that took the claim is answered
 * `claimed: true`, so a reload or a later visit pushes nothing and neither the
 * browser's pixels nor the server report one purchase twice. Asked once per
 * mount, and only while the advertising gate is open.
 *
 * **Two pushes, under the ids the server reported under**: `purchase`, with
 * the booking's id as both its `event_id` and its `transaction_id`, and the
 * seat's `enrolment` under the seat's id, as the sign-up panel pushes a free
 * seat's. Neither sends a server twin: the route has already reported both.
 * The purchase states the amount the route answered — what Stripe charged at
 * checkout, the amount its own report states — while the enrolment describes
 * the product with its listed price. A checkout that charged nothing is
 * answered as no purchase, so it pushes the enrolment alone.
 */
export function PurchaseAdReport({
  checkoutSessionId,
  bookingId,
  participationId,
  currency,
  product,
}: {
  checkoutSessionId: string;
  bookingId: string;
  participationId: string;
  currency: SupportedCurrency;
  product: ReportedProduct;
}) {
  const { isOpen, push } = useAdEventPush();
  const asked = useRef(false);

  useEffect(() => {
    if (!isOpen || asked.current) return;
    asked.current = true;

    const { pathname, search } = window.location;
    void claimPurchase({
      checkoutSessionId,
      pagePath: `${pathname}${search}`,
    }).then((answer) => {
      if (!answer.claimed) return;
      const pagePath = normalizeExternalPath(pathname).pathname;
      const advertised = isAdvertisedProduct(product);

      if (answer.purchase !== null) {
        push({
          event: GTM_EVENTS.purchase,
          event_id: bookingId,
          page_path: pagePath,
          ecommerce: {
            ...gtmPurchaseEcommerce(product, answer.purchase),
            transaction_id: bookingId,
          },
          advertised,
        });
      }
      push({
        event: GTM_EVENTS.enrolment,
        event_id: participationId,
        page_path: pagePath,
        outcome: "enrolled",
        ecommerce: gtmEcommerce(product, { priced: true, currency }),
        advertised,
      });
    });
  }, [isOpen, push, checkoutSessionId, bookingId, participationId, currency, product]);

  return null;
}

const NOT_CLAIMED: PurchaseEventResponse = { claimed: false };

/**
 * Whether this visit claimed the purchase's report, and what was paid. A
 * request that fails — offline, refused, Stripe unreachable — claimed nothing,
 * and nothing is pushed.
 */
async function claimPurchase(
  body: PurchaseEventBody,
): Promise<PurchaseEventResponse> {
  try {
    const response = await fetch("/api/purchase-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) return NOT_CLAIMED;
    return await parseJsonResponse(response, purchaseEventResponse);
  } catch {
    return NOT_CLAIMED;
  }
}
