/**
 * SQLSTATE `P0037` — an admin edit refused because it would move or remove
 * the session of a booking held on a trial: the trial's slots, zone or term
 * (`update_product`), a holiday calendar attached to it
 * (`set_product_holiday_calendars`), a cancellation of the session
 * (`cancel_session`), or an edit of a calendar it follows
 * (`update_holiday_calendar`). The admin cancels those bookings first.
 */
export const TRIAL_BOOKINGS_OFF_PLAN_SQLSTATE = "P0037";

/**
 * How many bookings the refused edit would strand, when the error is that
 * refusal — the database's own, or the product update route's, which forwards
 * its code and words — and `null` for anything else.
 *
 * The count is read off the message, which `refuse_trial_bookings_off_plan`
 * raises in one fixed form; a revision rewording it rewords this pattern in
 * the same change. The failure mode if it does not is the surface's generic
 * failure line, never an edit that goes through.
 */
export function trialBookingsOffPlanCount(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  if (!("code" in error) || error.code !== TRIAL_BOOKINGS_OFF_PLAN_SQLSTATE) {
    return null;
  }
  if (!("message" in error) || typeof error.message !== "string") return null;
  const count = /session of (\d+) trial booking/.exec(error.message)?.[1];
  return count === undefined ? null : Number(count);
}
