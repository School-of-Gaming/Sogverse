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
  - **Kind:** `check` (a read-only verification), `follow-up` (a small branch to cut) or
    `operation` (a hand change to a production system outside the repo, made at the
    owner's instruction).
  - **Waits on:** a commit of the feature the item belongs to, which the release commands
    test for: a release makes the item possible when that commit is on `origin/dev` and
    not yet on `origin/main`.

## Items

- **What:** Once the first trial booking reaches production Klaviyo, tell marketing they
  can build trial flows: `trial` appears in `sog_product_types`, `SV Enrolled` and
  `SV Waitlisted` carry the date's `session_starts_at`, and a moved booking sends
  `SV Cancelled` with reason `moved` before its new `SV Enrolled`.
- **Why:** Production Klaviyo sees no trial events or properties until the trial product
  is released and a family books one.
- **Kind:** `check`
- **Waits on:** `650b67da7`

- **What:** Set the Stripe dashboard's default billing mode to flexible with classic hidden
  (Settings, Billing, Subscriptions and emails), in live mode and in the sandbox.
- **Why:** The code in production before this release reads only the period-end flag, which
  a cancellation in Stripe's portal leaves false on a flexible subscription.
- **Kind:** `operation`
- **Waits on:** `e5ff5b5e0`
