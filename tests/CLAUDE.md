# Testing

Tests live here in four categories — `unit/`, `integration/`, `db/`, and `smoke/` — plus
two support dirs: `mocks/` (shared mock factories — add new mocks here rather than
duplicating across files) and `helpers/`. Two Vitest configs drive them:
`vitest.config.mts` (runs `unit/` + `integration/`, as two projects — see below) and
`vitest.config.db.mts` (node, runs `db/`).

**A fixture naming our own site uses the neutral origin in `mocks/site-origin.ts`, never
the production host**, and a test stubbing `NEXT_PUBLIC_SITE_URL` stubs it to that. The
real host is one env var's value and does change; a fixture restating it turns every
rename into a sweep through the suite. Only a test pinning a value the app really ships
names the real one.

## Classification

| Category | What goes here | Convention |
|---|---|---|
| **unit** | Pure functions, service classes with injected mock dependencies, mapping/transform logic | `.test.ts`, Vitest |
| **integration** | Route handlers (import real POST/PATCH/GET), proxy, auth flows — full request pipeline with mocked external deps | `.test.ts`, Vitest |
| **db** | RPCs, constraints, RLS policies against real Postgres | `.test.ts`, Vitest (`vitest.config.db.mts`) |
| **smoke** | Assertions on the HTTP responses of a served production build — headers, CSP — and on what that build contains | `.spec.ts`, Playwright |

`npm run test` runs `unit/` + `integration/`. `npm run test:smoke` runs Playwright. To
run a single file, use `npx vitest run <file>` — never `npm run test -- --run <file>`:
the npm script already carries `--run`, so the doubled flag is a vitest error ("Expected
a single value for option --run").

`npm run gates` runs only the `unit/` + `integration/` files whose import closure the
change touches, plus every file whose closure imports `fs`, `child_process`, a glob
library or one of the libraries the selector lists as opening the paths they are handed
— the sweeps that read the repo from disk always run. So code that hands a file path to
a library not on that list (`sharp(path)`, a TypeScript program) adds the library to the
selector's list in the same change: otherwise the selector sees an ordinary test and
skips it when the files it reads change.

## Node is the default environment; the DOM is opted into

Booting a jsdom realm is the single largest cost in this suite, and one environment for
all would pay it in every file — including the great majority, which never touch the DOM at all. So the
config splits `unit/` + `integration/` into two projects, and the rule for a new test is
one line: **write `.ts` unless the test renders, and it gets node.**

- **A `.tsx` test gets jsdom by extension.** Anything mounting React belongs in the
  component project, and there is nothing to declare.
- **A `.ts` test runs under node.** No `document`, no `window`, and Request, Response,
  FormData and File are the platform's own — which is what a route handler is actually
  handed.
- **A `.ts` test that genuinely needs the DOM says so**, with a
  `// @vitest-environment jsdom` docblock on the very first line and a comment under it
  naming what needs it. That is the whole mechanism — it overrides the project's
  environment for that file alone. Reach for it when a helper under test is handed real
  elements or reads `document`, not as a way to avoid finding out why a test fails.
- **Do not add `// @vitest-environment node`** — it is what the file already gets. The
  directive survives only where a comment beside it names a concrete way jsdom would
  break that file, because a future reader moving it to jsdom needs to know.

Both projects load `tests/setup.ts`, so the router mock, the browser Supabase mock and
the inert `ResizeObserver` are there either way.

**Both projects run isolated, on forks, on one pool — each of those is load-bearing.**
Isolated because un-isolated measured no faster once there is no jsdom realm to rebuild
per file (that is what it saves; the imports are re-run either way), and it would let a
shared module keep whatever mocks were live when an earlier file first loaded it, so a
later file's own mock could quietly fail to apply. Forks because a test's timezone pin
and the config's UTC default are both runtime assignments to `TZ`, which a child process
honours and a worker thread ignores — under threads neither takes effect. One pool
because Vitest sizes a pool per pool *type* and runs projects concurrently: two pool
types put two full-sized pools on the machine at once, which on a 4-vCPU runner doubled
the summed collect and test time and, with coverage on, timed out a component test that
passes on its own. A test that stubs env still hands it back (`vi.stubEnv` with
`vi.unstubAllEnvs()` in teardown, never a bare `process.env` assignment) — isolation
makes that hygiene rather than a load-bearing rule, and hygiene is cheaper to keep than
to restore.

**Every run's default zone is UTC, on every machine** — both Vitest configs, the DB
suite's included, set it, because UTC is what CI and the production servers run, so a
test leaning on its author's own zone fails locally rather than after a push. A test
about a viewer's zone pins one itself, stubbing `TZ` like any other env var: seeding
`TimezoneProvider` is not enough, since after mount the provider replaces its seed with
the runtime's zone.

## The rich-text editor stub

`mocks/rich-text-editor.tsx` stands in for the markdown editor, which is ProseMirror plus
a parser and a serialiser and is by a wide margin the heaviest thing a session-feed suite
loads. The surfaces that hold a note field pull it in through a dynamic import that a
test's module graph resolves whether or not the test ever opens one, so a suite rendering
a feed to check attendance marks or a send button pays for all of it to assert nothing
about it. Apply it with a factory naming the module:

```ts
vi.mock("@/components/ui/rich-text-editor", () => import("../../mocks/rich-text-editor"));
```

**It is only for a field the test treats as opaque.** The stub keeps the editor's props
as a field — accessible name, described-by, placeholder, seeded value, disabled state,
a change handler fed the field's text, and `role="textbox"` on the writing surface — and
keeps nothing of the markdown: no toolbar, no schema, no serialiser. A test that types
into a note and asserts on the markdown that comes out, or that exercises any editor
behaviour, keeps the real editor; against the stub it would be asserting on a textarea's
raw text. Tests of the editor itself never see it.

## The smoke check is a build gate first

The Build & Smoke CI job is the only place we build the app and serve it: its build step
runs first, then Playwright's config starts the production server on that build, so the
job fails if the build breaks or the server refuses to boot — and that gate is most of
its value. The assertions on top of it are the ones that can
only be made against a real response: the static security headers, and the per-request
CSP nonce the proxy generates (which is absent in dev, so nothing else can verify it) —
plus assertions on what the build output contains, such as dev-only code the build must
have dropped, which only this job has a production build to read.

**It uses Playwright's request fixture only — never a browser.** That is deliberate, and
it is what keeps the job cheap: no engine matrix, no device emulation, no browser
binaries to install in CI, no retries, because HTTP header assertions are deterministic.
A spec that reads the build's files needs no fixture at all.
A spec here that needs a `page` does not belong here.

**CI is where it runs.** The Build & Smoke job runs it on every push to every branch, so
to smoke-check a branch, push it and read that job. `npm run test:smoke` does not build:
a run by hand needs `npm run build` in the same checkout first, and the `PORT` environment
variable set to a free port when something already holds 3000. It never reuses a server already on the port, so a
held port stops the run rather than testing whatever app is listening there. A stale
`.next` from an earlier commit is served as it is.

A browser-driven suite asserting on marketing copy and unauthenticated redirects churns on
every copy edit while catching nothing. `TODO.md` holds the plan for a real browser suite against a local Supabase stack
— that would be a new category, not an addition to this one.

## DB tests need a real Postgres

DB tests hit a **real Postgres**, so one has to be pointed at them. CI is the authority:
every push builds a database from `migrations/` plus `supabase/seed.sql` and runs
`test:db` against it. Locally, `npm run test:db:local` does the same: it builds a
throwaway database of its own from this checkout's `migrations/` and `seed.sql` (about a
minute), hands vitest its URL and keys in the three variables CI's step sets, and removes
it when the run ends. It runs beside this checkout's stack, which it never touches —
the stack carries `supabase/rich-seed.sql`, against which the whole-table claims below
would fail. Extra arguments go through to vitest (`npm run test:db:local --
tests/db/chat-rpcs.test.ts`). A bare `npm run test:db` is the CI invocation and reaches
nothing on its own: `tests/db/setup.ts` fails fast when `SUPABASE_SERVICE_ROLE_KEY` is
unset.

**A rerun needs no reset.** The suite cleans up after itself: two full runs back to back
against one database both pass, and the database is left holding exactly `seed.sql`'s
rows.

Because they run against a real DB, they're also where the schema-side guarantees get
verified: the access-control catalog checks, and the zod RPC-result schemas from each
feature's `*.contracts.ts` parsed against live RPC output. See `supabase/CLAUDE.md` for
the migration workflow and the access-control rules these tests enforce.

### CI's database is not staging: it is the migrations *plus* the fixture layer

CI builds its database from `migrations/` and then loads `supabase/seed.sql` on top —
an arrangement that exists nowhere else. Staging carries the migrations' data without
the fixtures; CI carries both, side by side in the same tables. A DB test written and
hand-verified against staging can therefore fail its first CI run for reasons that are
not bugs:

- **Whole-table claims must survive the fixture rows.** A sweep asserting "every row of
  this kind has property X" meets seed.sql's deliberately-minimal fixture rows, which
  often lack exactly the property real seeded data guarantees. Scope the claim to the
  rows it is actually about, or exclude the fixture ids by name (`TEST_IDS`) so
  anything *else* violating it still fails.
- **"Surely unused" values must be impossible, not merely unlikely.** A test that
  needs a free key or an absent record cannot guess one from the real world — the real
  seeded data is in CI too, and it is full of surprises (one guess at an unused Finnish
  postal code turned out to be Santa Claus's). Construct values that cannot exist by
  shape: negative numbers for an upstream key that is always positive, letters where
  the data is all digits.

### DB test conventions

Shared helpers and constants live in `tests/db/`:

- `helpers.ts` — `createAdminTestClient()` (service-role, bypasses RLS, for
  setup/teardown and assertions) and `createAuthenticatedClient(email, password)` (signs
  in via Supabase Auth and returns a client that respects RLS; each call is a fresh
  client with no shared session). **Every request to the stack goes through these
  clients or `dbTestFetch` — never a bare `createClient` or `fetch`, which lint
  enforces**: they share one connection pool, which works around an undici bug that
  otherwise opens a fresh connection per request, leaving thousands of ports in
  TIME_WAIT over a run and slowing it.
- `product-helpers.ts` — product-specific seed/reset helpers: `createTestProduct()`,
  `createScheduleSlot()`, `deleteTestProducts()`, `resetFamilySubs()`.
- `constants.ts` — `TEST_IDS` (deterministic UUIDs matching `supabase/seed.sql`),
  `TEST_CREDENTIALS` (email/password per role), and `SEED` values (names that must match
  seed data).

The deterministic `TEST_IDS` (and the credentials/seed values) must stay in sync with
`supabase/seed.sql` — they're the same fixtures viewed from two sides.

**A DB test that asks the database once per generated case goes through the bounded
helper in `tests/helpers/` (four at a time), never a `Promise.all` over the whole list.**
Each in-flight call opens its own connection on a freshly built stack and queues for a
database session, so the test's time then measures the machine rather than the cases.

**A DB test takes any time the database judges, or any stamp it wrote that the test
checks, from `dbNow()` / `dbTime()` / `dbInterval()`, never from this process's clock**,
which lint enforces. A boundary case sits one second past the bound, on the side that
refuses, by the database's clock; a future deadline sits at least a minute out, more
than any test runs — never a margin for safety.

## Integration test conventions

Integration tests import route handlers directly and call them with mock `Request`
objects:

```typescript
vi.mock("@/lib/auth", () => ({ requireRole: (...args) => mockRequireRole(...args) }));
import { POST } from "@/app/api/path/route";
const response = await POST(createRequest({ ... }));
```

Mock `requireRole()` to return `{ user, profile, supabase }` for authenticated scenarios
or a `NextResponse` error for unauthorized. Mock Supabase clients
(`@/lib/supabase/admin`, `@/lib/supabase/server`) with `vi.mock()`. Route handlers that
import Next.js's `server-only` marker work because `vitest.config.mts` aliases it to a
stub in `tests/mocks/server-only.ts`.

A route that goes through `defineRoute` still runs the same role gate underneath, so
the same `requireRole` mock drives it. The per-route bar is the same as for any route:
unauthenticated, wrong role, bad input, happy path.

### The route posture registry

The integration suite carries a registry classifying every API route handler — auth
posture, body discipline, and the test that exercises it — beside the four checks that
consume it. **Adding an API route means adding its registry entry in the same change**,
or the build fails. Five things about maintaining it:

- **A posture that is not role-gated needs a written reason.** Reasons are the whole
  point: a deliberately public route and a route missing its gate look identical
  without one. Write the sentence you would want to read in a security review.
- **An api-key or oauth-bearer posture also names the primitive that performs its
  check**, and the checks assert the file really calls it — a reason alone cannot tell a
  route that authenticates from one whose only gate was deleted.
- **Warts are recorded, not excused.** A route standing off the shared primitive, a
  handler with no test, a body parsed without a schema — each has a slot in the
  registry. Recording one keeps it countable; hiding it is how it survives.
- **The untested list is a ratchet, and it is at zero.** The check asserts equality
  against an empty list rather than being deleted once it emptied, so a handler that
  ships with no test fails immediately instead of quietly starting a new backlog. Add
  the test, not an entry.
- **A recorded exception expires on its own.** The checks fail when a file that claims
  to stand off the primitive starts using it, so fixing the code forces the annotation
  to be deleted in the same change instead of rotting into a rubber stamp.

### The proxy suite and the route-group drift guard

The proxy's tests live here (`integration/proxy.test.ts`), and so do the tests for the
external ⇄ internal path normalizer they depend on — it is the proxy's own security
plumbing, and splitting the two would put the bypass cases a directory away from the
decisions they are about.

**Requests are built prefixed by default.** Every page URL carries its locale, so the
request helper applies a prefix itself and a bare-path helper sits beside it for
the redirect ladder's own cases — otherwise a hundred cases would each restate
a language they are not about. The helpers and the Supabase session mock live in
`mocks/proxy-session.ts`, shared with `integration/page-access.test.ts`, which drives
every page on disk through the proxy and holds the return target every bounce to an
auth step carries (`src/lib/navigation/CLAUDE.md`).

The suite also carries the **route-group drift guard**: it walks the `(public)` route
group on disk and asserts every page it finds passes the proxy unauthenticated, because
the group means nothing to the proxy's hand-maintained public-route list and the two
drift silently. Two things it does with the locale segment, both load-bearing:

- **The `[locale]` segment is not walked** — it is the parent the walk starts under, and
  substituting a sample value there would test a locale that does not exist.
- **Each page is asserted twice**: reachable under one real, *non-English* prefix with
  the slug that locale actually serves (the filesystem yields internal segments, and
  asserting a prefixed-but-untranslated URL would green-light a path no user ever hits —
  under English the two forms coincide and the bug would pass), and **redirecting rather
  than serving on its bare path**, which is the ladder's contract.

## Unit test setup

`tests/setup.ts` (loaded by both projects) globally mocks `next/navigation`, the app's
own wrapped navigation module (`@/i18n/navigation`) and the browser Supabase client
(`@/lib/supabase/client`), exposing `mockSupabaseClient` for assertions. Components and
hooks under test get a working router and Supabase client without per-test wiring.

**It also wraps next-intl's `NextIntlClientProvider` so a missing message throws.** A
component test hands the provider only the namespace files its tree reads
(`src/i18n/CLAUDE.md`), and a namespace left out then fails the test by name instead of
rendering a key the assertions may never look at. A test that mocks `next-intl` itself
replaces the wrapper along with the rest.

**It also installs the console guard** — the next section.

**The wrapped navigation mock is not optional decoration.** Components name routes
through that module, and its hooks read a routing context that a rendered component
has no locale to supply — without the mock every test rendering a link fails. The stub's
`Link` renders a real anchor with the pathname's dynamic segments filled in from
`params`, so `getByRole("link")` and `href` assertions work against it, and it
emits **no locale prefix**: a test asserting on a route is asserting about the route, not
about which language the reader is in. `useParams` is exported for the same reason the
picker reads it — a locale switch on a dynamic route needs the concrete values.

**Some files deliberately unmock both navigation modules** — the tests of what a page
tells crawlers (its metadata, its structured data, the sitemap, `llms.txt`). What they
are *about* is the locale-prefixed, translated URLs the real path builder produces, which
the stub flattens; and `next/navigation` has
to come with it, because next-intl reads a redirect helper off it while constructing the
wrapped APIs and the setup's partial mock does not carry one. Unmocking is the right move
only for a test whose subject is the URL building itself.

## Console output is asserted or it fails

**A unit or integration test writes nothing to the console that it does not assert.**
Every console call a test makes is recorded instead of printed, and a line still
unasserted when the test ends fails it, with the line in the failure. Output nobody reads buries the one line that matters, and
a convention of keeping it quiet decays where a failing test does not.

- **A test that drives a path which logs on purpose asserts the line** with
  `expectLogged()` from `helpers/console.ts`: the console method, and enough of the
  message to say which failure it was, since a route's tag alone also matches the wrong
  failure on that route. The line is part of what the path does, like its response.
- **Any other line is a defect, fixed at its cause**: an unmocked dependency, an
  unstubbed variable, a React `act()` or `key` warning, a bug. Never a spy, stub or
  filter that swallows it; lint refuses a spy or stub on the console in these suites.
- **A line every caller of a shared helper produces is asserted by that helper**, so a
  test sees only the lines its own case causes.
