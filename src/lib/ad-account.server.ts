import "server-only";
import type { AdAccount } from "@/lib/ad-identity";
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
