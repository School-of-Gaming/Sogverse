import { format } from "node:util";

/**
 * The console guard: every line a test prints is either one it asserts or a
 * failure (tests/CLAUDE.md, "Console output is asserted or it fails").
 *
 * `tests/setup.ts` installs it in every unit and integration file. From then
 * on each console method records what it is handed instead of printing it, and
 * after every test whatever no `expectLogged` call took fails that test with
 * the lines themselves in the message. A test that drives a path which logs on
 * purpose says so with `expectLogged`, which takes the line and checks enough of
 * it to show the right thing was logged.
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

export function installConsoleGuard(): void {
  for (const method of GUARDED) {
    console[method] = (...args: unknown[]) => {
      logged.push({ method, args, text: format(...args) });
    };
  }
}

/**
 * Take the earliest line logged through `method` that contains `expected` (or
 * matches it, given a pattern), and hand back the arguments it was logged
 * with, for a test that asserts on a logged object. Throws, listing what was
 * logged, when no such line is waiting — so inside `vi.waitFor` it also waits
 * for a line logged after the response.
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
          : `Waiting to be asserted:\n${describe(logged)}`),
    );
  }
  const [line] = logged.splice(index, 1);
  return line.args;
}

/**
 * Hand back, and forget, every line no test has asserted yet. The setup calls
 * it after each test and after the file, and fails on anything it returns.
 */
export function takeUnasserted(): string | null {
  if (logged.length === 0) return null;
  const message = describe(logged);
  logged = [];
  return message;
}

function describe(lines: Logged[]): string {
  return lines.map((line) => `  console.${line.method}: ${line.text}`).join("\n");
}
