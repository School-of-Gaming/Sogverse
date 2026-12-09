import { describe, expect, it } from "vitest";
import { openPlacementOf } from "@/lib/constants/enrollments";

/** A held seat whose end is not set — a club seat, open-ended. */
const OPEN_SEAT = { id: "seat", ended_at: null };

/** A held seat whose end is set — a trial's booked session. */
const TRIAL_SEAT = { id: "seat", ended_at: "2026-12-09T13:30:00.000Z" };

describe("openPlacementOf", () => {
  it("is the open placement", () => {
    const placements = [
      { group_id: "a", ended_at: "2026-11-01T10:00:00.000Z" },
      { group_id: "b", ended_at: null },
    ];

    expect(openPlacementOf(OPEN_SEAT, placements)?.group_id).toBe("b");
  });

  /**
   * A trial's placement is its booked session, written with both ends, and
   * holds its place until the session ends — as `is_held_placement` says. On a
   * held seat that is the placement running to the seat's own end, which the
   * database's instants say without any clock.
   */
  it("is the placement running to the seat's own end", () => {
    const placements = [
      { group_id: "trial", ended_at: "2026-12-09T13:30:00+00:00" },
    ];

    expect(openPlacementOf(TRIAL_SEAT, placements)?.group_id).toBe("trial");
  });

  it("is not a regroup's placement, which ended before the seat does", () => {
    const placements = [
      { group_id: "a", ended_at: "2026-12-09T12:40:00.000Z" },
      { group_id: "b", ended_at: "2026-12-09T13:30:00.000Z" },
    ];

    expect(openPlacementOf(TRIAL_SEAT, placements)?.group_id).toBe("b");
  });

  it("is nothing when every placement ended before the seat", () => {
    const placements = [
      { group_id: "a", ended_at: "2026-12-09T12:00:00.000Z" },
    ];

    expect(openPlacementOf(OPEN_SEAT, placements)).toBeNull();
    expect(openPlacementOf(TRIAL_SEAT, placements)).toBeNull();
  });

  it("throws on two held placements", () => {
    const placements = [
      { group_id: "a", ended_at: null },
      { group_id: "b", ended_at: "2026-12-09T13:30:00.000Z" },
    ];

    expect(() => openPlacementOf(TRIAL_SEAT, placements)).toThrow();
  });
});
