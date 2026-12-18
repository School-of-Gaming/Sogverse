# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev              # Start dev server
npm run dev:stripe       # Start dev server + Stripe webhook listener
npm run build            # Production build
npm run lint             # ESLint
npm run lint:file -- <f> # ESLint on just these files, keeping the cache — a bare `npx eslint` deletes .eslintcache
npm run type-check       # TypeScript check (tsc --noEmit)
npm run gates            # All landing gates: lint + type-check + translations + the MCP picture uploader's build freshness + the tests the change can affect vs origin/dev (runs all, reports every failure; -- --all for every test, -- --list to see the selection)
npm run test             # Vitest unit tests
npm run test:ui          # Vitest with UI
npm run test:smoke       # Smoke check of this checkout's existing production build (headers/CSP) — CI runs it on every push; tests/CLAUDE.md
npm run load             # CPU use and the test runs in progress, by checkout — read before blaming a timeout on the test
npm run db -- generate   # Regenerate database.types.ts and supabase/schema/ from this checkout's migrations
npm run db               # The local database commands (up, park, down, reset, migrate, list) — supabase/CLAUDE.md
```

**When served output disagrees with the source, the `.next` cache is stale — delete it.**
It shows as type-check errors in routes that no longer exist, CSS or JS lagging a branch
switch, or a Turbopack panic on every page ("creating new process … 0xc0000142") after a dev
server died mid-write. Restarting the server does not clear it, and a stale and a fresh
build can serve the same chunk URL, so compare chunk contents against the source, never the
URL. To prove the source innocent first, compile `src/app/globals.css` standalone through
`postcss` with `@tailwindcss/postcss` from the repo root. Delete it from
PowerShell with `cmd /c rmdir /s /q .next`, which never follows a link: a build leaves junctions into
`node_modules` under `.next`, and a delete that follows one empties the real package.
After deleting, hard-reload the browser.

## Where the rules live

Rules live next to the code they govern, in nested `CLAUDE.md` files that load when that
code is opened — the Documentation section lists every one of them. Two are broad enough
to be worth naming up front. This file, the root, is the monorepo: commands, branching,
environment, the database tripwires, testing, code style and the documentation rules.

**`src/CLAUDE.md` — Sogverse the web app.** It auto-loads whenever a file under `src/` is
read or edited, and it holds everything about the app itself: the roles and their
dashboards, key conventions, the service layer pattern, the Supabase clients, auth,
redirects and origin safety, CSP, layout and scrolling, loading and disabled state, button
order, date and time, partner logos, locale versus spoken language, styling, authored rich text, the UI component reference and the
preview scenes. A nested file loads lazily, so the four app rules that fire *before* any
file is opened are carried here as one-line reminders, with the full rule in the app file:

- **A new API route** lives under `src/app/api/` and is classified in the integration
  suite's route posture registry — the Testing section below says how.
- **Admins are trusted**, including trusted to act only through the admin UI and the admin
  MCP tools: "an admin
  could reach an invalid state via the raw API" is not a defect worth building for, and a
  state the UI cannot produce fails loudly at the schema rather than corrupting silently.
- **Caller-supplied redirect targets** go through `resolveInternalPath()`, and any absolute
  URL built from an incoming request derives its origin from `getOrigin(request)` — never
  from `new URL(request.url).origin` or the raw `Host` header.
- **Any auth state change** — sign-in, sign-out, account switch — ends in a full-page
  navigation that unloads the document; `router.push()` is not enough.

**`packages/sog-ui/CLAUDE.md` — SOG-UI, the UI language package.** Every UI opinion belongs
to it, and it is the app's visual brand authority. Read it before any UI work: it does not
auto-load when working under `src/`. Sogverse follows it one construct at a time
(`packages/sog-ui/docs/adoption.md`); a construct not yet adopted is still governed by the
rule written in `src/CLAUDE.md`, and that rule leaves the app file with the adoption that
retires it.

**How School of Gaming writes is the `sog-brand-voice` skill**, the one source of truth for
copy in every language, from a button label to a newsletter.

## Branching

**Rule: branch off the latest `dev`, unless told otherwise.** `dev` is the
integration branch; `main` is the release branch and trails it by hundreds of
commits, so anything cut from `main` — or from a `dev` that hasn't been fetched —
starts life missing work it will later collide with. Fetch and fast-forward
first, then branch. This holds however the branch is created, including tooling
that offers to pick a base for you: the default is usually `origin/<default
branch>`, which is `main` here and is the wrong answer.

Branches are named `feat/<kebab-summary>`; feature work merges back into `dev`
with a real merge commit (`--no-ff`) whose subject reads `Merge the <thing> into
dev`. Releases go `dev` → `main` through the `/pr-dev-to-main` command, as a merge
commit; a hotfix branches off `main` and is merged back into `dev` afterwards
(`/hotfix-to-main`). **`dev` is never reset or force-pushed to `main`**: Vercel
deduplicates deployments by commit SHA, so `main`'s commit landing on `dev` can
build as a staging preview and skip the production deploy.

**Rule: `dev` is always safe to push, including commits on it that are not
yours.** A commit on `dev` means the work is ready for staging — that is what
committing there says. An unpushed commit on local `dev` is a push delayed for
convenience, because more was known to be arriving soon, never one held back for
safety. So a session landing its own work does not stop to ask about somebody
else's unpushed commit: when local `dev` and `origin/dev` have diverged, rebase
the local commits onto `origin/dev`, merge, and push the lot.

For work that wants its own worktree — the usual shape when several things are in
flight at once — `/worktree-flow` runs the whole lifecycle, from cutting the
branch to tearing the worktree down after the merge.

**Rule: a worktree lives under `.claude/worktrees/`, created by
`.claude/scripts/worktree-setup.ps1` — never a sibling directory.** It resolves
`node_modules` upward from the main checkout, so it needs no install of its own; a
sibling directory has nothing above it to resolve to and costs a full install.
`/worktree-flow` is one way to carry a piece of work through a worktree, used when
the owner asks for it; the location and the setup script apply either way. A branch
that already exists is set up with the script's `-Existing` switch.

## Documentation

System architecture lives in **colocated `CLAUDE.md` files** next to the code they describe. They auto-load when you (or a future session) work in that directory — no pointer needed here — and are owned like code: update them in the same change that touches their system. Current homes:

| System | Location |
|---|---|
| Sogverse the web app — cross-cutting app rules | `src/` |
| Layout & scrolling | `src/components/layout/` |
| Cookie consent, the Tag Manager container and what it is pushed, the server conversion reports, and where and for whom ad tracking runs | `src/components/consent/` |
| Game accounts (Minecraft, Roblox) | `src/components/game-account/` |
| Partner brand assets (Roblox, Lynx marks) | `src/assets/partners/` |
| Marketing photos and the home hero video — masters, encodes, the cache rule | `src/assets/marketing/` |
| Billing portal | `src/services/billing/` |
| Parent PIN | `src/services/pin/` |
| Gedu profiles, certification and the record check | `src/services/gedu/` |
| Session substitutions — absences, offers and the sub an admin seats | `src/services/session-substitution/` |
| Substitution notifications — the Discord DMs, the Slack message, the outbox and the operator setup | `src/lib/substitution-notifications/` |
| i18n | `src/i18n/` |
| Redirect targets and the return target — the page every sign-in and PIN unlock comes back to | `src/lib/navigation/` |
| Email templates | `src/lib/email-templates/` |
| Calendar invitations (the mailed `.ics`) | `src/lib/calendar-invitations/` |
| Supabase clients & paged list reads | `src/lib/supabase/` |
| Locations | `src/services/locations/` |
| Images — the purpose registry, the preview budget and the og:image renditions | `src/lib/images/` |
| Image catalogue — product pictures and Library covers | `src/services/catalogue-images/` |
| Library — articles, their working and published copies | `src/services/library/` |
| Landing pages — their sections, copies, slugs and pictures | `src/services/landing-pages/` |
| Spotlights — the admin notes appended to every parent's session report email | `src/services/spotlights/` |
| Testimonials — the store of real words from parents, gamers and gedus, the landing pages that quote them, and the arrangements every page lays them out in | `src/services/testimonials/` |
| Guides — the PDFs landing pages hand out to signed-in readers, their private bucket and who may download | `src/services/guides/` |
| Admin analytics — the Web Analytics figures and their consent scope, the hourly cache, how a path is matched | `src/services/admin-analytics/` |
| Admin business figures — paying families, revenue by Helsinki month, engagement, churn and gedu capacity, and what each counts | `src/services/admin-business/` |
| WhatsApp | `src/services/whatsapp/` |
| Klaviyo parent sync — the outboxes' drain, the public property, metric and list contract, the SV Seat custom object, the one consent send, deletion and the operator setup | `src/lib/klaviyo-sync/` |
| Session feeds — shared gedu/family machinery | `src/components/session-feed/` |
| Group workspace — shared gedu/admin group page body | `src/components/group-workspace/` |
| Municipality invoicing — the CFO's monthly invoice page and its Finvoice export | `src/components/admin/municipality-invoicing/` |
| Gedu invoicing — the month each gedu invoices us for, the admin's page and the gedu's own | `src/components/gedu-invoicing/` |
| Invoice customers — the Fennoa buyers a municipality club is invoiced to | `src/components/admin/invoice-customers/` |
| Holiday calendars — the breaks a club follows, their admin pages and the edit preview | `src/components/admin/holiday-calendars/` |
| Family product page (a family's club/camp/event page) | `src/components/family/product-page/` |
| Topic prep — the "Before the first session" guide | `src/components/topic-prep/` |
| Chat components | `src/components/chat/` |
| Voice — scheduled group rooms | `src/components/voice/` |
| Voice — instant rooms | `src/components/voice/instant/` |
| Discord bot | `src/app/api/discord/` |
| Slack app — the commands, Accept and the feedback form | `src/app/api/slack/` |
| Slack feedback — the form, the GitHub issue it files and the GitHub App's setup | `src/lib/slack-feedback/` |
| Partner API (Lynx Educate) | `src/app/api/partner/` |
| MCP server — AI apps acting as an admin, its OAuth gate and consent page | `src/lib/mcp/` |
| SOG-UI — the UI language package and its demo | `packages/sog-ui/` |
| Database / migrations | `supabase/` |
| Testing conventions | `tests/` |
| Operational scripts — policy and the output folder | `scripts/` |

- `docs/` holds the docs a human deliberately maintains and that don't map to one directory, organized by doc *type* — each subdirectory owns its rules in its own `CLAUDE.md`: `architecture/` (living cross-cutting systems and repo-wide topics), `investigations/` (researched, nothing decided), `plans/` (decided work being **parked** for a later session — never written for work starting now; **deleted** when the work lands), `records/` (frozen stories behind how something got the way it is), `feedback/` (outside input — things to consider, not to do). `docs/CLAUDE.md` carries the category map and house style; a doc fitting no category sits at `docs/` top level. When a topic is in neither a colocated `CLAUDE.md` nor `docs/`, treat the code as the source of truth.
- `AFTER-RELEASE.md`, beside `TODO.md`, holds the checks and follow-ups that can only happen once a feature has reached production, each naming a commit of that feature so the release commands can tell which release makes it possible. Like `TODO.md` it is never urgent, only not possible before the release; its additions need the owner's approval, as `TODO.md`'s do, and an item is deleted once done.
- `TODO.md` is the running list of cross-cutting work we know we want to come back to. Distinct from `docs/`. **When an item is fully done with nothing left to discuss, delete it — don't check it off (`[x]`).** `TODO.md` tracks open work, not a changelog; the record of what was done lives in git history and in the docs/code the work produced. Leave `[ ]`/`[x]` only for partially-done items where the checked sub-points still give context for the open ones. **Additions need the owner's explicit approval**: TODO.md is the owner's backlog — a statement of where the project's attention goes — so on finding something worth tracking, propose it with its justification and write it in only once approved. A mention in a work summary is not approval. (Items an approved plan or the owner's own instruction already names are fine.)

**Rule: Docs state their rules self-containedly — never cite a specific code symbol as an illustration.** A pointer like "see `getParticipationsForGamers` in `participations.service.ts`" rots silently: the function gets renamed, moved, or deleted, and the doc goes on citing something that no longer exists or no longer makes the point. Describe the *shape* of the code instead, so the rule stands on its own. Two things stay fair game: naming an API the rule mandates (a rule like "resolve redirect targets through `resolveInternalPath()`" *is* that name — it cannot be stated without it), and directory or module references used for navigation, which are stable.

**Rule: A doc states only what a reader would otherwise get wrong — omit what Claude does by default.** Every line of a `CLAUDE.md` is in context whenever its directory is, so a rule guarding against a direction nobody would take costs every session and plants the idea it guards against. Before writing a line, ask whether Claude would get it wrong without it. When a doc has to change what a session does, first find the line that produced the behaviour and change or delete it; a new line is for what no existing line covers. A line added beside the one it corrects leaves two instructions that disagree, and every session pays to read both. Don't point at what is already in context, such as a skill, whose description loads in every session.

**Rule: a rule states its reason, and is applied by its reason.** The session that wrote a rule knew what it was for; the next one has only the text. So every rule carries the why beside the what. Read a rule for what it protects: a case its words cover but its reason does not is outside it, and a case its reason covers is inside it even where the words miss. When the two part ways, act on the reason and say so in the same turn; where the rule guards something that cannot be undone, such as a production write or staging's schema, stop and ask first. A rule that gives no reason to judge by is raised with the owner when a case turns on it, because the text is then what needs fixing.

**Rule: a `CLAUDE.md`, skill, command or agent file holds two kinds of line, and they are written differently.** A *description* says what the code, system or procedure beside it does. It is true or false by checking, so it is kept current in the same change as the thing it describes. A *rule* says how a future session must work: a principle, a pattern, a "never". Nothing in the code makes it true, and it sets a precedent for every session after, so it is the owner's to decide. The label does not decide it: a line marked `Rule:` that states how the code beside it behaves is a description. Propose a rule's exact wording with its reason, and write it once the owner has read and approved it line by line. The same holds for changing what an existing rule asks, and for removing one. Correcting a fact inside a rule, such as a path or command that moved, is upkeep.

**Rule: Knowledge about this repo goes in a `CLAUDE.md` (or a doc or skill), never in local memory.** Local memory is not version-controlled and is lost between machines. It holds only three things: preferences that belong to the owner alone, quirks of the machine the session runs on, and personal data about real people, which never enters the repo.

## Environment Variables

All env vars are in `.env.local`. Keys for Supabase, Stripe, and Daily.co — including `SUPABASE_DB_PASSWORD` and `SUPABASE_PROJECT_REF`, which the Supabase CLI commands in `supabase/CLAUDE.md` read from there.

**Rule: whenever a variable or key comes up — added, changed, checked or only discussed — say where `.env.local.example` stands for it** (already listed, added on this branch, or not needed and why). That file is the repo's one tracked list of every variable it needs, so the owner reads its silence as a forgotten update.

## Database

Migrations in `supabase/migrations/`. The migration workflow, the same in a worktree as
on `dev` directly, lives in **`supabase/CLAUDE.md`**, together with `supabase/schema/`
(one file per object, generated alongside the types and committed by the branch that
changed it, never hand-edited), the "read current state from
`supabase/schema/`/`database.types.ts`, not migrations" rule, the generated-nullability fix
patterns, and the access-control rules; that file auto-loads when you work under
`supabase/`. The always-on tripwires:

- **Agents never write to prod on their own initiative, and never change staging's schema
  by hand** — a migration reaches staging only through CI. Staging's data, within the
  existing schema, is the agent's to change: it is the place to test and break things. The
  rule and what authorizes a production write are in `supabase/CLAUDE.md`.
- **`database.types.ts` is purely auto-generated — never hand-edit it.** Convenience
  aliases (`Profile`, `UserRole`, …) live in `src/types/index.ts`; after regenerating, add
  aliases for any new tables/enums.
- **A migration that adds/modifies functions or tables regenerates `database.types.ts`
  before committing, by the workflow in `supabase/CLAUDE.md`** — DB tests and type-check
  depend on the generated file matching the schema.
- **Every new object (table, view, sequence, function) needs an explicit `GRANT`** — no
  Data API access by default, not even for `service_role`. Grant per role. A function
  exposed to `authenticated`/`anon` additionally has to be **classified in the DB test
  suite's authorization spine** — role-gated (guard-first body + its permitted roles) or
  self-scoping (named to a scope test) — and a table that gains a write grant needs a
  write-IDOR case. The spine's completeness checks fail the build otherwise.
- **All new tables must enable RLS**, and **RLS INSERT/UPDATE policies must authorize
  both the actor AND the target** (checking only `column = auth.uid()` is an IDOR hole).
- **The many database functions are the design, not drift.** The browser reads the
  database directly, so a function is where a read crosses an access boundary and hands
  back a narrowed slice. When something is a function, what it returns, and why moving the
  logic into TypeScript was measured and turned down, are in `supabase/CLAUDE.md`
  ("Logic lives in database functions on purpose").

## Testing

Tests are in `tests/`, split into `unit/`, `integration/`, `db/`, and `smoke/`. The
classification rules and the per-category conventions (DB test helpers, integration-test
route-handler mocking, unit setup) live in **`tests/CLAUDE.md`** (auto-loads when you
work under `tests/`). Two things worth knowing from anywhere:

- **`npm run test` runs `unit/` + `integration/`** (node by default, jsdom for `.tsx`
  component tests — see `tests/CLAUDE.md`). DB tests need a real Postgres: CI is the
  authority on every push, and `npm run test:db:local` runs them against a throwaway
  database it builds and removes itself (`tests/CLAUDE.md` has the details).
- **Shared mock factories live in `tests/mocks/`** — add new mocks there rather than
  duplicating across files.
- **Build & Smoke is the only CI job that builds the app**, and `smoke/` asserts security headers
  and the per-request CSP against a served production build over plain HTTP, and that the
  build has dropped the dev-only code it must not contain. No browser
  is launched there; a test that needs one does not belong in that directory.
- **There are no flaky tests. A test that fails intermittently is a broken test and MUST
  be fixed.** Passing on a re-run or in isolation proves nothing about the ordering that
  failed; the intermittence is a real non-determinism (an effect racing an assertion, a
  mock shared across cases, a timer leaking from a neighbour) and the fix is its root
  cause, in the test or in the component — never a retry, a longer timeout, a skip, or a
  note that it is "unrelated to this branch". It is found by **reasoning about the code to
  a named cause**, and fixed on the branch that saw it fail, before that branch lands.
  Repeated runs are a last resort for testing one specific hypothesis, never the proof: a
  pass on repetition shows only that the race did not fire that time.
- **A timeout is a claim about speed, so first rule out a machine without capacity.**
  Several agents and sessions often test in parallel on one machine, and when they
  saturate it, correct tests miss their timeouts. Before treating a timeout as a defect,
  run `npm run load`: it reports CPU use and the test runs in progress, and where. If
  other runs have the machine saturated, the timeout says nothing about the test yet —
  don't re-run it in a loop, which only adds load; wait for capacity, or agree with the
  other agents and sessions who runs what, then re-run that one file once. A timeout that
  repeats on a machine with capacity is a real failure.
- **A new API route has to be classified in the integration suite's route posture
  registry** — its auth posture (with a written reason for anything that is not
  role-gated), how it takes its body, and the test that exercises it. The registry's
  completeness checks fail the build otherwise, and they also fail on an undeclared
  handler method, an unjustified service-role import, and a named test that does not
  exist or does not reference the route.

## Code Style

### Site copy is UK English; code and database identifiers are American English

**Rule: what a reader sees is spelled the British way, and what a developer types is
spelled the American way.** Strings in `messages/`, emails and every other user-facing
sentence take `-ise`, `-our` and `-re`; identifiers — tables, columns, enum values,
functions, types, variables, files, message *keys* — take the American spelling, because
that is what the surrounding language, libraries and tooling already speak. The two
halves may therefore name one thing with two different words, and that is the design
rather than a slip to tidy up: a rename that "fixes" a spelling has to say which half it
is changing, and changing one half never obliges the other.

### Lint must be clean — treat warnings as design signals

**Rule: `npm run lint` must produce zero errors and zero warnings.** Our lint config is strict on purpose. When lint flags a line, resist the urge to silence it with a one-line patch (a cast, a disable comment, a throwaway rename). Stop and ask: *why* is the linter unhappy? The flagged line is usually a symptom — the real problem is often a design issue one or two levels up (wrong type at the boundary, a function doing two things, state living in the wrong place, a missing abstraction). Fix the underlying cause so the warning goes away naturally.

**Rule: Suppressing a lint rule (`eslint-disable`, `// @ts-expect-error`, etc.) requires strong justification and an inline `--` description explaining it.** Suppression is a last resort, not a shortcut. Only suppress when you've concluded the rule genuinely does not apply to this specific case — and write *why* directly next to the disable comment in the form `// eslint-disable-next-line some-rule -- reason here`. "Lint was noisy" is not a justification. This is mechanically enforced by `@eslint-community/eslint-comments/require-description` — an undescribed disable will fail lint.

### Convert recurring bug classes to correctness-by-mechanism

**Rule: when the same class of bug keeps recurring on a surface — or a single instance would be expensive (money, auth, children's data) — and the rules for doing it right exist only as convention (docs, comments, review culture), and whether an element conforms can be decided without judgment, the fix is the *class*, not the instance: convert the surface to correctness-by-mechanism.** Four steps, in order:

1. **Enumerate the surface as a regeneration command** (a grep, a glob, a catalog query) — never a frozen list; snapshots drift, commands don't.
2. **Classify every element by intent, machine-readably** — annotations a test can consume. The classification answers one question: *what would a missing guard mean here — a bug, or the design?* An element that can't be classified is the first finding.
3. **Build the CI completeness check**: every element carries exactly one classification, and every classification names its verifier. This is the load-bearing step — allowlist growth is the failure mode of every allowlist design, and the completeness check is what polices it.
4. **Ship the primitive that makes conforming the cheapest path** — a guard function, a wrapper, a canonical template, giving step 3 a single greppable call site to require.

The first two without the last two is an audit, not a fix: prose decays, a failing test doesn't, and fixing instances leaves the class alive. Keep the scope to one surface and one bug class per pass. Four standing instances show the shape: DB grants + RLS presence (the access-control DB test), DB function bodies (the authorization spine — `docs/architecture/db-authorization.md`), the HTTP route layer (the posture registry — `docs/architecture/route-boundary.md`), and the readers of seats and of their group placements, each classified as meaning now, a session or the history (the seat and placement reader registries — `supabase/CLAUDE.md`).

A property that takes a reading, such as whether a sentence carries history or a name fits, belongs to a model, the session writing the change and the reviewer agent reading it: a test that approximates a reading with keywords flags what is fine and passes what is wrong.

### A flaw in the model is fixed in the model, not worked around

**Rule: when a problem traces back to a design that is wrong, change the design rather than
compensating for it.** The repo has one owner and no outside consumers, so no legacy caller,
migration window or sign-off forces us to build around a model we would not choose today.
A workaround — a second copy of a fact, a table that makes up for one that throws data
away, a special case at every reader — is paid by every future reader; a refactor is paid
once. Before writing one, ask whether the system would be designed this way from scratch.
If not, propose the refactor and name what it touches. How much code currently depends on
the old shape informs how the change is written, never whether it is made.

### A choice that doesn't matter goes to the simplest code, not the smallest diff

**Rule: when the owner rules that a behaviour doesn't matter and defers the choice on
complexity grounds, pick the outcome that is simplest for a first-time reader to
understand — not the one that is least work to reach from here.** The ruling says the
behaviour is not worth paying complexity for; the complexity it means is what every
future reader pays, and a diff is paid once. So the answer can be more change today:
two surfaces that order, name or shape the same thing differently make a reader stop
and ask whether the difference is deliberate, and aligning them is the simpler answer
even though leaving them alone is the smaller diff. Leaving the code as it stands is
right only when it already reads as the simplest version of itself.

### A state nothing can produce gets no code path

**Rule: before writing a fallback, an early return, a `catch` or a placeholder, name what
produces the state it handles — and check it, don't assume it.** Real producers are
concrete: a race or a concurrent write, an `ON DELETE SET NULL`, a third party or a
webhook arriving late, a browser bundle from before a deploy, another tab, input from a
person. If the schema (a `NOT NULL`, a CHECK, a trigger, a foreign key) or every caller
rules the state out, write no branch for it. When the type still insists, the type is
looser than the truth: tighten it where the value is built (`supabase/CLAUDE.md`,
"Generated nullability can lie"), or throw — never a fallback value, which turns a
broken invariant into plausible wrong output. A comment explaining that a branch is
unreachable describes the defect rather than justifying it. The check cuts both ways: a
comment calling a branch theoretical is a claim to verify before relying on it, because
deleting a branch something does produce is a bug.

### Derive state when it is read; a recurring job needs an airtight case

**Rule: instead of anything that runs on a clock — `pg_cron`, Vercel Cron, a scheduled
workflow — derive the state when it is read, or notice it when somebody looks.** A state a
job keeps in step with time is a second copy of the truth that can only lag behind it or be
wrong; a job fails with nobody there to see it; and it can neither be tested without faking
the clock nor run on a local stack or in CI. A derivation stores the instant and computes
the status from it — a product's status from its dates, sessions from the schedule. An
observation point acts at a funnelled set of places where somebody who cares arrives — a
lapsed seat offer is claimed when an admin or the family looks. The price of both is
latency while nobody looks, and that price is accepted because a state nobody looks at
harms nobody.

**A job is not banned, but it needs the owner's ruling on an airtight case:** something
left unobserved harms somebody, it cannot wait for the next person who looks, and no
derivation or observation point can deliver it. Make that case to the owner before building
one. A job the owner accepts says, where it is defined, why it has to be a job and how a run
that stops would be noticed.

### A comment or a doc says what is true now, and why

**Rule: a comment (in TypeScript, in SQL, or on a database object), a doc, or a string a
developer reads, such as a test title or a lint message, says what the thing does now and
why, written as if it had always been that way.** Its reader never saw the earlier version
or the conversation that replaced it, so every clause has to mean something to them. The reason is part of it: a choice that looks wrong and gives no
reason gets "fixed". Three things from the past stay out, because git history holds them
and the commit message is where what changed and why is told:

- **A migration number.** It names a file that records one day's change, and it rots: the
  numbered files are periodically squashed into a new baseline and the citation then
  points at nothing. A unit test sweeps the source tree, the schema dump and the seeds for
  five-digit migration citations and fails on any it finds.
- **Who decided, and when.** A decision holds until someone changes it, so neither tells
  the reader anything they can use.
- **The version before (history bleed).** A "not X", "rather than X" or "no longer" whose X exists only in
  the earlier version or the conversation is deleted, and X with it: naming it puts back
  into every later session the idea the change removed. A contrast stays when X is
  something the reader would otherwise assume, or will meet elsewhere in the code.

An observation keeps its date — a check against a live system, a measured figure, a third
party's deadline — because an observation ages and the date tells the reader how far to
trust it. A story worth keeping goes in a `docs/records/` entry. Cite a rule by the
`CLAUDE.md` that holds it.
