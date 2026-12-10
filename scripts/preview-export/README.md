# scripts/preview-export

> "It works well if I need to see a lot of versions of a page with a given
> account and it would be too many steps to do it manually. It's not only for
> checking copy but also a UI layout."

Walk a list of pages across locales and widths — each signed in as the viewer it
names (admin, parent, gamer or gedu), or signed out as a first-time visitor — and
photograph each one **the way the device shows it**: the viewport at that
device's size, scrolled so the section that matters is in view, with the menu or
sheet open when that is the point. **One PNG per capture.** The list of pages is
the input — a *preset* — so a second review is a second preset, not a second
script.

What the owner looks at is one screenshot per image, sent one at a time: never a
sheet that tiles captures, never a full-page capture. The Slack sheet the tool
used to build by default (one tall JPEG per group) is still here, behind
`--composite`, for when a review is posted to Slack.

## Running it

```bash
node scripts/preview-export/export.mjs --preset product-pages --base http://localhost:3021
node scripts/preview-export/export.mjs --preset product-pages --locales en,fi --viewports mobile
node scripts/preview-export/export.mjs --preset product-pages --before-after http://localhost:3005 http://localhost:3021
node scripts/preview-export/export.mjs --preset public-pages --base https://sog.gg --composite
node scripts/preview-export/export.mjs --pages ./my-pages.mjs --only family--sessions
node scripts/preview-export/export.mjs --selftest   # no app, no login
```

| Flag | |
|---|---|
| `--preset <name>` | A module under `presets/`. Default `topic-copy`. |
| `--pages <path>` | A module of the same shape, for a list nobody wants to commit. |
| `--base <url>` | Default `http://localhost:3005`. Loopback only when the preset signs in — see the guard. |
| `--before-after <a> <b>` | Shoot every capture on server `a` (before) and server `b` (after) and join each pair. Not with `--base` or `--composite`. |
| `--composite` | Also build the Slack sheets, one JPEG per group. |
| `--out <dir>` | Default `scripts/output/preview-export/<preset>-<date>/`. |
| `--locales` | Default `en,fi,sv,fr`; a code with no catalogue under `messages/` is refused. (Klingon, `tlh`, is our easter-egg locale, not one a review covers.) |
| `--viewports` | `desktop` (1440×900), `mobile` (360×800, captioned "phone"), or both (the default). |
| `--only <slug,…>` | Just these entries. |
| `--stack local` | Only when the server cannot say what it runs against — see "Which accounts". |
| `--selftest` | Runs the whole tool against stand-in pages on 127.0.0.1 and checks what it made. |

## What a run writes

One folder — dated, and suffixed `-2`, `-3` if that folder already exists, so a
rerun never overwrites pictures someone is reviewing:

- `NN-<slug>--<locale>--<viewport>.png` — **the deliverable**, one per capture:
  the screen under a caption strip that carries its caption, because the owner
  reads the PNGs in a viewer that shows one image at a time, where a caption kept
  only in a message or an index is lost. The screen's pixels are untouched, at
  full size, directly below the strip. `NN` is the capture's place in run order —
  group, then entry, then locale, then viewport — zero-padded, so a directory
  listing is run order.
- `raw/NN-….png` — the same screen bare, with no strip, for whoever wants it.
- `index.json` — `[{ file, caption }]` in run order. The caption is one line:
  the entry's label (or slug) · locale · device, e.g.
  `Family product page — sessions · fi · phone`. It is the text in the strip.
- `index.html` — the same captures in a column, for reading the run back. Its
  header says which server and whether the run was signed in or out.
- With `--composite` only: `NN-<group>.jpg`, one sheet per group, built from the
  bare screens in `raw/` — the sheet labels its pictures itself.
- With `--before-after` only: each PNG is the pair joined side by side, its
  caption ending "(before / after)", and the bare halves sit in `raw/` as
  `NN-…--before.png` and `NN-…--after.png`.

**The caption strip** is the app's lifted surface colour, sized in CSS pixels
times the capture's device scale factor, so it reads the same on a phone capture
as on a desktop one: one line of caption is 38 CSS px of strip. A caption too
long for the width **wraps** onto another line, by word (and inside a word too
long for a line), and the strip grows; it is never ellipsized, because the end
of a caption — the locale and the device — is the part a reader needs. Pango
lays the text out through sharp, so the wrap is measured rather than guessed.

The summary printed at the end lists the files in order with their captions,
then any capture that failed and why. The run exits non-zero if any failed.

## Presets

| Preset | Signed | What it shoots |
|---|---|---|
| `product-pages` | in, local stack | A parent's family product page scrolled to its sessions feed (en, fi, both widths), and the admin product page with the participant picker open (en, desktop). |
| `topic-copy` | in | Every topic's About card and "Before the first session" guide, on the admin preview scenes, as whole pages for a Slack sheet. |
| `public-pages` | out | Home, About and the shop: per page, the first screen with the cookie banner up, the first screen after "Reject all", and the whole page for a Slack sheet. |

## Writing a preset

```js
export default {
  title, description,
  signedOut,              // optional; true = a first-time visitor, never signed in
  viewer,                 // optional; the viewer of every entry naming none
  locales,                // optional; the locales of every entry naming none
  groups: [{ label, entries: [{
    slug,                 // unique; names the PNG
    label,                // the caption's first part (default: the slug)
    route,                // "/parent" or (locale) => "/…"
                          //   the /{locale}/ prefix is added for you
    capture,              // "viewport" (default) | "page" (the whole document)
    waitFor,              // optional CSS selector, waited for leniently first
    banner,               // signed out only: "rejected" (default) | "up"
    viewer,               // signed in only: "admin" (default) | "parent" | "gedu"
                          //   | "gamer" (the parent's first) | "gamer:<first name>"
    viewports,            // optional, e.g. ["desktop"]; narrows --viewports
    locales,              // optional, e.g. ["en"]; narrows --locales
    steps,                // optional; see below
    focus,                // optional target; see below
  }] }],
};
```

A route is the internal path. A public page's translated slug (`/fi/kauppa`) is
reached by the proxy's own redirect from `/fi/shop`, so a preset never keeps a
copy of the pathnames map. A page whose path needs a generated id (the rich
seed's ids are all generated) is reached by starting on a page with a fixed path
and clicking through to it — `product-pages` does this for both of its entries.

**`viewports` and `locales` narrow the run's own lists; they never widen them.**
An entry is shot in each of the run's locales (or widths) that it also names, in
the run's order; one that names none takes the preset's `locales`, and failing
that every locale of the run. So `--locales en,fi,sv,fr` with an entry naming
`["en"]` shoots that entry in English only, and `--locales fi` shoots it not at
all. This is how one run shoots family pages in four locales and both widths
while the admin pages beside them stay in English at desktop width. An unknown
code or width is refused before anything starts.

### Targets

Steps and `focus` name elements with one grammar. A target is exactly one of:

- `{ selector: "css" }`
- `{ text: T }` — the element whose text is exactly `T`
- `{ role: "button", name?: T }` — by ARIA role and exact accessible name

`T` is a string, a function `(locale) => string`, or
`{ message: "namespace.key.path" }`, read from
`messages/<locale>/<namespace>.json` — so a target written once finds the same
control in every locale. A message that takes arguments has no one text and is
refused; use a function. Every target is checked and every message read **before
a browser starts**, and a malformed target or a missing key is refused naming the
entry. At run time **a target must match exactly one visible element**: none, or
several, fails the shot by name. The first of several would be a guess that
photographs or clicks the wrong thing the day a page gains a second match.
Anything inside an `inert` subtree does not count as visible: the app keeps a
closed sheet mounted, inert and off-screen, and Playwright alone would call its
title visible before the sheet had opened. A sheet has no `dialog` role, so wait
for one by its title heading.

### Steps

Run in order once the page is ready — after `waitFor` and the cookie banner —
and before `focus` and the capture:

- `{ click: target, allowWrite?: true }`
- `{ press: "Escape", on?: target, allowWrite?: true }` — a keyboard key; `on`
  focuses that element first
- `{ waitFor: target, state?: "visible" | "hidden" }` — `visible` by default

A target is given 30 seconds to appear, because a click that navigates may be
waiting on a cold dev-server compile. After the last step the tool waits for the
document's animations to finish (`document.getAnimations()`, capped at five
seconds), so a sheet is photographed fully slid in rather than halfway. CSS
transitions are already suppressed in every shot; this catches motion driven
from script.

When a step or the `focus` fails, the viewport as it stood is saved beside the
shot as `NN-…--failed.png` and its path printed under the ✗. Its strip carries
the caption and, on a second line, why it failed: the error's first sentence,
which names the step or the focus, capped at 160 characters. The page at the
moment of failure (the wrong page, a sheet that never opened, a filter hiding
the row) is usually the whole diagnosis.

### The write guard: steps never change data

**A screenshot run runs signed in as real accounts — the admin, a parent —
against a real database, so it must never change data.** A step exists to open
something so it can be seen, never to save it. So every click is judged on the
element it actually lands on, at run time — whatever is under the middle of the
target's box, which is where the click then goes, so a container whose middle is
a submit button is judged as that button; a label is judged as its control — and
refused when:

- **its semantics submit** — a `<button type="submit">`, a `<button>` with no
  `type` inside a form (which is a submit button), an `<input type="submit">` or
  `type="image"`, or a button with a `formaction`;
- **it sets a state** — a checkbox, a radio, a switch or an option (native or by
  `role`, `menuitemcheckbox` and `menuitemradio` included), because the app
  saves some of them the moment they change. Opening a combobox or a menu
  trigger is not a state, and passes; or
- **its name or text carries a committing or destructive verb** in English,
  Finnish, Swedish or French — save, submit, confirm, send, pay, buy, order,
  delete, remove, cancel, archive, publish, approve, accept, decline, reject,
  refund, enrol, register, sign up, subscribe, switch, move, invite, reset,
  sign out and their kin. The list is in `lib.mjs`, and it leans wide: a false
  hit costs one `allowWrite`, a miss costs a write.

A `press` key is one of three kinds:

- **Enter or Space** (`NumpadEnter`, `\r` and `\n` are Enter too, under any
  modifier) is refused inside a form, and elsewhere judged like a click on the
  focused element;
- **Escape, Tab, Shift+Tab, the arrows, Home, End, PageUp and PageDown** move
  around and pass — except an arrow, Home, End or Page key on a select, a radio,
  a slider or a number or date field, whose value it steps;
- **any other key** can type into a field or fire a shortcut, and is refused
  when the plan is read, before a browser starts.

The refusal names the entry, the step, the element and the rule that matched.

`allowWrite: true` on a step licenses exactly that one click or key and nothing
else. It exists for the rare shot of a post-submit state, and the run enforces
where: before a browser starts it is refused unless the write is disposable —
signed in on a local stack (never staging), or signed out against a loopback
server (never production or a preview deployment). Both servers of a
`--before-after` are held to it, and the refusal names the entry and the step.

### Focus

`focus` is a target scrolled into view before a `"viewport"` capture, with its
top just below whatever is pinned to the top of the viewport — so the app's
sticky header stays in the picture, as it does on the device, and the section
starts under it. The pinned height is measured on the page (every `fixed` or
`sticky` element stacked down from the top edge), not assumed, and the scroll is
`scrollIntoView`, which also scrolls an inner container if the page scrolls one.
Lazy images now in view are waited for. `focus` is refused on a `"page"`
capture, which has no viewport to scroll, and on a banner-up shot, which is the
first screen.

## Before and after

`--before-after <a> <b>` shoots every planned capture on both servers — typically
`dev`'s server and the branch's — and joins each pair side by side into one PNG,
under one strip: the caption across the top, then "Before" (`a`) and "After"
(`b`) over their halves, each with its origin. The joined image is the two
captures' widths together, and the strip plus the taller of the two high; the
bare halves are kept in `raw/`. If either side fails, the
pair fails, naming which side. It is the one case where two captures share an
image.

**Both servers answer to exactly the guard `--base` does**, and each is treated
as its own server: its own stack detection, its own credentials, its own
sign-ins. Two checkouts each run against their own local stack, so the before
and the after can be different databases with different generated ids — which
is another reason a preset reaches id-bearing pages by clicking rather than by
URL.

## Signed in and signed out

**The preset decides, never a flag.** A page is only worth photographing the way
its reader sees it, so a preset about the public pages is signed out by what it
is rather than by what its caller remembers.

- **Signed in** (the default) — each entry is shot as its `viewer`. Each viewer
  signs in through the real login form once per server, and its session is
  reused for every shot it views. A parent is then PIN-unlocked; a gamer is the
  parent switched into a child's session, as the profile switcher does it. Each
  viewer's sign-in is proven on a page only that role is let into before the
  first shot, and a shot bounced to the login page or the PIN unlock gate —
  on arrival, or after a step that followed a link — fails by name. The consent
  banner is answered with a stored refusal, so it never mounts.
- **Signed out** (`signedOut: true`) — never loads `.env.local`, never reads the
  credentials, never visits the login form. Every shot is a first visit in a
  fresh browser context speaking the shot's locale, and a shot whose context
  ends up holding a Supabase session cookie fails by name. Needed because a
  signed-in reader of `/` is redirected to their dashboard, and the cookie banner
  never appears to anyone who has answered it. A signed-out preset names no
  viewer.

## Which accounts — a local stack or staging

**The server is asked, never assumed.** Before anything launches, a signed-in
run fetches the login page at `--base` and reads the Supabase origin the server
is configured with out of its `Content-Security-Policy` header, the URL
straight after `'self'` in `connect-src`. A loopback origin (`http://127.0.0.1:<port>`) is a
local stack (`npm run db -- up`); a hosted one is staging only when it is
exactly `https://<SUPABASE_PROJECT_REF>.supabase.co` (that variable is staging by
this repo's convention, read from `.env.local`), and any other origin, production
included, is refused before anything is typed. The tool may run from a
different checkout than the one serving, so its own `.env.local` never stands
in for the server's answer; it only supplies the staging ref that answer is
checked against.

| Viewer | Local stack (the rich seed) | Staging (`.env.local`) |
|---|---|---|
| `admin` | `admin@example.com` | `STAGING_ADMIN_EMAIL` / `_PASSWORD` |
| `parent` | `parent@example.com`, PIN 1111 | `STAGING_PARENT_EMAIL` / `_PASSWORD` / `_PIN` |
| `gamer` | Milo, Nea or Otso, through `parent@example.com` | a gamer of the staging parent |
| `gedu` | `gedu@example.com` | none — refused by name before launch |

Every seed account's password is `password`. The staging variables live in
`.env.local` **only**, and are deliberately not in `.env.local.example`: they are
a local convenience for driving a browser, not something anyone needs to run the
project. `.env.local` is not even loaded against a local stack. No value is ever
printed.

When the header names no Supabase origin, the run refuses and asks for
`--stack local`. `--stack staging` is refused there, since staging is only signed
in to once its origin has matched the ref. The flag never fills in an origin the
header names but no rule recognises, and never overrides a detection: one
that disagrees with the server is the refusal, since obeying it would type one
backend's password into the other's login form.

## The cookie banner, in a signed-out run

Answered through its own buttons, never by writing the consent cookie. Per entry:

- `banner: "rejected"` (the default) — wait for the banner, press its "Reject
  all", wait for it to go, then shoot. The button's name comes from the locale's
  own `messages/<locale>/consent.json`, so the button pressed is the one a reader of that
  language presses.
- `banner: "up"` — shoot the first screen with the banner still showing, which is
  what a first visit looks like. Only a `"viewport"` capture may ask for it.

A page on which no banner appears fails the shot: a first visit without the
question is a finding. A refusal loads no analytics or advertising script, so a
run against production leaves no trace in its analytics.

## What it takes out of the picture

The Next dev overlay, CSS animations, transitions and the text caret — and, in a
signed-in run, the consent banner. Everything else in the shot is the product.
Before a `"page"` shot the page is scrolled through once, so images that load
lazily as a reader approaches them are painted rather than blank.

## The Slack sheet (`--composite`)

One JPEG per group, in preset order: the group's name, then per entry a label
line, the phone captures four across, and beneath them the desktop captures two
across the same span, on the app's own `--color-background`. It is the format
for posting a review to Slack — and only that; to look at a screen, read the
PNGs.

**Ten files, each under 10 MB.** The workspace is on Slack's free plan, which
takes ten files per message. With `--composite`, more than ten groups is a
refusal before anything starts, and a sheet over 10 MB drops through quality 85
→ 75 → 65 before failing by name rather than writing a file Slack rejects. That
is what makes grouping a preset-level decision — one group is one sheet. A very
long whole-page capture stays one strip at its true proportions: measured on
production (2026-09-25), the shop's sheet in four locales is 35,213 px tall and
9.98 MB at quality 85. Without `--composite`, groups only order the run.

## The guard

**A signed-in run's `--base` is checked against a hardcoded loopback allowlist —
`localhost`, `127.0.0.1`, `[::1]`, any port, http or https — before the browser
starts, and there is no override flag.** It types a real password into the
login form at whatever that flag names, so a typo or a pasted URL is all it would
take to hand a working credential to a stranger's server, and the person running
it would see nothing but an ordinary sign-in failure. A deployed origin, if one
is ever wanted for a signed-in run, is added as a literal in `lib.mjs` — never
as a flag, an environment variable, or a suffix pattern. The function that hands
out a credential checks the host again itself, and hands the seed's password only
to a server on a local stack and staging's only to one on staging. Both servers
of a `--before-after` run pass the same guard. These guards are pure functions
in `lib.mjs`, unit-tested in `tests/unit/`.

A signed-out run types nothing, so it takes any `http` or `https` origin:
production, a Vercel preview deployment, a local server.

## The self-test

`--selftest` serves a stand-in page from two servers on 127.0.0.1 (a sticky
header, a section far down whose heading comes from the real catalogue, a sheet
that slides in from script, two forms, a delete button, checkboxes, the cookie
banner) and drives the real `run()` against them, signed out. It checks that
focus lands just under the measured header in every locale and width, that the
sheet is fully open in the capture, that per-entry `locales` narrowed one entry
and not another, that the guard refused a submit button, a delete button, Enter
and NumpadEnter in a form, a checkbox, a label wrapping one and a container whose
middle is a submit button by their rules, and a stray key when the plan is read,
while `allowWrite` steps went through, that every delivered PNG is its bare
screen's exact pixels under a strip of the strip colour at least a line tall,
that a failure picture's strip has its second line, that `index.json` is in
directory order and `raw/` holds one bare screen per PNG, that composites exist
only with `--composite`, and that a before/after pair is the two widths plus a
two-row strip. It exits non-zero on any failed check. The
signed-in path is the one part it cannot reach. With `--out` it clears only the
`run/` and `before-after/` folders it writes there.

## The sibling

`scripts/page-capture/` (on `feat/brand-palette-design-pass`, not on `dev` as of
2026-09-25) photographs the whole app per role against a seeded staging fleet:
whole pages, one language, a directory of PNGs. Different job, same machinery —
so this tool copies its viewports verbatim, its loopback guard, and its
locale-cookie pinning. **When that branch lands, the sign-in and the guard belong
in its `lib.mjs`** and this tool should import them rather than keep a second
copy.
