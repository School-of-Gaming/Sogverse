import { format } from "node:util";
import { afterAll, afterEach } from "vitest";
import { z } from "zod";

/**
 * The console guard: every line a test writes to the console is either one it
 * asserts or a failure (tests/CLAUDE.md, "Console output is asserted or it
 * fails").
 *
 * `tests/setup.ts` installs it in every unit and integration file. From then
 * on each console method records what it is handed instead of printing it, and
 * whatever no `expectLogged` call took by the end of a test fails that test,
 * with the lines themselves in the message. A test that drives a path which
 * logs on purpose says so with `expectLogged`, which takes the line and checks
 * enough of it to show the right thing was logged. Nothing else can take a
 * line, so nothing else can make one go away.
 *
 * The methods are replaced with plain functions rather than `vi` spies, so a
 * file's `vi.restoreAllMocks()` or `vi.clearAllMocks()` neither uninstalls the
 * guard nor throws away what it recorded.
 */

const GUARDED = ["debug", "dir", "error", "info", "log", "table", "trace", "warn"] as const;

export type ConsoleMethod = (typeof GUARDED)[number];

interface Logged {
  method: ConsoleMethod;
  args: unknown[];
  text: string;
}

let logged: Logged[] = [];

/**
 * Record every console method, and fail on what is left unasserted after each
 * test and after the file's last one. Registered from the setup file, these
 * hooks run after every file's own (both projects pin `sequence.hooks` to
 * "stack"), so they also see what a file's teardown logged.
 *
 * Once the file's last check has run, the real methods go back: a line that
 * arrives later still (a timer a test left behind, firing as the environment
 * is torn down) has no test left to fail, so it prints where it can be seen.
 */
export function installConsoleGuard(): void {
  const real = GUARDED.map((method) => [method, console[method]] as const);
  for (const method of GUARDED) {
    console[method] = (...args: unknown[]) => {
      logged.push({ method, args, text: format(...args) });
    };
  }

  afterEach(() => {
    failOnUnasserted("by the time this test ended");
  });
  afterAll(() => {
    try {
      failOnUnasserted("after this file's last test ended");
    } finally {
      for (const [method, original] of real) console[method] = original;
    }
  });
}

/**
 * Take the earliest line logged through `method` that contains `expected` (or
 * matches it, given a pattern), and hand back the arguments it was logged
 * with, for a test that asserts on a logged object. Throws, listing what was
 * logged, when no such line is waiting.
 *
 * A line logged after the response (work handed to `after()`, a promise
 * nobody awaits) is waited for with `vi.waitFor(() => expectLogged(…))`, with
 * nothing else in that callback: the line is taken as soon as it matches, so
 * a later assertion failing in the same callback would retry against a record
 * that no longer holds it.
 *
 * Name enough of the message to say which failure it was: the route's tag
 * alone would also match the wrong failure on the same route.
 */
export function expectLogged(method: ConsoleMethod, expected: string | RegExp): unknown[] {
  const index = logged.findIndex(
    (line) =>
      line.method === method &&
      (typeof expected === "string" ? line.text.includes(expected) : expected.test(line.text)),
  );
  if (index === -1) {
    throw new Error(
      `Expected console.${method} to have logged ${String(expected)}, and it did not. ` +
        (logged.length === 0
          ? "Nothing is waiting to be asserted."
          : `Waiting to be asserted:\n${listLines(logged)}`),
    );
  }
  const [line] = logged.splice(index, 1);
  return line.args;
}

/**
 * Take the earliest structured audit line logged through `method` for
 * `event` (one JSON object per line, with an `event` field) and hand it back
 * parsed. The match includes the closing quote, so one event's name never
 * takes a line written for a longer name that begins with it.
 */
export function expectLoggedEvent(method: ConsoleMethod, event: string): Record<string, unknown> {
  const [line] = expectLogged(method, `"event":"${event}"`);
  if (typeof line !== "string") {
    throw new Error(`The ${event} audit line was logged as ${typeof line}, not as a JSON string.`);
  }
  return z.record(z.unknown()).parse(JSON.parse(line));
}

function failOnUnasserted(when: string): void {
  if (logged.length === 0) return;
  const lines = listLines(logged);
  logged = [];
  throw new Error(
    `The console was written to, and no expectLogged() had asserted it ${when}:\n${lines}\n` +
      "A test that drives a path which logs on purpose asserts the line with expectLogged() " +
      "from tests/helpers/console.ts; any other output is a defect to fix at its cause.",
  );
}

function listLines(lines: Logged[]): string {
  return lines.map((line) => `  console.${line.method}: ${line.text}`).join("\n");
}
