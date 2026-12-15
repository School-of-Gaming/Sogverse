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

- **What:** Re-pin production's Stripe products webhook to the app's `STRIPE_API_VERSION`,
  by the `stripe-webhook-setup` skill: new endpoint, new signing secret in Vercel
  production, redeploy, delete the old endpoint.
- **Why:** The code in production before this release reads only the old event format, so
  the endpoint cannot move first. The released code reads both, so the old endpoint works
  for as long as it is left.
- **Kind:** `operation`
- **Waits on:** `e7942e46b`

- **What:** Once the first trial booking reaches production Klaviyo, tell marketing they
  can build trial flows: `trial` appears in `sog_product_types`, `SV Enrolled` and
  `SV Waitlisted` carry the date's `session_starts_at`, and a moved booking sends
  `SV Cancelled` with reason `moved` before its new `SV Enrolled`.
- **Why:** Production Klaviyo sees no trial events or properties until the trial product
  is released and a family books one.
- **Kind:** `check`
- **Waits on:** `650b67da7`

- **What:** With Claude, go through production's group names and clear back to unnamed
  (NULL) every one that was never really meant as a name — a placeholder like a bare
  "Ryhmä" or "Group", or a lettered default like "Ryhmä A" on a product's only group —
  judging each group rather than matching a pattern, since some placeholders were edited
  and some default-looking names are deliberate. The owner confirms the list before
  anything is written, and the clearing goes through the admin rename, never a migration.
  On 2026-12-11, 131 of the 159 running single-group products had such a name, 118 of
  them a bare "Ryhmä" on a municipality club.
- **Why:** Before the release a group cannot be unnamed, so every one of these still
  shows its placeholder to families and staff until it is cleared.
- **Kind:** `operation`
- **Waits on:** `aa58cfade`

- **What:** Migrate production's Stripe subscriptions to flexible billing mode with
  `scripts/migrate-subscriptions-to-flexible.ts`: the report first, then `--apply --live`,
  then check any subscription it lists as already flexible and scheduled to end.
- **Why:** Each migration makes Stripe send the subscription to the webhook again, and only
  the released code stores its cancel date. Run before the release, a subscription with an
  end date staff set in Stripe would stay recorded as active.
- **Kind:** `operation`
- **Waits on:** `2181de80d`

- **What:** Set the Stripe dashboard's default billing mode to flexible with classic hidden
  (Settings, Billing, Subscriptions and emails), in live mode and in the sandbox.
- **Why:** The code in production before this release reads only the period-end flag, which
  a cancellation in Stripe's portal leaves false on a flexible subscription.
- **Kind:** `operation`
- **Waits on:** `e5ff5b5e0`

- **What:** file every parent who holds or held a seat for a Klaviyo profile sync on prod
  (`SELECT public.enqueue_klaviyo_profiles(ARRAY(SELECT DISTINCT customer_id FROM public.seats));`,
  with the owner's say), so their SV Seat records are written now rather than at their
  next change.
- **Why:** a parent's SV Seat records are first written by their next profile sync, and
  only production's code writes them; left alone they heal as each family next changes,
  but a family with an upcoming free event may not change before it.
- **Kind:** `operation`
- **Waits on:** `b2da211a7`

- **What:** Turn the pause on in the parents' Stripe portal: add the pause (1, 2 and 3
  months) to the code-owned portal configuration and bump its version, on a small branch.
- **Why:** Once it is on, the portal offers Pause plan to every subscription, so
  production's subscriptions have to be flexible first and the released code has to be
  handling a paused subscription already.
- **Kind:** `follow-up`
- **Waits on:** `7b17ed290`
