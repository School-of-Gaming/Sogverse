import "server-only";
import { redditUserData, type AdAccount } from "@/lib/ad-identity";
import { cookieValueFromHeader, parseConsentCookieHeader } from "@/lib/consent";
import { clientIpFrom } from "@/lib/conversion-request.server";
import {
  isValidRedditPixelId,
  REDDIT_CONVERSION_EVENTS,
  REDDIT_CUSTOM_CONVERSION_EVENTS,
  type PurchasedProductDetails,
  type ReportedEnrolmentOutcome,
  type RedditProductDetails,
} from "@/lib/marketing-events";
import { getOrigin } from "@/lib/url";
import { clickIdFromCookieHeader } from "@/lib/utm";

/**
 * The conversions we report to Reddit from our own servers, through its
 * Conversions API (v3) — the same moments, the same gates and the same
 * promises as Meta's report (`@/lib/meta-conversions.server`), in Reddit's
 * vocabulary. Why the server rather than the pixel, how the browser's own
 * moments arrive here as twins, why a Stripe handoff is not among them, and
 * why a lost report is the safe failure are all reasoned out there and hold
 * here unchanged.
 *
 * **What is sent about a person, exhaustively:** the user agent, the IP address
 * the request arrived from, Reddit's own `_rdt_uuid` (its browser id) and
 * `_rdt_cid` (the click that brought the visitor) cookies if this browser
 * carries them — or, where it has no `_rdt_cid`, the `rdt_cid` our own
 * attribution cookie kept from the ad click (`@/lib/utm`) — and, when the
 * report is about a signed-in parent, a SHA-256 hash of the parent's own
 * account email in Reddit's canonical form and of their account id
 * (`external_id`), both from `@/lib/ad-identity`. Neither the address nor the
 * id itself is ever sent or logged. Every event kind carries them when there is
 * a parent, as Meta's report does; an anonymous visitor's carry none.
 *
 * **No phone number**, although the shared module hashes one in Reddit's form:
 * Reddit's help centre lists a phone number among its match keys, but the
 * Conversions API reference that names the field in the `user` object could
 * not be read to confirm the key, and Reddit refuses a whole event over a
 * field it does not know. It joins the payload once the key is confirmed. No
 * name, no home town, no participation id, and no field of the report carries
 * anything about a child beyond the product named and, on the child-added
 * event, the fact that one was added — not their name, age or account, nor how
 * many there are. The reported page address (`event_source_url`) is the page
 * the parent was on, and a parent's page address can carry a child's record
 * id. This list is the promise the privacy policy makes; a field added here is
 * a policy edit.
 *
 * **What is sent about the conversion** is the product in Reddit's product
 * fields — its id, English name and topic — with its price only on a seat
 * taken, and on a purchase, a paid seat reported beside its sign-up as
 * `PURCHASE`, with the amount Stripe charged at checkout in its place.
 * Reddit's event has no field for our own words, so unlike Meta's
 * report a seat and a queue place are not told apart by an `outcome`; the
 * missing value on a queue place is the only difference Reddit sees. A page
 * view names the page, its query included; a product view and a checkout
 * start name the product with its price.
 *
 * **A lead** — an address left on a landing page's email form — goes out as
 * `LEAD`, the account creation's name, with nothing beside it: Reddit's event
 * has no field for which offer it was, so the landing page in
 * `event_source_url` is all that tells it from an account. The address typed
 * into the form is not sent.
 *
 * **A child added** goes out as Reddit's custom event `ChildProfileCreated`
 * (`tracking_type` `CUSTOM`) beside the parent's hashes, for every child a
 * parent adds — naming, without a price, the product whose sign-up panel the
 * child was added from only when that is an advertised product, otherwise none,
 * as an account creation does. Nothing about the child goes with it.
 *
 * **A trial booked** goes out as Reddit's custom event `StartTrial`, in place
 * of the enrolment's `SIGN_UP`: Reddit has no trial event, and a trial is not
 * the sign-up for the thing itself. The product goes with it as an enrolment's
 * does, valued at nothing.
 *
 * **Gated on the request's own consent cookie**, decided here from the cookie
 * the browser actually sent, so a report for someone who refused is impossible
 * rather than merely unlikely. **It never throws**: every failure is logged and
 * swallowed, so neither the response nor Meta's report can be touched by it.
 */

const REDDIT_API_BASE = "https://ads-api.reddit.com/api/v3";

/** Ten seconds, then give up: nothing is waiting on this call. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * What happened, in our own words — the same moments Meta is told about, with
 * the product already described in Reddit's fields. `sourcePath` is the path
 * the conversion happened on, query included where it has one, stated by the
 * caller and never taken from the request's own URL, as Meta's report says.
 * `eventId` is Reddit's `conversion_id`, its
 * dedup key — the id the browser pushed its own event for the same moment
 * under, untrusted and read by nothing else.
 */
export type RedditConversion =
  | {
      event: "account_created" | "child_added";
      product?: RedditProductDetails;
      sourcePath: string;
      eventId: string;
    }
  | {
      event: "lead";
      sourcePath: string;
      eventId: string;
    }
  | {
      event: "enrolment";
      outcome: ReportedEnrolmentOutcome;
      product: RedditProductDetails;
      sourcePath: string;
      eventId: string;
    }
  | {
      event: "start_trial";
      product: RedditProductDetails;
      sourcePath: string;
      eventId: string;
    }
  | {
      event: "purchase";
      product: PurchasedProductDetails["reddit"];
      sourcePath: string;
      eventId: string;
    }
  | { event: "page_view"; sourcePath: string; eventId: string }
  | {
      event: "product_view" | "checkout_start";
      product: RedditProductDetails;
      sourcePath: string;
      eventId: string;
    };

/**
 * The event's `type`: a standard event is its `tracking_type` alone, and a
 * custom one is `CUSTOM` with its own name beside it.
 */
function eventTypeFor(
  conversion: RedditConversion,
): { tracking_type: string; custom_event_name?: string } {
  switch (conversion.event) {
    case "account_created":
      return { tracking_type: REDDIT_CONVERSION_EVENTS.accountCreated };
    case "lead":
      return { tracking_type: REDDIT_CONVERSION_EVENTS.lead };
    case "child_added":
      return {
        tracking_type: "CUSTOM",
        custom_event_name: REDDIT_CUSTOM_CONVERSION_EVENTS.childAdded,
      };
    case "enrolment":
      return { tracking_type: REDDIT_CONVERSION_EVENTS.enrolment };
    case "start_trial":
      return {
        tracking_type: "CUSTOM",
        custom_event_name: REDDIT_CUSTOM_CONVERSION_EVENTS.startTrial,
      };
    case "purchase":
      return { tracking_type: REDDIT_CONVERSION_EVENTS.purchase };
    case "page_view":
      return { tracking_type: REDDIT_CONVERSION_EVENTS.pageView };
    case "product_view":
      return { tracking_type: REDDIT_CONVERSION_EVENTS.productView };
    case "checkout_start":
      return { tracking_type: REDDIT_CONVERSION_EVENTS.checkoutStart };
  }
}

/**
 * The event's `metadata` product fields. **Only a seat carries a value**: a
 * queue place, an account creation and a child added name the product but drop the price,
 * whatever the caller passed — the same rule, for the same reason, as Meta's
 * report. An account creation that did not start from a product page names
 * none, nor does a child added anywhere but an advertised product's sign-up
 * panel, nor a lead or a page view. A trial booked carries its price, nothing,
 * as the seat it is. A product view and a checkout start
 * carry the price, as the browser's own pushes of them do, and a purchase
 * always carries the amount paid: its type cannot be built without one.
 */
function productMetadataFor(
  conversion: RedditConversion,
): Record<string, unknown> {
  if (conversion.event === "page_view" || conversion.event === "lead") return {};
  const { product } = conversion;
  if (!product) return {};
  const unpriced = { item_count: product.itemCount, products: product.products };
  if (
    conversion.event === "account_created" ||
    conversion.event === "child_added"
  ) {
    return unpriced;
  }
  if (conversion.event === "enrolment" && conversion.outcome === "waitlisted") {
    return unpriced;
  }
  return {
    ...unpriced,
    ...(product.value !== undefined && { value: product.value }),
    ...(product.currency !== undefined && { currency: product.currency }),
  };
}

export async function reportRedditConversion(
  request: Request,
  conversion: RedditConversion,
  account: AdAccount,
): Promise<void> {
  try {
    // The pixel the reports go to, and the switch for them, as Meta's is:
    // unset, or a placeholder, and our servers report nothing to Reddit. Read
    // on the server only, under a name kept from when the browser read it too.
    // Read at call time so a deployment's environment decides.
    const pixelId = process.env.NEXT_PUBLIC_REDDIT_PIXEL_ID;
    const accessToken = process.env.REDDIT_CONVERSIONS_API_ACCESS_TOKEN;
    if (!isValidRedditPixelId(pixelId) || !accessToken) return;

    const cookieHeader = request.headers.get("cookie");
    if (parseConsentCookieHeader(cookieHeader)?.marketing !== true) return;

    const userAgent = request.headers.get("user-agent") ?? undefined;
    const clientIp = clientIpFrom(request.headers);
    // Reddit's own identifiers, if this browser has them — what lets the
    // server event be recognised as the same person the pixel saw. Reddit's
    // click id is the `rdt_cid` its ad appended to the link, unmodified, which
    // its pixel keeps in `_rdt_cid` only if it loaded while that was still in
    // the address bar. Where the pixel's cookie is missing, the `rdt_cid` our
    // own cookie kept from that landing is sent in its place; the pixel's wins
    // where there is one.
    const uuid = cookieValueFromHeader(cookieHeader, "_rdt_uuid");
    const clickId =
      cookieValueFromHeader(cookieHeader, "_rdt_cid") ??
      clickIdFromCookieHeader(cookieHeader, "reddit")?.id;
    // The parent's hashed match keys, the phone left out (see above).
    const { phone_number: _phone, ...accountKeys } =
      await redditUserData(account);

    const event = {
      // Milliseconds, unlike Meta's seconds.
      event_at: Date.now(),
      action_source: "WEBSITE",
      // Built from the TRUSTED origin and a path the caller states, never from
      // the incoming request's URL or a raw Host header.
      event_source_url: `${getOrigin(request)}${conversion.sourcePath}`,
      type: eventTypeFor(conversion),
      ...(clickId && { click_id: clickId }),
      user: {
        ...(userAgent && { user_agent: userAgent }),
        ...(clientIp && { ip_address: clientIp }),
        ...(uuid && { uuid }),
        ...accountKeys,
      },
      metadata: {
        // Shared with the browser's event for the same moment, so a container
        // tag's pixel event and this report are deduplicated into one.
        conversion_id: conversion.eventId,
        ...productMetadataFor(conversion),
      },
    };

    // Present only when configured, and only ever on a preview deployment: it
    // routes the event into Events Manager's event testing view, where it
    // counts towards nothing.
    const testId = process.env.REDDIT_CONVERSIONS_API_TEST_ID;

    const response = await fetch(
      `${REDDIT_API_BASE}/pixels/${pixelId}/conversion_events`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          data: { ...(testId && { test_id: testId }), events: [event] },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      // Reddit's own body, because the status alone does not say which field
      // or which token it refused.
      const body = await response.text().catch(() => "");
      console.error(
        "[reddit-conversions] Reddit refused the event",
        response.status,
        body,
      );
    }
  } catch (error) {
    console.error("[reddit-conversions] could not report the event", error);
  }
}
