import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { readPendingSignUp, type PendingSignUp } from "@/lib/pending-sign-up";

/**
 * What the sign-up page and its submit route both need to know about a
 * pending sign-up before anything is shown or created: whether the cookie
 * still names an auth row an account may be built on, and what that row says.
 *
 * Read with the service role, because no session exists (the callback signed
 * it out) and `auth.users` is readable by no API role.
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
  | { kind: "expired" }
  /** The auth user already has a profile: the account was made meanwhile. */
  | { kind: "exists" }
  /** The row was not clean, and has been deleted. */
  | { kind: "retry" }
  /** The row's address is not the one the provider vouched for. */
  | { kind: "refused" };

/** The columns of `auth_user_sign_up_state` the cleanliness rule reads. */
interface SignUpRowState {
  email: string | null;
  has_password: boolean;
  identity_providers: string[];
}

/**
 * Whether an auth row with no profile may become an account: an address, no
 * password, and exactly one identity, a provider's rather than `email`.
 *
 * Anything else may be a squatter's: someone signs up directly against GoTrue
 * with the victim's address and a password, and GoTrue then links the
 * victim's provider identity into that row when they press the button.
 */
export function isCleanSignUpRow(state: SignUpRowState): boolean {
  return (
    Boolean(state.email) &&
    !state.has_password &&
    state.identity_providers.length === 1 &&
    state.identity_providers[0] !== "email"
  );
}

/**
 * The pending sign-up a cookie value carries, checked against the auth row it
 * names, at `nowMs` (now, unless a caller says otherwise).
 *
 * **A row that is not clean is deleted here**, so whoever reaches this first
 * (the page, or a submit from a page loaded earlier) removes it, and the next
 * press of the provider's button starts clean. A row that has gained a
 * profile is never deleted: it is somebody's account.
 *
 * **The address must be the one the provider gave.** GoTrue copies it from the
 * identity when it creates the row, so a difference means the row's address
 * was changed afterwards, on a session somebody minted for themselves, to
 * open an account on an address the provider never vouched for.
 *
 * Throws when a read fails: nothing can be decided from a row that could not
 * be read.
 */
export async function resolvePendingSignUp(
  cookieValue: string | null | undefined,
  nowMs: number = Date.now(),
): Promise<PendingSignUpState> {
  const pending = await readPendingSignUp(cookieValue, nowMs);
  if (!pending) return { kind: "expired" };

  const admin = createAdminClient();
  const userId = pending.authUserId;

  const { data: rows, error: stateError } = await admin.rpc(
    "auth_user_sign_up_state",
    { p_user_id: userId },
  );
  if (stateError) throw stateError;

  const state = rows.at(0);
  if (!state) return { kind: "expired" };
  if (state.has_profile) return { kind: "exists" };

  if (!isCleanSignUpRow(state)) {
    const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
    if (deleteError) {
      // The row stays as it was, so the next look at it deletes it.
      console.error(
        `[pending-sign-up] could not delete the unusable auth user ${userId}`,
        deleteError,
      );
    }
    return { kind: "retry" };
  }

  const { data: found, error: userError } =
    await admin.auth.admin.getUserById(userId);
  if (userError) {
    // Deleted between the two reads: the same as never having found it.
    if (userError.status === 404) return { kind: "expired" };
    throw userError;
  }

  const [provider] = state.identity_providers;
  const identityData: Record<string, unknown> =
    found.user.identities?.find((identity) => identity.provider === provider)
      ?.identity_data ?? {};
  const providerEmail = identityData.email;
  if (
    typeof providerEmail !== "string" ||
    providerEmail.toLowerCase() !== state.email.toLowerCase()
  ) {
    return { kind: "refused" };
  }

  return {
    kind: "ready",
    pending,
    email: state.email,
    userMetadata: found.user.user_metadata,
  };
}
