---
name: prod-incident-investigation
description: Investigate a production incident — the site was broken, errors, failed sign-ins in a past time window — with Vercel logs and the prod Supabase auth tables. Covers the vercel logs runtime and requests sources, following one visitor through the CDN request log, the 32-day history limit, and where auth forensics live when the audit log is empty.
---

# Investigating a prod incident (Vercel + Supabase logs)

How to investigate "the site was broken N minutes ago" with the Vercel and Supabase
CLIs — the reusable methodology, with the gotchas that each cost trial-and-error.

## Vercel logs

Checked against Vercel CLI 64.5.0 on 2026-12-07; every command below ran as written.
The CLI changes this command often — if one errors, `vercel logs --help` (and
`vercel logs runtime --help` / `vercel logs requests --help` for the query fields) is
the authority, and this section is what to update.

**Every query passes `--scope school-of-gaming --project sogverse`.** Only the main
checkout is linked to the Vercel project; from a worktree, without those two flags,
every query fails "not linked". `--project` alone is not enough.

There are two sources, and an incident usually needs both:

- **`runtime`** (the default) — what the code logged: thrown errors, timeouts,
  `console` output. Fields include `level`, `message`, `requestPath` and `requestId`.
  It carries no HTTP status. Don't filter on `source` to isolate the proxy: every
  record here, pages included, logs as `function`, and `source:middleware` matched
  nothing across the whole 32 days (checked 2026-12-07).

  ```bash
  vercel logs runtime --scope school-of-gaming --project sogverse --environment production \
    --since 2026-12-07T08:30:00Z --until 2026-12-07T09:30:00Z \
    --query 'level:error' --limit 200 --json
  ```

- **`requests`** — one CDN record per request, with `httpStatus`, `requestPath`,
  `route`, `cacheResult`, `clientIpCountry` and `clientUserAgent`. This is the source
  that reconstructs what an individual visitor did around an incident: there is no user
  id, so match a visitor by user agent plus country inside a short window, then read
  their requests oldest first — the CLI prints newest first.

  ```bash
  vercel logs requests --scope school-of-gaming --project sogverse --environment production \
    --since 2h --until 1h --query 'httpStatus >= 500' --limit 200 --json

  vercel logs requests --scope school-of-gaming --project sogverse --environment production \
    --since 2h --until 1h \
    --query 'clientIpCountry:"FI" AND clientUserAgent:"<the full user agent string>"' --json
  ```

  The two sources share `requestId`, so a runtime error leads to its request record with
  `--query 'requestId:"<id>"'` on `requests`, and back. A `requestId` query still
  searches only the `--since`/`--until` window, and a request record can be stamped up
  to 300 s before its runtime error (below), so start the `requests` window at least
  5 minutes before the runtime record or the join comes back empty.

Easy to get wrong:

- **History reaches back 32 days, and one query spans at most 32 days.** Past either,
  the query is rejected outright ("timeRange cannot begin more than 32 days ago" /
  "cannot exceed 32 days"); an incident older than that is gone from the CLI.
- **Without `--since`, the window is only the 30 minutes before `--until`** (or before
  now), and without `--limit`
  only 100 records come back (max 10000). A query that returns nothing or a suspiciously
  round count has usually hit one of these, not a quiet site. The JSON ends with a
  `summary` line whose `pagination.hasMore` says whether records were cut off, and
  whose `next` continues with `--next <cursor>`.
- **Parse `--json` with `2>/dev/null` and keep only lines starting with `{`.** The CLI
  prints its query context and next-page hints on stderr, and the Bash tool mixes
  stderr into what it shows; a non-JSON line turned up among the records on
  2026-12-04, though not in clean stdout on 2026-12-07.
- **A request record is stamped when the request arrived, and on a streaming route its
  `httpStatus` is the status sent first.** A page or route that timed out after
  streaming began reads `200` in `requests`, stamped up to 300 s before the runtime
  error that reports the timeout (seen 2026-12-07 on `/api/mcp`). So `httpStatus >= 500`
  misses those failures — look for them in `runtime` with `level:error`.
- **Browser-side auth calls Supabase directly and bypasses Vercel entirely.** Its
  failures surface as errors thrown inside the proxy/SSR page render (a GET page log),
  not as a failing API POST — so don't conclude "no error" because no POST failed.
- **Neither source carries timing** — no duration on a runtime or a request record — so
  the CLI alone cannot distinguish a cold start from a slow render. Per-invocation
  timing needs the dashboard (Observability → Traces, web only).
- `cacheResult` on `requests` (`HIT`/`MISS`) is genuinely useful — `MISS` on a public
  route confirms it isn't edge-cached.
- **Server render timing without the dashboard:** `curl -s -o /dev/null -w
  "ttfb=%{time_starttransfer}s total=%{time_total}s" <url>` measures pure server render.
  Hit it 3× back-to-back: request 1 vs 2/3 shows warm-vs-warmer. `X-Vercel-Cache` +
  `X-Vercel-Id` (region) come back in headers. Measured prod home 2026-05-31: warm
  ~175–200 ms total — steady-state server render is fast; a 4 s browser LCP on a hard
  initial load is a cold/initial artifact, not a per-request cost.
- The CLI's auth token lives in the standard Vercel CLI auth file under the user
  profile; the REST deployment-events endpoint returns empty for historical runtime
  logs — use the CLI instead.

## Supabase prod (NOT staging)

- Connection: the `remote-supabase` skill. Always confirm which project you are on before
  drawing conclusions — the plain `SUPABASE_*` keys point at staging.
- **`auth.audit_log_entries` is EMPTY on prod** (audit logging disabled). For
  sign-in/signup/session forensics query the `auth` schema directly: `auth.sessions`
  (sign-ins), `auth.users` (`created_at` / `last_sign_in_at`), `auth.refresh_tokens`
  (rotation / `revoked`). Cross-reference those timestamps against the Vercel error
  timestamps to confirm a theory.
- Supabase's own service-level logs live in Logflare analytics, reachable via the
  Management API with `SUPABASE_ACCESS_TOKEN` (in `.env.local`; see
  the `supabase-db-inspection` skill for what it can and cannot reach). In practice the
  DB-password psql path plus Vercel's `level:error` runtime logs already capture what
  is needed.

## General approach

Trust the log evidence over the nearest-matching doc — a plausible-sounding past bug
write-up can be a decoy. Pin down the incident time window first, pull the `runtime`
errors and the `requests` 5xx for it, follow an affected visitor through `requests`,
then corroborate against the `auth`-schema tables by matching timestamps to the second.
