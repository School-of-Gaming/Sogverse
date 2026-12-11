import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  SessionsPanelView,
  type SessionsPanelActions,
} from "@/components/admin/products/sessions/sessions-panel-view";
import {
  bookedDrop,
  REMOVE_DROP,
  waitlistDrop,
} from "@/components/admin/products/sessions/sessions-rules";
import { NowProvider, TimezoneProvider } from "@/providers";
import type { GroupVoice } from "@/components/admin/products/groups/group-staffing";
import type { GroupPending } from "@/services/groups/groups.queries";
import type {
  ProductSessionsBoard,
  SessionBoardSession,
} from "@/services/groups/groups.contracts";
import type { ProductGroupWithDetails } from "@/types";

/**
 * The sessions board as an admin meets it: the trial's one group staffed in a
 * card above the dates, with the group's page and voice room and no group
 * management; a lane per upcoming date in date order, a cancelled date named,
 * a date's waitlist drawn inside its lane while somebody waits, and each drag
 * turned into its intent — or, refused by a date's gate, into a dialog that
 * says why. While a card is dragged, the header's Add gives way to a remove
 * zone and every open date of a product with a waitlist shows a line to drop
 * on.
 *
 * The drag is delivered by calling the handler dnd-kit would call; the board's
 * own suite covers how a nested zone that refuses swallows a drop.
 */

type DragEnd = (event: unknown) => void;
/** `active` is the card a drag lifted, or null while nothing is dragged. */
const dnd: { onDragEnd: DragEnd | null; active: unknown } = {
  onDragEnd: null,
  active: null,
};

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
  useDndContext: () => ({ active: dnd.active }),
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
const GROUP = "c2d7a9e4-5b1f-4e3a-9d86-7f0b2c4e6a18";
const EELI = "61b8e3f2-0a4d-4c9e-b7f5-2d8a6c1e3b90";
const ONNI = "d5a1c7e3-9f2b-4a6d-8e4c-0b7f3a5d9c21";

/** The trial's one group: one Gedu, one trainee. */
const TRIAL_GROUP: ProductGroupWithDetails = {
  id: GROUP,
  name: "Group A",
  created_at: "2026-12-01T00:00:00Z",
  gedus: [{ id: EELI, first_name: "Eeli", email: "eeli@example.test", role: "primary" }],
  trainees: [{ id: ONNI, first_name: "Onni", email: "onni@example.test" }],
  members: [],
};

const NO_VOICE: GroupVoice = {
  voiceAvailable: false,
  voiceRoom: { mode: "sogverse" },
  voiceIsOpen: false,
  opensDate: "",
  opensTime: "",
};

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

/** dnd-kit's `active` while Aino's card is lifted. */
const DRAGGING_AINO = {
  id: "seat-aino",
  data: { current: { cardId: "seat-aino", firstName: "Aino" } },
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
  onDemoteSeat: vi.fn<SessionsPanelActions["onDemoteSeat"]>(),
  onMoveWaitlistEntry: vi.fn<SessionsPanelActions["onMoveWaitlistEntry"]>(),
  onRemoveSeat: vi.fn<SessionsPanelActions["onRemoveSeat"]>(),
  onRemoveWaitlistEntry: vi.fn<SessionsPanelActions["onRemoveWaitlistEntry"]>(),
  onRequestAddParticipant: vi.fn<SessionsPanelActions["onRequestAddParticipant"]>(),
  onSendSeatOffer: vi.fn<NonNullable<SessionsPanelActions["onSendSeatOffer"]>>(),
  onShowLaterDates: vi.fn<SessionsPanelActions["onShowLaterDates"]>(),
  onRequestAddGedu: vi.fn<SessionsPanelActions["onRequestAddGedu"]>(),
  onRequestAddTrainee: vi.fn<SessionsPanelActions["onRequestAddTrainee"]>(),
  onRemoveGedu: vi.fn<SessionsPanelActions["onRemoveGedu"]>(),
  onRemoveTrainee: vi.fn<SessionsPanelActions["onRemoveTrainee"]>(),
  onSetGeduRole: vi.fn<NonNullable<SessionsPanelActions["onSetGeduRole"]>>(),
};

function renderView({
  voice = NO_VOICE,
  offersSeats = true,
  waitlistEnabled = true,
}: { voice?: GroupVoice; offersSeats?: boolean; waitlistEnabled?: boolean } = {}) {
  render(
    <TimezoneProvider initialTimezone="Europe/Helsinki">
      <NowProvider initialNow={new Date("2027-01-05T10:00:00Z")}>
        <SessionsPanelView
          board={BOARD}
          group={TRIAL_GROUP}
          isLoading={false}
          pending={NO_PENDING}
          canAddParticipant
          waitlistEnabled={waitlistEnabled}
          productTimeZone="Europe/Helsinki"
          offersSeats={offersSeats}
          voice={voice}
          groupHref={(id) => ({
            pathname: "/admin/trials/[id]/groups/[groupId]",
            params: { id: "p", groupId: id },
          })}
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
  dnd.active = null;
  for (const action of Object.values(actions)) action.mockReset();
  actions.onMoveSeat.mockResolvedValue(undefined);
  actions.onPromote.mockResolvedValue(undefined);
  actions.onDemoteSeat.mockResolvedValue(undefined);
  actions.onMoveWaitlistEntry.mockResolvedValue(undefined);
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

  it("draws a date's waitlist while somebody waits, with Invite on each row, and nothing for an empty one", () => {
    renderView();
    expect(screen.getAllByRole("heading", { level: 4 })).toHaveLength(1);
    expect(screen.getAllByText("admin.products.groupsPanel.waitlist.title")).toHaveLength(1);
    const line = screen.getByRole("list");
    expect(within(line).getByText("Veikko")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /seatOffer\.invite/ })).toHaveLength(1);
    // The one group is always there to place a yes in: no group count is said.
    expect(screen.queryByText(/needsOneGroup/)).toBeNull();
  });

  it("shows, while a card is dragged, a remove zone in place of Add and a line on every open date", () => {
    renderView();
    expect(screen.getByRole("button", { name: /addParticipant/ })).toBeTruthy();
    expect(screen.queryByText("admin.products.sessionsPanel.removeZone")).toBeNull();

    cleanup();
    dnd.active = DRAGGING_AINO;
    renderView();
    expect(screen.queryByRole("button", { name: /addParticipant/ })).toBeNull();
    expect(screen.getByText("admin.products.sessionsPanel.removeZone")).toBeTruthy();
    // 11 Jan's line holds Veikko; 18 Jan's empty one appears to be dropped
    // on; 25 Jan is cancelled and takes nothing, so it draws none.
    expect(screen.getAllByText("admin.products.groupsPanel.waitlist.title")).toHaveLength(2);
  });

  it("draws no empty line on a product without a waitlist, even mid-drag", () => {
    dnd.active = DRAGGING_AINO;
    renderView({ waitlistEnabled: false });
    expect(screen.getByText("admin.products.sessionsPanel.removeZone")).toBeTruthy();
    // Only 11 Jan's, where somebody already waits.
    expect(screen.getAllByText("admin.products.groupsPanel.waitlist.title")).toHaveLength(1);
  });

  it("offers no Invite on a product whose seat costs money", () => {
    renderView({ offersSeats: false });
    expect(screen.queryByRole("button", { name: /seatOffer\.invite/ })).toBeNull();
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

  it("sends a booking dropped on a waitlist to that date's line, its own or another", () => {
    renderView();
    drop("seat-aino", "Aino", waitlistDrop("2027-01-18"));
    expect(actions.onDemoteSeat).toHaveBeenCalledWith("seat-aino", "2027-01-18");
    drop("seat-aino", "Aino", waitlistDrop("2027-01-11"));
    expect(actions.onDemoteSeat).toHaveBeenLastCalledWith("seat-aino", "2027-01-11");
    expect(actions.onMoveSeat).not.toHaveBeenCalled();
  });

  it("moves a place in line dropped on another date's waitlist, and leaves it on its own", () => {
    renderView();
    drop("entry-veikko", "Veikko", waitlistDrop("2027-01-11"));
    expect(actions.onMoveWaitlistEntry).not.toHaveBeenCalled();
    drop("entry-veikko", "Veikko", waitlistDrop("2027-01-18"));
    expect(actions.onMoveWaitlistEntry).toHaveBeenCalledWith("entry-veikko", "2027-01-18");
    expect(actions.onPromote).not.toHaveBeenCalled();
  });

  it("cancels a booking dropped on the remove zone, over its menu's confirm", () => {
    renderView();
    drop("seat-aino", "Aino", REMOVE_DROP);
    expect(actions.onRemoveSeat).not.toHaveBeenCalled();
    expect(screen.getByText(/cancelBooking\.description.*11 Jan/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /cancelBooking\.confirm/ }));
    expect(actions.onRemoveSeat).toHaveBeenCalledWith("seat-aino");
  });

  it("takes a place out of line dropped on the remove zone, over its menu's confirm", () => {
    renderView();
    drop("entry-veikko", "Veikko", REMOVE_DROP);
    expect(actions.onRemoveWaitlistEntry).not.toHaveBeenCalled();
    expect(screen.getByText(/removeEntry\.description.*11 Jan/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /removeEntry\.confirm/ }));
    expect(actions.onRemoveWaitlistEntry).toHaveBeenCalledWith("entry-veikko");
  });

  it("says why a date's line refused a booking sent to it", async () => {
    actions.onDemoteSeat.mockRejectedValue(
      new Error("That session is cancelled — choose another."),
    );
    renderView();
    drop("seat-aino", "Aino", waitlistDrop("2027-01-18"));
    await act(async () => {});
    expect(screen.getByText("That session is cancelled — choose another.")).toBeTruthy();
    expect(screen.getByText(/refused\.demoteTitle.*Aino/)).toBeTruthy();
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

  it("staffs the one group in a card above the dates, with its page and no group management", () => {
    renderView();
    expect(screen.getByText("Eeli")).toBeTruthy();
    expect(screen.getByText("Onni")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /group\.addGedu/ }));
    expect(actions.onRequestAddGedu).toHaveBeenCalledWith(GROUP);
    fireEvent.click(screen.getByRole("button", { name: /trainee\.add/ }));
    expect(actions.onRequestAddTrainee).toHaveBeenCalledWith(GROUP);

    expect(
      screen.getByRole("link", { name: /attendanceAndReports/ }).getAttribute("href"),
    ).toBe(`/admin/trials/p/groups/${GROUP}`);
    expect(screen.queryByText("Group A")).toBeNull();
    expect(screen.queryByRole("button", { name: /addGroup|deleteAria|editAria/ })).toBeNull();
  });

  it("removes a Gedu and a trainee from the group through their pills", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: /removeAria.*Eeli|Eeli.*remove/i }));
    expect(actions.onRemoveGedu).toHaveBeenCalledWith(GROUP, EELI);
    fireEvent.click(screen.getByRole("button", { name: /removeAria.*Onni|Onni.*remove/i }));
    expect(actions.onRemoveTrainee).toHaveBeenCalledWith(GROUP, ONNI);
  });

  it("draws the group's Join only on a product with a room to join", () => {
    renderView();
    expect(screen.queryByText(/voiceButton\./)).toBeNull();

    cleanup();
    renderView({
      voice: { ...NO_VOICE, voiceAvailable: true, opensDate: "Mon 11 Jan", opensTime: "16:00" },
    });
    expect(screen.getByRole("button", { name: /voiceButton\.locked/ })).toBeTruthy();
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
