import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_COOKIE_NAME } from "@/lib/consent";
import { metaUserData, redditUserData } from "@/lib/ad-identity";
import { asObject } from "../../helpers/json";
import { expectLogged } from "../../helpers/console";
import { attributionCookie } from "../../mocks/attribution-cookie";
import { SITE_HOST, SITE_ORIGIN } from "../../mocks/site-origin";
import { KLAVIYO_REVISION } from "@/lib/klaviyo";
import type { LandingSection } from "@/lib/landing-pages/sections";
import type { PublishedLandingPage } from "@/services/landing-pages/landing-pages.contracts";

/**
 * **A landing page's email form, end to end through the route and the
 * Klaviyo client.** A public form a stranger controls, whose powers are
 * putting whatever address it is handed on the newsletter list and, from a
 * guide section, taking the guide that section names. So what is pinned is
 * the shape of those powers: the section decides what is handed out, a guide
 * is read before Klaviyo hears anything, a new and a known address get the same answer, the UTM
 * values reach Klaviyo only under marketing consent, the two calls are exactly
 * Klaviyo's profile-import and subscribe contracts carrying nothing beyond
 * what the form sends, any Klaviyo refusal or timeout is a generic 502 whose
 * logs never carry the address, and a
 * misconfigured deployment refuses rather than swallowing sign-ups.
 *
 * And every accepted sign-up is a lead to Meta and Reddit, run against the
 * real reporters with only `fetch` stubbed: under the form's id, naming the
 * offer, carrying a signed-in parent's details but never the typed address,
 * refused without marketing consent or for a session that may not be tracked,
 * and never able to fail the sign-up.
 */

vi.mock("next/server", async (importOriginal) =>
  (await import("../../mocks/next-after")).nextServerWithImmediateAfter(importOriginal),
);

/** The session, as the cookie-bound server client reads it: anonymous unless a case says otherwise. */
const mockGetClaims = vi.fn();
const mockProfileRead = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getClaims: () => mockGetClaims() },
    from: (table: string) => {
      if (table !== "profiles") throw new Error(`Unexpected table: ${table}`);
      return {
        select: () => ({ eq: (_column: string, id: string) => ({ single: () => mockProfileRead(id) }) }),
      };
    },
  }),
}));

vi.mock("@/lib/supabase/anon", () => ({ createAnonClient: () => ({}) }));

/** The guide's file rows and the bucket's objects, as the service-role client reads them. */
const mockGuideFiles = vi.fn<(guideId: string) => { data: unknown; error: unknown }>();
const mockDownload = vi.fn<(path: string) => { data: Blob | null; error: { message: string } | null }>();
const mockAdminTables = vi.fn<(table: string) => void>();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      mockAdminTables(table);
      return {
        select: () => ({ eq: (_column: string, guideId: string) => mockGuideFiles(guideId) }),
      };
    },
    storage: {
      from: (bucket: string) => {
        mockAdminTables(`storage:${bucket}`);
        return { download: async (path: string) => mockDownload(path) };
      },
    },
  }),
}));

const mockGetPublishedPage = vi.fn();
vi.mock("@/services/landing-pages/landing-pages.service", () => ({
  LandingPageService: class {
    getPublishedPage(id: string) {
      return mockGetPublishedPage(id);
    }
  },
}));

const { POST } = await import("@/app/api/landing-pages/subscribe/route");
const { settleAfter } = await import("../../mocks/next-after");

const PAGE = "3f1c2a7e-8d4b-4e59-9a61-0b7c5d2e8f13";
const HERO = "9d39dd23-2b00-43f4-a0f5-af63bd58ad67";
const FORM = "5b0a3f0e-1c55-4c43-8d2e-6a7f3f0f2a90";
const CTA = "0b3c6f52-6d0e-4b8e-9f0c-1f4e8e9c1a21";
const GUIDE_SECTION = "7e2d4c1b-3a5f-4b6e-8c9d-0e1f2a3b4c5d";
const GUIDE = "c4b3a2d1-e5f6-4a7b-8c9d-1e2f3a4b5c6d";
const KEY = "pk_test_landing";
const LIST = "Y6nRLr";
/** The profile Klaviyo answers the profile import with, which every later call names. */
const KL_ID = "01KLANDINGPROFILE";

const SECTIONS: LandingSection[] = [
  { id: HERO, type: "hero" },
  { id: FORM, type: "subscribe", background: "default" },
  { id: CTA, type: "cta", background: "default", button: { kind: "internal", path: "/shop" } },
  { id: GUIDE_SECTION, type: "guide", background: "default", guideId: GUIDE },
];

const FI_PATH = `${GUIDE}/fi/0d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4a.pdf`;
const EN_PATH = `${GUIDE}/en/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d.pdf`;
const PDF_BYTES = "%PDF-1.7 the guide";

/** The guide's files: English and Finnish, the Finnish one named with a character a plain header cannot carry. */
const GUIDE_FILES = [
  { locale: "en", storage_path: EN_PATH, file_name: "Parents guide.pdf" },
  { locale: "fi", storage_path: FI_PATH, file_name: "Vanhempien opas ä.pdf" },
];

function livePage(sections: LandingSection[] = SECTIONS): PublishedLandingPage {
  return {
    id: PAGE,
    firstPublishedAt: "2026-10-01T00:00:00Z",
    publishedAt: "2026-10-01T00:00:00Z",
    sections,
    pictures: {},
    versions: [
      { locale: "en", title: "Espoo", summary: "Clubs", slug: "espoo-clubs", sectionTexts: {}, shareTitle: "", shareImageId: null, shareImageAlt: "" },
      { locale: "fi", title: "Espoo", summary: "Kerhot", slug: "espoon-kerhot", sectionTexts: {}, shareTitle: "", shareImageId: null, shareImageAlt: "" },
    ],
  };
}

const VALID = {
  pageId: PAGE,
  sectionId: FORM,
  locale: "fi",
  email: " Aino@Example.com ",
  firstName: " Aino ",
  lastName: " Virtanen ",
  consent: true,
};

const ATTRIBUTION = attributionCookie({ source: "newsletter", campaign: "autumn" });

function consentCookie(marketing: boolean): string {
  const value = encodeURIComponent(
    JSON.stringify({ v: 2, at: "2026-10-01T10:00:00.000Z", analytics: true, marketing }),
  );
  return `${CONSENT_COOKIE_NAME}=${value}`;
}

function request(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/landing-pages/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const mockFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function klaviyoAnswers(...statuses: number[]) {
  for (const status of statuses) {
    mockFetch.mockResolvedValueOnce(
      new Response(status === 202 ? null : JSON.stringify({ data: { type: "profile", id: KL_ID } }), {
        status,
      }),
    );
  }
}

interface SentCall {
  url: string;
  headers: Record<string, string>;
  body: { data: Record<string, unknown> & { attributes: Record<string, unknown> } };
}

/** The calls the route made to Klaviyo, in order. */
function sentToKlaviyo(): SentCall[] {
  return mockFetch.mock.calls.map(([url, init]) => ({
    url,
    headers: Object.fromEntries(new Headers(init.headers)),
    body: JSON.parse(String(init.body)),
  }));
}

/** The profile attributes the profile-import call carried. */
function profileSent(): Record<string, unknown> {
  return sentToKlaviyo()[0].body.data.attributes;
}

beforeEach(() => {
  vi.stubEnv("KLAVIYO_PRIVATE_API_KEY", KEY);
  vi.stubEnv("KLAVIYO_MARKETING_CONSENT_LIST_ID", LIST);
  mockGetPublishedPage.mockReset().mockResolvedValue(livePage());
  mockFetch.mockReset();
  klaviyoAnswers(201, 202);
  vi.stubGlobal("fetch", mockFetch);
  mockGuideFiles.mockReset().mockReturnValue({ data: GUIDE_FILES, error: null });
  mockDownload
    .mockReset()
    .mockImplementation(() => ({ data: new Blob([PDF_BYTES], { type: "application/pdf" }), error: null }));
  mockAdminTables.mockReset();
  mockGetClaims.mockReset().mockResolvedValue({ data: null, error: null });
  mockProfileRead.mockReset();
  // The advertising reports are off unless a case turns them on.
  vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", undefined);
  vi.stubEnv("NEXT_PUBLIC_REDDIT_PIXEL_ID", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/landing-pages/subscribe", () => {
  it("upserts the profile by the address, then subscribes it to the list by the id that answered", async () => {
    const response = await POST(
      request(VALID, { cookie: `${consentCookie(true)}; ${ATTRIBUTION}` }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });

    const [profile, subscribe] = sentToKlaviyo();
    for (const call of [profile, subscribe]) {
      expect(call.headers).toMatchObject({
        authorization: `Klaviyo-API-Key ${KEY}`,
        revision: KLAVIYO_REVISION,
        "content-type": "application/vnd.api+json",
        accept: "application/vnd.api+json",
      });
    }

    expect(profile.url).toBe("https://a.klaviyo.com/api/profile-import");
    expect(profile.body).toEqual({
      data: {
        type: "profile",
        attributes: {
          email: "aino@example.com",
          first_name: "Aino",
          last_name: "Virtanen",
          locale: "fi",
          properties: {
            sog_newsletter_page: PAGE,
            sog_newsletter_utm_source: "newsletter",
            sog_newsletter_utm_medium: "",
            sog_newsletter_utm_campaign: "autumn",
            sog_newsletter_utm_content: "",
            sog_newsletter_utm_term: "",
          },
        },
      },
    });

    expect(subscribe.url).toBe("https://a.klaviyo.com/api/profile-subscription-bulk-create-jobs");
    expect(subscribe.body).toEqual({
      data: {
        type: "profile-subscription-bulk-create-job",
        attributes: {
          custom_source: expect.any(String),
          profiles: {
            data: [
              {
                type: "profile",
                id: KL_ID,
                // Klaviyo requires the address beside the id: the one the
                // profile import just wrote.
                attributes: {
                  email: "aino@example.com",
                  subscriptions: { email: { marketing: { consent: "SUBSCRIBED" } } },
                },
              },
            ],
          },
        },
        relationships: { list: { data: { type: "list", id: LIST } } },
      },
    });
    // A sign-up records no event and reads nothing on the service role.
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockAdminTables).not.toHaveBeenCalled();
  });

  describe("a guide section's claim", () => {
    const CLAIM = { ...VALID, sectionId: GUIDE_SECTION };

    it("subscribes the address, records the claim, then answers with the guide in the page's locale", async () => {
      klaviyoAnswers(202);
      const response = await POST(
        request(CLAIM, { cookie: `${consentCookie(true)}; ${ATTRIBUTION}` }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/pdf");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("content-disposition")).toBe(
        `attachment; filename="Vanhempien opas _.pdf"; filename*=UTF-8''Vanhempien%20opas%20%C3%A4.pdf`,
      );
      expect(await response.text()).toBe(PDF_BYTES);
      expect(mockGuideFiles).toHaveBeenCalledWith(GUIDE);
      expect(mockDownload).toHaveBeenCalledWith(FI_PATH);

      const [profile, subscribe, event] = sentToKlaviyo();
      expect(profile.body.data.attributes).toMatchObject({
        email: "aino@example.com",
        properties: { sog_newsletter_page: PAGE, sog_newsletter_utm_source: "newsletter" },
      });
      expect(subscribe.body.data.relationships).toEqual({
        list: { data: { type: "list", id: LIST } },
      });
      expect(event.url).toBe("https://a.klaviyo.com/api/events");
      expect(event.body).toEqual({
        data: {
          type: "event",
          attributes: {
            properties: { guide_id: GUIDE, page_id: PAGE, locale: "fi" },
            time: expect.any(String),
            unique_id: expect.any(String),
            metric: { data: { type: "metric", attributes: { name: "SV Guide Claimed" } } },
            // The profile the import answered with, named by its id alone.
            profile: { data: { type: "profile", id: KL_ID } },
          },
        },
      });
    });

    it("hands out English where the page's locale has no file", async () => {
      klaviyoAnswers(202);
      mockGuideFiles.mockReturnValue({ data: [GUIDE_FILES[0]], error: null });
      const response = await POST(request(CLAIM));
      expect(response.status).toBe(200);
      expect(mockDownload).toHaveBeenCalledWith(EN_PATH);
    });

    it("records every claim as its own event", async () => {
      klaviyoAnswers(202, 201, 202, 202);
      await POST(request(CLAIM));
      await POST(request(CLAIM));
      const events = sentToKlaviyo().filter((call) => call.url.endsWith("/events"));
      expect(events).toHaveLength(2);
      expect(events[0].body.data.attributes.unique_id).not.toBe(
        events[1].body.data.attributes.unique_id,
      );
    });

    it.each([
      [
        "names no file",
        () => mockGuideFiles.mockReturnValue({ data: [], error: null }),
        `[/api/landing-pages/subscribe] guide ${GUIDE} has no file to hand out`,
      ],
      [
        "names an object the bucket cannot read",
        () => mockDownload.mockImplementation(() => ({ data: null, error: { message: "Object not found" } })),
        `[/api/landing-pages/subscribe] guide ${GUIDE} names ${FI_PATH}, which could not be read: Object not found`,
      ],
    ])("fails, telling Klaviyo nothing, when the guide %s", async (_, arrange, logged) => {
      arrange();
      const response = await POST(request(CLAIM));
      expect(response.status).toBe(500);
      expect(mockFetch).not.toHaveBeenCalled();
      expectLogged("error", logged);
    });

    it("gives the generic 502, and no guide, when Klaviyo refuses the event", async () => {
      klaviyoAnswers(400);
      const response = await POST(request(CLAIM));
      expect(response.status).toBe(502);
      expect(response.headers.get("content-type")).not.toBe("application/pdf");
      expect(mockFetch).toHaveBeenCalledTimes(3);
      expectLogged("error", "Klaviyo API error: /events 400");
      expectLogged("error", `[landing-pages/subscribe] Klaviyo refused the sign-up for page ${PAGE} Error: Klaviyo /events answered 400`);
    });

    it("answers 404, reading no guide, for a guide section the live page no longer holds", async () => {
      mockGetPublishedPage.mockResolvedValue(livePage(SECTIONS.slice(0, 3)));
      const response = await POST(request(CLAIM));
      expect(response.status).toBe(404);
      expect(mockAdminTables).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["absent", { firstName: undefined, lastName: undefined }],
    ["blank", { firstName: "", lastName: "   " }],
  ])("accepts %s names and leaves them out of the profile", async (_, names) => {
    const response = await POST(request({ ...VALID, ...names }));
    expect(response.status).toBe(200);
    const profile = profileSent();
    expect(profile).not.toHaveProperty("first_name");
    expect(profile).not.toHaveProperty("last_name");
  });

  it("sends only the name that was given", async () => {
    await POST(request({ ...VALID, lastName: undefined }));
    expect(profileSent()).toMatchObject({ first_name: "Aino" });
    expect(profileSent()).not.toHaveProperty("last_name");
  });

  it.each([
    ["no consent cookie", { cookie: ATTRIBUTION }],
    ["marketing refused", { cookie: `${consentCookie(false)}; ${ATTRIBUTION}` }],
  ])("sends none of the tag with %s", async (_, headers) => {
    await POST(request(VALID, headers));
    expect(profileSent().properties).toEqual({ sog_newsletter_page: PAGE });
  });

  it("empties a UTM value the shared sanitiser refuses, keeping the others", async () => {
    await POST(
      request(
        VALID,
        {
          cookie: `${consentCookie(true)}; ${attributionCookie({
            source: "=HYPERLINK()",
            medium: "email",
          })}`,
        },
      ),
    );
    expect(profileSent().properties).toMatchObject({
      sog_newsletter_utm_source: "",
      sog_newsletter_utm_medium: "email",
    });
  });

  it("ignores a utm field an old bundle still posts", async () => {
    const response = await POST(
      request(
        { ...VALID, utm: { source: "from-an-old-bundle" } },
        { cookie: consentCookie(true) },
      ),
    );
    expect(response.status).toBe(200);
    // Consented with no cookie tag: five empty parts, never the body's.
    expect(profileSent().properties).toEqual({
      sog_newsletter_page: PAGE,
      sog_newsletter_utm_source: "",
      sog_newsletter_utm_medium: "",
      sog_newsletter_utm_campaign: "",
      sog_newsletter_utm_content: "",
      sog_newsletter_utm_term: "",
    });
  });

  it("answers a known address exactly as a new one", async () => {
    // Klaviyo answers 201 for a new profile and 200 for one it holds.
    klaviyoAnswers(200, 202);
    const first = await POST(request(VALID));
    const second = await POST(request(VALID));
    expect(first.status).toBe(200);
    expect(first.status).toBe(second.status);
    expect(await first.json()).toEqual(await second.json());
  });

  describe("refusals", () => {
    it.each([
      ["no consent", { ...VALID, consent: false }],
      ["consent sent as a string", { ...VALID, consent: "true" }],
      ["not an address", { ...VALID, email: "aino" }],
      ["our internal domain", { ...VALID, email: "aino@gamer.sogverse.internal" }],
      ["a first name over the length cap", { ...VALID, firstName: "A".repeat(101) }],
      ["a last name over the length cap", { ...VALID, lastName: "V".repeat(101) }],
      ["a locale we do not ship", { ...VALID, locale: "de" }],
      ["a page id that is not an id", { ...VALID, pageId: "espoo" }],
      ["an event id that is not a uuid", { ...VALID, eventId: "lead-1" }],
    ])("answers 400 to %s", async (_, body) => {
      const response = await POST(request(body));
      expect(response.status).toBe(400);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each([
      ["a page that is not live", null],
      ["a page without that form", livePage([SECTIONS[0], SECTIONS[2]])],
      [
        "a section of that id that is not a form",
        livePage([SECTIONS[0], { id: FORM, type: "cta", background: "default", button: { kind: "internal", path: "/" } }]),
      ],
    ])("answers 404 to %s", async (_, page) => {
      mockGetPublishedPage.mockResolvedValue(page);
      const response = await POST(request(VALID));
      expect(response.status).toBe(404);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("refuses every sign-up while the key or the list is not configured, saying which", async () => {
      vi.stubEnv("KLAVIYO_PRIVATE_API_KEY", "");
      vi.stubEnv("KLAVIYO_MARKETING_CONSENT_LIST_ID", " ");
      const response = await POST(request(VALID));
      expect(response.status).toBe(503);
      expect(mockFetch).not.toHaveBeenCalled();
      expectLogged("error", "KLAVIYO_PRIVATE_API_KEY, KLAVIYO_MARKETING_CONSENT_LIST_ID");
    });

    it.each([
      ["the profile import", [400], 1],
      ["the subscription", [201, 500], 2],
    ])(
      "gives a generic 502 when Klaviyo refuses %s, and logs only its codes, never the address",
      async (_, statuses, calls) => {
        mockFetch.mockReset();
        for (const status of statuses) {
          mockFetch.mockResolvedValueOnce(
            new Response(
              JSON.stringify(
                status >= 400
                  ? {
                      errors: [
                        {
                          status,
                          code: "invalid",
                          title: "Invalid input.",
                          detail: "aino@example.com is not a valid profile",
                          source: { pointer: "/data/attributes/email" },
                          meta: { email: "aino@example.com" },
                        },
                      ],
                    }
                  : { data: { type: "profile", id: KL_ID } },
              ),
              { status },
            ),
          );
        }
        const response = await POST(request(VALID));
        expect(response.status).toBe(502);
        expect(mockFetch).toHaveBeenCalledTimes(calls);
        const body = await response.json();
        expect(JSON.stringify(body)).not.toContain("aino@example.com");
        expect(JSON.stringify(body)).not.toContain("invalid");

        const logged = [
          expectLogged("error", "Klaviyo API error:"),
          expectLogged("error", `[landing-pages/subscribe] Klaviyo refused the sign-up for page ${PAGE}`),
        ]
          .map((args) => format(...args))
          .join("\n");
        expect(logged).toContain(String(statuses[statuses.length - 1]));
        expect(logged).toContain("invalid: Invalid input.");
        expect(logged.toLowerCase()).not.toContain("aino@example.com");
      },
    );

    it.each([
      ["TimeoutError", "The operation was aborted due to timeout"],
      ["AbortError", "This operation was aborted"],
    ])("gives the generic 502 when a Klaviyo call is aborted (%s)", async (name, message) => {
      mockFetch.mockReset();
      mockFetch.mockRejectedValueOnce(new DOMException(message, name));
      const response = await POST(request(VALID));
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({
        error: "Could not sign you up. Please try again later.",
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
      expectLogged("error", `[landing-pages/subscribe] Klaviyo refused the sign-up for page ${PAGE} DOMException [${name}]: ${message}`);
    });
  });
});

describe("the lead reported to Meta and Reddit", () => {
  const META_URL = "https://graph.facebook.com/v25.0/1234567890/events";
  const REDDIT_URL = "https://ads-api.reddit.com/api/v3/pixels/a2_abc123/conversion_events";
  const EVENT_ID = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";
  const PARENT_ID = "6f1c2a4e-3b5d-4c7e-8f90-1a2b3c4d5e6f";
  const PARENT = {
    id: PARENT_ID,
    email: "parent@x.test",
    phone: "358401234567",
    firstName: "Maija",
    lastName: "Korhonen",
    city: "Espoo",
    countryCode: "FI",
  };

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", "1234567890");
    vi.stubEnv("META_CONVERSIONS_API_ACCESS_TOKEN", "meta-token");
    vi.stubEnv("META_CONVERSIONS_API_TEST_EVENT_CODE", undefined);
    vi.stubEnv("NEXT_PUBLIC_REDDIT_PIXEL_ID", "a2_abc123");
    vi.stubEnv("REDDIT_CONVERSIONS_API_ACCESS_TOKEN", "reddit-token");
    vi.stubEnv("REDDIT_CONVERSIONS_API_TEST_ID", undefined);
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_ORIGIN);
    // Klaviyo's answers are queued; the platforms answer whatever is left.
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
  });

  function signUp(body: Record<string, unknown>, { marketing = true }: { marketing?: boolean } = {}) {
    return request(body, {
      host: SITE_HOST,
      "user-agent": "Mozilla/5.0 (test)",
      cookie: consentCookie(marketing),
    });
  }

  /** Post a sign-up and wait for the work the route deferred. */
  async function send(body: Record<string, unknown>, options?: { marketing?: boolean }) {
    const response = await POST(signUp(body, options));
    await settleAfter();
    return response;
  }

  function sentTo(url: string): string[] {
    return mockFetch.mock.calls.filter(([sent]) => sent === url).map(([, init]) => String(init.body));
  }

  function eventSentTo(url: string): Record<string, unknown> {
    const bodies = sentTo(url);
    if (bodies.length === 0) throw new Error(`nothing was sent to ${url}`);
    const parsed = asObject(JSON.parse(bodies[0]));
    const events = url === META_URL ? parsed.data : asObject(parsed.data).events;
    if (!Array.isArray(events)) throw new Error("the body carried no events");
    return asObject(events[0]);
  }

  it("reports a newsletter sign-up as each platform's lead, under the form's id, from the page's id address", async () => {
    const response = await send({ ...VALID, eventId: EVENT_ID });

    expect(response.status).toBe(200);
    const meta = eventSentTo(META_URL);
    expect(meta).toMatchObject({
      event_name: "Lead",
      event_id: EVENT_ID,
      event_source_url: `${SITE_ORIGIN}/discover/${PAGE}`,
      custom_data: { lead_source: "newsletter" },
    });
    expect(asObject(meta.custom_data)).not.toHaveProperty("guide_id");
    const reddit = eventSentTo(REDDIT_URL);
    expect(reddit).toMatchObject({
      type: { tracking_type: "LEAD" },
      event_source_url: `${SITE_ORIGIN}/discover/${PAGE}`,
      metadata: { conversion_id: EVENT_ID },
    });
  });

  it("reports a guide claim as the same lead, naming the guide to Meta", async () => {
    klaviyoAnswers(202);
    const response = await send({ ...VALID, sectionId: GUIDE_SECTION, eventId: EVENT_ID });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(PDF_BYTES);
    expect(eventSentTo(META_URL)).toMatchObject({
      event_name: "Lead",
      event_id: EVENT_ID,
      custom_data: { lead_source: "guide", guide_id: GUIDE },
    });
    expect(eventSentTo(REDDIT_URL)).toMatchObject({
      type: { tracking_type: "LEAD" },
      metadata: { conversion_id: EVENT_ID },
    });
  });

  // The address typed into the form is not an account, and the privacy
  // policy promises the platforms a signed-in parent's details alone.
  it("never sends the address or the names typed into the form", async () => {
    await send({ ...VALID, eventId: EVENT_ID });

    const metaUser = asObject(eventSentTo(META_URL).user_data);
    for (const key of ["em", "ph", "fn", "ln", "ct", "country", "external_id"]) {
      expect(metaUser).not.toHaveProperty(key);
    }
    const redditUser = asObject(eventSentTo(REDDIT_URL).user);
    expect(redditUser).not.toHaveProperty("email");
    expect(redditUser).not.toHaveProperty("external_id");
    for (const body of [...sentTo(META_URL), ...sentTo(REDDIT_URL)]) {
      expect(body.toLowerCase()).not.toContain("aino");
    }
  });

  it("carries a signed-in parent's own details, not the address they typed", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: PARENT_ID } }, error: null });
    mockProfileRead.mockResolvedValue({
      data: {
        id: PARENT.id,
        role: "customer",
        email: PARENT.email,
        phone: PARENT.phone,
        first_name: PARENT.firstName,
        last_name: PARENT.lastName,
        home_location: { name: PARENT.city, country_code: PARENT.countryCode },
      },
      error: null,
    });

    await send({ ...VALID, eventId: EVENT_ID });

    const metaHashes = await metaUserData(PARENT);
    expect(asObject(eventSentTo(META_URL).user_data)).toMatchObject({ em: [metaHashes.em] });
    const { email } = await redditUserData(PARENT);
    expect(asObject(eventSentTo(REDDIT_URL).user)).toMatchObject({ email });
  });

  it("reports nothing without marketing consent, and the sign-up still succeeds", async () => {
    const response = await send({ ...VALID, eventId: EVENT_ID }, { marketing: false });

    expect(response.status).toBe(200);
    expect(sentTo(META_URL)).toEqual([]);
    expect(sentTo(REDDIT_URL)).toEqual([]);
  });

  it.each(["gamer", "admin", "gedu"])("reports nothing for a signed-in %s", async (role) => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: PARENT_ID } }, error: null });
    mockProfileRead.mockResolvedValue({
      data: { id: PARENT_ID, role, email: "x@x.test", phone: null, first_name: "X", last_name: "Y", home_location: null },
      error: null,
    });

    const response = await send({ ...VALID, eventId: EVENT_ID });

    expect(response.status).toBe(200);
    expect(sentTo(META_URL)).toEqual([]);
    expect(sentTo(REDDIT_URL)).toEqual([]);
  });

  it("reports nothing for a sign-up Klaviyo refused", async () => {
    mockFetch.mockReset();
    klaviyoAnswers(500);
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));

    const response = await send({ ...VALID, eventId: EVENT_ID });

    expect(response.status).toBe(502);
    expect(sentTo(META_URL)).toEqual([]);
    expect(sentTo(REDDIT_URL)).toEqual([]);
    expectLogged("error", "Klaviyo API error: /profile-import 500");
    expectLogged("error", `[landing-pages/subscribe] Klaviyo refused the sign-up for page ${PAGE} Error: Klaviyo /profile-import answered 500`);
  });

  it("keeps the sign-up whole when the session cannot be read, logging it", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: PARENT_ID } }, error: null });
    mockProfileRead.mockResolvedValue({ data: null, error: { message: "down" } });

    const response = await send({ ...VALID, eventId: EVENT_ID });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(sentTo(META_URL)).toEqual([]);
    expectLogged("error", "[landing-pages/subscribe] could not report the lead");
  });

  it("mints an id of its own for a post that sent none", async () => {
    await send(VALID);

    expect(eventSentTo(META_URL).event_id).toEqual(expect.any(String));
    expect(asObject(eventSentTo(REDDIT_URL).metadata).conversion_id).toBe(eventSentTo(META_URL).event_id);
  });
});
