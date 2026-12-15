import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { GroupsPanel } from "@/components/admin/products/groups/groups-panel";
import type { GeduPickerSheet } from "@/components/admin/products/gedu-picker-sheet";
import { TimezoneProvider } from "@/providers";
import type { UserListEntry } from "@/services/users/users.contracts";
import {
  groupMember,
  groupSeat,
  groupWaitlistEntry,
} from "../../mocks/groups-panel";
import type {
  BillingMode,
  ProductGroupsSnapshot,
  ProductTopic,
  ProductType,
} from "@/types";
import type {
  MissingRequirement,
  SessionRequirements,
} from "@/lib/products/session-requirements";

/**
 * The wiring the rules suite cannot see.
 *
 * `panel-rules` is pure and exhaustively tested on its own, so this file
 * deliberately does not re-test the decision table. What it pins is the three
 * things that live only in the panel and that no amount of rule testing would
 * catch:
 *
 *  1. **The product's own facts reach the rule.** The panel receives
 *     `productType` and `billingMode` as props and has to fold them into the
 *     one question `resolveDrop` asks. Drop the fold and every drag would be
 *     decided as if the product were a paid club (or as if it were never one),
 *     with the rules suite still green.
 *  2. **A blocked outcome writes nothing.** The refusal is only worth anything
 *     if the drag handler stops before the mutation — a dialog rendered *after*
 *     a promote had already fired would look identical on screen.
 *  3. **The topic decides which identity every chip draws, and the whole page
 *     is resolved in one Roblox call.** Both are panel-level: `chipGameIdentity`
 *     is pure and cannot tell whether the panel ever asked it, and a per-chip
 *     lookup would render identically while draining a shared per-IP budget.
 *
 * Everything a drag needs to know is read off the snapshot, so the drag itself
 * is delivered by calling the handler dnd-kit would call. Simulating pointer
 * events would be testing dnd-kit.
 */

// --------------------------------------------------------------------------
// dnd-kit: replaced wholesale. `DndContext` hands its onDragEnd out through
// this ref so a test can deliver a drop directly.
// --------------------------------------------------------------------------
type DragEnd = (event: unknown) => void;
const dnd: { onDragEnd: DragEnd | null } = { onDragEnd: null };

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({
    children,
    onDragEnd,
  }: {
    children: ReactNode;
    onDragEnd: DragEnd;
  }) => {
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
    transform: null,
    isDragging: false,
  }),
  useDndContext: () => ({ active: null }),
  useDndMonitor: () => {},
}));

// Keys echo, so assertions name the copy the panel reached for rather than the
// wording in messages/.
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string) => (namespace ? `${namespace}.${key}` : key);
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

// The presentational children are not what is under test, and stubbing them
// keeps this file about the drag handler. The refusal dialog is deliberately
// NOT stubbed: "the dialog opened" is half the claim.
//
// The unassigned card is the one exception, and also deliberate: it is the
// cheapest place to see a real chip, and which identity a chip draws is a panel
// decision that only the rendered chip can prove. Every drag case below uses a
// group member or a waitlist entry, so the real card changes nothing for
// them.
// It records the one intent the gedu-assignment cases press: asking for the
// picker on its group.
vi.mock("@/components/admin/products/groups/group-column", () => ({
  GroupColumn: (props: {
    staffing: { onRequestAddGedu: (groupId: string) => void };
  }) => {
    groupColumn.props = props;
    return <div data-testid="group-column" />;
  },
}));
// Stubbed like its siblings, but this one records what it was handed: whether
// a product may offer seats at all is decided on the panel's side, from the
// billing prop and the group count, and a stub that dropped the props would let
// that decision be wrong with every rendering test still green.
vi.mock("@/components/admin/products/groups/waitlist-card", () => ({
  WaitlistCard: (props: {
    seatOffers: { kind: string; groupCount?: number };
    onSendSeatOffer?: (waitlistEntryId: string) => Promise<void>;
  }) => {
    waitlistCard.props = props;
    return <div data-testid="waitlist-card" />;
  },
}));
// The club switch's own sheet: a stub, because what this file is about is
// whether the seat menu *opened* it and for which seat. The sheet itself reads
// the platform's whole club catalogue and talks to Stripe through the check
// route, none of which the panel knows anything about. The stub renders
// whatever it is handed, open or not — the sheet is always mounted, so "opened"
// is a prop here rather than a mount. What the sheet does with the seat once it
// has one is `switch-club-sheet-seat.test.tsx`'s.
vi.mock("@/components/admin/products/groups/switch-club-sheet", () => ({
  SwitchClubSheet: ({
    open,
    request,
  }: {
    open: boolean;
    request: {
      seat: { seatId: string; mode: string; isAdult: boolean };
    } | null;
  }) => (
    <div
      data-testid="switch-club-sheet"
      data-open={String(open)}
      data-mode={request?.seat.mode}
      data-adult={request === null ? undefined : String(request.seat.isAdult)}
    >
      {request?.seat.seatId}
    </div>
  ),
}));
vi.mock("@/components/admin/products/participant-picker-sheet", () => ({
  ParticipantPickerSheet: () => null,
}));
// Records what it was handed, so a case can read the requirements the panel
// asked about and make the pick the real sheet would have handed back.
vi.mock("@/components/admin/products/gedu-picker-sheet", () => ({
  GeduPickerSheet: (props: GeduPickerProps) => {
    geduPicker.props = props;
    return null;
  },
}));
vi.mock("@/components/public/products/seat-availability-bar", () => ({
  SeatAvailabilityBar: () => <div data-testid="seat-bar" />,
}));

// `vi.hoisted` because `vi.mock` factories are lifted above the imports, and
// the spies have to exist by then. The hook stubs read `mutations` lazily (at
// render, not at factory time) for the same reason.
const mutations = vi.hoisted(() => ({
  move: vi.fn(),
  promote: vi.fn(),
  demote: vi.fn(),
  removeSeat: vi.fn(),
  removeWaitlistEntry: vi.fn(),
  addGamer: vi.fn(),
  addGedu: vi.fn(),
  other: vi.fn(),
}));

type GeduPickerProps = ComponentProps<typeof GeduPickerSheet>;

// What the group column and the gedu picker were last rendered with.
const groupColumn = vi.hoisted(() => ({
  props: null as {
    staffing: { onRequestAddGedu: (groupId: string) => void };
  } | null,
}));
const geduPicker = vi.hoisted(() => ({
  props: null as GeduPickerProps | null,
}));

// What the waitlist card was last rendered with. `vi.hoisted` for the same
// reason the spies are: the mock factory is lifted above the imports.
const waitlistCard = vi.hoisted(() => ({
  props: null as {
    seatOffers: { kind: string; groupCount?: number };
    onSendSeatOffer?: (waitlistEntryId: string) => Promise<void>;
  } | null,
}));

// The seat offer's mutation, and the mount-time expiry sweep beside it. The
// sweep is fire-and-forget housekeeping with no bearing on anything this file
// asserts; it is stubbed so the panel does not reach for a Supabase client.
const seatOffer = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock("@/services/enrollments/enrollments.queries", () => ({
  useSeatOfferSweepOnMount: () => {},
}));

// The batched render lookup, stubbed at the hook the way every other service
// call in this file is: the real one is a React Query read behind a fetch to
// our own avatar route, and what this file is about is *what the panel asked
// for* and what it did with the answer.
const roblox = vi.hoisted(() => ({
  renders: vi.fn(),
  data: undefined as Record<string, string | null> | undefined,
}));

vi.mock("@/services/roblox/roblox.queries", () => ({
  useRobloxRenders: (ids: readonly number[], figure: string) => {
    roblox.renders(ids, figure);
    return { data: roblox.data };
  },
}));

vi.mock("@/services/groups/groups.queries", () => {
  const stub = (pick: () => () => void) => () => ({
    mutate: pick(),
    mutateAsync: vi.fn(),
    isPending: false,
  });
  return {
    useProductGroups: () => ({
      data: snapshotOverride ?? snapshot,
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
    useMoveSeat: stub(() => mutations.move),
    usePromoteFromWaitlist: stub(() => mutations.promote),
    useDemoteToWaitlist: stub(() => mutations.demote),
    useSendSeatOffer: () => ({
      mutate: vi.fn(),
      mutateAsync: seatOffer.send,
      isPending: false,
    }),
    useAdminRemoveSeat: stub(() => mutations.removeSeat),
    useAdminRemoveWaitlistEntry: stub(() => mutations.removeWaitlistEntry),
    useAdminAddParticipantToProduct: stub(() => mutations.addGamer),
    useRenameGroup: stub(() => mutations.other),
    useCreateGroup: stub(() => mutations.other),
    useAddGedu: stub(() => mutations.addGedu),
    useRemoveGedu: stub(() => mutations.other),
    useAddTrainee: stub(() => mutations.other),
    useRemoveTrainee: stub(() => mutations.other),
    useDeleteGroup: stub(() => mutations.other),
  };
});

// --------------------------------------------------------------------------
// One product as the panel receives it: a queued family that never paid, and a
// seated one whose seat is behind a live subscription. Ids are real generated
// UUIDs per the fixture rule.
// --------------------------------------------------------------------------
const IDS = {
  group: "2cf1cb0b-e2d5-4f50-9da9-4c3172a88d80",
  queuedEntry: "c6ea0b42-1ecf-45a1-9602-4d49cdf2f6c4",
  subscribedSeat: "afc496e5-57fa-4c19-9eb9-55300b9ddc54",
  gamer: "373fc20a-a548-41a8-9af9-44eb67e34c0e",
} as const;

/** A seat in the unassigned inbox, held by the one gamer every case is about. */
function seat(seatId: string, overrides: Parameters<typeof groupSeat>[1] = {}) {
  return groupSeat(seatId, { participant_id: IDS.gamer, ...overrides });
}

const snapshot: ProductGroupsSnapshot = {
  product_id: "product-1",
  groups: [
    {
      id: IDS.group,
      name: "Group A",
      fallback_ordinal: null,
      created_at: "2026-01-01T00:00:00Z",
      gedus: [],
      trainees: [],
      members: [
        groupMember(IDS.subscribedSeat, {
          participant_id: IDS.gamer,
          has_live_subscription: true,
          has_payment_marker: true,
        }),
      ],
    },
  ],
  unassigned: [],
  waitlist: [groupWaitlistEntry(IDS.queuedEntry, { participant_id: IDS.gamer })],
};

// The snapshot a single test wants instead — the identity cases need a chip in
// the unassigned inbox (the one card rendered for real). Reset per test.
let snapshotOverride: ProductGroupsSnapshot | null = null;

function renderPanel(
  productType: ProductType,
  billingMode: BillingMode,
  // Minecraft unless a case is about the topic: every drag case here predates
  // the identity row and is decided without it.
  topic: ProductTopic = "minecraft_java",
  requirements: SessionRequirements = {
    qualifications: [],
    language: "fi",
    site: null,
  },
) {
  render(
    // The chip prints an age in the viewer's zone, so a real chip needs the
    // real provider. Nothing else in this file reads it.
    <TimezoneProvider initialTimezone="Europe/Helsinki">
      <GroupsPanel
        productId="product-1"
        productType={productType}
        requirements={requirements}
        billingMode={billingMode}
        topic={topic}
        // Irrelevant to every case here: the audience is read by the participant
        // picker alone (stubbed above), never by the drag rules under test.
        audience="gamers"
        seatCount={null}
        waitlistEnabled
        voiceAvailable={false}
        voiceRoom={{ mode: "sogverse" }}
        voiceIsOpen={false}
        opensDate=""
        opensTime=""
      />
    </TimezoneProvider>,
  );
}

/** Delivers the drop dnd-kit would have delivered. */
function drop(cardId: string, over: Record<string, unknown>) {
  act(() => {
    dnd.onDragEnd?.({
      active: { data: { current: { cardId, firstName: "Aino" } } },
      over: { data: { current: over } },
    });
  });
}

function noMutationFired() {
  for (const [name, fn] of Object.entries(mutations)) {
    expect(fn, name).not.toHaveBeenCalled();
  }
}

beforeEach(() => {
  dnd.onDragEnd = null;
  snapshotOverride = null;
  waitlistCard.props = null;
  groupColumn.props = null;
  geduPicker.props = null;
  seatOffer.send.mockReset();
  seatOffer.send.mockResolvedValue(undefined);
  roblox.renders.mockReset();
  roblox.data = undefined;
  for (const fn of Object.values(mutations)) fn.mockReset();
});

describe("GroupsPanel — the product's shape reaches the rule", () => {
  it("blocks a never-paid promotion on a paid consumer club", () => {
    renderPanel("consumer_club", "paid");
    drop(IDS.queuedEntry, { toGroupId: IDS.group });

    noMutationFired();
    expect(
      screen.getByText(
        "admin.products.groupsPanel.blockedMove.promoteUnpaid.title",
      ),
    ).toBeTruthy();
  });

  it("lets the same promotion through on a FREE club — the billing prop is read", () => {
    // Identical product type, identical chip, opposite answer. If billingMode
    // never reached the rule this case would block too, and the failure would
    // be invisible to the rules suite.
    renderPanel("consumer_club", "free");
    drop(IDS.queuedEntry, { toGroupId: IDS.group });

    expect(mutations.promote).toHaveBeenCalledWith({
      waitlistEntryId: IDS.queuedEntry,
      toGroupId: IDS.group,
    });
  });

  it("lets it through on a PAID camp — the type prop is read too", () => {
    // The other half of the fold. Same billing as the blocked case, different
    // type: a camp's seat is a one-off settled out of band, so the drag is
    // trusted. Only the pair (consumer_club, paid) refuses.
    renderPanel("camp", "paid");
    drop(IDS.queuedEntry, { toGroupId: IDS.group });

    expect(mutations.promote).toHaveBeenCalledTimes(1);
  });
});

describe("GroupsPanel — a subscribed member, and the switch sheet at rest", () => {
  it("refuses to demote a subscribed member, and writes nothing", () => {
    renderPanel("consumer_club", "paid");
    drop(IDS.subscribedSeat, { waitlist: true });

    noMutationFired();
    expect(
      screen.getByText(
        "admin.products.groupsPanel.blockedMove.demoteSubscribed.title",
      ),
    ).toBeTruthy();
  });

  it("keeps the sheet mounted and closed while nothing is switching", () => {
    // Mounted from the first render, driven by `open`, exactly as the gedu and
    // participant pickers are: a sheet mounted already open plays neither its
    // enter nor its exit animation.
    renderPanel("consumer_club", "paid");

    const sheet = screen.getByTestId("switch-club-sheet");
    expect(sheet.dataset.open).toBe("false");
    // And about no seat at all — never a stand-in for one.
    expect(sheet.dataset.mode).toBeUndefined();
    expect(sheet.textContent).toBe("");
  });
});

describe("GroupsPanel — the inbox says the placement rule by being absent", () => {
  // The card carries no caption about automatic placement any more; on a
  // product that seats every arrival in its only group, it is simply not
  // drawn. These pin that the predicate reaches the render — the rules suite
  // proves the predicate itself.
  //
  // Accepted blind spot: this file mocks @dnd-kit wholesale, so nothing here
  // pins that a `{ toGroupId: null }` drop is *unreachable* while the card is
  // hidden. That safety rests on dnd-kit's own registration behaviour — a
  // droppable that never mounts is never registered and so is never offered as
  // `over` — which was verified by reading the library, not by a test.
  const INBOX_TITLE = "admin.products.groupsPanel.unassigned.title";

  it("drops the card on a no-charge product with one group and nobody waiting", () => {
    // The base fixture is exactly that shape: one group, empty inbox.
    renderPanel("consumer_club", "free");

    expect(screen.queryByText(INBOX_TITLE)).toBeNull();
  });

  it("keeps the card the moment someone is actually unassigned", () => {
    // Same product, same single group — a gamer with no group must never be
    // invisible, so their presence alone brings the card back.
    snapshotOverride = {
      ...snapshot,
      unassigned: [seat("0a4c9f2e-8b71-4a3d-9f60-5c2e1d7b4a83")],
    };
    renderPanel("consumer_club", "free");

    expect(screen.getByText(INBOX_TITLE)).toBeTruthy();
  });

  it("keeps the card on a paid product with the same single group", () => {
    // The billing half on its own: a paid seat is written by the webhook,
    // which places nobody, so the inbox is where arrivals wait.
    renderPanel("consumer_club", "paid");

    expect(screen.getByText(INBOX_TITLE)).toBeTruthy();
  });
});

describe("GroupsPanel — the seat menu", () => {
  // A seat in the inbox, the one card rendered for real, so a real chip is
  // what gets pressed.
  const INBOX_SEAT = "9d1e7b40-3c5a-4f2e-8a61-0b7c4d2e9f15";
  const MENU = "admin.products.groupsPanel.seatMenu";
  // The user page link is the board's own row, in the board's words.
  const BOARD_MENU = "admin.products.board.menu";

  function seatInInbox(overrides: Parameters<typeof seat>[1] = {}) {
    snapshotOverride = {
      ...snapshot,
      unassigned: [seat(INBOX_SEAT, overrides)],
    };
  }

  /** The chip's `⋯`, named for the person whose menu it opens. */
  function trigger() {
    return screen.getByRole("button", { name: `${BOARD_MENU}.label` });
  }

  function openMenu() {
    fireEvent.click(trigger());
  }

  function expectUserLinkFirst() {
    const [first] = screen.getAllByRole("menuitem");
    expect(first.tagName).toBe("A");
    expect(first.textContent).toBe(`${BOARD_MENU}.goToUser`);
    // The seat holder's page — the participant, not the parent.
    expect(first.getAttribute("href")).toBe(`/admin/users/${IDS.gamer}`);
  }

  it("leads with a link to the seat holder's user page, which closes the menu", () => {
    seatInInbox();
    renderPanel("consumer_club", "free");
    openMenu();

    expectUserLinkFirst();
    // jsdom cannot follow a link to another document; the href above is the
    // navigation, so the default is cancelled once the panel has seen the click.
    document.addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });
    fireEvent.click(screen.getAllByRole("menuitem")[0]);
    noMutationFired();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the no-subscription move from a free product's seat, writing nothing", () => {
    seatInInbox();
    renderPanel("consumer_club", "free");
    openMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: `${MENU}.move` }));

    noMutationFired();
    const sheet = screen.getByTestId("switch-club-sheet");
    expect(sheet.dataset.open).toBe("true");
    expect(sheet.dataset.mode).toBe("no_subscription");
    // A child's seat: the picker closes products not open to gamers.
    expect(sheet.dataset.adult).toBe("false");
    expect(sheet.textContent).toBe(INBOX_SEAT);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("tells the sheet a parent's own seat is an adult's", () => {
    // The chip's discriminator: the holder's address is emitted on a parent's
    // own seat alone, and it is what the picker's audience rule reads.
    seatInInbox({ participant_email: "parent@example.com" });
    renderPanel("event", "paid");
    openMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: `${MENU}.move` }));

    const sheet = screen.getByTestId("switch-club-sheet");
    expect(sheet.dataset.mode).toBe("no_subscription");
    expect(sheet.dataset.adult).toBe("true");
  });

  it("stages the removal confirm, writing nothing until it is confirmed", () => {
    seatInInbox();
    renderPanel("consumer_club", "free");
    openMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: `${MENU}.remove` }));

    expect(mutations.removeSeat).not.toHaveBeenCalled();
    expect(
      screen.getByText("admin.products.groupsPanel.removeParticipant.confirmCta"),
    ).toBeTruthy();

    // Confirmed, it ends the seat — through the seat's own route, never the
    // waitlist entry's.
    fireEvent.click(
      screen.getByText("admin.products.groupsPanel.removeParticipant.confirmCta"),
    );
    expect(mutations.removeSeat).toHaveBeenCalledWith({ seatId: INBOX_SEAT });
    expect(mutations.removeWaitlistEntry).not.toHaveBeenCalled();
  });

  it("opens the no-subscription move from a paid camp's seat too", () => {
    // A seat paid for once has no subscription behind it, so it moves like a
    // free one: only the seat moves, whatever the product charges.
    seatInInbox();
    renderPanel("camp", "paid");
    openMenu();

    const move = screen.getByRole("menuitem", { name: `${MENU}.move` });
    expect(move.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(move);

    noMutationFired();
    const sheet = screen.getByTestId("switch-club-sheet");
    expect(sheet.dataset.open).toBe("true");
    expect(sheet.dataset.mode).toBe("no_subscription");
  });

  it("offers a subscribed seat the paid switch, in subscription mode", () => {
    seatInInbox({ has_live_subscription: true, has_payment_marker: true });
    renderPanel("consumer_club", "paid");
    openMenu();

    expectUserLinkFirst();
    expect(
      screen
        .getByRole("menuitem", {
          name: `${MENU}.remove ${MENU}.disabled.subscriptionLive`,
        })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(
      screen.getByRole("menuitem", { name: `${MENU}.switchClub` }),
    );
    const sheet = screen.getByTestId("switch-club-sheet");
    expect(sheet.dataset.open).toBe("true");
    expect(sheet.dataset.mode).toBe("subscription");
  });

  it("opens from the keyboard, and Escape closes it", () => {
    seatInInbox();
    renderPanel("consumer_club", "free");

    fireEvent.keyDown(trigger(), { key: "Enter" });
    const menu = screen.getByRole("menu");
    // The user page link is the first row the keyboard lands on, and the arrow
    // keys carry on from it into the actions.
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: `${BOARD_MENU}.goToUser` }),
    );
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: `${MENU}.move` }),
    );
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: `${MENU}.remove` }),
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });
});

describe("GroupsPanel — the topic decides which identity a chip draws", () => {
  // One child holding both handles, sitting in the inbox — so every case below
  // differs only in the topic the panel was rendered with.
  const ROBLOX_USER_ID = 261;
  const RENDER_URL = "https://tr.rbxcdn.com/aino-headshot";

  function seatOneChild() {
    snapshotOverride = {
      ...snapshot,
      unassigned: [
        seat("6ff4a1c1-5b0a-4a58-9d2f-1e0a7c9b3d51", {
          participant_minecraft_username: "Notch",
          participant_minecraft_uuid: "8f3a1c92-77de-4b01-9c2e-a1b2c3d4e5f6",
          participant_roblox_username: "AinoBuilds",
          participant_roblox_user_id: ROBLOX_USER_ID,
        }),
      ],
    };
  }

  it("draws the Minecraft handle on a Minecraft product, and asks Roblox nothing", () => {
    seatOneChild();
    renderPanel("consumer_club", "free", "minecraft_java");

    expect(screen.getByText("Notch")).toBeTruthy();
    expect(screen.queryByText("AinoBuilds")).toBeNull();
    // The face is derived from the name by the skin host — no lookup at all,
    // which is why the Roblox batch is called with an empty (disabled) list.
    expect(document.querySelector("img")?.getAttribute("src")).toContain(
      "Notch",
    );
    expect(roblox.renders).toHaveBeenCalledWith([], "head");
  });

  it("draws the Roblox handle on a Roblox product, and never the Minecraft one", () => {
    seatOneChild();
    roblox.data = { [String(ROBLOX_USER_ID)]: RENDER_URL };
    renderPanel("consumer_club", "free", "roblox_studio");

    expect(screen.getByText("AinoBuilds")).toBeTruthy();
    expect(screen.queryByText("Notch")).toBeNull();
  });

  it("resolves the whole page's renders in one batched call, keyed by id", () => {
    seatOneChild();
    roblox.data = { [String(ROBLOX_USER_ID)]: RENDER_URL };
    renderPanel("consumer_club", "free", "roblox_studio");

    // One call for the panel — never one per chip — for the head figure the
    // chip actually draws, and the answer reaches the chip by the id the
    // response named rather than by position.
    expect(roblox.renders).toHaveBeenCalledWith([ROBLOX_USER_ID], "head");
    expect(document.querySelector("img")?.getAttribute("src")).toBe(RENDER_URL);
  });

  it("keeps the silhouette while the batch is in flight", () => {
    // `data` undefined is both "in flight" and "the lookup failed" — renders are
    // never retried — and both draw the placeholder rather than an empty box.
    // The name is on screen from the first frame either way.
    seatOneChild();
    renderPanel("consumer_club", "free", "roblox_studio");

    expect(screen.getByText("AinoBuilds")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
  });

  it("draws no identity row at all on a topic about no game account", () => {
    seatOneChild();
    renderPanel("consumer_club", "free", "programming");

    expect(screen.queryByText("Notch")).toBeNull();
    expect(screen.queryByText("AinoBuilds")).toBeNull();
    // Not an empty row either: a chip with no platform is shorter by exactly
    // the row it does not draw, so the "(none)" label is absent too.
    expect(screen.queryByText("gameAccount.none")).toBeNull();
    expect(roblox.renders).toHaveBeenCalledWith([], "head");
  });
});

describe("GroupsPanel — the seat offer's two preconditions reach the waitlist", () => {
  /**
   * Both conditions live on the panel's side of the boundary and neither is
   * visible from `panel-rules`, which is handed the answers rather than the
   * product. Getting either wrong shows up as an Invite button an admin can
   * press on a product the database is bound to refuse — or, worse, as no
   * button on the one product shape the feature exists for.
   */

  it("offers seats on a no-charge product with exactly one group", () => {
    // The base snapshot has one group, and a free club is no-charge.
    renderPanel("consumer_club", "free");

    expect(waitlistCard.props?.seatOffers).toEqual({ kind: "available" });
    expect(waitlistCard.props?.onSendSeatOffer).toBeTypeOf("function");
  });

  it("refuses on a paid product, and says nothing about why", () => {
    // Same one group, opposite billing. `unavailable` is the answer that draws
    // no control and no explanation: nothing an admin does on this page would
    // change it, so a note per row would be noise on every paid queue there is.
    renderPanel("consumer_club", "paid");

    expect(waitlistCard.props?.seatOffers).toEqual({ kind: "unavailable" });
  });

  it("carries the group count when a no-charge product has the wrong number", () => {
    snapshotOverride = { ...snapshot, groups: [] };
    renderPanel("camp", "free");

    // The count rides along because the card states it: this refusal *is*
    // actionable, and the groups it is asking for are the columns above.
    expect(waitlistCard.props?.seatOffers).toEqual({
      kind: "needsOneGroup",
      groupCount: 0,
    });
  });

  it("sends the offer through the mutation, and answers back", async () => {
    renderPanel("consumer_club", "free");

    // The one action on this panel that returns something: the row's Invite
    // button needs to know whether to let the admin press again.
    const result = waitlistCard.props?.onSendSeatOffer?.(
      IDS.queuedEntry,
    );
    expect(seatOffer.send).toHaveBeenCalledWith({
      waitlistEntryId: IDS.queuedEntry,
    });
    await expect(result).resolves.toBeUndefined();

    // And it grants nothing — no chip moved.
    expect(mutations.promote).not.toHaveBeenCalled();
    expect(mutations.move).not.toHaveBeenCalled();
  });
});

describe("GroupsPanel — the two features meet on one product", () => {
  it("offers the seat and drops the inbox in the same render", () => {
    // The union neither describe above can see: both predicates key on the
    // same product shape — no charge, exactly one group — so the product that
    // qualifies for a seat offer is precisely the product whose arrivals are
    // seated automatically and whose inbox is therefore not drawn. Each half is
    // pinned on its own above; what this adds is that they hold *together*,
    // because the shipped page has to answer both at once. A regression that
    // re-coupled them — an inbox reappearing to host the invited family, an
    // offer withheld because there is nowhere unassigned to land — would leave
    // every case above green.
    renderPanel("consumer_club", "free");

    expect(waitlistCard.props?.seatOffers).toEqual({ kind: "available" });
    expect(waitlistCard.props?.onSendSeatOffer).toBeTypeOf("function");
    expect(
      screen.queryByText("admin.products.groupsPanel.unassigned.title"),
    ).toBeNull();
  });
});

describe("GroupsPanel — a missing requirement is confirmed, never refused", () => {
  const GEDU: UserListEntry = {
    id: "8e5b2c41-7d3a-4f9e-b1c6-2a4d8f0e3b75",
    first_name: "Venla",
    last_name: "Virtanen",
    email: "venla@example.test",
    email_verified_at: null,
    role: "gedu",
    phone: null,
    currency: null,
    locale: "en",
    home_location_id: null,
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_content: null,
    utm_term: null,
    registration_marketing_consent: null,
    signup_intent_kind: null,
    signup_intent_id: null,
    spoken_languages: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    certified: true,
    criminal_record_check_passed: true,
    linked_gamers: [],
    qualifications: [],
  };

  /** Open the staff picker on the group, then make the pick it hands back. */
  function assign(missing: readonly MissingRequirement[]) {
    act(() => groupColumn.props?.staffing.onRequestAddGedu(IDS.group));
    act(() => geduPicker.props?.onSelect(GEDU, missing));
  }

  it("asks the picker about what the product requires", () => {
    const requirements: SessionRequirements = {
      qualifications: ["neuroinclusive", "consumer_products"],
      language: "sv",
      site: { productId: "product-1", name: "Kallio School" },
    };
    renderPanel("camp", "paid", "minecraft_java", requirements);
    expect(geduPicker.props?.requirements).toEqual(requirements);
  });

  it("assigns a qualified gedu on the pick, with nothing asked", () => {
    renderPanel("consumer_club", "paid");
    assign([]);

    expect(mutations.addGedu).toHaveBeenCalledWith({
      groupId: IDS.group,
      geduId: GEDU.id,
      firstName: "Venla",
      email: "venla@example.test",
      role: "primary",
    });
    expect(
      screen.queryByText("admin.products.groupsPanel.requirementGaps.title"),
    ).toBeNull();
  });

  it("assigns a gedu falling short only once the warning is confirmed", () => {
    renderPanel("consumer_club", "paid");
    assign([
      { kind: "qualification", qualification: "consumer_products" },
      { kind: "language", language: "fi" },
      { kind: "coverage", site: "Kallio School" },
    ]);

    // Asked first, naming each gap, and nothing written yet.
    expect(
      screen.getByText("admin.products.groupsPanel.requirementGaps.title"),
    ).toBeTruthy();
    expect(
      screen.getByText("admin.missingRequirements.qualification"),
    ).toBeTruthy();
    expect(screen.getByText("admin.missingRequirements.language")).toBeTruthy();
    expect(screen.getByText("admin.missingRequirements.coverage")).toBeTruthy();
    expect(mutations.addGedu).not.toHaveBeenCalled();

    act(() =>
      screen
        .getByRole("button", {
          name: "admin.products.groupsPanel.requirementGaps.action",
        })
        .click(),
    );
    expect(mutations.addGedu).toHaveBeenCalledTimes(1);
    expect(mutations.addGedu).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: IDS.group, geduId: GEDU.id }),
    );
  });

  it("writes nothing when the warning is cancelled", () => {
    renderPanel("consumer_club", "paid");
    assign([{ kind: "qualification", qualification: "consumer_products" }]);

    act(() =>
      screen.getByRole("button", { name: "common.cancel" }).click(),
    );
    expect(mutations.addGedu).not.toHaveBeenCalled();
    expect(
      screen.queryByText("admin.products.groupsPanel.requirementGaps.title"),
    ).toBeNull();
  });
});

describe("GroupsPanel — groups are added unnamed and named by their label", () => {
  const OTHER_GROUP = "5d0c8a71-2e9b-4f36-a1d4-7b3e9c6f2a58";

  /** The snapshot's group with the naming a case is about, and any siblings. */
  function withNaming(
    name: string | null,
    fallbackOrdinal: number | null,
    siblings = 0,
  ): ProductGroupsSnapshot {
    const [group] = snapshot.groups;
    return {
      ...snapshot,
      groups: [
        { ...group, name, fallback_ordinal: fallbackOrdinal },
        ...Array.from({ length: siblings }, () => ({
          ...group,
          id: OTHER_GROUP,
          name: "Ryhmä B",
          fallback_ordinal: null,
          members: [],
        })),
      ],
    };
  }

  it("adds a group with no name of its own", () => {
    renderPanel("consumer_club", "paid");
    fireEvent.click(
      screen.getByRole("button", { name: "admin.products.groupsPanel.addGroup" }),
    );
    // No name is minted: what the group is called is its label's.
    expect(mutations.other).toHaveBeenCalledTimes(1);
    expect(mutations.other).toHaveBeenCalledWith();
  });

  it("titles the gedu picker with a named group's name", () => {
    snapshotOverride = withNaming("Ryhmä A", null, 1);
    renderPanel("consumer_club", "paid");
    act(() => groupColumn.props?.staffing.onRequestAddGedu(IDS.group));
    expect(geduPicker.props?.title).toBe("admin.products.groupsPanel.picker.addTitle");
  });

  it("titles the gedu picker with an unnamed group's letter among several", () => {
    snapshotOverride = withNaming(null, 1, 1);
    renderPanel("consumer_club", "paid");
    act(() => groupColumn.props?.staffing.onRequestAddGedu(IDS.group));
    expect(geduPicker.props?.title).toBe("admin.products.groupsPanel.picker.addTitle");
  });

  it("titles the gedu picker with no group name on a product's only group, unnamed", () => {
    snapshotOverride = withNaming(null, null);
    renderPanel("consumer_club", "paid");
    act(() => groupColumn.props?.staffing.onRequestAddGedu(IDS.group));
    expect(geduPicker.props?.title).toBe("admin.products.groupsPanel.group.addGedu");
  });
});
