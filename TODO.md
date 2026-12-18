# Sogverse TODO

## Cleanup

- [ ] **Nothing stops a family-facing component from importing admin code.** A review caught the shop importing the product-type colours from `src/components/admin/`, so a change made for the admin pages could have reached a family's screen unseen; the module moved to `src/lib/products/`, but only a review caught it. ESLint's `import/no-restricted-paths` (already loaded by `eslint-config-next`) holds it in one block: a zone with `target` `src/components/public`, `family`, `parent` and `gamer`, and `from` `src/components/admin`. Tried on the shop redesign branch: no file in those folders breaks it today, and a deliberate violation fails with the rule's message. Decide the wider boundary in the same change: the sidebar (`src/components/layout/sidebar.tsx`), two services (`admin-business`, `leaving-feedback`) and the Finvoice builder (`src/lib/finvoice/`) import from `src/components/admin/` too, and each needs a call on whether what it imports belongs somewhere shared. The preview scenes that render admin pages import them by design.

- [ ] **The substitution notifications drain still stops itself after 45 seconds.** Its outbox drain (`src/lib/substitution-notifications/`) keeps a time budget of its own inside a 60-second `maxDuration`, and whatever is left waits for the next write anywhere. The Klaviyo sync dropped the same pattern on 2026-10-27: a drain the platform stops mid-batch loses nothing (leased rows are retaken once the lease runs out, and every call repeats harmlessly), so the budget only made a backlog wait longer. Check that the same holds for its sends (a Discord DM or Slack message repeated on retry is not harmless the way a Klaviyo upsert is) before removing its budget and the route's `maxDuration` the same way.

- [ ] **Lower the gamers-per-parent cap back down from 20.** `MAX_GAMERS_PER_PARENT` (`src/lib/constants/account-limits.ts`) was raised from 7 to 20 as a special request for a Lynx Educate partner; we plan to lower it again. It is a UI-only cap — only the three add-gamer affordances read it — so lowering it hides the add button and never removes a family's existing children. While the cap is this high, two phone layouts are reachable that are broken at that size (screenshotted at 360px, 2026-10-27): the account menu's height cap ignores the bottom tab bar, so from about 9 household members Settings and Sign out sit behind it; and on a 640px-tall phone the profile picker's title is clipped by the header once the tiles reach four rows.

- [ ] **Three family- and gamer-facing surfaces still show a route's English refusal, because the route sends no code to map.** An API route's `{ error }` body is a developer diagnostic, so a component that renders it ships English to every locale; the generic-message sites have been converted, and what is left needs the server to say *which* refusal it is, because a generic sentence would lose something the reader has to act on. The shape to copy is `ApiError`'s `code`, narrowed client-side with a closed code tuple and an `isXCode` guard and resolved with `t()` (the session-photo upload errors are the clean example).
  - **The signup panel, at checkout — the worst of them.** The checkout and waitlist routes set `discloseErrorMessages`, so a parent sees `create_booking`/`join_waitlist`'s RAISE text word for word: lowercase English, sometimes with a product UUID in it. Codes: not open yet, not accepting signups, already enrolled, waitlist disabled, audience mismatch, currency not sold; everything else generic. Drop `discloseErrorMessages` on both routes in the same change, and give each RAISE a distinct ERRCODE or HINT rather than matching message text.
  - **Gedu registration** answers every `createUser` failure with one "couldn't be registered, sign in instead", a weak password included. Give it the parent register route's codes (account exists, weak password).
  - **The voice room join** (`/api/voice/token`) refuses five ways — room not found, not enrolled, not assigned, room not open, session cancelled — and gamers read them in English.
  - **Admin surfaces show diagnostics in English on purpose** (the testing tools, the WhatsApp send reason, the invoicing load reasons, image-upload refusals, product-form warnings), each with a comment saying so. Leave them unless the owner rules otherwise.
  - **Then make the class un-reintroducible:** an ESLint `no-restricted-syntax` rule on rendering an error's `.message`, covering `src/app/**` as well as `src/components/**`, with the admin sites above as named exceptions.

- [ ] **We tell a parent their child's game account does not exist when we only mean we got no answer.** `lookupMinecraftUser` (`src/lib/mojang.ts`) and `lookupRobloxUser` (`src/lib/roblox.ts`) both collapse "the platform says no such account" and "the platform did not answer" into `null` — a connection failure, a 5xx and a rate-limit all take the same `.catch(() => null)` / `if (!res?.ok) return null` path as a genuine miss. Both verify routes then answer 404, and the row says "{platform} account not found. Check the username and try again." So during a Roblox rate-limit — per-IP across the whole serverless fleet, so not hypothetical — a parent is told something untrue about their child and invited to change a username that was correct. **This is a truthfulness bug, not a localization one**; it would still be wrong if every string were perfectly translated. **The conflation is deliberate and must be preserved for the write paths** — the comment at the Roblox lookup explains that letting the failure propagate would turn an outage into a 500 on every path that saves a username. Fortunately those two concerns separate cleanly: of the 8 routes calling these lookups, **6 only want the account id** (`?.uuid ?? null` / `?.userId ?? null`) and do not care why it is absent, so they need not change at all. Only the 2 verify routes need the distinction. Shape: add a result-returning variant beside each lookup that reports *why* it failed, keep the existing function as a thin wrapper over it so the 6 write paths are untouched, have the verify routes answer a distinct status for "no answer", and give the row a second message key (one new string × 5 locales). Roughly 50–70 lines across the two lib files, two routes, two services and the row. **Measure before building it:** it is not known that this has ever happened, and the worry is Roblox rather than Mojang. A failed Roblox username lookup now logs one `console.error` line prefixed `[roblox] username lookup failed`, with `kind=network|http|parse` and, for HTTP failures, the status, so a 429 is visible. After a busy period (a term opening), search production logs at error level for that prefix with a high `--limit` — the `prod-incident-investigation` skill has the flags without which the search comes back empty. No hits: close this item. Real hits: build the fix.

- [ ] **On mobile we keep struggling to fit all our words horizontally — treat it as one problem, not per-surface firefights.** The recurring shape: a fixed horizontal strip plus translated labels at the 360px floor leaves single-digit slack or overflows, and each instance gets hand-measured per locale after the fact. Measured instances (Poppins canvas/DOM measurements, 2026-08-31 → 09-01): the three-link header (`About, Shop, Help`) overflowed every locale but English (fr −41px), which is why the header went to two links; the two-link `About, Shop` row fits French with only ~6px slack; the gamer five-chip pill overflowed fi/fr/sv until Yty was dropped; the gedu pill with all three activity types + Tools + Help overflows every locale (accepted — desktop-default surface, internal scroll), and two-types-with-Events sits within ±10px of the line in fi/sv/tlh. Shelved levers, already priced: `px-2` mobile chip padding (−4px/chip), flag-only mobile locale picker (−26px of header slack). Worth a general pass when picked up: decide mobile-density defaults for these strips instead of re-litigating per surface, and consider a per-locale width check (the measurement pages are reproducible) so a new or reworded label can't overflow silently — French and Finnish are where English-eyeballed layouts break.

- [ ] **`DashboardSectionPill` hardcodes the header offset in three places, against the layout doc's own rule.** `sticky top-20` (`src/components/layout/dashboard-section-pill.tsx`), the `REFERENCE_OFFSET_PX = 144` scroll-spy constant, and every consuming section's `scroll-mt-32` all encode header-height-derived numbers as literals; the component's own comment admits the coupling ("keep these in sync"). The home pill and the product-detail sticky rail derive from `--header-height` correctly — converge this one on the same variable (`top-[var(--header-height)+...]`-style arbitrary values) so a header resize can't strand it.

- [ ] **Re-decide the pre-existing loading skeletons against the loading rule.** The ~250ms reveal gate is gone (`src/CLAUDE.md` now picks the affordance from what the call *is*, not from a timer), and `useRevealAfter` went with it. Roughly a dozen files still paint an instant solid-pulse placeholder over reads nobody has classified: auth pages, the admin product page, parent gamer page, ProfileTiles, groups panel. Each needs the same one question asked — cached, small-and-indexed, or genuinely slow — and most will end up rendering nothing in a correctly-sized box, as the locations picker and the admin people lists now do. This is a judgement pass, not a mechanical one; do it with the queries open, not the components.

- [ ] **Per-participant volume slider — wiring removed; would be desktop-only if revived.** The discrete-zone redesign dropped the per-participant volume slider; the `element.volume`/`base` multiplier plumbing was then removed entirely when audio routing switched to a binary `element.muted` (zone in/out is the only control; see `src/lib/voice/audio-routing.ts`). **A volume slider can't work on iPhone:** iOS Safari ignores `element.volume` *and* the Web Audio `GainNode` path for WebRTC (volume is hardware-buttons-only), so a true per-participant volume would be desktop/iPad-only — reconsider whether it's worth a platform-split control before reviving it. To restore: bring back a per-remote multiplier (`isAudible` → a volume number on non-iOS), a `setParticipantVolume` action, and the slider; gate it off mobile.

- [ ] **The admin user-detail page shows nothing for a parent's own seat.** `src/app/(dashboard)/admin/users/[id]/page.tsx` was built when only gamers held group assignments: `assignedGamerIds` is `[userId]` for a gamer and `linkedGamers.map(...)` for a customer, never the customer's own id, and the "Assigned products" card is `isGamer`-gated. So an admin looking up a parent who holds a self seat (on a for-parents/family product) sees no trace of it, and a **childless** parent with a paid seat renders "No connected gamers" and nothing else — the same childless-parent case the comp-enroll picker and the parent dashboard were deliberately fixed for when parent seats shipped. This is the admin's support surface when a parent writes in about *their own* enrollment. The data is intact and visible from the product-side groups panel, so it is a lookup gap, not loss: include the customer's own id in the assignment read and render the products card for a customer with self seats (the row and RPC are already participant-keyed — no new query shape, just the id set and the render gate).
- [ ] **Put the product picture in the signup confirmation email.** The picture is how a parent recognises the product at a glance — every shop surface shows it — and the mail, the record a parent keeps, leaves it out. An email image's box has to be arithmetic from dimensions the sender already holds (the images rule in `src/lib/email-templates/CLAUDE.md`), and the catalogue now supplies them: every picture uploaded for the `product` purpose is a JPEG of exactly 1200×800, measured and enforced by the upload routes (`src/services/catalogue-images/CLAUDE.md`), so the cell can size itself from the purpose. What remains is the template: add the picture to the summary row at the project's 3:2 ratio, with the reserved-box treatment the session photos already use, so a blocked render leaves a painted rectangle rather than a hole. One caveat: pictures from before the enforcement may still be another size or a PNG until they are corrected by hand, so the cell should draw a fixed 3:2 box and let a legacy picture fit inside it.
- [ ] **`@vercel/analytics`'s optional Svelte peer can force `npm install --force` — but only in one narrow scenario, which the committed lock already neutralizes.** Adding `@vercel/analytics` (commit `994a4cf`) made that *one* `npm install` fail with `ERESOLVE`. The chain: `@vercel/analytics@2` declares `peerOptional @sveltejs/kit@"^1 || ^2"`; that drags in `@sveltejs/kit` → its peer `@sveltejs/vite-plugin-svelte@7` → which hard-peers `vite@^8`, conflicting with the project's `vite@7.3.x` (held by `@vitejs/plugin-react` ← `vitest`). We don't use SvelteKit — it's purely the optional-peer resolver reaching for a framework we don't have.
  - **Root cause (verified empirically 2026-06-09, registry time-travel via `npm install --before=…`):** three things stack up. (1) In npm, `peerOptional` only suppresses the *missing-peer warning* — it does **not** stop npm from *trying* to install the peer. (2) npm's two resolvers handle the unsatisfiable optional peer differently: a **fresh resolve** (`npm ci`, or any install with no lock) builds the whole tree at once and **silently prunes** it (no Svelte, no error); an **incremental `npm install <pkg>`** realizes the *new* package's full peer set on top of the frozen lock and surfaces the `vite@7`-vs-`vite@8` collision as a hard `ERESOLVE` instead of pruning. (3) The collision only materializes when `vite@7` is firmly pinned — it takes **`vitest` + `@vitejs/plugin-react` together** to peg it immovably; neither alone triggers it. Net: the trigger is *exactly* "add `@vercel/analytics` to a lock that already pins `vite@7` without it" — i.e. the one-time 994a4cf operation.
  - **It is NOT a live footgun for day-to-day work.** Verified: against the committed lock, `npm install <any-new-dep>` resolves clean (exit 0), and a full no-lock reinstall (`rm package-lock.json && npm install`) resolves clean. The earlier "the next person to run `npm install` hits `ERESOLVE`" framing was wrong. The `--force` lock (commit `6e4109a`) froze `@vercel/analytics` resolved *without* the Svelte subtree, so every subsequent `npm ci` / `npm install` / `npm install <dep>` reuses that resolution and never re-enters the failing path. It was never npm, the registry, or upstream that "fixed" it — the conflict is still live in the registry today; the committed lock is what keeps it dormant.
  - **Do NOT use `--legacy-peer-deps`.** It appears to work but strips *real* peer deps too — it silently dropped `date-fns` (the peer of `date-fns-tz`) and produced an out-of-sync lock that broke CI (the failure fixed in `6e4109a`). If you ever genuinely need to re-add analytics from a vite@7-pinned lock, `--force` is the correct flag.
  - **To kill it permanently (both verified clean against the real manifest):**
    - **(A) Surgical band-aid — one `overrides` entry:** add `"@sveltejs/vite-plugin-svelte": "^6"` to the existing `overrides` block in `package.json` (v6 accepts `vite@^7`, so the optional chain becomes resolvable and npm prunes it cleanly — **no Svelte packages get installed**). Needs a comment explaining why a non-Svelte repo pins a Svelte plugin, or the next dev will be baffled. Low risk, no behaviour change.
    - **(B) Root fix — move to `vite@8`:** this dissolves the conflict at the source (analytics' `vite@^8` peer is then satisfied). It's a coordinated bump: `@vitejs/plugin-react@6` *requires* `vite@8`, and `vitest@4` accepts `vite 6/7/8`, so it's **`vitest 3→4` + `plugin-react 5→6` + `vite 7→8` together**. Bonus: `vitest@4` also unblocks `vitest-mock-extended@4`. **Caution:** we already tried and rolled this exact combo back once — commit `b35234e` (2026-04-23) "Downgrade vitest 4 → 3 and plugin-react 6 → 5 to end lockfile drift" — so budget time to resolve whatever that drift was.
- [ ] **npm's install-script gate warns on five packages in the build log — record an explicit `allowScripts` decision before warn-mode becomes enforce-mode.** The build environment's npm warns `5 packages have install scripts not yet covered by allowScripts`: `@parcel/watcher`, `esbuild`, `@swc/core`, `sharp`, `unrs-resolver`. Only the build log shows it because the feature ships with a newer npm than this machine's: CI floats `node-version: "24"`, so setup-node picks the newest 24.x and its bundled npm, while the local npm (11.6.2, 2026-08-28) doesn't even have `npm approve-scripts`. All five are the usual native-binary packages whose modern versions ship prebuilds via platform `optionalDependencies`, with the install script as a fallback builder or checker — which is why nothing fails in either mode. The repo has no `allowScripts` config anywhere. When picked up: add the five to an explicit allowlist — approving *named* packages ends the noise while keeping the protection's value, since a newly-added dependency with an install script still gets flagged. The stricter alternative (deny them, rely on prebuilds) needs a runtime check that sharp's image optimization actually works on the deploy target with its script skipped — more care than the risk difference is worth for these five. Wrinkle: the config has to be written against the newer npm's documented shape and verified by pushing and reading the build log, since the local npm can't reproduce the warning. Worth doing before an npm major flips the default to enforce and the failure surfaces looking unrelated to its cause.
- [ ] Add a CHECK constraint to `profiles.currency` (`IN ('EUR', 'SEK', 'USD', 'GBP')`) — a plain text column with app-level validation only
- [ ] **No rate-limiting / bot protection on the public gedu endpoints — accepted for now, don't let it get lost.** Self-registration added two unauthenticated surfaces: `POST /api/gedu/register` (creates an auth user + profile + `gedu_profiles` row per call — a bulk account-creation / resource-exhaustion vector) and `GET /api/minecraft/verify` (was role-gated, now public because `/register-gedu` calls it before any account exists — an open, unauthenticated proxy to Mojang's username→UUID API; hammering it can exhaust Mojang's per-IP rate limit and break Minecraft verification for *all* users). Both are read/write-light and the registration shape mirrors the existing public parent `/register`, so the risk is accepted today. Mitigations when revisited: an IP rate-limit (and/or a CAPTCHA on registration) in front of both routes; a short-TTL cache on the Mojang lookup so repeated probes don't fan out to Mojang.
  - **`GET /api/roblox/verify` is now a third such surface, and it is the sharpest of them — treat it first when this is revisited.** It is the same shape as the Minecraft one (public because a username is checked before any account exists) but it is worse in three specific ways. One inbound request fans out to **three** upstream calls — username→id, then id→bust *and* id→headshot (the compact figure's render, added when the row grew a `head` variant; the two thumbnails are issued in parallel, so this costs latency once but budget twice) — so it amplifies 3×. The thumbnail hops are rate-limited to **60 requests per minute per IP**, and a serverless fleet shares its egress IPs, so our whole deployment draws on one bucket that a modest script can drain; the route deliberately keeps the browser off that hop, which means we absorb all of it. And there is no cache, so probing one username repeatedly fans out every time. The consequence of exhausting it is degraded rather than broken — the avatar resolver returns `null` and verification still succeeds without a picture — but a short-TTL cache keyed on the username buys more here than anywhere else on this list. Unverified gedus can't reach any child data (access keys off `gedu_group_assignments`, which the verification gate blocks), so the registration spam is a resource/cleanup concern, not a data-exposure one.
  - **`GET /api/roblox/avatars` is a second amplifier on the same bucket, and it is the one that runs on every page view.** It draws from the identical 60-per-minute-per-IP thumbnail budget as the verify route above, so the two contend: exhausting one degrades the other. It is *milder* per call — one upstream request per figure asked for (the default is the full figure alone), and the cost is independent of how many ids are in the batch, so a hundred-row roster still costs one — and it requires a session, so a stranger cannot reach it at all. But it is the one on the hot path: every settings, gamer-detail and admin-user view resolves a render. **Intended shape when this is picked up:** the in-repo precedent is the help-request route's atomic RPC limiter (a counter incremented and checked in one statement, so two concurrent requests cannot both pass), applied per user rather than per IP here since the route is authenticated.
  - **The likely next move is caching the resolved URLs on our end, and it is worth more than the limiter.** The thumbnail JSON is `no-cache` upstream, but the CDN URLs it *names* are effectively immutable — they change only when someone redesigns their avatar — so a server-side cache keyed on `roblox_user_id`, holding the resolved URL with a generous TTL, collapses repeat views to zero upstream calls. **Cache the URL, not the image bytes**: proxying images would put our egress in front of a CDN already doing that job. It is independent of the limiter and helps the commoner case (the same accounts viewed again and again), so it is worth doing first.
- [ ] **Supabase's own public signup and OTP routes are still open, so bots can leave auth rows and have magic links mailed.** Every account the app makes is created server-side, yet `POST /auth/v1/signup` (and `/auth/v1/otp` with `create_user`) still accept the publishable key; an automated scanner used it on prod in October 2026. Such a call makes no account — only the create functions write a profile, and a session with no profile counts as signed out everywhere — but it leaves an inert auth row behind, holding its address until an account created on that address deletes it. The open OTP route also lets anyone have Supabase mail a magic link to any address. **Fix when picked up:** a `before_user_created` auth hook, a Postgres function that refuses a user whose `app_metadata.provider` is `email`. Shipping it takes a migration, its `[auth.hook.before_user_created]` entry in `config.toml`, a DB test, and the owner switching it on in prod's dashboard. Tested on a local stack (GoTrue v2.189.0) in November 2026: it blocks public signup and OTP-create, while password sign-in, reset, magic links and admin `createUser` keep working (GoTrue never runs the hook for the admin API). Google signups pass, per the source, though that wasn't run end to end. **Neither dashboard toggle can do this instead:** turning off the Email provider (what `[auth.email] enable_signup` maps to) also refuses every password sign-in and reset, and turning off "Allow new users to sign up" also refuses every new Google user. The hook's one risk is that a broken function refuses new Google users too, which is what the test is for.
- [ ] **A password account squatted on someone's address survives their Google sign-in once our verification link has been opened.** Confirmations are off, so anyone can register a password account under an address that isn't theirs, and Supabase then links the real owner's Google identity into it. The Google callback defends this: on a sign-in into an account whose address was never proven, it revokes the other sessions, forfeits the password and records the address proven. But it keys on the address being unproven, and our own welcome mail's verification link proves it without a session. The link is redeemed on a plain open, so a click by the victim, or a mail scanner pre-fetching it, marks the address proven while the squatter's password still works. The next Google sign-in then skips the claim. Exploiting it needs a targeted parent with no account yet. **Simplest fix:** run the claim the first time a Google identity joins an account that holds a password, whether or not the address is proven. Its cost is that a genuine parent who later links Google loses the password and can set it again through a reset. Smaller gaps in the same claim: the squatter's access token stays valid until it expires, and a failed revoke or forfeit is logged while the sign-in goes ahead.

- [ ] **Stop logging expected conditions at `error` level — they drown out real errors in Vercel's `level:error` view.** A two-week sweep of prod/staging `level:error` logs (2026-06-30) was 20-for-20 benign, all routine conditions emitted as errors. Signal-to-noise only; nothing here is a reliability problem. The offenders:
  - **Daily.co "room not found" 404s.** `dailyFetch` (`src/lib/daily.ts:51`) does a blanket `console.error` on *any* non-OK response, before throwing — even when the caller expects the 404 and handles it. `getDailyRoom` (`daily.ts:109`) catches the throw and returns null, so the 404 is fully absorbed, but the error line already fired. This fires for `/api/voice/instant/exists` (the existence check itself — returns 404 by design) and for `/api/voice/token` (the GET half of `getOrCreateDailyRoom`'s get-or-create — room doesn't exist yet, gets created, route returns 200). Fix: don't `console.error` inside `dailyFetch` for statuses the caller branches on (esp. 404); let the caller decide, or pass a flag to suppress.
  - **`AuthApiError: Invalid Refresh Token: Refresh Token Not Found`** from `serverless-middleware` (the proxy) on `/`, `/reset-password`, `/select-profile`. Routine `@supabase/ssr` dual-refresh: a visitor arrives with a stale/expired refresh-token cookie, the server refresh fails, they're treated as logged-out (responses are 200/307). Also its sibling `Too many concurrent token refresh requests` (409 conflict) — the browser/middleware refresh race. Drop both to `warn`/`info` where the proxy catches them.
  - **`generateLink error: User with this email not found`** on `/api/auth/forgot-password` — a reset requested for an unregistered email. The route correctly returns 200 (anti-enumeration); the log is the only noise. Drop to `info` or don't log.

- [ ] **Add a `Select` primitive to `components/ui/` and sweep the ~7 hand-styled `<select>` class strings onto it.** There is no select primitive — every native `<select>` is styled by a hand-pasted copy of the same Tailwind string (the shape `input.tsx` already solves for `<input>`), and the copies have drifted: `AddGamerDialog.tsx`, `admin/gamer-personal-details.tsx` and `admin/testing/page.tsx` carry the full string, while three admin product forms (`schedule-slots-editor.tsx`, `fees-section.tsx`, `identity-section.tsx`) carry a truncated variant that silently lacks the focus ring and disabled styling. The primitive stays a thin wrapper over the **native** element — no custom popover/menu widget — and as a reused primitive it earns an `/admin/ui-components` demo.

- [ ] **Consolidate hand-rolled badge pills onto the shared `<Badge>`.** ~11 places render a small status/label pill as a raw `<span>`/`<div>` (`rounded-full` + `px-` + `text-xs` + a bg tint) instead of `src/components/ui/badge.tsx`. **Root cause:** `<Badge>` only offers *solid* fills (`default/secondary/destructive/outline`) and no semantic `success`/`warning`/`info` tones, which is what every hand-rolled one reaches for. The soft tints the hand-rolled pills used to reach for (`bg-act/10`, `bg-destructive/20`) are no longer available: the theme adoption ruled that a colour is spent at its authored value, as a figure rather than as a wash, and the shape that replaced them is the one `ProductStatusChip` now carries — a neutral chip on a `border` edge with the **label** in the status colour. So the high-leverage fix is **semantic tones on `<Badge>` in that shape** (a `tone` prop, plus an `/admin/ui-components` demo), then fold the bespoke spans in. Strongest candidates, in order:
  - **The success variant has a contrast requirement:** `<Badge>` needs a proper `success` variant, and it should offer **better contrast than the hand-passed white-on-green** (`bg-success text-success-foreground`) that the admin user page's marketing-consents "Granted" badge ships with today. The soft tint that was the obvious candidate is out — no token is spent at an alpha step — so the two live options are the green as a **label** on a neutral chip (the lifecycle chip's shape) or a filled green under the ink @sog/ui has measured for it. That badge (`src/components/admin/user-marketing-consents-card.tsx`) becomes the first adopter when the variant lands.
  - **Gedu person chip** (avatar + first name) — identical markup duplicated in `src/components/gedu/session-details/PeerGroupCard.tsx:67` and `AssignedGroupCard.tsx:78`. Embeds an `<Avatar>`, so it wants a shared composite, not a plain `<Badge>`.
  - **Semantic pills** — `schools-browse.tsx` `StatusPill` and the HTTP status-code badges in `docs/minecraft-api/page.tsx` (three spans wanting success/warning/destructive tones). Their tints are already gone; these unblock once `<Badge>` grows the toned variants above.
  - **Lower priority / bespoke** (icons or `text-[10px]`/uppercase sizing — case-by-case): `product-rows.tsx`'s unlisted flag, `location-picker.tsx` type label on the selected-location card, `schools-browse.tsx` count pill, `voice/ZoneList.tsx:333` private-zone lock, `whatsapp/page.tsx:209` date divider. Also note a *good* existing pattern to consider folding into instead: `src/components/public/products/status-chip.tsx` (`StatusChip`, already has tones + sizes + optional icon). Own branch — bigger than a mechanical swap.
- [ ] **Too many checkbox compositions across the app — converge them.** Every checkbox is the one `src/components/ui/checkbox.tsx` primitive, but the *composition* around it is re-derived per surface and has drifted: the boxed `CheckboxRow` (`src/components/ui/checkbox-row.tsx`) now owns the consent-style sentence rows (register form, enrol panel, admin product Consents section), the spoken-languages idiom owns form checkbox groups (settings — including the marketing preferences that deliberately adopted it over `CheckboxRow` for in-form consistency), and hand-rolled `<label>`+`Checkbox` rows remain in at least the location picker, the gedu certification card, the admin visibility/billing/audience sections, and the voice demo fixtures. The sweep: inventory the compositions, decide the blessed set (likely: boxed row for standalone consent/agreement sentences, plain grouped rows inside forms), fold the hand-rolled ones in, and re-decide `CheckboxRow`'s style-guide presence — its demo section was deliberately dropped (owner ruling, same date) pending this consolidation, so the component currently has no `/admin/ui-components` visibility despite being reused.
- [ ] **Minecraft Bedrock's Nintendo Switch link sends every user to the US store, and there is no single URL that fixes it.** The store row in `src/lib/products/topics.ts` points at `https://www.nintendo.com/store/products/minecraft-106679`, and the entry's own comment claims every link there "omits a locale and redirects by the visitor's region — correct from anywhere", naming only Amazon as the exception. That claim is false for Nintendo. **Verified from Finland, 2026-08-13**, in a browser and with curl, with and without a `fi-FI` `Accept-Language` header: it lands on `https://www.nintendo.com/us/store/products/minecraft-106679/` every time. Since every family this product serves is in Europe, the link is wrong for approximately all of them — and it fails *quietly*, returning 200 on a store the visitor cannot buy from, so no status-code check catches it.
  - **Nintendo offers no geo-routing URL, and this is architecture rather than a URL nobody has found yet.** `nintendo.com/` does not redirect by location — it serves a manual `/region-selector/`. `nintendo.com/fi-fi/` 404s. Europe is *separate country domains* (`nintendo.fi`, `nintendo.se`), while the UK and France sit at `nintendo.com/en-gb/` and `nintendo.com/fr-fr/`, and the Americas at `nintendo.com/us/`. There are **three different URL grammars and three different product ids** across those regions — Nordic clean slugs, European `…-1386505.html`, US `minecraft-106679` — so there is no common identifier for any single link to route *to*. The four locale-matched pages all verified 200: `nintendo.fi/nintendo-switch-perhe/pelit/minecraft`, `nintendo.se/nintendo-switch-familjen/spel/minecraft`, `nintendo.com/en-gb/Games/Nintendo-Switch-games/Minecraft-1386505.html`, `nintendo.com/fr-fr/Jeux/Jeux-Nintendo-Switch/Minecraft-1386505.html`.
  - **The obvious fix is wrong, which is why this is recorded rather than built: our locale is not the user's region.** Widening `GameStore` to carry a per-locale URL map looks like a clean answer and resolves cleanly against the locale the card already has — but locale is a *language preference* and Nintendo splits by *store region*. A Finnish family on holiday, an English-speaking parent living in Helsinki, a French speaker in Canada: each gets a confidently wrong store, and the error is invisible until someone cannot complete a purchase. A real fix needs an actual region signal, and we do not have one. The alternatives all cost something too: the region selector is correct for everyone and useful to nobody (it dumps a parent on a country list with no Minecraft on it), and hardcoding the Finnish page is right for most of the audience and silently wrong for the rest. **Rocket League already took the conservative route for this exact reason** — its per-platform list was dropped in favour of one link to the game's own global site, because a store row that 404s for half the audience is worse than a less specific link. Minecraft has no equivalent single page: `minecraft.net/get-minecraft` redirects to a *PC* product, so it cannot serve the Switch row.
  - **Two smaller findings from the same investigation, so nobody re-derives them.** Apple's Bedrock link has a milder version of the same defect — its comment claims the id-only form is "correct from any country", and it lands on `/us/app/…` with dollar pricing; the practical harm is low because tapping an App Store link on a phone hands off to the App Store app, which uses the device's own storefront, but the written claim is false and should be corrected whenever this is touched. **Cleared, do not re-investigate:** PlayStation and `minecraft.net` are both fine. The PlayStation SKU is NA-prefixed (`UP4433-…`) and was suspected of the same regional split that broke Rocket League's, but it resolves on the Finnish store at `19.95` `EUR`. `minecraft.net` looked broken under curl and is not — it redirects on `Accept-Language`, exactly as its comment says, and a test that sends none is testing the wrong thing.

- [ ] **Password policy spans the repo boundary and can drift without anyone noticing — re-verify the invariant when either side changes.** The invariant: every client-side password check stays **at least as strict** as the Supabase projects' auth policy, so the server can never reject a password the client accepted. While it holds, the `weak_password` error code is unreachable and the reset form's generic "couldn't update" copy stays truthful. Verified 2026-08-19 via the Management API (`GET /v1/projects/{ref}/config/auth`, token in `.env.local`): prod and staging both enforce min length **6**, no required character classes, HIBP leaked-password check **off** — against client minimums of **8** (parent/gedu registration, reset form) and **6** (the dormant password-update path on `PATCH /api/gamers/[id]`). Gamer *creation* is out of this invariant entirely — since 2026-08 it sets no password at all, so there is no client check there to keep in step. The half that moves invisibly is the dashboard's: raising `password_min_length` above 8, adding `password_required_characters`, or enabling `password_hibp_enabled` (which no client check can ever mirror — it's a server-side breach-corpus lookup) makes `weak_password` reachable, and the generic message then tells the user to retry input that can never succeed. If any of those change: map `weak_password` to translated copy the same way `same_password` already is — the mapping site, its comment, and a unit test showing the shape all live with the reset form.

- [ ] **A gedu cannot file a substitution request on a session that has already happened — "X substituted for me yesterday".** The gedu-facing writer requires the session date to be today or later in the product's timezone, so a substitution arranged off-platform on the day, or one nobody thought to record until afterwards, has no gedu-side entry point at all. It is out of the first cut because the admin staffing editor already answers the case it was raised for: an admin can set a sub on a past session with no request in front of it, which is the existing office-arranged path and the one gedu invoicing reads. What is open is whether the gedu should be able to file it themselves and have an admin approve rather than transcribe it — and that needs two rules the current design has no opinion on: how far back a retroactive request may reach, and what stops a gedu rewriting the staffing of a session whose report has already gone to families.

- [ ] **A sub is always paid the role's base fee, so there is no lever to make an awkward session worth standing in for.** Every substitution earns the product's per-session fee for the role substituted — the same amount the absent gedu would have earned — and when a session sits in the pool with no offers the office has nothing to put behind the second ask. Where it would live is already settled: a nullable per-session-substitution-request override, so the raised amount belongs to the one substitution rather than to the product, to the role, or to the person. Nothing writes it today, and nothing is shaped for it: the column does not exist, both the gedu pool and the admin queue read the role's fee straight off the product, and gedu invoicing has to learn to prefer an override over the base fee before one can safely be offered.

- [ ] **Translate the common-noun topic labels, so a Finnish parent stops seeing "Programming" on the shop's Topic filter.** Every topic label is an English literal in every locale — the chips, the admin picker, the product cards and the product page all show it verbatim. That is right for the brand and product names and wrong for the plain nouns. Proposed split (2026-09-25):

  | Topic | fi | sv | fr | tlh |
  |---|---|---|---|---|
  | Programming | Ohjelmointi | Programmering | Programmation | ngoq chenmoH |
  | AI | Tekoäly | AI | IA | De'wI' val |
  | Esports | E-urheilu | E-sport | E-sport | Quj may' |
  | Digital Safety | Digiturvallisuus | Digital säkerhet | Sécurité numérique | De'wI' Hung |

  Everything else stays English everywhere: Minecraft Java/Education/Bedrock, Fortnite, Rocket League, Pokémon GO and Roblox Studio are product names, and the grouped "Minecraft" chip stays "Minecraft". **Open question before building: Creator Studio and Game Studio** are treated as our own programme names; if they are marketed under local names in Finland or Sweden, they move to the translated side under those names. **The shape is already sketched in the header of `src/lib/products/topics.ts`**: a topic carries either a literal label or a message key (the `labelKey` variant), so brand names can never be translated by accident, and label resolution changes in one place because nearly every read goes through the topic-label hook. The work: the variant in the registry, a `topics` namespace in all five catalogues, the hook resolving either form, a check of the few places that read a label directly (anything rendering outside React, such as a mail, needs a translator-taking resolver instead of the hook), a topic unit test asserting every keyed topic has a message in every locale, and rewriting the comments and `docs/architecture/products.md` that call the English-only decision settled.

- [ ] **The MCP picture uploader is English-only and always dark, whatever the admin's chat is.** Everything else an admin meets through the MCP follows their language — the AI answers in it, and the sign-in and consent pages are Sogverse's translated pages — so a Finnish admin's one switch into English is the uploader's labels and status lines, shown as a dark card even in a light chat. The host hands the view both the user's locale and its light/dark theme when it renders it, so the fix is local to `packages/mcp-image-uploader/`: carry its dozen strings in the site's locales with English as the fallback, and give it a light scheme chosen by the host's theme. Rebuild and commit `dist/` afterwards, as the package's freshness check requires.

- [ ] **The admin WhatsApp page is hidden from the sidebar, not removed — decide whether it comes back or goes.** Taken off the rail on 2026-10-02 because nobody uses it and it took up space. The page (`/admin/whatsapp`), its route constant, its API routes and `src/services/whatsapp/` are all still live and reachable by URL; only the sidebar entry and its `sidebar.whatsapp` label went. To bring it back, re-add the entry to the admin list in `src/components/layout/sidebar.tsx` (and the label to all five catalogues — it is the brand name in every one). If it is not coming back, delete the page and everything behind it rather than leaving an unreachable feature to rot; its page is also one of the known sites in the error-localization item above.

- [ ] **Sweep all copy in `messages/` against the `sog-brand-voice` skill, in every locale in one pass.** Mikko's About rewrite, his room ruling and Sylvie's French "gamer" ruling are all in (Nov 2026), so nothing blocks it. Strings nobody rewrote still break the skill. Known cases:
  - **"session" → "lesson"** in family-facing copy (fi *kerhokerta*): the skill says a gamer joins a **club** and attends a **lesson**, the two are not synonyms, and no third word is invented. The app mostly says "session": My SOG, the emails, the prep guide, the dashboard FAQs. "session" stays as an identifier in code and the database.
  - **Dashes** in strings nobody has touched, e.g. the gamer FAQ question "…virtual room — what do I check?".
  - **"voice room" in strings outside `messages/`:** the API errors under `src/app/api/voice/`, the preview scene titles, and the email registry's "Hybrid (site and voice room)".
  - **Swedish:** "gamer" vs "spelare" in the UI is undecided, and "ett direkt virtuellt rum" needs rewording.

- [ ] **A sentence that ends on a formatted date can print two full stops.** Finnish writes a short date as "la 24.10." and French abbreviates months as "oct.", so a message ending `{date}.` renders "la 24.10.." or "sam. 24 oct..". Seen in the My SOG cancelled-sessions notice (`activityCard.cancelledAhead`), whose full stop arrived on 2026-09-28 when the line became a sentence; English and Swedish escape it only because their sentence ends on a verb. In all three languages the rule is one full stop: the abbreviation's own also ends the sentence. It is a class rather than one string — about twenty Finnish admin strings end in `{date}.` too, and whether each doubles depends on the format its date is given — so the fix wants deciding once: either no message ends on a date, or the full stop is added only when the formatted date does not already end with one.

- [ ] **Six more pages hand-build the centred end-state card that `OutcomeCard` (`src/components/ui/`) now draws.** The cancel-link page and seat-offer use it; these still carry a private copy of the same icon, title, body and full-width button, so the look can drift between them:
  - the PIN notice (`src/components/pin/`), shared by the change, reset and unlock flows — the easiest to fold in;
  - OAuth consent's unavailable and refused outcomes (`src/components/oauth-consent/`);
  - the Discord and Slack link outcomes (`src/components/discord-link/`, `src/components/slack-link/`), which show a brand mark rather than a lucide icon, so the card's icon has to accept one first;
  - the verify-email page;
  - the two not-found pages.

  When SOG-UI's empty-state adoption comes up, the card is its input and this sweep is its call-site list.

- [ ] **The Stripe webhook still reads two shapes of an event, and since the re-pin only two things send the old one.** Production's and staging's products endpoints are both pinned to the app's API version (production since 2026-12-15), so a live event arrives in the shape the SDK's types describe. The readers for an invoice's subscription and a subscription's period end still accept the earlier placement, for the Stripe CLI's local listener, which forwards at the account's default version, and for an event created before the re-pin that somebody resends by hand; the endpoints that were pinned to the earlier version are deleted, so nothing retries one. To remove the earlier placement: switch the local listener to `--latest` (in CLI 1.56.1 it delivers events in the latest API version, which can run ahead of the pin), delete the either-shape types and the fixtures that exercise them, and make a missing field throw. Without the throw, a pre-re-pin event that was never processed and is resent by hand is answered 200 while recording no renewal, or blanks the stored period end; one already processed is answered before its shape is read. Fetching the object from Stripe by id, as the pause handling does, is the alternative that makes the payload's shape irrelevant.

### Locations: one seeded table, browsed and searched on the server

Every supported country is seeded complete from GeoNames and admins never hand-type a place name: everything above a `site` is seed data, and a site is the only row the app creates (see `src/services/locations/CLAUDE.md`). Follow-ups:

- [ ] **`LocationFormDialog`'s edit mode has no caller.** The admin site page renames a location now, so the hook and the `PATCH /api/admin/locations/[id]` route behind it are live — but the dialog's edit branch is not: its one call site (`src/components/admin/products/site-picker-dialog.tsx`) only ever opens it to add a site. Remove the branch, or point something at it.
- [ ] **Consider enforcing site-only creation server-side.** `POST /api/admin/locations/create` is the only route that inserts a location, and `createLocationBody` (`src/services/locations/locations.contracts.ts`) still accepts any `location_type` — the site-only restriction is UI-only, so a scripted admin call could still create a region or a municipality by hand and put an unofficial row in seeded reference data. Tighten the contract to `type === 'site'` if we want the invariant enforced at the API.
- [ ] **A gedu's coverage is read back unbounded, then saved by delete-and-reinsert, so a truncated read would delete ticks silently.** The coverage read (in `src/services/gedu-locations/`) selects every one of a gedu's rows with no count and no paging, and PostgREST stops at `max_rows` (1000) without an error. The editor then shows fewer ticks than are stored, and the next save — which deletes the gedu's whole set and writes back what is on screen — erases the rest, with nothing logged. Nobody ticks 1000 places, so this cannot happen today; it is here because when it does, it fails as lost data rather than as an error. The fix is minutes: walk the read through the shared paging primitive in `src/lib/supabase/`, which requests the exact count and refuses a short result.

### Family multi-select checkout — one flow for several family members

Today one seat is one flow: a parent buying for themselves and two children goes through
signup three times, exactly as buying for three children does. Now that a parent can hold a
seat of their own (see `docs/architecture/products.md`, "Audience"), the case is a little
commoner than it was — a family event where everybody goes is the shape that wants it — so
it is recorded rather than dropped.

**Deliberately deferred, and twice narrowed without getting tight enough to build.** The
second narrowing was to the money-free variant only (free events, external-contract
municipality clubs), where an atomic multi-insert avoids Stripe entirely and the whole
thing is one RPC. Even that variant does not escape the product decision below, which is
why it was kept out rather than shipped small.

- [ ] **Decide the seat-shortfall behaviour — this is the blocker, not the plumbing.** One
  seat left, two family members selected: is it all-or-nothing with an error that says so,
  or does it place one and put the other on the waitlist? The first is predictable and
  refuses a parent something they could have had; the second gets everyone a place of some
  kind and silently splits the family across two states in a flow they asked to be one.
  Both are defensible and neither is obviously right, which is exactly why nothing was
  built.
- [ ] Once decided, build the **free path first** — it is the natural follow-up shape, and
  nothing in the shipped schema resists an atomic multi-insert RPC: seats are keyed by
  participant, the uniqueness and the seat count are per row, and the product lock already
  serializes the whole transaction. The paid path is a separate question (one Checkout
  Session covering several seats, and what a partial failure means there).

### Localize the line-item name on the Stripe Checkout page

**Core problem:** a parent should see what they're buying named in the locale they expect, whenever the product has a translation for it. Today they don't — the headline **line item** on the Stripe Checkout page shows the cached Stripe Product's name, which is resolved at `DEFAULT_LOCALE` (`en`) rather than at the viewer's locale, so the fallback chain collapses to `en → first translation` with **no viewer step**. So a Finnish parent who saw "Minecraft-kerho" throughout the app — and now gets Finnish Checkout chrome and a Finnish subscription *description* — still sees the **line item** in English. Two languages for the same product, stacked on one page.

**Scope: all paid products** (was "subscriptions only"). Camps and events used to escape this by building their line item inline via `price_data.product_data.name` at the parent's locale. That exemption is gone: they now reference the same shared Stripe Product as clubs, deliberately trading the localized name for a coherent product catalogue and a correct VAT tax code. Scope this work as all paid products, not just subscriptions.

The seam exists *because* Stripe subscriptions must reference a persistent Price → Product, and we keep **one shared Stripe Product per product** (`ensureStripeProductForProduct`, found by `metadata.product_id`) — clubs, camps and events alike. That single Product carries one name, shared across all locales, set at first sale and thereafter reconciled to `DEFAULT_LOCALE` on later purchases (camps/events every purchase, clubs on first sale or price change).

**Hard limitation that caps the value of any fix:** a live subscription's line item is bound to its Price → Product, which is **immutable**. So any fix only makes the name match **at signup**; if the parent later switches their app language, the existing sub's line item stays in the language they bought in. Stripe cannot retranslate a live sub.

**Two ways to fix, if/when picked up:**
- **A1 — per-locale cached Products/Prices.** Migrate `product_subscription_prices` PK `(product, currency)` → `(product, currency, locale)` (+ `locale` column, backfill `'en'`); thread the parent's resolved locale through `getOrCreateSubscriptionPrice` / `ensureStripeProductForProduct` (name via `resolveTranslation(translations, locale)`); route passes locale. Keeps **Stripe Product ≈ product**, so native Dashboard "revenue by Product" reporting still works, and every minted Product still carries its VAT tax code. Cost: a migration + Stripe objects multiply by `locale × currency` (lazy).
- **A2 — inline `price_data` per checkout (no migration).** Replace `line_items: [{ price: cachedPriceId }]` with inline `price_data` (currency + `unit_amount` + `recurring: {interval:'month'}` + `product_data:{ name: localizedName }`). Stripe mints a fresh Product+Price per checkout, named in the parent's resolved locale. **Read the warning below before picking this.**

  **Warning — A2 reverses a deliberate decision and can reintroduce a VAT bug.** The finance-data work moved *away* from inline products precisely so every product carries an explicit `tax_code`; without one, Stripe falls back to the account default and camps get billed at the standard 25.5% instead of the reduced 13.5% — which is the bug that shipped once already and cost real margin. If A2 is adopted, the inline product **must** set `product_data.tax_code` from the same mapping (verified to work: an inline product retains its tax code, its inclusive tax behaviour and its localized name). Two further costs: **every subscription becomes its own Stripe Product** (Products scale with subscribers, not products), which *removes Stripe's native per-product reporting* — club rollups would need Stripe Sigma grouping by metadata, or our own DB — and a product only exists once someone has bought it, which removes the pre-sale "is this camp categorised correctly?" check that finance relies on.

**Stripe limits checked (not a blocker):** Stripe imposes **no cap** on the number of Products/Prices; only rate limits (25 req/s endpoint, 20/s Search) and a 20-items-**per-subscription** cap (irrelevant — our subs are single-item). So A2's object proliferation won't break anything; its real costs are the VAT and reporting ones above. Note the Search-call arithmetic: *every* paid checkout now performs a `products.search`, one-off and subscription alike, so A2 would drop that call rather than avoid adding one.

**Deferred deliberately** — the customer base is small enough that the English line item is an acceptable edge for now. That judgement was made when this affected subscriptions only; it now affects camps and events too, so the surface is wider than when it was first accepted, and camps are the products families buy in a burst each spring. Recorded so the tradeoff (A1 keeps product-level reporting and the tax code; A2 is less code but trades reporting away and must carry the tax code by hand) is captured when someone revisits.

The platform is deliberately locked to EUR. Admins author prices in EUR, customers see EUR, and our records (`payments`, `family_subscriptions`) are in EUR. Stripe Checkout's **Adaptive Pricing** (enabled in `src/app/api/checkout/products/create/route.ts`) already presents each customer their local currency and settles us in EUR at the price we set — so "buy in another currency" works today without us modelling other currencies internally.

The **data model was kept currency-agnostic on purpose** so this is reversible: `product_prices`, `payments`, `family_subscriptions`, and `product_subscription_prices` are all still keyed/columned by `currency` (the `IN ('eur','gbp','usd')` CHECKs were left in place), and the service/data layer (`buildPricingOption`, `formatProductPrice`, `getMyFamilySub`, `getOrCreateSubscriptionPrice`, `computeSinglePaymentAmount`, the checkout route, the webhook) all still take/thread a `currency`. What was deleted is only the **selection/authoring layer**.

The seam is `SUPPORTED_CURRENCIES` in `src/lib/constants/currency.ts`. To turn currencies back on:

1. **Widen the constant.** `SUPPORTED_CURRENCIES = ["eur", "gbp", "usd", …]` and add matching `CURRENCY_CONFIG` entries (symbol + label). This alone re-activates the validate/build loops in `product-build.ts` (they iterate `SUPPORTED_CURRENCIES`) and the per-currency `family_subscriptions` lookups.
2. **Restore the customer currency selector.** The picker + provider were deleted — recover them from git (the EUR-only-checkout branch / its merge commit): `src/providers/currency-provider.tsx`, `src/hooks/use-currency.ts`, `src/components/layout/currency-picker.tsx`, plus the `CurrencyProvider` wrapper/export in `src/providers/index.tsx`. Re-point `signup-panel.tsx` and `product-browse-card.tsx` from the `DEFAULT_CURRENCY` constant back to `useCurrency()`, and re-add `<CurrencyPickerRow />` in `pricing-panel-view.tsx`.
3. **Restore persistence + detection (optional).** `src/app/api/user/currency/route.ts` (writes `profiles.currency` — the column was kept, still unused), the `"currency"` cookie logic, and `detectCurrencyFromLocale()` in `currency.ts`. Only needed if you want the chosen currency to stick across sessions/devices.
4. **Restore the admin per-currency UI + FX suggestion.** Re-add the currency tabs, `manualEdits`/`activeCurrency`/`focusCurrency` to `FormState` + `product-build.ts`, and the FX auto-fill trio: `src/components/admin/products/pricing-block-fx.ts`, `src/app/api/admin/fx-rates/route.ts`, `src/services/products/fx.queries.ts`. All recoverable from git.
5. **Restore i18n keys:** `common.selectCurrency`, `admin.products.pricing.{currencyPickerLabel,fxSuggested}`, `productDetail.pricing.pricesIn` across all five locales under `messages/`.
6. **Decide on Adaptive Pricing.** Once you present multiple currencies *yourself*, decide whether to keep Adaptive Pricing on (it can still convert into currencies you don't list) or turn it off and rely solely on your authored per-currency prices.

**Gotchas / things that did NOT change (so re-enabling stays safe):**
- We do **not** record the customer's presentment currency. `payments`/`family_subscriptions` store EUR (our settlement currency) because, under single-currency settlement, Adaptive Pricing settles us the exact EUR price we set. If you later want "what the customer actually paid", it's in `session.presentment_details` (`presentment_amount` + `presentment_currency`) on the webhook event — capture it then; it needs a small schema add.
- Stripe `Price` objects are immutable. `getOrCreateSubscriptionPrice` lazily creates one EUR Price per product and **replaces** it when the admin changes the amount, so new checkouts follow the catalogue. Existing subscribers keep the Price they bought on — nothing migrates a live subscription to the new amount, so a club can be advertised at one price while some parents keep paying an older one indefinitely.
- Legacy `product_prices` rows in non-EUR currencies (from before the lockdown) are harmless and ignored — `existingFormState` only loads the `eur` row.

### Product image renditions — then re-enable AVIF

**What the catalogue already settled.** A product picture is a catalogue entry, and an entry's object is named by the sha256 of its bytes — so uploading the same picture twice resolves to one object and one row, and a bucket URL's bytes can never change. The two admin product routes no longer touch storage at all: they write a link, and `products.image_path` is derived from it by a database trigger that application code must never write around. The duplication that motivated half of the original item is therefore gone by construction, and the one-off fold-in has run: the prod audit (2026-08-19) found 104 referenced objects that were only **44 distinct images** by bytes — one 996 kB PNG stored 23 times, another 209 kB PNG stored 22 times, so 43 of 82 visible products wore two pictures through 43 distinct URLs, paying browser, optimizer and unfurl-cache costs once per copy. Staging held 15 distinct images over 15 paths. Orphans (6 prod, 30 staging) were deleted as a one-off that same day.

**What is left is the re-encode, and only the re-encode.** Nothing is re-encoded anywhere: an entry's object is the admin's original, up to the 4 MB upload cap, and that original is what every optimizer origin fetch pays for. It is also why AVIF is still off — `next.config.ts` records the pricing, that the first visitor to each image-and-width pays a slow encode in front of the LCP hero, and a slow encode over a 4 MB input is exactly the case that made it unaffordable.

- [ ] **Serve a capped WebP rendition beside the original, and keep the original.** Roughly 1600px wide at q≈80, landing at 150–250 kB. The original stays as the master (moved private if nothing needs it public) because it is the only thing a future rendition size can be derived from; the rendition is what the shop serves. This adds **a path per entry and changes no identity** — an entry is still its bytes' hash, so dedup, the immutable-URL contract and the trigger-derived column all keep working unchanged.
- [ ] **Then flip `formats` back to `["image/avif", "image/webp"]`.** The recorded objection was the cost of a first encode over an unbounded input; with a capped rendition as the source it dissolves at any traffic level.
- [ ] **Direct-to-storage upload, once originals may exceed 4 MB.** The upload route carries the file through a Vercel function today and function bodies stop at roughly 4.5 MB. A phone photo goes straight past that, so a signed direct upload is part of this step rather than a later one — the rendition work is what makes bigger originals worth accepting.
- [ ] **Decide the shape against the gedu session-photo pipeline, which has since landed.** That feature was the second consumer, and it settled its own answer instead of waiting for this step: client-side normalization at the edge of trust — decode, capped-edge downscale, JPEG re-encode (which strips metadata for free) — with the normalized image as the master and no server rendition machinery. Adopting that module for admin uploads is the candidate shape here; HEIC, stripping and retention were all decided there and no longer constrain this item.
- [ ] **Fold the session, chat and team photo uploads onto the image purpose registry's shared ingest**, when the next upload surface is built and can prove the shared ingest on a real consumer. The three routes work and differ deliberately today; rewriting them earlier buys a cleaner tree at the price of a regression surface across chat, the session feed and team profiles with nothing visible to show for it.

### WhatsApp Service Layer Extraction

The send route (`src/app/api/admin/whatsapp/send/route.ts`) and webhook handler (`src/app/api/webhooks/whatsapp/route.ts`) perform direct Supabase inserts/upserts instead of delegating to `WhatsAppService`. The webhook also contains business logic (message parsing, error code mapping, status transformation) that belongs in a service or utility layer.

- [ ] Add server-side methods to `WhatsAppService` (e.g., `storeOutboundMessage()`, `upsertInboundMessage()`, `updateMessageStatus()`)
- [ ] Extract `extractMessageContent()` and error-code mapping from the webhook into `src/lib/whatsapp.ts`
- [ ] Update both route handlers to delegate persistence to the service

### Adopt `useTimezone()` + `useNow()` across the app

The family enrollment cards and the hook behind them (`src/components/family/`) are the reference implementation for the new pattern that lets a date/time render correctly during SSR — no hydration-mismatch dodge via null states, no "skeleton until post-mount" gating.

**The pattern:**

- `useTimezone()` (from `@/providers`) returns the viewer's IANA zone, resolved from the `timezone` cookie server-side and reconciled with `Intl.DateTimeFormat().resolvedOptions().timeZone` after mount. Cookie-only, environmental (no profile column) — see `src/providers/timezone-provider.tsx`.
- `getServerTimezone()` (from `@/lib/timezone.server`) is the server-side equivalent: same cookie, same fallback. Use it in any Server Component or server helper that needs the viewer's zone — SSR and the first client render then read the same value through different accessors.
- `useNow()` returns a `Date` seeded from the server's request-time wall clock and ticked client-side every 30s. SSR HTML and the first client render match because both consume the same prop — see `src/providers/now-provider.tsx`.
- Date/time formatting: `formatDate` / `formatTime` (`src/lib/date-format.ts`) now *require* an explicit `timeZone` (the viewer's) so the rendered string can't fall back to the runtime default; a genuinely zoneless calendar date uses `formatDateOnly` instead.
- Age computation: `computeAge(birth, timeZone)` requires the zone — there's no default. Client callers pass `useTimezone()`, server callers pass `await getServerTimezone()`.
- Server prefetch: pages that need first-paint data should fetch in the server component and pass it as `initialData` into the consuming React Query hook (the family dashboards' row read is the worked example). The cache seeds without a `<HydrationBoundary>` and mutation-driven invalidation keeps working unchanged. **A prefetch that fails must seed `null`, not `[]`** — an empty array is a claim that there is nothing, which paints a settled empty page that silently heals later; `null` says "unknown", and the shell marks it stale so the client refetches.

- [ ] For components that compute "is this live right now?" / "starts in N minutes" with a per-component `useState + setInterval`, swap to `useNow()`. (`countdown-clock.tsx` is the only remaining candidate and deliberately ticks at 1s for sub-second perception — `useNow()`'s 30s cadence is too coarse, so it likely stays as-is.)
- [ ] Once the bulk of UI surfaces consume `useTimezone()`, flip `NextIntlClientProvider`'s `timeZone` prop in `src/providers/index.tsx` from `DEFAULT_TIMEZONE` to the live value so `useFormatter().dateTime()` follows the same source of truth (today it still hardcodes `Europe/Helsinki`; the comment in the file flags this).
- [ ] Consider the pages that still show a client-side React Query skeleton on load and would benefit from the server-prefetch + `initialData` pattern; adopt page-by-page. Drop the per-page skeleton at the same time so the win is visible. (The family dashboards and the family product page have both been through this and are the shape to copy.)

### Dead-code detection (knip) — reconsider

We keep circling back to wanting an automated dead-code check (unused exports/files/deps). Knip has been evaluated several times before for various reasons and not adopted; parking the latest analysis here so the next pass starts from it rather than re-deriving.

**The goal is dead-code detection, and `import/no-unused-modules` (eslint-plugin-import) is the wrong tool for it in this repo.** Measured 2026-06-22 by running the rule standalone with `{ unusedExports: true }` + the TS resolver over `src/ tests/ services/` (540 files): **299 flagged**. That number is not trustworthy:
- **~95 are Next.js framework entry points** — `export default` pages, route `GET`/`POST`, `metadata`/`generateMetadata`/`generateStaticParams` under `src/app/`. The framework invokes these by file convention, never by `import`, so the rule calls them unused. They're load-bearing; unexporting them breaks the route/page. Pure false positives that you'd have to allowlist forever.
- **Barrel + dynamic-import blind spots** — the rule mis-follows `export *` re-export chains, so a symbol consumed through a barrel looks unused at its source file; and variable-path dynamic `import()` (e.g. `src/i18n/messages.ts` lazy-loading message JSON) isn't traced. These are *false negatives that look like findings* — removing them breaks real importers.
- **Mechanical removal is not safe** — separate from the above, turning `export const X` into `const X` leaves an unused module-local that trips our `@typescript-eslint/no-unused-vars` (error), so the real operation is *delete the declaration*, which raises the bar on certainty. After discounting framework + the intentional `types/` barrel aliases (53), only ~150 are even plausible dead leaves, each needing a human glance.

**Knip is the better-fit tool** if/when we pick this up: its Next.js plugin auto-treats app-dir pages/routes/metadata as entry points (kills the ~95), it follows barrels and dynamic imports properly (kills the blind spots), and it finds more in one pass — unused *files*, unused exports, and unused/unlisted `package.json` deps. It reports, never auto-deletes. Tradeoffs vs. ESLint: it's a separate CI step (`npx knip`), no live editor squiggles, and another tool in the chain — likely part of why prior passes didn't land.

**Strategy regardless of tool: ratchet, don't boil the ocean.** Don't clear ~150 historical hits in one risky PR. Mark intentional-but-unimported exports as deliberate (knip honors a `// @public` JSDoc tag, or config `ignore` — this is where the `types/` aliases go), drive it to a true zero, then make CI fail on any *new* finding. The value isn't the one-time cleanup, it's preventing the next orphan export from landing. (Knip is accurate enough that a real zero is reachable; the noisy ESLint rule basically never gets there.)

If we ever specifically want it *inside* ESLint for editor feedback: `import/no-unused-modules` set to `warn`, **exclude `src/app/**`**, never auto-delete from its output (barrel blind spot), ratchet the same way. Weaker, but single-toolchain.

### Leaving a group voice room — always return to the product page?

**Undecided, and the undecidedness is the point: this is a UX judgment, not a
defect.** Today the Leave button returns you to wherever you launched from (the
voice route reads a `?back=` query the shared Join button fills in with the
current pathname, falling back to the role dashboard). The proposal is to make
the destination a property of the *room and the viewer* instead: a gamer or
parent always lands on their family product page, a gedu always lands on the
group's workspace, however they got in.

**The case for.** The product page is where the work *after* a session lives —
families read session reports there, gedus take attendance and write notes.
Someone who joined from a dashboard is dropped back on a tile grid and has to
navigate to the page they now actually need.

**The case against.** "Back" that doesn't go back is disorienting, and it breaks
the one expectation the affordance sets. A parent who dipped into a room from
their dashboard to check on a child may want the dashboard, not a page about one
enrollment. We have no evidence either way, which is why this is parked rather
than built.

**If we pick it up, the investigation is already done — don't redo it.** The
approach that works keeps the `backHref` prop and changes what callers pass; no
database work is needed, because every call site already holds the enrollment
id and product type that the destination is built from. Three of the five
in-scope call sites are already correct (both product-page bodies pass or
default to their own page; the gedu dashboard card already passes the
workspace), so the change is essentially one prop on the family enrollment card
plus the two items below. The alternative — deriving the destination server-side
in the voice route — was rejected: it needs a group-to-product lookup on a page
that does no database work today, and the family product page is keyed by
enrollment id rather than product id, so it needs a second query on top.

- [ ] Pass the family product page as `backHref` from the enrollment card on the
      parent and gamer dashboards (the card already carries the href it links to)
- [ ] **The switch-to-gamer path emits no `?back=` at all.** A parent joining
      their *child's* room goes through the profile-switch dialog, which
      redirects to a bare voice URL — so that child always falls back to the
      gamer dashboard on leave, whatever we decide here. The fix can't reuse the
      card's own href (that one points into the parent's root); it has to be the
      gamer's copy of the same enrollment
- [ ] Consider making `backHref` required and deleting the current-pathname
      default, so the rule is enforced by the type system rather than by each
      call site happening to pass the right thing. Without this the change is a
      behavior swap, not a simplification — the two product-page bodies are
      correct today only because they happen to sit on the page they'd send you
      to. Cost is that the remaining callers (both product-page bodies, plus the
      admin group card, which is outside this rule) must name a destination
      explicitly
- [ ] Guard the `"#"` sentinel. An awaiting or unplaced seat carries `"#"` as its
      open href, and `"#"` survives the internal-path safety check and resolves
      to `"/"` — the public marketing home page. Unreachable today (the awaiting
      arm of the Join button renders a disabled button before the link branch),
      but it stops being a coincidence the moment `backHref` becomes the
      load-bearing value rather than a fallback
- [ ] Admin is deliberately out of scope. The admin group card passes nothing and
      the pathname default already lands on the admin product page, so it needs a
      decision only if the default is deleted

**Delete this item if we decide against the change** — a `[ ]` here means the
question is still open, not that the work is owed.

- [ ] **`cursor-not-allowed` is written on our disabled controls and shown by none of them.** The global interactive-cursor rule in `globals.css` decides the cursor for every button, link, label-with-checkbox and checkbox, and its disabled half sets the plain arrow; both halves are more specific than a Tailwind cursor utility on the element, so the `cursor-not-allowed` / `disabled:cursor-not-allowed` classes on inputs, textareas, the date picker, the password input, the rich-text editor and the enrolment picker's refused rows are dead — the arrow is the app's real disabled cursor. That is fine as behaviour and a trap as code: the classes read as though they do something, a future component will copy them expecting the not-allowed cursor, and the day someone lowers the global rule's specificity every disabled control changes cursor at once. Pick one — the arrow, which is what ships — and make the stylesheet the only place the disabled cursor is decided: delete the utilities, and fail lint on a `cursor-*` utility outside `globals.css` so the two cannot disagree again.

- [ ] **Alignment by pixel nudge is the app's prevailing idiom, and it is wrong at every size but the one it was tuned for.** A 2026-09-10 sweep found roughly fifty sites lining an element up with a text line by offset: ~38 icons beside text carrying `mt-0.5` inside `flex items-start` (the same 2px on 14px to 28px glyphs against three text sizes, so most are already off, just not visibly — `ui/alert.tsx`'s status line branches the number per size, which is the tell); six checkbox/radio rows hand-assembling the shape `CheckboxRow` exists to stop, sanctioned by `ui/checkbox.tsx`'s own docblock, which names `mt-0.5` as the way to position it; inline glyphs raised onto a baseline with `align-[-1px]` or a negative margin; five docs-page badges pinned to a paragraph line; and four `min-h-[20px]`-style heights reserving "one line" as a number. Two primitives retire nearly all of it: a leading-glyph slot — a column one line tall that the glyph centres in (`flex h-[1lh] shrink-0 items-center`, what `CheckboxRow` now does for its box) — and `align-middle` for inline glyphs. Order of value: the checkbox docblock (it teaches the nudge), `ui/alert.tsx` (one edit corrects dozens of renders), `CheckboxRow`'s own hint icon and the FAQ chevron, then the family-facing cluster (`EnrollmentCard`, `SeatOfferBlock`, `FamilyProductPageBody`, the signup panel, the gamer sign-in radios, marketing preferences); the admin one-offs fall out for free once the slot exists. Regenerate the surface with `grep -rnE '\b-?(mt|mb|ml|mr|pt|pb|pl|pr)-(0\.5|px|\[[^]]+\])' src --include=*.tsx` plus the `top|translate|align-\[|leading-\[|(min-)?h-\[[0-9]+px\]` variants, and finish per the correctness-by-mechanism rule: a lint check that fails a sub-unit margin on an `svg` or a checkbox, so the pattern cannot return.

- [ ] **A URL that matches no route sends a signed-out visitor to the login page instead of a 404.** The proxy decides "public" from its public-route list, so a path on no list at all — a mistyped link, or an old SOGGA `/blog/<slug>` or `/lessons/<slug>` URL search engines still send people to — is treated as a protected page and redirected to `/login?redirect=…` (verified on prod 2026-12-04, `/en/this-page-does-not-exist` included). That contradicts the locale rule that an unknown path gets a 404 in the reader's language, and it did harm: in the Google sign-up investigation, about 10 of 52 abandoned sign-ups were search visitors bounced to login from old article links who pressed "Continue with Google" to read on. The fix is in `src/proxy.ts`: use the route-template match it already computes to tell "exists but needs sign-in" (still the login redirect, real protected pages unchanged) from "exists nowhere" (the localized 404), with proxy tests for both. Decide with the owner whether the old SOGGA article URLs should instead 301 to the Library or the shop.

### Multi-Parent Gamer Linking

Currently the only way to link a parent to a gamer is when the parent creates the gamer via `POST /api/gamers/create`. To support a second parent linking to an existing gamer:

- [ ] Choose an authorization mechanism (invite code, existing parent approval, or admin-only)
- [ ] Create a server-side API route (e.g., `POST /api/gamers/link`) that validates authorization before inserting into `parent_gamer` using the admin client
- [ ] Add UI for the chosen flow (e.g., "Share invite code" button for existing parent, "Enter code" form for second parent)

## The OG cards' partner marks are hand-copied, and nothing checks the copy

- [ ] **The Open Graph cards draw the SOG, Roblox and Lynx marks as path data copied by hand into `src/components/og/marks.tsx`, and the only thing standing behind "verbatim from the vendored SVG" is a comment saying so.** A reviewer of that file reads path data, which nobody can check by eye, and a reviewer of the card looks at the picture, where a dropped subpath or a mis-set fill reads as "roughly the logo". A partner mark is the one asset where roughly is a breach of the usage rules we agreed to. Derive the inlined marks from the SVGs under `src/assets/` at build time instead of copying them, so the vendored file is the only source and a re-cut mark cannot drift from it; and add a check that renders each card and compares the mark's region against a rendering of the source SVG, so the thing that is reviewed is the thing that ships. Until then, any re-cut of a mark re-copies it and eyeballs the card, which is what the comment currently asks for.

## The filled button on Gmail iOS is unverified, and it is the one that matters

Everything else about how our mail renders is now either machine-checked or has
been looked at on a real client. This has been neither, and it is the highest-
stakes surface we have: the filled brand button is what password reset and
email verification ask the reader to press.

The mechanism is known even though the outcome is not. The pin that keeps that
label near-black is scoped to a selector that reaches Gmail's web and Android
clients and **not** its iOS one, so on an iPhone the label falls back to its
inline colour with nothing defending it. If that client flips label colours the
way Android did — the original "sometimes white, sometimes black" fault — the
arithmetic is unforgiving:

| | contrast |
|---|---|
| `#121212` on brand orange, as authored | 9.58:1 |
| `#ffffff` on brand orange, if flipped | **1.96:1** |

At 1.96:1 the label is not hard to read, it is absent. **No label colour
survives that flip** — the two candidates are 9.58 and 1.96, with nothing usable
between them — so this cannot be designed around from here. It has to be seen
first.

- [ ] **Get one screenshot of the components reference from any iPhone.** Send
  it from `/admin/testing` to anyone who has one. The controls at the top of that
  mail are what make a single photo conclusive: if the filled button's label is
  black, the exposure was theoretical and this item closes with a note saying so;
  if it is white, we have a live fault on the two mails that recover an account.

Worth being clear that this is **not a regression** — it predates the house-style
work, which neither introduced nor fixed it, and it improved iOS in three other
ways along the way (the footer's contrast, both panels' declared fills, and the
addresses clients were linkifying). What changed is that the risk is now written
down instead of unnoticed.

A second, looser worry rides along: Gmail iOS is reported to full-invert email
that is already dark. If our card inverts to light, brand orange sits at
1.67–1.96:1 against it, which would take the header lockup with it. The selector
fact and the contrast figures above are solid; that behaviour is reported rather
than measured, and the same screenshot settles it.

Apple Mail is expected to be fine and for a real reason rather than luck: the
shell sets `color-scheme` and `supported-color-schemes`, which is exactly the
mechanism Apple Mail honours to skip its own adjustment. Gmail ignores those
tags, which is the whole story.

## The mail spends brand colour where SOG-UI says it may not

A 2026-09-11 check of the email components reference against SOG-UI found five
constructs that the reference presents as correct and the library forbids. All but
the reference's own section titles change how live mail looks, so each is a ruling
to make before it is a fix.

- [ ] **A person's name is set in amber inside a sentence.** The name helper paints
  act as ink in body copy, in six product mails (the session report's gedu and
  group names are the visible case). SOG-UI: act is "never body copy or a small
  link — it is a fill and a mark", and anything a reader reads through is ink.
  The email doc also says there is no specimen of brand-coloured body text, while
  the reference shows one. Likely answer: bold ink, the shape the product name
  already takes.
- [ ] **The inline link is amber.** Same rule, and SOG-UI names links among the
  things that stay ink. Likely answer: ink with its underline as the affordance —
  which also retires the recorded mismatch between the link's unpinned amber and
  the name's pinned one.
- [ ] **The reference's own section titles are amber.** A heading in a brand colour
  is the defect SOG-UI's hero-headline departure is drawn narrowly enough to catch,
  and the reference is the page that shows only what is correct. Likely answer:
  ink.
- [ ] **The world (violet) button is spent below the header, beside an amber one.**
  The seat-offer mail fills Accept in violet and puts the amber My SOG button under
  it. SOG-UI: world is never the main call to action, and "a violet button on a page
  with an act one asks the reader to guess"; a parent-tier surface spends a second
  colour only "with an intent stated beside the site that spends it" (the header's
  violet rule is the one such intent a mail states); and the email doc says nothing
  below the header spends a second colour. The email helpers' own rule that "a
  second filled button says the opposite, whichever brand colour fills it" is
  contradicted by the same mail. SOG-UI leaves which colours a button may wear to
  its Button adoption, so the ruling may belong there. Decide between an outlined
  Accept (and then whether the `secondary` variant has any legal use left in mail)
  and a stated intent beside the seat offer's row that justifies the violet.
- [ ] **The info callout's coloured label has no glyph.** SOG-UI: a label set in a
  status hue sits beside a glyph in the same hue, so removing the colour loses
  nothing. The email helper declares the omission locally (a mail has no icon
  system), but the app's brand rule recognises a departure only where SOG-UI's own
  source declares it. Decide between a mail-safe glyph (a hosted PNG, subject to the
  images rules) and moving the declaration into SOG-UI.

## Safety mechanisms our copy cannot yet claim

Safety copy states checkable mechanisms, never intentions, and only mechanisms verified true (the `sog-brand-voice` skill) — so a safeguard we want but do not have is a feature, never a sentence. These two came out of the 2026-08 brand audit as exactly that shape: the copy reaches for them, and they are not true enough to write down yet.

- [ ] **A Gedu can reach a family, and nothing guarantees they never see the parent's email or phone number.** The guarantee worth stating — a Gedu contacts a family *through the platform*, never through the parent's own contact details — is already how the session report behaves: the mail is composed and sent server-side, and the gedu who wrote it never handles an address. What is missing is that the same holds on **every** path a gedu can reach a family by, and that it is a named promise rather than an accident of how one feature happened to be built. **The fix:** enumerate the gedu-reachable contact paths (report mail, WhatsApp, seat offers, anything later) and every gedu-visible surface that renders a parent row, close whatever exposes an address or a number, then state the shield as a mechanism with a test standing behind it — a guarantee no test defends is an intention wearing a mechanism's clothes. **Blocked on in-platform parent–gedu messaging:** until a gedu has a way to reach a parent through the platform, closing the other paths leaves them no way to reach the family at all, so the shield cannot be built ahead of it.
- [ ] **The mechanism that lets a conflict be finished rather than merely blocked is explained to nobody.** Every gamer is linked to a verified parent account, so an incident between two children can be resolved instead of muted: the Gedu referees it between the gamers first, and it reaches the parents through the platform only if it has to, with neither parent's contact details exposed to the other. Blocking is what a public game offers a child; finishing it is the thing a parent is actually buying, and no surface says so — not the safeguarding page, not the FAQ, not the product pages. **The fix is copy, not code:** the loop exists, so write it where a parent deciding whether to trust us will read it, in all five locales, and only as far as the mechanism holds today (it depends on the shield above for the "without exposing contact details" half).

## A mic and camera test before the first session

- [ ] **A gamer has no way to test their microphone or camera before their first session actually starts.** The topic prep guide tells a family how to get the software and the account ready, but the one thing every remote session needs — a working mic, and a camera where one is used — can only be tried by joining the real room at the real time, which is exactly when a broken headset costs the most. A standalone test page a family can open any time (the same device-permission flow the voice room runs, a level meter for the mic, a self-view for the camera, and a plain verdict) would turn "it didn't work" on day one into something fixed the evening before. The prep guide and the enrolment card's "Get ready" affordance are the natural places to link it from once it exists.

## Chat retention

- [ ] **Physical deletion of chat data — pick the retention number and its mechanism, with real data.** Voice-room chat v1 keeps every message row and image byte indefinitely: capacity never forces deletion at plausible scale, keeping the record is what makes chat staff-reviewable after an incident, and the family-facing behaviour ("history is gone after the session") is already delivered by the read rule's time bound regardless. What remains is the privacy decision — stored children's data is safer deleted, so choose a number (days/weeks/term) once real send-rate data exists, then build the mechanism. The constraint that shapes any mechanism: **no event fires at the moment a session ends** (sessions end by clock; the app runs no scheduled jobs), so the candidates are a reap on a convenient later event (the voice-join reap idiom), `pg_cron` (installed, zero jobs, would need a runbook + alerting), or the Daily `meeting.ended` webhook — which is HMAC-signed and real but delivery-unreliable by design (its default mode stops **all** webhooks after three failed deliveries until manually reactivated), so it can only ever be a latency improvement over a reap, never the correctness mechanism. Deleting `storage.objects` rows in SQL orphans the files — image deletion goes through the Storage API.

## The AI-app picture uploader refuses what the app would let the admin crop

- [ ] **One crop step, shared by the app's crop dialog and the MCP picture uploader.** In the app an admin crops any picture to its frame; the uploader an AI app shows takes only a picture already within 1% of an accepted shape and refuses the rest, so a batch of ordinary photos (phone 4:3, camera 3:2, 9:16 stills) mostly comes back refused, and landing pages, which have no editor in the app, have nowhere in Sogverse to crop one. The fix is the app's crop step moved into a shared package, free of the app's translations and import paths, with the app's dialog and the uploader each wrapping it in their own words; the uploader becomes a small React page to take it (about 150 KB more, React plus the cropping library). The admin then picks the shape and drags the frame for each off-shape picture in the batch, and nothing is ever cropped unseen. Try the current uploader in a real AI app first: the room a view gets in the chat decides the crop step's layout.

## Automatic group placement excludes paid products for a reason that does not hold

- [ ] **Automatic placement's billing predicate is justified by a race the paid writer does not actually have — worth deciding whether paid products should auto-place too.** A product that charges nothing and has exactly one group seats new enrollments in that group instead of the unassigned inbox; a paid product never does. The argument for the split, as the migration that made it put the case: a no-charge seat is written on the spot by a writer holding the product row `FOR UPDATE`, which is what makes the "exactly one group" count race-free, whereas a paid seat is written later from the Stripe webhook, "on a different transaction, at a different time". **The mechanism is stated correctly and the conclusion does not follow from it** — the paid writer takes the same product-row gate lock, and has taken it ever since seat reservations were dropped, so a bounded group count there would be exactly as race-free. The race argument is real about the admin comp-enrollment path, which genuinely lacked the lock and gained it in that same migration; it does not distinguish paid from no-charge. So the exclusion is best read as scope (the migration was aimed at the municipality clubs' school-year intake volume) wearing a correctness argument's clothes.
- [ ] What actually differs on the paid path is **timing, not concurrency**: the seat appears minutes after the parent pays, so an admin may look at an inbox that has not filled yet. That is an argument about surprise, and it may well be the right reason to leave paid alone — but it is not the reason written down, and if we keep the current behaviour the header should say so instead.
- [ ] If we do extend it, the change looks small and self-contained — the same bounded count and a `group_id` on the INSERT, inside a lock already taken — but the current definitions have moved on since then (consent recording rewrote the self-enrollment path), so the bodies to work from are the ones in `supabase/schema/functions/`.

**Delete this item if we decide against the change** — a `[ ]` here means the
question is still open, not that the work is owed. Nothing here is owed as work;
the first bullet is a decision to make, and "keep paid excluded, fix the comment"
is a perfectly good outcome.

## Touch targets on a phone are smaller than a thumb

- [ ] **Three of the five controls on the header strip are under the 44 × 44 CSS px a touch target wants, and nobody has measured the rest of the app.** Measured signed in at 360px: the logo link is 66 × 36, the locale picker 58 × 26, and the avatar that opens the account menu 32 × 32; the two nav links are 44 tall and pass, but sit edge to edge with no gap between their hit boxes. All five clear the 24 × 24 that WCAG 2.2 AA (2.5.8) requires, so this is not an accessibility failure — 44 × 44 is the platform guidance (Apple HIG, WCAG 2.5.5 AAA) and it is the bar the header's own nav links were already built to. The header is the worst place to miss it: it is on every page, families meet the product on a phone, and the avatar is the only account affordance there is. **The fix has two halves.** Grow the hit area, not the glyph — padding or a pseudo-element out to 44 × 44 around the 32px avatar, the picker and the logo — and redo the 360px width arithmetic per locale while doing it, because the strip has single-digit slack in its widest locale and a wider hit box is strip room spent. Then sweep the parent and gamer surfaces, which are the mobile-first ones, for the same defect: icon-only buttons, row-end chevrons, chip removers and dialog close buttons are where an audit usually finds it. A lint rule cannot see rendered size, so the sweep is a measured one — the hit box of every interactive element at 360px, per surface — and the measuring script is the regeneration command worth keeping.

## Who did what, after the account that did it is gone

- [ ] **Every "done by" stamp on a staff action decides for itself what happens when that person's account is deleted, and none of the answers keeps the history.** Most stamps — who approved, certified, hid, last edited or recorded something — clear to nobody when the profile goes, so the record survives and forgets who made it; a session cancellation's stamp instead refuses the deletion outright, so the history survives by blocking offboarding. Neither is what we want: a record of who did what should outlive the account, for admins and Gedus alike, and it should be one rule applied across the app rather than a choice each table makes on its own. **The fix:** decide the shape once — a retained display identity for a deleted staff account, or a separate audit log the stamps point into — then enumerate every actor-stamp foreign key onto profiles (a catalog query over the foreign keys is the regeneration command), move each to the rule, and make a completeness check fail on a new stamp that does not follow it.

## The admin pages on a phone went from unsupported to visibly broken

- [ ] **Below the `lg` breakpoint, the admin pages now draw their sidebar and the phone tab bar at once.** The admin area was never built for a phone, which was accepted; but before the tab bar arrived it was merely cramped, and now the two navigations compete for the same small screen, so a narrow admin page looks broken rather than unsupported. Nothing is owed until admin on a phone becomes a goal. **When it does, decide the admin's phone navigation as a whole** — the sidebar's sections folded into the tab bar or the account menu, or the sidebar as a sheet the tab bar opens — rather than hiding one of the two, and give it the same single `lg` switch the rest of the app uses (`src/components/layout/CLAUDE.md`).

## Landing page analytics cannot say what a page led to

Marketing asked for views, button clicks and signups by source page (13 Oct 2026). The admin
Analytics page answers views; the other two have nothing to read from.

- [ ] **Button clicks are not tracked anywhere.** Landing page buttons carry no tracking, and
  the Meta Pixel reports product-page signup clicks only to Meta.
- [ ] **A registration that did not start from a landing page cannot be tied to one the
  parent read.** A sign-up from a landing page's guide section is tied, by the signup intent
  stored on the account, and so is its email sign-up, which sends the page's id to Klaviyo.
  A parent who reads a landing page and then registers some other way — from the header,
  a product page, a later visit — carries only the arrival link's campaign labels, and only
  if they accepted marketing cookies.

## Chargebee is still open, and still connected to our Stripe account

SOGGA was shut down on 12 October 2026 and its data, Chargebee's included, is archived on the
owner's Google Drive. Nothing in Chargebee charges anyone any more (checked 2026-10-12: the
last three subscriptions end by 23 October, the 34 paused ones have no restart date), but the
account still holds about 1,400 customers' personal data, and it can still charge cards
through our Stripe account.

- [ ] **Close the Chargebee account.** Only its owner can cancel, and the owner has left the
  company, so it goes through Chargebee support from an Admin login (site `schoolofgaming`,
  EU): ask them to cancel, or to transfer ownership so it can be cancelled from the site.
  The data is deleted within 90 days of cancellation.
- [ ] **Revoke Chargebee's Stripe connection.** It is a Stripe Connect app connection, app
  `ca_0Ow2X6H1Mk28dhI5E0TnxHtNicjhgeO1` (Chargebee's payments carry it), and the dashboard
  lists it nowhere we could find on 2026-10-12, Apps → Installed included. Ask Chargebee to
  disconnect as part of the closure, or ask Stripe support to revoke it. Revoking leaves
  every saved card and every migrated subscription in Stripe untouched: the cards belong to
  our account, and the subscriptions were created by our own key. Archiving the Stripe
  gateway inside Chargebee is not a substitute: Chargebee's docs do not say what that does
  to the saved cards, and the same cards pay the migrated families' Stripe subscriptions.

## A promo code with an end date fails on a club that has not started

- [ ] **Stripe Checkout refuses a promo code whose expiry falls before the purchase's first
  charge, and a club bought before it starts is first charged on its start date.** Checkout
  measures the coupon's redeem-by date and the code's expiry date against the first charge, not
  against the purchase, so a dated code reads as already expired on every club that has not
  started yet. The parent sees only "Something went wrong, please try again"; the API names it
  `coupon_expired`. It has caught us twice, the second time with NOEL50 on 10 December 2026
  (reproduced in test mode that day). The workaround is to create the coupon and the code with no
  end date at all and deactivate the code by hand in Stripe on the day it should end, since
  neither date can be changed once set. A family who redeemed it keeps the discount for their
  first charge after the code is deactivated (checked with a test clock the same day). **Make it
  impossible to repeat:** promo codes are created by admins through their own AI apps and the
  Stripe dashboard, never through this repo, so the lesson has to live where they work: create,
  list and end promo codes through tools on the admin MCP server (`src/lib/mcp/`), offering no end
  date to fill in and limiting a code to Sogverse products by picking them; say in the server's
  instructions that a club's code carries no end date, for an AI app that goes to Stripe
  directly; and add the consequence to the deferred first charge in
  `docs/architecture/products.md`.

## Families book a trial from the shop

- [ ] **A trial's public page offers a sign-up that cannot succeed yet.** The shop has no date
  picker, so `create_booking` gets no date and refuses every trial booking. Until this ships,
  admins create no live trials. Build it as part of the shop redesign: the dates as the server
  lists them (never derived from the viewer's zone), each with seats left or a waitlist join,
  and the refusal copy the page already has (`trialRefusal.*`). **Then, on staging, confirm the
  ad events a family booking fires:** `StartTrial` arrives in Meta's and Reddit's event
  managers, and `start_trial` shows in GA4 so it can be starred as a key event.

## The UI shows the code's component tree instead of what the reader is doing

**A screen built as nested components reaches the reader as nested boxes.** In code a
UI is a hierarchy: a component wraps a component that wraps a component, and each one
draws its own frame, padding, heading or section because that's what makes it complete
on its own. Put together, the reader gets every level of the tree on screen, though
the levels mean nothing to the task they're doing. It is spec bleed (`src/CLAUDE.md`)
shown in the layout rather than the copy: the structure that organised the code reaches
the reader as structure they have to read past. Cards inside cards are the most common
case, and `src/CLAUDE.md` ("Cards") already rules on that one, but sections, panels,
headings and insets nest the same way.

- [ ] **Walk the worst-hit surfaces as their readers, on a phone first.** A phone has less
  width than a desktop, so every level costs more there, and its layout ought to differ
  from the desktop's rather than be the desktop squeezed narrower. A gedu's session editor
  is the clearest example: the session is a card in the feed, the report section is a
  bordered card inside it, and the text editor is a bordered box inside that. At 375px in
  Finnish, the stacked borders and padding leave the report box too narrow: its long
  placeholder runs out of the box onto the help text below, and the toolbar's last button
  (numbered list) sticks out past the toolbar's edge. The feed is shared with parents and
  gamers (`src/components/session-feed/`). **Start with `/ux-walkthrough`** on it as a
  gedu, a parent and a gamer at phone width, find each level that means nothing to the
  reader, and decide the layout from what that finds.
- [ ] **Work out how to catch it, because it keeps coming back.** The cards rule is
  prose that a session building a page has to remember, and nothing checks it: SOG-UI
  has no card or section construct yet, and the reviewer agent doesn't look for nesting.
  Part of the pattern can be decided without judgment, such as a framed surface directly
  inside another framed surface outside the rule's listed exceptions. If each allowed
  kind of inner box has its own component, a check can find that part, and the root
  `CLAUDE.md`'s correctness-by-mechanism rule applies. Whether a level means something to
  the reader takes a reading, like spec bleed in copy, so that part belongs to the session
  writing the change and the reviewer reading it, against a rule written for the whole
  class rather than for cards.
