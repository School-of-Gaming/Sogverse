"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useDndContext, useDroppable } from "@dnd-kit/core";
import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { boardDropData } from "./board-data";

/**
 * Whether the lane around a zone takes drops right now. A zone inside a lane
 * that refuses refuses too: a busy lane is busy all the way down.
 */
const BoardLaneContext = createContext<{ refuses: boolean }>({
  refuses: false,
});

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
  /**
   * The lane takes no drop for a reason of its own — a session nobody runs —
   * while looking as it does. Its zones refuse with it.
   */
  refuses?: boolean;
  children: ReactNode;
}

/**
 * One lane of the board: a card that is itself a drop zone. Its header and
 * body are the adapter's, and may hold zones of their own (`BoardZone`).
 */
export function BoardLane({
  id,
  drop,
  edge,
  state = "idle",
  refuses: refusesOwn = false,
  children,
}: BoardLaneProps) {
  const refuses = refusesOwn || state !== "idle";
  const context = useMemo(() => ({ refuses }), [refuses]);
  // Never `disabled`: see `boardDropData`.
  const { setNodeRef, isOver } = useDroppable({
    id,
    data: boardDropData(drop, refuses),
  });
  return (
    <BoardLaneContext.Provider value={context}>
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
    </BoardLaneContext.Provider>
  );
}

interface BoardZoneProps {
  /** The droppable's id, unique on the board. */
  id: string;
  /** The adapter's payload, read by the board's `readDrop` like a lane's. */
  drop: Record<string, unknown>;
  /** The zone takes no drop of its own accord, whatever its lane does. */
  refuses?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * A drop zone inside a lane — a date's waitlist inside the date. The board's
 * collision detection hands a drop over it to the zone rather than to the lane
 * around it, so a zone that refuses swallows the drop instead of passing it
 * out to the lane. It refuses whenever its lane does, and wears the drop ring
 * only when it would take the card.
 */
export function BoardZone({
  id,
  drop,
  refuses: refusesOwn = false,
  className,
  children,
}: BoardZoneProps) {
  const lane = useContext(BoardLaneContext);
  const refuses = refusesOwn || lane.refuses;
  const { setNodeRef, isOver } = useDroppable({
    id,
    data: boardDropData(drop, refuses),
  });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-lg transition-colors",
        isOver && !refuses && "ring-2 ring-act",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Whether a card is being dragged on the board around the caller. */
export function useBoardDragging(): boolean {
  return useDndContext().active !== null;
}

interface BoardDragZoneProps {
  /** The droppable's id, unique on the board. */
  id: string;
  /** The adapter's payload, read by the board's `readDrop` like a lane's. */
  drop: Record<string, unknown>;
  icon: LucideIcon;
  label: string;
  /** `destructive` for a zone that takes the card away. */
  tone?: "default" | "destructive";
}

/**
 * A drop zone drawn only while a card is dragged — the remove zone in the
 * board's header, an empty date's line inside its lane. Every target a drag
 * reveals is this one shape, a dashed outline with an icon and a label, so
 * they read as one kind of thing. Drawn because the admin picked a card up, it
 * moves what sits after it, which the drag itself asked for.
 *
 * It stays registered when it draws nothing, so dnd-kit already knows it when
 * a drag begins; with no element it has no rectangle and catches no drop.
 * Inside a lane it refuses whenever the lane does, as a `BoardZone` does, and
 * a refusing one is not drawn at all: a target that takes nothing is nothing
 * to reveal.
 */
export function BoardDragZone({
  id,
  drop,
  icon: Icon,
  label,
  tone = "default",
}: BoardDragZoneProps) {
  const dragging = useBoardDragging();
  const lane = useContext(BoardLaneContext);
  const { setNodeRef, isOver } = useDroppable({
    id,
    data: boardDropData(drop, lane.refuses),
  });
  if (!dragging || lane.refuses) return null;
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex items-center gap-1.5 rounded-md border border-dashed border-border px-3 py-1.5 text-sm font-medium transition-colors",
        tone === "destructive" ? "text-destructive" : "text-muted-foreground",
        isOver && "ring-2 ring-act",
      )}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {label}
    </div>
  );
}
