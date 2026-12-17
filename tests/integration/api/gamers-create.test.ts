import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import { POST } from "@/app/api/gamers/create/route";
import { NextResponse } from "next/server";
import { advertisedProductDetails } from "@/lib/marketing-events";
import { expectLogged } from "../../helpers/console";

// --- Mocks ---

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockCreateUser = vi.fn();
const mockDeleteUser = vi.fn();
const mockRpc = vi.fn();
// The shared create helper's delete of a leftover sign-in with no profile
// holding the address, asked after any failed create: the id it deleted, or
// NULL when an account or nobody holds the address.
const mockLeftoverDelete = vi.fn(
  async (_args: unknown): Promise<{ data: string | null; error: null }> => ({
    data: null,
    error: null,
  }),
);
// Who holds the address, profile or not, asked after a failed create or
// address change that freed nothing: NULL, nobody, unless a test says so.
const mockHolderLookup = vi.fn(
  async (_args: unknown): Promise<{ data: string | null; error: null }> => ({
    data: null,
    error: null,
  }),
);
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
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
  })),
}));

const mockSendGamerWelcomeEmail = vi.fn();
vi.mock("@/lib/gamer-welcome.server", () => ({
  sendGamerWelcomeEmail: (...args: unknown[]) => mockSendGamerWelcomeEmail(...args),
}));

// The child-added conversion, mocked at its own module boundary: what this
// suite pins is WHETHER the route reports and with what. What each platform is
// sent, and the consent gate, are the reporters' own suites' subject.
const mockReportAdConversion = vi.fn();
vi.mock("@/lib/ad-conversions.server", () => ({
  reportAdConversion: (...args: unknown[]) => mockReportAdConversion(...args),
}));

// The parent's account is read by its own module; here only which client and
// id the route hands it, and that its answer is what the report carries.
const mockReadAdProfile = vi.fn();
vi.mock("@/lib/ad-account.server", () => ({
  readAdProfile: (...args: unknown[]) => mockReadAdProfile(...args),
}));

// Whether a product is advertised is decided by its row, read by its own
// module; here only what the route hands it and does with its answer.
const mockAdvertisedProductFor = vi.fn();
vi.mock("@/lib/advertised-product.server", () => ({
  advertisedProductFor: (...args: unknown[]) => mockAdvertisedProductFor(...args),
}));

// The report is handed to the post-response hook. Capture the deferred work
// instead of letting the hook run it — outside a request scope there is
// nothing to keep alive.
const deferred: unknown[] = [];
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (work: unknown) => {
      deferred.push(work);
    },
  };
});

/** Run the work handed to the post-response hook, as the platform would. */
async function runDeferred(): Promise<void> {
  for (const work of deferred) {
    if (typeof work === "function") await work();
    else await work;
  }
}

// --- Helpers ---

/** The parent's own profile, whose last name and locale the new gamer inherits. */
function mockAuthenticated(lastName = "Parentson") {
  mockRequireRole.mockResolvedValue({
    user: { id: "customer-123" },
    profile: { role: "customer", last_name: lastName, locale: "fi" },
    supabase: {},
  });
}

function createRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost:3000/api/gamers/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const validBody = {
  firstName: "New Gamer",
  birthYear: 2015, birthMonth: 6,
  gender: "boy",
  // Every valid body carries it: without the parent's declaration about this
  // child the schema answers 400 before the handler runs, which is the subject
  // of its own describe below rather than a condition every other case has to
  // work around.
  guardianAttested: true,
};

// --- Tests ---

describe("POST /api/gamers/create — birth month validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return 400 when the birth month is missing", async () => {
    mockAuthenticated();

    const { birthMonth: _, ...body } = validBody;
    const response = await POST(createRequest(body));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("birthMonth");
  });

  it("should return 400 when the birth month is in the future", async () => {
    mockAuthenticated();

    const now = new Date();
    const response = await POST(
      createRequest({
        ...validBody,
        birthYear: now.getUTCFullYear() + 1,
        birthMonth: now.getUTCMonth() + 1,
      }),
    );
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("future");
  });

  it.each([0, 13])("should return 400 for birth month %i", async (birthMonth) => {
    mockAuthenticated();

    const response = await POST(createRequest({ ...validBody, birthMonth }));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("birthMonth");
  });

  it("should return 400 for a date where the year and month go", async () => {
    // A day has nowhere to go: a body carrying a full date is refused rather
    // than read for its year and month.
    mockAuthenticated();

    const { birthYear: _y, birthMonth: _m, ...rest } = validBody;
    const response = await POST(
      createRequest({ ...rest, dateOfBirth: "2015-06-15" }),
    );

    expect(response.status).toBe(400);
  });

  it("should return 401 when unauthenticated", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const response = await POST(createRequest(validBody));
    expect(response.status).toBe(401);
  });

  it("should return 403 for non-customer roles", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json(
        { error: "Switch to a parent account to add a gamer." },
        { status: 403 },
      ),
    );

    const response = await POST(createRequest(validBody));
    expect(response.status).toBe(403);
  });
});

describe("POST /api/gamers/create — v1 minimal body (auto-generated email, passwordless, optional gender)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("accepts a body with only firstName + birth month and creates a passwordless auth user", async () => {
    mockAuthenticated();
    // Stop the flow at createUser so we can inspect what got passed.
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { message: "mock-stop" },
    });

    await POST(createRequest({ firstName: "Lily", birthYear: 2018, birthMonth: 4, guardianAttested: true }));

    expect(mockCreateUser).toHaveBeenCalledTimes(1);
    const callArg = z
      .object({
        email: z.string(),
      })
      .parse(mockCreateUser.mock.calls[0][0]);
    // Opaque internal email local-part shape: "g" + 16 hex chars.
    expect(callArg.email).toMatch(/^g[0-9a-f]{16}@gamer\.sogverse\.internal$/);
    // Absence, not an undefined value: vitest's toHaveProperty checks
    // hasOwnProperty first, so `password: undefined` would read as present and
    // fail this — which is what we want, since sending the key at all is the
    // regression. The reason there is no password lives at the route.
    expect(mockCreateUser.mock.calls[0][0]).not.toHaveProperty("password");
    // With the password gone this is the last field in the call that the
    // account depends on: without it the gamer is created unconfirmed and the
    // parent's switch into them fails.
    expect(mockCreateUser.mock.calls[0][0]).toMatchObject({ email_confirm: true });
    expectLogged("error", "gamer creation: createUser failed { message: 'mock-stop' }");
  });

  it("rejects an invalid gender value", async () => {
    mockAuthenticated();

    const response = await POST(
      createRequest({
        firstName: "Lily",
        birthYear: 2018, birthMonth: 4,
        gender: "robot",
        guardianAttested: true,
      }),
    );
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("gender");
  });

  it("accepts a missing/null gender (no longer required)", async () => {
    mockAuthenticated();
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { message: "mock-stop" },
    });

    const response = await POST(
      createRequest({ firstName: "Lily", birthYear: 2018, birthMonth: 4, guardianAttested: true }),
    );

    // 400 from createUser's mock-stop, not from a gender validation error.
    // The provider's own message is logged rather than forwarded, so the
    // body is this route's own copy — what matters here is that no gender
    // issue was raised on the way.
    const data = await response.json();
    expect(data.error).not.toContain("gender");
    expect(response.status).toBe(400);
    expectLogged("error", "gamer creation: createUser failed { message: 'mock-stop' }");
  });
});

describe("POST /api/gamers/create — atomic create_gamer RPC", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthenticated();
    mockCreateUser.mockResolvedValue({
      data: { user: { id: "new-gamer-id" } },
      error: null,
    });
    // Supabase's deleteUser resolves an { error } shape (it doesn't throw); the
    // route's cleanup helper destructures it, so the mock must mirror that.
    mockDeleteUser.mockResolvedValue({ error: null });
  });

  it("calls create_gamer with the verified parent id and gamer details", async () => {
    mockRpc.mockResolvedValue({ error: null });

    const response = await POST(createRequest(validBody));
    const data = await response.json();

    expect(mockRpc).toHaveBeenCalledWith(
      "create_gamer",
      expect.objectContaining({
        p_gamer_id: "new-gamer-id",
        p_parent_id: "customer-123",
        p_first_name: "New Gamer",
        p_last_name: "Parentson",
        p_birth_year: 2015,
        p_birth_month: 6,
        p_gender: "boy",
        // The parent's declaration about this child, recorded by the RPC in the
        // same transaction as the child. Pinned here because the route is the
        // only thing carrying it from the box to the database.
        p_guardian_attested: true,
      }),
    );
    // Returns just the new gamer's id (no read-back) — the only thing callers use.
    expect(response.status).toBe(200);
    expect(data).toEqual({ gamerId: "new-gamer-id" });
    // Happy path never rolls back the auth user.
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  // 23505 is in this list on purpose: a unique violation is as internal as any
  // other failure here, and pinning it alongside an ordinary one keeps it from
  // being special-cased into a refusal the parent sees.
  it.each([
    ["P0001", "boom"],
    ["23505", "duplicate key"],
  ])(
    "deletes the orphaned auth user and returns a friendly 500 when the RPC fails with %s",
    async (code, message) => {
      mockRpc.mockResolvedValue({ error: { code, message } });

      const response = await POST(createRequest(validBody));
      const data = await response.json();

      expect(response.status).toBe(500);
      // The raw Postgres error text never reaches the client.
      expect(data.error).not.toContain(message);
      expect(data.error).toBe("Something went wrong creating the gamer. Please try again.");
      // No code on any failure — the client has one localized generic and uses it.
      expect(data.code).toBeUndefined();
      expect(mockDeleteUser).toHaveBeenCalledWith("new-gamer-id");
      expectLogged("error", `create_gamer RPC failed { code: '${code}', message: '${message}' }`);
    },
  );
});

/**
 * **The guardian declaration**: the adult states that this child is
 * theirs, or that they are the child's legal guardian, having been given the
 * Privacy Policy to read.
 *
 * What these cases are about is WHERE it is refused. The schema is the first
 * thing the route runs, so an unticked box costs nothing — no auth user is
 * minted, no third party is asked about a game handle, and there is nothing to
 * compensate away. A refusal further in would be correct and expensive; a
 * refusal here is correct and free, and the assertions below pin it by what did
 * NOT happen rather than by the status alone.
 */
describe("POST /api/gamers/create — the guardian declaration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthenticated();
    mockCreateUser.mockResolvedValue({
      data: { user: { id: "new-gamer-id" } },
      error: null,
    });
    mockDeleteUser.mockResolvedValue({ error: null });
    mockRpc.mockResolvedValue({ error: null });
  });

  it.each([
    ["absent", {}],
    ["false", { guardianAttested: false }],
    ["a non-boolean", { guardianAttested: "yes" }],
  ])("refuses 400 when the declaration is %s, and writes nothing", async (_label, override) => {
    const { guardianAttested: _omitted, ...withoutDeclaration } = validBody;
    const response = await POST(
      createRequest({ ...withoutDeclaration, ...override }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    // Nothing was created, so there is nothing to compensate away either.
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("passes the declaration through to the RPC when it is true", async () => {
    const response = await POST(createRequest(validBody));

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith(
      "create_gamer",
      expect.objectContaining({ p_guardian_attested: true }),
    );
  });
});

describe("POST /api/gamers/create — the sign-in modes", () => {
  /**
   * The mode decides what auth user is created, and the three shapes are
   * genuinely different accounts rather than one account with a flag. What each
   * case pins is the pair that has to agree: the address GoTrue is given, and
   * whether a password goes with it.
   */
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthenticated();
    mockCreateUser.mockResolvedValue({
      data: { user: { id: "new-gamer-id" } },
      error: null,
    });
    mockDeleteUser.mockResolvedValue({ error: null });
    mockRpc.mockResolvedValue({ error: null });
    mockSendGamerWelcomeEmail.mockResolvedValue(undefined);
  });

  const base = {
    firstName: "Aino",
    birthYear: 2015, birthMonth: 6,
    guardianAttested: true,
  };

  it("defaults to `parent`: a random handle, no password, no mail", async () => {
    // Absent rather than sent, because a client that predates the modes — a
    // cached bundle, a page open across a deploy — must still create the
    // switch-only account it has always created.
    const response = await POST(createRequest(base));

    expect(response.status).toBe(200);
    const [created] = mockCreateUser.mock.calls[0];
    expect(created.email).toMatch(/^g[0-9a-f]{16}@gamer\.sogverse\.internal$/);
    expect(created.password).toBeUndefined();
    expect(mockRpc).toHaveBeenCalledWith(
      "create_gamer",
      expect.objectContaining({ p_sign_in: "parent" }),
    );
    expect(mockSendGamerWelcomeEmail).not.toHaveBeenCalled();
  });

  it("`username`: the handle becomes the address, and the password is set", async () => {
    const response = await POST(
      createRequest({
        ...base,
        signIn: "username",
        username: "Aino",
        password: "a good password",
      }),
    );

    expect(response.status).toBe(200);
    const [created] = mockCreateUser.mock.calls[0];
    // Normalised on the way in, so GoTrue's uniqueness on the address is what
    // makes the username unique — one username can only ever be one account.
    expect(created.email).toBe("aino@gamer.sogverse.internal");
    expect(created.password).toBe("a good password");
    expect(mockRpc).toHaveBeenCalledWith(
      "create_gamer",
      expect.objectContaining({ p_sign_in: "username" }),
    );
    expect(mockSendGamerWelcomeEmail).not.toHaveBeenCalled();
  });

  // The sign-in is only that: `create_gamer` writes the profile, copying the
  // parent's locale itself, and nothing reads the auth user's metadata — so it
  // carries the dashboard label and nothing else, in every mode.
  it.each([
    { signIn: "parent" },
    { signIn: "username", username: "Aino", password: "a good password" },
    { signIn: "email", email: "aino@example.com" },
  ])("creates a `$signIn` sign-in carrying only the dashboard label", async (mode) => {
    const response = await POST(createRequest({ ...base, ...mode }));

    expect(response.status).toBe(200);
    expect(mockCreateUser.mock.calls[0][0].user_metadata).toEqual({
      display_name: "Aino Parentson",
    });
  });

  it("normalises the address before it becomes the account", async () => {
    // GoTrue lowercases on the way in, so a parent typing capitals must produce
    // the row GoTrue will actually hold — not a second spelling of it that every
    // later comparison then has to fold for itself.
    const response = await POST(
      createRequest({ ...base, signIn: "email", email: "  Aino@Example.COM " }),
    );

    expect(response.status).toBe(200);
    expect(mockCreateUser.mock.calls[0][0].email).toBe("aino@example.com");
  });

  it("refuses an address in our own synthetic domain, creating nothing", async () => {
    // `@gamer.sogverse.internal` is the namespace the other two modes live in: a
    // random handle, or a username-derived one whose uniqueness IS the username's.
    // An address typed into this field that landed there would promise a mailbox
    // nobody can read — or claim a handle that belongs to another child.
    const response = await POST(
      createRequest({ ...base, signIn: "email", email: "AINO@gamer.sogverse.internal" }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("`email`: the real address, NO password, and the welcome mail", async () => {
    const response = await POST(
      createRequest({ ...base, signIn: "email", email: "aino@example.com" }),
    );

    expect(response.status).toBe(200);
    const [created] = mockCreateUser.mock.calls[0];
    expect(created.email).toBe("aino@example.com");
    // Deliberately passwordless: the child verifies the address first and then
    // sets a password through the ordinary reset flow.
    expect(created.password).toBeUndefined();
    expect(mockSendGamerWelcomeEmail).toHaveBeenCalledWith(
      expect.objectContaining({ gamerId: "new-gamer-id" }),
    );
  });

  it("a failed welcome mail does not fail the creation", async () => {
    mockSendGamerWelcomeEmail.mockRejectedValue(new Error("brevo is down"));

    const response = await POST(
      createRequest({ ...base, signIn: "email", email: "aino@example.com" }),
    );

    // The account is the outcome the parent asked for and it exists by now; the
    // link can be sent again from the child's card.
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ gamerId: "new-gamer-id" });
    expectLogged("error", "gamer creation: welcome email failed Error: brevo is down");
  });

  // -- The pairing rules, refused by the schema before anything is created --

  it.each([
    ["username with no password", { signIn: "username", username: "aino" }],
    ["username with no username", { signIn: "username", password: "a good password" }],
    [
      "username with an email address",
      {
        signIn: "username",
        username: "aino",
        password: "a good password",
        email: "aino@example.com",
      },
    ],
    ["email with no address", { signIn: "email" }],
    [
      "email with a password",
      { signIn: "email", email: "aino@example.com", password: "a good password" },
    ],
    ["parent with a username", { signIn: "parent", username: "aino" }],
    ["parent with an address", { signIn: "parent", email: "aino@example.com" }],
    ["parent with a password", { signIn: "parent", password: "a good password" }],
  ])("refuses %s with 400, creating nothing", async (_name, credentials) => {
    const response = await POST(createRequest({ ...base, ...credentials }));

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("refuses a username that is not 3-20 letters or digits", async () => {
    const response = await POST(
      createRequest({
        ...base,
        signIn: "username",
        username: "ai no!",
        password: "a good password",
      }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("holds the child's password to the same bar as their parent's", async () => {
    const response = await POST(
      createRequest({ ...base, signIn: "username", username: "aino", password: "short" }),
    );
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("at least 8 characters");
  });

  // -- Refusals the parent can act on --

  it("answers 409 USERNAME_TAKEN when the handle is already an address", async () => {
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { code: "email_exists", message: "email already registered" },
    });

    const response = await POST(
      createRequest({
        ...base,
        signIn: "username",
        username: "taken",
        password: "a good password",
      }),
    );
    const data = await response.json();

    expect(response.status).toBe(409);
    // In username mode the address IS the username, so naming the email field
    // would point at a form field this parent does not have.
    expect(data.code).toBe("USERNAME_TAKEN");
    expectLogged("error", "gamer creation: createUser failed { code: 'email_exists', message: 'email already registered' }");
  });

  // A direct GoTrue sign-up on the synthetic domain leaves an auth row with no
  // profile. It must not squat the username: the create deletes that row and
  // takes the handle, never adopting the row and whatever identity it holds.
  it("takes a username held only by a leftover sign-in, deleting it rather than adopting it", async () => {
    const LEFTOVER_ID = "66666666-6666-4666-8666-666666666666";
    mockCreateUser
      .mockResolvedValueOnce({
        data: null,
        error: { code: "email_exists", message: "email already registered" },
      })
      .mockResolvedValueOnce({
        data: { user: { id: "new-gamer-id" } },
        error: null,
      });
    mockLeftoverDelete.mockResolvedValueOnce({ data: LEFTOVER_ID, error: null });

    const response = await POST(
      createRequest({
        ...base,
        signIn: "username",
        username: "squatted",
        password: "a good password",
      }),
    );

    expect(response.status).toBe(200);
    expect(mockLeftoverDelete).toHaveBeenCalledWith({
      p_email: "squatted@gamer.sogverse.internal",
    });
    expect(mockDeleteUser).not.toHaveBeenCalled();
    expect(mockCreateUser).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenCalledWith(
      "create_gamer",
      expect.objectContaining({ p_gamer_id: "new-gamer-id" }),
    );
    expectLogged("warn", `[auth-email] deleted leftover auth user ${LEFTOVER_ID}, which held an address another write needed`);
  });

  it("answers 409 EMAIL_TAKEN when the address already has an account", async () => {
    mockCreateUser.mockResolvedValue({
      data: null,
      error: { code: "email_exists", message: "email already registered" },
    });

    const response = await POST(
      createRequest({ ...base, signIn: "email", email: "taken@example.com" }),
    );
    const data = await response.json();

    expect(response.status).toBe(409);
    expect(data.code).toBe("EMAIL_TAKEN");
    expectLogged("error", "gamer creation: createUser failed { code: 'email_exists', message: 'email already registered' }");
  });

  it("answers 403 PIN_REQUIRED when the family holds no PIN, and unwinds the auth user", async () => {
    // The gate on leaving a gamer session IS the parent's PIN, so a family may
    // not acquire a child account before it has one. P0025 is the RPC's own
    // SQLSTATE for exactly that refusal.
    mockRpc.mockResolvedValue({
      error: { code: "P0025", message: "PIN_REQUIRED" },
    });

    const response = await POST(createRequest(base));
    const data = await response.json();

    expect(response.status).toBe(403);
    expect(data.code).toBe("PIN_REQUIRED");
    // The RPC is transactional, so the database is untouched — but the auth
    // user created a step earlier would be orphaned without this.
    expect(mockDeleteUser).toHaveBeenCalledWith("new-gamer-id");
  });
});

describe("POST /api/gamers/create — the child-added conversion", () => {
  const PRODUCT_ID = "0f8b6c1e-3c2a-4d5e-9f60-7a8b9c0d1e2f";
  const EVENT_ID = "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c";
  const PRODUCT = advertisedProductDetails({
    id: PRODUCT_ID,
    topic: "roblox_studio",
    billing_mode: "paid",
    product_translations: [{ locale: "en", name: "Roblox Studio Club" }],
    product_prices: [{ currency: "eur", price_cents: 4900 }],
  });

  /** The parent's own session client, which the account is read on. */
  const PARENT_SESSION = { session: "the parent's" };
  const PARENT_ACCOUNT = {
    id: "customer-123",
    email: "parent@example.test",
    phone: "358401234567",
    firstName: "Paula",
    lastName: "Parentson",
    city: "Espoo",
    countryCode: "FI",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    deferred.length = 0;
    mockRequireRole.mockResolvedValue({
      user: { id: "customer-123" },
      profile: {
        role: "customer",
        last_name: "Parentson",
        email: "parent@example.test",
      },
      supabase: PARENT_SESSION,
    });
    mockReadAdProfile.mockResolvedValue({
      role: "customer",
      account: PARENT_ACCOUNT,
    });
    mockCreateUser.mockResolvedValue({
      data: { user: { id: "new-gamer-id" } },
      error: null,
    });
    mockDeleteUser.mockResolvedValue({ error: null });
    mockRpc.mockResolvedValue({ error: null });
  });

  // Added from an advertised product's sign-up panel: reported after the
  // response, naming that product on its own page, under the panel's id, as
  // the signed-in parent — and nothing about the child.
  it("reports a child added from an advertised product's panel, after the response", async () => {
    mockAdvertisedProductFor.mockResolvedValue(PRODUCT);

    const response = await POST(
      createRequest({ ...validBody, productId: PRODUCT_ID, eventId: EVENT_ID }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ gamerId: "new-gamer-id" });
    expect(deferred).toHaveLength(1);
    expect(mockAdvertisedProductFor).not.toHaveBeenCalled();
    expect(mockReportAdConversion).not.toHaveBeenCalled();

    await runDeferred();

    expect(mockAdvertisedProductFor).toHaveBeenCalledWith(PRODUCT_ID);
    expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
    const [request, conversion, account] = mockReportAdConversion.mock.calls[0];
    expect(request).toBeInstanceOf(Request);
    expect(conversion).toEqual({
      event: "child_added",
      product: PRODUCT,
      sourcePath: `/shop/${PRODUCT_ID}`,
      eventId: EVENT_ID,
    });
    // The parent's own account, read on their own session — never the new
    // child's.
    expect(mockReadAdProfile).toHaveBeenCalledWith(PARENT_SESSION, "customer-123");
    expect(account).toEqual(PARENT_ACCOUNT);
  });

  // The family's own dashboard sends no product: the child is still reported,
  // as the parent, on the dashboard's fixed path — no product, and nothing
  // even looked up.
  it("reports a child added from the dashboard without a product, on the dashboard's path", async () => {
    const response = await POST(createRequest({ ...validBody, eventId: EVENT_ID }));

    expect(response.status).toBe(200);
    expect(deferred).toHaveLength(1);
    await runDeferred();

    expect(mockAdvertisedProductFor).not.toHaveBeenCalled();
    expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
    const [, conversion, account] = mockReportAdConversion.mock.calls[0];
    expect(conversion).toEqual({
      event: "child_added",
      product: undefined,
      sourcePath: "/parent",
      eventId: EVENT_ID,
    });
    expect(account).toEqual(PARENT_ACCOUNT);
  });

  // An old client sending no id still reports; the fan-out mints one.
  it("still reports when no event id is sent", async () => {
    await POST(createRequest(validBody));
    await runDeferred();

    expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
    expect(mockReportAdConversion.mock.calls[0][1]).toMatchObject({
      event: "child_added",
      eventId: undefined,
    });
  });

  // Decided by the product row: an unadvertised, unknown or unreadable product
  // all answer undefined, and the report goes out naming none — still from the
  // product's page, where the parent was.
  it("reports without a product when the product is not one we advertise", async () => {
    mockAdvertisedProductFor.mockResolvedValue(undefined);

    const response = await POST(
      createRequest({ ...validBody, productId: PRODUCT_ID, eventId: EVENT_ID }),
    );
    await runDeferred();

    expect(response.status).toBe(200);
    expect(mockAdvertisedProductFor).toHaveBeenCalledWith(PRODUCT_ID);
    expect(mockReportAdConversion).toHaveBeenCalledTimes(1);
    expect(mockReportAdConversion.mock.calls[0][1]).toEqual({
      event: "child_added",
      product: undefined,
      sourcePath: `/shop/${PRODUCT_ID}`,
      eventId: EVENT_ID,
    });
  });

  it("reports nothing when the child was not created", async () => {
    mockRpc.mockResolvedValue({ error: { code: "XX000", message: "boom" } });

    const response = await POST(
      createRequest({ ...validBody, productId: PRODUCT_ID, eventId: EVENT_ID }),
    );

    expect(response.status).toBe(500);
    expect(deferred).toHaveLength(0);
    expectLogged("error", "create_gamer RPC failed { code: 'XX000', message: 'boom' }");
  });

  it.each([
    ["a product id", { productId: "not-a-uuid" }],
    ["an event id", { eventId: "not-a-uuid" }],
  ])("refuses %s that is not a UUID, and creates nothing", async (_, extra) => {
    const response = await POST(
      createRequest({ ...validBody, productId: PRODUCT_ID, ...extra }),
    );

    expect(response.status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });
});
