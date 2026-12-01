// @vitest-environment jsdom
//
// jsdom because the held twin waits on the document's cookies and on the
// page's own pagehide and visibilitychange events.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GtmEvent } from "@/lib/gtm-events";
import { BROWSER_ID_WAIT_MS, sendPageEventTwin } from "@/lib/page-events";

/**
 * ============================================================================
 * The server twin of a browser event, and when it leaves.
 * ============================================================================
 *
 * The server report carries Meta's `_fbp` and Reddit's `_rdt_uuid` off the
 * request's cookies, and on a first page the vendor libraries write them a
 * moment after the push. So a twin waits for both — or for the deadline, or
 * for the page being hidden, whichever comes first — unless it is sent for a
 * click that is about to navigate.
 */

const EVENT_ID = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";
const PRODUCT_ID = "8f0c1c55-6b0e-4a43-9d1a-2f4b8c7e9a10";

const PAGE_VIEW: GtmEvent = {
  event: "page_view",
  event_id: EVENT_ID,
  page_path: "/shop",
};

const ECOMMERCE = {
  items: [
    {
      item_id: PRODUCT_ID,
      item_name: "Roblox Studio Club",
      item_category: "roblox_studio",
      quantity: 1,
    },
  ],
} as const;

const mockFetch = vi.fn();

function setCookie(name: string) {
  document.cookie = `${name}=value; path=/`;
}

function clearCookies() {
  for (const name of ["_fbp", "_rdt_uuid"]) {
    document.cookie = `${name}=; path=/; max-age=0`;
  }
}

function sentBodies(): unknown[] {
  return mockFetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", mockFetch);
  clearCookies();
  setVisibility("visible");
});

afterEach(() => {
  // Run out any twin a case left held, so its listeners cannot fire in the next.
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("sendPageEventTwin", () => {
  it("posts the page view's twin with keepalive", () => {
    setCookie("_fbp");
    setCookie("_rdt_uuid");

    sendPageEventTwin(PAGE_VIEW, "/fi/kauppa?utm_source=meta", {
      immediately: false,
    });

    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(
      "/api/page-events",
      expect.objectContaining({ method: "POST", keepalive: true }),
    );
    expect(sentBodies()).toEqual([
      { event: "page_view", eventId: EVENT_ID, pagePath: "/fi/kauppa?utm_source=meta" },
    ]);
  });

  it("waits for both browser ids, then sends", () => {
    sendPageEventTwin(PAGE_VIEW, "/shop", { immediately: false });
    expect(mockFetch).not.toHaveBeenCalled();

    setCookie("_fbp");
    vi.advanceTimersByTime(400);
    expect(mockFetch).not.toHaveBeenCalled();

    setCookie("_rdt_uuid");
    vi.advanceTimersByTime(400);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(BROWSER_ID_WAIT_MS);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  // A browser that blocked a vendor never gets its cookie.
  it("sends without them once the wait runs out", () => {
    sendPageEventTwin(PAGE_VIEW, "/shop", { immediately: false });

    vi.advanceTimersByTime(BROWSER_ID_WAIT_MS - 1);
    expect(mockFetch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("sends as the page is left", () => {
    sendPageEventTwin(PAGE_VIEW, "/shop", { immediately: false });

    window.dispatchEvent(new Event("pagehide"));

    expect(mockFetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(BROWSER_ID_WAIT_MS);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("sends as the page is hidden, and not on becoming visible", () => {
    sendPageEventTwin(PAGE_VIEW, "/shop", { immediately: false });

    document.dispatchEvent(new Event("visibilitychange"));
    expect(mockFetch).not.toHaveBeenCalled();

    setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("sends a click's twin at once, without waiting", () => {
    sendPageEventTwin(
      {
        event: "add_to_cart",
        event_id: EVENT_ID,
        page_path: `/shop/${PRODUCT_ID}`,
        ecommerce: { ...ECOMMERCE, items: [{ ...ECOMMERCE.items[0] }] },
        advertised: true,
      },
      `/shop/${PRODUCT_ID}`,
      { immediately: true },
    );

    expect(sentBodies()).toEqual([
      {
        event: "add_to_cart",
        eventId: EVENT_ID,
        pagePath: `/shop/${PRODUCT_ID}`,
        productId: PRODUCT_ID,
      },
    ]);
  });

  it("sends nothing for a product we do not advertise", () => {
    sendPageEventTwin(
      {
        event: "view_item",
        event_id: EVENT_ID,
        page_path: `/shop/${PRODUCT_ID}`,
        ecommerce: { ...ECOMMERCE, items: [{ ...ECOMMERCE.items[0] }] },
        advertised: false,
      },
      `/shop/${PRODUCT_ID}`,
      { immediately: true },
    );

    expect(mockFetch).not.toHaveBeenCalled();
  });

  // The account, the child added and the enrolment are reported by the routes
  // that commit them.
  it("sends nothing for an event a route reports itself", () => {
    sendPageEventTwin(
      { event: "sign_up", event_id: EVENT_ID, ecommerce: null, page_path: "/register" },
      "/register",
      { immediately: true },
    );

    expect(mockFetch).not.toHaveBeenCalled();
  });

  // A purchase is reported by the route the confirmation page asked before
  // pushing it.
  it("sends nothing for a purchase", () => {
    sendPageEventTwin(
      {
        event: "purchase",
        event_id: EVENT_ID,
        page_path: "/shop/confirmation",
        ecommerce: {
          items: [
            {
              item_id: EVENT_ID,
              item_name: "Roblox Studio Club",
              item_category: "roblox_studio",
              price: 49,
              quantity: 1,
            },
          ],
          value: 49,
          currency: "EUR",
          transaction_id: EVENT_ID,
        },
        advertised: true,
      },
      "/shop/confirmation?session_id=cs_test_abc",
      { immediately: true },
    );

    expect(mockFetch).not.toHaveBeenCalled();
  });
});
