import { describe, it, expect, vi, beforeEach } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import { NextResponse } from "next/server";
import { POST } from "@/app/api/gedu/sessions/email-report/route";
import {
  SESSION_CANCELLED_SQLSTATE,
  SESSION_REPORT_ALREADY_SENT_SQLSTATE,
  SESSION_REPORT_NO_REPORT_SQLSTATE,
} from "@/services/gedu-sessions/gedu-sessions.contracts";
import { STATUS } from "@/lib/constants/colors";
import type { EnabledSpotlight } from "@/services/spotlights/spotlights.contracts";

/**
 * POST /api/gedu/sessions/email-report — the fan-out that mails a session
 * report to a group's families.
 *
 * What this file is really guarding is the pairing of two things that must not
 * drift: the claim (one guarded write, which is both the authorization and the
 * at-most-once marker) and the mails that follow it. So every case here asks
 * both halves of the question — what went out, and what the row now says. The
 * three cases the email rules demand of any sending route are the spine: it
 * sends on the outcome it should, it sends *nothing* on a refusal or a replay,
 * and a send that throws does not quietly change the answer.
 */

// Links in these mails carry people to a page about their child, so the origin
// they are built from is the canonical one, never the browser's Host header —
// `getOrigin` falls back to this when the request carries no trusted host, which
// is exactly what a mock Request does.
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

// A photo's src is not a link and is not built from the request: it is the
// public bucket URL an email client fetches with a bare GET, derived from the
// row id by the shared helper. This is the origin that helper reads.
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test-project.supabase.co";

// --- Mocks -----------------------------------------------------------------

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

interface SentMail {
  fromEmail: string;
  fromName: string;
  toEmail: string | string[];
  subject: string;
  htmlContent: string;
  replyToEmail?: string;
  cc?: string[];
  bcc?: string[];
}

// Typed rather than `vi.fn()`, so `mock.calls` hands back a `SentMail` and the
// assertions below read the wrapper's options without an assertion.
const mockSendTransactionalEmail =
  vi.fn<(options: SentMail) => Promise<{ messageId: string }>>();
vi.mock("@/lib/brevo", () => ({
  sendTransactionalEmail: (options: SentMail) =>
    mockSendTransactionalEmail(options),
}));

const mockRpc = vi.fn();

const mockFrom = vi.fn();
const mockAdminRpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mockFrom, rpc: mockAdminRpc }),
}));

// The spotlights read is the service's, and its own query shape is the service
// suite's subject: here it is one call that answers, or throws. The client it
// was built on is recorded, so the read is known to run on the service role.
const mockListEnabledSpotlights =
  vi.fn<() => Promise<EnabledSpotlight[]>>();
const spotlightClients: unknown[] = [];
vi.mock("@/services/spotlights/spotlights.service", () => ({
  SpotlightsService: class {
    constructor(client: unknown) {
      spotlightClients.push(client);
    }
    listEnabledSpotlights() {
      return mockListEnabledSpotlights();
    }
  },
}));

// --- Fixtures --------------------------------------------------------------

const GROUP_ID = "0f0b1d7c-6a2e-4f7b-9d3a-6c1f2b8e4a51";
const SESSION_ID = "6b1e4c90-7d2f-4a83-8b55-2c7d9e0f1a34";
const SESSION_DATE = "2026-08-20";
const CLAIMED_AT = "2026-08-20T18:05:00Z";
const PRODUCT_ID = "b2c3d4e5-f607-4819-a2b3-c4d5e6f70819";

const REPORT = "## We built a castle\n\nEveryone finished their tower.";

const ORIGIN = SITE_ORIGIN;

/** Seat ids, so a failure log can name the seat it belongs to. */
const SEATS = {
  aino: "1a2b3c4d-5e6f-4708-9a1b-2c3d4e5f6071",
  vaino: "2b3c4d5e-6f70-4819-8b2c-3d4e5f607182",
  adult: "3c4d5e6f-7081-492a-9c3d-4e5f60718293",
  noContact: "4d5e6f70-8192-4a3b-8d4e-5f6071829304",
} as const;

/** Each seat's enrollment, which is what a mail's link is keyed by. */
const ENROLLMENTS = {
  aino: "e1a2b3c4-5e6f-4708-9a1b-2c3d4e5f6071",
  vaino: "e2b3c4d5-6f70-4819-8b2c-3d4e5f607182",
  adult: "e3c4d5e6-7081-492a-9c3d-4e5f60718293",
  noContact: "e4d5e6f7-8192-4a3b-8d4e-5f6071829304",
} as const;

/** A second seat of Aino's on her one enrollment — seated again after a removal. */
const AINO_SECOND_SEAT = "5a2b3c4d-5e6f-4708-9a1b-2c3d4e5f6071";

const ENROLLMENT_OF_SEAT: Record<string, string> = {
  [SEATS.aino]: ENROLLMENTS.aino,
  [AINO_SECOND_SEAT]: ENROLLMENTS.aino,
  [SEATS.vaino]: ENROLLMENTS.vaino,
  [SEATS.adult]: ENROLLMENTS.adult,
  [SEATS.noContact]: ENROLLMENTS.noContact,
};

const PEOPLE = {
  aino: "5e6f7081-9203-4b4c-9e5f-607182930415",
  vaino: "6f708192-0314-4c5d-8f60-718293041526",
  adult: "70819203-1425-4d6e-9071-829304152637",
  noContact: "81920314-2536-4e7f-8182-930415263748",
  payingCustomer: "92031425-3647-4f80-9293-041526374859",
} as const;

const CLAIM = {
  id: SESSION_ID,
  group_id: GROUP_ID,
  session_date: SESSION_DATE,
  // 16:30 – 18:00 in Europe/Helsinki, which is what the mails must say.
  starts_at: "2026-08-20T13:30:00Z",
  ends_at: "2026-08-20T15:00:00Z",
  report: REPORT,
  report_emailed_at: CLAIMED_AT,
};

const GROUP_ROW = {
  name: "Kettukallio" as string | null,
  fallback_ordinal: null as number | null,
  product: {
    id: PRODUCT_ID,
    product_type: "consumer_club",
    timezone: "Europe/Helsinki",
    product_translations: [
      { locale: "en", name: "Minecraft Club" },
      { locale: "fi", name: "Minecraft-kerho" },
    ],
  },
};

/**
 * The `notification_preferences` rows the route reads, with each admin's
 * address as the profile embed carries it. Two admins opted in by email and one
 * turned it off; an admin who never answered has no row at all, which is what
 * makes them off.
 */
interface AdminPreferenceFixture {
  email: string;
  kind: string;
  channel: string;
  enabled: boolean;
}

const ADMIN_PREFERENCES: AdminPreferenceFixture[] = [
  { email: "admin1@test.local", kind: "session_report_copy", channel: "email", enabled: true },
  { email: "admin2@test.local", kind: "session_report_copy", channel: "email", enabled: true },
  { email: "opted-out@test.local", kind: "session_report_copy", channel: "email", enabled: false },
];

/**
 * One seat on the session's register. The mock hands the route the register
 * from these, and the seats read in the route's own select shape: the
 * participant under the seat's enrollment, which carries the enrollment id.
 */
interface RegisterSeatFixture {
  id: string;
  participant_id: string;
  customer_id: string;
  participant: {
    first_name: string;
    email: string;
    role: string;
    locale: string | null;
    /** One-to-one off `profiles`, so an object or null (an adult has none). */
    gamer_profiles: { sign_in: string } | null;
  };
}

/**
 * The session's photos, exactly as the images read shapes them — three rows
 * with the three shapes real ones come in, so the mail has a pair and an odd
 * one over.
 */
const IMAGES = [
  { id: "c1000000-0000-4000-8000-000000000001", width: 1600, height: 900 },
  { id: "c1000000-0000-4000-8000-000000000002", width: 900, height: 1600 },
  { id: "c1000000-0000-4000-8000-000000000003", width: 1200, height: 1200 },
];

/**
 * Two enabled spotlights, newest first as the service hands them back. The
 * first is written in English and Finnish, the second in English alone, so a
 * Finnish reader gets one of each: their own version, and the fallback.
 */
const SPOTLIGHT_BUCKET =
  "https://test-project.supabase.co/storage/v1/object/public/spotlight-images";

const SPOTLIGHTS: EnabledSpotlight[] = [
  {
    id: "d1000000-0000-4000-8000-000000000001",
    versions: [
      { locale: "en", title: "Autumn camps", body: `See [the shop](${SITE_ORIGIN}/shop).` },
      { locale: "fi", title: "Syysleirit", body: `Katso [kauppa](${SITE_ORIGIN}/shop).` },
    ],
    image: { url: `${SPOTLIGHT_BUCKET}/a.jpg`, width: 1200, height: 600 },
    createdAt: "2026-08-10T09:00:00Z",
  },
  {
    id: "d1000000-0000-4000-8000-000000000002",
    versions: [{ locale: "en", title: "A Roblox club", body: "Starting soon." }],
    image: { url: `${SPOTLIGHT_BUCKET}/b.jpg`, width: 1200, height: 600 },
    createdAt: "2026-08-01T09:00:00Z",
  },
];

/** What the helper derives from an id: the public object, in the public bucket. */
function bucketUrl(id: string): string {
  return `https://test-project.supabase.co/storage/v1/object/public/session-images/${id}.jpg`;
}

/** One parent link, with the parent profile the route embeds on it. */
interface ParentLinkFixture {
  id: string;
  gamer_id: string;
  created_at: string | null;
  parent: { first_name: string; email: string; locale: string | null };
}

/** Two children and an adult on their own seat — the three mailable shapes. */
const REGISTER: RegisterSeatFixture[] = [
  {
    id: SEATS.aino,
    participant_id: PEOPLE.aino,
    customer_id: PEOPLE.payingCustomer,
    participant: {
      first_name: "Aino",
      email: "aino@gamer.sogverse.internal",
      role: "gamer",
      locale: "en",
      gamer_profiles: { sign_in: "parent" },
    },
  },
  {
    id: SEATS.vaino,
    participant_id: PEOPLE.vaino,
    customer_id: PEOPLE.payingCustomer,
    participant: {
      first_name: "Väinö",
      email: "vaino@gamer.sogverse.internal",
      role: "gamer",
      locale: "en",
      gamer_profiles: { sign_in: "parent" },
    },
  },
  {
    id: SEATS.adult,
    participant_id: PEOPLE.adult,
    customer_id: PEOPLE.adult,
    participant: {
      first_name: "Sylvie",
      email: "sylvie@test.local",
      role: "customer",
      locale: "en",
      gamer_profiles: null,
    },
  },
];

/**
 * Aino again, holding a mailbox of her own: the real-email sign-in, which is
 * the whole of what earns a child their own copy. Nothing here says whether
 * she has verified the address, because the route no longer asks.
 */
const EMAIL_CHILD: RegisterSeatFixture = {
  ...REGISTER[0],
  participant: {
    ...REGISTER[0].participant,
    email: "aino@example.test",
    locale: "en",
    gamer_profiles: { sign_in: "email" },
  },
};

const PARENT_LINKS: ParentLinkFixture[] = [
  {
    id: "a0000000-0000-4000-8000-000000000001",
    gamer_id: PEOPLE.aino,
    created_at: "2026-01-05T09:00:00Z",
    parent: { first_name: "Marja", email: "aino-parent@test.local", locale: "fi" },
  },
  // A second link on the same child, created later: the route must pick the
  // earlier one, exactly as the roster RPC's ORDER BY does.
  {
    id: "a0000000-0000-4000-8000-000000000002",
    gamer_id: PEOPLE.aino,
    created_at: "2026-03-05T09:00:00Z",
    parent: { first_name: "Pekka", email: "aino-second-parent@test.local", locale: "en" },
  },
  {
    id: "a0000000-0000-4000-8000-000000000003",
    gamer_id: PEOPLE.vaino,
    created_at: "2026-02-05T09:00:00Z",
    // No locale on file, so this mail must come out in the default locale.
    parent: { first_name: "Liisa", email: "vaino-parent@test.local", locale: "en" },
  },
];

/** One `session_attendance` row: no row at all is a child left unmarked. */
interface AttendanceFixture {
  session_id: string;
  participant_id: string;
  status: "present" | "absent";
}

function marked(
  participantId: string,
  status: AttendanceFixture["status"],
  sessionId: string = SESSION_ID,
): AttendanceFixture {
  return { session_id: sessionId, participant_id: participantId, status };
}

/**
 * Everybody marked present, so the cases about something else mail the whole
 * register exactly as they would with no attendance rule at all. The cases
 * about attendance hand in their own rows.
 */
const ALL_PRESENT: AttendanceFixture[] = [
  marked(PEOPLE.aino, "present"),
  marked(PEOPLE.vaino, "present"),
  marked(PEOPLE.adult, "present"),
  marked(PEOPLE.noContact, "present"),
];

// --- Admin-client mock -----------------------------------------------------

interface AdminData {
  group?: typeof GROUP_ROW | null;
  groupError?: { code: string; message: string } | null;
  adminPreferences?: AdminPreferenceFixture[];
  register?: RegisterSeatFixture[];
  registerError?: { code: string; message: string } | null;
  attendance?: AttendanceFixture[];
  attendanceError?: { code: string; message: string } | null;
  parentLinks?: ParentLinkFixture[];
  images?: typeof IMAGES;
  imagesError?: { code: string; message: string } | null;
}

/** What the release UPDATE was handed, so a test can assert the guard on it. */
const release: {
  patch: Record<string, unknown> | null;
  filters: [string, unknown][];
} = { patch: null, filters: [] };

/**
 * Every `(column, value)` the reads were filtered by, per table.
 *
 * Recorded rather than discarded because a filter is the whole meaning of these
 * reads: a register asked about the wrong instants mails the families of
 * children who were not at the session, and a mock that swallowed the
 * arguments would let that ship green. The route's own filters are asserted against these, so
 * dropping one from the route fails a test rather than changing nothing.
 */
const reads: {
  productGroups: [string, unknown][];
  notificationPreferences: [string, unknown][];
  register: unknown[];
  attendance: [string, unknown][];
  seats: string[][];
  sessionImages: [string, unknown][];
} = {
  productGroups: [],
  notificationPreferences: [],
  register: [],
  attendance: [],
  seats: [],
  sessionImages: [],
};

/** The columns the images read was ordered by, in the order it applied them. */
const imageOrder: string[] = [];

/** Every parent-link lookup the route made, so "none at all" can be asserted. */
const parentLinkLookups: [string, string[]][] = [];

function setupAdminClient(data: AdminData = {}) {
  const {
    group = GROUP_ROW,
    groupError = null,
    adminPreferences = ADMIN_PREFERENCES,
    register = REGISTER,
    registerError = null,
    attendance = ALL_PRESENT,
    attendanceError = null,
    parentLinks = PARENT_LINKS,
    images = IMAGES,
    imagesError = null,
  } = data;

  // The session's register: the seats placed in the group during it.
  mockAdminRpc.mockImplementation((fn: string, args: unknown) => {
    if (fn !== "group_placements_during") {
      return Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } });
    }
    reads.register.push(args);
    return Promise.resolve(
      registerError
        ? { data: null, error: registerError }
        : {
            data: register.map((seat) => ({
              seat_id: seat.id,
              participant_id: seat.participant_id,
            })),
            error: null,
          },
    );
  });

  // The chains are spelled out to the exact depth the route calls them, so this
  // mock doubles as a statement of the query shapes it depends on.
  mockFrom.mockImplementation((table: string) => {
    if (table === "product_groups") {
      return {
        select: () => ({
          eq: (column: string, value: unknown) => {
            reads.productGroups.push([column, value]);
            return {
              single: () =>
                Promise.resolve({ data: groupError ? null : group, error: groupError }),
            };
          },
        }),
      };
    }
    if (table === "notification_preferences") {
      // The filters are applied to the fixture rows, not just recorded, so an
      // opted-out row reaches the CC only if the route forgets a filter. The
      // chain is thenable at every step, so it answers however many `.eq()`s
      // the route applies.
      const chain = () => {
        const matching = adminPreferences
          .filter((row) => {
            const columns: Record<string, unknown> = { ...row };
            return reads.notificationPreferences.every(
              ([column, value]) => columns[column] === value,
            );
          })
          .map((row) => ({ profile: { email: row.email } }));
        const result = { data: matching, error: null };
        return {
          eq: (column: string, value: unknown) => {
            reads.notificationPreferences.push([column, value]);
            return chain();
          },
          then: <T>(resolve: (value: typeof result) => T) => resolve(result),
        };
      };
      return { select: () => chain() };
    }
    if (table === "session_attendance") {
      // Filtered like the preferences above: a mark of the wrong session or
      // the wrong status reaches the route only if the route forgets a filter.
      const chain = () => {
        const matching = attendance
          .filter((row) => {
            const columns: Record<string, unknown> = { ...row };
            return reads.attendance.every(
              ([column, value]) => columns[column] === value,
            );
          })
          .map((row) => ({ participant_id: row.participant_id }));
        const result = attendanceError
          ? { data: null, error: attendanceError }
          : { data: matching, error: null };
        return {
          eq: (column: string, value: unknown) => {
            reads.attendance.push([column, value]);
            return chain();
          },
          then: <T>(resolve: (value: typeof result) => T) => resolve(result),
        };
      };
      return { select: () => chain() };
    }
    if (table === "seats") {
      return {
        select: () => ({
          in: (column: string, ids: string[]) => {
            if (column !== "id") throw new Error(`seats read by ${column}`);
            reads.seats.push(ids);
            return {
              order: () =>
                Promise.resolve({
                  data: register
                    .filter((seat) => ids.includes(seat.id))
                    .map(({ participant, ...seat }) => ({
                      ...seat,
                      enrollment_id: ENROLLMENT_OF_SEAT[seat.id],
                      started_at: "2026-01-01T09:00:00Z",
                      enrollment: { participant },
                    })),
                  error: null,
                }),
            };
          },
        }),
      };
    }
    if (table === "group_session_images") {
      return {
        select: () => ({
          eq: (column: string, value: unknown) => {
            reads.sessionImages.push([column, value]);
            const ordered = {
              order: (column: string) => {
                imageOrder.push(column);
                return {
                  order: (second: string) => {
                    imageOrder.push(second);
                    return Promise.resolve({
                      data: imagesError ? null : images,
                      error: imagesError,
                    });
                  },
                };
              },
            };
            return ordered;
          },
        }),
      };
    }
    if (table === "parent_gamer") {
      return {
        select: () => ({
          in: (column: string, values: string[]) => {
            parentLinkLookups.push([column, values]);
            return Promise.resolve({ data: parentLinks, error: null });
          },
        }),
      };
    }
    if (table === "group_sessions") {
      return {
        update: (patch: Record<string, unknown>) => {
          release.patch = patch;
          return {
            eq: (columnA: string, valueA: unknown) => {
              release.filters.push([columnA, valueA]);
              return {
                eq: (columnB: string, valueB: unknown) => {
                  release.filters.push([columnB, valueB]);
                  return Promise.resolve({ error: null });
                },
              };
            },
          };
        },
      };
    }
    throw new Error(`unexpected table read: ${table}`);
  });
}

// --- Helpers ---------------------------------------------------------------

function createRequest(
  body: Record<string, unknown> = { groupId: GROUP_ID, sessionDate: SESSION_DATE },
  headers?: Record<string, string>,
): Request {
  return new Request("http://localhost:3000/api/gedu/sessions/email-report", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function mockGedu(overrides?: Record<string, unknown>) {
  mockRequireRole.mockResolvedValue({
    user: { id: "gedu-1" },
    profile: {
      id: "gedu-1",
      role: "gedu",
      first_name: "Marianne",
      email: "gedu@test.local",
      locale: "en",
      ...overrides,
    },
    supabase: { rpc: mockRpc },
  });
}

/**
 * The same send, made by an admin from the product page.
 *
 * Deliberately given an address that is ALSO an opted-in admin's, because that
 * is the shape the CC filter exists for: an admin who turned the copies on is
 * in the CC, so the sender is in it too unless something takes them out.
 */
function mockAdmin() {
  mockRequireRole.mockResolvedValue({
    user: { id: "admin-1" },
    profile: {
      id: "admin-1",
      role: "admin",
      first_name: "Sylvia",
      email: "admin1@test.local",
      locale: "en",
    },
    supabase: { rpc: mockRpc },
  });
}

function mockRefused() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  );
}

function claimSucceeds() {
  mockRpc.mockResolvedValue({ data: CLAIM, error: null });
}

function claimFails(code: string) {
  mockRpc.mockResolvedValue({
    data: null,
    error: { code, message: `refused with ${code}` },
  });
}

function sentMails(): SentMail[] {
  return mockSendTransactionalEmail.mock.calls.map(([options]) => options);
}

/** The family mails: everything without a CC. The copy is the one with one. */
function familyMails(): SentMail[] {
  return sentMails().filter((mail) => mail.cc === undefined);
}

function staffCopies(): SentMail[] {
  return sentMails().filter((mail) => mail.cc !== undefined);
}

function mailTo(address: string): SentMail {
  const found = sentMails().find((mail) => mail.toEmail === address);
  if (!found) throw new Error(`no mail was sent to ${address}`);
  return found;
}

// --- Tests -----------------------------------------------------------------

describe("POST /api/gedu/sessions/email-report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    release.patch = null;
    release.filters = [];
    reads.productGroups = [];
    reads.notificationPreferences = [];
    reads.register = [];
    reads.attendance = [];
    reads.seats = [];
    reads.sessionImages = [];
    imageOrder.length = 0;
    parentLinkLookups.length = 0;
    spotlightClients.length = 0;
    mockListEnabledSpotlights.mockResolvedValue([]);
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "msg-1" });
    mockGedu();
    claimSucceeds();
    setupAdminClient();
  });

  // -- Auth --

  it("refuses a caller the gate turns away, and claims nothing", async () => {
    mockRefused();

    const response = await POST(createRequest());

    expect(response.status).toBe(403);
    // The claim is a WRITE, so a refused caller must not reach it at all.
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("gates on a certified educator, or an admin", async () => {
    await POST(createRequest());

    // Both roles reach the claim, which is the real authorization: it passes an
    // admin by role and a gedu only on the group they teach. The certification
    // test is applied by the gate to `gedu` callers alone, so naming admin here
    // widens who may press the button without relaxing anything for educators.
    expect(mockRequireRole).toHaveBeenCalledWith(
      ["gedu", "admin"],
      expect.objectContaining({ requireCertifiedGedu: true }),
    );
  });

  // -- The claim --

  it("claims the send on the user-bound client before mailing anyone", async () => {
    await POST(createRequest());

    // Named by (group, date) and by nothing else: the RPC re-derives the caller
    // from auth.uid(), so this handler cannot send as another educator.
    expect(mockRpc).toHaveBeenCalledWith("claim_group_session_report_email", {
      p_group_id: GROUP_ID,
      p_session_date: SESSION_DATE,
    });
  });

  it("answers 409 and sends nothing when the report was already emailed", async () => {
    claimFails(SESSION_REPORT_ALREADY_SENT_SQLSTATE);

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(409);
    expect(data.code).toBe(SESSION_REPORT_ALREADY_SENT_SQLSTATE);
    expect(data.error).toMatch(/already been emailed/i);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("answers 409 and sends nothing when the session is cancelled", async () => {
    // An admin may cancel a session that was written up; its report is then
    // never mailed, and the claim refuses before stamping anything.
    claimFails(SESSION_CANCELLED_SQLSTATE);

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(409);
    expect(data.code).toBe(SESSION_CANCELLED_SQLSTATE);
    expect(data.error).toMatch(/cancelled/i);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("answers 409 and sends nothing when the report is whitespace-only", async () => {
    // The RPC applies the trimmed emptiness test, so a report of spaces refuses
    // here with its own SQLSTATE rather than mailing a blank write-up.
    claimFails(SESSION_REPORT_NO_REPORT_SQLSTATE);

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(409);
    expect(data.code).toBe(SESSION_REPORT_NO_REPORT_SQLSTATE);
    expect(data.error).toMatch(/no saved report/i);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("tells the two refusals apart by message", async () => {
    claimFails(SESSION_REPORT_NO_REPORT_SQLSTATE);
    const noReport = await (await POST(createRequest())).json();

    claimFails(SESSION_REPORT_ALREADY_SENT_SQLSTATE);
    const alreadySent = await (await POST(createRequest())).json();

    expect(noReport.error).not.toBe(alreadySent.error);
  });

  it("answers 403 when the educator does not teach the group", async () => {
    claimFails("42501");

    const response = await POST(createRequest());

    expect(response.status).toBe(403);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  // -- What the reads are filtered by --
  //
  // A filter is the whole meaning of each of these reads, so each one is named
  // here once. Drop one from the route and the matching case fails.

  it("asks for the register of the claimed session, and reads exactly its seats", async () => {
    await POST(createRequest());

    // The claimed session's group and its own two instants: the register is
    // whoever was placed in the group during it, not who is in the group now.
    expect(reads.register).toEqual([
      {
        p_group_id: CLAIM.group_id,
        p_starts_at: CLAIM.starts_at,
        p_ends_at: CLAIM.ends_at,
      },
    ]);
    expect(reads.seats).toEqual([[SEATS.aino, SEATS.vaino, SEATS.adult]]);
  });

  it("reads no seats when the register is empty", async () => {
    setupAdminClient({ register: [], parentLinks: [] });

    await POST(createRequest());

    expect(reads.seats).toEqual([]);
  });

  it("mails a family once when their child held two seats of one enrollment over the session", async () => {
    // Removed and seated again while the session ran: two seats on the
    // register, one enrollment, one page — so one mail.
    const reseated = { ...REGISTER[0], id: AINO_SECOND_SEAT };
    setupAdminClient({ register: [REGISTER[0], reseated] });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(data).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(familyMails().map((mail) => mail.toEmail)).toEqual([
      "aino-parent@test.local",
    ]);
  });

  // -- Who was there --
  //
  // The mail tells each family their child took part, so it goes only to the
  // families of children marked present (owner ruling, 2026-12-14). Absent and
  // unmarked are the same answer: no mail, and the report waits in My SOG.

  it("reads the present marks of the claimed session, and nothing else", async () => {
    await POST(createRequest());

    expect(reads.attendance).toEqual([
      ["session_id", SESSION_ID],
      ["status", "present"],
    ]);
  });

  it("mails a child marked present, and neither one marked absent nor one left unmarked", async () => {
    setupAdminClient({
      attendance: [
        marked(PEOPLE.aino, "present"),
        marked(PEOPLE.vaino, "absent"),
        // Sylvie, the adult on her own seat, has no row: unmarked.
        // A present mark of hers from another session must not count.
        marked(PEOPLE.adult, "present", "7c2e5d01-8e3f-4b94-9c66-3d8e0f1a2b45"),
      ],
    });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    // Not skipped either: the absent and the unmarked were never recipients.
    expect(data).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(familyMails().map((mail) => mail.toEmail)).toEqual([
      "aino-parent@test.local",
    ]);
    expect(reads.seats).toEqual([[SEATS.aino]]);
  });

  it("adds nobody for a present mark of someone not on the register", async () => {
    setupAdminClient({
      register: [REGISTER[0]],
      attendance: [marked(PEOPLE.aino, "present"), marked(PEOPLE.vaino, "present")],
    });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(data).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(familyMails().map((mail) => mail.toEmail)).toEqual([
      "aino-parent@test.local",
    ]);
    expect(reads.seats).toEqual([[SEATS.aino]]);
  });

  it("sends a child's own copy only when the child was marked present", async () => {
    setupAdminClient({
      register: [EMAIL_CHILD, REGISTER[1]],
      attendance: [marked(PEOPLE.aino, "absent"), marked(PEOPLE.vaino, "present")],
    });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(data).toEqual({ sent: 1, failed: 0, skipped: 0 });
    // Neither Aino's parent nor Aino's own mailbox.
    expect(familyMails().map((mail) => mail.toEmail)).toEqual([
      "vaino-parent@test.local",
    ]);
  });

  it("still records the send and copies staff when nobody was marked present", async () => {
    setupAdminClient({ attendance: [marked(PEOPLE.aino, "absent")] });

    const response = await POST(createRequest());
    const data = await response.json();

    // The same shape as a register nobody can be mailed: the claim stands,
    // the staff copy is the record, and the gedu sees an ordinary sent state.
    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(familyMails()).toHaveLength(0);
    expect(reads.seats).toEqual([]);
    expect(parentLinkLookups).toEqual([]);
    expect(release.patch).toBeNull();
    const copies = staffCopies();
    expect(copies).toHaveLength(1);
    expect(copies[0].toEmail).toBe("gedu@test.local");
    expect(copies[0].cc).toEqual(["admin1@test.local", "admin2@test.local"]);
  });

  it("releases the claim and sends nothing when the marks cannot be read", async () => {
    setupAdminClient({
      attendanceError: { code: "57014", message: "canceling statement due to statement timeout" },
    });

    const response = await POST(createRequest());

    expect(response.status).toBe(500);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(release.filters).toEqual([
      ["id", SESSION_ID],
      ["report_emailed_at", CLAIMED_AT],
    ]);
  });

  it("reads the group the claim named", async () => {
    await POST(createRequest());

    // The claim's own group id, not the body's: the claim is the authorization,
    // so everything downstream is keyed by what it returned.
    expect(reads.productGroups).toEqual([["id", CLAIM.group_id]]);
  });

  it("reads only the admins who turned session report copies on", async () => {
    await POST(createRequest());

    expect(reads.notificationPreferences).toEqual([
      ["kind", "session_report_copy"],
      ["channel", "email"],
      ["enabled", true],
    ]);
  });

  // -- The family fan-out --

  it("sends one mail per seat on the register with a contact", async () => {
    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 3, failed: 0, skipped: 0 });
    expect(familyMails()).toHaveLength(3);
    expect(familyMails().map((mail) => mail.toEmail).sort()).toEqual([
      "aino-parent@test.local",
      "sylvie@test.local",
      "vaino-parent@test.local",
    ]);
  });

  it("keeps a family's mail to that family — reply-to support, no cc, no bcc", async () => {
    await POST(createRequest());

    for (const mail of familyMails()) {
      expect(mail.replyToEmail).toBe("help@sog.gg");
      expect(mail.cc).toBeUndefined();
      expect(mail.bcc).toBeUndefined();
      expect(mail.fromEmail).toBe("sogverse@sog.gg");
      expect(mail.fromName).toBe("School of Gaming");
    }
  });

  it("links each mail to that enrollment's own /parent page", async () => {
    await POST(createRequest());

    // Keyed by enrollment, not by product: two children in one group get two
    // different links, each landing on their own page.
    expect(mailTo("aino-parent@test.local").htmlContent).toContain(
      `${ORIGIN}/parent/clubs/${ENROLLMENTS.aino}`,
    );
    expect(mailTo("vaino-parent@test.local").htmlContent).toContain(
      `${ORIGIN}/parent/clubs/${ENROLLMENTS.vaino}`,
    );
  });

  it("ignores a spoofed Host when building the links", async () => {
    await POST(createRequest(undefined, { host: "evil.example" }));

    for (const mail of sentMails()) {
      expect(mail.htmlContent).toContain(ORIGIN);
      expect(mail.htmlContent).not.toContain("evil.example");
    }
  });

  it("mails an adult's own seat to the adult, on the /parent root", async () => {
    await POST(createRequest());

    const mail = mailTo("sylvie@test.local");
    expect(mail.htmlContent).toContain(`${ORIGIN}/parent/clubs/${ENROLLMENTS.adult}`);
    expect(mail.htmlContent).toContain("Sylvie");
    // The synthetic gamer handle is not a mailbox and must never be a recipient.
    expect(
      sentMails().some((sent) => String(sent.toEmail).includes("sogverse.internal")),
    ).toBe(false);
  });

  it("takes the earliest-linked parent when a child has several", async () => {
    await POST(createRequest());

    expect(
      sentMails().map((mail) => mail.toEmail),
    ).not.toContain("aino-second-parent@test.local");
  });

  it("writes each recipient in their own locale", async () => {
    await POST(createRequest());

    // Finnish on file → the Finnish subject and the Finnish product name.
    const finnish = mailTo("aino-parent@test.local");
    expect(finnish.subject).toContain("Raportti kerrasta");
    expect(finnish.subject).toContain("Minecraft-kerho");

    // No locale on file → the default locale, not the sender's and not a blank.
    const fallback = mailTo("vaino-parent@test.local");
    expect(fallback.subject).toContain("Session report");
    expect(fallback.subject).toContain("Minecraft Club");
  });

  it("names the product's zone in the time range, in the reader's locale", async () => {
    await POST(createRequest());

    // A mail is rendered without the reader's own zone, so it says which one it
    // used — and the family page it links to labels the same session in the
    // viewer's zone, which only agrees if this one is named.
    // Neither locale sets a space beside the en dash; where locale data does,
    // the formatter rewrites it to a plain one, because that data differs
    // between runtimes. Spelled out so a formatter change cannot pass this by
    // producing a different separator.
    expect(mailTo("vaino-parent@test.local").htmlContent).toContain(
      "16:30\u201318:00 EEST",
    );
    expect(mailTo("aino-parent@test.local").htmlContent).toContain(
      "16.30\u201318.00 UTC+3",
    );
  });

  it("carries the report itself, and escapes what a person typed", async () => {
    setupAdminClient({
      register: [
        {
          ...REGISTER[2],
          participant: {
            ...REGISTER[2].participant,
            first_name: "<script>alert(1)</script>",
          },
        },
      ],
      parentLinks: [],
    });

    await POST(createRequest());

    const mail = mailTo("sylvie@test.local");
    // The report arrives rendered, by the same parser and subset the app uses.
    expect(mail.htmlContent).toContain("We built a castle");
    expect(mail.htmlContent).toContain("Everyone finished their tower.");
    // And every user-typed value arrives as text, never as markup.
    expect(mail.htmlContent).toContain("&lt;script&gt;");
    expect(mail.htmlContent).not.toContain("<script>");
  });

  // -- The session's photos --
  //
  // The mail is a snapshot: what the session had when the button was pressed
  // is what every copy of it carries for ever. So the read that produces it is
  // asserted the same way the recipient reads are — by what it is keyed and
  // ordered by — and its failure is asserted to stop the send rather than
  // quietly mail a report with the pictures missing.

  it("reads the claimed session's photos, in the order every surface shows them", async () => {
    await POST(createRequest());

    // The claim's own session id, not the body's (group, date) pair.
    expect(reads.sessionImages).toEqual([["session_id", SESSION_ID]]);
    // `(created_at, id)` — the feed RPCs' ordering, with the id breaking a
    // sub-tick tie so two photos uploaded in one batch cannot swap places
    // between the app and the mail.
    expect(imageOrder).toEqual(["created_at", "id"]);
  });

  it("carries every photo into every mail, as public bucket URLs", async () => {
    await POST(createRequest());

    // The staff copy is the same mail behind a banner, pictures included.
    for (const mail of sentMails()) {
      for (const image of IMAGES) {
        expect(mail.htmlContent).toContain(`<img src="${bucketUrl(image.id)}"`);
      }
    }
    // The stored dimensions reach the mail, and they reach it as the two
    // numbers the layout is built from: the cap a picture may be drawn to
    // (the height budget spent at that photo's own ratio) and the height of
    // the well reserved for it before a byte is fetched. The picture itself is
    // fluid — `width="100%"`, height derived from the ratio — so the shapes are
    // in those two numbers and nowhere else. The arithmetic behind them is the
    // unit suite's subject; what is asserted here is that a 16:9 and a portrait
    // arrive with *different* boxes, which is only true if the row's own width
    // and height travelled all the way from the read to the markup.
    const family = familyMails()[0].htmlContent;
    // 1600×900: capped at 711px, and the phone box the pixel attributes carry
    // is the 328px column at 185px tall.
    expect(family).toContain(
      `<img src="${bucketUrl(IMAGES[0].id)}" width="328" height="185"`,
    );
    expect(family).toContain("max-width:711px");
    // 900×1600: capped at 225px by the height budget, 400px tall at that width.
    expect(family).toContain(
      `<img src="${bucketUrl(IMAGES[1].id)}" width="225" height="400"`,
    );
    expect(family).toContain("max-width:225px");
  });

  it("sends the report a session has no photos on exactly as it always did", async () => {
    setupAdminClient({ images: [] });

    const response = await POST(createRequest());

    expect(response.status).toBe(200);
    for (const mail of sentMails()) {
      expect(mail.htmlContent).not.toContain("/session-images/");
      expect(mail.htmlContent).not.toContain("Photos from this session");
    }
  });

  it("releases the claim and sends nothing when the photos cannot be read", async () => {
    // There is one send and no second one, so a photo read that failed must
    // not become a report mailed without its pictures — that would lose them
    // for every family permanently, with nothing anybody could do about it.
    setupAdminClient({
      imagesError: { code: "57014", message: "canceling statement due to statement timeout" },
    });

    const response = await POST(createRequest());

    expect(response.status).toBe(500);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(release.patch).toEqual({
      report_emailed_at: null,
      report_emailed_by: null,
    });
    expect(release.filters).toEqual([
      ["id", SESSION_ID],
      ["report_emailed_at", CLAIMED_AT],
    ]);
  });

  // -- Spotlights --
  //
  // The admin's notes under every report. Read once per send on the service
  // role, resolved per reader, and — unlike the photos — never a reason for the
  // send to fail.

  it("reads the spotlights once per send, on the service-role client", async () => {
    mockListEnabledSpotlights.mockResolvedValue(SPOTLIGHTS);

    await POST(createRequest());

    expect(mockListEnabledSpotlights).toHaveBeenCalledTimes(1);
    expect(spotlightClients).toHaveLength(1);
    expect(spotlightClients[0]).toHaveProperty("from", mockFrom);
  });

  it("leaves the spotlights out of a child's own copy, and keeps them in the parent's and the staff copy", async () => {
    mockListEnabledSpotlights.mockResolvedValue(SPOTLIGHTS);
    setupAdminClient({
      register: [EMAIL_CHILD, REGISTER[1], REGISTER[2]],
    });

    const response = await POST(createRequest());

    expect(response.status).toBe(200);
    const child = mailTo("aino@example.test").htmlContent;
    expect(child).toContain("report from your ");
    expect(child).not.toContain("/spotlight-images/");
    expect(child).not.toContain("Autumn camps");
    expect(child).not.toContain("A Roblox club");
    expect(mailTo("aino-parent@test.local").htmlContent).toContain(
      `<img src="${SPOTLIGHT_BUCKET}/a.jpg"`,
    );
    expect(staffCopies()[0].htmlContent).toContain(`<img src="${SPOTLIGHT_BUCKET}/a.jpg"`);
  });

  it("carries every spotlight into every parent's mail, each in its reader's version", async () => {
    mockListEnabledSpotlights.mockResolvedValue(SPOTLIGHTS);

    const response = await POST(createRequest());

    expect(response.status).toBe(200);
    for (const mail of sentMails()) {
      expect(mail.htmlContent).toContain(`<img src="${SPOTLIGHT_BUCKET}/a.jpg"`);
      expect(mail.htmlContent).toContain(`<img src="${SPOTLIGHT_BUCKET}/b.jpg"`);
      // Every reader has the second only in English, the fallback.
      expect(mail.htmlContent).toContain("A Roblox club");
    }
    // Aino's parent reads in Finnish, and gets the Finnish version, link kept.
    const finnish = mailTo("aino-parent@test.local").htmlContent;
    expect(finnish).toContain("Syysleirit");
    expect(finnish).not.toContain("Autumn camps");
    expect(finnish.match(/<a href="([^"]*)"[^>]*>kauppa<\/a>/)?.[1]).toBe(`${SITE_ORIGIN}/shop`);
    // The adult reads in English; so does the staff copy, in the sender's.
    expect(mailTo("sylvie@test.local").htmlContent).toContain("Autumn camps");
    expect(staffCopies()[0].htmlContent).toContain("Autumn camps");
    // Newest first, as the service ordered them.
    const english = mailTo("sylvie@test.local").htmlContent;
    expect(english.indexOf("Autumn camps")).toBeLessThan(english.indexOf("A Roblox club"));
  });

  it("sends the report with no spotlight section when none is enabled", async () => {
    const response = await POST(createRequest());

    expect(response.status).toBe(200);
    for (const mail of sentMails()) {
      expect(mail.htmlContent).not.toContain("/spotlight-images/");
    }
  });

  it("sends the report without spotlights, and keeps the claim, when they cannot be read", async () => {
    mockListEnabledSpotlights.mockRejectedValue(new Error("statement timeout"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const response = await POST(createRequest());

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sent: 3, failed: 0, skipped: 0 });
      expect(familyMails()).toHaveLength(3);
      expect(staffCopies()).toHaveLength(1);
      for (const mail of sentMails()) {
        expect(mail.htmlContent).toContain("We built a castle");
        expect(mail.htmlContent).not.toContain("/spotlight-images/");
      }
      expect(release.patch).toBeNull();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining("spotlights could not be read"),
        expect.any(Error),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  // -- Seats with nobody to mail --

  it("skips and counts a seat with neither a parent nor an address of its own", async () => {
    setupAdminClient({
      register: [
        ...REGISTER,
        {
          id: SEATS.noContact,
          participant_id: PEOPLE.noContact,
          customer_id: PEOPLE.payingCustomer,
          participant: {
            first_name: "Orvokki",
            email: "orvokki@gamer.sogverse.internal",
            role: "gamer",
            locale: "en",
            gamer_profiles: { sign_in: "parent" },
          },
        },
      ],
    });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 3, failed: 0, skipped: 1 });
    expect(familyMails()).toHaveLength(3);
  });

  it("still claims, still copies staff and still answers 200 when no seat is mailable", async () => {
    // Unreachable through the product, but the button is offered anyway (hiding
    // it would leave such a session owing attention forever), and this is how
    // staff find out the group has seats with no contact.
    setupAdminClient({
      register: [REGISTER[0], REGISTER[1]],
      parentLinks: [],
    });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 0, failed: 0, skipped: 2 });
    expect(familyMails()).toHaveLength(0);
    expect(staffCopies()).toHaveLength(1);
    expect(release.patch).toBeNull();
  });

  it("asks for no parent links at all when the group has no active seats", async () => {
    setupAdminClient({ register: [], parentLinks: [] });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 0, failed: 0, skipped: 0 });
    // An `IN ()` over an empty list is a round trip whose answer is already
    // known, so the empty roster makes no dependent read.
    expect(parentLinkLookups).toEqual([]);
    expect(familyMails()).toHaveLength(0);
    expect(staffCopies()).toHaveLength(1);
  });

  // -- The child's own copy --
  //
  // A child who holds a mailbox of their own gets their own copy of the
  // report, beside the parent's and never instead of it. The gate is the
  // sign-in mode alone — verification is deliberately not a precondition — so
  // the cases below are the two modes that have no inbox behind them.

  it("sends an email-mode child their own copy, beside the parent's", async () => {
    setupAdminClient({
      register: [EMAIL_CHILD, REGISTER[1], REGISTER[2]],
    });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    // Three seats, four mails: the tally counts seats through the parent's
    // mail, and the child's copy is not a fourth family.
    expect(data).toEqual({ sent: 3, failed: 0, skipped: 0 });
    expect(familyMails()).toHaveLength(4);

    const child = mailTo("aino@example.test");
    // Their own root — a `/parent` link bounces a signed-in child — and their
    // own framing sentence; no CC, no BCC, reply to support like the parent's.
    expect(child.htmlContent).toContain(`${ORIGIN}/gamer/clubs/${ENROLLMENTS.aino}`);
    expect(child.htmlContent).not.toContain(`${ORIGIN}/parent/clubs/`);
    expect(child.htmlContent).toContain("report from your ");
    expect(child.htmlContent).not.toContain(`color:${STATUS.info}`);
    expect(child.cc).toBeUndefined();
    expect(child.bcc).toBeUndefined();
    expect(child.replyToEmail).toBe("help@sog.gg");

    // The parent's mail is exactly what it was.
    const parent = mailTo("aino-parent@test.local");
    expect(parent.htmlContent).toContain(`${ORIGIN}/parent/clubs/${ENROLLMENTS.aino}`);
    expect(parent.htmlContent).not.toContain("report from your ");
  });

  it("writes the child's copy in the child's locale, not the parent's", async () => {
    setupAdminClient({ register: [EMAIL_CHILD] });

    await POST(createRequest());

    // The parent reads Finnish; the child has English on file.
    expect(mailTo("aino-parent@test.local").subject).toContain("Raportti kerrasta");
    expect(mailTo("aino@example.test").subject).toContain("Session report");
    expect(mailTo("aino@example.test").subject).toContain("Minecraft Club");
  });

  it.each([
    [
      "switch-only sign-in",
      { email: "aino@gamer.sogverse.internal", gamer_profiles: { sign_in: "parent" } },
    ],
    [
      "username sign-in",
      { email: "aino@gamer.sogverse.internal", gamer_profiles: { sign_in: "username" } },
    ],
  ])("mails the parent alone for a child with a %s", async (_label, participant) => {
    setupAdminClient({
      register: [
        { ...EMAIL_CHILD, participant: { ...EMAIL_CHILD.participant, ...participant } },
      ],
    });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(data).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(familyMails().map((mail) => mail.toEmail)).toEqual(["aino-parent@test.local"]);
    expect(
      sentMails().some((sent) => String(sent.toEmail).includes("sogverse.internal")),
    ).toBe(false);
  });

  it("writes to nobody for a child with no parent — never to a child alone", async () => {
    setupAdminClient({ register: [EMAIL_CHILD], parentLinks: [] });

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(familyMails()).toHaveLength(0);
  });

  it("neither counts nor retries over a child's copy that throws", async () => {
    setupAdminClient({ register: [EMAIL_CHILD] });
    mockSendTransactionalEmail.mockImplementation((options: SentMail) =>
      options.toEmail === "aino@example.test"
        ? Promise.reject(new Error("mailbox full"))
        : Promise.resolve({ messageId: "msg-1" }),
    );

    const response = await POST(createRequest());
    const data = await response.json();

    // The parent's mail is the outcome and it went; the copy's failure is
    // logged and changes nothing — not the tally, not the claim.
    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(release.patch).toBeNull();
    expect(staffCopies()).toHaveLength(1);
  });

  // -- The staff copy --

  it("sends exactly one staff copy, to the gedu with the opted-in admins in CC", async () => {
    await POST(createRequest());

    const copies = staffCopies();
    expect(copies).toHaveLength(1);
    expect(copies[0].toEmail).toBe("gedu@test.local");
    // The admin who turned it off is not here, and neither is an admin with no
    // row: every CC is a Brevo credit, so the copy goes only to those who
    // asked for it.
    expect(copies[0].cc).toEqual(["admin1@test.local", "admin2@test.local"]);
    expect(copies[0].bcc).toBeUndefined();
    expect(copies[0].replyToEmail).toBe("help@sog.gg");
  });

  it("still sends the gedu their copy, with nobody in CC, when no admin opted in", async () => {
    setupAdminClient({
      adminPreferences: [
        { email: "admin1@test.local", kind: "session_report_copy", channel: "email", enabled: false },
      ],
    });

    await POST(createRequest());

    const copies = staffCopies();
    expect(copies).toHaveLength(1);
    expect(copies[0].toEmail).toBe("gedu@test.local");
    expect(copies[0].cc).toEqual([]);
    expect(copies[0].htmlContent).toContain(`color:${STATUS.info}`);
  });

  it("links the staff copy to the gedu workspace's product page", async () => {
    await POST(createRequest());

    // The gedu routes are keyed by product, not group — the page resolves the
    // educator's own group itself.
    const copy = staffCopies()[0];
    expect(copy.htmlContent).toContain(`${ORIGIN}/gedu/clubs/${PRODUCT_ID}`);
    // The group's name stands in the child's slot, so the copy reads as a record
    // of what the group was sent rather than as one child's mail.
    expect(copy.htmlContent).toContain("Kettukallio");
  });

  // -- The group's label --
  //
  // A named group is named; an unnamed one among several is lettered in each
  // reader's own language; a product's only, unnamed group is not mentioned.

  it("letters an unnamed group among several in each reader's language", async () => {
    setupAdminClient({ group: { ...GROUP_ROW, name: null, fallback_ordinal: 2 } });
    await POST(createRequest());

    expect(mailTo("aino-parent@test.local").htmlContent).toContain(">Ryhmä B</td>");
    expect(mailTo("vaino-parent@test.local").htmlContent).toContain(">Group B</td>");
    // The staff copy names it in the child's slot as well as in the facts.
    expect(staffCopies()[0].htmlContent.split("Group B").length - 1).toBe(2);
  });

  it("mentions no group for a product's only, unnamed group", async () => {
    setupAdminClient({ group: { ...GROUP_ROW, name: null, fallback_ordinal: null } });
    await POST(createRequest());

    expect(mailTo("aino-parent@test.local").htmlContent).not.toContain(">Ryhmä</td>");
    expect(mailTo("vaino-parent@test.local").htmlContent).not.toContain(">Group</td>");
    const copy = staffCopies()[0].htmlContent;
    expect(copy).not.toContain(">Group</td>");
    // The intro names the product's session alone, with nothing in the slot.
    expect(copy).toContain("’s report from the ");
  });

  /**
   * The copy names itself as one, and the family mails do not.
   *
   * This is the route's half of the variant — the builder can render the banner
   * and still never be asked to. What it prevents is the confusion the banner
   * was written for (staff reading their own To and CC as a leaked family mail)
   * and the far worse inverse: a parent told their report is a copy of what
   * went to the other families.
   */
  it("opens the staff copy with the banner and leaves it off every family mail", async () => {
    await POST(createRequest());

    const copy = staffCopies()[0];
    // The load-bearing check is the banner's own markup, not its words: these
    // mails are rendered in each reader's locale, so an English string proves
    // nothing about the Finnish parent's mail — it would be absent from that one
    // whether the banner rendered or not. The callout's label is the only text
    // in this template set in the info colour, and it is the same bytes in every
    // locale, so that colour is what tells a staff copy from a family one.
    expect(copy.htmlContent).toContain(`color:${STATUS.info}`);
    // The English copy's words still earn their place — this sender reads in
    // `en`, and the marker cannot tell a banner from an empty one.
    expect(copy.htmlContent).toContain("Gedu and Admin copy");
    expect(copy.htmlContent).toContain("Each of those families received their own separate email");

    for (const mail of familyMails()) {
      expect(mail.htmlContent).not.toContain(`color:${STATUS.info}`);
    }
  });

  // -- The staff copy when an ADMIN pressed the button --
  //
  // Three things follow the sender rather than the role, and each of them is
  // wrong in a way somebody would notice if it were left as the gedu case.

  it("does not put an admin sender in their own CC", async () => {
    mockAdmin();

    await POST(createRequest());

    const copies = staffCopies();
    expect(copies).toHaveLength(1);
    expect(copies[0].toEmail).toBe("admin1@test.local");
    // The To address is dropped from the CC, or Brevo delivers the same copy
    // twice to the person who sent it. Every OTHER opted-in admin still gets it.
    expect(copies[0].cc).toEqual(["admin2@test.local"]);
  });

  it("links an admin's staff copy to the admin product page, not the gedu workspace", async () => {
    mockAdmin();

    await POST(createRequest());

    // `/gedu/...` is role-gated to educators, so mailing an admin that URL is
    // mailing them a link the proxy bounces.
    const copy = staffCopies()[0];
    expect(copy.htmlContent).toContain(
      `${ORIGIN}/admin/consumer-clubs/${PRODUCT_ID}`,
    );
    expect(copy.htmlContent).not.toContain(`${ORIGIN}/gedu/clubs/`);
  });

  it("signs an admin's family mails with the admin's own name", async () => {
    mockAdmin();

    await POST(createRequest());

    // The mail says who it is from. An admin sending on a gedu's behalf is
    // still the person who sent it, and naming the educator instead would be a
    // claim about a person rather than a cosmetic slip.
    expect(familyMails()[0].htmlContent).toContain("Sylvia");
    expect(familyMails()[0].htmlContent).not.toContain("Marianne");
  });

  it("mails the families exactly what a gedu's send would", async () => {
    mockAdmin();

    const response = await POST(createRequest());
    const data = await response.json();

    // The families are not told, and must not be told, that this went out from
    // the admin panel: it is their group's report either way.
    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 3, failed: 0, skipped: 0 });
    expect(familyMails().map((mail) => mail.toEmail).sort()).toEqual([
      "aino-parent@test.local",
      "sylvie@test.local",
      "vaino-parent@test.local",
    ]);
  });

  it("answers 200 when only the staff copy throws", async () => {
    mockSendTransactionalEmail.mockImplementation(
      (options: SentMail) =>
        options.cc
          ? Promise.reject(new Error("Brevo said no"))
          : Promise.resolve({ messageId: "msg-1" }),
    );

    const response = await POST(createRequest());
    const data = await response.json();

    // The families are the outcome; the copy is the record. Its failure is
    // logged and changes nothing — least of all the claim.
    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 3, failed: 0, skipped: 0 });
    expect(release.patch).toBeNull();
  });

  // -- Failure --

  it("releases the claim and answers 502 when every family send throws", async () => {
    mockSendTransactionalEmail.mockRejectedValue(new Error("Brevo is down"));

    const response = await POST(createRequest());

    expect(response.status).toBe(502);
    // Nobody received anything, so no record of a send may stand and no copy
    // may claim one happened.
    expect(staffCopies()).toHaveLength(0);
    expect(release.patch).toEqual({
      report_emailed_at: null,
      report_emailed_by: null,
    });
    // Guarded on the stamp the claim wrote: a release must not undo a different
    // send that landed in between.
    expect(release.filters).toEqual([
      ["id", SESSION_ID],
      ["report_emailed_at", CLAIMED_AT],
    ]);
  });

  it("releases the claim and answers 500 when resolving the recipients fails", async () => {
    // The claim commits before anything is sent, so every throw in the window
    // between them would otherwise leave the session stamped as emailed with
    // nobody mailed — and the next press told it had already gone out.
    setupAdminClient({
      registerError: {
        code: "57014",
        message: "canceling statement due to statement timeout",
      },
    });

    const response = await POST(createRequest());

    expect(response.status).toBe(500);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(release.patch).toEqual({
      report_emailed_at: null,
      report_emailed_by: null,
    });
    // The same guard the every-send-failed path uses: a release must not undo a
    // different send that landed in between.
    expect(release.filters).toEqual([
      ["id", SESSION_ID],
      ["report_emailed_at", CLAIMED_AT],
    ]);
  });

  it("keeps the claim, sends the copy and reports the counts when one send throws", async () => {
    mockSendTransactionalEmail.mockImplementation((options: SentMail) =>
      options.toEmail === "vaino-parent@test.local"
        ? Promise.reject(new Error("mailbox full"))
        : Promise.resolve({ messageId: "msg-1" }),
    );

    const response = await POST(createRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ sent: 2, failed: 1, skipped: 0 });
    // The families who did receive it must not receive it twice.
    expect(release.patch).toBeNull();
    expect(staffCopies()).toHaveLength(1);
  });

  it("does not stop the fan-out at the first rejection", async () => {
    mockSendTransactionalEmail.mockImplementation((options: SentMail) =>
      options.toEmail === "aino-parent@test.local"
        ? Promise.reject(new Error("mailbox full"))
        : Promise.resolve({ messageId: "msg-1" }),
    );

    await POST(createRequest());

    expect(familyMails()).toHaveLength(3);
    expect(staffCopies()).toHaveLength(1);
  });
});
