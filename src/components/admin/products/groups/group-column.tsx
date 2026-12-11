"use client";

import { useState } from "react";
import { Link } from "@/i18n/navigation";
import {
  ArrowUpRight,
  Check,
  Pencil,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { CardContent, CardHeader } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ROUTES } from "@/lib/constants/routes";
import { cn } from "@/lib/cn";
import { groupLabel } from "@/lib/group-label";
import { JoinVoiceButton } from "@/components/voice/JoinVoiceButton";
import type { GamePlatform } from "@/lib/constants/game-platforms";
import type { GroupPending } from "@/services/groups/groups.queries";
import type { GeduAssignmentRole, ProductGroupWithDetails } from "@/types";
import { BoardCard } from "@/components/admin/products/board/board-card";
import { BoardLane } from "@/components/admin/products/board/board-lane";
import type { RobloxRenderMap } from "@/services/roblox/roblox.contracts";
import { boardCardOf } from "./panel-rules";
import { GeduPill } from "./gedu-pill";
import type { AppHref } from "@/lib/constants/routes";
import type { ProductVoiceRoom } from "@/lib/products/voice-room";

interface GroupColumnProps {
  group: ProductGroupWithDetails;
  pending: GroupPending;
  /** Which identity this product's chips draw, or null for a topic with none. */
  gamePlatform: GamePlatform | null;
  /** The panel's one batched Roblox lookup; undefined until it lands. */
  robloxRenders: RobloxRenderMap | undefined;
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
  /**
   * Where this group's own page lives, or `undefined` on a surface that has no
   * such page to point at (a fixture-fed one, say).
   *
   * It is a **function of the id rather than a ready href** because the column
   * is rendered for a not-yet-persisted card too, whose id names no page — the
   * caller answers "what is the URL for a group" once, and this component
   * decides when there is a real group to ask about.
   */
  groupHref?: (groupId: string) => AppHref;
  /** A null name clears the group's name. */
  onRename: (groupId: string, name: string | null) => void;
  onDelete: (groupId: string) => void;
  onAddGedu: (groupId: string) => void;
  onRemoveGedu: (groupId: string, geduId: string) => void;
  /**
   * Change one Gedu's pay class on this group. Optional like the panel's own
   * two optional intents, and for the same reason: a shell with no write behind
   * it should draw the role rather than a control that does nothing.
   */
  onSetGeduRole?: (
    groupId: string,
    geduId: string,
    role: GeduAssignmentRole,
  ) => void;
  onAddTrainee: (groupId: string) => void;
  onRemoveTrainee: (groupId: string, geduId: string) => void;
  /**
   * Seat ids whose chip is greyed and undraggable — an in-flight move
   * or removal, or a club switch committing. Handed down rather than derived
   * from `pending` here, because one of the writes that can busy a chip is not
   * one of the panel's own mutations and so is not in that registry.
   */
  busyChipIds: Set<string>;
}

export function GroupColumn({
  group,
  pending,
  gamePlatform,
  robloxRenders,
  voiceAvailable,
  voiceRoom,
  voiceIsOpen,
  opensDate,
  opensTime,
  groupHref,
  onRename,
  onDelete,
  onAddGedu,
  busyChipIds,
  onRemoveGedu,
  onSetGeduRole,
  onAddTrainee,
  onRemoveTrainee,
}: GroupColumnProps) {
  const t = useTranslations("admin.products.groupsPanel");
  const c = useTranslations("common");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(group.name ?? "");

  // What the group is called on this card: its name, else its letter among
  // the product's several groups, else nothing — a product's only group,
  // unnamed, is simply the product's.
  const label = groupLabel(
    { name: group.name, fallbackOrdinal: group.fallback_ordinal },
    (letter) => c("groupFallbackName", { letter }),
  );

  // A "temp-" id is an optimistic card whose create hasn't persisted yet; its
  // id isn't real, so no action can target it until the settle refetch.
  const isTemp = group.id.startsWith("temp-");
  // Voice room link for this group. `voiceAvailable` already encodes the
  // product-level gate (remote + a session still ahead); a not-yet-persisted
  // (temp) group has no real id to key a room — gate on both. Admins pass the
  // same token gate as gedus (visible moderator), so the shared
  // JoinVoiceButton + `/voice/group/[id]` route work unchanged; the button
  // auto-appends `?back=` so leaving returns to this admin page.
  const showVoice = voiceAvailable && !isTemp;
  const voiceHref = ROUTES.voice.groupSession(group.id);
  const isDeleting = pending.deletes.has(group.id);
  const isSaving = isTemp || pending.renames.has(group.id);
  const busy = isSaving || isDeleting;
  const deleteLabel =
    label === null
      ? t("group.deleteAriaUnnamed")
      : t("group.deleteAria", { name: label });

  const startEdit = () => {
    setDraft(group.name ?? "");
    setEditing(true);
  };

  // Saving an empty field clears the name: the group goes back to being
  // unnamed, which is a state of its own, not a missing value.
  const commitEdit = () => {
    const trimmed = draft.trim();
    const name = trimmed === "" ? null : trimmed;
    if (name !== group.name) onRename(group.id, name);
    setEditing(false);
  };

  const cancelEdit = () => {
    setDraft(group.name ?? "");
    setEditing(false);
  };

  return (
    <>
      <BoardLane
        id={`group-target-${group.id}`}
        drop={{ toGroupId: group.id }}
        edge="solid"
        state={isDeleting ? "deleting" : isSaving ? "saving" : "idle"}
      >
        <CardHeader className="space-y-3 pb-3">
          <div className="flex items-start gap-2">
            <div className="flex-1 space-y-1.5">
              <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                {t("group.nameLabel")}
              </Label>
              {editing ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <Input
                      autoFocus
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitEdit();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          cancelEdit();
                        }
                      }}
                      placeholder={t("group.namePlaceholder")}
                    />
                    {/* Cancel then Save — the app-wide button order
                        (`src/CLAUDE.md`, "Button Order") puts the affirmative
                        last, so it reads rightmost. This row never stacks, so
                        it needs no `flex-col-reverse`. */}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={cancelEdit}
                      aria-label={t("group.cancelEditAria")}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={commitEdit}
                      aria-label={t("group.saveNameAria")}
                    >
                      <Check className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  {/* A name an admin chose reads as a name; a letter the
                      group was given in its place, and the prompt on a
                      product's only group, read muted, as what stands in
                      until somebody names it. */}
                  <span
                    className={cn(
                      "font-medium",
                      group.name === null && "text-muted-foreground",
                    )}
                  >
                    {label ?? t("group.namePlaceholder")}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 shrink-0 text-muted-foreground"
                    onClick={startEdit}
                    disabled={busy}
                    aria-label={
                      label === null
                        ? t("group.namePlaceholder")
                        : t("group.editAria", { name: label })
                    }
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  {/* The way in to this group's own page — its notes, its
                      roster and its whole session record, rendered as the gedu
                      teaching it sees them.

                      **In the header, beside the name, and nowhere near a
                      chip.** A chip on this board is a drag handle whose entire
                      purpose is moving somebody between groups; a link inside
                      one would compete with that gesture for the same pointer
                      press. The header is the part of the card that is about
                      the *group* rather than about its people.

                      Absent on a card whose create has not landed (its id names
                      no page yet) and on one being deleted (that page is about
                      to stop existing). */}
                  {groupHref !== undefined && !isTemp && !isDeleting && (
                    <Link
                      href={groupHref(group.id)}
                      className={cn(
                        buttonVariants({ variant: "outline", size: "sm" }),
                        // h-8 rather than sm's h-9: level with the name's line
                        // box beside it, without out-sizing the h-7 pencil in
                        // between.
                        "h-8 shrink-0 gap-1 px-2.5",
                      )}
                    >
                      {/* Named for what is behind it, not "View details": with
                          the sessions panel gone, this link is the only way
                          from here to a group's attendance and session
                          reports — the two things an admin comes looking for
                          every month — and a generic label hides that. */}
                      {t("attendanceAndReports")}
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                  )}
                </div>
              )}
            </div>
            {/* Right-side action cluster: Join (live/locked) sits left of the
                destructive Delete. `mt-6` drops the cluster to align with the
                group name under its label. Whether Join is here is settled
                before the card first paints — the product page waits for the
                plan that decides it — because a button arriving later would
                rewrap the name beside it. */}
            <div className="mt-6 flex shrink-0 items-center gap-2">
              {showVoice && (
                <JoinVoiceButton
                  voiceRoom={voiceRoom}
                  voiceIsOpen={voiceIsOpen}
                  voiceHref={voiceHref}
                  opensDate={opensDate}
                  opensTime={opensTime}
                />
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-destructive hover:text-destructive"
                onClick={() => setConfirmDelete(true)}
                disabled={busy}
                title={deleteLabel}
                aria-label={deleteLabel}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Users className="h-3.5 w-3.5" />
            <span>
              {t("group.participantCount", { count: group.members.length })}
            </span>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Gedus row — everyone here from our side: the assigned Gedus in
              the snapshot's order, then the trainees shadowing the group. One
              list and one pill, because it is one question; a trainee's pill
              draws "Trainee" exactly as the Gedus' pills draw their role —
              the select's look where they have a select, a label where they
              have a label — and it never opens. */}
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">
              {t("group.assignedGedus")}
            </Label>
            {group.gedus.length === 0 && group.trainees.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("group.noGedus")}</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {group.gedus.map((ge) => (
                  <GeduPill
                    key={ge.id}
                    geduId={ge.id}
                    firstName={ge.first_name}
                    email={ge.email}
                    role={ge.role}
                    isSaving={pending.gedus.has(`${group.id}:${ge.id}`)}
                    disabled={busy}
                    onRoleChange={
                      onSetGeduRole === undefined || isTemp
                        ? undefined
                        : (role) => onSetGeduRole(group.id, ge.id, role)
                    }
                    onRemove={() => onRemoveGedu(group.id, ge.id)}
                  />
                ))}
                {group.trainees.map((tr) => (
                  <GeduPill
                    key={tr.id}
                    seat="trainee"
                    roleAsControl={onSetGeduRole !== undefined && !isTemp}
                    geduId={tr.id}
                    firstName={tr.first_name}
                    email={tr.email}
                    isSaving={pending.trainees.has(`${group.id}:${tr.id}`)}
                    disabled={busy}
                    onRemove={() => onRemoveTrainee(group.id, tr.id)}
                  />
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onAddGedu(group.id)}
                disabled={busy}
                className="gap-1.5"
              >
                <UserPlus className="h-4 w-4" />
                {t("group.addGedu")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onAddTrainee(group.id)}
                disabled={busy}
                className="gap-1.5"
              >
                <UserPlus className="h-4 w-4" />
                {t("trainee.add")}
              </Button>
            </div>
          </div>

          {/* Members row */}
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">
              {t("group.participantsLabel")}
            </Label>
            {group.members.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("group.empty")}</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {group.members.map((p) => (
                  <BoardCard
                    key={p.seat_id}
                    card={boardCardOf(p, p.seat_id, gamePlatform, robloxRenders)}
                    busy={busyChipIds.has(p.seat_id)}
                  />
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </BoardLane>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={
          label === null
            ? t("group.deleteConfirmTitleUnnamed")
            : t("group.deleteConfirmTitle", { name: label })
        }
        description={
          group.members.length === 0
            ? t("group.deleteConfirmEmpty")
            : t("group.deleteConfirmWithParticipants", {
                count: group.members.length,
              })
        }
        confirmLabel={c("delete")}
        onConfirm={() => onDelete(group.id)}
      />
    </>
  );
}
