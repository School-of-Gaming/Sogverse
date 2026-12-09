import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * The scans behind the reader registries: every database object and every
 * TypeScript read that reaches a set of tables, enumerated afresh on each run.
 *
 * The database half reads `supabase/schema/` rather than the catalog: CI
 * regenerates that directory from the migrations and fails when it differs, so
 * it is the catalog, readable on every run without a database.
 */

const ROOT = join(__dirname, "..", "..");

function walk(dir: string, keep: (file: string) => boolean, out: string[] = []): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed in-repo directory, walked from this file's own location
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, keep, out);
    else if (keep(path)) out.push(path);
  }
  return out;
}

function read(path: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads a file discovered by the fixed in-repo walk above
  return readFileSync(path, "utf8");
}

function repoPath(path: string): string {
  return relative(ROOT, path).split(sep).join("/");
}

const withoutSqlComments = (sql: string) => sql.replace(/--[^\n]*/g, "");

/** One object in the schema dump: its registry key and its definition, comments out. */
export interface SchemaObject {
  key: string;
  /** The policy's own table, for a policy. */
  table?: string;
  definition: string;
}

/**
 * Every function, view and policy in the schema dump, keyed `function:<name>`,
 * `view:<name>` or `policy:<table>.<name>`. pg_dump heads each object with
 * `-- Name: <name>; Type: <type>; …`, so the dump splits into one chunk per
 * object on that header; overloads of one function share a key, and their
 * definitions are joined. A policy's definition is its expression only, since
 * its own table is named in its ON clause.
 */
export function schemaObjects(): SchemaObject[] {
  const found = new Map<string, SchemaObject>();
  const add = (object: SchemaObject) => {
    const known = found.get(object.key);
    found.set(object.key, known ? { ...known, definition: known.definition + object.definition } : object);
  };
  for (const file of walk(join(ROOT, "supabase", "schema"), (f) => f.endsWith(".sql"))) {
    for (const chunk of read(file).split(/^-- Name: /m).slice(1)) {
      const [name, typeField] = chunk.split("; Type: ", 2);
      const type = typeField.slice(0, typeField.indexOf(";"));
      const definition = withoutSqlComments(chunk.slice(chunk.indexOf("\n")));
      if (type === "FUNCTION") {
        add({ key: `function:${name.slice(0, name.indexOf("("))}`, definition });
      } else if (type === "VIEW" || type === "MATERIALIZED VIEW") {
        add({ key: `view:${name}`, definition });
      } else if (type === "POLICY") {
        const using = definition.search(/ (?:USING|WITH CHECK) /);
        const [table, policy] = name.split(" ");
        add({ key: `policy:${table}.${policy}`, table, definition: using >= 0 ? definition.slice(using) : "" });
      }
    }
  }
  return [...found.values()];
}

/** SQL with its string literals emptied, so a message naming a table is not a read. */
const withoutLiterals = (sql: string) => sql.replace(/'(?:[^']|'')*'/g, "''");

/**
 * The database readers of a set of tables: every object whose definition names
 * one of them or calls one of the `via` functions, outside a comment or a
 * string, and every policy on one of the tables themselves. A name may come
 * schema-qualified or not, since a function with a search path reads a table
 * bare. Each read's definition is kept, for its class mark.
 */
export function dbReaders(
  objects: readonly SchemaObject[],
  tables: readonly string[],
  via: readonly string[] = [],
): Map<string, string> {
  const found = new Map<string, string>();
  for (const object of objects) {
    const ownTable = object.table !== undefined && tables.includes(object.table);
    const code = withoutLiterals(object.definition);
    const names = (code.match(/\b\w+\b/g) ?? []).some((name) => tables.includes(name));
    if (ownTable || names || callsAny(code, via)) found.set(object.key, object.definition);
  }
  return found;
}

/**
 * Whether a definition calls any of the named functions in its body, outside a
 * string. The header a function's definition opens with names the function
 * itself, so a function never counts as calling itself.
 */
export function callsAny(definition: string, names: readonly string[]): boolean {
  const start = definition.search(/\bAS \$\w*\$/);
  const body = withoutLiterals(start < 0 ? definition : definition.slice(start));
  return [...body.matchAll(/\b(\w+)\s*\(/g)].some(([, name]) => names.includes(name));
}

/** Comments out, so prose naming a table is not a read. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

export interface TsRead {
  /** The source between the read before it (or the top of the file) and this one. */
  before: string;
  /** The query the read opens: from the read to the next `.from(` or `;`. */
  query: string;
  /** The source from the read to the next one (or the end of the file). */
  after: string;
}

/**
 * Every read of a set of tables under `src/`, by file, in order: each
 * `.from("<table>")`, and each embed of one in a select string (`<table>(` or
 * `<table>!<hint>`).
 */
export function tsReaders(tables: readonly string[]): Map<string, TsRead[]> {
  // Every `.from("<name>")` and every `<name>(` or `<name>!<hint>`, kept when
  // the name is one of the tables.
  const candidates = /\.from\(\s*["'](\w+)["']|\b(\w+)(?:\(|!\w)/g;
  const found = new Map<string, TsRead[]>();
  const files = walk(
    join(ROOT, "src"),
    (f) => /\.tsx?$/.test(f) && !f.endsWith("database.types.ts"),
  );
  for (const file of files) {
    const source = stripComments(read(file));
    const starts = [...source.matchAll(candidates)]
      .filter(([read, from, embed]) => tables.includes(read.startsWith(".") ? from : embed))
      .map((m) => m.index);
    const reads = starts.map((start, i) => {
      const rest = source.slice(start + 1);
      const end = rest.search(/\.from\(|;/);
      return {
        before: source.slice(i === 0 ? 0 : starts[i - 1], start),
        query: source.slice(start, end < 0 ? undefined : start + 1 + end),
        after: source.slice(start, starts.at(i + 1)),
      };
    });
    if (reads.length > 0) found.set(repoPath(file), reads);
  }
  return found;
}

/** An entry naming the code its read sits in. */
interface Placed {
  in: string;
}

/**
 * Where a TypeScript registry and the reads disagree: a file whose reads and
 * entries differ in number, an entry whose read does not sit in the code it
 * names, and a registered file that no longer reads. An entry's code is named
 * between the previous read and its own, unless it shares the previous entry's.
 */
export function tsRegistryProblems(
  found: Map<string, TsRead[]>,
  registry: Record<string, readonly Placed[]>,
): string[] {
  const problems: string[] = [];
  for (const [file, reads] of found) {
    const entries = registry[file] ?? [];
    if (entries.length !== reads.length) {
      problems.push(`${file}: ${reads.length} reads, ${entries.length} entries`);
      continue;
    }
    entries.forEach((entry, i) => {
      const sharesPrevious = i > 0 && entries[i - 1].in === entry.in;
      const names: readonly string[] = reads[i].before.match(/\w+/g) ?? [];
      if (!sharesPrevious && !names.includes(entry.in)) {
        problems.push(`${file}: read ${i + 1} is not inside ${entry.in}`);
      }
    });
  }
  for (const file of Object.keys(registry)) {
    if (!found.has(file)) problems.push(`${file}: registered, but no longer reads`);
  }
  return problems;
}

/** Where a database registry and the readers disagree, both ways. */
export function dbRegistryProblems(
  found: Map<string, string>,
  registry: Record<string, unknown>,
): { unclassified: string[]; vanished: string[] } {
  const registered = new Set(Object.keys(registry));
  return {
    unclassified: [...found.keys()].filter((k) => !registered.has(k)).sort(),
    vanished: [...registered].filter((k) => !found.has(k)).sort(),
  };
}
