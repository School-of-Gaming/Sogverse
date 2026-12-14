"use client";

import { Pause } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { formatDate } from "@/lib/date-format";
import { cn } from "@/lib/cn";
import { useTimezone } from "@/providers";

/**
 * The staff mark for a member who is paused now: their parent paused the club,
 * and they keep their place in the group without coming to its sessions. It
 * names the first session they can join again, as a weekday and date in the
 * viewer's zone, when there is one to name — never a billing date.
 *
 * Renders nothing for a member who is not paused, so every call site is a bare
 * one-liner; a pause only scheduled ahead is not "paused" and shows nothing.
 *
 * `overdue` is the admin's alone: the planned return has passed and the child
 * is still paused because the payment to restart did not go through. Only the
 * admin groups panel's data carries it, so an educator's roster can never say
 * anything about payment.
 *
 * **It is told apart from the newcomer badge and from every absence by its
 * glyph and its ink**: a pause icon in the quiet ink, where the newcomer badge
 * is a green star and an absence is a mark on a session, never on the roster.
 * The overdue mark takes the warning ink, because it is a problem an admin has
 * to raise with the family.
 */
export function PausedMark({
  paused,
  firstSessionBackAt,
  overdue = false,
  className,
}: {
  paused: boolean;
  firstSessionBackAt: string | null;
  overdue?: boolean;
  className?: string;
}) {
  const t = useTranslations("memberFlair");
  const locale = useLocale();
  const timeZone = useTimezone();
  if (!paused) return null;

  const date =
    firstSessionBackAt === null
      ? null
      : formatDate(firstSessionBackAt, locale, {
          weekday: "short",
          day: "numeric",
          month: "short",
          timeZone,
        });
  const text = overdue
    ? t("pausedOverdue")
    : date === null
      ? t("paused")
      : t("pausedBack", { date });

  return (
    <span
      title={!overdue && date !== null ? t("pausedBackLabel", { date }) : undefined}
      className={cn(
        "inline-flex min-w-0 shrink-0 items-center gap-1 rounded-full border border-border px-1.5 py-0 text-[10px] font-medium leading-4",
        overdue ? "text-warning" : "text-muted-foreground",
        className,
      )}
    >
      <Pause className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </span>
  );
}
