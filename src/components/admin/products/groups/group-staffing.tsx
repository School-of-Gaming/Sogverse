"use client";

import { ArrowUpRight, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Button, buttonVariants } from "@/components/ui/button";
import { JoinVoiceButton } from "@/components/voice/JoinVoiceButton";
import { ROUTES, type AppHref } from "@/lib/constants/routes";
import { cn } from "@/lib/cn";
import type { ProductVoiceRoom } from "@/lib/products/voice-room";
import type { GroupPending } from "@/services/groups/groups.queries";
import type { GeduAssignmentRole, ProductGroupWithDetails } from "@/types";
import { GeduPill } from "./gedu-pill";

/**
 * A group's staffing, its voice room and its own page: the parts of a group
 * that a board shows whether or not the admin manages the group itself. The
 * groups panel draws them inside each group's column; the sessions board draws
 * them for its product's one group in a card above its dates.
 */

/** What staffing a group asks of its shell. */
export interface GroupStaffingActions {
  /** Ask the shell to open its gedu picker for this group. */
  onRequestAddGedu: (groupId: string) => void;
  /** Ask the shell to open its gedu picker, in trainee mode, for this group. */
  onRequestAddTrainee: (groupId: string) => void;
  onRemoveGedu: (groupId: string, geduId: string) => void;
  onRemoveTrainee: (groupId: string, geduId: string) => void;
  /**
   * Change one Gedu's pay class on one group — the pill's role select.
   *
   * Optional: a shell with no write behind it draws the role as a label rather
   * than a control that does nothing. It is an *add* on the service side,
   * because the assignment writer upserts on (group, gedu) and updates the
   * role, which is why this is one intent rather than a remove-and-re-add pair.
   */
  onSetGeduRole?: (
    groupId: string,
    geduId: string,
    role: GeduAssignmentRole,
  ) => void;
}

/** The product's voice room, as every group's Join button reads it. */
export interface GroupVoice {
  /**
   * True when this product has a joinable voice room: remote, with a session
   * still ahead. False for in-person and completed products — no Join button.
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

type StaffedGroup = Pick<ProductGroupWithDetails, "id" | "gedus" | "trainees">;

/**
 * Everyone here from our side: the assigned Gedus in the snapshot's order, then
 * the trainees shadowing the group. One list and one pill, because it is one
 * question; a trainee's pill draws "Trainee" exactly as the Gedus' pills draw
 * their role — the select's look where they have a select, a label where they
 * have a label — and it never opens.
 */
export function GroupStaffPills({
  group,
  pending,
  disabled,
  roleEditable,
  actions,
}: {
  group: StaffedGroup;
  pending: GroupPending;
  /** The group itself is busy: the pills' controls are disabled, not greyed. */
  disabled: boolean;
  /** Whether the roles are drawn as the select; false draws them as labels. */
  roleEditable: boolean;
  actions: GroupStaffingActions;
}) {
  const t = useTranslations("admin.products.groupsPanel");
  const { onSetGeduRole } = actions;

  if (group.gedus.length === 0 && group.trainees.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("group.noGedus")}</p>;
  }
  return (
    <div className="flex flex-wrap gap-2">
      {group.gedus.map((ge) => (
        <GeduPill
          key={ge.id}
          geduId={ge.id}
          firstName={ge.first_name}
          email={ge.email}
          role={ge.role}
          isSaving={pending.gedus.has(`${group.id}:${ge.id}`)}
          disabled={disabled}
          onRoleChange={
            onSetGeduRole === undefined || !roleEditable
              ? undefined
              : (role) => onSetGeduRole(group.id, ge.id, role)
          }
          onRemove={() => actions.onRemoveGedu(group.id, ge.id)}
        />
      ))}
      {group.trainees.map((tr) => (
        <GeduPill
          key={tr.id}
          seat="trainee"
          roleAsControl={onSetGeduRole !== undefined && roleEditable}
          geduId={tr.id}
          firstName={tr.first_name}
          email={tr.email}
          isSaving={pending.trainees.has(`${group.id}:${tr.id}`)}
          disabled={disabled}
          onRemove={() => actions.onRemoveTrainee(group.id, tr.id)}
        />
      ))}
    </div>
  );
}

/** Add Gedu, then Add trainee. */
export function GroupStaffAddButtons({
  groupId,
  disabled,
  actions,
}: {
  groupId: string;
  disabled: boolean;
  actions: GroupStaffingActions;
}) {
  const t = useTranslations("admin.products.groupsPanel");
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => actions.onRequestAddGedu(groupId)}
        disabled={disabled}
        className="gap-1.5"
      >
        <UserPlus className="h-4 w-4" />
        {t("group.addGedu")}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => actions.onRequestAddTrainee(groupId)}
        disabled={disabled}
        className="gap-1.5"
      >
        <UserPlus className="h-4 w-4" />
        {t("trainee.add")}
      </Button>
    </div>
  );
}

/**
 * The way in to a group's own page — its notes, its roster and its whole
 * session record, rendered as the gedu teaching it sees them.
 *
 * Named for what is behind it, not "View details": this link is the only way
 * from a product page to a group's attendance and session reports — the two
 * things an admin comes looking for every month — and a generic label hides
 * that.
 */
export function GroupPageLink({ href }: { href: AppHref }) {
  const t = useTranslations("admin.products.groupsPanel");
  return (
    <Link
      href={href}
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        // h-8 rather than sm's h-9: level with a group name's line box beside
        // it, without out-sizing the h-7 icon buttons around it.
        "h-8 shrink-0 gap-1 px-2.5",
      )}
    >
      {t("attendanceAndReports")}
      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
    </Link>
  );
}

/**
 * A group's Join button, or nothing on a product with no room to join.
 *
 * Admins pass the same token gate as gedus (visible moderator), so the shared
 * Join button and the group's voice route work unchanged; the button appends
 * `?back=` itself, so leaving returns to the admin page it was pressed on.
 */
export function GroupVoiceButton({
  groupId,
  voice,
}: {
  groupId: string;
  voice: GroupVoice;
}) {
  if (!voice.voiceAvailable) return null;
  return (
    <JoinVoiceButton
      voiceRoom={voice.voiceRoom}
      voiceIsOpen={voice.voiceIsOpen}
      voiceHref={ROUTES.voice.groupSession(groupId)}
      opensDate={voice.opensDate}
      opensTime={voice.opensTime}
    />
  );
}
