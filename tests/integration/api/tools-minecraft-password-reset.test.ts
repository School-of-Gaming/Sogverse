import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { POST } from "@/app/api/tools/minecraft-password-reset/route";
import { MINECRAFT_PASSWORD_RESET_MAX_USERNAMES } from "@/services/minecraft-education/minecraft-education.contracts";
import { expectLogged } from "../../helpers/console";

function createRequest(body: unknown): Request {
  return new Request("http://localhost:3000/api/tools/minecraft-password-reset", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockResetPasswords = vi.fn();
vi.mock("@/lib/microsoft-graph", () => ({
  resetPasswords: (...args: unknown[]) => mockResetPasswords(...args),
}));

function authenticated(role: string) {
  mockRequireRole.mockResolvedValue({
    user: { id: `${role}-user-id` },
    profile: { role, first_name: `${role} user` },
    supabase: {},
  });
}

/**
 * Take the route's audit line for one reset: who asked, whose account, and how
 * it went. It is the only record of a reset until the accounts are per-gamer.
 */
function expectAuditLine(actor: string, target: string, outcome: string): unknown[] {
  return expectLogged(
    "log",
    `[minecraft-password-reset] actor=${actor} target=${target} outcome=${outcome}`,
  );
}

describe("POST /api/tools/minecraft-password-reset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetPasswords.mockResolvedValue([
      { ok: true, upn: "alice@gamer.sog.gg", password: "Sogverse42", forceChange: false },
    ]);
  });

  // -- The gate -------------------------------------------------------------

  it("rejects unauthenticated callers", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const response = await POST(createRequest({ usernames: ["alice"] }));
    expect(response.status).toBe(401);
    expect(mockResetPasswords).not.toHaveBeenCalled();
  });

  it("rejects a role the gate refuses", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    );
    const response = await POST(createRequest({ usernames: ["alice"] }));
    expect(response.status).toBe(403);
    expect(mockResetPasswords).not.toHaveBeenCalled();
  });

  it("gates on admin and gedu", async () => {
    authenticated("admin");
    await POST(createRequest({ usernames: ["alice"] }));
    expect(mockRequireRole).toHaveBeenLastCalledWith(
      ["admin", "gedu"],
      expect.any(Object),
    );
    expectAuditLine("admin-user-id", "alice@gamer.sog.gg", "ok");
  });

  it("requires a certified gedu (the boundary is enforced server-side)", async () => {
    // The uncertified-gedu 403 itself lives in requireRole (covered in
    // tests/unit/lib/auth.test.ts); here we pin that the route opts into that
    // gate, so resetting somebody's password can't become reachable by an
    // unapproved account through a refactor.
    authenticated("gedu");
    await POST(createRequest({ usernames: ["alice"] }));
    expect(mockRequireRole).toHaveBeenLastCalledWith(
      ["admin", "gedu"],
      expect.objectContaining({ requireCertifiedGedu: true }),
    );
    expectAuditLine("gedu-user-id", "alice@gamer.sog.gg", "ok");
  });

  it("returns 403 when requireRole rejects an uncertified gedu", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json(
        {
          error: "Your educator account is awaiting admin certification.",
          code: "GEDU_UNCERTIFIED",
        },
        { status: 403 },
      ),
    );
    const response = await POST(createRequest({ usernames: ["alice"] }));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("GEDU_UNCERTIFIED");
    expect(mockResetPasswords).not.toHaveBeenCalled();
  });

  // -- Input ----------------------------------------------------------------

  it("rejects an empty username list", async () => {
    authenticated("admin");
    const response = await POST(createRequest({ usernames: [] }));
    expect(response.status).toBe(400);
    expect(mockResetPasswords).not.toHaveBeenCalled();
  });

  it("rejects an entry with a space, or on a domain the tool does not reset", async () => {
    // The domain half is the security gate, not tidying: the Graph credentials
    // can reset any account in the tenant, so an address outside the two class
    // domains must not reach them however it arrived. The card filters these
    // out before submitting; this is the boundary that does not take its word.
    authenticated("admin");
    for (const bad of [
      "al ice",
      "   ",
      "principal@sog.gg",
      "someone@example.com",
      "alice@gamer.sog.gg@evil.com",
      "@gamer.sog.gg",
    ]) {
      const response = await POST(createRequest({ usernames: [bad] }));
      expect(response.status, bad).toBe(400);
    }
    expect(mockResetPasswords).not.toHaveBeenCalled();
  });

  it("accepts a bare name and an allowed-domain address in one batch", async () => {
    authenticated("admin");
    mockResetPasswords.mockResolvedValue([
      { ok: true, upn: "alice@gamer.sog.gg", password: "Sogverse01", forceChange: false },
      { ok: true, upn: "sanna@gedu.sog.gg", password: "Sogverse02", forceChange: true },
      { ok: true, upn: "bob@gamer.sog.gg", password: "Sogverse03", forceChange: false },
    ]);

    const usernames = ["alice", "sanna@GEDU.SOG.GG", "bob@gamer.sog.gg"];
    const response = await POST(createRequest({ usernames }));

    expect(response.status).toBe(200);
    // Passed through as written — sanitizing is the module's job, and the row
    // is labelled with what the reader typed.
    expect(mockResetPasswords).toHaveBeenCalledWith(usernames);
    expectAuditLine("admin-user-id", "alice@gamer.sog.gg", "ok");
    expectAuditLine("admin-user-id", "sanna@gedu.sog.gg", "ok");
    expectAuditLine("admin-user-id", "bob@gamer.sog.gg", "ok");
  });

  it("rejects a batch over the cap", async () => {
    authenticated("admin");
    const usernames = Array.from(
      { length: MINECRAFT_PASSWORD_RESET_MAX_USERNAMES + 1 },
      (_, i) => `builder${i}`,
    );
    const response = await POST(createRequest({ usernames }));
    expect(response.status).toBe(400);
    expect(mockResetPasswords).not.toHaveBeenCalled();
  });

  it("accepts a batch exactly at the cap", async () => {
    authenticated("admin");
    const usernames = Array.from(
      { length: MINECRAFT_PASSWORD_RESET_MAX_USERNAMES },
      (_, i) => `builder${i}`,
    );
    mockResetPasswords.mockResolvedValue(
      usernames.map((name) => ({
        ok: true,
        upn: `${name}@gamer.sog.gg`,
        password: "Sogverse01",
        forceChange: false,
      })),
    );
    const response = await POST(createRequest({ usernames }));
    expect(response.status).toBe(200);
    for (const name of usernames) {
      expectAuditLine("admin-user-id", `${name}@gamer.sog.gg`, "ok");
    }
  });

  // -- The answer -----------------------------------------------------------

  it("answers one result per username, in input order", async () => {
    authenticated("gedu");
    mockResetPasswords.mockResolvedValue([
      { ok: true, upn: "alice@gamer.sog.gg", password: "Sogverse07", forceChange: false },
      { ok: true, upn: "bob@gedu.sog.gg", password: "Sogverse13", forceChange: true },
      {
        ok: false,
        code: "not_found",
        username: "carol",
        domains: ["gamer.sog.gg", "gedu.sog.gg"],
      },
    ]);

    const response = await POST(
      createRequest({ usernames: ["alice", "bob", "carol"] }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      results: [
        {
          username: "alice",
          ok: true,
          upn: "alice@gamer.sog.gg",
          password: "Sogverse07",
          forceChange: false,
        },
        {
          username: "bob",
          ok: true,
          upn: "bob@gedu.sog.gg",
          password: "Sogverse13",
          forceChange: true,
        },
        {
          username: "carol",
          ok: false,
          error: {
            code: "not_found",
            username: "carol",
            domains: ["gamer.sog.gg", "gedu.sog.gg"],
          },
        },
      ],
    });
    expectAuditLine("gedu-user-id", "alice@gamer.sog.gg", "ok");
    expectAuditLine("gedu-user-id", "bob@gedu.sog.gg", "ok");
    expectAuditLine("gedu-user-id", "carol", "not_found");
  });

  it("passes the submitted usernames straight to the batch reset", async () => {
    authenticated("admin");
    mockResetPasswords.mockResolvedValue([
      { ok: true, upn: "a@gamer.sog.gg", password: "Sogverse01", forceChange: false },
      { ok: true, upn: "b@gamer.sog.gg", password: "Sogverse02", forceChange: false },
    ]);
    await POST(createRequest({ usernames: ["a", "b"] }));
    // One call for the whole batch — that is what makes the Azure token a
    // once-per-request cost rather than a per-username one.
    expect(mockResetPasswords).toHaveBeenCalledTimes(1);
    expect(mockResetPasswords).toHaveBeenCalledWith(["a", "b"]);
    expectAuditLine("admin-user-id", "a@gamer.sog.gg", "ok");
    expectAuditLine("admin-user-id", "b@gamer.sog.gg", "ok");
  });

  it("answers 200 with failure rows even when every reset failed", async () => {
    // A failed reset is data the card renders in a row, not a failed request.
    authenticated("admin");
    mockResetPasswords.mockResolvedValue([
      { ok: false, code: "azure_auth" },
      { ok: false, code: "graph_error", status: 503 },
    ]);

    const response = await POST(createRequest({ usernames: ["a", "b"] }));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.results).toEqual([
      { username: "a", ok: false, error: { code: "azure_auth" } },
      { username: "b", ok: false, error: { code: "graph_error", status: 503 } },
    ]);
    expectAuditLine("admin-user-id", "a", "azure_auth");
    expectAuditLine("admin-user-id", "b", "graph_error");
  });

  it("carries the unsupported-domain refusal to the wire as a code", async () => {
    // Unreachable through this route's own schema, which 400s such a batch —
    // the code exists for the callers that do not come through it (the Discord
    // command) and as the answer if the schema ever loosens. Pinning the
    // mapping is what stops it travelling as a payload the card has no message
    // for.
    authenticated("admin");
    mockResetPasswords.mockResolvedValue([
      {
        ok: false,
        code: "unsupported_domain",
        domains: ["gamer.sog.gg", "gedu.sog.gg"],
      },
    ]);

    const response = await POST(createRequest({ usernames: ["alice"] }));

    expect(response.status).toBe(200);
    expect((await response.json()).results).toEqual([
      {
        username: "alice",
        ok: false,
        error: {
          code: "unsupported_domain",
          domains: ["gamer.sog.gg", "gedu.sog.gg"],
        },
      },
    ]);
    expectAuditLine("admin-user-id", "alice", "unsupported_domain");
  });

  it("never puts a password in the log line", async () => {
    authenticated("admin");
    mockResetPasswords.mockResolvedValue([
      { ok: true, upn: "alice@gamer.sog.gg", password: "Sogverse42", forceChange: false },
    ]);

    await POST(createRequest({ usernames: ["alice"] }));

    const line = expectAuditLine("admin-user-id", "alice@gamer.sog.gg", "ok");
    expect(line.join(" ")).not.toContain("Sogverse42");
  });

  it("logs one line per reset when a batch names one account twice", async () => {
    // A bare name and its own address are two entries and one mailbox; the
    // module resets it once and answers both rows identically, so a second log
    // line here would record a reset that never happened.
    authenticated("admin");
    const reset = {
      ok: true,
      upn: "alice@gamer.sog.gg",
      password: "Sogverse42",
      forceChange: false,
    };
    mockResetPasswords.mockResolvedValue([reset, reset]);

    const response = await POST(
      createRequest({ usernames: ["alice", "alice@gamer.sog.gg"] }),
    );

    // Two rows on screen, both carrying the password that actually works.
    const { results } = await response.json();
    expect(results).toHaveLength(2);
    expect(results[0].password).toBe(results[1].password);
    expect(results.map((r: { username: string }) => r.username)).toEqual([
      "alice",
      "alice@gamer.sog.gg",
    ]);

    expectAuditLine("admin-user-id", "alice@gamer.sog.gg", "ok");
  });
});
