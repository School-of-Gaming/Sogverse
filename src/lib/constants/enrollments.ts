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

/**
 * A seat's `is_live` or `is_held`, or an enrollment's `was_seated_at_a_session`,
 * as a read selected it. Whether a seat is live now (started and not yet ended)
 * or holds its place (not yet ended), and whether an enrollment's participant
 * was on the register of a session that has started, are the database's
 * answers, on the clock that stamped the instants — never this process's,
 * which runs apart from it, so a seat the database ended a moment ago would
 * still read as held on it. A read selects the computed field, or filters on
 * it (`.eq("is_live", true)`), and takes the answer as it comes.
 *
 * The generated row types every computed field as nullable; each answers for
 * every row, so a null is a broken read and throws.
 */
export function seatAnswer(answer: boolean | null): boolean {
  if (typeof answer !== "boolean") {
    throw new Error("a seat read selected a computed field and got no answer");
  }
  return answer;
}

/**
 * The placement holding a seat's place in its group — the group it is in now —
 * or null when it is unplaced, for a seat the database has already answered
 * holds its place (`is_live` or `is_held`). The TypeScript twin of
 * `is_held_placement`, the question `group_members_now()` asks, decided from
 * the database's instants alone and never this process's clock: on a held
 * seat, a placement holds its place while it is open or runs to the seat's own
 * end — a dated seat's, written at booking to run to the end of its date's
 * product-local day, or a club seat's whose end is already set. One that ends before the seat does was
 * a regroup's, out of that group. A seat holds at most one such placement, so
 * a second is a broken invariant and throws.
 */
export function openPlacementOf<T extends { ended_at: string | null }>(
  seat: { id: string; ended_at: string | null },
  placements: readonly T[],
): T | null {
  const seatEnd = seat.ended_at === null ? null : Date.parse(seat.ended_at);
  const held = placements.filter(
    (placement) =>
      placement.ended_at === null ||
      (seatEnd !== null && Date.parse(placement.ended_at) === seatEnd),
  );
  if (held.length > 1) {
    throw new Error(`seat ${seat.id} has ${held.length} held placements`);
  }
  return held.at(0) ?? null;
}
