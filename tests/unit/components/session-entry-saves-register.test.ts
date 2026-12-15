import { describe, expect, it, vi } from "vitest";
import { createSessionEntrySaves } from "@/components/group-workspace/session-entry-saves";
import type {
  PastSessionFeedEntry,
  SessionFeedPlacement,
} from "@/components/gedu/session-feed";
import { NO_SESSION_STAFFING } from "@/lib/session-staffing";

/**
 * A session save writes the marks of the session's register and nobody else's:
 * everybody placed in the group during it — a member who has since left
 * included — and never somebody placed after it, whose stored mark the editor
 * carries through untouched. That is also exactly whom the database accepts a
 * mark for, so a save never sends a write it would refuse.
 */

const GROUP_ID = "0f0b1d7c-6a2e-4f7b-9d3a-6c1f2b8e4a51";
const SESSION_DATE = "2026-03-16";
const STARTS = new Date("2026-03-16T14:30:00.000Z");
const ENDS = new Date("2026-03-16T16:00:00.000Z");

const STAYED = "3f1c6d84-7b25-4e19-9a03-c5d7e2b81f46";
const LEFT = "6d2a9f17-c4e8-4b3a-8f05-1e7c9b2d4a60";
const LATER = "b8e0a7d3-52c4-4f6a-8117-9d4e3c0b6a25";

const PLACEMENTS: SessionFeedPlacement[] = [
  {
    participantId: STAYED,
    firstName: "Aino",
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    endedAt: null,
    pauses: [],
  },
  // In the group for the session, gone the next morning.
  {
    participantId: LEFT,
    firstName: "Onni",
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    endedAt: new Date("2026-03-17T07:00:00.000Z"),
    pauses: [],
  },
  // Placed the day after the session.
  {
    participantId: LATER,
    firstName: "Linnea",
    startedAt: new Date("2026-03-17T08:00:00.000Z"),
    endedAt: null,
    pauses: [],
  },
];

const ENTRY: PastSessionFeedEntry = {
  kind: "past",
  id: `${GROUP_ID}:${SESSION_DATE}`,
  startsAt: STARTS,
  endsAt: ENDS,
  staffing: NO_SESSION_STAFFING,
  owed: true,
  report: "Redstone week.",
  staffNote: null,
  reportEmailedAt: null,
  attendance: { [LATER]: "absent" },
  images: [],
  lastEditedBy: null,
};

function saves() {
  const recordAttendance = {
    mutateAsync: vi.fn(
      (_vars: { sessionDate: string; participantId: string; status: string | null }) =>
        Promise.resolve(),
    ),
  };
  const { saveEntry } = createSessionEntrySaves({
    groupId: GROUP_ID,
    entries: [ENTRY],
    placements: PLACEMENTS,
    setSessionNotes: { mutateAsync: vi.fn(() => Promise.resolve()) },
    recordAttendance,
    emailSessionReport: {
      mutateAsync: vi.fn(() => Promise.resolve({ sent: 0, failed: 0, skipped: 0 })),
    },
    addSessionImage: { mutateAsync: vi.fn(() => Promise.resolve({ id: "" })) },
    deleteSessionImage: { mutateAsync: vi.fn(() => Promise.resolve()) },
  });
  return { saveEntry, recordAttendance };
}

describe("a session save writes the register's marks", () => {
  it("marks a member who has since left, on the session they were placed for", async () => {
    const { saveEntry, recordAttendance } = saves();

    await saveEntry(ENTRY.id, {
      kind: "past",
      attendance: { [STAYED]: "present", [LEFT]: "present", [LATER]: "absent" },
      report: "Redstone week.",
      staffNote: "",
    });

    expect(recordAttendance.mutateAsync.mock.calls.map(([vars]) => vars)).toEqual([
      { sessionDate: SESSION_DATE, participantId: STAYED, status: "present" },
      { sessionDate: SESSION_DATE, participantId: LEFT, status: "present" },
    ]);
  });

  it("never writes — nor clears — a stored mark for somebody placed after the session", async () => {
    const { saveEntry, recordAttendance } = saves();

    // The draft dropped the late member's stored absence: still nothing is sent
    // for them, so storage keeps it.
    await saveEntry(ENTRY.id, {
      kind: "past",
      attendance: {},
      report: "Redstone week.",
      staffNote: "",
    });

    expect(recordAttendance.mutateAsync).not.toHaveBeenCalled();
  });
});
