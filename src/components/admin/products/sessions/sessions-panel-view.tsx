"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { CalendarRange, Trash2, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Board } from "@/components/admin/products/board/board";
import {
  BoardDragZone,
  useBoardDragging,
} from "@/components/admin/products/board/board-lane";
import type {
  BoardCardData,
  BoardDroppedCard,
  BoardMenu,
} from "@/components/admin/products/board/board-data";
import { boardCardOf } from "@/components/admin/products/groups/panel-rules";
import type {
  GroupStaffingActions,
  GroupVoice,
} from "@/components/admin/products/groups/group-staffing";
import { useTrialSessionWords } from "@/components/admin/products/trial-sessions";
import type { GamePlatform } from "@/lib/constants/game-platforms";
import type { GroupPending } from "@/services/groups/groups.queries";
import type {
  ProductSessionsBoard,
  SessionBoardSession,
} from "@/services/groups/groups.contracts";
import type { RobloxRenderMap } from "@/services/roblox/roblox.contracts";
import type { AppHref } from "@/lib/constants/routes";
import type { ProductGroupWithDetails } from "@/types";
import { SessionLane } from "./session-lane";
import { SessionStaffing } from "./session-staffing";
import {
  readSessionDrop,
  REMOVE_DROP,
  resolveSessionDrop,
  sessionCardSubjects,
  type SessionCardSubject,
  type SessionDrop,
} from "./sessions-rules";

/**
 * Everything the sessions board does, as callbacks its shell owns: the
 * bookings, and the staffing of the product's one group. The drags answer back:
 * a date's gates can refuse any of them, and the board says why rather than
 * letting the card snap home in silence.
 */
export interface SessionsPanelActions extends GroupStaffingActions {
  onMoveSeat: (seatId: string, toSessionDate: string) => Promise<void>;
  onPromote: (waitlistEntryId: string) => Promise<void>;
  /** Send a booking to the back of a date's line. */
  onDemoteSeat: (seatId: string, toSessionDate: string) => Promise<void>;
  /** Move a place in one date's line to the back of another's. */
  onMoveWaitlistEntry: (
    waitlistEntryId: string,
    toSessionDate: string,
  ) => Promise<void>;
  onRemoveSeat: (seatId: string) => void;
  onRemoveWaitlistEntry: (waitlistEntryId: string) => void;
  /** Ask the shell to open its participant picker. */
  onRequestAddParticipant: () => void;
  /** Offer a queued family the seat that opened; omitted, no Invite is drawn. */
  onSendSeatOffer?: (waitlistEntryId: string) => Promise<void>;
  /** Read the dates further on. */
  onShowLaterDates: () => void;
}

interface SessionsPanelViewProps {
  /** `undefined` is "not here yet"; a board with no sessions is a real state. */
  board: ProductSessionsBoard | undefined;
  /**
   * The product's one group, whose staff run every date. `undefined` only
   * while it is being read, which the shell reports as loading.
   */
  group: ProductGroupWithDetails | undefined;
  isLoading: boolean;
  /** Which cards have a write in flight — greys and disables them. */
  pending: GroupPending;
  /** Whether the header offers Add participant. */
  canAddParticipant: boolean;
  /** Whether the product opens a waitlist once a date is full. */
  waitlistEnabled: boolean;
  /** The product's own zone: a date's time is named when the viewer's differs. */
  productTimeZone: string;
  /** Whether a queued family can be offered a seat that opened. */
  offersSeats: boolean;
  /** The product's voice room, for the group's Join button. */
  voice: GroupVoice;
  /**
   * Where the group's own page lives, or `undefined` on a surface with no such
   * page to point at (a fixture-fed one, say).
   */
  groupHref?: (groupId: string) => AppHref;
  gamePlatform: GamePlatform | null;
  robloxRenders: RobloxRenderMap | undefined;
  actions: SessionsPanelActions;
  /** The shell's picker, rendered beside the drag tree, never inside it. */
  overlays?: ReactNode;
}

/** A menu action, held for its confirm. */
type Removing = {
  subject: SessionCardSubject;
  name: string;
  when: string;
};

/** A drag a date's gate refused, held to say why. */
type Refused = {
  kind: "move" | "promote" | "demote" | "moveEntry";
  name: string;
  reason: string;
};

/** The refusal dialog's title key for each drag. */
const REFUSED_TITLE = {
  move: "refused.moveTitle",
  promote: "refused.promoteTitle",
  demote: "refused.demoteTitle",
  moveEntry: "refused.moveEntryTitle",
} as const satisfies Record<Refused["kind"], string>;

/**
 * The header's own action: Add participant at rest, and while a card is
 * dragged the remove zone in its place. The swap is the drag's own doing, and
 * this is the one header node that follows the drag, so a pointer move
 * re-renders nothing else there. The zone is drawn on a product an admin
 * cannot add to as well: what is already on the board can still be removed.
 */
function HeaderAction({
  canAdd,
  onAdd,
}: {
  canAdd: boolean;
  onAdd: () => void;
}) {
  const t = useTranslations("admin.products.sessionsPanel");
  const dragging = useBoardDragging();
  return (
    <>
      <BoardDragZone
        id="session-remove"
        drop={REMOVE_DROP}
        icon={Trash2}
        label={t("removeZone")}
        tone="destructive"
      />
      {canAdd && !dragging && (
        <Button variant="outline" size="sm" onClick={onAdd}>
          <UserPlus className="mr-1 h-4 w-4" />
          {t("addParticipant")}
        </Button>
      )}
    </>
  );
}

/**
 * The sessions board, **presentational**: the adapter of the board for a
 * product that sells its seats one date at a time. A board in, intents out.
 *
 * One lane per upcoming date, soonest first: a past date ran as it was booked
 * and is nobody's to rearrange. Capacity is per date, so it sits in each
 * lane's header; the group's staff, its page and its voice room sit in a card
 * above the dates instead, since the same people run every date.
 */
export function SessionsPanelView({
  board,
  group,
  isLoading,
  pending,
  canAddParticipant,
  waitlistEnabled,
  productTimeZone,
  offersSeats,
  voice,
  groupHref,
  gamePlatform,
  robloxRenders,
  actions,
  overlays,
}: SessionsPanelViewProps) {
  const t = useTranslations("admin.products.sessionsPanel");
  const tSessions = useTranslations("admin.products.trialSessions");
  // The cap is only read for the picker's words; the lane reads its own.
  const words = useTrialSessionWords(productTimeZone, null);

  const [removing, setRemoving] = useState<Removing | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);

  const subjects = useMemo(() => sessionCardSubjects(board), [board]);
  const sessionsByDate = useMemo(
    () =>
      new Map<string, SessionBoardSession>(
        (board?.sessions ?? []).map((session) => [session.session_date, session]),
      ),
    [board],
  );
  const whenOf = useCallback(
    (sessionDate: string): string => {
      const session = sessionsByDate.get(sessionDate);
      return session === undefined
        ? sessionDate
        : words.when({ startsAt: new Date(session.starts_at) });
    },
    [sessionsByDate, words],
  );

  const overlayCard = useCallback(
    (cardId: string): BoardCardData | null => {
      for (const session of board?.sessions ?? []) {
        const seat = session.register.find((s) => s.seat_id === cardId);
        if (seat) return boardCardOf(seat, cardId, gamePlatform, robloxRenders);
        const entry = session.waitlist.find(
          (e) => e.waitlist_entry_id === cardId,
        );
        if (entry) return boardCardOf(entry, cardId, gamePlatform, robloxRenders);
      }
      return null;
    },
    [board, gamePlatform, robloxRenders],
  );

  const menu = useMemo<BoardMenu>(
    () => ({
      itemsFor: (cardId) => {
        const subject = subjects.get(cardId);
        if (!subject) return null;
        return subject.kind === "seat"
          ? [{ id: "cancelBooking", label: t("menu.cancelBooking"), disabledNote: null }]
          : [{ id: "removeEntry", label: t("menu.removeEntry"), disabledNote: null }];
      },
      onSelect: (cardId, _itemId, name) => {
        const subject = subjects.get(cardId);
        if (!subject) return;
        setRemoving({ subject, name, when: whenOf(subject.sessionDate) });
      },
    }),
    [subjects, t, whenOf],
  );

  const handleDrop = (card: BoardDroppedCard, drop: SessionDrop) => {
    // Every card came out of this board, so a miss is a drag that outlived the
    // read it started on — write nothing.
    const subject = subjects.get(card.id);
    if (!subject) return;
    const outcome = resolveSessionDrop(drop, subject);
    const refuse = (kind: Refused["kind"]) => (error: unknown) =>
      setRefused({
        kind,
        name: card.name,
        reason: error instanceof Error ? error.message : String(error),
      });
    switch (outcome.kind) {
      case "none":
        return;
      case "move":
        // No confirm: the lane's count shows where the date stands, an admin
        // may book past its cap, and the move is undone by moving back.
        actions
          .onMoveSeat(outcome.seatId, outcome.toSessionDate)
          .catch(refuse("move"));
        return;
      case "promote":
        actions.onPromote(outcome.waitlistEntryId).catch(refuse("promote"));
        return;
      case "demote":
        // No confirm, as a move has none: the gamer keeps a place in line,
        // and booking them back is a drag onto the lane.
        actions
          .onDemoteSeat(outcome.seatId, outcome.toSessionDate)
          .catch(refuse("demote"));
        return;
      case "moveEntry":
        actions
          .onMoveWaitlistEntry(outcome.waitlistEntryId, outcome.toSessionDate)
          .catch(refuse("moveEntry"));
        return;
      case "remove":
        // The same confirm the card's menu stages for its removal.
        setRemoving({
          subject: outcome.subject,
          name: card.name,
          when: whenOf(outcome.subject.sessionDate),
        });
        return;
    }
  };

  const busyCardIds = new Set<string>([...pending.moves, ...pending.removes]);
  const sessions = board?.sessions ?? [];

  return (
    <Board<SessionDrop>
      icon={CalendarRange}
      title={t("title")}
      subtitle={t("subtitle")}
      isLoading={isLoading}
      // The header holds only the board's own action, as the groups panel's
      // does; the group's staff, page and voice room are a card of their own
      // above the dates.
      summary={null}
      actions={
        <HeaderAction
          canAdd={canAddParticipant}
          onAdd={actions.onRequestAddParticipant}
        />
      }
      readDrop={readSessionDrop}
      onDrop={handleDrop}
      overlayCard={overlayCard}
      menu={menu}
      overlays={
        <>
          {overlays}

          {removing && (
            <ConfirmDialog
              open
              onOpenChange={(open) => {
                if (!open) setRemoving(null);
              }}
              title={
                removing.subject.kind === "seat"
                  ? t("cancelBooking.title", { name: removing.name })
                  : t("removeEntry.title", { name: removing.name })
              }
              description={
                removing.subject.kind === "seat"
                  ? t("cancelBooking.description", {
                      name: removing.name,
                      when: removing.when,
                    })
                  : t("removeEntry.description", {
                      name: removing.name,
                      when: removing.when,
                    })
              }
              confirmLabel={
                removing.subject.kind === "seat"
                  ? t("cancelBooking.confirm")
                  : t("removeEntry.confirm")
              }
              cancelLabel={
                removing.subject.kind === "seat"
                  ? t("cancelBooking.keep")
                  : undefined
              }
              onConfirm={() =>
                removing.subject.kind === "seat"
                  ? actions.onRemoveSeat(removing.subject.seatId)
                  : actions.onRemoveWaitlistEntry(
                      removing.subject.waitlistEntryId,
                    )
              }
            />
          )}

          {refused && (
            <Dialog open onOpenChange={(open) => !open && setRefused(null)}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>
                    {t(REFUSED_TITLE[refused.kind], { name: refused.name })}
                  </DialogTitle>
                  <DialogDescription>{refused.reason}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button onClick={() => setRefused(null)}>
                    {t("refused.acknowledge")}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
        </>
      }
    >
      {group !== undefined && (
        <SessionStaffing
          group={group}
          pending={pending}
          voice={voice}
          groupHref={groupHref}
          actions={actions}
        />
      )}

      {sessions.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {tSessions("none")}
          </CardContent>
        </Card>
      ) : (
        sessions.map((session) => (
          <SessionLane
            key={session.session_date}
            session={session}
            when={whenOf(session.session_date)}
            waitlistEnabled={waitlistEnabled}
            busyCardIds={busyCardIds}
            gamePlatform={gamePlatform}
            robloxRenders={robloxRenders}
            offersSeats={offersSeats}
            onSendSeatOffer={actions.onSendSeatOffer}
          />
        ))
      )}

      {/* Later dates join at the end of the run, so nothing the admin is
          looking at moves when they land. */}
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0"
        onClick={actions.onShowLaterDates}
      >
        {tSessions("showLaterDates")}
      </Button>
    </Board>
  );
}
