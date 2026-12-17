import { describe, it, expect, vi, beforeEach } from "vitest";
import { expectLogged } from "../../helpers/console";
import { NextResponse } from "next/server";
import { POST } from "@/app/api/admin/products/[id]/waitlist/route";
import { asString, getString } from "../../helpers/json";

// The admin add to a date's line is one call: `admin_add_to_waitlist` on the
// USER-bound client, whose rules live behind its admin guard and are covered
// against a real database in tests/db/trial-waitlist.test.ts. What this file
// covers is the handler's job: the role check, the body contract, and the
// mapping from SQLSTATE to HTTP status and sentence.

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

function rpcFails(code: string, message = "refused") {
  mockRpc.mockResolvedValue({ data: null, error: { code, message } });
}

const PRODUCT_ID = "11111111-1111-1111-1111-111111111111";
const GAMER_ID = "22222222-2222-2222-2222-222222222222";
const PARENT_ID = "33333333-3333-3333-3333-333333333333";
const ENTRY_ID = "44444444-4444-4444-4444-444444444444";
const DATE = "2027-01-12";

function createRequest(body: unknown): Request {
  return new Request("http://localhost/api/admin/products/x/waitlist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const params = Promise.resolve({ id: PRODUCT_ID });
const VALID = { participantId: GAMER_ID, sessionDate: DATE };

beforeEach(() => {
  mockRequireRole.mockReset();
  mockRpc.mockReset();
  mockRpc.mockResolvedValue({
    data: {
      kind: "waitlisted",
      waitlist_entry_id: ENTRY_ID,
      customer_id: PARENT_ID,
      waitlist_position: 2,
    },
    error: null,
  });
});

describe("POST /api/admin/products/[id]/waitlist", () => {
  it("returns 401 when unauthenticated", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 when caller is not an admin", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    );
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 when the RPC guard refuses the caller", async () => {
    mockAuthenticatedAdmin();
    rpcFails("42501", "Forbidden");
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(403);
    expectLogged("error", "[/api/admin/products/x/waitlist] 42501: Forbidden");
  });

  it("returns 400 when the body names no date", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(createRequest({ participantId: GAMER_ID }), { params });
    expect(response.status).toBe(400);
    expect(getString(await response.json(), "error")).toContain("sessionDate");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the participant is not an id", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ participantId: "aino", sessionDate: DATE }),
      { params },
    );
    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 404 when the product does not exist", async () => {
    mockAuthenticatedAdmin();
    rpcFails("P0002", "product does not exist");
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(404);
    expectLogged("error", "[/api/admin/products/x/waitlist] P0002: product does not exist");
  });

  it("happy path: calls the RPC with the URL product and answers the place it filed", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(createRequest(VALID), { params });

    expect(response.status).toBe(200);
    expect(getString(await response.json(), "waitlist_entry_id")).toBe(ENTRY_ID);
    expect(mockRpc).toHaveBeenCalledWith("admin_add_to_waitlist", {
      p_product_id: PRODUCT_ID,
      p_participant_id: GAMER_ID,
      p_session_date: DATE,
    });
    const [line] = expectLogged("info", '"event":"admin_add_to_waitlist"');
    expect(JSON.parse(asString(line))).toMatchObject({
      admin_id: "admin-user-id",
      product_id: PRODUCT_ID,
      participant_id: GAMER_ID,
      session_date: DATE,
      customer_id: PARENT_ID,
      waitlist_entry_id: ENTRY_ID,
    });
  });

  it("returns 500 when the RPC result does not match its contract", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({ data: { unexpected: true }, error: null });
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(500);
    expectLogged("error", "admin_add_to_waitlist returned an unexpected shape:");
    expectLogged("error", "[/api/admin/products/x/waitlist] Failed to add to the waitlist");
  });

  it("answers a gamer already waiting with 409 saying so", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23505", "participant x is already waiting for a session of trial y");
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(409);
    expect(getString(await response.json(), "error")).toBe(
      "This gamer is already waiting for a session of this trial.",
    );
  });

  it("answers a gamer already booked with 409 naming the booking", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23505", "participant x already holds a session of trial y");
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(409);
    expect(getString(await response.json(), "error")).toBe(
      "This gamer already has a session of this trial booked.",
    );
  });

  it("says why a date was refused", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23514", `the session of trial x on ${DATE} is cancelled`);
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(400);
    expect(getString(await response.json(), "error")).toBe(
      "That session is cancelled — choose another.",
    );
  });

  it("says the product's waitlist is off", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23514", "waitlist is not enabled for this product");
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(400);
    expect(getString(await response.json(), "error")).toBe("This product's waitlist is off.");
  });

  it("refuses a participant the product's audience does not admit, in the add's words", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23514", "product x is not open to gamers");
    const response = await POST(createRequest(VALID), { params });
    expect(response.status).toBe(400);
    expect(getString(await response.json(), "error")).toContain("not open to gamers");
  });
});
