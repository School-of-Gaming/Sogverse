/**
 * SQLSTATE `P0037` — an admin edit refused because it would take away a date
 * booked on a product that sells seats by session: its slots or term
 * (`update_product`), a holiday calendar attached to it
 * (`set_product_holiday_calendars`), a cancellation of the session
 * (`cancel_session`), or an edit of a calendar it follows
 * (`update_holiday_calendar`). A session moved to another time of the same day
 * keeps its date, so it is not refused. The admin cancels the upcoming
 * bookings first; a date whose session has already run holds its booking
 * until midnight, and the change waits for the next day.
 */
export const TRIAL_BOOKINGS_OFF_PLAN_SQLSTATE = "P0037";

/**
 * The booked dates a refused edit would take away, each list product-local
 * `YYYY-MM-DD` and ascending, either possibly empty but never both: `upcoming`,
 * the bookings the admin cancels first, and `alreadyRun`, the dates whose
 * session has already run, which no cancellation frees.
 */
export interface TrialBookingsOffPlan {
  upcoming: string[];
  alreadyRun: string[];
}

/**
 * The dates the refused edit would take away, when the error is that refusal
 * — the database's own, or the product update route's, which forwards its code
 * and words — and `null` for anything else.
 *
 * The dates are read off the message, which `refuse_trial_bookings_off_plan`
 * raises in one fixed form; a revision rewording it rewords this pattern in
 * the same change. The failure mode if it does not is the surface's generic
 * failure line, never an edit that goes through.
 */
export function trialBookingsOffPlanDates(
  error: unknown,
): TrialBookingsOffPlan | null {
  if (typeof error !== "object" || error === null) return null;
  if (!("code" in error) || error.code !== TRIAL_BOOKINGS_OFF_PLAN_SQLSTATE) {
    return null;
  }
  if (!("message" in error) || typeof error.message !== "string") return null;
  const lists = /upcoming \[([\d, -]*)\], already run \[([\d, -]*)\]/.exec(
    error.message,
  );
  if (lists === null) return null;
  const dates = (list: string) => (list === "" ? [] : list.split(", "));
  return { upcoming: dates(lists[1]), alreadyRun: dates(lists[2]) };
}
