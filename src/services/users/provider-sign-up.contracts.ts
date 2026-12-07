import { z } from "zod";
import { providerParentSignUpBody } from "@/services/users/parent-registration.contracts";
import { providerGeduSignUpBody } from "@/services/gedu/gedu-registration.contracts";

/**
 * The wire shape of `POST /api/auth/sign-up`, where a provider sign-in that
 * found no account creates one. Shared by the route and the sign-up form.
 *
 * One body for both accounts, told apart by `as`: the sign-up page shows the
 * form the pending sign-up asked for, and its link to the parent form lets the
 * person choose the other one, so the body says which account to create.
 */
export const providerSignUpBody = z.discriminatedUnion("as", [
  providerParentSignUpBody,
  providerGeduSignUpBody,
]);

export type ProviderSignUpBody = z.infer<typeof providerSignUpBody>;

/** What the form sends, before the schema's defaults fill the Gedu's lists. */
export type ProviderSignUpRequest = z.input<typeof providerSignUpBody>;

/**
 * The codes the route attaches to a refusal the form acts on, beside the
 * English `error`, which stays for the logs.
 *
 * - `SIGN_UP_EXPIRED` — no pending sign-up the route can use: the cookie is
 *   missing, forged or older than 30 minutes, or the auth user it names is
 *   gone. Starting again from the login page is the only way on.
 * - `SIGN_UP_RETRY` — the auth row is no longer one an account may be built
 *   on, and the route has deleted it. Pressing the provider's button again
 *   starts clean.
 * - `ACCOUNT_EXISTS` — the account was created already, by this sign-up in
 *   another tab. Signing in reaches it.
 * - `ACCOUNT_CREATED_SIGN_IN_FAILED` — the account exists, but the session for
 *   it could not be made. Signing in with the provider reaches it.
 */
export const SIGN_UP_EXPIRED = "SIGN_UP_EXPIRED";
export const SIGN_UP_RETRY = "SIGN_UP_RETRY";
export const ACCOUNT_EXISTS = "ACCOUNT_EXISTS";
export const ACCOUNT_CREATED_SIGN_IN_FAILED = "ACCOUNT_CREATED_SIGN_IN_FAILED";

/**
 * SQLSTATE `P0035` — `create_parent` or `create_gedu` refusing a provider
 * sign-up's auth row that, under the lock the create holds, is no longer clean
 * for the address the route checked. The route deletes the row and answers
 * `SIGN_UP_RETRY`.
 */
export const SIGN_UP_ROW_NOT_CLEAN_SQLSTATE = "P0035";
