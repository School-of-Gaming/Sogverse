"use client";

import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import {
  useAddGedu,
  useAddTrainee,
  useAdminAddParticipantToProduct,
  useAdminRemoveSeat,
  useAdminRemoveWaitlistEntry,
  useCreateGroup,
  useDeleteGroup,
  useDemoteToWaitlist,
  useGroupPending,
  useMoveSeat,
  useProductGroups,
  usePromoteFromWaitlist,
  useRemoveGedu,
  useRemoveTrainee,
  useRenameGroup,
  useSendSeatOffer,
  useTrialSessionSeatCounts,
} from "@/services/groups/groups.queries";
import {
  useSeatOfferSweepOnMount,
} from "@/services/enrollments/enrollments.queries";
import type { ProductAudience } from "@/lib/products/product-audience";
import { ParticipantPickerSheet } from "../participant-picker-sheet";
import {
  GeduPickerSheet,
  type GeduPickerSeat,
  type GeduPickerUnavailability,
} from "../gedu-picker-sheet";
import { GroupsPanelView, type GroupsPanelActions } from "./groups-panel-view";
import {
  SwitchClubSheet,
  type SwitchClubRequest,
  type SwitchClubSeat,
} from "./switch-club-sheet";
import { robloxIdsFrom } from "./panel-rules";
import { useRobloxRenders } from "@/services/roblox/roblox.queries";
import { platformForTopic } from "@/lib/products/topics";
import type { ProductVoiceRoom } from "@/lib/products/voice-room";
import { computeAge } from "@/lib/gamer-age-eligibility";
import { gamerBirthOf } from "@/lib/gamer-birth";
import { useTimezone } from "@/providers";
import type {
  BillingMode,
  GroupSeatDetail,
  ProductTopic,
  ProductType,
} from "@/types";
import { ROUTES } from "@/lib/constants/routes";
import type {
  MissingRequirement,
  SessionRequirements,
} from "@/lib/products/session-requirements";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MissingRequirementsWarning } from "@/components/admin/missing-requirements-warning";

interface GroupsPanelProps {
  productId: string;
  productType: ProductType;
  /**
   * What the product requires of whoever runs it (`sessionRequirements`) — the
   * requirements (qualifications, language and, for an on-site product,
   * coverage) a staff seat on it warns about.
   */
  requirements: SessionRequirements;
  /**
   * How the product is paid for — read only together with the type, to decide
   * whether this is a subscription-shaped seat. Passed straight through.
   */
  billingMode: BillingMode;
  /**
   * What the product is about — and therefore which game identity, if any, its
   * chips carry, and which platform the batched avatar lookup asks about.
   */
  topic: ProductTopic;
  /**
   * Who the product may seat. Read for one thing only: the participant picker
   * offers its Add button to the people this admits and to nobody else, so an
   * admin is never handed an action the enrollment RPC is bound to refuse.
   */
  audience: ProductAudience;
  /**
   * Capacity cap, or null for uncapped — drives the seat-availability bar, and
   * on a trial the per-session count the enrol picker states.
   */
  seatCount: number | null;
  /** The product's own zone: a trial session's time is named when it differs. */
  productTimeZone: string;
  /** Whether the product opens a waitlist once full — drives the seat bar copy. */
  waitlistEnabled: boolean;
  /**
   * True when this product has a joinable voice room: remote, and with a
   * session still ahead of it.
   */
  voiceAvailable: boolean;
  /** How the product's sessions are joined, for the Join button. */
  voiceRoom: ProductVoiceRoom;
  /** Whether the shared session window is currently open. */
  voiceIsOpen: boolean;
  /** Pre-formatted "next open" date label for the locked Join button. */
  opensDate: string;
  /** Pre-formatted "next open" time label for the locked Join button. */
  opensTime: string;
}

/**
 * What the switch sheet needs to know about a seat, read off the snapshot row
 * that drew its chip — so the sheet's age line and the chip are one fact.
 */
function switchClubSeatOf(
  row: GroupSeatDetail,
  timeZone: string,
): SwitchClubSeat {
  // Null on an adult seat, which carries no birth month — the sheet then
  // states the club's age range alone rather than beside a guessed age.
  const birth = gamerBirthOf(
    row.participant_birth_year,
    row.participant_birth_month,
  );
  return {
    seatId: row.seat_id,
    participantId: row.participant_id,
    name: row.participant_first_name,
    age: birth === null ? null : computeAge(birth, timeZone),
    // The chip's own discriminator: the holder's address is emitted on a
    // parent's own seat and nowhere else.
    isAdult: row.participant_email !== null,
    // Which of the sheet's two actions this seat gets: a live subscription
    // behind it is the paid club switch, and none behind it is the
    // no-subscription move, whatever the product charges.
    mode: row.has_live_subscription ? "subscription" : "no_subscription",
  };
}

/**
 * The **live** groups panel: the snapshot query, the mutation hooks, the two
 * reference-data pickers, and nothing about how any of it looks.
 *
 * Everything visual moved next door to `GroupsPanelView`, which takes the
 * snapshot and an `actions` object. The split is not cosmetic: this component
 * bound eleven hooks inside itself, so the seating panel could not be rendered
 * from plain data at all — every state it can be in was reachable only by
 * driving the live app into it. With the hooks held on this side, the view is a
 * function of its props, which is what makes those states inspectable and what
 * would let a fixture-fed shell mount it later. Behaviour is unchanged; what
 * moved is only which side of the boundary each piece sits on.
 *
 * The two picker sheets stay here, because they are the only parts that read
 * people of their own — a page at a time off the shared admin people list,
 * searched and filtered server-side, and **not until each sheet has been opened
 * once**. They are in the tree from this component's first render so they can
 * animate open and closed, and each latches "has been opened" to keep its read
 * off a product page where nobody touched it. They are handed to the view
 * through its `overlays` slot rather than rendered around it, so the view keeps
 * deciding where in the dnd tree an always-mounted subtree may sit.
 */
export function GroupsPanel({
  productId,
  productType,
  requirements,
  billingMode,
  topic,
  audience,
  seatCount,
  productTimeZone,
  waitlistEnabled,
  voiceAvailable,
  voiceRoom,
  voiceIsOpen,
  opensDate,
  opensTime,
}: GroupsPanelProps) {
  const t = useTranslations("admin.products.groupsPanel");
  const timeZone = useTimezone();
  const { data: snapshot, isLoading } = useProductGroups(productId);
  const pending = useGroupPending(productId);
  // A trial books one session, so its picker asks which. The product page has
  // already read these before painting, so this is the cached answer.
  const isTrial = productType === "trial";
  const { data: trialSessions } = useTrialSessionSeatCounts(productId, isTrial);

  const move = useMoveSeat(productId);
  const rename = useRenameGroup(productId);
  const createGroup = useCreateGroup(productId);
  const addGedu = useAddGedu(productId);
  const removeGedu = useRemoveGedu(productId);
  const addTrainee = useAddTrainee(productId);
  const removeTrainee = useRemoveTrainee(productId);
  const deleteGroup = useDeleteGroup(productId);
  const addParticipant = useAdminAddParticipantToProduct(productId);
  const removeSeat = useAdminRemoveSeat(productId);
  const removeWaitlistEntry = useAdminRemoveWaitlistEntry(productId);
  const promote = usePromoteFromWaitlist(productId);
  const demote = useDemoteToWaitlist(productId);
  const sendSeatOffer = useSendSeatOffer(productId);

  // Opening this panel is one of the two observations that notice a seat offer
  // has run out — there is no cron job, by design, and this is an admin looking
  // at the exact queue an unanswered offer is sitting in. Fire-and-forget: it
  // claims and mails nothing in the common case, and invalidates on its own
  // when it does claim something.
  useSeatOfferSweepOnMount();

  const [pickerForGroupId, setPickerForGroupId] = useState<string | null>(null);
  // Which kind of seat the gedu picker is filling. Set on the request and
  // never cleared on close, so a sheet animating out keeps the rows it opened
  // with rather than re-deciding which of them are selectable mid-exit.
  const [pickerSeat, setPickerSeat] = useState<GeduPickerSeat>("staff");
  // A staff pick falling short of a requirement, held for the confirm that
  // names the gap — the one add that is asked about before it is made.
  const [assignmentWithGaps, setAssignmentWithGaps] = useState<{
    assignment: Parameters<typeof addGedu.mutate>[0];
    missing: readonly MissingRequirement[];
  } | null>(null);
  const [participantPickerOpen, setParticipantPickerOpen] = useState(false);
  // The seat whose club switch or move sheet is open, and — separately —
  // whether that switch is currently moving money. The sheet reports the
  // second back rather than the panel inferring it: React Query's pending flag
  // clears before the sheet closes, and a chip that un-greys a frame early is
  // one an admin can start dragging mid-switch.
  //
  // The seat is a value captured when the admin asks for the sheet, not an id
  // looked up in the snapshot on every render: it is the seat the admin acted
  // on, for the life of that sheet. A successful switch or move refetches the
  // snapshot without it, while the sheet — always mounted, closing by
  // animating out — still names it and asks about it until the exit ends, so
  // no later snapshot touches it. The open flag is separate state because
  // closing leaves the seat held until the slide has finished; only then is it
  // let go, and the sheet's body with it. Beside the seat sits the id of this
  // open, minted fresh on every request: the sheet keys its body on it, so a
  // request landing while the last exit is still running starts as fresh as
  // one after it, and every commit press in the open carries it as its request
  // id.
  const [switchRequest, setSwitchRequest] = useState<SwitchClubRequest | null>(
    null,
  );
  const [switchOpen, setSwitchOpen] = useState(false);
  const [switchCommitting, setSwitchCommitting] = useState(false);
  const releaseSwitchRequest = useCallback(() => setSwitchRequest(null), []);

  // Anyone already holding a seat blocks a re-add via the picker.
  const enrolledParticipantIds = useMemo(() => {
    const ids = new Set<string>();
    if (!snapshot) return ids;
    for (const g of snapshot.groups) {
      for (const p of g.members) ids.add(p.participant_id);
    }
    for (const p of snapshot.unassigned) ids.add(p.participant_id);
    return ids;
  }, [snapshot]);

  // One seat per gedu per product, whichever kind — assigned or trainee — so
  // the picker refuses anyone already seated on any group, in either mode, and
  // says which seat they hold, which is what the reason in this map is for.
  // Removals aren't optimistic, so a gedu mid-removal stays refused until the
  // settle refetch — correct.
  const alreadySeated = useMemo(() => {
    const byId = new Map<string, GeduPickerUnavailability>();
    if (!snapshot) return byId;
    for (const g of snapshot.groups) {
      for (const ge of g.gedus) byId.set(ge.id, "assigned");
      for (const tr of g.trainees) byId.set(tr.id, "trainee");
    }
    return byId;
  }, [snapshot]);

  // One batched lookup for the entire snapshot — groups, inbox and waitlist
  // together — and only on a Roblox product; every other platform hands back an
  // empty list, which disables the query outright. Per-chip resolution is the
  // shape this panel exists as the counter-example to: fifty-plus chips against
  // a per-IP budget the whole serverless fleet shares.
  const gamePlatform = platformForTopic(topic);
  const robloxIds = useMemo(
    () => robloxIdsFrom(snapshot, gamePlatform),
    [snapshot, gamePlatform],
  );
  const { data: robloxRenders } = useRobloxRenders(robloxIds, "head");

  const actions: GroupsPanelActions = {
    onMoveSeat: (seatId, toGroupId) => move.mutate({ seatId, toGroupId }),
    onPromote: (waitlistEntryId, toGroupId) =>
      promote.mutate({ waitlistEntryId, toGroupId }),
    onDemote: (seatId) => demote.mutate({ seatId }),
    onRemoveSeat: (seatId) => removeSeat.mutate({ seatId }),
    onRemoveWaitlistEntry: (waitlistEntryId) =>
      removeWaitlistEntry.mutate({ waitlistEntryId }),
    onRenameGroup: (groupId, name) => rename.mutate({ groupId, name }),
    onDeleteGroup: (groupId) => deleteGroup.mutate({ groupId }),
    onCreateGroup: (name) => createGroup.mutate({ name }),
    onRemoveGedu: (groupId, geduId) => removeGedu.mutate({ groupId, geduId }),
    // A role change IS an add: the assignment writer upserts on (group, gedu)
    // and updates the role, so the pill's select posts through the same
    // mutation the picker does — which is also why the optimistic patch moves
    // an existing pill's role rather than no-opping on a duplicate id. The
    // name and address come off the snapshot the pill was drawn from, so the
    // patch redraws the same person rather than blanking them for a frame.
    onSetGeduRole: (groupId, geduId, role) => {
      const gedu = snapshot?.groups
        .find((g) => g.id === groupId)
        ?.gedus.find((ge) => ge.id === geduId);
      if (!gedu) return;
      addGedu.mutate({
        groupId,
        geduId,
        firstName: gedu.first_name,
        email: gedu.email,
        role,
      });
    },
    onRequestAddGedu: (groupId) => {
      setPickerSeat("staff");
      setPickerForGroupId(groupId);
    },
    onRequestAddTrainee: (groupId) => {
      setPickerSeat("trainee");
      setPickerForGroupId(groupId);
    },
    onRemoveTrainee: (groupId, geduId) =>
      removeTrainee.mutate({ groupId, geduId }),
    onRequestAddParticipant: () => setParticipantPickerOpen(true),
    // `mutateAsync`, unlike every intent above it: the row's Invite button has
    // to know whether the offer went out, because a failed one leaves the row
    // looking exactly as it did and the admin has to be able to press again.
    onSendSeatOffer: (waitlistEntryId) =>
      sendSeatOffer.mutateAsync({ waitlistEntryId }),
    // The view hands over the snapshot row its seat menu was decided from —
    // a seat's, since neither the switch nor the move is ever offered on a
    // waitlist entry.
    onRequestSwitchClub: (row) => {
      setSwitchRequest({
        seat: switchClubSeatOf(row, timeZone),
        requestId: crypto.randomUUID(),
      });
      setSwitchOpen(true);
    },
  };

  const groupBeingStaffed = snapshot?.groups.find(
    (g) => g.id === pickerForGroupId,
  );

  return (
    <GroupsPanelView
      snapshot={snapshot}
      isLoading={isLoading}
      pending={pending}
      switchingSeatId={
        switchCommitting && switchRequest !== null
          ? switchRequest.seat.seatId
          : null
      }
      productType={productType}
      billingMode={billingMode}
      topic={topic}
      seatCount={seatCount}
      waitlistEnabled={waitlistEnabled}
      voiceAvailable={voiceAvailable}
      voiceRoom={voiceRoom}
      voiceIsOpen={voiceIsOpen}
      opensDate={opensDate}
      opensTime={opensTime}
      robloxRenders={robloxRenders}
      // Built from the type's own route slug, exactly as this page's other
      // admin links are: `/admin/<slug>/<product>/groups/<group>`.
      groupHref={(id) =>
        ROUTES.admin.productGroup(productType, productId, id)
      }
      actions={actions}
      overlays={
        <>
          <ParticipantPickerSheet
            open={participantPickerOpen}
            onOpenChange={setParticipantPickerOpen}
            audience={audience}
            enrolledParticipantIds={enrolledParticipantIds}
            trial={
              isTrial
                ? {
                    productId,
                    sessions: trialSessions ?? [],
                    seatCount,
                    timeZone: productTimeZone,
                  }
                : null
            }
            onAddParticipant={async (participantId, sessionDate) => {
              await addParticipant.mutateAsync({
                participantId,
                sessionDate: sessionDate ?? undefined,
              });
            }}
          />

          <GeduPickerSheet
            open={pickerForGroupId !== null}
            onOpenChange={(open) => {
              if (!open) setPickerForGroupId(null);
            }}
            title={
              pickerSeat === "trainee"
                ? t("picker.addTraineeTitle", {
                    name: groupBeingStaffed?.name ?? "",
                  })
                : t("picker.addTitle", {
                    name: groupBeingStaffed?.name ?? "",
                  })
            }
            description={
              pickerSeat === "trainee"
                ? t("picker.addTraineeDescription")
                : t("picker.addDescription")
            }
            unavailable={alreadySeated}
            seat={pickerSeat}
            offerTraineeInstead
            requirements={requirements}
            onSelect={(gedu, missing) => {
              if (!pickerForGroupId) return;
              if (pickerSeat === "trainee") {
                addTrainee.mutate({
                  groupId: pickerForGroupId,
                  geduId: gedu.id,
                  firstName: gedu.first_name,
                  email: gedu.email,
                });
                setPickerForGroupId(null);
                return;
              }
              // No role step: an add assigns as `primary`, which is what every
              // assignment was before roles existed and what nearly all of them
              // stay. The pill's own select is where the other value is chosen,
              // one press later, rather than in a question every add has to
              // answer.
              const assignment: Parameters<typeof addGedu.mutate>[0] = {
                groupId: pickerForGroupId,
                geduId: gedu.id,
                firstName: gedu.first_name,
                email: gedu.email,
                role: "primary",
              };
              setPickerForGroupId(null);
              // A gedu falling short of what the product requires is assigned
              // over a confirm that names the gap; anyone else is assigned on
              // the press, as every add always was.
              if (missing.length > 0) {
                setAssignmentWithGaps({ assignment, missing });
                return;
              }
              addGedu.mutate(assignment);
            }}
          />

          {/* Not held: the assignment is optimistic, so the pill is on the
              group the moment the press lands and the dialog has nothing left
              to wait for. Mounted only while asked, which is what clears the
              question for the next pick. */}
          {assignmentWithGaps !== null && (
            <ConfirmDialog
              open
              onOpenChange={(next) => {
                if (!next) setAssignmentWithGaps(null);
              }}
              title={t("requirementGaps.title")}
              confirmLabel={t("requirementGaps.action")}
              confirmVariant="default"
              onConfirm={() => addGedu.mutate(assignmentWithGaps.assignment)}
            >
              <MissingRequirementsWarning missing={assignmentWithGaps.missing} />
            </ConfirmDialog>
          )}

          {/* The club switch. An overlay like the two pickers above it, and
              here for the same reason: it reads reference data of its own
              (the platform's catalogue of switch and move targets) and talks
              to Stripe, neither
              of which the presentational panel knows anything about. Mounted
              from the start and driven by `open`, exactly as they are, so it
              slides in and out. It is handed the captured seat and its open's
              id, never a stand-in: while no request is held it has none, and
              asks nothing.
              Whether it may close is the sheet's own decision — it refuses
              while money moves — so the panel only hears that it did. */}
          <SwitchClubSheet
            open={switchOpen}
            onClose={() => setSwitchOpen(false)}
            onExitComplete={releaseSwitchRequest}
            productId={productId}
            request={switchRequest}
            onCommittingChange={setSwitchCommitting}
          />
        </>
      }
    />
  );
}
