"use client";

import { useMemo, type ReactNode } from "react";
import { Heading } from "@sog/ui";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDndContext,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { BoardCard } from "./board-card";
import { innermostCollision } from "./board-collision";
import {
  dropRefused,
  readCardDragData,
  type BoardCardData,
  type BoardDroppedCard,
  type BoardMenu,
} from "./board-data";
import { BoardMenuContext } from "./board-menu";

interface BoardProps<TDrop> {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  /** The skeleton in place of the whole board: the title and two bars. */
  isLoading: boolean;
  /**
   * What the header row says before the actions — a capacity bar, say — with
   * its own sizing. Null draws nothing there, and the actions keep their place
   * at the end of the row.
   */
  summary: ReactNode | null;
  /** The header's buttons, right-packed at the end of the summary's row. */
  actions: ReactNode;
  /** What a lane's drop payload means, or null for one this board ignores. */
  readDrop: (data: unknown) => TDrop | null;
  onDrop: (card: BoardDroppedCard, drop: TDrop) => void;
  /**
   * A card let go over a zone that refuses it, handed over so the adapter can
   * say why. Omitted, such a drop does nothing.
   */
  onRefusedDrop?: (card: BoardDroppedCard, drop: TDrop) => void;
  /** The card a drag lifted, for the copy that follows the pointer. */
  overlayCard: (cardId: string) => BoardCardData | null;
  /** Every card's menu; null makes every card a plain handle. */
  menu: BoardMenu | null;
  /**
   * The adapter's sheets, confirms and refusals.
   *
   * Rendered as a **sibling of the DndContext**, never inside it: dnd-kit
   * re-renders subscribed children on every pointer move, and a heavy
   * always-mounted subtree under it tanks drag responsiveness.
   */
  overlays?: ReactNode;
  /** The lanes, in order, and whatever stands in for them when there are none. */
  children: ReactNode;
}

/**
 * A drag-and-drop board: lanes of people, each a card that is dragged between
 * lanes and pressed for its menu.
 *
 * It owns the drag — the five-pixel activation that tells a drag from a press,
 * the lifted copy, and reading a drop into the adapter's terms — the header
 * and the skeleton. Everything about what is on it is the adapter's: which
 * lanes exist, what a drop on one means, which actions a card offers and what
 * refuses or confirms them.
 */
export function Board<TDrop>({
  icon: Icon,
  title,
  subtitle,
  isLoading,
  summary,
  actions,
  readDrop,
  onDrop,
  onRefusedDrop,
  overlayCard,
  menu,
  overlays,
  children,
}: BoardProps<TDrop>) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { over, active } = event;
    if (!over) return;
    const card = readCardDragData(active.data.current);
    const drop = readDrop(over.data.current);
    if (!card || drop === null) return;
    // A zone that refuses is still the zone the card was let go over, and the
    // drop ends there: handing it to the lane around it would perform the
    // lane's action for a card aimed somewhere else. It goes to the adapter as
    // refused, for the adapter to say why.
    if (dropRefused(over.data.current)) {
      onRefusedDrop?.(card, drop);
      return;
    }
    onDrop(card, drop);
  };

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Icon className="h-5 w-5 text-muted-foreground" />
            <Heading level={2} step="card-title">{title}</Heading>
          </div>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            <div className="h-20 animate-pulse rounded-lg bg-lifted" />
            <div className="h-20 animate-pulse rounded-lg bg-lifted" />
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="@container space-y-3">
      <DndContext
        sensors={sensors}
        collisionDetection={innermostCollision}
        onDragEnd={handleDragEnd}
      >
      <BoardMenuContext.Provider value={menu}>
        {/* With a summary, the title has a row of its own, and under it a row
            holds the summary on the left and the actions right-packed at the
            end. The summary sizes itself, growing into the free width; when
            the board cannot fit it and the actions side by side, the actions
            wrap onto a line of their own beneath it, still right-packed,
            rather than squeezing it. With no summary that second row would
            hold the actions alone, so they sit on the title's row instead,
            right-packed, and it is the subtitle that wraps when the row is
            tight: the actions never drop beneath it. Sized by the board's own
            width (`@container` above), since it shares the page with a
            reference column on wide screens.

            Nothing in the row arrives after first paint: while the adapter's
            data loads the whole board is the skeleton card instead. */}
        {summary === null ? (
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <BoardTitle Icon={Icon} title={title} subtitle={subtitle} />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {actions}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <BoardTitle Icon={Icon} title={title} subtitle={subtitle} />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {summary}
              {/* The actions are one right-packed group (`ml-auto`), so
                  whether the summary is there moves none of them. */}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {actions}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-3">{children}</div>

        <DragOverlay>
          {/* The lifted copy of a card draws no `⋯` and opens no menu. */}
          <BoardMenuContext.Provider value={null}>
            <LiftedCard overlayCard={overlayCard} />
          </BoardMenuContext.Provider>
        </DragOverlay>
      </BoardMenuContext.Provider>
      </DndContext>

      {overlays}
    </div>
  );
}

// The board's heading: its icon and title, and the subtitle under them.
function BoardTitle({
  Icon,
  title,
  subtitle,
}: {
  Icon: LucideIcon;
  title: string;
  subtitle: string;
}) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <Icon className="h-5 w-5 text-muted-foreground" />
        <Heading level={2} step="card-title">{title}</Heading>
      </div>
      <p className="text-sm text-muted-foreground">{subtitle}</p>
    </div>
  );
}

// The card in the floating overlay during a drag. Reads `active` from dnd-kit
// context rather than taking it as a prop, which would re-render the whole
// board on every pointer move.
function LiftedCard({
  overlayCard,
}: {
  overlayCard: (cardId: string) => BoardCardData | null;
}) {
  const { active } = useDndContext();

  const card = useMemo(() => {
    if (!active) return null;
    const dragged = readCardDragData(active.data.current);
    return dragged === null ? null : overlayCard(dragged.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on active?.id rather than the `active` object, whose reference changes on every pointer move
  }, [active?.id, overlayCard]);

  if (card === null) return null;

  // `drag-ghost` (globals.css) makes the lifted card read as grabbing — it's the
  // element under the pointer mid-drag, and overrides the card's own grab.
  return (
    <div className="drag-ghost">
      <BoardCard card={card} busy={false} />
    </div>
  );
}
