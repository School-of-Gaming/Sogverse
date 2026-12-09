import { describe, expect, it } from "vitest";
import { toZonedTime } from "date-fns-tz";
import {
  CLUB_FUTURE_SPECS,
  SESSION_FEED_LATE_JOINER_ID,
  SESSION_FEED_ROSTER,
  buildSessionFeedFixture,
  countLeadingFutureSpecs,
  sessionStartsForCadence,
  type EntrySpec,
} from "@/components/gedu/session-feed/mock-fixtures";
import { sessionRegister } from "@/components/gedu/session-feed/entry-state";
import { OPEN_ENDED_OCCURRENCE_CAP } from "@/lib/planned-sessions";

/**
 * The session-feed fixtures place every session relative to a `now` the caller
 * supplies, so the only thing that can be wrong is the arithmetic that walks
 * backwards from the next session. These tests pin it: a weekly club stays on
 * its weekday, a camp runs consecutive weekdays and never invents a Saturday,
 * and neither drifts an hour across a DST boundary.
 */

const TZ = "Europe/Helsinki";

/** Wall-clock `HH:MM` in the club's own zone. */
function wallClock(instant: Date): string {
  const zoned = toZonedTime(instant, TZ);
  return `${String(zoned.getHours()).padStart(2, "0")}:${String(
    zoned.getMinutes(),
  ).padStart(2, "0")}`;
}

/** JS weekday (0 = Sunday) in the club's own zone. */
function weekdayIn(instant: Date): number {
  return toZonedTime(instant, TZ).getDay();
}

function calendarDaysBetween(later: Date, earlier: Date): number {
  const a = toZonedTime(later, TZ);
  const b = toZonedTime(earlier, TZ);
  const dayA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const dayB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((dayA - dayB) / 86_400_000);
}

describe("sessionStartsForCadence — weekly", () => {
  const starts = sessionStartsForCadence({
    // A Wednesday, mid-term.
    now: new Date("2026-02-11T09:00:00Z"),
    count: 10,
    cadence: "weekly",
    weekday: 0, // Monday
    startTime: "16:30",
    timeZone: TZ,
  });

  it("puts the next session first and walks strictly backwards", () => {
    expect(starts).toHaveLength(10);
    expect(starts[0].getTime()).toBeGreaterThan(
      new Date("2026-02-11T09:00:00Z").getTime(),
    );
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i].getTime()).toBeLessThan(starts[i - 1].getTime());
    }
  });

  it("keeps every session on the club's weekday at its wall clock", () => {
    for (const start of starts) {
      expect(weekdayIn(start)).toBe(1); // Monday
      expect(wallClock(start)).toBe("16:30");
    }
  });

  it("steps exactly seven calendar days at a time", () => {
    for (let i = 1; i < starts.length; i++) {
      expect(calendarDaysBetween(starts[i - 1], starts[i])).toBe(7);
    }
  });
});

describe("sessionStartsForCadence — daily", () => {
  const starts = sessionStartsForCadence({
    // A Wednesday morning, before the day's 10:00 start.
    now: new Date("2026-02-11T06:00:00Z"),
    count: 8,
    cadence: "daily",
    weekday: 0,
    startTime: "10:00",
    timeZone: TZ,
  });

  it("runs consecutive weekdays, newest first", () => {
    expect(starts).toHaveLength(8);
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i].getTime()).toBeLessThan(starts[i - 1].getTime());
    }
  });

  it("never lands on a weekend", () => {
    for (const start of starts) {
      expect(weekdayIn(start)).toBeGreaterThanOrEqual(1);
      expect(weekdayIn(start)).toBeLessThanOrEqual(5);
    }
  });

  it("steps one calendar day, or three when reaching back over a weekend", () => {
    for (let i = 1; i < starts.length; i++) {
      // Monday reaches back to Friday; every other step is a single day.
      const expected = weekdayIn(starts[i - 1]) === 1 ? 3 : 1;
      expect(calendarDaysBetween(starts[i - 1], starts[i])).toBe(expected);
    }
  });

  it("keeps the wall clock on every day", () => {
    for (const start of starts) {
      expect(wallClock(start)).toBe("10:00");
    }
  });

  it("skips today once its start time has passed", () => {
    // 10:30 Helsinki on the same Wednesday — the day's session has begun.
    const afterStart = sessionStartsForCadence({
      now: new Date("2026-02-11T08:30:00Z"),
      count: 1,
      cadence: "daily",
      weekday: 0,
      startTime: "10:00",
      timeZone: TZ,
    });
    expect(weekdayIn(afterStart[0])).toBe(4); // Thursday
  });

  it("reaches over the weekend from a Friday evening", () => {
    // Friday 20:00 Helsinki: the next weekday session is Monday.
    const starts = sessionStartsForCadence({
      now: new Date("2026-02-13T18:00:00Z"),
      count: 1,
      cadence: "daily",
      weekday: 0,
      startTime: "10:00",
      timeZone: TZ,
    });
    expect(weekdayIn(starts[0])).toBe(1); // Monday
  });
});

describe("sessionStartsForCadence — DST", () => {
  // Europe/Helsinki springs forward on Sunday 29 March 2026. A run of sessions
  // reaching back across it must keep its wall clock: a flat 7x24h (or 24h)
  // subtraction silently moves the club to 15:30 for the older half of the term.
  const springForward = new Date("2026-04-08T09:00:00Z"); // Wednesday after

  it("holds the wall clock across the transition, weekly", () => {
    const starts = sessionStartsForCadence({
      now: springForward,
      count: 6,
      cadence: "weekly",
      weekday: 0,
      startTime: "16:30",
      timeZone: TZ,
    });
    // Six Mondays back from 8 April reaches into early March, well before the
    // transition.
    expect(starts.map(wallClock)).toEqual(Array(6).fill("16:30"));
    expect(new Set(starts.map(weekdayIn))).toEqual(new Set([1]));
  });

  it("holds the wall clock across the transition, daily", () => {
    const starts = sessionStartsForCadence({
      now: springForward,
      count: 10,
      cadence: "daily",
      startTime: "10:00",
      weekday: 0,
      timeZone: TZ,
    });
    expect(starts.map(wallClock)).toEqual(Array(10).fill("10:00"));
  });
});

describe("sessionStartsForCadence — a future block", () => {
  const now = new Date("2026-02-11T09:00:00Z"); // Wednesday, mid-term

  it("puts the next session at futureCount - 1 and steps forward above it", () => {
    const starts = sessionStartsForCadence({
      now,
      count: 8,
      cadence: "weekly",
      weekday: 0,
      startTime: "16:30",
      timeZone: TZ,
      futureCount: 3,
    });

    // Still strictly descending across the whole list — the future block is not
    // a separately-ordered island, it is the head of one continuous sequence.
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i].getTime()).toBeLessThan(starts[i - 1].getTime());
    }
    // Index 2 is the next session; 0 and 1 are further ahead, 3+ are past.
    expect(starts[2].getTime()).toBeGreaterThan(now.getTime());
    expect(starts[1].getTime()).toBeGreaterThan(starts[2].getTime());
    expect(starts[3].getTime()).toBeLessThan(now.getTime());
    for (const start of starts) expect(wallClock(start)).toBe("16:30");
  });

  it("walks a camp's future forward over the weekend without inventing a Saturday", () => {
    const starts = sessionStartsForCadence({
      // Friday morning before the 10:00 start.
      now: new Date("2026-02-13T06:00:00Z"),
      count: 6,
      cadence: "daily",
      weekday: 0,
      startTime: "10:00",
      timeZone: TZ,
      futureCount: 4,
    });
    for (const start of starts) {
      expect(weekdayIn(start)).toBeGreaterThanOrEqual(1);
      expect(weekdayIn(start)).toBeLessThanOrEqual(5);
      expect(wallClock(start)).toBe("10:00");
    }
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i].getTime()).toBeLessThan(starts[i - 1].getTime());
    }
  });

  it("clamps a futureCount past the list length", () => {
    const starts = sessionStartsForCadence({
      now,
      count: 2,
      cadence: "weekly",
      weekday: 0,
      startTime: "16:30",
      timeZone: TZ,
      futureCount: 9,
    });
    expect(starts).toHaveLength(2);
    for (const start of starts) {
      expect(start.getTime()).toBeGreaterThan(now.getTime());
    }
  });

  /**
   * A spec list with no future entries at all. It used to be floored at one,
   * which dated the newest of a purely historical run in the *future* — a
   * past-styled entry, with an attendance sheet, on a day that had not happened.
   */
  it("dates a list with no future block entirely behind now", () => {
    for (const cadence of ["weekly", "daily"] as const) {
      const starts = sessionStartsForCadence({
        now,
        count: 4,
        cadence,
        weekday: 0,
        startTime: "16:30",
        timeZone: TZ,
        futureCount: 0,
      });
      expect(starts, cadence).toHaveLength(4);
      for (const start of starts) {
        expect(start.getTime(), cadence).toBeLessThan(now.getTime());
      }
      for (let i = 1; i < starts.length; i++) {
        expect(starts[i].getTime()).toBeLessThan(starts[i - 1].getTime());
      }
    }
  });
});

describe("countLeadingFutureSpecs", () => {
  it("counts the leading run and stops at the first past entry", () => {
    expect(
      countLeadingFutureSpecs([
        { kind: "future" },
        { kind: "future" },
        { kind: "past" },
        // A stray future entry after the past block is a caller ordering bug
        // and must not extend the count.
        { kind: "future" },
      ]),
    ).toBe(2);
  });

  it("is zero for a purely historical list and the full length for a purely future one", () => {
    expect(countLeadingFutureSpecs([{ kind: "no_record" }])).toBe(0);
    expect(
      countLeadingFutureSpecs([{ kind: "future" }, { kind: "future" }]),
    ).toBe(2);
  });
});

describe("CLUB_FUTURE_SPECS", () => {
  it("reaches exactly as far ahead as the shared open-ended cap", () => {
    // The feed's horizon and the dashboards' horizon are the same rule; if the
    // cap moves, this fixture has to move with it or the scene starts lying.
    expect(CLUB_FUTURE_SPECS).toHaveLength(OPEN_ENDED_OCCURRENCE_CAP);
    expect(CLUB_FUTURE_SPECS.every((s) => s.kind === "future")).toBe(true);
  });

  it("shows both planning fields, so neither renders only in theory", () => {
    expect(
      CLUB_FUTURE_SPECS.some(
        (s) => s.kind === "future" && s.report !== undefined,
      ),
    ).toBe(true);
    expect(
      CLUB_FUTURE_SPECS.some(
        (s) => s.kind === "future" && s.staffNote !== undefined,
      ),
    ).toBe(true);
  });
});

describe("buildSessionFeedFixture", () => {
  const now = new Date("2026-02-11T09:00:00Z");

  it("emits one entry per spec, in the order given", () => {
    const specs: readonly EntrySpec[] = [
      { kind: "future" },
      { kind: "past" },
      { kind: "no_record" },
    ];
    const { entries } = buildSessionFeedFixture(now, { specs });
    expect(entries.map((e) => e.kind)).toEqual(["future", "past", "no_record"]);
  });

  it("dates the whole future block ahead of now, next session last", () => {
    const specs: readonly EntrySpec[] = [
      { kind: "future" },
      { kind: "future" },
      { kind: "future" },
      { kind: "past" },
    ];
    const { entries } = buildSessionFeedFixture(now, { specs });
    for (const entry of entries.slice(0, 3)) {
      expect(entry.startsAt.getTime()).toBeGreaterThan(now.getTime());
    }
    expect(entries[3].startsAt.getTime()).toBeLessThan(now.getTime());
  });

  it("carries a future spec's planning fields onto its entry", () => {
    const { entries } = buildSessionFeedFixture(now, {
      specs: [
        {
          kind: "future",
          report: "Redstone follow-up.",
          staffNote: "Charge the spare laptop.",
        },
      ],
    });
    expect(entries[0]).toMatchObject({
      kind: "future",
      report: "Redstone follow-up.",
      staffNote: "Charge the spare laptop.",
    });
  });

  it("leaves a future session with no notes on it null", () => {
    const { entries } = buildSessionFeedFixture(now, {
      specs: [{ kind: "future" }],
    });
    expect(entries[0]).toMatchObject({
      kind: "future",
      report: null,
      staffNote: null,
    });
  });

  it("leaves a past spec's attendance empty unless the spec marks it", () => {
    // The spec has to *say* attendance was taken; omitting it is the untouched
    // state, not a shorthand for "everyone turned up" or for "nobody did".
    const { entries } = buildSessionFeedFixture(now, {
      specs: [{ kind: "past", report: "Notes, but nobody marked off." }],
    });
    expect(entries[0]).toMatchObject({
      kind: "past",
      report: "Notes, but nobody marked off.",
      attendance: {},
    });
  });

  it("marks the whole roster present, minus any named absentees", () => {
    // "The whole roster" means the session's register — the fixture group has
    // one late joiner, and marking her present on a session that finished
    // before she arrived would be asserting she was in a room she was not in.
    const { entries, members } = buildSessionFeedFixture(now, {
      specs: [
        { kind: "past", allPresent: true },
        { kind: "past", absent: [SESSION_FEED_ROSTER[0].id] },
      ],
    });
    const expected = (index: number) =>
      sessionRegister(entries[index], members.placements);

    expect(entries[0]).toMatchObject({
      attendance: Object.fromEntries(
        expected(0).map((g) => [g.id, "present"]),
      ),
    });
    expect(entries[1]).toMatchObject({
      attendance: Object.fromEntries(
        expected(1).map((g) => [
          g.id,
          g.id === SESSION_FEED_ROSTER[0].id ? "absent" : "present",
        ]),
      ),
    });
  });

  it("leaves the late joiner unmarked on the session she predates", () => {
    // The state the register's muted row exists to explain: a session marked
    // off to the last expected child, with one unanswered row on it that is
    // nobody's outstanding work.
    const { entries, members } = buildSessionFeedFixture(now, {
      specs: [
        { kind: "past", allPresent: true },
        { kind: "past", allPresent: true },
      ],
    });
    const joiner = members.roster.find((g) => g.id === SESSION_FEED_LATE_JOINER_ID);
    expect(joiner).toBeDefined();
    const onRegister = (index: number) =>
      sessionRegister(entries[index], members.placements).some(
        (g) => g.id === joiner!.id,
      );
    expect(onRegister(1)).toBe(false);
    expect(entries[1]).toMatchObject({ kind: "past" });
    if (entries[1].kind !== "past") throw new Error("expected a past entry");
    expect(entries[1].attendance[joiner!.id]).toBeUndefined();
    // And she is on the newer one, which she was in the group for.
    if (entries[0].kind !== "past") throw new Error("expected a past entry");
    expect(onRegister(0)).toBe(true);
    expect(entries[0].attendance[joiner!.id]).toBe("present");
  });

  it("marks only the named children for a partial spec, leaving the rest unmarked", () => {
    // The state a partial save produces: what the gedu got to, and nothing
    // invented for the children they did not.
    const [first, second, third] = SESSION_FEED_ROSTER;
    const { entries } = buildSessionFeedFixture(now, {
      specs: [
        {
          kind: "past",
          partial: { present: [first.id, second.id], absent: [third.id] },
        },
      ],
    });
    const entry = entries[0];
    if (entry.kind !== "past") throw new Error("expected a past entry");
    expect(entry.attendance).toEqual({
      [first.id]: "present",
      [second.id]: "present",
      [third.id]: "absent",
    });
    // Nobody else picked up a mark: the rest of the roster is genuinely
    // unanswered rather than quietly filed as absent.
    expect(SESSION_FEED_ROSTER.length).toBeGreaterThan(3);
  });

  it("defaults to the weekly club with its full future horizon", () => {
    const { entries, timeZone } = buildSessionFeedFixture(now);
    expect(timeZone).toBe(TZ);
    const future = entries.filter((e) => e.kind === "future");
    expect(future).toHaveLength(OPEN_ENDED_OCCURRENCE_CAP);
    // The next session is the last future entry, and every one of them is on
    // the club's own weekday.
    for (const entry of future) {
      expect(entry.startsAt.getTime()).toBeGreaterThan(now.getTime());
      expect(weekdayIn(entry.startsAt)).toBe(1);
    }
  });

  it("packs a camp's dates into consecutive weekdays", () => {
    const specs: readonly EntrySpec[] = Array.from({ length: 6 }, () => ({
      kind: "past" as const,
    }));
    const { entries } = buildSessionFeedFixture(now, {
      cadence: "daily",
      specs,
      startTime: "10:00",
      durationMinutes: 180,
    });
    for (const entry of entries) {
      expect(weekdayIn(entry.startsAt)).toBeGreaterThanOrEqual(1);
      expect(weekdayIn(entry.startsAt)).toBeLessThanOrEqual(5);
      expect(entry.endsAt.getTime() - entry.startsAt.getTime()).toBe(
        180 * 60 * 1000,
      );
      // Every one of these specs is a *past* session, so every one of them has
      // to have already happened — the list has no future block for the head of
      // the run to be pushed into.
      expect(entry.startsAt.getTime()).toBeLessThan(now.getTime());
    }
  });
});
