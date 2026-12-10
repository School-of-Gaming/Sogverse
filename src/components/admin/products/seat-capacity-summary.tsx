"use client";

import { Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { SeatAvailabilityBar } from "@/components/public/products/seat-availability-bar";

/**
 * Where a capped set of seats stands, for an admin: the same bar the shop
 * shows, or — past the cap — the honest numbers.
 *
 * Over-capacity is a legitimate state: a paid product's cap is soft (anyone
 * who passed the gate and completed Checkout keeps their seat), and an admin
 * may seat past it deliberately. The shared bar clamps at zero because it
 * serves families ("0 remaining" is true of 20/20 and 22/20 alike), so past the
 * cap the overfill line takes its slot instead — same sizing, and held to the
 * bar's height (its text line, gap and track), so crossing the cap in either
 * direction moves nothing on the row or below it.
 *
 * It takes counts rather than a product, so it can sit wherever a cap applies.
 */
export function SeatCapacitySummary({
  taken,
  limit,
  waitlistEnabled,
}: {
  /** Seats held now. */
  taken: number;
  limit: number;
  /** Whether a waiting list opens once the seats are full. */
  waitlistEnabled: boolean;
}) {
  const t = useTranslations("admin.products.seatCapacity");

  if (taken > limit) {
    return (
      <p className="flex min-h-7.5 max-w-sm min-w-56 flex-1 items-center gap-1.5 text-xs font-medium text-warning">
        <Users className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate tabular-nums">
          {t("overfilled", {
            count: taken,
            total: limit,
            over: taken - limit,
          })}
        </span>
      </p>
    );
  }

  return (
    <SeatAvailabilityBar
      seatCount={limit}
      seatsLeft={limit - taken}
      waitlistEnabled={waitlistEnabled}
      className="max-w-sm min-w-56 flex-1"
    />
  );
}
