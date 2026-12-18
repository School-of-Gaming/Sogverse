import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { SITE_HOST, SITE_ORIGIN } from "../../mocks/site-origin";
import {
  metaUserData,
  redditUserData,
  type AdAccount,
} from "@/lib/ad-identity";
import { CONSENT_COOKIE_NAME, serialiseConsent } from "@/lib/consent";
import { advertisedProductDetails } from "@/lib/marketing-events";
import { asObject } from "../../helpers/json";
import { expectLogged } from "../../helpers/console";

/**
 * ============================================================================
 * POST /api/page-events — the server twins of the browser's three moments.
 * ============================================================================
 *
 * Run against the real reporters with only `fetch` stubbed, so what is pinned
 * is end to end: which requests reach Meta and Reddit, under which names, with
 * the browser's id and whose account, and which reach neither. Every refusal
 * answers the same 204 as a report, so each case asserts on what was sent,
 * never on the status alone.
 */

vi.mock("next/server", async (importOriginal) =>
  (await import("../../mocks/next-after")).nextServerWithImmediateAfter(
    importOriginal,
  ),
);

/** The session, as the cookie-bound server client reads it. */
const mockGetClaims = vi.fn();
const mockProfileRead = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getClaims: () => mockGetClaims() },
    from: (table: string) => {
      if (table !== "profiles") throw new Error(`Unexpected table: ${table}`);
      return {
        select: () => ({
          eq: (_column: string, id: string) => ({
            single: () => mockProfileRead(id),
          }),
        }),
      };
    },
  }),
}));

// The product read is its own module's subject; here only what the route asks
// it and does with its answer.
const mockAdvertisedProductFor = vi.fn();
vi.mock("@/lib/advertised-product.server", () => ({
  advertisedProductFor: (...args: unknown[]) =>
    mockAdvertisedProductFor(...args),
}));

import { POST } from "@/app/api/page-events/route";
import { settleAfter } from "../../mocks/next-after";

const META_URL = "https://graph.facebook.com/v25.0/1234567890/events";
const REDDIT_URL =
  "https://ads-api.reddit.com/api/v3/pixels/a2_abc123/conversion_events";

const PRODUCT_ID = "0f8b6c1e-3c2a-4d5e-9f60-7a8b9c0d1e2f";
const PRODUCT = advertisedProductDetails({
  id: PRODUCT_ID,
  topic: "roblox_studio",
  billing_mode: "paid",
  product_translations: [{ locale: "en", name: "Roblox Studio Club" }],
  product_prices: [{ currency: "eur", price_cents: 4900 }],
});

const EVENT_ID = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";
const PARENT_ID = "6f1c2a4e-3b5d-4c7e-8f90-1a2b3c4d5e6f";

/** The signed-in parent, every detail on file. */
const PARENT: AdAccount = {
  id: PARENT_ID,
  email: "parent@x.test",
  phone: "358401234567",
  firstName: "Aino",
  lastName: "Virtanen",
  city: "Espoo",
  countryCode: "FI",
};

/** Finnish shop page, as the address bar holds it, with an ad link's query. */
const SHOP_PAGE = "/fi/kauppa?utm_source=meta&fbclid=abc";
const PRODUCT_PAGE = `/fi/kauppa/${PRODUCT_ID}`;
/** A parent's own page about one of their children, behind sign-in. */
const PARENT_PAGE = `/fi/parent/gamers/${PRODUCT_ID}`;

function consentCookie(marketing: boolean): string {
  const value = encodeURIComponent(
    serialiseConsent({
      analytics: true,
      marketing,
      decidedAt: "2026-09-03T10:15:00.000Z",
    }),
  );
  return `${CONSENT_COOKIE_NAME}=${value}`;
}

function post(
  body: unknown,
  { marketing = true }: { marketing?: boolean } = {},
): Request {
  return new Request(`${SITE_ORIGIN}/api/page-events`, {
    method: "POST",
    headers: {
      host: SITE_HOST,
      "content-type": "application/json",
      "user-agent": "Mozilla/5.0 (test)",
      // A Referer naming another page: the report must never use it.
      referer: `${SITE_ORIGIN}/fi/kauppa`,
      cookie: consentCookie(marketing),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Post a body and wait for the work the route deferred. */
async function send(body: unknown, options?: { marketing?: boolean }) {
  const response = await POST(post(body, options));
  await settleAfter();
  return response;
}

type FetchCall = (input: string, init: RequestInit) => Promise<Response>;
let fetchMock: Mock<FetchCall>;

function eventSentTo(url: string): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([sentUrl]) => sentUrl === url);
  if (!call) throw new Error(`nothing was sent to ${url}`);
  const body = asObject(JSON.parse(String(call[1].body)));
  const events = url === META_URL ? body.data : asObject(body.data).events;
  if (!Array.isArray(events)) throw new Error("the body carried no events");
  return asObject(events[0]);
}

/** Assert both platforms' events name the signed-in parent. */
async function expectParentNamed(): Promise<void> {
  const metaHashes = await metaUserData(PARENT);
  expect(asObject(eventSentTo(META_URL).user_data)).toMatchObject(
    Object.fromEntries(
      Object.entries(metaHashes).map(([key, hash]) => [key, [hash]]),
    ),
  );
  const { email, external_id } = await redditUserData(PARENT);
  expect(asObject(eventSentTo(REDDIT_URL).user)).toMatchObject({
    email,
    external_id,
  });
}

/** Assert neither platform's event names anybody. */
function expectNobodyNamed(): void {
  const metaUser = asObject(eventSentTo(META_URL).user_data);
  for (const key of ["em", "ph", "fn", "ln", "ct", "country", "external_id"]) {
    expect(metaUser).not.toHaveProperty(key);
  }
  const redditUser = asObject(eventSentTo(REDDIT_URL).user);
  expect(redditUser).not.toHaveProperty("email");
  expect(redditUser).not.toHaveProperty("external_id");
}

const anonymous = () => mockGetClaims.mockResolvedValue({ data: null, error: null });
function signedInAs(role: string) {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: PARENT_ID } },
    error: null,
  });
  mockProfileRead.mockResolvedValue({
    data: {
      id: PARENT.id,
      role,
      email: PARENT.email,
      phone: PARENT.phone,
      first_name: PARENT.firstName,
      last_name: PARENT.lastName,
      home_location: { name: PARENT.city, country_code: PARENT.countryCode },
    },
    error: null,
  });
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", "1234567890");
  vi.stubEnv("META_CONVERSIONS_API_ACCESS_TOKEN", "meta-token");
  vi.stubEnv("META_CONVERSIONS_API_TEST_EVENT_CODE", undefined);
  vi.stubEnv("NEXT_PUBLIC_REDDIT_PIXEL_ID", "a2_abc123");
  vi.stubEnv("REDDIT_CONVERSIONS_API_ACCESS_TOKEN", "reddit-token");
  vi.stubEnv("REDDIT_CONVERSIONS_API_TEST_ID", undefined);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_ORIGIN);
  fetchMock = vi
    .fn<FetchCall>()
    .mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  mockGetClaims.mockReset();
  mockProfileRead.mockReset();
  mockAdvertisedProductFor.mockReset().mockResolvedValue(PRODUCT);
  anonymous();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/page-events — the happy paths", () => {
  it("reports an anonymous page view to both platforms under the browser's id, naming nobody", async () => {
    const response = await send({
      event: "page_view",
      eventId: EVENT_ID,
      pagePath: SHOP_PAGE,
    });

    expect(response.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const meta = eventSentTo(META_URL);
    expect(meta.event_name).toBe("PageView");
    expect(meta.event_id).toBe(EVENT_ID);
    // The trusted origin and the page as the address bar showed it, query
    // and all — never the Referer.
    expect(meta.event_source_url).toBe(`${SITE_ORIGIN}${SHOP_PAGE}`);
    expect(meta).not.toHaveProperty("custom_data");

    const reddit = eventSentTo(REDDIT_URL);
    expect(reddit.type).toEqual({ tracking_type: "PAGE_VISIT" });
    expect(reddit.event_source_url).toBe(`${SITE_ORIGIN}${SHOP_PAGE}`);
    expect(asObject(reddit.metadata)).toEqual({ conversion_id: EVENT_ID });

    expectNobodyNamed();
    expect(mockProfileRead).not.toHaveBeenCalled();
  });

  it("keeps any query on the reported page, not only an ad link's", async () => {
    const page = "/fi/kauppa?aihe=minecraft&page=2";

    await send({ event: "page_view", eventId: EVENT_ID, pagePath: page });

    expect(eventSentTo(META_URL).event_source_url).toBe(`${SITE_ORIGIN}${page}`);
    expect(eventSentTo(REDDIT_URL).event_source_url).toBe(`${SITE_ORIGIN}${page}`);
  });

  it("reports a product view with the product read from its row", async () => {
    await send({
      event: "view_item",
      eventId: EVENT_ID,
      pagePath: PRODUCT_PAGE,
      productId: PRODUCT_ID,
    });

    expect(mockAdvertisedProductFor).toHaveBeenCalledWith(PRODUCT_ID);
    const meta = eventSentTo(META_URL);
    expect(meta.event_name).toBe("ViewContent");
    expect(meta.event_id).toBe(EVENT_ID);
    expect(meta.custom_data).toEqual(PRODUCT.meta);

    const reddit = eventSentTo(REDDIT_URL);
    expect(reddit.type).toEqual({ tracking_type: "VIEW_CONTENT" });
    expect(asObject(reddit.metadata)).toEqual({
      conversion_id: EVENT_ID,
      item_count: 1,
      products: PRODUCT.reddit.products,
      value: 49,
      currency: "EUR",
    });
  });

  it("reports a signed-in parent's checkout start with the parent's account", async () => {
    signedInAs("customer");

    await send({
      event: "add_to_cart",
      eventId: EVENT_ID,
      pagePath: PRODUCT_PAGE,
      productId: PRODUCT_ID,
    });

    expect(mockProfileRead).toHaveBeenCalledWith(PARENT_ID);
    const meta = eventSentTo(META_URL);
    expect(meta.event_name).toBe("InitiateCheckout");
    expect(meta.event_id).toBe(EVENT_ID);
    const reddit = eventSentTo(REDDIT_URL);
    expect(reddit.type).toEqual({ tracking_type: "ADD_TO_CART" });
    expect(asObject(reddit.metadata).conversion_id).toBe(EVENT_ID);
    await expectParentNamed();
  });

  it("reports a page view from a parent's own private page, with their account", async () => {
    signedInAs("customer");

    await send({ event: "page_view", eventId: EVENT_ID, pagePath: PARENT_PAGE });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(eventSentTo(META_URL).event_source_url).toBe(
      `${SITE_ORIGIN}${PARENT_PAGE}`,
    );
    await expectParentNamed();
  });
});

describe("POST /api/page-events — every refusal is a silent 204", () => {
  const PAGE_VIEW = { event: "page_view", eventId: EVENT_ID, pagePath: SHOP_PAGE };

  it("reports nothing without marketing consent, signed in or not", async () => {
    const response = await send(PAGE_VIEW, { marketing: false });
    expect(response.status).toBe(204);

    signedInAs("customer");
    await send(PAGE_VIEW, { marketing: false });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["gamer", "admin", "gedu"])(
    "reports nothing for a signed-in %s",
    async (role) => {
      signedInAs(role);

      const response = await send(PAGE_VIEW);

      expect(response.status).toBe(204);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("reports nothing for a session whose role cannot be read", async () => {
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: PARENT_ID } },
      error: null,
    });
    mockProfileRead.mockResolvedValue({ data: null, error: { message: "down" } });

    await send(PAGE_VIEW);
    expect(fetchMock).not.toHaveBeenCalled();
    expectLogged("error", "[page-events] could not report the event { message: 'down' }");

    // Claims that fail to verify are not an anonymous visitor either.
    mockGetClaims.mockResolvedValue({ data: null, error: new Error("bad jwt") });
    await send(PAGE_VIEW);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a token page", "/fi/reset-password?token=secret"],
    ["a voice room's share link", "/fi/voice/abc123"],
    ["a page matching no route", "/fi/nowhere"],
    [
      "a sign-in bounce returning to a token page",
      "/fi/login?redirect=/fi/seat-offer?token=secret",
    ],
    ["an absolute URL", "https://evil.test/fi/kauppa"],
    ["a non-canonical path", "/fi/../kauppa"],
    ["an encoded path", "/fi/reset%2Dpassword"],
    ["a trailing slash", "/fi/kauppa/"],
    ["a fragment", "/fi/kauppa#top"],
  ])("reports nothing for %s", async (_label, pagePath) => {
    signedInAs("customer");

    const response = await send({ ...PAGE_VIEW, pagePath });

    expect(response.status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports nothing for a product we do not advertise", async () => {
    mockAdvertisedProductFor.mockResolvedValue(undefined);

    await send({
      event: "view_item",
      eventId: EVENT_ID,
      pagePath: PRODUCT_PAGE,
      productId: PRODUCT_ID,
    });

    expect(mockAdvertisedProductFor).toHaveBeenCalledWith(PRODUCT_ID);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports nothing for a product other than the one its page names", async () => {
    await send({
      event: "add_to_cart",
      eventId: EVENT_ID,
      pagePath: SHOP_PAGE,
      productId: PRODUCT_ID,
    });

    expect(mockAdvertisedProductFor).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["an event id that is not a UUID", { ...PAGE_VIEW, eventId: "not-a-uuid" }],
    ["an event with no twin", { ...PAGE_VIEW, event: "sign_up" }],
    [
      "a product event with no product",
      { event: "view_item", eventId: EVENT_ID, pagePath: PRODUCT_PAGE },
    ],
    ["a body that is not JSON", "{"],
  ])("answers 204 and reports nothing for %s", async (_label, body) => {
    const response = await send(body);

    expect(response.status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockGetClaims).not.toHaveBeenCalled();
  });
});
