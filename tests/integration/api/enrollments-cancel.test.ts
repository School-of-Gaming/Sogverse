import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { SITE_ORIGIN } from "../../mocks/site-origin";

process.env.STRIPE_SECRET_KEY = "sk_test_cancel_enrolment";
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

// A parent cancelling a seat. What is worth pinning: the RPC is called on the
// caller's own client with only what the body names, a seat with a live
// subscription is answered with a portal session deep-linked to that one
// subscription's cancel flow on the subscription's own customer, and every
// refusal is a 200 carrying its kind rather than a status a prober could read.

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

vi.mock("@/lib/stripe/portal-configuration", () => ({
  getPortalConfigurationId: vi.fn(async () => "bpc_test"),
}));

vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(async () => "fi"),
}));

const mockPortalCreate = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    billingPortal = {
      sessions: { create: (...args: unknown[]) => mockPortalCreate(...args) },
    };
  },
}));

import { POST } from "@/app/api/enrollments/cancel/route";

const CUSTOMER_ID = "11111111-1111-1111-1111-111111111111";
const PRODUCT_ID = "22222222-2222-2222-2222-222222222222";
const ENROLLMENT_ID = "44444444-4444-4444-4444-444444444444";

const mockRpc = vi.fn();

function cancelRequest(
  body: unknown,
  { rawBody }: { rawBody?: string } = {},
): Request {
  return new Request("http://localhost:3000/api/enrollments/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody ?? JSON.stringify(body),
  });
}

function mockAuthenticatedCustomer() {
  mockRequireRole.mockResolvedValue({
    user: { id: CUSTOMER_ID },
    profile: { id: CUSTOMER_ID, role: "customer" },
    supabase: { rpc: mockRpc },
  });
}

function mockForbidden() {
  mockRequireRole.mockImplementation(
    (_role: string, options?: { forbiddenMessage?: string }) =>
      Promise.resolve(
        NextResponse.json(
          { error: options?.forbiddenMessage ?? "Forbidden" },
          { status: 403 },
        ),
      ),
  );
}

function subscriptionResult(status: string) {
  return {
    kind: "subscription",
    stripe_subscription_id: "sub_123",
    stripe_customer_id: "cus_family",
    subscription_status: status,
  };
}

describe("POST /api/enrollments/cancel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPortalCreate.mockResolvedValue({
      url: "https://billing.stripe.com/session/cancel",
    });
  });

  // -- Auth --

  it("returns 401 when not authenticated", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const res = await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(res.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-customer — a gamer cannot cancel a seat", async () => {
    mockForbidden();

    const res = await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(
      "Only customers can cancel an enrolment",
    );
    expect(mockRequireRole).toHaveBeenCalledWith(
      "customer",
      expect.anything(),
    );
    expect(mockRpc).not.toHaveBeenCalled();
  });

  // -- Validation --

  it("returns 400 for malformed JSON", async () => {
    mockAuthenticatedCustomer();

    const res = await POST(cancelRequest(null, { rawBody: "{not-json" }));

    expect(res.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for an enrollment id that is not a UUID", async () => {
    mockAuthenticatedCustomer();

    const res = await POST(cancelRequest({ enrollmentId: "nope" }));

    expect(res.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for a reason outside the list", async () => {
    mockAuthenticatedCustomer();

    const res = await POST(
      cancelRequest({ enrollmentId: ENROLLMENT_ID, reason: "too_loud" }),
    );

    expect(res.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for a comment longer than the database keeps", async () => {
    mockAuthenticatedCustomer();

    const res = await POST(
      cancelRequest({
        enrollmentId: ENROLLMENT_ID,
        comment: "x".repeat(2001),
      }),
    );

    expect(res.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  // -- Ended --

  it("ends a seat with no live subscription and logs it", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({
      data: { kind: "ended", product_id: PRODUCT_ID },
      error: null,
    });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    const res = await POST(
      cancelRequest({
        enrollmentId: ENROLLMENT_ID,
        reason: "outgrown",
        comment: "Moved on to football",
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "ended" });
    expect(mockRpc).toHaveBeenCalledWith("cancel_my_enrollment", {
      p_enrollment_id: ENROLLMENT_ID,
      p_reason: "outgrown",
      p_comment: "Moved on to football",
    });
    expect(mockPortalCreate).not.toHaveBeenCalled();
    const line = JSON.parse(String(info.mock.calls[0][0]));
    expect(line).toMatchObject({
      event: "parent_cancel_enrolment",
      customer_id: CUSTOMER_ID,
      product_id: PRODUCT_ID,
      enrollment_id: ENROLLMENT_ID,
    });
    info.mockRestore();
  });

  it("passes an absent reason and comment as absent", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({
      data: { kind: "ended", product_id: PRODUCT_ID },
      error: null,
    });
    vi.spyOn(console, "info").mockImplementation(() => {});

    await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(mockRpc).toHaveBeenCalledWith("cancel_my_enrollment", {
      p_enrollment_id: ENROLLMENT_ID,
      p_reason: undefined,
      p_comment: undefined,
    });
  });

  // -- Subscription --

  it("opens the portal on the subscription's customer, deep-linked to its cancel flow, returning to the top of My SOG", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({
      data: subscriptionResult("active"),
      error: null,
    });

    const res = await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      kind: "portal",
      url: "https://billing.stripe.com/session/cancel",
    });
    expect(mockPortalCreate).toHaveBeenCalledWith({
      customer: "cus_family",
      configuration: "bpc_test",
      return_url: `${SITE_ORIGIN}/parent`,
      locale: "fi",
      flow_data: {
        type: "subscription_cancel",
        subscription_cancel: { subscription: "sub_123" },
      },
    });
  });

  it("builds the return URL off the trusted origin, not a spoofed Host", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({
      data: subscriptionResult("past_due"),
      error: null,
    });

    const req = new Request("http://evil.example/api/enrollments/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "evil.example" },
      body: JSON.stringify({ enrollmentId: ENROLLMENT_ID }),
    });
    await POST(req);

    expect(mockPortalCreate).toHaveBeenCalledWith(
      expect.objectContaining({ return_url: `${SITE_ORIGIN}/parent` }),
    );
  });

  it("opens the portal's front page for a subscription already set to end", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({
      data: subscriptionResult("canceling"),
      error: null,
    });

    const res = await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(await res.json()).toEqual({
      kind: "portal",
      url: "https://billing.stripe.com/session/cancel",
    });
    expect(mockPortalCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: "cus_family" }),
    );
    expect(mockPortalCreate).toHaveBeenCalledWith(
      expect.not.objectContaining({ flow_data: expect.anything() }),
    );
  });

  it("returns 502 when Stripe fails to open the portal", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({
      data: subscriptionResult("active"),
      error: null,
    });
    mockPortalCreate.mockRejectedValue(new Error("stripe down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(res.status).toBe(502);
  });

  // -- Refusals --

  it.each(["not_found", "subscription_pending", "session_started"] as const)(
    "answers %s as a 200 carrying its kind",
    async (kind) => {
      mockAuthenticatedCustomer();
      mockRpc.mockResolvedValue({ data: { kind }, error: null });

      const res = await POST(
        cancelRequest({ enrollmentId: ENROLLMENT_ID }),
      );

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ kind });
      expect(mockPortalCreate).not.toHaveBeenCalled();
    },
  );

  it("cancels a trial booked for a session still to come and logs it", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({
      data: { kind: "booking_cancelled", product_id: "prod-1" },
      error: null,
    });
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);

    const res = await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "booking_cancelled" });
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("parent_cancel_trial_booking"),
    );
    expect(mockPortalCreate).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("answers an enrollment with no live seat as not_active", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({
      data: { kind: "not_active" },
      error: null,
    });

    const res = await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "not_active" });
  });

  it("returns 500 when the RPC answers an unexpected shape", async () => {
    mockAuthenticatedCustomer();
    mockRpc.mockResolvedValue({ data: { kind: "weird" }, error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(cancelRequest({ enrollmentId: ENROLLMENT_ID }));

    expect(res.status).toBe(500);
  });
});
