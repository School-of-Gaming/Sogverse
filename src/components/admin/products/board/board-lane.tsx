"use client";

import type { ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";

/** Where a card can be dropped, and what the drop means. */
interface BoardDropZoneProps {
  /** The droppable's id, unique on the board. */
  id: string;
  /**
   * The adapter's own payload, handed to the board's `readDrop` when a card
   * lands here; the board never looks inside it.
   */
  drop: Record<string, unknown>;
  /**
   * Solid for a zone that is one of the board's own things (a group, a
   * session), dashed for a holding area (an inbox, a waiting list).
   */
  edge: "solid" | "dashed";
  /**
   * A write on the zone itself: `saving` dims it, `deleting` dims it further.
   * Either way it takes no drop until the write settles.
   */
  state?: "idle" | "saving" | "deleting";
  /** Refuses drops while idle — a zone a card cannot go to right now. */
  dropDisabled?: boolean;
  children: ReactNode;
}

/** The droppable and the zone's edge, dimming and drop-highlight classes. */
function useDropZone({
  id,
  drop,
  edge,
  state = "idle",
  dropDisabled = false,
}: Omit<BoardDropZoneProps, "children">) {
  const refuses = dropDisabled || state !== "idle";
  const { setNodeRef, isOver } = useDroppable({
    id,
    data: drop,
    disabled: refuses,
  });
  const className = cn(
    edge === "dashed" && "border-dashed",
    "transition-colors",
    state === "deleting" && "opacity-40",
    state === "saving" && "opacity-60",
    isOver && !refuses && "ring-2 ring-act",
  );
  return { setNodeRef, className };
}

/**
 * One lane of the board: a card that is itself a drop zone. Its header and
 * body are the adapter's.
 *
 * A lane that holds a second place to drop — a lane's own waiting list, say —
 * nests a `BoardDropZone` inside its body for it.
 */
export function BoardLane({ children, ...zone }: BoardDropZoneProps) {
  const { setNodeRef, className } = useDropZone(zone);
  return (
    <Card ref={setNodeRef} className={className}>
      {children}
    </Card>
  );
}

/**
 * A further drop zone inside a lane, with a meaning of its own. Drawn as a
 * well rather than a card: it is a region of the lane, and the lane is the
 * card.
 */
export function BoardDropZone({ children, ...zone }: BoardDropZoneProps) {
  const { setNodeRef, className } = useDropZone(zone);
  return (
    <div
      ref={setNodeRef}
      className={cn("rounded-lg border border-border p-3", className)}
    >
      {children}
    </div>
  );
}
