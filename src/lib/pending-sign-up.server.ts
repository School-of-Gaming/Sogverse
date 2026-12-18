import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { readPendingSignUp, type PendingSignUp } from "@/lib/pending-sign-up";

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * What the sign-up page and its submit route both need to know about a
 * pending sign-up before anything is shown or created: whether the cookie
 * still names an auth row an account may be built on, and what that row says.
 *
 * Read with the service role, because no session exists (the callback signed
 * it out) and `auth.users` is readable by no API role.
 *
 * Every state that ends the sign-up keeps the return target the cookie
 * carried, when it could be read, so the login page it ends on still leads
 * there.
 */
export type PendingSignUpState =
  /** The row is clean and the account can be created from it. */
  | {
      kind: "ready";
      pending: PendingSignUp;
      /** The auth row's address, which the account is created with. */
      email: string;
      /** The provider's metadata on the auth user, for prefilling the names. */
      userMetadata: Record<string, unknown>;
    }
  /** No usable cookie, or the auth user it names is gone. */
  | { kind: "expired"; redirect: string | null }
  /** The auth user already has a profile: the account was made meanwhile. */
  | { kind: "exists"; redirect: string | null }
  /** The row was not clean, and has been deleted. */
  | { kind: "retry"; redirect: string | null };

/**
 * Delete an auth row a provider sign-up found it cannot build on. The database
 * deletes it only while it has no profile, in one locked step, so an account
 * made on it meanwhile is kept. A failure is logged and swallowed: the row
 * stays as it was, so the next look at it deletes it.
 */
export async function deleteUnusableSignUpRow(
  admin: AdminClient,
  userId: string,
  logPrefix: string,
): Promise<void> {
  const { error } = await admin.rpc("delete_leftover_auth_user_by_id", {
    p_user_id: userId,
  });
  if (error) {
    console.error(`${logPrefix} could not delete the unusable auth user ${userId}`, error);
  }
}

/**
 * The pending sign-up a cookie value carries, checked against the auth row it
 * names, at `nowMs` (now, unless a caller says otherwise).
 *
 * **Only a clean row is built on**, by the database's one rule: an address, no
 * password, and exactly one identity, a provider's rather than `email`, that
 * reports the same address. Anything else may be a squatter's row, or one whose
 * address no longer matches what the provider says.
 *
 * **A row that is not clean is deleted here**, so whoever reaches this first
 * (the page, or a submit from a page loaded earlier) removes it, and the next
 * press of the provider's button starts clean. A row that has gained a
 * profile is never deleted: it is somebody's account.
 *
 * Throws when a read fails: nothing can be decided from a row that could not
 * be read.
 */
export async function resolvePendingSignUp(
  cookieValue: string | null | undefined,
  nowMs: number = Date.now(),
): Promise<PendingSignUpState> {
  const pending = await readPendingSignUp(cookieValue, nowMs);
  if (!pending) return { kind: "expired", redirect: null };
  const { redirect } = pending;

  const admin = createAdminClient();
  const userId = pending.authUserId;

  const { data: rows, error: stateError } = await admin.rpc(
    "auth_user_sign_up_state",
    { p_user_id: userId },
  );
  if (stateError) throw stateError;

  const state = rows.at(0);
  if (!state) return { kind: "expired", redirect };
  if (state.has_profile) return { kind: "exists", redirect };

  if (!state.is_clean) {
    await deleteUnusableSignUpRow(admin, userId, "[pending-sign-up]");
    return { kind: "retry", redirect };
  }

  const { data: found, error: userError } =
    await admin.auth.admin.getUserById(userId);
  if (userError) {
    // Deleted between the two reads: the same as never having found it.
    if (userError.status === 404) return { kind: "expired", redirect };
    throw userError;
  }

  return {
    kind: "ready",
    pending,
    email: state.email,
    userMetadata: found.user.user_metadata,
  };
}
