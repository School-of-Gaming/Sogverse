import type {
  SessionFeedGamer,
  SessionFeedMembers,
} from "@/components/gedu/session-feed";

/**
 * A session feed's members for a group whose every member was placed at one
 * instant and is still there: the roster as given, and one open placement
 * each. A suite that is not about who a register holds places everyone long
 * before its sessions, so every session's register is the whole roster.
 */
export function membersPlacedAt(
  roster: readonly SessionFeedGamer[],
  placedAt: Date,
): SessionFeedMembers {
  return {
    roster,
    placements: roster.map((gamer) => ({
      participantId: gamer.id,
      firstName: gamer.firstName,
      startedAt: placedAt,
      endedAt: null,
      pauses: [],
    })),
  };
}
