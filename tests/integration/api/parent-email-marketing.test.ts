import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { expectLogged } from "../../helpers/console";

/**
 * A parent's School of Gaming email marketing, read from and written to
 * Klaviyo live from Settings. Pinned: the parent-only gate; that the profile
 * is the one the session's parent is bound to, never one the body names; how
 * Klaviyo's standing becomes the box (subscribed and not suppressed); that a
 * save names the bound profile by its id with the address Klaviyo holds for
 * it, subscribing into the configured list under the settings source and
 * unsubscribing off it; and that an unbound parent, or one whose profile
 * Klaviyo no longer holds, is answered a retryable 503 — the former filed for
 * the profile sync that binds them, the latter unbound, which files them.
 */

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockRead = vi.fn();
const mockSubscribe = vi.fn();
const mockUnsubscribe = vi.fn();
vi.mock("@/lib/klaviyo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/klaviyo")>()),
  readKlaviyoProfile: (...args: unknown[]) => mockRead(...args),
  subscribeKlaviyoProfileById: (...args: unknown[]) => mockSubscribe(...args),
  unsubscribeKlaviyoProfileById: (...args: unknown[]) => mockUnsubscribe(...args),
}));

/** The bindings the service role reads, by parent id. */
const bindings = new Map<string, string>();
interface RpcArgs extends Record<string, unknown> {
  p_customer_ids?: string[];
}
const rpcCalls: [string, RpcArgs][] = [];
/** Whether filing an unbound parent fails. */
let filingFails = false;
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (name: string, args: RpcArgs) => {
      rpcCalls.push([name, args]);
      if (name === "get_klaviyo_profile_links") {
        return {
          data: (args.p_customer_ids ?? [])
            .filter((id) => bindings.has(id))
            .map((id) => ({ customer_id: id, klaviyo_profile_id: bindings.get(id) })),
          error: null,
        };
      }
      if (name === "unbind_klaviyo_profile") return { data: true, error: null };
      if (name === "file_unbound_klaviyo_parents") {
        return filingFails
          ? { data: null, error: new Error("permission denied") }
          : { data: 1, error: null };
      }
      throw new Error(`Unexpected rpc: ${name}`);
    },
  }),
}));

const { GET, PUT } = await import("@/app/api/parent/email-marketing/route");

const PARENT_ID = "6b3f0f8e-2a4d-4c1e-9b7a-5d2e8f13c0a1";
const PARENT_EMAIL = "parent@example.com";
/** The address Klaviyo holds for the bound profile, which can differ from the session's. */
const HELD_EMAIL = "parent-held@example.com";
const KL_ID = "01KLAVIYO";
const LIST = "Y6nRLr";
const URL = "http://localhost:3000/api/parent/email-marketing";

function held(overrides: Record<string, unknown> = {}) {
  return {
    profileId: KL_ID,
    email: HELD_EMAIL,
    externalId: PARENT_ID,
    consent: "SUBSCRIBED",
    suppressed: false,
    source: null,
    ...overrides,
  };
}

function signedInAsParent() {
  mockRequireRole.mockResolvedValue({
    user: { id: PARENT_ID },
    profile: { id: PARENT_ID, role: "customer", email: PARENT_EMAIL },
    supabase: {},
  });
}

function put(body: unknown): Request {
  return new Request(URL, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("KLAVIYO_PRIVATE_API_KEY", "pk_test_settings");
  vi.stubEnv("KLAVIYO_MARKETING_CONSENT_LIST_ID", LIST);
  bindings.clear();
  bindings.set(PARENT_ID, KL_ID);
  rpcCalls.length = 0;
  filingFails = false;
  mockRead.mockResolvedValue(held());
  mockSubscribe.mockResolvedValue(undefined);
  mockUnsubscribe.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/parent/email-marketing", () => {
  it("returns the gate's refusal and asks Klaviyo nothing", async () => {
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));

    const response = await GET(new Request(URL));

    expect(response.status).toBe(403);
    expect(mockRequireRole).toHaveBeenCalledWith(["customer"], expect.anything());
    expect(rpcCalls).toEqual([]);
    expect(mockRead).not.toHaveBeenCalled();
  });

  it("is subscribed when the parent's bound profile is, read by its id", async () => {
    signedInAsParent();

    const response = await GET(new Request(URL));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ subscribed: true });
    expect(rpcCalls).toEqual([["get_klaviyo_profile_links", { p_customer_ids: [PARENT_ID] }]]);
    expect(mockRead).toHaveBeenCalledWith(KL_ID);
  });

  it.each([
    ["never subscribed", held({ consent: "NEVER_SUBSCRIBED" })],
    ["unsubscribed", held({ consent: "UNSUBSCRIBED", suppressed: true })],
    ["subscribed but suppressed", held({ suppressed: true })],
  ])("is not subscribed when %s", async (_label, standing) => {
    signedInAsParent();
    mockRead.mockResolvedValue(standing);

    const response = await GET(new Request(URL));

    expect(await response.json()).toEqual({ subscribed: false });
  });

  it("files a parent not bound yet for the sync that binds them, and answers a retryable 503, asking Klaviyo nothing", async () => {
    signedInAsParent();
    bindings.clear();

    const response = await GET(new Request(URL));

    expect(response.status).toBe(503);
    expect(rpcCalls).toEqual([
      ["get_klaviyo_profile_links", { p_customer_ids: [PARENT_ID] }],
      ["file_unbound_klaviyo_parents", { p_customer_ids: [PARENT_ID] }],
    ]);
    expect(mockRead).not.toHaveBeenCalled();
  });

  it("unbinds a parent whose bound profile Klaviyo no longer holds, and answers 503", async () => {
    signedInAsParent();
    mockRead.mockResolvedValue("missing");

    const response = await GET(new Request(URL));

    expect(response.status).toBe(503);
    expect(rpcCalls).toContainEqual([
      "unbind_klaviyo_profile",
      { p_customer_id: PARENT_ID, p_klaviyo_profile_id: KL_ID },
    ]);
  });

  it("answers a failed Klaviyo read with an error, never a guess", async () => {
    signedInAsParent();
    mockRead.mockRejectedValue(new Error("Klaviyo answered 503"));

    const response = await GET(new Request(URL));

    expect(response.status).toBe(500);
    expectLogged("error", "[/api/parent/email-marketing] unhandled failure: Error: Klaviyo answered 503");
  });
});

describe("PUT /api/parent/email-marketing", () => {
  it("returns the gate's refusal and writes nothing", async () => {
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));

    const response = await PUT(put({ subscribed: true }));

    expect(response.status).toBe(403);
    expect(mockSubscribe).not.toHaveBeenCalled();
    expect(mockUnsubscribe).not.toHaveBeenCalled();
  });

  it("subscribes the bound profile by its id, with the address Klaviyo holds, into the list under the settings source", async () => {
    signedInAsParent();

    const response = await PUT(put({ subscribed: true, email: "someone-else@example.com" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ subscribed: true });
    expect(mockSubscribe).toHaveBeenCalledWith(KL_ID, HELD_EMAIL, {
      listId: LIST,
      customSource: "Sogverse account settings",
    });
    expect(mockUnsubscribe).not.toHaveBeenCalled();
  });

  it("unsubscribes the bound profile by its id, with the address Klaviyo holds, off the list", async () => {
    signedInAsParent();

    const response = await PUT(put({ subscribed: false }));

    expect(await response.json()).toEqual({ subscribed: false });
    expect(mockUnsubscribe).toHaveBeenCalledWith(KL_ID, HELD_EMAIL, LIST);
    expect(mockSubscribe).not.toHaveBeenCalled();
  });

  it.each([
    ["not bound yet", () => bindings.clear(), "file_unbound_klaviyo_parents"],
    [
      "bound to a profile Klaviyo no longer holds",
      () => mockRead.mockResolvedValue("missing"),
      "unbind_klaviyo_profile",
    ],
  ])("answers a parent %s with a retryable 503, filing them and writing nothing", async (_label, arrange, filing) => {
    signedInAsParent();
    arrange();

    const response = await PUT(put({ subscribed: true }));

    expect(response.status).toBe(503);
    expect(rpcCalls.map(([name]) => name)).toContain(filing);
    expect(mockSubscribe).not.toHaveBeenCalled();
    expect(mockUnsubscribe).not.toHaveBeenCalled();
  });

  it("answers a filing that failed with an error, writing nothing", async () => {
    signedInAsParent();
    bindings.clear();
    filingFails = true;

    const response = await PUT(put({ subscribed: true }));

    expect(response.status).toBe(500);
    expect(mockSubscribe).not.toHaveBeenCalled();
    expectLogged("error", "[/api/parent/email-marketing] unhandled failure: Error: permission denied");
  });

  it("refuses a body that is not a standing", async () => {
    signedInAsParent();

    const response = await PUT(put({ subscribed: "yes" }));

    expect(response.status).toBe(400);
    expect(mockSubscribe).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "refuses to write (subscribed: %s) when the list is not configured, asking Klaviyo nothing",
    async (subscribed) => {
      signedInAsParent();
      vi.stubEnv("KLAVIYO_MARKETING_CONSENT_LIST_ID", "");

      const response = await PUT(put({ subscribed }));

      expect(response.status).toBe(500);
      expect(mockRead).not.toHaveBeenCalled();
      expect(mockSubscribe).not.toHaveBeenCalled();
      expect(mockUnsubscribe).not.toHaveBeenCalled();
      expectLogged("error", "unhandled failure: Error: KLAVIYO_MARKETING_CONSENT_LIST_ID is not set");
    },
  );

  it("never logs the address when Klaviyo refuses", async () => {
    signedInAsParent();
    mockSubscribe.mockRejectedValue(new Error("Klaviyo answered 400: invalid"));

    const response = await PUT(put({ subscribed: true }));

    expect(response.status).toBe(500);
    const logged = format(...expectLogged("error", "unhandled failure: Error: Klaviyo answered 400: invalid"));
    expect(logged).not.toContain(PARENT_EMAIL);
    expect(logged).not.toContain(HELD_EMAIL);
  });
});
