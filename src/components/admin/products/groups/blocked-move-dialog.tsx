"use client";

import { useTranslations } from "next-intl";
import { RefusedDropDialog } from "@/components/admin/products/board/refused-drop-dialog";
import type { BlockedDropReason } from "./panel-rules";

interface BlockedMoveDialogProps {
  /** Which refusal to explain; also selects the copy. */
  reason: BlockedDropReason;
  /** The dragged gamer's first name, woven into the copy. */
  gamerName: string;
  onClose: () => void;
}

// Reason → message namespace. A total map rather than a ternary chain: a third
// refusal then fails to compile until its copy exists, instead of silently
// falling through to whichever branch was last. `as const satisfies` rather than
// an annotation, because next-intl's `t()` checks the key against the message
// tree — widening these values to `string` would defeat that and let a typo
// through.
const COPY_KEY = {
  unpaidPromote: "promoteUnpaid",
  liveSubscription: "demoteSubscribed",
} as const satisfies Record<BlockedDropReason, string>;

/**
 * Explains a drop the groups panel refused to perform, in the board's refusal
 * dialog. Every refusal here is a money problem (a seat given away for free, a
 * subscription left billing for a seat that is gone) that the admin has to
 * settle outside the panel, so the copy names the problem and hands over the
 * manual path.
 */
export function BlockedMoveDialog({
  reason,
  gamerName,
  onClose,
}: BlockedMoveDialogProps) {
  const t = useTranslations("admin.products.groupsPanel.blockedMove");
  const copy = COPY_KEY[reason];

  // Only the description names the gamer: a title and a next step that
  // inflect a name are the two places a translation would fight the
  // placeholder, and neither needs it.
  return (
    <RefusedDropDialog
      title={t(`${copy}.title`)}
      description={t(`${copy}.description`, { name: gamerName })}
      nextStep={t(`${copy}.nextStep`)}
      onClose={onClose}
    />
  );
}
