// @vitest-environment jsdom
//
// jsdom because the loader's whole job is to install a global and append a
// script element to a real document, and the events read the tab's address.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdUserData } from "@/lib/ad-user-data";
import type { ConsentState } from "@/lib/consent";
import type { AdSession } from "@/lib/gtm";
import type { GtmEvent, GtmProductPageEvent } from "@/lib/gtm-events";
import { expectLogged } from "../../helpers/console";
import { commandValues, isArgumentsObject } from "../../helpers/data-layer";

/**
 * ============================================================================
 * The Tag Manager loader, and the one way a tracked moment leaves the browser.
 * ============================================================================
 *
 * The loader tells the container exactly two things before it can act — the
 * denied-by-default Consent Mode signals, then the visitor's answer — and
 * nothing that fences what its tags may do. Every event is pushed straight
 * into the queue, with Meta's and Reddit's names for the moment beside
 * Google's, and its server twin sent whether or not the container loaded.
 * The one check made at each event is that the page shown carries no token.
 */

const twin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/page-events", () => ({
  sendPageEventTwin: (...args: unknown[]) => twin(...args),
}));

const userData = vi.hoisted(() => ({
  build: vi.fn<() => Promise<AdUserData>>(),
}));
vi.mock("@/lib/ad-user-data", () => ({
  parentAdUserData: () => userData.build(),
}));

type GtmModule = typeof import("@/lib/gtm");

const CONTAINER_ID = "GTM-5WS8TXL4";
const NONCE = "bm9uY2UtZm9yLXRlc3Rz";

const GRANTED_BOTH: ConsentState = {
  analytics: true,
  marketing: true,
  decidedAt: "2026-09-01T08:00:00.000Z",
};

const PARENT = {
  id: "5b6f2a1c-8d4e-4f3a-9b2c-1e0d7a6f5c4b",
  email: "parent@example.test",
  phone: "358401234567",
  first_name: "Marja",
  last_name: "Virtanen",
  home_location_id: null,
};

const USER_DATA: AdUserData = {
  meta: { em: "a".repeat(64) },
  reddit: { email: "b".repeat(64) },
  google: { sha256_email_address: "c".repeat(64) },
};

function session(overrides: Partial<AdSession> = {}): AdSession {
  return {
    containerId: CONTAINER_ID,
    nonce: NONCE,
    consent: GRANTED_BOTH,
    parent: null,
    ...overrides,
  };
}

const PRODUCT_ID = "8f0c1c55-6b0e-4a43-9d1a-2f4b8c7e9a10";

const ECOMMERCE = {
  items: [
    {
      item_id: PRODUCT_ID,
      item_name: "Roblox Studio Club",
      item_category: "roblox_studio",
      price: 49,
      quantity: 1,
    },
  ],
  value: 49,
  currency: "EUR",
} as const;

const VIEW_ITEM: GtmProductPageEvent = {
  event: "view_item",
  ecommerce: { ...ECOMMERCE, items: [{ ...ECOMMERCE.items[0] }] },
  advertised: true,
};

const EVENT_ID = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";

const SIGN_UP = {
  event: "sign_up",
  event_id: EVENT_ID,
  ecommerce: null,
  page_path: "/register",
} as const satisfies GtmEvent;

const RESET = {
  ecommerce: null,
  advertised: null,
  outcome: null,
  meta: null,
  meta_event: null,
  reddit_event: null,
  reddit_custom_event_name: null,
  lead_source: null,
  guide_id: null,
};

const GUIDE_ID = "c4b3a2d1-e5f6-4a7b-8c9d-1e2f3a4b5c6d";

const GUIDE_LEAD = {
  event: "generate_lead",
  event_id: EVENT_ID,
  page_path: "/discover/espoo-clubs",
  lead_source: "guide",
  guide_id: GUIDE_ID,
} as const satisfies GtmEvent;

let gtm: GtmModule;

function queue(): unknown[] {
  return window.dataLayer ?? [];
}

/** Whether a queue entry is an object carrying `key`. */
function hasKey<Key extends string>(
  entry: unknown,
  key: Key,
): entry is Record<Key, unknown> {
  return typeof entry === "object" && entry !== null && key in entry;
}

/** The pushed events, without the commands, resets and start signal. */
function events(): Record<string, unknown>[] {
  return queue().filter(
    (entry): entry is Record<string, unknown> =>
      !isArgumentsObject(entry) &&
      typeof entry === "object" &&
      entry !== null &&
      "event" in entry &&
      entry.event !== "gtm.js",
  );
}

function insertedScripts(): HTMLScriptElement[] {
  return Array.from(
    document.querySelectorAll<HTMLScriptElement>(
      'script[src*="googletagmanager.com"]',
    ),
  );
}

function containerFails() {
  insertedScripts()[0]?.dispatchEvent(new Event("error"));
}

function tabIsOn(url: string) {
  window.history.pushState({}, "", url);
}

/** Let pending promise callbacks run. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(async () => {
  vi.resetModules();
  twin.mockReset();
  userData.build.mockReset();
  userData.build.mockResolvedValue(USER_DATA);
  delete window.dataLayer;
  document.head.innerHTML = "";
  tabIsOn("/shop");
  gtm = await import("@/lib/gtm");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadGtm", () => {
  it("inserts the container once, asynchronously, by its id", () => {
    void gtm.loadGtm(CONTAINER_ID, GRANTED_BOTH, NONCE);
    void gtm.loadGtm(CONTAINER_ID, GRANTED_BOTH, NONCE);

    const scripts = insertedScripts();
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(
      `https://www.googletagmanager.com/gtm.js?id=${CONTAINER_ID}`,
    );
    expect(scripts[0].async).toBe(true);
  });

  // Tag Manager hands its own element's nonce to the inline scripts a Custom
  // HTML tag adds; without it the production CSP blocks them.
  it("gives the container's script element the document's nonce", () => {
    void gtm.loadGtm(CONTAINER_ID, GRANTED_BOTH, NONCE);

    expect(insertedScripts()[0].getAttribute("nonce")).toBe(NONCE);
  });

  it("queues the consent default, then the answer, then the start — and nothing else", () => {
    void gtm.loadGtm(CONTAINER_ID, GRANTED_BOTH, NONCE);

    const [denied, granted, start, ...rest] = queue();
    expect(isArgumentsObject(denied)).toBe(true);
    expect(commandValues(denied)).toEqual([
      "consent",
      "default",
      {
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
        analytics_storage: "denied",
      },
    ]);
    expect(isArgumentsObject(granted)).toBe(true);
    expect(commandValues(granted)).toEqual([
      "consent",
      "update",
      {
        ad_storage: "granted",
        ad_user_data: "granted",
        ad_personalization: "granted",
        analytics_storage: "granted",
      },
    ]);
    expect(start).toMatchObject({ event: "gtm.js" });
    expect(rest).toEqual([]);
  });

  it("queues the consent pair before the script element exists", () => {
    let queuedWhenAppended: unknown[] = [];
    const append = document.head.appendChild.bind(document.head);
    vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
      queuedWhenAppended = [...queue()];
      return append(node);
    });

    void gtm.loadGtm(CONTAINER_ID, GRANTED_BOTH, NONCE);

    expect(queuedWhenAppended).toHaveLength(3);
  });
});

describe("the page an event may be sent from", () => {
  // Every page but a token page: a parent's own pages included.
  it("reports a page view on a private parent page under its internal path", () => {
    tabIsOn("/fi/parent/gamers/0a4e3f21-6c8d-4f0b-9a17-2b5e8c1d4f60");

    expect(gtm.reportPageView(session())).toBe(true);

    expect(events()).toEqual([
      {
        event: "page_view",
        event_id: expect.any(String),
        page_path: "/parent/gamers/0a4e3f21-6c8d-4f0b-9a17-2b5e8c1d4f60",
        meta_event: "PageView",
        reddit_event: "PageVisit",
      },
    ]);
  });

  it.each([
    ["a token page", "/reset-password?token=abc"],
    ["a voice room's share link", "/voice/abc123"],
    ["a sign-in bounce back to a token page", "/login?redirect=/seat-offer%3Ftoken%3Dx"],
    ["a path matching no route", "/not-a-page-we-have"],
  ])("sends nothing from %s — no container, no push, no twin", (_label, url) => {
    tabIsOn(url);

    expect(gtm.reportPageView(session())).toBe(false);
    expect(gtm.pushAdEvent(session(), SIGN_UP)).toBe(false);

    expect(insertedScripts()).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
    expect(twin).not.toHaveBeenCalled();
  });

  it("loads the container on the first event, with the session's nonce", () => {
    gtm.reportPageView(session());

    expect(insertedScripts()).toHaveLength(1);
    expect(insertedScripts()[0].getAttribute("nonce")).toBe(NONCE);
  });
});

describe("what each push carries", () => {
  it("resets every field an event may leave out before each event", () => {
    gtm.pushAdEvent(session(), SIGN_UP);

    const index = queue().findIndex(
      (entry) => hasKey(entry, "event") && entry.event === "sign_up",
    );
    expect(queue()[index - 1]).toEqual(RESET);
  });

  // The container merges every push into one model that keeps the last value
  // it was told, and its advertising triggers skip any event whose model
  // reads `advertised: false`. So this reads the model as the container holds
  // it when the page view arrives: every push so far, merged in order.
  it("lets no unadvertised product view's `advertised: false` reach the page view after it", () => {
    tabIsOn(`/shop/${PRODUCT_ID}`);
    gtm.reportProductView(session(), { ...VIEW_ITEM, advertised: false });
    gtm.reportPageView(session());

    const index = queue().findIndex(
      (entry) => hasKey(entry, "event") && entry.event === "page_view",
    );
    expect(events()[0]).toMatchObject({ event: "view_item", advertised: false });
    const model = queue()
      .slice(0, index + 1)
      .reduce<Record<string, unknown>>(
        (merged, entry) =>
          typeof entry === "object" ? { ...merged, ...entry } : merged,
        {},
      );
    expect(model.event).toBe("page_view");
    expect(model.advertised).toBeNull();
  });

  // The container's model keeps the last value: without the reset, the page
  // view after a guide claim would still read that guide.
  it("clears a lead's source and guide before the event after it", () => {
    gtm.pushAdEvent(session(), GUIDE_LEAD);
    gtm.reportPageView(session());

    const index = queue().findIndex(
      (entry) => hasKey(entry, "event") && entry.event === "page_view",
    );
    expect(queue()[index - 1]).toMatchObject({
      lead_source: null,
      guide_id: null,
      meta: null,
    });
  });

  it("pushes a guide claim with its source and guide for GA4 and as Meta's properties", () => {
    gtm.pushAdEvent(session(), GUIDE_LEAD);

    expect(events()[0]).toEqual({
      ...GUIDE_LEAD,
      meta_event: "Lead",
      reddit_event: "Lead",
      meta: { lead_source: "guide", guide_id: GUIDE_ID },
    });
  });

  it("pushes a newsletter sign-up with Meta's properties naming no guide", () => {
    gtm.pushAdEvent(session(), {
      ...GUIDE_LEAD,
      lead_source: "newsletter",
      guide_id: null,
    });

    expect(events()[0]).toMatchObject({
      lead_source: "newsletter",
      guide_id: null,
      meta: { lead_source: "newsletter" },
    });
    expect(events()[0].meta).not.toHaveProperty("guide_id");
  });

  it.each([
    ["sign_up", SIGN_UP, { meta_event: "Lead", reddit_event: "Lead" }],
    ["generate_lead", GUIDE_LEAD, { meta_event: "Lead", reddit_event: "Lead" }],
    [
      "child_added",
      { ...SIGN_UP, event: "child_added" },
      {
        meta_event: "ChildProfileCreated",
        reddit_event: "Custom",
        reddit_custom_event_name: "ChildProfileCreated",
      },
    ],
    [
      "enrolment",
      {
        event: "enrolment",
        event_id: EVENT_ID,
        outcome: "enrolled",
        ecommerce: VIEW_ITEM.ecommerce,
        advertised: true,
        page_path: `/shop/${PRODUCT_ID}`,
      },
      { meta_event: "CompleteRegistration", reddit_event: "SignUp" },
    ],
    [
      "start_trial",
      {
        event: "start_trial",
        event_id: EVENT_ID,
        ecommerce: VIEW_ITEM.ecommerce,
        advertised: true,
        page_path: `/shop/${PRODUCT_ID}`,
      },
      {
        meta_event: "StartTrial",
        reddit_event: "Custom",
        reddit_custom_event_name: "StartTrial",
      },
    ],
  ] as [string, GtmEvent, Record<string, string>][])(
    "names %s in each vendor's own word",
    (_label, event, names) => {
      gtm.pushAdEvent(session(), event);

      expect(events()[0]).toMatchObject(names);
    },
  );

  // The container's published `CE - start_trial` trigger and its tags read
  // exactly this: the event name, the product as GA4 and Meta take it, and
  // whether it is advertised, with no outcome left over from an enrolment.
  it("pushes a trial booked with its product, Meta's object and no outcome", () => {
    gtm.pushAdEvent(session(), {
      event: "start_trial",
      event_id: EVENT_ID,
      ecommerce: VIEW_ITEM.ecommerce,
      advertised: true,
      page_path: `/shop/${PRODUCT_ID}`,
    });

    expect(events()[0]).toEqual({
      event: "start_trial",
      event_id: EVENT_ID,
      ecommerce: VIEW_ITEM.ecommerce,
      advertised: true,
      page_path: `/shop/${PRODUCT_ID}`,
      meta_event: "StartTrial",
      reddit_event: "Custom",
      reddit_custom_event_name: "StartTrial",
      meta: {
        content_ids: [PRODUCT_ID],
        content_type: "product",
        content_name: "Roblox Studio Club",
        content_category: "roblox_studio",
        value: 49,
        currency: "EUR",
      },
    });
  });

  // The Stripe handoff: every platform's checkout start is the earlier click.
  it("gives begin_checkout no vendor name", () => {
    gtm.pushAdEvent(session(), {
      event: "begin_checkout",
      event_id: EVENT_ID,
      outcome: "sent_to_checkout",
      ecommerce: VIEW_ITEM.ecommerce,
      advertised: true,
      page_path: `/shop/${PRODUCT_ID}`,
    });

    expect(events()[0]).not.toHaveProperty("meta_event");
    expect(events()[0]).not.toHaveProperty("reddit_event");
  });

  it("pushes a product view with the product as Meta's object and the vendors' names", () => {
    tabIsOn(`/fi/kauppa/${PRODUCT_ID}`);

    gtm.reportProductView(session(), VIEW_ITEM);

    expect(events()[0]).toEqual({
      ...VIEW_ITEM,
      event_id: expect.any(String),
      page_path: `/shop/${PRODUCT_ID}`,
      meta_event: "ViewContent",
      reddit_event: "ViewContent",
      meta: {
        content_ids: [PRODUCT_ID],
        content_type: "product",
        content_name: "Roblox Studio Club",
        content_category: "roblox_studio",
        value: 49,
        currency: "EUR",
      },
    });
  });

  it("pushes a purchase as Purchase to both vendors, with Meta's object priced", () => {
    const BOOKING_ID = "55555555-5555-4555-8555-555555555555";
    gtm.pushAdEvent(session(), {
      event: "purchase",
      event_id: BOOKING_ID,
      page_path: "/shop/confirmation",
      ecommerce: {
        ...ECOMMERCE,
        items: [{ ...ECOMMERCE.items[0] }],
        transaction_id: BOOKING_ID,
      },
      advertised: true,
    });

    expect(events()[0]).toMatchObject({
      event: "purchase",
      event_id: BOOKING_ID,
      meta_event: "Purchase",
      reddit_event: "Purchase",
      ecommerce: { transaction_id: BOOKING_ID, value: 49, currency: "EUR" },
      meta: {
        content_ids: [PRODUCT_ID],
        value: 49,
        currency: "EUR",
      },
    });
  });

  it("names the checkout start InitiateCheckout and AddToCart", () => {
    tabIsOn(`/shop/${PRODUCT_ID}`);

    gtm.reportCheckoutStart(session(), { ...VIEW_ITEM, event: "add_to_cart" });

    expect(events()[0]).toMatchObject({
      event: "add_to_cart",
      meta_event: "InitiateCheckout",
      reddit_event: "AddToCart",
    });
  });

  it("mints a fresh id for every page view", () => {
    gtm.reportPageView(session());
    gtm.reportPageView(session());

    const [first, second] = events();
    expect(first.event_id).not.toBe(second.event_id);
  });
});

describe("the server twin", () => {
  it("is handed the pushed event and the raw address, held for the browser ids", () => {
    tabIsOn("/fi/kauppa?utm_source=meta");

    gtm.reportPageView(session());

    expect(twin).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ event: "page_view", page_path: "/shop" }),
      "/fi/kauppa?utm_source=meta",
      { immediately: false },
    );
  });

  it("goes at once for the checkout start, whose click navigates", () => {
    tabIsOn(`/shop/${PRODUCT_ID}`);

    gtm.reportCheckoutStart(session(), { ...VIEW_ITEM, event: "add_to_cart" });

    expect(twin.mock.calls[0][2]).toEqual({ immediately: true });
  });

  // An ad blocker stopping Tag Manager must not stop the server report.
  it("is still sent once the container has been blocked", () => {
    gtm.reportPageView(session());
    containerFails();
    twin.mockClear();

    gtm.reportPageView(session());

    expect(twin).toHaveBeenCalledTimes(1);
    // Nothing goes on being queued for a container that will never drain it.
    expect(events()).toHaveLength(1);
  });

  it("is sent with no container configured, which queues nothing", () => {
    gtm.reportPageView(session({ containerId: null }));

    expect(twin).toHaveBeenCalledTimes(1);
    expect(insertedScripts()).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
  });
});

describe("a parent's user_data", () => {
  it("is pushed once, before the document's first event, which waits for it", async () => {
    let resolve: (value: AdUserData) => void = () => {};
    userData.build.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );

    gtm.reportPageView(session({ parent: PARENT }));
    expect(events()).toEqual([]);

    resolve(USER_DATA);
    await settle();
    gtm.reportPageView(session({ parent: PARENT }));

    const pushed = queue().filter(
      (entry) =>
        !isArgumentsObject(entry) &&
        (hasKey(entry, "user_data") || hasKey(entry, "event_id")),
    );
    expect(pushed).toEqual([
      { user_data: USER_DATA },
      expect.objectContaining({ event: "page_view" }),
      expect.objectContaining({ event: "page_view" }),
    ]);
    expect(userData.build).toHaveBeenCalledTimes(1);
  });

  it("is never built or pushed for an anonymous visitor, who waits for nothing", () => {
    gtm.reportPageView(session());

    expect(userData.build).not.toHaveBeenCalled();
    expect(events()).toHaveLength(1);
    expect(queue().some((entry) => hasKey(entry, "user_data"))).toBe(false);
  });

  it("lets the events through when it cannot be built", async () => {
    userData.build.mockRejectedValue(new Error("no crypto"));

    gtm.reportPageView(session({ parent: PARENT }));
    await settle();

    expect(events()).toHaveLength(1);
    expect(queue().some((entry) => hasKey(entry, "user_data"))).toBe(false);
    expectLogged("error", "[gtm] could not build the parent's user data Error: no crypto");
  });

  it("is not built without a container to read it", () => {
    gtm.reportPageView(session({ containerId: null, parent: PARENT }));

    expect(userData.build).not.toHaveBeenCalled();
  });
});
