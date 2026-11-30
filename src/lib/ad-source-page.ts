import { carriesToken } from "@/lib/ad-tracking-scope";
import { resolveInternalPath } from "@/lib/navigation/internal-path";
import { normalizeExternalPath } from "@/lib/navigation/locale-path";

/** Any absolute base: the value has already been resolved to an internal path. */
const PARSE_BASE = "https://internal.invalid";

/**
 * A page a browser states it was on — `location.pathname + location.search`
 * as the address bar held them — vetted for naming in an advertising report,
 * where its value is sent as it stands as the report's `event_source_url`.
 * Answers the page as its locale-stripped internal path, and its raw query,
 * when a report may name it — or `null`.
 *
 * The platforms are told the raw value, so the value judged has to be that
 * value and not a rewriting of it: it must come back from
 * `resolveInternalPath()` unchanged (no dot segment, `%2e%2e` or backslash for
 * the parser to collapse), its path must have no empty segment (`//`, a
 * trailing `/`) for the matcher to skip and no `%` at all, which the matcher
 * would decode — a `%2F` hidden in one segment reads as one id — and it must
 * carry no fragment, which `location.pathname + location.search` never does.
 * No page the app links to needs any of these. Then it must not be a token
 * page, an unknown path, or a page whose query returns to one.
 */
export function reportablePage(
  value: string,
): { internalPath: string; search: string } | null {
  // The empty fallback would equal an empty value, so that refuses first.
  if (value === "" || resolveInternalPath(value, "") !== value) return null;
  const { pathname, search, hash: fragment } = new URL(value, PARSE_BASE);
  if (pathname.includes("%")) return null;
  if (pathname !== "/" && pathname.slice(1).split("/").includes("")) {
    return null;
  }
  if (fragment !== "") return null;
  if (carriesToken(pathname, search)) return null;
  return { internalPath: normalizeExternalPath(pathname).pathname, search };
}
