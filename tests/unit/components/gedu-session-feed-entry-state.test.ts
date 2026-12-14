import { describe, it, expect } from "vitest";
import {
  applyDraftToEntry,
  applyPlanDraftToEntry,
  attendanceTally as attendanceTallyOf,
  countEntriesNeedingAttention as countEntriesNeedingAttentionOf,
  creationsMembers,
  draftFromEditorState,
  editorStateFromEntry,
  entryCompleteness as entryCompletenessOf,
  entryIsComplete as entryIsCompleteOf,
  entryNeedsAttention as entryNeedsAttentionOf,
  entryOwesCreations as entryOwesCreationsOf,
  expectedAtSession,
  isEditableEntry,
  isPlacedDuringSession,
  isPlannableEntry,
  nextSessionRegisterSize,
  planDraftFromEditorState,
  planEditorStateFromEntry,
  resolveFeedMembers,
  sessionNotComing,
  sessionRegister,
} from "@/components/gedu/session-feed/entry-state";
import type { PlannedSession } from "@/lib/planned-sessions";
import type { CreationsObligation } from "@/components/gedu/session-feed/entry-state";
import {
  deriveSessionStaffing,
  NO_SESSION_STAFFING,
} from "@/lib/session-staffing";
import type {
  AttendanceMarks,
  CancelledSessionFeedEntry,
  FutureSessionFeedEntry,
  NoRecordSessionFeedEntry,
  PastSessionFeedEntry,
  SessionEditor,
  SessionEditorState,
  SessionFeedEntry,
  SessionFeedGamer,
  SessionFeedMembers,
  SessionFeedPlacement,
} from "@/components/gedu/session-feed/types";

/**
 * Somebody the database has already stamped on a session.
 *
 * A real UUID literal because that is what the field promises — the id seeds an
 * identicon wherever one of these reaches a chip — and hardcoded rather than
 * generated so the fixture is the same person on every run.
 */
const EDITOR: SessionEditor = {
  id: "a61e404b-99ea-4d92-b462-eac895cf4150",
  firstName: "Sanna",
};

/**
 * When the three regulars entered the group: months before the fixture session,
 * so every one of them is expected on its register and the cases below are
 * about what else a session owes rather than about who it is for.
 */
const FOUNDED = new Date("2026-01-05T09:00:00.000Z");

/**
 * Three seats. What a session owes does not change with who can be written to —
 * deliberately, because a group nobody can be mailed must not sit flagged for
 * ever with nothing to do about it — so a roster here is ids, names and the
 * instant each was placed in the group, which is all the register needs.
 */
const ROSTER: Member[] = [
  { id: "a", firstName: "Aino", placedAt: FOUNDED },
  { id: "b", firstName: "Väinö", placedAt: FOUNDED },
  { id: "c", firstName: "Elias", placedAt: FOUNDED },
];

/**
 * Somebody placed into the group **after** the fixture session had finished —
 * the case a gedu reported, in one helper.
 *
 * A day past the end instant rather than a second, so nothing in a case turns
 * on which side of a boundary a rounding lands; the boundary itself gets its
 * own cases, which name their instants outright.
 */
function lateJoiner(id: string, firstName: string): Member {
  return {
    id,
    firstName,
    placedAt: new Date(END.getTime() + 24 * 60 * 60 * 1000),
  };
}

/**
 * A group member as a case writes one: who, when they were placed in the group,
 * and — for one who has since left — when they left.
 */
interface Member extends SessionFeedGamer {
  placedAt: Date;
  leftAt?: Date;
  pauses?: SessionFeedPlacement["pauses"];
}

/**
 * The feed's members from a case's group: everybody who has not left is in the
 * roster now, and everybody has one placement period, open until they left.
 */
function members(group: readonly Member[]): SessionFeedMembers {
  return {
    roster: group
      .filter((member) => member.leftAt === undefined)
      .map(({ id, firstName }) => ({ id, firstName })),
    placements: group.map((member) => ({
      participantId: member.id,
      firstName: member.firstName,
      startedAt: member.placedAt,
      endedAt: member.leftAt ?? null,
      pauses: member.pauses ?? [],
    })),
  };
}

// The derivations as the cases below ask them: of an entry and a group written
// as its members, each placed when they were. The group goes through
// `members()`, so every case exercises the real register.
const entryCompleteness = (
  entry: SessionFeedEntry,
  group: readonly Member[],
  creations: CreationsObligation | null = null,
) => entryCompletenessOf(entry, members(group), creations);
const entryIsComplete = (
  entry: SessionFeedEntry,
  group: readonly Member[],
  creations: CreationsObligation | null = null,
) => entryIsCompleteOf(entry, members(group), creations);
const entryNeedsAttention = (
  entry: SessionFeedEntry,
  group: readonly Member[],
  creations: CreationsObligation | null = null,
) => entryNeedsAttentionOf(entry, members(group), creations);
const countEntriesNeedingAttention = (
  entries: readonly SessionFeedEntry[],
  group: readonly Member[],
  creations: CreationsObligation | null = null,
) => countEntriesNeedingAttentionOf(entries, members(group), creations);
const entryOwesCreations = (
  entry: SessionFeedEntry,
  group: readonly Member[],
  creations: CreationsObligation | null,
) => entryOwesCreationsOf(entry, members(group), creations);
const attendanceTally = (
  entry: SessionFeedEntry,
  group: readonly Member[],
  marks: AttendanceMarks,
) => attendanceTallyOf(sessionRegister(entry, members(group).placements), marks);

/**
 * Every roster member answered — one of the two halves an owed session needs.
 * On its own it no longer clears the alert; a report has to land as well.
 */
const ALL_MARKED = { a: "present", b: "absent", c: "present" } as const;

/**
 * The evening a report went out to the families — the third thing an owed
 * session owes.
 *
 * The `past` fixture below leaves it **null**, which is the state every session
 * starts in, so a case expecting the green check has to say all three parts out
 * loud rather than inheriting two of them.
 */
const EMAILED_AT = new Date("2026-03-02T19:00:00.000Z");

const START = new Date("2026-03-02T14:30:00.000Z");
const END = new Date("2026-03-02T16:00:00.000Z");
const WHEN = { startsAt: START, endsAt: END };

/**
 * A **finished** session inside the enforcement window — write-ups owed.
 *
 * Both halves matter: the merge sets `owed` only when the date is on or after
 * the epoch *and* the session's end instant has passed.
 */
function past(
  id: string,
  fields: Partial<
    Omit<PastSessionFeedEntry, "kind" | "id" | "startsAt" | "endsAt">
  > = {},
): PastSessionFeedEntry {
  return {
    kind: "past",
    id,
    ...WHEN,
    // Nobody absent by default. The cases that are about an absence build their
    // own staffing with `absentViewer`, and everything else here is indifferent
    // to who is running the session.
    staffing: NO_SESSION_STAFFING,
    report: null,
    staffNote: null,
    attendance: {},
    // No photos by default, and none of the cases below adds any: photos are
    // deliberately no part of what a session owes.
    images: [],
    owed: true,
    // Never emailed by default: a session that has not been written up cannot
    // have been sent, and a case about the check says so itself.
    reportEmailedAt: null,
    // Unsigned by default: these derivations are about what a session owes and
    // what its editors do, none of which turns on who last touched it.
    lastEditedBy: null,
    ...fields,
  };
}
/**
 * The same session with `owed` false: recordable, but nothing is asked of it.
 *
 * Two different sessions arrive here, and the derivations below cannot tell them
 * apart because they do not need to — the merge collapses both into this one
 * flag. One is dated before the enforcement epoch, so the platform never asked.
 * The other has **started and not yet ended**, so the gedu is still in the room
 * and the hour has not run out. Either way the warning is off, and the green
 * check is still reachable by finishing both halves.
 */
function unowedPast(
  id: string,
  fields: Partial<
    Omit<PastSessionFeedEntry, "kind" | "id" | "startsAt" | "endsAt" | "owed">
  > = {},
): PastSessionFeedEntry {
  return past(id, { ...fields, owed: false });
}
function noRecord(id: string): NoRecordSessionFeedEntry {
  return { kind: "no_record", id, ...WHEN, staffing: NO_SESSION_STAFFING };
}
/** A session finished on all three parts: marked off, written up, and sent. */
function sentPast(
  id: string,
  fields: Partial<
    Omit<PastSessionFeedEntry, "kind" | "id" | "startsAt" | "endsAt">
  > = {},
): PastSessionFeedEntry {
  return past(id, {
    attendance: ALL_MARKED,
    report: "# Redstone week",
    reportEmailedAt: EMAILED_AT,
    ...fields,
  });
}
function future(
  id: string,
  fields: Partial<
    Omit<FutureSessionFeedEntry, "kind" | "id" | "startsAt" | "endsAt">
  > = {},
): FutureSessionFeedEntry {
  return {
    kind: "future",
    id,
    ...WHEN,
    staffing: NO_SESSION_STAFFING,
    report: null,
    staffNote: null,
    attendance: {},
    images: [],
    lastEditedBy: null,
    ...fields,
  };
}

/**
 * Two instants either side of the fixture session, for the predicates that now
 * take a clock.
 *
 * `BEFORE_START` is the ordinary future case — nothing has begun. `MID_SESSION`
 * sits between the fixture's start and end, which is the **live** case: since
 * the kind flips at the session's *end*, that entry is still `future`, and the
 * register is open because the session has started.
 */
const BEFORE_START = new Date("2026-03-02T09:00:00.000Z");
const MID_SESSION = new Date("2026-03-02T15:00:00.000Z");
const AFTER_END = new Date("2026-03-02T18:00:00.000Z");

/**
 * The fourth condition's input, on a flagged run whose final session is the
 * entry the cases below name `"final"`.
 *
 * `null` — no obligation — is the default everywhere else in this file and the
 * common case in the product: an unflagged product has no creations condition at
 * all, which is why every existing case here goes on passing untouched.
 */
function obligation(
  withCreations: readonly string[],
  finalEntryId: string | null = "final",
): CreationsObligation {
  return { finalEntryId, withCreations: new Set(withCreations) };
}

/** Everybody on {@link ROSTER} has supplied one. */
const ALL_CREATED = obligation(["a", "b", "c"]);
/** Elias has not — the case the whole condition exists for. */
const ONE_MISSING = obligation(["a", "b"]);

/**
 * Editability is **not** the epoch's business, and this is where the two
 * questions are held apart. What is *owed* stops at the enforcement epoch; what
 * can be *recorded* reaches back to the product's start date, so a pre-epoch
 * gap opens the very same editor last week's session does.
 *
 * The one exclusion is a future session that **has not started**. It is no
 * longer the same statement as "is not a future entry": the kind flips at the
 * session's end, so the session in progress is a future entry *and* is
 * editable. That is the roll-call case, and it is why these predicates take a
 * clock at all.
 */
describe("isEditableEntry", () => {
  it("accepts a past session whether or not anything is recorded on it", () => {
    expect(
      isEditableEntry(past("r", { attendance: ALL_MARKED }), AFTER_END),
    ).toBe(true);
    expect(isEditableEntry(past("g"), AFTER_END)).toBe(true);
  });

  it("accepts a pre-epoch gap — nothing is owed, everything is editable", () => {
    expect(isEditableEntry(noRecord("n"), AFTER_END)).toBe(true);
  });

  it("accepts a pre-epoch session somebody went back and recorded", () => {
    expect(
      isEditableEntry(unowedPast("o", { attendance: ALL_MARKED }), AFTER_END),
    ).toBe(true);
  });

  it("rejects a future session that has not started", () => {
    expect(isEditableEntry(future("u"), BEFORE_START)).toBe(false);
  });

  /*
   * THE ROLL-CALL CASE. A gedu takes the register and writes the report while
   * the session is running, and that has to keep working now the running
   * session is classified `future` rather than `past`.
   *
   * The scenario that surfaced this is a daily camp scheduled 8:00-23:00. Under
   * the old start-based split the session dropped into history at 8:00 and the
   * workspace spent the next fifteen hours calling it "last time" and naming
   * tomorrow as next - while the gedu was still standing in it. A ninety-minute
   * club hid the problem; a fifteen-hour one makes it the whole day.
   */
  it("accepts a future session that has already started — roll call", () => {
    expect(isEditableEntry(future("live"), MID_SESSION)).toBe(true);
  });

  /*
   * THE INCOHERENT PAIR, and why these predicates say "is live" rather than
   * "has started".
   *
   * A `future` entry paired with a clock past its own `endsAt` cannot come out
   * of the builder — the kind means "has not ended", so entries and clock are
   * built from one instant and agree. It arises only when somebody hands these
   * predicates a FRESHER clock than the entries were built from, which is
   * exactly the defect they were reconciled with the feed component to prevent:
   * the workspace freezes the feed's clock while an editor is open, and a
   * component reading the ticking provider instead produced precisely this pair
   * and swapped the open editor out from under a gedu mid-roll-call.
   *
   * Pinned here so the pair stays total and disjoint even on input that should
   * never occur. Both predicates are one expression and its negation, so no
   * clock — coherent or not — can produce an entry offering two editors or
   * none. Under the old start-only definition this same entry was editable
   * *and* plannable's complement disagreed with the component's own rule, which
   * is the drift that let the two definitions come apart unnoticed.
   */
  it("holds a stale future entry to exactly one editor", () => {
    const stale = future("stale");
    expect(isEditableEntry(stale, AFTER_END)).toBe(false);
    expect(isPlannableEntry(stale, AFTER_END)).toBe(true);
  });
});

describe("isPlannableEntry", () => {
  it("accepts only a future session that has not started", () => {
    expect(isPlannableEntry(future("u"), BEFORE_START)).toBe(true);
    expect(isPlannableEntry(past("g"), AFTER_END)).toBe(false);
    expect(isPlannableEntry(noRecord("n"), AFTER_END)).toBe(false);
  });

  // The live session takes the *record* editor, not the notes-only one: a
  // register it cannot reach is exactly the regression this whole change had
  // to avoid.
  it("rejects the session in progress — that one records", () => {
    expect(isPlannableEntry(future("live"), MID_SESSION)).toBe(false);
  });

  it("never overlaps with the record editor's set", () => {
    const cases: [SessionFeedEntry, Date][] = [
      [future("u"), BEFORE_START],
      [future("live"), MID_SESSION],
      // The pair the builder never emits — see the stale-entry case above.
      [future("stale"), AFTER_END],
      [past("r", { attendance: ALL_MARKED }), AFTER_END],
      [past("g"), AFTER_END],
      [unowedPast("o"), AFTER_END],
      [noRecord("n"), AFTER_END],
    ];
    for (const [entry, now] of cases) {
      expect(isEditableEntry(entry, now) && isPlannableEntry(entry, now)).toBe(
        false,
      );
    }
  });

  it("covers every entry between them — nothing opens no editor at all", () => {
    const cases: [SessionFeedEntry, Date][] = [
      [future("u"), BEFORE_START],
      [future("live"), MID_SESSION],
      // The pair the builder never emits — see the stale-entry case above.
      [future("stale"), AFTER_END],
      [past("g"), AFTER_END],
      [unowedPast("o"), AFTER_END],
      [noRecord("n"), AFTER_END],
    ];
    for (const [entry, now] of cases) {
      expect(
        isEditableEntry(entry, now) || isPlannableEntry(entry, now),
        entry.id,
      ).toBe(true);
    }
  });
});

/**
 * Two states and a silence. An owed session is flagged until **both** halves are
 * in — every current roster member answered, and a report written for the
 * families — and it wears the green check once they are. Everything else says
 * nothing at all.
 *
 * The report used to be exempt: a marked-off session with nothing written sat on
 * a silent middle rung, because a report was optional and a badge there would
 * have nagged for work nobody owed. The family surfaces render the report as the
 * thing a parent opens the page to read, so it is owed work now, and the tests
 * below are written against that reversal rather than around it.
 */
describe("entryCompleteness", () => {
  it("flags an owed session until both halves are in", () => {
    // Nothing at all.
    expect(entryCompleteness(past("a"), ROSTER)).toBe("needs_attention");
    // The register finished, and no word to the families. The case the rule
    // change is about — this used to be silent.
    expect(
      entryCompleteness(past("b", { attendance: ALL_MARKED }), ROSTER),
    ).toBe("needs_attention");
    // A report with the register unfinished — the mirror image, and flagged for
    // as long as it always was.
    expect(
      entryCompleteness(past("c", { report: "# Redstone week" }), ROSTER),
    ).toBe("needs_attention");
    // Written up and never sent — the third gap, and the one this feature
    // added. The families have a report on their page and were told nothing
    // about it, which is a session that has not finished doing its job.
    expect(
      entryCompleteness(
        past("d", { attendance: ALL_MARKED, report: "# Redstone week" }),
        ROSTER,
      ),
    ).toBe("needs_attention");
    // All three.
    expect(entryCompleteness(sentPast("e"), ROSTER)).toBe("complete");
  });

  /**
   * The email half, on its own, in both directions.
   *
   * It is the only one of the three that is gated on the session being owed:
   * this branch has no epoch floor, so asking it of everything would have
   * stripped the check off every finished session in history and made it
   * re-earnable only by mailing a months-old write-up to families.
   */
  it("asks an owed session for the send, and a pre-epoch one for nothing", () => {
    const parts = { attendance: ALL_MARKED, report: "# Redstone week" };
    expect(entryCompleteness(past("owed", parts), ROSTER)).toBe(
      "needs_attention",
    );
    expect(
      entryCompleteness(
        past("sent", { ...parts, reportEmailedAt: EMAILED_AT }),
        ROSTER,
      ),
    ).toBe("complete");
    // Before the epoch: nothing was ever asked for, so the two parts somebody
    // did go back and complete earn the check without a send.
    expect(entryCompleteness(unowedPast("old", parts), ROSTER)).toBe(
      "complete",
    );
  });

  it("keeps a half-marked register flagged even with a report on it", () => {
    // No part buys off another, in any direction — a session sent to every
    // family with half its register unmarked is still unfinished.
    expect(
      entryCompleteness(
        past("e", { attendance: { a: "present" }, report: "# Redstone week" }),
        ROSTER,
      ),
    ).toBe("needs_attention");
    expect(
      entryCompleteness(sentPast("f", { attendance: { a: "present" } }), ROSTER),
    ).toBe("needs_attention");
  });

  it("treats a gedu note as no substitute for the report", () => {
    // The gedu note is a message to a colleague; families never see it, so it
    // cannot be what discharges the write-up they are owed.
    expect(
      entryCompleteness(
        past("note", { attendance: ALL_MARKED, staffNote: "Watch Siiri." }),
        ROSTER,
      ),
    ).toBe("needs_attention");
  });

  it("counts an empty or whitespace-only report as no report", () => {
    // A cleared editor saves as `""` before it collapses to null, and a field
    // holding one space is not a write-up. Both are the same answer as null,
    // and the SQL behind the dashboard badge trims for the same reason.
    expect(
      entryCompleteness(sentPast("g", { report: "" }), ROSTER),
    ).toBe("needs_attention");
    expect(
      entryCompleteness(sentPast("h", { report: "  \n " }), ROSTER),
    ).toBe("needs_attention");
  });

  it("exempts future entries and untouched pre-epoch gaps entirely", () => {
    expect(entryCompleteness(future("u"), ROSTER)).toBeNull();
    expect(entryCompleteness(noRecord("n"), ROSTER)).toBeNull();
  });

  it("says nothing at all about an entry that owes nothing", () => {
    // An unfinished session nobody is owed one for — pre-epoch, or still
    // running — is not outstanding work and has nothing to boast about either,
    // so it is silent whichever half is missing.
    expect(entryCompleteness(unowedPast("a"), ROSTER)).toBeNull();
    expect(
      entryCompleteness(unowedPast("b", { attendance: { a: "present" } }), ROSTER),
    ).toBeNull();
    expect(
      entryCompleteness(unowedPast("c", { report: "# From memory" }), ROSTER),
    ).toBeNull();
    expect(
      entryCompleteness(unowedPast("d", { attendance: ALL_MARKED }), ROSTER),
    ).toBeNull();
  });

  it("still lets a pre-epoch session reach the green check", () => {
    // Somebody who goes back and finishes an old session gets the check for it.
    // Only the warning is switched off, not the reward.
    expect(
      entryCompleteness(
        unowedPast("e", { attendance: ALL_MARKED, report: "# From memory" }),
        ROSTER,
      ),
    ).toBe("complete");
  });

  it("never flags a group with nobody in it, but keeps its checks", () => {
    // No register to finish and no family to write to, so an empty roster must
    // not become a backlog of one alert per week — the dashboard's server-side
    // count exempts it the same way, and the two have to agree or the badge and
    // the feed behind it tell different stories.
    expect(entryCompleteness(past("i"), [])).toBeNull();
    // Only the warning is suppressed. A week finished while the group still had
    // children in it keeps its check after the last of them leaves, rather than
    // a year of history going grey the day a club empties out.
    expect(
      entryCompleteness(
        past("j", { report: "# Week", reportEmailedAt: EMAILED_AT }),
        [],
      ),
    ).toBe("complete");
  });

  it("never flags a session nobody in the group was expected at", () => {
    // A group empty for its first weeks, whose first members joined after
    // those weeks had run. Nobody was there to mark and no family was owed a
    // write-up, so the exemption is measured on who the session expected, not
    // on who is in the group today.
    const joinedLater = [lateJoiner("d", "Linnéa"), lateJoiner("e", "Onni")];
    expect(entryCompleteness(past("empty-week"), joinedLater)).toBeNull();
    // One member the session did expect is enough to owe it again.
    expect(
      entryCompleteness(past("empty-week"), [...joinedLater, ROSTER[0]]),
    ).toBe("needs_attention");
    // Only the warning is suppressed: finishing it still earns the check.
    expect(
      entryCompleteness(
        past("written", { report: "# Week", reportEmailedAt: EMAILED_AT }),
        joinedLater,
      ),
    ).toBe("complete");
  });

  it("stays complete when a child joins the group after the sheet was finished", () => {
    // The reported bug, at the level the card decides it. There is no
    // unanswered question about a child who was not in the group, so growing
    // the roster must not reopen a session that finished before they arrived.
    const entry = sentPast("k");
    expect(entryCompleteness(entry, ROSTER)).toBe("complete");
    expect(
      entryCompleteness(entry, [...ROSTER, lateJoiner("d", "Linnéa")]),
    ).toBe("complete");
  });

  it("counts a roster member paused for the whole session as off its register", () => {
    // Milo is in the group now, on the roster, and paused across the session:
    // the card's tally and its completeness are over the register, so his
    // missing mark leaves nothing unfinished and he is in no total.
    const milo: Member = {
      id: "p",
      firstName: "Milo",
      placedAt: FOUNDED,
      pauses: [{ startedAt: new Date(START.getTime() - 86_400_000), until: null }],
    };
    const group = [...ROSTER, milo];
    expect(members(group).roster.map((gamer) => gamer.id)).toContain("p");
    expect(entryCompleteness(sentPast("k"), group)).toBe("complete");
    expect(attendanceTally(past("k"), group, ALL_MARKED)).toEqual(
      attendanceTally(past("k"), ROSTER, ALL_MARKED),
    );
    expect(attendanceTally(past("k"), group, ALL_MARKED).total).toBe(3);
  });
});

describe("entryIsComplete", () => {
  it("is the target state and nothing else", () => {
    expect(entryIsComplete(sentPast("a"), ROSTER)).toBe(true);
    expect(entryIsComplete(past("b", { attendance: ALL_MARKED }), ROSTER)).toBe(
      false,
    );
    // Written up, never sent: two parts of three.
    expect(
      entryIsComplete(
        past("c", { attendance: ALL_MARKED, report: "# Week" }),
        ROSTER,
      ),
    ).toBe(false);
    expect(entryIsComplete(past("d"), ROSTER)).toBe(false);
  });

  it("is never true at the same time as needing attention", () => {
    const entries: SessionFeedEntry[] = [
      past("a"),
      past("b", { attendance: ALL_MARKED }),
      sentPast("c"),
      past("d", { report: "# Week" }),
      future("u"),
      noRecord("n"),
    ];
    for (const entry of entries) {
      expect(
        entryIsComplete(entry, ROSTER) && entryNeedsAttention(entry, ROSTER),
        entry.id,
      ).toBe(false);
    }
  });
});

describe("entryNeedsAttention", () => {
  it("is exactly: a finished session missing its register, its report, or both", () => {
    expect(entryNeedsAttention(past("g"), ROSTER)).toBe(true);
    expect(entryNeedsAttention(sentPast("r"), ROSTER)).toBe(false);
    expect(entryNeedsAttention(noRecord("n"), ROSTER)).toBe(false);
    expect(entryNeedsAttention(future("f"), ROSTER)).toBe(false);
  });

  it("still flags a session that has both notes but no attendance", () => {
    // Attendance doubles as the ran-confirmation the gedu is paid on, so a full
    // write-up does not discharge it. The entry renders its notes *and* its
    // alert.
    expect(
      entryNeedsAttention(
        past("g", { report: "Redstone week.", staffNote: "Watch Siiri." }),
        ROSTER,
      ),
    ).toBe(true);
  });

  it("flags a fully-marked session that was never written up", () => {
    // The reversal, stated as plainly as it can be: the register is done and
    // the entry is still owed, because the families have been told nothing. A
    // gedu note does not count — nobody outside staff can read it.
    expect(
      entryNeedsAttention(past("r", { attendance: ALL_MARKED }), ROSTER),
    ).toBe(true);
    expect(
      entryNeedsAttention(
        past("s", { attendance: ALL_MARKED, staffNote: "Watch Siiri." }),
        ROSTER,
      ),
    ).toBe(true);
  });

  it("keeps flagging a finished write-up until it has been emailed", () => {
    // The third part, in the order a gedu meets it: the register is done, the
    // report is written, and the families have not been told it exists.
    expect(
      entryNeedsAttention(
        past("t", { attendance: ALL_MARKED, report: "# Redstone week" }),
        ROSTER,
      ),
    ).toBe(true);
  });

  it("clears once the write-up has been sent as well", () => {
    expect(entryNeedsAttention(sentPast("t"), ROSTER)).toBe(false);
  });

  it("keeps flagging a partially-marked session", () => {
    // The whole point of allowing a partial save: the work saved, and the entry
    // still asks for the rest of it.
    expect(
      entryNeedsAttention(past("p", { attendance: { a: "present" } }), ROSTER),
    ).toBe(true);
    expect(
      entryNeedsAttention(
        past("p", { attendance: { a: "present", b: "absent" } }),
        ROSTER,
      ),
    ).toBe(true);
  });

  it("treats an all-absent record as an answered register, not an empty one", () => {
    // "Everybody was away" is a real claim, and marking every row absent is how
    // it is made — nothing like a sheet nobody has touched. With the write-up
    // on it too, the entry is done.
    expect(
      entryNeedsAttention(
        sentPast("r", {
          attendance: { a: "absent", b: "absent", c: "absent" },
          report: "# Nobody came",
        }),
        ROSTER,
      ),
    ).toBe(false);
  });

  it("does not reopen when a child joins the group after the session ended", () => {
    const entry = sentPast("r");
    const grown = [...ROSTER, lateJoiner("d", "Linnéa")];
    expect(entryNeedsAttention(entry, ROSTER)).toBe(false);
    expect(entryNeedsAttention(entry, grown)).toBe(false);
  });

  it("still reopens for somebody who was in the group while it ran", () => {
    // The other half of the same rule: a member who joined mid-session is
    // expected, so a sheet that never answered for them is unfinished.
    const entry = sentPast("r2");
    const grown = [
      ...ROSTER,
      { id: "d", firstName: "Linnéa", placedAt: new Date(START.getTime() + 60_000) },
    ];
    expect(entryNeedsAttention(entry, grown)).toBe(true);
  });

  it("never flags a session from before the enforcement epoch", () => {
    // Nothing was ever asked of it, so however little is recorded it is not
    // outstanding work — and it must not add to a dashboard badge either.
    expect(entryNeedsAttention(unowedPast("o"), ROSTER)).toBe(false);
    expect(
      entryNeedsAttention(unowedPast("p", { attendance: { a: "present" } }), ROSTER),
    ).toBe(false);
  });

  it("never flags a session that has started but not yet ended", () => {
    // The other thing `owed: false` means. A gedu part-way through the register
    // of the club they are standing in has not failed to do anything yet, and
    // the SQL count that feeds the dashboard badge waits for the end instant
    // too — so an amber marker here would be the client disagreeing with the
    // badge as well as nagging early.
    expect(entryNeedsAttention(unowedPast("live"), ROSTER)).toBe(false);
    expect(
      entryNeedsAttention(
        unowedPast("half", { attendance: { a: "present", b: "absent" } }),
        ROSTER,
      ),
    ).toBe(false);
  });

  it("still flags it once the session has ended and the sheet is unfinished", () => {
    // The transition the end boundary exists to make: same entry, same partial
    // sheet, and the only thing that changed is that the hour ran out.
    expect(
      entryNeedsAttention(past("ended", { attendance: { a: "present" } }), ROSTER),
    ).toBe(true);
  });

  it("never flags anything against an empty roster", () => {
    // No register to finish and no family to write to. It matters more now than
    // it did: with the report owed as well, a group with nobody in it would
    // otherwise manufacture one alert per week for ever.
    expect(entryNeedsAttention(past("g"), [])).toBe(false);
    expect(entryNeedsAttention(past("r", { report: "# Week" }), [])).toBe(false);
    // Not even for the send, which is the one part an empty group could in
    // principle still be asked for — there is nobody to send to.
    expect(
      entryNeedsAttention(past("s", { attendance: ALL_MARKED }), []),
    ).toBe(false);
  });
});

describe("countEntriesNeedingAttention", () => {
  it("counts every owed entry missing either half", () => {
    const entries: SessionFeedEntry[] = [
      future("u"),
      // Nothing on it.
      past("g1"),
      // A report and no register.
      past("g2", { report: "Notes but no attendance." }),
      // A part-marked register and no report.
      past("g3", { attendance: { a: "present" } }),
      // A finished register and no report — counted now, silent before.
      past("g4", { attendance: ALL_MARKED }),
      // Marked off and written up, never emailed — counted for the third gap.
      past("g5", { attendance: ALL_MARKED, report: "# Week" }),
      // All three parts in: the only past entry here that is not work.
      sentPast("done"),
      unowedPast("o"),
      noRecord("n"),
    ];
    expect(countEntriesNeedingAttention(entries, ROSTER)).toBe(5);
  });

  it("is zero for an empty feed", () => {
    expect(countEntriesNeedingAttention([], ROSTER)).toBe(0);
  });

  it("skips the sessions that ran before anybody in the group had joined", () => {
    // The early weeks of a group that filled up later, beside one it ran
    // with a member in it. Only the second is anybody's work.
    const before = past("before");
    const after: PastSessionFeedEntry = {
      ...past("after"),
      startsAt: new Date(START.getTime() + 7 * 24 * 60 * 60 * 1000),
      endsAt: new Date(END.getTime() + 7 * 24 * 60 * 60 * 1000),
    };
    expect(
      countEntriesNeedingAttention(
        [before, after],
        [lateJoiner("d", "Linnéa"), lateJoiner("e", "Onni")],
      ),
    ).toBe(1);
  });

  it("counts the final session once, however many members owe a creation", () => {
    // The badge's unit does not change: it counts SESSIONS needing attention.
    // A run where nobody supplied anything is one outstanding session, not one
    // per child — which is the property the SQL twin gets for free by attaching
    // its fourth condition to an occurrence rather than to a member.
    const entries: SessionFeedEntry[] = [
      sentPast("final"),
      sentPast("earlier"),
    ];

    expect(
      countEntriesNeedingAttention(entries, ROSTER, obligation([])),
    ).toBe(1);
  });
});

/**
 * ============================================================================
 * The fourth condition: the final session of a run that requires creations.
 * ============================================================================
 *
 * This half of the derivation has a **twin in SQL** — the gedu dashboard's
 * assignment-summaries RPC, whose `attention_count` asks the same four questions
 * of the same occurrence — and the two must agree or the badge counts a session
 * the card calls finished. Every property asserted below is one the SQL side
 * also has, and the comments name which:
 *
 * - it fires on **exactly one occurrence** of a run (SQL: an equality against
 *   the final-occurrence lateral);
 * - it is measured over the final session's **register** (SQL: the same
 *   group_placements_during the attendance condition asks);
 * - and over only the members of it still in the group (SQL: narrowed to the
 *   members of the group now);
 * - and of those, only the ones its register marks **present** (SQL: an EXISTS
 *   on a `present` row in session_attendance for that occurrence) — absent and
 *   unmarked members owe nothing;
 * - an **open-ended** run never owes (SQL: the lateral answers NULL and the
 *   equality never holds);
 * - it never fires **before the epoch** (SQL: the occurrence set is floored
 *   there), which on this side is the `owed` flag it sits behind.
 */
describe("entryOwesCreations", () => {
  it("is false with no obligation at all — the common product", () => {
    // An unflagged product passes `null`, and that is the whole of the flag's
    // reach into this module: there is no second boolean to keep in step.
    expect(entryOwesCreations(sentPast("final"), ROSTER, null)).toBe(false);
  });

  it("is false on an open-ended run, which has no final session", () => {
    // Documented behaviour rather than an error: a consumer club with no end
    // date can be flagged and simply never owes.
    expect(
      entryOwesCreations(sentPast("final"), ROSTER, obligation([], null)),
    ).toBe(false);
  });

  it("fires on the final session only, not on the ones before it", () => {
    expect(entryOwesCreations(sentPast("final"), ROSTER, ONE_MISSING)).toBe(
      true,
    );
    expect(entryOwesCreations(sentPast("week-3"), ROSTER, ONE_MISSING)).toBe(
      false,
    );
  });

  it("is false once every current roster member has one", () => {
    expect(entryOwesCreations(sentPast("final"), ROSTER, ALL_CREATED)).toBe(
      false,
    );
  });

  it("is measured over the current roster, so leaving clears the debt", () => {
    // Elias is the one with nothing. Take him off the roster and the run is
    // square — the same reading the attendance condition already makes, and the
    // same one the SQL's EXISTS over *active* participations makes.
    const withoutElias = ROSTER.filter((gamer) => gamer.id !== "c");

    expect(entryOwesCreations(sentPast("final"), ROSTER, ONE_MISSING)).toBe(
      true,
    );
    expect(
      entryOwesCreations(sentPast("final"), withoutElias, ONE_MISSING),
    ).toBe(false);
  });

  it("does not reopen when somebody joins after the final session", () => {
    // The owner's principle: a gedu owes a creation for every gamer who was in
    // the group at the time of the last session. Hilda was not, so she owes
    // nothing and a square run stays square. This asserted the opposite for one
    // revision, while only the register was scoped — which put the same member
    // off the final session's register and on its list of people owing a
    // creation for that session, on one card.
    const grown = [...ROSTER, lateJoiner("d", "Hilda")];

    expect(entryOwesCreations(sentPast("final"), ROSTER, ALL_CREATED)).toBe(
      false,
    );
    expect(entryOwesCreations(sentPast("final"), grown, ALL_CREATED)).toBe(
      false,
    );
  });

  it("still owes for a member who joined while the final session ran", () => {
    // The generous boundary the register draws, drawn here too: somebody placed
    // into the group mid-afternoon may well have been in the room, and when the
    // register says she was, the run is not finished until she has supplied
    // something.
    const midSession = [
      ...ROSTER,
      { id: "d", firstName: "Hilda", placedAt: new Date(START.getTime() + 60_000) },
    ];
    const final = sentPast("final", {
      attendance: { ...ALL_MARKED, d: "present" },
    });

    expect(entryOwesCreations(final, midSession, ALL_CREATED)).toBe(true);
  });

  it("owes nothing from a member marked absent at the final session", () => {
    // Väinö is marked absent on the fixture register and has no creation. He
    // made nothing at the session the creation is the work of, so the run is
    // square (owner ruling, 2026-12-08).
    expect(
      entryOwesCreations(sentPast("final"), ROSTER, obligation(["a", "c"])),
    ).toBe(false);
  });

  it("owes from the same member once the register marks them present", () => {
    // The same entry with Väinö's mark turned round: now he owes.
    const final = sentPast("final", {
      attendance: { a: "present", b: "present", c: "present" },
    });

    expect(entryOwesCreations(final, ROSTER, obligation(["a", "c"]))).toBe(
      true,
    );
  });

  it("owes nothing from a member not yet marked — the register holds the session instead", () => {
    // Väinö has no mark and no creation. The creations condition does not count
    // him, but the session is not finished either: its register is short a
    // mark, which is the condition that keeps it owed until somebody answers.
    const final = sentPast("final", {
      attendance: { a: "present", c: "present" },
    });
    const missingVaino = obligation(["a", "c"]);

    expect(entryOwesCreations(final, ROSTER, missingVaino)).toBe(false);
    expect(entryCompleteness(final, ROSTER, missingVaino)).toBe(
      "needs_attention",
    );
    expect(attendanceTally(final, ROSTER, final.attendance).complete).toBe(
      false,
    );
  });

  it("owes nothing when the final session expected nobody", () => {
    // A group formed entirely after its own last session — every seat postdates
    // it, so there is nobody the session could owe a creation for. The empty
    // roster case one step along.
    const allNew = ROSTER.map((g) => lateJoiner(g.id, g.firstName));

    expect(entryOwesCreations(sentPast("final"), allNew, obligation([]))).toBe(
      false,
    );
  });

  it("owes nothing on an empty roster", () => {
    expect(entryOwesCreations(sentPast("final"), [], obligation([]))).toBe(
      false,
    );
  });
});

describe("creationsMembers", () => {
  const MARKS = { a: "present", b: "absent" } as const;
  const owedIds = (entry: SessionFeedEntry, group: readonly Member[]) =>
    creationsMembers(entry, members(group)).map((gamer) => gamer.id);

  it("lists the members on the register marked present, and no one else", () => {
    // Aino is present, Väinö absent and Elias unmarked: only Aino is owed from.
    expect(owedIds(past("e", { attendance: MARKS }), ROSTER)).toEqual(["a"]);
  });

  it("leaves out a member placed after the session, whatever is stored", () => {
    // A stored mark for somebody off the register is kept, never counted — the
    // register's rule, and this one's.
    const grown = [...ROSTER, lateJoiner("d", "Linnéa")];
    expect(
      owedIds(past("e", { attendance: { ...MARKS, d: "present" } }), grown),
    ).toEqual(["a"]);
  });

  it("reads a running session's marks the same way", () => {
    // The final session in progress: the register is open, and a member marked
    // present already counts, though nothing is owed until the session ends.
    expect(owedIds(future("e", { attendance: MARKS }), ROSTER)).toEqual(["a"]);
  });

  it("is empty on a gap, which has nothing recorded on it", () => {
    expect(owedIds(noRecord("e"), ROSTER)).toEqual([]);
  });
});

describe("entryCompleteness — the creations condition", () => {
  it("holds the check back on a session that is otherwise finished", () => {
    // Marked off, written up and sent — and still not done, because this is the
    // last session of a run that owes a creation from everybody in it.
    expect(entryCompleteness(sentPast("final"), ROSTER, ONE_MISSING)).toBe(
      "needs_attention",
    );
    expect(entryCompleteness(sentPast("final"), ROSTER, ALL_CREATED)).toBe(
      "complete",
    );
  });

  it("supplying the missing creation completes the session", () => {
    // The acceptance criterion, stated as the transition it describes: the same
    // entry, the same roster, one more creation.
    const entry = sentPast("final");

    expect(entryNeedsAttention(entry, ROSTER, ONE_MISSING)).toBe(true);
    expect(entryIsComplete(entry, ROSTER, ALL_CREATED)).toBe(true);
  });

  it("leaves every other session of the run alone", () => {
    expect(entryCompleteness(sentPast("week-3"), ROSTER, ONE_MISSING)).toBe(
      "complete",
    );
  });

  it("does not rescue a session that is missing one of the other three", () => {
    // The four conditions are joined by OR on the SQL side and by conjunction
    // here; a run with every creation in still owes its register.
    expect(
      entryCompleteness(
        past("final", { report: "# Last week", reportEmailedAt: EMAILED_AT }),
        ROSTER,
        ALL_CREATED,
      ),
    ).toBe("needs_attention");
  });

  it("ignores creations on a session nothing is owed for", () => {
    // The same asymmetry the emailed test already has, and for the same reason:
    // the SQL's occurrence set is floored at the enforcement epoch, so a
    // pre-epoch final session is not in it. Flagging one here would strip the
    // green check off history with no way to earn it back except by going and
    // filling in creations for a term that finished before the platform asked.
    expect(
      entryCompleteness(
        unowedPast("final", {
          attendance: ALL_MARKED,
          report: "# From memory",
        }),
        ROSTER,
        ONE_MISSING,
      ),
    ).toBe("complete");
  });

  it("never flags an empty roster, creations or not", () => {
    expect(entryCompleteness(past("final"), [], ONE_MISSING)).toBeNull();
  });
});

describe("entryCompleteness — a session the viewer has filed an absence for", () => {
  const VIEWER = "de3c0a6f-1b8e-4c25-9f70-2a41d8b3c5e9";
  const OTHER = "7b5f1d92-4c08-4e31-8a6d-1f90c2e73b48";

  /**
   * The staffing of a date the viewer has a live request on, in whichever
   * state. Built through the real derivation rather than hand-shaped, so a case
   * here cannot assert against a staffing the module would never produce.
   */
  function absentViewer(status: "open" | "substituted") {
    return deriveSessionStaffing({
      gedus: [
        {
          id: VIEWER,
          firstName: "Sanna",
          role: "primary",
          startedAt: new Date("2020-01-01T00:00:00Z"),
          endedAt: null,
        },
      ],
      requests: [
        {
          id: "req-1",
          sessionDate: "2026-03-16",
          requestedBy: { id: VIEWER, firstName: "Sanna" },
          role: "primary",
          status,
          substituteId:
            status === "substituted" ? { id: OTHER, firstName: "Joonas" } : null,
        },
      ],
      sessionDate: "2026-03-16",
      sessionStartsAt: new Date("2026-03-16T14:30:00Z"),
      viewerId: VIEWER,
    });
  }

  it("withholds the warning while the request stands, open or substituted", () => {
    // The gedu said they cannot be there. Whoever ends up running it, an
    // unfinished register on that date is not this viewer's work outstanding —
    // which is the same date the SQL badge drops out of its own count.
    expect(
      entryCompleteness(past("p", { staffing: absentViewer("open") }), ROSTER),
    ).toBeNull();
    expect(
      entryCompleteness(past("p", { staffing: absentViewer("substituted") }), ROSTER),
    ).toBeNull();
    // And the same entry with nobody absent is flagged, so the case above is
    // about the request rather than about anything else on the entry.
    expect(entryCompleteness(past("p"), ROSTER)).toBe("needs_attention");
  });

  it("still awards the check when somebody else finished it", () => {
    // Deliberately not symmetrical with the warning: a session that is finished
    // is finished, and saying so to the gedu who was away is more use than
    // silence.
    expect(
      entryCompleteness(
        sentPast("p", { staffing: absentViewer("substituted") }),
        ROSTER,
      ),
    ).toBe("complete");
  });

  it("goes on flagging it for a surface with no viewer", () => {
    // The admin group page renders the same card and has no request of its own,
    // so the session it still has to chase keeps its warning.
    const staffing = deriveSessionStaffing({
      gedus: [
        {
          id: VIEWER,
          firstName: "Sanna",
          role: "primary",
          startedAt: new Date("2020-01-01T00:00:00Z"),
          endedAt: null,
        },
      ],
      requests: [
        {
          id: "req-1",
          sessionDate: "2026-03-16",
          requestedBy: { id: VIEWER, firstName: "Sanna" },
          role: "primary",
          status: "open",
          substituteId: null,
          isMine: false,
        },
      ],
      sessionDate: "2026-03-16",
      sessionStartsAt: new Date("2026-03-16T14:30:00Z"),
    });
    expect(entryCompleteness(past("p", { staffing }), ROSTER)).toBe(
      "needs_attention",
    );
  });

  it("drops the entry out of the alert-badge count", () => {
    // The count reads the same derivation, so the two cannot disagree about
    // which sessions are the gedu's outstanding work.
    const entries = [
      past("a"),
      past("b", { staffing: absentViewer("open") }),
      past("c"),
    ];
    expect(countEntriesNeedingAttention(entries, ROSTER)).toBe(2);
  });
});

describe("entryCompleteness — a session the viewer was not expected at", () => {
  const VIEWER = "5c2e8f41-9a7d-4b63-8e15-d0b4a7f93c26";
  const OTHER = "a91f3c07-62d4-4e8b-b5a0-3d7e1c9f2468";
  const SESSION_DATE = "2026-03-16";
  const SESSION_START = new Date("2026-03-16T14:30:00Z");

  /** The viewer's one period on the group, and OTHER's, who has always held it. */
  function staffingWithViewer(
    period: { startedAt: string; endedAt: string | null } | null,
    viewerId: string | null = VIEWER,
  ) {
    return deriveSessionStaffing({
      gedus: [
        {
          id: OTHER,
          firstName: "Joonas",
          role: "primary",
          startedAt: new Date("2020-01-01T00:00:00Z"),
          endedAt: null,
        },
        ...(period === null
          ? []
          : [
              {
                id: VIEWER,
                firstName: "Sanna",
                role: "assistant" as const,
                startedAt: new Date(period.startedAt),
                endedAt: period.endedAt === null ? null : new Date(period.endedAt),
              },
            ]),
      ],
      requests: [],
      sessionDate: SESSION_DATE,
      sessionStartsAt: SESSION_START,
      viewerId,
    });
  }

  it("withholds the warning on a session before the viewer's period began", () => {
    const staffing = staffingWithViewer({
      startedAt: "2026-03-20T00:00:00Z",
      endedAt: null,
    });
    expect(entryCompleteness(past("p", { staffing }), ROSTER)).toBeNull();
  });

  it("withholds the warning on a session after the viewer's period ended", () => {
    const staffing = staffingWithViewer({
      startedAt: "2026-01-01T00:00:00Z",
      endedAt: "2026-03-10T00:00:00Z",
    });
    expect(entryCompleteness(past("p", { staffing }), ROSTER)).toBeNull();
  });

  it("withholds it from a gedu taken off the group once the session's window has closed", () => {
    // Inside their ended period, so they were expected — but the seat no
    // longer reaches the date, and the dashboard's ended card drops it too.
    const staffing = {
      ...staffingWithViewer({
        startedAt: "2026-01-01T00:00:00Z",
        endedAt: "2026-03-20T00:00:00Z",
      }),
      viewerMayWrite: false,
      viewerMaySend: false,
    };
    expect(staffing.viewerIsExpected).toBe(true);
    expect(entryCompleteness(past("p", { staffing }), ROSTER)).toBeNull();
    expect(
      entryCompleteness(sentPast("p", { staffing }), ROSTER),
    ).toBe("complete");
  });

  it("withholds it from a substitute on the group's other dates", () => {
    // A viewer with no period at all: they reach the group through a
    // substitution on some other date, and this session is not theirs.
    expect(
      entryCompleteness(past("p", { staffing: staffingWithViewer(null) }), ROSTER),
    ).toBeNull();
  });

  it("flags a session inside the viewer's own period", () => {
    const staffing = staffingWithViewer({
      startedAt: "2026-01-01T00:00:00Z",
      endedAt: "2026-03-20T00:00:00Z",
    });
    expect(entryCompleteness(past("p", { staffing }), ROSTER)).toBe(
      "needs_attention",
    );
  });

  it("withholds nothing on a surface with no viewer", () => {
    const staffing = staffingWithViewer(null, null);
    expect(entryCompleteness(past("p", { staffing }), ROSTER)).toBe(
      "needs_attention",
    );
  });

  it("still awards the check on a session that is not the viewer's", () => {
    expect(
      entryCompleteness(
        sentPast("p", { staffing: staffingWithViewer(null) }),
        ROSTER,
      ),
    ).toBe("complete");
  });
});

describe("planEditorStateFromEntry / planDraftFromEditorState", () => {
  it("seeds a session with no notes on it with empty fields", () => {
    expect(planEditorStateFromEntry(future("f"))).toEqual({
      report: "",
      staffNote: "",
    });
  });

  it("seeds from existing notes, mapping nulls to empty strings", () => {
    expect(
      planEditorStateFromEntry(
        future("f", {
          report: "Redstone follow-up.",
          staffNote: "Charge the laptop.",
        }),
      ),
    ).toEqual({
      report: "Redstone follow-up.",
      staffNote: "Charge the laptop.",
    });
  });

  it("trims both notes on the way out", () => {
    expect(
      planDraftFromEditorState({
        report: "  Harbour road.  ",
        staffNote: "  Pair Siiri with Aino.  ",
      }),
    ).toEqual({
      kind: "plan",
      report: "Harbour road.",
      staffNote: "Pair Siiri with Aino.",
    });
  });
});

describe("applyPlanDraftToEntry", () => {
  it("folds notes back in, keeping identity and schedule", () => {
    const entry = future("f");
    expect(
      applyPlanDraftToEntry(entry, {
        kind: "plan",
        report: "Lighthouse week.",
        staffNote: "Bring the spare mouse.",
      }),
    ).toEqual({
      kind: "future",
      id: "f",
      startsAt: START,
      endsAt: END,
      // Carried through with the identity and the schedule: who is expected at
      // a session is not something writing notes for it changes.
      staffing: NO_SESSION_STAFFING,
      report: "Lighthouse week.",
      staffNote: "Bring the spare mouse.",
      // A future entry carries a sheet now, because one of them can be the
      // session in progress. Planning notes never touch it.
      attendance: {},
      // Nor its photos, for the same reason — and because they were never draft
      // state to begin with.
      images: [],
      // Carried through rather than rewritten: the stamp is the database's, and
      // folding a draft in locally must not invent a name the next read could
      // contradict.
      lastEditedBy: null,
    });
  });

  /*
   * The carry-through, asserted against somebody rather than against the
   * default null — which is the only version of this that can fail. An entry
   * already stamped by Sanna comes back stamped by Sanna, however much of its
   * text the draft rewrites: this function does not know who is saving, the
   * stamp is the database's, and the authoritative answer arrives with the
   * refetched row.
   */
  it("keeps the existing editor on the folded entry", () => {
    const entry = future("f", {
      report: "Lighthouse week.",
      lastEditedBy: EDITOR,
    });
    const folded = applyPlanDraftToEntry(entry, {
      kind: "plan",
      report: "Harbour road instead.",
      staffNote: "Bring the spare mouse.",
    });
    expect(folded.report).toBe("Harbour road instead.");
    expect(folded.lastEditedBy).toEqual(EDITOR);
  });

  it("collapses cleared notes to null so their blocks stop rendering", () => {
    const entry = future("f", { report: "old", staffNote: "old" });
    expect(
      applyPlanDraftToEntry(entry, {
        kind: "plan",
        report: "",
        staffNote: "",
      }),
    ).toMatchObject({ report: null, staffNote: null });
  });

  it("round-trips notes through the editor without losing anything", () => {
    const entry = future("f", {
      report: "Lighthouse week.",
      staffNote: "Bring the spare mouse.",
    });
    expect(
      applyPlanDraftToEntry(
        entry,
        planDraftFromEditorState(planEditorStateFromEntry(entry)),
      ),
    ).toEqual(entry);
  });
});

describe("attendanceTally", () => {
  it("counts present, marked and completeness in one pass", () => {
    expect(attendanceTally(past("t"), ROSTER, ALL_MARKED)).toEqual({
      present: 2,
      marked: 3,
      total: 3,
      complete: true,
    });
  });

  it("is incomplete while any roster member is unmarked", () => {
    expect(attendanceTally(past("t"), ROSTER, { a: "present" })).toEqual({
      present: 1,
      marked: 1,
      total: 3,
      complete: false,
    });
  });

  it("counts over the roster, so a departed child can't skew either number", () => {
    // A child who left the group leaves a key behind; counting keys would both
    // report "3 of 3 present" on two survivors and make an unfinished sheet
    // look complete.
    expect(
      attendanceTally(past("t"), ROSTER, {
        a: "present",
        b: "absent",
        departed: "present",
      }),
    ).toEqual({ present: 1, marked: 2, total: 3, complete: false });
  });

  it("is trivially complete for an empty roster", () => {
    expect(attendanceTally(past("t"), [], {})).toEqual({
      present: 0,
      marked: 0,
      total: 0,
      complete: true,
    });
  });

  it("treats an untouched sheet as zero marked, not zero present", () => {
    expect(attendanceTally(past("t"), ROSTER, {})).toEqual({
      present: 0,
      marked: 0,
      total: 3,
      complete: false,
    });
  });
});

describe("the editor and stored marks off the register", () => {
  it("survives a full open-and-save round trip for somebody off the register", () => {
    // The editor carries every stored mark and the save writes only the
    // register's marks that changed, so a mark for somebody the session's
    // register does not hold — Linnéa, placed after it ended — is neither drawn
    // nor counted nor touched: reopening and saving an old session is inert.
    const entry = past("s", {
      attendance: { ...ALL_MARKED, d: "absent" },
      report: "Redstone week.",
    });

    const saved = applyDraftToEntry(
      entry,
      draftFromEditorState(editorStateFromEntry(entry)),
    );

    expect(saved).toEqual(entry);
    expect(saved).toMatchObject({ attendance: { d: "absent" } });
    expect(
      attendanceTally(entry, [...ROSTER, lateJoiner("d", "Linnéa")], {
        ...ALL_MARKED,
        d: "absent",
      }),
    ).toEqual({ present: 2, marked: 3, total: 3, complete: true });
  });
});

/** A placement period as a case writes it: from, and until (or still open). */
function period(
  startedAt: Date,
  endedAt: Date | null,
  pauses: SessionFeedPlacement["pauses"] = [],
): SessionFeedPlacement {
  return { participantId: "d", firstName: "Linnéa", startedAt, endedAt, pauses };
}

const MINUTE = 60_000;
const at = (base: Date, minutes: number) => new Date(base.getTime() + minutes * MINUTE);

/**
 * The register's pause half, against the cases the database's twin
 * (`seat_paused_throughout`, through `group_placements_during`) is tested with
 * in `tests/db/seat-pauses.test.ts`. `until` is the end the database hands
 * over: an ended pause's end, a planned resume still ahead, or null when no
 * end is in sight.
 */
describe("isPlacedDuringSession — a pause covering the whole session", () => {
  const DAY = 24 * 60;
  const placedFor = (pauses: SessionFeedPlacement["pauses"]) => period(FOUNDED, null, pauses);
  const session = (days: number, minutes = 60) => ({
    startsAt: at(START, days * DAY),
    endsAt: at(START, days * DAY + minutes),
  });

  it("keeps a session inside an ended pause off, and the sessions it starts or ends in on", () => {
    const ended = placedFor([{ startedAt: at(START, -20 * DAY), until: at(START, -10 * DAY) }]);
    expect(isPlacedDuringSession(ended, session(-15))).toBe(false);
    expect(isPlacedDuringSession(ended, { startsAt: at(START, -20 * DAY - 30), endsAt: at(START, -20 * DAY + 30) })).toBe(true);
    expect(isPlacedDuringSession(ended, { startsAt: at(START, -10 * DAY - 30), endsAt: at(START, -10 * DAY + 30) })).toBe(true);
  });

  it("covers a session running exactly from the pause's start to its end", () => {
    const pause = placedFor([{ startedAt: START, until: END }]);
    expect(isPlacedDuringSession(pause, WHEN)).toBe(false);
    expect(isPlacedDuringSession(placedFor([{ startedAt: at(START, 1), until: END }]), WHEN)).toBe(true);
    expect(isPlacedDuringSession(placedFor([{ startedAt: START, until: at(END, -1) }]), WHEN)).toBe(true);
  });

  it("puts a session after the pause's end back on", () => {
    const resuming = placedFor([{ startedAt: at(START, -5 * DAY), until: at(START, 2 * DAY) }]);
    expect(isPlacedDuringSession(resuming, session(1))).toBe(false);
    expect(isPlacedDuringSession(resuming, session(3))).toBe(true);
  });

  it("keeps every session from its start on off when no end is in sight", () => {
    const open = placedFor([{ startedAt: at(START, -5 * DAY), until: null }]);
    expect(isPlacedDuringSession(open, session(-1))).toBe(false);
    expect(isPlacedDuringSession(open, session(5))).toBe(false);
    // …but not one before it started, nor the one it started in.
    expect(isPlacedDuringSession(open, session(-6))).toBe(true);
    expect(isPlacedDuringSession(open, { startsAt: at(START, -5 * DAY - 30), endsAt: at(START, -5 * DAY + 30) })).toBe(true);
  });

  it("leaves off the sessions a pause still ahead will cover", () => {
    const scheduled = placedFor([{ startedAt: at(START, DAY), until: at(START, 5 * DAY) }]);
    expect(isPlacedDuringSession(scheduled, session(0))).toBe(true);
    expect(isPlacedDuringSession(scheduled, session(2))).toBe(false);
    expect(isPlacedDuringSession(scheduled, session(6))).toBe(true);
  });

  it("asks every pause of the seat", () => {
    const twice = placedFor([
      { startedAt: at(START, -20 * DAY), until: at(START, -10 * DAY) },
      { startedAt: at(START, DAY), until: null },
    ]);
    expect(isPlacedDuringSession(twice, session(-15))).toBe(false);
    expect(isPlacedDuringSession(twice, session(0))).toBe(true);
    expect(isPlacedDuringSession(twice, session(3))).toBe(false);
  });

  it("treats a one-instant session as covered only when the pause holds the instant", () => {
    const ended = placedFor([{ startedAt: at(START, -20 * DAY), until: at(START, -10 * DAY) }]);
    const instant = (minutes: number) => ({ startsAt: at(START, minutes), endsAt: at(START, minutes) });
    expect(isPlacedDuringSession(ended, instant(-15 * DAY))).toBe(false);
    // At its end, the pause no longer holds it; at its start, it does.
    expect(isPlacedDuringSession(ended, instant(-10 * DAY))).toBe(true);
    expect(isPlacedDuringSession(ended, instant(-20 * DAY))).toBe(false);
    expect(isPlacedDuringSession(placedFor([{ startedAt: START, until: null }]), instant(0))).toBe(false);
  });

  it("leaves a paused member off the register, and every count built on it", () => {
    const placements: SessionFeedPlacement[] = [
      { participantId: "a", firstName: "Aino", startedAt: FOUNDED, endedAt: null, pauses: [] },
      {
        participantId: "p",
        firstName: "Milo",
        startedAt: FOUNDED,
        endedAt: null,
        pauses: [{ startedAt: at(START, -DAY), until: at(START, 7 * DAY) }],
      },
    ];
    expect(sessionRegister(WHEN, placements)).toEqual([{ id: "a", firstName: "Aino" }]);
    expect(sessionRegister(session(14), placements).map((gamer) => gamer.id)).toEqual(["a", "p"]);
  });
});

describe("isPlacedDuringSession", () => {
  it("puts somebody placed before the session and still placed on its register", () => {
    expect(isPlacedDuringSession(period(FOUNDED, null), WHEN)).toBe(true);
  });

  it("puts a late arrival on it — placed after the start, before the end", () => {
    expect(isPlacedDuringSession(period(at(START, 30), null), WHEN)).toBe(true);
  });

  it("puts an early leaver on it — gone after the start, before the end", () => {
    expect(isPlacedDuringSession(period(FOUNDED, at(START, 30)), WHEN)).toBe(true);
  });

  it("puts a trial-shaped placement spanning exactly the session on it", () => {
    expect(isPlacedDuringSession(period(START, END), WHEN)).toBe(true);
    // …and on neither neighbour: it ends as the session ends and began as it began.
    const nextWeek = { startsAt: at(START, 7 * 24 * 60), endsAt: at(END, 7 * 24 * 60) };
    const lastWeek = { startsAt: at(START, -7 * 24 * 60), endsAt: at(END, -7 * 24 * 60) };
    expect(isPlacedDuringSession(period(START, END), nextWeek)).toBe(false);
    expect(isPlacedDuringSession(period(START, END), lastWeek)).toBe(false);
  });

  it("keeps off somebody placed at the session's end or later — half-open", () => {
    expect(isPlacedDuringSession(period(END, null), WHEN)).toBe(false);
    expect(isPlacedDuringSession(period(at(END, 1), null), WHEN)).toBe(false);
    expect(isPlacedDuringSession(period(at(END, -1), null), WHEN)).toBe(true);
  });

  it("keeps off somebody gone at the session's start or earlier — half-open", () => {
    expect(isPlacedDuringSession(period(FOUNDED, START), WHEN)).toBe(false);
    expect(isPlacedDuringSession(period(FOUNDED, at(START, -1)), WHEN)).toBe(false);
    expect(isPlacedDuringSession(period(FOUNDED, at(START, 1)), WHEN)).toBe(true);
  });

  it("treats a zero-length session as its one instant, held or not", () => {
    const instant = { startsAt: START, endsAt: START };
    // Placed at the instant, or before and still there: held.
    expect(isPlacedDuringSession(period(START, null), instant)).toBe(true);
    expect(isPlacedDuringSession(period(FOUNDED, at(START, 1)), instant)).toBe(true);
    // Gone at the instant, or placed after it: not held.
    expect(isPlacedDuringSession(period(FOUNDED, START), instant)).toBe(false);
    expect(isPlacedDuringSession(period(at(START, 1), null), instant)).toBe(false);
  });
});

describe("sessionRegister", () => {
  it("places a moved member on the old group's sessions before the move and the new group's after", () => {
    const MOVED = at(END, 3 * 24 * 60);
    const before = WHEN;
    const after = { startsAt: at(START, 7 * 24 * 60), endsAt: at(END, 7 * 24 * 60) };
    const oldGroup: SessionFeedPlacement[] = [
      { participantId: "a", firstName: "Aino", startedAt: FOUNDED, endedAt: null, pauses: [] },
      { participantId: "m", firstName: "Onni", startedAt: FOUNDED, endedAt: MOVED, pauses: [] },
    ];
    const newGroup: SessionFeedPlacement[] = [
      { participantId: "m", firstName: "Onni", startedAt: MOVED, endedAt: null, pauses: [] },
    ];

    expect(sessionRegister(before, oldGroup).map((gamer) => gamer.id)).toEqual(["a", "m"]);
    expect(sessionRegister(after, oldGroup).map((gamer) => gamer.id)).toEqual(["a"]);
    expect(sessionRegister(before, newGroup)).toEqual([]);
    expect(sessionRegister(after, newGroup)).toEqual([{ id: "m", firstName: "Onni" }]);
  });

  it("lists somebody once however many of their periods overlap, in the order the first began", () => {
    const placements: SessionFeedPlacement[] = [
      { participantId: "b", firstName: "Väinö", startedAt: FOUNDED, endedAt: null, pauses: [] },
      { participantId: "d", firstName: "Linnéa", startedAt: FOUNDED, endedAt: at(START, 20), pauses: [] },
      { participantId: "d", firstName: "Linnéa", startedAt: at(START, 40), endedAt: null, pauses: [] },
    ];
    expect(sessionRegister(WHEN, placements)).toEqual([
      { id: "b", firstName: "Väinö" },
      { id: "d", firstName: "Linnéa" },
    ]);
  });

  it("resolves the wire's periods into the instants it compares", () => {
    expect(
      resolveFeedMembers(
        [{ participant_id: "a", first_name: "Aino" }],
        [
          { participant_id: "a", first_name: "Aino", started_at: "2026-02-01T10:00:00.000Z", ended_at: null, pauses: [] },
          {
            participant_id: "z",
            first_name: "Zoe",
            started_at: "2026-01-01T10:00:00.000Z",
            ended_at: "2026-02-01T10:00:00.000Z",
            pauses: [
              { started_at: "2026-01-10T10:00:00.000Z", until: "2026-01-20T10:00:00.000Z" },
              { started_at: "2026-01-25T10:00:00.000Z", until: null },
            ],
          },
        ],
      ),
    ).toEqual({
      roster: [{ id: "a", firstName: "Aino" }],
      placements: [
        {
          participantId: "a",
          firstName: "Aino",
          startedAt: new Date("2026-02-01T10:00:00.000Z"),
          endedAt: null,
          pauses: [],
        },
        {
          participantId: "z",
          firstName: "Zoe",
          startedAt: new Date("2026-01-01T10:00:00.000Z"),
          endedAt: new Date("2026-02-01T10:00:00.000Z"),
          pauses: [
            { startedAt: new Date("2026-01-10T10:00:00.000Z"), until: new Date("2026-01-20T10:00:00.000Z") },
            { startedAt: new Date("2026-01-25T10:00:00.000Z"), until: null },
          ],
        },
      ],
    });
  });
});

/**
 * A group's headcount is the register of the session its Join names: the one
 * in progress or the soonest ahead not cancelled, until five minutes after it
 * ends — the database's group_next_session_date and its register's size.
 */
describe("nextSessionRegisterSize", () => {
  const WEEK = 7 * 24 * 60;
  const session = (weeks: number, cancelled = false): PlannedSession => ({
    date: at(START, weeks * WEEK).toISOString().slice(0, 10),
    startsAt: at(START, weeks * WEEK),
    endsAt: at(END, weeks * WEEK),
    cancelled,
  });
  const plan = [session(0), session(1), session(2)];
  const placements: SessionFeedPlacement[] = [
    // A club member, placed for good.
    { participantId: "a", firstName: "Aino", startedAt: FOUNDED, endedAt: null, pauses: [] },
    // A member who leaves after this week's session, before next week's.
    { participantId: "l", firstName: "Leo", startedAt: FOUNDED, endedAt: at(END, 2 * 24 * 60), pauses: [] },
    // A trial booked for the week after next: its placement is that session.
    { participantId: "t", firstName: "Tuuli", startedAt: at(START, 2 * WEEK), endedAt: at(END, 2 * WEEK), pauses: [] },
  ];

  it("counts the session under way until its voice window closes", () => {
    expect(nextSessionRegisterSize(plan, placements, at(START, 10))).toBe(2);
    expect(nextSessionRegisterSize(plan, placements, at(END, 4))).toBe(2);
  });

  it("then counts the next session, without whoever left before it", () => {
    expect(nextSessionRegisterSize(plan, placements, at(END, 6))).toBe(1);
  });

  it("passes over a cancelled session to the one that runs", () => {
    const cancelled = [session(0), session(1, true), session(2)];
    expect(nextSessionRegisterSize(cancelled, placements, at(END, 6))).toBe(2);
  });

  it("is 0 with no session ahead", () => {
    expect(nextSessionRegisterSize(plan, placements, at(END, 2 * WEEK + 6))).toBe(0);
    expect(nextSessionRegisterSize([], placements, START)).toBe(0);
  });
});

/**
 * Who will not come to a session: the group's members over it (a placement
 * overlapping it) less its register — a seat paused for the whole of it. The
 * twin of group_members_during less group_placements_during.
 */
describe("sessionNotComing", () => {
  const placed = (
    participantId: string,
    firstName: string,
    pauses: SessionFeedPlacement["pauses"] = [],
    startedAt: Date = FOUNDED,
    endedAt: Date | null = null,
  ): SessionFeedPlacement => ({ participantId, firstName, startedAt, endedAt, pauses });

  it("names a member paused for the whole session, and nobody on its register", () => {
    const placements = [
      placed("a", "Aino"),
      placed("b", "Väinö", [{ startedAt: at(START, -24 * 60), until: at(END, 24 * 60) }]),
    ];
    expect(sessionNotComing(WHEN, placements)).toEqual([{ id: "b", firstName: "Väinö" }]);
    expect(sessionRegister(WHEN, placements)).toEqual([{ id: "a", firstName: "Aino" }]);
  });

  it("names a member whose pause has no end in sight (until null)", () => {
    const placements = [placed("b", "Väinö", [{ startedAt: at(START, -60), until: null }])];
    expect(sessionNotComing(WHEN, placements)).toEqual([{ id: "b", firstName: "Väinö" }]);
  });

  it("does not name a member paused for only part of it: they are on its register", () => {
    const placements = [
      // The pause starts after the session has begun.
      placed("a", "Aino", [{ startedAt: at(START, 30), until: null }]),
      // The pause ends before the session does.
      placed("b", "Väinö", [{ startedAt: at(START, -60), until: at(END, -30) }]),
    ];
    expect(sessionNotComing(WHEN, placements)).toEqual([]);
    expect(sessionRegister(WHEN, placements).map((gamer) => gamer.id)).toEqual(["a", "b"]);
  });

  it("does not name a gamer never placed for the session, paused or not", () => {
    const pausedForEver = [{ startedAt: FOUNDED, until: null }];
    const placements = [
      // Placed only after the session ended.
      placed("late", "Leo", pausedForEver, at(END, 60)),
      // Left before it began.
      placed("gone", "Linnéa", pausedForEver, FOUNDED, at(START, -60)),
    ];
    expect(sessionNotComing(WHEN, placements)).toEqual([]);
  });

  it("names a member once however many of their periods overlap, and not at all if any period puts them on the register", () => {
    const pausedThrough = [{ startedAt: FOUNDED, until: null }];
    expect(
      sessionNotComing(WHEN, [
        placed("b", "Väinö", pausedThrough, FOUNDED, at(START, 10)),
        placed("b", "Väinö", pausedThrough, at(START, 10)),
      ]),
    ).toEqual([{ id: "b", firstName: "Väinö" }]);
    expect(
      sessionNotComing(WHEN, [
        placed("b", "Väinö", pausedThrough, FOUNDED, at(START, 10)),
        placed("b", "Väinö", [], at(START, 10)),
      ]),
    ).toEqual([]);
  });
});

/**
 * Who a session that has not started names: the whole register on a
 * low-commitment product, and on any other the members who will not come.
 */
describe("expectedAtSession", () => {
  const register = sessionRegister(WHEN, members(ROSTER).placements);
  const away = { id: "z", firstName: "Zelda" };

  it("names the whole register on a free product, never who is not coming", () => {
    expect(expectedAtSession(future("u"), register, [away], "free", BEFORE_START)).toEqual({
      kind: "register",
      gamers: register,
    });
  });

  it("names nobody on a paid or contract product when nobody is away", () => {
    for (const mode of ["paid", "external_contract"] as const) {
      expect(expectedAtSession(future("u"), register, [], mode, BEFORE_START)).toEqual({
        kind: "not_coming",
        gamers: [],
      });
    }
  });

  it("names the members not coming on an upcoming club session, though they are off its register", () => {
    const placements: SessionFeedPlacement[] = [
      { participantId: "a", firstName: "Aino", startedAt: FOUNDED, endedAt: null, pauses: [] },
      {
        participantId: "z",
        firstName: "Zelda",
        startedAt: FOUNDED,
        endedAt: null,
        pauses: [{ startedAt: FOUNDED, until: null }],
      },
    ];
    expect(
      expectedAtSession(
        future("u"),
        sessionRegister(WHEN, placements),
        sessionNotComing(WHEN, placements),
        "paid",
        BEFORE_START,
      ),
    ).toEqual({ kind: "not_coming", gamers: [away] });
  });

  it("is null once the session has started, and on every past one", () => {
    expect(expectedAtSession(future("live"), register, [], "free", MID_SESSION)).toBeNull();
    expect(expectedAtSession(past("g"), register, [], "free", AFTER_END)).toBeNull();
    expect(expectedAtSession(noRecord("n"), register, [], "free", AFTER_END)).toBeNull();
  });
});

describe("a member who has since left", () => {
  const LEFT = at(END, 2 * 24 * 60);
  const departed: Member = { id: "d", firstName: "Linnéa", placedAt: FOUNDED, leftAt: LEFT };

  it("is still on the register of a session they were placed for, and owed there", () => {
    const entry = sentPast("before-leaving", { attendance: ALL_MARKED });
    expect(entryCompleteness(entry, [...ROSTER, departed])).toBe("needs_attention");
    expect(
      entryCompleteness(
        sentPast("before-leaving", { attendance: { ...ALL_MARKED, d: "present" } }),
        [...ROSTER, departed],
      ),
    ).toBe("complete");
  });

  it("is on no register after they left", () => {
    const later = {
      ...sentPast("after-leaving", { attendance: ALL_MARKED }),
      startsAt: at(START, 7 * 24 * 60),
      endsAt: at(END, 7 * 24 * 60),
    };
    expect(entryCompleteness(later, [...ROSTER, departed])).toBe("complete");
  });

  it("owes no creation for the final session, since one can be filed only for a member", () => {
    const final = sentPast("final", { attendance: { ...ALL_MARKED, d: "present" } });
    const obligation: CreationsObligation = {
      finalEntryId: "final",
      withCreations: new Set(["a", "b", "c"]),
    };
    expect(entryOwesCreations(final, [...ROSTER, departed], obligation)).toBe(false);
    expect(
      creationsMembers(final, members([...ROSTER, departed])).map((gamer) => gamer.id),
    ).toEqual(["a", "c"]);
  });
});

describe("attendanceTally — the expected members", () => {
  it("counts a late joiner out of total, marked and present alike", () => {
    // All three or none: "3 of 4 marked" over a roster of four where one of
    // them is not being asked for is a headline about a different list than the
    // rows under it.
    const grown = [...ROSTER, lateJoiner("d", "Linnéa")];
    expect(attendanceTally(past("t"), grown, ALL_MARKED)).toEqual({
      present: 2,
      marked: 3,
      total: 3,
      complete: true,
    });
  });

  it("leaves a mark for a late joiner out of the counts without losing it", () => {
    const grown = [...ROSTER, lateJoiner("d", "Linnéa")];
    expect(
      attendanceTally(past("t"), grown, { ...ALL_MARKED, d: "present" }),
    ).toEqual({ present: 2, marked: 3, total: 3, complete: true });
  });

  it("counts a mid-session joiner in", () => {
    const grown = [
      ...ROSTER,
      { id: "d", firstName: "Linnéa", placedAt: new Date(START.getTime() + 60_000) },
    ];
    expect(attendanceTally(past("t"), grown, ALL_MARKED)).toEqual({
      present: 2,
      marked: 3,
      total: 4,
      complete: false,
    });
  });

  it("is trivially complete when the session expected nobody", () => {
    // Every seat on the group arrived after this session ran — a group formed
    // last week looking at a term of sessions it did not exist for. The
    // register asks for nothing; the report and the send are asked for exactly
    // as before, because who was in the room is no part of those.
    const allNew = ROSTER.map((g) => lateJoiner(g.id, g.firstName));
    expect(attendanceTally(past("t"), allNew, {})).toEqual({
      present: 0,
      marked: 0,
      total: 0,
      complete: true,
    });
  });
});

describe("the reported scenario", () => {
  it("keeps a finished two-person session finished when two members arrive", () => {
    // The gedu's own words: a session with two participants, both marked
    // present the day it ran; two more members placed into the group the next
    // day; and the card demanding an answer for an afternoon they had no part
    // in, clearable only by recording two absences that never happened.
    const pair: Member[] = [
      { id: "a", firstName: "Aino", placedAt: FOUNDED },
      { id: "b", firstName: "Väinö", placedAt: FOUNDED },
    ];
    const entry = sentPast("reported", {
      attendance: { a: "present", b: "present" },
    });

    expect(entryCompleteness(entry, pair)).toBe("complete");

    const grown = [
      ...pair,
      lateJoiner("c", "Elias"),
      lateJoiner("d", "Linnéa"),
    ];
    expect(entryCompleteness(entry, grown)).toBe("complete");
    expect(entryNeedsAttention(entry, grown)).toBe(false);
    expect(countEntriesNeedingAttention([entry], grown)).toBe(0);

    // And the next session — the one they are actually in the group for —
    // still asks for all four.
    const next = past("next", {
      ...WHEN,
      attendance: { a: "present", b: "present" },
      report: "# Next week",
      reportEmailedAt: EMAILED_AT,
    });
    const laterWhen = {
      startsAt: new Date(START.getTime() + 7 * 24 * 60 * 60 * 1000),
      endsAt: new Date(END.getTime() + 7 * 24 * 60 * 60 * 1000),
    };
    expect(
      entryNeedsAttention({ ...next, ...laterWhen }, grown),
    ).toBe(true);
  });
});

describe("editorStateFromEntry", () => {
  it("opens an untouched session with every row unmarked", () => {
    // Never pre-ticked: a gedu must not be able to save a room they never
    // looked at as a room full of children who were present.
    expect(editorStateFromEntry(past("g"))).toEqual({
      attendance: {},
      report: "",
      staffNote: "",
    });
  });

  it("keeps an unmarked session's existing notes when it opens", () => {
    const state = editorStateFromEntry(
      past("g", { report: "Redstone week.", staffNote: "Watch Siiri." }),
    );
    expect(state.report).toBe("Redstone week.");
    expect(state.staffNote).toBe("Watch Siiri.");
    expect(state.attendance).toEqual({});
  });

  it("reopens a finished session showing exactly what was saved", () => {
    expect(
      editorStateFromEntry(
        past("r", {
          report: "We built a clock tower.",
          attendance: ALL_MARKED,
        }),
      ),
    ).toEqual({
      attendance: { a: "present", b: "absent", c: "present" },
      report: "We built a clock tower.",
      staffNote: "",
    });
  });

  it("reopens a partial save on the marks already made, not on a blank sheet", () => {
    // The reason a partial save is worth allowing at all: the gedu comes back
    // to one row left rather than three.
    const state = editorStateFromEntry(
      past("p", { attendance: { a: "present", b: "absent" } }),
    );
    expect(state.attendance).toEqual({ a: "present", b: "absent" });
  });

  it("carries a stored mark for somebody off the register, which a save never writes", () => {
    const state = editorStateFromEntry(
      past("p", { attendance: { a: "present", departed: "absent" } }),
    );
    expect(state.attendance).toEqual({ a: "present", departed: "absent" });
  });

  it("opens a pre-epoch gap on a blank sheet with blank notes", () => {
    // It is exactly what it says it is: an occurrence nobody has ever written
    // anything against. The editor is the same one, seeded with nothing.
    expect(editorStateFromEntry(noRecord("n"))).toEqual({
      attendance: {},
      report: "",
      staffNote: "",
    });
  });
});

describe("draftFromEditorState", () => {
  const base: SessionEditorState = {
    attendance: { a: "present", b: "present", c: "absent" },
    report: "  We finished the square.  ",
    staffNote: "  Watch Siiri.  ",
  };

  it("emits the past branch, trimmed, with the marks as they stand", () => {
    expect(draftFromEditorState(base)).toEqual({
      kind: "past",
      attendance: { a: "present", b: "present", c: "absent" },
      report: "We finished the square.",
      staffNote: "Watch Siiri.",
    });
  });

  it("emits a partial sheet unchanged rather than refusing it", () => {
    // It used to return null here and the gedu lost the marks they had made.
    // The unmarked rows stay unmarked — nothing is padded into an absence.
    expect(
      draftFromEditorState({ ...base, attendance: { a: "present" } }),
    ).toEqual({
      kind: "past",
      attendance: { a: "present" },
      report: "We finished the square.",
      staffNote: "Watch Siiri.",
    });
  });

  it("emits an empty map for a sheet nobody has touched", () => {
    expect(
      draftFromEditorState({ ...base, attendance: {} }),
    ).toMatchObject({ attendance: {} });
  });

  it("carries every mark through — the save diff is what writes only the register", () => {
    expect(
      draftFromEditorState(
        { ...base, attendance: { a: "present", departed: "present" } },
      ),
    ).toMatchObject({ attendance: { a: "present", departed: "present" } });
  });

  it("saves happily with no notes at all — they are the optional half", () => {
    expect(
      draftFromEditorState(
        { ...base, report: "  ", staffNote: "" },
      ),
    ).toEqual({
      kind: "past",
      attendance: { a: "present", b: "present", c: "absent" },
      report: "",
      staffNote: "",
    });
  });

});

describe("applyDraftToEntry", () => {
  it("turns an unmarked session into a finished one, keeping identity and schedule", () => {
    expect(
      applyDraftToEntry(past("g"), {
        kind: "past",
        attendance: ALL_MARKED,
        report: "Redstone week.",
        staffNote: "",
      }),
    ).toEqual({
      kind: "past",
      id: "g",
      startsAt: START,
      endsAt: END,
      // Carried through with the identity and the schedule: who was expected at
      // a session is not something writing it up changes.
      staffing: NO_SESSION_STAFFING,
      // Carried through untouched: saving a session does not change whether it
      // was ever asked for.
      owed: true,
      // Untouched as well: saving a report is not sending one, and the stamp
      // is the database's to write.
      reportEmailedAt: null,
      report: "Redstone week.",
      // An emptied note collapses to null so its block stops rendering.
      staffNote: null,
      attendance: ALL_MARKED,
      // Carried through untouched too, and never taken from the draft. Photos
      // are draft scope, but they are committed by their own two writes before
      // this draft is folded in — so the entry already carries whatever those
      // writes made of it, and reading them off the draft could only overwrite
      // that with an older list.
      images: [],
      // Carried through rather than rewritten: the stamp is the database's, so
      // a session saved locally stays unsigned until the row comes back.
      lastEditedBy: null,
    });
  });

  it("records attendance with no notes, and the entry goes on needing attention", () => {
    // Saving the register is allowed on its own — nothing here refuses a
    // half-done session — but it does not discharge the entry, because the
    // families still have nothing to read. The alert survives the save, which
    // is what brings the gedu back for the write-up.
    const saved = applyDraftToEntry(past("g"), {
      kind: "past",
      attendance: ALL_MARKED,
      report: "",
      staffNote: "",
    });
    expect(saved).toMatchObject({ report: null, staffNote: null });
    expect(entryNeedsAttention(saved, ROSTER)).toBe(true);
  });

  it("leaves the alert up when the save carries a report — it is unsent", () => {
    // Writing the report is two parts of three. What clears the alert is the
    // send, which happens after the save and stamps the row server-side.
    const saved = applyDraftToEntry(past("g"), {
      kind: "past",
      attendance: ALL_MARKED,
      report: "# Redstone week",
      staffNote: "",
    });
    expect(entryNeedsAttention(saved, ROSTER)).toBe(true);
  });

  it("carries an existing send through a later edit of the report", () => {
    // A gedu fixing a typo after the mail went out does not un-send it: the
    // stamp is the database's, this function has no idea what was sent, and
    // dropping it would offer a Send button on a session already emailed.
    const saved = applyDraftToEntry(sentPast("g"), {
      kind: "past",
      attendance: ALL_MARKED,
      report: "# Redstone week, corrected",
      staffNote: "",
    });
    expect(saved).toMatchObject({ reportEmailedAt: EMAILED_AT });
    expect(entryNeedsAttention(saved, ROSTER)).toBe(false);
  });

  it("keeps a partially-saved entry flagged", () => {
    const saved = applyDraftToEntry(past("g"), {
      kind: "past",
      attendance: { a: "present" },
      report: "Half a roster and then the fire alarm went.",
      staffNote: "",
    });
    expect(saved).toMatchObject({ attendance: { a: "present" } });
    expect(entryNeedsAttention(saved, ROSTER)).toBe(true);
  });

  /*
   * The carry-through, against somebody rather than against the default null.
   * The same session, rewritten by whoever is at the keyboard now, still names
   * the gedu the database last stamped it with — this function has no idea who
   * is saving and must not guess, and the real answer comes back with the
   * refetched row a moment later. Asserted on both editors' fold paths because
   * a rule that holds on one of them and not the other is the drift worth
   * catching.
   */
  it("keeps the existing editor on the folded entry", () => {
    const saved = applyDraftToEntry(
      past("g", { report: "Redstone week.", lastEditedBy: EDITOR }),
      {
        kind: "past",
        attendance: ALL_MARKED,
        report: "Redstone week, corrected.",
        staffNote: "",
      },
    );
    expect(saved).toMatchObject({
      report: "Redstone week, corrected.",
      lastEditedBy: EDITOR,
    });
  });

  it("leaves a pre-epoch gap unsigned, because nothing has stored it yet", () => {
    // The one place this function *does* write the field, and it writes the
    // honest answer: a gap has no stored row behind it, so there is no stamp to
    // carry — the entry it becomes is unsigned until the write comes back.
    const saved = applyDraftToEntry(noRecord("n"), {
      kind: "past",
      attendance: ALL_MARKED,
      report: "# From memory",
      staffNote: "",
    });
    // Unsent for the same reason it is unsigned: a gap has no stored row, so
    // there is nothing behind it that could have been emailed.
    expect(saved).toMatchObject({
      kind: "past",
      lastEditedBy: null,
      reportEmailedAt: null,
    });
  });

  it("round-trips a finished entry through the editor without losing anything", () => {
    const entry = past("r", {
      report: "Redstone week.",
      staffNote: "Watch Siiri.",
      attendance: ALL_MARKED,
    });
    const draft = draftFromEditorState(
      editorStateFromEntry(entry),
    );
    expect(applyDraftToEntry(entry, draft)).toEqual(entry);
  });

  it("turns a pre-epoch gap into a past entry that owes nothing", () => {
    // The same transition the server-backed merge makes once the row exists:
    // it stops being a gap, and it carries `owed: false` forward so finishing
    // an old session can never turn it amber.
    const saved = applyDraftToEntry(noRecord("n"), {
      kind: "past",
      attendance: { a: "present" },
      report: "# From memory",
      staffNote: "",
    });
    expect(saved).toMatchObject({ kind: "past", owed: false });
    expect(entryNeedsAttention(saved, ROSTER)).toBe(false);
  });

  it("round-trips a partial entry through the editor without filling it in", () => {
    const entry = past("p", { attendance: { b: "absent" } });
    const draft = draftFromEditorState(
      editorStateFromEntry(entry),
    );
    expect(applyDraftToEntry(entry, draft)).toEqual(entry);
  });
});

/**
 * A cancelled session takes nothing: no editor on either side of the present,
 * nothing owed, and a draft folded into it changes nothing.
 */
describe("a cancelled session", () => {
  function cancelled(upcoming: boolean): CancelledSessionFeedEntry {
    return {
      kind: "cancelled",
      id: "x",
      sessionDate: "2026-03-02",
      ...WHEN,
      staffing: NO_SESSION_STAFFING,
      upcoming,
      reason: null,
      cancelledAt: null,
      cancelledBy: null,
    };
  }

  it("opens neither editor, before, during or after its hour", () => {
    for (const now of [BEFORE_START, MID_SESSION, AFTER_END]) {
      expect(isEditableEntry(cancelled(now < END), now)).toBe(false);
      expect(isPlannableEntry(cancelled(now < END), now)).toBe(false);
    }
  });

  it("never needs attention and never counts toward the badge", () => {
    const entry = cancelled(false);
    expect(entryCompleteness(entry, ROSTER)).toBeNull();
    expect(entryNeedsAttention(entry, ROSTER)).toBe(false);
    expect(countEntriesNeedingAttention([entry, past("p")], ROSTER)).toBe(1);
  });

  it("is left untouched by a draft", () => {
    const entry = cancelled(false);
    const draft = draftFromEditorState(
      { attendance: { a: "present" }, report: "Ran after all", staffNote: "" },
    );
    expect(applyDraftToEntry(entry, draft)).toBe(entry);
  });
});
