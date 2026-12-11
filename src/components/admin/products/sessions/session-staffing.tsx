"use client";

import { useTranslations } from "next-intl";
import { Label } from "@/components/ui/label";
import {
  GroupStaffAddButtons,
  GroupStaffPills,
  type GroupStaffingActions,
} from "@/components/admin/products/groups/group-staffing";
import type { GroupPending } from "@/services/groups/groups.queries";
import type { ProductGroupWithDetails } from "@/types";

/**
 * Who runs the product's sessions: its one group's Gedus and trainees, with
 * the way to add and remove them — the group column's Gedus row, laid along
 * the board's header rather than down a column. Every date is run by the same
 * people, so they are stated once, above the dates.
 */
export function SessionStaffing({
  group,
  pending,
  actions,
}: {
  group: ProductGroupWithDetails;
  pending: GroupPending;
  actions: GroupStaffingActions;
}) {
  const t = useTranslations("admin.products.groupsPanel");
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
      <Label className="text-xs uppercase tracking-wide text-muted-foreground">
        {t("group.assignedGedus")}
      </Label>
      <GroupStaffPills
        group={group}
        pending={pending}
        disabled={false}
        roleEditable
        actions={actions}
      />
      <GroupStaffAddButtons groupId={group.id} disabled={false} actions={actions} />
    </div>
  );
}
