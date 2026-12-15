import { describe, it, expect, vi, beforeEach } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";

// The highest-value public route on the surface: it creates an account, with no
// session in play, from a body a stranger controls. There is no wrong-role case
// — there is no role — so what this file covers instead is the shape of that
// power: the account it creates is never privileged, the auth user is created
// only after every rejectable precondition has been checked, a failed account
// creation leaves no orphaned auth user behind, and no database text reaches
// the caller.

// The welcome mail's verification token is an HMAC over PIN_COOKIE_SECRET, read
// lazily at mint time — set before the route is imported. The links come from
// getOrigin(), which falls back to NEXT_PUBLIC_SITE_URL when the request carries
// no trusted Host (these mock requests don't).
process.env.PIN_COOKIE_SECRET = "route-test-gedu-register-secret";
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockSendTransactionalEmail = vi.fn();
vi.mock("@/lib/brevo", () => ({
  sendTransactionalEmail: (...args: unknown[]) =>
    mockSendTransactionalEmail(...args),
}));

const mockCreateUser = vi.fn();
const mockDeleteUser = vi.fn();
const mockRpc = vi.fn();
const mockLeftoverDelete = vi.fn();
// Who holds the address, profile or not, asked after a failed create or
// address change that freed nothing: NULL, nobody, unless a test says so.
const mockHolderLookup = vi.fn(
  async (_args: unknown): Promise<{ data: string | null; error: null }> => ({
    data: null,
    error: null,
  }),
);

// No `from` here on purpose: the route reaches the database only through the
// account-creation RPC. It used to query `minecraft_accounts` first to reject
// an already-linked account; sharing one is allowed now, so that read is gone.
// The leftover delete and the holder lookup are the shared create helper's,
// asked after a failed create.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        createUser: (...args: unknown[]) => mockCreateUser(...args),
        deleteUser: (...args: unknown[]) => mockDeleteUser(...args),
      },
    },
    rpc: (fn: string, args: unknown) =>
      fn === "delete_leftover_auth_user"
        ? mockLeftoverDelete(args)
        : fn === "auth_user_for_email"
          ? mockHolderLookup(args)
          : mockRpc(fn, args),
  }),
}));

const mockLookupMinecraftUser = vi.fn();
vi.mock("@/lib/mojang", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mojang")>();
  return {
    ...actual,
    lookupMinecraftUser: (...args: unknown[]) => mockLookupMinecraftUser(...args),
  };
});

const mockLookupRobloxProfile = vi.fn();
vi.mock("@/lib/roblox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/roblox")>();
  return {
    ...actual,
    lookupRobloxProfile: (...args: unknown[]) => mockLookupRobloxProfile(...args),
  };
});

import { POST } from "@/app/api/gedu/register/route";
import { GAME_USERNAME_MAX_LENGTH } from "@/lib/constants/game-platforms";
import { verifyEmailVerificationToken } from "@/lib/email-verification";
import { CONSENT_COOKIE_NAME } from "@/lib/consent";
import { attributionCookie } from "../../mocks/attribution-cookie";
import { asObject, getString } from "../../helpers/json";
import { INVISIBLE_ONLY_NAME } from "../../helpers/invisible-characters";

const NEW_USER_ID = "99999999-9999-4999-8999-999999999999";

const validBody = {
  email: "teacher@example.test",
  password: "a-long-enough-password",
  firstName: "Aino",
  lastName: "Virtanen",
  // The route strips a leading + and requires bare digits; it does not strip
  // separators, so the form sends the compact form.
  phone: "+358401234567",
  spokenLanguages: ["fi"],
  locale: "fi",
  locationIds: [],
};

function registerRequest(body: unknown, rawBody?: string): Request {
  return new Request("http://localhost:3000/api/gedu/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody ?? JSON.stringify(body),
  });
}

/**
 * The same registration, arriving with a `sog_consent` cookie already set —
 * which is what decides whether the UTM attribution is persisted at all.
 */
function registerRequestWithConsent(
  consent: { analytics: boolean; marketing: boolean },
  body: unknown,
  attribution = "",
): Request {
  const value = encodeURIComponent(
    JSON.stringify({
      v: 2,
      at: "2026-09-14T10:15:00.000Z",
      analytics: consent.analytics,
      marketing: consent.marketing,
    }),
  );
  return new Request("http://localhost:3000/api/gedu/register", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `locale=en; ${CONSENT_COOKIE_NAME}=${value}; ${attribution}`,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/gedu/register", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLookupMinecraftUser.mockResolvedValue({ uuid: "mc-uuid-1" });
    mockLookupRobloxProfile.mockResolvedValue({
      username: "builderman",
      userId: 156,
      displayName: "builderman",
      avatarUrl: null,
      headshotUrl: null,
    });
    mockCreateUser.mockResolvedValue({
      data: { user: { id: NEW_USER_ID, email: validBody.email } },
      error: null,
    });
    mockRpc.mockResolvedValue({ error: null });
    mockLeftoverDelete.mockResolvedValue({ data: null, error: null });
    mockDeleteUser.mockResolvedValue({ error: null });
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "msg-1" });
  });

  /** The single link the welcome mail carries a signed token on. */
  function sentVerificationUrl(): string {
    const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
    const match = /https:\/\/[^"']*\/verify-email\?token=[^"'&]*/.exec(htmlContent);
    expect(match, "no verification link in the sent mail").not.toBeNull();
    return match![0];
  }

  // -- Public posture --

  it("registers with no session and never consults the role gate", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(mockRequireRole).not.toHaveBeenCalled();
  });

  // -- Input --

  it("returns 400 for malformed JSON", async () => {
    const response = await POST(registerRequest(null, "{not-json"));

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for a body that fails the contract schema", async () => {
    const response = await POST(
      registerRequest({ ...validBody, email: "not-an-email" }),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("email");
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for a body naming no locale, before creating anything", async () => {
    const { locale: _omitted, ...noLocale } = validBody;
    const response = await POST(registerRequest(noLocale));

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for an address in our own synthetic gamer domain", async () => {
    // `@gamer.sogverse.internal` is the namespace a child's username-mode
    // account lives in, and GoTrue's uniqueness on the address is what makes a
    // username unique. A stranger registering there would squat the handle a
    // family later picks for their child — so a PUBLIC registration refuses the
    // domain outright, before anything is created.
    const response = await POST(
      registerRequest({ ...validBody, email: "aino@gamer.sogverse.internal" }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for a password below the contract minimum", async () => {
    const response = await POST(
      registerRequest({ ...validBody, password: "short" }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns 400 for an unusable phone number, before creating anything", async () => {
    const response = await POST(
      registerRequest({ ...validBody, phone: "12" }),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("Invalid phone number");
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  /**
   * **The decision, on the public registration form: no handle is refused for
   * its shape.** A name with spaces was a 400 here once, and Mojang has issued
   * names our old rule called impossible — so an educator's real handle could
   * block a registration that has nothing to do with Minecraft. Now the name is
   * recorded either way; only its uuid depends on what Mojang says.
   */
  it("registers an educator whose Minecraft name our old format rule called impossible", async () => {
    mockLookupMinecraftUser.mockResolvedValue(null);

    const response = await POST(
      registerRequest({ ...validBody, minecraftUsername: "no spaces allowed" }),
    );

    expect(response.status).toBe(200);
    expect(mockLookupMinecraftUser).toHaveBeenCalledWith("no spaces allowed");
    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(args.p_minecraft_username).toBe("no spaces allowed");
    expect(args.p_minecraft_uuid).toBe("");
  });

  // The one refusal left, and it still lands before `createUser` burns the email
  // irreversibly — which is the whole reason the ordering matters.
  it("returns 400 for a Minecraft username past the length bound, before creating anything", async () => {
    const response = await POST(
      registerRequest({
        ...validBody,
        minecraftUsername: "a".repeat(GAME_USERNAME_MAX_LENGTH + 1),
      }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  // -- Happy path --

  it("creates the auth user and then the account on it, returning only the new id", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: NEW_USER_ID });
    expect(mockRpc).toHaveBeenCalledWith(
      "create_gedu",
      expect.objectContaining({ p_user_id: NEW_USER_ID, p_first_name: "Aino" }),
    );
  });

  it("creates the account in the registration locale", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith(
      "create_gedu",
      expect.objectContaining({ p_locale: "fi" }),
    );
  });

  // The auth user is only the sign-in: nothing reads its metadata to build the
  // account, so it carries the dashboard label and nothing else.
  it("sends only the dashboard label as signup metadata", async () => {
    await POST(registerRequest(validBody));

    expect(
      asObject(asObject(mockCreateUser.mock.calls[0][0]).user_metadata),
    ).toEqual({ display_name: "Aino Virtanen" });
  });

  it("normalizes the phone to the digits the profile CHECK accepts", async () => {
    await POST(registerRequest(validBody));

    expect(getString(mockRpc.mock.calls[0][1], "p_phone")).toMatch(
      /^\d{7,15}$/,
    );
  });

  it("never passes a role — the account is created an unverified gedu by the RPC", async () => {
    // Self-registration must not be able to name its own privileges, so no
    // role, verification flag or admin field is passed from the request.
    await POST(
      registerRequest({ ...validBody, role: "admin", isVerified: true }),
    );

    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(Object.keys(args)).not.toContain("p_role");
    expect(JSON.stringify(args)).not.toContain("admin");
  });

  // -- Minecraft --

  it("registers an educator on a Minecraft account someone else already holds", async () => {
    // Sharing is allowed, so there is no pre-check to fail and no conflict to
    // report — the resolved name and uuid go straight to the RPC.
    mockLookupMinecraftUser.mockResolvedValue({ uuid: "shared-uuid" });

    const response = await POST(
      registerRequest({ ...validBody, minecraftUsername: "Notch" }),
    );

    expect(response.status).toBe(200);
    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(args.p_minecraft_username).toBe("Notch");
    expect(args.p_minecraft_uuid).toBe("shared-uuid");
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("passes an empty uuid when Mojang cannot resolve the username", async () => {
    // An unresolvable name is still recorded; the RPC NULLIFs the empty uuid.
    mockLookupMinecraftUser.mockResolvedValue(null);

    const response = await POST(
      registerRequest({ ...validBody, minecraftUsername: "Notch" }),
    );

    expect(response.status).toBe(200);
    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(args.p_minecraft_username).toBe("Notch");
    expect(args.p_minecraft_uuid).toBe("");
  });

  // -- Roblox --
  //
  // Same shape one platform over, with one difference that matters: the account
  // id is an int64, and it reaches the RPC as *text* because '' is this
  // function's sentinel for every absent optional argument and a bigint
  // parameter could not carry it.

  // The Roblox half of the same decision: two underscores is something Roblox's
  // signup page refuses today and its older accounts carry, so it is Roblox's
  // answer that decides — and even that only decides the account id.
  it("registers an educator whose Roblox handle our old format rule called impossible", async () => {
    mockLookupRobloxProfile.mockResolvedValue(null);

    const response = await POST(
      registerRequest({ ...validBody, robloxUsername: "a_b_c" }),
    );

    expect(response.status).toBe(200);
    expect(mockLookupRobloxProfile).toHaveBeenCalledWith("a_b_c");
    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(args.p_roblox_username).toBe("a_b_c");
    expect(args.p_roblox_user_id).toBe("");
  });

  it("returns 400 for a Roblox username past the length bound, before creating anything", async () => {
    const response = await POST(
      registerRequest({
        ...validBody,
        robloxUsername: "a".repeat(GAME_USERNAME_MAX_LENGTH + 1),
      }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("passes the resolved Roblox account id as a decimal string", async () => {
    const response = await POST(
      registerRequest({ ...validBody, robloxUsername: "builderman" }),
    );

    expect(response.status).toBe(200);
    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(args.p_roblox_username).toBe("builderman");
    expect(args.p_roblox_user_id).toBe("156");
  });

  it("passes an empty account id when Roblox cannot resolve the handle", async () => {
    mockLookupRobloxProfile.mockResolvedValue(null);

    const response = await POST(
      registerRequest({ ...validBody, robloxUsername: "nobody_here" }),
    );

    expect(response.status).toBe(200);
    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(args.p_roblox_username).toBe("nobody_here");
    expect(args.p_roblox_user_id).toBe("");
  });

  it("passes both sentinels when the educator gave no game handles at all", async () => {
    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(mockLookupRobloxProfile).not.toHaveBeenCalled();
    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(args.p_roblox_username).toBe("");
    expect(args.p_roblox_user_id).toBe("");
    expect(args.p_minecraft_username).toBe("");
  });

  /**
   * **A field the educator opened and left blank registers no account at all,
   * and that is the direction that changed.** A blank handle used to be refused
   * by a format rule; it now means the same thing as a field never touched, so
   * both spellings have to land on the RPC's empty sentinels — which is what
   * makes the function skip the account row rather than insert an empty one —
   * and neither may cost a call to a platform. The invisible case is the one
   * `.trim()` alone would let through, and it would create a row holding a name
   * that draws as nothing.
   */
  it.each([
    ["an empty string", ""],
    ["a blank string", "   "],
    ["only invisible characters", INVISIBLE_ONLY_NAME],
  ])("creates no game account row for %s in either field", async (_label, name) => {
    const response = await POST(
      registerRequest({
        ...validBody,
        minecraftUsername: name,
        robloxUsername: name,
      }),
    );

    expect(response.status).toBe(200);
    expect(mockLookupMinecraftUser).not.toHaveBeenCalled();
    expect(mockLookupRobloxProfile).not.toHaveBeenCalled();
    const args = asObject(mockRpc.mock.calls[0][1]);
    expect(args.p_minecraft_username).toBe("");
    expect(args.p_minecraft_uuid).toBe("");
    expect(args.p_roblox_username).toBe("");
    expect(args.p_roblox_user_id).toBe("");
  });

  // -- UTM attribution --
  //
  // The tag is read off the attribution cookie this request carried, and reaches
  // `create_gedu` as the same five `p_utm_*` arguments the parent path hands
  // `create_parent`. The educator never typed the values and cannot see them,
  // so a malformed one must not 400 them.
  //
  // And they are persisted only when the request's own consent cookie grants
  // MARKETING — the same ruling and the same server-side gate as the parent
  // route, because it is the same five columns on the same table.

  const GRANTED = { analytics: true, marketing: true };
  const ATTRIBUTION = attributionCookie({
    source: "Lynx",
    medium: "email",
    campaign: "lynx-summer-a",
    content: "jobs-board",
    term: "game educator",
  });

  function createArgs() {
    expect(mockRpc).toHaveBeenCalledTimes(1);
    return asObject(mockRpc.mock.calls[0][1]);
  }

  function expectNoUtmKeys() {
    const args = createArgs();
    expect(args).not.toHaveProperty("p_utm_source");
    expect(args).not.toHaveProperty("p_utm_medium");
    expect(args).not.toHaveProperty("p_utm_campaign");
    expect(args).not.toHaveProperty("p_utm_content");
    expect(args).not.toHaveProperty("p_utm_term");
  }

  it("passes valid utm values to the account creation when marketing consent was granted", async () => {
    const response = await POST(
      registerRequestWithConsent(GRANTED, validBody, ATTRIBUTION),
    );

    expect(response.status).toBe(200);
    expect(createArgs()).toMatchObject({
      p_utm_source: "Lynx",
      p_utm_medium: "email",
      p_utm_campaign: "lynx-summer-a",
      p_utm_content: "jobs-board",
      p_utm_term: "game educator",
    });
  });

  it("drops every utm key when the attribution cookie arrives with no consent cookie", async () => {
    const response = await POST(
      new Request("http://localhost:3000/api/gedu/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: ATTRIBUTION },
        body: JSON.stringify(validBody),
      }),
    );

    expect(response.status).toBe(200);
    expectNoUtmKeys();
  });

  it("drops every utm key on analytics-only", async () => {
    const response = await POST(
      registerRequestWithConsent(
        { analytics: true, marketing: false },
        validBody,
        ATTRIBUTION,
      ),
    );

    expect(response.status).toBe(200);
    expectNoUtmKeys();
  });

  it("drops every utm key when the educator rejected the banner outright", async () => {
    // A refusal is an answer, and the answer is no. It has to reach the same
    // place an unanswered banner does — the educator registers, the five
    // columns stay NULL.
    const response = await POST(
      registerRequestWithConsent(
        { analytics: false, marketing: false },
        validBody,
        ATTRIBUTION,
      ),
    );

    expect(response.status).toBe(200);
    expectNoUtmKeys();
  });

  it("registers successfully with the part emptied when a utm value is malformed", async () => {
    const response = await POST(
      registerRequestWithConsent(
        GRANTED,
        validBody,
        attributionCookie({ source: "=SUM(A1)", campaign: "lynx-summer-a" }),
      ),
    );

    // A 400 here would let whoever authored the marketing link break somebody
    // else's registration. The parts are independent, so the well-formed
    // campaign beside the refused source still lands, and the tag stays whole.
    expect(response.status).toBe(200);
    expect(createArgs()).toMatchObject({
      p_utm_source: "",
      p_utm_campaign: "lynx-summer-a",
    });
  });

  // Marketing cookies accepted is a captured tag, even of nothing.
  it("passes a tag of five empty parts when the educator arrived without any", async () => {
    const response = await POST(registerRequestWithConsent(GRANTED, validBody));

    expect(response.status).toBe(200);
    expect(createArgs()).toMatchObject({
      p_utm_source: "",
      p_utm_medium: "",
      p_utm_campaign: "",
      p_utm_content: "",
      p_utm_term: "",
    });
  });

  // A tab open across the deploy still posts the tag it held in memory. It must
  // be neither refused nor believed.
  it("ignores a utm field in the body", async () => {
    const response = await POST(
      registerRequestWithConsent(GRANTED, {
        ...validBody,
        utm: { campaign: "from-an-old-bundle" },
      }),
    );

    expect(response.status).toBe(200);
    expect(createArgs().p_utm_campaign).toBe("");
  });

  // -- The welcome mail --
  //
  // The last step, and the only one whose failure the educator never hears
  // about: the account is what they asked for and it exists by this point.

  it("mails a link whose token verifies against the address Supabase stored", async () => {
    await POST(registerRequest(validBody));

    const token =
      new URL(sentVerificationUrl()).searchParams.get("token") ?? "";
    await expect(
      verifyEmailVerificationToken(token, validBody.email),
    ).resolves.toBe(NEW_USER_ID);
  });

  it("sends under the shared sender identity, replying to the support inbox", async () => {
    await POST(registerRequest(validBody));

    expect(mockSendTransactionalEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: validBody.email,
        fromEmail: "sogverse@sog.gg",
        fromName: "School of Gaming",
        replyToEmail: "help@sog.gg",
      }),
    );
  });

  it("points the educator at their own dashboard and settings", async () => {
    await POST(registerRequest(validBody));

    const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
    expect(htmlContent).toContain(`${SITE_ORIGIN}/gedu`);
    expect(htmlContent).toContain(`${SITE_ORIGIN}/settings`);
  });

  it("renders the mail in the locale the form was being read in", async () => {
    await POST(registerRequest(validBody));

    // The fixture registers in Finnish, so an English subject would mean the
    // body's locale never reached the translator.
    const { subject } = mockSendTransactionalEmail.mock.calls[0][0];
    expect(subject).not.toBe(
      "Welcome to School of Gaming – your Gedu account",
    );
  });

  // Regression guard: the emailed link carries a signed token, so an origin
  // taken from the attacker-controllable Host would turn it into a phishing URL
  // the recipient has every reason to trust.
  it("builds the links off the trusted origin, ignoring a spoofed Host", async () => {
    await POST(
      new Request("https://evil.com/api/gedu/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", host: "evil.com" },
        body: JSON.stringify(validBody),
      }),
    );

    const { htmlContent } = mockSendTransactionalEmail.mock.calls[0][0];
    expect(htmlContent).toContain(
      `${SITE_ORIGIN}/verify-email?token=`,
    );
    expect(htmlContent).not.toContain("evil.com");
  });

  it("succeeds when the send throws, and keeps the account", async () => {
    mockSendTransactionalEmail.mockRejectedValue(new Error("Brevo 502"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: NEW_USER_ID });
    expect(mockDeleteUser).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("sends nothing when the account creation failed and the sign-in was rolled back", async () => {
    mockRpc.mockResolvedValue({
      error: { code: "23514", message: "check constraint" },
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await POST(registerRequest(validBody));

    expect(mockDeleteUser).toHaveBeenCalledWith(NEW_USER_ID);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  // -- Failure --

  it("answers 400 without echoing the auth provider's message when signup is refused", async () => {
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { message: "A user with this email address has already been registered" },
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await POST(registerRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).not.toContain("already been registered");
    // Taken by an account, so nothing was deleted to free it.
    expect(mockLeftoverDelete).toHaveBeenCalledWith({
      p_email: validBody.email,
    });
    expect(mockDeleteUser).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("replaces a leftover sign-in holding the address with a fresh one, never adopting it", async () => {
    const LEFTOVER_ID = "77777777-7777-4777-8777-777777777777";
    mockCreateUser
      .mockResolvedValueOnce({
        data: null,
        error: { code: "email_exists", message: "already registered" },
      })
      .mockResolvedValueOnce({
        data: { user: { id: NEW_USER_ID, email: validBody.email } },
        error: null,
      });
    mockLeftoverDelete.mockResolvedValue({ data: LEFTOVER_ID, error: null });
    const spy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await POST(registerRequest(validBody));

    expect(response.status).toBe(200);
    expect(mockDeleteUser).not.toHaveBeenCalled();
    expect(mockCreateUser).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenCalledWith(
      "create_gedu",
      expect.objectContaining({ p_user_id: NEW_USER_ID }),
    );
    spy.mockRestore();
  });

  it("answers 500 without echoing database text, and deletes the orphaned auth user", async () => {
    mockRpc.mockResolvedValue({
      error: {
        code: "23514",
        message: 'new row for relation "profiles" violates check constraint "profiles_phone_check"',
      },
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await POST(registerRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(500);
    expect(data.error).not.toContain("check constraint");
    expect(mockDeleteUser).toHaveBeenCalledWith(NEW_USER_ID);
    spy.mockRestore();
  });
});
