import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createKlaviyoProfileByEmail,
  createKlaviyoProfileEvent,
  findKlaviyoEmailMarketing,
  findKlaviyoProfileByExternalId,
  klaviyoProfileId,
  readKlaviyoProfile,
  subscribeKlaviyoProfileById,
  unsubscribeKlaviyoProfile,
  unsubscribeKlaviyoProfileById,
  updateKlaviyoProfile,
} from "@/lib/klaviyo";

/**
 * The Klaviyo client's reads and its writes by Klaviyo id: reading the source
 * of the consent an address stands on, which Klaviyo keeps as the profile's
 * `custom_method_detail`; the binder's lookups and its create, which answers a
 * held address's 409 with the profile holding it; a profile read and update by
 * id that answer a 404 as missing; and every write about a known person naming
 * the profile by its id.
 */

const KL_ID = klaviyoProfileId.parse("01KLAVIYOPROFILE");

const mockFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function answer(status: number, body: unknown) {
  return new Response(body === null ? "" : JSON.stringify(body), { status });
}

describe("Klaviyo email marketing", () => {
  beforeEach(() => {
    vi.stubEnv("KLAVIYO_PRIVATE_API_KEY", "pk_test");
    vi.stubGlobal("fetch", mockFetch);
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reads the standing consent's custom source from custom_method_detail", async () => {
    mockFetch.mockResolvedValue(
      answer(200, {
        data: [
          {
            id: "kl-1",
            attributes: {
              email: "anna@example.com",
              subscriptions: {
                email: {
                  marketing: {
                    can_receive_email_marketing: true,
                    consent: "SUBSCRIBED",
                    custom_method_detail: "Sogverse account (consent given before the Klaviyo sync)",
                    suppression: [],
                  },
                },
              },
            },
          },
        ],
      }),
    );

    expect(await findKlaviyoEmailMarketing({ email: "anna@example.com" })).toEqual({
      profileId: "kl-1",
      email: "anna@example.com",
      externalId: null,
      consent: "SUBSCRIBED",
      suppressed: false,
      source: "Sogverse account (consent given before the Klaviyo sync)",
    });
  });

  it("reads no source when the consent carries none", async () => {
    mockFetch.mockResolvedValue(
      answer(200, {
        data: [
          {
            id: "kl-2",
            attributes: {
              email: null,
              subscriptions: { email: { marketing: { consent: "NEVER_SUBSCRIBED", custom_method_detail: "" } } },
            },
          },
        ],
      }),
    );
    expect((await findKlaviyoEmailMarketing({ externalId: "x" }))?.source).toBeNull();
  });

  it("finds a profile by its external id, with the external id it carries", async () => {
    mockFetch.mockResolvedValue(
      answer(200, { data: [{ id: "kl-3", attributes: { external_id: "sogverse-id" } }] }),
    );

    expect(await findKlaviyoProfileByExternalId("sogverse-id")).toEqual({
      id: "kl-3",
      externalId: "sogverse-id",
    });
    const [url] = mockFetch.mock.calls[0];
    const params = new URL(url).searchParams;
    expect(decodeURIComponent(params.get("filter") ?? "")).toBe('equals(external_id,"sogverse-id")');
    expect(params.get("fields[profile]")).toBe("external_id");
  });

  it.each([
    ["absent", {}],
    ["null", { external_id: null }],
    ["empty", { external_id: "" }],
  ])("reads no external id when Klaviyo's is %s", async (_, attributes) => {
    mockFetch.mockResolvedValue(answer(200, { data: [{ id: "kl-4", attributes }] }));
    expect(await findKlaviyoProfileByExternalId("x")).toEqual({ id: "kl-4", externalId: null });
  });

  it("finds nothing for an external id Klaviyo does not hold", async () => {
    mockFetch.mockResolvedValue(answer(200, { data: [] }));
    expect(await findKlaviyoProfileByExternalId("nobody")).toBeNull();
  });

  it("creates a profile by its address alone, never with an external id", async () => {
    mockFetch.mockResolvedValue(answer(201, { data: { id: "kl-new", attributes: {} } }));

    expect(await createKlaviyoProfileByEmail("anna@example.com")).toEqual({
      id: "kl-new",
      created: true,
    });
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://a.klaviyo.com/api/profiles");
    expect(JSON.parse(String(init.body))).toEqual({
      data: { type: "profile", attributes: { email: "anna@example.com" } },
    });
  });

  it("answers a held address's 409 with the profile holding it, logging nothing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockFetch.mockResolvedValue(
      answer(409, {
        errors: [
          {
            code: "duplicate_profile",
            title: "Conflict.",
            detail: "A profile already exists with one of these identifiers.",
            meta: { duplicate_profile_id: "kl-held" },
          },
        ],
      }),
    );

    expect(await createKlaviyoProfileByEmail("anna@example.com")).toEqual({
      id: "kl-held",
      created: false,
    });
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("reads a profile by its id, with its address, external id and standing", async () => {
    mockFetch.mockResolvedValue(
      answer(200, {
        data: {
          id: KL_ID,
          attributes: {
            email: "anna@example.com",
            external_id: "sogverse-id",
            subscriptions: { email: { marketing: { consent: "SUBSCRIBED", suppression: [] } } },
          },
        },
      }),
    );

    expect(await readKlaviyoProfile(KL_ID)).toEqual({
      profileId: KL_ID,
      email: "anna@example.com",
      externalId: "sogverse-id",
      consent: "SUBSCRIBED",
      suppressed: false,
      source: null,
    });
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(
      `https://a.klaviyo.com/api/profiles/${KL_ID}?additional-fields[profile]=subscriptions`,
    );
    expect(init.method).toBe("GET");
  });

  it("answers a profile Klaviyo no longer holds as missing, on a read and on an update", async () => {
    mockFetch.mockImplementation(async () => answer(404, { errors: [{ code: "not_found", title: "Not found." }] }));

    expect(await readKlaviyoProfile(KL_ID)).toBe("missing");
    expect(
      await updateKlaviyoProfile(KL_ID, { email: "anna@example.com", externalId: "s", properties: {} }),
    ).toBe("missing");
  });

  it("updates a profile by its id, its address and external id included", async () => {
    mockFetch.mockResolvedValue(answer(200, { data: { id: KL_ID } }));

    expect(
      await updateKlaviyoProfile(KL_ID, {
        email: "anna@example.com",
        externalId: "sogverse-id",
        properties: { sog_env: "staging" },
      }),
    ).toBe("updated");
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://a.klaviyo.com/api/profile-import");
    expect(JSON.parse(String(init.body))).toEqual({
      data: {
        type: "profile",
        id: KL_ID,
        attributes: {
          email: "anna@example.com",
          external_id: "sogverse-id",
          properties: { sog_env: "staging" },
        },
      },
    });
  });

  it("names an event's profile by its id alone", async () => {
    mockFetch.mockResolvedValue(answer(202, null));

    await createKlaviyoProfileEvent(KL_ID, {
      metric: "SV Enrolled",
      uniqueId: "enrolled:1",
      time: "2026-10-01T09:00:00Z",
      properties: {},
    });

    const body = JSON.parse(String(mockFetch.mock.calls[0][1].body));
    expect(body.data.attributes.profile).toEqual({ data: { type: "profile", id: KL_ID } });
  });

  it("subscribes and unsubscribes a profile by its id, with the address it holds", async () => {
    mockFetch.mockResolvedValue(answer(202, null));

    await subscribeKlaviyoProfileById(KL_ID, "anna@example.com", {
      listId: "list-consent",
      customSource: "Sogverse address change",
    });
    await unsubscribeKlaviyoProfileById(KL_ID, "anna@example.com", "list-consent");

    const [subscribe, unsubscribe] = mockFetch.mock.calls.map(([url, init]) => ({
      url,
      body: JSON.parse(String(init.body)),
    }));
    const profile = (consent: string) => ({
      type: "profile",
      id: KL_ID,
      attributes: {
        email: "anna@example.com",
        subscriptions: { email: { marketing: { consent } } },
      },
    });
    const list = { list: { data: { type: "list", id: "list-consent" } } };
    expect(subscribe).toEqual({
      url: "https://a.klaviyo.com/api/profile-subscription-bulk-create-jobs",
      body: {
        data: {
          type: "profile-subscription-bulk-create-job",
          attributes: {
            custom_source: "Sogverse address change",
            profiles: { data: [profile("SUBSCRIBED")] },
          },
          relationships: list,
        },
      },
    });
    expect(unsubscribe).toEqual({
      url: "https://a.klaviyo.com/api/profile-subscription-bulk-delete-jobs",
      body: {
        data: {
          type: "profile-subscription-bulk-delete-job",
          attributes: { profiles: { data: [profile("UNSUBSCRIBED")] } },
          relationships: list,
        },
      },
    });
  });

  it("unsubscribes the address globally: no list named", async () => {
    mockFetch.mockResolvedValue(answer(202, null));

    await unsubscribeKlaviyoProfile("anna@example.com");

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://a.klaviyo.com/api/profile-subscription-bulk-delete-jobs");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      data: {
        type: "profile-subscription-bulk-delete-job",
        attributes: {
          profiles: {
            data: [
              {
                type: "profile",
                attributes: {
                  email: "anna@example.com",
                  subscriptions: { email: { marketing: { consent: "UNSUBSCRIBED" } } },
                },
              },
            ],
          },
        },
      },
    });
  });
});
