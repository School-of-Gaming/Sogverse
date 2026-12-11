# Voice Chat (scheduled, group-linked rooms)

Daily.co-powered voice/video for **product groups**, bound to the product's weekly schedule. Participants move between **discrete zones**; audio is isolated by zone. Moderators create zones, run private/disciplinary "locked" zones, broadcast, and deafen. Plus screen sharing, in-call chat, and the usual moderator controls.

> This covers schedule-driven, group-linked rooms. The on-the-fly **instant voice rooms** (admin/gedu spin up a room, share a short URL) are a separate feature — see `./instant/CLAUDE.md`.

## Core model

A voice room is 1:1 with a `product_groups` row **and** a specific session window. Access is membership-based; the room name is content-addressable and rooms are created lazily by the first joiner.

**Rule: Daily.co owns room existence and live participant/presence state — there is no `voice_rooms` table, no `daily_room_name` column, no presence table, no scheduler that pre-creates rooms.** New groups need no provisioning; deleted groups need no room cleanup (rooms self-expire). Live presence and the room's own mic lock are deliberately ephemeral — nothing records who was in the call, or who was silenced in it. **Chat is the exception, and it is not Daily's at all**: it persists in its own tables over its own transport (see In-call chat below), so a late joiner reads what was said before they arrived and a gedu can remove a message after the fact.

**The two voice DB tables persist *zone definitions and the private-zone privacy boundary*, never general room/presence.** `voice_zones` holds mod-created custom/locked zone definitions for a group (so next week's session has the same zones); `voice_private_zone_occupants` records who is in a private (locked) zone this session window — the one piece of state that *must* be server-readable to enforce privacy at token-mint (see the private-zone section). Normal-zone membership, names, and "who's in the call" are **not** here — that's Daily's job. Don't add general presence/room persistence here without revisiting this principle.

**Chat is not a counter-example to that, because it touches neither table.** It is its own subsystem — its own tables, its own RLS, its own realtime channel, keyed by the same `(group, session window)` pair the room name is derived from rather than by anything Daily knows. So the line this principle draws holds: what a room *is* and who is in it stay Daily's, and a second answer to either of those questions does not belong in the database.

**Rule: Room names are content-addressable, derived independently by every joiner with no coordination.** Format `g-{groupId}-{YYYYMMDDHHMM}`, where the timestamp is the window's open time formatted in the product's timezone. Same group + same window → same name; different week or different slot → distinct name. The full group UUID prevents cross-group collisions; the timestamp prevents cross-session collisions (a stale prior-session room with an already-passed `exp`). Keep both. **There is one room per group session — private/locked zones are *not* separate rooms** (they used to be; privacy now rides on `canReceive`, see the private-zone section).

**Rule: Get-or-create the Daily room on demand, never pre-create.** First joiner creates it, everyone after reuses it: `GET /rooms/{name}`; on 404 `POST /rooms`; on a duplicate-name race re-`GET` the winner. Daily returns the duplicate as `400 invalid-request-error` ("already exists") — not 409 — so detect it with `isDailyDuplicateRoomError`, never by branching on HTTP status. **Neither expected response (the probe miss, the duplicate) logs at error level** — creation leaves an info-level `[daily] created room=…` breadcrumb instead, the one per-room trace of lazy creation (load-bearing observability, not leftover debug output) — so a Daily error line in prod logs is always genuinely wrong, never this flow working as intended.

**Rule: Cleanup is delegated to Daily via the token's room `exp`.** The token endpoint sets `room.exp = windowClosesAt + grace`; Daily reaps the room and ejects stragglers when the window passes. No cleanup job, no client-side end-of-session polling.

## Schedule-driven windows

A group's sessions are its product's plan — the term (start and end dates) and the weekly `schedule_slots` (each: `weekday`, `start_time`, `duration_minutes`), expanded in the database in the product's `timezone`. Each planned session has its own window → its own room name. Window = `[sessionStart − 5 min, sessionEnd + 5 min]`, the session's end being its start instant plus the duration, so a session across a DST transition keeps its real length. A slot weekday outside the term is no session and opens no room.

**The server's window is the database's: `group_open_session_windows`** — the group's planned sessions whose window is open at an instant, earliest-opening first, each marked cancelled or not. The token route and the chat both read it, so they cannot disagree about the window. Its two margins are SQL literals; the client's countdown reads the same two values from `src/lib/constants/voice.ts`, and a DB test fails if they differ.

**Rule: Client-side open/locked state is display-only; the token endpoint is the security boundary.** The dashboard cards compute open/locked to pick "Join Voice" vs "Opens at …", but the server asks the database for the open window and 403s if there is none right now. No role bypasses the window.

**Join surfaces** all render the shared `JoinVoiceButton` in this directory: the family enrollment cards and club pages, gedu dashboard/session-details, and the admin product-details group cards. Each hands it the product's voice room, and the mode changes only what the button does once the window is open — outside it every mode shows the same locked "Opens …" button. A Sogverse room opens the session page; an external meeting opens its link in a new tab, for every role; a product with no room opens a dialog of the join instructions in the reader's locale. A parent on their child's card switches into the child before any of the three, so whoever joins is the child: a Sogverse room lands the child in the room, and the other two land them on their own My SOG, where they press the Join themselves — the session page refuses a product that is not a Sogverse room.

## Access control

### Main room — `POST /api/voice/token`

Request `{ groupId }`. Gates, in order:

1. **Role** — `requireRole(["gedu","gamer","admin","customer"])`. Customers are admitted for their **own** seat only (see membership); the role gate also applies the parent-PIN check to them, so a locked parent session can't mint a token.
2. **Group + voice room** — group must exist and its product must have a voice room (`hasVoiceRoom`: delivered `online` or `hybrid`, never `in_person`); else 404.
3. **Membership** — seat-holder (gamer **or** customer): admitted by the open window's room — `session_room_placements` asked with the window's own bounds, five minutes either side of the session — with the joiner as `participant_id`. The room admits a seat placed in the group during the window by a placement nobody has ended by now. So a trial seat, which is its one session, is in from the lead-in; a trial whose session ran its course is the one ended placement that keeps the room until the window closes; and a placement someone ended — an admin removing the gamer, a regroup — admits nobody from that instant, in voice, its zones and its chat alike, so a removal mid-session cuts them off at once. The database states the same arm as `is_placed_in_session_window`, which `is_voice_group_member` asks of each window open now and the chat of its channel's own window. Session feedback is not this rule: it keeps the register's overlap, so a child keeps the feedback of a session they were on. With no window open, the route asks whether the joiner holds a place in the group (`group_members_now`) only to tell a member "not open yet" and a stranger "not enrolled". One question serves both — `participant_id` is whoever occupies the seat, so a parent's own seat on a for-parents product satisfies it and a parent has no path to their *child's* seat (that row carries the child's id). Gedu: a current `gedu_group_assignments` period (`ended_at` null — an ended one admits nothing) on **product_id** (cross-group voice mobility), **or** a live `session_substitution_requests` row seating them as this group's sub for **the date of the session being joined** (the open window's own date, which is the day the session started however its window straddles midnight; with no window open, today or yesterday in the product's timezone). The substitution arm is date-scoped where the assignment arm is not — a sub joins the room on the session they substitute and on no other session of the group — and it adds to the assignment arm rather than narrowing it. A **trainee seat** (`gedu_group_trainees`) admits a gedu to their own group's room only, never a sibling group's — the trainee arm of `is_voice_group_member`, restated. Admin: bypass.
4. **A Sogverse room** — the product's `voice_room_mode` must be `sogverse`. A product joined through a meeting elsewhere or by written instructions is refused with the code `NOT_A_SOGVERSE_ROOM`, which the session page shows as its own translated line rather than the route's English. Asked after membership, so a non-member still learns nothing about the group, and before the window, so a member is told the real reason at any hour.
5. **Session window** — the first of the database's open windows is the session being joined, and drives the room name and token `exp`; with none open the route refuses. When that first window is cancelled the route refuses too, and since this is asked after membership only a member learns a session was cancelled. The window is *read* before the membership gate, because the substitution arm needs its date, but nothing is decided on it until here.
6. **Private-zone `canReceive` bake** — the route reads the current window's `voice_private_zone_occupants` and bakes the joiner's `canReceive` (see the private-zone section) so the SFU won't forward a private member's media to them before they even connect.
7. **Issuance** — `is_owner` is true when the joiner was admitted by the admin, assignment or substitution arm — `is_voice_group_moderator`'s own arms — and never by their role: a trainee's role is `gedu` and a trainee is never an owner. The response's `standing` (`moderator` / `trainee` / `participant`) carries the same answer to the client. **Rule: moderator rights come from a positive allow-list, never from excluding one.** The flag is doubled at the mint — the Daily helper feeds it to both `is_owner` and `enable_screenshare` — so it is the token's entire moderator surface, and a negative test ("not a gamer") hands moderation *and* screen share to whichever role is admitted next. That is not hypothetical: it is exactly what admitting customers would have done. The Daily token also sets `user_id = profiles.id` (so peers' `participant.user_id` matches what `canReceive.byUserId` keys on). `exp = windowClosesAt + grace`. The response returns `sessionOpensAt` so the client can stamp occupancy rows with the current window.

There is **no separate locked-room endpoint** — one room per session, so this is the only token route.

| Capability | Admin | Gedu | Gamer | Customer (parent) |
|---|---|---|---|---|
| Join (in window) | any group | assigned product, a group they substitute on today, or the one group they hold a trainee seat on (joining as a participant) | admitted by the room of the session being joined | admitted by the room of the session being joined, on their **own** seat |
| Camera / mic | yes | yes | yes | yes |
| Move self to a non-locked zone | yes | yes | yes | yes |
| Screen share / broadcast / deafen | yes | yes | no | no |
| Create / edit / delete zones | yes | yes | no | no |
| Move others (any zone); place into a private zone | yes | yes | no | no |
| Enter a private zone | freely (self), or placed by another mod | freely (self), or placed by another mod | only when placed by a mod | only when placed by a mod |
| Self-leave a private zone | yes | yes | no (mod-only) | no (mod-only) |

A parent is a participant with no moderator capabilities — guest-equivalent, exactly like a gamer. Every *moderator* gate is the local token's owner flag (client-side) or `is_voice_group_moderator` (RLS), so the column falls out with almost no UI code. **Rule: the client never reads moderation off the role slot** — a trainee's says `gedu`.

**A trainee has a gamer's column and sees a gedu's room.** The page learns the trainee standing from the token response and hands the room `VoiceModeratorLocksProvider` (the chat gets its own locks through its standing): the dock's screen share, broadcast and deafen, the zone controls and each row's moderation menu render as locked controls that explain themselves, and the room's components never ask who is looking. The rail's member flair is the same too: the page reads the trainee's redacted overlay (`get_trainee_group_overlay` — placement stamps and whether a note exists, never its text, no creations) in place of the staff one, the derivation turns a note that exists into a withheld one, and the page hands the per-gamer dialog a lock for each Save — so a trainee sees the note buttons, lit where a note exists, and the badges an assigned gedu sees, and a dialog with the note blurred and its Save explaining itself. Staff and the group's trainees see a "Trainee" tag on a trainee's row — a trainee on their own row and on a fellow trainee's; it rides the overlay (`VoiceMemberFlair.trainees`, on the staff overlay or the trainee's) and comes from the chat roster's `is_trainee`, which the database answers only to a moderator or a trainee of the group — so a family's room has no source for it at all. The one piece of UI a parent does get is the participant row's identity slot, which follows the adult-variant grammar the rosters established: a child-shaped fact for children (the game identity, rendered for `gamer`/`gedu` only), the shared "Parent" role badge for a customer — the same slot answers "who is this" either way, so a gedu glancing at the room can tell the adult from the children. The badge has **no viewer gate** — every peer in the room, children included, sees it. That is the one new child-facing exposure parent seats create, and it is deliberate: an adult being visibly present in a room with children is a safeguarding *positive*, not a leak, and the token carries only what a child's already does (a first name, no surname, no email — plus the room's own platform slot, which a customer's row never draws). Parents show no game identity because they cannot link game accounts — deliberately out of scope when parent seats were built. Joining their child's room is a different thing entirely and still goes through the switch-to-gamer flow.

**Rule: Owner-only actions (screen share, mute, lock, broadcast, deafen, moving others, private-zone occupancy writes) are enforced server-side — by the Daily `is_owner` token flag for SFU actions (including setting another participant's `canReceive`), and by RLS (`is_voice_group_moderator`) for the DB writes. Hiding buttons client-side is cosmetic defense-in-depth only.**

## Zone model

There are four *kinds* of zone; only the custom/locked kind is persisted.

| Kind | Source | Removable | Audio isolation |
|---|---|---|---|
| **Lobby** | virtual (hardcoded `"lobby"`) | no | soft |
| **4 Yty elements** | virtual (`"yty-harmony\|glow\|valor\|wit"`) | no | soft |
| **Custom** | `voice_zones` (the UUID is the zoneId) | by mods | soft |
| **Locked** | `voice_zones`, `is_locked = true` | by mods | **hard (SFU `canReceive`)** |

The virtual zones (lobby + 4 Yty) and the custom-zone icon/color palette live in `src/lib/constants/voice-zones.ts`. `composeZones` (`src/lib/voice/zone-composition.ts`) builds the ordered list the UI renders (lobby + Yty + custom). Instant rooms pass `groupId === null` → lobby + Yty only.

**The icon/color sets are app-owned, not DB enums.** `voice_zones.icon` / `.color` are plain `text` columns; the `VOICE_ZONE_ICON_KEYS` / `VOICE_ZONE_COLOR_KEYS` tuples in `voice-zones.ts` are the valid sets and the picker order (they drive the derived `VoiceZoneIcon` / `VoiceZoneColor` types too). So adding/removing/renaming one is a pure code change — no migration. The renderer resolves a stored key through `zoneIconFor` / `zoneColorFor`, which fall back to a default glyph/colour for any unknown or removed key, so an old row never breaks. (This deliberately departs from the "derive enums from generated `Constants`" convention in `src/CLAUDE.md` — the value set is presentational and mod-gated, not a security boundary.)

**The colours are not this app's to define.** They are SOG-UI's sixteen picks — the colours a person may choose for their own thing — and a zone colour key is one pick's id spelled as text (`"1"` … `"16"`), because the column is text. `voice-zones.ts` decides only how a pick is painted onto a zone; the hues, their order and the reasoning behind them are the library's. A zone colour therefore says "a moderator picked this" and never a status, a kind or anything the app assigned by meaning — so a swatch is labelled by its number (`voice.zoneColor`, one string per locale, with the id substituted) rather than by a hue word. Each *icon* key still needs its own label under `voice.zoneIcon.*` in every `messages/` locale.

**A custom zone's name is optional** — `voice_zones.name` is nullable (the CHECK enforces 1–40 chars only when present), so a moderator can create a zone identified by its icon + color alone. `composeZones` maps a null name to `""`; the UI renders no label and falls back to a generic word only for the accessible (aria) label.

**Rule: Normal-zone membership syncs through Daily `userData`, not a custom handshake.** Each client stamps `{ zoneId, broadcasting }` onto its own participant via `setUserData`. Daily hands a new joiner everyone's `userData` the instant they connect and pushes later changes as `participant-updated`, so a late joiner sees everyone's zone with no request/reply and no timing window. This replaced the old peer-to-peer `posUpdate` position handshake and its recurring races — do not reintroduce a coordination protocol for membership. A moderator moving *another* participant can't set their `userData`, so it sends a targeted `moveUser` app-message; the target verifies the sender is an owner and sets its own `userData`.

**Rule: `moveUser` is the single channel for an owner to move *anyone* to *any* zone — normal or private, placing or freeing.** Moving someone into a locked zone is the same `moveUser` (the target sets its own position) plus a mod-side occupancy write; moving them out is `moveUser` plus the occupancy clear. **Position (where you stand, for audio + rendering) and privacy (occupancy → `canReceive`) ride separate channels and never race** — that separation is the core of the model. A placed *moderator* therefore moves exactly like a placed gamer (and can self-leave, since they have move agency); there's no special case for "mod placed by another mod."

### Soft vs hard isolation

- **Soft (lobby, Yty, custom):** *not* a privacy boundary. Every client still receives every track; cross-zone audio is silenced with `element.muted = true`. **You still see other zones' video and speaking glow** — intentional and required (glow and video come from the still-received tracks). Good enough for breakout chatter; nobody is promised privacy.
- **Hard (locked):** **one room, SFU-enforced `canReceive`.** Outsiders are simply not *sent* a private-zone occupant's audio/video by the SFU — the data never reaches their client (a structural guarantee, not a client-side mute). The reverse direction is deliberately **permissive**: an occupant still *receives* every other zone's tracks (per-zone `muted` silences the audio client-side), so a moderator in a private zone keeps everyone's video + speaking glow. One-directional is all the privacy requirement needs ("outsiders don't receive private members"), and it's what makes the reverse cheap.

> **Why not separate Daily rooms (the old design)?** Two rooms in one UI means Daily stops being the source of truth and the DB has to reconstruct names/presence both ways — which was lossy (a moderator who walked into a locked zone had no name source for outsiders, and the split was one-directional). The old objection to `canReceive` was "a per-move permission *matrix* with race conditions" — but that dissolves if you stop thinking in incremental pairwise deltas and instead recompute the **full** `canReceive` from current occupancy and apply it idempotently (token bake at join, owner re-projection on change). Full-state writes converge regardless of ordering. See `src/lib/voice/receive-permissions.ts`.

### Private-zone flow (one room, `canReceive`)

1. A mod **places** a member (or records **their own** entry): client `.insert` into `voice_private_zone_occupants` (RLS allows only mods) carrying `zone_id, user_id, placed_by, group_id, session_opens_at`. `user_id` is the placed member for a placement, or the mod themselves for a self-entry — both are "a moderator writes a row". A placement also sends the target a `moveUser` so their position follows (a self-entry is just a local move). The INSERT policy authorizes the actor (mod of `group_id`), pins `placed_by` to the caller, and verifies the zone is a *locked* zone of that group — but it deliberately does **not** verify the placed `user_id` is a member of the group. That's intentional, not a gap: the actor is already a trusted moderator, a non-member can't mint a token to join anyway, and a spurious occupancy row only ever *over*-blocks `canReceive` (fail-safe), never leaks. Adding a membership `EXISTS` check would be redundant defense-in-depth with no failure mode it prevents.
2. **Privacy is `canReceive`, set by owners + baked into tokens.** The pure projection (`blockedUserIdsFor`): a viewer may receive everyone *except* a private occupant whose zone they aren't in. New joiners get it baked into their token server-side (airtight — no connect window). Live changes are applied by owner clients via `updateParticipants` from the **raw** occupancy ledger (only owners may set others' permissions; placements are mod-only, so the actor is always a connected owner) — see `use-receive-permissions.ts`. The occupancy row, not `userData`, is the boundary: `userData` is client-authored, so a gamer can't be trusted to report it; the mod-authored, server-readable row is.
3. **The placed member's position follows the `moveUser`** (synchronous, like any move), and on join it's seeded once from the occupancy ledger (the provider's one-shot confinement seed) so confinement survives a rejoin. This is just rendering/audio-routing honesty — even if a gamer edits their `userData`, outsiders still don't receive them (owner-set `canReceive` is unaffected). What they *hear* isn't protected; what others *receive* is. The UI bars a gamer from self-leaving a locked zone (checked against their synchronous zone, not the occupancy echo).
4. **Outsiders stay in the same room**, so they still see the occupant as a real Daily participant (name, avatar, presence) — just with no media (SFU-blocked → no audio/video/glow) — rendered blurred behind a `PrivacyScreen`. Bucketing prefers the occupancy row over `userData`, so a *confined* member can't cosmetically fake their way *out* of a private zone (the row pins them); a non-occupant claiming a locked zone via `userData` only self-exposes (no `canReceive` block protects them), which is harmless. No DB roster, no name snapshot: Daily carries names again.
5. **Removing** occupancy (mod) → `moveUser` moves the member to the destination and the occupancy clear re-projects `canReceive` to un-block. Position and privacy are separate channels, so there's no free-then-move race to guard: the member's position is driven by the `moveUser`, never by reacting to the occupancy DELETE, so a lingering echo can't yank them.

**Rule: Private-zone occupancy is cleaned up self-healingly on join, never by a cron.** A row is valid only for its own session window. The token endpoint reaps the group's *prior-window* rows on every join (`session_opens_at < currentWindowOpen`); since someone joins every session and the table is in the realtime publication, those DELETEs propagate to every client. This is also what cleans up **a user who never left** (closed their laptop mid-session): their row is reaped the next session a window rolls. Re-occupying **deletes-then-inserts** (insert/delete only — no UPDATE policy, so an upsert's DO UPDATE would be RLS-denied), overwriting any existing row for that `(group_id, user_id)`. A stale row makes a joiner's token *over-block* (fail-safe) rather than under-block (leak), and the live projection corrects it. The client also ignores any row whose `session_opens_at` isn't the current window (`isCurrentSessionPlacement`).

**Rule: Realtime subscription callbacks only update state from the payload — never run a Supabase query inside the callback** (same deadlock risk as `onAuthStateChange`). `voice_zones` / `voice_private_zone_occupants` are `REPLICA IDENTITY FULL` so DELETE payloads carry the full old row; that's what lets a `group_id`-filtered subscription receive deletions and update from the payload alone. See `use-zone-data.ts`.

**Rule: The local user's *own* position is synchronous truth (`localZoneIdRef` + `membership.currentZoneId`), never derived from an echo.** The echo channels (Daily `userData`, the Supabase Realtime occupancy stream) are for observing *other* peers; your own position you already know the instant you act. It's set by exactly three synchronous things — your own self-move, an owner's `moveUser`, and the **one-shot join seed** (read once from the occupancy ledger when you join already-placed) — and read for audio routing, your `currentZoneId`, and your own tile's bucket. An echo lags or drops on mobile Safari, so anything that reads your own state back from it shows you somewhere you no longer are. This bit repeatedly — routing audio against your own SFU-echoed zone; pinning a moderator in a private zone they'd left because the occupancy DELETE echo never came; a mod placed by another mod whose own client dropped the row because it "wasn't standing in a locked zone." All were the same mistake (reconciling your own position against an echo) and the same fix (one synchronous source of truth, echo demoted to "where everyone else is").

**Corollary: don't reconcile your own position against the occupancy ledger continuously — seed it once.** A previous design reacted to the realtime occupancy stream to pin/release a gamer's position, which raced a moderator's `moveUser` on free-then-move and needed a per-zone one-shot guard to tame. The clean model drops that entirely: occupancy is the **privacy** ledger (→ `canReceive`) only; position rides `moveUser` + self-move, with a single pull-in seed at join for the already-placed case. A dropped `moveUser` to an *online* member leaves only *their own view* stale until they rejoin — privacy (canReceive) holds throughout — which is the accepted trade for deleting the whole reconcile-and-guard apparatus.

**Corollary: a member leaving a private zone briefly over-blocks, and that's fine.** Clearing occupancy is a server write that fires regardless of echo; until the DELETE propagates, owners still project the stale row, so outsiders are briefly blocked from a member who already left (fail-safe, self-healing). We accept that over locally "correcting" our own row out of the projection — the correction is what created the placed-by-another-mod bug.

## Audio pipeline (Chrome + iOS constraints)

Two **independent** pipelines per remote participant:

```
Playback:  <audio>.srcObject = MediaStream([track])     ← element.muted = !isAudible(...)
Analysis:  createMediaStreamSource(MediaStream([track])) → AnalyserNode   ← speaking glow only
```

`element.muted` is the only audible control. The routing decision is the pure, binary `isAudible` (`src/lib/voice/audio-routing.ts`): `deafened → false`, else `remoteIsBroadcasting → true`, else `same zone → true`, else `false`. `computeZoneAudibility` projects it over every remote; the pipeline sets `element.muted = !audible`.

**Rule: Silence remote audio with `element.muted`, NOT `element.volume` — and never route WebRTC playback through the Web Audio graph.** Two stacked platform limits force this:
- **iOS Safari (iPhone) ignores `element.volume` entirely** — it's not settable in JS and always reads `1` (Apple's "Safari HTML5 Audio and Video Guide"; works on desktop + iPad, *not* iPhone). So the old `volume = 0` silencing was a no-op on iPhone and *every soft zone leaked audio there*. `element.muted` **is** honored on iOS, so it's the one cross-platform control. The routing is binary anyway (the volume-slider UI was dropped), so a mute maps cleanly — see TODO.md if a per-participant volume is ever revived (it can't work on iPhone via the web audio APIs, so it'd be desktop-only).
- **Chrome** (full history in `docs/records/chrome-webrtc-volume-bug.md`): routing a `MediaStreamAudioSourceNode` to a destination kills WebRTC audio; `createMediaElementSource` on a MediaStream element silences the analyser and ignores GainNode boost. So: a separate `createMediaStreamSource` (not `createMediaElementSource`) for the analyser, never connected to `ctx.destination`; and `await ctx.resume()` before creating nodes.

## Local mic/camera state: intent, not echo

**Rule: the local user's own mic and camera on/off is *intent* — synchronous truth owned by the provider — and is never derived from Daily's local track state.** Exactly four things write it: the user's own toggle; the seed taken once at join — mic and camera each from the same value the corresponding meeting-token property was minted from, so intent and token agree by construction rather than by reading one back from the other; an owner-verified moderator app message; and the reset on leave. Nothing else may set it, and no code path may re-derive it from the call object.

**Daily's local track state is *health*, and it feeds only the media-error surface** — the badge on the mic-settings chevron and the notice inside the popover. That surface is the **microphone's** health, so it is derived from the local *audio* track alone: a `blocked` track maps through its own blocked-reason object onto the acquisition categories (no permission, no device, device held elsewhere), `interrupted` is its own category, and `playable` or `off` mean nothing is wrong — the mic is working, or its owner turned it off, and a mic that could not be acquired reads as blocked rather than off, so off hides nothing. A blocked track naming no reason keeps whatever was already reported: Daily's `camera-error` event stays the source for the failures the blocked object cannot express (an insecure context, unsatisfiable constraints), and a vaguer answer must not overwrite one of those. One pure function folds all of that, and it is the whole of what may read a local track state. Health never touches on/off. The camera has no health surface of its own — a camera toggle that throws writes its error into the same channel, where it lasts until the next mic-health tick — which is an accepted limitation of one channel serving two devices, not a property to build on.

The split is forced by three facts about the SDK, and conflating the two produced a mic that appeared to re-mute itself. `interrupted` means the track exists and the user has *not* turned it off — the browser has merely reported the underlying device as not delivering for a few seconds, an OS/Bluetooth condition — and daily-js itself counts that as **on**. Enabling a local track is asynchronous: the call is a message to the call machine and reports nothing back, so any read-back races the click that caused it. And the participant-update handler runs on every Daily event, including the active-speaker change that fires constantly in a room where people talk. So the old read-back turned a stalled device into a UI that said "muted", made the user's next click a no-op that flipped the button back to "on", and then flipped it to "muted" again on the very next event — the button lying and the click doing the wrong thing, both from the same cause. A device that stalls is a thing to *report*, never a decision to mute somebody.

This is the same rule as the local user's own position: one synchronous source of truth for what *you* did, with the echo demoted to observing everyone else. Anything new that wants to know whether your own mic is on reads the intent state; anything that wants to know whether it is working reads the health channel.

## Moderator controls

- **Broadcast** (`userData.broadcasting`) — while on, the mod is heard in every zone but stays in their current zone. Not a zone.
- **Deafen** (local-only state) — the mod hears no one (all remote volumes → 0). Pairs with broadcast. Moderators only (a 7-year-old who deafens themselves can't hear anyone and won't know why).
- **Zone management** — create / edit (name, icon, color) / delete custom zones (`VoiceZonesService`, RLS-gated direct writes). Deleting a zone moves its occupants to the lobby (`participantsByZone` remaps orphaned zoneIds; the local user's own `userData` resets if their zone vanishes).
- **Mute** — one-shot `updateParticipant(sid, { setAudio: false })`; the target can re-enable. The SFU call changes the *track*; the accompanying owner-verified app message is the only channel by which a remote mute reaches the target's intent state (never the track echo — see the intent-not-echo rule above), and the target acts on that message by stopping its own track as well as writing its own state, so the two agree by construction. The moderator's SFU call still lands, and the two are idempotent together.
- **Lock** — persistent: also revokes the `canSend` SFU permission so the target physically can't send until unlocked. Lock state syncs via a self-reported `lockSync` app-message (sender-keyed — a peer can only assert its own).
- **Chat lock** — the odd one out, and the row's menu is only where it is *offered*: it is a database row on the chat channel rather than anything Daily knows, it survives the session, and whether it appears at all is decided by the chat surface (see In-call chat below). It reads as the third member of the menu's lock group and sits last in it, because it is the only one of the three that can be absent. The menu grows *upward* from its trigger, so nothing may be added to it while it is open — a fourth item would push the three on screen up under a hand reaching for one; the chat panel above the rail has resolved long before any menu is opened, which is what makes that safe rather than the ordering.

## In-call chat

Persisted messages, images, reactions, replies, mentions and moderation, in their own tables over Supabase Realtime. The Daily app-message channel carries moderator signalling only — it is not a chat transport.

**The surface itself lives in `src/components/chat/` and is documented there**: the transport-free contract, the layout rules it leans on, and the wire facts behind the props (the hidden-body exposure, the ungated typing broadcast, the one-storage-policy image boundary behind the authenticated read route). What this directory owns is the seam.

**Rule: the room takes chat as a slot and grants it a height.** `VoiceRoom` renders whatever its `chat` prop draws and passes that function the height class the surface must occupy — the chat surface has exactly one height and never grows, and how much of *this* page it gets is the room's decision rather than the component's default. The card around the slot supplies the bottom padding the typing indicator is drawn into.

**Rule: the room and its chat take the same window from the same database read.** The room name and the chat channel's key are both derived from the window's opening instant, so they agree because both take the first open window, earliest-opening first — deterministic, so two joiners racing on mount cannot materialize two channels for one room, overlapping windows included. The one difference is a cancelled first window: the room refuses on it, while the chat passes over it to the next open window that is not cancelled. On a schedule whose windows never overlap there is no next one and the two cannot part.

**Three callers, three answers, and the slot is why one layout serves all three.** The scheduled session page passes the live container (`GroupSessionChat.tsx`), which holds the channel, the history read, the one realtime subscription and every write; the voice preview scenes pass the same components over fixtures; an instant room passes nothing and no card is drawn (see `./instant/CLAUDE.md`).

**Rule: the moderator's chat lock is offered on the participant row too, and it arrives as a prop rather than as a second derivation.** A lock is a judgement about a person, so a moderator can lift one beside somebody's *name*; the alternative is hunting the log for a message that child happened to write. What the room is handed is a function of a user id returning the conclusion (which way the switch points, and what to call), so nothing in this directory tests a role, asks who is on the chat roster, or knows which way a lock is currently set. The single answer lives in chat's own capability module and the message menu goes through the same function; the rail renders whichever of two labels it is told, in chat's own words.

**The state is published *upward* out of the chat container, and that is deliberate rather than lazy.** The rail and the chat panel are siblings inside the room, and the lock rows arrive on the chat history read that `GroupSessionChat` holds — a second reader of that query elsewhere in the tree would fire the history fetch before the subscription's ack, which is exactly the ordering that container exists to keep. So the container publishes what it already knows to whoever mounted it, the page threads it into the room, and the value is memoised on the roster and the standing locks so ordinary chat traffic republishes nothing and the room around it does not re-render.

**Rule: the voice room *context* stays chat-free — the room may thread chat-owned props to named slots, and that is the whole of the seam.** The provider carries no chat hook and no chat fields, so the style-guide mock has nothing chat-shaped to fake and a room can be rendered with no chat at all. That separation is what lets one component tree serve a fixture scene and a live room with no branch inside it — put chat state in the provider and both ends lose it at once. Two named slots carry chat across it in the other direction, and both are optional with absence as the resting state: the `chat` slot the panel is drawn into, and the participant rail's per-person chat controls. An instant room passes neither, and the room it gets is a room with no chat in it. The line is between *state a room reads* and *props a caller hands it*: the first is forbidden, the second is how a slot works.

## Session feedback (gamer only)

A gamer leaving an online session is asked how it went: five statements, each answered on
its own five-segment charge bar, an optional note and a Done. It replaces the last frame of
leaving — the Leave button's navigation, and the card the room shows when the window closes
and everyone is ejected — and only for that one audience.
Every other role leaves exactly as it did before, and the error path is untouched.

**Rule: the answers are one row per child, per group, per session window, written and read
by the child themselves through RLS — no route and no session row; admins read every row
through the guard-first `get_admin_session_feedback`, which writes nothing.** The key
is the group plus the child plus the instant the window opened, which is the same triple
in-call chat keys a channel by and the same value the voice token response already hands
every joiner, so a later reader can line a session's readings up against chat and
attendance without either of them depending on a session row existing. **The instant is
client-asserted here and server-derived for chat**: this one bounds nothing, so a forged
value can only mis-key the forger's own row, while chat's bounds what a family may read.
The questions stay out of the schema — the stored object is item key to level, with the
shape checked and the keys deliberately unconstrained — so adding or removing a statement
is an edit to the catalogue in this directory plus its message strings, with no migration.
**The two caps on that row — at most thirty-two answers, and a note of at most two thousand
characters — are owned by the schema's own constraints and only mirrored as constants beside
the catalogue**, so the field a child types into, the writer that trims what they typed and
the row that stores it all measure the same limit the same way, and no client can walk into
a refusal it could have avoided.

**Rule: the prefill is read when the reader joins, never when they leave.** Both ways to
the question are abrupt — a Leave whose disconnect has already happened, and the ended
path, which fires on any post-join drop including a failed network — so the row is read
once on join and the screen is mounted from what is already in hand. A missing row and a
failed read are the same empty form; the two are told apart in exactly one place, the
write rule below.

**Rule: Done writes, except when the form is empty and nothing was loaded into it.** A
first-time Done with nothing answered saves nothing, because the response rate's
denominator is the sessions themselves. Something answered writes, and so does an empty
form over a row that was loaded, because a child who cleared their answers must not be
left with the old ones standing. A read that failed loaded nothing, so an empty Done
after it also skips: the child cleared nothing they saw, and the row they never saw is
left as it was. It is one condition on purpose — a rule that also tracked whether the
row arrived before or after the screen mounted was judged not worth its code. **The last Done wins** — a child who drops out, rejoins and leaves
again updates the row they already have, and an emptied form is an ordinary update with an
empty object and an empty note, never a delete. The row also records which of the two ways
out it came from, because that is only knowable at write time.

**Rule: the page owns the promise, and a refused save keeps the child where they are.**
The screen's Done reports and returns; the page sets the committing flag before the call
and leaves it set on the success path, where the document unloads. A refusal clears it,
keeps the screen mounted with what the reader typed still in it, and hands the screen a
status line saying the answers were not saved — the same Done then retries the same write.
A child is never navigated away from a form that did not save.

**Rule: the screen is presentational and takes its statements as data.** It is handed the
statements and an initial state, and reports one result through one callback — so it knows
at neither end whether anything is stored, and does not change when the answer to that
changes. The statements themselves are a typed
constant in one place — a stable identifier per statement, never the English sentence,
because the copy is rewritten freely and a stored answer has to survive that. Each
identifier also carries the Yty-Element it will report into, and **that mapping is never
surfaced to the gamer**: no element mark, name or colour appears on this screen, because a
child told which bucket a statement feeds learns to answer the bucket.

**Rule: scrolling is the design, and the screen is one column read from the top down.** The
question is longer than a phone viewport and squeezing it to fit was tried and rejected: a
child answering five statements is served by copy at the app's body size, targets big
enough to hit with a thumb, labels at a readable size and the app's ordinary section gap
between statements — none of which survives a layout budgeted to a viewport. So the column
ends in Done, at the end, scrolled to like anything else; nothing is pinned over the page,
because the dashboard layout scrolls the document itself.

**Rule: the answer control is a five-segment bar that charges, and the level's word is
shown once.** Tapping a segment fills it and every segment below it, and tapping a lower
one drains back to it. Five words spread across a phone's width read as a list to pick from
and repeat themselves five times down the page; one wide bar reads as a level being set,
which is what the question actually asks for, and a gamer surface is where the palette may
be spent. So the words leave the segments and the chosen level's own word is stated once,
on the line below the bar — **under the segment that was tapped**, in the bar's own five
columns, so the caption points at the choice rather than floating in the middle of a
control it no longer describes. It is pulled in at the two ends (left under the first
segment, right under the fifth) so a word longer than a fifth of the bar grows inward and
never leaves the bar's outer edges; under the middle three it is centred on its segment and
overflows into the empty columns beside it rather than wrapping or truncating.
**The line that holds it is always reserved**, because
an answer that grew a line would push the next statement down the page under the thumb that
just tapped. It is a polite live region, so setting a level — and clearing one — is
announced to a reader who cannot see the fill.

**Rule: the bar shows its direction before a tap, and shows it twice.** An unanswered row
of five identical blocks says nothing about which end is "more", and a child asked to set a
level has to know that before they can set one. So the blocks **rise** from left to right,
bottom-aligned like a signal meter, and while the statement is unanswered the reserved line
under them carries the **first level's word at the left and the fifth's at the right** in
muted type. Twice, because the two say it to different readers: the shape to a child who
never reads the line, the words to one who does not read the shape. **Those words are a
prompt, not a caption** — they stand only until a level is chosen, then give the line over
to the single chosen word under its own segment, and come back when the bar is emptied. The
line's five columns are unchanged either way and everything on it sits on one row, so only
the contents are swapped and the height
never moves. The end words are `aria-hidden` — assistive tech already hears all five as the
radios' own names, and the scale said a second time there is furniture read aloud. **The rise is the drawing only: the
tap target stays 44px on every segment**, with the block bottom-aligned inside a full-height
label, because a first option with half the target of the last one biases the answers it
collects.
Underneath it is still a radio group with one name per statement and every level named to
assistive tech, so the bar is five options rather than a picture of a value — and the fill
is derived from the row's value, not from which radio is checked, because every segment
below the chosen one fills too.

**Corollary: a second tap on the level the fill already ends on empties the bar.** Skipping
a statement has to stay reachable *after* a first tap — a child who taps by accident, or
decides they would rather not answer, otherwise has no way back, and the screen would have
turned an optional question into a compulsory one the moment it was touched. The tap that
empties is the one the control itself is worst at reporting: a radio that is already
checked fires no change event, so the clear is read from the click and the set from the
change, and the word line goes back to empty with the bar. **From the keyboard the same tap
is Space on the level already chosen** — activating the checked radio clears it, exactly as
a second tap does — and that is deliberate: it is the keyboard route to a skip, and without
it a reader who cannot point at the bar could answer a statement but never un-answer it.

**The screen resets the page when it mounts**: it scrolls the document to the top instantly
and moves focus to its own heading. It replaces a room that may have been scrolled a long
way down and leaves focus on `<body>` otherwise, so the next Tab would restart at the top of
the document and nothing would be announced. The reset lives in the screen rather than in
the page that mounts it, so the preview scene arrives the same way the live one does. It is
not a scroll *between* statements — that was built and rejected (see the rule below).

**Rule: choosing an answer changes that bar and nothing else — the page does not move.**
Scrolling the reader to the next statement on an answer was built and rejected: a child
has to be able to see the level they just set, and a screen that travels on the tap takes
the answer out from under them before they can check it. The column is scrolled by the
reader, at their own pace, like any other page.

**Rule: it is not carded on a phone, and is a narrow centred card above the small
breakpoint.** Width is the scarce resource at the design floor — a card's padding and
border come out of the bar, which is the one thing on the screen that cannot give — so
below that breakpoint the column sits directly on the page inside the dashboard layout's
own gutter and adds no horizontal padding of its own. Above it, width stops being scarce
and stretching the column across a desktop is the opposite defect, so the card returns
capped at the width the app gives a single-question page. The note field stands open at the
foot of the column, where the last statement's scroll lands.

**Rule: a statement stacks on a phone and is a row from `md` up, because the two widths run
out of different things.** On a phone width is the scarce resource, so the bar takes the
whole of it and the sentence sits above — that is the layout above, unchanged. On a desktop
width is plentiful and *height* is what runs out: the same narrow column stacked five times
is a tall thin ribbon down the middle of a wide screen, and the reader scrolls for want of a
layout rather than for want of room. So from `md` the card widens and each statement becomes
one row — the sentence taking the slack on the left, the bar with its reserved word line at
a fixed width on the right, the sentence centred on the *segment row* rather than on the
whole right-hand block, which is what stops it sitting visibly high of the thing it labels.
Halving each statement's height is what puts all five, the note and Done inside one desktop
viewport. The statement stays **one DOM block** at every width, with the row built as a grid
inside it, so the radiogroup's labelling never reaches across a layout — and the word line
is reserved in both, so setting or clearing a level still shifts nothing either way.

**Every statement is optional and an unanswered one is a skip**, which is why there is no
Skip button, no per-row skip control, and no state in which Done is refused — and why a
second tap has to be able to put a statement back into that state. Done carries
the committing flag the app-wide rule describes: set before the navigation, never cleared,
because the document is leaving.

The screen is judged in the preview scene rather than the style guide: what is open about
it is how the column reads at the page's own width, chrome and scrolling, which a component
card lifted out of the page cannot show.

## Daily token `user_name` encoding

`user_name` is a pipe-delimited `userId|role|displayName`, with three further slots — `|gamePlatform|gameUsername|gameExternalId` — where the room carries a game identity. Build and parse only through `src/lib/voice/user-name.ts`.

**Rule: which game identity a room shows is the *product's* decision, resolved once at token-mint, and every peer in a room carries the same one or none.** The token route maps the product's topic to a platform: a Minecraft topic reads the Minecraft account table, a Roblox one reads the Roblox table, and every other topic is about no single game account — no read at all, and a token with no game slots. Nothing downstream re-decides it: the client renders whatever platform the slot names, so a room cannot show one child's identity on a platform another child's row was drawn from.

**The platform slot is the gate, and it separates two different absences.** No platform means the room surfaces no identity (an instant room, or a topic about no game account) → the row hides the slot entirely. A platform with an empty username means "this room is about that platform and this person has no linked account" → the row renders "(Unknown)". Collapsing the two would put an empty Minecraft row on an Esports club.

**Rule: the token is the only identity channel, because the account tables' RLS forbids reading another user's row.** A per-participant client query is impossible, so each token carries only its owner's identity — read server-side, where a self-read is always allowed — and Daily broadcasts `user_name` to every peer.

**Rule: Strip `|` from every dynamic slot when building `user_name`.** The client splits on `|`; an unstripped name could spoof the role slot. Cosmetic only (server-side `is_owner` is the authority), but it matters on instant rooms where guests pick names.

**Rule: the parser tolerates every layout a live room can hold, because a token outlives a deploy.** A token is minted once at join and lives for the whole session window, so a deploy landing mid-window puts two formats in one room at the same time. The parser therefore reads the current six-slot form, the legacy five-slot Minecraft-only form (`…|username|uuid`, treated as platform `minecraft` — which is all it ever was), and the three-slot instant form. **A platform slot it does not recognise degrades to no game context rather than throwing**: these slots are cosmetic, and a peer minted by a newer deploy must drop its identity row, not blank itself out of everyone's roster. The role slot is the deliberate contrast — it drives what a row shows about a person, our routes are its only writers, and a bad one throws.

**The accepted consequence: for the one session window that spans a deploy, a room can hold five-slot peers beside six-slot ones, and the five-slot ones are read as Minecraft.** So on a Roblox product — or one whose topic names no game account at all — a pre-deploy joiner can transiently show a Minecraft-shaped identity row, or an empty "(Unknown)" one, next to correctly-typed peers. That breaks the "every peer in a room carries the same platform or none" property for exactly as long as that token lives. It is cosmetic, it is bounded by one window, and it self-heals the moment the peer rejoins on a token the new deploy minted — which is why the parser tolerates the legacy layout rather than refusing it and blanking the peer out of the roster entirely.

The account key crosses as text and comes back in the shape its platform stores it in: a Mojang UUID is already a string, a Roblox id goes over as its decimal string and is parsed back to a number (a value that is not a clean integer reads as `null` — an unverified row, which draws the silhouette, where a `NaN` would reach a thumbnail endpoint expecting an id).

## UI

**Rule: The UI is a pure consumer of the `VoiceRoomProvider` context.** All state and actions live in the provider + hooks; components only render what they're given and call actions. This is why the voice room demos in `/admin/ui-components` with a hand-built mock context (see the `src/CLAUDE.md` note on that page) — and why the *visual* design is freely tweakable with zero risk to the logic.

- `VoiceRoom` — the in-session layout (title row, screen-share viewport, zone list, control bar, the chat slot, participant list). Its `titleAccessory` slot renders a caller-supplied control at the right of the title row and is empty unless passed — instant rooms put their room-link chip there; scheduled rooms have no shareable link and pass nothing, so the row stays a bare heading with no gap held open.
- `ZoneList` / `ZoneCard` — the mobile-first vertical stack of zone cards. Tap a zone to move into it, or drag your avatar onto it (dnd-kit, `PointerSensor` + `TouchSensor` with a press-delay so touch-drag doesn't fight page scroll). Mods drag any avatar: onto a normal zone → move, onto a private zone → place. A private zone is also tappable for mods (they self-enter, writing their own occupancy). Member tiles render live video in place when on; `PrivacyScreen` blurs a private zone's occupants for an outsider (they're real participants, just SFU-blocked of media).
- `ZoneDialog` / `ZoneIconPicker` / `ZoneColorPicker` — mod-only create/edit; `MicSettingsPopover` — device picker + permission hint + live level behind the mic button.
- `VoiceControls`, `ScreenShareDisplay`, `ParticipantList` / `ParticipantRow` (no volume slider), `GroupSessionChat` (+ its pure row-to-view-model turn beside it), `MicLevelIndicator`, `VoiceAvatar`, `JoinVoiceButton`.

**Rule: a room is not a roster — the per-gamer dialog's affordance appears only on the rows of people who hold a seat in the group.** Who is in a voice call is whoever holds a token for it: the group's members, plus the Gedu running the session, plus anyone substituting, plus any admin who dropped in. A Gedu note is keyed to `(group, participant)` and the write RPC's target check asks whether the person currently sits in that group, so every one of those staff is an illegal target — a Gedu cannot take a note about themselves. The overlay the room is handed therefore carries the group's seat-holder ids alongside its notes and stamps, and the list gates the button on that set. Those ids are a field of the *client-side* overlay value, derived by whatever builds it — the server document has one entry per member of the group now already, note or no note, so its keys are the set. Nothing needs to send a second array of ids over the wire. Gating on the row's *role* instead would be wrong in a real case: a Gedu can hold a seat in some other group, and the question is membership of **this** one. Without the gate the button renders, the save goes out, and the database refuses it — the right answer arriving in the worst possible place.

**Rule: the room draws the same per-gamer dialog the workspace does, and it is the whole dialog — private note and creations both.** A Gedu is never better placed to write down what a gamer just made than in the session they made it in, so the overlay carries a member's creations beside their note and the room's dialog edits both halves. What the room does **not** draw is the owed marker: whether a creation is *wanted* is a fact about the product's flag and the run's final session, and this document deliberately carries neither. That signal lives on the workspace, where the schedule is.

**Rule: the staff-supplied overlay on a participant row rides its own channel, never the Daily token.** A newcomer badge and the existence of a Gedu note are staff working memory about a child; `user_name` is broadcast to every peer in the room, children included, and lives as long as the token does. (Creations are the one entry on that channel that is not staff-only — the member's own family reads the same list through their own document — and they ride it anyway, for the reason above; what keeps the privacy line intact is that the read is staff-scoped and no child's client makes it.) So the overlay reaches the list through `VoiceMemberFlairProvider` — a context supplied by whatever page mounted the room, filled from a staff-scoped read that a family's client never makes and RLS would refuse it anyway. Absent by default: with no provider the rows render exactly as they did before the overlay existed, which is what a child's room gets. Resolve it once for the list and hand each row its own answer, exactly as the figure lookup below does — it is a fact about the *viewer*, not about any one row.

**Corollary: the room's flair clock is frozen at mount, and the derivation from the overlay document is a pure function beside the page.** The badge answers in whole days and a room lives an hour or two, so the shared ticking `useNow()` would buy a day boundary nobody is waiting for and charge a full flair rebuild (a fresh Set, four fresh maps) every 30 seconds — re-rendering the whole participant list on a page holding live media, a dnd-kit board and the speaking-glow analyser. One `useState(() => new Date())` at mount instead, which also keeps every row's badge agreeing with every other row's for the session. The document→context turn lives in `derive-voice-member-flair.ts` rather than inside the page: the clubs-only gate, the seat-holder set and "absence is how none is spelled" all fail *silently* when they fail, and none of them needs a Daily call or a React tree to test.

**Rule: on a participant row the name is the only thing that may truncate, and the game identity is the only thing that changes place.** A game account is never abbreviated — a clipped username is worse than useless, since checking it against the server is the whole reason it is on the row — so the identity slot is `shrink-0` and sized to its own content. It carried a fixed 160px column once; that both clipped the long names and left a dead gap after the short ones, so it is gone. Everything else on the row is `shrink-0` too, and the name has `min-w-0 truncate`: a long name gives way, nothing else does.

The width budget is why the identity moves. Inside the dashboard container at the 360px floor there are 294px of row content; the avatar, the status pair, the note button, the moderator menu and their gaps take 170, leaving 124 for the name, the badges *and* the identity on one line. It does not fit — and did not before the note button existed either. So **the row is one wrapping flex line whose children are ordered per breakpoint**: from `sm` up the identity sits directly after the name, and below `sm` it is `w-full` and last in order, which drops it onto a line of its own indented past the avatar while the name and its badges stay together on the first. That ordering is the reason every item is a direct child of the row rather than nested into halves — nesting cannot move one item between two positions. The row's slack is parked on the trailing control group with `ml-auto`, so those controls pin right on every row regardless of what the name, the badges or the identity did with the space before them. That group is always rendered and always holds something, which is what makes it a dependable sink; the badges beside the name have no wrapper of their own, because a wrapper would have had to decide whether it renders at all — the honest answer being the badge's own window arithmetic, not the row's — and an empty flex child still costs a gap on either side of itself.

Anything new competing for that line does the arithmetic again rather than eyeballing it, per the `src/CLAUDE.md` rule on fixed strips sharing 360px.

**Rule: a mark that can arrive after first paint goes at the end of the run it joins, and the trailing controls are one right-packed group for the same reason.** The row is painted from the Daily token the instant the room is; the staff overlay lands a round trip later. What it brings therefore has to be **additive by construction** rather than by luck, and two placements are what make that true:

- **The trailing controls — note button, status icons, moderator menu — are one group carrying the row's `ml-auto`, with the note button at that group's left edge.** Because the group is right-packed, its right edge is the row's right edge and its contents pack leftward from there, so a note button appearing later grows the group into the row's slack and the icons and the menu keep their positions to the pixel. The button sat *between* the icons and the menu once, and there it shoved the mic and camera left by its own width on every row, every time the overlay resolved — an already-painted element moving on data's own schedule, which the app-wide layout rule forbids outright.
- **The newcomer badge renders after the Parent badge and is the last item on the identity line.** It is the only thing on that line that can arrive late, so it goes at the end of the run, where its arrival is absorbed by the line's slack instead of displacing an adult's role badge. The gedu roster row orders the two the same way even though its flair arrives in the same payload as the roster, so there is one order across both surfaces and no surface has to remember why.

The corollary for anything added next: put it where the run ends, or resolve it before the row's first paint. Reserving space for it is the wrong third option — the row cannot know whether a member is inside the newcomer window or has a note, so a held-open slot is a hole on most rows to prevent a shift on few.

**Rule: a participant row never goes looking for its own figure — the list resolves them all and hands each row its answer.** The identity slot draws whatever picture it is given, and where a platform's renders have to be looked up (Roblox: a thumbnails API rate-limited per IP across the whole serverless fleet) a hook per row is N requests against a budget one busy session could drain. So `ParticipantList` collects the verified account ids of the current participants and passes each row a URL or an explicit `null`. A platform whose image host is addressable by username (Minecraft) needs no lookup and the row derives its own; that is the one case where the list passes nothing.

**Corollary: a room's membership moves, so the lookup accumulates rather than re-asking.** The batch a static roster uses is keyed by its whole id set, which is right for a snapshot and wrong here: every join and leave would be a different question, discarding the answer and re-asking about the whole room, so a ten-person room filling one person at a time costs fifty-five upstream calls instead of ten. This list uses the live variant, which keeps an ever-seen set beside the resolved map and asks **once per change, about only the people that change brought** — a join with no linked Roblox account, or anybody leaving, issues no request at all. An id is marked seen before its request goes out, so a second join asks only about the newcomer even while the first request is still in flight. A failed batch settles its ids as "no picture" and is never retried; the map is component state and is never persisted.

**Rule: the identity slot's geometry never moves, on either platform or while a picture is in flight.** It draws the `head` figure, which is square on Minecraft and Roblox alike, so a room's platform does not change the row's shape — and the figure box is at its final size before any render lands, so pictures arriving (or failing, which is never retried) shift nothing.

**Rule: Don't violate the `src/CLAUDE.md` layout rules** — no in-place shifts of already-rendered content; the `committing` pattern on dialog submits. (Entering a private zone is now an in-place `userData` change, not a reconnect, so there's no transition screen to keep chrome mounted through.)

## Provider & hooks

- `VoiceRoomProvider` — context orchestrator; takes `groupId: string | null` (null = instant room → custom/private features disabled). Composes the hooks, derives `participantsByZone` (bucketing private-zone occupants by their authoritative occupancy row, self by synchronous membership zone), owns the unified `moveParticipantToZone` (moveUser + occupancy write/clear) and the one-shot confinement seed, and routes Daily app-messages in `handleAppMessage`. Exports `VoiceRoomContext` for the style-guide mock.
- `hooks/` — `use-audio-pipeline` (playback + analyser; mutes cross-zone via `element.muted`), `use-zone-membership` (userData self-move + mod `moveUser`; sole writer of `localZoneIdRef`), `use-zone-data` (DB custom zones + occupancy + realtime), `use-receive-permissions` (owner-side live `canReceive` projection over raw occupancy), `use-mic-devices`, `use-screen-share`, `use-moderator-controls`, `use-speaking-glow`, `use-local-stream-glow`, `use-wake-lock`. `hooks/types.ts` — shared types incl. the `VoiceRoomContextValue` contract.
- Outside this dir: `src/services/session-feedback/` (the child's own feedback row: the read that prefills the screen, the upsert behind Done, and the parse that narrows a stored answers object to the catalogue; and the admin read: `get_admin_session_feedback`'s dataset and its contract, for the admin feedback page), `src/services/voice/` (token service + `VoiceZonesService` + React Query hook), `src/app/api/voice/token/route.ts`, `src/lib/daily.ts` (Daily REST + room-name helpers + token `canReceive`/`user_id`), `src/lib/voice/receive-permissions.ts` (the pure `canReceive` projection, shared by the route + the hook), `src/lib/voice-window.ts`, `src/lib/voice/{user-name,audio-routing,zone-composition,glow,locked-session}.ts`, `src/lib/constants/{voice,voice-zones}.ts`.

## Env

`DAILY_API_KEY` (server, REST auth), `NEXT_PUBLIC_DAILY_DOMAIN` (both, room URLs).

## Known follow-ups

Per-participant volume slider (wiring kept, UI dropped — see TODO.md); lock state surviving rejoins; participant presence persistence. All deferred — and in tension with the Daily-owns-presence rule, so weigh that before picking one up.
