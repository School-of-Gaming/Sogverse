import type { ProductType } from "@/types";

/**
 * How a product sells its seats.
 *
 * - `open_ended` — a seat runs from the moment it is written until somebody
 *   ends it: a club, a camp, an event.
 * - `by_session` — a seat is one date of the product, the product-local day of
 *   the one session it was booked for, and carries that date
 *   (`seats.session_date`): a trial. Its cap is per date, it is booked and
 *   cancelled a date at a time, and it is never moved or switched to another
 *   product: an admin moves it to another date, or demotes it into a date's
 *   line.
 */
export type SeatShape = "open_ended" | "by_session";

/**
 * The one map from product type to seat shape in the app. Every rule about
 * the shape asks it rather than naming a type. Its twin in the database is
 * `sells_seats_by_session()`, and a DB test sweeping every product type holds
 * the two equal.
 */
const SEAT_SHAPE = {
  consumer_club: "open_ended",
  municipality_club: "open_ended",
  camp: "open_ended",
  event: "open_ended",
  trial: "by_session",
} as const satisfies Record<ProductType, SeatShape>;

export function seatShape(productType: ProductType): SeatShape {
  return SEAT_SHAPE[productType];
}

/** Whether a product of this type sells its seats one date at a time. */
export function sellsSeatsBySession(productType: ProductType): boolean {
  return seatShape(productType) === "by_session";
}
