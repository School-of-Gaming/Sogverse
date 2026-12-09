import "server-only";

import {
  AuthApiError,
  type AdminUserAttributes,
  type User,
  type UserResponse,
} from "@supabase/supabase-js";

import {
  authUserHoldingEmail,
  deletedLeftoverAuthUser,
} from "@/lib/auth-rows.contracts";
import type { createAdminClient } from "@/lib/supabase/admin";

type ServiceRoleClient = ReturnType<typeof createAdminClient>;

/** The part of the service-role client the leftover-replacing writes use. */
type AdminClient = {
  rpc: ServiceRoleClient["rpc"];
  auth: {
    admin: Pick<ServiceRoleClient["auth"]["admin"], "createUser" | "updateUserById">;
  };
};

/**
 * Whether GoTrue refused a create or an address change because the address
 * already belongs to another account.
 *
 * Read the machine-readable code first — `email_exists` is what current GoTrue
 * sends — and fall back to the message, because the code is a relatively recent
 * addition and an older deployment (or a proxy that drops it) still says the
 * same thing in prose. Getting this wrong costs a generic failure where a
 * specific refusal was due, not a security property: GoTrue has refused the
 * write either way.
 */
export function isEmailAlreadyRegistered(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("code" in error && error.code === "email_exists") return true;
  return (
    "message" in error &&
    typeof error.message === "string" &&
    /already( been)? registered/i.test(error.message)
  );
}

/**
 * The addresses an auth user's identities answer to — the half of an address
 * change that sign-in actually reads.
 *
 * `auth.identities.email` is a generated column over `identity_data->>'email'`,
 * so it is the one place a move can land on `auth.users` and still leave
 * sign-in on the old address. Read it off a **fresh** `getUserById`, never off
 * an `updateUserById` response: that payload carries the identities as they
 * were before the write, so checking it there reports a failure on every
 * successful move.
 *
 * `identity_data` is loosely typed by the SDK, so it is read defensively rather
 * than asserted onto a shape.
 */
export function identityEmails(user: User): string[] {
  return (user.identities ?? [])
    .map((identity) => identity.identity_data?.["email"])
    .filter((email): email is string => typeof email === "string");
}

/** Whether a fresh auth read shows an identity on `email`, compared caselessly. */
export function identitiesHoldEmail(user: User, email: string): boolean {
  const wanted = email.toLowerCase();
  return identityEmails(user).some((held) => held.toLowerCase() === wanted);
}

/**
 * Delete the auth user holding `email` if it has no profile — a leftover of a
 * sign-up that never became an account. Answers whether it did, so the caller
 * retries only when the address was freed. The check and the delete are one
 * locked step in the database, so an account created on the row meanwhile is
 * kept.
 */
async function deleteLeftoverHolding(
  admin: AdminClient,
  email: string,
): Promise<boolean> {
  const { data, error } = await admin.rpc("delete_leftover_auth_user", {
    p_email: email,
  });
  if (error) throw error;
  const leftoverId = deletedLeftoverAuthUser.parse(data);
  if (leftoverId === null) return false;
  console.warn(
    `[auth-email] deleted leftover auth user ${leftoverId}, which held an address another write needed`,
  );
  return true;
}

/** The id of the auth user holding `email`, profile or not, or null. */
async function authUserHolding(
  admin: AdminClient,
  email: string,
): Promise<string | null> {
  const { data, error } = await admin.rpc("auth_user_for_email", {
    p_email: email,
  });
  if (error) throw error;
  return authUserHoldingEmail.parse(data);
}

/**
 * Run a GoTrue write that sets `email`, freeing the address from a leftover
 * and reporting it as taken when another auth user holds it.
 *
 * **GoTrue's error is not trusted to say whether the address is taken.** Its
 * own duplicate check can miss a holder — an auth user signed in only through a
 * provider is one it has missed — and the unique index on the address then
 * refuses the write with a generic server error. So any failure of the write
 * is followed by asking the database: a profile-less holder is deleted and the
 * write tried once more; an auth user that is somebody else still holding the
 * address turns the failure into the `email_exists` refusal that
 * {@link isEmailAlreadyRegistered} recognises, whatever GoTrue said; and with
 * no other holder, GoTrue's error is returned as it came.
 */
async function writeFreeingAddress(
  admin: AdminClient,
  email: string | undefined,
  writingUserId: string | null,
  write: () => Promise<UserResponse>,
): Promise<UserResponse> {
  const first = await write();
  if (first.error === null || email === undefined) return first;
  if (await deleteLeftoverHolding(admin, email)) return write();
  if (isEmailAlreadyRegistered(first.error)) return first;

  const holder = await authUserHolding(admin, email);
  if (holder === null || holder === writingUserId) return first;
  console.warn(
    `[auth-email] GoTrue failed a write to an address auth user ${holder} holds (code ${first.error.code ?? "none"}, status ${first.error.status ?? "none"}: ${first.error.message}); reporting the address as taken`,
  );
  return {
    data: { user: null },
    error: new AuthApiError(
      "A user with this email address has already been registered",
      422,
      "email_exists",
    ),
  };
}

/**
 * `admin.auth.admin.createUser`, but an address held only by a **leftover** —
 * an auth user with no profile, which is a sign-in that never became an
 * account — does not refuse it: the leftover is deleted and the create is tried
 * once more. An address held by an account refuses as already registered,
 * whether or not GoTrue's own error said so.
 *
 * **The leftover is deleted, never adopted.** Setting a password on it, or
 * creating the profile on it, would hand whatever identity it carries — a
 * provider sign-in by somebody else who typed this address — to the account
 * being created. A fresh row carries only what this create gives it.
 *
 * Throws when the delete or the lookup of the holder fails: that is no refusal
 * the caller can phrase for a person, and answering "already registered" then
 * would be untrue.
 */
export async function createAuthUserReplacingLeftover(
  admin: AdminClient,
  attributes: AdminUserAttributes,
): Promise<UserResponse> {
  return writeFreeingAddress(admin, attributes.email, null, () =>
    admin.auth.admin.createUser(attributes),
  );
}

/**
 * `admin.auth.admin.updateUserById` for an address change, on the same terms
 * as {@link createAuthUserReplacingLeftover}: when the new address is held by a
 * leftover auth user with no profile, that row is deleted and the update tried
 * once more — never adopted, never merged. An address held by another account
 * refuses as already registered, whether or not GoTrue's own error said so.
 */
export async function updateAuthUserReplacingLeftover(
  admin: AdminClient,
  userId: string,
  attributes: AdminUserAttributes,
): Promise<UserResponse> {
  return writeFreeingAddress(admin, attributes.email, userId, () =>
    admin.auth.admin.updateUserById(userId, attributes),
  );
}
