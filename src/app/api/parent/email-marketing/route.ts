import { NextResponse } from "next/server";
import { subscribeKlaviyoProfileById, unsubscribeKlaviyoProfileById } from "@/lib/klaviyo";
import { defineRoute } from "@/lib/api/define-route";
import { marketingConsentListId } from "@/lib/klaviyo-sync/lists.server";
import { readBoundKlaviyoProfile } from "@/lib/klaviyo-sync/sync.server";
import { emailMarketingStanding } from "@/services/email-marketing/email-marketing.contracts";

/** The source Klaviyo records on a consent given in Settings. */
const SETTINGS_CUSTOM_SOURCE = "Sogverse account settings";

/**
 * GET/PUT /api/parent/email-marketing — the caller's own School of Gaming
 * email marketing, read from and written to Klaviyo live. Klaviyo owns the
 * consent, so Sogverse stores nothing here.
 *
 * Parents only: the consent is the adult's about their own mailbox. The
 * profile is the one the verified session's parent is bound to, never one the
 * request names, so a caller can reach no one else's standing.
 *
 * **Both handlers name the parent's bound Klaviyo profile by its id.** A
 * parent the profile sync has not bound yet — seconds after registering, or
 * while Klaviyo was down — has no profile to read or write, and is answered
 * 503. Finding them unbound files them for the profile sync, which binds them,
 * so the retry the settings page offers on a failed read succeeds once it has.
 */

function notBoundYet() {
  return NextResponse.json(
    { error: "Email marketing is not available yet. Please try again shortly." },
    { status: 503 },
  );
}

export const GET = defineRoute({
  posture: "role-gated",
  roles: ["customer"],
  forbiddenMessage: "Only parents have email marketing",
  response: emailMarketingStanding,

  handler: async ({ profile }) => {
    const held = await readBoundKlaviyoProfile(profile.id);
    if (held === null) return notBoundYet();
    return { subscribed: held.consent === "SUBSCRIBED" && !held.suppressed };
  },
});

export const PUT = defineRoute({
  posture: "role-gated",
  roles: ["customer"],
  forbiddenMessage: "Only parents have email marketing",
  body: emailMarketingStanding,
  response: emailMarketingStanding,

  handler: async ({ profile, body }) => {
    // The marketing-consent list every subscription joins, registration's
    // and the landing page's alike, and the one an unsubscribe leaves. Read
    // before Klaviyo is asked anything: an unset list id throws, so the save
    // fails rather than writing to no list.
    const listId = marketingConsentListId();
    const held = await readBoundKlaviyoProfile(profile.id);
    if (held === null) return notBoundYet();
    // Klaviyo requires the address beside the id, and rewrites the profile's
    // address to the one sent, so the write names the address the profile
    // holds. The binder creates every parent's profile from an address, so a
    // bound profile without one is a profile edited by hand in Klaviyo.
    if (held.email === null) {
      throw new Error("The parent's Klaviyo profile holds no address");
    }
    if (!body.subscribed) {
      await unsubscribeKlaviyoProfileById(held.profileId, held.email, listId);
      return { subscribed: false };
    }
    // One who unsubscribed in Klaviyo is subscribed again: ticking the box is
    // them asking for it.
    await subscribeKlaviyoProfileById(held.profileId, held.email, {
      listId,
      customSource: SETTINGS_CUSTOM_SOURCE,
    });
    return { subscribed: true };
  },
});
