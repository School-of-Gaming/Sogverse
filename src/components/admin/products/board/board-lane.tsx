"use client";

import type { ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";

interface BoardLaneProps {
  /** The droppable's id, unique on the board. */
  id: string;
  /**
   * The adapter's own payload, handed to the board's `readDrop` when a card
   * lands here; the board never looks inside it.
   */
  drop: Record<string, unknown>;
  /**
   * Solid for a lane that is one of the board's own things (a group, a
   * session), dashed for a holding area (an inbox, a waiting list).
   */
  edge: "solid" | "dashed";
  /**
   * A write on the lane itself: `saving` dims it, `deleting` dims it further.
   * Either way it takes no drop until the write settles.
   */
  state?: "idle" | "saving" | "deleting";
  children: ReactNode;
}

/**
 * One lane of the board: a card that is itself a drop zone. Its header and
 * body are the adapter's.
 */
export function BoardLane({
  id,
  drop,
  edge,
  state = "idle",
  children,
}: BoardLaneProps) {
  const refuses = state !== "idle";
  const { setNodeRef, isOver } = useDroppable({
    id,
    data: drop,
    disabled: refuses,
  });
  return (
    <Card
      ref={setNodeRef}
      className={cn(
        edge === "dashed" && "border-dashed",
        "transition-colors",
        state === "deleting" && "opacity-40",
        state === "saving" && "opacity-60",
        isOver && !refuses && "ring-2 ring-act",
      )}
    >
      {children}
    </Card>
  );
}
