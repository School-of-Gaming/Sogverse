import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enGedu from "@/../messages/en/gedu.json";
import enSessionBadge from "@/../messages/en/sessionBadge.json";
import enSessionFeed from "@/../messages/en/sessionFeed.json";
import enCommon from "@/../messages/en/common.json";
import { NO_SESSION_STAFFING } from "@/lib/session-staffing";
import { NowProvider } from "@/providers/now-provider";
import { TimezoneProvider } from "@/providers/timezone-provider";
import { SessionFeed } from "@/components/gedu/session-feed/SessionFeed";
import type {
  SessionEntryDraft,
  SessionFeedEntry,
  SessionFeedGamer,
  SessionFeedMembers,
  SessionRecordDraft,
} from "@/components/gedu/session-feed/types";

const messages = {
  gedu: enGedu,
  sessionBadge: enSessionBadge,
  sessionFeed: enSessionFeed,
  common: enCommon,
};

// The note fields are opaque here: nothing below opens one, types into one,
// or asserts on the markdown one produces. Stubbing the editor keeps
// ProseMirror and its markdown parser out of this file's module graph.
vi.mock("@/components/ui/rich-text-editor", () =>
  import("../../mocks/rich-text-editor"),
);

/**
 * ============================================================================
 * Who a past session's register is FOR, and what a save of that session does
 * to the marks it does not draw.
 * ============================================================================
 *
 * A session's register is everybody placed in the group at some point during
 * it — whether or not they are in the group now. A member placed after it ended
 * is not drawn on it: no row in the editor, no chip on the card, and no place in
 * "3 of 5 marked". A member who has since left is drawn on the sessions they
 * were placed for, so their mark can still be corrected.
 *
 * A stored mark for somebody off the register is nonetheless carried through
 * the editor untouched: the omission is a rendering decision, and a save writes
 * only the register's marks that changed. So this file mounts the real card,
 * opens the real editor, presses the real Save, and reads the draft that came
 * out — the call sites between the props and the derivations are where a
 * "simplification" would start dropping such a mark with nothing on screen.
 */

const copy = messages.gedu.sessionFeed;

/** Real generated UUIDs: ids reaching an identicon must never be readable stubs. */
const FOUNDER_ID = "3f1c6d84-7b25-4e19-9a03-c5d7e2b81f46";
const LATE_ID = "b8e0a7d3-52c4-4f6a-8117-9d4e3c0b6a25";

/** Monday 16 March 2026, a 90-minute Helsinki club, long finished. */
const PAST_STARTS = new Date("2026-03-16T14:30:00.000Z");
const PAST_ENDS = new Date("2026-03-16T16:00:00.000Z");
/** The morning after it. */
const NOW = new Date("2026-03-17T09:00:00.000Z");

const PAST_ID = "group-1:2026-03-16";

const DEPARTED_ID = "6d2a9f17-c4e8-4b3a-8f05-1e7c9b2d4a60";

/** In the group since long before the session, and still there. */
const FOUNDER: SessionFeedGamer = { id: FOUNDER_ID, firstName: "Aino" };
const FOUNDER_PLACED = new Date("2020-01-01T00:00:00.000Z");

/** Placed into the group the day AFTER the session ended. */
const LATE: SessionFeedGamer = { id: LATE_ID, firstName: "Linnea" };
const LATE_PLACED = new Date("2026-03-17T08:00:00.000Z");

/** In the group for the session, gone from it the morning after. */
const DEPARTED: SessionFeedGamer = { id: DEPARTED_ID, firstName: "Onni" };

/**
 * The feed's members from who is in the group now. The founder and the late
 * joiner are each placed once and still there; the departed member, when asked
 * for, held one placement that spanned the session and ended the next morning.
 */
function membersOf(
  roster: readonly SessionFeedGamer[],
  { withDeparted = false } = {},
): SessionFeedMembers {
  const placedAt = (gamer: SessionFeedGamer) =>
    gamer.id === LATE_ID ? LATE_PLACED : FOUNDER_PLACED;
  return {
    roster,
    placements: [
      ...roster.map((gamer) => ({
        participantId: gamer.id,
        firstName: gamer.firstName,
        startedAt: placedAt(gamer),
        endedAt: null,
        pauses: [],
      })),
      ...(withDeparted
        ? [
            {
              participantId: DEPARTED_ID,
              firstName: DEPARTED.firstName,
              startedAt: FOUNDER_PLACED,
              endedAt: new Date("2026-03-17T07:00:00.000Z"),
              pauses: [],
            },
          ]
        : []),
    ],
  };
}

/**
 * Both members carry a stored mark, and the late joiner's is an ABSENCE on
 * purpose: that is the shape of the marks this rule was introduced to stop
 * demanding, so it is the one a regression would delete most of.
 */
const STORED_MARKS = {
  [FOUNDER_ID]: "present",
  [LATE_ID]: "absent",
} as const;

function pastEntry(): SessionFeedEntry {
  return {
    kind: "past",
    id: PAST_ID,
    startsAt: PAST_STARTS,
    endsAt: PAST_ENDS,
    staffing: NO_SESSION_STAFFING,
    report: "# Redstone week\n\nWe built item sorters.",
    staffNote: null,
    attendance: { ...STORED_MARKS },
    images: [],
    owed: true,
    reportEmailedAt: null,
    lastEditedBy: null,
  };
}

interface FeedProps {
  members: SessionFeedMembers;
  onSaveEntry?: (entryId: string, draft: SessionEntryDraft) => void;
}

/**
 * A save spy that keeps the drafts themselves rather than only the call count.
 *
 * The drafts come back typed, which is the point: reading them off a bare
 * `vi.fn()`'s `mock.calls` hands back `any`, and an unchecked assertion sitting
 * between the test and the object it is about is the last thing a test whose
 * whole subject is one field of that object should be carrying.
 */
function saveSpy() {
  const drafts: SessionEntryDraft[] = [];
  const onSaveEntry = vi.fn((_entryId: string, draft: SessionEntryDraft) => {
    drafts.push(draft);
  });
  return { drafts, onSaveEntry };
}

/**
 * The saved draft, narrowed to the write-up kind.
 *
 * A past card's Save can only produce one, but the callback's parameter is the
 * union both editors share, and a plan draft has no register at all — so the
 * narrowing is a real check rather than a formality, and it throws with the kind
 * it actually got so a wrong one fails by name instead of by `undefined`.
 */
function recordDraft(draft: SessionEntryDraft): SessionRecordDraft {
  if (draft.kind !== "past") {
    throw new Error(`expected a record draft, got a ${draft.kind} one`);
  }
  return draft;
}

/** The feed with the one piece of state its caller owns — which entry is open. */
function Feed({ members, onSaveEntry = () => {} }: FeedProps) {
  const [editingEntryId, setEditingEntryId] = useState<string | null>(PAST_ID);
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <NowProvider initialNow={NOW}>
          <SessionFeed
            entries={[pastEntry()]}
            now={NOW}
            members={members}
            billingMode="paid"
            sourceTimeZone="Europe/Helsinki"
            editingEntryId={editingEntryId}
            onEditEntry={setEditingEntryId}
            onSaveEntry={onSaveEntry}
            onSendReport={() =>
              Promise.resolve({ sent: 0, failed: 0, skipped: 0 })
            }
            onAddPhoto={() => Promise.resolve("")}
            onRemovePhoto={() => Promise.resolve()}
          />
        </NowProvider>
      </TimezoneProvider>
    </NextIntlClientProvider>
  );
}

function renderFeed(props: FeedProps) {
  return render(<Feed {...props} />);
}

/** The editor's per-child pill group, or null when the register drew no row. */
function rowFor(
  query: ReturnType<typeof renderFeed>,
  gamer: SessionFeedGamer,
): HTMLElement | null {
  return query.queryByRole("group", {
    name: copy.attendanceForGamer.replace("{name}", gamer.firstName),
  });
}

/** "{marked} of {total} marked", with the numbers filled in. */
function markedCount(marked: number, total: number): string {
  return copy.attendanceMarkedCount
    .replace("{marked}", String(marked))
    .replace("{total}", String(total));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a past session's register draws the people placed during it", () => {
  it("omits the late joiner's row and counts the session over the rest", () => {
    const view = renderFeed({ members: membersOf([FOUNDER, LATE]) });

    // One row, for the one member who was in the group that afternoon.
    expect(rowFor(view, FOUNDER)).not.toBeNull();
    expect(rowFor(view, LATE)).toBeNull();
    // And the headline is a statement about that same one person, from both
    // ends: the late joiner's stored absence is not in the numerator either, or
    // this would read "2 of 1".
    expect(view.queryByText(markedCount(1, 1))).not.toBeNull();
  });

  it("keeps the undrawn member's stored mark through a save", async () => {
    // If the register's narrowing ever leaks into the editor's seed or its
    // draft, this absence is dropped from the draft by the mere act of opening
    // the session and pressing Save, with nothing said and nothing shown.
    const { drafts, onSaveEntry } = saveSpy();
    const view = renderFeed({ members: membersOf([FOUNDER, LATE]), onSaveEntry });

    // Nothing is touched first, deliberately: the loss must not need an edit to
    // provoke it, and a gedu fixing a typo in the report is the likeliest way
    // it would actually happen.
    fireEvent.click(view.getByRole("button", { name: copy.save }));

    await waitFor(() => expect(drafts).toHaveLength(1));
    expect(recordDraft(drafts[0]).attendance).toEqual(STORED_MARKS);
  });

  it("draws a member who has since left on the session they were placed for", () => {
    // Gone from the group the morning after, and so not on the roster now —
    // but in the room that afternoon, so on its register, unmarked, and owed.
    const view = renderFeed({
      members: membersOf([FOUNDER], { withDeparted: true }),
    });

    expect(rowFor(view, FOUNDER)).not.toBeNull();
    expect(rowFor(view, DEPARTED)).not.toBeNull();
    expect(view.queryByText(markedCount(1, 2))).not.toBeNull();
  });
});

describe("a past session that expected nobody", () => {
  /**
   * Reachable on a group formed mid-term: every placement postdates
   * occurrences the schedule still projects, so the register has nobody to ask
   * about and the editor has to say so rather than draw a heading over a hole.
   */
  it("replaces the register with one line, and keeps neither count nor hint", () => {
    const view = renderFeed({ members: membersOf([LATE]) });

    // The section is still named, so the editor's parts stay in the order and
    // under the words a gedu has learned everywhere else.
    expect(view.queryByText(copy.attendanceLegend)).not.toBeNull();
    // But the three things that promise a list are gone: the count, the
    // marking hint, and the rows themselves.
    expect(view.queryByText(markedCount(0, 0))).toBeNull();
    expect(view.queryByText(copy.attendanceRevertHint)).toBeNull();
    expect(rowFor(view, LATE)).toBeNull();
    // In their place, the reason there is nothing to mark.
    expect(view.queryByText(copy.attendanceNobodyExpected)).not.toBeNull();
  });

  it("saves that session's marks untouched all the same", async () => {
    // The empty register is a rendering state and nothing more: the stored map
    // comes back out of the draft intact.
    const { drafts, onSaveEntry } = saveSpy();
    const view = renderFeed({ members: membersOf([LATE]), onSaveEntry });

    fireEvent.click(view.getByRole("button", { name: copy.save }));

    await waitFor(() => expect(drafts).toHaveLength(1));
    expect(recordDraft(drafts[0]).attendance).toEqual(STORED_MARKS);
  });
});
