"use client";

import { useState } from "react";
import { ROLE_POST_LOGIN_PATHS, type UserRole } from "@/lib/constants/roles";
import { completeAuthStep, signInTarget } from "@/lib/navigation/return-target";

/**
 * The navigation that ends a sign-in form (e.g. a visitor opens a gated page →
 * login or register → that page).
 *
 * **The target is passed in, already resolved, not read here.** Reading it
 * with `useSearchParams()` would make every auth form a search-params
 * consumer, and in the App Router that forces the form under a `<Suspense>`
 * boundary whose *fallback* is what the server prerenders — so the page
 * shipped a grey placeholder and only built the real form after hydration. A
 * sign-in page reads it server-side from its own `searchParams` with
 * `readReturnTarget()` and hands it down, which costs one prop and buys a fully
 * server-rendered form; the provider sign-up page hands down the one its signed
 * pending sign-up cookie carries, which the callback read the same way.
 *
 * Returns:
 * - `status`: a user-facing message like "Redirecting..." (or null)
 * - `completeSignIn`: call this once the account is signed in, with its role
 */
export function useAuthRedirect(resolvedTarget: string | null) {
  const [status, setStatus] = useState<string | null>(null);

  const completeSignIn = (role: UserRole) => {
    const destination = signInTarget(resolvedTarget, role);
    if (destination) {
      setStatus("Redirecting...");
    }
    completeAuthStep(destination, ROLE_POST_LOGIN_PATHS[role]);
  };

  return { status, completeSignIn };
}
