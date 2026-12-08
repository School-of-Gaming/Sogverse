import { z } from "zod";

/**
 * The results of the service-role functions that read or write an auth row by
 * its address or id, parsed because the generated types read a scalar
 * function's result off its declared return type alone and so call it never
 * null.
 */

/**
 * What `delete_leftover_auth_user` and `delete_leftover_auth_user_by_id`
 * answer: the id of the row deleted, or null when nothing was — the row has a
 * profile, or no row holds the address or id.
 */
export const deletedLeftoverAuthUser = z.string().uuid().nullable();

/**
 * What `auth_user_for_email` answers: the id of the auth user holding the
 * address, with or without a profile, or null when nobody holds it.
 */
export const authUserHoldingEmail = z.string().uuid().nullable();
