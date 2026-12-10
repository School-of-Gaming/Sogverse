/**
 * SQLSTATE `P0037` — an admin edit refused because it would take away a date
 * booked on a product that sells seats by session: its slots or term
 * (`update_product`), a holiday calendar attached to it
 * (`set_product_holiday_calendars`), a cancellation of the session
 * (`cancel_session`), or an edit of a calendar it follows
 * (`update_holiday_calendar`). A session moved to another time of the same day
 * keeps its date, so it is not refused. The admin cancels those bookings first.
 */
export const TRIAL_BOOKINGS_OFF_PLAN_SQLSTATE = "P0037";

/**
 * The booked dates, product-local `YYYY-MM-DD` and ascending, that the refused
 * edit would take away, when the error is that refusal — the database's own,
 * or the product update route's, which forwards its code and words — and
 * `null` for anything else.
 *
 * The dates are read off the message, which `refuse_trial_bookings_off_plan`
 * raises in one fixed form; a revision rewording it rewords this pattern in
 * the same change. The failure mode if it does not is the surface's generic
 * failure line, never an edit that goes through.
 */
export function trialBookingsOffPlanDates(error: unknown): string[] | null {
  if (typeof error !== "object" || error === null) return null;
  if (!("code" in error) || error.code !== TRIAL_BOOKINGS_OFF_PLAN_SQLSTATE) {
    return null;
  }
  if (!("message" in error) || typeof error.message !== "string") return null;
  const list = /booked trial dates: ([\d, -]+);/.exec(error.message)?.[1];
  if (list === undefined) return null;
  return list.split(", ");
}

/** How many booked dates the refused edit would take away, or `null`. */
export function trialBookingsOffPlanCount(error: unknown): number | null {
  return trialBookingsOffPlanDates(error)?.length ?? null;
}
