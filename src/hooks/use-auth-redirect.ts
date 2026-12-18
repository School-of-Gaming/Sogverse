"use client";

import { useState } from "react";
import { ROLE_POST_LOGIN_PATHS, type UserRole } from "@/lib/constants/roles";
import {
  completeAuthStep,
  resolveReturnTarget,
  signInTarget,
} from "@/lib/navigation/return-target";

/**
 * The return target of a sign-in form, and the navigation that ends it
 * (e.g. a visitor opens a gated page → login or register → that page).
 *
 * **The target is passed in, not read here.** Reading it with
 * `useSearchParams()` would make every auth form a search-params consumer, and
 * in the App Router that forces the form under a `<Suspense>` boundary whose
 * *fallback* is what the server prerenders — so the page shipped a grey
 * placeholder and only built the real form after hydration. The pages read the
 * param server-side from their own `searchParams` and hand it down, which costs
 * one prop and buys a fully server-rendered form. What is handed in is a
 * prop like any other caller-supplied value, so it is resolved here again.
 *
 * Returns:
 * - `target`: the page to return to, resolved, or null
 * - `status`: a user-facing message like "Redirecting..." (or null)
 * - `completeSignIn`: call this once the account is signed in, with its role
 */
export function useAuthRedirect(redirect: string | null) {
  const [status, setStatus] = useState<string | null>(null);

  const target = resolveReturnTarget(redirect);

  const completeSignIn = (role: UserRole) => {
    const destination = signInTarget(target, role);
    if (destination) {
      setStatus("Redirecting...");
    }
    completeAuthStep(destination, ROLE_POST_LOGIN_PATHS[role]);
  };

  return { target, status, completeSignIn };
}
