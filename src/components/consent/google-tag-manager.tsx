"use client";

import { useCallback, useMemo } from "react";
import { GTM_EVENTS, type GtmEvent } from "@/lib/gtm-events";
import {
  pushAdEvent,
  reportCheckoutStart,
  reportPageView,
  reportProductView,
} from "@/lib/gtm";
import { gtmEcommerce, isAdvertisedProduct } from "@/lib/marketing-events";
import {
  useAdSession,
  usePixelClickReport,
  usePixelReportPerPage,
} from "./pixel-gates";

/**
 * Google Tag Manager: the container that runs every browser ad tag, loaded on
 * the first page view of a document the gate is open for (`./pixel-gates`),
 * and the page view itself — once per page reached, on every page.
 *
 * Mounted ahead of the page in the layout, so its effect runs before a page's
 * own: a page reached reports its view before anything it shows.
 *
 * An unset `NEXT_PUBLIC_GTM_CONTAINER_ID` means the container is simply off,
 * which is what every environment but production and preview gets; the server
 * twins of the page view still go. The id is a public, non-secret value.
 *
 * Deliberately no `<noscript><iframe>` fallback. A browser loads `<noscript>`
 * content only with scripting off — so its entire audience is visitors who
 * cannot run the consent banner, and every hit it sent would be one nobody
 * agreed to.
 */
export function GoogleTagManager() {
  usePixelReportPerPage(useAdSession(), PAGE, reportPageView);
  return null;
}

/** A page view has nothing to wait for, so its report is always ready. */
const PAGE = {};

/** A product as the two product events read it. */
type ReportedProduct = Parameters<typeof gtmEcommerce>[0] &
  Parameters<typeof isAdvertisedProduct>[0];

/**
 * A product page's view as `view_item`: once per product page reached, once the
 * product has been read, behind the same gate as the page view.
 *
 * **Every product, with `advertised` beside it**: this is analytics' event as
 * well as the advertising tags', and which of them reads which products is
 * decided per tag (`@/lib/gtm-events`).
 */
export function GtmProductView({
  product,
}: {
  /** `null` while the product has not been read yet. */
  product: ReportedProduct | null;
}) {
  const report = useMemo(
    () => productEvent(GTM_EVENTS.productView, product),
    [product],
  );
  usePixelReportPerPage(useAdSession(), report, reportProductView);
  return null;
}

/**
 * A product page's click into the sign-up flow as `add_to_cart`: the function
 * to call from that click. Once per product page reached, pushed inside the
 * click, with its server twin sent at once so the navigation the click starts
 * cannot hold it up or lose it.
 *
 * Call it from the component that stays mounted for the page's whole life, so
 * its once-per-page guard is not reset by a remount.
 */
export function useGtmCheckoutStart(
  product: ReportedProduct | null,
): () => void {
  const report = useMemo(
    () => productEvent(GTM_EVENTS.checkoutStart, product),
    [product],
  );
  return usePixelClickReport(useAdSession(), report, reportCheckoutStart);
}

/**
 * The function a component calls to push an event it has built in full — a
 * registration form's `sign_up`, the sign-up panel's child added, enrolment
 * and Stripe handoff. Pushes nothing while the gate is shut. `isOpen` lets a
 * caller skip preparing a push nothing would take.
 */
export function useAdEventPush(): {
  isOpen: boolean;
  push: (event: GtmEvent) => void;
} {
  const session = useAdSession();
  const push = useCallback(
    (event: GtmEvent) => {
      if (session !== null) pushAdEvent(session, event);
    },
    [session],
  );
  return { isOpen: session !== null, push };
}

/**
 * A product event for `product` — priced, because a view and a click state the
 * price the page shows anyone — or `null` while it is unread.
 */
function productEvent<
  Event extends
    | typeof GTM_EVENTS.productView
    | typeof GTM_EVENTS.checkoutStart,
>(event: Event, product: ReportedProduct | null) {
  return product === null
    ? null
    : {
        event,
        ecommerce: gtmEcommerce(product, { priced: true }),
        advertised: isAdvertisedProduct(product),
      };
}
