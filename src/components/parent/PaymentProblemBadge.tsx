"use client";

import { useState } from "react";
import { AlertTriangle, CreditCard, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { SessionAudience } from "@/types";
import { cn } from "@/lib/cn";
import { BillingService } from "@/services/billing/billing.service";
import { BADGE_FRAME } from "@/components/ui/card-corner-badge";

/**
 * Circular corner alert that straddles the top-right corner of a session card
 * when the gamer's club subscription has a payment problem (declined or expired
 * card → Stripe `past_due`).
 *
 * Same badge, same corner, for both audiences — only the behaviour differs:
 *
 * - **Parent** (`audience="customer"`): a clickable button. Credit-card icon
 *   (plus an alert icon on prominent cards via `showAlert`), and clicking opens
 *   Stripe's Customer Portal so they can fix the card on file.
 *
 *   It opens the portal *for this seat*, not for the parent generally.
 *   That matters because a parent migrated from the old platform can own
 *   several Stripe customers, and a portal session covers exactly one: routed
 *   by parent, the badge would announce a payment problem and then open a page
 *   where the failing subscription isn't listed, so they'd update a card that
 *   wasn't failing and the real one would go on to involuntary cancellation.
 *   The route resolves the seat's own customer, and — since the badge
 *   only ever renders for a failing card — lands them straight on Stripe's
 *   card-update form. A caller may intercept that click with `onOpenPortal`,
 *   the same shape `JoinVoiceButton` uses for its own navigation: a fixture page
 *   passes a no-op and gets a badge that looks exactly like the real one and
 *   opens nothing.
 * - **Gamer** (`audience="gamer"`): informational only. Billing is the parent's
 *   job, so the gamer never sees money — just the alert icon and a tooltip
 *   telling them to ask a parent. Rendered as a non-interactive element: no
 *   credit card, no click, no-op.
 *
 * Positioned `-top-2 -right-2` so it sits *on* the corner, half hanging off the
 * edge. The parent must provide a `relative` ancestor that does NOT clip
 * overflow — a `Card` with `overflow-hidden` would cut the badge in half, so
 * wrap such a card in a plain `relative` shell and render this as its sibling.
 * Because it lives over the corner (not in the body), it never reflows card
 * content — satisfies the "rendered content must not move" rule.
 *
 * The parent variant reuses the committing-state pattern from
 * `ManageBillingCard`: a local `opening` flag set synchronously before the
 * fetch and held through the full-page navigation to Stripe, so a fast
 * double-click can't open two portal sessions. The full-page
 * `window.location.href` (not `router.push`) is deliberate — we're leaving the
 * app for an external origin. See CLAUDE.md "Loading & Disabled State" and
 * "Auth Architecture".
 */

// Shared corner geometry (`BADGE_FRAME`) + this badge's own severity fill. The
// solid `destructive` fill reads as "problem"; the ring in the page colour
// makes it a cut-out sitting on top of the corner rather than painted inside.
const BADGE_BASE = cn(
  BADGE_FRAME,
  "bg-destructive text-destructive-foreground",
);

export function PaymentProblemBadge({
  /**
   * The seat whose subscription is failing. Sent to the portal route so it
   * opens the Stripe customer that actually owns this subscription. The
   * gamer variant never uses it — billing is the parent's job — but it's
   * required so a card can't render the parent variant without one.
   */
  seatId,
  /** Whose dashboard this renders on. Drives interactivity + icon. */
  audience = "customer",
  /** Parent only: show an alert icon next to the card icon (prominent cards). */
  showAlert = false,
  /**
   * Parent only: the problem is a paused club whose restart payment did not
   * go through, rather than a failing card on a running one. Changes only the
   * words: the portal session the route opens already lands on what is owed.
   */
  paused = false,
  /**
   * Handle the click instead of opening a portal session. When present the
   * badge calls it and does nothing else — no fetch, no committing state, no
   * navigation — which is how a fixture-driven preview renders the real badge
   * without a real POST behind it. Mirrors `JoinVoiceButton`'s `onJoinClick`.
   */
  onOpenPortal,
  className,
}: {
  seatId: string;
  audience?: SessionAudience;
  showAlert?: boolean;
  paused?: boolean;
  onOpenPortal?: () => void;
  className?: string;
}) {
  const t = useTranslations("parent.billing.alert");
  const [opening, setOpening] = useState(false);

  // Gamer: no money, nothing to click. Just the alert icon + a "tell a parent"
  // tooltip, on a non-interactive element (role="img", not a button).
  if (audience === "gamer") {
    return (
      <div
        role="img"
        aria-label={t("gamerTooltip")}
        title={t("gamerTooltip")}
        className={cn(BADGE_BASE, "w-7 cursor-default", className)}
      >
        <AlertTriangle className="h-4 w-4 shrink-0" />
      </div>
    );
  }

  const label = t(paused ? "pausedTooltip" : "tooltip");

  const handleClick = async () => {
    if (opening) return;
    // An intercepting caller owns the outcome entirely, so nothing here spins:
    // the committing flag exists to cover a navigation this branch never makes.
    if (onOpenPortal) {
      onOpenPortal();
      return;
    }
    setOpening(true);
    try {
      const url = await new BillingService().createPortalSession({
        seatId,
      });
      // Leave `opening` set — the document unloads on navigation.
      window.location.href = url;
    } catch {
      setOpening(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={opening}
      title={label}
      aria-label={label}
      className={cn(
        BADGE_BASE,
        showAlert ? "gap-1 px-2" : "w-7",
        // The hover shade waits on the Button adoption's hover ruling, like
        // the button's own; it is the last alpha step on a status colour.
        "transition-colors hover:bg-destructive/90 focus:outline-none focus:ring-2 focus:ring-destructive focus:ring-offset-2",
        "disabled:opacity-70",
        className,
      )}
    >
      {opening ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <>
          <CreditCard className="h-4 w-4 shrink-0" />
          {showAlert && <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" />}
        </>
      )}
    </button>
  );
}
