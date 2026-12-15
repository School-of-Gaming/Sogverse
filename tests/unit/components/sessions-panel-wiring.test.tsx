import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { SessionsPanel } from "@/components/admin/products/sessions/sessions-panel";
import type { SessionsPanelView } from "@/components/admin/products/sessions/sessions-panel-view";
import type { GeduPickerSheet } from "@/components/admin/products/gedu-picker-sheet";
import type { ParticipantPickerSheet } from "@/components/admin/products/participant-picker-sheet";
import type { ProductSessionsBoard } from "@/services/groups/groups.contracts";
import type { ProductGroupsSnapshot } from "@/types";

/**
 * The live sessions board's wiring: a trial has exactly one group, which the
 * database places every booking in, so a booked waiting gamer names no group;
 * the staffing card staffs it through the shared gedu picker (titled without a group
 * name, which the admin never sees here), and Invite is decided by the billing
 * alone. The picker is told who waits, and for which date, and the header's
 * two buttons open it to book a gamer or to put them in a date's line.
 */

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string) => (namespace ? `${namespace}.${key}` : key);
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

type ViewProps = ComponentProps<typeof SessionsPanelView>;
type GeduPickerProps = ComponentProps<typeof GeduPickerSheet>;
type ParticipantPickerProps = ComponentProps<typeof ParticipantPickerSheet>;

const seen = vi.hoisted(() => ({
  view: null as ViewProps | null,
  geduPicker: null as GeduPickerProps | null,
  participantPicker: null as ParticipantPickerProps | null,
}));

vi.mock("@/components/admin/products/sessions/sessions-panel-view", () => ({
  SessionsPanelView: (props: ViewProps) => {
    seen.view = props;
    return <div>{props.overlays}</div>;
  },
}));
vi.mock("@/components/admin/products/gedu-picker-sheet", () => ({
  GeduPickerSheet: (props: GeduPickerProps) => {
    seen.geduPicker = props;
    return null;
  },
}));
vi.mock("@/components/admin/products/participant-picker-sheet", () => ({
  ParticipantPickerSheet: (props: ParticipantPickerProps) => {
    seen.participantPicker = props;
    return null;
  },
}));

vi.mock("@/services/enrollments/enrollments.queries", () => ({
  useSeatOfferSweepOnMount: () => {},
}));
vi.mock("@/services/roblox/roblox.queries", () => ({
  useRobloxRenders: () => ({ data: undefined }),
}));

const promote = vi.hoisted(() => vi.fn());
const demote = vi.hoisted(() => vi.fn());
const moveEntry = vi.hoisted(() => vi.fn());
const removeSeat = vi.hoisted(() => vi.fn());
const removeEntry = vi.hoisted(() => vi.fn());
const addParticipant = vi.hoisted(() => vi.fn());
const addToWaitlist = vi.hoisted(() => vi.fn());
const data = vi.hoisted(() => ({
  groups: undefined as ProductGroupsSnapshot | undefined,
  board: undefined as ProductSessionsBoard | undefined,
}));

vi.mock("@/services/groups/groups.queries", () => {
  const stub = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  return {
    useProductSessionsBoard: () => ({ data: data.board, isLoading: false }),
    useProductGroups: () => ({ data: data.groups, isLoading: false }),
    useGroupPending: () => ({
      moves: new Set<string>(),
      removes: new Set<string>(),
      renames: new Set<string>(),
      deletes: new Set<string>(),
      gedus: new Set<string>(),
      trainees: new Set<string>(),
      creating: false,
    }),
    useMoveDatedSeat: stub,
    usePromoteFromWaitlist: () => ({ mutate: vi.fn(), mutateAsync: promote, isPending: false }),
    useDemoteDatedSeat: () => ({ mutate: vi.fn(), mutateAsync: demote, isPending: false }),
    useMoveWaitlistEntry: () => ({ mutate: vi.fn(), mutateAsync: moveEntry, isPending: false }),
    useAdminRemoveSeat: () => ({ mutate: removeSeat, mutateAsync: vi.fn(), isPending: false }),
    useAdminRemoveWaitlistEntry: () => ({
      mutate: removeEntry,
      mutateAsync: vi.fn(),
      isPending: false,
    }),
    useSendSeatOffer: stub,
    useAdminAddParticipantToProduct: () => ({
      mutate: vi.fn(),
      mutateAsync: addParticipant,
      isPending: false,
    }),
    useAdminAddToWaitlist: () => ({
      mutate: vi.fn(),
      mutateAsync: addToWaitlist,
      isPending: false,
    }),
    useAddGedu: stub,
    useRemoveGedu: stub,
    useAddTrainee: stub,
    useRemoveTrainee: stub,
  };
});

// Real UUIDs, hardcoded, per the fixture rule.
const GROUP = "7e2c4a91-3b5d-4f8e-a6c1-9d0b2e4f6a83";
const WAITING = "b4d8f2a6-1c3e-4a5b-9e7d-6f0a2c4e8b15";

const GROUPS: ProductGroupsSnapshot = {
  product_id: "trial-1",
  groups: [
    {
      id: GROUP,
      name: null,
      fallback_ordinal: null,
      created_at: "2026-12-01T00:00:00Z",
      gedus: [],
      trainees: [],
      members: [],
    },
  ],
  unassigned: [],
  waitlist: [],
};

const BOARD: ProductSessionsBoard = {
  product_id: "trial-1",
  sessions: [
    {
      session_date: "2026-12-17",
      starts_at: "2026-12-17T14:00:00+00:00",
      ends_at: "2026-12-17T15:30:00+00:00",
      seat_count: 1,
      cancelled: false,
      held_count: 1,
      waitlist_count: 1,
      live_offer_count: 0,
      register: [],
      waitlist: [
        {
          participant_id: WAITING,
          participant_first_name: "Veikko",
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
          waitlist_entry_id: "entry-1",
          session_date: "2026-12-17",
          waitlisted_at: "2026-12-10T10:00:00+00:00",
          waitlist_position: 1,
          seat_offer_sent_at: null,
          seat_offer_expiry_notified_at: null,
          seat_offer_deadline: null,
        },
      ],
    },
  ],
};

function renderPanel() {
  render(
    <SessionsPanel
      productId="trial-1"
      productType="trial"
      billingMode="free"
      topic="minecraft_java"
      audience="gamers"
      seatCount={1}
      productTimeZone="Europe/Helsinki"
      waitlistEnabled
      requirements={{ qualifications: [], language: "fi", site: null }}
      voice={{
        voiceAvailable: false,
        voiceRoom: { mode: "sogverse" },
        voiceIsOpen: false,
        opensDate: "",
        opensTime: "",
      }}
    />,
  );
}

beforeEach(() => {
  data.groups = GROUPS;
  data.board = BOARD;
  for (const mutation of [
    promote,
    demote,
    moveEntry,
    removeSeat,
    removeEntry,
    addParticipant,
    addToWaitlist,
  ]) {
    mutation.mockReset();
  }
  promote.mockResolvedValue(undefined);
  addParticipant.mockResolvedValue(undefined);
  addToWaitlist.mockResolvedValue(undefined);
  demote.mockResolvedValue(undefined);
  moveEntry.mockResolvedValue(undefined);
  seen.view = null;
  seen.geduPicker = null;
  seen.participantPicker = null;
});

afterEach(cleanup);

describe("the live sessions board", () => {
  it("hands the view the one group, and offers seats on a free trial", () => {
    renderPanel();
    expect(seen.view?.group?.id).toBe(GROUP);
    expect(seen.view?.isLoading).toBe(false);
    expect(seen.view?.offersSeats).toBe(true);
  });

  it("reports loading until the group is read", () => {
    data.groups = undefined;
    renderPanel();
    expect(seen.view?.isLoading).toBe(true);
    expect(seen.view?.group).toBeUndefined();
  });

  it("books a waiting gamer onto the date the drop names, without placing them: the database does", async () => {
    renderPanel();
    await act(
      () => seen.view?.actions.onPromote("entry-1", "2026-12-24") ?? Promise.resolve(),
    );
    expect(promote).toHaveBeenCalledWith({
      waitlistEntryId: "entry-1",
      toGroupId: null,
      sessionDate: "2026-12-24",
    });
  });

  it("sends a booking to the date's line the drop names", async () => {
    renderPanel();
    await act(
      () => seen.view?.actions.onDemoteSeat("seat-1", "2026-12-17") ?? Promise.resolve(),
    );
    expect(demote).toHaveBeenCalledWith({ seatId: "seat-1", sessionDate: "2026-12-17" });
  });

  it("moves a place in line to the date's line the drop names", async () => {
    renderPanel();
    await act(
      () =>
        seen.view?.actions.onMoveWaitlistEntry("entry-1", "2026-12-24") ??
        Promise.resolve(),
    );
    expect(moveEntry).toHaveBeenCalledWith({
      waitlistEntryId: "entry-1",
      sessionDate: "2026-12-24",
    });
  });

  it("removes a booking or a place in line through the menu's own removals", () => {
    renderPanel();
    act(() => seen.view?.actions.onRemoveSeat("seat-1"));
    expect(removeSeat).toHaveBeenCalledWith({ seatId: "seat-1" });
    act(() => seen.view?.actions.onRemoveWaitlistEntry("entry-1"));
    expect(removeEntry).toHaveBeenCalledWith({ waitlistEntryId: "entry-1" });
  });

  it("staffs the group through the gedu picker, titled without a group name", () => {
    renderPanel();
    act(() => seen.view?.actions.onRequestAddGedu(GROUP));
    expect(seen.geduPicker?.open).toBe(true);
    expect(seen.geduPicker?.title).toBe("admin.products.sessionsPanel.staff.addGeduTitle");

    act(() => seen.view?.actions.onRequestAddTrainee(GROUP));
    expect(seen.geduPicker?.seat).toBe("trainee");
    expect(seen.geduPicker?.title).toBe(
      "admin.products.sessionsPanel.staff.addTraineeTitle",
    );
  });

  it("tells the participant picker who waits, and for which date", () => {
    renderPanel();
    expect([...(seen.participantPicker?.trial?.waitingFor ?? [])]).toEqual([
      [WAITING, "2026-12-17"],
    ]);
  });

  it("opens the picker to book a gamer from Add participant", async () => {
    renderPanel();
    expect(seen.participantPicker?.open).toBe(false);
    act(() => seen.view?.actions.onRequestAddParticipant());
    expect(seen.participantPicker?.open).toBe(true);
    expect(seen.participantPicker?.trial?.mode).toBe("book");

    await act(
      () =>
        seen.participantPicker?.onAddParticipant(WAITING, "2026-12-17") ??
        Promise.resolve(),
    );
    expect(addParticipant).toHaveBeenCalledWith({
      participantId: WAITING,
      sessionDate: "2026-12-17",
    });
    expect(addToWaitlist).not.toHaveBeenCalled();
  });

  it("opens the same picker to put a gamer in a date's line from Add to waitlist", async () => {
    renderPanel();
    act(() => seen.view?.actions.onRequestAddToWaitlist());
    expect(seen.participantPicker?.open).toBe(true);
    expect(seen.participantPicker?.trial?.mode).toBe("waitlist");

    await act(
      () =>
        seen.participantPicker?.onAddParticipant(WAITING, "2026-12-17") ??
        Promise.resolve(),
    );
    expect(addToWaitlist).toHaveBeenCalledWith({
      participantId: WAITING,
      sessionDate: "2026-12-17",
    });
    expect(addParticipant).not.toHaveBeenCalled();
  });
});
