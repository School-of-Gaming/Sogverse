import { describe, it, expect, vi, beforeEach } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { POST } from "@/app/api/auth/forgot-password/route";
import { expectLogged } from "../../helpers/console";

// The route builds the emailed reset link's redirectTo via getOrigin(), which
// falls back to NEXT_PUBLIC_SITE_URL when the request carries no trusted Host
// (these mock requests don't). A fake value keeps the suite hermetic and
// exercises the production-representative path (untrusted Host → canonical
// origin). getOrigin reads process.env at call time, so setting it here works
// despite import hoisting.
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

// --- Mocks ---

const mockGenerateLink = vi.fn();
// The account the address belongs to, or null for an address no account holds —
// unknown to GoTrue, or held by an auth user that never became an account.
let mockProfile: { locale: string } | null = { locale: "en" };
const mockProfileEq = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    auth: {
      admin: {
        generateLink: (...args: unknown[]) => mockGenerateLink(...args),
      },
    },
    from: () => ({
      select: () => ({
        eq: (column: string, value: string) => {
          mockProfileEq(column, value);
          return {
            maybeSingle: () => Promise.resolve({ data: mockProfile, error: null }),
          };
        },
      }),
    }),
  })),
}));

const mockSendTransactionalEmail = vi.fn();
vi.mock("@/lib/brevo", () => ({
  sendTransactionalEmail: (...args: unknown[]) => mockSendTransactionalEmail(...args),
}));


// --- Helpers ---

function createRequest(body: Record<string, unknown>, headers?: Record<string, string>): Request {
  return new Request("http://localhost:3000/api/auth/forgot-password", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

// --- Tests ---

describe("POST /api/auth/forgot-password", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProfile = { locale: "en" };
    mockGenerateLink.mockResolvedValue({
      data: { properties: { hashed_token: "hashed-abc-123" } },
      error: null,
    });
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "msg-123" });
  });

  // -- User enumeration prevention --

  it("should return success for valid email", async () => {
    const response = await POST(createRequest({ email: "user@example.com" }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
  });

  it("should return success even when email does not exist (prevents enumeration)", async () => {
    mockProfile = null;

    const response = await POST(createRequest({ email: "nonexistent@example.com" }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  // An auth user with no profile — a provider sign-up never finished — is not an
  // account. A recovery link would put a password on that leftover row, so it is
  // answered exactly as an unknown address: 200, no link minted, nothing sent.
  it("mints and mails nothing for an address held by no account", async () => {
    mockProfile = null;

    const response = await POST(createRequest({ email: "leftover@example.com" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(mockGenerateLink).not.toHaveBeenCalled();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  // A profile holds the address lowercase, as GoTrue stored it; a capitalised
  // first letter from a phone keyboard must still find the account.
  it("finds the account by the lowercased address", async () => {
    await POST(createRequest({ email: "User@Example.com" }));

    expect(mockProfileEq).toHaveBeenCalledWith("email", "user@example.com");
    expect(mockSendTransactionalEmail).toHaveBeenCalled();
  });

  it("should return success when generateLink fails (prevents enumeration)", async () => {
    mockGenerateLink.mockResolvedValue({
      data: null,
      error: { message: "User not found" },
    });

    const response = await POST(createRequest({ email: "user@example.com" }));

    expect(response.status).toBe(200);
    expectLogged("error", "generateLink error: User not found");
    expect(await response.json()).toEqual({ success: true });
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("should return success for invalid email format (prevents enumeration)", async () => {
    const response = await POST(createRequest({ email: "not-an-email" }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockGenerateLink).not.toHaveBeenCalled();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("should return success for missing email field (prevents enumeration)", async () => {
    const response = await POST(createRequest({}));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockGenerateLink).not.toHaveBeenCalled();
  });

  // -- Happy path --

  it("should call generateLink with recovery type (no redirectTo — we email the token_hash, not the action_link)", async () => {
    await POST(createRequest({ email: "user@example.com" }));

    expect(mockGenerateLink).toHaveBeenCalledWith({
      type: "recovery",
      email: "user@example.com",
    });
  });

  // Regression: the emailed reset link's origin must come from the trusted
  // source (getOrigin → canonical NEXT_PUBLIC_SITE_URL here), never the
  // attacker-controllable Host header / request URL. This route is
  // unauthenticated and takes an arbitrary email, so a spoofed Host would mail
  // the victim a real recovery link pointing at the attacker's domain —
  // clicking it hands over the recovery token (account takeover).
  it("builds the emailed reset link off the trusted origin, ignoring a spoofed Host", async () => {
    // Both the URL and the Host header carry the attacker value, as a genuinely
    // spoofed request would — so this fails if the route ever regresses to
    // either `new URL(request.url).origin` or a raw Host read.
    const spoofed = new Request("https://evil.com/api/auth/forgot-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "evil.com" },
      body: JSON.stringify({ email: "victim@example.com" }),
    });
    await POST(spoofed);

    const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
    expect(htmlContent).toContain(`${SITE_ORIGIN}/reset-password?token_hash=`);
    expect(htmlContent).not.toContain("evil.com");
  });

  it("should send email via Brevo with the token_hash reset link on our domain", async () => {
    await POST(createRequest({ email: "user@example.com" }));

    expect(mockSendTransactionalEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "user@example.com",
        subject: "Reset your School of Gaming password",
        htmlContent: expect.stringContaining(
          `${SITE_ORIGIN}/reset-password?token_hash=hashed-abc-123&type=recovery`,
        ),
      })
    );
  });

  // The recipient here is locked out by definition, so a reply has to reach a
  // human. Omitting reply-to would silently point it at the unattended sending
  // address, which is the failure this asserts against — and the sender is one
  // constant now, so the mail is recognisably ours whatever locale it renders in.
  it("sends under the shared sender identity and replies to the support inbox", async () => {
    await POST(createRequest({ email: "user@example.com" }));

    expect(mockSendTransactionalEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        fromEmail: "sogverse@sog.gg",
        fromName: "School of Gaming",
        replyToEmail: "help@sog.gg",
      })
    );
  });

  // The email rides in the reset link as the username hint for the reset page's
  // hidden autocomplete="username" field (so password managers save the new
  // password against the right account). It's a hint, not a credential — but it
  // must be URL-encoded so a `+` or other reserved char survives.
  it("appends the URL-encoded account email as the password-manager username hint", async () => {
    await POST(createRequest({ email: "user+tag@example.com" }));

    const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
    expect(htmlContent).toContain("&email=user%2Btag%40example.com");
  });

  // -- Locale --

  // Every account has a locale from its creation, so the stored one decides the
  // mail and the browser's language plays no part.
  it("sends in the account's stored locale, whatever Accept-Language says", async () => {
    mockProfile = { locale: "fi" };

    await POST(createRequest(
      { email: "user@example.com" },
      { "Accept-Language": "en-US,en;q=0.9" },
    ));

    expect(mockSendTransactionalEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Nollaa School of Gaming -salasanasi",
      })
    );
  });

  // -- Error handling --

  it("should return success even when Brevo fails (prevents enumeration)", async () => {
    mockSendTransactionalEmail.mockRejectedValue(new Error("Brevo API error"));

    const response = await POST(createRequest({ email: "user@example.com" }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expectLogged("error", "Forgot password error: Brevo API error");
    expect(data.success).toBe(true);
  });

  it("answers 200 and mails nothing for a synthetic gamer address", async () => {
    // A child in username mode has an address nobody reads, and their password
    // is not theirs to reset in the first place — the parent sets it from the
    // child card. Refusing silently is the correct behaviour, not a limitation:
    // this route cannot report what it found without becoming an oracle.
    const response = await POST(
      createRequest({ email: "aino@gamer.sogverse.internal" }),
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockGenerateLink).not.toHaveBeenCalled();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });
});
