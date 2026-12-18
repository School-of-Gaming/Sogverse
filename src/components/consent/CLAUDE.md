# Cookie consent and the advertising scripts

This directory holds the consent question, the answer, and the one advertising script the
answer switches on: the Google Tag Manager container. Meta's and Reddit's pixels, GA4 and
Google Ads are tags inside it. Our servers report the same moments to Meta and Reddit
through their Conversions APIs. The strip's own layout rules live in
`src/components/layout/`.

## Who holds what

**The ad platforms are used as their vendors design them, and the ad team — our marketing
staff and the agency that runs our campaigns — is trusted with Tag Manager the way admins
are trusted with the admin UI.** They add, change and debug tags, Custom HTML and Custom
JavaScript included, with no engineering change and no runtime fence from the app. Don't
build one back: no allowlist of tag types, no blocked triggers, no wrapped vendor globals.

**Two things are held by the app and are not the ad team's to change: nothing runs
without marketing consent, and nothing runs for a child.** The rest of this file is how
those two hold, what the app hands the container, and what our servers report.

## Who and where

**Ad scripts and server reports run only for a visitor who granted marketing and is
anonymous or a signed-in `customer`.** Never for a `gamer`; never for staff (`admin`,
`gedu`), who are not an ad audience and in whose session a publisher's custom code must
not run; never for a signed-in session whose role cannot be read, since all that is known
of it is that it is somebody's account, possibly a child's.

**They run on every page, private parent pages included, except token pages.** An address
carrying a record's id may travel: an id is not a secret. A token page is one whose
address carries a single-use token or a capability link (password and PIN reset, email
verification, seat offer, the Discord and Slack link pages, the OAuth consent page, a voice
room's share link), any page whose return-path parameter points at one, and any address
matching no route. A vendor library sends the page address with every event and the
referrer with the next, so this is a security rule, not a privacy one.

**Nor on an auth step returning behind the sign-in.** A sign-in, register or sign-up page,
or the parent unlock page, carries the page the visitor set out for as its return target,
query included, so its own address repeats that page's (a gedu's invoicing month, a
group's id). When the target is anything but a public page, the auth step's page gets
the strict shape, no scripts and no reports. A target on a public page — the shop, a
landing page — exposes nothing the vendor could not see on that page itself, so it leaves
the auth page open and sign-up attribution on those flows untouched; so does no target.
"Public" is the proxy's own list of pages a signed-out visitor may open
(`src/lib/navigation/public-pages.ts`), read by both, so the two never disagree.

**One module states the rule, `src/lib/ad-tracking-scope.ts`, and the browser gate, the
page-event route and the proxy all ask it.** A new page carrying a secret in its address
joins its token-page list, and a new public page joins the public list it already has to
join for the proxy; nothing else needs to.

**Children.** Nothing runs in a gamer's session, and the app never pushes or reports a
fact about a child: a child-added event says only that a parent added one. The address of
the page travels with every event, and a parent's page address can carry a record's id (a
child's profile, a seat); an id is not treated as a secret,
and a name never appears in an address or a page title. What a tag
reads off a page is the ad team's responsibility. Automatic matching (form scraping) is a
switch in the vendors' dashboards that they are asked to leave off, because a child's first
name is typed on product pages and the app already supplies the parent's own details.
There is deliberately no code enforcing that and no obfuscation of form fields.

**Nothing before a yes.** Before the banner is answered, and after a refusal, no tag, no
cookie, no report. Google's "advanced" Consent Mode, which loads tags before an answer, is
ruled out. The one load-bearing thing in the loader is its order: the Consent Mode default
(everything denied), then the granted update, then the container script — a tag that fires
before it has read a consent state assumes it may store. All four signals follow marketing,
`analytics_storage` included: `analytics` covers Vercel's cookieless counting alone.

## The two CSP shapes

**The proxy issues each document one of two policies, and the gate never loads the
container in a document that did not get the open one.**

- **Open**, for a request whose viewer and page pass the scope rule: production
  `script-src` adds `'unsafe-eval'` (Tag Manager's Custom JavaScript variables need it),
  and the image, connect, frame, style and font lists name every host the approved
  platforms use, Tag Manager Preview and Reddit's configuration host included. The lists
  follow each vendor's published CSP guidance in the vendor's own pattern form
  (`*.google.com`, not `www.google.com`): a tag picks among the hosts its pattern covers, so
  a narrower hand-picked host is how measurement gets blocked silently, and a host no
  vendor documents stays only with its reason written beside it. Google's per-country
  `*.google.<tld>` patterns are generated from Google's published domain list
  into `src/lib/google-country-hosts.ts`; `node scripts/generate-google-country-hosts.mjs`
  refreshes it. The one place a pattern is refused is Meta's hosted Conversions API, a
  dataset setting the ad team switches on in Meta's dashboard, after which the pixel
  posts a copy of every event to a server Meta runs for that dataset: its two hosts sit
  on public clouds, so the connect list names them exactly and never by wildcard. Meta chooses them per dataset, and the pixel's own settings file
  states the current pair.
- **Strict**, for everyone else and for any response issued before the role is known: no
  `'unsafe-eval'` and no ad host in those lists. That blocks images, connections, frames,
  styles and fonts from those hosts, not scripts: `'strict-dynamic'` lets a script trusted
  code inserts load from anywhere, so the gate on the container is the app never inserting
  it into such a document.

**Consent is deliberately not part of the choice.** A visitor accepts inside a document
whose policy was already issued, and the container then loads in that same document. A
document's policy cannot change, so a strict document stays without the container even
after a client-side navigation onto a page that would have qualified. The proxy tells the
root layout which shape the document got through a request header, and strips any copy the
client sent. The policy the proxy copies onto the forwarded request is always the strict
one: Next.js reads only the nonce from it, and both shapes carry the same nonce. A
response to a request the browser marks `Sec-Fetch-Dest: empty` (the router's in-app
navigations and prefetches) is not a document, so it carries the strict policy even where
the scope rule passes; that request header to the root layout still follows the scope rule
alone, because a flight render must be told what the document render was.

**The container's loader script carries the request's nonce.** Under `'strict-dynamic'` the
container's external scripts are trusted because trusted code inserted them, but an inline
script — a Custom HTML tag — still needs a nonce, and Tag Manager copies it from its own
loader element.

**The open shape's host lists are the one technical limit left on where container code can
send data, and it is weak by design**: a publisher can send to their own account on an
approved host. The design rests on trusting whoever can publish, so a compromised publisher
account is equivalent to a compromised admin account for every consenting parent.

## What the container is pushed

This `dataLayer` contract is what the ad team builds on (`src/lib/gtm-events.ts` has the
names and why each).

| Push | Fields |
|---|---|
| Loader | consent default, consent update, `gtm.start`, then the script |
| Parent identity | `user_data`, once per document, before its first event (below) |
| Reset, before every event | `ecommerce`, `advertised`, `outcome`, `meta`, `meta_event`, `reddit_event`, `reddit_custom_event_name`, `lead_source`, `guide_id` set to null — the container's model keeps what it was last told, so every field some event leaves out is reset, and the compiler holds that list complete |
| Every event | `event`, `event_id`, `page_path`, and the vendor names `meta_event` / `reddit_event` (`reddit_custom_event_name` on the one custom event) |
| `page_view` | every eligible page reached; a re-render is not a view |
| `view_item` | `ecommerce`, `meta`, `advertised` |
| `add_to_cart` | `ecommerce`, `meta`, `advertised` — the click into the sign-up flow from a product page, the platforms' checkout start |
| `sign_up`, `child_added` | `ecommerce` and `meta` only when the server's report names an advertised product, otherwise `ecommerce: null`; no `advertised`, since the server reports every one |
| `generate_lead` | `lead_source` (`newsletter` or `guide`) and `guide_id` (`null` for the newsletter), for GA4; `meta` with the same `lead_source` and, for a guide, `guide_id` — what the server's report carries as `custom_data`, so whichever copy Meta keeps has them — every post a landing page's email form makes that the route accepts, the newsletter sign-up's and a signed-out guide claim's alike; `page_path` is the landing page. Meta's and Reddit's `Lead`, the names `sign_up` also takes |
| `enrolment` | `ecommerce`, `meta`, `advertised`, `outcome` (`enrolled` or `waitlisted`) |
| `start_trial` | `ecommerce`, `meta`, `advertised` — a free trial session booked, pushed **instead of** `enrolment`; no `outcome`. Meta's `StartTrial`, Reddit's `Custom` named `StartTrial` |
| `begin_checkout` | as `enrolment`, `outcome: sent_to_checkout` — handed to Stripe; analytics only, no vendor names |
| `purchase` | `ecommerce` with `transaction_id` (the booking's id, also its `event_id`), and `value`, `currency` and the item's `price` all the amount Stripe charged at checkout; `meta`, `advertised` — from the confirmation page after payment, beside the seat's `enrolment`, only when the server claimed the report and the checkout charged more than nothing (below) |

- **`event_id` is minted per push**, and is the key each platform deduplicates a browser
  event against its server copy by. A second view of a page is a second event.
- **`page_path` is the internal path**: locale stripped, slug untranslated, ids kept, so one
  page is one row in every language.
- **The vendor names come from the same table the server reports use**, so a tag never types
  an event name by hand and the browser and server cannot use two words for one moment.
- **Every product is pushed, with `advertised` beside it.** Products we do not advertise
  (municipality clubs, anything invoiced off-platform) are `advertised: false`, so analytics
  counts them and an ad tag can skip them. `meta` is the same product in the shape Meta's
  tag takes whole. A queue place, an account and a child added carry no value.

**`user_data` holds three platform-shaped objects of the signed-in parent's own details**:
`meta` (`em`, `ph`, `fn`, `ln`, `ct`, `country`, `external_id`), `reddit` (`email`,
`phone_number`, `external_id`) and `google` (`sha256_email_address`, `sha256_phone_number`,
and `address` with `sha256_first_name`, `sha256_last_name` and plain `city` and `country`,
the form Google asks for). Every other value is SHA-256 of the platform's own normalised
form, computed by `src/lib/ad-identity.ts`, which the server reports share — so the browser
and server send identical hashes. The platforms normalise differently (Reddit strips the
dots and the `+` alias from every address, Google the dots from a Gmail address only, Meta
neither), and none may be "fixed" to match another. Events pushed while it is being built
wait for it, in order. An anonymous visitor gets none.

**A checkout start counts attempts, not people, and that is accepted.** It is pushed once
per product page reached, so a parent who creates an account and comes back to enrol, or
abandons Stripe and retries, is two. The enrolment is still reported once, and that is the
number a campaign is judged on.

## What our servers report

Through Meta's and Reddit's Conversions APIs; Google gets nothing from our servers. The same
moments, under the same `event_id`, so each platform counts a browser event and its server
copy once. **A route reports once, to every platform at once**
(`src/lib/ad-conversions.server.ts`); each platform's reporter applies its own switch and
the consent gate, so one failing leaves the other untouched. A new platform is added
there, never at a call site.

- **Committed outcomes** — an account created, an address left on a landing page's email
  form, a child added, an enrolment or waitlist place, a trial session booked — are
  reported by the route that commits them, after the response, under the id the browser
  sent with the request.
- **A trial booked is `StartTrial`, never a registration**: a free trial is neither a purchase nor a sign-up for the thing itself, so the
  booking route reports it to Meta as `StartTrial` and to Reddit as its custom
  `StartTrial`, in place of `CompleteRegistration` and `SIGN_UP`, with the product valued
  at nothing.
- **A landing page's lead** is reported from `/api/landing-pages/subscribe`, a public route,
  so it gates the session as `/api/page-events` does: an anonymous reader reports with no
  account, a signed-in parent with their own, anyone else not at all. To Meta it carries
  `lead_source` and the guide's id in `custom_data`, for a custom conversion to split on;
  Reddit's event has no field for them. `event_source_url` is the page's id address.
- **A paid seat** is reported from the confirmation page Stripe returns the parent to, since
  the webhook's request carries no consent cookie, IP or vendor cookie: the page asks
  `/api/purchase-events`, which checks consent, reads the Checkout Session's total from
  Stripe, takes a once-only claim on the booking (`bookings.ad_purchase_reported_at`, a
  timestamp only the service role writes), and reports a `Purchase` under the booking's id
  and the seat's `enrolment` under the seat's id, so a registration count includes paying
  families. Stripe is asked before the claim, so a Stripe failure leaves the booking
  unclaimed for a reload to try again. Only the request that took the claim is answered
  `claimed: true`, with the amount paid, and only then does the browser push, so a reload
  or a later visit reports nothing twice. A parent who closes the tab before the redirect is
  not reported. The route is customer-only, requires consent first and checks the caller's
  own settled booking; bookings settled before the feature existed are marked claimed. Both
  ids are derived on both sides, never sent by the client. **The purchase's value is the
  amount Stripe charged at checkout**, in the booking's currency — a discounted first month
  or a promotion code puts it below the listed price — and the browser's push states the
  amount the route answered, so the two sides cannot differ. The enrolment still describes
  the product at its listed price, as every other event does. **A checkout that charged
  nothing is no purchase**: a 100% code, or a club bought before it starts, whose first
  charge is deferred, is reported and pushed as the enrolment alone, with the claim still
  taken.
- **The browser's three moments** — page view, product view, checkout start — are posted by
  the browser as twins to `/api/page-events`, which trusts nothing in the body and re-applies
  every gate from what the server can see: the consent cookie, the role, the scope rule, and
  for a product event an advertised product read from its row. It always answers 204, so
  neither its status nor its timing says whether anything was reported.
- **A twin does not depend on the container** (the banner
  answer is the answer). It is sent whenever the gate holds, so a blocker that stops Tag
  Manager does not stop the server copy.
- **A twin is held until the vendors' browser-id cookies exist, a few seconds pass, or the
  page is hidden**, because a twin sent before the vendor script has written its cookie
  reaches the platform without a browser id. A click about to navigate sends at once.

**Every report is gated on the request's own consent cookie**, so a report for someone who
refused is impossible rather than unlikely. **What identifies a person, exhaustively:** the
user agent, the IP, the platform's own browser and click cookies (Meta's `_fbp` and `_fbc`,
Reddit's `_rdt_uuid` and `_rdt_cid`, each sent only to its own platform) with the kept click
id as fallback (the attribution cookie, below), and for a signed-in parent their hashed
details — to Meta all seven keys, to Reddit email and account id. Reddit has no name or town
fields, and the phone stays out of Reddit's server payload until its field name is confirmed
from Reddit's own API reference; the browser `user_data` does carry it. Nothing about a
child, and never the address or names a reader types into a landing page's email form,
which are not an account. The privacy policy describes each platform's set; adding a field is a privacy-policy
edit.

**One failed report is logged and dropped.** No retry, because retrying would mean storing
the IP and cookies.

**Every event naming a product names it in each platform's fields from one place**: its id,
its English name whatever the locale, its topic as the category, and its price with the
currency. **A queue place, a lead and a child added carry no value**, dropped in the server
report whatever the caller passed, because a priced queue would train a campaign to count a
full product's waitlist as revenue. Unadvertised products have their product fields refused
by the product row, never by the page they were reached from.

## Adding an ad platform

**Adding one is engineering work, once; then its dashboard and
Tag Manager hold the controls.** Nothing else joins the places it touches:

- the privacy policy names the recipient, in every locale (inside the existing purpose that
  does not bump the consent version — below);
- its hosts join the open CSP shape in `src/proxy.ts`;
- its cookie prefixes and storage keys join the withdrawal sweep;
- with a server API, a reporter joins the fan-out and its match keys join
  `src/lib/ad-identity.ts` and `user_data`;
- its event names join the vendor-name table.

## What the ad team is told

- It is an ordinary container: Preview and Tag Assistant work.
- Use the pushed `event_id` as Meta's `eventID` and Reddit's `conversionId`, and the pushed
  vendor event names, or every event counts twice.
- Use `user_data` for manual advanced matching, and leave automatic matching off.
- The app pushes a `page_view` on every page and pairs it with a server copy, so a tag that
  also reports history changes by itself — Meta's automatic page views on navigation, GA4's
  enhanced-measurement page views — double-counts. Those reports are also made by the
  vendor's code rather than through the app's pushes, so they are the one way a token
  page's address could be reported if a tab ever client-navigated onto one.
- A tag for a company the privacy policy does not name is raised with us first.
- Who can publish, and two-step verification, are settings of the Tag Manager account, which
  the repository cannot see; the account's administrator owns them.

## The answer tally

**The banner's answers are counted by us, because nothing else can count them.** Vercel's
analytics runs only for a visitor who allowed it, and a refusal sends nothing anywhere, so
neither can say how often the banner is accepted. So a device's answer is posted to our own
`/api/consent-answers`, which counts it: per UTC day, per answer — all, analytics only,
marketing only, none — per page, a number. The page is the locale-stripped internal path
when it is one of the public marketing pages (`src/lib/marketing-pages.ts`, a list that
exists for this tally alone, and feeds a partner API and admin analytics), never the query,
and no page otherwise; the route vets it from the body itself and trusts nothing else in it.

**It is the one request a refusal makes, and that is fine.**
It carries the answer and the path, no cookies, and nothing that identifies anyone, and the
table holds no IP, user agent, cookie, session or account, so the tally needs no consent of
its own. The privacy policy says so in a sentence. A field added to it that could single out
a visitor would make it need consent like everything else.

**Only a device's first answer counts**: one given while the consent cookie holds no answer
we can act on, so an answer to an older version of the question counts again. It is judged
from the cookie at the moment of answering rather than from the document's state, so a tab
answering after another tab already did sends nothing. Changing an answer through Privacy
choices sends nothing. The post is fire and forget with `keepalive`, so a navigation straight
after the answer does not lose it, and it never holds the strip open.

**Forged counts are accepted.** The route is public, has no rate limit and answers `204`
whatever it is sent; anyone can inflate a count, and that is not worth defending. There is no count of the banner being shown, only of it being answered.

## Withdrawal

Granting a purpose needs nothing beyond the state update: the gated components mount, and
the container is handed the new answer as it loads.

**Revoking one is not the mirror image of that, and no message can stand in for it.** A
script that has already installed itself on the document goes on running whatever it has
installed, and what it has already sent has already been sent — so any withdrawal reloads.
Withdrawing marketing also deletes the advertising scripts' own cookies and clears what
any of them keeps in web storage first; the new document has none of them in it, and
starts from everything denied like any other. Withdrawing analytics alone reloads and
clears nothing: Vercel's components leave their scripts installed when they unmount, so
only a new document stops them, while the advertising scripts' state belongs to marketing,
which is unchanged.

**There is deliberately no way to tell a running container that the answer grew.** The
container loads on marketing and reads no other purpose, so the one change it could need to
hear is marketing taken away, which is the paragraph above.

Two things about the cookies. They are walked across every domain the page could have set
them on, because the vendors may write on the registrable domain rather than on the page's
own host, and staging is served from a subdomain. And the names are **read back off the
document by prefix rather than expired from a list**: the container's analytics cookies
carry a property id in their own names, decided in the Tag Manager UI and unknowable here.
A cookie that survives a withdrawal goes on identifying the same browser to the same
platform — including from our own server-side reports, which read these back off a later
request.

**Web storage is not a second copy of the cookie list, and it cannot be derived from
it.** The vendors keep a storage twin of a click id they also write to a cookie, under a
name the cookie list would never predict, so the two halves are separate lists kept
separately. A click id deleted from the cookie and left in storage is the same click id,
and leaves the device re-identifiable the moment the scripts are allowed to run again —
which is the whole of what a withdrawal is for. So this half is pinned to a browser rather
than reasoned out: the keys are whatever Meta's and Google's libraries were observed to
write on a granted visit arriving from an ad, both stores are swept because an observation
cannot say the empty one will stay empty, and the tests pin what was seen. **Reddit's are
the exception, and say so**: its cookie family and its one storage key were read off its
library's source, not observed on a visit, so the cookies are swept by their shared prefix
and the key is pinned as read rather than as seen — replace that with an observation once
one is made.

**And the clearing happens in two places, which is not belt and braces but two different
jobs.** Deleting before the reload races a script that is still running: the analytics
library rewrites its own session cookie as the document is torn down — measured at about a
third of a second after the deletion — leaving a cookie no later document would remove,
because consent is now refused and the script never loads again. So the deletion before
the reload is best-effort, and the guarantee is a standing invariant checked on every
mount: **an advertising cookie, or our own attribution cookie, may exist only in a
document where marketing is granted.** Where it is not, nothing is running to undo the
clearing. As an invariant it also clears whatever an earlier failure stranded, and what the
legacy marketing site left on the registrable domain.

## The attribution cookie

**`sog_attribution` is ours: first party, no vendor sets or needs it, and it is the one
cookie here that is not an advertising script's.** It sits behind marketing all the same,
because it keeps a campaign link's tag on the device (`src/lib/utm.ts` has the legal
reasoning). It holds the latest tagged link's five values, and the latest Meta `fbclid`
and Reddit `rdt_cid` an ad link carried, each with the time it landed. **A landing replaces
only what it carries**: a tagged link replaces the whole tag, a link with an `fbclid`
replaces the Meta id and leaves the Reddit one, and a link carrying neither writes nothing.
Every part is read as absent 30 days after its own landing, so a later write renewing the
cookie never stretches an older part's life; a tag kept before landing times were recorded
is read as it stands and dropped on the next write rather than renewed. The proxy writes it
when a landing request already carries marketing consent; otherwise the proxy passes the
values to the page in memory, and the banner writes them if marketing is accepted during
that document's life. Both writers merge into the cookie they can see. Neither writes it
for a signed-in gamer, or for a session whose role is unknown.

**The click ids are there for one reader: each platform's server report.** A vendor's
library turns its platform's click id into its own click cookie only if it loads while the
id is still in the address bar, and it loads only once marketing is granted — so a parent
who answers the banner a few pages after landing would otherwise convert with no click on
record. The report sends the vendor's own cookie where there is one and the kept id where
there is not, and never the other platform's. Meta's report, holding both, sends whichever
records the later click: a visitor landing from a new ad has the new id kept before the
pixel has rewritten `_fbc`, and the old cookie beside a page address carrying the new click
reads to Meta as a modified `fbclid`. Reddit's sends its own cookie first, unchanged. A
click id is never stored on an account or a booking and never reaches Klaviyo. Google's
`gclid` is not kept, because no server report reads it. Counsel's ruling on the tag does not
cover keeping the click ids, which have not had a legal review of their own (`src/lib/utm.ts`).

**The tag stands ahead of the click ids in the byte budget.** The tag is measured alone and
dropped whole when it does not fit; each click id is added only into the room the tag
leaves, so a long `fbclid` can never cost a parent their tag.

**It is not httpOnly because the banner writes it from client code**, so a script in the
page can read it. A value it holds is therefore never trusted: it is sanitised again on
every read.

Withdrawing marketing deletes it with the advertising cookies, and the mount invariant
above removes it from any document where marketing is not granted.

**Consent is checked again at read, off the request itself.** A tag or click id written
during consent is usable only while the request storing or reporting it still carries
marketing consent, so a cookie that outlived its consent stores and reports nothing, even
before a document has mounted to remove it.

**It is inside the existing question.** Marketing consent
governs storing the tag, and the cookie is only how that is kept: the banner names no
cookie, the privacy policy describes it, and it takes no consent-version bump.

## What a new recipient does and does not cost

The privacy policy names the platforms and what each receives; the strip names none of
them, and asks about *purposes* instead. So what forces a consent-version bump — which
asks everyone who answered the old question again — is **the question changing**: a
purpose added, a purpose withdrawn, or a purpose that comes to cover something a reader
would not have taken it to cover. A further recipient *inside* a purpose that already
covers it is a privacy-policy edit alone: the sentence the visitor agreed to is unchanged,
and re-asking would put the banner back up to collect the same answer to the same words.

## Reading what the platforms received

Checking a change against the vendors' own screens goes wrong in the same few ways.

- **Neither destination is Sogverse's alone.** The Sogverse and Sogverse Staging streams
  are web data streams inside the **sog.gg - GA4** property, not properties of their own,
  and the live Meta pixel is shared with the marketing site and School of Gaming's other
  sites. Filter by stream, or by an event name only Sogverse sends, before reading a count.
- **Judge delivery by the platforms' own screens, never by the browser's network panel.**
  Google's tag holds events for several seconds and sends whatever it holds as the page
  unloads, so a push followed by a full-page navigation is delivered but not visible in the
  tab afterwards, and the collect endpoint answers `204` whether it counts a hit or
  discards it. Tag Manager Preview, GA4's DebugView and Realtime are the evidence — on a new
  stream Realtime can lag 15 to 25 minutes — and for the ad tags, Meta's Events Manager Test
  Events and Reddit's Events Manager, where a browser event and its server twin show as one.
- **The property carries an `Internal Traffic` data filter in Testing state.** No stream
  defines internal-traffic rules for it to match, so it changes nothing. Switched to
  Active, office traffic vanishes from the reports, which looks exactly like the site
  having stopped reporting.
- **Events Manager will not show the parameters we send.** Meta displays this dataset's
  custom data and referring URLs as `_removed_`, so `outcome` cannot be read there.
