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

## Drop `profiles.registration_completed_at`

- **What:** drop the column and its last readers: the `IS NOT NULL` filters in
  `get_klaviyo_parent_snapshots` and `enqueue_klaviyo_parents_of_location`, its entry in
  the Klaviyo profile trigger's `WHEN` list, the `user_list_entries` view's column,
  `src/services/users/users.contracts.ts`, `tests/mocks/supabase.ts` and the component
  fixtures, the authorization spine's `PRIVILEGE_COLUMN_DENYLIST` entry, and the `now()`
  stamp in the create functions.
- **Why:** it was kept one release because the old proxy reads it while the deploy is
  rolling out; once the new code is live nothing needs it.
- **Kind:** follow-up
- **Waits on:** `3eb051012`
