import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { Users } from "lucide-react";
import { Board } from "@/components/admin/products/board/board";
import { BoardLane, BoardZone } from "@/components/admin/products/board/board-lane";
import {
  readCardDragData,
  type BoardCardData,
} from "@/components/admin/products/board/board-data";
import { TimezoneProvider } from "@/providers";

/**
 * The board's own half of a drag: reading the card off the drag, handing the
 * lane's payload to the adapter's reader, routing what survives to the
 * adapter, and finding the lifted card. What a drop *means* is an adapter's,
 * and the groups panel's suites test that.
 *
 * The drag is delivered by calling the handler dnd-kit would call, and the
 * lifted card by setting what dnd-kit's context reports as active: simulating
 * pointer events would be testing dnd-kit.
 */

type DragEnd = (event: unknown) => void;
const dnd = vi.hoisted(() => ({
  onDragEnd: null as DragEnd | null,
  active: null as { id: string; data: { current: unknown } } | null,
  /** Every drop zone as it registered, by id: its data and whether it was disabled. */
  zones: new Map<string, { data: unknown; disabled: boolean }>(),
}));

vi.mock("@dnd-kit/core", async (importOriginal) => ({
  // The collision helpers stay real; the board hands them to the context.
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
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
  DragOverlay: ({ children }: { children: ReactNode }) => (
    <div data-testid="overlay">{children}</div>
  ),
  PointerSensor: function PointerSensor() {},
  useSensor: () => ({}),
  useSensors: () => [],
  useDraggable: () => ({
    setNodeRef: () => {},
    attributes: {},
    listeners: {},
    isDragging: false,
  }),
  useDroppable: ({
    id,
    data,
    disabled,
  }: {
    id: string;
    data: unknown;
    disabled?: boolean;
  }) => {
    dnd.zones.set(id, { data, disabled: disabled === true });
    return { setNodeRef: () => {}, isOver: false };
  },
  useDndContext: () => ({ active: dnd.active }),
  useDndMonitor: () => {},
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string) => (namespace ? `${namespace}.${key}` : key);
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

// A real generated UUID: the card draws an identicon out of its hex bytes.
const AINO: BoardCardData = {
  id: "card-1",
  personId: "5b0e8f3c-2a7d-4c19-9e6b-83d4f1a2c705",
  firstName: "Aino",
  birthYear: null,
  birthMonth: null,
  gender: null,
  parentFirstName: null,
  parentLastName: null,
  email: null,
  gamePlatform: null,
  gameUsername: null,
  gameExternalId: null,
  gameAvatarUrl: null,
};

/** The adapter's drop vocabulary in this file: a lane named by its payload. */
type LaneDrop = { lane: string };
function readLane(data: unknown): LaneDrop | null {
  if (typeof data !== "object" || data === null || !("lane" in data)) {
    return null;
  }
  return typeof data.lane === "string" ? { lane: data.lane } : null;
}

const onDrop = vi.fn();
const onRefusedDrop = vi.fn();
const overlayCard = vi.fn((cardId: string) =>
  cardId === AINO.id ? AINO : null,
);

function renderBoard(
  lanes: ReactNode = <div />,
  { reportsRefusals = false }: { reportsRefusals?: boolean } = {},
) {
  render(
    <TimezoneProvider initialTimezone="Europe/Helsinki">
      <Board<LaneDrop>
        icon={Users}
        title="Board"
        subtitle="Lanes"
        isLoading={false}
        summary={null}
        actions={null}
        readDrop={readLane}
        onDrop={onDrop}
        onRefusedDrop={reportsRefusals ? onRefusedDrop : undefined}
        overlayCard={overlayCard}
        menu={null}
      >
        {lanes}
      </Board>
    </TimezoneProvider>,
  );
}

function drag(active: unknown, over: unknown) {
  act(() => {
    dnd.onDragEnd?.({
      active: { data: { current: active } },
      over: over === null ? null : { data: { current: over } },
    });
  });
}

beforeEach(() => {
  dnd.onDragEnd = null;
  dnd.active = null;
  dnd.zones.clear();
  onDrop.mockClear();
  onRefusedDrop.mockClear();
  overlayCard.mockClear();
});

describe("readCardDragData", () => {
  it("reads a well-formed card payload", () => {
    expect(readCardDragData({ cardId: "p1", firstName: "Aino" })).toEqual({
      id: "p1",
      name: "Aino",
    });
  });

  it("rejects anything that isn't one", () => {
    expect(readCardDragData(null)).toBeNull();
    expect(readCardDragData(undefined)).toBeNull();
    expect(readCardDragData("p1")).toBeNull();
    expect(readCardDragData({ cardId: "p1" })).toBeNull();
    expect(readCardDragData({ firstName: "Aino" })).toBeNull();
    expect(readCardDragData({ cardId: 7, firstName: "Aino" })).toBeNull();
  });
});

describe("Board — a drop", () => {
  it("routes a card dropped on a lane to the adapter, in its terms", () => {
    renderBoard();
    drag({ cardId: "card-1", firstName: "Aino" }, { lane: "b" });
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith(
      { id: "card-1", name: "Aino" },
      { lane: "b" },
    );
  });

  it("does nothing with a drag that is not a card", () => {
    renderBoard();
    drag({ somethingElse: true }, { lane: "b" });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("does nothing with a drop the adapter's reader refuses", () => {
    renderBoard();
    drag({ cardId: "card-1", firstName: "Aino" }, { notALane: true });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("does nothing with a card let go over no lane", () => {
    renderBoard();
    drag({ cardId: "card-1", firstName: "Aino" }, null);
    expect(onDrop).not.toHaveBeenCalled();
  });
});

/**
 * A lane may hold a zone of its own — a date's waitlist inside the date. The
 * board's collision detection hands a drop over the zone to the zone (its own
 * suite runs it on real rects); these hold the other half: a zone that refuses
 * stays registered, says so in its data, and the board drops nothing there —
 * so the drop never falls through to the lane around it. An adapter that asks
 * is handed the refused drop, to say why; one that does not hears nothing.
 */
describe("Board — a zone nested in a lane", () => {
  function nestedLane(laneState: "idle" | "saving" = "idle", zoneRefuses = true) {
    return (
      <BoardLane id="lane-b" drop={{ lane: "b" }} edge="solid" state={laneState}>
        <BoardZone id="zone-b" drop={{ lane: "b-waitlist" }} refuses={zoneRefuses}>
          <div />
        </BoardZone>
      </BoardLane>
    );
  }

  it("keeps a refusing zone registered, marked as refusing, rather than disabled", () => {
    renderBoard(nestedLane());
    expect(dnd.zones.get("zone-b")).toEqual({
      data: { lane: "b-waitlist", refuses: true },
      disabled: false,
    });
    expect(dnd.zones.get("lane-b")).toEqual({
      data: { lane: "b" },
      disabled: false,
    });
  });

  it("never hands a drop on a refusing zone to the lane around it", () => {
    renderBoard(nestedLane());
    drag(
      { cardId: "card-1", firstName: "Aino" },
      dnd.zones.get("zone-b")?.data,
    );
    expect(onDrop).not.toHaveBeenCalled();

    // The lane itself still takes the card.
    drag({ cardId: "card-1", firstName: "Aino" }, dnd.zones.get("lane-b")?.data);
    expect(onDrop).toHaveBeenCalledWith(
      { id: "card-1", name: "Aino" },
      { lane: "b" },
    );
  });

  it("hands a refused drop to an adapter that asks, in its terms, and performs nothing", () => {
    renderBoard(nestedLane(), { reportsRefusals: true });
    drag({ cardId: "card-1", firstName: "Aino" }, dnd.zones.get("zone-b")?.data);
    expect(onDrop).not.toHaveBeenCalled();
    expect(onRefusedDrop).toHaveBeenCalledTimes(1);
    expect(onRefusedDrop).toHaveBeenCalledWith(
      { id: "card-1", name: "Aino" },
      { lane: "b-waitlist" },
    );

    // A zone that takes the card is a drop, not a refusal.
    drag({ cardId: "card-1", firstName: "Aino" }, dnd.zones.get("lane-b")?.data);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onRefusedDrop).toHaveBeenCalledTimes(1);
  });

  it("hands over no refusal it cannot read in the adapter's terms", () => {
    renderBoard(nestedLane(), { reportsRefusals: true });
    drag({ cardId: "card-1", firstName: "Aino" }, { notALane: true, refuses: true });
    drag({ somethingElse: true }, dnd.zones.get("zone-b")?.data);
    expect(onRefusedDrop).not.toHaveBeenCalled();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("makes every zone of a busy lane refuse, the lane with it", () => {
    renderBoard(nestedLane("saving", false));
    expect(dnd.zones.get("zone-b")?.data).toEqual({
      lane: "b-waitlist",
      refuses: true,
    });
    expect(dnd.zones.get("lane-b")?.data).toEqual({ lane: "b", refuses: true });

    drag({ cardId: "card-1", firstName: "Aino" }, dnd.zones.get("zone-b")?.data);
    drag({ cardId: "card-1", firstName: "Aino" }, dnd.zones.get("lane-b")?.data);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("lets a zone that does not refuse take the card in its own terms", () => {
    renderBoard(nestedLane("idle", false));
    drag({ cardId: "card-1", firstName: "Aino" }, dnd.zones.get("zone-b")?.data);
    expect(onDrop).toHaveBeenCalledWith(
      { id: "card-1", name: "Aino" },
      { lane: "b-waitlist" },
    );
  });
});

describe("Board — the lifted card", () => {
  it("draws the adapter's card for the one being dragged", () => {
    dnd.active = {
      id: "card-card-1",
      data: { current: { cardId: "card-1", firstName: "Aino" } },
    };
    renderBoard();
    expect(overlayCard).toHaveBeenCalledWith("card-1");
    expect(screen.getByTestId("overlay").textContent).toContain("Aino");
  });

  it("draws nothing when nothing is being dragged", () => {
    renderBoard();
    expect(overlayCard).not.toHaveBeenCalled();
    expect(screen.getByTestId("overlay").textContent).toBe("");
  });
});
