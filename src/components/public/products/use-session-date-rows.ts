"use client";

import { useState } from "react";
import { useSessionSeatCounts } from "@/services/groups/groups.queries";
import type { SessionSeatCount } from "@/services/groups/groups.contracts";

/** What a failed first read of the bookable dates resolves to, stable across renders. */
const NO_SESSIONS: readonly SessionSeatCount[] = [];

/**
 * The bookable dates the detail page hands the signup panel, with the
 * fail-open latch the page's other first-paint reads carry.
 *
 * **The latch only closes while nothing has arrived.** A first read that fails
 * shows no dates for this mount, so a retry that later succeeds cannot insert
 * the list under a parent already reading the panel. Once a read has answered,
 * a failure is a refetch failing — on window focus, a seat change anywhere on
 * the product, the parent's own booking — and React Query raises the failure
 * count on its first failed attempt while the retries still run. Latching then
 * would throw the dates already on screen away over one network blip; the
 * query keeps its last answer across a failed refetch instead, and the dates
 * stay as they were.
 *
 * `pending` is the page's wait: true only until the first answer or the latch.
 */
export function useSessionDateRows(
  productId: string,
  enabled: boolean,
): { rows: readonly SessionSeatCount[]; pending: boolean } {
  const { data, isPending, failureCount } = useSessionSeatCounts(
    productId,
    enabled,
  );
  const [everFailed, setEverFailed] = useState(false);
  const readFailed = everFailed || (failureCount > 0 && data === undefined);
  if (readFailed && !everFailed) {
    setEverFailed(true);
  }
  return {
    rows: readFailed ? NO_SESSIONS : (data ?? NO_SESSIONS),
    pending: isPending && !readFailed,
  };
}
