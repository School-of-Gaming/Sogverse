import { z } from "zod";
import { SUPPORTED_LOCALES } from "@/lib/constants/locales";
import { landingId } from "@/lib/landing-pages/sections";
import { conversionEventIdValue } from "@/lib/marketing-events";
import { realEmailValue } from "@/services/users/parent-registration.contracts";

/**
 * The wire shapes of a landing page's email form — the email sign-up's, and a
 * guide section's for a signed-out reader — and the route it posts to
 * (`POST /api/landing-pages/subscribe`).
 */

/** The longest first name the form passes on. */
export const LANDING_SUBSCRIBE_FIRST_NAME_MAX = 100;

/** The longest last name the form passes on. */
export const LANDING_SUBSCRIBE_LAST_NAME_MAX = 100;

/** An optional name: trimmed, and a blank one is the same as none. */
function optionalName(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((name) => (name === "" ? undefined : name));
}

export const landingSubscribeBody = z.object({
  /** The live page the form is on. */
  pageId: landingId,
  /**
   * The section the form is in, an email sign-up or a guide: the route checks
   * the page still has it, and its type decides what the reader gets.
   */
  sectionId: landingId,
  /** The page's locale: the language the reader signed up in. */
  locale: z.enum(SUPPORTED_LOCALES),
  email: realEmailValue,
  firstName: optionalName(LANDING_SUBSCRIBE_FIRST_NAME_MAX),
  lastName: optionalName(LANDING_SUBSCRIBE_LAST_NAME_MAX),
  /** The consent box. The form will not post unticked, and the route refuses it. */
  consent: z.literal(true),
  /**
   * The id the form pushes its `generate_lead` under once this answers, so the
   * route's report of the same lead shares it (`conversionEventIdValue`).
   */
  eventId: conversionEventIdValue,
});

export type LandingSubscribeBody = z.input<typeof landingSubscribeBody>;

/**
 * What the route answers an email sign-up on success, whether the address was
 * new or already on the list: the form says "you are signed up" either way, so
 * the answer cannot be used to learn who is subscribed. A guide section's
 * claim is answered with the guide's PDF instead, the same for every address.
 */
export const landingSubscribeResponse = z.object({ success: z.literal(true) });
