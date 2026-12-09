"use client";

import { useLocale, useTranslations } from "next-intl";
import { formatDate, formatTime } from "@/lib/date-format";
import { zoneAbbrev } from "@/lib/products/format-product-schedule";
import type { PlannedSession } from "@/lib/planned-sessions";
import { useTimezone } from "@/providers";

/**
 * Whether a trial session has every seat its cap allows booked. A trial's cap
 * is per session, and an admin may still book onto a full one — this names the
 * state, it never refuses anything.
 */
function trialSessionIsFull(
  bookedCount: number,
  seatCount: number | null,
): boolean {
  return seatCount !== null && bookedCount >= seatCount;
}

/**
 * The words the admin surfaces say a trial session with: when it starts, in
 * the viewer's zone (named when it is not the product's), and how many are
 * booked on it against the product's per-session cap. One source for the
 * product page's list and the enrol picker's options, so the two read alike.
 */
export function useTrialSessionWords(
  productTimeZone: string,
  seatCount: number | null,
) {
  const t = useTranslations("admin.products.trialSessions");
  const locale = useLocale();
  const timeZone = useTimezone();

  return {
    when: (session: PlannedSession) => {
      const date = formatDate(session.startsAt, locale, {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone,
      });
      const time = formatTime(session.startsAt, locale, timeZone);
      const zone =
        timeZone === productTimeZone
          ? ""
          : ` ${zoneAbbrev(session.startsAt, locale, timeZone)}`;
      return t("when", { date, time: `${time}${zone}` });
    },
    /** The bookings against the cap, naming a full session full. */
    booked: (bookedCount: number) =>
      seatCount === null
        ? t("bookedUncapped", { booked: bookedCount })
        : t(trialSessionIsFull(bookedCount, seatCount) ? "bookedFull" : "booked", {
            booked: bookedCount,
            capacity: seatCount,
          }),
  };
}
