"use client";

import { useLocale, useTranslations } from "next-intl";
import { formattingLocale } from "@/lib/constants/locales";
import { formatDate, formatDateOnly, formatTime } from "@/lib/date-format";
import { zoneAbbrev } from "@/lib/products/format-product-schedule";
import type { PlannedSession } from "@/lib/planned-sessions";
import type { TrialBookingsOffPlan } from "@/services/products/trial-bookings-off-plan";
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
 * the viewer's zone (named when it is not the product's), and the seats its
 * bookings leave under the product's per-session cap. One source for the
 * sessions board's lanes and the participant picker's dates, so the two read
 * alike.
 */
export function useTrialSessionWords(
  productTimeZone: string,
  seatCount: number | null,
) {
  const t = useTranslations("admin.products.trialSessions");
  const locale = useLocale();
  const timeZone = useTimezone();

  return {
    when: (session: Pick<PlannedSession, "startsAt">) => {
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
    /**
     * The seats left under the cap, or Full; with no cap, the bookings, since
     * nothing is left over.
     */
    availability: (bookedCount: number) =>
      seatCount === null
        ? t("bookedUncapped", { booked: bookedCount })
        : trialSessionIsFull(bookedCount, seatCount)
          ? t("full")
          : t("seatsLeft", { count: seatCount - bookedCount }),
  };
}

/**
 * The sentence an edit refused for taking booked trial dates away says, in the
 * reader's locale: the upcoming bookings to cancel first, the dates whose
 * session has already run and which only the next day frees, or both. One
 * source for the product form and the holiday calendar form.
 *
 * The dates read "12 Jan, 19 Jan and 26 Jan". Each is a product-local
 * calendar date with no time of day, so it is formatted as a zoneless date,
 * never moved into the viewer's zone.
 */
export function useTrialBookingsOffPlanSentence(): (
  stranded: TrialBookingsOffPlan,
) => string {
  const t = useTranslations("admin.products.trialSessions");
  const locale = useLocale();
  const list = (dates: readonly string[]) =>
    new Intl.ListFormat(formattingLocale(locale), {
      type: "conjunction",
      style: "long",
    }).format(
      dates.map((date) =>
        formatDateOnly(date, locale, { day: "numeric", month: "short" }),
      ),
    );
  return ({ upcoming, alreadyRun }) => {
    if (alreadyRun.length === 0) {
      return t("offPlanUpcoming", { dates: list(upcoming) });
    }
    if (upcoming.length === 0) {
      return t("offPlanAlreadyRun", { dates: list(alreadyRun) });
    }
    return t("offPlanBoth", {
      upcoming: list(upcoming),
      alreadyRun: list(alreadyRun),
    });
  };
}
