import { describe, it, expect, vi, beforeEach } from "vitest";
import { expectLogged } from "../../helpers/console";
import { NextResponse } from "next/server";
import { POST } from "@/app/api/admin/products/[id]/seats/route";
import { asString, getString } from "../../helpers/json";

// The admin add-gamer route is now one call: `admin_enroll_participant` on the
// USER-bound client. The product-type gate, the parent resolution and the
// "already enrolled" constraint all live inside that RPC, behind an admin guard
// — so what this file covers is the handler's job, which is the role check, the
// body contract, and the mapping from SQLSTATE to HTTP status. The rules
// themselves are covered against a real database in
// tests/db/admin-seat-rpcs.test.ts.

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockRpc = vi.fn();

function mockAuthenticatedAdmin() {
  mockRequireRole.mockResolvedValue({
    user: { id: "admin-user-id" },
    profile: { role: "admin" },
    supabase: { rpc: mockRpc },
  });
}

function mockUnauthenticated() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  );
}

function mockNonAdmin() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json(
      { error: "Only admins can add gamers directly to a product" },
      { status: 403 },
    ),
  );
}

function rpcFails(code: string, message = "refused") {
  mockRpc.mockResolvedValue({ data: null, error: { code, message } });
}

const PRODUCT_ID = "11111111-1111-1111-1111-111111111111";
const GAMER_ID = "22222222-2222-2222-2222-222222222222";
const PARENT_ID = "33333333-3333-3333-3333-333333333333";
const SEAT_ID = "44444444-4444-4444-4444-444444444444";
const ENROLLMENT_ID = "55555555-5555-5555-5555-555555555555";

/** Take the audit line an admin add writes, parsed. */
function expectEnrolmentLogged(): unknown {
  const [line] = expectLogged("info", '"event":"admin_add_participant"');
  return JSON.parse(asString(line));
}

function createRequest(body: unknown): Request {
  return new Request("http://localhost/api/admin/products/x/seats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const params = Promise.resolve({ id: PRODUCT_ID });

beforeEach(() => {
  mockRequireRole.mockReset();
  mockRpc.mockReset();
  mockRpc.mockResolvedValue({
    data: { seat_id: SEAT_ID, enrollment_id: ENROLLMENT_ID, customer_id: PARENT_ID },
    error: null,
  });
});

describe("POST /api/admin/products/[id]/seats", () => {
  it("returns 401 when unauthenticated", async () => {
    mockUnauthenticated();
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });
    expect(response.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 when caller is not an admin", async () => {
    mockNonAdmin();
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });
    expect(response.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 when the RPC guard refuses the caller", async () => {
    // Defense in depth made visible: the admin gate is in the database too, so
    // a bypass of the handler's own check still gets nothing.
    mockAuthenticatedAdmin();
    rpcFails("42501", "Forbidden");
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });
    expect(response.status).toBe(403);
    expectLogged("error", "[/api/admin/products/x/seats] 42501: Forbidden");
  });

  it("returns 400 when body is not JSON", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(createRequest("not-json"), { params });
    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when participantId is missing", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(createRequest({}), { params });
    expect(response.status).toBe(400);
    const error = getString(await response.json(), "error");
    expect(error).toContain("participantId");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 404 when the product does not exist", async () => {
    mockAuthenticatedAdmin();
    rpcFails("P0002", "product does not exist");
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });
    expect(response.status).toBe(404);
    expectLogged("error", "[/api/admin/products/x/seats] P0002: product does not exist");
  });

  it("returns 400 for the RPC's business-rule refusals", async () => {
    // consumer_club and "no linked parent" both come back as check_violation.
    mockAuthenticatedAdmin();
    rpcFails("23514", "admin enrollment is not supported for consumer clubs");
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });
    expect(response.status).toBe(400);
  });

  it("returns 409 when the gamer is already enrolled", async () => {
    mockAuthenticatedAdmin();
    rpcFails(
      "23505",
      'duplicate key value violates unique constraint "uq_seats_open_per_enrollment"',
    );
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });
    expect(response.status).toBe(409);
    const error = getString(await response.json(), "error");
    expect(error).toContain("already enrolled");
  });

  it("returns 500 when the RPC result does not match its contract", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({ data: { unexpected: true }, error: null });
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });
    expect(response.status).toBe(500);
    expectLogged("error", "admin_enroll_participant returned an unexpected shape:");
    expectLogged("error", "[/api/admin/products/x/seats] Failed to enroll participant");
  });

  it("happy path: calls the RPC with the URL product and returns the new seat and its enrollment", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(getString(body, "seat_id")).toBe(SEAT_ID);
    expect(getString(body, "enrollment_id")).toBe(ENROLLMENT_ID);
    expect(mockRpc).toHaveBeenCalledWith("admin_enroll_participant", {
      p_product_id: PRODUCT_ID,
      p_participant_id: GAMER_ID,
    });
    expect(expectEnrolmentLogged()).toMatchObject({
      admin_id: "admin-user-id",
      product_id: PRODUCT_ID,
      participant_id: GAMER_ID,
      session_date: null,
      customer_id: PARENT_ID,
      seat_id: SEAT_ID,
      enrollment_id: ENROLLMENT_ID,
    });
  });

  it("passes a trial's chosen session through to the RPC", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ participantId: GAMER_ID, sessionDate: "2027-01-12" }),
      { params },
    );

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("admin_enroll_participant", {
      p_product_id: PRODUCT_ID,
      p_participant_id: GAMER_ID,
      p_session_date: "2027-01-12",
    });
    expect(expectEnrolmentLogged()).toMatchObject({
      participant_id: GAMER_ID,
      session_date: "2027-01-12",
      seat_id: SEAT_ID,
    });
  });

  it("returns 400 when the session date is not a date", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ participantId: GAMER_ID, sessionDate: "next tuesday" }),
      { params },
    );
    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for a date-shaped session date no calendar has", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ participantId: GAMER_ID, sessionDate: "2026-02-30" }),
      { params },
    );
    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("says why a trial session was refused", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23514", "the session of trial x on 2027-01-12 is cancelled");
    const response = await POST(
      createRequest({ participantId: GAMER_ID, sessionDate: "2027-01-12" }),
      { params },
    );
    expect(response.status).toBe(400);
    expect(getString(await response.json(), "error")).toContain("cancelled");
  });

  it("says the gamer's last trial session wants marking first", async () => {
    mockAuthenticatedAdmin();
    rpcFails(
      "23514",
      "participant x has an earlier session of trial y with no attendance mark yet",
    );
    const response = await POST(
      createRequest({ participantId: GAMER_ID, sessionDate: "2027-01-12" }),
      { params },
    );
    expect(response.status).toBe(400);
    expect(getString(await response.json(), "error")).toContain("isn't marked yet");
  });

  it("answers a trial session already booked with 409 naming the booking", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23505", "participant x already holds a session of trial y");
    const response = await POST(
      createRequest({ participantId: GAMER_ID, sessionDate: "2027-01-12" }),
      { params },
    );
    expect(response.status).toBe(409);
    expect(getString(await response.json(), "error")).toContain("already has a session");
  });
});
