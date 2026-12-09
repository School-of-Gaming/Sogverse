import { describe, expect, it } from "vitest";
import { openPlacementOf } from "@/lib/constants/enrollments";

const NOW = new Date("2026-12-09T12:00:00.000Z");

describe("openPlacementOf", () => {
  it("is the open placement", () => {
    const placements = [
      { group_id: "a", ended_at: "2026-11-01T10:00:00.000Z" },
      { group_id: "b", ended_at: null },
    ];

    expect(openPlacementOf("seat", placements, NOW)?.group_id).toBe("b");
  });

  /**
   * A trial's placement is its booked session, written with both ends, and
   * holds its place until the session ends — as `is_held_placement` says.
   */
  it("is a placement ending at an instant still to come", () => {
    const placements = [
      { group_id: "trial", ended_at: "2026-12-09T13:30:00.000Z" },
    ];

    expect(openPlacementOf("seat", placements, NOW)?.group_id).toBe("trial");
  });

  it("is nothing once every placement has ended", () => {
    const placements = [
      { group_id: "a", ended_at: "2026-12-09T12:00:00.000Z" },
    ];

    expect(openPlacementOf("seat", placements, NOW)).toBeNull();
  });

  it("throws on two held placements", () => {
    const placements = [
      { group_id: "a", ended_at: null },
      { group_id: "b", ended_at: "2026-12-10T00:00:00.000Z" },
    ];

    expect(() => openPlacementOf("seat", placements, NOW)).toThrow();
  });
});
