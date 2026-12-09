import { ApiError } from "@/lib/api/api-error";
import { findOption } from "@/lib/type-guards";

/**
 * **Why a trial booking can be refused, as codes the shop's panel translates.**
 *
 * The booking route discloses the database's refusals verbatim, and most of
 * them read well enough as they stand — "registration has not yet opened". A
 * trial's do not: they are raised about one session, name the product's id and
 * the date in the database's own form, and say "trial" where the family reads
 * a free session. So the route swaps each for a code, and the panel picks a
 * sentence of its own in the reader's language.
 *
 * `session_required` is the one the route raises itself, before the database
 * is asked: a trial booked with no session named.
 */
export const TRIAL_BOOKING_REFUSAL_CODES = {
  sessionRequired: "trial_session_required",
  noSession: "trial_no_session",
  sessionStarted: "trial_session_started",
  beyondHorizon: "trial_session_beyond_horizon",
  sessionCancelled: "trial_session_cancelled",
  alreadyAttended: "trial_already_attended",
  alreadyBooked: "trial_already_booked",
  previousSessionUnmarked: "trial_previous_session_unmarked",
} as const;

export type TrialBookingRefusalCode =
  (typeof TRIAL_BOOKING_REFUSAL_CODES)[keyof typeof TRIAL_BOOKING_REFUSAL_CODES];

const CODES: readonly TrialBookingRefusalCode[] = Object.values(
  TRIAL_BOOKING_REFUSAL_CODES,
);

/** The refusal the route answers a trial booking that names no session with. */
export function trialSessionRequiredError(): ApiError {
  return new ApiError(
    "A trial booking names the session it is for",
    400,
    TRIAL_BOOKING_REFUSAL_CODES.sessionRequired,
  );
}

/**
 * How each refusal is recognised: by the fixed words of the database's
 * message, because every one of them shares its SQLSTATE with refusals that
 * are disclosed as they stand (the same reason `consent-refusal.ts` matches on
 * text). The messages are owned by the functions that raise them —
 * `planned_session_period`, `bookable_seat_period` and `create_booking`'s
 * already-enrolled gate — and a revision rewording one must reword its pattern
 * here in the same change. The failure mode if it does not is the raw sentence
 * reaching the parent, never a booking that goes through.
 *
 * The already-booked match is `create_booking`'s gate for every product, and
 * it means "booked already" only because the caller asks this of a trial
 * alone: a trial seat holds its place until its session ends.
 */
const REFUSALS: readonly {
  pattern: RegExp;
  code: TrialBookingRefusalCode;
  status: number;
  message: string;
}[] = [
  {
    pattern: /has no session planned on /,
    code: TRIAL_BOOKING_REFUSAL_CODES.noSession,
    status: 400,
    message: "There is no session on that date",
  },
  {
    pattern: /^the session of trial .+ has already started$/,
    code: TRIAL_BOOKING_REFUSAL_CODES.sessionStarted,
    status: 400,
    message: "That session has already started",
  },
  {
    pattern: /^the session of trial .+ is beyond the booking horizon$/,
    code: TRIAL_BOOKING_REFUSAL_CODES.beyondHorizon,
    status: 400,
    message: "That session is too far ahead to book yet",
  },
  {
    pattern: /^the session of trial .+ is cancelled$/,
    code: TRIAL_BOOKING_REFUSAL_CODES.sessionCancelled,
    status: 400,
    message: "That session is cancelled",
  },
  {
    pattern: /has already attended trial /,
    code: TRIAL_BOOKING_REFUSAL_CODES.alreadyAttended,
    status: 400,
    message: "This trial has already been attended",
  },
  {
    pattern: /has an earlier session of trial .+ with no attendance mark yet$/,
    code: TRIAL_BOOKING_REFUSAL_CODES.previousSessionUnmarked,
    status: 409,
    message: "The last session booked has not been marked yet",
  },
  {
    pattern: /already holds a seat on this product$/,
    code: TRIAL_BOOKING_REFUSAL_CODES.alreadyBooked,
    status: 409,
    message: "A session of this trial is already booked",
  },
];

/** Read a string `message` off an unknown thrown value. */
function messageOf(value: unknown): string | null {
  if (value instanceof Error) return value.message;
  if (typeof value !== "object" || value === null || !("message" in value)) {
    return null;
  }
  return typeof value.message === "string" ? value.message : null;
}

/**
 * The error the booking route should throw in place of the database's on a
 * trial, or `null` when the failure is something else and travels on
 * untouched. Its message is a fixed English line, so neither the product's id
 * nor the database's wording reaches the wire; the panel reads the code.
 */
export function trialBookingRefusalError(error: unknown): ApiError | null {
  const message = messageOf(error);
  if (message === null) return null;
  const refusal = REFUSALS.find(({ pattern }) => pattern.test(message));
  if (refusal === undefined) return null;
  return new ApiError(refusal.message, refusal.status, refusal.code);
}

/** The refusal's code when the error is one, as the client receives it. */
export function trialBookingRefusalCode(
  error: unknown,
): TrialBookingRefusalCode | null {
  if (!(error instanceof ApiError) || error.code === undefined) return null;
  return findOption(CODES, error.code) ?? null;
}
