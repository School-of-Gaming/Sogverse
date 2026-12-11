"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { CalendarRange, Hourglass, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Board } from "@/components/admin/products/board/board";
import { RefusedDropDialog } from "@/components/admin/products/board/refused-drop-dialog";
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
  cancelledDatesOf,
  dragSubjectsFrom,
  readDropData,
  resolveDrop,
  seatMenuItems,
  type DragSubject,
  type DropAction,
  type DropData,
} from "./sessions-rules";

/**
 * Everything the sessions board does, as callbacks its shell owns: the
 * bookings, and the staffing of the product's one group. The writes a drag or
 * the menu starts answer back: a date's gates can refuse any of them, and the
 * board says why rather than letting the card snap home in silence.
 */
export interface SessionsPanelActions extends GroupStaffingActions {
  onMoveSeat: (seatId: string, toSessionDate: string) => Promise<void>;
  /** Book a place in line onto a date: its own date's, or another's. */
  onPromote: (waitlistEntryId: string, toSessionDate: string) => Promise<void>;
  /** Send a booking to the back of a date's line. */
  onDemoteSeat: (seatId: string, toSessionDate: string) => Promise<void>;
  /** Move a place in one date's line to the back of another's. */
  onMoveWaitlistEntry: (
    waitlistEntryId: string,
    toSessionDate: string,
  ) => Promise<void>;
  onRemoveSeat: (seatId: string) => void;
  onRemoveWaitlistEntry: (waitlistEntryId: string) => void;
  /** Ask the shell to open its participant picker, booking. */
  onRequestAddParticipant: () => void;
  /** Ask the shell to open its participant picker, putting gamers in line. */
  onRequestAddToWaitlist: () => void;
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
  /**
   * Whether the product opens a waitlist: the header's Add to waitlist, a
   * booking's Move to waitlist, and the seat bar's copy.
   */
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
  /** The shell's pickers, rendered beside the drag tree, never inside it. */
  overlays?: ReactNode;
}

/** A removal from the menu, held for its confirm. */
type Removing = {
  subject: DragSubject;
  name: string;
  when: string;
};

/** A write the board or the database refused, held to say why. */
type Refused = {
  kind: DropAction["kind"];
  name: string;
  reason: string;
};

/** The refusal dialog's title key for each write. */
const REFUSED_TITLE = {
  move: "refused.moveTitle",
  promote: "refused.promoteTitle",
  demote: "refused.demoteTitle",
  moveEntry: "refused.moveEntryTitle",
} as const satisfies Record<Refused["kind"], string>;

/**
 * The sessions board, **presentational**: the adapter of the board for a
 * product that sells its seats one date at a time. A board in, intents out.
 *
 * It works as the groups panel does — a card's menu for what happens to it in
 * place, a drag for moving it, and one refusal dialog for a drop that moves
 * nothing — with dates where the groups panel has groups.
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
  const tMenu = useTranslations("admin.products.sessionsPanel.seatMenu");
  const tSessions = useTranslations("admin.products.trialSessions");
  // The cap is only read for the dialogs' words; the lane reads its own.
  const words = useTrialSessionWords(productTimeZone, null);

  const [removing, setRemoving] = useState<Removing | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);

  const subjects = useMemo(() => dragSubjectsFrom(board), [board]);
  const cancelledDates = useMemo(() => cancelledDatesOf(board), [board]);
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

  // The writes a drag or the menu starts. A refusal from a date's gates comes
  // back as the route's sentence, and the dialog says it.
  const refuse = useCallback(
    (kind: Refused["kind"], name: string) =>
      (error: unknown): void =>
        setRefused({
          kind,
          name,
          reason: error instanceof Error ? error.message : String(error),
        }),
    [],
  );

  // Every card's menu, decided off the same subjects a drop is resolved from,
  // so the menu and the drag cannot disagree about a card.
  const onDemoteSeat = actions.onDemoteSeat;
  const menu = useMemo<BoardMenu>(
    () => ({
      itemsFor: (cardId) => {
        const subject = subjects.get(cardId);
        if (!subject) return null;
        return seatMenuItems(subject, waitlistEnabled).map((action) => ({
          id: action,
          label: tMenu(action),
          disabledNote: null,
        }));
      },
      onSelect: (cardId, itemId, name) => {
        const subject = subjects.get(cardId);
        if (!subject) return;
        // The board hands back the id of a row this menu drew; narrow it to
        // the action it came from by looking it up among the subject's own.
        const action = seatMenuItems(subject, waitlistEnabled).find(
          (item) => item === itemId,
        );
        if (!action) return;
        switch (action) {
          case "demote":
            // No confirm, as the drag onto a line has none: the gamer keeps a
            // place, and booking them back is a drag onto the lane.
            if (subject.kind === "seat") {
              onDemoteSeat(subject.seatId, subject.sessionDate).catch(
                refuse("demote", name),
              );
            }
            return;
          case "removeSeat":
          case "removeEntry":
            setRemoving({ subject, name, when: whenOf(subject.sessionDate) });
            return;
          default:
            action satisfies never;
        }
      },
    }),
    [subjects, waitlistEnabled, tMenu, onDemoteSeat, refuse, whenOf],
  );

  // A drop the zone it landed on refused only ever explains, and never writes,
  // whatever the drop would have asked for: the zone has already said no. The
  // same rule names why where it can — a cancelled date — and any other
  // refusal is said in general terms.
  const handleRefusedDrop = (card: BoardDroppedCard, drop: DropData) => {
    const subject = subjects.get(card.id);
    if (!subject) return;
    const outcome = resolveDrop(drop, subject, cancelledDates);
    switch (outcome.kind) {
      case "none":
        // Let go where it started: nothing was asked, so nothing was refused.
        return;
      case "blocked":
        setRefused({
          kind: outcome.attempted,
          name: card.name,
          reason: t(`refused.${outcome.reason}`),
        });
        return;
      default:
        setRefused({
          kind: outcome.kind,
          name: card.name,
          reason: t("refused.notNow"),
        });
    }
  };

  // Every drop a zone took, each to its write.
  const handleDrop = (card: BoardDroppedCard, drop: DropData) => {
    // Every card came out of this board, so a miss is a drag that outlived the
    // read it started on — write nothing.
    const subject = subjects.get(card.id);
    if (!subject) return;
    const outcome = resolveDrop(drop, subject, cancelledDates);
    switch (outcome.kind) {
      case "none":
        return;
      case "blocked":
        setRefused({
          kind: outcome.attempted,
          name: card.name,
          reason: t(`refused.${outcome.reason}`),
        });
        return;
      case "move":
        // No confirm: the lane's count shows where the date stands, an admin
        // may book past its cap, and the move is undone by moving back.
        actions
          .onMoveSeat(outcome.seatId, outcome.toSessionDate)
          .catch(refuse("move", card.name));
        return;
      case "promote":
        actions
          .onPromote(outcome.waitlistEntryId, outcome.toSessionDate)
          .catch(refuse("promote", card.name));
        return;
      case "demote":
        actions
          .onDemoteSeat(outcome.seatId, outcome.toSessionDate)
          .catch(refuse("demote", card.name));
        return;
      case "moveEntry":
        actions
          .onMoveWaitlistEntry(outcome.waitlistEntryId, outcome.toSessionDate)
          .catch(refuse("moveEntry", card.name));
        return;
    }
  };

  const busyCardIds = new Set<string>([...pending.moves, ...pending.removes]);
  const sessions = board?.sessions ?? [];

  return (
    <Board<DropData>
      icon={CalendarRange}
      title={t("title")}
      subtitle={t("subtitle")}
      isLoading={isLoading}
      // The header holds only the board's own actions, as the groups panel's
      // does; the group's staff, page and voice room are a card of their own
      // above the dates.
      summary={null}
      actions={
        // Two independent additions rather than two answers to one question,
        // so the Button Order rule does not reorder them: Add participant, the
        // board's main one, ends the row.
        <>
          {waitlistEnabled && (
            <Button
              variant="outline"
              size="sm"
              onClick={actions.onRequestAddToWaitlist}
            >
              <Hourglass className="mr-1 h-4 w-4" />
              {t("addToWaitlist")}
            </Button>
          )}
          {canAddParticipant && (
            <Button
              variant="outline"
              size="sm"
              onClick={actions.onRequestAddParticipant}
            >
              <UserPlus className="mr-1 h-4 w-4" />
              {t("addParticipant")}
            </Button>
          )}
        </>
      }
      readDrop={readDropData}
      onDrop={handleDrop}
      onRefusedDrop={handleRefusedDrop}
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
                  ? t("removeParticipant.seatTitle", { name: removing.name })
                  : t("removeParticipant.entryTitle", { name: removing.name })
              }
              description={
                removing.subject.kind === "seat"
                  ? t("removeParticipant.seatDescription", {
                      name: removing.name,
                      when: removing.when,
                    })
                  : t("removeParticipant.entryDescription", {
                      name: removing.name,
                      when: removing.when,
                    })
              }
              confirmLabel={t("removeParticipant.confirmCta")}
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
            <RefusedDropDialog
              title={t(REFUSED_TITLE[refused.kind], { name: refused.name })}
              description={refused.reason}
              onClose={() => setRefused(null)}
            />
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
