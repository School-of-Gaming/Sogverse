/**
 * The fields of a subscription retrieved with its `schedule` expanded that say
 * whether it is paused or has a pause ahead, and nothing else — so the SDK's own
 * subscription type is assignable to it.
 *
 * A pause the customer portal schedules lives on a subscription schedule Stripe
 * attaches for it: the subscription itself carries only the schedule's id until
 * the pause takes effect, and the dates are on the schedule's pause entry.
 */
export interface PausableSubscription {
  id: string;
  status: string;
  status_details?: { paused?: { transitioned_at: number } | null } | null;
  schedule: string | PauseScheduleHolder | null;
}

interface PauseScheduleHolder {
  pause_schedules?: readonly {
    pause: { pause_at: number; status: { type: string } };
    resume: { resume_at: number } | null;
  }[] | null;
}

/**
 * A seat's pause as Stripe describes the subscription now, in the three
 * instants `sync_seat_pause()` takes. Paused now carries `pausedSince`; a pause
 * still ahead carries `scheduledFor`; either may carry the planned `resumesAt`.
 * An empty report is no pause at all.
 */
export interface SeatPauseReport {
  pausedSince?: string;
  scheduledFor?: string;
  resumesAt?: string;
}

/**
 * What a subscription says of its pause, read from Stripe's current state of it.
 *
 * - `paused`: paused since Stripe moved it there, resuming when the attached
 *   schedule's pause entry plans to. A subscription paused with no schedule — a
 *   pause made directly through the API, or one whose resumption payment
 *   failed, after which Stripe releases the schedule — reports no resume.
 * - Not paused, with a schedule whose pause entry is still `scheduled`: a pause
 *   ahead, from its `pause_at` to its `resume_at`.
 * - Anything else is no pause: a schedule with no pause entry is not a pause,
 *   and one whose entry has already taken effect describes a pause the
 *   subscription has since left.
 *
 * The schedule has to be expanded: its id alone says a schedule exists, not
 * whether it pauses anything, so an id here is the caller's mistake and throws.
 */
export function seatPauseReportOf(sub: PausableSubscription): SeatPauseReport {
  if (typeof sub.schedule === "string") {
    throw new Error(
      `Subscription ${sub.id} was read without its schedule expanded — its pause cannot be told`,
    );
  }
  const entry = sub.schedule?.pause_schedules?.[0] ?? null;

  if (sub.status === "paused") {
    const since = sub.status_details?.paused?.transitioned_at;
    if (since === undefined) {
      throw new Error(
        `Subscription ${sub.id} is paused with no status_details.paused.transitioned_at`,
      );
    }
    return {
      pausedSince: isoOf(since),
      ...(entry?.resume ? { resumesAt: isoOf(entry.resume.resume_at) } : {}),
    };
  }

  if (entry && entry.pause.status.type === "scheduled") {
    return {
      scheduledFor: isoOf(entry.pause.pause_at),
      ...(entry.resume ? { resumesAt: isoOf(entry.resume.resume_at) } : {}),
    };
  }

  return {};
}

function isoOf(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString();
}
