"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import {
  useAdminAddParticipantToProduct,
  useAdminRemoveSeat,
  useAdminRemoveWaitlistEntry,
  useDemoteDatedSeat,
  useGroupPending,
  useMoveDatedSeat,
  useMoveWaitlistEntry,
  useProductGroups,
  useProductSessionsBoard,
  usePromoteFromWaitlist,
  useSendSeatOffer,
} from "@/services/groups/groups.queries";
import { useSeatOfferSweepOnMount } from "@/services/enrollments/enrollments.queries";
import { useRobloxRenders } from "@/services/roblox/roblox.queries";
import { isNoChargeBillingMode } from "@/lib/constants/billing";
import { ROUTES } from "@/lib/constants/routes";
import type { ProductAudience } from "@/lib/products/product-audience";
import type { SessionRequirements } from "@/lib/products/session-requirements";
import { platformForTopic } from "@/lib/products/topics";
import type { BillingMode, ProductTopic, ProductType } from "@/types";
import { ParticipantPickerSheet } from "../participant-picker-sheet";
import type { GroupVoice } from "../groups/group-staffing";
import { canCompEnroll } from "../groups/panel-rules";
import { useGroupStaffing } from "../groups/use-group-staffing";
import { SessionsPanelView, type SessionsPanelActions } from "./sessions-panel-view";
import {
  bookedParticipantIds,
  sessionSeatCountsOf,
  sessionsRobloxIds,
  soleGroupOf,
  waitingParticipantDates,
} from "./sessions-rules";

/** How many weeks further each press of "Show later dates" reads the board. */
const LATER_DATES_STEP_WEEKS = 4;

interface SessionsPanelProps {
  productId: string;
  productType: ProductType;
  billingMode: BillingMode;
  topic: ProductTopic;
  /** Who the product may seat: the picker offers Add to them and nobody else. */
  audience: ProductAudience;
  /** The per-date cap the picker states beside each date, or null for none. */
  seatCount: number | null;
  /** The product's own zone: a date's time is named when the viewer's differs. */
  productTimeZone: string;
  waitlistEnabled: boolean;
  /** What the product requires of whoever runs it — the staff picker's gaps. */
  requirements: SessionRequirements;
  /** The product's voice room, for the group's Join button. */
  voice: GroupVoice;
}

/**
 * The **live** sessions board of a product that sells its seats one date at a
 * time: the board read, the writes, and the two pickers, and nothing about how
 * any of it looks — that is `SessionsPanelView`.
 *
 * Such a product has exactly one group, which the database creates with it and
 * the admin never manages: this board replaces the groups panel and carries
 * only that group's staffing, voice room and page, by design. It reads the
 * group for those alone: the database places every booking in it.
 */
export function SessionsPanel({
  productId,
  productType,
  billingMode,
  topic,
  audience,
  seatCount,
  productTimeZone,
  waitlistEnabled,
  requirements,
  voice,
}: SessionsPanelProps) {
  const t = useTranslations("admin.products.sessionsPanel.staff");
  const [weeksPastHorizon, setWeeksPastHorizon] = useState(0);
  const { data: board, isLoading: boardLoading } = useProductSessionsBoard(
    productId,
    true,
    weeksPastHorizon,
  );
  // Read beside the board and waited for with it, so the staffing card is
  // there when the board paints rather than arriving after it.
  const { data: groups } = useProductGroups(productId);
  const group = groups === undefined ? undefined : soleGroupOf(groups);
  const pending = useGroupPending(productId);

  const move = useMoveDatedSeat(productId);
  const promote = usePromoteFromWaitlist(productId);
  const demote = useDemoteDatedSeat(productId);
  const moveEntry = useMoveWaitlistEntry(productId);
  const removeSeat = useAdminRemoveSeat(productId);
  const removeWaitlistEntry = useAdminRemoveWaitlistEntry(productId);
  const sendSeatOffer = useSendSeatOffer(productId);
  const addParticipant = useAdminAddParticipantToProduct(productId);

  const staffing = useGroupStaffing({
    productId,
    snapshot: groups,
    requirements,
    pickerCopy: (seat) =>
      seat === "trainee"
        ? {
            title: t("addTraineeTitle"),
            description: t("addTraineeDescription"),
          }
        : { title: t("addGeduTitle"), description: t("addGeduDescription") },
  });

  // Opening the board is one of the observations that notice a seat offer has
  // run out — the same as the groups panel's.
  useSeatOfferSweepOnMount();

  const [pickerOpen, setPickerOpen] = useState(false);

  const gamePlatform = platformForTopic(topic);
  const robloxIds = useMemo(
    () => sessionsRobloxIds(board, gamePlatform),
    [board, gamePlatform],
  );
  const { data: robloxRenders } = useRobloxRenders(robloxIds, "head");

  const bookedIds = useMemo(() => bookedParticipantIds(board), [board]);
  const waitingFor = useMemo(() => waitingParticipantDates(board), [board]);
  const pickerSessions = useMemo(() => sessionSeatCountsOf(board), [board]);

  const actions: SessionsPanelActions = {
    ...staffing.actions,
    onMoveSeat: (seatId, sessionDate) =>
      move.mutateAsync({ seatId, sessionDate }),
    // No group named: the database places a dated seat in its product's one
    // group itself.
    onPromote: (waitlistEntryId) =>
      promote.mutateAsync({ waitlistEntryId, toGroupId: null }),
    onDemoteSeat: (seatId, sessionDate) =>
      demote.mutateAsync({ seatId, sessionDate }),
    onMoveWaitlistEntry: (waitlistEntryId, sessionDate) =>
      moveEntry.mutateAsync({ waitlistEntryId, sessionDate }),
    onRemoveSeat: (seatId) => removeSeat.mutate({ seatId }),
    onRemoveWaitlistEntry: (waitlistEntryId) =>
      removeWaitlistEntry.mutate({ waitlistEntryId }),
    onRequestAddParticipant: () => setPickerOpen(true),
    onSendSeatOffer: (waitlistEntryId) =>
      sendSeatOffer.mutateAsync({ waitlistEntryId }),
    onShowLaterDates: () =>
      setWeeksPastHorizon((weeks) => weeks + LATER_DATES_STEP_WEEKS),
  };

  return (
    <SessionsPanelView
      board={board}
      group={group}
      isLoading={boardLoading || group === undefined}
      pending={pending}
      canAddParticipant={canCompEnroll(productType, billingMode)}
      waitlistEnabled={waitlistEnabled}
      productTimeZone={productTimeZone}
      // Accepting a seat that costs nothing is honoured on the spot; a paid
      // one would need a checkout in the middle of the answer.
      offersSeats={isNoChargeBillingMode(billingMode)}
      voice={voice}
      groupHref={(id) => ROUTES.admin.productGroup(productType, productId, id)}
      gamePlatform={gamePlatform}
      robloxRenders={robloxRenders}
      actions={actions}
      overlays={
        <>
          <ParticipantPickerSheet
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            audience={audience}
            enrolledParticipantIds={bookedIds}
            trial={{
              productId,
              sessions: pickerSessions,
              seatCount,
              timeZone: productTimeZone,
              waitingFor,
            }}
            onAddParticipant={async (participantId, sessionDate) => {
              await addParticipant.mutateAsync({
                participantId,
                sessionDate: sessionDate ?? undefined,
              });
            }}
          />
          {staffing.overlays}
        </>
      }
    />
  );
}
