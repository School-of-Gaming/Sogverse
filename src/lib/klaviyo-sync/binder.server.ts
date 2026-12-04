import "server-only";
import {
  createKlaviyoProfileByEmail,
  findKlaviyoProfileByExternalId,
  readKlaviyoProfile,
  type KlaviyoProfileId,
} from "@/lib/klaviyo";

/**
 * **The binder: the one place a parent's Klaviyo profile is found by anything
 * but its Klaviyo id.** A parent Sogverse has not bound yet is matched to a
 * profile here, and only here, by the Sogverse id written on it as its
 * external id or by their address; once bound, every write names the bound
 * id. A unit test keeps every other module of the sync off the client's
 * address and external-id functions.
 */

/** The shape of a Sogverse profile id, which is what the sync writes as an external id. */
const SOGVERSE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The Klaviyo profile to bind an unbound parent to, creating it when Klaviyo
 * holds none for them. In order: a profile written under their Sogverse id
 * before the binding existed; a new profile holding their address alone —
 * never created with an external id, which would make Klaviyo create a second
 * profile at an address it already holds; or, when Klaviyo already holds the
 * address, the profile holding it, adopted.
 *
 * A profile another source made (no external id, or Eventbrite's numeric one)
 * is adopted. One carrying another Sogverse id is another account's — an
 * address can pass from one Sogverse account to another, and production's
 * Klaviyo account holds profiles staging wrote, under staging's ids, until it
 * is cleaned of them — so taking it over would strand that account's profile,
 * and its erasure would miss it: the row fails instead.
 */
export async function profileToBind(customerId: string, email: string): Promise<KlaviyoProfileId> {
  const written = await findKlaviyoProfileByExternalId(customerId);
  if (written !== null) return written.id;

  const { id, created } = await createKlaviyoProfileByEmail(email);
  if (created) return id;

  const held = await readKlaviyoProfile(id);
  if (held === "missing") {
    throw new Error("Klaviyo named a profile for the address that it no longer holds");
  }
  if (
    held.externalId !== null &&
    held.externalId !== customerId &&
    SOGVERSE_ID.test(held.externalId)
  ) {
    throw new Error("The address's Klaviyo profile carries another Sogverse account's id");
  }
  return id;
}

/**
 * The profile written under a gone parent's Sogverse id, for a parent who was
 * never bound — one last synced before the binding existed — or null when
 * Klaviyo holds none. A gone parent has no snapshot, so no address to look
 * further by.
 */
export async function unboundProfileOf(customerId: string): Promise<KlaviyoProfileId | null> {
  return (await findKlaviyoProfileByExternalId(customerId))?.id ?? null;
}
