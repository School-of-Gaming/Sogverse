"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  GroupPageLink,
  GroupStaffAddButtons,
  GroupStaffPills,
  GroupVoiceButton,
  type GroupStaffingActions,
  type GroupVoice,
} from "@/components/admin/products/groups/group-staffing";
import type { AppHref } from "@/lib/constants/routes";
import type { GroupPending } from "@/services/groups/groups.queries";
import type { ProductGroupWithDetails } from "@/types";

/**
 * Who runs the product's sessions: its one group's page, voice room, Gedus and
 * trainees, as a card above the dates. Every date is run by the same people,
 * so they are stated once.
 *
 * Laid out as the groups panel's group card, minus what a trial's one group
 * never needs — a name, a rename, a delete: the group's page where the card
 * names its group, Join at the right end of that row, and the Gedus section
 * with its add buttons beneath. It is not a lane: nothing is dropped on staff.
 */
export function SessionStaffing({
  group,
  pending,
  voice,
  groupHref,
  actions,
}: {
  group: ProductGroupWithDetails;
  pending: GroupPending;
  voice: GroupVoice;
  /** Where the group's page lives; `undefined` on a surface with none. */
  groupHref?: (groupId: string) => AppHref;
  actions: GroupStaffingActions;
}) {
  const t = useTranslations("admin.products.groupsPanel");
  const hasTopRow = groupHref !== undefined || voice.voiceAvailable;
  return (
    <Card>
      {hasTopRow && (
        <CardHeader className="pb-3">
          {/* Both are settled before the board first paints — the shell
              reports loading until the group is in, and the product page waits
              for the plan that decides Join — so neither arrives late. Join is
              right-packed, as on the group card, so the link's presence moves
              nothing of it. */}
          <div className="flex flex-wrap items-center gap-2">
            {groupHref !== undefined && (
              <GroupPageLink href={groupHref(group.id)} />
            )}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <GroupVoiceButton groupId={group.id} voice={voice} />
            </div>
          </div>
        </CardHeader>
      )}
      {/* Without a header row the content needs the card's top padding back. */}
      <CardContent className={hasTopRow ? undefined : "pt-6"}>
        <div className="space-y-2">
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
          <GroupStaffAddButtons
            groupId={group.id}
            disabled={false}
            actions={actions}
          />
        </div>
      </CardContent>
    </Card>
  );
}
