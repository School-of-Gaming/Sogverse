import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { parseConsentCookieHeader } from "@/lib/consent";
import { hasProviderVerifiedAddress } from "@/lib/provider-identity.server";
import {
  UTM_FIELDS,
  UTM_QUERY_PARAMS,
  utmFromCookieHeader,
  utmMetadataForConsent,
  type UtmField,
} from "@/lib/utm";
import type { Database } from "@/types/database.types";

/**
 * What the two registration-completion routes — parent and Gedu — share: the
 * account they finish already exists, created by an identity provider (Google)
 * with no name, terms, consents or attribution, and each route supplies the
 * missing part and then marks the account registered.
 */

/**
 * Whether the identity provider that created this account vouched for the
 * address the profile holds (`hasProviderVerifiedAddress`).
 *
 * A failed lookup answers `false` — the account is then mailed a verification
 * link it did not strictly need, which is the safe direction to be wrong in.
 */
export async function isEmailVerifiedByGoogle(
  admin: Pick<SupabaseClient<Database>, "auth">,
  userId: string,
  profileEmail: string,
): Promise<boolean> {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error) {
    console.error("[registration-completion] could not read the auth user", error);
    return false;
  }
  return hasProviderVerifiedAddress(data.user.identities, profileEmail);
}

/**
 * The five `profiles.utm_*` columns a completion may write, each only if present.
 * Named by the query params because the columns are: one vocabulary from the
 * link to the row.
 */
export type UtmProfileColumns = Partial<
  Record<(typeof UTM_QUERY_PARAMS)[UtmField], string>
>;

/**
 * The attribution columns for the account's one and only UTM write, from the
 * attribution cookie this request carried.
 *
 * **Consent-gated exactly as signup metadata is**, through the one exported
 * gate, read off the same `Cookie` header: counsel reads the landing
 * link's UTM parameters as tracking under the marketing purpose, so without a
 * stored marketing grant every key is omitted and the columns stay NULL. The
 * columns are write-once and a provider-created row arrives with them NULL, so
 * this is their first write, not an overwrite.
 */
export function utmProfileColumns(request: Request): UtmProfileColumns {
  const cookieHeader = request.headers.get("cookie");
  const metadata = utmMetadataForConsent(
    parseConsentCookieHeader(cookieHeader),
    utmFromCookieHeader(cookieHeader),
  );
  // The gate omits a key that did not survive, so presence is the test.
  const columns: UtmProfileColumns = {};
  for (const field of UTM_FIELDS) {
    const column = UTM_QUERY_PARAMS[field];
    if (Object.hasOwn(metadata, column)) columns[column] = metadata[column];
  }
  return columns;
}
