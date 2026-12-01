import { getCookie } from "@/lib/cookies";
import { GTM_EVENTS, type GtmEvent } from "@/lib/gtm-events";
import type { PageEventBody } from "@/lib/page-events.contracts";

/**
 * Hand a browser event the app has just pushed to our server, which reports it
 * as that push's Conversions API twin under the same id (`/api/page-events`).
 *
 * Client-safe and React-free. Called by the same function that makes the push,
 * so it is sent whenever the advertising gate holds — **whether or not the
 * container loaded**: a browser that blocked Tag Manager still has its server
 * report arrive. The server re-checks every gate regardless.
 *
 * **Only the browser's three moments have a twin here** — the page view, the
 * product view and the checkout start. The account, the child added and the
 * enrolment are reported by the routes that commit them, and the Stripe
 * handoff by nobody. **A product event goes only for an advertised product**,
 * because the server would refuse any other and the request would be wasted.
 *
 * **Held until the vendors' browser ids exist.** The server report sends Meta's
 * `_fbp` and Reddit's `_rdt_uuid` off this request's cookies, and on a first
 * page those are written by the vendor libraries a moment after the push — so
 * a twin sent at once would leave without them. A held twin goes out once both
 * cookies are set, after `BROWSER_ID_WAIT_MS`, or as the page is being hidden,
 * whichever comes first. `immediately` skips the wait, for a click that is
 * about to navigate.
 *
 * **Fire and forget.** Nothing waits on it and nothing it does can fail the
 * page. `keepalive` is what lets it outlive a navigation.
 *
 * `pagePath` is the raw path and query the address bar held when the push was
 * made, as the server must re-check it.
 */
export function sendPageEventTwin(
  event: GtmEvent,
  pagePath: string,
  { immediately }: { immediately: boolean },
): void {
  const body = twinBodyFor(event, pagePath);
  if (body === null) return;
  if (immediately) {
    post(body);
    return;
  }
  whenBrowserIdsAreSet(() => post(body));
}

/** How long a held twin waits for the vendors' browser ids. */
export const BROWSER_ID_WAIT_MS = 3000;

/** How often a held twin looks for them. */
const BROWSER_ID_POLL_MS = 200;

/** Meta's and Reddit's browser-id cookies, each written by its own library. */
const BROWSER_ID_COOKIES = ["_fbp", "_rdt_uuid"] as const;

function browserIdsAreSet(): boolean {
  return BROWSER_ID_COOKIES.every((name) => getCookie(name) !== undefined);
}

/**
 * Run `send` once both browser ids exist, the wait has run out, or the page is
 * being hidden — the last because a hidden page may never run a timer again,
 * and a twin that is never sent is worse than one sent without the ids.
 */
function whenBrowserIdsAreSet(send: () => void): void {
  if (browserIdsAreSet()) {
    send();
    return;
  }
  let sent = false;
  const finish = () => {
    if (sent) return;
    sent = true;
    clearInterval(poll);
    clearTimeout(deadline);
    window.removeEventListener("pagehide", finish);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    send();
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") finish();
  };
  const poll = setInterval(() => {
    if (browserIdsAreSet()) finish();
  }, BROWSER_ID_POLL_MS);
  const deadline = setTimeout(finish, BROWSER_ID_WAIT_MS);
  window.addEventListener("pagehide", finish);
  document.addEventListener("visibilitychange", onVisibilityChange);
}

function post(body: PageEventBody): void {
  try {
    fetch("/api/page-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // A browser that refuses the request outright has refused a twin, and the
    // push it would have doubled has already gone.
  }
}

function twinBodyFor(event: GtmEvent, pagePath: string): PageEventBody | null {
  switch (event.event) {
    case GTM_EVENTS.pageView:
      return { event: event.event, eventId: event.event_id, pagePath };
    case GTM_EVENTS.productView:
    case GTM_EVENTS.checkoutStart:
      if (!event.advertised) return null;
      return {
        event: event.event,
        eventId: event.event_id,
        pagePath,
        productId: event.ecommerce.items[0].item_id,
      };
    default:
      return null;
  }
}
