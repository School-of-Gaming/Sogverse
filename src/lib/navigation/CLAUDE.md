# Navigation: redirect targets and the return target

**`internal-path.ts` resolves a caller-supplied redirect target to a path on our own
site.** `resolveInternalPath()` parses the candidate against a fixed sentinel origin and
refuses one that leaves it (`//host`, `/\host`, an absolute URL, a smuggled tab). It also
re-reads the path it would return and refuses one that does not read back as itself on
the same origin: a dot segment or a backslash can resolve to a path opening with `//`
(`/.//host`, `/a/..//host`, `/./\host`), which a browser or `new URL(path, request.url)`
reads as a host.

**`return-target.ts` carries the page a visitor was on through every auth step** —
sign-in by password or Google, provider sign-up, registration and the parent-PIN unlock.
A target is the raw, locale-prefixed path and query the visitor asked for, travelling in
the `redirect` query parameter. Account recovery by email — a forgotten password or PIN —
is not an auth step and carries no target: it ends at the sign-in page, because the
emailed link is often opened later or on another device, and what the reader expects
from it is their account back, not the page they set out for.

- **The proxy builds it from the request, for every page**, and every bounce it makes to
  login or to the unlock page carries it. A request for an auth step carries on the target
  it already holds rather than naming the step. The same target is stamped on the request
  for `redirectToSignIn()` (`return-target.server.ts`), the bounce a server page makes
  when it finds no session, since a server component cannot read its own URL.
- **`readReturnTarget()` reads one** from a query string, a posted form or a page's
  `searchParams`, and resolves it through the module's one resolver. The resolver refuses
  what `resolveInternalPath()` refuses, a path matching no page, an auth step, a target
  whose own query carries a target, and one over the length cap; anything else comes back
  as the URL parser normalises it, with dot segments resolved (`/fi/login/../parent` is
  `/fi/parent`, and is judged as that page) and its locale, slug and query kept. A
  parameter given more than once reads as none, in every form.
- **Every auth step ends in a full-page navigation to the target**, and the proxy then
  decides whether another step stands in the way, so no step chains to another: sign-in
  lands on the target, the proxy sends a locked parent from it to the unlock page with the
  same target, and the unlock lands on it.
- **A sign-in lands where the role can use it.** The function that judges a sign-in's
  target counts as no target the role's own dashboard root, so a parent bounced off
  `/parent` still meets the profile picker, and a page under another role's dashboard
  prefix, which the proxy would only send the role away from — a parent signing in from a
  gamer's club link lands on the picker, where that gamer's page is reached from. The
  proxy judges the target a signed-in visitor brings to a sign-in page the same way;
  without a usable one it sends them to their dashboard. A sign-in page is matched
  exactly, so a path beneath one or only beginning with its name is not one.

**A link or a redirect to an auth step is built by `authStepHref()` or `authStepUrl()`,
or is `redirectToSignIn()`, and each takes the target it carries — `null` where it
deliberately carries none.** The steps' paths are written only in `auth-steps.ts` (and
the routing map, where every page's path is a key). The route constants do not carry them, so the
compiler refuses a link built from a route constant; and an ESLint rule refuses the path
written as a string anywhere else under `src/` — a literal, a JSX attribute or any piece
of a template, with or without a trailing slash, a query or a fragment after it. The config reads the rule's list out of
`auth-steps.ts` with the TypeScript parser, so a new step is banned with no second edit,
and it fails to load if that file stops being an object of string literals. Its unit test
runs every step's path through the rule. `AUTH_STEP_PAGES` names a step's page for a use
that sends nobody there — a list of pages, a page's own metadata, an analytics page path.
What neither check reaches: a link built from `AUTH_STEP_PAGES`, a path assembled from
pieces that are not each a step's path, a locale-prefixed path written out (`/fi/login`),
and code outside `src/`.

**Rule: a page that needs a signed-in visitor leaves the bounce to the proxy, or calls `redirectToSignIn()` where a server page must check for itself; a sign-in step reads its return target with `readReturnTarget()`.** The proxy and `redirectToSignIn()` are what know the page the visitor asked for, and `readReturnTarget()` is the only reader that checks a target stays on our own site, so a page's own bounce loses the target and a hand-read parameter skips that check.

**`tests/integration/page-access.test.ts` holds the proxy's bounces for every page; the
return leg is held by the sign-in forms' and the callback's own tests.** It reads every
`page.tsx` under `src/app/[locale]/` off disk, fills each template's dynamic segments
with a sample id, and requests it in Finnish with a probe query through the proxy, in
every session the proxy bounces: signed out, as a locked parent, and with a session whose
role cannot be read. Every outcome must be one the session names: the page served, or a
bounce to the session's auth step carrying the exact address requested, which the
resolver must hand back unchanged. Off an auth step's own page the bounce carries none,
and a locked parent on a sign-in page is sent on to the dashboard. Anything else fails
with its template. It never says which pages are public or whose they are, and it checks
that some page met each named outcome, so the names say what the proxy does and it cannot
pass over no pages.
