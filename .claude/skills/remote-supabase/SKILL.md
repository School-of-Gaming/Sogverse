---
name: remote-supabase
description: Connect to the remote staging or prod Supabase database with psql, or call its REST/Auth APIs from a script. Use before any query, inspection or hand write against a remote Sogverse database — host and credentials, which keys are staging and which prod, the read-only-session trap on writes, and why curl fails against REST/Auth.
---

# Remote Supabase via psql (staging and prod)

How to connect to the remote Supabase databases with psql. Several other skills build
on this one.

- Pooler host is `aws-1-eu-north-1.pooler.supabase.com` (NOT `aws-0` — aws-0 answers
  "tenant/user not found"). **Both** staging and prod live in North EU / Stockholm on
  `aws-1`.
- Port `6543`, user `postgres.<project-ref>`, db `postgres`. That port is the
  transaction-mode pooler, which refuses prepared statements: the Supabase CLI's
  `db push` (a dry run included) fails on it with `prepared statement … already exists`
  and works on the session-mode port `5432`, same host and user (seen 2026-09-22).
  `migration repair` runs fine on either.
- Use the `PGPASSWORD` env var (single `%` survives in single quotes), not a connection
  string (where `%` must be URL-encoded). Read the password from `.env.local` so it
  never lands in chat or shell history:
  `PGPASSWORD=$(grep '^SUPABASE_PROD_DB_PASSWORD=' .env.local | cut -d= -f2-)`.
- **On prod, a hand write happens only at the owner's explicit instruction**, through a
  procedure skill. **On staging, data within the existing schema is free to change**;
  what is never done by hand on either is a schema change, which reaches them only
  through CI. The rule and its reasons are in `supabase/CLAUDE.md`.
- **Writes: the session can open with `default_transaction_read_only = on`** (seen on
  staging 2026-08-18 — `cannot execute UPDATE in a read-only transaction`). Prefix write
  statements with `SET default_transaction_read_only = off;` and wrap them in an
  explicit `BEGIN READ WRITE; … COMMIT;`.
- **Two projects — pick deliberately.** Plain `SUPABASE_*` keys in `.env.local` =
  **staging** (`dbcozhkmfsczwgduizkg`). Prod is under `SUPABASE_PROD_DB_PASSWORD` /
  `SUPABASE_PROD_PROJECT_REF` (`yoqkelsopqsksqrkrorx`, project name `sogverse`).

  ```bash
  # staging (psql is on PATH — resolves to the scoop install in both PowerShell and Bash):
  PGPASSWORD='...' psql \
    -h aws-1-eu-north-1.pooler.supabase.com -p 6543 \
    -U postgres.dbcozhkmfsczwgduizkg -d postgres -f migration.sql
  # prod: same host/port, user postgres.yoqkelsopqsksqrkrorx, password from SUPABASE_PROD_DB_PASSWORD
  ```

- **The keys are new-format** (`sb_secret_…` / `sb_publishable_…`, both projects), not
  legacy JWTs. **Reach the REST and Auth APIs through `supabase-js`, not curl.** A
  hand-rolled call to `/rest/v1/` or `/auth/v1/` is rejected whatever header shape you
  try — `apikey` alone, `Authorization: Bearer` alone, or both — while the *same key*
  through `createClient(url, key)` authenticates first time. Don't read the rejection as
  a bad or revoked key and go hunting for a replacement; that is the trap, and it costs
  an hour. A one-off script under `scripts/` run with `npx tsx` is the cheap path.
  (Storage batch-delete over curl with `-H "apikey: $KEY"` worked 2026-08-19 and is not
  re-verified since; treat curl as fine for storage and wrong for REST/Auth.)
- **Read `sb-error-code` before theorising.** The gateway names the reason in that
  response header and distinguishes the cases that look identical from the status line:
  `UNAUTHORIZED_INVALID_API_KEY` is the wrong key for the project, whereas
  `UNAUTHORIZED_INVALID_API_KEY_TYPE` is a valid key rejected for how it was presented —
  the signature of the curl trap above. `sb-project-ref` on the same response confirms
  which project answered. The body is empty, so the headers are the only signal.
- For prod incident forensics (the `auth` schema tables, Vercel logs) see
  the `prod-incident-investigation` skill; for IO/perf/storage investigation see
  the `supabase-db-inspection` skill.
