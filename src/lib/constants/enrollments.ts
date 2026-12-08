// Constants and predicates of a family's enrollments, their seats and the
// purchases that start them. Pricing constants live in
// src/lib/constants/pricing.ts.

/**
 * How long a Stripe Checkout Session stays payable. **This bounds a stale tab,
 * not a seat**: nothing is held while a parent pays, so an expiring session
 * releases nothing and the expiry event is not even handled.
 *
 * What it does bound is a session left open and paid much later. The Session
 * bakes in the amount at creation, so a forgotten tab is a payable snapshot of a
 * price that may since have changed — and the seat it creates starts
 * whenever the payment does, long after the parent looked at the product. Thirty
 * minutes is Stripe's minimum, and the shortest honest answer to "is this page
 * still the offer we made?".
 */
export const CHECKOUT_SESSION_LIFETIME_MINUTES = 30;

/**
 * How the confirmation page waits for the seat a paid Checkout Session
 * bought. Stripe waits on our webhook for up to ten seconds before redirecting,
 * so the row is normally there on the first server render and neither of these
 * is ever used; they govern the edge path where the webhook failed or ran long.
 *
 * The wait is bounded on purpose. An unbounded poll under "this only takes a
 * moment" is a lie the page tells forever when the row is never coming — the
 * parent needs to be told to check My SOG or contact us, not left spinning.
 */
export const CONFIRMATION_POLL_INTERVAL_MS = 2_000;
export const CONFIRMATION_POLL_TIMEOUT_MS = 30_000;

/** An instant as the database hands it over, or already parsed. */
type Instant = string | Date;

function toTime(instant: Instant): number {
  return typeof instant === "string" ? Date.parse(instant) : instant.getTime();
}

/**
 * Whether a seat is live at `now`: started, and not yet ended — the TypeScript
 * twin of the database's `is_live_seat()`. A seat is a period, so `ended_at`
 * being null is not enough on its own: a period may start or end at an instant
 * still in the future. `now` is the caller's clock, never read here, so a
 * surface re-deriving on a shared clock gets one answer per tick.
 */
export function isLiveSeat(
  startedAt: Instant,
  endedAt: Instant | null,
  now: Date,
): boolean {
  const at = now.getTime();
  return toTime(startedAt) <= at && (endedAt === null || at < toTime(endedAt));
}

/**
 * Whether a seat holds its place at `now`: started or still to come, and not
 * ended — the twin of the database's `is_held_seat()`. It is the question a
 * place on a product is refused on (a second seat, a waitlist entry), where a
 * seat dated to start later already counts.
 */
export function isHeldSeat(endedAt: Instant | null, now: Date): boolean {
  return endedAt === null || now.getTime() < toTime(endedAt);
}

/**
 * `isLiveSeat` as a PostgREST filter on `seats`, for a query that narrows to
 * the seats live at `now` in the database rather than after the read:
 * `.or(liveSeatFilter(now))`. The same comparison as `isLiveSeat` and
 * `is_live_seat()`, never `ended_at` null alone.
 */
export function liveSeatFilter(now: Date): string {
  const at = quotedInstant(now);
  return `and(started_at.lte.${at},or(ended_at.is.null,ended_at.gt.${at}))`;
}

/**
 * `isHeldSeat` as a PostgREST filter on `seats`: `.or(heldSeatFilter(now))`.
 * The same comparison as `isHeldSeat` and `is_held_seat()`.
 */
export function heldSeatFilter(now: Date): string {
  const at = quotedInstant(now);
  return `ended_at.is.null,ended_at.gt.${at}`;
}

/**
 * An instant as a value inside a PostgREST logic tree: quoted, because its
 * `.` and `:` are reserved characters there.
 */
function quotedInstant(now: Date): string {
  return `"${now.toISOString()}"`;
}

/**
 * A seat's open placement — the group it is in now when the seat is live — or
 * null when it is unplaced. The TypeScript twin of the open placement
 * `group_members_now()` reads. A seat holds at most one open placement, so a
 * second is a broken invariant and throws.
 */
export function openPlacementOf<T extends { ended_at: string | null }>(
  seatId: string,
  placements: readonly T[],
): T | null {
  const open = placements.filter((placement) => placement.ended_at === null);
  if (open.length > 1) {
    throw new Error(`seat ${seatId} has ${open.length} open placements`);
  }
  return open.at(0) ?? null;
}
