---
name: stripe-webhook-setup
description: Create, re-point or verify the Stripe products webhook endpoint for a feature-branch preview, staging or production, including its signing secret in Vercel — and test checkout locally with stripe listen and the test cards.
---

# The Stripe products webhook across environments

Three Vercel environments → three webhook endpoints. Stripe distinguishes test vs live mode; Vercel distinguishes preview / production. The two axes intersect like this:

| Vercel target | Vercel URL | Stripe mode | Webhook scope |
|---|---|---|---|
| Preview (feature branch) | `sogverse-git-<branch>-kyle-sogs-projects.vercel.app` | test | one endpoint per long-lived branch |
| Preview (`dev` branch → staging) | `sogverse-git-dev-kyle-sogs-projects.vercel.app` | test | one endpoint that sticks for staging |
| Production (`main`) | the production custom domain | **live** | one endpoint, separate signing secret |

The Vercel CLI defaults to no branch scope (env var applies to *all* preview deployments). The Stripe CLI defaults to **test** mode (must pass `--live` for production). Both defaults are intentional here — don't override them without a reason.

The signing secret is `STRIPE_PRODUCTS_WEBHOOK_SECRET` — not `STRIPE_WEBHOOK_SECRET`, a dead name (`docs/architecture/products.md` §Billing has the env-var facts). Adding it to Vercel follows the `env-vars` skill: piped through the CLI, `--sensitive` on preview and production.

The path is always `/api/webhooks/stripe/products`. The events are always:

```
checkout.session.completed
invoice.paid
customer.subscription.updated
customer.subscription.deleted
```

**This list is closed — say no to the reflex to extend it.** One-off checkouts create invoices so that a refund can be issued as a credit note, but nothing in Sogverse reads an invoice or credit-note lifecycle, so no invoice-creation or `credit_note.*` event belongs on any of the endpoints below. The route answers an unhandled event 200, so a speculative subscription only produces noise — `charge.refunded` included, since nothing in Sogverse keeps a copy of a refund: Stripe is the system of record for them. `checkout.session.expired` is off the list for the same reason: an abandoned checkout holds no seat, so the route has nothing to reclaim and no case for it. `invoice.paid` stays for subscriptions; its handler returns early on an invoice with no subscription, so a one-off invoice writes no second payment row. A paused subscription adds nothing either: every pause transition, the resume included, arrives as `customer.subscription.updated`, and the handler reads the pause from Stripe fresh, so `customer.subscription.paused`/`.resumed` and `subscription_schedule.*` stay off.

## Three traps in the commands below

- **Live-mode writes (create/delete) need `--confirm`.** Without it the CLI aborts silently in a non-interactive shell — no error, no endpoint, exit 0.
- `webhook_endpoints create` returns the `whsec_…` **only in the creation response**. It cannot be retrieved afterwards; if it's lost, delete the endpoint and recreate it.
- **An endpoint's API version is fixed when it is created, and one created without `api_version` takes the account default** (`2019-12-03` when last checked, 2026-12-09), a far earlier version than the app is written against. Every create below pins it to the value of `STRIPE_API_VERSION` in `src/lib/stripe/client.ts`. Moving an existing endpoint to another version means creating a new one and deleting the old, with a new signing secret.

Local CLI auth (device key provisioning, live-mode grants) is per-machine setup, not repo procedure — it isn't covered here.

## 1. Preview (feature branch)

Repeat this if a future feature branch needs its own webhook. A feature branch has no preview until one is deployed by hand with `vercel deploy` from its checkout — only `main` and `dev` deploy on push (`git.deploymentEnabled` in `vercel.json`).

```bash
# Test-mode webhook pointing at the branch preview URL
stripe webhook_endpoints create \
  --url "https://sogverse-git-<branch>-kyle-sogs-projects.vercel.app/api/webhooks/stripe/products" \
  --description "products webhook (preview)" \
  -d "api_version=<STRIPE_API_VERSION>" \
  -d "enabled_events[]=checkout.session.completed" \
  -d "enabled_events[]=invoice.paid" \
  -d "enabled_events[]=customer.subscription.updated" \
  -d "enabled_events[]=customer.subscription.deleted"

# Capture the whsec_... from the response, then:
printf '%s' 'whsec_...' | vercel env add STRIPE_PRODUCTS_WEBHOOK_SECRET preview --sensitive

# Trigger a redeploy of the preview so the env var lands (empty commit or dashboard "Redeploy")
```

## 2. Staging (when the branch merges to `dev`)

The `dev` branch's preview URL is stable but a different host than the feature-branch preview, so the existing webhook needs to be re-pointed (or a fresh one created and the old one deleted). Re-pointing is simpler — the signing secret stays the same and Vercel needs no change.

```bash
# Re-aim the existing test-mode endpoint at the staging URL
stripe webhook_endpoints update we_<id-from-step-1> \
  -d "url=https://sogverse-git-dev-kyle-sogs-projects.vercel.app/api/webhooks/stripe/products"
```

If the feature-branch preview also still needs to work (e.g. another PR is open against `dev` and we want both to fire), create a second endpoint instead of updating, and add the new secret to Vercel preview *scoped to that branch*: `vercel env add STRIPE_PRODUCTS_WEBHOOK_SECRET preview <git-branch> --sensitive`. Branch-scoped overrides take precedence over the unscoped preview value.

After the merge, smoke-test against staging: club sub purchase, single-payment camp purchase, waitlist join, refund.

## 3. Production (cut from `dev` to `main`)

Brand new live-mode endpoint, brand new signing secret in Vercel's `production` env. Do **not** reuse the test-mode secret in production.

```bash
# Live-mode webhook against the production domain
stripe webhook_endpoints create --live --confirm \
  --url "https://<prod-domain>/api/webhooks/stripe/products" \
  --description "products webhook (production)" \
  -d "api_version=<STRIPE_API_VERSION>" \
  -d "enabled_events[]=checkout.session.completed" \
  -d "enabled_events[]=invoice.paid" \
  -d "enabled_events[]=customer.subscription.updated" \
  -d "enabled_events[]=customer.subscription.deleted"

# Capture the live whsec_... and store it in Vercel production
printf '%s' 'whsec_...' | vercel env add STRIPE_PRODUCTS_WEBHOOK_SECRET production --sensitive

# Redeploy production so the env var binds. `vercel redeploy` takes --target, not the
# --prod that `vercel deploy` takes: CLI 64.5.0 refused --prod here (2026-12-15).
vercel redeploy <prod-deployment-url> --target production
```

**Verification:** after cut-over, send one real `$0.50`-class purchase through to confirm the live webhook is wired before announcing. When an existing endpoint is being replaced and there is nothing to buy, resend the latest event the old endpoint already delivered to the new endpoint alone (`stripe events resend <evt_id> --webhook-endpoint <new we_id> --live --confirm`), then check that the event's `pending_webhooks` returns to 0 and that production's request log shows Stripe's POST answered 200. An event already processed is answered before any handler runs, so the replay changes nothing; a wrong secret answers 400 instead. That proves the secret and the redeploy, not the pin: a resent event keeps the shape it was created with, so also check that `stripe webhook_endpoints retrieve <new we_id> --live` reports the `api_version` the app pins. Delete the old endpoint only after that.

## Local development

`STRIPE_PRODUCTS_WEBHOOK_SECRET` is not required in `.env.local` for normal local dev. `stripe listen --forward-to localhost:3000/api/webhooks/stripe/products` prints a fresh `whsec_...` per session — paste that into the running process's env or your shell, not into committed-template files. `.env.local.example` documents the variable name only. Do **not** check in any real `whsec_...` value.

Test-mode cards for a local or staging checkout — any future expiry, any 3-digit CVC:

| Scenario | Card number |
|---|---|
| Successful payment | `4242 4242 4242 4242` |
| Requires authentication (3D Secure) | `4000 0025 0000 3155` |
| Declined | `4000 0000 0000 0002` |
| Insufficient funds | `4000 0000 0000 9995` |

The full list is Stripe's testing docs (https://docs.stripe.com/testing).
