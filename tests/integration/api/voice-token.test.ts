import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { formatInTimeZone } from "date-fns-tz";
import { NextResponse } from "next/server";
import { POST } from "@/app/api/voice/token/route";
import { DailyApiError } from "@/lib/daily";
import { mockSupabaseSuccess } from "../../mocks/supabase";
import { VOICE_CONFIG } from "@/lib/constants/voice";
import type { DeliveryMode, ProductTopic, VoiceRoomMode } from "@/types";
import { expectLogged } from "../../helpers/console";

// --- Mocks ---

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockAdminFrom = vi.fn();
const mockAdminRpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: (...args: unknown[]) => mockAdminFrom(...args),
    rpc: (...args: unknown[]) => mockAdminRpc(...args),
  })),
}));

const mockCreateMeetingToken = vi.fn();
const mockGetOrCreateDailyRoom = vi.fn();
vi.mock("@/lib/daily", async () => {
  const actual = await vi.importActual<typeof import("@/lib/daily")>("@/lib/daily");
  return {
    ...actual,
    createMeetingToken: (...args: unknown[]) => mockCreateMeetingToken(...args),
    getOrCreateDailyRoom: (...args: unknown[]) => mockGetOrCreateDailyRoom(...args),
  };
});

// --- Helpers ---

const GROUP_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const PRODUCT_ID = "11111111-2222-3333-4444-555555555555";

// Inspectable spies for the self-healing prune chain
// (voice_private_zone_occupants.delete().eq().lt()).
const placementLt = vi.fn();
const placementEq = vi.fn();
const placementDelete = vi.fn();

// Spies for the occupancy read that bakes canReceive
// (voice_private_zone_occupants.select().eq().eq()).
const occupantEq2 = vi.fn();
const occupantEq1 = vi.fn();
const occupantSelect = vi.fn();

// Which game-account table the route actually touched on a join. A topic about
// no single game account must read *neither* — "no row found" and "never asked"
// produce the same empty identity, and only this can tell them apart.
const gameAccountReads: string[] = [];

// Every session date the route looked a substitution up under, in order. The
// cross-midnight cases are claims about *which date* is asked for, and a 200
// cannot distinguish "asked for the session's date" from "asked for today and
// the two happened to match".
const substitutionDatesAsked: string[] = [];

/** One row of `group_open_session_windows`, as PostgREST hands it back. */
interface OpenWindowRow {
  session_date: string;
  starts_at: string;
  ends_at: string;
  opens_at: string;
  closes_at: string;
  cancelled: boolean;
}

/**
 * What the database answers for the group's open windows on this test. The
 * route's arithmetic on the window lives in the database now, and its own DB
 * test covers it; what this suite pins is what the route does with the rows.
 */
let openWindows: OpenWindowRow[] = [];

// Every argument object the route called the window function with.
const windowCalls: unknown[] = [];

/**
 * A calendar date in the fixture product's zone.
 *
 * Computed with the route's own helper rather than restated, because the whole
 * claim of the substitution cases is that the date is the *product's* rather than the
 * runtime's: a hardcoded string would pass on a Helsinki machine and fail on a
 * UTC runner for eleven hours of every day.
 */
function dateInProductZone(
  instant: Date = new Date(),
  timezone = "Europe/Helsinki",
): string {
  return formatInTimeZone(instant, timezone, "yyyy-MM-dd");
}

/**
 * A window row for an hour-long session starting at `sessionStart`, dated
 * `sessionDate` (by default its date in the fixture product's zone).
 */
function windowRow(
  sessionStart: Date,
  { sessionDate, cancelled = false }: { sessionDate?: string; cancelled?: boolean } = {},
): OpenWindowRow {
  const endsAt = new Date(sessionStart.getTime() + 3600_000);
  return {
    session_date: sessionDate ?? dateInProductZone(sessionStart),
    starts_at: sessionStart.toISOString(),
    ends_at: endsAt.toISOString(),
    opens_at: new Date(sessionStart.getTime() - 300_000).toISOString(),
    closes_at: new Date(endsAt.getTime() + 300_000).toISOString(),
    cancelled,
  };
}

/**
 * Make the database report one open window, for a session starting at
 * `sessionStart`.
 *
 * The substitution cases derive the date they seed **from this same instant**, so
 * nothing in them is keyed to the wall clock: a run that crossed local midnight
 * between seeding a substitution and reading the route would otherwise flip, which is
 * a real non-determinism rather than a flake to re-run.
 */
function openWindowFor(
  sessionStart: Date,
  options: { sessionDate?: string; cancelled?: boolean } = {},
) {
  openWindows = [windowRow(sessionStart, options)];
}

function tokenRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost:3000/api/voice/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Who the last `authAs` signed in — the id a member's row carries. */
let authedUserId = "";

function authAs(
  userId: string,
  profile: { role: string; first_name: string },
) {
  authedUserId = userId;
  mockRequireRole.mockResolvedValue({
    user: { id: userId },
    profile,
    supabase: {},
  });
}

/**
 * Build the `from(...)` router used by the route — `product_groups`, then
 * `gedu_group_assignments` and its neighbours for a gedu — dispatched by table
 * name, and the RPCs: the open session windows, `session_room_placements`,
 * which seat-holders (gamer or customer) are admitted by when a window is open,
 * and `group_members_now`, which tells a member from a stranger when none is.
 */
function mockTables(opts: {
  group: {
    timezone?: string;
    delivery_mode?: DeliveryMode;
    /** Drives which game identity (if any) the token carries. Defaults to the
     *  Minecraft Java topic, which is what most remote clubs are. */
    topic?: ProductTopic;
    /** How the product is joined. Defaults to the Sogverse room. */
    voice_room_mode?: VoiceRoomMode;
  } | null;
  /**
   * Whether the joiner holds a place in the group now. Either way the group has
   * another member too, so a refusal is the route finding the joiner absent from
   * a real list rather than reading an empty one.
   */
  member?: boolean;
  /**
   * Whether the first open window's room admits the joiner — answered only
   * when the route asks with that window's own bounds. Defaults to `member`:
   * a club seat holding its place now is admitted to the window too.
   */
  placedInWindow?: boolean;
  geduAssignment?: { group_id: string } | null;
  /**
   * The gedu's live substitution on this group, if any, keyed by the session date the
   * route asks for. The mock answers a row only when the route's own `eq`
   * chain asked about a date in this map — which is what makes "admitted on the
   * substitution date, refused on every other" a real assertion rather than a
   * constant.
   */
  substitutionsByDate?: Record<string, boolean>;
  /** Whether the joining gedu is still certified. Defaults to true. */
  certified?: boolean;
  /**
   * The group the joining gedu holds a trainee seat on, if any. The mock
   * answers a row only when the route's own `eq` chain asked about *this*
   * group, which is what makes "refused on a sibling group" a real assertion.
   */
  traineeSeatGroupId?: string;
  minecraftAccount?: { minecraft_username: string | null; minecraft_uuid: string | null } | null;
  robloxAccount?: { roblox_username: string | null; roblox_user_id: number | null } | null;
}) {
  mockAdminRpc.mockImplementation((
    fn: string,
    args: { p_group_id: string; p_opens_at?: string; p_closes_at?: string },
  ) => {
    if (fn === "session_room_placements") {
      const window = openWindows.at(0);
      const askedTheWindow =
        args.p_group_id === GROUP_ID &&
        window !== undefined &&
        args.p_opens_at === window.opens_at &&
        args.p_closes_at === window.closes_at;
      const ids = !askedTheWindow
        ? []
        : (opts.placedInWindow ?? opts.member) === true
          ? ["another-member-id", authedUserId]
          : ["another-member-id"];
      return Promise.resolve(
        mockSupabaseSuccess(ids.map((id) => ({ seat_id: `seat-${id}`, participant_id: id }))),
      );
    }
    if (fn === "group_members_now") {
      const asked = args.p_group_id;
      const ids = asked !== GROUP_ID
        ? []
        : opts.member === true
          ? ["another-member-id", authedUserId]
          : ["another-member-id"];
      return Promise.resolve(
        mockSupabaseSuccess(ids.map((id) => ({ participant_id: id }))),
      );
    }
    if (fn !== "group_open_session_windows") {
      return Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } });
    }
    windowCalls.push(args);
    return Promise.resolve(mockSupabaseSuccess(openWindows));
  });
  // The assignment row stands for a current period, so the mock answers it
  // only when the route asked for one: a read that forgot `ended_at is null`
  // finds nothing and the assignment cases fail.
  const isCurrentAssignment = vi.fn((column: string, value: unknown) => ({
    limit: vi.fn().mockReturnValue({
      maybeSingle: vi
        .fn()
        .mockResolvedValue(
          mockSupabaseSuccess(
            column === "ended_at" && value === null ? (opts.geduAssignment ?? null) : null,
          ),
        ),
    }),
  }));
  mockAdminFrom.mockImplementation((table: string) => {
    if (table === "product_groups") {
      const row = opts.group
        ? {
            id: GROUP_ID,
            product_id: PRODUCT_ID,
            product: {
              id: PRODUCT_ID,
              timezone: opts.group.timezone ?? "Europe/Helsinki",
              delivery_mode: opts.group.delivery_mode ?? "online",
              topic: opts.group.topic ?? "minecraft_java",
              voice_room_mode: opts.group.voice_room_mode ?? "sogverse",
            },
          }
        : null;
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue(mockSupabaseSuccess(row)),
          }),
        }),
      };
    }
    if (table === "gedu_group_assignments") {
      // .select().eq(gedu_id).eq(product_id).is(ended_at, null).limit()
      // .maybeSingle() — only a current period admits.
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              is: isCurrentAssignment,
            }),
          }),
        }),
      };
    }
    if (table === "session_substitution_requests") {
      // The route's chain is .select().eq(group).in(dates).eq(substitute_id)
      // .eq(status).limit().maybeSingle(). The dates arrive as one `in`, which
      // the mock captures — both to answer from the map and to record on
      // `substitutionDatesAsked`, because *which* dates the route asked about is the
      // claim of the cross-midnight cases and not something a 200 alone proves.
      let askedDates: string[] = [];
      const chain = {
        eq: () => chain,
        in: (_column: string, values: string[]) => {
          askedDates = values;
          return chain;
        },
        limit: () => ({
          maybeSingle: () => {
            substitutionDatesAsked.push(...askedDates);
            return Promise.resolve(
              mockSupabaseSuccess(
                askedDates.some((date) => opts.substitutionsByDate?.[date] === true)
                  ? { id: "substitution-1" }
                  : null,
              ),
            );
          },
        }),
      };
      return { select: vi.fn().mockReturnValue(chain) };
    }
    if (table === "gedu_group_trainees") {
      // .select().eq(group_id).eq(gedu_id).maybeSingle() — the group asked
      // about is captured so a seat on a sibling group answers nothing.
      let askedGroup: string | null = null;
      const chain = {
        eq: (column: string, value: string) => {
          if (column === "group_id") askedGroup = value;
          return chain;
        },
        maybeSingle: () =>
          Promise.resolve(
            mockSupabaseSuccess(
              opts.traineeSeatGroupId !== undefined &&
                askedGroup === opts.traineeSeatGroupId
                ? { group_id: askedGroup }
                : null,
            ),
          ),
      };
      return { select: vi.fn().mockReturnValue(chain) };
    }
    if (table === "gedu_profiles") {
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue(
              mockSupabaseSuccess({ certified: opts.certified ?? true }),
            ),
          }),
        }),
      };
    }
    if (table === "minecraft_accounts") {
      gameAccountReads.push(table);
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi
              .fn()
              .mockResolvedValue(mockSupabaseSuccess(opts.minecraftAccount ?? null)),
          }),
        }),
      };
    }
    if (table === "roblox_accounts") {
      gameAccountReads.push(table);
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi
              .fn()
              .mockResolvedValue(mockSupabaseSuccess(opts.robloxAccount ?? null)),
          }),
        }),
      };
    }
    if (table === "voice_private_zone_occupants") {
      // Two uses on join: the self-healing prune (delete().eq().lt()) and the
      // current-window occupancy read that bakes canReceive (select().eq().eq()).
      return { delete: placementDelete, select: occupantSelect };
    }
    return {};
  });
}

// --- Tests ---

describe("POST /api/voice/token", () => {
  const originalEnv = process.env.NEXT_PUBLIC_DAILY_DOMAIN;

  beforeEach(() => {
    vi.clearAllMocks();
    gameAccountReads.length = 0;
    substitutionDatesAsked.length = 0;
    windowCalls.length = 0;
    // Rebuild the prune chain each test (clearAllMocks wipes return values).
    placementLt.mockResolvedValue({ error: null });
    placementEq.mockReturnValue({ lt: placementLt });
    placementDelete.mockReturnValue({ eq: placementEq });
    // Occupancy read defaults to empty (no private occupants → no canReceive).
    occupantEq2.mockResolvedValue({ data: [], error: null });
    occupantEq1.mockReturnValue({ eq: occupantEq2 });
    occupantSelect.mockReturnValue({ eq: occupantEq1 });
    process.env.NEXT_PUBLIC_DAILY_DOMAIN = "testdomain";
    mockCreateMeetingToken.mockResolvedValue("mock-daily-token");
    mockGetOrCreateDailyRoom.mockResolvedValue({
      id: "room-id",
      name: "test-room",
      url: "https://testdomain.daily.co/test-room",
      privacy: "private",
      created_at: new Date().toISOString(),
    });
    // Default window: a session that started a minute ago, open for an hour.
    openWindowFor(new Date(Date.now() - 60_000));
  });

  afterEach(() => {
    process.env.NEXT_PUBLIC_DAILY_DOMAIN = originalEnv;
  });

  it("returns 401 when not authenticated", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const res = await POST(tokenRequest({ groupId: GROUP_ID }));
    expect(res.status).toBe(401);
  });

  it("returns 403 when the role gate refuses (e.g. a PIN-locked parent)", async () => {
    // Customers are admitted to this route, but `requireRole` still applies the
    // parent-PIN gate to them. A locked parent session never reaches the
    // handler — pinned here so the PIN interaction isn't lost when someone
    // reads the roles list and assumes every customer gets in.
    mockRequireRole.mockResolvedValue(
      NextResponse.json(
        { error: "PIN verification required", code: "PIN_REQUIRED" },
        { status: 403 },
      ),
    );
    const res = await POST(tokenRequest({ groupId: GROUP_ID }));
    expect(res.status).toBe(403);
  });

  it("returns 400 when groupId is missing", async () => {
    authAs("gedu-id", { role: "gedu", first_name: "Edu" });
    const res = await POST(tokenRequest({}));
    expect(res.status).toBe(400);
  });

  it("returns 404 when the group does not exist", async () => {
    authAs("gedu-id", { role: "gedu", first_name: "Edu" });
    mockTables({ group: null });
    const res = await POST(tokenRequest({ groupId: GROUP_ID }));
    const data = await res.json();
    expect(res.status).toBe(404);
    expect(data.error).toBe("Room not found");
  });

  it("returns 404 when the product is in person, which has no voice room", async () => {
    authAs("gedu-id", { role: "gedu", first_name: "Edu" });
    mockTables({
      group: { delivery_mode: "in_person" },
      geduAssignment: { group_id: GROUP_ID },
    });
    const res = await POST(tokenRequest({ groupId: GROUP_ID }));
    expect(res.status).toBe(404);
  });

  it("admits a member of a hybrid product, whose sessions all have the voice room", async () => {
    authAs("gedu-id", { role: "gedu", first_name: "Edu" });
    mockTables({
      group: { delivery_mode: "hybrid" },
      geduAssignment: { group_id: GROUP_ID },
    });
    const res = await POST(tokenRequest({ groupId: GROUP_ID }));
    expect(res.status).toBe(200);
  });

  describe("membership gate", () => {
    it("rejects a gamer who is not a member of the group now", async () => {
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: false });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not enrolled in this group");
    });

    it("admits a seat placed in the group for the window, though it holds no place now", async () => {
      // A trial seat is its one session: at the lead-in it has not started,
      // and in the five minutes after the session it has ended. Placed during
      // the window is the question, so the room opens to it for the whole of
      // it.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: false, placedInWindow: true });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
    });

    it("refuses a gamer an admin removed mid-session, though they were placed during the window", async () => {
      // The register would still list them: their placement overlaps the
      // window. The room asks whether it admits them now, and a placement
      // someone ended admits nobody from that instant.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: false, placedInWindow: false });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not enrolled in this group");
      const asked = mockAdminRpc.mock.calls.map(([fn]) => fn);
      expect(asked).toContain("session_room_placements");
      expect(asked).not.toContain("group_placements_during");
    });

    it("refuses a seat holding a place in the group that is not placed for this window", async () => {
      // A trial booked for a later session of the group holds its place now,
      // and is in that session's room, not this one.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: true, placedInWindow: false });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not enrolled in this group");
    });

    it("rejects a customer with no seat of their own on the group", async () => {
      // A parent whose *child* holds the seat lands here too: the child's row
      // is keyed to the child's id, so the participant-keyed query finds
      // nothing for the parent and the room is refused. Their route to the
      // child's room is the switch-to-gamer flow, not this one.
      authAs("customer-id", { role: "customer", first_name: "Parent" });
      mockTables({ group: {}, member: false });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not enrolled in this group");
    });

    it("admits a customer holding their own seat in the group, on the same participant-keyed question", async () => {
      authAs("customer-id", { role: "customer", first_name: "Parent" });
      mockTables({ group: {}, member: true });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
      // The query is keyed on the caller's own id — a parent can only ever
      // satisfy it with a seat they occupy themselves.
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "customer-id" }),
      );
    });

    it("rejects a gedu not assigned to the product", async () => {
      authAs("gedu-id", { role: "gedu", first_name: "Edu" });
      mockTables({ group: {}, geduAssignment: null });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not assigned to this group");
    });

    it("admits a sub holding a live substitution on the session being joined", async () => {
      // No assignment anywhere on the product — the acceptance case is a gedu
      // who only ever met this group as somebody's substitute.
      const sessionStart = new Date();
      openWindowFor(sessionStart);
      authAs("sub-id", { role: "gedu", first_name: "Joonas" });
      mockTables({
        group: {},
        geduAssignment: null,
        substitutionsByDate: { [dateInProductZone(sessionStart)]: true },
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "sub-id" }),
      );
    });

    it("refuses a sub whose substitution is on another date of the same group", async () => {
      // The substitution arm is DATE-SCOPED where the assignment arm is not: substituting
      // next Monday buys nothing on this Monday's room. Any date but the
      // session's own is absent from the map, so the lookup finds nothing.
      authAs("sub-id", { role: "gedu", first_name: "Joonas" });
      mockTables({
        group: {},
        geduAssignment: null,
        substitutionsByDate: { "2019-01-01": true },
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not assigned to this group");
    });

    it("keeps a substitution in a session that runs past local midnight", async () => {
      // A Monday 23:30 Helsinki session, read at 00:10 on Tuesday: the room is
      // still Monday's. Asking "does this gedu substitute TODAY" would look
      // Tuesday up and eject them at midnight — so the assertion is on the DATE
      // ASKED FOR, which is the open window's own session date.
      const sessionStart = new Date("2026-03-09T21:30:00.000Z"); // 23:30 Helsinki
      openWindowFor(sessionStart, { sessionDate: "2026-03-09" });
      authAs("sub-id", { role: "gedu", first_name: "Joonas" });
      mockTables({
        group: {},
        geduAssignment: null,
        substitutionsByDate: { "2026-03-09": true },
      });

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));

      expect(res.status).toBe(200);
      expect(substitutionDatesAsked).toEqual(["2026-03-09"]);
    });

    it("admits the substitution of a session that STARTS after local midnight, during its pre-window", async () => {
      // The mirror case, and the one a today-only lookup got wrong in the other
      // direction: a 00:10 Tuesday start opens its window at 23:55 on Monday,
      // when "today" is still Monday and the session is dated Tuesday.
      const sessionStart = new Date("2026-03-09T22:10:00.000Z"); // 00:10 Tue Helsinki
      openWindowFor(sessionStart, { sessionDate: "2026-03-10" });
      authAs("sub-id", { role: "gedu", first_name: "Joonas" });
      mockTables({
        group: {},
        geduAssignment: null,
        substitutionsByDate: { "2026-03-10": true },
      });

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));

      expect(res.status).toBe(200);
      expect(substitutionDatesAsked).toEqual(["2026-03-10"]);
    });

    it("falls back to today and yesterday when no window is open, and still refuses on the window", async () => {
      // With no session in progress there is no session date to be about, so
      // the membership arm asks the SQL predicates' own pair. It admits — and
      // the window gate refuses a moment later, which is the documented order:
      // a non-member and a member both learn only "not assigned" or "not open",
      // never which groups are in session.
      openWindows = [];
      const today = dateInProductZone();
      authAs("sub-id", { role: "gedu", first_name: "Joonas" });
      mockTables({
        group: {},
        geduAssignment: null,
        substitutionsByDate: { [today]: true },
      });

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();

      expect(res.status).toBe(403);
      expect(data.error).toBe("Room is not open yet");
      expect(substitutionDatesAsked).toHaveLength(2);
      expect(substitutionDatesAsked[0]).toBe(today);
      // Yesterday, derived from the product-local calendar rather than from a
      // flat 24-hour step — which lands back on today the day a clock goes back.
      const [year, month, day] = today.split("-").map(Number);
      expect(substitutionDatesAsked[1]).toBe(
        new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10),
      );
    });

    it("refuses a sub who has since been de-certified", async () => {
      // Certification gates holding a substitution, so losing it ends the access
      // mid-window rather than only at approval time.
      const sessionStart = new Date();
      openWindowFor(sessionStart);
      authAs("sub-id", { role: "gedu", first_name: "Joonas" });
      mockTables({
        group: {},
        geduAssignment: null,
        substitutionsByDate: { [dateInProductZone(sessionStart)]: true },
        certified: false,
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(403);
    });

    it("does not narrow an assigned gedu to their substitution dates", async () => {
      // The substitution arm ADDS to the product-wide assignment mobility. An assigned
      // gedu with no substitution at all still joins, and the route never asks.
      authAs("gedu-id", { role: "gedu", first_name: "Edu" });
      mockTables({
        group: {},
        geduAssignment: { group_id: GROUP_ID },
        substitutionsByDate: {},
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
    });

    it("admits a trainee to their own group's room, as a participant and never an owner", async () => {
      authAs("trainee-id", { role: "gedu", first_name: "Tiia" });
      mockTables({
        group: {},
        geduAssignment: null,
        traineeSeatGroupId: GROUP_ID,
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(200);
      // The role slot stays `gedu` — a trainee reads as a gedu to the room —
      // and the owner flag, which is the whole moderator surface, is false.
      expect(data.role).toBe("gedu");
      expect(data.standing).toBe("trainee");
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({
          isOwner: false,
          userName: expect.stringMatching(/^trainee-id\|gedu\|Tiia\|/),
        }),
      );
    });

    it("refuses a trainee on a sibling group of the product they train on", async () => {
      // An assignment reaches every group of the product; a trainee seat
      // reaches one. A seat on another group of the same product buys nothing
      // here.
      authAs("trainee-id", { role: "gedu", first_name: "Tiia" });
      mockTables({
        group: {},
        geduAssignment: null,
        traineeSeatGroupId: "99999999-8888-7777-6666-555555555555",
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not assigned to this group");
      expect(mockCreateMeetingToken).not.toHaveBeenCalled();
    });

    it("admin bypasses the membership check", async () => {
      authAs("admin-id", { role: "admin", first_name: "Boss" });
      mockTables({ group: {} });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
    });

    it("allows an active participant regardless of how recently they signed up", async () => {
      // v2 dropped the v1 mid-session enrollment gate — active membership
      // is the binary access predicate, so a gamer who joined 30s ago
      // gets in just like one who joined a week ago.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({
        group: {},
        member: true,
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
    });
  });

  describe("Sogverse room gate", () => {
    it.each(["external", "none"] as const)(
      "refuses a member of a product joined %s, with its own code, and never touches Daily",
      async (mode) => {
        authAs("gamer-id", { role: "gamer", first_name: "Kid" });
        mockTables({
          group: { voice_room_mode: mode },
          member: true,
        });
        const res = await POST(tokenRequest({ groupId: GROUP_ID }));
        const data = await res.json();
        expect(res.status).toBe(403);
        expect(data.code).toBe("NOT_A_SOGVERSE_ROOM");
        expect(mockGetOrCreateDailyRoom).not.toHaveBeenCalled();
        expect(mockCreateMeetingToken).not.toHaveBeenCalled();
      },
    );

    it("refuses an admin too: there is no Sogverse room for anyone", async () => {
      authAs("admin-id", { role: "admin", first_name: "Boss" });
      mockTables({ group: { voice_room_mode: "external" } });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.code).toBe("NOT_A_SOGVERSE_ROOM");
    });

    it("tells a member the real reason even when no window is open", async () => {
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({
        group: { voice_room_mode: "none" },
        member: true,
      });
      openWindows = [];
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.code).toBe("NOT_A_SOGVERSE_ROOM");
    });

    it("refuses a non-member as a non-member, without revealing how the product is joined", async () => {
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: { voice_room_mode: "external" }, member: false });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not enrolled in this group");
      expect(data.code).toBeUndefined();
    });
  });

  describe("session window gate", () => {
    it("asks the database for the group's open windows, at its own clock", async () => {
      // No `p_at`: the database's now() is the clock, so the room and its chat,
      // which reads the same function, are asked about the same instant.
      authAs("admin-id", { role: "admin", first_name: "Boss" });
      mockTables({ group: {} });
      await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(windowCalls).toEqual([{ p_group_id: GROUP_ID }]);
    });

    it("rejects when no window is open", async () => {
      authAs("gedu-id", { role: "gedu", first_name: "Edu" });
      mockTables({ group: {}, geduAssignment: { group_id: GROUP_ID } });
      openWindows = [];
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("Room is not open yet");
      expect(mockCreateMeetingToken).not.toHaveBeenCalled();
    });

    it("joins the first window when several are open", async () => {
      // The database orders overlapping windows earliest-opening first; the
      // route takes that order as given, so its room and token are the first
      // row's.
      authAs("gedu-id", { role: "gedu", first_name: "Edu" });
      mockTables({ group: {}, geduAssignment: { group_id: GROUP_ID } });
      const first = windowRow(new Date(Date.now() - 50 * 60_000));
      const second = windowRow(new Date(Date.now() - 60_000));
      openWindows = [first, second];

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.sessionOpensAt).toBe(first.opens_at);
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({
          expUnix:
            Math.round(new Date(first.closes_at).getTime() / 1000) +
            VOICE_CONFIG.TOKEN_EXPIRY_GRACE_SECONDS,
        }),
      );
    });

    it("fails loudly when the window read fails, rather than refusing", async () => {
      authAs("admin-id", { role: "admin", first_name: "Boss" });
      mockTables({ group: {} });
      mockAdminRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(500);
      expectLogged("error", "[/api/voice/token] unhandled failure: { message: 'db down' }");
      expect(mockCreateMeetingToken).not.toHaveBeenCalled();
    });
  });

  describe("cancelled session", () => {
    it("refuses a member on a cancelled session, and never touches Daily", async () => {
      openWindowFor(new Date(), { cancelled: true });
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: true });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("This session is cancelled");
      expect(mockGetOrCreateDailyRoom).not.toHaveBeenCalled();
      expect(mockCreateMeetingToken).not.toHaveBeenCalled();
    });

    it("refuses an admin too: a cancelled session has no room for anyone", async () => {
      openWindowFor(new Date(), { cancelled: true });
      authAs("admin-id", { role: "admin", first_name: "Admin" });
      mockTables({ group: {} });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(403);
      expect(mockCreateMeetingToken).not.toHaveBeenCalled();
    });

    it("refuses when the first open window is cancelled, though a later one is not", async () => {
      // The first window is the session being joined; a cancelled one is not
      // skipped for the next.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: true });
      openWindows = [
        windowRow(new Date(Date.now() - 50 * 60_000), { cancelled: true }),
        windowRow(new Date(Date.now() - 60_000)),
      ];
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("This session is cancelled");
    });

    it("admits when only a later open window is cancelled", async () => {
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: true });
      openWindows = [
        windowRow(new Date(Date.now() - 50 * 60_000)),
        windowRow(new Date(Date.now() - 60_000), { cancelled: true }),
      ];
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
    });

    it("refuses a non-member as a non-member, without revealing the cancellation", async () => {
      openWindowFor(new Date(), { cancelled: true });
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: false });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.error).toBe("You are not enrolled in this group");
    });
  });

  describe("happy path + Daily mechanics", () => {
    it("requests the deterministic room with exp = windowClosesAt + grace, then mints a gamer non-owner token", async () => {
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({
        group: {},
        member: true,
      });
      openWindowFor(new Date(Date.now() - 60_000));
      const windowClosesAt = new Date(openWindows[0].closes_at);

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.role).toBe("gamer");
      expect(data.token).toBe("mock-daily-token");

      const expectedExp =
        Math.round(windowClosesAt.getTime() / 1000) +
        VOICE_CONFIG.TOKEN_EXPIRY_GRACE_SECONDS;

      expect(mockGetOrCreateDailyRoom).toHaveBeenCalledWith(
        expect.objectContaining({
          name: expect.stringMatching(
            /^g-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-\d{12}$/,
          ),
          expUnix: expectedExp,
        }),
      );
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({
          isOwner: false,
          expUnix: expectedExp,
          // Daily `user_id` = our profile id, so peers' `participant.user_id`
          // matches what `canReceive.byUserId` keys on.
          userId: "gamer-id",
          // No private-zone occupants → no receive block baked.
          canReceive: undefined,
          // A Minecraft topic with no linked account → the platform slot is
          // present and the identity slots are empty, which the client renders
          // as the "(Unknown)" row.
          userName: "gamer-id|gamer|Kid|minecraft||",
        }),
      );
    });

    it("bakes a canReceive block for a private-zone occupant the joiner isn't with", async () => {
      // The privacy boundary baked at join time: a joiner who isn't in a private
      // zone must not be sent its occupants' media, enforced by the SFU before
      // they connect (no leak window). One occupant, in a zone the joiner isn't
      // in → the joiner's token blocks receiving that occupant.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: true });
      occupantEq2.mockResolvedValue({
        data: [{ user_id: "confined-gamer", zone_id: "zone-private" }],
        error: null,
      });

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "gamer-id",
          canReceive: { base: true, byUserId: { "confined-gamer": false } },
        }),
      );
    });

    it("bakes no block for the occupant themselves (they receive their zone-mates)", async () => {
      // The placed gamer's own token: they're co-zoned with themselves, so the
      // projection blocks nobody — base true, no byUserId entries → undefined.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({ group: {}, member: true });
      occupantEq2.mockResolvedValue({
        data: [{ user_id: "gamer-id", zone_id: "zone-private" }],
        error: null,
      });

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({ canReceive: undefined }),
      );
    });

    // Which identity a room carries is the *product's* decision, not the
    // joiner's: the topic picks the platform, the platform picks the table, and
    // a topic about no single game account reads nothing at all. Three topics,
    // three outcomes — the whole of the branch.
    it("embeds the joiner's Minecraft username + uuid on a Minecraft topic", async () => {
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({
        group: { topic: "minecraft_java" },
        member: true,
        minecraftAccount: {
          minecraft_username: "Steve123",
          minecraft_uuid: "abc-uuid",
        },
      });

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({
          userName: "gamer-id|gamer|Kid|minecraft|Steve123|abc-uuid",
        }),
      );
      expect(gameAccountReads).toEqual(["minecraft_accounts"]);
    });

    it("embeds the joiner's Roblox handle + numeric id on a Roblox topic", async () => {
      // The account key crosses as text either way — a Mojang UUID already is
      // one, a Roblox int64 goes over as its decimal string and the client
      // parses it back to a number.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({
        group: { topic: "roblox_studio" },
        member: true,
        robloxAccount: {
          roblox_username: "BuilderKid",
          roblox_user_id: 1583920471,
        },
      });

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({
          userName: "gamer-id|gamer|Kid|roblox|BuilderKid|1583920471",
        }),
      );
      expect(gameAccountReads).toEqual(["roblox_accounts"]);
    });

    it("mints no game slots — and reads no account table — on a topic about no game account", async () => {
      // An Esports club is about whichever game the product is about, so there
      // is no single handle to show. The token is the same 3-slot shape an
      // instant room mints, and the row hides its identity slot entirely rather
      // than showing "(Unknown)" for an account nobody was ever asked for.
      authAs("gamer-id", { role: "gamer", first_name: "Kid" });
      mockTables({
        group: { topic: "esports" },
        member: true,
        minecraftAccount: {
          minecraft_username: "Steve123",
          minecraft_uuid: "abc-uuid",
        },
      });

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({ userName: "gamer-id|gamer|Kid" }),
      );
      expect(gameAccountReads).toEqual([]);
    });

    it("self-heals: prunes the group's prior-session private-zone occupancy on join", async () => {
      // The non-obvious cleanup path — easy to drop in a refactor. Joining must
      // delete this group's occupancy from windows before the current one, so
      // stale rows can't block re-occupying or over-block a returning user's
      // joiners (and a user who never left is reaped on the next join).
      authAs("admin-id", { role: "admin", first_name: "Boss" });
      mockTables({ group: {} });
      openWindowFor(new Date(Date.now() - 60_000));
      const windowOpensAt = new Date(openWindows[0].opens_at);

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));

      expect(res.status).toBe(200);
      expect(placementDelete).toHaveBeenCalled();
      expect(placementEq).toHaveBeenCalledWith("group_id", GROUP_ID);
      // Strictly older than the current window — current-session rows survive.
      expect(placementLt).toHaveBeenCalledWith(
        "session_opens_at",
        windowOpensAt.toISOString(),
      );
    });

    it("mints an owner token for an assigned gedu", async () => {
      authAs("gedu-id", { role: "gedu", first_name: "Edu" });
      mockTables({
        group: {},
        geduAssignment: { group_id: GROUP_ID },
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.standing).toBe("moderator");
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({ isOwner: true }),
      );
    });

    it("mints an owner token for a substitute on the session they cover", async () => {
      const sessionStart = new Date();
      openWindowFor(sessionStart);
      authAs("sub-id", { role: "gedu", first_name: "Joonas" });
      mockTables({
        group: {},
        geduAssignment: null,
        substitutionsByDate: { [dateInProductZone(sessionStart)]: true },
      });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.standing).toBe("moderator");
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({ isOwner: true }),
      );
    });

    it("mints an owner token for an admin", async () => {
      authAs("admin-id", { role: "admin", first_name: "Boss" });
      mockTables({ group: {} });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(200);
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({ isOwner: true }),
      );
    });

    it("mints a NON-owner token for a customer, and carries `customer` in the role slot", async () => {
      // The security half of admitting customers. `isOwner` is a positive
      // gedu/admin allow-list, not "role !== gamer" — and because the Daily
      // helper feeds that one flag to both `is_owner` and `enable_screenshare`,
      // false here is also what withholds screen share (see the daily.ts unit
      // test that pins the doubling over the real request body).
      authAs("customer-id", { role: "customer", first_name: "Parent" });
      mockTables({ group: {}, member: true });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.role).toBe("customer");
      expect(data.standing).toBe("participant");
      expect(mockCreateMeetingToken).toHaveBeenCalledWith(
        expect.objectContaining({
          isOwner: false,
          userName: "customer-id|customer|Parent|minecraft||",
        }),
      );
    });

    it("returns 500 when Daily fails (errors are not swallowed at the route)", async () => {
      // The duplicate-name race is handled inside getOrCreateDailyRoom and
      // never surfaces here. Any error that does escape the helper is a
      // real Daily failure (outage, auth error) — bubble it as a 500.
      authAs("admin-id", { role: "admin", first_name: "Boss" });
      mockTables({ group: {} });
      mockGetOrCreateDailyRoom.mockRejectedValue(
        new DailyApiError(500, "Daily down"),
      );

      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      expect(res.status).toBe(500);
      expectLogged("error", "[/api/voice/token] unhandled failure: DailyApiError: Daily down");
    });
  });

  describe("response shape", () => {
    it("returns {token, roomUrl, role}", async () => {
      authAs("admin-id", { role: "admin", first_name: "Boss" });
      mockTables({ group: {} });
      const res = await POST(tokenRequest({ groupId: GROUP_ID }));
      const data = await res.json();
      expect(data).toEqual(
        expect.objectContaining({
          token: "mock-daily-token",
          roomUrl: expect.stringContaining(
            "testdomain.daily.co/g-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-",
          ),
          role: "admin",
        }),
      );
    });
  });
});
