import "server-only";
import type { KlaviyoList } from "./contract";

/**
 * **Which Klaviyo lists this deployment writes to, by id.** Every deployment
 * writes the same lists by the same code; staging and production each have a
 * Klaviyo account of their own holding lists of the same names, and the
 * environment says which account's ids this deployment holds. The ids live in
 * the environment, so a list recreated in Klaviyo is a variable changed, not a
 * deploy.
 *
 * - `KLAVIYO_MARKETING_CONSENT_LIST_ID` — `SV Marketing consent`, the list a
 *   subscription joins: a registration with the box ticked, a product sign-up
 *   that said yes to School of Gaming's mailing ask, a parent opting in from
 *   Settings, and a landing page's newsletter form.
 * - `KLAVIYO_ACCOUNT_LIST_ID`, `KLAVIYO_CLUB_LIST_ID`, `KLAVIYO_CAMP_LIST_ID`,
 *   `KLAVIYO_EVENT_LIST_ID`, `KLAVIYO_MUNICIPAL_CLUB_LIST_ID` — the history
 *   lists `SV Account`, `SV Club`, `SV Camp`, `SV Event` and
 *   `SV Municipal club`, which a profile sync adds the parent to.
 * - `KLAVIYO_SEAT_DATA_SOURCE_ID` — the data source a profile sync writes the
 *   parent's SV Seat records through; `scripts/klaviyo-seat-object.ts` creates
 *   it and prints its id.
 * - `KLAVIYO_SEAT_OBJECT_TYPE_ID` — the SV Seat object type, which names a
 *   record when the sync deletes the record of a seat that no longer exists;
 *   the same script prints it.
 *
 * An unset id is a failure, never a skip: the row records which variable is
 * missing and retries, so a list nobody configured cannot quietly stay empty.
 */

export const MARKETING_CONSENT_LIST_VAR = "KLAVIYO_MARKETING_CONSENT_LIST_ID";

const HISTORY_LIST_VARS = {
  account: "KLAVIYO_ACCOUNT_LIST_ID",
  club: "KLAVIYO_CLUB_LIST_ID",
  camp: "KLAVIYO_CAMP_LIST_ID",
  event: "KLAVIYO_EVENT_LIST_ID",
  municipalClub: "KLAVIYO_MUNICIPAL_CLUB_LIST_ID",
} as const satisfies Record<KlaviyoList, string>;

function configuredId(variable: string): string {
  const id = process.env[variable]?.trim() ?? "";
  if (id === "") throw new Error(`${variable} is not set`);
  return id;
}

/** The list a subscription joins: `SV Marketing consent`. */
export function marketingConsentListId(): string {
  return configuredId(MARKETING_CONSENT_LIST_VAR);
}

/** The ids of the history lists the contract names, which a profile sync adds the parent to. */
export function listIdsFor(lists: readonly KlaviyoList[]): string[] {
  return lists.map((list) => configuredId(HISTORY_LIST_VARS[list]));
}

/** The data source the SV Seat records are written through. */
export function seatDataSourceId(): string {
  return configuredId("KLAVIYO_SEAT_DATA_SOURCE_ID");
}

/** The SV Seat object type, which names a record the sync deletes. */
export function seatObjectTypeId(): string {
  return configuredId("KLAVIYO_SEAT_OBJECT_TYPE_ID");
}
