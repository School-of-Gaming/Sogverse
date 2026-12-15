"use client";

import { useState } from "react";
import { Check, Pencil, Trash2, Users, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/cn";
import { useGroupLabel } from "@/hooks/use-group-label";
import type { GamePlatform } from "@/lib/constants/game-platforms";
import type { GroupPending } from "@/services/groups/groups.queries";
import type { ProductGroupWithDetails } from "@/types";
import { BoardCard } from "@/components/admin/products/board/board-card";
import { BoardLane } from "@/components/admin/products/board/board-lane";
import type { RobloxRenderMap } from "@/services/roblox/roblox.contracts";
import { boardCardOf } from "./panel-rules";
import {
  GroupPageLink,
  GroupStaffAddButtons,
  GroupStaffPills,
  GroupVoiceButton,
  type GroupStaffingActions,
  type GroupVoice,
} from "./group-staffing";
import type { AppHref } from "@/lib/constants/routes";

interface GroupColumnProps {
  group: ProductGroupWithDetails;
  pending: GroupPending;
  /** Which identity this product's chips draw, or null for a topic with none. */
  gamePlatform: GamePlatform | null;
  /** The panel's one batched Roblox lookup; undefined until it lands. */
  robloxRenders: RobloxRenderMap | undefined;
  /** The product's voice room, shared by every group's Join button. */
  voice: GroupVoice;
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
  /** The Gedus row's intents: the pickers, the removals and the role select. */
  staffing: GroupStaffingActions;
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
  voice,
  groupHref,
  onRename,
  onDelete,
  staffing,
  busyChipIds,
}: GroupColumnProps) {
  const t = useTranslations("admin.products.groupsPanel");
  const c = useTranslations("common");
  const labelGroup = useGroupLabel();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(group.name ?? "");

  // What the group is called on this card: its name, else its letter among
  // the product's several groups, else nothing — a product's only group,
  // unnamed, is simply the product's.
  const label = labelGroup({
    name: group.name,
    fallbackOrdinal: group.fallback_ordinal,
  });

  // A "temp-" id is an optimistic card whose create hasn't persisted yet; its
  // id isn't real, so no action can target it until the settle refetch — nor
  // can it key a voice room, which is why Join waits for it too.
  const isTemp = group.id.startsWith("temp-");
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
                  {/* The way in to this group's own page.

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
                    <GroupPageLink href={groupHref(group.id)} />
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
              {!isTemp && <GroupVoiceButton groupId={group.id} voice={voice} />}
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
          {/* Gedus row */}
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">
              {t("group.assignedGedus")}
            </Label>
            <GroupStaffPills
              group={group}
              pending={pending}
              disabled={busy}
              roleEditable={!isTemp}
              actions={staffing}
            />
            <GroupStaffAddButtons
              groupId={group.id}
              disabled={busy}
              actions={staffing}
            />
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
