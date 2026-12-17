import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "@/app/api/admin/whatsapp/send/route";
import { NextResponse } from "next/server";
import { expectLogged } from "../../helpers/console";

// --- Mocks ---

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockSendWhatsAppMessage = vi.fn();
vi.mock("@/lib/whatsapp", () => ({
  sendWhatsAppMessage: (...args: unknown[]) => mockSendWhatsAppMessage(...args),
}));

// Both writes run on the USER-bound client — the admin-only insert/update
// policies on whatsapp_contacts and whatsapp_messages are the second check
// behind requireRole, and the message policy additionally pins direction to
// outbound. So the mock hangs off `supabase`, not off the admin client, which
// this route does not import.
const mockContactUpsert = vi.fn().mockResolvedValue({ error: null });
const mockMessageInsert = vi.fn().mockResolvedValue({ error: null });

const userClient = {
  from: (table: string) => {
    if (table === "whatsapp_contacts") {
      return { upsert: mockContactUpsert };
    }
    if (table === "whatsapp_messages") {
      return { insert: mockMessageInsert };
    }
    return {};
  },
};

// --- Helpers ---

function mockAdmin() {
  mockRequireRole.mockResolvedValue({
    user: { id: "admin-user-id" },
    profile: { role: "admin" },
    supabase: userClient,
  });
}

function mockUnauthenticated() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  );
}

function mockForbidden() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json(
      { error: "Only admins can send WhatsApp messages" },
      { status: 403 }
    )
  );
}

function createRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost:3000/api/admin/whatsapp/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// --- Tests ---

describe("POST /api/admin/whatsapp/send", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendWhatsAppMessage.mockResolvedValue({ messageId: "wamid.test123" });
  });

  // -- Auth --

  it("should return 401 when not authenticated", async () => {
    mockUnauthenticated();
    const response = await POST(createRequest({ to: "358401234567", body: "Hi" }));
    expect(response.status).toBe(401);
  });

  it("should return 403 for non-admin roles", async () => {
    mockForbidden();
    const response = await POST(createRequest({ to: "358401234567", body: "Hi" }));
    expect(response.status).toBe(403);
  });

  // -- Validation --

  it("should return 400 when 'to' is missing", async () => {
    mockAdmin();
    const response = await POST(createRequest({ body: "Hi" }));
    expect(response.status).toBe(400);
  });

  it("should return 400 when 'body' is missing", async () => {
    mockAdmin();
    const response = await POST(createRequest({ to: "358401234567" }));
    expect(response.status).toBe(400);
  });

  it("should return 400 when 'body' is empty", async () => {
    mockAdmin();
    const response = await POST(createRequest({ to: "358401234567", body: "" }));
    expect(response.status).toBe(400);
  });

  // -- Happy path --

  it("should send message and store in database with pending status", async () => {
    mockAdmin();
    const response = await POST(
      createRequest({ to: "358401234567", body: "Hello!" })
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messageId).toBe("wamid.test123");

    // Verify Meta API was called
    expect(mockSendWhatsAppMessage).toHaveBeenCalledWith("358401234567", {
      type: "text",
      body: "Hello!",
    });

    // Verify message is stored with 'pending' status — webhooks will
    // promote to sent/delivered/read or failed. If this is missing,
    // the DB default ('sent') skips the pending state entirely.
    expect(mockMessageInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "wamid.test123",
        phone: "358401234567",
        direction: "outbound",
        body: "Hello!",
        status: "pending",
      })
    );
  });

  it("still returns the message id when the DB write is refused", async () => {
    // The message is already at Meta by then — reporting failure would be a lie.
    // The refusal is logged, not surfaced.
    mockAdmin();
    mockMessageInsert.mockResolvedValueOnce({
      error: { code: "42501", message: "new row violates row-level security" },
    });

    const response = await POST(
      createRequest({ to: "358401234567", body: "Hello!" })
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expectLogged("error", "[whatsapp/send] message insert failed { code: '42501'");
    expect(data.messageId).toBe("wamid.test123");
  });

  it("should not store message in DB when Meta API fails", async () => {
    mockAdmin();
    mockSendWhatsAppMessage.mockRejectedValue(new Error("API error"));

    const response = await POST(
      createRequest({ to: "358401234567", body: "Hello!" })
    );

    expect(response.status).toBe(500);
    expectLogged("error", "[/api/admin/whatsapp/send] unhandled failure: Error: API error");
    expect(mockContactUpsert).not.toHaveBeenCalled();
    expect(mockMessageInsert).not.toHaveBeenCalled();
  });

});
