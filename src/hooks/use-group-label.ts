"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { groupLabel, type GroupNaming } from "@/lib/group-label";

/**
 * `groupLabel()` in the reader's language, for a component: the group's name,
 * its fallback letter worded through `common.groupFallbackName`, or null when
 * it shows none.
 */
export function useGroupLabel(): (group: GroupNaming) => string | null {
  const c = useTranslations("common");
  return useCallback(
    (group: GroupNaming) =>
      groupLabel(group, (letter) => c("groupFallbackName", { letter })),
    [c],
  );
}
