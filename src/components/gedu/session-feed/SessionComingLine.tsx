"use client";

import { Users } from "lucide-react";
import { useTranslations } from "next-intl";
import type { SessionFeedGamer } from "./types";

/**
 * Who is coming to a session that has not started — one quiet line on its card,
 * read-only, because the register cannot be marked before the start.
 *
 * It is the session's register (`expectedAtSession`), so it names exactly who
 * the register will hold: on a trial the gamers who booked this session, and on
 * a club the group as it stands, which repeats the roster beside the feed. That
 * is why it is one muted line and not a block of chips — on a club it says
 * nothing the page does not already say, and it must not compete with the notes
 * under it. Narrowing it to the products where it says something new is a
 * change to this component alone.
 */
export function SessionComingLine({
  coming,
}: {
  coming: readonly SessionFeedGamer[];
}) {
  const t = useTranslations("gedu.sessionFeed");

  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Users className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        {coming.length === 0
          ? t("comingNobody")
          : t("coming", {
              count: coming.length,
              names: coming.map((gamer) => gamer.firstName).join(", "),
            })}
      </span>
    </p>
  );
}
