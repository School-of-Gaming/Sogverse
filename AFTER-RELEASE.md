# After release

Work that can only happen once a feature has reached production. It is `TODO.md` with one
qualifier, that it cannot start before the release, so **an item is never urgent or
time-dependent**: it can be done whenever someone gets to it, and work that would go stale
if left does not belong here. The release commands (`/pr-dev-to-main`, `/hotfix-to-main`)
read this file and list, in the PR, every item whose feature the release ships, as a
pointer to what that release makes possible.

- **An item is deleted once it is done**, never checked off: the record of what was done
  is git history and whatever the work produced.
- **Adding an item needs the owner's explicit approval.** The approval is not written into
  the item; its presence here is the approval.
- **Every item has the same shape:**
  - **What:** one line, what to do.
  - **Why:** one line, why it waits for a release.
  - **Kind:** `check` (a read-only verification) or `follow-up` (a small branch to cut).
  - **Waits on:** a commit of the feature the item belongs to, which the release commands
    test for: a release makes the item possible when that commit is on `origin/dev` and
    not yet on `origin/main`.

## Find the auth rows the deploy window left without a profile

- **What:** list the `auth.users` rows created between the migration applying and the new
  code going live that have no profile, and bring the list to the owner, who decides what
  to do with each. The window opens when the release's migrations ran on prod and closes
  when its production deployment went live; widen it by a few minutes at each end.

  ```sql
  SELECT u.id, u.email, u.created_at,
         u.encrypted_password IS NOT NULL AND u.encrypted_password <> '' AS has_password,
         ARRAY(SELECT i.provider FROM auth.identities i WHERE i.user_id = u.id) AS providers
    FROM auth.users u
   WHERE u.created_at BETWEEN '<window opens>' AND '<window closes>'
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id)
   ORDER BY u.created_at;
  ```

  A row with a password is the casualty: the old register code made it and reported a
  registration that never happened. A row with one Google identity and no password is a
  provider sign-up still pending, which needs nothing.
- **Why:** while the old code was still serving, a password registration created its auth
  user, found no trigger to make the profile, and told the parent it had succeeded.
- **Kind:** check
- **Waits on:** `3eb051012`

## Delete the customer profiles still owing their registration

- **What:** a one-off data clean, not a branch: delete the customer profiles with
  `registration_completed_at IS NULL`, once a read-only check shows nothing references
  them and the owner has seen the list. Their auth rows stay, as leftovers a later
  sign-up builds on or deletes.

  The list, and every foreign key into `profiles` or `customer_profiles` that names one
  of them (read-only; the second must report nothing):

  ```sql
  SELECT p.id, p.email, p.created_at
    FROM public.profiles p
   WHERE p.registration_completed_at IS NULL AND p.role = 'customer'
   ORDER BY p.created_at;

  DO $$
  DECLARE
    v_ids uuid[] := ARRAY(SELECT p.id FROM public.profiles p
                           WHERE p.registration_completed_at IS NULL AND p.role = 'customer');
    v_fk record;
    v_count bigint;
  BEGIN
    FOR v_fk IN
      SELECT c.conrelid::regclass AS referencing, a.attname AS column_name
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.contype = 'f'
         AND c.confrelid IN ('public.profiles'::regclass, 'public.customer_profiles'::regclass)
         AND c.conrelid <> 'public.customer_profiles'::regclass
    LOOP
      EXECUTE format('SELECT count(*) FROM %s WHERE %I = ANY ($1)', v_fk.referencing, v_fk.column_name)
        INTO v_count USING v_ids;
      IF v_count > 0 THEN
        RAISE NOTICE '%.% references % of them', v_fk.referencing, v_fk.column_name, v_count;
      END IF;
    END LOOP;
  END $$;
  ```

  The clean, in one transaction (the profile delete takes the `customer_profiles` row
  with it and files each in the Klaviyo profile outbox; none was ever synced, so those
  rows go too):

  ```sql
  BEGIN;
  CREATE TEMP TABLE owing ON COMMIT DROP AS
    SELECT p.id FROM public.profiles p
     WHERE p.registration_completed_at IS NULL AND p.role = 'customer';
  DELETE FROM public.profiles p USING owing o WHERE p.id = o.id;
  DELETE FROM public.klaviyo_profile_outbox k USING owing o WHERE k.customer_id = o.id;
  COMMIT;
  ```
- **Why:** half-finished Google sign-ups from before this release; the new code neither
  makes them nor holds them on a finish page, and the migration changes no account data.
- **Kind:** follow-up
- **Waits on:** `3eb051012`

## Check that Sogverse and Klaviyo match 1:1 for parents

- **What:** after the owing-profiles clean above, and never before it, confirm three
  things against prod and bring every mismatch to the owner, who decides what to do with
  it; nothing here writes. Run it while the profile outbox holds nothing due (the first
  query's `due` is 0), since a parent mid-sync is neither side's final answer.
  1. Every parent the sync keeps in Klaviyo has a profile there: the parents
     `get_klaviyo_parent_snapshots` answers for (role `customer` with
     `registration_completed_at` set) are each bound in `klaviyo_profile_links`, and the
     bound Klaviyo profile exists and carries the parent's id as its `external_id`.
  2. No Klaviyo profile Sogverse made or bound lacks an account: every Klaviyo profile
     whose `external_id` is a Sogverse-shaped uuid names a parent in that set, and every
     binding names one.
  3. Nothing maps one to many: no `external_id` sits on two Klaviyo profiles, and no
     bound profile carries another parent's `external_id`. The Sogverse side holds itself
     to 1:1 already (`klaviyo_profile_links` is keyed by parent and its Klaviyo id is
     unique), so this half is Klaviyo's.

  The Sogverse side, read-only over psql (the `remote-supabase` skill):

  ```sql
  SELECT count(*) FILTER (WHERE next_attempt_at <= now()) AS due, count(*) AS filed
    FROM public.klaviyo_profile_outbox;

  -- Parents the sync keeps in Klaviyo with no binding (condition 1).
  SELECT p.id, p.email
    FROM public.profiles p
   WHERE p.role = 'customer' AND p.registration_completed_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.klaviyo_profile_links l WHERE l.customer_id = p.id);

  -- Bindings naming no such parent (condition 2); a gone parent's is deleted
  -- with its Klaviyo profile by the next sync, so one here is a sync that failed.
  SELECT l.customer_id, l.klaviyo_profile_id
    FROM public.klaviyo_profile_links l
   WHERE NOT EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = l.customer_id AND p.role = 'customer'
                        AND p.registration_completed_at IS NOT NULL);

  -- The bindings themselves, to compare with Klaviyo's side.
  SELECT customer_id, klaviyo_profile_id FROM public.klaviyo_profile_links;
  ```

  The Klaviyo side, read-only: page through `GET https://a.klaviyo.com/api/profiles` with
  `fields[profile]=external_id,email` and `page[size]=100`, following `links.next`, with
  the headers `Authorization: Klaviyo-API-Key <key>` and `revision:` the value of
  `KLAVIYO_REVISION` in `src/lib/klaviyo.ts`. The key is prod's private key,
  `KLAVIYO_PRIVATE_API_KEY_PRODUCTION` in `.env.local`; it can write, so send only GETs.
  Keep the profiles whose `external_id` is a uuid (the binder's own test,
  case-insensitive `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`), then
  compare: each binding's Klaviyo id is a profile whose `external_id` is that binding's
  parent (1, 3); each such profile's `external_id` is a parent from the first query's set,
  and the profile is that parent's bound one (2); no `external_id` appears twice (3).

  What a mismatch means: an unbound parent is most likely a quiet one synced before the
  binding existed, which looking binds (filing them is a write); a profile whose bound id
  Klaviyo no longer holds was deleted or merged in Klaviyo by hand; an `external_id` with
  no account, or on two profiles, is a profile Sogverse can no longer reach, which an
  erasure would miss. The owner decides each.
- **Why:** the owing-profiles clean is the last change to who is a parent, and this
  release is the first where every parent is created complete, so the two sides should
  now agree exactly.
- **Kind:** check
- **Waits on:** `3eb051012`

## Drop `profiles.registration_completed_at`

- **What:** drop the column and its last readers: the `IS NOT NULL` filters in
  `get_klaviyo_parent_snapshots`, `enqueue_klaviyo_parents_of_location` and
  `file_unbound_klaviyo_parents`, its entry in the Klaviyo profile trigger's `WHEN` list,
  the `user_list_entries` view's column, `src/services/users/users.contracts.ts`,
  `tests/mocks/supabase.ts` and the component fixtures, the authorization spine's
  `PRIVILEGE_COLUMN_DENYLIST` entry, the `now()` stamp in the create functions and in the
  `create-admin-account` skill's insert, and the seeds' values for it. Do it after the
  owing-profiles clean and the 1:1 check above, whose queries read the column.
- **Why:** it was kept one release because the old proxy reads it while the deploy is
  rolling out; once the new code is live nothing needs it.
- **Kind:** follow-up
- **Waits on:** `3eb051012`
