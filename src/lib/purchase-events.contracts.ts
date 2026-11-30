import { z } from "zod";

/**
 * The wire shape of `POST /api/purchase-events`: the confirmation page a parent
 * lands on after paying, asking whether this visit reports the purchase.
 *
 *   - `checkoutSessionId` — the page's `session_id`, the Checkout Session the
 *     booking records. The route reads the booking by it on the caller's own
 *     session, so someone else's id finds nothing.
 *   - `pagePath` — `location.pathname + location.search` as the address bar
 *     held them, which the reports name as their page, vetted on the server
 *     as the page-event route vets its own.
 *
 * No event id travels: the purchase goes by the booking's id and the seat's
 * registration by the seat's, both read on the server, so the browser's
 * pushes and the server's reports agree without the client being trusted.
 */
export const purchaseEventBody = z.object({
  checkoutSessionId: z.string().min(1).max(255),
  pagePath: z.string().min(1).max(2048),
});

export type PurchaseEventBody = z.infer<typeof purchaseEventBody>;

/**
 * `claimed` is true for exactly one request per booking — the one that
 * reports it, and after which the browser pushes it. Every other answer is
 * `false`, and the browser pushes nothing.
 */
export const purchaseEventResponse = z.object({ claimed: z.boolean() });

export type PurchaseEventResponse = z.infer<typeof purchaseEventResponse>;
