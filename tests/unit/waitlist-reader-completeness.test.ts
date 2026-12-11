import { beforeAll, describe, it, expect } from "vitest";
import {
  type WaitlistReadKind,
  DB_WAITLIST_READERS,
  TS_WAITLIST_READERS,
} from "../helpers/waitlist-reader-registry";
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
 * Every reader of waitlist entries says whether it means the open entries, one
 * entry by id, every entry as a writer or a fan-out, or every entry on purpose.
 *
 * On a product selling seats by session an entry waits for one date and is
 * dead once that date's session has ended, and nothing sweeps it away, so a
 * read of `waitlist_entries` that never asks counts a family in a line for a
 * session that is over. The registry in `tests/helpers/waitlist-reader-registry.ts`
 * classifies each read; this check enumerates the reads afresh on every run
 * and fails on one the registry does not name, on an entry whose read no
 * longer exists, and on an `open` read that does not carry its mark.
 */

const TABLES = ["waitlist_entries"];

/** The functions of the `open` class, which an open reader may delegate to. */
function openFunctions(): string[] {
  return Object.entries(DB_WAITLIST_READERS)
    .filter(([key, e]) => e.kind === "open" && key.startsWith("function:"))
    .map(([key]) => key.slice("function:".length));
}

const DB_MARKS: Partial<Record<WaitlistReadKind, (definition: string) => string | undefined>> = {
  open: (d) =>
    callsAny(d, ["waitlist_entry_is_open", ...openFunctions()])
      ? undefined
      : "neither asks `waitlist_entry_is_open` nor calls an `open` function",
};

const TS_MARKS: Partial<Record<WaitlistReadKind, (read: TsRead) => string | undefined>> = {
  open: (read) =>
    /\bis_open\b/.test(read.query) ? undefined : "neither selects nor filters on `is_open`",
};

describe("waitlist readers", () => {
  let db: Map<string, string>;
  let ts: Map<string, TsRead[]>;
  beforeAll(() => {
    db = dbReaders(schemaObjects(), TABLES);
    ts = tsReaders(TABLES);
  }, 60_000);

  it("the scans see the readers they are known to have", () => {
    // A scan whose pattern stopped matching would pass on an empty set.
    expect(db.has("function:join_waitlist")).toBe(true);
    expect(db.has("policy:waitlist_entries.customer_select_own_waitlist_entries")).toBe(true);
    expect(ts.has("src/services/enrollments/enrollments.service.ts")).toBe(true);
  });

  it("every database reader is classified, and every entry still reads", () => {
    expect(dbRegistryProblems(db, DB_WAITLIST_READERS)).toEqual({ unclassified: [], vanished: [] });
  });

  it("every TypeScript reader is classified, in order, inside the code it names", () => {
    expect(tsRegistryProblems(ts, TS_WAITLIST_READERS)).toEqual([]);
  });

  it("every database reader carries the mark of its class", () => {
    const problems: string[] = [];
    for (const [key, entry] of Object.entries(DB_WAITLIST_READERS)) {
      const definition = db.get(key);
      if (definition === undefined) continue; // the classification check names it
      const missing = DB_MARKS[entry.kind]?.(definition);
      if (missing) problems.push(`${key} (${entry.kind}): ${missing}`);
    }
    expect(problems).toEqual([]);
  });

  it("every TypeScript reader carries the mark of its class", () => {
    const problems: string[] = [];
    for (const [file, reads] of ts) {
      (TS_WAITLIST_READERS[file] ?? []).forEach((entry, i) => {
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
      ...Object.values(DB_WAITLIST_READERS),
      ...Object.values(TS_WAITLIST_READERS).flat(),
    ];
    expect(entries.filter((e) => e.why.trim() === "")).toEqual([]);
  });
});
