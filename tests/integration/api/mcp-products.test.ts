import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_TEST_ORIGIN as ORIGIN, callTool, resultText } from "../../helpers/mcp";
import { expectLogged } from "../../helpers/console";

/**
 * **The product tool, through the real endpoint.** The real gate, SDK and tool
 * module, with the products and enrollments services mocked: what is under
 * test is that the tool pages the admin product list — its filters and its
 * keyset cursor, on the admin's token — hands each product over with what an
 * AI app needs to write about it and pick it for a landing page, says whether
 * a products section shows it by asking the listing over every product type,
 * the read the section draws by, and passes on the raw seat counts and what the
 * shop's own schedule formatter and registration state make of the product.
 * Those two functions' own rules are their own tests'; here they are only
 * shown to reach the answer unchanged.
 *
 * The registrations tool is shown the same way, over the groups and photo
 * consent services: the snapshot reaches the answer whole, the consents are
 * read for exactly the people holding its seats, each seat carries its pause as
 * the enrollments service reads it, and a refusal is a tool error.
 */

const mockGetClaims = vi.fn();
const mockMaybeSingle = vi.fn();
// The holiday breaks are read through their real service, so the RPC it calls
// is the one read mocked at the client.
const mockRpc = vi.fn();
const bearerClient = {
  auth: { getClaims: mockGetClaims },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mockMaybeSingle }) }) }),
  rpc: mockRpc,
};
vi.mock("@/lib/supabase/bearer", () => ({ createBearerClient: () => bearerClient }));

const products = { getAdminListPage: vi.fn(), listVisibleListingAmong: vi.fn() };
vi.mock("@/services/products/products.service", () => ({
  ADMIN_PRODUCT_LIST_PAGE_SIZE: 25,
  ProductsService: vi.fn(() => products),
}));

const enrollments = { getSeatCounts: vi.fn(), getPauseStatesForSeats: vi.fn() };
vi.mock("@/services/enrollments/enrollments.service", () => ({
  EnrollmentsService: vi.fn(() => enrollments),
}));

const groups = {
  getProductGroups: vi.fn(),
  getSessionSeatCounts: vi.fn(),
  getProductSessionsBoard: vi.fn(),
};
vi.mock("@/services/groups/groups.service", () => ({
  GroupsService: vi.fn(() => groups),
}));

const photoConsents = { getForGamers: vi.fn() };
vi.mock("@/services/gamer-photo-consents/gamer-photo-consents.service", () => ({
  GamerPhotoConsentsService: vi.fn(() => photoConsents),
}));

const productPhotoConsents = { getForProduct: vi.fn() };
vi.mock("@/services/gamer-photo-consents/product-gamer-photo-consents.service", () => ({
  ProductGamerPhotoConsentsService: vi.fn(() => productPhotoConsents),
}));

/**
 * The counts read's answer: every id asked about, none taken unless given. The
 * count against the cap is the seats held unless given apart, as a trial's is.
 */
function countsFor(
  taken: Partial<
    Record<string, { active: number; againstCap?: number; waitlist?: number }>
  > = {},
) {
  return (products: readonly { id: string }[]) =>
    Promise.resolve(
      products.map(({ id: productId }) => ({
        productId,
        activeCount: taken[productId]?.active ?? 0,
        heldAgainstCap:
          taken[productId]?.againstCap ?? taken[productId]?.active ?? 0,
        waitlistCount: taken[productId]?.waitlist ?? 0,
        myGamerStates: {},
      })),
    );
}

/**
 * The pause read's answer: every seat asked about, not paused unless given.
 */
function pausesFor(
  given: Partial<
    Record<
      string,
      {
        paused: boolean;
        overdue: boolean;
        startsAt: string | null;
        firstSessionBackAt: string | null;
      }
    >
  > = {},
) {
  return (seatIds: readonly string[]) =>
    Promise.resolve(
      new Map(
        seatIds.map((seatId) => [
          seatId,
          given[seatId] ?? {
            paused: false,
            overdue: false,
            startsAt: null,
            firstSessionBackAt: null,
          },
        ]),
      ),
    );
}

// The page link names its locale's own address.
vi.unmock("@/i18n/navigation");
vi.unmock("next/navigation");

const { POST } = await import("@/app/api/mcp/route");

// The instant every call is read at: after the club starts, before the events.
const NOW = new Date("2026-10-27T12:00:00Z");

const SUPABASE_URL = "https://project.supabase.co";
const CLIENT_ID = "5b0a3f0e-1c55-4c43-8d2e-6a7f3f0f2a90";
const CLUB = "c3000000-0000-4000-8000-000000000001";
const CAMP = "c3000000-0000-4000-8000-000000000002";
const MUNI = "c3000000-0000-4000-8000-000000000003";
const HIDDEN = "c3000000-0000-4000-8000-000000000004";

/** An admin list row with the fields the tool reads, any of them overridden. */
function adminRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    created_at: "2026-10-01T10:00:00Z",
    product_type: "consumer_club",
    topic: "roblox_studio",
    delivery_mode: "online",
    is_visible: true,
    spoken_language_code: "en",
    for_gamers: true,
    for_parents: false,
    min_age: 8,
    max_age: 12,
    soft_min_age: 7,
    soft_max_age: null,
    seat_count: null,
    waitlist_enabled: true,
    registration_opens_at: "2026-08-01T09:00:00+00:00",
    start_date: "2026-09-01",
    end_date: null,
    timezone: "Europe/Helsinki",
    billing_mode: "free",
    product_translations: [{ locale: "en", name: `Product ${id.slice(-1)}`, short_description: "" }],
    product_prices: [],
    schedule_slots: [{ weekday: 1, start_time: "16:00:00", duration_minutes: 90 }],
    locations: null,
    ...overrides,
  };
}

const ESPOO = {
  id: "d1000000-0000-4000-8000-000000000001",
  name: "Espoo",
  name_i18n: { sv: "Esbo" },
  type: "municipality",
  parent: null,
};

const SELLO = {
  id: "d1000000-0000-4000-8000-000000000002",
  name: "Sello Library",
  name_i18n: null,
  type: "site" as const,
  parent: ESPOO,
};

const tool = (args: Record<string, unknown> = {}) => callTool(POST, "list_products", args);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", ORIGIN);
  mockGetClaims.mockResolvedValue({
    data: {
      claims: {
        sub: "8f1c2a8e-6c1b-4a7e-9a52-2d0d3c6e9b11",
        email: "admin@example.com",
        iss: `${SUPABASE_URL}/auth/v1`,
        exp: 2_000_000_000,
        client_id: CLIENT_ID,
      },
    },
    error: null,
  });
  mockMaybeSingle.mockResolvedValue({ data: { role: "admin" }, error: null });
  products.getAdminListPage.mockReset();
  products.listVisibleListingAmong.mockReset();
  enrollments.getSeatCounts.mockReset();
  enrollments.getSeatCounts.mockImplementation(countsFor());
  enrollments.getPauseStatesForSeats.mockReset();
  enrollments.getPauseStatesForSeats.mockImplementation(pausesFor());
  mockRpc.mockReset();
  mockRpc.mockResolvedValue({ data: [], error: null });
  groups.getProductGroups.mockReset();
  groups.getSessionSeatCounts.mockReset();
  groups.getProductSessionsBoard.mockReset();
  groups.getProductSessionsBoard.mockResolvedValue({ product_id: "", sessions: [] });
  photoConsents.getForGamers.mockReset();
  productPhotoConsents.getForProduct.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("list_products", () => {
  it("pages the admin list and says, by the listing, whether a products section shows each one", async () => {
    products.getAdminListPage.mockResolvedValue({
      total: 4,
      rows: [
        adminRow(CLUB, {
          product_translations: [
            { locale: "fi", name: "Roblox-kerho", short_description: "" },
            { locale: "en", name: "Roblox club", short_description: "Weekly." },
          ],
        }),
        adminRow(CAMP, {
          product_type: "camp",
          topic: "minecraft_java",
          delivery_mode: "in_person",
          billing_mode: "paid",
          start_date: "2025-06-02",
          end_date: "2025-06-06",
          locations: SELLO,
          product_prices: [{ currency: "EUR", price_cents: 24900 }],
        }),
        adminRow(MUNI, { product_type: "municipality_club", locations: ESPOO }),
        adminRow(HIDDEN, { is_visible: false }),
      ],
    });
    // The listing holds the club and the municipality club.
    products.listVisibleListingAmong.mockResolvedValue([{ id: CLUB }, { id: MUNI }]);

    const result = await tool();

    expect(products.getAdminListPage).toHaveBeenCalledWith(
      {
        type: null,
        search: "",
        spokenLanguage: null,
        weekday: null,
        geduId: null,
        municipalityId: null,
      },
      { cursor: undefined },
    );
    const [types, ids] = products.listVisibleListingAmong.mock.calls[0];
    expect([...types].sort()).toEqual([
      "camp",
      "consumer_club",
      "event",
      "municipality_club",
      "trial",
    ]);
    expect(ids).toEqual([CLUB, CAMP, MUNI, HIDDEN]);
    // The seat counts are read once, for the whole page, handed the page's own
    // rows, whose types and caps they need.
    expect(enrollments.getSeatCounts).toHaveBeenCalledTimes(1);
    expect(enrollments.getSeatCounts).toHaveBeenCalledWith([
      expect.objectContaining({ id: CLUB, product_type: "consumer_club" }),
      expect.objectContaining({ id: CAMP, product_type: "camp" }),
      expect.objectContaining({ id: MUNI, product_type: "municipality_club" }),
      expect.objectContaining({ id: HIDDEN, product_type: "consumer_club" }),
    ]);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      total: 4,
      products: [
        {
          productId: CLUB,
          names: [
            { locale: "en", name: "Roblox club", shortDescription: "Weekly." },
            { locale: "fi", name: "Roblox-kerho", shortDescription: "" },
          ],
          type: "consumer_club",
          topic: "roblox_studio",
          deliveryMode: "online",
          location: null,
          holidayBreaks: [],
          spokenLanguage: "en",
          forGamers: true,
          forParents: false,
          minAge: 8,
          maxAge: 12,
          softMinAge: 7,
          softMaxAge: null,
          startDate: "2026-09-01",
          endDate: null,
          timezone: "Europe/Helsinki",
          slots: [{ weekday: 1, startTime: "16:00:00", durationMinutes: 90 }],
          schedule: {
            kind: "recurring",
            tzAbbrev: "EET",
            tzAdjusted: false,
            groups: [
              { weekdays: [1], weekdaysLabel: "Tuesday", startTime: "16:00", endTime: "17:30" },
            ],
          },
          registrationOpensAt: "2026-08-01T09:00:00+00:00",
          billingMode: "free",
          prices: [],
          seats: { capacity: null, taken: 0, waitlisted: 0, waitlistEnabled: true, sessions: null },
          registration: { kind: "open", seatCount: null, seatsLeft: null, waitlistEnabled: true },
          pageLink: `${ORIGIN}/en/shop/${CLUB}`,
          publiclyListed: true,
          listing: "listed",
        },
        expect.objectContaining({
          productId: CAMP,
          type: "camp",
          deliveryMode: "in_person",
          startDate: "2025-06-02",
          endDate: "2025-06-06",
          billingMode: "paid",
          prices: [{ currency: "EUR", amountCents: 24900 }],
          pageLink: `${ORIGIN}/en/shop/${CAMP}`,
          listing: "ended",
        }),
        expect.objectContaining({
          productId: MUNI,
          type: "municipality_club",
          // Where its card on its town's schools page leads.
          pageLink: `${ORIGIN}/en/schools/espoo/${MUNI}`,
          // An online municipality club names the area it serves.
          location: { kind: "muni", name: "Espoo" },
          listing: "listed",
        }),
        expect.objectContaining({ productId: HIDDEN, publiclyListed: false, listing: "hidden" }),
      ],
      nextCursor: null,
    });
  });

  it("tells two same-named products on one date apart by their raw slots and the shop's schedule, in the product's own zone", async () => {
    const early = "c3000000-0000-4000-8000-000000000011";
    const late = "c3000000-0000-4000-8000-000000000012";
    const trial = (id: string, startTime: string) =>
      adminRow(id, {
        product_type: "event",
        start_date: "2026-11-07",
        end_date: "2026-11-07",
        timezone: "Europe/London",
        product_translations: [{ locale: "en", name: "Trial session", short_description: "Try it." }],
        schedule_slots: [{ weekday: 5, start_time: startTime, duration_minutes: 60 }],
      });
    products.getAdminListPage.mockResolvedValue({
      total: 2,
      rows: [trial(early, "10:00:00"), trial(late, "11:15:00")],
    });
    products.listVisibleListingAmong.mockResolvedValue([]);

    const result = await tool();

    const names = [{ locale: "en", name: "Trial session", shortDescription: "Try it." }];
    const shown = (start: string, end: string) => ({
      kind: "single",
      tzAbbrev: "GMT",
      tzAdjusted: false,
      date: "7 Nov 2026",
      weekday: "Saturday",
      time: { start, end },
    });
    expect(result.structuredContent?.products).toEqual([
      expect.objectContaining({
        productId: early,
        names,
        startDate: "2026-11-07",
        slots: [{ weekday: 5, startTime: "10:00:00", durationMinutes: 60 }],
        schedule: shown("10:00", "11:00"),
      }),
      expect.objectContaining({
        productId: late,
        names,
        startDate: "2026-11-07",
        slots: [{ weekday: 5, startTime: "11:15:00", durationMinutes: 60 }],
        schedule: shown("11:15", "12:15"),
      }),
    ]);
  });

  it("names an in-person product's site as the product page does", async () => {
    products.getAdminListPage.mockResolvedValue({
      total: 1,
      rows: [
        adminRow(CAMP, {
          product_type: "camp",
          delivery_mode: "in_person",
          end_date: "2026-09-05",
          locations: SELLO,
        }),
      ],
    });
    products.listVisibleListingAmong.mockResolvedValue([]);

    const result = await tool();

    expect(result.structuredContent?.products).toEqual([
      expect.objectContaining({ location: { kind: "site", site: "Sello Library", parent: "Espoo" } }),
    ]);
  });

  it("passes on a running club's holiday breaks as the service returns them, read over the page's span", async () => {
    products.getAdminListPage.mockResolvedValue({
      total: 1,
      rows: [adminRow(CLUB, { end_date: "2026-12-20" })],
    });
    products.listVisibleListingAmong.mockResolvedValue([]);
    mockRpc.mockResolvedValue({
      data: [
        {
          id: "b1000000-0000-4000-8000-000000000001",
          start_date: "2026-12-14",
          end_date: "2026-12-18",
          names: [
            { locale: "en", name: "Christmas break" },
            { locale: "fi", name: "Joululoma" },
          ],
          withdrawn_sessions: [
            {
              session_date: "2026-12-16",
              starts_at: "2026-12-16T15:00:00+00:00",
              ends_at: "2026-12-16T16:00:00+00:00",
            },
          ],
        },
      ],
      error: null,
    });

    const result = await tool();

    // From today in the club's zone to the end of its term.
    expect(mockRpc).toHaveBeenCalledWith("holiday_breaks_document", {
      p_product_id: CLUB,
      p_from: "2026-10-27",
      p_to: "2026-12-20",
    });
    expect(result.structuredContent?.products).toEqual([
      expect.objectContaining({
        productId: CLUB,
        holidayBreaks: [
          {
            id: "b1000000-0000-4000-8000-000000000001",
            startDate: "2026-12-14",
            endDate: "2026-12-18",
            names: [
              { locale: "en", name: "Christmas break" },
              { locale: "fi", name: "Joululoma" },
            ],
            withdrawnSessions: [
              {
                date: "2026-12-16",
                // The service's instants, as the wire carries them.
                startsAt: "2026-12-16T15:00:00.000Z",
                endsAt: "2026-12-16T16:00:00.000Z",
                cancelled: false,
              },
            ],
          },
        ],
      }),
    ]);
  });

  it("reads no holiday breaks for a camp or an event", async () => {
    products.getAdminListPage.mockResolvedValue({
      total: 2,
      rows: [
        adminRow(CAMP, { product_type: "camp", start_date: "2026-11-02", end_date: "2026-11-06" }),
        adminRow(HIDDEN, { product_type: "event", start_date: "2026-11-07", end_date: "2026-11-07" }),
      ],
    });
    products.listVisibleListingAmong.mockResolvedValue([]);

    const result = await tool();

    expect(mockRpc).not.toHaveBeenCalled();
    expect(result.structuredContent?.products).toEqual([
      expect.objectContaining({ productId: CAMP, holidayBreaks: [] }),
      expect.objectContaining({ productId: HIDDEN, holidayBreaks: [] }),
    ]);
  });

  it("passes on the raw seat counts, and the shop's sign-up state over them", async () => {
    const open = "c3000000-0000-4000-8000-000000000021";
    const full = "c3000000-0000-4000-8000-000000000022";
    products.getAdminListPage.mockResolvedValue({
      total: 2,
      rows: [
        adminRow(open, { seat_count: 10 }),
        adminRow(full, { seat_count: 10, waitlist_enabled: false }),
      ],
    });
    products.listVisibleListingAmong.mockResolvedValue([]);
    enrollments.getSeatCounts.mockImplementation(
      countsFor({
        [open]: { active: 9 },
        [full]: { active: 10, waitlist: 3 },
      }),
    );

    const result = await tool();

    expect(result.structuredContent?.products).toEqual([
      expect.objectContaining({
        productId: open,
        seats: { capacity: 10, taken: 9, waitlisted: 0, waitlistEnabled: true, sessions: null },
        registration: { kind: "open", seatCount: 10, seatsLeft: 1, waitlistEnabled: true },
      }),
      expect.objectContaining({
        productId: full,
        seats: { capacity: 10, taken: 10, waitlisted: 3, waitlistEnabled: false, sessions: null },
        registration: { kind: "full_closed", seatCount: 10 },
      }),
    ]);
  });

  it("counts a trial's bookings and its line per session, as its admin page reads them, and reads none for any other type", async () => {
    const trial = "c3000000-0000-4000-8000-000000000023";
    products.getAdminListPage.mockResolvedValue({
      total: 2,
      rows: [
        adminRow(trial, { product_type: "trial", seat_count: 6, waitlist_enabled: false }),
        adminRow(CLUB),
      ],
    });
    products.listVisibleListingAmong.mockResolvedValue([]);
    groups.getSessionSeatCounts.mockResolvedValue([
      {
        session: {
          date: "2026-11-02",
          startsAt: new Date("2026-11-02T14:00:00Z"),
          endsAt: new Date("2026-11-02T15:30:00Z"),
          cancelled: false,
        },
        bookedCount: 6,
        waitlistCount: 2,
      },
    ]);

    const result = await tool();

    expect(groups.getSessionSeatCounts).toHaveBeenCalledTimes(1);
    expect(groups.getSessionSeatCounts).toHaveBeenCalledWith(trial);
    expect(result.structuredContent?.products).toEqual([
      expect.objectContaining({
        productId: trial,
        seats: {
          capacity: 6,
          taken: 0,
          waitlisted: 0,
          waitlistEnabled: false,
          sessions: [
            {
              date: "2026-11-02",
              startsAt: "2026-11-02T14:00:00.000Z",
              endsAt: "2026-11-02T15:30:00.000Z",
              booked: 6,
              waitlisted: 2,
              cancelled: false,
            },
          ],
        },
      }),
      expect.objectContaining({
        productId: CLUB,
        seats: expect.objectContaining({ sessions: null }),
      }),
    ]);
  });

  // A trial's cap is per session, so its sign-up state is the shop's: open
  // while any session it may be booked on has room, full when none has —
  // never every booking ahead measured against one session's cap.
  it("reads a trial's sign-up state from its roomiest session", async () => {
    const open = "c3000000-0000-4000-8000-000000000024";
    const full = "c3000000-0000-4000-8000-000000000025";
    const trial = { product_type: "trial", seat_count: 6, waitlist_enabled: false };
    products.getAdminListPage.mockResolvedValue({
      total: 2,
      rows: [adminRow(open, trial), adminRow(full, trial)],
    });
    products.listVisibleListingAmong.mockResolvedValue([]);
    groups.getSessionSeatCounts.mockResolvedValue([]);
    enrollments.getSeatCounts.mockImplementation(
      countsFor({
        [open]: { active: 9, againstCap: 3 },
        [full]: { active: 12, againstCap: 6 },
      }),
    );

    const result = await tool();

    expect(result.structuredContent?.products).toEqual([
      expect.objectContaining({
        productId: open,
        seats: expect.objectContaining({ capacity: 6, taken: 9 }),
        registration: {
          kind: "open",
          seatCount: 6,
          seatsLeft: 3,
          waitlistEnabled: false,
        },
      }),
      expect.objectContaining({
        productId: full,
        registration: { kind: "full_closed", seatCount: 6 },
      }),
    ]);
  });

  it("passes the filters through, and pages on with the cursor it handed out", async () => {
    const rows = Array.from({ length: 25 }, (_, n) =>
      adminRow(`c3000000-0000-4000-8000-${String(100 + n).padStart(12, "0")}`, {
        created_at: `2026-10-01T10:00:${String(59 - n).padStart(2, "0")}Z`,
      }),
    );
    products.getAdminListPage.mockResolvedValueOnce({ total: 30, rows });
    products.listVisibleListingAmong.mockResolvedValue([]);

    const first = await tool({ type: "camp", search: "  summer ", spokenLanguage: "fi", weekday: 2 });

    expect(products.getAdminListPage).toHaveBeenLastCalledWith(
      {
        type: "camp",
        search: "summer",
        spokenLanguage: "fi",
        weekday: 2,
        geduId: null,
        municipalityId: null,
      },
      { cursor: undefined },
    );
    expect(first.structuredContent).toMatchObject({ total: 30, nextCursor: expect.any(String) });
    const nextCursor = first.structuredContent?.nextCursor;

    products.getAdminListPage.mockResolvedValueOnce({ total: null, rows: rows.slice(0, 5) });
    const second = await tool({ type: "camp", cursor: nextCursor });

    const last = rows.at(-1);
    expect(products.getAdminListPage).toHaveBeenLastCalledWith(expect.anything(), {
      cursor: { createdAt: last?.created_at, id: last?.id },
    });
    // Only the first page says how many match.
    expect(second.structuredContent).not.toHaveProperty("total");
    expect(second.structuredContent).toMatchObject({ nextCursor: null });
  });

  it.each([
    ["one that does not decode", "not-a-cursor"],
    [
      "one that decodes but names no real row",
      Buffer.from(JSON.stringify({ createdAt: "yesterday", id: "x" })).toString("base64url"),
    ],
  ])("refuses a cursor it never handed out — %s — reading nothing", async (_, cursor) => {
    const result = await tool({ cursor });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/not one list_products handed out/);
    expect(products.getAdminListPage).not.toHaveBeenCalled();
  });

  it("answers a failed read with a generic line", async () => {
    products.getAdminListPage.mockRejectedValue(new Error("connection reset"));

    const result = await tool();

    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe("Sogverse could not read the products. Try again.");
    expectLogged("error", "[mcp] product tool failed: Error: connection reset");
  });
});

describe("get_product_registrations", () => {
  const EVENT = "c3000000-0000-4000-8000-000000000031";
  const GROUPED = "e1000000-0000-4000-8000-000000000001";
  const UNPLACED = "e1000000-0000-4000-8000-000000000002";
  const QUEUED = "e1000000-0000-4000-8000-000000000003";
  const ADULT = "e1000000-0000-4000-8000-000000000004";

  /** The person a place is about: a child's, any field overridden. */
  function person(participantId: string) {
    return {
      participant_id: participantId,
      participant_first_name: "Aino",
      participant_birth_year: 2016,
      participant_birth_month: 4,
      participant_gender: "female",
      participant_minecraft_username: null,
      participant_minecraft_uuid: null,
      participant_roblox_username: "aino_builds",
      participant_roblox_user_id: 123456,
      parent_first_name: "Maija",
      parent_last_name: "Virtanen",
      parent_email: "maija@example.com",
      participant_email: null,
    };
  }

  /** A seat as the snapshot carries it. */
  function seat(participantId: string, overrides: Record<string, unknown> = {}) {
    return {
      ...person(participantId),
      seat_id: `f${participantId.slice(1)}`,
      enrollment_id: `d${participantId.slice(1)}`,
      seat_started_at: "2026-10-20T08:00:00+00:00",
      has_live_subscription: false,
      has_payment_marker: true,
      ...overrides,
    };
  }

  /** A seat placed in a group, as the snapshot carries it. */
  function member(participantId: string, overrides: Record<string, unknown> = {}) {
    return {
      ...seat(participantId),
      placed_at: "2026-10-21T08:00:00+00:00",
      note: null,
      note_updated_by_first_name: null,
      ...overrides,
    };
  }

  /** A waitlist entry as the snapshot carries it. */
  function entry(participantId: string, overrides: Record<string, unknown> = {}) {
    return {
      ...person(participantId),
      waitlist_entry_id: `f${participantId.slice(1)}`,
      waitlisted_at: "2026-10-20T08:00:00+00:00",
      has_payment_marker: false,
      seat_offer_sent_at: null,
      seat_offer_expiry_notified_at: null,
      seat_offer_deadline: null,
      ...overrides,
    };
  }

  const SNAPSHOT = {
    product_id: EVENT,
    groups: [
      {
        id: "a1000000-0000-4000-8000-000000000001",
        name: "Group 1",
        created_at: "2026-10-01T10:00:00+00:00",
        gedus: [
          {
            id: "b1000000-0000-4000-8000-000000000001",
            first_name: "Eero",
            email: "eero@example.com",
            role: "primary",
          },
        ],
        trainees: [],
        members: [member(GROUPED)],
      },
    ],
    unassigned: [
      seat(UNPLACED),
      seat(ADULT, {
        participant_first_name: "Liisa",
        participant_birth_year: null,
        participant_birth_month: null,
        participant_gender: null,
        participant_roblox_username: null,
        participant_roblox_user_id: null,
        parent_first_name: null,
        parent_last_name: null,
        parent_email: null,
        participant_email: "liisa@example.com",
      }),
    ],
    waitlist: [entry(QUEUED)],
  };

  /** The pause fields a seat not paused carries in the answer. */
  const NOT_PAUSED = {
    paused: false,
    pause_starts_at: null,
    pause_overdue: false,
    first_session_back_at: null,
  };

  const registrations = (productId: string = EVENT) =>
    callTool(POST, "get_product_registrations", { productId });

  it("passes the groups snapshot on whole, with the photo consents on file for every seat-holder", async () => {
    groups.getProductGroups.mockResolvedValue(SNAPSHOT);
    productPhotoConsents.getForProduct.mockResolvedValue(["lynx_educate"]);
    const rows = [
      {
        gamer_id: GROUPED,
        consent_type: "lynx_educate",
        granted: true,
        updated_at: "2026-10-20T08:00:00+00:00",
      },
      {
        gamer_id: QUEUED,
        consent_type: "lynx_educate",
        granted: false,
        updated_at: "2026-10-22T08:00:00+00:00",
      },
    ];
    photoConsents.getForGamers.mockResolvedValue(rows);

    const result = await registrations();

    expect(groups.getProductGroups).toHaveBeenCalledWith(EVENT);
    expect(productPhotoConsents.getForProduct).toHaveBeenCalledWith(EVENT);
    // Grouped, unassigned and waitlisted alike, and nobody else.
    expect(photoConsents.getForGamers).toHaveBeenCalledTimes(1);
    const [ids] = photoConsents.getForGamers.mock.calls[0];
    expect([...ids].sort()).toEqual([GROUPED, UNPLACED, QUEUED, ADULT].sort());
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      ...SNAPSHOT,
      groups: [
        {
          ...SNAPSHOT.groups[0],
          members: [{ ...SNAPSHOT.groups[0].members[0], ...NOT_PAUSED }],
        },
      ],
      unassigned: SNAPSHOT.unassigned.map((seat) => ({ ...seat, ...NOT_PAUSED })),
      sessions: [],
      photoConsentTypesAsked: ["lynx_educate"],
      photoConsents: rows,
      // The group page's verdict: an answer on file names the gamer, and a
      // seat-holder with none (the unplaced child, the adult) is left out.
      photoAllowed: { [GROUPED]: true, [QUEUED]: false },
    });
    expect(JSON.parse(resultText(result))).toEqual(result.structuredContent);
  });

  it("leaves out a seat deleted between the snapshot and the pause read", async () => {
    groups.getProductGroups.mockResolvedValue(SNAPSHOT);
    productPhotoConsents.getForProduct.mockResolvedValue([]);
    // The unplaced child's seat is gone by the time its pause is asked for.
    const gone = seat(UNPLACED).seat_id;
    enrollments.getPauseStatesForSeats.mockImplementation(async (seatIds) => {
      const states = await pausesFor()(seatIds);
      states.delete(gone);
      return states;
    });

    const result = await registrations();

    expect(result.structuredContent).toMatchObject({
      groups: [{ members: [{ seat_id: seat(GROUPED).seat_id }] }],
      unassigned: [{ ...SNAPSHOT.unassigned[1], ...NOT_PAUSED }],
    });
  });

  it("says of every seat whether it is paused, when its pause starts, whether it is overdue and when the person is back, and nothing of a place in line", async () => {
    groups.getProductGroups.mockResolvedValue(SNAPSHOT);
    productPhotoConsents.getForProduct.mockResolvedValue([]);
    enrollments.getPauseStatesForSeats.mockImplementation(
      pausesFor({
        [seat(GROUPED).seat_id]: {
          paused: true,
          overdue: false,
          startsAt: "2026-10-16T14:00:00+00:00",
          firstSessionBackAt: "2026-11-16T14:00:00+00:00",
        },
        [seat(UNPLACED).seat_id]: {
          paused: true,
          overdue: true,
          startsAt: "2026-09-16T14:00:00+00:00",
          firstSessionBackAt: null,
        },
        // A pause only scheduled ahead: not paused now, its start and the
        // session back both named.
        [seat(ADULT).seat_id]: {
          paused: false,
          overdue: false,
          startsAt: "2026-12-01T14:00:00+00:00",
          firstSessionBackAt: "2027-01-05T14:00:00+00:00",
        },
      }),
    );

    const result = await registrations();

    // Asked once, for exactly the seats: grouped and unassigned, not the line.
    expect(enrollments.getPauseStatesForSeats).toHaveBeenCalledTimes(1);
    const [seatIds] = enrollments.getPauseStatesForSeats.mock.calls[0];
    expect([...seatIds].sort()).toEqual(
      [seat(GROUPED).seat_id, seat(UNPLACED).seat_id, seat(ADULT).seat_id].sort(),
    );
    // Paused with a date back, overdue with none to name, scheduled ahead; the
    // waiting-list entry, which holds no seat, carries none of the fields.
    expect(result.structuredContent).toEqual({
      ...SNAPSHOT,
      groups: [
        {
          ...SNAPSHOT.groups[0],
          members: [
            {
              ...SNAPSHOT.groups[0].members[0],
              paused: true,
              pause_starts_at: "2026-10-16T14:00:00+00:00",
              pause_overdue: false,
              first_session_back_at: "2026-11-16T14:00:00+00:00",
            },
          ],
        },
      ],
      unassigned: [
        {
          ...SNAPSHOT.unassigned[0],
          paused: true,
          pause_starts_at: "2026-09-16T14:00:00+00:00",
          pause_overdue: true,
          first_session_back_at: null,
        },
        {
          ...SNAPSHOT.unassigned[1],
          paused: false,
          pause_starts_at: "2026-12-01T14:00:00+00:00",
          pause_overdue: false,
          first_session_back_at: "2027-01-05T14:00:00+00:00",
        },
      ],
      waitlist: [entry(QUEUED)],
      sessions: [],
      photoConsentTypesAsked: [],
      photoConsents: [],
      photoAllowed: null,
    });
  });

  it("says which date each seat and place in line of a trial is for", async () => {
    groups.getProductGroups.mockResolvedValue(SNAPSHOT);
    productPhotoConsents.getForProduct.mockResolvedValue([]);
    groups.getProductSessionsBoard.mockResolvedValue({
      product_id: EVENT,
      sessions: [
        {
          session_date: "2026-11-02",
          starts_at: "2026-11-02T14:00:00+00:00",
          ends_at: "2026-11-02T15:30:00+00:00",
          seat_count: 6,
          cancelled: false,
          held_count: 1,
          waitlist_count: 1,
          live_offer_count: 0,
          register: [{ ...seat(UNPLACED), start_cause: "booked", group_id: null }],
          waitlist: [
            {
              ...entry(QUEUED),
              session_date: "2026-11-02",
              waitlist_position: 1,
            },
          ],
        },
      ],
    });

    const result = await registrations();

    expect(groups.getProductSessionsBoard).toHaveBeenCalledWith(EVENT);
    expect(result.structuredContent).toMatchObject({
      sessions: [
        {
          date: "2026-11-02",
          startsAt: "2026-11-02T14:00:00+00:00",
          endsAt: "2026-11-02T15:30:00+00:00",
          cancelled: false,
          seatIds: [seat(UNPLACED).seat_id],
          waitlistEntryIds: [entry(QUEUED).waitlist_entry_id],
        },
      ],
    });
  });

  it("reads no consents on a product that asks for none", async () => {
    groups.getProductGroups.mockResolvedValue(SNAPSHOT);
    productPhotoConsents.getForProduct.mockResolvedValue([]);

    const result = await registrations();

    expect(photoConsents.getForGamers).not.toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      photoConsentTypesAsked: [],
      photoConsents: [],
      photoAllowed: null,
    });
  });

  it("answers an id with no product by sending the app to list_products", async () => {
    groups.getProductGroups.mockRejectedValue({ code: "P0002", message: "Product not found" });
    productPhotoConsents.getForProduct.mockResolvedValue([]);

    const result = await registrations();

    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe(
      "No product has that id. Find the product with list_products and pass its productId.",
    );
  });

  it("answers any other failure with a generic line", async () => {
    groups.getProductGroups.mockRejectedValue({ code: "42501", message: "permission denied" });
    productPhotoConsents.getForProduct.mockResolvedValue([]);

    const result = await registrations();

    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe(
      "Sogverse could not read this product's registrations. Try again.",
    );
    expectLogged("error", "[mcp] product registrations tool failed: { code: '42501', message: 'permission denied' }");
  });
});
