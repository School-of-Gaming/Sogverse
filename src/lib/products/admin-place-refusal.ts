import { datedSeatRefusal } from "./dated-seat-refusal";

/**
 * The sentence an admin route answers with when the database refuses to give a
 * participant a place an admin asked for — a seat (`admin_enroll_participant`)
 * or a place in a date's line (`admin_add_to_waitlist`) — or `null` for a
 * refusal that is not one of these. The two functions refuse the participant
 * in the same words, so both routes say the same thing.
 *
 * Matched on a distinctive fragment of each `check_violation`, because every
 * one interpolates ids. The routes answer in English, and the picker shows the
 * sentence as it comes.
 */
export function adminPlaceRefusal(message: string): string | null {
  if (message.includes("not open to parents")) {
    return "This product is not open to parents — tick For parents on it first, or pick a child instead.";
  }
  if (message.includes("not open to gamers")) {
    return "This product is not open to gamers — it is for parents only, so pick the parent instead.";
  }
  if (message.includes("has no linked parent")) {
    return "This gamer has no linked parent, so there is nobody to attribute the seat to.";
  }
  if (message.includes("waitlist is not enabled")) {
    return "This product's waitlist is off.";
  }
  // A date's own gates: the picker offers only planned sessions not yet ended
  // and not cancelled, so these are the races between opening it and pressing
  // Add, and the gamer's own trial history.
  return datedSeatRefusal(message);
}
