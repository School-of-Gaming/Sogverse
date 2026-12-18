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
 *
 * Joining a date's waitlist is refused by the same gates as booking it, so the
 * waitlist route answers with the same codes, and with two of its own
 * (`TRIAL_WAITLIST_REFUSAL_CODES`).
 */
export const TRIAL_BOOKING_REFUSAL_CODES = {
  sessionRequired: "trial_session_required",
  noSession: "trial_no_session",
  sessionEnded: "trial_session_ended",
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

/**
 * The two refusals of joining a date's waitlist that booking it never meets:
 * the date has room, so it is booked instead, and the gamer already waits for
 * another date of the trial, a gamer waiting in one line of a product at a
 * time.
 */
export const TRIAL_WAITLIST_REFUSAL_CODES = {
  sessionHasRoom: "trial_session_has_room",
  waitingForAnotherSession: "trial_waiting_for_another_session",
} as const;

export type TrialWaitlistRefusalCode =
  | TrialBookingRefusalCode
  | (typeof TRIAL_WAITLIST_REFUSAL_CODES)[keyof typeof TRIAL_WAITLIST_REFUSAL_CODES];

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
 * `planned_session_period`, `refuse_closed_date`, `bookable_dated_seat`,
 * `refuse_unmarked_session`, `create_booking`'s already-enrolled gate and
 * `join_waitlist`'s two of its own — and a revision rewording one must reword its pattern
 * here in the same change. The failure mode if it does not is the raw sentence
 * reaching the parent, never a booking that goes through.
 *
 * The already-booked match is `create_booking`'s gate for every product, and
 * it means "booked already" only because the caller asks this of a trial
 * alone: a trial's date holds a booking up until its session ends.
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
    pattern: /^the session of trial .+ has already ended$/,
    code: TRIAL_BOOKING_REFUSAL_CODES.sessionEnded,
    status: 400,
    message: "That session has already ended",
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

/** The waitlist's own, matched after the booking refusals, by `join_waitlist`'s words. */
const WAITLIST_REFUSALS: readonly {
  pattern: RegExp;
  code: TrialWaitlistRefusalCode;
  status: number;
  message: string;
}[] = [
  {
    pattern: /^the session of trial .+ has room, so it is booked rather than waited for$/,
    code: TRIAL_WAITLIST_REFUSAL_CODES.sessionHasRoom,
    status: 409,
    message: "That session has room, so it can be booked",
  },
  {
    pattern: /is already waiting for the session of product .+ on /,
    code: TRIAL_WAITLIST_REFUSAL_CODES.waitingForAnotherSession,
    status: 409,
    message: "Already on the waitlist of another session of this trial",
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

/**
 * The error the waitlist route should throw in place of the database's when
 * joining a date's line is refused, or `null` when the failure is something
 * else: a booking refusal of the date, or one of the waitlist's own.
 */
export function trialWaitlistRefusalError(error: unknown): ApiError | null {
  const message = messageOf(error);
  if (message === null) return null;
  const refusal = [...REFUSALS, ...WAITLIST_REFUSALS].find(({ pattern }) =>
    pattern.test(message),
  );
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

const WAITLIST_CODES: readonly TrialWaitlistRefusalCode[] = [
  ...CODES,
  ...Object.values(TRIAL_WAITLIST_REFUSAL_CODES),
];

/**
 * The refusal's code when joining a date's waitlist was refused, as the client
 * receives it: a booking refusal of the date, or one of the waitlist's own.
 */
export function trialWaitlistRefusalCode(
  error: unknown,
): TrialWaitlistRefusalCode | null {
  if (!(error instanceof ApiError) || error.code === undefined) return null;
  return findOption(WAITLIST_CODES, error.code) ?? null;
}
