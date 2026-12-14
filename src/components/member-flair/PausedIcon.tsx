"use client";

import { Pause } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { formatDate } from "@/lib/date-format";
import { cn } from "@/lib/cn";
import { useTimezone } from "@/providers";

/**
 * The admin's mark for a member who is paused now: their parent paused the
 * club, and they keep their place in the group without coming to its sessions.
 * A small pause glyph drawn directly after the member's name, on the name's own
 * line — it adds no line and no height, because the space beside a name is all
 * a chip or a roster row has to spare.
 *
 * **An admin's alone.** A pause is a payment fact, and only a parent and an
 * admin think in it; an educator meets the same child as a planned absence, on
 * the cards of the sessions they will miss, and no educator's or trainee's
 * surface draws this.
 *
 * The detail is in the title and the accessible name: the first session back,
 * as a weekday and date in the viewer's zone, when there is one to name — never
 * a billing date. The glyph is in the info ink, and in the warning ink when the
 * planned return has passed and the child is still paused because the payment
 * to restart did not go through: a problem an admin has to raise with the
 * family.
 *
 * Renders nothing for a member who is not paused, so every call site is a bare
 * one-liner; a pause only scheduled ahead is not "paused" and shows nothing.
 */
export function PausedIcon({
  paused,
  firstSessionBackAt,
  overdue = false,
}: {
  paused: boolean;
  firstSessionBackAt: string | null;
  overdue?: boolean;
}) {
  const t = useTranslations("memberFlair");
  const locale = useLocale();
  const timeZone = useTimezone();
  if (!paused) return null;

  const label = overdue
    ? t("pausedOverdue")
    : firstSessionBackAt === null
      ? t("paused")
      : t("pausedBack", {
          date: formatDate(firstSessionBackAt, locale, {
            weekday: "short",
            day: "numeric",
            month: "short",
            timeZone,
          }),
        });

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex shrink-0 items-center",
        overdue ? "text-warning" : "text-info",
      )}
    >
      <Pause className="h-3 w-3" aria-hidden />
    </span>
  );
}
