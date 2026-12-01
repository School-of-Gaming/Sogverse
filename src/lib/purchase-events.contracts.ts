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
 * reports it, and after which the browser pushes the seat's `enrolment`. Every
 * other answer is `false`, and the browser pushes nothing.
 *
 * `purchase` is the amount Stripe charged at checkout, in major units and an
 * upper-case ISO code — the amount the server's `Purchase` report states, so
 * the browser's `purchase` push states it too. `null` when the checkout charged
 * nothing (a 100% code, or a club bought before it starts), which is no
 * purchase: the browser pushes the enrolment alone.
 */
export const purchaseEventResponse = z.discriminatedUnion("claimed", [
  z.object({ claimed: z.literal(false) }),
  z.object({
    claimed: z.literal(true),
    purchase: z
      .object({ value: z.number().positive(), currency: z.string().length(3) })
      .nullable(),
  }),
]);

export type PurchaseEventResponse = z.infer<typeof purchaseEventResponse>;
