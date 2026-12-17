import { describe, it, expect, vi, beforeEach } from "vitest";
import { expectLogged } from "../../helpers/console";
import { NextResponse } from "next/server";
import { POST } from "@/app/api/admin/products/[id]/seats/[seatId]/date/route";
import { asString } from "../../helpers/json";

// The sessions board's move of a booking to another date. The move's own rules
// live in `admin_move_dated_seat` and are covered against a real database in
// tests/db/; this file covers the handler's job: the role gate, the body, the
// IDOR guard that ties the seat to THIS product, and the mapping of the RPC's
// refusals into a sentence the admin can act on.

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockRpc = vi.fn();
const mockSeatRead = vi.fn();

function tableStub(table: string) {
  if (table !== "seats") throw new Error(`unexpected read of ${table}`);
  return {
    select: () => ({ eq: () => ({ maybeSingle: () => mockSeatRead() }) }),
  };
}

const PRODUCT_ID = "11111111-1111-4111-8111-111111111111";
const SEAT_ID = "44444444-4444-4444-8444-444444444444";
const NEW_SEAT_ID = "88888888-8888-4888-8888-888888888888";
const ENROLLMENT_ID = "99999999-9999-4999-8999-999999999990";

const params = Promise.resolve({ id: PRODUCT_ID, seatId: SEAT_ID });

function postRequest(body: unknown, rawBody?: string): Request {
  return new Request("http://localhost/api/admin/products/x/seats/y/date", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody ?? JSON.stringify(body),
  });
}

function mockAuthenticatedAdmin() {
  mockRequireRole.mockResolvedValue({
    user: { id: "admin-user-id" },
    profile: { role: "admin" },
    supabase: { rpc: mockRpc, from: (table: string) => tableStub(table) },
  });
}

function rpcFails(code: string, message: string) {
  mockRpc.mockResolvedValue({ data: null, error: { code, message } });
}

const move = { sessionDate: "2027-01-19" };

/** Take the audit line a move writes, parsed. */
function expectMoveLogged(): unknown {
  const [line] = expectLogged("info", '"event":"admin_move_dated_seat"');
  return JSON.parse(asString(line));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSeatRead.mockResolvedValue({
    data: { id: SEAT_ID, product_id: PRODUCT_ID },
    error: null,
  });
  mockRpc.mockResolvedValue({
    data: {
      kind: "moved",
      product_id: PRODUCT_ID,
      from_seat_id: SEAT_ID,
      from_session_date: "2027-01-12",
      from_deleted: true,
      seat_id: NEW_SEAT_ID,
      enrollment_id: ENROLLMENT_ID,
      session_date: "2027-01-19",
      group_id: null,
    },
    error: null,
  });
});

describe("POST /api/admin/products/[id]/seats/[seatId]/date", () => {
  it("returns 401 when not authenticated", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const response = await POST(postRequest(move), { params });

    expect(response.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-admin", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    );

    const response = await POST(postRequest(move), { params });

    expect(response.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for a date no calendar has", async () => {
    mockAuthenticatedAdmin();

    const response = await POST(postRequest({ sessionDate: "2027-02-30" }), {
      params,
    });

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed JSON", async () => {
    mockAuthenticatedAdmin();

    const response = await POST(postRequest(null, "{not-json"), { params });

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("refuses a seat of another product with 404, before any write", async () => {
    mockAuthenticatedAdmin();
    mockSeatRead.mockResolvedValue({
      data: { id: SEAT_ID, product_id: "22222222-2222-4222-8222-222222222222" },
      error: null,
    });

    const response = await POST(postRequest(move), { params });

    expect(response.status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("moves the booking to the date it names", async () => {
    mockAuthenticatedAdmin();

    const response = await POST(postRequest(move), { params });

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("admin_move_dated_seat", {
      p_seat_id: SEAT_ID,
      p_session_date: "2027-01-19",
    });
    expect(expectMoveLogged()).toMatchObject({
      admin_id: "admin-user-id",
      product_id: PRODUCT_ID,
      seat_id: SEAT_ID,
      session_date: "2027-01-19",
      result: { kind: "moved", seat_id: NEW_SEAT_ID },
    });
  });

  it("answers a press that found the booking already on the date", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: { kind: "noop", seat_id: SEAT_ID, product_id: PRODUCT_ID },
      error: null,
    });

    const response = await POST(postRequest(move), { params });

    expect(response.status).toBe(200);
    expect(expectMoveLogged()).toMatchObject({
      seat_id: SEAT_ID,
      result: { kind: "noop" },
    });
  });

  it("says which gate refused the new date", async () => {
    mockAuthenticatedAdmin();
    rpcFails(
      "23514",
      `participant ${SEAT_ID} has an earlier session of trial ${PRODUCT_ID} with no attendance mark yet`,
    );

    const response = await POST(postRequest(move), { params });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error:
        "This gamer's last session of this trial isn't marked yet. Mark their attendance first.",
    });
  });

  it("tells a booking whose own session ended from a target date that has", async () => {
    mockAuthenticatedAdmin();
    rpcFails(
      "23514",
      `the session of seat ${SEAT_ID} on 2027-01-12 has already ended, so it stays as it ran`,
    );

    const response = await POST(postRequest(move), { params });

    expect(await response.json()).toEqual({
      error: "This booking's session has already ended, so it stays as it ran.",
    });
  });

  it("never passes an unrecognised refusal's ids through", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23514", `something new about ${SEAT_ID}`);

    const response = await POST(postRequest(move), { params });

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain(SEAT_ID);
  });
});
