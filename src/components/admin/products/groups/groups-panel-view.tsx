"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Plus, UserPlus, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Board } from "@/components/admin/products/board/board";
import type {
  BoardCardData,
  BoardDroppedCard,
  BoardMenu,
} from "@/components/admin/products/board/board-data";
import { SeatCapacitySummary } from "@/components/admin/products/seat-capacity-summary";
import { BlockedMoveDialog } from "./blocked-move-dialog";
import { GroupColumn } from "./group-column";
import {
  boardCardOf,
  canCompEnroll,
  dragSubjectsFrom,
  isSubscriptionShaped,
  readDropData,
  resolveDrop,
  seatMenuItems,
  seatOfferAvailability,
  showUnassignedSection,
  type BlockedDropReason,
  type DragSubject,
  type DropData,
} from "./panel-rules";
import { UnassignedCard } from "./unassigned-card";
import { WaitlistCard } from "./waitlist-card";
import type { RobloxRenderMap } from "@/services/roblox/roblox.contracts";
import { platformForTopic } from "@/lib/products/topics";
import type { GroupPending } from "@/services/groups/groups.queries";
import type {
  BillingMode,
  GeduAssignmentRole,
  GroupSeatDetail,
  ProductGroupsSnapshot,
  ProductTopic,
  ProductType,
} from "@/types";
import type { AppHref } from "@/lib/constants/routes";
import type { ProductVoiceRoom } from "@/lib/products/voice-room";

/**
 * Everything the groups panel *does*, as callbacks the caller owns.
 *
 * The panel used to bind these to mutation hooks itself, which made it the one
 * page-sized component on the admin product surface that could not be fed a
 * fixture — and therefore the one that could not be looked at in a preview
 * scene. That is the separation-of-concerns smell the scene system exists to
 * catch, so the split is the fix rather than a workaround: the view resolves a
 * drag into an *intent* and says what it is, and whether that intent becomes an
 * RPC, a local `setState`, or nothing at all belongs to whoever mounted it.
 */
export interface GroupsPanelActions {
  onMoveSeat: (seatId: string, toGroupId: string | null) => void;
  onPromote: (waitlistEntryId: string, toGroupId: string | null) => void;
  onDemote: (seatId: string) => void;
  onRemoveSeat: (seatId: string) => void;
  onRemoveWaitlistEntry: (waitlistEntryId: string) => void;
  onRenameGroup: (groupId: string, name: string) => void;
  onDeleteGroup: (groupId: string) => void;
  onCreateGroup: (name: string) => void;
  onRemoveGedu: (groupId: string, geduId: string) => void;
  /**
   * Change one Gedu's pay class on one group — the pill's role select.
   *
   * Optional like the seat offer and the club switch below it: a shell with no
   * write behind it draws the role as a label rather than a control that does
   * nothing. It is an *add* on the service side, because the assignment writer
   * upserts on (group, gedu) and updates the role, which is why this is one
   * intent rather than a remove-and-re-add pair.
   */
  onSetGeduRole?: (
    groupId: string,
    geduId: string,
    role: GeduAssignmentRole,
  ) => void;
  /** Ask the shell to open its gedu picker for this group. */
  onRequestAddGedu: (groupId: string) => void;
  /** Ask the shell to open its gedu picker, in trainee mode, for this group. */
  onRequestAddTrainee: (groupId: string) => void;
  onRemoveTrainee: (groupId: string, geduId: string) => void;
  /** Ask the shell to open its participant picker. */
  onRequestAddParticipant: () => void;
  /**
   * Offer a queued family the seat that opened. Optional, unlike its
   * neighbours, because a shell with no mutation behind it should render the
   * waitlist's offer *states* without an Invite control rather than one that
   * does nothing. It answers back — see the card's own note on why this one
   * action needs an outcome.
   */
  onSendSeatOffer?: (waitlistEntryId: string) => Promise<void>;
  /**
   * Ask the shell to open its switch sheet for this seat. Optional like the
   * seat offer beside it, and for the same reason: a shell with no sheet behind
   * it should draw the chips without a control that does nothing — its seat
   * menus then carry no switch or move row.
   *
   * One request for both of the sheet's actions — the paid club switch and the
   * no-subscription move — because which one a seat gets is a fact of the seat (a
   * live subscription stands behind it or not), and the shell reads that fact
   * off the seat's row. It fires from the seat menu's Switch club and Move
   * rows, with the snapshot row of the seat whose menu was opened.
   */
  onRequestSwitchClub?: (seat: GroupSeatDetail) => void;
}

interface GroupsPanelViewProps {
  /**
   * The product's groups, inbox and waitlist. `undefined` is "not here yet" and
   * is what the loading skeleton renders from; an empty snapshot is a real,
   * different state and renders the empty card.
   */
  snapshot: ProductGroupsSnapshot | undefined;
  isLoading: boolean;
  /** Which rows have a write in flight — greys and disables them. */
  pending: GroupPending;
  /**
   * The seat whose club switch is committing, or null. It rides beside
   * `pending` rather than inside it because the write is not one of the panel's
   * own mutations — the shell's dialog owns it — but the chip has to read as
   * busy on exactly the same terms while money is moving.
   */
  switchingSeatId?: string | null;
  productType: ProductType;
  /**
   * How the product is paid for. Only ever read together with the type, and
   * only to answer one question: is this a subscription-shaped seat (a club that
   * charges monthly)? That decides whether an admin may comp-enroll, and it is
   * half of the promote refusal.
   */
  billingMode: BillingMode;
  /** What the product is about, and therefore which identity its chips carry. */
  topic: ProductTopic;
  seatCount: number | null;
  waitlistEnabled: boolean;
  voiceAvailable: boolean;
  /** How the product's sessions are joined, for the Join button. */
  voiceRoom: ProductVoiceRoom;
  voiceIsOpen: boolean;
  opensDate: string;
  opensTime: string;
  /** The shell's one batched Roblox lookup; undefined until (or unless) it lands. */
  robloxRenders?: RobloxRenderMap;
  /**
   * Where a group's own details page lives, given its id. Omitted on a shell
   * with no such page to point at, and each column then renders no link — the
   * board keeps working as a board.
   */
  groupHref?: (groupId: string) => AppHref;
  actions: GroupsPanelActions;
  /**
   * The shell's own overlays — the participant and gedu pickers.
   *
   * Rendered here as a **sibling of the DndContext**, never inside it: dnd-kit
   * re-renders subscribed children on every pointer move, and a heavy
   * always-mounted subtree under it tanks drag responsiveness. Taking them as a
   * slot is what lets the shell own the reference queries they need while this
   * component keeps deciding where in the tree they may sit.
   */
  overlays?: ReactNode;
}

// The drop payload reader and the rule deciding what a drop does live in
// ./panel-rules — pure, and tested there.


/**
 * The groups panel, **presentational**: a snapshot in, intents out.
 *
 * It is the groups adapter of the board: it decides which lanes the board
 * holds — the inbox, the columns, the waitlist — what a drop on each means,
 * what a seat's menu offers, and the refusal dialog and the removal confirm,
 * and nothing about where the data came from or what a confirmed action
 * writes. That is what makes it renderable from plain data: a snapshot and a
 * set of callbacks are the whole of its input, so any state it can be in can be
 * constructed rather than driven to. Today one shell mounts it — the live panel
 * beside it, which binds every action to its mutation hook — and a fixture-fed
 * one is left for whenever the design next needs iterating on.
 */
export function GroupsPanelView({
  snapshot,
  isLoading,
  pending,
  switchingSeatId,
  productType,
  billingMode,
  topic,
  seatCount,
  waitlistEnabled,
  voiceAvailable,
  voiceRoom,
  voiceIsOpen,
  opensDate,
  opensTime,
  robloxRenders,
  groupHref,
  actions,
  overlays,
}: GroupsPanelViewProps) {
  const t = useTranslations("admin.products.groupsPanel");
  const tMenu = useTranslations("admin.products.groupsPanel.seatMenu");

  // The chip pending removal-confirmation (its subject + name for the dialog
  // copy), or null when the confirm dialog is closed. The action only fires on
  // confirm.
  const [removing, setRemoving] = useState<{
    subject: DragSubject;
    name: string;
  } | null>(null);
  // A drop the panel refused, held only to explain itself. Nothing was written
  // when this is set — the dialog is acknowledge-only.
  const [blocked, setBlocked] = useState<{
    reason: BlockedDropReason;
    name: string;
  } | null>(null);

  // The type and the billing meet here and nowhere else in the panel: both the
  // add-gamer affordance and the promote refusal ask the same question of them
  // — is this seat one that only a Stripe subscription can create?
  const subscriptionShaped = isSubscriptionShaped(productType, billingMode);
  const canAddGamer = canCompEnroll(productType, billingMode);

  // Everything a drop needs to know about each chip — seat or waitlist entry,
  // where a seat sits and whether a live subscription stands behind it, whether
  // money ever arrived for an entry — read off the one snapshot.
  const dragSubjects = useMemo(() => dragSubjectsFrom(snapshot), [snapshot]);

  // Which identity every chip on this panel is about — one answer for the whole
  // product, from its topic. Most topics resolve to `null` and the chips simply
  // carry no identity row.
  const gamePlatform = platformForTopic(topic);

  // Seats taken = every seat live now (group members + unassigned).
  const activeCount = useMemo(() => {
    if (!snapshot) return 0;
    return (
      snapshot.groups.reduce((n, g) => n + g.members.length, 0) +
      snapshot.unassigned.length
    );
  }, [snapshot]);

  // The lifted copy of a chip is the same chip: same identity, resolved from
  // the same batch, so nothing about it changes as it leaves its lane.
  const overlayCard = useCallback(
    (chipId: string): BoardCardData | null => {
      if (!snapshot) return null;
      const seat =
        snapshot.unassigned.find((s) => s.seat_id === chipId) ??
        snapshot.groups
          .flatMap((g) => g.members)
          .find((m) => m.seat_id === chipId);
      if (seat) return boardCardOf(seat, chipId, gamePlatform, robloxRenders);
      const entry = snapshot.waitlist.find(
        (e) => e.waitlist_entry_id === chipId,
      );
      return entry
        ? boardCardOf(entry, chipId, gamePlatform, robloxRenders)
        : null;
    },
    [snapshot, gamePlatform, robloxRenders],
  );

  // Every chip's menu, decided off the same subjects a drop is resolved from,
  // so the menu and the drag cannot disagree about a seat. A row whose action
  // this shell has no flow behind is left out rather than drawn inert.
  const onRequestSwitchClub = actions.onRequestSwitchClub;
  const seatMenu = useMemo<BoardMenu>(
    () => ({
      itemsFor: (chipId) => {
        const subject = dragSubjects.get(chipId);
        if (!subject) return null;
        return seatMenuItems(subject)
          .filter(
            (item) =>
              item.action === "remove" || onRequestSwitchClub !== undefined,
          )
          .map((item) => ({
            id: item.action,
            label: tMenu(item.action),
            disabledNote:
              item.disabledReason === null
                ? null
                : tMenu(`disabled.${item.disabledReason}`),
          }));
      },
      onSelect: (chipId, itemId, firstName) => {
        const subject = dragSubjects.get(chipId);
        if (!subject) return;
        // The board hands back the id of a row this menu drew; narrow it to the
        // action it came from by looking it up among the subject's own items.
        const action = seatMenuItems(subject).find(
          (item) => item.action === itemId,
        )?.action;
        if (!action) return;
        switch (action) {
          case "switchClub":
          case "move":
            // Only a seat's menu carries these rows.
            if (subject.kind === "seat") onRequestSwitchClub?.(subject.row);
            return;
          case "remove":
            // Admin removal comes with no refund — confirm before acting.
            // Stash the chip's subject for the action and its name for the
            // dialog copy.
            setRemoving({ subject, name: firstName });
            return;
          default:
            action satisfies never;
        }
      },
    }),
    [dragSubjects, onRequestSwitchClub, tMenu],
  );

  const handleDrop = (card: BoardDroppedCard, dropData: DropData) => {
    // Every chip on screen came out of this snapshot, so a miss here means the
    // drag outlived the item it started on — write nothing.
    const subject = dragSubjects.get(card.id);
    if (!subject) return;

    const outcome = resolveDrop(dropData, subject, subscriptionShaped);

    switch (outcome.kind) {
      case "none":
        return;
      case "blocked":
        // The money says no. Nothing is written; the dialog explains the manual
        // path and the chip snaps back to where it was.
        setBlocked({ reason: outcome.reason, name: card.name });
        return;
      case "demote":
        actions.onDemote(outcome.seatId);
        return;
      case "promote":
        // Give them a seat. No confirm: the header's seat count already shows
        // the admin where capacity stands (over-capacity included), and the
        // action is reversible.
        actions.onPromote(outcome.waitlistEntryId, outcome.toGroupId);
        return;
      case "move":
        actions.onMoveSeat(outcome.seatId, outcome.toGroupId);
        return;
    }
  };

  const handleAddGroup = () => {
    // Default name: "Group A", "Group B", … indexed by the current group count
    // (which includes any optimistic cards already on screen).
    const liveCount = snapshot?.groups.length ?? 0;
    const letter = String.fromCharCode(65 + liveCount);
    actions.onCreateGroup(t("group.defaultName", { letter }));
  };

  const groups = snapshot?.groups ?? [];
  const unassigned = snapshot?.unassigned ?? [];
  const waitlist = snapshot?.waitlist ?? [];
  const hasGroups = groups.length > 0;

  // Greyed/undraggable chips: an in-flight move/promote/demote OR removal.
  // An in-flight seat offer is deliberately NOT here: it moves nobody, and
  // greying a chip would say the person was going somewhere. The row's own
  // Invite button carries that action's committed state instead.
  // A committing club switch joins them: the seat is about to leave this
  // product entirely, and a chip an admin can still drag while its subscription
  // is being repriced is a second write racing the first.
  const busyChipIds = new Set<string>([...pending.moves, ...pending.removes]);
  if (switchingSeatId) busyChipIds.add(switchingSeatId);

  // Whether the inbox card is drawn at all. On a product where every arriving
  // seat is written straight into its only group, an empty inbox is a box
  // nothing can land in, so it is simply not there — the rule is said by the
  // absence rather than by a caption. Anyone actually waiting brings it back.
  //
  // Read from the snapshot itself rather than from the `groups` fallback above:
  // with no snapshot (the query errored) an empty list is the absence of an
  // answer, not "this product has no groups", so the card is drawn and the
  // panel's own error/empty state is what the admin reads.
  //
  // The two inputs that can HIDE the card — the group count and the inbox count
  // — both come out of the one snapshot this render drew, so they cannot
  // disagree with each other and the first paint is already right. `billingMode`
  // is a prop off the product row, a *separate* cache entry that may be stale
  // relative to the snapshot, but it can never hide anything by itself: the
  // inbox count is consulted first. A stale "paid" only draws a card that did
  // not need drawing, which is harmless; a stale "free" cannot hide rows the
  // database really left unassigned, because those rows are in this snapshot
  // and their presence short-circuits to true before billing is read at all.
  // A row's own presence outranks the billing half, in every staleness
  // direction.
  const showUnassigned = snapshot
    ? showUnassignedSection(
        billingMode,
        snapshot.groups,
        snapshot.unassigned.length,
      )
    : true;

  // Whether this product can offer a queued family the seat that opened. Both
  // halves of the question are already on this side — the billing prop, and the
  // group count the board is drawn from — so the waitlist card is handed the
  // answer rather than the inputs.
  const seatOffers = seatOfferAvailability(billingMode, groups.length);

  return (
    <Board
      icon={Users}
      title={t("title")}
      subtitle={t("subtitle")}
      isLoading={isLoading}
      // Capacity context, fed from the live snapshot's active count. Nothing
      // here arrives after first paint: the cap is a prop off the product row
      // and the count comes from the same snapshot the board is drawn from. An
      // uncapped product draws no summary at all, for good.
      summary={
        seatCount === null ? null : (
          <SeatCapacitySummary
            taken={activeCount}
            limit={seatCount}
            waitlistEnabled={waitlistEnabled}
          />
        )
      }
      actions={
        // Neither action is affirmative — they are two independent additions,
        // not the two answers to one question — so the Button Order rule does
        // not reorder them. Add participant is absent on a product an admin
        // cannot comp a seat onto (one only a Stripe subscription can create).
        <>
          {canAddGamer && (
            <Button
              variant="outline"
              size="sm"
              onClick={actions.onRequestAddParticipant}
            >
              <UserPlus className="mr-1 h-4 w-4" />
              {t("unassigned.addParticipant")}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={handleAddGroup}
            disabled={pending.creating}
          >
            <Plus className="mr-1 h-4 w-4" />
            {t("addGroup")}
          </Button>
        </>
      }
      readDrop={readDropData}
      onDrop={handleDrop}
      overlayCard={overlayCard}
      menu={seatMenu}
      overlays={
        <>
          {/* The shell's pickers. */}
          {overlays}

          {removing && (
            <ConfirmDialog
              open
              onOpenChange={(open) => {
                if (!open) setRemoving(null);
              }}
              title={t("removeParticipant.confirmTitle", { name: removing.name })}
              description={t("removeParticipant.confirmDescription", {
                name: removing.name,
              })}
              confirmLabel={t("removeParticipant.confirmCta")}
              onConfirm={() =>
                removing.subject.kind === "seat"
                  ? actions.onRemoveSeat(removing.subject.seatId)
                  : actions.onRemoveWaitlistEntry(
                      removing.subject.waitlistEntryId,
                    )
              }
            >
              <Alert variant="destructive">
                <AlertDescription>
                  {t("removeParticipant.noRefundWarning")}
                </AlertDescription>
              </Alert>
            </ConfirmDialog>
          )}

          {blocked && (
            <BlockedMoveDialog
              reason={blocked.reason}
              gamerName={blocked.name}
              onClose={() => setBlocked(null)}
            />
          )}
        </>
      }
    >
      {/* Hidden only on a product that auto-places into its single group with
          nobody waiting — which also removes the inbox drop target there,
          deliberately: a member dragged off a column has the other columns
          (and the waitlist, where one is open) and nowhere else, and
          resolveDrop is never asked about a target that isn't mounted. To park
          a gamer on such a product an admin adds a second group (the card
          reappears), drags them into the card, and deletes the extra group —
          the card then stays, because it is no longer empty.

          The card sits ABOVE the group columns, so mounting or unmounting it
          moves the whole board, and it does so at two moments: at drop time,
          when the optimistic move of the last inbox chip unmounts the card in
          the same commit; and at settle time, when a group delete or a
          participant removal refetches and pulls the board up. Both are the
          direct result of the admin's own action, which the layout rules
          permit, and the jump is deliberately left unanimated. The honest
          edge: with refetch-on-focus, another admin seating the last inbox row
          makes the card vanish on this admin's next window focus. That is the
          same class as the chip reordering this panel already does on
          refocus, and is accepted on the same terms. */}
      {showUnassigned && (
        <UnassignedCard
          seats={unassigned}
          pendingChipIds={busyChipIds}
          gamePlatform={gamePlatform}
          robloxRenders={robloxRenders}
        />
      )}

      {hasGroups ? (
        groups.map((g) => (
          <GroupColumn
            key={g.id}
            group={g}
            pending={pending}
            busyChipIds={busyChipIds}
            gamePlatform={gamePlatform}
            robloxRenders={robloxRenders}
            voiceAvailable={voiceAvailable}
            voiceRoom={voiceRoom}
            voiceIsOpen={voiceIsOpen}
            opensDate={opensDate}
            opensTime={opensTime}
            groupHref={groupHref}
            onRename={actions.onRenameGroup}
            onDelete={actions.onDeleteGroup}
            onAddGedu={actions.onRequestAddGedu}
            onRemoveGedu={actions.onRemoveGedu}
            onSetGeduRole={actions.onSetGeduRole}
            onAddTrainee={actions.onRequestAddTrainee}
            onRemoveTrainee={actions.onRemoveTrainee}
          />
        ))
      ) : (
        <Card className="border-dashed">
          <CardContent className="py-8 text-center">
            <p className="text-sm font-medium">{t("empty.title")}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("empty.description")}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-4"
              onClick={handleAddGroup}
              disabled={pending.creating}
            >
              <Plus className="mr-1 h-4 w-4" />
              {t("empty.addFirst")}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Waitlist — rendered for any product that opens one, whatever its
          type or billing. Gating on the capability rather than the type keeps
          a product with the waitlist toggle off from exposing a drop target
          that would demote actives onto a waitlist it doesn't offer. */}
      {waitlistEnabled && (
        <WaitlistCard
          entries={waitlist}
          pendingChipIds={busyChipIds}
          gamePlatform={gamePlatform}
          robloxRenders={robloxRenders}
          seatOffers={seatOffers}
          onSendSeatOffer={actions.onSendSeatOffer}
        />
      )}
    </Board>
  );
}
