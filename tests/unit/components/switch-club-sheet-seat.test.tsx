import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { GroupsPanel } from "@/components/admin/products/groups/groups-panel";
import type { GroupsPanelView } from "@/components/admin/products/groups/groups-panel-view";
import { NowProvider, TimezoneProvider } from "@/providers";
import type { ProductWithDetails } from "@/services/products/products.service";
import { switchClubCommitBody } from "@/services/enrollments/switch-club.contracts";
import type { ProductGroupsSnapshot } from "@/types";
import { groupSeat } from "../../mocks/groups-panel";

/**
 * The seat the switch sheet is about, from the panel's request to the sheet's
 * reads.
 *
 * The panel captures the seat when the admin asks for the sheet, and the sheet
 * goes on asking about that seat after the snapshot has stopped holding it —
 * which is exactly what a successful move does: it refetches the snapshot
 * without the seat while the sheet, closing, still has the target picked. So
 * the sheet here is the real one, with the real check hook behind a stubbed
 * `fetch`, and what is asserted is every URL the check asked: each one names
 * the captured seat, and none is a path with the seat left out.
 *
 * The same container decides the life of one open: a close is refused while a
 * commit is in flight, the seat is let go once the close has slid out, and
 * every open — even one landing while the last close is still sliding out —
 * presses with a request id of its own.
 *
 * The board itself is stubbed down to the two things this file needs from it:
 * the `actions` the panel hands it, so a case can ask for the sheet the way
 * the seat menu does, and the `overlays` slot the sheet is rendered through.
 */

const PRODUCT_ID = "c8212476-8437-44b2-81f7-7daf0b06bdb4";
const TARGET_ID = "27ed07cf-ffb6-4556-9024-d87337affe15";
const SEAT_ID = "ddc0695b-04fa-4b4a-965e-fffe135d1bae";
const GAMER_ID = "103970ad-72a0-4dd1-a472-71e72a725927";

// Keys echo, with the name a message is given, so the sheet's description can
// be read for whose seat it is about.
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string, values?: { name?: string }) =>
      `${namespace ? `${namespace}.${key}` : key}${
        values?.name === undefined ? "" : ` ${values.name}`
      }`;
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

type ViewProps = ComponentProps<typeof GroupsPanelView>;
const view = vi.hoisted(() => ({ props: null as ViewProps | null }));

vi.mock("@/components/admin/products/groups/groups-panel-view", () => ({
  GroupsPanelView: (props: ViewProps) => {
    view.props = props;
    return <>{props.overlays}</>;
  },
}));
vi.mock("@/components/admin/products/participant-picker-sheet", () => ({
  ParticipantPickerSheet: () => null,
}));
vi.mock("@/components/admin/products/gedu-picker-sheet", () => ({
  GeduPickerSheet: () => null,
}));

// The snapshot the panel's read answers with, swapped by a case to stand for
// the refetch after a move. Any other product's groups — the target's, which
// the sheet reads on stage two — are not here yet.
const groups = vi.hoisted(() => ({
  snapshot: null as ProductGroupsSnapshot | null,
}));

vi.mock("@/services/groups/groups.queries", () => {
  const mutation = () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  });
  return {
    groupsKeys: { all: ["groups"] },
    invalidateGroupChange: vi.fn(),
    useTrialSessionSeatCounts: () => ({ data: undefined }),
    useProductGroups: (productId: string) => ({
      data: productId === PRODUCT_ID ? groups.snapshot : undefined,
      isLoading: false,
    }),
    useGroupPending: () => ({
      moves: new Set<string>(),
      removes: new Set<string>(),
      renames: new Set<string>(),
      deletes: new Set<string>(),
      gedus: new Set<string>(),
      trainees: new Set<string>(),
      creating: false,
    }),
    useMoveSeat: mutation,
    usePromoteFromWaitlist: mutation,
    useDemoteToWaitlist: mutation,
    useSendSeatOffer: mutation,
    useAdminRemoveSeat: mutation,
    useAdminRemoveWaitlistEntry: mutation,
    useAdminAddParticipantToProduct: mutation,
    useRenameGroup: mutation,
    useCreateGroup: mutation,
    useAddGedu: mutation,
    useRemoveGedu: mutation,
    useAddTrainee: mutation,
    useRemoveTrainee: mutation,
    useDeleteGroup: mutation,
  };
});

vi.mock("@/services/enrollments/enrollments.queries", () => ({
  useSeatOfferSweepOnMount: () => {},
  usePlacesForGamers: () => ({ data: [], isLoading: false }),
}));

vi.mock("@/services/roblox/roblox.queries", () => ({
  useRobloxRenders: () => ({ data: undefined }),
}));

// One free club the move can land on; every other type lists nothing.
vi.mock("@/services/products/products.queries", () => ({
  useProductsByType: (type: string) => ({
    data: type === "consumer_club" ? [targetClub()] : [],
    isLoading: false,
  }),
}));

function targetClub(): ProductWithDetails {
  return {
    id: TARGET_ID,
    product_type: "consumer_club",
    billing_mode: "free",
    topic: "minecraft_java",
    for_gamers: true,
    for_parents: false,
    min_age: null,
    max_age: null,
    soft_min_age: null,
    soft_max_age: null,
    tag: null,
    region_lock_country: null,
    requires_gamer_creations: false,
    voice_room_mode: "sogverse",
    external_voice_url: null,
    spoken_language_code: "en",
    image_id: null,
    image_path: null,
    location_id: null,
    delivery_mode: "online",
    start_date: "2026-09-01",
    end_date: null,
    timezone: "Europe/Helsinki",
    seat_count: null,
    waitlist_enabled: false,
    registration_opens_at: "2026-08-01T00:00:00Z",
    primary_gedu_fee_cents: null,
    assistant_gedu_fee_cents: null,
    municipality_fee_cents: null,
    invoice_customer_id: null,
    is_visible: true,
    created_by: "admin-1",
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    product_translations: [
      { locale: "en", name: "Other Club", short_description: "" },
    ],
    schedule_slots: [
      { weekday: 1, start_time: "17:00:00", duration_minutes: 60 },
    ],
    locations: null,
  };
}

/** The product with the one seat every case is about, in its inbox. */
function snapshotWithSeat(): ProductGroupsSnapshot {
  return {
    product_id: PRODUCT_ID,
    groups: [],
    unassigned: [groupSeat(SEAT_ID, { participant_id: GAMER_ID })],
    waitlist: [],
  };
}

/** The same product once the seat has moved off it. */
function snapshotWithoutSeat(): ProductGroupsSnapshot {
  return { ...snapshotWithSeat(), unassigned: [] };
}

const fetchMock = vi.fn<typeof fetch>();

function panel(queryClient: QueryClient): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <NowProvider initialNow={new Date("2026-12-09T10:00:00Z")}>
          <GroupsPanel
            productId={PRODUCT_ID}
            productType="consumer_club"
            productTimeZone="Europe/Helsinki"
            requirements={{ qualifications: [], language: "fi", site: null }}
            billingMode="free"
            topic="minecraft_java"
            audience="gamers"
            seatCount={null}
            waitlistEnabled={false}
            voiceAvailable={false}
            voiceRoom={{ mode: "sogverse" }}
            voiceIsOpen={false}
            opensDate=""
            opensTime=""
          />
        </NowProvider>
      </TimezoneProvider>
    </QueryClientProvider>
  );
}

/** Ask for the sheet the way the seat menu does: with the seat's snapshot row. */
function requestSwitch(seatId: string) {
  const row = view.props?.snapshot?.unassigned.find(
    (seat) => seat.seat_id === seatId,
  );
  if (!row) throw new Error(`seat ${seatId} is not on the board`);
  act(() => view.props?.actions.onRequestSwitchClub?.(row));
}

const DESCRIPTION =
  "admin.products.groupsPanel.switchClub.noSubscription.description";
const CONFIRM = "admin.products.groupsPanel.switchClub.noSubscription.confirm";

/**
 * Whether the sheet is open. The shell stays mounted whether or not it holds
 * a seat, and is made inert while closed, so the scrim answers either way —
 * while the body is still sliding out, and once it has been let go.
 */
function sheetIsOpen(): boolean {
  const scrim = document.querySelector(".bg-scrim");
  if (scrim === null) throw new Error("the sheet's shell is not mounted");
  return scrim.closest("[inert]") === null;
}

/** Every check the sheet asked the route, as the paths it asked them on. */
function checkUrls(): string[] {
  return fetchMock.mock.calls
    .map(([input]) => String(input))
    .filter((url) => url.includes("/switch"));
}

/** The request id every commit press carried, in the order they were pressed. */
function commitRequestIds(): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(
      ([, init]) =>
        switchClubCommitBody.parse(JSON.parse(String(init?.body))).requestId,
    );
}

/** Pick the one target and press the confirm once the check allows it. */
async function pickAndConfirm() {
  fireEvent.click(screen.getByText("Other Club").closest("button")!);
  const confirm = screen.getByRole("button", { name: CONFIRM });
  await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
  const presses = commitRequestIds().length;
  fireEvent.click(confirm);
  await waitFor(() => expect(commitRequestIds()).toHaveLength(presses + 1));
}

/**
 * Every commit fails with the route's outage: nothing moved and nothing
 * refuses it, so the confirm stays live for another press.
 */
function commitFailsWithOutage() {
  const checkAnswer = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) =>
    init?.method === "POST"
      ? new Response(JSON.stringify({ error: "outage" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        })
      : checkAnswer(input, init),
  );
}

/**
 * How long the sheet waits for a slide that never reports its end, as none
 * does in jsdom — so on a held clock, the instant the close has finished.
 */
const EXIT_FALLBACK_MS = 500;

const COMMIT_FAILED =
  "admin.products.groupsPanel.switchClub.noSubscription.commitFailed";

beforeEach(() => {
  view.props = null;
  groups.snapshot = snapshotWithSeat();
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ kind: "no_subscription", refusals: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GroupsPanel — the switch sheet keeps the seat it was opened for", () => {
  it("still names the gamer and asks only about that seat once the snapshot has let it go", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { rerender } = render(panel(queryClient));

    requestSwitch(SEAT_ID);
    expect(screen.getByText(`${DESCRIPTION} Aino`)).toBeTruthy();

    // Stage two, with the target picked: the check asks about the seat.
    fireEvent.click(screen.getByText("Other Club").closest("button")!);
    await waitFor(() => expect(checkUrls()).toHaveLength(1));

    // The move went through: the snapshot is refetched without the seat, and
    // the sheet closes, animating out with the target still picked. The clock
    // is held from here, so the slide cannot finish under the assertions.
    groups.snapshot = snapshotWithoutSeat();
    rerender(panel(queryClient));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    rerender(panel(queryClient));
    await act(async () => {});

    const urls = checkUrls();
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).toContain(
        `/api/admin/products/${PRODUCT_ID}/seats/${SEAT_ID}/switch?target=${TARGET_ID}`,
      );
    }
    expect(sheetIsOpen()).toBe(false);
    expect(screen.getByText(`${DESCRIPTION} Aino`)).toBeTruthy();

    // Once the slide is over the panel lets go of the seat, and the body that
    // asked about it goes with it.
    act(() => vi.advanceTimersByTime(EXIT_FALLBACK_MS));
    expect(screen.queryByText(`${DESCRIPTION} Aino`)).toBeNull();
  });

  it("refuses to close while the move is in flight, and closes once it lands", async () => {
    // The commit's POST is held open, so the money is still moving when the
    // admin tries to dismiss the sheet.
    let land: (response: Response) => void = () => {};
    const checkAnswer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      init?.method === "POST"
        ? new Promise<Response>((resolve) => {
            land = resolve;
          })
        : checkAnswer(input, init),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(panel(queryClient));

    requestSwitch(SEAT_ID);
    fireEvent.click(screen.getByText("Other Club").closest("button")!);
    const confirm = screen.getByRole("button", { name: CONFIRM });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));

    fireEvent.click(confirm);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(true),
    );

    // Escape, the scrim and the header's X all ask the sheet to close; none
    // may, and Cancel cannot be pressed at all.
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(document.querySelector(".bg-scrim")!);
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    expect(
      screen
        .getByRole("button", { name: "common.cancel" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(sheetIsOpen()).toBe(true);
    expect(screen.getByText(`${DESCRIPTION} Aino`)).toBeTruthy();
    expect(view.props?.switchingSeatId).toBe(SEAT_ID);

    // The move lands: the chip's latch clears and the sheet closes.
    await act(async () => {
      land(
        new Response(
          JSON.stringify({
            kind: "no_subscription",
            sourceSeatId: SEAT_ID,
            targetSeatId: "1d0c3a59-3f8e-4f43-9d0e-6f1e4bb1d7a2",
            targetEnrollmentId: "5b7f8d3e-2a51-4a9c-8f63-0f5e9f4c2b17",
            sourceProductId: PRODUCT_ID,
            targetProductId: TARGET_ID,
            groupId: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    });
    await waitFor(() => expect(view.props?.switchingSeatId).toBeNull());
    expect(sheetIsOpen()).toBe(false);
  });
});

describe("GroupsPanel — the switch sheet's request id is one per open", () => {
  it("reuses the id for every press in one open, and mints a new one for the next", async () => {
    commitFailsWithOutage();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(panel(queryClient));

    requestSwitch(SEAT_ID);
    await pickAndConfirm();
    // The outage leaves the confirm live; the second press is the same request.
    const confirm = screen.getByRole("button", { name: CONFIRM });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() => expect(commitRequestIds()).toHaveLength(2));
    const [first, second] = commitRequestIds();
    expect(second).toBe(first);

    // Closed, and let go once the slide is over.
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    act(() => vi.advanceTimersByTime(EXIT_FALLBACK_MS));
    expect(screen.queryByText(`${DESCRIPTION} Aino`)).toBeNull();
    vi.useRealTimers();

    // Reopened: a fresh body, back on the list, pressing with a new id.
    requestSwitch(SEAT_ID);
    expect(sheetIsOpen()).toBe(true);
    expect(screen.getByRole("searchbox")).toBeTruthy();
    await pickAndConfirm();
    expect(commitRequestIds()[2]).not.toBe(first);
  });

  it("starts fresh when reopened before the last close has slid out", async () => {
    commitFailsWithOutage();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(panel(queryClient));

    requestSwitch(SEAT_ID);
    await pickAndConfirm();
    await waitFor(() => expect(screen.getByText(COMMIT_FAILED)).toBeTruthy());

    // The clock is held, so the slide out is still running when the admin
    // asks again — the one reopen that finds the seat still held.
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(sheetIsOpen()).toBe(false);
    requestSwitch(SEAT_ID);
    // The reopen tore down the wait for the slide; whatever else the held
    // clock queued runs before it is handed back.
    act(() => vi.runOnlyPendingTimers());
    vi.useRealTimers();

    // Open again, back on the list, with no failure, and pressing a new id.
    expect(sheetIsOpen()).toBe(true);
    expect(screen.getByRole("searchbox")).toBeTruthy();
    expect(screen.queryByText(COMMIT_FAILED)).toBeNull();
    await pickAndConfirm();
    const [first, second] = commitRequestIds();
    expect(second).not.toBe(first);
  });
});
