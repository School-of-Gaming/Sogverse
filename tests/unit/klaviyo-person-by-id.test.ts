import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as klaviyo from "@/lib/klaviyo";

/**
 * **A person Sogverse knows is written to Klaviyo by their Klaviyo id, and is
 * found by anything else only in the binder.**
 *
 * Klaviyo matches a write that names a person by address or external id to
 * whichever profile it finds, and creates one when it finds none — so two such
 * writes racing each other make two profiles for one parent, which is how the
 * duplicates arose. The sync stores each parent's Klaviyo id, the binder is the
 * one code path that finds or creates a parent's profile, and every other
 * write names the stored id.
 *
 * Every runtime export of the Klaviyo client is classified here as free to
 * use, or restricted: one that names a person by address or external id, or
 * that turns a string into a Klaviyo id. The surface is every import of the
 * client under `src/`, found on disk on every run, and every restricted name a
 * module imports has to be granted to that module below. A new export fails
 * until it is classified; a new import of a restricted name fails until it is
 * granted; and a grant whose import is gone fails until it is deleted.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Where the client itself lives: it is the module, not an importer. */
const THE_CLIENT = "src/lib/klaviyo.ts";

/** Exports any module may use: they name a person by Klaviyo id, or no person at all. */
const FREE = [
  "KLAVIYO_REVISION",
  "isKlaviyoConfigured",
  "addKlaviyoProfileToList",
  "createKlaviyoProfileEvent",
  "readKlaviyoProfile",
  "requestKlaviyoProfileDeletion",
  "subscribeKlaviyoProfileById",
  "unsubscribeKlaviyoProfileById",
  "updateKlaviyoProfile",
] as const;

/** Exports that name a person by address or external id, or mint a Klaviyo id from a string. */
const RESTRICTED = [
  "klaviyoProfileId",
  "createKlaviyoProfileByEmail",
  "findKlaviyoProfileByExternalId",
  "findKlaviyoEmailMarketing",
  "upsertKlaviyoProfile",
  "createKlaviyoEvent",
  "subscribeKlaviyoProfile",
  "unsubscribeKlaviyoProfile",
] as const;

type Restricted = (typeof RESTRICTED)[number];

/** Which restricted exports each module may import, and why. */
const GRANTS: Readonly<Record<string, { readonly names: readonly Restricted[]; readonly reason: string }>> = {
  "src/lib/klaviyo-sync/binder.server.ts": {
    names: ["createKlaviyoProfileByEmail", "findKlaviyoProfileByExternalId"],
    reason:
      "The binder: the one place an unbound parent's profile is found by the Sogverse id written on it, or created from their address alone.",
  },
  "src/lib/klaviyo-sync/sync.server.ts": {
    names: ["klaviyoProfileId"],
    reason:
      "The drain reads each parent's Klaviyo id out of the binding the database stores, and the id the bind answers with.",
  },
  "src/app/api/landing-pages/subscribe/route.ts": {
    names: ["upsertKlaviyoProfile", "subscribeKlaviyoProfile", "createKlaviyoEvent"],
    reason:
      "The landing page's form: an anonymous reader known only by the address they typed, whose profile no account owns.",
  },
  // Temporary: the next change on this branch moves the settings route onto
  // the parent's bound Klaviyo id, and deletes this grant.
  "src/app/api/parent/email-marketing/route.ts": {
    names: ["findKlaviyoEmailMarketing", "subscribeKlaviyoProfile", "unsubscribeKlaviyoProfile"],
    reason: "A parent's own email marketing in Settings, still read and written by address.",
  },
};

/** Every source file under `src/`, repo-relative with forward slashes. */
function sourceFiles(directory: string): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- `src/` resolved against this file's own location, walked directory by directory; nothing here comes from outside the repo
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [relative(repoRoot, path).split(sep).join("/")] : [];
  });
}

/** Whether a module specifier written in `file` names the client. */
function namesTheClient(file: string, specifier: string): boolean {
  if (specifier === "@/lib/klaviyo") return true;
  if (!specifier.startsWith(".")) return false;
  const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
  return resolved === "src/lib/klaviyo" || resolved === THE_CLIENT;
}

/**
 * The runtime names `file` takes from the client: each named import or
 * re-export, and `*` for a namespace import, a bare re-export or a dynamic
 * import, which could reach any of them. Type-only imports carry no value.
 */
function clientNames(file: string): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads a file discovered by the in-repo walk above
  const text = readFileSync(join(repoRoot, file), "utf8");
  if (!text.includes("klaviyo")) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names: string[] = [];

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      namesTheClient(file, node.moduleSpecifier.text)
    ) {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        if (clause !== undefined && !clause.isTypeOnly) {
          if (clause.name !== undefined) names.push("*");
          const bindings = clause.namedBindings;
          if (bindings !== undefined && ts.isNamespaceImport(bindings)) names.push("*");
          if (bindings !== undefined && ts.isNamedImports(bindings)) {
            for (const element of bindings.elements) {
              if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
            }
          }
        }
      } else if (!node.isTypeOnly) {
        const clause = node.exportClause;
        if (clause === undefined || !ts.isNamedExports(clause)) names.push("*");
        else {
          for (const element of clause.elements) {
            if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
          }
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === "import" &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0]) &&
      namesTheClient(file, node.arguments[0].text)
    ) {
      names.push("*");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

const imports = new Map(
  sourceFiles(join(repoRoot, "src"))
    .filter((file) => file !== THE_CLIENT)
    .map((file) => [file, clientNames(file)] as const)
    .filter(([, names]) => names.length > 0),
);

describe("who names a person to Klaviyo by anything but their Klaviyo id", () => {
  it("finds the client's importers", () => {
    expect([...imports.keys()]).toContain("src/lib/klaviyo-sync/sync.server.ts");
  });

  it("classifies every runtime export of the client", () => {
    expect(Object.keys(klaviyo).sort()).toEqual([...FREE, ...RESTRICTED].sort());
  });

  it("takes nothing from the client wholesale", () => {
    const wholesale = [...imports].filter(([, names]) => names.includes("*")).map(([file]) => file);
    expect(wholesale).toEqual([]);
  });

  it("imports a restricted export only where it is granted, and every grant is used", () => {
    const restricted = new Set<string>(RESTRICTED);
    const used = Object.fromEntries(
      [...imports]
        .map(([file, names]) => [file, names.filter((name) => restricted.has(name)).sort()] as const)
        .filter(([, names]) => names.length > 0),
    );
    const granted = Object.fromEntries(
      Object.entries(GRANTS).map(([file, grant]) => [file, [...grant.names].sort()]),
    );
    expect(used).toEqual(granted);
  });
});
