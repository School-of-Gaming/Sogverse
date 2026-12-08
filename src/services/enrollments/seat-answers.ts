import type { ConsentState } from "@/lib/consent";
import {
  UTM_FIELDS,
  UTM_QUERY_PARAMS,
  utmTagForConsent,
  type UtmColumns,
  type UtmInput,
} from "@/lib/utm";

/**
 * What a booking records beyond who and what — the visit's UTM tag and the
 * School of Gaming mailing answer — as the parameters `create_booking` takes.
 *
 * The tag's five keys are all present or all absent: an absent one reaches
 * the RPC's DEFAULT NULL, so no tag is five NULLs, and the booking stores the
 * tag whole or not at all. The opt-in is absent when the product did not ask.
 */
export type SeatAnswerArgs = {
  -readonly [K in keyof UtmColumns as `p_${K}`]?: string;
} & { p_school_of_gaming_marketing_opt_in?: boolean };

/**
 * The seat answers for one booking request.
 *
 * The UTM half goes through `utmTagForConsent`, so there is no tag unless
 * `consent` — parsed by the caller from THIS request's own cookie header —
 * grants marketing (`src/lib/utm.ts`, point 2), and with it, always a whole
 * one. The opt-in is the parent's own answer to a box on the panel and needs
 * no cookie: it is passed through as given, absent when the box was not shown.
 */
export function seatAnswerArgs(
  consent: ConsentState | null,
  utm: UtmInput | undefined,
  schoolOfGamingMarketingOptIn: boolean | undefined,
): SeatAnswerArgs {
  const tag = utmTagForConsent(consent, utm);
  const args: SeatAnswerArgs = {};
  if (tag !== null) {
    for (const field of UTM_FIELDS) {
      args[`p_${UTM_QUERY_PARAMS[field]}`] = tag[field];
    }
  }
  if (schoolOfGamingMarketingOptIn !== undefined) {
    args.p_school_of_gaming_marketing_opt_in = schoolOfGamingMarketingOptIn;
  }
  return args;
}
