---
name: gdpr-erasure
description: Erase a user's account and their family's data from prod on request (GDPR right to erasure), or remove an account created by mistake so the address can sign up again. Inventory read-only, owner confirms, delete once, re-scan — nothing is written before the owner's go-ahead.
---

# GDPR Right to Erasure

Erasing an account on request. There is no in-app flow, so this is a hand operation
against prod over psql. Connection details: the `remote-supabase` skill.

The shape is **inventory read-only, delete once, re-scan**. The delete cannot be undone,
so nothing is written until the inventory is complete and the owner has confirmed it.

## 1. Find the account and its family

Look the address up in `auth.users`, then read `public.profiles.role`.

**An auth user with no `profiles` row is not an account** — it is a sign-in that never
became one (a provider sign-up abandoned before its sign-up page was sent, or a direct
GoTrue sign-up), and no family data can hang off it: every family table keys on `profiles`.
`leftover_auth_user_for_email(<address>)` over psql returns its id. Erasing it is deleting
that auth user, after the owner's go-ahead like any delete here (owner's ruling,
2026-12-04: this is the GDPR handling for a leftover row), with
`SELECT delete_leftover_auth_user_by_id('<id>')` over psql. It checks for a profile and
deletes under one lock, so a row that became an account since the lookup is kept rather
than cascaded away; it returns the id when it deleted, and NULL when the row is gone or
now has a profile — then look the address up again, and an account there is a full
erasure from step 1. Skip steps 2–5
except step 2's Klaviyo search: a landing page's newsletter sign-up files an address there
with no account at all, and the request covers that profile too. Verify with the same
lookup returning NULL and no `auth.users` row left on the address. The same row is also deleted unasked whenever someone registers or moves an
account onto that address, so it may already be gone.

For a customer,
list their gamers through `parent_gamer`, and check whether each gamer has **another**
parent: a gamer with a second parent survives the delete (see step 3).

Carry the ids forward; do not dump whole `profiles` or `auth.users` rows. Selecting
every column of a person's row pulls PII into the session for no purpose, and the
auto-mode classifier blocks it. Counts and ids are enough to plan the delete.

## 2. Inventory — counts first, then a full scan

**Counts over the FKs.** The FKs to `public.profiles` in `supabase/schema/tables/` are
the list; count the account's rows in each. Most are `ON DELETE CASCADE`. The ones that
change the plan:

- **`payments` and `family_subscriptions` are `RESTRICT`**. A row there blocks the
  delete outright, and it is money, so it is a decision rather than an obstacle.
  Accounting records carry a statutory retention obligation, so raise it with finance
  before touching them. Do not delete these rows to clear the way.
- **`gedu_group_assignments` is `RESTRICT` for a gedu too, and holds periods.** Count
  current ones (`ended_at IS NULL`) and ended ones apart. A current period means the gedu
  still teaches a group: that is the owner's call, and they are taken off it through the
  admin groups panel before anything runs, never by a delete. Ended periods are the gedu's
  teaching history, kept when they leave a group; the erasure deletes them with the
  account (step 3), since nothing else removes them and the FK refuses the delete while
  they remain.
- **A payment survives its seat.** When a gamer is erased while the parent who paid
  stays, the cascade takes the gamer's enrollments and seats, and each payment's
  `seat_id` goes NULL by itself (`ON DELETE SET NULL`): the money stays recorded against
  the parent and the product. Its `metadata` still names the gamer's and the seat's ids
  (`gamerId`, and the seat's under the key `participationId`), so the scan below HITs
  `payments.metadata`. Those
  are expected, leave them: after the delete they point at nothing, and the row is
  the accounting record.
- **`consent_acceptances.accepted_by`, `gamer_consent_acceptances.accepted_by`,
  `products.created_by` and the `voice_*` columns carry no `ON DELETE` action.** A row
  there blocks the delete unless the same delete cascades it away by another column. A
  parent's own `consent_acceptances` go with `customer_id`, and their gamers'
  `gamer_consent_acceptances` go with the gamer (step 3 deletes the gamers first), so
  only an acceptance made for someone who survives the delete blocks.
- **`bookings`** cascade from the customer and the participant, abandoned ones included,
  and hold the UTM tag and the School of Gaming answer. An erasure is the only thing that
  removes a booking, so expect abandoned ones in the count.
- **`customer_profiles.stripe_customer_id`** set means a Stripe customer exists (step 5).
- **A `lynx_educate` row in `marketing_consents`** means Lynx Educate holds the family for
  its own marketing, and has had their programme data through the partner API. Deleting
  the account stops the API serving them but erases nothing on Lynx's side (step 5).

**Then Klaviyo, read-only.** Every parent account has a Klaviyo profile, kept by the
account sync whether or not they agreed to marketing. Search the address in the Klaviyo
dashboard (Audience → Profiles) of the `School of Gaming` account — production's; the
login also reaches `School of Gaming Staging`, where a real family's address finds
nothing — and note every profile it finds. The account's own
profile carries the Sogverse profile id as its external ID. A profile another source made
under the same address is usually that same profile, because the sync adopts it on its
next run and writes the Sogverse id over its external ID, and the delete in step 3 takes it
with the rest. **An address can still show two profiles**: Klaviyo files a second profile
when an import names a different external ID, and the sync deletes only the one carrying
the Sogverse id, so note any other one found under the current address as well. Every
production pair the sync made before it adopted was merged on 2026-11-03, and on
2026-12-04 production's account held no profile staging made: staging writes to its own
account. A separate newsletter-only
profile, with no external ID, exists only under a **different** address — typically one
the parent used before changing their email in Sogverse, or another they signed up with:
the sync never created it and does not know it exists, so step 3 leaves it standing. So
search the parent's old address(es) too, where known — the request itself, earlier
support mail, an address correction — and note any profile found. A gamer has no Klaviyo
profile; the sync covers parent accounts only.

**Then the family's SV Seat records in Klaviyo**, one per seat the parent or a gamer of
theirs ever held, carrying the gamer's first name and birth year. The sync records each
one it sent in `klaviyo_seat_records`, and that table is the only inventory of them.
First collect the seat ids, **before anything is deleted**, since the seats go in step 3:

```sql
SELECT id FROM public.seats
 WHERE customer_id IN ('<parent-uuid>')
    OR participant_id IN ('<gamer-uuid>');
```

Both halves matter. A seat paid for by another guardian but held by an erased gamer
carries that gamer's first name on a record linked to the other guardian, so
`customer_id` alone misses it; and a seat the erased parent paid for is theirs whoever
held it. Then read which of them were sent, together with every row the erased parent's
records are linked under and every row of a seat an erased gamer held:

```sql
SELECT seat_id, customer_id, participant_id, sent_at, deleted_at FROM public.klaviyo_seat_records
 WHERE seat_id IN (<the seat ids>)
    OR customer_id IN ('<erased parent uuids>')
    OR participant_id IN ('<erased gamer uuids>');
```

The `customer_id` and `participant_id` halves find records whose seat is already gone,
which `seats` no longer lists: a trial booking cancelled, moved or demoted before its
session. The `participant_id` half is the one that finds such a record of an erased gamer
whose seat a surviving guardian paid for: it is linked under that guardian, so neither
the seat nor the erased parent's id leads to it. A gone seat's row is
either unstamped — the sync's Klaviyo delete has not run yet or failed, and the erased
parent's next sync deletes their profile instead, so nothing else will — or stamped
`deleted_at`, the sync having asked Klaviyo to delete the record. A stamped row stays in
the inventory all the same: Klaviyo runs that delete after accepting it, so an earlier
write of the record landing late can have brought it back. The `customer_id` half's `IN`
names the erased parents only, never a surviving guardian.

It has no foreign keys on purpose, so the delete in step 3 leaves these rows standing; and
nothing in Klaviyo's documentation says deleting the parent's profile takes the records
with it, so they are deleted by id. Note the seat ids this returns: step 4 deletes the
records by them, then the rows by them. Never delete a surviving parent's rows by `customer_id`: that would
drop the hash rows of their seats that still exist, and the sync would rewrite those
records, which can start a flow again. The scan below HITs `klaviyo_seat_records.customer_id` for the erased parent and
`klaviyo_seat_records.participant_id` for an erased gamer; those hits are expected until step 4.

**Then scan every column for the ids and the address**, which catches anything that
references the account without an FK: ids in jsonb or text, the address copied into a
log. Read-only sessions refuse `CREATE TEMP TABLE`, so hits are reported as notices:

```sql
SET default_transaction_read_only = on;
DO $$
declare r record; n bigint;
  ids uuid[] := array['<parent-uuid>'::uuid, '<gamer-uuid>'::uuid];
  email text := '<address>';
begin
  for r in select c.table_schema s, c.table_name t, c.column_name col, c.data_type dt
    from information_schema.columns c
    join information_schema.tables tb on tb.table_schema = c.table_schema
      and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
    where c.table_schema in ('public', 'storage', 'auth')
      and c.data_type in ('uuid', 'text', 'character varying', 'jsonb', 'ARRAY')
  loop
    begin
      if r.dt = 'uuid' then
        execute format('select count(*) from %I.%I where %I = any($1)', r.s, r.t, r.col)
          into n using ids;
      else
        execute format('select count(*) from %I.%I where %I::text ilike any($1)', r.s, r.t, r.col)
          into n using (select array_agg('%' || x || '%') from unnest(ids::text[] || email) x);
      end if;
      if n > 0 then raise notice 'HIT %.%.% = %', r.s, r.t, r.col, n; end if;
    exception when others then raise notice 'ERR %.%.%: %', r.s, r.t, r.col, sqlerrm;
    end;
  end loop;
end $$;
```

Run it with `psql -X -q -f scan.sql 2>&1 | grep -E 'HIT|ERR'`. Every `HIT` must be a
row the delete will cascade to; one that isn't must be handled first. `storage` is in
the scan because uploaded objects outlive their row in `public` unless removed.

Put the inventory in front of the owner — who the family is, what they hold, anything
outside the database (the Klaviyo profiles found, the SV Seat records, Lynx consent,
Stripe) — and wait for an
explicit go-ahead.

## 3. Delete

```sql
\set ON_ERROR_STOP on
SET default_transaction_read_only = off;
BEGIN READ WRITE;
SET LOCAL sogverse.erasure = on;
DELETE FROM auth.flow_state WHERE user_id IN ('<parent-uuid>', '<gamer-uuid>');
DELETE FROM auth.users WHERE id IN ('<gamer-uuid>') AND email LIKE '%@gamer.sogverse.internal';
DELETE FROM auth.users WHERE id = '<parent-uuid>' AND email = '<address>';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE id IN ('<parent-uuid>', '<gamer-uuid>')) THEN
    RAISE EXCEPTION 'family not fully deleted — rolling back';
  END IF;
END $$;
COMMIT;
```

- **The gamers go first, then the parent.** A gamer's `gamer_consent_acceptances` rows
  name the parent in `accepted_by`, an FK with no `ON DELETE` action, so deleting the
  parent first is refused while the gamer still holds them (hit on prod 2026-10-05; the
  transaction rolled back whole). Deleting the gamer cascades those rows away by
  `gamer_id`, and the parent then goes cleanly. Each `auth.users` delete cascades to
  `auth.identities`, `auth.sessions` (and through them `auth.refresh_tokens`), the other
  auth tables that key on the user, and `public.profiles`, and from there through every
  cascading FK. A gamer's address is the synthetic `@gamer.sogverse.internal` one unless
  their sign-in is `email`; match the gamer's real address in that case.
- **`SET LOCAL sogverse.erasure = on` lets the cascade take the family's seats.** A seat
  that has been held is history: it ends rather than being deleted, and a trigger on
  `seats` refuses any delete of one, cascades from `profiles` included, unless the
  transaction is an erasure. `LOCAL` scopes it to this transaction alone.
- **`auth.flow_state` is the exception in `auth`**: it carries a `user_id` with no FK, so
  its rows survive a SQL delete and are removed explicitly.
- **List every gamer being erased in every id list, and only those.** A gamer who keeps
  another parent is not deleted: the other parent still holds them. Such a gamer's
  consent rows accepted by the erased parent still block the parent's delete, so they are
  the one case to settle with the owner before running anything.
- **The `email` in the `WHERE`** guards against a pasted id belonging to someone else.
- **The guard block** rolls the transaction back unless every expected auth user is gone,
  so a gamer who unexpectedly survives is caught before commit, not after.
- **psql, not the Admin API**, because the whole erasure has to sit in one transaction
  with the guard block, and Admin API deletes are separate calls outside it. For a
  delete, raw SQL on `auth.users` is safe; the reason to prefer
  the Admin API for an email change (the `correct-user-email` skill) doesn't apply when the row
  is removed rather than updated. Storage objects are the exception: a SQL delete leaves
  the file in the bucket, so a storage hit in step 2 is removed through the Storage API
  first.
- **A Gedu or admin also has a `team-photos` folder named for their id** (`<user-id>/`),
  and deleting the account does not remove it: the profile row cascades away but nothing
  links the objects to the user. Every team photo is stored by the upload route on the
  service role, so no object there has an `owner`, and a search by owner never finds one;
  the folder is what names them. List `<user-id>/` in `team-photos` and remove every
  object in it through the Storage API before the delete. This procedure is written for
  families; erasing staff also touches employment records, which is the owner's call
  before anything here runs.
- **A Gedu's ended assignment periods go in the same transaction, before their
  `auth.users` delete:**
  `DELETE FROM public.gedu_group_assignments WHERE gedu_id = '<gedu-uuid>' AND ended_at IS NOT NULL;`
  The FK onto `profiles` is `RESTRICT`, so without it the account's delete is refused.
  Only ended rows are named: a current period left by mistake still blocks the delete and
  rolls the transaction back, which is the guard that the gedu was taken off their groups
  first (step 2).

- **Deleting the parent enqueues them for the Klaviyo sync**, which deletes their Klaviyo
  profile on its next run, looked up by external ID = the Sogverse profile id. Nothing is
  done in Klaviyo by hand for the account's own profile; step 4 checks it went. The
  family's SV Seat records are not deleted with it: step 4 deletes them by hand.

## 4. Verify

Re-run the scan from step 2. Zero `HIT` lines is the result. `grep` exits 1 on no match,
which here means success. Two kinds of hit are allowed: the parent's id in the Klaviyo sync's
queue, until the sync has processed it — that row is the instruction to delete the
profile, and it goes once the deletion is done — and `klaviyo_seat_records.customer_id`
and `participant_id`, until the SV Seat records below are deleted.

**Delete the SV Seat records in Klaviyo, then their rows.** Klaviyo deletes object
records by id through a queued bulk job; the SV Seat object's records are keyed
`<object type id>:::<seat id>`. With production's private key (Custom Objects read and
write), take the object type's id from `KLAVIYO_SEAT_OBJECT_TYPE_ID_PRODUCTION` in
`.env.local` (or `GET https://a.klaviyo.com/api/object-types`, the entry titled
`SV Seat`), then send every seat id step 2 found in `klaviyo_seat_records` — every row,
stamped `deleted_at` or not — in one job, up to 500. A stamped row's record is usually
gone already, and deleting a record that is not there is harmless (verified against
staging's account on 2026-12-11); sending it anyway is what catches one
that came back:

```
POST https://a.klaviyo.com/api/object-record-bulk-delete-jobs
Authorization: Klaviyo-API-Key <key>
revision: 2026-10-15
Content-Type: application/vnd.api+json

{"data": {"type": "object-record-bulk-delete-job", "relationships": {"object-records": {"data": [
  {"type": "object-record", "id": "<object type id>:::<seat id>"}
]}}}}
```

It answers 202 and deletes shortly after: the same call the profile sync makes for a
seat that no longer exists, and it answered 202 against staging's account on 2026-12-11.
Check the result all the same: `GET https://a.klaviyo.com/api/object-records/<object type id>:::<seat id>`
answers 404 for each once the job has run. Only then delete the rows, over psql in a
read-write transaction, so the inventory outlives every record it names:

```sql
DELETE FROM public.klaviyo_seat_records
 WHERE seat_id IN (<the seat ids step 2's klaviyo_seat_records read returned>);
```

By seat id, never by `customer_id`: a seat a surviving guardian paid for and an erased
gamer held is a row of theirs, and their other rows must stay (step 2). The surviving
guardian's next profile sync may have got there first — it deletes the record of any
seat of theirs that no longer exists and stamps the row — so a record already gone and a
stamped row are the expected result, not a fault; the row is still deleted here.

A row whose record is still there after the job means the delete failed for it: find out
why before deleting the row, which is the only record that it exists.

**Then confirm the inventory is empty.** Re-run step 2's `klaviyo_seat_records` read
with only its `customer_id` and `participant_id` halves — the seats are gone, so the
`seat_id` half finds nothing new:

```sql
SELECT seat_id, customer_id, participant_id, sent_at, deleted_at FROM public.klaviyo_seat_records
 WHERE customer_id IN ('<erased parent uuids>')
    OR participant_id IN ('<erased gamer uuids>');
```

Zero rows is the result. A row here is a record step 2 did not know about: a profile
sync that read its snapshot before the account deletion committed can still have
written one after step 2's read. Delete its record in Klaviyo with the same bulk job,
confirm the 404, delete the row by its seat id, and run this read again until it
returns nothing.

Then search the address in Klaviyo's `School of Gaming` account again. The account's profile must be gone; if it is
still there once the queue row has cleared, the sync failed for it, so find out why before
deleting it by hand, or the next erasure fails the same way. Any other profile from
step 2 — a second one under the current address, or a newsletter-only one under an old or
other address — is deleted now, by hand: the profile's **Delete profile** action, or a deletion
request under Klaviyo's data privacy settings. Either removes the profile and its history,
which is what the request asks for; suppressing or unsubscribing it would keep the data.

## 5. Outside the Sogverse database

- **Stripe.** Only if `stripe_customer_id` was set. The customer is the join, and nothing
  resolves one by email, so without that id there is nothing to find. With it, the
  customer's invoices are accounting records: take it to finance with the step 2
  retention question.
- **Brevo.** Transactional only; the app never adds anyone to a contact list. Send logs
  expire on Brevo's side.
- **Lynx Educate.** Only if step 2 found a `lynx_educate` marketing consent. Lynx keeps
  its own copy of what the partner API served it, and nothing reaches them when the
  account goes, so they are told separately: the erasure request and the address, for
  them to act on. Say so when reporting the erasure done, and whether they have
  confirmed.
- **The old platform's copies (the SOGGA archive / Chargebee).** A family that predates
  Sogverse may still be held in the SOGGA archive on the owner's Google Drive (the old
  platform's whole database, kept after its shutdown) and in Chargebee until that account
  is closed. Not covered by this procedure; say so when reporting the erasure done.

The same procedure removes an account made by mistake (a would-be gedu who signed up as a
parent), which frees the address to sign up again. That is housekeeping, not an erasure
request.
