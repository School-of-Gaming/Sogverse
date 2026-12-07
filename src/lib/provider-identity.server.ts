import "server-only";

import type { SupabaseClient, UserIdentity } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

/**
 * What a sign-in provider (Google, or any later one) tells us about the
 * person, read off the auth user's identities and metadata.
 */

/**
 * Whether a provider vouched for `email`: any identity other than `email`
 * whose `identity_data` reports that same address verified, compared
 * case-insensitively. An `email` identity is GoTrue's record of a password
 * sign-up, which proves nothing about the mailbox, since confirmations are off.
 */
export function hasProviderVerifiedAddress(
  identities: readonly UserIdentity[] | undefined,
  email: string,
): boolean {
  const wanted = email.toLowerCase();
  return (identities ?? []).some((identity) => {
    if (identity.provider === "email") return false;
    const identityData: Record<string, unknown> = identity.identity_data ?? {};
    return (
      identityData.email_verified === true &&
      typeof identityData.email === "string" &&
      identityData.email.toLowerCase() === wanted
    );
  });
}

/**
 * The three writes a provider-proven address earns an unverified account:
 * every other session revoked, the password forfeited, and the verification
 * stamp. Called with the session the sign-in just minted, on its own client,
 * and the caller's service-role client for the two writes no session may make.
 *
 * The password goes because it may be a squatter's: revoking their sessions
 * alone would let them sign straight back in with it. It is set to NULL, not
 * rotated — the account holds no password, exactly like one created through a
 * provider — and the owner who wants one sets it with the reset email.
 *
 * **No failure blocks the sign-in**, only logs: the person signing in has
 * proven the address either way, so refusing them would lock the owner out of
 * their own account while leaving a squatter's session and password exactly
 * where they were. The stamp is what stops the next provider sign-in from
 * running the claim again, so it is written last and only when the revoke
 * and the forfeit both succeeded: a failure of either leaves the account
 * unverified, and the next provider sign-in retries the whole claim.
 */
export async function claimAddressProvenByProvider(
  supabase: { auth: Pick<SupabaseClient<Database>["auth"], "signOut"> },
  admin: Pick<SupabaseClient<Database>, "rpc" | "from">,
  userId: string,
): Promise<void> {
  // The session's own client, not the Admin API: GoTrue identifies whose
  // other sessions to end from the access token itself.
  const { error: revokeError } = await supabase.auth.signOut({ scope: "others" });
  if (revokeError) {
    console.error(
      `[provider-identity] could not revoke other sessions for ${userId}`,
      revokeError,
    );
    return;
  }

  // Both remaining writes are service role only: the password lives in the
  // auth schema, and email_verified_at has no authenticated UPDATE grant.
  const { error: forfeitError } = await admin.rpc("forfeit_password", {
    p_user_id: userId,
  });
  if (forfeitError) {
    console.error(
      `[provider-identity] could not forfeit the password for ${userId}`,
      forfeitError,
    );
    return;
  }

  const { error: stampError } = await admin
    .from("profiles")
    .update({ email_verified_at: new Date().toISOString() })
    .eq("id", userId);
  if (stampError) {
    console.error(
      `[provider-identity] could not record the provider-verified address for ${userId}`,
      stampError,
    );
  }
}

function stringField(metadata: Record<string, unknown>, key: string): string {
  const value = metadata[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The person's name as the provider gave it, for prefilling a form: the given
 * and family names when the provider sent them, else the full name split at
 * its last space. Every value stays editable, and what is submitted is
 * validated on its own.
 */
export function namesFromProviderMetadata(
  metadata: Record<string, unknown> | undefined,
): { firstName: string; lastName: string } {
  if (!metadata) return { firstName: "", lastName: "" };

  const given = stringField(metadata, "given_name");
  const family = stringField(metadata, "family_name");
  if (given || family) return { firstName: given, lastName: family };

  const full =
    stringField(metadata, "full_name") || stringField(metadata, "name");
  const split = full.lastIndexOf(" ");
  if (split === -1) return { firstName: full, lastName: "" };
  return {
    firstName: full.slice(0, split).trim(),
    lastName: full.slice(split + 1).trim(),
  };
}
