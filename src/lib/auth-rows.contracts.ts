import { z } from "zod";

/**
 * The results of the service-role functions that write an auth row a sign-up
 * found, parsed because the generated types read a scalar function's result
 * off its declared return type alone and so call it never null.
 */

/**
 * What `delete_leftover_auth_user` and `delete_leftover_auth_user_by_id`
 * answer: the id of the row deleted, or null when nothing was — the row has a
 * profile, or no row holds the address or id.
 */
export const deletedLeftoverAuthUser = z.string().uuid().nullable();

/**
 * What `sync_sign_up_row_email` answers: the address the row now holds, or
 * null when the row is not one its address alone keeps from being clean.
 */
export const syncedSignUpRowEmail = z.string().nullable();
