# scripts/preview-export

> "It's a tool for Claude to use as a reasoning agent. It was not meant to be
> fully automated, it's not an e2e tool. The tool does what it's told. Claude
> runs the tool and uses its judgement on what's safe."

Photograph a list of pages across locales and widths — each signed in as the
viewer it names (admin, parent, gamer or gedu), or signed out as a first-time
visitor — **the way the device shows it**: the viewport at that device's size,
scrolled so the section that matters is in view, with the menu or sheet open
when that is the point. **One PNG per capture.**

It is a primitive. The list of pages is the input, written per request as a
`.json` pages file against today's code, so the tool knows nothing of the app's
UI beyond signing in and closing the cookie banner: a tool that encoded more
would break whenever the UI changed. How Claude uses it is the
`page-screenshots` skill.

## Running it

```bash
node scripts/preview-export/export.mjs --pages <scratchpad>/pages.json --base http://localhost:3031
node scripts/preview-export/export.mjs --pages pages.json --locales en,fi --viewports mobile
node scripts/preview-export/export.mjs --pages pages.json --before-after http://localhost:3005 http://localhost:3021
node scripts/preview-export/export.mjs --preset public-pages --base https://sog.gg --composite
node scripts/preview-export/export.mjs --selftest   # no app, no login
```

| Flag | |
|---|---|
| `--pages <path>` | A pages file: `.json`, or a module whose default export has the same shape. Any path — a relative one resolves from the working directory, and a `.json` file needs no module resolution, so it can live outside the repo. |
| `--preset <name>` | A module under `presets/`. A run names `--pages` or `--preset`, never both; one with neither is refused. |
| `--base <url>` | Default `http://localhost:3005`. Loopback only when the run signs in — see the guard. |
| `--before-after <a> <b>` | Shoot every capture on server `a` (before) and server `b` (after) and join each pair. Not with `--base` or `--composite`. |
| `--composite` | Also build the Slack sheets, one JPEG per group. |
| `--out <dir>` | Default `scripts/output/preview-export/<pages file>-<date>/`. |
| `--locales` | Default `en` — another language is shot only when a run names it, e.g. `--locales en,fi,sv,fr`. A code with no catalogue under `messages/` is refused. (Klingon, `tlh`, is our easter-egg locale, not one a review covers.) |
| `--viewports` | `desktop` (1440×900), `mobile` (360×800, captioned "phone"), or both (the default); any other name is refused. |
| `--only <slug,…>` | Just these entries; a slug the file does not have is refused. |
| `--stack local` | Only when the server cannot say what it runs against — see "Which accounts". |
| `--selftest` | Runs the whole tool against stand-in pages on 127.0.0.1 and checks what it made. |

## What a run writes

One folder — dated, and suffixed `-2`, `-3` if that folder already exists, so a
rerun never overwrites pictures someone is reviewing. It is created only once
everything that can refuse has passed and every viewer has signed in, so a
refused run leaves no empty folder behind:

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
- `NN-…--failed.png` beside a capture that failed once its page had loaded (an
  error status, a bounce to a gate, the banner, a step or `focus`): the viewport
  as it stood at the failure, its strip carrying the caption and, on a second
  line, the error's first sentence (capped at 160 characters). Its path is
  printed under the ✗. The page at that moment — the wrong page, a sheet that
  never opened, a filter hiding the row — is usually the whole diagnosis.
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

## The pages file

```jsonc
{
  "title": "…",             // optional; defaults to the file's base name
  "signedOut": true,        // optional; a first-time visitor, never signed in
  "viewer": "parent",       // optional; the viewer of every entry naming none
  "locales": ["en"],        // optional; the locales of every entry naming none
  "groups": [{ "label": "…", "entries": [{
    "slug": "…",            // unique; letters, digits and hyphens; names the PNG
    "label": "…",           // the caption's first part (default: the slug)
    "route": "/parent",     // the internal path, starting with "/"; the /{locale}/ prefix is added
    "capture": "viewport",  // "viewport" (default: what the device shows) | "page" (the whole document)
                            //   | { "frame": target } (that frame's document, whole and by itself — see below)
    "banner": "rejected",   // signed out only: "rejected" (default) | "up"
    "viewer": "admin",      // signed in only: "admin" (default) | "parent" | "gedu"
                            //   | "gamer" (the parent's first) | "gamer:<first name>"
    "viewports": ["desktop"], // optional; narrows --viewports
    "locales": ["en"],      // optional; narrows --locales
    "steps": [],            // optional; see below
    "focus": {}             // optional target; see below
  }] }]
}
```

A module (`--preset`, or `--pages` with a `.mjs`) exports the same object, and
may also give a `route` or a target's text as a function `(locale) => string`.

**Those are the only keys.** A key the file, a group or an entry does not take
is refused before anything starts, naming the entry and the key: a misspelt
field would otherwise be ignored, and the picture taken without it would still
carry the caption of the one that was meant. To wait for something before the
steps, make it the first step, `{ "waitFor": target }`.

**A page that answers an HTTP error (400 or above) fails its shot**, naming the
status. There is no opt-in: a picture of an error page is not the page its
caption names.

A route is the internal path. A public page's translated slug (`/fi/kauppa`) is
reached by the proxy's own redirect from `/fi/shop`. A page whose path needs a
generated id (the rich seed's ids are all generated) is reached by starting on a
page with a fixed path and clicking through to it.

**`viewports` and `locales` narrow the run's own lists; they never widen them.**
An entry is shot in each of the run's locales (or widths) that it also names, in
the run's order; one that names none takes the file's `locales`, and failing
that every locale of the run. So `--locales en,fi,sv,fr` with an entry naming
`["en"]` shoots that entry in English only, and `--locales fi` shoots it not at
all. An unknown code or width is refused before anything starts, and an entry
that narrowing leaves with nothing to shoot is named in one line saying why.

### Targets

Steps, `focus` and a frame capture name elements with one grammar. A target is exactly one of:

- `{ "selector": "css" }` — handed to Playwright's `page.locator`
- `{ "text": T }` — the element whose text is exactly `T`
- `{ "role": "button", "name"?: T }` — by ARIA role and exact accessible name

`T` is a string, or `{ "message": "namespace.key.path" }`, read from
`messages/<locale>/<namespace>.json` — so a target written once finds the same
control in every locale. A message that takes arguments or carries markup has
no one text and is refused. Every target is checked and every message read
**before a browser starts**, and a malformed target or a missing key is refused
naming the entry. At run time **a target must match exactly one visible
element**: none, or several, fails the shot by name, because the first of
several is a guess that photographs or clicks the wrong thing the day a page
gains a second match. Anything inside an `inert` subtree does not count as
visible: the app keeps a closed sheet mounted, inert and off-screen, and
Playwright alone would call its title visible before the sheet had opened. A
sheet has no `dialog` role, so wait for one by its title heading.

### Steps

Run in order once the page is ready — after the network goes idle and the
cookie banner is answered — and before `focus` and the capture:

- `{ "click": target }`
- `{ "press": "Escape", "on"?: target }` — any key Playwright's
  `keyboard.press` accepts; `on` focuses that element first
- `{ "waitFor": target, "state"?: "visible" | "hidden" }` — `visible` by default
- `{ "select": target, "option": "…" }` — chooses an option of a native
  `<select>`, matched by its value or its visible label (in a module, a function
  `(locale) => string`). A native select's open list is drawn by the browser,
  outside the page, so no click can choose from it.

**A step does what it says.** A click clicks, a key is pressed and an option is chosen; nothing is
judged on the way. Which clicks are safe on which server is the judgement of
whoever writes the entry. A field a step's kind does not take is refused by
name.

A target is given 30 seconds to appear, because a click that navigates may be
waiting on a cold dev-server compile. A click waits for React to own its
element, since a click before hydration lands on no handler. After the last step
the tool waits for the document's animations to finish
(`document.getAnimations()`, capped at five seconds), so a sheet is photographed
fully slid in rather than halfway. CSS transitions are already suppressed in
every shot; this catches motion driven from script.

### Focus

`focus` is a target scrolled into view before a `"viewport"` capture, with its
top just below whatever is pinned to the top of the viewport — so the app's
sticky header stays in the picture, as it does on the device, and the section
starts under it. The pinned height is measured on the page (every `fixed` or
`sticky` element stacked down from the top edge), not assumed, and the scroll is
`scrollIntoView`, which also scrolls an inner container if the page scrolls one.
Lazy images now in view are waited for. `focus` is refused on a `"page"` or a
frame capture, which have no viewport to scroll, and on a banner-up shot, which
is the first screen.

### A frame by itself

`"capture": { "frame": target }` photographs one frame's document whole, with
nothing of the page around it. It is how a mail is shot: the app renders a mail
only inside the preview dialog's frame on `/admin/testing`, which clips it to a
box and scrolls it inside, so neither other capture shows the whole mail, or the
mail alone. The entry navigates and runs its steps as any other does (opening
the preview); the target must then match exactly one visible element, and that
element must be a frame, or the shot fails by name. The frame's document, as it
stands once loaded, is loaded again in a fresh context of the same browser —
no session, no storage, as a mail client fetching a mail's pictures is — at the
URL it resolved against in the frame, so relative addresses resolve as they did
there; its fonts and images are waited for, and it is shot whole.

**The capture's viewport is the width the document is laid out at**, its media
queries included, so one entry at both widths gives the mail as a phone and as
a desktop show it. **The page holding the frame is always driven at the
desktop size**, whatever the capture's viewport, because the page it exists for
is an admin tool built for a desk, whose form need not work at a phone's width;
a `--failed.png` for a frame capture is that desktop page as it stood.
`--before-after`, locales and `--composite` work as for any capture. A frame
capture's locale is the page's: what language a mail is composed in is the
testing form's own select, chosen by a `select` step.

## Presets

A committed module under `presets/` is for a set of pages someone keeps coming
back to; a one-off request is a pages file.

| Preset | Signed | What it shoots |
|---|---|---|
| `public-pages` | out | Home, About and the shop: per page, the first screen with the cookie banner up, the first screen after "Reject all", and the whole page for a Slack sheet. |

## Before and after

`--before-after <a> <b>` shoots every planned capture on both servers — typically
`dev`'s server and the branch's — and joins each pair side by side into one PNG,
under one strip: the caption across the top, then "Before" (`a`) and "After"
(`b`) over their halves, each with its origin, and a black bar 12 CSS px wide
between the two screens, because two screens of the same dark app otherwise
meet without a visible seam. The joined image is the two captures' widths plus
the bar, and the strip plus the taller of the two high; the bare halves are
kept in `raw/`. If either side fails, the pair fails, naming
which side. It is the one case where two captures share an image.

**Both servers answer to exactly the guard `--base` does**, and each is treated
as its own server: its own stack detection, its own credentials, its own
sign-ins. Two checkouts each run against their own local stack, so the before
and the after can be different databases with different generated ids — which
is another reason an entry reaches id-bearing pages by clicking rather than by
URL.

## Signed in and signed out

**The pages file decides, never a flag.** A page is only worth photographing the
way its reader sees it, so a list of public pages is signed out by what it is
rather than by what its caller remembers.

- **Signed in** (the default) — each entry is shot as its `viewer`. Each viewer
  signs in through the real login form once per server, and its session is
  reused for every shot it views. A parent is then PIN-unlocked; a gamer is the
  parent switched into a child's session, as the profile switcher does it. Each
  viewer's sign-in is proven on a page only that role is let into before the
  first shot, and a shot bounced to the login page or the PIN unlock gate —
  on arrival, after its steps, or by the moment the picture is taken (a click
  that navigates client-side returns before the navigation lands) — fails by
  name. The consent
  banner is answered with a stored refusal, so it never mounts.
- **Signed out** (`signedOut: true`) — never loads `.env.local`, never reads the
  credentials, never visits the login form. Every shot is a first visit in a
  fresh browser context speaking the shot's locale, and a shot whose context
  ends up holding a Supabase session cookie fails by name. Needed because a
  signed-in reader of `/` is redirected to their dashboard, and the cookie banner
  never appears to anyone who has answered it. A signed-out file names no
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

One JPEG per group, in file order: the group's name, then per entry a label
line, the phone captures four across, and beneath them the desktop captures two
across the same span, on the app's own `--color-background`. It is the format
for posting a review to Slack — and only that; to look at a screen, read the
PNGs.

**Ten files, each under 10 MB.** The workspace is on Slack's free plan, which
takes ten files per message. With `--composite`, more than ten groups is a
refusal before anything starts, and a sheet over 10 MB drops through quality 85
→ 75 → 65 before failing by name rather than writing a file Slack rejects. That
is what makes grouping a pages-file decision — one group is one sheet. A very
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
in `lib.mjs`, unit-tested in `tests/unit/`. They protect the password, not the
data: what a step clicks is not judged.

A signed-out run types nothing, so it takes any `http` or `https` origin:
production, a Vercel preview deployment, a local server.

## The self-test

`--selftest` writes its pages to a `.json` file and loads it through the
`--pages` loader (checking that the title defaults to the file's name), then
serves a stand-in page from two servers on 127.0.0.1 (a sticky header, a section
far down whose heading comes from the real catalogue, a sheet that slides in
from script, a form, the cookie banner) and a stand-in mail preview (a template
select, a Preview button shown only at a desktop width, a dialog holding a
sandboxed `srcdoc` frame whose mail is far taller than the frame, carries a
late picture and changes ground below its breakpoint), and drives the real
`run()` against them, signed out. It checks that focus lands just under the
measured header in every locale and width, that the sheet is fully open in the
capture, that a frame capture at each width is the mail alone and whole — the
document's height at the capture's width, the mail's own ground for that width
from the first pixel, its picture painted — after a `select` step and a host
driven at a desktop, that a frame target naming something that is not a frame
fails its shot, that
per-entry `locales` narrowed one entry and not another, that a click on the
submit button and Enter in the form both submit it, that a target matching
several elements fails its shot and leaves a failure picture whose strip has its
second line, that a page answering 404 fails its shot by its status, that every
delivered PNG is its bare screen's exact pixels under a
strip of the strip colour at least a line tall, that `index.json` is in
directory order and `raw/` holds one bare screen per PNG, that composites exist
only with `--composite`, and that a before/after pair, a frame capture's
included, is the two widths and a
solid black bar under a two-row strip. Then, each in a process of its own, it checks that an entry with
an unknown key, an entry-level `waitFor`, `focus` on a frame capture, `--only` with an unknown slug and
`--viewports` with an unknown width are refused in words naming the problem,
leaving no output folder. It exits non-zero on any failed check. The signed-in
path is the one part it cannot reach. With `--out` it clears only the `run/`,
`before-after/` and `refused/` folders it writes there.

## Shared with the recorder

`scripts/preview-record/` records the same pages as video. What both tools do against a
server — the sign-in, the backend detection, the consent refusal, the catalogue and
resolving a target on the page — lives in `browser.mjs`; the pure checks both run live in
`lib.mjs`. A change to either reaches both tools.

## The sibling

`scripts/page-capture/` (on `feat/brand-palette-design-pass`, not on `dev` as of
2026-09-25) photographs the whole app per role against a seeded staging fleet:
whole pages, one language, a directory of PNGs. Different job, same machinery —
so this tool copies its viewports verbatim, its loopback guard, and its
locale-cookie pinning. **When that branch lands, the sign-in and the guard belong
in its `lib.mjs`** and this tool should import them rather than keep a second
copy.
