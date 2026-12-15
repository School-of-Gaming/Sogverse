import { describe, it, expect } from "vitest";
import {
  type PausableSubscription,
  seatPauseReportOf,
} from "@/lib/stripe/subscription-pause";

// The shapes below are cut from subscriptions retrieved in Stripe test mode
// with their schedule expanded, through a portal pause scheduled, taking
// effect, resumed, a resumption payment failing, and a scheduled pause removed.
// Ids are fake; the field layout and values are Stripe's.

const PAUSE_AT = 1799920206;
const RESUME_AT = 1802598606;
const iso = (s: number) => new Date(s * 1000).toISOString();

/** The schedule the portal attaches for a pause, with its one pause entry. */
function pauseSchedule(pauseStatus: string, resumeStatus = "scheduled") {
  return {
    id: "sub_sched_fake_1",
    status: "active",
    pause_schedules: [
      {
        key: "pause_schedule_fake",
        pause: {
          pause_at: PAUSE_AT,
          settings: {
            bill_for: {
              outstanding_usage_through: { type: "pause_at" },
              unused_time_from: { type: "pause_at" },
            },
            invoicing_behavior: "invoice",
            type: "subscription",
          },
          status: { type: pauseStatus },
        },
        resume: {
          resume_at: RESUME_AT,
          settings: {
            billing_cycle_anchor: "resume_at",
            payment_behavior: "resume_on_payment_success",
            proration_behavior: "create_prorations",
          },
          status: { type: resumeStatus },
        },
      },
    ],
  };
}

const PAUSED_DETAILS = {
  paused: {
    subscription: { type: "pause_requested" },
    transitioned_at: PAUSE_AT,
    type: "subscription",
  },
};

function sub(fields: Partial<PausableSubscription>): PausableSubscription {
  return { id: "sub_fake_1", status: "active", schedule: null, ...fields };
}

describe("seatPauseReportOf", () => {
  it("reports a pause scheduled ahead, from the schedule's pause entry", () => {
    expect(
      seatPauseReportOf(sub({ schedule: pauseSchedule("scheduled") })),
    ).toEqual({ scheduledFor: iso(PAUSE_AT), resumesAt: iso(RESUME_AT) });
  });

  it("reports a pause under way, since the transition, resuming as planned", () => {
    expect(
      seatPauseReportOf(
        sub({
          status: "paused",
          status_details: PAUSED_DETAILS,
          schedule: pauseSchedule("succeeded"),
        }),
      ),
    ).toEqual({ pausedSince: iso(PAUSE_AT), resumesAt: iso(RESUME_AT) });
  });

  it("reports a pause with no resume once Stripe has released the schedule", () => {
    // A failed resumption payment: still paused, schedule gone. A pause made
    // directly through the API has the same shape.
    expect(
      seatPauseReportOf(
        sub({ status: "paused", status_details: PAUSED_DETAILS, schedule: null }),
      ),
    ).toEqual({ pausedSince: iso(PAUSE_AT) });
  });

  it("reports no pause for a resumed subscription", () => {
    expect(seatPauseReportOf(sub({ schedule: null }))).toEqual({});
  });

  it("reports no pause at the moment of an early resume, schedule still attached", () => {
    // The pause entry has taken effect, so it describes the pause just left.
    expect(
      seatPauseReportOf(
        sub({ schedule: pauseSchedule("succeeded", "succeeded") }),
      ),
    ).toEqual({});
  });

  it("reads a schedule with no pause entry as no pause", () => {
    expect(
      seatPauseReportOf(sub({ schedule: { pause_schedules: [] } })),
    ).toEqual({});
    expect(seatPauseReportOf(sub({ schedule: {} }))).toEqual({});
  });

  it("throws on a schedule left as an id, which cannot say whether it pauses", () => {
    expect(() =>
      seatPauseReportOf(sub({ schedule: "sub_sched_fake_1" })),
    ).toThrow(/schedule expanded/);
  });

  it("throws on a paused subscription with no transition instant", () => {
    expect(() => seatPauseReportOf(sub({ status: "paused" }))).toThrow(
      /transitioned_at/,
    );
  });
});
