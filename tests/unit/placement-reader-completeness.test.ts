import { beforeAll, describe, it, expect } from "vitest";
import {
  type PlacementReadKind,
  DB_PLACEMENT_READERS,
  TS_PLACEMENT_READERS,
} from "../helpers/placement-reader-registry";
import { DB_SEAT_READERS } from "../helpers/seat-reader-registry";
import {
  type TsRead,
  callsAny,
  dbReaders,
  dbRegistryProblems,
  schemaObjects,
  tsReaders,
  tsRegistryProblems,
} from "../helpers/reader-scan";

/**
 * Every reader of seat placements says whether it means who is in a group now,
 * who was on a session's register, or the history.
 *
 * A placement is a period that ends and stays, so a read of `seat_placements`
 * that never asks about its bounds puts a gamer in every group they were ever
 * in. The registry in `tests/helpers/placement-reader-registry.ts` classifies
 * each read; this check enumerates the reads afresh on every run and fails on
 * one the registry does not name, on an entry whose read no longer exists, and
 * on a read that does not carry the mark of its class.
 */

const TABLES = ["seat_placements"];

/** The placement helpers whose call is a read of placements under a rule. */
const PLACEMENT_HELPERS = [
  "group_members_now",
  "unplaced_seats_now",
  "holds_place_in_group",
  "group_members_during",
  "group_placements_during",
  "group_placements_document",
  "group_session_register_size",
  "session_room_placements",
  "is_placed_in_session_window",
  "is_placed_in_planned_session_window",
];

/** The calls that are an at-session read: the rule, and the periods it is applied to. */
const AT_SESSION_RULES = ["group_members_during", "group_placements_during", "group_placements_document"];

/** The functions of a class in either registry, which a reader of that class may delegate to. */
function functionsOf(kind: PlacementReadKind): string[] {
  return [...Object.entries(DB_PLACEMENT_READERS), ...Object.entries(DB_SEAT_READERS)]
    .filter(([key, e]) => e.kind === kind && key.startsWith("function:"))
    .map(([key]) => key.slice("function:".length));
}

/**
 * What each class's definition must contain, as a description of what is
 * missing, or `undefined` when it carries its mark. The rule functions
 * themselves are the at-session mark, so they carry it by being it.
 */
const DB_MARKS: Partial<
  Record<PlacementReadKind, (definition: string, key: string) => string | undefined>
> = {
  now: (d) =>
    callsAny(d, ["is_held_placement", ...functionsOf("now")])
      ? undefined
      : "neither asks `is_held_placement` nor calls a `now` function",
  "at-session": (d, key) =>
    AT_SESSION_RULES.some((rule) => key === `function:${rule}`) ||
    callsAny(d, [...AT_SESSION_RULES, ...functionsOf("at-session")])
      ? undefined
      : "calls neither `group_members_during`, `group_placements_during`, `group_placements_document` nor another at-session function",
};

const TS_MARKS: Partial<Record<PlacementReadKind, (read: TsRead) => string | undefined>> = {
  now: (read) =>
    /\bopenPlacementOf\(/.test(read.after) ? undefined : "never asks `openPlacementOf`",
  "at-session": (read) =>
    /\b(?:sessionRegister|isPlacedDuringSession)\(/.test(read.after)
      ? undefined
      : "asks neither `sessionRegister` nor `isPlacedDuringSession`",
};

describe("placement readers", () => {
  // Each scan walks a whole tree, so it runs once and every test reads the
  // result; its time is the hook's, not any one test's.
  let db: Map<string, string>;
  let ts: Map<string, TsRead[]>;
  beforeAll(() => {
    db = dbReaders(schemaObjects(), TABLES, PLACEMENT_HELPERS);
    ts = tsReaders(TABLES);
  }, 60_000);

  it("the scans see the readers they are known to have", () => {
    // A scan whose pattern stopped matching would pass on an empty set.
    expect(db.has("function:group_members_now")).toBe(true);
    expect(db.has("policy:session_feedback.session_feedback_select")).toBe(true);
    expect(ts.has("src/services/partner/partner-scope.server.ts")).toBe(true);
  });

  it("every database reader is classified, and every entry still reads", () => {
    expect(dbRegistryProblems(db, DB_PLACEMENT_READERS)).toEqual({ unclassified: [], vanished: [] });
  });

  it("every TypeScript reader is classified, in order, inside the code it names", () => {
    expect(tsRegistryProblems(ts, TS_PLACEMENT_READERS)).toEqual([]);
  });

  it("every database reader carries the mark of its class", () => {
    const problems: string[] = [];
    for (const [key, entry] of Object.entries(DB_PLACEMENT_READERS)) {
      const definition = db.get(key);
      if (definition === undefined) continue; // the classification check names it
      const missing = DB_MARKS[entry.kind]?.(definition, key);
      if (missing) problems.push(`${key} (${entry.kind}): ${missing}`);
    }
    expect(problems).toEqual([]);
  });

  it("every TypeScript reader carries the mark of its class", () => {
    const problems: string[] = [];
    for (const [file, reads] of ts) {
      (TS_PLACEMENT_READERS[file] ?? []).forEach((entry, i) => {
        const read = reads.at(i);
        if (read === undefined) return; // the classification check names it
        const missing = TS_MARKS[entry.kind]?.(read);
        if (missing) problems.push(`${file}: read ${i + 1} in ${entry.in} (${entry.kind}) ${missing}`);
      });
    }
    expect(problems).toEqual([]);
  });

  it("every entry gives its reason", () => {
    const entries = [
      ...Object.values(DB_PLACEMENT_READERS),
      ...Object.values(TS_PLACEMENT_READERS).flat(),
    ];
    expect(entries.filter((e) => e.why.trim() === "")).toEqual([]);
  });
});
