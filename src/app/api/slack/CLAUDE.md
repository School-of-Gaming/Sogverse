# Slack app

The endpoint of Sogverse's own Slack app, which posts the substitution requests to the
admins' channel (`src/lib/substitution-notifications/`, which also holds the app's setup),
links an admin's Slack account to their Sogverse account, and files the admins' feedback
as GitHub issues (`src/lib/slack-feedback/`).

## One route for the commands, the buttons and the form

`/api/slack/interactions` is both the slash commands' URL and the interactivity URL. It
tells them apart by the form body — a `command` field is a command, a `payload` field an
interaction — and acknowledges anything it cannot place without acting on it.

- **Slack's signature is the whole gate.** The request carries no session; nothing is
  parsed before the HMAC over the raw body verifies, and a timestamp more than five minutes
  off is refused, signature or not, so a captured request cannot be replayed.
- **Every answer is an empty 200 within Slack's three seconds**, and the work runs after
  it, answering through the request's `response_url` — ephemeral, so only the person who
  acted sees it. A success needs no reply: the channel's message changing is the answer.
- **A command is told apart by its name.** Staging's app names its commands with a
  `-staging` suffix and prod's without, so both fit in one workspace: `/link` and
  `/link-staging` are the link command, `/feedback-sogverse` and `/feedback-sogverse-staging` the feedback
  command. Any other name is acknowledged and ignored.

## Accept acts as the linked admin

An Accept press approves the offer as the admin the presser's Slack account is linked to —
the most recently linked admin account, resolved in the database from the signed payload's
Slack user id — through the same approval body the web's dialog uses, then syncs the request
in-process. **An unlinked presser is answered link-first**: the reply carries a fresh link
button and nothing is approved. A refusal is read out as one of the web dialog's four
refusals, in English, naming nobody — the press carries only an offer id.

## Feedback acts as the linked admin too

`/feedback-sogverse` opens a form whose submission files a GitHub issue credited to the linked
admin, by name, "via Slack" (`src/lib/slack-feedback/` has the form, the issue and the
GitHub App). It is the admin an Accept press acts as: which one a Slack user acts as is
decided once, in the database, and feedback asks a service-role function for that admin's
name rather than reading the links itself. Three things differ from the rest of the route:

- **It works in one channel only**, the same for both apps; run anywhere else, it says where
  and opens nothing. The channel sees everything that was filed.
- **The form opens inside Slack's three seconds or not at all.** Opening it spends the
  command's `trigger_id`, which Slack lets live three seconds, so the deferred work does
  the linked-admin read and opens the form before anything else. An unlinked caller gets
  the link button instead of the form.
- **A submission carries no `response_url`.** The empty 200 closes the form; the linked
  admin is checked again before filing, and the reporter is answered with an ephemeral
  posted in the channel. A blank summary is the one request answered with a body — the
  field's error, which keeps the form open.

## Previews from the admin testing page

The admin testing page's Slack tool posts, besides plain text, **every message the channel
can show about a substitution request** — each state in the order an admin meets it, then
the three ephemeral replies posted as ordinary messages labelled as the ephemeral they stand
for, since an ephemeral can only be sent through a press's `response_url`. The set is built
by the sending server from the live builder over sample requests, so it is how a change to
the message's look is checked from a dev machine. A press on it is answered by whichever
deployment the Slack app's interactivity URL points at, never by the machine that sent it:
**every control carries the `subpreview` prefix in its `action_id`, and a press on one is
answered with an ephemeral "this is a preview" line and touches nothing** — no approval, no
token minted. The link replies carry a fixed `preview` token that no row holds.

## Linking

Copied from Discord's linking (`src/app/api/discord/`), admins only. The command mints a
one-time token, stores only its SHA-256, and replies with a button to `/link-slack`, which
needs a session, refuses anyone but an admin and spends nothing on render; its confirm POSTs to `/api/slack/link`, which
spends the token on the admin's own session. A token lasts ten minutes and works once. The
link carries two capabilities: a press on Accept acts as that admin, and feedback is filed
in their name.
