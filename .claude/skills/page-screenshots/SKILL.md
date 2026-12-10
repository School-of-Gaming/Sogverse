---
name: page-screenshots
description: Screenshot app pages across locales and desktop/phone widths — to review a UI or copy change on a branch, compare a page before and after a change, capture the public pages (home, About, shop) signed out, check a page as a first-time visitor with the cookie banner, or make a sheet to share in Slack. Runs scripts/preview-export/export.mjs with a preset.
---

# Screenshots of app pages

`scripts/preview-export/export.mjs` walks a **preset** — a list of pages — in each locale
at desktop (1440×900) and phone (360×800) width, and saves each capture as one PNG: the
screen as the device shows it, scrolled to the section that matters, with the sheet or
menu open when that is the point. Its `README.md` is the reference for the flags, the
preset shape, targets, steps and the write guard; this skill is when and how to use it.

```bash
node scripts/preview-export/export.mjs --preset product-pages --base http://localhost:3021
node scripts/preview-export/export.mjs --preset <name> --only <slug,…> --locales en,fi --viewports mobile
node scripts/preview-export/export.mjs --preset <name> --before-after http://localhost:3005 http://localhost:3021
node scripts/preview-export/export.mjs --preset public-pages --base https://sog.gg --composite
node scripts/preview-export/export.mjs --selftest    # proves the tool, no app needed
```

## Sending the result to the owner

**Send each PNG on its own — one file per message, in run order (`index.json`).** The owner
reads one screen per image; a picture that tiles several makes them hunt for the one that
matters. The file names already sort in run order, so `index.json` is the list to walk.

**The caption is in the image**: every delivered PNG carries its one-line caption
(`Family product page — sessions · fi · phone`) in a strip above the screen, because the
owner cycles through the PNGs in an image viewer, where a caption kept only in a message
is lost. So the message's own text may repeat that caption or leave it out; keep it short,
and spend it on what to look at, if anything. The bare screen, without the strip, is in
`raw/` for when one is wanted.

- **Never send a composite.** `--composite` builds one sheet per group, and is only for
  when the owner asks for a Slack sheet.
- **The one case where two captures share an image is a before/after of the same
  screen** — `--before-after <before-base> <after-base>` joins each pair side by side
  under one strip: the caption, then "Before"/"After" labels. Send those pairs one per
  message too.
- **A whole-page capture (`capture: "page"`) is for a Slack sheet**, not for sending:
  to show a section further down, give the entry a `focus` target instead.

**Rule: an admin-only surface is shot at desktop width, in English.** The owner never
wants to see an admin page at phone width, whatever a brief or a review step asks for:
an admin entry carries `viewports: ["desktop"]` and `locales: ["en"]`, so one run can
still shoot family pages in four locales at both widths beside it.

## Signed in or signed out — the preset decides

- **Signed in** (the default): each entry is shot as its `viewer` — `admin` (the
  default), `parent` (PIN-unlocked), `gamer` or `gedu`. **`--base` must be loopback**
  (both servers of a `--before-after`, too), with no override flag, because the run types
  a real password into whatever it names. Which accounts it uses is the server's answer:
  a local stack gets the rich seed's accounts, staging gets `STAGING_*` from `.env.local`,
  anything else is refused. The README has the table.
- **Signed out** (`signedOut: true` in the preset): reads no credentials, every shot is a
  first visit in a fresh browser, and `--base` may be any http/https origin, production
  included. The public pages need this: signed in, `/` redirects to the dashboard and the
  cookie banner never appears.

## Previewing a branch

The main checkout's dev server serves `dev`, so a branch is shot from its own server.
Following `/worktree-flow` Phase 3: in the branch's worktree, pick a port nobody is on
(check it is free; treat 3000–3002 as taken), start `npx next dev --turbopack -p <port>`
in the background, and point `--base` at it — or, to compare, pass `dev`'s server and
the branch's to `--before-after`. Stop the server by port with a tree kill when done
(Phase 5, step 3). Never run `npm run dev`, and never touch a server you did not start.
The first request to each route compiles it, so the first shots of a cold server are
slow; that is not a failure.

Output lives in the checkout the tool ran from (`scripts/output/preview-export/`), so a
worktree's is deleted with it at teardown — copy anything worth keeping out first.

## A new set of pages is a new preset, not a new script

Add `scripts/preview-export/presets/<name>.mjs`; `--preset <name>` picks it up, and a
one-off list goes through `--pages <path>` instead. What is easy to get wrong:

- **The rich seed's ids are generated**, so a route cannot name a product or an
  enrolment. Start on a page with a fixed path and click through with `steps`, as
  `product-pages` does.
- **Name targets by message key** (`{ role: "button", name: { message: "ns.key" } }`)
  so one entry works in every locale. A target must match exactly one visible element.
- **Wait for a sheet by its title heading, not `role: "dialog"`.** The app's sheets have
  no dialog role, and they stay mounted while closed; the tool treats inert content as
  not visible, so the title only matches once the sheet is open.
- **Steps never change data.** A click on a submit button, a checkbox, radio, switch or
  option, or a control named Save, Delete, Pay, Cancel and the like is refused, because
  the run is signed in as real accounts on a real database; a `press` is Enter, Space,
  Escape, Tab or an arrow-like key, nothing else. `allowWrite: true` on one step licenses
  that one click or key, and the run refuses it unless the write is disposable: signed in
  on a local stack, or signed out against loopback.

## Verifying a run

- The start line says `signed out` or `signed in on a local stack|staging as <viewers>`,
  per server.
- The summary ends `N captured · 0 failed`; a failed capture is listed with its reason
  (a target matching none or several, a refused write, a bounce to the login or PIN gate)
  and the run exits non-zero. A step or focus failure also saves the page as it stood,
  `…--failed.png`, printed under the ✗, its strip saying which step failed and why: open
  it first, because it usually shows the cause (a sheet that never opened, the wrong
  page, a filter hiding the row).
- Open the PNGs with the Read tool before sending them, and check that the caption in the
  strip is whole and legible, and that each shows what that caption says: the focused
  section just under the header, the sheet fully open, the
  right language, the right viewer (a parent's dashboard has the children's sections, a
  signed-out header shows the sign-in icon). A banner-up shot shows the banner; the
  rejected ones do not.
- `--selftest` passing proves the tool itself; run it after changing the tool, with and
  without `--composite`.
