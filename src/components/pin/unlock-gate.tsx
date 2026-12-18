"use client";

import { useState } from "react";
import { Lock } from "lucide-react";
import { ROUTES } from "@/lib/constants/routes";
import {
  RETURN_PARAM,
  completeAuthStep,
  resolveReturnTarget,
} from "@/lib/navigation/return-target";
import { usePinIsSet } from "@/services/pin/pin.queries";
import { PinUnlockFlow } from "./pin-unlock-flow";

/**
 * The parent lock gate (`/parent/unlock`). A locked customer is redirected here
 * by the proxy from any non-exempt route. The create/enter/forgot UI lives in
 * `PinUnlockFlow`; this wrapper resolves the post-unlock destination and, on
 * success, does a full-page navigation so the proxy re-runs and sees the fresh
 * unlock cookie. (The Add Gamer dialog reuses `PinUnlockFlow` with an in-place
 * swap instead of a navigation.)
 */
export function UnlockGate({ initialPinIsSet }: { initialPinIsSet?: boolean }) {
  const { data: pinIsSet } = usePinIsSet(initialPinIsSet);

  // Read the return target from the URL once, in a lazy state initializer
  // (window.location, not useSearchParams, to avoid forcing a Suspense
  // boundary — same approach as reset-password-form). It is the raw, localized
  // page the parent was on, query included (a shop trial's `?date=`), so they
  // return to the page they left. Reading it as a return target is also the
  // loop guard: no auth step is ever one, so a target naming this gate falls
  // back to the dashboard rather than navigating straight back here. The
  // initializer is SSR-guarded; the target is read only in the post-unlock
  // navigation, never in rendered markup, so the server's null and the
  // client's resolved value can't mismatch.
  const [target] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return resolveReturnTarget(
      new URLSearchParams(window.location.search).get(RETURN_PARAM),
    );
  });

  // Normally `pinIsSet` is seeded server-side, so this never shows. It only
  // appears in the degraded path where the server prefetch came back undefined
  // and the client query is still in flight.
  if (pinIsSet === undefined) {
    return <UnlockSkeleton />;
  }

  return (
    <PinUnlockFlow
      pinIsSet={pinIsSet}
      onUnlocked={() => completeAuthStep(target, ROUTES.customer.dashboard)}
    />
  );
}

/** Placeholder while `pin_is_set` resolves — no interactive elements, so the
 *  real pad simply appears in its final place (no-layout-shift rule). */
function UnlockSkeleton() {
  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-8" aria-hidden="true">
      <Lock className="h-10 w-10 text-muted-foreground" />
      <div className="flex gap-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <span key={i} className="h-14 w-12 rounded-lg border-2 border-border" />
        ))}
      </div>
      <div className="grid grid-cols-3 place-items-center gap-4">
        {Array.from({ length: 12 }).map((_, i) => (
          <div key={i} className="h-16 w-16 animate-pulse rounded-full bg-lifted" />
        ))}
      </div>
    </div>
  );
}
