import { describe, it, expect, vi, beforeEach } from "vitest";
import { expectLogged } from "../../helpers/console";
import { NextResponse } from "next/server";
import { DELETE as DELETE_SEAT } from "@/app/api/admin/products/[id]/seats/[seatId]/route";
import { DELETE as DELETE_WAITLIST_ENTRY } from "@/app/api/admin/products/[id]/waitlist/[waitlistEntryId]/route";
import { asString, getBoolean, getString } from "../../helpers/json";

// The admin remove-gamer routes are one call each on the USER-bound client:
// `admin_remove_seat` for a seat and `admin_remove_waitlist_entry` for a place
// in line. The product-membership check and, for a seat, the live-subscription
// refusal live in those RPCs, where the refusal shares a transaction with the
// ending. What this file covers is each handler's remaining job: the role
// check and the mapping from SQLSTATE to HTTP status. The rules themselves are
// covered against a real database in tests/db/.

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
      { error: "Only admins can remove gamers from a product" },
      { status: 403 },
    ),
  );
}

function rpcFails(code: string, message = "refused") {
  mockRpc.mockResolvedValue({ data: null, error: { code, message } });
}

const PRODUCT_ID = "11111111-1111-1111-1111-111111111111";
const SEAT_ID = "44444444-4444-4444-4444-444444444444";
const WAITLIST_ENTRY_ID = "55555555-5555-5555-5555-555555555555";

/** Take the audit line a removal writes, parsed. */
function expectRemovalLogged(): unknown {
  const [line] = expectLogged("info", '"event":"admin_remove_gamer"');
  return JSON.parse(asString(line));
}

const SEAT_PATH = "/api/admin/products/x/seats/y";
const WAITLIST_PATH = "/api/admin/products/x/waitlist/y";

function createRequest(path = SEAT_PATH): Request {
  return new Request(`http://localhost${path}`, { method: "DELETE" });
}

const seatParams = Promise.resolve({ id: PRODUCT_ID, seatId: SEAT_ID });
const entryParams = Promise.resolve({
  id: PRODUCT_ID,
  waitlistEntryId: WAITLIST_ENTRY_ID,
});

describe("DELETE /api/admin/products/[id]/seats/[seatId]", () => {
  beforeEach(() => {
    mockRequireRole.mockReset();
    mockRpc.mockReset();
    mockRpc.mockResolvedValue({
      data: {
        kind: "cancelled",
        product_id: PRODUCT_ID,
        stripe_subscription_id: null,
        reason: "admin_removed",
      },
      error: null,
    });
  });

  it("returns 401 when unauthenticated", async () => {
    mockUnauthenticated();
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });
    expect(response.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 when caller is not an admin", async () => {
    mockNonAdmin();
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });
    expect(response.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 when the RPC guard refuses the caller", async () => {
    mockAuthenticatedAdmin();
    rpcFails("42501", "Forbidden");
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });
    expect(response.status).toBe(403);
    expectLogged("error", "[/api/admin/products/x/seats/y] 42501: Forbidden");
  });

  it("returns 404 when the seat is unknown or on another product", async () => {
    // One refusal covers both: the RPC checks the (product, seat) pair, so an
    // id from another product is indistinguishable from a missing one — which
    // is the correct answer to give, not a limitation.
    mockAuthenticatedAdmin();
    rpcFails("P0002", "seat is not on product");
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });
    expect(response.status).toBe(404);
    // The status carries the meaning; the body is the shared table's generic
    // message, because the RPC's own text names rows the admin never asked for.
    const error = getString(await response.json(), "error");
    expect(error).toBe("Not found");
    expectLogged("error", "[/api/admin/products/x/seats/y] P0002: seat is not on product");
  });

  it("maps a check violation to the shared table's generic 400", async () => {
    mockAuthenticatedAdmin();
    rpcFails("23514", "some check the admin never asked about");
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });
    expect(response.status).toBe(400);
    const error = getString(await response.json(), "error");
    expect(error).toBe("Invalid request");
    expectLogged(
      "error",
      "[/api/admin/products/x/seats/y] 23514: some check the admin never asked about",
    );
  });

  it("refuses (400) when a live Stripe subscription is still linked", async () => {
    // Money-path guard: ending the seat would mark the subscription cancelled
    // here while Stripe keeps billing the customer. An ordinary refusal of a
    // legitimate request, which is what the PATCH handler answers for the
    // identical SQLSTATE.
    mockAuthenticatedAdmin();
    rpcFails("55000", "seat still has live Stripe subscription sub_123");
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });
    expect(response.status).toBe(400);
    // The handler's own copy, not the shared table's generic 400 message: it is
    // the one refusal here that tells the admin what to do next.
    const error = getString(await response.json(), "error");
    expect(error).toContain("live Stripe subscription");
    expect(error).toContain("Cancel the subscription first");
    const [line] = expectLogged("error", '"event":"admin_remove_gamer_blocked_live_subscription"');
    expect(JSON.parse(asString(line))).toMatchObject({
      admin_id: "admin-user-id",
      product_id: PRODUCT_ID,
      seat_id: SEAT_ID,
      detail: "seat still has live Stripe subscription sub_123",
    });
  });

  it("returns a logged 500 for an unrecognized RPC error code", async () => {
    mockAuthenticatedAdmin();
    rpcFails("XX000", "boom");
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });
    expect(response.status).toBe(500);
    const error = getString(await response.json(), "error");
    expect(error).toBe("Internal server error");
    expectLogged("error", "[/api/admin/products/x/seats/y] XX000: boom");
  });

  it("returns 500 when the RPC result does not match its contract", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({ data: { kind: "who-knows" }, error: null });
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });
    expect(response.status).toBe(500);
    expectLogged("error", "admin_remove_seat returned an unexpected shape:");
    expectLogged("error", "[/api/admin/products/x/seats/y] Failed to remove gamer");
  });

  it("happy path: passes both ids to the RPC and returns ok", async () => {
    mockAuthenticatedAdmin();
    const response = await DELETE_SEAT(createRequest(), { params: seatParams });

    expect(response.status).toBe(200);
    expect(getBoolean(await response.json(), "ok")).toBe(true);
    expect(mockRpc).toHaveBeenCalledWith("admin_remove_seat", {
      p_product_id: PRODUCT_ID,
      p_seat_id: SEAT_ID,
    });
    expect(expectRemovalLogged()).toMatchObject({
      admin_id: "admin-user-id",
      product_id: PRODUCT_ID,
      seat_id: SEAT_ID,
      result: { kind: "cancelled" },
    });
  });
});

describe("DELETE /api/admin/products/[id]/waitlist/[waitlistEntryId]", () => {
  beforeEach(() => {
    mockRequireRole.mockReset();
    mockRpc.mockReset();
    mockRpc.mockResolvedValue({
      data: {
        kind: "removed",
        waitlist_entry_id: WAITLIST_ENTRY_ID,
        product_id: PRODUCT_ID,
      },
      error: null,
    });
  });

  it("returns 401 when unauthenticated", async () => {
    mockUnauthenticated();
    const response = await DELETE_WAITLIST_ENTRY(createRequest(WAITLIST_PATH), {
      params: entryParams,
    });
    expect(response.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 when caller is not an admin", async () => {
    mockNonAdmin();
    const response = await DELETE_WAITLIST_ENTRY(createRequest(WAITLIST_PATH), {
      params: entryParams,
    });
    expect(response.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 404 when the entry is unknown or on another product", async () => {
    mockAuthenticatedAdmin();
    rpcFails("P0002", "waitlist entry is not on product");
    const response = await DELETE_WAITLIST_ENTRY(createRequest(WAITLIST_PATH), {
      params: entryParams,
    });
    expect(response.status).toBe(404);
    expectLogged("error", "[/api/admin/products/x/waitlist/y] P0002: waitlist entry is not on product");
  });

  it("answers ok when the entry had already left the line", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({ data: { kind: "noop" }, error: null });
    const response = await DELETE_WAITLIST_ENTRY(createRequest(WAITLIST_PATH), {
      params: entryParams,
    });
    expect(response.status).toBe(200);
    expect(expectRemovalLogged()).toMatchObject({
      waitlist_entry_id: WAITLIST_ENTRY_ID,
      result: { kind: "noop" },
    });
  });

  it("returns 500 when the RPC result does not match its contract", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({ data: { kind: "who-knows" }, error: null });
    const response = await DELETE_WAITLIST_ENTRY(createRequest(WAITLIST_PATH), {
      params: entryParams,
    });
    expect(response.status).toBe(500);
    expectLogged("error", "admin_remove_waitlist_entry returned an unexpected shape:");
    expectLogged("error", "[/api/admin/products/x/waitlist/y] Failed to remove gamer");
  });

  it("happy path: passes both ids to the RPC and returns ok", async () => {
    mockAuthenticatedAdmin();
    const response = await DELETE_WAITLIST_ENTRY(createRequest(WAITLIST_PATH), {
      params: entryParams,
    });

    expect(response.status).toBe(200);
    expect(getBoolean(await response.json(), "ok")).toBe(true);
    expect(mockRpc).toHaveBeenCalledWith("admin_remove_waitlist_entry", {
      p_product_id: PRODUCT_ID,
      p_waitlist_entry_id: WAITLIST_ENTRY_ID,
    });
    expect(expectRemovalLogged()).toMatchObject({
      admin_id: "admin-user-id",
      product_id: PRODUCT_ID,
      waitlist_entry_id: WAITLIST_ENTRY_ID,
      result: { kind: "removed" },
    });
  });
});
