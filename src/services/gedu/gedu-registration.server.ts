import "server-only";

import { lookupMinecraftUser } from "@/lib/mojang";
import { lookupRobloxProfile } from "@/lib/roblox";
import type { UtmCreateArgs } from "@/lib/utm";
import type { AppSupabaseClient, SpokenLanguageCode } from "@/types";
import type { RegisterGeduBody } from "./gedu-registration.contracts";

/**
 * The educator half of a registration that both registration routes share: the
 * form's own fields, prepared, and the account creation that writes them. What
 * stays in each route is how the sign-in came to exist — created in the same
 * request by the register route, left by a provider sign-in for the sign-up
 * route — and what a failed creation means for it.
 */

/** Each handle the educator gave, with the platform's account key if it has one. */
export interface ResolvedGeduHandles {
  minecraft: { username: string; uuid: string | null } | null;
  roblox: { username: string; userId: number | null } | null;
}

/**
 * Look both game handles up with their platforms.
 *
 * Both arrive trimmed and length-bounded, with an empty field already
 * collapsed to null by the shared value schemas; all that is left here is to
 * read "absent" out of the shapes it can take.
 *
 * **Nothing about either name gates the registration.** We do not judge what a
 * Minecraft or Roblox handle may look like — the platform does — and even its
 * answer decides only whether an account key is stored: an unresolvable name
 * is kept with a null key, and another account already holding it is allowed.
 *
 * Two unrelated third parties, so the lookups run together rather than in
 * sequence — an educator who gave both handles waits for the slower one.
 */
export async function resolveGeduGameHandles({
  minecraftUsername,
  robloxUsername,
}: Pick<RegisterGeduBody, "minecraftUsername" | "robloxUsername">): Promise<ResolvedGeduHandles> {
  const mcName = minecraftUsername || null;
  const robloxName = robloxUsername || null;

  const [minecraft, roblox] = await Promise.all([
    mcName
      ? lookupMinecraftUser(mcName).then((mojang) => ({
          username: mcName,
          uuid: mojang?.uuid ?? null,
        }))
      : null,
    robloxName
      ? lookupRobloxProfile(robloxName).then((profile) => ({
          username: robloxName,
          userId: profile?.userId ?? null,
        }))
      : null,
  ]);

  return { minecraft, roblox };
}

/**
 * The account, whole: `create_gedu` writes the gedu profile on an auth user
 * that has none yet, with its fields, attribution, coverage and game accounts,
 * in one transaction. The client has to be the service-role one — the RPC is
 * granted to nobody else, because it grants a role.
 */
export async function createGeduAccount(
  admin: AppSupabaseClient,
  {
    userId,
    expectedEmail,
    fields,
    locale,
    phoneDigits,
    handles,
    utmArgs,
  }: {
    userId: string;
    /**
     * A provider sign-up's checked address: the RPC locks the auth row and
     * refuses it (P0035) unless it is still clean for this address. The
     * register route passes none, since the row it made holds a password.
     */
    expectedEmail?: string;
    /**
     * The two lists as a route receives them: absent when a client left them
     * out (the contract's defaults are not visible through the route's body
     * type), which the RPC reads as empty.
     */
    fields: {
      firstName: string;
      lastName: string;
      spokenLanguages?: SpokenLanguageCode[];
      locationIds?: string[];
    };
    locale: string;
    phoneDigits: string;
    handles: ResolvedGeduHandles;
    /** Consent-gated, from `utmCreateArgsForConsent`; empty without a grant. */
    utmArgs: UtmCreateArgs;
  },
) {
  return admin.rpc("create_gedu", {
    p_user_id: userId,
    p_first_name: fields.firstName,
    p_last_name: fields.lastName,
    p_locale: locale,
    p_phone: phoneDigits,
    p_spoken_languages: fields.spokenLanguages ?? [],
    p_location_ids: fields.locationIds ?? [],
    p_minecraft_username: handles.minecraft?.username ?? "",
    p_minecraft_uuid: handles.minecraft?.uuid ?? "",
    // The empty string is this RPC's "absent" sentinel for every optional
    // text argument, and the account id travels as text for exactly that
    // reason — a bigint parameter could not carry it. The RPC NULLIFs and
    // casts on the other side.
    p_roblox_username: handles.roblox?.username ?? "",
    p_roblox_user_id:
      handles.roblox?.userId === null || handles.roblox?.userId === undefined
        ? ""
        : String(handles.roblox.userId),
    ...utmArgs,
    p_expected_email: expectedEmail,
  });
}
