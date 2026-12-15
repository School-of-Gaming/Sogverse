import { describe, it, expect } from "vitest";
import type { ClientRect, DroppableContainer } from "@dnd-kit/core";
import { innermostCollision } from "@/components/admin/products/board/board-collision";

/**
 * The board's collision detection, run on real dnd-kit with hand-placed rects:
 * which zone a card let go at a point is over. The one rule that matters is
 * nesting — a zone inside a lane wins over the lane around it — and the
 * fallback that keeps a board with no nested zone dropping where it always did.
 */

function rect(left: number, top: number, width: number, height: number): ClientRect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function container(id: string): DroppableContainer {
  return {
    id,
    key: id,
    data: { current: {} },
    disabled: false,
    node: { current: null },
    rect: { current: null },
  };
}

/** Two lanes stacked, the second holding a waitlist zone in its lower half. */
const RECTS = new Map<string, ClientRect>([
  ["lane-a", rect(0, 0, 400, 200)],
  ["lane-b", rect(0, 220, 400, 200)],
  ["zone-b", rect(16, 320, 368, 84)],
]);

function collide(
  pointer: { x: number; y: number } | null,
  card: ClientRect = rect(0, 0, 0, 0),
) {
  return innermostCollision({
    active: {
      id: "card",
      data: { current: {} },
      rect: { current: { initial: null, translated: null } },
    },
    collisionRect: card,
    droppableRects: RECTS,
    droppableContainers: [...RECTS.keys()].map(container),
    pointerCoordinates: pointer,
  }).map((collision) => collision.id);
}

describe("innermostCollision", () => {
  it("hands a drop over a nested zone to the zone, never to the lane around it", () => {
    expect(collide({ x: 200, y: 360 })).toEqual(["zone-b"]);
  });

  it("hands a drop on a lane outside its zone to the lane", () => {
    expect(collide({ x: 200, y: 240 })).toEqual(["lane-b"]);
    expect(collide({ x: 200, y: 100 })).toEqual(["lane-a"]);
  });

  it("falls back to overlap when the pointer is over no zone", () => {
    // Let go in the gap between the lanes, the lifted card mostly over lane a.
    expect(collide({ x: 200, y: 210 }, rect(0, 150, 200, 64))[0]).toBe("lane-a");
  });
});
