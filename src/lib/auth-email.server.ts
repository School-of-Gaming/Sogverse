import "server-only";

import type {
  AdminUserAttributes,
  User,
  UserResponse,
} from "@supabase/supabase-js";

import type { createAdminClient } from "@/lib/supabase/admin";

type ServiceRoleClient = ReturnType<typeof createAdminClient>;

/** The part of the service-role client the leftover-replacing writes use. */
type AdminClient = {
  rpc: ServiceRoleClient["rpc"];
  auth: {
    admin: Pick<
      ServiceRoleClient["auth"]["admin"],
      "createUser" | "updateUserById" | "deleteUser"
    >;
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
 * The profile-less auth user holding `email`, if one does — a leftover of a
 * sign-up that never became an account — or `null` when the address is free or
 * belongs to an account.
 */
async function leftoverAuthUserFor(
  admin: AdminClient,
  email: string,
): Promise<string | null> {
  const { data, error } = await admin.rpc("leftover_auth_user_for_email", {
    p_email: email,
  });
  if (error) throw error;
  return data;
}

/**
 * Delete the leftover auth user holding `email`, if there is one. Answers
 * whether it did, so the caller retries only when the address was freed.
 */
async function deleteLeftoverHolding(
  admin: AdminClient,
  email: string,
): Promise<boolean> {
  const leftoverId = await leftoverAuthUserFor(admin, email);
  if (leftoverId === null) return false;
  const { error } = await admin.auth.admin.deleteUser(leftoverId);
  if (error) throw error;
  console.warn(
    `[auth-email] deleted leftover auth user ${leftoverId}, which held an address another write needed`,
  );
  return true;
}

/**
 * `admin.auth.admin.createUser`, but an address held only by a **leftover** —
 * an auth user with no profile, which is a sign-in that never became an
 * account — does not refuse it: the leftover is deleted and the create is tried
 * once more. An address held by an account still refuses, with GoTrue's own
 * error, exactly as a bare `createUser` would.
 *
 * **The leftover is deleted, never adopted.** Setting a password on it, or
 * creating the profile on it, would hand whatever identity it carries — a
 * provider sign-in by somebody else who typed this address — to the account
 * being created. A fresh row carries only what this create gives it.
 *
 * Throws when the lookup or the delete fails: neither is a refusal the caller
 * can phrase for a person, and answering "already registered" then would be
 * untrue.
 */
export async function createAuthUserReplacingLeftover(
  admin: AdminClient,
  attributes: AdminUserAttributes,
): Promise<UserResponse> {
  const first = await admin.auth.admin.createUser(attributes);
  if (
    first.error === null ||
    attributes.email === undefined ||
    !isEmailAlreadyRegistered(first.error)
  ) {
    return first;
  }
  if (!(await deleteLeftoverHolding(admin, attributes.email))) return first;
  return admin.auth.admin.createUser(attributes);
}

/**
 * `admin.auth.admin.updateUserById` for an address change, on the same terms
 * as {@link createAuthUserReplacingLeftover}: when the new address is held by a
 * leftover auth user with no profile, that row is deleted and the update tried
 * once more — never adopted, never merged. An address held by an account still
 * refuses with GoTrue's own error.
 */
export async function updateAuthUserReplacingLeftover(
  admin: AdminClient,
  userId: string,
  attributes: AdminUserAttributes,
): Promise<UserResponse> {
  const first = await admin.auth.admin.updateUserById(userId, attributes);
  if (
    first.error === null ||
    attributes.email === undefined ||
    !isEmailAlreadyRegistered(first.error)
  ) {
    return first;
  }
  if (!(await deleteLeftoverHolding(admin, attributes.email))) return first;
  return admin.auth.admin.updateUserById(userId, attributes);
}
