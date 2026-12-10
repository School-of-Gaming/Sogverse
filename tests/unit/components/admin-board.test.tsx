import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { Users } from "lucide-react";
import { Board } from "@/components/admin/products/board/board";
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
}));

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
const overlayCard = vi.fn((cardId: string) =>
  cardId === AINO.id ? AINO : null,
);

function renderBoard() {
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
        overlayCard={overlayCard}
        menu={null}
      >
        <div />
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
  onDrop.mockClear();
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
