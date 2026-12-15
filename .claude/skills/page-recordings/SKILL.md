---
name: page-recordings
description: Screen-record a flow through the app as a device shows it — a showcase or demo video of a page or a redesign, a tour of taps, hovers and scrolls, in several locales and at phone and desktop width, signed in as an admin, parent, gamer or gedu, or signed out. Use whenever the owner wants a video or screen recording rather than still screenshots (those are page-screenshots). Writes a .json recordings file and runs scripts/preview-record/record.mjs, which makes one MP4 per locale and width.
---

# Screen recordings of app pages

`scripts/preview-record/record.mjs` is the video sibling of the screenshot tool: it plays a
scripted tour through a page and records it, one MP4 per recording, locale and width. Like
that tool it knows nothing of the app's UI: Claude writes the tour per request, from
today's code. It shares that tool's sign-in, viewers, consent refusal, locales and target
grammar (`scripts/preview-export/`), so the `page-screenshots` skill's sections on signing
in and on building targets from today's code apply here word for word; this skill covers
only what is different.

## Per request

1. **Write the tour into a `.json` recordings file in the session's scratchpad**, in the
   shape below. Read the components to find each target, as for screenshots.
2. **Record one take first** (`--only`, one `--locales`, one `--viewports`) and check it
   before running the rest: a tour is timed by hand, and a mistake costs a full take.
3. **Run it**: `node scripts/preview-record/record.mjs --recordings <file> --base <origin>
   --locales en,fi`. Like the screenshot tool, `--locales` defaults to `en` and
   `--viewports` to both; a file's or a recording's own lists only narrow the run's.
4. **Check every MP4** (see Verifying), then **send them all in one `SendUserFile` call**.

Output lands in `scripts/output/preview-record/<title>-<date>/` of the checkout the tool
ran from; a worktree's goes with it, so copy what is worth keeping out first.

## The recordings file

```jsonc
{
  "title": "shop-tour",        // optional; defaults to the file's name
  "signedOut": true,           // optional; a first visit, never signed in
  "viewer": "parent",          // optional; as page-screenshots
  "locales": ["en", "fi"],     // optional; narrows --locales
  "recordings": [{
    "slug": "shop",            // names the MP4
    "route": "/shop",          // the first page; the /{locale} prefix is added
    "viewer": "parent", "viewports": ["mobile"], "locales": ["fi"],   // optional
    "actions": [ … ]
  }]
}
```

Each action is an object naming exactly one kind, and may also carry `"pause": ms` (held
after it) and `"viewports": [...]` (it runs at those widths and is skipped at the others —
how one tour does different things on a phone and a desktop):

| Action | Does |
|---|---|
| `{ "goto": "/route" }` | Navigates, locale-prefixed. |
| `{ "hover": target, "hold"?: 500, "all"?: false }` | Moves the cursor onto it and holds; `all` visits every visible match in turn. **Skipped on a phone, hold included**: a phone has no hover, so time a phone's pause with a `wait` limited to `mobile`. |
| `{ "press": target }` | A click on desktop (the cursor travels there first), a tap on a phone. |
| `{ "key": "Escape" }` | A key press. |
| `{ "glide": 420 \| "top" \| "bottom" \| target, "ms"?: 1200, "offset"?: px }` | An eased scroll of the window: by pixels (negative is up), to an end, or until a target's top sits just under the pinned header. `offset` instead places the target's top that many pixels from the viewport's top. |
| `{ "wait": ms }` | Holds still. |
| `{ "waitFor": target, "state"?: "hidden" }` | Waits for exactly one visible match, or for none. |
| `{ "caption": "text" \| { "en": …, "fi": … } \| null }` | A caption pill at the bottom of the frame until changed or cleared, kept across navigations. Every locale recorded needs its text. |

Targets are the screenshot tool's: `{ "selector" }`, `{ "text" }`, `{ "role", "name"? }`,
with text as a string or `{ "message": "namespace.key" }`, and each must match exactly one
visible element. A key a recording or action does not take is refused before anything
launches, naming it.

## Traps

- **`press` is the pointer here, and `key` is the keyboard.** In a pages file `press` is a
  key and `click` is the pointer; carrying one over is refused, not misread.
- **To pick one of several, say which in the selector.** The selector goes to Playwright,
  so `"#filters [role='group'] >> nth=2 >> button >> nth=0"` and `:has()` / `:not()` work.
  The rich seed's names and ids change between builds, so pick by structure or by the
  part of a name every locale shares (`a[aria-label*='Minecraft']`).
- **Messages come from the tool's checkout, not the server's.** A `{ "message" }` target
  reads `messages/` beside the tool, so recording a branch whose copy differs from the
  checkout the tool runs from matches the wrong words (dev's "Clubs" against a branch's
  "Weekly clubs"). Run the tool from the checkout being served, or target those elements
  by selector.
- **A dev server shows on camera.** Its first visit to a route compiles it mid-take, and
  every render is slower (a filter tap repainted in ~280 ms in dev, 56 ms in production).
  For a recording that will be shared, record a production build:
  `node scripts/preview-record/production.mjs --ref <branch> --port <free port> --env
  <the serving checkout's .env.local>`, run in the background, and point `--base` at it.
  It builds the commit (not uncommitted work) in a copy under `.claude/worktrees/`, so no
  dev server's `.next` is touched; it reuses that build for the same commit. Stop it with
  a tree kill of the process listening on its port, and remove the copies with `--clean`
  when done (it deletes without following the junctions a build leaves under `.next`).
- **A busy machine drops frames.** The screencast sends a frame only when Chromium paints
  one, so a saturated CPU records a jerkier film, not a slower one. Run `npm run load`
  before a take meant for sharing.
- **Glides scroll the window.** A page that scrolls an inner container instead is not
  glided; a hover or press target off-screen is glided into view first, so a tour never
  jumps.

## Verifying a run

- The start line says `signed in on a local stack as <viewers>` (or `signed out`), and the
  summary ends `N recorded · 0 failed`. A failed take saves `…--failed.png`, the page as it
  stood when the action failed: open it first.
- Each ✓ line gives the length, the frame count and the **colour drift**: the MP4's last
  frame decoded in Chromium against the page's own last frame, in levels per channel. It
  fails the take above 6; a faithful encode reads under 1. A drift in the teens means the
  colour range broke, and the dark greys would play as black on Slack.
- Claude cannot watch a video, so look at stills: `ffmpeg -v error -i <mp4> -vf
  "fps=1/5,scale=720:-1,tile=4x4" -frames:v 1 <scratchpad>/sheet.png` and Read it — the
  tour's stages in order, the right language, the cursor on desktop, the tapped choices
  selected. The sheet is for checking only; the owner gets the MP4s.
