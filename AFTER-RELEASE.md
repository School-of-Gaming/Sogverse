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

## Drop `profiles.registration_completed_at`

- **What:** drop the column and its last readers: the `IS NOT NULL` filters in
  `get_klaviyo_parent_snapshots`, `enqueue_klaviyo_parents_of_location` and
  `file_unbound_klaviyo_parents`, its entry in the Klaviyo profile trigger's `WHEN` list,
  the `user_list_entries` view's column, `src/services/users/users.contracts.ts`,
  `tests/mocks/supabase.ts` and the component fixtures, the authorization spine's
  `PRIVILEGE_COLUMN_DENYLIST` entry, the `now()` stamp in the create functions and in the
  `create-admin-account` skill's insert, and the seeds' values for it.
- **Why:** it was kept one release because the old proxy reads it while the deploy is
  rolling out; once the new code is live nothing needs it.
- **Kind:** follow-up
- **Waits on:** `3eb051012`
