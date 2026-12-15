import { z } from "zod";
import { groupFallbackOrdinal } from "@/lib/group-label";
import { holidayBreakRows } from "@/lib/holiday-breaks";
import { Constants } from "@/types";

/**
 * Runtime contract for `get_admin_dashboard`, the single JSONB document behind
 * the admin dashboard. The generated type is `Json`, so this schema is the
 * structure — written from the RPC body in the migration that created it, and
 * parsed against real Postgres output by the db test in CI, which is what keeps
 * the two honest.
 *
 * **The vocabulary is the database's**, deliberately: `product_type`, seat
 * counts as `active_count` / `seat_count` (null meaning uncapped), calendar
 * dates as bare `YYYY-MM-DD` strings, weekdays as `0 = Monday … 6 = Sunday`
 * exactly as `schedule_slots.weekday` stores them. The page renames what it
 * renders; a wire shape that renamed them first would only have to be
 * translated back to be checked against the function.
 *
 * **Everything here is a fact, not a view.** Sections 1–3 arrive counted
 * because counting is a query's job; section 4 arrives as raw calendar facts
 * because resolving them into weeks is what week navigation *is*, and doing it
 * server-side would cost a round trip per week.
 */

/** One product name, in one locale. */
const productName = z.object({
  locale: z.string(),
  name: z.string(),
});

/**
/**
 * Where an uncertified Gedu stands on the two things an admin certifies
 * against.
 *
 * `contract_accepted_at` is when this candidate accepted the *current* contract
 * version, or null. Null covers two situations the section does not tell apart
 * on purpose — never signed anything, and signed an older version — because
 * what an admin is deciding against is the terms in force today, and both
 * answers to that are "not yet". It informs the decision and gates nothing:
 * certification remains the platform's only blocking lever over an educator,
 * and an unsigned candidate is still certifiable.
 *
 * `criminal_record_check_at` is when an admin recorded seeing this candidate's
 * criminal record extract, or null where none has been recorded. The flag behind
 * it is deliberately not on the wire: the moment is stamped exactly when the flag
 * is set and cleared with it, so a second field could only ever contradict the
 * first. It informs the certification decision on the same terms as the contract
 * stamp beside it and gates nothing either.
 */
export const adminDashboardGeduCertification = z.object({
  contract_accepted_at: z.string().nullable(),
  criminal_record_check_at: z.string().nullable(),
});

/**
 * One Gedu with something open for an admin — never two entries for one
 * person. `created_at` is sent rather than a wait in days because "registered
 * 12 days ago" is relative-time copy, and where the clock for that comes from
 * is the page's business.
 *
 * `certification` is null once the Gedu is certified, and otherwise carries the
 * standings above. `team_profile_awaiting_review` is true while their team
 * profile is marked ready and not yet public. At least one of the two is open
 * for every entry: a certified Gedu with nothing waiting is not listed.
 */
export const adminDashboardGeduTask = z.object({
  id: z.string(),
  first_name: z.string(),
  last_name: z.string(),
  created_at: z.string(),
  certification: adminDashboardGeduCertification.nullable(),
  team_profile_awaiting_review: z.boolean(),
});

/**
 * A group with nobody teaching it — the shape both unstaffed-group arrays are
 * built from, because they carry the same fact and differ only in whether
 * anybody is in the group.
 */
export const adminDashboardGroupWithoutGedu = z.object({
  id: z.string(),
  /** Null when the group was never named — its label is `groupLabel()`'s. */
  name: z.string().nullable(),
  fallback_ordinal: groupFallbackOrdinal,
});

/**
 * People queueing while seats stand open — both halves, because the line an
 * admin reads names both ("4 waitlisted · 2 seats open"). Null on a product
 * where the situation does not arise at all: no queue, no cap, or no free seat.
 *
 * There is a fourth way for it to be null, and it is the one worth
 * knowing about: **every open seat already carries a live seat offer.** The
 * attention queue is a list of things for an admin to do, and once the families
 * have been asked there is nothing to do but wait — so the product drops out,
 * and a decline or an expiry puts it back on its own.
 */
export const adminDashboardWaitlistPressure = z.object({
  waitlist_count: z.number(),
  open_seats: z.number(),
  /**
   * How many waitlisted families on this product are currently holding a live
   * offer. Always strictly less than `open_seats` — that inequality is what
   * kept the product in the list — and it is here so the line can explain
   * itself rather than leaving an admin to wonder why a queue of four beside
   * two open seats sometimes shows and sometimes does not.
   */
  live_offer_count: z.number(),
});

/**
 * The same pressure on one date of a product selling seats by session, whose
 * cap and waitlist are per date: a free seat on one date is nothing to the
 * line of another.
 */
export const adminDashboardDatedWaitlistPressure = adminDashboardWaitlistPressure.extend({
  session_date: z.string(),
  starts_at: z.string(),
});

/**
 * A live product with at least one thing wrong with it. A product with nothing
 * wrong is absent from the list entirely, so every entry here has at least one
 * of the seven issues populated.
 *
 * The issues are facts, not sentences: the page words and orders them, because
 * the wording is translated copy and the order is a ranking the page owns.
 */
export const adminDashboardAttentionProduct = z.object({
  id: z.string(),
  product_type: z.enum(Constants.public.Enums.product_type),
  translations: z.array(productName),
  /** Active seats sitting in no group. */
  unassigned_count: z.number(),
  /** Groups with at least one active member and no gedu assigned. */
  groups_without_gedu: z.array(adminDashboardGroupWithoutGedu),
  /**
   * Groups with no gedu assigned and nobody in them either.
   *
   * A sibling key rather than a flag on the objects above, because the page
   * ranks the two differently — an empty unstaffed group is a loose end, not a
   * child nobody is looking after — and the ranking maps one wire fact onto one
   * kind of issue. The two arrays are disjoint by construction, and a group
   * somebody is assigned to is in neither.
   *
   * It puts a product in the queue on its own: an admin pre-building next
   * term's groups has not made a mistake, which is what decides where the line
   * sits rather than whether it is shown at all.
   */
  empty_groups_without_gedu: z.array(adminDashboardGroupWithoutGedu),
  /** Null on a product selling seats by session, whose pressure is per date. */
  waitlist: adminDashboardWaitlistPressure.nullable(),
  /**
   * Each bookable date of a product selling seats by session with the same
   * pressure, soonest first. Empty on every other product.
   */
  dated_waitlist: z.array(adminDashboardDatedWaitlistPressure),
  /**
   * The primary gedu fee is unset. A fee of *zero* is a volunteer session —
   * a decision somebody made — and never flagged; the assistant fee is never
   * flagged at all, because unset there means "no assistant".
   */
  missing_gedu_fee: z.boolean(),
  /** Municipality clubs only; false everywhere else by construction. */
  missing_municipality_fee: z.boolean(),
  /**
   * The club names no invoice customer. Municipality clubs only, on the
   * same terms as the fee above — the column the flag reads is one the CHECK
   * forbids on every other product type.
   *
   * It puts a club in the queue on its own. The link is nullable because a club
   * is created before anybody has agreed who pays for it, and by the time it
   * starts both the fee and the buyer are meant to be set; a club still missing
   * one is an admin omission rather than an ordinary state.
   */
  missing_invoice_customer: z.boolean(),
});

/** One recurring session slot, in the product's own timezone. */
export const adminDashboardScheduleSlot = z.object({
  /** 0 = Monday … 6 = Sunday, matching `schedule_slots.weekday`. */
  weekday: z.number(),
  /** `HH:MM` wall clock in the product's zone. */
  start_time: z.string(),
  duration_minutes: z.number(),
});

/**
 * One planned session inside the product's window, from the database's plan.
 *
 * `session_date` is the bare calendar date in the product's own zone — the
 * date a cancellation names — and the two instants are the session's start
 * and end, so the page converts them into the reader's zone with no wall clock
 * of its own. `cancelled_group_ids` is every group of the product that
 * cancelled this date, empty when none did.
 */
export const adminDashboardPlannedSession = z.object({
  session_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  starts_at: z.string(),
  ends_at: z.string(),
  cancelled_group_ids: z.array(z.string()),
  /**
   * What this session counts against the product's `seat_count`. A trial's cap
   * is per session, so on a trial it is the seats booked on this session; on
   * every other type it is the product's `active_count`.
   */
  held_count: z.number(),
});

/**
 * One product the schedule window still has something to say about, with the
 * calendar facts a week resolves from.
 *
 * The set is every product effectively pending or running, plus a tail: a run
 * whose end date fell in the last thirty days still has occurrences in the weeks
 * of history the view can step back through — thirty days is three or four whole
 * back-weeks depending on which weekday today is, not a fixed count. Cancelled
 * and completed products are absent — they are history, whatever their slots
 * still say.
 */
export const adminDashboardScheduleProduct = z.object({
  id: z.string(),
  product_type: z.enum(Constants.public.Enums.product_type),
  translations: z.array(productName),
  timezone: z.string(),
  start_date: z.string(),
  /** Null only on a consumer club, whose run is open-ended. */
  end_date: z.string().nullable(),
  /** Null is uncapped — not "no seats". */
  seat_count: z.number().nullable(),
  active_count: z.number(),
  waitlist_count: z.number(),
  schedule_slots: z.array(adminDashboardScheduleSlot),
  /**
   * Every group the product has — including a group nothing else on the page
   * mentions, because "every group cancelled this date" is a statement about
   * all of them.
   */
  group_ids: z.array(z.string()),
  /**
   * Every planned session inside the schedule window, soonest first, the term
   * already applied. A cancellation is per group while this page is per
   * product, so the page decides each date from these and the groups above
   * together: every group cancelled, some of them, or none.
   */
  planned_sessions: z.array(adminDashboardPlannedSession),
  /**
   * The holiday breaks inside the schedule window, each with the sessions it
   * withdrew. A planned date is never a holiday, so no cancellation above is
   * on one.
   */
  holiday_breaks: holidayBreakRows,
});

/** The whole document `get_admin_dashboard` returns. */
export const adminDashboardSnapshot = z.object({
  gedu_tasks: z.array(adminDashboardGeduTask),
  attention_products: z.array(adminDashboardAttentionProduct),
  schedule_products: z.array(adminDashboardScheduleProduct),
});

/**
 * The compile-time shapes, derived from the schemas above so the wire contract
 * and the types can't drift. Re-exported through `@/types` so consumers keep a
 * single import surface.
 */
export type AdminDashboardGeduTask = z.infer<typeof adminDashboardGeduTask>;
export type AdminDashboardGroupWithoutGedu = z.infer<
  typeof adminDashboardGroupWithoutGedu
>;
export type AdminDashboardWaitlistPressure = z.infer<
  typeof adminDashboardWaitlistPressure
>;
export type AdminDashboardAttentionProduct = z.infer<
  typeof adminDashboardAttentionProduct
>;
export type AdminDashboardScheduleSlot = z.infer<
  typeof adminDashboardScheduleSlot
>;
export type AdminDashboardPlannedSession = z.infer<
  typeof adminDashboardPlannedSession
>;
export type AdminDashboardScheduleProduct = z.infer<
  typeof adminDashboardScheduleProduct
>;
export type AdminDashboardSnapshot = z.infer<typeof adminDashboardSnapshot>;
