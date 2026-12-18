import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { proxy } from "@/proxy";
import { ROLE_DASHBOARD_PATHS } from "@/lib/constants/roles";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";
import { localizeInternalPath } from "@/lib/navigation/locale-path";
import {
  RETURN_PARAM,
  isAuthStepPath,
  resolveReturnTarget,
} from "@/lib/navigation/return-target";
import {
  createNextRequest,
  mockNoUser,
  mockProfileReadFailure,
  mockUser,
  resetProxySession,
} from "../mocks/proxy-session";

vi.mock("@supabase/ssr", () => import("../mocks/proxy-session"));

/**
 * **In the three sessions named below, whatever page the proxy bounces to an
 * auth step, the bounce carries the address the visitor asked for.**
 *
 * Every page template is read off disk on each run and requested through the
 * proxy once per session: signed out, a parent whose session is locked behind
 * the PIN, and a session whose role cannot be read. So it is total over pages,
 * and a page added later is covered the moment its `page.tsx` exists; it is not
 * total over sessions or steps, and knows nothing of a session state or an auth
 * step it does not name.
 *
 * Every page must meet an outcome its session names: the page is served, or
 * the visitor is sent to the session's auth step carrying the exact address
 * they asked for, path and query, which the return-target resolver hands back
 * unchanged. Off an auth step's own page, which is never a return target, the
 * visitor is sent on carrying nothing. Any other outcome fails with its
 * template, and every outcome a session names must be met by some page, so the
 * names state what the proxy does. Because being served is always accepted,
 * this holds the return target, not the gate: which pages are public or whose
 * they are is the proxy's to decide, and a page it wrongly serves passes here.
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

const LOGIN_PATH = localizeInternalPath(AUTH_STEP_PAGES.login, LOCALE);
const UNLOCK_PATH = localizeInternalPath(AUTH_STEP_PAGES.unlock, LOCALE);
const PARENT_DASHBOARD_PATH = localizeInternalPath(ROLE_DASHBOARD_PATHS.customer, LOCALE);

/**
 * What the proxy did with a request. A response with no `Location` is the
 * request passed on to the page; whether the page then finds anything for the
 * sample id is the page's own business, past the proxy.
 */
type Outcome =
  | { kind: "served" }
  | { kind: "bounced"; status: number; pathname: string; search: string }
  | { kind: "other"; status: number };

async function request(url: string): Promise<Outcome> {
  resetProxySession();
  const response = await proxy(createNextRequest(url));
  const location = response.headers.get("location");
  if (location === null) {
    return response.status === 200 ? { kind: "served" } : { kind: "other", status: response.status };
  }
  const next = new URL(location);
  return { kind: "bounced", status: response.status, pathname: next.pathname, search: next.search };
}

/**
 * Whether `outcome` is a redirect to `pathname` whose query is the target
 * alone, or empty when `target` is `null`. A carried target must also be one
 * the resolver hands back unchanged.
 */
function sentTo(outcome: Outcome, pathname: string, target: string | null): boolean {
  if (outcome.kind !== "bounced" || outcome.pathname !== pathname) return false;
  const query = new URLSearchParams(outcome.search);
  if (target === null) return query.size === 0;
  return (
    query.size === 1 &&
    query.get(RETURN_PARAM) === target &&
    resolveReturnTarget(target) === target
  );
}

/** An outcome a session may meet, named, as a test of one template's outcome. */
type Accepted = Readonly<Record<string, (template: string, outcome: Outcome) => boolean>>;

const served = (_template: string, outcome: Outcome) => outcome.kind === "served";

/** Sent to `pathname` carrying the address, from any page but an auth step. */
const carryingTheAddress = (pathname: string) => (template: string, outcome: Outcome) =>
  !isAuthStepPath(template) && sentTo(outcome, pathname, sampleUrl(template));

/** Sent to `pathname` from an auth step's own page, carrying nothing. */
const fromAnAuthStepCarryingNothing = (pathname: string) => (template: string, outcome: Outcome) =>
  isAuthStepPath(template) && sentTo(outcome, pathname, null);

interface Session {
  begin: () => void;
  accepted: Accepted;
}

const SESSIONS: Readonly<Record<string, Session>> = {
  "signed out": {
    begin: mockNoUser,
    accepted: {
      served,
      "sent to login carrying the address": carryingTheAddress(LOGIN_PATH),
      "sent to login from an auth step, carrying nothing": fromAnAuthStepCarryingNothing(LOGIN_PATH),
    },
  },
  // Signed in already, a locked parent on a sign-in page has nothing to sign
  // in to, so is sent on to the target the page carries or, as the probe
  // carries none, to the dashboard. The PIN gate stands in front of that on
  // the next request.
  "a locked parent": {
    begin: () => mockUser("customer"),
    accepted: {
      served,
      "sent to unlock carrying the address": carryingTheAddress(UNLOCK_PATH),
      "sent on from an auth step to the dashboard": fromAnAuthStepCarryingNothing(
        PARENT_DASHBOARD_PATH,
      ),
    },
  },
  "a session whose role cannot be read": {
    begin: mockProfileReadFailure,
    accepted: {
      served,
      "sent to login carrying the address": carryingTheAddress(LOGIN_PATH),
      "sent to login from an auth step, carrying nothing": fromAnAuthStepCarryingNothing(LOGIN_PATH),
    },
  },
};

/** The outcome of each request, keyed by session name and template. */
const outcomes = new Map<string, Outcome>();
const outcomeKey = (name: string, template: string) => `${name}: ${template}`;

beforeAll(async () => {
  for (const template of TEMPLATES) {
    for (const [name, session] of Object.entries(SESSIONS)) {
      session.begin();
      outcomes.set(outcomeKey(name, template), await request(sampleUrl(template)));
    }
  }
});

/** The name of the accepted outcome `outcome` is, or `null` for none. */
function classify(session: Session, template: string, outcome: Outcome): string | null {
  const match = Object.entries(session.accepted).find(([, accepts]) => accepts(template, outcome));
  return match === undefined ? null : match[0];
}

function outcomeOf(name: string, template: string): Outcome {
  const outcome = outcomes.get(outcomeKey(name, template));
  if (outcome === undefined) throw new Error(`no request was made for ${outcomeKey(name, template)}`);
  return outcome;
}

describe.each(Object.entries(SESSIONS))("%s", (name, session) => {
  it.each(TEMPLATES)("%s meets an outcome the session names", (template) => {
    const outcome = outcomeOf(name, template);
    expect(
      classify(session, template, outcome),
      `${template} met ${JSON.stringify(outcome)}`,
    ).not.toBeNull();
  });

  // Each accepted outcome is one the proxy really gives some page, so the
  // list above says what the proxy does rather than what it might.
  it.each(Object.keys(session.accepted))("some page is %s", (accepted) => {
    expect(
      TEMPLATES.some((template) => classify(session, template, outcomeOf(name, template)) === accepted),
    ).toBe(true);
  });
});
