import type { SessionSeatCount } from "@/services/groups/groups.contracts";
import type { TrialWaitlistRefusalCode } from "@/services/enrollments/trial-booking-refusal";

/**
 * **The dates a family picks from on a product that sells its seats by
 * session**, and what picking each one does.
 *
 * The list is the database's: `get_session_seat_counts` already answers with
 * the planned sessions whose booking has not closed, up to the booking horizon,
 * which is the window the family's booking is held to. This module removes the
 * dates every group has cancelled, which the read lists so that the admin can
 * see them, and reads each remaining date's room against the product's cap,
 * which is per date.
 *
 * Pure, so the picker's rules are tested without a panel around them.
 */

/**
 * What a date offers the family.
 *
 * - `room` — it can be booked.
 * - `waitlist` — it is full and the product keeps a waitlist, so picking it
 *   joins that date's line (each date keeps its own).
 * - `full` — it is full and there is no line to join; shown, never picked.
 */
export type SessionDateAvailability = "room" | "waitlist" | "full";

export interface SessionDateChoice {
  /**
   * The product's own key for the date, sent with the booking exactly as the
   * database listed it — never a date worked out in the viewer's zone.
   */
  date: string;
  startsAt: Date;
  endsAt: Date;
  availability: SessionDateAvailability;
  /**
   * Places left under the cap, floored at zero — a cap is soft on paid
   * bookings, so a date can hold more than it allows. `null` with no cap.
   */
  placesLeft: number | null;
}

export interface SessionDateCap {
  /** The product's per-date cap (`products.seat_count`), `null` for none. */
  seatCount: number | null;
  /** Whether a full date offers its waitlist (`products.waitlist_enabled`). */
  waitlistEnabled: boolean;
}

/** The dates a family may pick from, soonest first, as the read lists them. */
export function sessionDateChoices(
  sessions: readonly SessionSeatCount[],
  { seatCount, waitlistEnabled }: SessionDateCap,
): SessionDateChoice[] {
  return sessions
    .filter(({ session }) => !session.cancelled)
    .map(({ session, bookedCount }) => {
      const placesLeft =
        seatCount === null ? null : Math.max(0, seatCount - bookedCount);
      return {
        date: session.date,
        startsAt: session.startsAt,
        endsAt: session.endsAt,
        availability:
          placesLeft === null || placesLeft > 0
            ? "room"
            : waitlistEnabled
              ? "waitlist"
              : "full",
        placesLeft,
      };
    });
}

/**
 * The date picked for the family before they pick one: the soonest with room.
 * A date that only offers its waitlist is never picked for them, so with
 * nothing to book the parent chooses.
 */
export function defaultSessionDate(
  choices: readonly SessionDateChoice[],
): string | null {
  return choices.find(({ availability }) => availability === "room")?.date ?? null;
}

/**
 * The parent's pick, while it can still be acted on. A date that has left the
 * list (its booking closed, or every group cancelled it) or filled with no line
 * to join is no longer a pick, and the parent chooses again — nothing moves the
 * selection to a date they did not choose.
 */
export function selectedSessionDate(
  choices: readonly SessionDateChoice[],
  picked: string | null,
): SessionDateChoice | null {
  if (picked === null) return null;
  const choice = choices.find(({ date }) => date === picked);
  return choice === undefined || choice.availability === "full" ? null : choice;
}

/** What the button does with the picked date, or `null` with none picked. */
export function sessionDateAction(
  choice: SessionDateChoice | null,
): "book" | "waitlist" | null {
  if (choice === null) return null;
  switch (choice.availability) {
    case "room":
      return "book";
    case "waitlist":
      return "waitlist";
    case "full":
      return null;
  }
}

/**
 * The refusals that are about the date picked rather than the gamer, which the
 * panel shows beside the dates: the date is no longer on offer, or it has room
 * after all. The rest — tried already, booked already, waiting for another
 * date, the last session not yet checked off — are about the gamer and stay by
 * the button.
 */
const DATE_REFUSALS: ReadonlySet<TrialWaitlistRefusalCode> = new Set([
  "trial_session_required",
  "trial_no_session",
  "trial_session_ended",
  "trial_session_beyond_horizon",
  "trial_session_cancelled",
  "trial_session_has_room",
] satisfies TrialWaitlistRefusalCode[]);

export function isDateRefusal(code: TrialWaitlistRefusalCode): boolean {
  return DATE_REFUSALS.has(code);
}
