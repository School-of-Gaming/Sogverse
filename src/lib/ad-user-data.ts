import {
  googleUserData,
  metaUserData,
  redditUserData,
  type AdAccount,
  type GoogleUserData,
  type MetaUserData,
  type RedditUserData,
} from "@/lib/ad-identity";
import { getClient } from "@/lib/supabase/client";
import { LocationsService } from "@/services/locations/locations.service";
import type { Profile } from "@/types";

/**
 * A signed-in parent's own details as the browser hands them to the ad tags:
 * the `user_data` object pushed into `dataLayer` once per document, ahead of
 * that document's first event, so a tag can use it for advanced matching from
 * the first page view on.
 *
 * Every value is hashed by its platform's own rule (`@/lib/ad-identity`);
 * Google's city and country are the only plain values, as Google takes them.
 * Only ever built from the signed-in `customer`'s own profile — never a
 * child's, and never for any other role.
 */
export interface AdUserData {
  meta: MetaUserData;
  reddit: RedditUserData;
  google: GoogleUserData;
}

/** The profile fields a parent's ad account is built from. */
export type AdParent = Pick<
  Profile,
  "id" | "email" | "phone" | "first_name" | "last_name" | "home_location_id"
>;

/**
 * The parent's details as every platform hashes them, with the home location's
 * name as the city and its country. A parent with no home location, or whose
 * location cannot be read, has neither — the rest still goes.
 */
export async function parentAdUserData(parent: AdParent): Promise<AdUserData> {
  const account = await parentAdAccount(parent);
  const [meta, reddit, google] = await Promise.all([
    metaUserData(account),
    redditUserData(account),
    googleUserData(account),
  ]);
  return { meta, reddit, google };
}

async function parentAdAccount(parent: AdParent): Promise<AdAccount> {
  const place = await homeLocation(parent.home_location_id);
  return {
    id: parent.id,
    email: parent.email,
    phone: parent.phone,
    firstName: parent.first_name,
    lastName: parent.last_name,
    city: place?.name ?? null,
    countryCode: place?.country_code ?? null,
  };
}

async function homeLocation(
  id: string | null,
): Promise<{ name: string; country_code: string | null } | null> {
  if (id === null) return null;
  try {
    return await new LocationsService(getClient()).getLocation(id);
  } catch (error) {
    console.error("[ad-user-data] could not read the home location", error);
    return null;
  }
}
