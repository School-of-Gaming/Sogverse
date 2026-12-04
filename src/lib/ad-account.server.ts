import "server-only";
import { NO_AD_ACCOUNT, type AdAccount } from "@/lib/ad-identity";
import { roleMayBeTracked } from "@/lib/ad-tracking-scope";
import { createClient } from "@/lib/supabase/server";
import type { AppSupabaseClient, UserRole } from "@/types";

/**
 * A signed-in account as the advertising reports need it: its role, which
 * decides whether it may be reported at all (`roleMayBeTracked`), and its
 * details as an `AdAccount`, which a report of a parent carries hashed.
 */
export interface AdProfile {
  role: UserRole;
  account: AdAccount;
}

/**
 * Read an account's role and ad details in one query: the profile's own
 * address, phone and names, and its home location's name and country.
 *
 * The client is whichever the caller already holds that can read the row: a
 * signed-in session's own client reads its own profile (`users_view_own_profile`)
 * and any location (`authenticated_read_locations`); a route acting before a
 * session exists reads with the service role.
 *
 * Throws when the row cannot be read — a failed query, or an id with no
 * profile — so no report goes out under an account it could not name or a
 * role it could not check.
 */
export async function readAdProfile(
  client: AppSupabaseClient,
  userId: string,
): Promise<AdProfile> {
  const { data, error } = await client
    .from("profiles")
    .select(
      "id, role, email, phone, first_name, last_name, home_location:home_location_id(name, country_code)",
    )
    .eq("id", userId)
    .single();
  if (error) throw error;

  return {
    role: data.role,
    account: {
      id: data.id,
      email: data.email,
      phone: data.phone,
      firstName: data.first_name,
      lastName: data.last_name,
      city: data.home_location?.name ?? null,
      countryCode: data.home_location?.country_code ?? null,
    },
  };
}

/**
 * The account a report about this request's own session may carry, for a
 * public route anyone can post to: `NO_AD_ACCOUNT` for an anonymous visitor,
 * the parent's own for a signed-in parent — or `null`, and nothing is
 * reported (`roleMayBeTracked`).
 *
 * Read from the session cookie, never the body. Claims that fail to verify are
 * not an anonymous visitor, and a profile that cannot be read throws: the one
 * thing known about either is that it is somebody's account, which may be a
 * child's.
 */
export async function trackedSessionAccount(): Promise<AdAccount | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error) return null;
  const userId = data?.claims.sub;
  if (!userId) return NO_AD_ACCOUNT;

  const { role, account } = await readAdProfile(supabase, userId);
  return roleMayBeTracked({ signedIn: true, role }) ? account : null;
}
