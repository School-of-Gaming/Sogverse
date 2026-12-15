import { describe, it, expect } from "vitest";
import {
  USER_PLACE_CHIP_STYLES,
  userPlaceChipHintOf,
  userPlaceChipOf,
} from "@/components/admin/user-place-chip";

/**
 * A gamer's place on the admin user page: the place's own status chip says
 * Paused where it would say Active, in the info ink, and in the warning ink
 * once the restart payment has failed.
 */
describe("a gamer's place on the admin user page", () => {
  const STARTS_AT = "2027-01-16T23:30:00.000Z";
  const AHEAD_AT = "2027-01-30T23:30:00.000Z";
  const BACK_AT = "2027-02-16T23:30:00.000Z";

  it("says Paused in Active's place, in the info ink", () => {
    const chip = userPlaceChipOf({
      state: "seated",
      pause: { paused: true, overdue: false, startsAt: STARTS_AT, firstSessionBackAt: BACK_AT },
    });
    expect(chip).toBe("paused");
    expect(USER_PLACE_CHIP_STYLES[chip]).toContain("text-info");
  });

  it("says the payment failed, in the warning ink, when the restart did not go through", () => {
    const chip = userPlaceChipOf({
      state: "seated",
      pause: { paused: true, overdue: true, startsAt: STARTS_AT, firstSessionBackAt: null },
    });
    expect(chip).toBe("pausedPaymentFailed");
    expect(USER_PLACE_CHIP_STYLES[chip]).toContain("text-warning");
  });

  it("keeps the place's own state for a seat that is not paused, a pause only scheduled ahead included", () => {
    // A pause only scheduled ahead reaches the admin as paused: false, with its start set.
    expect(
      userPlaceChipOf({
        state: "seated",
        pause: { paused: false, overdue: false, startsAt: AHEAD_AT, firstSessionBackAt: BACK_AT },
      }),
    ).toBe("seated");
    expect(
      userPlaceChipOf({
        state: "ended",
        pause: { paused: false, overdue: false, startsAt: null, firstSessionBackAt: null },
      }),
    ).toBe("ended");
  });

  it("keeps Waitlisted for a waitlist entry, which holds no seat and so no pause", () => {
    expect(userPlaceChipOf({ state: "waitlisted", pause: null })).toBe("waitlisted");
  });

  it("hints at the first session back for a paused place", () => {
    expect(
      userPlaceChipHintOf({
        pause: { paused: true, overdue: false, startsAt: STARTS_AT, firstSessionBackAt: BACK_AT },
      }),
    ).toEqual({ kind: "back", at: BACK_AT });
  });

  it("hints at when a pause still ahead begins, on a place that still reads as its own state", () => {
    expect(
      userPlaceChipHintOf({
        pause: { paused: false, overdue: false, startsAt: AHEAD_AT, firstSessionBackAt: BACK_AT },
      }),
    ).toEqual({ kind: "pausingFrom", at: AHEAD_AT });
  });

  it("hints at nothing with no pause, and nothing for a pause with no session back to name", () => {
    expect(userPlaceChipHintOf({ pause: null })).toBeNull();
    expect(
      userPlaceChipHintOf({
        pause: { paused: false, overdue: false, startsAt: null, firstSessionBackAt: null },
      }),
    ).toBeNull();
    expect(
      userPlaceChipHintOf({
        pause: { paused: true, overdue: true, startsAt: STARTS_AT, firstSessionBackAt: null },
      }),
    ).toBeNull();
  });
});
