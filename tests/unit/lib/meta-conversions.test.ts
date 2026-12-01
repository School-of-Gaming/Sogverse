import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { SITE_HOST, SITE_ORIGIN } from "../../mocks/site-origin";
import { NO_AD_ACCOUNT, type AdAccount } from "@/lib/ad-identity";
import {
  CONSENT_COOKIE_NAME,
  serialiseConsent,
  type ConsentState,
} from "@/lib/consent";
import type {
  MetaProductDetails,
  PurchasedProductDetails,
} from "@/lib/marketing-events";
import { reportMetaConversion } from "@/lib/meta-conversions.server";
import { UTM_COOKIE_NAME } from "@/lib/utm";
import { asObject } from "../../helpers/json";

/**
 * ============================================================================
 * The Conversions API: what leaves our servers, and what stops it leaving.
 * ============================================================================
 *
 * This is the only place in the app that reports a person's action to an
 * advertiser from the server, so two things are pinned hard and everything else
 * follows from them.
 *
 * **Nothing is sent unless all three hold** — a configured pixel, a configured
 * token, and a request whose own consent cookie says marketing is allowed.
 * Deciding consent here, from the cookie the browser actually sent, is what
 * makes an un-consented report impossible rather than merely unlikely; a
 * client-side gate could slip, and this one cannot.
 *
 * **The body is the privacy policy, in JSON.** The user agent, the IP, Meta's
 * own two cookies, and the parent's email, phone, names, home town, country
 * and account id as SHA-256 hashes — never the values themselves. Nothing
 * about a child. A field appearing here that this file does not assert on is a
 * field nobody promised. An enrolment adds its outcome and the product it was
 * for — facts about the product, asserted whole.
 */

const PIXEL_ID = "1234567890";
const ACCESS_TOKEN = "meta-access-token";

/** Which product an enrolment was for, as the routes build it. */
const PRODUCT: MetaProductDetails = {
  content_ids: ["abc-123"],
  content_type: "product",
  content_name: "Roblox Studio Club",
  content_category: "roblox_studio",
  value: 49,
  currency: "EUR",
};

/** The parent's own account id. */
/** The id the browser pushed its own event for the same moment under. */
const EVENT_ID = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";

const PARENT_ID = "6f1c2a4e-3b5d-4c7e-8f90-1a2b3c4d5e6f";

/** The parent the request acts as, with nothing on file but the two keys. */
const PARENT: AdAccount = {
  ...NO_AD_ACCOUNT,
  id: PARENT_ID,
  email: "parent.example@sogverse.test",
};

/** SHA-256 of `parent.example@sogverse.test`, as lowercase hex. */
const PARENT_EMAIL_SHA256 =
  "b11323795248124001f4b3081ebd908d5bd36d5dad1bc90c1564358aea0a3bd6";

/** SHA-256 of `PARENT_ID`, as lowercase hex — worked out outside the code. */
const PARENT_ID_SHA256 =
  "39bdf0f78b90b6e231792f2f62f58e1b3c8d8396a4e56ed69893d26a65f873d3";

const GRANTED: ConsentState = {
  analytics: true,
  marketing: true,
  decidedAt: "2026-09-03T10:15:00.000Z",
};

function cookieHeaderFor(consent: ConsentState, extra = ""): string {
  const value = encodeURIComponent(serialiseConsent(consent));
  return `${CONSENT_COOKIE_NAME}=${value}${extra}`;
}

/** A request as a route handler would hand it over. */
function request({
  cookie = cookieHeaderFor(GRANTED),
  headers = {},
}: {
  cookie?: string | null;
  headers?: Record<string, string>;
} = {}): Request {
  return new Request(`${SITE_ORIGIN}/api/auth/register`, {
    method: "POST",
    headers: {
      host: SITE_HOST,
      "user-agent": "Mozilla/5.0 (test)",
      ...(cookie === null ? {} : { cookie }),
      ...headers,
    },
  });
}

/**
 * The global under test, typed the way the module calls it — which is what
 * keeps every reader below assertion-free: `mock.calls[0]` is a real tuple
 * rather than a bag of `any` somebody has to promise the shape of.
 */
type FetchCall = (input: string, init: RequestInit) => Promise<Response>;

let fetchMock: Mock<FetchCall>;

/** The one request made, parsed. */
function sentBody(): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls[0];
  return asObject(JSON.parse(String(init.body)));
}

function sentEvent(): Record<string, unknown> {
  const data = sentBody().data;
  if (!Array.isArray(data)) throw new Error("the body carried no event array");
  return asObject(data[0]);
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", PIXEL_ID);
  vi.stubEnv("META_CONVERSIONS_API_ACCESS_TOKEN", ACCESS_TOKEN);
  vi.stubEnv("META_CONVERSIONS_API_TEST_EVENT_CODE", undefined);
  // The trusted origin every `event_source_url` is built off: these requests
  // carry no Vercel host, so the configured site URL is what getOrigin answers.
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_ORIGIN);
  fetchMock = vi
    .fn<FetchCall>()
    .mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reportMetaConversion — the three gates", () => {
  it("sends nothing without a pixel id", async () => {
    vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", undefined);

    await reportMetaConversion(
      request(),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  // The placeholder `.env.local.example` ships. It must read as "off" rather
  // than as a pixel that 400s on every event.
  it("sends nothing for an id that is not digits", async () => {
    vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", "your-meta-pixel-id");

    await reportMetaConversion(
      request(),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing without an access token", async () => {
    vi.stubEnv("META_CONVERSIONS_API_ACCESS_TOKEN", undefined);

    await reportMetaConversion(
      request(),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["no cookie at all", null],
    ["a cookie jar without our answer", "locale=fi; timezone=Europe%2FHelsinki"],
    [
      "an answer that refused marketing",
      cookieHeaderFor({ ...GRANTED, marketing: false }),
    ],
  ])("sends nothing for %s", async (_label, cookie) => {
    await reportMetaConversion(
      request({ cookie }),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("reportMetaConversion — the request", () => {
  it("posts a Lead to the pixel's events endpoint", async () => {
    await reportMetaConversion(
      request({
        headers: {
          "x-forwarded-for": "203.0.113.7, 70.41.3.18",
          "user-agent": "Mozilla/5.0 (test)",
        },
        cookie: `${cookieHeaderFor(GRANTED)}; _fbp=fb.1.123.456; _fbc=fb.1.123.IwAR`,
      }),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      `https://graph.facebook.com/v25.0/${PIXEL_ID}/events`,
    );
    expect(init.method).toBe("POST");

    const body = sentBody();
    expect(body.access_token).toBe(ACCESS_TOKEN);
    expect(body).not.toHaveProperty("test_event_code");

    const event = sentEvent();
    expect(event.event_name).toBe("Lead");
    expect(event.action_source).toBe("website");
    // Built from the trusted origin and the path the caller stated — never from
    // the request's own URL, which is an API route.
    expect(event.event_source_url).toBe(
      `${SITE_ORIGIN}/register`,
    );
    // Shared with the browser's event for the same moment, which is what
    // lets Meta count the two as one conversion.
    expect(event.event_id).toBe(EVENT_ID);
    // Seconds, not milliseconds: Meta rejects a timestamp more than seven days
    // out, and a millisecond value is fifty years out.
    expect(event.event_time).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
    expect(event.event_time).toBeGreaterThan(Math.floor(Date.now() / 1000) - 60);
    // An account creation carries no outcome — it is not an enrolment.
    expect(event).not.toHaveProperty("custom_data");

    // The whole of what identifies a person, and nothing else: the first
    // forwarded address (the client's, not a proxy's), the user agent, Meta's
    // own two cookies read off this request, and the parent's email and
    // account id as hashes.
    expect(event.user_data).toEqual({
      client_user_agent: "Mozilla/5.0 (test)",
      client_ip_address: "203.0.113.7",
      fbp: "fb.1.123.456",
      fbc: "fb.1.123.IwAR",
      em: [PARENT_EMAIL_SHA256],
      external_id: [PARENT_ID_SHA256],
    });
  });

  it("falls back to x-real-ip, and omits the address when there is none", async () => {
    await reportMetaConversion(
      request({ headers: { "x-real-ip": "198.51.100.9" } }),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );
    expect(asObject(sentEvent().user_data).client_ip_address).toBe(
      "198.51.100.9",
    );

    fetchMock.mockClear();
    await reportMetaConversion(
      request(),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );
    expect(sentEvent().user_data).toEqual({
      client_user_agent: "Mozilla/5.0 (test)",
      em: [PARENT_EMAIL_SHA256],
      external_id: [PARENT_ID_SHA256],
    });
  });

  // Meta's normalisation is trim, then lowercase, then SHA-256 as lowercase
  // hex — the expected value is the digest of the normalised address, worked
  // out independently of the code under test.
  it("hashes the email the way Meta normalises it, in an array", async () => {
    await reportMetaConversion(
      request(),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      { ...PARENT, email: "  Parent.Example@Sogverse.TEST \n" },
    );

    expect(asObject(sentEvent().user_data).em).toEqual([PARENT_EMAIL_SHA256]);
  });

  it("never puts the plain email or account id anywhere in the request", async () => {
    await reportMetaConversion(
      request(),
      {
        event: "enrolment",
        outcome: "enrolled",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
        eventId: EVENT_ID,
      },
      PARENT,
    );

    const [url, init] = fetchMock.mock.calls[0];
    const sent = `${url} ${String(init.body)}`.toLowerCase();
    expect(sent).not.toContain("parent.example");
    expect(sent).not.toContain("@sogverse.test");
    expect(sent).not.toContain(PARENT_ID);
    // Nor any fragment of it: the id's longest run of hex is its last group.
    expect(sent).not.toContain("1a2b3c4d5e6f");
    expect(console.error).not.toHaveBeenCalled();
  });

  // Every customer-information parameter the account holds, each normalised
  // the way Meta documents and hashed — the expected digests are of the
  // normalised strings written out by hand, not of anything the code built.
  it("sends every detail of the account, normalised and hashed, in arrays", async () => {
    const sha256 = (value: string) =>
      createHash("sha256").update(value).digest("hex");
    await reportMetaConversion(
      request(),
      { event: "page_view", sourcePath: "/fi/parent", eventId: EVENT_ID },
      {
        id: PARENT_ID,
        email: "parent.example@sogverse.test",
        phone: "358401234567",
        firstName: "Anna-Liisa",
        lastName: "O'Brien",
        city: "Mäntsälä Town",
        countryCode: "FI",
      },
    );

    expect(sentEvent().user_data).toEqual({
      client_user_agent: "Mozilla/5.0 (test)",
      em: [PARENT_EMAIL_SHA256],
      ph: [sha256("358401234567")],
      fn: [sha256("annaliisa")],
      ln: [sha256("obrien")],
      ct: [sha256("mäntsälätown")],
      country: [sha256("fi")],
      external_id: [PARENT_ID_SHA256],
    });

    const sent = String(fetchMock.mock.calls[0][1].body).toLowerCase();
    for (const plain of ["358401234567", "anna", "brien", "mäntsälä", '"fi"']) {
      expect(sent).not.toContain(plain);
    }
  });

  // `external_id` is the hash of the parent's own account id, in an array —
  // the expected value is the digest of the id, computed independently.
  it("sends the account id as a SHA-256 hash under `external_id`", async () => {
    await reportMetaConversion(
      request(),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(asObject(sentEvent().user_data).external_id).toEqual([
      PARENT_ID_SHA256,
    ]);
  });

  // A missing id costs match quality, not the report — and the email hash
  // still goes.
  it.each([
    ["no account id", null],
    ["an empty account id", ""],
    ["a blank account id", "   "],
  ])("sends the report without `external_id` for %s", async (_label, id) => {
    await reportMetaConversion(
      request(),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      { ...PARENT, id },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentEvent().user_data).toEqual({
      client_user_agent: "Mozilla/5.0 (test)",
      em: [PARENT_EMAIL_SHA256],
    });
  });

  // A missing address costs match quality, not the report.
  it.each([
    ["no email", null],
    ["an empty email", ""],
    ["a blank email", "   "],
  ])("sends the report without `em` for %s", async (_label, email) => {
    await reportMetaConversion(
      request(),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      { ...NO_AD_ACCOUNT, email },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentEvent().user_data).toEqual({
      client_user_agent: "Mozilla/5.0 (test)",
    });
  });

  // The names are the campaign's optimisation target, so each outcome's is
  // stated here rather than trusted to the caller. A checkout start is not
  // among them: the browser reports it at the click, and the type cannot say it.
  it.each([
    ["enrolled", "CompleteRegistration"],
    ["waitlisted", "CompleteRegistration"],
  ] as const)("reports %s as %s, with the outcome beside it", async (
    outcome,
    eventName,
  ) => {
    await reportMetaConversion(
      request(),
      {
        event: "enrolment",
        outcome,
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
        eventId: EVENT_ID,
      },
      PARENT,
    );

    const event = sentEvent();
    expect(event.event_name).toBe(eventName);
    expect(event.custom_data).toMatchObject({
      outcome,
      content_ids: PRODUCT.content_ids,
    });
    expect(event.event_source_url).toBe(
      `${SITE_ORIGIN}/shop/abc-123`,
    );
  });

  // A seat taken carries the product exactly as the caller built it, price
  // included.
  it("names the product with its price on an enrolled seat", async () => {
    await reportMetaConversion(
      request(),
      {
        event: "enrolment",
        outcome: "enrolled",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
        eventId: EVENT_ID,
      },
      PARENT,
    );

    expect(sentEvent().custom_data).toEqual({
      outcome: "enrolled",
      ...PRODUCT,
    });
  });

  // A paid seat's purchase: Meta's `Purchase`, which requires the value and
  // the currency, under the booking's id, naming the parent.
  it("reports a purchase as Purchase with its value and currency, under its id, naming the parent", async () => {
    const BOOKING_ID = "55555555-5555-4555-8555-555555555555";
    const priced: PurchasedProductDetails["meta"] = {
      ...PRODUCT,
      value: 49,
      currency: "EUR",
    };

    await reportMetaConversion(
      request(),
      {
        event: "purchase",
        product: priced,
        sourcePath: "/fi/kauppa/vahvistus?session_id=cs_test_abc",
        eventId: BOOKING_ID,
      },
      PARENT,
    );

    const event = sentEvent();
    expect(event.event_name).toBe("Purchase");
    expect(event.event_id).toBe(BOOKING_ID);
    expect(event.event_source_url).toBe(
      `${SITE_ORIGIN}/fi/kauppa/vahvistus?session_id=cs_test_abc`,
    );
    expect(event.custom_data).toEqual({
      content_ids: ["abc-123"],
      content_type: "product",
      content_name: "Roblox Studio Club",
      content_category: "roblox_studio",
      value: 49,
      currency: "EUR",
    });
    expect(asObject(event.user_data)).toMatchObject({
      em: [PARENT_EMAIL_SHA256],
      external_id: [PARENT_ID_SHA256],
    });
  });

  // A queue place is not revenue: the report drops the price whatever the
  // caller passed, and keeps every other product field.
  it("names the product without a value on a waitlisted enrolment", async () => {
    await reportMetaConversion(
      request(),
      {
        event: "enrolment",
        outcome: "waitlisted",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
        eventId: EVENT_ID,
      },
      PARENT,
    );

    expect(sentEvent().custom_data).toEqual({
      outcome: "waitlisted",
      content_ids: ["abc-123"],
      content_type: "product",
      content_name: "Roblox Studio Club",
      content_category: "roblox_studio",
    });
  });

  // A sign-up that started from an advertised product's page names that
  // product, so a dataset filtering on the topic sees the lead — but a new
  // account is not revenue: the report drops the price whatever the caller
  // passed, and keeps every other product field.
  it("names the product without a value on a lead from a product page", async () => {
    await reportMetaConversion(
      request(),
      { event: "account_created", product: PRODUCT, sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    const event = sentEvent();
    expect(event.event_name).toBe("Lead");
    expect(event.custom_data).toEqual({
      content_ids: ["abc-123"],
      content_type: "product",
      content_name: "Roblox Studio Club",
      content_category: "roblox_studio",
    });
    // Still the page the account was created on, not the product's page.
    expect(event.event_source_url).toBe(
      `${SITE_ORIGIN}/register`,
    );
  });

  // A child added from an advertised product's sign-up panel goes out under
  // Meta's custom name, unpriced, on the product's own page, beside the
  // parent's hashes — and with nothing about the child, which the conversion
  // type has no field for.
  it("reports a child added as ChildProfileCreated, unpriced, with the parent's hashes", async () => {
    await reportMetaConversion(
      request(),
      { event: "child_added", product: PRODUCT, sourcePath: "/shop/abc-123", eventId: EVENT_ID },
      PARENT,
    );

    const event = sentEvent();
    expect(event.event_name).toBe("ChildProfileCreated");
    expect(event.event_id).toBe(EVENT_ID);
    expect(event.event_source_url).toBe(`${SITE_ORIGIN}/shop/abc-123`);
    expect(event.custom_data).toEqual({
      content_ids: ["abc-123"],
      content_type: "product",
      content_name: "Roblox Studio Club",
      content_category: "roblox_studio",
    });
    const userData = asObject(event.user_data);
    expect(userData.em).toEqual([PARENT_EMAIL_SHA256]);
    expect(userData.external_id).toEqual([PARENT_ID_SHA256]);
  });

  it("names nothing on a lead that did not start from a product page", async () => {
    await reportMetaConversion(
      request(),
      { event: "account_created", product: undefined, sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(sentEvent()).not.toHaveProperty("custom_data");
  });

  // A child added from the family's own dashboard names no product, and still
  // goes out with the parent's hashes on the dashboard's fixed path.
  it("names nothing on a child added with no product, and still identifies the parent", async () => {
    await reportMetaConversion(
      request(),
      { event: "child_added", product: undefined, sourcePath: "/parent", eventId: EVENT_ID },
      PARENT,
    );

    const event = sentEvent();
    expect(event.event_name).toBe("ChildProfileCreated");
    expect(event.event_source_url).toBe(`${SITE_ORIGIN}/parent`);
    expect(event).not.toHaveProperty("custom_data");
    const userData = asObject(event.user_data);
    expect(userData.em).toEqual([PARENT_EMAIL_SHA256]);
    expect(userData.external_id).toEqual([PARENT_ID_SHA256]);
  });

  it("carries the test event code only when one is configured", async () => {
    vi.stubEnv("META_CONVERSIONS_API_TEST_EVENT_CODE", "TEST12345");

    await reportMetaConversion(
      request(),
      {
        event: "enrolment",
        outcome: "enrolled",
        product: PRODUCT,
        sourcePath: "/shop/abc-123",
        eventId: EVENT_ID,
      },
      PARENT,
    );

    expect(sentBody().test_event_code).toBe("TEST12345");
  });
});

describe("reportMetaConversion — failure", () => {
  it("resolves and logs when Meta refuses the event", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "Invalid token" } }), {
        status: 400,
      }),
    );

    await expect(
      reportMetaConversion(
        request(),
        { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
        PARENT,
      ),
    ).resolves.toBeUndefined();

    // Meta's own body, because the status alone says nothing: an expired token,
    // the wrong pixel and a malformed field all arrive as the same 400.
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("[meta-conversions]"),
      400,
      expect.stringContaining("Invalid token"),
    );
  });

  it("resolves and logs when the call throws", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));

    await expect(
      reportMetaConversion(
        request(),
        { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
        PARENT,
      ),
    ).resolves.toBeUndefined();

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("[meta-conversions]"),
      expect.any(Error),
    );
  });
});

/**
 * The `fbclid` our own attribution cookie kept from the landing, for a parent
 * whose browser has no `_fbc` because the pixel loaded after the click id had
 * left the address bar.
 */
describe("reportMetaConversion — the kept click", () => {
  const FBCLID = "IwZXh0bgNhZW0CMTEAAR2_aem_AeVgoX2Yh5Qx4n7Z-p";
  /** A landing a minute ago, well inside the cookie's 30 days. */
  const LANDED = Date.now() - 60_000;

  function kept(value: string): string {
    return `; ${UTM_COOKIE_NAME}=${encodeURIComponent(value)}`;
  }

  it("builds fbc from the kept fbclid when there is no _fbc", async () => {
    await reportMetaConversion(
      request({
        cookie: cookieHeaderFor(GRANTED, kept(`campaign=c&at=${LANDED}&fbclid=${LANDED}.${FBCLID}`)),
      }),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(asObject(sentEvent().user_data).fbc).toBe(`fb.1.${LANDED}.${FBCLID}`);
  });

  /** The `fbc` sent for a browser carrying this `_fbc`, and this kept click if any. */
  async function fbcSentFor(fbcCookie: string, keptClick?: string): Promise<unknown> {
    await reportMetaConversion(
      request({
        cookie: cookieHeaderFor(
          GRANTED,
          `; _fbc=${fbcCookie}${keptClick === undefined ? "" : kept(`fbclid=${keptClick}`)}`,
        ),
      }),
      { event: "page_view", sourcePath: "/", eventId: EVENT_ID },
      PARENT,
    );
    return asObject(sentEvent().user_data).fbc;
  }

  it("sends the pixel's own _fbc when there is no kept click", async () => {
    expect(await fbcSentFor("fb.1.123.IwAR")).toBe("fb.1.123.IwAR");
  });

  it("sends the kept click when it is newer than the pixel's _fbc", async () => {
    expect(await fbcSentFor(`fb.1.${LANDED - 1}.IwAR_old`, `${LANDED}.${FBCLID}`)).toBe(
      `fb.1.${LANDED}.${FBCLID}`,
    );
  });

  it("sends the pixel's _fbc exactly as it stands when it is newer", async () => {
    expect(await fbcSentFor(`fb.2.${LANDED + 1}.IwAR_new`, `${LANDED}.${FBCLID}`)).toBe(
      `fb.2.${LANDED + 1}.IwAR_new`,
    );
  });

  it("sends the pixel's _fbc when it records the same moment", async () => {
    expect(await fbcSentFor(`fb.2.${LANDED}.${FBCLID}`, `${LANDED}.${FBCLID}`)).toBe(
      `fb.2.${LANDED}.${FBCLID}`,
    );
  });

  it("sends the pixel's _fbc for the same click whatever the browser's clock says", async () => {
    expect(await fbcSentFor(`fb.1.${LANDED - 5000}.${FBCLID}`, `${LANDED}.${FBCLID}`)).toBe(
      `fb.1.${LANDED - 5000}.${FBCLID}`,
    );
  });

  it("sends the kept click over an _fbc with no readable creation time", async () => {
    expect(await fbcSentFor("garbage", `${LANDED}.${FBCLID}`)).toBe(
      `fb.1.${LANDED}.${FBCLID}`,
    );
  });

  it("sends an _fbc with no readable creation time as it is when nothing was kept", async () => {
    expect(await fbcSentFor("garbage")).toBe("garbage");
  });

  it("never sends Reddit's kept click id to Meta", async () => {
    await reportMetaConversion(
      request({ cookie: cookieHeaderFor(GRANTED, kept(`rdt_cid=${LANDED}.reddit_1`)) }),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(asObject(sentEvent().user_data)).not.toHaveProperty("fbc");
    expect(JSON.stringify(sentBody())).not.toContain("reddit_1");
  });

  it("sends nothing at all without marketing consent, kept click or not", async () => {
    await reportMetaConversion(
      request({
        cookie: cookieHeaderFor(
          { ...GRANTED, marketing: false },
          kept(`fbclid=${LANDED}.${FBCLID}`),
        ),
      }),
      { event: "account_created", sourcePath: "/register", eventId: EVENT_ID },
      PARENT,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
