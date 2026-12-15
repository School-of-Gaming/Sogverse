/**
 * The sentence an admin route answers with when the database refuses to put a
 * participant on one date of a product selling seats by session — the gates
 * every admin booking of a date passes, whether it is an enrolment, a promotion
 * from the date's waitlist or a move from another date — or `null` for a
 * refusal that is not one of them.
 *
 * Matched on a distinctive fragment of each `check_violation` the database
 * raises rather than on the whole message, because each interpolates ids and
 * dates. The routes answer in English, as every admin route does, and the
 * board and the picker show the sentence as it comes.
 */
export function datedSeatRefusal(message: string): string | null {
  // A move's own two refusals come first: they are about the date the booking
  // is on, and the second shares its wording with the target date's refusal.
  if (message.includes("only a booking still held can be moved")) {
    return "This booking has already ended, so it can't be moved.";
  }
  if (message.includes("so it stays as it ran")) {
    return "This booking's session has already ended, so it stays as it ran.";
  }
  if (message.includes("names the session it is for")) {
    return "Choose the session this gamer is coming to.";
  }
  if (message.includes("has already ended")) {
    return "That session has already ended — choose a later one.";
  }
  if (message.includes("is cancelled")) {
    return "That session is cancelled — choose another.";
  }
  if (message.includes("has no session planned")) {
    return "There is no session on that date — choose another.";
  }
  if (message.includes("has already attended")) {
    return "This gamer has already been to a session of this trial.";
  }
  if (message.includes("with no attendance mark yet")) {
    return "This gamer's last session of this trial isn't marked yet. Mark their attendance first.";
  }
  return null;
}
