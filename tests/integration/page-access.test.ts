import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { proxy } from "@/proxy";
import { ROUTES } from "@/lib/constants/routes";
import { localizeInternalPath, toInternalPathname } from "@/lib/navigation/locale-path";
import {
  RETURN_PARAM,
  isAuthStepPath,
  resolveReturnTarget,
} from "@/lib/navigation/return-target";
import {
  createNextRequest,
  mockNoUser,
  mockUser,
  resetProxySession,
} from "../mocks/proxy-session";

vi.mock("@supabase/ssr", () => import("../mocks/proxy-session"));

/**
 * **Whatever page an auth step stands in front of, the visitor comes back to
 * it.**
 *
 * Every page template is read off disk on each run and requested through the
 * proxy twice: signed out, and as a parent whose session is locked behind the
 * PIN. Nothing here says which pages are public or whose they are — that is
 * the proxy's to decide. What this holds is the property every decision has to
 * keep: **when** the proxy sends the visitor to the login page or to the
 * unlock page, the bounce carries the exact address they asked for, path and
 * query, and that address is one the return-target resolver hands back
 * unchanged. A page added later is covered the moment its `page.tsx` exists.
 */

const PAGES_DIR = join(process.cwd(), "src", "app", "[locale]");

function walkPages(dir: string): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- walks the fixed in-repo page tree, no external input
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walkPages(full);
    return entry.name === "page.tsx" ? [full] : [];
  });
}

/**
 * A `page.tsx` path as its route template: route groups dropped, dynamic
 * segments kept. The `[locale]` segment is the directory the walk starts
 * under, so it is never part of a template.
 */
function templateOf(pageFile: string): string {
  const segments = relative(PAGES_DIR, pageFile)
    .split(/[\\/]/)
    .slice(0, -1)
    .filter((segment) => !/^\(.*\)$/.test(segment));
  return `/${segments.join("/")}`;
}

const TEMPLATES = walkPages(PAGES_DIR).map(templateOf).sort();

/** The value every dynamic segment is given: an id, as most of them are. */
const SAMPLE_SEGMENT = "5b0f1c2e-8d4a-4f6b-9c3e-2a7d1e0b4f58";

/** A query a return must keep exactly: two params, one with an encoded space. */
const PROBE_QUERY = "?probe=1&x=a%20b";

/**
 * Finnish, because its slugs are translated: under English the internal and
 * external forms coincide, and a bounce that carried the untranslated path
 * would pass for the address the reader really had.
 */
const LOCALE = "fi";

/** The address a reader is on for a template, query included. */
function sampleUrl(template: string): string {
  const path = template.replace(/\[[^\]]+\]/g, SAMPLE_SEGMENT);
  return `${localizeInternalPath(path, LOCALE)}${PROBE_QUERY}`;
}

const LOGIN_PATH = localizeInternalPath(ROUTES.login, LOCALE);
const UNLOCK_PATH = localizeInternalPath(ROUTES.customer.unlock, LOCALE);

type Outcome =
  | { kind: "served" }
  | { kind: "bounced"; pathname: string; target: string | null }
  | { kind: "other"; status: number };

async function request(url: string): Promise<Outcome> {
  resetProxySession();
  const response = await proxy(createNextRequest(url));
  const location = response.headers.get("location");
  if (location === null) {
    return response.status === 200 ? { kind: "served" } : { kind: "other", status: response.status };
  }
  const next = new URL(location);
  return {
    kind: "bounced",
    pathname: next.pathname,
    target: next.searchParams.get(RETURN_PARAM),
  };
}

function bouncedTo(outcome: Outcome, pathname: string): outcome is Extract<Outcome, { kind: "bounced" }> {
  return outcome.kind === "bounced" && outcome.pathname === pathname;
}

const signedOut = new Map<string, Outcome>();
const lockedParent = new Map<string, Outcome>();

beforeAll(async () => {
  for (const template of TEMPLATES) {
    mockNoUser();
    signedOut.set(template, await request(sampleUrl(template)));
    mockUser("customer");
    lockedParent.set(template, await request(sampleUrl(template)));
  }
});

/**
 * What a bounce off `template` must carry: the address itself, or — off an
 * auth step's own page, which is never a return target — nothing, since the
 * probe address names no target of its own.
 */
function expectedTarget(template: string): string | null {
  const url = sampleUrl(template);
  return isAuthStepPath(toInternalPathname(url.split("?")[0])) ? null : url;
}

describe("a bounce to an auth step comes back to the page", () => {
  it.each(TEMPLATES)("%s: a signed-out visitor sent to login carries the address", (template) => {
    const outcome = signedOut.get(template);
    if (outcome === undefined || !bouncedTo(outcome, LOGIN_PATH)) return;
    const expected = expectedTarget(template);
    expect(outcome.target).toBe(expected);
    if (expected !== null) expect(resolveReturnTarget(outcome.target)).toBe(expected);
  });

  it.each(TEMPLATES)("%s: a locked parent sent to unlock carries the address", (template) => {
    const outcome = lockedParent.get(template);
    if (outcome === undefined || !bouncedTo(outcome, UNLOCK_PATH)) return;
    const expected = expectedTarget(template);
    expect(outcome.target).toBe(expected);
    if (expected !== null) expect(resolveReturnTarget(outcome.target)).toBe(expected);
  });
});

// The property above is conditional, so it would hold just as well over no
// pages, or over a proxy that bounced nobody. These keep it from passing
// vacuously.
describe("the walk exercises every branch", () => {
  const count = (outcomes: Map<string, Outcome>, test: (outcome: Outcome) => boolean) =>
    [...outcomes.values()].filter(test).length;

  it("found the pages on disk", () => {
    expect(TEMPLATES.length).toBeGreaterThan(0);
  });

  it("sent some signed-out visitor to login with a target", () => {
    expect(
      count(signedOut, (outcome) => bouncedTo(outcome, LOGIN_PATH) && outcome.target !== null),
    ).toBeGreaterThan(0);
  });

  it("served some page to a signed-out visitor", () => {
    expect(count(signedOut, (outcome) => outcome.kind === "served")).toBeGreaterThan(0);
  });

  it("sent some locked parent to unlock with a target", () => {
    expect(
      count(lockedParent, (outcome) => bouncedTo(outcome, UNLOCK_PATH) && outcome.target !== null),
    ).toBeGreaterThan(0);
  });

  it("served some page to a locked parent", () => {
    expect(count(lockedParent, (outcome) => outcome.kind === "served")).toBeGreaterThan(0);
  });
});
