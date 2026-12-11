// =============================================================================
// BILLING MODE constants
// =============================================================================
//
// This file owns the one question the codebase keeps asking about a product's
// `billing_mode` and kept re-spelling inline: **does anyone pay us for this
// seat?**
//
// The enum has three members and they are not three equal alternatives. `paid`
// is one thing; `free` and `external_contract` are two ways of being the other
// thing, and when the team says "free" out loud it almost always means both of
// them — a genuinely free product AND a municipality club, whose seats are
// invoiced to the municipality off-platform (municipality clubs are currently
// the only consumer of `external_contract`). Naming the set is how that
// colloquial "free" gets a home in the code without the code losing the
// distinction.
//
// **The distinction stays load-bearing.** The two modes buy different purchase
// shapes — `free` takes the `free` shape and `external_contract` takes the
// `external` one, each gated on its own mode — so anywhere the answer differs
// per mode, the exhaustive branch is correct and this set is the wrong tool.
// Reach for it only where the question really is two-versus-paid: whether money
// is involved at all.
//
// Lockstep: the same predicate exists in Postgres as
// `public.is_no_charge(public.billing_mode)`, called by the enrollment
// writers. The two are one rule in two languages —
// widen one and you must widen the other in the same change, or the admin panel
// and the database start disagreeing about where a seat lands.

import type { BillingMode, ProductType } from "@/types";

/**
 * The billing modes under which nobody pays us for a seat: `free`, and
 * `external_contract` (invoiced off-platform).
 *
 * `satisfies readonly BillingMode[]` rather than a hand-written type: a member
 * renamed or removed by a migration stops satisfying the generated union and
 * fails the compiler at the next codegen, which is the drift that matters. A
 * mode *added* to the enum deliberately does not fail here — a new mode is not
 * no-charge until somebody decides it is.
 */
export const NO_CHARGE_BILLING_MODES = [
  "free",
  "external_contract",
] as const satisfies readonly BillingMode[];

/**
 * Whether a seat under this billing mode is one nobody pays us for — the
 * two-versus-paid question, and nothing finer. See the file header for when
 * this is the wrong question to ask.
 *
 * Compared value-by-value rather than by `includes`, so a caller's `BillingMode`
 * needs no cast to be tested against the narrower literal tuple above.
 */
export function isNoChargeBillingMode(mode: BillingMode): boolean {
  return NO_CHARGE_BILLING_MODES.some((noCharge) => noCharge === mode);
}

// =============================================================================
// The subscription-shaped product
// =============================================================================
//
// The other question a billing mode is asked, and the one the mode cannot
// answer alone: it takes the product TYPE too, which is why it lives beside the
// predicate above rather than inside it.
//
// Lockstep: the same predicate exists in Postgres as
// `public.is_subscription_shaped(public.product_type, public.billing_mode)`,
// asked by the admin club-switch RPC of every switch target. The two are one
// rule in two languages — widen one and you must
// widen the other in the same change, or the admin panel and the database start
// disagreeing about which products can be switched between.

/**
 * A product whose active seat cannot exist without a monthly Stripe
 * subscription: a consumer club that charges. Every other shape is either
 * no-charge or paid once, out of band or through Checkout, and an admin action
 * on it leaves no recurring charge unaccounted for.
 *
 * Three decisions ask this one question, deliberately the same one
 * `admin_enroll_participant` refuses on:
 *
 *  - whether the groups panel's add-gamer affordance is offered at all
 *    (`canCompEnroll`),
 *  - whether promoting a never-paid waitlister needs the dialog. A paid camp or
 *    event is *not* subscription-shaped: its payment is a one-off the admin
 *    settles out of band, so the drag is trusted and goes straight through.
 *  - whether a club is a legal target for an admin club switch, which is the
 *    refusal the SQL twin raises.
 */
export function isSubscriptionShaped(
  productType: ProductType,
  billingMode: BillingMode,
): boolean {
  return productType === "consumer_club" && billingMode === "paid";
}

// =============================================================================
// Commitment
// =============================================================================

/**
 * Whether a product under this billing mode is low-commitment, so some of the
 * families booked on a session are expected not to turn up: true for `free`
 * alone, which covers every trial (a trial is always free).
 *
 * Staff surfaces ask it to decide who a session ahead names: on a
 * low-commitment product everybody on its register, because nobody is assumed
 * to be coming; on any other — paid, or an external contract — only the gamers
 * who have said they are not coming, because everybody else is. An external
 * contract is not low-commitment however little the family pays: the seat is
 * paid for, by somebody else.
 *
 * An exhaustive map rather than one comparison, so a mode added to the enum
 * fails the compiler here until somebody decides which side it is on.
 */
const EXPECTS_NO_SHOWS = {
  free: true,
  paid: false,
  external_contract: false,
} as const satisfies Record<BillingMode, boolean>;

export function expectsNoShows(mode: BillingMode): boolean {
  return EXPECTS_NO_SHOWS[mode];
}
