import { beforeAll, describe, it, expect } from "vitest";
import {
  type SeatReadKind,
  DB_SEAT_READERS,
  TS_SEAT_READERS,
} from "../helpers/seat-reader-registry";
import { DB_PLACEMENT_READERS } from "../helpers/placement-reader-registry";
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
 * Every reader of seats says whether it means the seats live now, the seats at
 * a session, or the history.
 *
 * A seat is a period that ends and stays, so a read of `seats`, `enrollments`
 * or `family_subscriptions` that never asks about its bounds treats a family
 * who left as a current one. The registry in
 * `tests/helpers/seat-reader-registry.ts` classifies each read; this check
 * enumerates the reads afresh on every run and fails on one the registry does
 * not name, and on an entry whose read no longer exists. It also holds each
 * entry to the mark of its class, so a `now` reader that forgot the live rule
 * fails rather than passing on its label.
 */

const TABLES = ["seats", "enrollments", "family_subscriptions"];

/**
 * The seat helpers whose call is a read of seats under a rule. The placement
 * helpers are the placement registry's.
 */
const SEAT_HELPERS = ["count_held_seats", "holds_place_on_product"];

/** The calls that are an at-session read: the rule, and the periods it is applied to. */
const AT_SESSION_RULES = ["group_members_during", "group_placements_during", "group_placements_document"];

/** The functions of a class in either registry, which a reader of that class may delegate to. */
function functionsOf(kind: SeatReadKind): string[] {
  return [...Object.entries(DB_SEAT_READERS), ...Object.entries(DB_PLACEMENT_READERS)]
    .filter(([key, e]) => e.kind === kind && key.startsWith("function:"))
    .map(([key]) => key.slice("function:".length));
}

/**
 * What each class's definition must contain, as a description of what is
 * missing, or `undefined` when it carries its mark. The rule functions
 * themselves are the at-session mark, so they carry it by being it.
 */
const DB_MARKS: Partial<
  Record<SeatReadKind, (definition: string, key: string) => string | undefined>
> = {
  now: (d) =>
    callsAny(d, ["is_live_seat", "is_held_seat", ...functionsOf("now")])
      ? undefined
      : "calls neither `is_live_seat`, `is_held_seat` nor a `now` function",
  "at-session": (d, key) =>
    AT_SESSION_RULES.some((rule) => key === `function:${rule}`) ||
    callsAny(d, [...AT_SESSION_RULES, ...functionsOf("at-session")])
      ? undefined
      : "calls neither `group_members_during`, `group_placements_during`, `group_placements_document` nor another at-session function",
};

const TS_MARKS: Partial<Record<SeatReadKind, (read: TsRead) => string | undefined>> = {
  // The database's answer, selected or filtered on in the query itself.
  now: (read) =>
    /\bis_(?:live|held)\b/.test(read.query)
      ? undefined
      : "neither selects nor filters on the seat's `is_live` or `is_held`",
  // The register's TypeScript twin after the read, or a computed field the
  // database answers by the register, selected or filtered on in the query.
  "at-session": (read) =>
    /\b(?:sessionRegister|isPlacedDuringSession)\(/.test(read.after) ||
    (read.query.match(/\b\w+\b/g) ?? []).some((name) => functionsOf("at-session").includes(name))
      ? undefined
      : "asks neither `sessionRegister` nor `isPlacedDuringSession`, nor selects an at-session computed field",
};

describe("seat readers", () => {
  // Each scan walks a whole tree, so it runs once and every test reads the
  // result; its time is the hook's, not any one test's.
  let db: Map<string, string>;
  let ts: Map<string, TsRead[]>;
  beforeAll(() => {
    db = dbReaders(schemaObjects(), TABLES, SEAT_HELPERS);
    ts = tsReaders(TABLES);
  }, 60_000);

  it("the scans see the readers they are known to have", () => {
    // A scan whose pattern stopped matching would pass on an empty set.
    expect(db.has("function:end_seat")).toBe(true);
    expect(db.has("policy:gedu_group_assignments.customers_read_assignments_via_gamers")).toBe(true);
    expect(ts.has("src/services/enrollments/switch-club.server.ts")).toBe(true);
  });

  it("every database reader is classified, and every entry still reads", () => {
    expect(dbRegistryProblems(db, DB_SEAT_READERS)).toEqual({ unclassified: [], vanished: [] });
  });

  it("every TypeScript reader is classified, in order, inside the code it names", () => {
    expect(tsRegistryProblems(ts, TS_SEAT_READERS)).toEqual([]);
  });

  it("every database reader carries the mark of its class", () => {
    const problems: string[] = [];
    for (const [key, entry] of Object.entries(DB_SEAT_READERS)) {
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
      (TS_SEAT_READERS[file] ?? []).forEach((entry, i) => {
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
      ...Object.values(DB_SEAT_READERS),
      ...Object.values(TS_SEAT_READERS).flat(),
    ];
    expect(entries.filter((e) => e.why.trim() === "")).toEqual([]);
  });
});
