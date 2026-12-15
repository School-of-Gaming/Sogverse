import { beforeAll, describe, it, expect } from "vitest";
import {
  type AssignmentReadKind,
  DB_ASSIGNMENT_READERS,
  TS_ASSIGNMENT_READERS,
} from "../helpers/assignment-reader-registry";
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
 * Every reader of gedu assignments says whether it means the staff now or the
 * staff at a session.
 *
 * An assignment is a period that ends and stays, so a read of
 * `gedu_group_assignments` that never asks about its bounds treats a gedu taken
 * off a group as one still on it. The registry in
 * `tests/helpers/assignment-reader-registry.ts` classifies each read; this check
 * enumerates the reads afresh on every run and fails on one the registry does
 * not name, and on an entry whose read no longer exists. It also holds each
 * entry to the mark of its class in the read itself, so a `current` reader
 * that forgot to filter ended periods fails rather than passing on its label.
 *
 * A call to `group_assignments_at` counts as a read: it is the table read at an
 * instant, the one containment rule, and the at-session readers reach the table
 * through it rather than by name.
 */

const TABLES = ["gedu_group_assignments"];

/** The at-session functions, each holding its own mark, that another may delegate to. */
const AT_SESSION_FUNCTIONS = Object.entries(DB_ASSIGNMENT_READERS)
  .filter(([key, e]) => e.kind === "at-session" && key.startsWith("function:"))
  .map(([key]) => key.slice("function:".length));

/**
 * What each class's definition must contain, as a description of what is
 * missing, or `undefined` when it carries its mark. `writer` and `own-history`
 * read every period by design, so there is nothing to look for.
 */
const DB_MARKS: Partial<Record<AssignmentReadKind, (definition: string) => string | undefined>> = {
  current: (d) =>
    /\bended_at\s+IS\s+NULL\b/i.test(d) ? undefined : "never filters `ended_at IS NULL`",
  "at-session": (d) =>
    callsAny(d, ["group_assignments_at", ...AT_SESSION_FUNCTIONS]) ||
    (/\bstarted_at\b/.test(d) && /\bended_at\b/.test(d))
      ? undefined
      : "neither calls `group_assignments_at` or another at-session function nor reads both `started_at` and `ended_at`",
};

const CURRENT_FILTER = /\.is\(\s*["']ended_at["']\s*,\s*null\s*\)/;
const CURRENT_EMBED_FILTER = /\.is\(\s*["'][\w!]+\.ended_at["']\s*,\s*null\s*\)/;

describe("assignment readers", () => {
  // Each scan walks a whole tree, so it runs once and every test reads the
  // result; its time is the hook's, not any one test's.
  let db: Map<string, string>;
  let ts: Map<string, TsRead[]>;
  beforeAll(() => {
    db = dbReaders(schemaObjects(), TABLES, ["group_assignments_at"]);
    ts = tsReaders(TABLES);
  }, 60_000);

  it("the scans see the readers they are known to have", () => {
    // A scan whose pattern stopped matching would pass on an empty set.
    expect(db.has("function:gedu_holds_seat_at_session")).toBe(true);
    expect(ts.has("src/app/api/voice/token/route.ts")).toBe(true);
  });

  it("every database reader is classified, and every entry still reads", () => {
    expect(dbRegistryProblems(db, DB_ASSIGNMENT_READERS)).toEqual({
      unclassified: [],
      vanished: [],
    });
  });

  it("every TypeScript reader is classified, in order, inside the code it names", () => {
    expect(tsRegistryProblems(ts, TS_ASSIGNMENT_READERS)).toEqual([]);
  });

  it("every database reader carries the mark of its class", () => {
    const problems: string[] = [];
    for (const [key, entry] of Object.entries(DB_ASSIGNMENT_READERS)) {
      const definition = db.get(key);
      if (definition === undefined) continue; // the classification check names it
      const missing = DB_MARKS[entry.kind]?.(definition);
      if (missing) problems.push(`${key} (${entry.kind}): ${missing}`);
    }
    expect(problems).toEqual([]);
  });

  it("every current TypeScript reader filters ended periods in its query", () => {
    const problems: string[] = [];
    for (const [file, reads] of ts) {
      (TS_ASSIGNMENT_READERS[file] ?? []).forEach((entry, i) => {
        const read = reads.at(i);
        if (entry.kind !== "current" || read === undefined) return;
        // An embed filters through its own path; a bare `ended_at` there is
        // the outer table's column.
        const mark = read.query.startsWith(".from(") ? CURRENT_FILTER : CURRENT_EMBED_FILTER;
        if (!mark.test(read.query)) {
          problems.push(`${file}: read ${i + 1} in ${entry.in} has no ended_at null filter`);
        }
      });
    }
    expect(problems).toEqual([]);
  });

  it("every entry gives its reason", () => {
    const entries = [
      ...Object.values(DB_ASSIGNMENT_READERS),
      ...Object.values(TS_ASSIGNMENT_READERS).flat(),
    ];
    expect(entries.filter((e) => e.why.trim() === "")).toEqual([]);
  });
});
