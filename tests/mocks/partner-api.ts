import { vi } from "vitest";

import { requestedUrl, type FetchMock } from "./postgrest-fetch";

/**
 * Shared scaffolding for the partner API's integration suites: the issued key,
 * a request builder that speaks the partner's wire, and a PostgREST fake that
 * answers by table.
 *
 * The partner routes read through `partnerDb()`, which constructs the
 * service-role client, so a suite drives them by mocking the factory with a
 * real client over a fake transport:
 *
 *   const db = vi.hoisted(() => ({ fetch: undefined as FetchMock | undefined }));
 *   vi.mock("@/lib/supabase/admin", async () => {
 *     const { createFetchStubbedClient } = await import("../../mocks/postgrest-fetch");
 *     return { createAdminClient: () => createFetchStubbedClient(db.fetch!) };
 *   });
 *   beforeEach(() => { db.fetch = postgrestTables({ products: (url) => [...] }); });
 */

/** The key every partner suite stubs into `LYNX_PARTNER_API_KEY`. */
export const PARTNER_TEST_KEY = "test-lynx-partner-key-32-chars-min";

/**
 * A request to `/api/partner/<path>`. `authorization` defaults to the issued
 * key as a Bearer token; pass `null` to send no header at all, or a string to
 * send that header verbatim.
 */
export function partnerRequest(
  path: string,
  options: {
    query?: string;
    authorization?: string | null;
    method?: string;
  } = {},
): Request {
  const headers: Record<string, string> = {};
  const authorization =
    options.authorization === undefined
      ? `Bearer ${PARTNER_TEST_KEY}`
      : options.authorization;
  if (authorization !== null) headers.Authorization = authorization;
  return new Request(
    `http://localhost:3000/api/partner/${path}${options.query ?? ""}`,
    { method: options.method ?? "GET", headers },
  );
}

/** What a table handler is given: the parsed request URL. */
export type TableHandler = (url: URL) => unknown[];

/**
 * A fetch mock answering PostgREST reads per table: the handler for the table
 * the URL names returns the rows, and the response carries an exact
 * `Content-Range` total equal to the number of rows returned — what a
 * `count: "exact"` select receives when the handler has already applied the
 * request's filters, order and limit.
 *
 * A read of a table with no handler answers a PostgREST error, so a suite fails
 * loudly on a read it did not expect instead of treating it as empty. Pass
 * `emptyTables` for a suite that wants every read to find nothing.
 */
export function postgrestTables(
  handlers: Readonly<Partial<Record<string, TableHandler>>>,
): FetchMock {
  return vi.fn<typeof fetch>(async (input) => {
    const url = requestedUrl(input);
    const table = url.pathname.replace(/^\/rest\/v1\//, "");
    const handler = handlers[table] ?? handlers["*"];
    if (handler === undefined) {
      return new Response(
        JSON.stringify({
          message: `no fixture for table ${table}`,
          code: "TEST",
          details: null,
          hint: null,
        }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
    const rows = handler(url);
    return new Response(JSON.stringify(rows), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Range": rows.length === 0 ? "*/0" : `0-${rows.length - 1}/${rows.length}`,
      },
    });
  });
}

/** Handlers that answer every table with no rows. */
export const emptyTables: Readonly<Record<string, TableHandler>> = {
  "*": () => [],
};

// ---------------------------------------------------------------------------
// Reading a request back
// ---------------------------------------------------------------------------

/** Every URL the fake was asked for on `table`, in request order. */
export function readsOf(fetchMock: FetchMock | undefined, table: string): URL[] {
  return (fetchMock?.mock.calls ?? [])
    .map(([input]) => requestedUrl(input))
    .filter((url) => url.pathname.endsWith(`/${table}`));
}

/** The values of an `in.(…)` filter on a column; none when there is no such filter. */
export function inList(url: URL, column: string): string[] {
  const value = url.searchParams.get(column) ?? "";
  return /^in\.\((.*)\)$/.exec(value)?.[1].split(",") ?? [];
}

/** Every PostgREST `op.value` filter on a column, split. */
export function columnFilters(url: URL, column: string): { op: string; value: string }[] {
  return url.searchParams.getAll(column).map((raw) => {
    const at = raw.indexOf(".");
    return { op: raw.slice(0, at), value: raw.slice(at + 1) };
  });
}

// ---------------------------------------------------------------------------
// A table that evaluates its filters
// ---------------------------------------------------------------------------

/** The value or values at a dotted path, reading through embedded arrays. */
function valuesAt(value: unknown, path: readonly string[]): unknown[] {
  if (path.length === 0) return [value];
  if (Array.isArray(value)) return value.flatMap((item) => valuesAt(item, path));
  if (typeof value !== "object" || value === null) return [];
  const entry = Object.entries(value).find(([name]) => name === path[0]);
  return entry === undefined ? [] : valuesAt(entry[1], path.slice(1));
}

/**
 * Two instants compare as instants, since a filter writes `Z` where a fixture
 * may write `+00:00`; anything else compares as text, as a uuid or a date does.
 */
function compare(value: string, operand: string): number {
  const [a, b] = [value, operand].map((text) => (text.includes("T") ? Date.parse(text) : NaN));
  if (Number.isFinite(a) && Number.isFinite(b)) return a - b;
  return value < operand ? -1 : value > operand ? 1 : 0;
}

/** A logic tree's list split into its terms, on the commas outside parentheses and quotes. */
function logicTerms(list: string): string[] {
  const terms: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const char = list[i];
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === "(") depth++;
    else if (!quoted && char === ")") depth--;
    else if (!quoted && depth === 0 && char === ",") {
      terms.push(list.slice(start, i));
      start = i + 1;
    }
  }
  terms.push(list.slice(start));
  return terms;
}

/** Whether a row passes one term of an `or`/`and` tree: a nested tree, or `column.operator.operand`. */
function matchesTerm(row: unknown, term: string): boolean {
  const tree = /^(and|or)\((.*)\)$/.exec(term);
  if (tree !== null) {
    const terms = logicTerms(tree[2]);
    return tree[1] === "and"
      ? terms.every((t) => matchesTerm(row, t))
      : terms.some((t) => matchesTerm(row, t));
  }
  const [column, operator] = term.split(".", 2);
  const operand = term
    .slice(column.length + operator.length + 2)
    .replace(/^"(.*)"$/, "$1");
  return valuesAt(row, column.split(".")).some((value) => matches(operator, operand, value));
}

function matches(operator: string, operand: string, value: unknown): boolean {
  if (operator === "is") {
    if (operand !== "null") {
      throw new Error(`the fixture does not evaluate is.${operand}`);
    }
    return value === null;
  }
  // A boolean is a computed field's answer (`is_live`), asked only for equality.
  if (typeof value === "boolean") {
    if (operator !== "eq") throw new Error(`the fixture does not evaluate ${operator} on a boolean`);
    return String(value) === operand;
  }
  if (typeof value !== "string") return false;
  const order = compare(value, operand);
  switch (operator) {
    case "eq":
      return value === operand;
    case "gt":
      return order > 0;
    case "gte":
      return order >= 0;
    case "lte":
      return order <= 0;
    case "in":
      return operand
        .slice(1, -1)
        .split(",")
        .map((item) => item.replace(/^"|"$/g, ""))
        .includes(value);
    default:
      throw new Error(`the fixture does not evaluate the ${operator} operator`);
  }
}

const NOT_FILTERS = new Set(["select", "order", "limit", "offset"]);

/**
 * A table handler that applies the request's filters, offset and limit to rows
 * already in the requested order — enough PostgREST for a read that filters
 * with `eq`, `gt`, `gte`, `lte`, `in` and `is.null`, alone or in an `or`/`and`
 * tree, or with `eq` on a boolean, and what lets a suite's fixtures be
 * the whole world rather than one answer per call. A filter on an embedded
 * column narrows the top-level rows, as an `!inner` embed makes it, and a null
 * never matches a comparison, as in SQL. An operator it does not evaluate
 * throws, so a read that starts sending one fails rather than passes.
 */
export function filteringTable(rows: readonly unknown[]): TableHandler {
  return (url) => {
    const filtered = rows.filter((row) =>
      [...url.searchParams].every(([name, expression]) => {
        if (NOT_FILTERS.has(name)) return true;
        if (name === "or" || name === "and") return matchesTerm(row, `${name}${expression}`);
        const dot = expression.indexOf(".");
        const operator = expression.slice(0, dot);
        const operand = expression.slice(dot + 1);
        return valuesAt(row, name.split(".")).some((value) =>
          matches(operator, operand, value),
        );
      }),
    );
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = url.searchParams.get("limit");
    return filtered.slice(offset, limit === null ? undefined : offset + Number(limit));
  };
}

// ---------------------------------------------------------------------------
// The two tables a Programme place lives in
// ---------------------------------------------------------------------------

/**
 * One Programme place as a suite writes it: the partner's view of an enrolment,
 * whichever table it lives in. `status` says which — `active` is a seat live
 * now, `ended` a seat that has ended, `waitlisted` a waitlist entry — and
 * `signed_up_at` is the seat's start or the entry's waitlisting. Every other
 * key (`programme`, `child`, `holder`, `activity`, …) is an embed the read asks
 * for, written once and placed where each table's select puts it.
 */
export interface PlaceFixture {
  id: string;
  product_id: string;
  group_id: string | null;
  participant_id: string;
  customer_id: string;
  status: "active" | "ended" | "waitlisted";
  signed_up_at: string;
  [embed: string]: unknown;
}

/** The embeds a seat reaches through its enrollment rather than holding itself. */
const ENROLLMENT_EMBEDS = ["programme", "child", "activity"] as const;

/**
 * Handlers for `seats` and `waitlist_entries` built from one list of places,
 * each table's rows in the shape its select reads: a seat carries its group as
 * an open placement, and its Programme scope, its child and its activity under
 * the enrollment it reaches its product through (`scope`); a waitlist entry
 * carries them as they stand, open. Both tables filter as `filteringTable`
 * does, so a seat that is not `active` drops out on the read's `is_live`
 * filter.
 */
export function placeTables(
  places: readonly PlaceFixture[],
): Record<"seats" | "waitlist_entries", TableHandler> {
  const seats = places
    .filter((place) => place.status !== "waitlisted")
    .map((place) => {
      const row: Record<string, unknown> = {};
      const scope: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(place)) {
        if ((ENROLLMENT_EMBEDS as readonly string[]).includes(key)) scope[key] = value;
        else if (key !== "status" && key !== "signed_up_at" && key !== "group_id") {
          row[key] = value;
        }
      }
      return {
        ...row,
        started_at: place.signed_up_at,
        ended_at: null,
        // The database's answer, which the fixture's status states.
        is_live: place.status === "active",
        placements:
          place.group_id === null ? [] : [{ group_id: place.group_id, ended_at: null }],
        scope,
      };
    });
  const waitlist = places
    .filter((place) => place.status === "waitlisted")
    .map((place) => {
      const row: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(place)) {
        if (key !== "status" && key !== "signed_up_at" && key !== "group_id") {
          row[key] = value;
        }
      }
      // The entry's ordering key sits later than its creation, as it does after
      // an unanswered seat offer sends the child to the back of the line: the
      // reported sign-up must be the creation, so every waitlisted case here
      // fails if the reader reports the ordering key instead.
      return {
        ...row,
        created_at: place.signed_up_at,
        waitlisted_at: "2099-01-01T00:00:00.000Z",
        // The database's answer: a waitlisted place still waits.
        is_open: true,
      };
    });
  return {
    seats: filteringTable(seats),
    waitlist_entries: filteringTable(waitlist),
  };
}
