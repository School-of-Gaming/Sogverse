# Database (Supabase / Postgres)

This directory holds everything that defines the database: `migrations/` (append-only
history), `schema/` (the current schema, one file per object), `seed.sql`, and
`config.toml`. The
generated TypeScript that mirrors the schema lives outside this dir at
`src/types/database.types.ts`, with convenience aliases in `src/types/index.ts` — they
move in lockstep with what's here.

## What an agent may write on staging and prod

**Rule: staging's schema changes only through CI's `db push` from `dev`; an agent never
applies a migration or any other schema change to staging by hand.** The migration history
is shared, and a hand-applied change breaks it for everyone, silently: two branches claim
the same version and the second is skipped without a word; a version recorded on staging
whose file lives on an unmerged branch makes `db push` refuse for everyone; a migration
applied before the code that needs it breaks staging for every other branch until that code
deploys.

**Data on staging, within the existing schema, is the agent's to change.** Staging is the
place to test and break things: an agent writes, edits and deletes rows there whenever the
work calls for it, and the same goes for staging's third-party accounts (Klaviyo, Stripe
test mode).

**Production is never written on an agent's own initiative.** One thing authorizes a
write there: **a procedure skill in `.claude/skills/`, run at the owner's explicit
instruction** — creating an admin account, correcting an email. The instruction is the
authorization; the skill is how the write is carried out safely.

## Current state lives in the generated files, not migrations

**Rule: To understand the current schema — or to copy any existing object's definition
into a new migration — read the committed generated files, not migrations.** Two of them
hold the live state, and between them they cover almost everything:

- **`src/types/database.types.ts` + `src/types/index.ts`** — table/column/function
  *shapes* (types, signatures, enums).
- **`supabase/schema/`** — the things the type generator can't see: function bodies, RLS
  policies, triggers, grants, constraints. One file per object:
  `tables/<table>.sql` (the table with its indexes, constraints, policies, triggers,
  grants and comments), `views/<view>.sql` (the view with its grants and comments),
  `functions/<function>.sql` (definition, grants, comment — an overload gets a suffixed
  file), `types/enums-and-types.sql`, `misc/schema.sql` for the schema's own block
  and default privileges, and `outside-public/` for everything a dump of `public`
  cannot reach (below).

Both are written by `npm run db -- generate` from a database built out of *this
checkout's* `migrations/`, never reconstructed by hand, and both are committed by the
branch that changed them — so they describe the branch you are on, including its own
unmerged work. CI generates both the same way and fails when a committed file differs.

**A file per object is what turns two branches editing one object into a git conflict**,
raised when the later branch syncs with `dev` — including an edit racing a drop — rather
than a silent last-writer-wins. Wherever git conflicted in a generated file, or the
regenerated output differs from what git merged: never hand-edit it. Take the regenerated
output, then read both sides' changes to that object and confirm each survives in it.

**Why they are generated from `migrations/` and not dumped from a hosted database.**
**Staging is shared and mutable**: migrations land there from branches that have not
merged, so a dump taken at any moment is the union of everyone's in-flight work — a
schema which exists nowhere, and an agent reading it will write code against columns that
are not on `dev` or in production. Staging also carries known cosmetic drift, deliberately
left alone: a reformatted function body, comments stripped from a few others, two
`COMMENT ON` statements belonging to no migration, and a column dropped and re-added so
its ordinal moved. None of it behavioural, and the ordinal cannot be corrected without
rebuilding the table.

Generating from `migrations/` has one boundary of its own: the files cannot record
anything a migration did not do, so an object created outside one is absent rather than
wrong. What they deliberately do *not* answer is whether a hosted database matches — they
are a statement about `migrations/`, not about any live system, and there is no standing
check for that, on purpose. A migration that asserts its own end state catches a
divergence at the moment it runs, which is both earlier and more specific than a periodic
dump diff, and behavioural drift shows up as tests passing on staging and failing against
production. If a hosted database ever does drift, `pg_dump --schema public` against it and
compare the object you care about with its file under `supabase/schema/`; that is a
debugging step, not something worth running on a timer.

Migrations are append-only history — a later one can supersede
an earlier one (drop a constraint, rewrite a function, relax a rule), which is exactly
why eyeballing them for current state goes wrong. So when a migration must drop and
recreate an object — e.g. a function, to repoint it at a changed type — copy its body
from its file under `supabase/schema/functions/`, never from the migration that first
defined it; that copy may already be superseded.

**The same staleness trap applies to *conventions*, not just object bodies.** When you
need a template for how to author a new migration — grant boilerplate, `SECURITY
DEFINER` + `SET search_path` headers, header-comment style, ordering-key stamping — model
it on the **newest** migrations, never an arbitrary or early one. Conventions
have evolved and old migrations preserve the superseded version: explicit per-role
`GRANT`s replaced blanket/auto-expose grants, `clock_timestamp()` replaced `now()` for
cross-transaction ordering keys, and `SET search_path TO ''` is the current default. The
*rules* are written out in this file (grants, RLS, nullability, `now()` vs
`clock_timestamp()` below); the newest migrations are their freshest worked examples.
The baseline migration is a dump of a database, not authored SQL — it is the starting
state, never a model for a new migration. Pattern-matching on an old migration is how a dead convention
gets revived — when in doubt, the rule in this file wins over any example in
`migrations/`.

**Important:** `database.types.ts` is purely auto-generated — **never** hand-edit it,
even as a shortcut when a hosted database hasn't been updated yet: regenerate it with
`npm run db -- generate`. After regenerating, check whether new tables or enums need
aliases added to `src/types/index.ts`.

### Objects that live outside `public` (`supabase/schema/outside-public/`)

The bulk of `supabase/schema/` is a dump of the `public` schema, which cannot see
anything a migration created elsewhere. Those objects are read out of the catalog by the
same `generate` command and land in `supabase/schema/outside-public/`, one file per
class — read them as you read the rest of the directory:

| File | What it holds |
|---|---|
| `extensions.sql` | every installed extension, its schema and version |
| `auth-users-triggers.sql` | triggers on `auth.users` — none: a profile is written only by the create functions |
| `storage-objects-policies.sql` | the RLS policies on `storage.objects` |
| `storage-buckets.sql` | the storage buckets |
| `cron-jobs.sql` | the scheduled pg_cron jobs |
| `realtime-publication.sql` | the tables in the `supabase_realtime` publication |

Buckets and cron jobs are **rows**, in `storage.buckets` and `cron.job` — no dump of any
schema carries them, so those two files render the rows as the statements that would put
them back.

**These files list everything the catalog holds, the platform's objects as well as
ours.** Nothing can tell an extension a migration installed from one the image was born
with, and guessing is what kept this content out of the directory in the first place. So
a CLI version bump moves these files, and that is exactly when they should move.

## CLI version

**Rule: always invoke the CLI as `npx supabase` — never a bare/global `supabase`.** The
CLI is a pinned exact devDependency, and CI pins the same version
(`SUPABASE_CLI_VERSION` in the workflow); the two move together in one commit, and the
lint job checks they match.
The pin is load-bearing twice over: local-stack security semantics changed at v2.106.0
(no more auto-granted Data API privileges — the fail-closed regime the access-control
tests assume), and `gen types` / dump output formats drift across versions, so an
unpinned CLI turns every regeneration into spurious diffs. A globally installed
`supabase` on the machine may be any version; `npx` resolves the devDependency and makes
it irrelevant.

**Rule: the pin moves on purpose, as its own small branch, a few times a year — never
as a stray version change.** A bump changes the images every local stack runs and can
change the generated files, so the branch does five things: moves both pins, re-reads
`[api].auto_expose_new_tables = false` in `config.toml` against the new version's own
default (the CLI's flipped to `true` in 2.116; the lint job asserts our pin is still
there), runs `npm run db -- generate` and reads the diff of the generated files as a
change under review, updates the `postgres-meta` tag the CI workflow pre-pulls (read
it off that `generate`'s output: the image its `gen types` step pulls), and prunes the
old images in the distro with `docker image prune -a` — each bump otherwise leaves the
previous set, about 6 GB, that nothing runs. The distro's virtual disk does not shrink
when they go; compacting it needs the distro stopped, which is a by-hand step at a
moment nothing else runs there.

## Linking (first time only)

Linking is for the operator commands that address the hosted project by ref — `npx
supabase migration list --linked`, `migration repair` when a squash rewrites the history,
and `supabase inspect` in the database-inspection skill. Nothing in the migration
workflow below needs it: `generate` builds in a shadow workdir, so a linked checkout's
`.temp/` pins never reach it.

```bash
npx supabase link --project-ref "$(grep '^SUPABASE_PROJECT_REF=' .env.local | cut -d= -f2-)"
# Enter the password from SUPABASE_DB_PASSWORD in .env.local when prompted.
```

`SUPABASE_DB_PASSWORD` and `SUPABASE_PROJECT_REF` are in `.env.local`, alongside the
Supabase/Stripe/Daily.co keys.

## Migration workflow

**Rule: a migration that adds or modifies functions or tables is committed together with
the regenerated types.** DB tests and type-check depend on `database.types.ts` matching
the schema, so a migration committed on its own leaves tests referencing functions the
generated types do not have.

The workflow is the same in a worktree as on `dev` directly. The steps (run via the Bash
tool):

1. Create the file with `npx supabase migration new <descriptive_name>`, which writes
   `migrations/<YYYYMMDDHHMMSS>_<descriptive_name>.sql`, and write the SQL into it. The
   timestamp is restamped when the branch lands, so nothing may key on it — the
   descriptive half is the stable name.
2. Regenerate:
   ```bash
   npm run db -- generate
   ```
   It builds a database from *this checkout's* `migrations/` inside the WSL distro,
   writes `src/types/database.types.ts` and `supabase/schema/` from it, and removes the
   database again. It needs Docker in the distro and takes about a minute; nothing else
   in the repo is touched.

   **`--schema public` is load-bearing, not decoration**, and the script passes it.
   Without a schema named, the CLI asks the database for every schema its Data API
   exposes and the generated file gains a block for each — `graphql_public` is the one
   that shows up. Naming the schema makes the output depend only on `migrations/`, which
   is what lets the comparison below mean anything. If the app ever genuinely needs a
   second schema, add it there explicitly rather than dropping the flag.
3. Check `src/types/index.ts` — add convenience aliases for any new tables/enums.
4. Commit the migration, both regenerated things and the tests together.

### CI compares the committed generated files against `migrations/`

CI's database job generates `database.types.ts` and `supabase/schema/` from `migrations/`
with the same command, fails the build when a committed file differs — printing the diff
— and uploads what it generated as the artifacts `database-types-from-migrations` and
`schema-from-migrations` on every run, pass or fail. **When local output and CI's
disagree, CI's is the authority**: it is built from the branch's migrations alone, with
nothing of this machine in the path.

**A red comparison is triaged in this order**, on a branch or on `dev`:

1. **Regenerate locally and compare again.** The committed file was stale or hand-edited,
   and the regenerated one is the fix.
2. **Where git merged or conflicted in a generated file, inspect before committing
   anything — never hand-edit it.** Take the regenerated output, then read both sides'
   changes to the object in question and confirm each survives in it — most often a
   schema file, where both sides rewrote one function body. When both survive,
   commit the regenerated file; when one is missing, write the migration that combines
   them, and regenerate. This holds on `dev` as much as on a branch: committing
   regenerated output unread accepts the last writer and turns the build green over a lost
   change.
3. **Where local output still differs from CI's for an object nobody changed**, the two
   generators have drifted — usually the CLI pin moved. Commit CI's artifact and fix the
   script.

**When the local database will not start**, push the branch and take CI's output instead:
the run's page on GitHub lists both under Artifacts, or
`gh run download <run-id> -n database-types-from-migrations` and `-n
schema-from-migrations` fetch them (`gh run list --branch <branch>` finds the run). The
first holds `database.types.ts` — copy it to `src/types/database.types.ts`; the second
holds the object tree — replace `supabase/schema/` with it.

### A branch carrying migrations lands synced

**Rule: before merging into `dev`, merge `origin/dev` into the branch, restamp the
branch's own migrations to now with `node scripts/restamp-migrations.mjs`, regenerate,
and require the output to equal the working tree — then merge `--no-ff`.** Landing is
serialised through one human, so the stamp taken at landing is the branch's queue
position and two branches can never claim one version. The regenerate is what proves the
merged migrations and the committed types agree; a difference in an object both sides
touched is the conflict case above. `/worktree-flow` Phase 5 has the commands.

A push to `dev` that adds a migration sorting below one `dev` already had fails the
`migration-order` job — the gate for work committed straight onto `dev`, which opens no
PR. Staging's `db push` should have refused the file, for the same reason prod's would,
so confirm that before touching it: `npx supabase migration list --linked` is a read. If
the version is not in staging's history, rename the file to a fresh timestamp in a
follow-up commit, which is the one case a landed migration file is renamed. If staging
did apply it, renaming would leave staging recording a version no file carries — a
reconciliation, run as a procedure skill at the owner's instruction.

### Landing on `dev` applies the migrations to staging

CI runs `db push` against the staging project on every push to `dev`, without waiting for
the test jobs, so staging's schema trails the code that landed with it by about a minute.
Nothing is run by hand.

**A failed push is fixed forward.** Each migration is its own transaction, so staging
keeps the ones that ran before the failure and `dev`'s run stays red until a new migration
corrects it — never by editing staging, which leaves its history disagreeing with the
files on `dev`.

Good to know, not a fault: a feature branch's preview, when one is deployed by hand,
runs against staging's database, and staging only ever holds `dev`'s migrations. A
branch that adds one therefore previews its new code on the old schema, and the parts that need the
migration break there until the branch lands. Look at those parts on the worktree's own
stack instead.

### Never amend a landed migration

**Rule: once a migration has landed on `dev` it is never edited — every change ships as a
NEW migration, and the only thing a landed file ever suffers is the `migration-order`
rename above. A migration that has not landed is still yours: fix the file in
place rather than stacking a fix-up on it.** The CLI tracks applied migrations by version, so an edited
file that a database has already applied gets "Remote database is up to date" and its
new statements **never execute there** — only a fresh-from-`migrations/` build ever runs
them. That silently turns "I added an assertion" into "I added an assertion that has
never executed anywhere"; if the addition is assertion-only, a wrong assertion can even
pass CI vacuously. Accepted costs: fix-up migrations in history, and a replacement
function's assertion block must deliberately re-assert the invariants of the migration it
supersedes (re-derive them; a hand-copy dropped a clause once). psql remains the right
tool for *checking* staging state. A local stack that has already applied the file you
edited is the same trap on a smaller scale, and `npm run db -- reset` is its answer.

A branch's unlanded migrations are drafts, so before it merges they are consolidated: one
file per concept, not one per edit and not one per branch, where the test is whether a
later reader would want to find the change on its own. A fix-up to an earlier migration on
the same branch is folded into it. The files are ordered by dependency, so a migration
never works around a type or table that a later file on the same branch creates.

## A schema-changing worktree runs its own stack

**A migration that has to be looked at in the UI gets a local Supabase stack; a migration
with nothing to look at needs only `generate`.** `npm run db` with no argument prints what
every command does — the things its usage text does not say:

- **`up` rewrites exactly three `.env.local` values** — the project URL, the anon key and
  the service-role key — keeping the originals aside for `down` to put back. Everything
  else in the file stays as it was, `SUPABASE_PROJECT_REF` and `SUPABASE_DB_PASSWORD`
  included, so the `--linked` CLI commands, psql and the procedure skills in that worktree
  go on meaning staging. The stack is what the *app* reads and nothing more. Restart the
  dev server after `up`, or it keeps the old values.
- **Lifecycle:** a stack is parked whenever its dev server is not running (`park` frees
  the memory and keeps the data), and it goes `down` when the feature lands or its
  worktree is torn down — `/worktree-flow` Phase 5's teardown script runs `down` for you.
  If `down` never ran and the worktree is gone, the main checkout's `.env.local` is where
  the three original values are recovered from. A `git merge origin/dev` that brings
  migrations with it wants `reset`, not `migrate`: `migrate` applies them on top of what
  the stack already has, where every other database replays them underneath. While any
  stack is running, a terminal window titled "Sogverse local database (WSL)" stays open:
  it is what keeps WSL up, and closing it lets WSL shut down with every stack inside, so
  minimise it rather than close it.
- **Memory:** about 660 MB settled, in a distro capped at 12 GB and shared with everything
  else running on this machine. Two stacks are comfortable, three tight; `list` shows them
  all with their memory.
- **A stack carries `supabase/rich-seed.sql` and never `seed.sql`.** They serve different
  readers: `seed.sql` is the DB tests' fixture set and the rich seed is a catalogue for a
  human to look at, so a stack is created with the CLI's seed switched off. Its accounts
  are the rich seed's alone: families and educators
  around three meant to be signed in as — `admin@example.com`, `parent@example.com`
  (parent PIN 1111) and `gedu@example.com` — and every account it creates is on the
  password `password`. Each id is generated rather than written
  out, because the avatar identicon derives its pattern from the id's bytes and a
  hand-written one draws a face nobody will ever see in production. The trimmed service
  set has no mail catcher, so nothing emailed can be read on a stack; the seeded accounts
  are the way in. One club, the Minecraft Bedrock Club, has its session in progress for
  about three hours after the stack is built, so a real voice room can be opened locally
  by all three; later than that, `reset` makes it live again.
- **The rich seed's products carry pictures, and they are not in the SQL.** A
  `catalogue_images` row names a storage object by the sha256 of its bytes, so the bytes
  have to be uploaded first: `scripts/local-db/rich-images.sh` uploads
  `supabase/seed-images/` to each file's purpose's bucket with the service-role key and
  then writes the catalogue rows and the `products.image_id` links under the admin's
  claims, which is the split the real upload route makes. `up` and `reset` run it after
  the seed. A file is named for a `product_topic` value, so which picture a product gets
  follows its topic; a topic with no file fails the step by name rather than leaving a
  stack with holes in it. A file named `library-<category>.jpg` is a Library cover
  instead, uploaded to the `library-covers` bucket (JPEG only, like every upload) and
  linked to both copies of every seeded article in that category; the one live article
  in a category with no file is how the stack shows a live article with no cover. The
  same step uploads every seeded team profile's photo to the path the seed saved it
  under, from `supabase/seed-images/team/<email local part>.jpg`; a profile with no file
  fails the step by name, and `scripts/local-db/team-photos.mjs` redraws the files.
- **Google sign-in works on a stack whose checkout's `.env.local` carries
  `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`** —
  a Google Cloud OAuth client of your own; its consent screen can stay in testing mode,
  with your account as a test user. `up` switches the provider on when both are there,
  and prints the redirect URI the client needs. A stack's ports are chosen at its first
  start — the first free block in 20000–23999 — and kept for its life, so the URI holds
  across `park`, `up` and `reset`; a new stack, including one built again after `down`,
  can land on other ports and then needs its URI added. Without both, the provider stays
  off.
  `config.toml` keeps `enabled = false` on purpose: CI and `db push` read it with nothing
  set. A stack picks the setting up only when its containers are created, so `park` and
  `up` after changing the two lines. The redirect allow-list is different: it lives in
  the stack's copy of `config.toml`, taken when the stack was created, so a stack older
  than a change to that list needs `down` and `up` to see it.
- **The DB tests never run on the stack.** `npm run test:db:local` builds a throwaway
  database of `migrations/` and `seed.sql` beside it, runs `tests/db/` against it and
  removes it — `tests/CLAUDE.md`, "DB tests need a real Postgres". It needs no stack, and
  one that is up keeps serving its preview throughout; the run holds about as much of the
  distro's memory as a stack while it lasts.

## Generated nullability can lie

**Rule: Verify generated nullability matches what the SQL actually guarantees.**
PostgreSQL has two ways to make a "nullable" column non-null in practice that the type
generator can't see: RPC `RETURNS TABLE` columns produced by an INNER JOIN (the
generator infers from the base column type alone, missing that the JOIN forbids null),
and CHECK constraints that encode conditional invariants like "column X is NOT NULL
whenever predicate P holds." Both are real, enforced guarantees, and both leave the
generated type nullable everywhere. After pushing and regenerating, check the affected
types in `database.types.ts` — the compiler trusts the column/function signature, not
the query or the constraint.

**Fix pattern — pick by where the truth lives** (lint forbids the cast; these are what
you reach for instead):

- **`.rpc()` returns (wrong nullability or `Json`):** parse the result through a zod
  schema in the feature's `*.contracts.ts`, written from the function body in
  `supabase/schema/functions/`; the call site's declared return type checks the schema's
  output, and the db tests parse real RPC output through the same schema in CI. If the
  JOIN is ever relaxed, the parse fails loudly — unlike the old `Omit`+intersection alias
  casts this replaced, which went silently stale.
- **CHECK-tightened columns:** a type-guard helper (`(row): row is Tightened` whose body
  really checks the predicate) adjacent to the row alias in `src/types/index.ts`, doc
  comment naming the source constraint. Type predicates are trusted, not verified — keep
  the body a literal transcription of the CHECK.
- **Embedded `.from().select()` joins:** PostgREST joins are type-inferable — define the
  query in a standalone builder and derive the row type via
  `QueryData<ReturnType<typeof builder>>[number]` (import `QueryData` from
  `@supabase/supabase-js`). `!inner` makes a NOT-NULL-FK embed non-nullable. A
  hand-written row shape + cast throws away protection the generator already gives you.
  (Where a *test* must admit a value the generated type forbids — e.g. RLS nulling an
  embed — widen with a plain type annotation derived from `QueryData`, never a cast.)

**Two more guarantees no TypeScript type carries**, and each one invites a fallback that
lint cannot see:

- **A text column whose CHECK forbids empty** (a length floor, `length(trim(x)) > 0`)
  arrives as plain `string`, so `x || "Unknown"` type-checks and reads as prudent. It is
  dead code. Use the value as it is; a placeholder for it is copy, and message keys,
  that nothing can ever show.
- **A helper over a set the database keeps non-empty** (a parent row that a create
  function and a delete trigger guarantee at least one child for) tends to return
  `T | null` for the empty case, and every caller then grows `?.x ?? ""`. Give the
  guaranteed callers a variant that returns `T` and throws on empty; the nullable one
  stays only for callers that really can hold an empty set, such as a form for an item
  not yet saved.

## Access control: every object is GRANTed and RLS-protected

**Rule: Migrations must explicitly `GRANT` every object they create — new tables, views,
sequences, and functions have no Data API access by default, not even for
`service_role`.** This holds identically in every environment: fresh local stacks since
CLI v2.106.0, and hosted DBs since a migration revoked the legacy auto-expose default
privileges (ahead of Supabase's 2026-10-30 platform flip) after an earlier one backfilled
explicit grants for everything older. That revoke stands at the top of the baseline
schema migration, ahead of every object it creates: a fresh database is born with the
legacy defaults, and a schema dump can only add a grant, never take one back. Grant
deliberately per role —
`GRANT EXECUTE ... TO authenticated` for browser-called RPCs, `TO service_role` for
admin-client-called ones — and classify any function exposed to `authenticated`/`anon`
in the DB test suite's authorization spine (see below). A forgotten grant fails closed as
`permission denied` in CI's DB tests; never "fix" that with blanket `ON ALL TABLES`
grants or by re-adding auto-expose `ALTER DEFAULT PRIVILEGES` — the failure is the
feature. The `REVOKE EXECUTE ... FROM PUBLIC` boilerplate is **not** historical — it is
load-bearing: a created (or drop/recreated) function comes back `PUBLIC`-executable
(observed on staging when a drop/recreate cycle briefly left service-role-only paid-seat
writers callable by `anon` until re-revoked), so a migration
that creates or recreates a function must pair its per-role `GRANT`s with an explicit
`REVOKE EXECUTE ... FROM PUBLIC`.
Extra care with `SECURITY DEFINER` functions: they bypass RLS, so granting one broadly
is a privilege escalation vector.

**Rule: All new tables must enable RLS.** Add
`ALTER TABLE ... ENABLE ROW LEVEL SECURITY` and appropriate policies.

**Rule: All new views must be declared `WITH (security_invoker = true)`, and a view
readable by `authenticated`/`anon` must additionally be classified in the DB test
suite's authorization spine.** A view has no RLS of its own; the flag is what makes the
*caller's* policies on the underlying tables decide its rows. Without it the view runs
with its owner's rights — and the owner holds `BYPASSRLS` — so it returns every row to
every caller, which is a data leak that looks from the application exactly like a
feature that works. Two checks enforce this and both fail the build: the access-control
test sweeps every public view for the flag (the direct analogue of its every-table-has-RLS
sweep), and the spine requires each exposed view to name a scope test proving two
different callers each get only what their own policies allow. Self-scoping is the only
classification a view can hold — there is no body to gate, so "role-gated" does not
apply. Write the flag in exactly that spelling: the check reads `reloptions` as stored
text, so `security_invoker = on` is reported as an offender. Exposure is measured per
*column*, so a view reachable only through a `GRANT SELECT(col)` still has to be
classified — that is a grant PostgREST answers reads against, and measuring at table
level would let one through unnamed.

**Rule: materialized views are banned outright in `public`.** This is not the
`security_invoker` rule applied to a second object class — it is a ban, because a matview
has no safe form. The option is not valid on one (there is no query left to re-run as the
caller), it cannot carry RLS, and its contents were computed under the role that
refreshed it — which holds `BYPASSRLS`, so what is stored is already every row of
everything it selected from, with no predicate left anywhere to narrow it. Granting one
to `authenticated` therefore publishes the underlying tables wholesale through the Data
API, and nothing the application does can walk that back. CI enforces it: the
access-control test fails on any relation of kind `materialized view` in `public`, and so
does the migration that widened the catalog helper to see them. If a rollup is genuinely
too expensive to compute per read, the answer is an ordinary table maintained by triggers
— RLS-capable, indexable, and cheap to reason about — not a matview with a grant on it.

**Rule: RLS INSERT/UPDATE policies must authorize both the actor AND the target.**
Checking only `column = auth.uid()` is insufficient — also verify the user is authorized
to reference the target entity (prevents IDOR).

**Rule: an exposed function's *body* is verified, not just its grant.** The DB test
suite's **authorization spine** (`docs/architecture/db-authorization.md` §3.4) queries the
PostgreSQL catalogs and requires every function reachable by `authenticated` to be one of
two things, with nothing escaping both:

- **Role-gated** — a `plpgsql` body whose *first statement* is a guard primitive
  (`PERFORM public.assert_admin();` / `assert_role(…)` / `assert_self(…)`, all raising
  ERRCODE `42501`), annotated with the roles it permits. The spine then signs in as every
  other role, calls it with all-NULL arguments, and requires the forbidden error — and
  signs in as a permitted role and requires anything *but* it, so a permissive annotation
  cannot pass vacuously.
- **Self-scoping** — every read and write keyed to `auth.uid()`, no guard by design,
  named to a scope test that proves it cannot answer about anyone else. `LANGUAGE sql`
  functions have no first statement, so they can only ever be this.

**Views are held to the same requirement in their own registry**, with the difference
that self-scoping is the only classification available to one — see the views rule above
for what to write and which two checks enforce it.

Alongside it: no exposed function may be `STRICT` (a `STRICT` function skips its body on
NULL input, so its guard would never run); no privilege-bearing column may be reachable by
an `UPDATE` grant, at table or column level; and every table `authenticated` can UPDATE or
DELETE needs a write-IDOR case proving a wrong user's statement affects zero rows. RLS
coverage (every table has it), the `security_invoker` sweep over every view, and the
table-level write-grant allowlist live in the access-control test. (DB tests run against a real Postgres in CI — see `tests/CLAUDE.md`.)

## Logic lives in database functions on purpose

**The browser reads the database directly.** A service's read methods run in the browser,
against the Data API, with the signed-in user's token; only a write that needs a server
secret goes through an API route. No trusted server stands between an untrusted client and
the data, so the database is the only place a read can be authorized. That is the standard
Supabase shape, and everything in this section follows from it. It is why there are many
functions, and it is not drift to be corrected.

**Rule: what the caller's grants and RLS already admit is a plain query in the service
layer, never a function.** A function that only re-selects rows a policy would have
returned anyway adds a migration to every change and protects nothing.

**Rule: a `SECURITY DEFINER` function exists to cross an access boundary and hand back
less than the tables behind it, and its comment names which boundary.** There are three:

- **Rows the caller has no policy for, narrowed to the caller's own scope**: a gedu
  reading the families on their own roster, a family reading a first name out of a staff
  profile, anyone reading the staff tables that carry no `authenticated` grant at all.
- **An aggregate over rows the caller must never see**: a waitlist position, a seat
  count. No policy can express these; the answer is a count of other people's rows.
- **A write to a grant-locked table, or one that has to lock or be atomic across
  tables**: the write models in `docs/architecture/db-authorization.md`.

**A function is a data-minimisation device, so never widen RLS to retire one.** A policy
that admits the same rows publishes the raw table, every column of it, to that role's
browser through the Data API. That is a wider exposure than the function ever was, and
most of these tables hold children's data.

**Rule: a read function returns the whole of what its caller may see in that scope, as
stable entity-shaped data, and the page shaping happens in TypeScript.** "The whole" means
every field of the already-narrowed entities, not only the fields today's page renders;
the boundary the function enforces does not move. A function that returns exactly one
page's JSON turns each new UI field into a migration, and replacing a function body is the
one schema change two branches cannot merge: the last writer silently wins. This applies
when a function is next touched. It is not a sweep.

**Rule: a function reading content written per locale returns every version, and never
picks the reader's.** The pick happens in the app through `resolveTranslation()`, so
there is one answer everywhere (`src/i18n/CLAUDE.md`, "Content written per locale"); a
pick in SQL would be a second picker that drifts. The order of the versions it returns
does not matter.

**Moving this logic into TypeScript over a direct Postgres connection does not fit, and
the measurements are in `docs/records/logic-in-database-evaluation-2026-09.md`.** A
connection running as the signed-in user can take over only the reads RLS already admits,
which was 5 of the 21 the app calls; every other read would need either wider RLS (above)
or a privileged server connection, a second authorization regime in TypeScript beside the
spine, and each browser read re-routed through a server route. Reopen it only on a new
fact, such as reads no longer being browser-direct, not on the observation that there are
a lot of functions.

## A seat is a period; once started, it ends and is not deleted

**Rule: a participant's place on a product is four tables, and the seat and its placements
are periods, `[started_at, ended_at)`, that end and stay once started — so every read says
whether it means now, a session, or the history.**

- An **enrollment** is one participant on one product, ever: what a family's My SOG card
  and the family product page are about. Leaving and rejoining adds a seat to the same
  enrollment, never a second one. Whether it is live is derived from its seats, never
  stored. Its card shows while it holds a seat, and once it holds none only if its
  participant was seated at a session: the computed field `was_seated_at_a_session`, true
  when a placement of one of its seats is on the register of a session that has started
  and was not cancelled or a holiday — so a place given up, removed or demoted before its
  first session leaves no card.
- A **seat** is a period within an enrollment, and who pays for it is on the seat. A seat
  never changes product: a club switch or a move ends it and starts one on the target
  product's enrollment. Its subscription, payments and leaving feedback name the seat. On
  a product that sells seats by session — a trial; the shape is `sells_seats_by_session()`,
  twinned by the app's seat-shape map — a seat is one date: it carries `session_date` and
  holds that date's product-local day, from its start, or from the moment it is written
  when that is on the day itself, to its end. It is the one seat whose end is set when it
  starts. Whether it can still be booked, cancelled or removed asks its session — the
  plan's row for the date — never the seat's own instants: it is cancelled (deleted)
  until the session starts, holds a gamer's next booking or place in line up until the
  session ends, and is left to end with its day after that — unless the gamer books or
  waits for another date first, which ends it then, so a gamer holds at most one seat
  that holds its place and never one beside a place in line. Booking a date closes when
  its session ends, or when its day does if the session runs past midnight
  (`dated_booking_closes_at()`). A dated seat is never switched or moved to
  another product; an admin moves it only to another date of its product, or
  demotes it into the line of a date they name.
  **A product that sells seats by session has exactly one group**, created with it and
  never added to or removed. Its sessions, not groups, are how its gamers are divided,
  so its admin page shows a sessions board instead of a groups panel; the group still
  carries the gedu staffing, the voice room and the group page, and every dated seat
  starts placed in it. No group management on such a product is intentional, not a
  gap: the database refuses any other count at commit, whoever writes, and the group
  editor refuses adding or deleting one there by name.
- A **placement** is a period of one seat in one group of its product. A regroup ends one
  placement and starts the next at one instant, the next running to the seat's end; one that
  has not started yet is replaced instead, having no history, and one written to run to its
  seat's end has that end brought forward — the one way an end moves. A seat's end ends its
  placement at the same instant. A held seat with no placement holding a place is in the
  unassigned inbox.
- A **pause** is a period of one seat during which its participant is paused: a parent
  paused the club subscription in Stripe's customer portal. Only the Stripe webhook
  writes it, through `sync_seat_pause()`, from what Stripe says of the subscription
  now; a seat's end ends it. The seat stays held and still counts toward capacity —
  pauses are no part of the seat predicates or the count. Two questions read it: paused
  now, `is_seat_paused()` — started and not ended, which the room asks; and paused at a
  session, `seat_paused_throughout()` — one pause covering the whole session, which the
  register asks. While a pause has not ended its planned resume (`resumes_at`) bounds it
  only while still ahead: one that passed means the resumption payment failed, and every
  session from then on is paused until the pause ends. "Passed" allows a grace,
  `seat_pause_resume_grace()`, because an on-time resume reaches us only once Stripe has
  charged and the webhook has run, after the planned instant. That effective end depends on the
  database's clock, so it is stated once, `seat_pause_effective_end()`, and handed to the
  client as each pause's `until` rather than rebuilt in TypeScript. A pause scheduled ahead is a row
  whose start is still to come, and one removed before it starts is deleted, having no
  history. Who is shown what follows who thinks in payments: a parent sees "paused",
  with the first session back, `seat_first_session_back_at()` — the first running
  session of the seat's group after the pause starts that the pause does not cover, none
  while it has no planned resume, or once that and its grace have passed — and never a
  billing date; the child sees themselves "away"; an educator and an admin see a planned
  absence on the session cards, the child named as not coming on each session ahead the
  pause covers; and an admin sees the pause itself, its return and a failed restart
  payment, on the admin user page, on the status chip of the club in the gamer's places.
  No roster and no gamer chip says anything of a pause. So no educator's document carries
  a pause except as each placement's `pauses` (with its `until`, the planned resume while
  it is ahead), from which the client rebuilds the registers and who is not coming. A
  pause past both and not ended is a payment problem, `is_seat_pause_overdue()`, derived
  when read and shown to the family and to an admin, never to an educator.
- A **waitlist entry** is a place in line and holds no seat. A demote ends the seat and
  files an entry; a promotion or an accepted offer deletes the entry and starts a seat. On
  a product selling seats by session an entry waits for one date (`session_date`), which
  never moves — an admin moving a place to another date's line deletes it and files a
  new one at the back, and an admin's promotion may book it onto another date — and is
  ranked in that date's line; once the date can no longer be booked — booking it has
  closed, the plan no longer holds it, or its group has cancelled it — it is **dead**, read so by
  `waitlist_entry_is_open()` (in TypeScript the computed field `is_open`), and the
  participant's next join, booking or enrolment deletes it. Each reader of
  `waitlist_entries` is classified in `tests/helpers/waitlist-reader-registry.ts`, and an
  `open` reader carries that mark.

Every period records who started and ended it (NULL when the system acted) and why, as one
enum per end with one value per writer; a writer names its `started_at`, since there is no
default. A period's start never moves and its end is set once, except that an end still to
come may be brought forward to the writer's `now()` — a regroup, or an admin removing a
gamer from a dated session under way; no two seats of one enrollment, nor two placements of
one seat, overlap, and a placement lies within its seat.

**Two seat predicates, because a writer under the product lock cannot ask about now.**
`is_live_seat()` — started and not yet ended, both at `now()` — is what a reader asks
when it means a seat under way this instant: who may join a game server now, the places a
partner sees. `is_held_seat()` — not ended by the clock when asked, started or not — is
what capacity and every gate a writer checks under the product lock ask, and what a reader
asks when it means holding a seat on the product: who staffs it, the parent's Klaviyo
profile. A dated seat is written at booking with its day ahead, so only
the held reading counts it from then; a club's starts when it is written, so for a
club the two are one set. `now()` is the transaction's start, which predates the lock, and writers date a
seat's start and end with their own `now()`, so to a writer that queued, a seat another
writer started meanwhile is not yet live and yet holds its place, and a seat another writer
ended meanwhile ends after its `now()`. So the held predicate asks nothing of the start and
reads the end against `clock_timestamp()`, which is past every end a committed writer or
this transaction stamped; read against `now()`, that ended seat would still hold its place,
and a paid booking would be confirmed as a duplicate. Never `ended_at IS NULL` alone, since
a period may start or end at an instant still to come. **Capacity is held seats
overlapping the new seat's period**, through `count_held_seats()`: every held seat overlaps
a club's open-ended one, and only one date's seats overlap a dated seat's day. **No count of
seats is stored**: one would be right only until an end passed by the clock with nobody
writing, so a count is derived when read, and what a live view subscribes to is a per-product
change stamp the seat and waitlist triggers write. **A TypeScript read never decides either against its own clock**: a seat's
instants are the database's `now()`, and the app's clock runs apart from it, so a seat
ended a moment ago would still read as held. It selects or filters on the seat's computed
fields `is_live` and `is_held`, which ask the two predicates on the database's clock.

**Now and at a session are different questions, each with one helper.** In the group now is
`group_members_now()` (and the inbox `unplaced_seats_now()`): a placement holding its place,
`is_held_placement()` — not ended by the clock, **whether it has started or is still to
start** — of a seat holding its place. A dated seat and its placement are its booked day,
written at booking with both ends ahead, so asking for a started placement would leave a
gamer out of their group, their card and their gedu's reach until the day began; a club's
start at booking, so for a club the two readings are one set. A gamer is on a session's
register when a placement of theirs in the group **overlaps** the session —
`group_placements_during()` asked with `group_session_starts_at()` and
`group_session_ends_at()`, less a seat a pause covers for the whole of it — because a
gamer who arrives late or leaves early still attended. The overlap alone, paused or not,
is the group's membership over the session, `group_members_during()`, which the register
narrows; the session report mail asks it rather than the register, because the report goes
to every family in the group, not to those who came. That is deliberately not the gedu rule below, the period holding the session's
start, because a gedu runs the session and must be there when it starts. Neither is
restated inline, in SQL or in TypeScript, where one helper twins the overlap. The feedback
left on a session asks the register's rule of the session's voice window, five minutes
either side, so a child keeps the feedback of a session they were on after their seat has
ended. A session's voice room and its chat ask `session_room_placements()` of that window:
the register less any placement someone ended before now and any seat paused now, so an
admin removing a gamer, or a pause starting, cuts them off at once, while a dated seat whose day ended inside the window — a session
running past midnight — keeps the room to the window's close, and a booked one is in from
the lead-in.

Each reader of seats or subscriptions, and each reader of placements — a function, view or
policy in `schema/`, or a read under `src/` — is classified in
`tests/helpers/seat-reader-registry.ts` or `tests/helpers/placement-reader-registry.ts` by
what it means (now, at a session, the history, one row by id, or a writer), and a unit test
fails on one that is missing, on an entry whose read is gone, and on a now or at-session
read that does not carry its class's mark: a call to its helper, or in TypeScript the
computed field selected or filtered on — `is_held_placement()` for a placement now,
`is_live` or `is_held` for a seat now,
`was_seated_at_a_session` for at a session. Each reader of pauses is classified the same
way in `tests/helpers/pause-reader-registry.ts`, its marks `is_seat_paused()` for now and
`seat_paused_throughout()` or the register for at a session; a TypeScript read cannot
mark itself now, since it would decide on its own clock, so one that means paused now
selects the seat's computed field `pause_state` — paused now, overdue, and the start and
first session back of the seat's pause not ended, under way or scheduled ahead — which
answers an admin and is NULL for anyone else.

**Who deletes what.** A seat is deleted by erasure, `erase_enrollments()`, which takes
the enrollment and everything under it, and otherwise only a dated seat whose session has
not started by the deleting writer's `now()`: a booking cancelled before its session, which
held no place anybody was taught in, so `end_seat` deletes the seat and its placement and
the booking records the cancellation (`cancelled_at`, `cancelled_by`); a move of a dated
seat to another date (`admin_move_dated_seat`) or a demotion into a date's line deletes it
the same way but leaves its booking uncancelled, since the seat on the new date or the
place in line carries it. A trigger refuses
every other deletion, the cascade from a product or a profile included. A placement goes with its seat or its group, which
leaves a deleted group's live members unassigned. A pause goes with its seat, and is
otherwise deleted only before it starts. A waitlist entry is deleted when it
leaves the line — left, declined, promoted, accepted, removed, moved to another date's
line, the waitlist turned off, or,
dead, given way to its participant's next join or seat — and its history goes with it. A payment that named a seat keeps its product.

## An assignment ends; it is not deleted

**Rule: a gedu's assignment to a group (a `gedu_group_assignments` row) is a period,
`[started_at, ended_at)`, and taking the gedu off the group ends it — so every read of the
table says whether it means the gedus on the group now or the gedus at a session.** A read
that never asks treats a gedu who left as one still teaching, and a read that asks only
about now hands a past session to whoever holds the group today. Now is `ended_at IS NULL`.
At a session means the period holding that session's start instant, through
`group_assignments_at()` asked at `group_session_starts_at()` — the one containment rule
and the one start rule, never restated inline. Adding a gedu again starts a new row and
the gap belongs to neither; a role change ends one period and starts the next, so a past
session keeps the role it was taught in. Each period records who started and ended it and
why — assigned or unassigned, or a role change. A period's start never moves and its end is set
once; one gedu's periods on a product never overlap, and only one of them is current. A
writer names `started_at` (there is no default), and `apply_group_changes` stamps every
period of a batch with one `clock_timestamp()`. A period is never backdated: a gedu added
after some of a group's sessions ran is neither staffed on nor paid for any of them (owner
ruling, 2026-11-24) — admins assign before the first session. Each reader — a function, view or policy
in `schema/`, or a read under `src/` — is classified in
`tests/helpers/assignment-reader-registry.ts`, and a unit test fails on one that is
missing and on an entry whose read is gone. A row is deleted only with its group or
product, or for erasure.

## `now()` is frozen at transaction start

**Rule: When a timestamp is an ordering/sequence key compared across concurrent
transactions, stamp it with `clock_timestamp()`, not `now()`.** `now()` is
`transaction_timestamp()` — fixed at transaction start and identical for every statement
in that transaction. Transactions serialized on a row lock (e.g. the seat writers'
product-gate lock) still have independent start times, so `now()` stamps can tie or
invert relative to lock-acquisition order: two concurrent `join_waitlist` calls each
derived waitlist rank 1 this way. `clock_timestamp()` reads the wall clock at the
statement — run under the lock it executes after the prior transaction committed, so
stamps follow real serialization order (keep an `id` tiebreaker for sub-tick ties).
`now()` stays correct for deadlines and defaults where cross-row ordering doesn't matter,
and for a seat's `started_at`, which `is_live_seat()` compares with `now()` so the seat is
live inside the transaction that started it.
