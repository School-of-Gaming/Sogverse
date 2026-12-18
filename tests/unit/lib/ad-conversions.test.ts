import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import {
  CONSENT_COOKIE_NAME,
  serialiseConsent,
} from "@/lib/consent";
import {
  reportAdConversion,
  type AdConversion,
} from "@/lib/ad-conversions.server";
import {
  metaUserData,
  NO_AD_ACCOUNT,
  redditUserData,
  type AdAccount,
} from "@/lib/ad-identity";
import { advertisedProductDetails } from "@/lib/marketing-events";
import { asObject } from "../../helpers/json";
import { expectLogged } from "../../helpers/console";

/**
 * ============================================================================
 * One conversion, every platform: the fan-out the routes call.
 * ============================================================================
 *
 * Run against the real reporters with only `fetch` stubbed, because what is
 * pinned is the hand-off: each platform hears the conversion with the product
 * in its own fields, and one platform failing leaves the other's report
 * untouched. What each report says is its own suite's subject.
 */

const META_URL = "https://graph.facebook.com/v25.0/1234567890/events";
const REDDIT_URL =
  "https://ads-api.reddit.com/api/v3/pixels/a2_abc123/conversion_events";

const PRODUCT = advertisedProductDetails({
  id: "abc-123",
  topic: "roblox_studio",
  billing_mode: "paid",
  product_translations: [{ locale: "en", name: "Roblox Studio Club" }],
  product_prices: [{ currency: "eur", price_cents: 4900 }],
});

/** A parent with every detail, a home location included. */
const PARENT: AdAccount = {
  id: "6f1c2a4e-3b5d-4c7e-8f90-1a2b3c4d5e6f",
  email: "p@x.test",
  phone: "358401234567",
  firstName: "Aino",
  lastName: "Virtanen",
  city: "Espoo",
  countryCode: "FI",
};

function request(): Request {
  const consent = encodeURIComponent(
    serialiseConsent({
      analytics: true,
      marketing: true,
      decidedAt: "2026-09-03T10:15:00.000Z",
    }),
  );
  return new Request(`${SITE_ORIGIN}/api/x`, {
    method: "POST",
    headers: { cookie: `${CONSENT_COOKIE_NAME}=${consent}` },
  });
}

type FetchCall = (input: string, init: RequestInit) => Promise<Response>;
let fetchMock: Mock<FetchCall>;

/** The one event sent to a platform's endpoint. */
function eventSentTo(url: string): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([sentUrl]) => sentUrl === url);
  if (!call) throw new Error(`nothing was sent to ${url}`);
  const body = asObject(JSON.parse(String(call[1].body)));
  const events = url === META_URL ? body.data : asObject(body.data).events;
  if (!Array.isArray(events)) throw new Error("the body carried no events");
  return asObject(events[0]);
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
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reportAdConversion", () => {
  it("tells each platform about the enrolment in its own product fields", async () => {
    await reportAdConversion(
      request(),
      {
        event: "enrolment",
        outcome: "enrolled",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
      },
      PARENT,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const meta = eventSentTo(META_URL);
    expect(meta.event_name).toBe("CompleteRegistration");
    expect(meta.custom_data).toEqual({ outcome: "enrolled", ...PRODUCT.meta });
    const reddit = eventSentTo(REDDIT_URL);
    expect(reddit.type).toEqual({ tracking_type: "SIGN_UP" });
    expect(asObject(reddit.metadata)).toMatchObject({
      products: PRODUCT.reddit.products,
      value: 49,
      currency: "EUR",
    });
  });

  it("tells each platform about a lead, with or without a product", async () => {
    await reportAdConversion(
      request(),
      { event: "account_created", product: PRODUCT, sourcePath: "/register" },
      PARENT,
    );
    expect(eventSentTo(META_URL).event_name).toBe("Lead");
    expect(asObject(eventSentTo(META_URL).custom_data).content_ids).toEqual([
      "abc-123",
    ]);
    expect(eventSentTo(REDDIT_URL).type).toEqual({ tracking_type: "LEAD" });
    expect(asObject(eventSentTo(REDDIT_URL).metadata).products).toEqual(
      PRODUCT.reddit.products,
    );

    fetchMock.mockClear();
    await reportAdConversion(
      request(),
      { event: "account_created", sourcePath: "/register" },
      PARENT,
    );
    expect(eventSentTo(META_URL)).not.toHaveProperty("custom_data");
    expect(asObject(eventSentTo(REDDIT_URL).metadata)).not.toHaveProperty(
      "products",
    );
  });

  // An address left on a landing page goes by the account's name on both
  // platforms; Meta is told which offer it was, Reddit has no field for it.
  it("tells each platform about a landing page's lead, naming its offer to Meta", async () => {
    await reportAdConversion(
      request(),
      {
        event: "lead",
        leadSource: "guide",
        guideId: "c4b3a2d1-e5f6-4a7b-8c9d-1e2f3a4b5c6d",
        sourcePath: "/discover/abc-123",
      },
      NO_AD_ACCOUNT,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const meta = eventSentTo(META_URL);
    expect(meta.event_name).toBe("Lead");
    expect(meta.custom_data).toEqual({
      lead_source: "guide",
      guide_id: "c4b3a2d1-e5f6-4a7b-8c9d-1e2f3a4b5c6d",
    });
    const reddit = eventSentTo(REDDIT_URL);
    expect(reddit.type).toEqual({ tracking_type: "LEAD" });
    expect(Object.keys(asObject(reddit.metadata))).toEqual(["conversion_id"]);

    fetchMock.mockClear();
    await reportAdConversion(
      request(),
      { event: "lead", leadSource: "newsletter", guideId: null, sourcePath: "/discover/abc-123" },
      NO_AD_ACCOUNT,
    );
    expect(eventSentTo(META_URL).custom_data).toEqual({ lead_source: "newsletter" });
  });

  it("tells each platform about a child added, unpriced, under its custom name", async () => {
    await reportAdConversion(
      request(),
      { event: "child_added", product: PRODUCT, sourcePath: "/shop/abc-123" },
      PARENT,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const meta = eventSentTo(META_URL);
    expect(meta.event_name).toBe("ChildProfileCreated");
    const { value: _value, currency: _currency, ...unpricedMeta } = PRODUCT.meta;
    expect(meta.custom_data).toEqual(unpricedMeta);
    const reddit = eventSentTo(REDDIT_URL);
    expect(reddit.type).toEqual({
      tracking_type: "CUSTOM",
      custom_event_name: "ChildProfileCreated",
    });
    const metadata = asObject(reddit.metadata);
    expect(metadata.products).toEqual(PRODUCT.reddit.products);
    expect(metadata).not.toHaveProperty("value");
    expect(metadata).not.toHaveProperty("currency");
  });

  // A trial booked is never the enrolment: StartTrial to Meta, Reddit's custom
  // StartTrial, the product priced as the seat it is.
  it("tells each platform about a trial booked under its trial name, never the enrolment's", async () => {
    await reportAdConversion(
      request(),
      { event: "start_trial", product: PRODUCT, sourcePath: "/shop/abc-123" },
      PARENT,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const meta = eventSentTo(META_URL);
    expect(meta.event_name).toBe("StartTrial");
    expect(meta.custom_data).toEqual(PRODUCT.meta);
    const reddit = eventSentTo(REDDIT_URL);
    expect(reddit.type).toEqual({
      tracking_type: "CUSTOM",
      custom_event_name: "StartTrial",
    });
    expect(asObject(reddit.metadata)).toMatchObject({
      products: PRODUCT.reddit.products,
      value: 49,
      currency: "EUR",
    });
  });

  // The id is each platform's dedup key against the browser's event for the
  // same moment, so both platforms must carry the one the browser pushed.
  it("hands every platform the event id the browser sent", async () => {
    const eventId = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";
    await reportAdConversion(
      request(),
      {
        event: "enrolment",
        outcome: "waitlisted",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
        eventId,
      },
      PARENT,
    );

    expect(eventSentTo(META_URL).event_id).toBe(eventId);
    expect(asObject(eventSentTo(REDDIT_URL).metadata).conversion_id).toBe(
      eventId,
    );
  });

  // A request from a client that sent no id still reports — under one id of
  // our own, the same on both platforms rather than one per platform.
  it("mints one id for every platform when none was sent", async () => {
    await reportAdConversion(
      request(),
      { event: "account_created", sourcePath: "/register" },
      PARENT,
    );

    const metaId = eventSentTo(META_URL).event_id;
    expect(metaId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(asObject(eventSentTo(REDDIT_URL).metadata).conversion_id).toBe(
      metaId,
    );
  });

  // One platform's failure is that platform's lost report, and nothing more.
  it.each([
    ["Reddit", REDDIT_URL, META_URL],
    ["Meta", META_URL, REDDIT_URL],
  ])("still reports to the other platform when %s fails", async (
    label,
    failing,
    healthy,
  ) => {
    fetchMock.mockImplementation((url) =>
      url === failing
        ? Promise.reject(new Error("network down"))
        : Promise.resolve(new Response("{}", { status: 200 })),
    );

    await expect(
      reportAdConversion(
        request(),
        { event: "account_created", sourcePath: "/register" },
        PARENT,
      ),
    ).resolves.toBeUndefined();

    expect(eventSentTo(healthy)).toBeDefined();
    expectLogged(
      "error",
      `[${label.toLowerCase()}-conversions] could not report the event Error: network down`,
    );
  });

  const EVENT_ID = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";
  const EVERY_KIND: [string, AdConversion][] = [
    ["account_created", { event: "account_created", sourcePath: "/register" }],
    ["child_added", { event: "child_added", sourcePath: "/parent" }],
    [
      "lead",
      { event: "lead", leadSource: "newsletter", guideId: null, sourcePath: "/discover/abc-123" },
    ],
    [
      "enrolment",
      {
        event: "enrolment",
        outcome: "enrolled",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
      },
    ],
    ["page_view", { event: "page_view", sourcePath: "/fi/parent", eventId: EVENT_ID }],
    [
      "product_view",
      {
        event: "product_view",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
        eventId: EVENT_ID,
      },
    ],
    [
      "checkout_start",
      {
        event: "checkout_start",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
        eventId: EVENT_ID,
      },
    ],
  ];

  // Every event kind names the parent, by every detail each platform takes.
  it.each(EVERY_KIND)(
    "carries every hashed detail of the parent on a %s",
    async (_label, conversion) => {
      await reportAdConversion(request(), conversion, PARENT);

      const metaHashes = await metaUserData(PARENT);
      expect(Object.keys(metaHashes).sort()).toEqual(
        ["country", "ct", "em", "external_id", "fn", "ln", "ph"],
      );
      expect(asObject(eventSentTo(META_URL).user_data)).toMatchObject(
        Object.fromEntries(
          Object.entries(metaHashes).map(([key, hash]) => [key, [hash]]),
        ),
      );

      const { email, external_id } = await redditUserData(PARENT);
      const redditUser = asObject(eventSentTo(REDDIT_URL).user);
      expect(redditUser).toMatchObject({ email, external_id });
      // Reddit's key for a phone number is unconfirmed, so none is sent.
      expect(redditUser).not.toHaveProperty("phone_number");
    },
  );

  // An anonymous visitor's event names nobody.
  it.each(EVERY_KIND)(
    "carries no account field on a %s with no account",
    async (_label, conversion) => {
      await reportAdConversion(request(), conversion, NO_AD_ACCOUNT);

      expect(eventSentTo(META_URL).user_data).toEqual({});
      expect(eventSentTo(REDDIT_URL).user).toEqual({});
    },
  );

  // Each platform's switch is its own: Reddit unset is Meta unaffected.
  it("reports to Meta alone when Reddit is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_REDDIT_PIXEL_ID", undefined);

    await reportAdConversion(
      request(),
      { event: "account_created", sourcePath: "/register" },
      PARENT,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(META_URL);
  });
});
