"use client";

import { useMemo, useState } from "react";
import {
  useAdminAddParticipantToProduct,
  useAdminRemoveSeat,
  useAdminRemoveWaitlistEntry,
  useGroupPending,
  useMoveDatedSeat,
  useProductGroups,
  useProductSessionsBoard,
  usePromoteFromWaitlist,
  useSendSeatOffer,
} from "@/services/groups/groups.queries";
import { useSeatOfferSweepOnMount } from "@/services/enrollments/enrollments.queries";
import { useRobloxRenders } from "@/services/roblox/roblox.queries";
import type { ProductAudience } from "@/lib/products/product-audience";
import { platformForTopic } from "@/lib/products/topics";
import type { BillingMode, ProductTopic, ProductType } from "@/types";
import { ParticipantPickerSheet } from "../participant-picker-sheet";
import {
  autoPlacesIntoSingleGroup,
  canCompEnroll,
  seatOfferAvailability,
} from "../groups/panel-rules";
import { SessionsPanelView, type SessionsPanelActions } from "./sessions-panel-view";
import {
  bookedParticipantIds,
  sessionSeatCountsOf,
  sessionsRobloxIds,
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
}

/**
 * The **live** sessions board of a product that sells its seats one date at a
 * time: the board read, the writes, and the participant picker, and nothing
 * about how any of it looks — that is `SessionsPanelView`.
 *
 * It reads the product's groups too, for one question the dates cannot answer:
 * whether the product has exactly one group, which decides both where a
 * promoted booking is placed (there, as an enrolment would place it) and
 * whether a queued family can be offered a seat.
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
}: SessionsPanelProps) {
  const [weeksPastHorizon, setWeeksPastHorizon] = useState(0);
  const { data: board, isLoading: boardLoading } = useProductSessionsBoard(
    productId,
    true,
    weeksPastHorizon,
  );
  // Read beside the board and waited for with it, so a row's Invite is
  // decided before the board paints rather than arriving after it.
  const { data: groups, isLoading: groupsLoading } = useProductGroups(productId);
  const pending = useGroupPending(productId);

  const move = useMoveDatedSeat(productId);
  const promote = usePromoteFromWaitlist(productId);
  const removeSeat = useAdminRemoveSeat(productId);
  const removeWaitlistEntry = useAdminRemoveWaitlistEntry(productId);
  const sendSeatOffer = useSendSeatOffer(productId);
  const addParticipant = useAdminAddParticipantToProduct(productId);

  // Opening the board is one of the observations that notice a seat offer has
  // run out — the same as the groups panel's.
  useSeatOfferSweepOnMount();

  const [pickerOpen, setPickerOpen] = useState(false);

  const groupCount = groups?.groups.length ?? 0;
  const soleGroupId =
    groups !== undefined && autoPlacesIntoSingleGroup(billingMode, groupCount)
      ? groups.groups[0].id
      : null;

  const gamePlatform = platformForTopic(topic);
  const robloxIds = useMemo(
    () => sessionsRobloxIds(board, gamePlatform),
    [board, gamePlatform],
  );
  const { data: robloxRenders } = useRobloxRenders(robloxIds, "head");

  const bookedIds = useMemo(() => bookedParticipantIds(board), [board]);
  const pickerSessions = useMemo(() => sessionSeatCountsOf(board), [board]);

  const actions: SessionsPanelActions = {
    onMoveSeat: (seatId, sessionDate) =>
      move.mutateAsync({ seatId, sessionDate }),
    // Placed in the product's only group, as an enrolment onto it would be;
    // with several groups or none the booking waits in no group, for an
    // admin to place.
    onPromote: (waitlistEntryId) =>
      promote.mutateAsync({ waitlistEntryId, toGroupId: soleGroupId }),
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
      isLoading={boardLoading || groupsLoading}
      pending={pending}
      canAddParticipant={canCompEnroll(productType, billingMode)}
      waitlistEnabled={waitlistEnabled}
      productTimeZone={productTimeZone}
      seatOffers={seatOfferAvailability(billingMode, groupCount)}
      gamePlatform={gamePlatform}
      robloxRenders={robloxRenders}
      actions={actions}
      overlays={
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
          }}
          onAddParticipant={async (participantId, sessionDate) => {
            await addParticipant.mutateAsync({
              participantId,
              sessionDate: sessionDate ?? undefined,
            });
          }}
        />
      }
    />
  );
}
