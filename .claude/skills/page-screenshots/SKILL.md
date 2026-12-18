---
name: page-screenshots
description: See or show any page of the app as a device renders it — a screenshot of a page or a section of one, a menu, sheet or dialog opened, a before/after of a change, the same screen in several locales or at phone and desktop width, signed in as an admin, parent, gamer or gedu, or signed out as a first-time visitor. Use whenever Claude needs to look at a screen of the app or send the owner one. Writes a .json pages file and runs scripts/preview-export/export.mjs.
---

# Screenshots of app pages

`scripts/preview-export/export.mjs` is a primitive: it photographs the entries it is
given, each as a PNG of the screen as the device shows it, and knows nothing about the
app's UI beyond signing in and closing the cookie banner. Claude writes the entries per
request, from today's code, so nothing breaks when the UI changes. Its `README.md` is the
reference for the flags and the entry shape; this skill is how to use it.

## Signing in is one field

**An entry's `viewer` signs the tool in by itself** — no script, no login steps. Against a
local stack (the usual dev server) `admin`, `parent` and `gedu` are the rich seed's
`@example.com` accounts, and the parent is PIN-unlocked; `gamer` and `gamer:<first name>`
are that parent switched into a child's session. Against staging the viewer is the
`STAGING_*` account from `.env.local`, and there is no gedu. The tool asks the server
which of the two it runs against. `viewer` defaults to `admin`; set it once at the top of
the file for every entry.

**Signed-in runs reach loopback servers only**, with no override, because the tool types a
real password into whatever `--base` names and a wrong URL would hand it to a stranger. A
signed-out file (`"signedOut": true`) reads no credentials and may point at any origin,
production included; the public pages need it, since signed in, `/` redirects to a
dashboard and the cookie banner never appears.

**The tool closes the cookie banner for you**: signed in it never mounts; signed out it is
answered through its own "Reject all". `"banner": "up"` on a signed-out entry shoots the
first screen with it showing.

## Per request

1. **Write the few entries the request needs into a `.json` pages file in the session's
   scratchpad** — not in the repo, because it is one request's list. Any absolute path
   works with `--pages`; `title` may be left out (it defaults to the file's name).
   **English only, unless the owner asks for other languages** — the tool's default, so
   pass `--locales` (e.g. `en,fi`) only for a request that names them; a file's or an
   entry's `locales` narrows the run's list and never widens it. Pick the widths the
   request is about the same way (`"viewports"` per entry, or `--viewports`); the default
   is both, phone and desktop.
2. **Run it**: `node scripts/preview-export/export.mjs --pages <file> --base <origin>`.
   A key the tool does not take is refused before anything starts; to wait for something
   before the other steps, make it the first step.
3. **Read every PNG** with the Read tool and check it shows what its caption says (see
   Verifying).
4. **Send every PNG in one `SendUserFile` call — all the files in its `files` list, in
   `index.json` order, with no `caption`.** Each is still its own image, but one call
   is one message, and the owner steps through a message's images with the keyboard in
   the desktop app's viewer; a send per image, or any text between images, breaks that
   stepping. So the whole caption lives in the image: write everything worth saying
   about a shot — what it shows, what to look at — into the entry's `label` before the
   run (the strip wraps a long one), and keep any comment that spans several shots for
   the reply after the send.

## Building the entries from today's code

- **Read the component to find the target.** For a heading, button or label, find its
  message key — the `useTranslations` namespace plus the key: `useTranslations("a.b")`
  with `t("c.d")` is `a.b.c.d`, whose first segment names the file under
  `messages/<locale>/` — and target it by role and
  `{ "message": … }`, so one entry works in every locale. Use a CSS selector only when the
  element has no accessible name.
- **Reach a page whose id isn't known by clicking through.** The rich seed's ids are
  generated, so start at a page with a fixed path that lists it and click it by name. A
  name that is seeded data (a product's name) is not a message and differs per locale:
  target what the locales' names share — an attribute-prefix selector such as
  `a[aria-label^='…']` on a link named by its `aria-label` — or write one entry per
  locale.
- **Default to the device viewport**, scrolled with `focus` to the part that matters, and
  with the menu, sheet or dialog opened by `steps` when that is the point — that is what
  the owner wants to see. `"capture": "page"` is for when they want to see everything on a
  page.
- **Wait for an open sheet by its title heading.** The app's `Sheet` has no dialog role,
  and it stays mounted while closed; hidden and inert content is ignored by target
  resolution, so the title matches only once the sheet is open.
- **Steps do what they're told.** A click clicks, a key is pressed, and nothing is judged
  on the way: what is safe to click is Claude's call. Anything goes on a local stack or
  staging, whose data is disposable or fake; on production, take care.
- **Never shoot an admin-only surface at phone width** — any page under `/admin`, and
  an admin-only sheet or dialog wherever it opens: give its entry
  `"viewports": ["desktop"]`. Admins work at a desk, so a phone-width admin screen is
  nothing the owner will review, however a run's widths are set. The tool does not
  enforce this — it cannot tell an admin-only surface from any other — so it is on the
  entry.
- **A mail is shot from `/admin/testing`'s preview with `"capture": { "frame": … }`**, at
  both widths: the app renders a mail only inside that dialog's frame, and this capture
  photographs the frame's document alone and whole, at the capture's width, while the
  tool drives the admin page itself at desktop size. The phone-width rule above does not
  bar it, because the picture is the mail, read on phones, not the admin page. Steps: a
  `select` of the template (`#template`, by its registry key or its label), then a click
  on the Preview button (`admin.testing.preview`); the frame is
  `{ "selector": "[role=dialog] iframe" }`. Leave the rest of the form untouched, so
  every shot of a mail composes the same mail, except a select the change is about — a
  variant (the staff or child copy), or the session report's photos, which default to
  none — chosen by another `select` on its `#param-<key>`. The header's mark loads from
  `NEXT_PUBLIC_SITE_URL`, which `.env.local` sets to port 3000, so start the server that
  serves the mail with `NEXT_PUBLIC_SITE_URL=http://localhost:<port>` in its environment,
  so the mark comes from the server being shot: otherwise it is whatever answers on port
  3000, or a broken image when nothing does.

## Comparing and sharing

- **`--before-after <before-origin> <after-origin>`** is the one case where two screens
  share an image: each capture on both servers, joined side by side under one strip. Send
  the pairs the same way: all in one call, with the caption in the image.
- **`--composite`** builds a Slack sheet per group; use it only when the owner asks for
  one.
- **A committed preset** (`presets/<name>.mjs`, run with `--preset <name>`) is for a set
  of pages someone keeps coming back to, not for one request.

## Previewing a branch

The main checkout's dev server serves `dev`, so a branch is shot from its own server.
Following `/worktree-flow` Phase 3: in the branch's worktree, bring its own stack up
(`npm run db -- up`), pick a port nobody is on (check it is free; treat 3000–3002 as
taken), start `npx next dev --turbopack -p <port>` in the background, and point `--base`
at it. A before and after pair takes its before from the second worktree that phase
sets up, never from the main checkout's server, whose database is not the rich seed.
Stop the server by port with a tree kill when done (Phase 5, step 3).
Never run `npm run dev`, and never touch a server you did not start. The first request to
each route compiles it, so the first shots of a cold server are slow; that is not a
failure. Output lives under `scripts/output/preview-export/` in the checkout the tool ran
from, so a worktree's is deleted with it — copy anything worth keeping out first.

## Verifying a run

- The start line says `signed out` or `signed in on a local stack|staging as <viewers>`,
  per server — the viewers you meant.
- The summary ends `N captured · 0 failed`. A failed capture is listed with its reason (a
  target matching none or several, a bounce to the login or PIN gate, an HTTP error
  status) and the run exits non-zero. A failure after the page loaded also saves the page
  as it stood, `…--failed.png`,
  printed under the ✗: open it first, because it usually shows the cause (the wrong page,
  a sheet that never opened, data that differs from what the seed file says).
- In each PNG: the caption in the strip is whole and legible, and the screen shows what it
  says — the focused section just under the header, the sheet fully open, the right
  language, the right viewer (a parent's dashboard has the children's sections; a
  signed-out header shows the sign-in icon).
- A mail shot is the mail alone, top to bottom from its header mark to its footer, the
  mark painted, and the template and variant its caption names.
- After changing the tool, run `--selftest`, with and without `--composite`.
