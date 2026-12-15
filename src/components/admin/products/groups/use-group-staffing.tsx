"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MissingRequirementsWarning } from "@/components/admin/missing-requirements-warning";
import type {
  MissingRequirement,
  SessionRequirements,
} from "@/lib/products/session-requirements";
import {
  useAddGedu,
  useAddTrainee,
  useRemoveGedu,
  useRemoveTrainee,
} from "@/services/groups/groups.queries";
import type { ProductGroupsSnapshot, ProductGroupWithDetails } from "@/types";
import {
  GeduPickerSheet,
  type GeduPickerSeat,
  type GeduPickerUnavailability,
} from "../gedu-picker-sheet";
import type { GroupStaffingActions } from "./group-staffing";

/** The picker's heading for one opening: which seat, onto which group. */
export type StaffPickerCopy = (
  seat: GeduPickerSeat,
  group: ProductGroupWithDetails | undefined,
) => { title: string; description: string };

/**
 * The **live** staffing of a product's groups: the four writes, the gedu
 * picker they open, and the confirm a pick short of the product's requirements
 * is asked about. Returns the intents a group's Gedus row presses and the
 * overlays its shell renders beside the board.
 *
 * The picker is mounted from the first render so it can animate open and
 * closed, and reads nobody until it has been opened once.
 */
export function useGroupStaffing({
  productId,
  snapshot,
  requirements,
  pickerCopy,
}: {
  productId: string;
  snapshot: ProductGroupsSnapshot | undefined;
  /**
   * What the product requires of whoever runs it — the gaps a staff pick is
   * confirmed over.
   */
  requirements: SessionRequirements;
  pickerCopy: StaffPickerCopy;
}): { actions: GroupStaffingActions; overlays: ReactNode } {
  const t = useTranslations("admin.products.groupsPanel");
  const addGedu = useAddGedu(productId);
  const removeGedu = useRemoveGedu(productId);
  const addTrainee = useAddTrainee(productId);
  const removeTrainee = useRemoveTrainee(productId);

  const [pickerForGroupId, setPickerForGroupId] = useState<string | null>(null);
  // Which kind of seat the picker is filling. Set on the request and never
  // cleared on close, so a sheet animating out keeps the rows it opened with
  // rather than re-deciding which of them are selectable mid-exit.
  const [pickerSeat, setPickerSeat] = useState<GeduPickerSeat>("staff");
  // A staff pick falling short of a requirement, held for the confirm that
  // names the gap — the one add that is asked about before it is made.
  const [assignmentWithGaps, setAssignmentWithGaps] = useState<{
    assignment: Parameters<typeof addGedu.mutate>[0];
    missing: readonly MissingRequirement[];
  } | null>(null);

  // One seat per gedu per product, whichever kind — assigned or trainee — so
  // the picker refuses anyone already seated on any group, in either mode, and
  // says which seat they hold. Removals aren't optimistic, so a gedu
  // mid-removal stays refused until the settle refetch — correct.
  const alreadySeated = useMemo(() => {
    const byId = new Map<string, GeduPickerUnavailability>();
    if (!snapshot) return byId;
    for (const g of snapshot.groups) {
      for (const ge of g.gedus) byId.set(ge.id, "assigned");
      for (const tr of g.trainees) byId.set(tr.id, "trainee");
    }
    return byId;
  }, [snapshot]);

  const actions: GroupStaffingActions = {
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
  };

  const copy = pickerCopy(
    pickerSeat,
    snapshot?.groups.find((g) => g.id === pickerForGroupId),
  );

  const overlays = (
    <>
      <GeduPickerSheet
        open={pickerForGroupId !== null}
        onOpenChange={(open) => {
          if (!open) setPickerForGroupId(null);
        }}
        title={copy.title}
        description={copy.description}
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
          // No role step: an add assigns as `primary`, which is what nearly
          // every assignment stays. The pill's own select is where the other
          // value is chosen, one press later, rather than in a question every
          // add has to answer.
          const assignment: Parameters<typeof addGedu.mutate>[0] = {
            groupId: pickerForGroupId,
            geduId: gedu.id,
            firstName: gedu.first_name,
            email: gedu.email,
            role: "primary",
          };
          setPickerForGroupId(null);
          // A gedu falling short of what the product requires is assigned
          // over a confirm that names the gap; anyone else is assigned on the
          // press.
          if (missing.length > 0) {
            setAssignmentWithGaps({ assignment, missing });
            return;
          }
          addGedu.mutate(assignment);
        }}
      />

      {/* Not held: the assignment is optimistic, so the pill is on the group
          the moment the press lands and the dialog has nothing left to wait
          for. Mounted only while asked, which is what clears the question for
          the next pick. */}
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
    </>
  );

  return { actions, overlays };
}
