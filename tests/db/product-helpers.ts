import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, TablesInsert } from "@/types/database.types";
import { TEST_IDS } from "./constants";
import { callServiceRoleRpcRaw, dbNow, dbTime } from "./helpers";

/**
 * Helpers for tests/db/*.test.ts. The v2 products system has no seed
 * fixtures — tests create products inline via these helpers.
 *
 * Stable UUIDs in the 0xxxxxx-...-xxxxxxxx5xx range are reserved for v2
 * test scaffolding. Each test file picks its own product UUID *sub-range*
 * to avoid cross-file collisions when CI parallelizes db tests (vitest
 * runs files in separate workers, so two files sharing a product id race
 * on products_pkey — one file's insert lands between the other's delete
 * and insert → duplicate-key failure).
 *
 * Allocation registry — keep this current when adding a v2 db test. The
 * suffix is the last byte of the UUID (`...0000000005XX`):
 *   5a1–5a3, 5aa–  exposed-function-scope.test.ts (5a3 is its product_groups
 *   5ac, 5af       id; 5aa is its unlisted-but-published product; 5ab is a
 *                  club with a session running while the file runs, and 5ac
 *                  its group; 5af is an id
 *                  no product may ever hold, backing the one case
 *                  `can_read_product` still answers false for — declared here
 *                  for the same reason 6ee and 6ff below are)
 *   5a4–5a9        write-idor.test.ts (5a4 is the product; 5a5, 5a6 and 5a9
 *                  are the group / zone / slot fixtures it seeds)
 *   5b1–5b5        seat-race.test.ts (5b2 is its soft-cap product)
 *   5b6–5b7        enrollments-rls.test.ts (its groups are 6f3–6f4)
 *   5b8–5b9        booking-external-contract.test.ts
 *   5ba–5bf        bookings.test.ts
 *   5c1            product-seat-counts-trigger.test.ts
 *   5c2            end-seat.test.ts (15c2 is its product_groups id)
 *   5c3–5c6        get-my-enrollment-subscription-states.test.ts
 *   5c7            waitlist-admin.test.ts (its muni product; see also 5f6)
 *   5c8–5ca        admin-seat-rpcs.test.ts (5ca is its free club)
 *   5d1–5da        session-credits-cron.test.ts
 *   5e1–5e4        products-gamer-rls.test.ts (5e3 and 5e4 are FREE: they held
 *                  the reserving-row and the no-participation products, the
 *                  negative controls for a carve-out that stopped existing when
 *                  every product became readable by direct link)
 *   5e5–5e8        products-purchaser-rls.test.ts (5e7 is its ended-seat
 *                  product; 5e8 is FREE, for the same reason as 5e3 and 5e4)
 *   5f1, 5f2, 5f7, 5f8, 5ff
 *                  update-product.test.ts (5f7 is the product its
 *                  waitlist-deletion cases seed seats and entries on, kept apart
 *                  from 5f1 so the wipe-and-replace cases never see them;
 *                  5f8 is the decoy whose queue pins the delete's product
 *                  scoping)
 *   5f3            product-translations-trigger.test.ts
 *   5f4, 5f5       waitlist-self-service.test.ts
 *   5f6            waitlist-admin.test.ts (its FREE consumer_club product, for
 *                  the demote a product-type rule would wrongly refuse; the
 *                  file's muni product is 5c7)
 *
 * The 5xx block has no tidy sub-range left below 5ff, so allocation continues
 * in 6xx (`...0000000006XX`):
 *   601-606        gedu-session-feed.test.ts (three products, three groups)
 *   607-60b        family-product-feed.test.ts (three products 607-609, two
 *                  groups 60a-60b)
 *   610-616        product-audience.test.ts (three products 610-612, one group
 *                  613, and 614-616 for the roster-shape fixtures)
 *   620-629        admin-dashboard.test.ts (seven products — 620, 621, 623, 624,
 *                  625, 626, 628 — plus three groups 622/627/629; one product
 *                  per dashboard issue so a fixture built for one cannot
 *                  accidentally raise another, and three groups because the two
 *                  unstaffed-group arrays need a group with members, a group
 *                  with none, and a group with an educator to be told apart)
 *   630-636        catalogue-images-trigger.test.ts (three products 630-632, and
 *                  633-636 for the catalogue_images entries it links them to —
 *                  a different table, but kept in the one registry so nobody
 *                  has to hold two allocation schemes in their head)
 *   640-645        admin-product-sessions.test.ts (an in-person product 640
 *                  with two groups 641/642 — two, because the whole point of
 *                  the product-keyed read is that it carries every group at
 *                  once — plus a decoy product 643 with a group 644, which is
 *                  what makes "only this product's groups came back" provable
 *                  rather than merely true. 645 is a `locations` row rather
 *                  than a product: its own site, because `site_details` is
 *                  keyed by location and shared across products, so writing
 *                  notes on the seeded Test School would race the gedu feed's
 *                  suite in a parallel worker)
 *   650-658        member-flair.test.ts (650 is the club the two marks are
 *                  exercised on, with sister groups 651/652 taught by two
 *                  different gedus — which is what makes every cross-group case
 *                  in that file about the PRODUCT rather than the group; 653 is
 *                  a product neither gedu teaches, with its group 654, so a
 *                  refusal there is the actor half alone; 655-658 are the
 *                  trigger's own product and its three groups, kept apart
 *                  because two of those cases delete rows — 658 is created and
 *                  deleted inside the ON DELETE SET NULL cascade case — and
 *                  neither may disturb a roster another block asserts on)
 *   660-66b        auto-assign-single-group.test.ts (six products 660-664 and
 *                  66a — a free club with one group, one with none, one with
 *                  two, a municipality club with one, a paid camp with one, and
 *                  a seat-capped free club (66a) whose cap can actually be
 *                  reached — plus their six groups 665-669 and 66b. One product
 *                  per row of the matrix, because the thing under test is how
 *                  many groups a product has and no single product can hold
 *                  three answers)
 *   670-67f        seat-offer.test.ts (670 is the offerable club — free, capped
 *                  and with exactly ONE group, 671, because "exactly one" is
 *                  the condition the offer exists to depend on; 672/673 are a
 *                  PAID club and its group, 674 with groups 675/676 is the
 *                  two-group refusal, and 677 is the no-group one. Four
 *                  products rather than one reconfigured product, so a case
 *                  proving a refusal cannot be weakened by a later case
 *                  relaxing the shape it refused. 678 is the dashboard
 *                  attention product: capped, queued, no groups and its gedu
 *                  fee set, so the waitlist flag is the ONLY issue it can
 *                  raise and "the product dropped out of the list" is
 *                  assertable rather than merely likely. 679 and 67a are two
 *                  no-charge events, one whose session is running when the
 *                  suite starts (its group 67b) and one whose session ended a
 *                  second before, 67c with group 67d an event that is over, and
 *                  67e a four-day camp starting that day, and 67f a club
 *                  with an end date meeting on the camp's days: the dated
 *                  shapes whose booking closing cuts an offer's five days
 *                  short)
 *   680-683        required-consents.test.ts (four products, because the thing
 *                  under test is what a product REQUIRES and no single product
 *                  can hold four answers: 680 is a free club requiring both
 *                  Roblox documents, 681 the paid twin whose shape writes no
 *                  participation at all, 682 a club requiring nothing — the
 *                  control that proves the gate is inert where no consent is
 *                  asked — and 683 the queue's own club, kept apart from 680 so
 *                  the already-enrolled gate can never stand in for the consent
 *                  refusal the waitlist cases are asserting)
 *   690-691        marketing-consents.test.ts (two products: 690 is PUBLISHED
 *                  and LISTED, the state a shop page is read in, and 691 is
 *                  unlisted with a term that ended years ago. The pair used to
 *                  be a readability contrast — `can_read_product` separated
 *                  them — and since every product became readable by direct
 *                  link it is the opposite: the ask is as readable on the
 *                  ended, unlisted one as on the listed one)
 *   6a0-6a3, 6a9   session-images.test.ts (two products 6a0/6a1 with their
 *                  groups 6a2/6a3; 6a9 is an image id that must never exist,
 *                  declared here for the same reason 6ee and 6ff below are)
 *   6b0-6b6        gamer-creations.test.ts (6b0 is the club the list is written
 *                  on, with groups 6b1 and 6b2 — the second holds a member of
 *                  the SAME product, which is what makes the target-check case
 *                  about the GROUP rather than about the person existing; 6b3
 *                  is a product the gedu does not teach, with its group 6b4, so
 *                  a refusal there is the actor half alone; 6b5 with its group
 *                  6b6 is the FLAGGED product whose run has already ended — the
 *                  only shape the summaries RPC's fourth condition can fire on,
 *                  kept apart because its cases satisfy the other three
 *                  conditions and would otherwise move the counts every other
 *                  block asserts on)
 *   6c0-6c3, 6cf   gamer-photo-consents.test.ts (6c0 PUBLISHED and listed, 6c1
 *                  unlisted with a long-past term — the same pair as 690/691
 *                  above and read the same way now: the ask is as readable on
 *                  one as on the other. 6c2 is a third product with its group
 *                  6c3, kept apart from both because it is the only one with a gedu
 *                  assignment and a roster on it — the fixture the whole staff
 *                  read arm is asserted against, and one whose membership
 *                  changes inside a case. 6cf is that file's must-NOT-exist
 *                  product id, backing the case that the ask-set writer refuses
 *                  an unknown product even on a call that clears; declared here
 *                  for the same reason 6ee and 6ff are)
 *   6d0-6d4, 6df   admin-switch-club.test.ts (two PAID consumer clubs
 *                  6d0 and 6d1 — the switch needs a source and a target, and
 *                  the pair is also what the opposite-directions deadlock case
 *                  moves between — plus a FREE club 6d2, the no-charge target
 *                  the RPC refuses. Three products because no single one can be
 *                  both ends of a move and the refused shape at once. 6d3 and
 *                  6d4 are one product_groups row on each paid club: the
 *                  admin's placement on the target and its opposite on the
 *                  source, which is what makes "a group of the target" a
 *                  provable condition rather than "a group that exists". 6df is
 *                  a group id that must NEVER exist, backing the case that an
 *                  unknown group is refused exactly as a foreign one is —
 *                  declared here for the same reason 6ee and 6ff are)
 *   6e0-6e7        admin-move-seat.test.ts (five
 *                  products: 6e0 the free source open to gamers and parents,
 *                  6e1 a free target with one group and required consents, 6e2
 *                  a paid camp with one group, 6e3 the refused subscription
 *                  club, 6e4 a parents-only camp. 6e5 and 6e6 are the groups
 *                  on 6e1 and 6e2, 6e7 a group of the source)
 *   6f0-6f2        session-registers.test.ts (6f0 the club, 6f1 and 6f2 its
 *                  two groups)
 *   6f3-6f4        enrollments-rls.test.ts (its two groups, one on each of
 *                  5b6 and 5b7)
 *   6f5            seat-filters.test.ts
 *   6f7-6fc        enrollment-seated-at-a-session.test.ts (6f7 a club ten days
 *                  into its run, 6f9 one starting the day after tomorrow and
 *                  6fb one whose session is under way, with their groups 6f8,
 *                  6fa and 6fc: no single product holds sessions past, ahead
 *                  and running at once)
 *   6ee            marketing-consents.test.ts's must-NOT-exist product id,
 *                  backing the case that the ask-set writer refuses an unknown
 *                  product even on a call that clears. Declared here for the
 *                  same reason 6ff is: allocate it to a real fixture and that
 *                  case quietly starts pointing at a row that exists, which is
 *                  the one thing it must never do
 *   71a1-71af      trial-bookings.test.ts (71a1 the trial with its one group
 *                  71a2, 71a3 a club with its two groups 71a7 and 71a8; 71a4 a
 *                  five-seat trial with its one group 71a5, for the regroup
 *                  out of the group and back (71a6 held a second group once
 *                  and is unused); 71a9 with group 71aa
 *                  and 71ab with group 71ac, two trials in a zone where it is
 *                  midday, whose session today is under way and over; 71ad
 *                  with group 71ae, a Helsinki trial meeting early on its
 *                  local Monday, for a viewer far to the west)
 *   71b1-71b6      trial-waitlist.test.ts (71b1 a one-seat trial with a
 *                  waitlist and its one group 71b2; 71b3 with group 71b4 a
 *                  trial in a zone where it is midday, whose session today is
 *                  under way; 71b5 a two-seat trial for the dashboard's
 *                  per-date flag; 71b6 a club, which takes no date)
 *   7e1-7e2        chat-rpcs.test.ts (7e1 is the club whose schedule slot is
 *                  placed so its session window is OPEN while the file runs —
 *                  which is what lets ensure_chat_channel find one — and 7e2 is
 *                  its opposite: a club whose one slot is three weekdays away,
 *                  so the window search has nothing to find and the refusal is about
 *                  the search rather than about membership. One product cannot
 *                  hold both answers)
 *   7e3            chat-image-storage.test.ts (one club, shaped like 7e1 — a
 *                  schedule slot placed so its window is open while the file
 *                  runs — with its own product rather than 7e1's because that
 *                  file's cases hide and restore messages in the channel this
 *                  one's objects hang off, and a storage read refused by
 *                  somebody else's tombstone would look exactly like the policy
 *                  working. 7e9 is its must-NOT-exist object name, backing the
 *                  case that an object no message row names is readable by
 *                  nobody: allocate it to a real fixture and that case quietly
 *                  starts pointing at a row that exists)
 *   7ee, 7ef       chat-rpcs.test.ts's must-NOT-exist message and channel ids,
 *                  backing the cases that an unknown message is refused exactly
 *                  as somebody else's is, and that the membership predicate
 *                  answers a total `false` rather than NULL for a channel that
 *                  is not there. Declared here for the reason 6ff and 6ee are:
 *                  allocate either to a real fixture and those cases quietly
 *                  start pointing at rows that exist
 *   7f1-7f4, 7e4   chat-session-window.test.ts (one product per zone the open
 *                  session window is read in, because a product has one zone:
 *                  7f1 in UTC carries the midnight, term, overlap and
 *                  cancellation cases, 7f2 and 7f3 are a northern and a
 *                  southern DST zone, and 7f4 is the northern zone again with a
 *                  slot at the wall clock its transitions skip and repeat. 7e4
 *                  is the one whose session is in progress while the file runs,
 *                  for the case that reads the real clock — kept apart so no
 *                  fixed slot can share its window)
 *   7f7-7fd        admin-municipality-invoicing.test.ts (five municipality
 *                  clubs, two of them with a group: 7fa/7fb recorded a session
 *                  inside the month under test, 7fc/7fd sit wholly outside it in
 *                  both their term and their one session row, 7f7 was running
 *                  right across the month and recorded nothing at all, 7f8 is
 *                  the online club whose own location is the municipality, and
 *                  7f9 is the club in a hall hanging off a region with no
 *                  municipality between them, which the RPC refuses a month for
 *                  — seeded and torn down inside its own test, because present
 *                  during the shared read it would refuse that read too. One
 *                  product per fact, because no single product can be both
 *                  inside and outside a month, both silent and recorded, or both
 *                  under a municipality and in one)
 *   7f5-7f6       gamer-sign-in.test.ts (one club 7f5 with one group 7f6 — the
 *                  smallest document that can carry a roster, which is all the
 *                  boundary half needs: a gedu-readable feed that would show a
 *                  child's address if any RPC ever emitted one)
 *
 * The 7xx block runs out at 7ff, so allocation continues in 8xx
 * (`...00000000008XX`):
 *   801-804        session-feedback.test.ts (club 801 with group 803, where
 *                  BOTH seeded children hold an active seat — the sibling pair
 *                  is what makes "a member reads only their own row" provable
 *                  rather than merely true — and club 802 with group 804, where
 *                  nobody is seated, so every "refused in a group they are not
 *                  in" case fails for the group clause alone)
 *   805-809        invoice-customers.test.ts (805 is the municipality club the
 *                  products-side cases hang off and 806 the consumer club that
 *                  must refuse the column — one product cannot be both, since
 *                  the CHECK is keyed on product_type; 807 and 808 are two
 *                  `invoice_customers` rows rather than products, kept in this
 *                  one registry for the reason the catalogue_images ids are, and
 *                  two because the RESTRICT-on-delete case needs a customer
 *                  nothing points at beside the one a club does. 809 is a
 *                  customer id that must NEVER exist, backing the case that the
 *                  update RPC refuses an unknown id — declared here for the same
 *                  reason 6ee and 6ff are)
 *   80a            create-product.test.ts's invoice customer (see the note
 *                  below: that file reserves no PRODUCT id and this is not one)
 *   80b            update-product.test.ts's invoice customer, kept apart from
 *                  80a because the two files run in separate workers and the
 *                  Fennoa customer number is UNIQUE — one shared row would race
 *                  on insert rather than on a primary key
 *   80c            admin-municipality-invoicing.test.ts's invoice customer. That
 *                  file owns the invoicing RPC and is the only one that may call
 *                  it, because one of its cases seeds a club with no
 *                  municipality and the function refuses every call while that
 *                  club stands — so the "the document carries the customer"
 *                  assertions live there rather than beside the table's own
 *                  cases in invoice-customers.test.ts, which shares a database
 *                  with that club and so could not call the RPC at all
 *   80d-80f        admin-dashboard.test.ts's invoice-customer pair: two
 *                  municipality clubs identical in everything the attention
 *                  queue reads except the buyer — 80d names none and 80e names
 *                  80f, which is an `invoice_customers` row rather than a
 *                  product. Two clubs because one cannot be both named and
 *                  unnamed, and the second is what makes "the missing buyer is
 *                  why it is in the queue" provable rather than merely true.
 *                  They sit apart from that file's own 620-629 block because the
 *                  block was full when they arrived; the file is named twice
 *                  here rather than the ids being squeezed in somewhere they
 *                  would collide
 *   638-639        catalogue-images-trigger.test.ts's Library cover entries:
 *                  638 the one a product may not link, 639 fixture A's bytes
 *                  again as a cover, for the per-purpose dedup case. Outside
 *                  that file's 630-636 block because the block was full when
 *                  purposes arrived.
 *   637           write-idor.test.ts's catalogue_images entry. It sits outside
 *                  that file's 5a4-5a9 block because the block was full when
 *                  the catalogue arrived; the file is named twice here rather
 *                  than the id being squeezed in somewhere it would collide.
 *   6ff            family-product-feed.test.ts's must-NOT-exist participation
 *                  id, backing the case that a nonexistent id is refused with
 *                  exactly the message someone else's id gets. Declared here
 *                  precisely because it sits apart from the block above:
 *                  allocate it to a real fixture and that test quietly starts
 *                  pointing at a row that exists, which is the one thing it
 *                  must never do.
 *   810-817        session-substitution.test.ts (the REMOTE club 810 with sister groups
 *                  811 and 812 — two, because the whole point of the substitution model
 *                  is that a gedu may substitute on a group of a product they already
 *                  teach, and one group cannot be both the caller's own and the
 *                  one they are substituting; the IN-PERSON club 813 at its own
 *                  `locations` row 814 with group 815, its own site rather than
 *                  the seeded Test School because site_details is keyed by
 *                  location and shared across products, so writing notes on the
 *                  seeded site would race the gedu feed's suite in a parallel
 *                  worker; and the club 816 with group 817 that neither gedu
 *                  touches, so a refusal there is the ACTOR half alone)
 *   818-81b        session-substitution.test.ts again, for the window's NEAR edge: the
 *                  evening club 818 with group 819 and its twin 81a with group
 *                  81b. Both sit in a timezone the suite picks from the clock
 *                  so that it is currently midday there, which is what lets a
 *                  20:00 slot tell "48 hours before the session starts" apart
 *                  from "48 hours before that date's local midnight" at any
 *                  hour CI runs. The twins differ in one thing only — 81a's
 *                  schedule skips the weekday the cases use — so the same
 *                  date is an ordinary session on one and an orphan on the
 *                  other
 *   820-824        gedu-invoicing.test.ts (the consumer club 820 with group
 *                  821, taught by the seeded gedu and substituted on by a
 *                  minted one; the municipality club 822 with group 823, where
 *                  the minted sub is an assistant; and 824, a club nobody
 *                  teaches, which must reach no document)
 *   825-82b        library-articles.test.ts — `library_articles` and
 *                  `catalogue_images` rows rather than products, kept in this
 *                  registry for the reason the invoice customers are: 825 a
 *                  complete working copy, 826 an incomplete draft, 827 an id
 *                  that must NEVER exist, backing the "unknown id is refused"
 *                  cases, and 828-82b catalogue entries — three Library covers
 *                  and one product picture a cover may not be
 *   82c-82d        session-substitution.test.ts again: the untagged
 *                  municipality club 82c with group 82d, the one kind of
 *                  product that requires no gedu qualification
 *   830-832        discord-substitution.test.ts (the club 830 with group 831,
 *                  taught by the file's minted gedu, and its sister group 832
 *                  that nobody teaches, so a filing there is refused for the
 *                  derivation alone)
 *   834-83f        landing-pages.test.ts — 834-83b are `landing_pages` and
 *                  `catalogue_images` rows rather than products: 834 a page
 *                  seeded complete, 835 a draft, 836 an id that must NEVER
 *                  exist, and 837-83b catalogue entries — four wide landing
 *                  pictures (two removed during the run) and one product
 *                  picture a landing page may not show. 83c-83f are the
 *                  products a products section picks: 83c listed, 83e
 *                  unlisted, 83f ended, and 83d a product id that must NEVER
 *                  exist, backing the refusal of a pick no product has
 *   840-842        substitution-notifications.test.ts (the club 840 with group
 *                  841, whose minted gedu files every request the file
 *                  enqueues; 842 is a substitution request id that must NEVER
 *                  exist, backing the "unknown request" snapshot case)
 *   850-855        spotlights.test.ts — `spotlights` and `catalogue_images`
 *                  rows rather than products: 850 a spotlight id that must
 *                  NEVER exist, and 851-855 catalogue entries — four spotlight
 *                  pictures (one removed during the run) and one Library cover
 *                  a spotlight may not show
 *   860-865        session-documents-plan.test.ts (the dated club 860 with its
 *                  groups 861/862, the open-ended daily club 863 with its
 *                  groups 864/865)
 *   870-876        my-planned-sessions.test.ts (the open-ended daily club 870
 *                  with group 871 and the seeded family's seat 872; the
 *                  open-ended weekly club 873 with group 874, the seeded
 *                  family's cancelled-membership seat 875 and the second
 *                  family's unplaced seat 876)
 *   880-884        admin-dashboard.test.ts's plan fixtures (the daily club 880
 *                  whose term the window clips at both ends, with groups 881
 *                  and 882 so a date can be cancelled by one or by both; the
 *                  open-ended daily club 883; the daily trial 884 booked on two
 *                  sessions). Apart from that file's 620-629
 *                  block because the block was full when they arrived
 *   890-895        holiday-calendars.test.ts (the dated Monday club 890 with
 *                  its group 891, which follows the file's two overlapping
 *                  calendars; the camp 892 a calendar is refused on; the
 *                  open-ended daily club 893 with its group 894, taught by the
 *                  seeded gedu, for the substitution case; 895 is a break and
 *                  calendar id that must NEVER exist, backing the "unknown id"
 *                  cases — declared here for the same reason 6ee and 6ff are.
 *                  The calendars themselves are minted by the RPC under test
 *                  and found by a name prefix only that file uses)
 *   8a0-8a3        holiday-documents.test.ts (the dated Monday club 8a0 with
 *                  its group 8a1, taught by the seeded gedu and holding the
 *                  seeded gamer's seat; the open-ended daily club 8a2 with its
 *                  group 8a3, for the admin dashboard's window around today.
 *                  Its calendar is minted by the RPC and found by a name
 *                  prefix only that file uses)
 *   8b0-8b2        holiday-impact.test.ts (the dated Monday club 8b0, its term
 *                  spanning 2021 to 2034 so a break can be past or future,
 *                  with its group 8b1 holding the stored records and requests;
 *                  8b2 is the short club following the same calendar that an
 *                  edit away from its term leaves out of the preview. Its
 *                  calendars are minted by the RPC and found by a name prefix
 *                  only that file uses)
 *   8c0-8ce        planned-sessions.test.ts (one product per shape of plan —
 *                  a dated term 8c0, a camp week 8c1, an open-ended daily club
 *                  8c2, the two DST zones 8c3/8c4, the cancelling product 8c5
 *                  with its groups 8c6/8c7, the horizon club 8c8 with its group
 *                  8c9, the late-starting club 8cd and the live-list club 8ce)
 *   8d1-8d9, 8e0-8fa
 *                  admin-product-list.test.ts (five products 8d1-8d5, one per
 *                  shape the list's filters tell apart, with groups 8d8/8d9;
 *                  8e0-8fa are the 27 products — one page and two more — the
 *                  keyset cursor is walked across)
 *   900            testimonials.test.ts — not a product: a testimonial id that
 *                  must NEVER exist. Its testimonials are minted by the RPC
 *                  under test and found by a quote prefix only that file uses
 *   910-912        landing-testimonials.test.ts — not products: 910 a landing
 *                  page kept live, 911 a draft never published, and 912 a
 *                  testimonial id that must NEVER exist. Its testimonials are
 *                  minted by the RPC and found by a quote prefix only that file
 *                  uses
 *   913            landing-pages.test.ts — not a product: the testimonial its
 *                  clone fixture places, inserted and removed by that file
 *   914            landing-pages.test.ts — the product its required-text
 *                  fixture picks, created and deleted by that file
 *   915            landing-pages.test.ts — not a product: the guide its clone
 *                  fixture places, inserted and removed by that file
 *   916-918        landing-pages.test.ts — not products: `catalogue_images`
 *                  entries in the other two landing shapes, two square
 *                  pictures (one removed during the run) and a portrait one
 *   919            landing-pages.test.ts — not a product: the guide its picture
 *                  shapes cases place, inserted and removed by that file
 *   920            guides.test.ts — not a product: a guide id that must NEVER
 *                  exist. Its guides are minted by the RPC under test and
 *                  found by a label prefix only that file uses
 *   921-923        landing-guides.test.ts — not products: 921 a landing page
 *                  kept live, 922 a draft never published, and 923 a guide id
 *                  that must NEVER exist. Its guides are minted by the RPC and
 *                  found by a label prefix only that file uses
 *   930-939        klaviyo-sync.test.ts (930 a club the seeded parent's gamer
 *                  holds a seat in, 931 one that ended long ago, 932 a free
 *                  club, 933 a municipality club on an external contract,
 *                  935 a Helsinki club meeting on Mondays whose seat records'
 *                  first session is known; 934 is not a product but 930's
 *                  group, where attendance is marked, 936 and 939 are 935's
 *                  groups, and 937 and 938 are 930's groups for the placement
 *                  cases. Its
 *                  holiday calendar is minted by the RPC and found by a name
 *                  prefix only that file uses)
 *   940-949        gedu-invoicing.test.ts's assignment-period cases (the clubs
 *                  940, 942, 944, 946 and 948, each with the next id as its
 *                  one group: a removal through apply_group_changes, a
 *                  handover after and before a removal-day session, a role
 *                  change, and a removal and re-add with a gap)
 *   950-957        products-plan-a-session.test.ts (950 and 952 are built by
 *                  the fixture; 951 is the id a raw insert without slots is
 *                  refused for, so it never exists after that case; 953 the
 *                  event refused for a slot off its date's weekday, so it never
 *                  exists either; 954 the camp whose slots, dates and update
 *                  are refused one at a time; 955 and 956 the dated clubs a
 *                  calendar's break would empty, by a new follow and by a new
 *                  or extended break; 957 the open-ended club a long break
 *                  leaves alone. Its calendars are minted by the RPC and found
 *                  by a name prefix only that file uses)
 *   960-963, 9ff   cancel-my-enrollment.test.ts (960 a free club, 961 a
 *                  municipality club on an external contract, 962 a paid club,
 *                  963 a paid camp; 9ff is not a product but a seat id that
 *                  must NEVER exist)
 *   970-97d        booking-close.test.ts (one product per answer to when booking
 *                  closes: events 970/971 with their session under way and
 *                  over, camps 972/973 likewise for their last session, clubs
 *                  974-976 with their last session over today, ended and
 *                  open-ended, the waitlist's open and closed events 977/978,
 *                  and 979, whose session is moved to close it while its
 *                  Checkout is open; 97b the club whose last session is under
 *                  way, and 97d the club following the file's holiday
 *                  calendar, whose break takes its final week. 97a and 97c are
 *                  FREE: they held an event and a club that planned no
 *                  session, until the database stopped admitting one. The
 *                  calendar is minted by the RPC and found by a name prefix
 *                  only that file uses)
 *   ae0-ae2        gedu-assignment-periods.test.ts (the every-day club ae0 with
 *                  its two groups ae1 and ae2)
 *   af0-af3        ended-assignment-window.test.ts (the every-day club af0 with
 *                  its two groups af1 and af2; af3 is not a product but the
 *                  seeded gamer's seat in af1)
 *   c01-c02        seat-writers.test.ts (c01 a free club with its one group
 *                  c02)
 *   d01-d02        seat-pauses.test.ts (d01 a free club with its one group
 *                  d02)
 *   d03-d05        seat-pause-reads.test.ts (d03 a paid club meeting every
 *                  day with its one group d04, d05 the paid club its switch
 *                  is aimed at. Its holiday calendar is minted by the RPC and
 *                  found by a name prefix only that file uses)
 *
 * One file reserves no PRODUCT id and is listed anyway, so nobody goes looking
 * for its range: **create-product.test.ts**. It is the only file that calls
 * `create_product`, which mints its own id and accepts none, so it has no
 * product UUID to collide on — it collects the ids the RPC hands back and
 * deletes those. It does reserve 80a, which is an `invoice_customers` row: that
 * table's rows are not minted by the RPC under test and its Fennoa number is
 * unique, so it collides like any other fixture.
 */

export interface ProductOptions {
  id?: string;
  productType?: Database["public"]["Enums"]["product_type"];
  /** Fixed product_topic enum value. Default: "minecraft_java". */
  topic?: Database["public"]["Enums"]["product_topic"];
  billingMode?: Database["public"]["Enums"]["billing_mode"];
  /** null = unlimited seats. Default: 1 (small enough for race tests). */
  seatCount?: number | null;
  /**
   * Calendar date in `timezone`. `products.start_date` is NOT NULL, so the
   * helper always writes one: the caller's, else `endDate` when the caller gave
   * one — a single-day product, which is what `chk_products_event_single_date`
   * wants anyway and which keeps a fixture whose end date is in the past
   * deriving as `completed` — else tomorrow, which derives as `pending`.
   */
  startDate?: string;
  endDate?: string | null;
  /**
   * Location FK. Default: null. Required (and must be a country/region/
   * municipality) for online municipality clubs; must be a site for in-person
   * products; must be null for online non-muni products. See the
   * chk_products_*_location constraints + the validate_products_location
   * trigger.
   */
  locationId?: string | null;
  /** ISO timestamp; default: 1 minute ago (registration is open). */
  registrationOpensAt?: string;
  /** Default: "UTC" — keeps cron tests free of zone-arithmetic edge cases. */
  timezone?: string;
  waitlistEnabled?: boolean;
  isVisible?: boolean;
  /**
   * Audience. Defaults to gamers-only, which is what the whole existing suite
   * assumes.
   *
   * The age range follows `forGamers` rather than being separately settable,
   * because `chk_products_ages_iff_for_gamers` gives it no freedom: 8–18 when
   * there is a gamer audience, both null when there is not. A helper that let a
   * caller set them independently would only ever be used to build a row the
   * database refuses.
   */
  forGamers?: boolean;
  forParents?: boolean;
  /**
   * The product's weekly schedule slots, written in the same transaction as
   * the product, since the database refuses a product with no slot at commit.
   * Default: one, `defaultTestSlot`'s, and `createScheduleSlot` then refuses
   * the product, so a test that wants its own slots names them all here.
   */
  slots?: readonly TestSlot[];
  /**
   * The id of the one group a product selling seats by session (a trial) is
   * born with, which the database otherwise mints. Refused for any other
   * product, which is born with no group: give it groups as rows of their own.
   */
  groupId?: string;
  /**
   * Any other `products` columns, merged over the defaults above and winning
   * over the options that name the same column: the fees, the picture, an
   * in-person location, a `created_at` that fixes the list order. A column
   * named here replaces the default whole, so a row that must not have the
   * default's `seat_count` or `is_visible` says so. The id goes in `id`.
   */
  columns?: Partial<Omit<TablesInsert<"products">, "id">>;
}

/** A weekly schedule slot as `createTestProduct` takes one. */
export interface TestSlot {
  /** 0 = Monday .. 6 = Sunday. */
  weekday: number;
  /** `HH:MM` or `HH:MM:SS`, wall time in the product's zone. */
  startTime: string;
  /** Default: 60. */
  durationMinutes?: number;
}

/**
 * The slot a test product gets when the caller names none: 10:00 for an hour,
 * on Saturday for an open-ended club, because the suite's own slots use it
 * least, and on its first day's weekday for a product with an end date, which
 * the database refuses unless it plans a session.
 */
function defaultTestSlot(product: { start_date: string; end_date?: string | null }): TestSlot {
  const weekday =
    product.end_date == null
      ? 5
      : (new Date(`${product.start_date}T00:00:00.000Z`).getUTCDay() + 6) % 7;
  return { weekday, startTime: "10:00", durationMinutes: 60 };
}

/**
 * A schedule slot on each of the seven weekdays at one time, for the tests
 * that need any date in their run to be a legal session date.
 */
export function everyWeekday(startTime: string, durationMinutes = 60): TestSlot[] {
  return Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    startTime,
    durationMinutes,
  }));
}

/**
 * A weekly slot whose session started `minutesAgo` minutes ago by the
 * database's clock and runs an hour, with a term that began a week ago — for a
 * test that needs a session window open while it runs. In UTC, the zone
 * `createTestProduct` defaults to, so pass it no other.
 */
export async function sessionRunningNow(
  minutesAgo = 20,
): Promise<{ slot: TestSlot; startDate: string }> {
  const now = await dbNow();
  const started = new Date(now.getTime() - minutesAgo * 60_000);
  const hh = String(started.getUTCHours()).padStart(2, "0");
  const mm = String(started.getUTCMinutes()).padStart(2, "0");
  return {
    // getUTCDay() is 0 = Sunday; a slot's weekday is 0 = Monday.
    slot: {
      weekday: (started.getUTCDay() + 6) % 7,
      startTime: `${hh}:${mm}`,
      durationMinutes: 60,
    },
    startDate: new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10),
  };
}

/**
 * Tomorrow as a calendar date, read in the product's OWN zone and on the
 * database's clock. `start_date` is a calendar date in that zone and
 * `effective_status` compares it against today there, so a date derived in UTC
 * would land on the product's *current* day — and derive `running` rather than
 * the `pending` this default promises — for a fixture in a zone ahead of UTC
 * late in the UTC day.
 */
async function tomorrow(timeZone: string): Promise<string> {
  // en-CA renders ISO-8601 (YYYY-MM-DD), which is the shape a date column wants.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format((await dbNow()).getTime() + 86_400_000);
}

/**
 * The products this file's `createTestProduct` gave `defaultTestSlot`'s, which
 * `createScheduleSlot` refuses. Each test file loads its own copy of this
 * module, so the set covers exactly the products that file created.
 */
const productsWithDefaultSlot = new Set<string>();

/**
 * Creates a v2 product with sensible defaults: paid consumer_club, 1 seat,
 * starting tomorrow and with no end date — which derives as `pending`, so
 * create_booking accepts signups — registration already open, and one
 * weekly slot. Returns the product id.
 *
 * A test that wants particular slots passes them all in `slots`: a product
 * created with the default slot takes no more through `createScheduleSlot`.
 *
 * The product and its slots go in through `_test_create_product`, a fixture
 * function defined only in `supabase/seed.sql`, because every request to the
 * Data API commits on its own and a product committed without a slot is
 * refused.
 *
 * `options.columns` carries any other `products` column the caller needs.
 *
 * The caller is responsible for deletion, through `deleteTestProducts`.
 */
export async function createTestProduct(options: ProductOptions = {}): Promise<string> {
  const product = await testProductRow(options);
  if (options.slots === undefined) {
    productsWithDefaultSlot.add(product.id);
  } else {
    productsWithDefaultSlot.delete(product.id);
  }
  const slots = (options.slots ?? [defaultTestSlot(product)]).map((slot) => ({
    weekday: slot.weekday,
    start_time: slot.startTime,
    duration_minutes: slot.durationMinutes ?? 60,
  }));

  const created = await callServiceRoleRpcRaw("_test_create_product", {
    p_product: product,
    p_slots: slots,
    ...(options.groupId === undefined ? {} : { p_group_id: options.groupId }),
  });
  if (created !== product.id) {
    throw new Error(
      `createTestProduct: expected ${product.id}, got ${JSON.stringify(created)}`,
    );
  }

  return product.id;
}

/**
 * The products row `createTestProduct` writes, on its own: for the one test
 * that inserts a product without slots to prove the database refuses it.
 */
export async function testProductRow(
  options: Omit<ProductOptions, "slots" | "groupId"> = {},
): Promise<TablesInsert<"products"> & { id: string }> {
  const forGamers = options.forGamers ?? true;
  // Resolved once: the default start date is a calendar date in this zone, so
  // the two cannot be allowed to disagree about which zone that is.
  const timezone = options.timezone ?? "UTC";

  return {
    id: options.id ?? crypto.randomUUID(),
    topic: options.topic ?? "minecraft_java",
    product_type: options.productType ?? "consumer_club",
    billing_mode: options.billingMode ?? "paid",
    seat_count: options.seatCount === undefined ? 1 : options.seatCount,
    start_date: options.startDate ?? options.endDate ?? (await tomorrow(timezone)),
    end_date: options.endDate ?? null,
    location_id: options.locationId ?? null,
    // Long open: nothing ties it to the product's dates, and only a time in
    // the future closes a booking.
    registration_opens_at: options.registrationOpensAt ?? "2020-01-01T00:00:00Z",
    timezone,
    waitlist_enabled: options.waitlistEnabled ?? true,
    is_visible: options.isVisible ?? true,
    delivery_mode: "online",
    for_gamers: forGamers,
    for_parents: options.forParents ?? false,
    min_age: forGamers ? 8 : null,
    max_age: forGamers ? 18 : null,
    spoken_language_code: "en",
    created_by: TEST_IDS.ADMIN,
    ...options.columns,
  };
}

/**
 * Adds a schedule slot to a product that already has its own. A product
 * `createTestProduct` gave its default slot is refused on every day of the
 * week, since the added slot would collide with the default whenever the two
 * share a weekday: pass that product's slots to `createTestProduct({ slots })`.
 */
export async function createScheduleSlot(
  admin: SupabaseClient<Database>,
  productId: string,
  slot: TestSlot,
): Promise<void> {
  if (productsWithDefaultSlot.has(productId)) {
    throw new Error(
      `createScheduleSlot: product ${productId} was created with the default slot, ` +
        "so a slot added to it collides with that one whenever the weekdays agree. " +
        "Pass its slots to createTestProduct({ slots }) instead.",
    );
  }
  const { error } = await admin.from("schedule_slots").insert({
    product_id: productId,
    weekday: slot.weekday,
    start_time: slot.startTime,
    duration_minutes: slot.durationMinutes ?? 60,
  });
  if (error) {
    throw new Error(`createScheduleSlot failed: ${error.message}`);
  }
}

/** The query `eraseEnrollments` narrows: every enrollment's id. */
function enrollmentIds(admin: SupabaseClient<Database>) {
  return admin.from("enrollments").select("id");
}

/**
 * Deletes the enrollments a filter selects, with every seat of them. A seat
 * that has been held is history, and its delete guard refuses an ordinary
 * DELETE of it, so teardown goes through `erase_enrollments`, the
 * service-role door the GDPR erasure uses. Their seats' placements and
 * family_subscriptions rows cascade with them. Errors throw, for the reason
 * `deleteTestProducts` gives.
 */
export async function eraseEnrollments(
  admin: SupabaseClient<Database>,
  filter: (
    query: ReturnType<typeof enrollmentIds>,
  ) => ReturnType<typeof enrollmentIds>,
): Promise<void> {
  const { data, error } = await filter(enrollmentIds(admin));
  if (error) {
    throw new Error(`eraseEnrollments (select) failed: ${error.message}`);
  }
  if (data.length === 0) return;
  const erased = await admin.rpc("erase_enrollments", {
    p_enrollment_ids: data.map((row) => row.id),
  });
  if (erased.error) {
    throw new Error(`eraseEnrollments failed: ${erased.error.message}`);
  }
}

/**
 * Hard-deletes v2 products by id, their waitlist entries and enrollments
 * first. Every FK from products cascades, but a seat refuses any delete
 * outside an erasure, so the enrollments go through one first. Errors throw:
 * a cleanup that silently fails leaves the id occupied, and the next
 * createTestProduct in the same CI run dies on a duplicate key with no hint of
 * why.
 */
export async function deleteTestProducts(
  admin: SupabaseClient<Database>,
  productIds: string[],
): Promise<void> {
  if (productIds.length === 0) return;
  const entries = await admin
    .from("waitlist_entries")
    .delete()
    .in("product_id", productIds);
  if (entries.error) {
    throw new Error(
      `deleteTestProducts (waitlist_entries) failed: ${entries.error.message}`,
    );
  }
  await eraseEnrollments(admin, (q) => q.in("product_id", productIds));
  const products = await admin.from("products").delete().in("id", productIds);
  if (products.error) {
    throw new Error(
      `deleteTestProducts (products) failed: ${products.error.message}`,
    );
  }
}

/**
 * A seat held now, written straight into the tables as fixture: the
 * participant's enrollment on the product (inserted if it is their first), a
 * seat in it started at the database's clock — or at `startedAt`, for a seat
 * that has to precede past sessions — and a placement in `groupId` from the
 * same instant when one is given. For tests whose subject is not the writer
 * that starts seats; a test of a writer calls the writer.
 */
export async function seatFixture(
  admin: SupabaseClient<Database>,
  seat: {
    productId: string;
    participantId: string;
    customerId: string;
    groupId?: string | null;
    bookingId?: string | null;
    startCause?: Database["public"]["Enums"]["seat_start_cause"];
    startedAt?: string;
    /** A fixed seat id, for a test that names the seat in a constant. */
    id?: string;
  },
): Promise<{ seatId: string; enrollmentId: string }> {
  const enrollment = await admin
    .from("enrollments")
    .upsert(
      { product_id: seat.productId, participant_id: seat.participantId },
      { onConflict: "participant_id,product_id" },
    )
    .select("id")
    .single();
  if (enrollment.error) {
    throw new Error(`seatFixture (enrollment) failed: ${enrollment.error.message}`);
  }
  // The clock's own text, microseconds and all: a Date floors them, and a
  // start floored below the end of a seat this enrollment just ended would
  // overlap it.
  let startedAt = seat.startedAt;
  if (startedAt === undefined) {
    const clock = await admin.rpc("db_clock");
    if (clock.error) {
      throw new Error(`seatFixture (clock) failed: ${clock.error.message}`);
    }
    startedAt = clock.data;
  }
  const inserted = await admin
    .from("seats")
    .insert({
      ...(seat.id === undefined ? {} : { id: seat.id }),
      enrollment_id: enrollment.data.id,
      product_id: seat.productId,
      participant_id: seat.participantId,
      customer_id: seat.customerId,
      booking_id: seat.bookingId ?? null,
      started_at: startedAt,
      start_cause: seat.startCause ?? "admin_enrolled",
    })
    .select("id")
    .single();
  if (inserted.error) {
    throw new Error(`seatFixture (seat) failed: ${inserted.error.message}`);
  }
  if (seat.groupId) {
    const placed = await admin.from("seat_placements").insert({
      seat_id: inserted.data.id,
      group_id: seat.groupId,
      product_id: seat.productId,
      started_at: startedAt,
      start_cause: "with_seat",
    });
    if (placed.error) {
      throw new Error(`seatFixture (placement) failed: ${placed.error.message}`);
    }
  }
  return { seatId: inserted.data.id, enrollmentId: enrollment.data.id };
}

/**
 * A place in a product's waitlist, written straight into the table as
 * fixture. `waitlistedAt` orders the line; it defaults to the database's
 * clock.
 */
export async function waitlistEntryFixture(
  admin: SupabaseClient<Database>,
  entry: {
    productId: string;
    participantId: string;
    customerId: string;
    waitlistedAt?: string;
    bookingId?: string | null;
    seatOfferSentAt?: string | null;
    seatOfferExpiryNotifiedAt?: string | null;
  },
): Promise<string> {
  const { data, error } = await admin
    .from("waitlist_entries")
    .insert({
      product_id: entry.productId,
      participant_id: entry.participantId,
      customer_id: entry.customerId,
      booking_id: entry.bookingId ?? null,
      waitlisted_at: entry.waitlistedAt ?? (await dbNow()).toISOString(),
      seat_offer_sent_at: entry.seatOfferSentAt ?? null,
      seat_offer_expiry_notified_at: entry.seatOfferExpiryNotifiedAt ?? null,
    })
    .select("id")
    .single();
  if (error) {
    throw new Error(`waitlistEntryFixture failed: ${error.message}`);
  }
  return data.id;
}

/**
 * Removes any family_subscriptions rows owned by the seeded test
 * customers. Subscriptions don't cascade from products, so cron/RLS
 * tests that create them must explicitly clean up.
 */
export async function resetFamilySubs(
  admin: SupabaseClient<Database>,
): Promise<void> {
  await admin
    .from("family_subscriptions")
    .delete()
    .in("customer_id", [TEST_IDS.CUSTOMER, TEST_IDS.CUSTOMER_2]);
}

/**
 * A pending booking in a paid shape with its Checkout Session stored, as the
 * checkout route leaves one. A test that wants a seat with a payment marker
 * links its row to this through `booking_id`.
 */
export async function insertPaidBooking(
  admin: SupabaseClient<Database>,
  booking: {
    productId: string;
    participantId: string;
    customerId: string;
    checkoutSessionId: string;
  },
): Promise<string> {
  const { data, error } = await admin
    .from("bookings")
    .insert({
      product_id: booking.productId,
      participant_id: booking.participantId,
      customer_id: booking.customerId,
      purchase_shape: "subscription_monthly",
      currency: "eur",
      stripe_checkout_session_id: booking.checkoutSessionId,
      checkout_closes_at: (await dbTime(1_800_000)).toISOString(),
    })
    .select("id")
    .single();
  if (error) throw new Error(`paid booking failed: ${error.message}`);
  return data.id;
}

/**
 * What the Stripe webhook does when a Session completes: confirms the Session's
 * booking. A second call with the same session id is a redelivery of the event,
 * so it finds the booking the first call made.
 */
export async function payForBooking(
  admin: SupabaseClient<Database>,
  productId: string,
  participantId: string,
  customerId: string,
  checkoutSessionId: string,
) {
  const { data: existing } = await admin
    .from("bookings")
    .select("id")
    .eq("stripe_checkout_session_id", checkoutSessionId)
    .maybeSingle();
  const bookingId =
    existing?.id ??
    (await insertPaidBooking(admin, {
      productId,
      participantId,
      customerId,
      checkoutSessionId,
    }));
  return admin.rpc("confirm_booking", {
    p_booking_id: bookingId,
    p_checkout_session_id: checkoutSessionId,
  });
}
