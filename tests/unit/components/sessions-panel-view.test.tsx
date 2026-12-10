import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  SessionsPanelView,
  type SessionsPanelActions,
} from "@/components/admin/products/sessions/sessions-panel-view";
import { bookedDrop, waitlistDrop } from "@/components/admin/products/sessions/sessions-rules";
import { NowProvider, TimezoneProvider } from "@/providers";
import type { GroupPending } from "@/services/groups/groups.queries";
import type {
  ProductSessionsBoard,
  SessionBoardSession,
} from "@/services/groups/groups.contracts";

/**
 * The sessions board as an admin meets it: a lane per upcoming date in date
 * order, a cancelled date named, a date's waitlist drawn inside its lane only
 * while somebody waits, and each drag turned into its intent — or, refused by
 * a date's gate, into a dialog that says why.
 *
 * The drag is delivered by calling the handler dnd-kit would call; the board's
 * own suite covers how a nested zone that refuses swallows a drop.
 */

type DragEnd = (event: unknown) => void;
const dnd: { onDragEnd: DragEnd | null } = { onDragEnd: null };

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children, onDragEnd }: { children: ReactNode; onDragEnd: DragEnd }) => {
    dnd.onDragEnd = onDragEnd;
    return <div>{children}</div>;
  },
  DragOverlay: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PointerSensor: function PointerSensor() {},
  useSensor: () => ({}),
  useSensors: () => [],
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  useDraggable: () => ({
    setNodeRef: () => {},
    attributes: {},
    listeners: {},
    isDragging: false,
  }),
  useDndContext: () => ({ active: null }),
  useDndMonitor: () => {},
}));

// Keys echo, with their values, so assertions name the copy the board reached
// for and what it put in it.
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      `${namespace ? `${namespace}.${key}` : key}${values ? ` ${JSON.stringify(values)}` : ""}`;
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

// Real generated UUIDs: the cards draw identicons out of their hex bytes.
const AINO = "3f6b2c1e-8d4a-4b7e-9c2f-1a5d7e9b3c40";
const VEIKKO = "9a2e4d6c-1b3f-4c5a-8e7d-2f4b6a8c0e12";

function person(participantId: string, firstName: string) {
  return {
    participant_id: participantId,
    participant_first_name: firstName,
    participant_birth_year: 2016,
    participant_birth_month: 4,
    participant_gender: null,
    participant_minecraft_username: null,
    participant_minecraft_uuid: null,
    participant_roblox_username: null,
    participant_roblox_user_id: null,
    parent_first_name: "Maija",
    parent_last_name: "Virtanen",
    parent_email: "maija@example.com",
    participant_email: null,
  };
}

function session(
  date: string,
  overrides: Partial<SessionBoardSession> = {},
): SessionBoardSession {
  return {
    session_date: date,
    starts_at: `${date}T14:00:00+00:00`,
    ends_at: `${date}T15:30:00+00:00`,
    seat_count: 6,
    cancelled: false,
    held_count: 0,
    waitlist_count: 0,
    live_offer_count: 0,
    register: [],
    waitlist: [],
    ...overrides,
  };
}

const BOARD: ProductSessionsBoard = {
  product_id: "p",
  sessions: [
    session("2027-01-11", {
      held_count: 1,
      waitlist_count: 1,
      register: [
        {
          ...person(AINO, "Aino"),
          seat_id: "seat-aino",
          enrollment_id: "enr-aino",
          seat_started_at: "2027-01-11T00:00:00+00:00",
          start_cause: "booked",
          group_id: null,
        },
      ],
      waitlist: [
        {
          ...person(VEIKKO, "Veikko"),
          waitlist_entry_id: "entry-veikko",
          session_date: "2027-01-11",
          waitlisted_at: "2027-01-01T10:00:00+00:00",
          waitlist_position: 1,
          seat_offer_sent_at: null,
          seat_offer_expiry_notified_at: null,
          seat_offer_deadline: null,
        },
      ],
    }),
    session("2027-01-18"),
    session("2027-01-25", { cancelled: true }),
  ],
};

const NO_PENDING: GroupPending = {
  moves: new Set(),
  removes: new Set(),
  renames: new Set(),
  deletes: new Set(),
  gedus: new Set(),
  trainees: new Set(),
  creating: false,
};

const actions = {
  onMoveSeat: vi.fn<SessionsPanelActions["onMoveSeat"]>(),
  onPromote: vi.fn<SessionsPanelActions["onPromote"]>(),
  onRemoveSeat: vi.fn<SessionsPanelActions["onRemoveSeat"]>(),
  onRemoveWaitlistEntry: vi.fn<SessionsPanelActions["onRemoveWaitlistEntry"]>(),
  onRequestAddParticipant: vi.fn<SessionsPanelActions["onRequestAddParticipant"]>(),
  onSendSeatOffer: vi.fn<NonNullable<SessionsPanelActions["onSendSeatOffer"]>>(),
  onShowLaterDates: vi.fn<SessionsPanelActions["onShowLaterDates"]>(),
};

function renderView() {
  render(
    <TimezoneProvider initialTimezone="Europe/Helsinki">
      <NowProvider initialNow={new Date("2027-01-05T10:00:00Z")}>
        <SessionsPanelView
          board={BOARD}
          isLoading={false}
          pending={NO_PENDING}
          canAddParticipant
          waitlistEnabled
          productTimeZone="Europe/Helsinki"
          seatOffers={{ kind: "available" }}
          gamePlatform={null}
          robloxRenders={undefined}
          actions={actions}
        />
      </NowProvider>
    </TimezoneProvider>,
  );
}

function drop(cardId: string, firstName: string, over: Record<string, unknown>) {
  act(() => {
    dnd.onDragEnd?.({
      active: { data: { current: { cardId, firstName } } },
      over: { data: { current: over } },
    });
  });
}

beforeEach(() => {
  vi.stubEnv("TZ", "Europe/Helsinki");
  dnd.onDragEnd = null;
  for (const action of Object.values(actions)) action.mockReset();
  actions.onMoveSeat.mockResolvedValue(undefined);
  actions.onPromote.mockResolvedValue(undefined);
  actions.onSendSeatOffer.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("the sessions board", () => {
  it("draws a lane per date in date order, naming a cancelled one", () => {
    renderView();
    const headings = screen
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(headings).toHaveLength(3);
    expect(headings[0]).toContain("11 Jan");
    expect(headings[1]).toContain("18 Jan");
    expect(headings[2]).toContain("25 Jan");
    expect(screen.getAllByText("admin.products.trialSessions.cancelled")).toHaveLength(1);
  });

  it("draws a date's waitlist only while somebody waits, with Invite on each row", () => {
    renderView();
    expect(screen.getAllByRole("heading", { level: 4 })).toHaveLength(1);
    const line = screen.getByRole("list");
    expect(within(line).getByText("Veikko")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /seatOffer\.invite/ })).toHaveLength(1);
  });

  it("moves a booking dropped on another date", () => {
    renderView();
    drop("seat-aino", "Aino", bookedDrop("2027-01-18"));
    expect(actions.onMoveSeat).toHaveBeenCalledWith("seat-aino", "2027-01-18");
  });

  it("books a place in line dropped on its own date", () => {
    renderView();
    drop("entry-veikko", "Veikko", bookedDrop("2027-01-11"));
    expect(actions.onPromote).toHaveBeenCalledWith("entry-veikko");
    expect(actions.onMoveSeat).not.toHaveBeenCalled();
  });

  it("writes nothing for a booking dropped on a waitlist", () => {
    renderView();
    drop("seat-aino", "Aino", waitlistDrop("2027-01-11"));
    expect(actions.onMoveSeat).not.toHaveBeenCalled();
    expect(actions.onPromote).not.toHaveBeenCalled();
  });

  it("says why a date's gate refused a move", async () => {
    actions.onMoveSeat.mockRejectedValue(
      new Error("This gamer has already been to a session of this trial."),
    );
    renderView();
    drop("seat-aino", "Aino", bookedDrop("2027-01-18"));
    await act(async () => {});
    expect(
      screen.getByText("This gamer has already been to a session of this trial."),
    ).toBeTruthy();
    expect(screen.getByText(/refused\.moveTitle.*Aino/)).toBeTruthy();
  });

  it("cancels a booking from its card's menu, over a confirm naming the date", () => {
    renderView();
    fireEvent.click(screen.getByText("Aino"));
    fireEvent.click(screen.getByRole("menuitem", { name: /menu\.cancelBooking/ }));
    expect(screen.getByText(/cancelBooking\.description.*11 Jan/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /cancelBooking\.confirm/ }));
    expect(actions.onRemoveSeat).toHaveBeenCalledWith("seat-aino");
  });
});
