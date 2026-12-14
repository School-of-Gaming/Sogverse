import "server-only";

import type { AppSupabaseClient } from "@/types";
import { myEnrollmentSubscriptionStates } from "@/services/enrollments/enrollments.contracts";
import type { BillingAccount } from "./billing.service";

/**
 * Server-side reads that answer one question: **which Stripe customers belong
 * to this parent?**
 *
 * Every function here goes through the caller's own RLS-scoped client, never
 * the service-role admin client. The two policies that apply — a customer may
 * read their own `customer_profiles` row and their own `family_subscriptions`
 * rows — make Postgres the access gate, so the answer is scoped even before the
 * explicit `customer_id` filters below. That matters most for the authorization
 * helpers: they decide whether a caller-supplied identifier may be turned into
 * a billing-portal session, and a portal session opened for someone else's
 * customer is a full billing-data leak.
 *
 * A parent normally owns exactly one Stripe customer. Parents migrated from the
 * old platform can own several, because it created a customer record per
 * enrolment; Stripe can neither move a subscription between customers nor merge
 * them, so those families stay split. Only customers whose subscriptions have
 * been adopted into `family_subscriptions` are visible here — a legacy
 * subscription that was never adopted stays unknown until its child is
 * enrolled.
 */

/**
 * The parent's Stripe customers, each with the subscriptions billed to it.
 *
 * The set is the distinct `stripe_customer_id` values across their
 * `family_subscriptions` rows, plus the one bound to their customer profile.
 * The profile's customer comes first (it is the one checkout and the
 * get-or-create path use) and can legitimately carry no subscriptions — it
 * still holds their saved cards and invoice history.
 *
 * `[]` means the parent genuinely has no Stripe customer, and the dashboard
 * drops its billing section for it. So any failure — no signed-in user, either
 * read erroring — throws rather than returning `[]`: the caller has to be able
 * to tell "no account" from "could not read", because a parent who has an
 * account must not lose the way to it over one failed read.
 */
export async function resolveBillingAccountsViaRls(
  supabase: AppSupabaseClient,
): Promise<BillingAccount[]> {
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims.sub;
  if (!userId) {
    throw new Error("resolveBillingAccountsViaRls: no signed-in user");
  }

  const [
    { data: profile, error: profileError },
    { data: subs, error },
  ] = await Promise.all([
    supabase
      .from("customer_profiles")
      .select("stripe_customer_id")
      .eq("user_id", userId)
      .maybeSingle(),
    // `!inner` on every embed mirrors the schema (`seat_id`, the seat's
    // enrollment and the enrollment's participant and product are NOT-NULL
    // FKs), so the inferred row treats them as non-null. Ordered so the button order is stable across renders.
    //
    // The translation embed names its columns rather than taking `*`: these
    // rows are serialized into the dashboard's RSC payload for every parent,
    // and all the label needs is the locale and the club's name — `*` would
    // ship each product's `long_description` body along with it.
    supabase
      .from("family_subscriptions")
      .select(
        `
          stripe_customer_id, ended_at,
          seat:seats!inner(
            enrollment:enrollments!seats_enrollment_fkey!inner(
              participant:profiles!enrollments_participant_id_fkey!inner(first_name),
              product:products!inner(product_translations(locale, name))
            )
          )
        `,
      )
      .eq("customer_id", userId)
      .order("created_at", { ascending: true }),
  ]);

  if (error) throw error;
  // Fatal too, though the subscriptions alone would still produce buttons: the
  // profile-bound customer is the one that carries a migrated family's saved
  // cards and invoice history and often no subscription at all, so a list
  // without it is wrong — and for a parent with no subscriptions it would be
  // `[]`, which hides the billing section outright.
  if (profileError) throw profileError;

  const accounts = new Map<string, BillingAccount>();
  if (profile?.stripe_customer_id) {
    accounts.set(profile.stripe_customer_id, {
      stripeCustomerId: profile.stripe_customer_id,
      covers: [],
    });
  }

  for (const row of subs) {
    let account = accounts.get(row.stripe_customer_id);
    if (!account) {
      account = { stripeCustomerId: row.stripe_customer_id, covers: [] };
      accounts.set(row.stripe_customer_id, account);
    }
    // A subscription that ended with its seat covers nobody now; its customer
    // stays, because its invoices and cards are still the family's to manage.
    if (row.ended_at !== null) continue;
    account.covers.push({
      participantFirstName: row.seat.enrollment.participant.first_name,
      productTranslations: row.seat.enrollment.product.product_translations,
    });
  }

  return [...accounts.values()];
}

/**
 * The Stripe customer billing one of the caller's seats, or `null` when the
 * seat is not theirs or carries no subscription.
 *
 * This IS the authorization for the payment-problem badge's request: the id
 * arrives from the browser, and RLS plus the explicit `customer_id` filter are
 * what stop it naming another family's enrolment. `null` must be answered with
 * a refusal, never with a fallback to the caller's own customer — the badge
 * promised a specific failing subscription, and silently opening a different
 * portal is the exact confusion this whole feature exists to remove.
 */
export async function resolveSeatStripeCustomerId(
  supabase: AppSupabaseClient,
  userId: string,
  seatId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("family_subscriptions")
    .select("stripe_customer_id")
    .eq("seat_id", seatId)
    .eq("customer_id", userId)
    .maybeSingle();

  if (error) throw error;
  return data?.stripe_customer_id ?? null;
}

/**
 * Whether the caller's seat is paused past its planned resume: Stripe keeps
 * the subscription paused until the resumption invoice is paid, and that
 * invoice — not a card — is what the payment-problem badge then means. Asked
 * of `get_my_enrollment_subscription_states`, which decides it on the
 * database's clock and answers only about the caller's own seats, so a seat
 * that is not theirs reads as not overdue. Called after the seat's ownership
 * has been proved, never instead of it.
 */
export async function seatPauseIsOverdue(
  supabase: AppSupabaseClient,
  seatId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc(
    "get_my_enrollment_subscription_states",
  );
  if (error) throw error;
  const state = myEnrollmentSubscriptionStates
    .parse(data)
    .find((row) => row.seat_id === seatId);
  return state !== undefined && state.paused && state.payment_problem;
}

/**
 * Whether a Stripe customer id is one of the caller's own — their profile's
 * bound customer, or one carrying a subscription they pay for.
 *
 * The billing card's per-customer buttons send an id the browser was given, so
 * this is the check that keeps a tampered id from opening another family's
 * portal.
 *
 * Both reads propagate their errors rather than resolving to `false`. "We could
 * not check" is not "not yours": answering `false` turns a database blip into a
 * 404 telling the parent an account we just rendered a button for isn't theirs,
 * and it does so most readily for the profile-bound customer, whose ownership
 * rests on the profile read alone. Throwing keeps the refusal honest — the
 * caller reports a retryable failure instead of a wrong verdict.
 */
export async function ownsStripeCustomer(
  supabase: AppSupabaseClient,
  userId: string,
  stripeCustomerId: string,
): Promise<boolean> {
  const [
    { data: profile, error: profileError },
    { data: subscription, error },
  ] = await Promise.all([
    supabase
      .from("customer_profiles")
      .select("stripe_customer_id")
      .eq("user_id", userId)
      .maybeSingle(),
    supabase
      .from("family_subscriptions")
      .select("id")
      .eq("customer_id", userId)
      .eq("stripe_customer_id", stripeCustomerId)
      .limit(1)
      .maybeSingle(),
  ]);

  if (error) throw error;
  if (profileError) throw profileError;
  return profile?.stripe_customer_id === stripeCustomerId || subscription !== null;
}
