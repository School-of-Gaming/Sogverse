import { beforeAll, describe, it, expect } from "vitest";
import {
  type PauseReadKind,
  DB_PAUSE_READERS,
  TS_PAUSE_READERS,
} from "../helpers/pause-reader-registry";
import {
  type SchemaObject,
  type TsRead,
  callsAny,
  dbReaders,
  dbRegistryProblems,
  schemaObjects,
  tsReaders,
  tsRegistryProblems,
} from "../helpers/reader-scan";

/**
 * Every reader of seat pauses says whether it means paused now, paused at a
 * session, or the history.
 *
 * A pause is a period that ends and stays, and may be scheduled ahead, so a
 * read of `seat_pauses` that never asks about its bounds cuts a child off for a
 * pause long over or not yet begun. The registry in
 * `tests/helpers/pause-reader-registry.ts` classifies each read; this check
 * enumerates the reads afresh on every run and fails on one the registry does
 * not name, on an entry whose read no longer exists, and on a read that does
 * not carry the mark of its class.
 */

const TABLES = ["seat_pauses"];

/**
 * The pause helpers whose call is a read of pauses under a rule: the two
 * rules, and the readers built on them that the documents call.
 */
const PAUSE_HELPERS = [
  "is_seat_paused",
  "seat_paused_throughout",
  "is_seat_pause_overdue",
  "seat_first_session_back_at",
  "seat_pause_roster_document",
  "seat_pauses_document",
];

/**
 * The functions that are a class's mark by being it: the two rules, and the
 * document handing every pause to the rule's TypeScript twin.
 */
const RULES: Partial<Record<PauseReadKind, readonly string[]>> = {
  now: ["is_seat_paused"],
  "at-session": ["seat_paused_throughout", "seat_pauses_document"],
};

/** The functions of a class in this registry, which a reader of that class may delegate to. */
function functionsOf(kind: PauseReadKind): string[] {
  return Object.entries(DB_PAUSE_READERS)
    .filter(([key, e]) => e.kind === kind && key.startsWith("function:"))
    .map(([key]) => key.slice("function:".length));
}

const DB_MARKS: Partial<
  Record<PauseReadKind, (definition: string, key: string) => string | undefined>
> = {
  now: (d, key) =>
    RULES.now?.some((rule) => key === `function:${rule}`) ||
    callsAny(d, ["is_seat_paused", ...functionsOf("now")])
      ? undefined
      : "neither asks `is_seat_paused` nor calls a `now` function",
  "at-session": (d, key) =>
    RULES["at-session"]?.some((rule) => key === `function:${rule}`) ||
    callsAny(d, ["seat_paused_throughout", "group_placements_during", ...functionsOf("at-session")])
      ? undefined
      : "calls neither `seat_paused_throughout`, `group_placements_during` nor another at-session function",
};

const TS_MARKS: Partial<Record<PauseReadKind, (read: TsRead) => string | undefined>> = {
  now: () => "decides paused now on the app's clock: the database has to answer it",
  "at-session": (read) =>
    /\b(?:sessionRegister|isPlacedDuringSession)\(/.test(read.after)
      ? undefined
      : "asks neither `sessionRegister` nor `isPlacedDuringSession`",
};

describe("pause readers", () => {
  // Each scan walks a whole tree, so it runs once and every test reads the
  // result; its time is the hook's, not any one test's.
  let objects: SchemaObject[];
  let db: Map<string, string>;
  let ts: Map<string, TsRead[]>;
  beforeAll(() => {
    objects = schemaObjects();
    db = dbReaders(objects, TABLES, PAUSE_HELPERS);
    ts = tsReaders(TABLES);
  }, 60_000);

  it("the scans see the readers they are known to have", () => {
    // A scan whose pattern stopped matching would pass on an empty set.
    expect(db.has("function:is_seat_paused")).toBe(true);
    expect(db.has("function:group_placements_during")).toBe(true);
    expect(db.has("policy:seat_pauses.admin_select_seat_pauses")).toBe(true);
  });

  it("a reader the registry does not name is found unclassified", () => {
    // Proves the check below bites: one more function naming the table, and
    // one calling a pause helper, each come back unclassified.
    const extra: SchemaObject[] = [
      { key: "function:reads_pauses_raw", definition: " AS $$ SELECT 1 FROM public.seat_pauses $$;" },
      { key: "function:asks_paused", definition: " AS $$ SELECT public.is_seat_paused(x) $$;" },
    ];
    const found = dbReaders([...objects, ...extra], TABLES, PAUSE_HELPERS);
    expect(dbRegistryProblems(found, DB_PAUSE_READERS).unclassified).toEqual([
      "function:asks_paused",
      "function:reads_pauses_raw",
    ]);
  });

  it("every database reader is classified, and every entry still reads", () => {
    expect(dbRegistryProblems(db, DB_PAUSE_READERS)).toEqual({ unclassified: [], vanished: [] });
  });

  it("every TypeScript reader is classified, in order, inside the code it names", () => {
    expect(tsRegistryProblems(ts, TS_PAUSE_READERS)).toEqual([]);
  });

  it("every database reader carries the mark of its class", () => {
    const problems: string[] = [];
    for (const [key, entry] of Object.entries(DB_PAUSE_READERS)) {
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
      (TS_PAUSE_READERS[file] ?? []).forEach((entry, i) => {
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
      ...Object.values(DB_PAUSE_READERS),
      ...Object.values(TS_PAUSE_READERS).flat(),
    ];
    expect(entries.filter((e) => e.why.trim() === "")).toEqual([]);
  });
});
