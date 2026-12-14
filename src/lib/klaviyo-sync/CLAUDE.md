# Klaviyo parent sync

Every parent account has a Klaviyo profile that says who they are, their gamers, what
seats they hold and what they have paid; Klaviyo lists that record what kinds of seat they
have ever held; an SV Seat record for every seat they or their gamers have ever held; and
Klaviyo hears of what happens to them — an account opened, a seat
taken, a session attended or missed, a waitlist joined, a seat offered, a seat ended — as
events. One way only:
nothing Klaviyo holds is ever read back but what keeps the writes on the right profile — a
profile's id, its address and its email marketing standing. The newsletter
form on landing pages, and the guide claim that shares it, write to the same Klaviyo
account (`src/services/landing-pages/`), through the same client. Klaviyo is the source of truth for School of Gaming's own mailing
list; Sogverse stores no account-level answer for it.

## The database announces ids, never payloads

**Rule: the database says only *which parent* changed or *which event* happened; this
directory decides what Klaviyo is told.** Triggers on every table a parent's picture reads
put the parent's id in the profile outbox, and the rows that are events put themselves in
the event outbox. The sync reads one snapshot of each parent as they stand now and writes
the whole profile from it, so a new property needs no database change unless it needs data
the snapshot does not carry, and a new kind of change that should reach Klaviyo needs only
to enqueue the parent. Once per transaction the database kicks the sync route with a
Vault-gated `pg_net` call after commit; with no Vault secrets — every local stack and CI —
the outboxes fill and nothing is sent.

**A gamer is sent by first name, birth year and gender (owner ruling, 2026-12-11)** — the
first name on the SV Seat records and on the events about a seat or a place in line, so a
mail can say whose seat it is. Never a last name or a birth month: adding either is a
decision about children's data, not a new property.

**Every parent is filed at creation.** `create_parent` writes the profile, the terms
(whose trigger files `account_created`) and the parent's own filing in one transaction,
so an event never meets a parent without a snapshot, and a parent created without terms
is filed all the same. A gedu or a gamer is never filed. The profile trigger watches the
role as well as what the snapshot reads, so a row leaving `customer` is filed one last
time.

**A parent the snapshot read no longer returns is deleted from Klaviyo** by the Klaviyo id
they are bound to, through Klaviyo's data-privacy deletion, which also takes any
subscription and list membership that profile held, and the binding goes with it. A parent
who was never bound is found by the Sogverse id written on their profile as its external
id. That is the erasure path: an erased account must not survive as a marketing profile.
Their unsent events are finished unsent.

**Opting a parent out of Klaviyo starts at one predicate.** The drain asks one question of
each snapshot — is this parent kept out of Klaviyo? — and a yes deletes the profile and
drops the events exactly as for a parent who is gone. Nobody is kept out today. An opt-out
is a snapshot field and that predicate, and it has to reach the database too: the event
claim takes a customer's events only once they are bound, and an unbound customer is
filed for a profile sync wherever something needs the binding — by the drain before each
claim of events, for one with an event waiting, and on every look: their email marketing
in Settings and the admin user page. All three file through
`file_unbound_klaviyo_parents`, the one place that decides who may be filed, so a
kept-out parent that function still files would be filed on every drain and every look,
and their events never dropped.

## One Klaviyo profile per parent: the binding

**Rule: Sogverse stores which Klaviyo profile is each parent's, and every write about a
parent names that Klaviyo id.** Klaviyo matches a write that names a person by address or
external id to whichever profile it finds, and creates one when it finds none, so two such
writes racing each other make two profiles for one parent. The binding is one row per
parent, made once and never overwritten; a Klaviyo id is never two parents'.

- **The binder is the only code that may create a parent's profile.** It runs in the
  profile sync, for a parent with no binding, and tries in order: the profile carrying the
  parent's Sogverse id as its external id, which is how a parent synced before the binding
  existed is adopted; a new profile created from the address alone; and, when Klaviyo
  already holds the address, the profile holding it — one another source made, an
  Eventbrite attendee or a newsletter sign-up. **A profile is never created with an
  external id**: Klaviyo then creates a second profile at an address it already holds. One
  holding the address under another Sogverse account's id is never adopted, and the row
  fails instead: taking it over would strand that account's profile, and its erasure would
  miss it. The binder writes the whole profile onto what it found, the external id
  included, and only then binds; should another sync have bound the parent meanwhile, its
  binding stands and is the profile written.
- **A unit test holds every other module to the Klaviyo id.** It classifies every export
  of the Klaviyo client as free to use or restricted — naming a person by address or
  external id, or turning a string into a Klaviyo id — and fails on a restricted import
  anywhere but the module granted it. The binder and the drain are granted what they need,
  and the landing page's form is granted its one profile write by address, since its
  reader is a stranger no account owns; the id that write answers with is what its
  subscription and a guide claim then name. A parent's own email marketing in Settings
  reads and writes their bound profile by its id, and answers a parent not bound yet with
  a retry, having filed them, so the retry succeeds once the sync has bound them.
- **Klaviyo answering 404 for a bound id unbinds the parent**, and the unbind files them
  again: the profile sync binds them afresh in the same run, and the event sync fails
  their events, which wait for it. A profile deleted or merged in Klaviyo by hand is
  answered this way.
- **Nothing is backfilled; an unbound parent is filed when something needs the binding.**
  A parent bound by nobody yet is filed for a profile sync, which binds them,
  at three places: by the drain before each claim of events, for one with an event
  waiting; by their email marketing in Settings, which answers a retry meanwhile; and by
  the admin user page's read of their Klaviyo id. A quiet parent synced before the binding
  existed is bound the first time one of those needs it. A parent already filed is left
  as they are, so looking never resets a failing row's backoff.

## The contract is public

`contract.ts` is the only place a name Klaviyo sees is written: every profile property,
every metric and every event property, the SV Seat object and its properties, the
newsletter form's properties and the guide claim's event, and which lists a parent
belongs to. **A name there is a dependency marketing
has built on in Klaviyo**, where this repo cannot see it, so a rename is a breaking change:
add the new name, send both, tell marketing, and drop the old only once nothing uses it.
The unit test pins every name and its value type and fails on any change, so the change is
always deliberate.

- Custom profile properties are `sog_` plus a snake_case name; metrics are `SV ` plus a
  Title Case name; event properties are snake_case with no prefix, since the metric carries
  it. Klaviyo's own attributes — address, names, a valid E.164 phone, locale, country,
  external id — are sent as its built-ins.
- `sog_locale` is the app locale the parent reads Sogverse in, and `sog_spoken_languages`
  the languages their children may be placed in: two things, never called "language".
- Dates are ISO strings Klaviyo segments on as dates, never a countdown, which would be
  wrong the day after it was sent. An absent value is sent as `null`, which clears it.
- **A seat is a seat, whatever its billing mode.** `sog_product_types`,
  `sog_product_topics`, the type lists and `SV Enrolled` count every held seat — paid,
  free or a municipality's contract — and the event carries `billing_mode`, so a segment
  that wants paying families asks for it. Only `sog_paid_until` reads paid seats alone:
  the latest date any of them runs to, a club's subscription paid period end as a date in
  the club's zone, and a camp's or event's last day. The profile describes the seats held
  now, from booking: a seat counts while it holds its place, started or still to start, so
  a trial booked weeks ahead is on the profile at once. An ended seat, and the subscription
  that ended with it, are kept in the database but left out of the profile, so the lists,
  the events and the SV Seat records are what keep history. A trial whose session ran its
  course ended by the clock with nobody writing, so it leaves the profile at the parent's
  next profile sync.
- `SV Enrolled` is one event per seat that starts, with no money value: renewals reach Klaviyo
  through Stripe's own integration, and payments are profile totals
  (`sog_first_payment_at`, `sog_last_payment_at`, `sog_total_paid_eur`), never events.
  They count money actually charged: a €0 checkout or invoice records nothing. It
  says who holds the seat and, on a gamer's, the child's first name, birth year and
  gender, and it
  carries the UTM tag the browser's attribution cookie held at booking — stored on the
  booking, read through the seat's link to it, and only under marketing cookie consent, the
  same gate as the account's own tag. A seat with no booking (an admin's, a partner's) files
  it with no tag, and so does an admin's trial enrolment, whose booking is the admin's
  request and carries none. On a trial it also carries `session_starts_at`, the booked
  session's start, which a reminder before the session is built on; it is null on every
  other product.
  `SV Waitlisted` carries the waitlist join's tag under the same five names, and
  `session_starts_at` as `SV Enrolled` does: on a place waiting for a trial's date, that
  date's session's start; null on every other entry. A place an admin adds to a trial
  date's line carries no tag and no marketing answer, as an admin's enrolment does.
- `SV Cancelled` is `SV Enrolled`'s counterpart: one event per seat that ends, whatever
  its product's type or billing mode, at the moment it ended, except a trial seat whose
  session ran its course, which is nobody leaving. A trial booking cancelled before its
  session sends it too, at the cancel, whether the family or an admin booked it: its seat is deleted rather than ended, so the
  function deleting it files the event, since the row is not there to announce it; a move
  to another date that deletes it files it with `reason` `moved`, and a demotion into a
  date's line with `reason` `demoted_to_waitlist`. It carries the same seat
  facts — product, `billing_mode`, who holds it — and `reason`, the seat's end cause
  (`subscription_cancelled`, `admin_removed`, `parent_left` or `demoted_to_waitlist`, or
  `moved` for a club switch or a move), but not the booking's UTM tag, which belongs to
  the moment of booking. A subscription set to cancel at the end of its period sends
  nothing until the seat actually ends. A demotion sends `SV Cancelled` and the
  `SV Waitlisted` of the entry it files, and a later promotion a fresh `SV Enrolled` —
  on a trial, with the start of the date it books, which an admin may name. A
  place an admin moves to another date's line is a new entry, and sends its own
  `SV Waitlisted` with the new date's `session_starts_at`.
- **A seat an admin switches or moves to another product ends, and a new seat starts on the
  other product at the same instant**, and a trial booking an admin moves to another date
  goes and a seat on that date starts, so the pair is the ordinary pair: `SV Cancelled`
  for the seat on the product it left, with `reason` `moved`, and `SV Enrolled` for the
  seat on the product it joined — on a trial, with the new date's `session_starts_at` —
  carrying the booking's UTM tag (the new seat carries the
  old one's booking) and never its marketing answer, so a move subscribes nobody. Nothing
  on that `SV Enrolled` marks a move: `SV Cancelled`'s `reason` is what tells a move
  apart. Each event's unique id is `<kind>:<seat id>`, and every move starts a new seat,
  so every move is its own pair. A segment counting seats that ended leaves `moved` out.
- **`SV Enrolled`, `SV Cancelled` and `SV Session` carry `seat_id`**, the id of the
  seat's SV Seat record, which ties the event to the record — on the `SV Cancelled` of a
  trial booking cancelled before its session, a record the next profile sync deletes. `SV Waitlisted`
  and `SV Seat Offered` say who holds the place in line, the same facts as a seat's, with
  `seat_id` null: no seat exists yet.
- `SV Session` is one event per attendance mark a gedu writes, present or absent. A mark
  changed to the other status is a new event, keyed by session, gamer and status, so a
  mark set back to what it was is the earlier event again and Klaviyo does not count it
  twice; a deleted mark sends nothing.
- A gamer is `sog_gamer_birth_years` — one string per gamer, so twins appear twice and a
  segment asks whether the list contains `2016` — and `sog_gamer_genders`, the distinct
  genders given. Never an age, which would be stale a year after it was sent.
- **Staging accounts use addresses the tester owns** — a plus-address of their own mailbox
  (`name+staging-1@…`) is the usual one — because a staging registration with the
  mailing-list box ticked subscribes that address in staging's Klaviyo account.
- The account's `sog_utm_…` properties — the tag the account was created with — and the
  newsletter's `sog_newsletter_…` ones are separate on purpose: a subscriber who later
  opens an account is one profile.
- **A UTM tag is sent whole or not at all**, under every set of names — the account's, the
  newsletter's and the events': five `null`s when none was captured (no marketing cookie
  consent at the moment of capture, or a seat with no booking), five strings when one was,
  `""` for a part the link did not carry. Klaviyo keeps `""` as `""`, so a segment tells a
  parent who arrived untagged from one whose tag was never captured. The newsletter's one
  difference: a sign-up with no marketing cookie consent, and so no tag captured, sends
  none of its five, so a tag an earlier sign-up recorded stands. A sign-up that consented
  but arrived untagged sends five `""`s and replaces it, on purpose.
- `SV Guide Claimed` is the one event the sync does not send: a landing page's guide
  section records it, after subscribing the address, each time a signed-out reader claims
  its guide by email — every claim its own event, under the id the form posts with it,
  which a retry repeats, so a claim retried after a download the browser lost is one
  event. It names, by its id, the profile the form's write by the typed address answered
  with, since no account need own it, and carries `guide_id`,
  `page_id` and `locale`, the page's. It is the only record of a claim anywhere.

## Sogverse sends facts; Klaviyo derives

**Rule: the contract sends what happened and what is so, and leaves to Klaviyo anything its
own segment and flow filters can work out from those.** A derived property is a second
copy of a fact that can only lag it, and every one is another public name to keep. So there
is no youngest or oldest child (a segment filters the birth years), no commitment flag (a
parent committing money is their first `SV Enrolled` whose `billing_mode` is paid, a
deferred-billing club included — a seat an admin moves onto a paid camp or event also
sends a paid `SV Enrolled` with no payment behind it, and `sog_first_payment_at` is when
money was actually first charged; a seat taken on something free, `billing_mode` free or a
municipality's contract, is the warm lead; a first booking of a kind is a filter over
`SV Enrolled` too), and no last-attended date (a filter over `SV Session`).
A new property earns its place only when Klaviyo cannot reach the answer from what is
already sent.

## Lists are history

**Lists are only ever added to.** Every profile sync adds the parent to
`SV Account`, and for every seat held, whatever its billing mode, to its type's list:
`SV Club` for a consumer club, `SV Camp`, `SV Event` and `SV Municipal club`. Klaviyo's add is a no-op for a
member, so repeating it every sync costs nothing, and nothing ever removes anyone: a list
answers "ever had", which the snapshot alone cannot, since it holds only the seats held now.
**Staging's Klaviyo account mirrors production's**: the same lists under the same names,
written by the same code, so every deployment needs every list id. The ids are deployment
configuration (`lists.server.ts`), and an unset id fails the row, naming the variable,
before anything is written.

## SV Seat: a custom object record per seat

**Every seat a parent or one of their gamers holds or has held is one record of the
`SV Seat` custom object**, the seat's id as the record's id, related to the parent's
profile by the Klaviyo id they are bound to, never by address or external id: a
relationship by those creates a profile when it finds none. An ended seat keeps its
record, with `ended_at` set; a club switch or a move ends one seat and starts another, so
it is two records. A seat that no longer exists has none: a trial booking cancelled before
its session, moved to another date or demoted into a date's line deletes its seat, and the
parent's next profile sync deletes the record in Klaviyo.
It is what lets marketing time a flow against a seat's own dates, which a profile
property cannot do for a family holding several seats.

- **`start_date` is the flow trigger**: the first session's date in the product's zone.
  A flow is triggered on that date property and offset in days ("3 days before"). An
  instant would land on another day in the account's zone, so the instant is
  `starts_at`, and `local_start` is the start on the product's wall clock for a template
  to print as it reads in the club. A trial's first session is the one of the date it was
  booked for. Any other seat's skips a session cancelled for the group it was placed in
  at that session, so a regroup or an end later never moves the date back. A seat ended
  before its first session has no `start_date`; one that ran keeps the date it had.
- **A reminder already scheduled is dropped when its seat's date goes.** Before each step
  a date-triggered flow re-checks the date it was triggered on, and skips the profile
  ("Date Property Value Changed") when the record is gone or its `start_date` changed or
  cleared — checked on staging on 2026-12-14. So a cancelled or moved trial booking, a
  seat ended before its first session and a moved date all leave a reminder flow on their
  own, and the flow needs no filter for them; the date trigger offers only profile
  filters anyway, never one on an `SV Seat` property.
- **`ended_at` is sent as stored**, and a trial's is set from booking: the end of its
  booked day, an instant still to come. A seat has ended when `ended_at` is in the past,
  never merely because it is set.
- **`my_sog_url` is null until the seat is placed, and again once it ends**: only a
  placed enrollment has a family page. A trial is placed in its product's one group at
  booking, so its record carries the page from then. A trial's day ends by the clock
  with nobody writing, so its record keeps `placed` and `my_sog_url` until the parent's
  next profile sync; its date is past by then, so no reminder reads them.
- **`cancel_url` is the seat's cancel page, null exactly when `my_sog_url` is**, absolute
  on the bare path like it. A monthly seat already set to stop still carries it: the page
  answers such a click with the date the seat ends.
- **Siblings each enter a flow**, one record each, so two children in one club make two
  reminder emails on the same day. Smart Sending must be off on a reminder email, or
  Klaviyo drops the second as a repeat.
- **A flow built after its records exist does not see them** unless it is started with
  "Add past profiles".
- **A record reaches Klaviyo about 30 minutes after it is written**, and the write is
  answered before Klaviyo has read it: a record its mapping cannot read is refused only
  in the object type's ingestion log, never to the sync.
- **The profile sync writes a record only when it changed.** Every seat ever held is a
  record, so sending them all on every sync would grow with the family's history. Each
  send stores a hash of what was sent in `klaviyo_seat_records`, and a record that hashes
  the same is skipped. The hash covers the parent's bound Klaviyo id, so a parent bound
  afresh has every record rewritten onto the new profile, and the data source, so a
  deployment pointed at another account sends them all again. A failed send fails the
  row like any other call; the records sent before it stay stored, and the retry sends
  the rest.
- **A record Klaviyo rejects after its 204 is not resent until its content changes**,
  because the hash is stored on the 204 and the rejection shows only in the object type's
  ingestion log. To resend: `UPDATE klaviyo_seat_records SET document_hash = '' WHERE …`,
  then file the affected parents. Never delete the rows: they are the erasure inventory.
- **`klaviyo_seat_records` is the erasure inventory.** It has no foreign keys and outlives
  the parent. Each row names the parent and the seat's holder, so an erased gamer's
  records are found under a guardian who stays even once the seat is gone. The sync deletes a gone parent's profile but never their records or these
  rows, and Klaviyo is not documented to take a profile's records with it, so an erasure
  deletes the records by these rows (the `gdpr-erasure` skill).
- **A parent still there has the records of their vanished seats deleted.** A profile sync
  reads the parent's rows, and a row whose seat the snapshot no longer names is deleted
  in Klaviyo — by `<object type id>:::<seat id>`, as one bulk delete job — and the row is
  kept, stamped `deleted_at`, and neither sent nor deleted again. Klaviyo runs the job after
  answering it, so an earlier write of the record landing late can bring the record back,
  and the row is then the only inventory an erasure can find it by. That rare ghost record
  is accepted, though its future date can fire one stray reminder. A write after the
  stamp — a drain whose lease lapsed, sending from a snapshot read before the seat went —
  clears it, so the parent's next sync finds the seat still gone and deletes the record
  again. A failed delete fails
  the row and leaves the rows unstamped, so the retry deletes them.
  Whether the seat is gone is asked of `seats` at the delete, not read off the snapshot,
  which is as old as the batch: a sync running alongside may have stored the row of a
  seat booked since, and only a deleted seat, which never returns, loses its record.
- **Below Klaviyo's Advanced plan an account allows one object type of fifteen
  properties**, and `SV Seat` uses all fifteen: a new property means retiring one by
  agreement with marketing. Klaviyo refuses to remove a property from the object
  (refused on staging, 2026-12-14), so retiring one means deleting the object and
  creating it again in each account (Operator setup, below).
- **A property's id is permanent.** Klaviyo identifies an object property by its id, a
  positive integer the contract chooses, and the mapping names each property by that id,
  so an id given to another property renames it in place in the account. Removing a
  property retires its id, kept in the contract's retired list so it is never given
  again, and a new property takes the next id never used, retired ones counted. The ids
  need not be contiguous. A unit test holds them unique, clear of the retired list and
  within fifteen properties.

## Consent rides on the event that recorded it

**Klaviyo owns marketing consent; the sync sends a yes once, with the event of the moment
it was given, and never sends a no.** Two moments give one:

- **Registration.** When the account's creation event goes out for a parent who ticked
  the registration form's mailing-list box, the sync subscribes them under the custom
  source `Sogverse account registration`. The answer, yes or no, is also the
  `sog_registration_marketing_answer` property.
- **A product sign-up that asked.** A product may ask "I want emails from School of
  Gaming", unticked, with every booking, a waitlist join included. The answer is stored
  on the booking, never in `marketing_consents` and never on the seat, where a signed-in
  child could read it, and a yes subscribes the parent,
  under the custom source `Sogverse product sign-up`, when the event the booking's own
  insert files goes out: `SV Enrolled` for a seat taken at once, `SV Waitlisted` for a
  waitlist join. A later promotion or demotion never carries it, so a parent who has
  unsubscribed since is not subscribed again. The answer is never an event property.

Both subscribe to email marketing into the marketing-consent list, `SV Marketing consent`,
the same list the newsletter form subscribes into.
The profile sync never sends a subscription status of its own, and an unticked or
never-asked answer sends nothing, so an unsubscribe in Klaviyo is undone only by a fresh
yes the parent gives later.

**An address change keeps a subscribed parent subscribed (owner ruling).** Klaviyo keeps
email marketing consent with the address, not the profile: a subscribed profile moved to a
new address is left never subscribed there, and the old address keeps its consent. So
when a profile sync finds the profile holding another address and subscribed, it reads
the standing again after the move, and one left never subscribed is subscribed at the new
address into `SV Marketing consent` under the custom source `Sogverse address change`. A
new address that had unsubscribed, or is suppressed, is left as it is: a deliberate
unsubscribe is never lifted.

**The carry is a debt kept on the parent's profile outbox row** (`consent_carry_owed`),
because the sync that moves the address can fail before it subscribes, and the retry then
finds no address change to notice:

- **Owed** before the move: the sync records it on the row first, and does not move the
  address if it cannot.
- **Kept** through everything short of the carry: a failed sync, the backoff, parking and
  a fresh filing leave it owed, and the claim hands it to the next sync. A sync finding it
  owed reads the standing after its write and subscribes whatever address the profile now
  holds, so a parent who moved again in between is carried to the latest address.
- **Settled** once that address is subscribed, or was found subscribed, unsubscribed or
  suppressed already — and unsent when the parent is gone and their profile deleted.
- **The finish never deletes a row that owes one**: a sync that finished without carrying
  — one running alongside after its lease lapsed — hands the row back due instead.

**History filed after the fact never subscribes anyone.** It goes through
`enqueue_klaviyo_event` under the unique id the live trigger gives that event, so nothing
already filed or sent goes out twice. It stores `marketing_opt_in` null, so whichever
deployment drains it reads no yes, and it files no account creation, whose consent is read
from the parent when it is sent.

## The outboxes and the drain

- **Profiles drain before events**, so an event lands on a profile that already says what
  it is about. A profile is written whole by its bound id, its address and external id
  included, so a changed address moves across rather than splitting the parent in two. An
  address change onto an address Klaviyo already holds as another profile is refused by
  Klaviyo, and that row fails until it parks.
- **An event goes only to a bound profile that is current.** The claim takes a parent's
  events only once they are bound and have no row in the profile outbox, in any state;
  then the drain reads the bound profile once per parent per batch. Klaviyo drops an
  event for an id it no longer holds without a word, so a 404 unbinds the parent and
  fails their events. A profile holding another address than the snapshot's is not
  current yet — the parent changed after the claim, or Klaviyo's copy was edited — so the
  parent is filed for a profile sync and their events fail until it has run. Otherwise
  the event names the profile by its id alone, and a subscription names the id with the
  address Klaviyo holds, which it requires: an id sent with another address rewrites the
  profile's address.
- **One race is accepted, and heals itself.** Klaviyo processes a subscribe or unsubscribe
  job later than it accepts it, so one queued with the profile's old address and
  processed after a profile sync moved the address puts the old address back — and a
  subscribe still waiting when the move reads the standing may be missed by the consent
  carry. Nothing notices at once. The parent's next event finds the profile holding
  another address than the snapshot's, files them again, and that profile sync moves the
  address and carries the consent as for any address change.
- **A claim leases rows for two minutes; finishing compares the seq**, so a parent changed
  mid-sync is synced again. A failed row backs off 2^attempts minutes, capped at an hour,
  and after twelve attempts is **parked** (`next_attempt_at` infinity, `last_error` saying
  why) until the parent next changes. A 429 is an ordinary failure.
- **One row's failure is that row's**, recorded on it as a label — the call and Klaviyo's
  error codes, never an address or a name — and the batch goes on.
- **No key, no claim.** Where `KLAVIYO_PRIVATE_API_KEY` is unset the drain claims nothing,
  so every row stays due and goes out once the environment is configured.
- **A drain runs until both outboxes are empty, with no time limit of its own.** The sync
  route answers 202 at once and drains after the response; the platform's default limit
  on the function is the only one, and the route sets none. A drain stopped mid-batch
  loses nothing: its leased rows are taken by a later drain once the lease runs out, and
  every call repeats harmlessly. A backlog larger than one drain gets through — the first
  sync after deploy, which files every parent — is finished by the next kicks, or by
  calling the route by hand with the environment's secret.

## Nothing runs on a clock

**A failed row waits for the next write anywhere.** Every write that files a parent or an
event kicks the sync, and the drain claims every row that is due, not only the one that
kicked it — so a lost kick, a sync that died holding its lease or a backoff run out is
picked up by whichever write comes next, from any family. Nothing kicks a quiet database;
that latency is accepted. A parked row waits for its own parent to change.

**When parents stop reaching Klaviyo**, look at the outboxes' parked rows and their
`last_error` first, on the hosted project (`supabase/CLAUDE.md` governs reading it).

## Operator setup

These are writes to a hosted project, its deployments and the Klaviyo accounts. On
production they are made by the owner or with the owner's say, never by a session on its
own initiative; staging, its Klaviyo account included, is the place to try them and break
things first (`supabase/CLAUDE.md`). Each environment
has its own Klaviyo account: `School of Gaming Staging` for the local server and Vercel
Preview, `School of Gaming` for Production. Every value below comes as a pair in
`.env.local` — the unsuffixed name holds staging's, `…_PRODUCTION` holds production's — and
is set on Vercel under the unsuffixed name, Preview from the one and Production from the
other. The code reads only the unsuffixed names.

- **The key.** `KLAVIYO_PRIVATE_API_KEY`, a private key for that environment's account,
  full access, or custom with at least Profiles read and write, Lists write, Subscriptions
  write, Events write, Data Privacy write and Custom Objects read and write. A key missing
  a scope fails every call that needs it.
- **The lists**, the same six in both accounts, all single opt-in, their ids from Lists &
  segments → the list → Settings: `KLAVIYO_MARKETING_CONSENT_LIST_ID`
  (`SV Marketing consent`), `KLAVIYO_ACCOUNT_LIST_ID` (`SV Account`),
  `KLAVIYO_CLUB_LIST_ID` (`SV Club`), `KLAVIYO_CAMP_LIST_ID` (`SV Camp`),
  `KLAVIYO_EVENT_LIST_ID` (`SV Event`) and `KLAVIYO_MUNICIPAL_CLUB_LIST_ID`
  (`SV Municipal club`). The sign-up and the registration tick fail without
  `KLAVIYO_MARKETING_CONSENT_LIST_ID`, every profile row fails without
  `KLAVIYO_ACCOUNT_LIST_ID`, and without a type's list every parent holding a seat of
  that type fails their profile row until it is set.
- **The SV Seat object.** `npx tsx scripts/klaviyo-seat-object.ts` creates it in the
  account of `KLAVIYO_PRIVATE_API_KEY` (`--production` for the `_PRODUCTION` key; add
  `--dry-run` to see the writes first): the data source, the object type, its
  relationship to Profile, the mapping and the activation, each only if missing. It
  prints the data source's id for `KLAVIYO_SEAT_DATA_SOURCE_ID` and the object type's for
  `KLAVIYO_SEAT_OBJECT_TYPE_ID`, which names a record to delete; without either every
  profile row fails. Every property and its mapping entry go under the contract's id for
  it. An object already active is checked instead, its properties matched by id and its
  mapping's data source against the contract, and each differing property is named by
  name and id. A contract that only adds properties is settled through a draft: the
  script opens one, sets its properties and mapping to the contract's and activates it,
  and the object reports publishing for a while before it is active. A property the
  object has and the contract lacks cannot be: Klaviyo refuses to remove a property from
  the object, even in a draft (refused on staging, 2026-12-14), so the run fails and the
  object has to be deleted and created again. Deleting it is the operator's act, in
  Klaviyo (Data → Custom objects) or with `DELETE /api/object-types/{id}`; the next run
  creates it fresh. It costs a new object type id, to set in `.env.local` and on Vercel;
  Klaviyo rebuilds the records from the data already ingested; and every flow, segment
  and template built on the object stops working until rebuilt on the new one. A record
  is rewritten in the new shape only by its parent's next profile sync, so after either
  change file every parent who holds or held a seat.
- **The secret.** `KLAVIYO_SYNC_SECRET`, one random value per environment, sensitive,
  then a redeploy. An unset secret refuses every call to the sync route.
- **A deployment pointed at an account it has never written to starts with that account
  empty**: the drain sends only parents whose outbox row is due, so every parent has to be
  re-filed before the account holds them.
- **Vault, per hosted Supabase project**: where its deployment's sync route is, and that
  deployment's secret.

```sql
SELECT vault.create_secret('https://staging.sog.gg/api/klaviyo-sync/sync', 'klaviyo_sync_url');
SELECT vault.create_secret('<that environment''s KLAVIYO_SYNC_SECRET>', 'klaviyo_sync_secret');
```

Prod points at `sog.gg`. The order against the deployment does not matter: a kick
the route refuses leaves its rows due, and the next write kicks again once both sides hold
the same secret.
