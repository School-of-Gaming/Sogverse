/**
 * Moves every subscription on a Stripe account that has not ended onto
 * Stripe's flexible billing mode — the mode every subscription Sogverse
 * creates is in, and the one the app's subscription reads are written for.
 *
 * **Against production, run only at the owner's instruction.** `--apply` writes
 * to whichever Stripe account the key names, and agents never write to
 * production on their own initiative; staging's test-mode account is the place
 * to try it.
 *
 * Re-runnable, and **report-only unless told otherwise**:
 *
 *   npx tsx scripts/migrate-subscriptions-to-flexible.ts            # report, writes nothing
 *   npx tsx scripts/migrate-subscriptions-to-flexible.ts --apply    # migrates what it reports
 *
 * ## Where the key comes from
 *
 * `.env.local`, parsed here rather than through Next.js — but **only for keys
 * the shell has not already set**. `.env.local` holds the test-mode Stripe key,
 * so a bare invocation is the test run. A live run names its key in the shell
 * first, and a live *write* needs `--live` alongside `--apply`:
 *
 *   $env:STRIPE_SECRET_KEY = "rk_live_..."
 *   npx tsx scripts/migrate-subscriptions-to-flexible.ts
 *   npx tsx scripts/migrate-subscriptions-to-flexible.ts --apply --live
 *
 * A restricted live key needs Subscriptions read for the report, and write as
 * well for `--apply`.
 *
 * ## What it does
 *
 * It lists every subscription that has not ended (everything but `canceled`
 * and `incomplete_expired`) and counts them by billing mode. With `--apply` it
 * migrates each classic one, one at a time, carrying on past a failure, then
 * lists again and reports how many classic subscriptions remain. The migration
 * raises no invoice and takes no charge, and it keeps a subscription's
 * scheduled end and its discounts. Stripe accepts it again on a subscription
 * that is already flexible, so a run cut short is finished by running again.
 * Each migration sends `customer.subscription.updated`, so the app's webhook
 * rewrites that subscription's stored status as it goes.
 *
 * It exits non-zero when any migration failed or any classic subscription
 * remains after `--apply`. It writes nothing but stdout.
 */

import fs from "fs";
import path from "path";

import Stripe from "stripe";

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

/**
 * Load `.env.local` without clobbering the shell: whatever is already exported
 * wins, so pointing the script at the live account is one assignment rather
 * than an edited file. Returns the keys this call supplied.
 */
function loadEnvLocal(): Set<string> {
  const suppliedByFile = new Set<string>();
  const envPath = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return suppliedByFile;
  const envFile = fs.readFileSync(envPath, "utf-8");
  for (const line of envFile.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (key in process.env) continue;
    process.env[key] = trimmed.slice(eqIndex + 1).trim();
    suppliedByFile.add(key);
  }
  return suppliedByFile;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing ${name} — set it in the shell or in .env.local`);
    process.exit(1);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The two statuses of a subscription that has ended for good. */
const ENDED_STATUSES: ReadonlySet<Stripe.Subscription.Status> = new Set([
  "canceled",
  "incomplete_expired",
]);

/** Every subscription on the account that has not ended, paged to the end. */
async function listLiveSubscriptions(
  stripe: Stripe,
): Promise<Stripe.Subscription[]> {
  const subscriptions: Stripe.Subscription[] = [];
  for await (const subscription of stripe.subscriptions.list({
    status: "all",
    limit: 100,
  })) {
    if (!ENDED_STATUSES.has(subscription.status)) {
      subscriptions.push(subscription);
    }
  }
  return subscriptions;
}

function classicOf(
  subscriptions: Stripe.Subscription[],
): Stripe.Subscription[] {
  return subscriptions.filter((sub) => sub.billing_mode.type === "classic");
}

function describe(subscription: Stripe.Subscription): string {
  const customer =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id;
  return `${subscription.id}  ${subscription.status}  ${customer}`;
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !["--apply", "--live"].includes(a));
  if (unknown.length > 0) {
    console.error(`Unknown argument(s): ${unknown.join(", ")}`);
    console.error(
      "Usage: npx tsx scripts/migrate-subscriptions-to-flexible.ts [--apply [--live]]",
    );
    process.exit(1);
  }
  const apply = args.includes("--apply");
  const liveAcknowledged = args.includes("--live");

  const suppliedByEnvFile = loadEnvLocal();
  const stripeKey = requireEnv("STRIPE_SECRET_KEY");
  const keySource = suppliedByEnvFile.has("STRIPE_SECRET_KEY")
    ? ".env.local"
    : "shell";

  // A live key is `sk_live_` / `rk_live_`; anything else is test mode.
  const isLiveKey = /^[a-z]k_live_/.test(stripeKey);

  console.log("");
  console.log(
    `Stripe: ${isLiveKey ? "LIVE MODE" : "test mode"} (${stripeKey.slice(0, 8)}…, from ${keySource})`,
  );
  console.log(
    `Mode:   ${apply ? "APPLY — will migrate subscriptions" : "report only — writes nothing"}`,
  );
  console.log("");

  if (apply && isLiveKey && !liveAcknowledged) {
    console.error(
      "Refusing to write to the LIVE Stripe account without --live.",
    );
    process.exit(1);
  }

  const stripe = new Stripe(stripeKey, {
    // Restated rather than imported: `src/lib/stripe/client.ts` is `server-only`.
    // The SDK types the option to the one version they describe, so the compiler
    // catches this drifting from the app's pin on an SDK upgrade.
    apiVersion: "2026-11-18.endive",
  });

  const live = await listLiveSubscriptions(stripe);
  const classic = classicOf(live);

  console.log(`${live.length} subscription(s) that have not ended:`);
  console.log(`  ${classic.length} classic`);
  console.log(`  ${live.length - classic.length} flexible`);
  console.log("");

  // A migration makes Stripe send the subscription's state to the webhook,
  // which rewrites the stored status. A subscription that is already flexible
  // sends nothing, so one scheduled to end is listed for a check against its
  // `family_subscriptions` row.
  const flexibleEnding = live.filter(
    (sub) => sub.billing_mode.type === "flexible" && sub.cancel_at !== null,
  );
  if (flexibleEnding.length > 0) {
    console.log(
      `Already flexible and scheduled to end (${flexibleEnding.length}) — check each is stored as canceling:`,
    );
    for (const subscription of flexibleEnding) {
      console.log(`  ${describe(subscription)}`);
    }
    console.log("");
  }

  if (classic.length === 0) {
    console.log("Nothing to migrate.");
    return;
  }

  if (!apply) {
    console.log(`Would migrate (${classic.length}):`);
    for (const subscription of classic) {
      console.log(`  ${describe(subscription)}`);
    }
    console.log("");
    console.log("Report only — re-run with --apply to migrate them.");
    return;
  }

  let migrated = 0;
  const failures: { id: string; message: string }[] = [];
  for (const subscription of classic) {
    try {
      await stripe.subscriptions.migrate(subscription.id, {
        billing_mode: { type: "flexible" },
      });
      migrated += 1;
      console.log(`migrated ${describe(subscription)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({ id: subscription.id, message });
      console.error(`FAILED   ${subscription.id}: ${message}`);
    }
  }
  console.log("");
  console.log(`Migrated ${migrated}, ${failures.length} failure(s).`);

  const remaining = classicOf(await listLiveSubscriptions(stripe));
  console.log(`${remaining.length} classic subscription(s) remain.`);
  for (const subscription of remaining) {
    console.log(`  ${describe(subscription)}`);
  }

  // `process.exitCode` rather than `process.exit()`: forcing an exit while the
  // Stripe HTTP handles are still closing aborts Node with a libuv assertion on
  // Windows, which loses the very status this line exists to set.
  if (failures.length > 0 || remaining.length > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
