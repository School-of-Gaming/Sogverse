"use client";

import { Heading } from "@sog/ui";
import { Inbox } from "lucide-react";
import { useTranslations } from "next-intl";
import { CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { GamePlatform } from "@/lib/constants/game-platforms";
import type { GroupSeatDetail } from "@/services/groups/groups.contracts";
import { BoardCard } from "@/components/admin/products/board/board-card";
import { BoardLane } from "@/components/admin/products/board/board-lane";
import type { RobloxRenderMap } from "@/services/roblox/roblox.contracts";
import { boardCardOf } from "./panel-rules";

interface UnassignedCardProps {
  seats: GroupSeatDetail[];
  /** seat ids with an in-flight move or removal (greyed/undraggable). */
  pendingChipIds: Set<string>;
  /** Which identity this product's chips draw, or null for a topic with none. */
  gamePlatform: GamePlatform | null;
  /** The panel's one batched Roblox lookup; undefined until it lands. */
  robloxRenders: RobloxRenderMap | undefined;
}

export function UnassignedCard({
  seats,
  pendingChipIds,
  gamePlatform,
  robloxRenders,
}: UnassignedCardProps) {
  const t = useTranslations("admin.products.groupsPanel");

  return (
    <BoardLane
      id="group-target-unassigned"
      // toGroupId=null is the unassigned-inbox sentinel.
      drop={{ toGroupId: null }}
      edge="dashed"
    >
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <Inbox className="h-5 w-5 text-muted-foreground" />
          <Heading level={3} step="label">{t("unassigned.title")}</Heading>
          {seats.length > 0 && (
            <Badge variant="outline" className="ml-1">
              {seats.length}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {t("unassigned.subtitle")}
        </p>
      </CardHeader>
      <CardContent>
        {seats.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("unassigned.empty")}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {seats.map((p) => (
              <BoardCard
                key={p.seat_id}
                card={boardCardOf(p, p.seat_id, gamePlatform, robloxRenders)}
                busy={pendingChipIds.has(p.seat_id)}
              />
            ))}
          </div>
        )}
      </CardContent>
    </BoardLane>
  );
}
