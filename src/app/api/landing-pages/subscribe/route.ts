import { randomUUID } from "node:crypto";
import { NextResponse, after } from "next/server";
import { trackedSessionAccount } from "@/lib/ad-account.server";
import { reportAdConversion } from "@/lib/ad-conversions.server";
import { defineRoute } from "@/lib/api/define-route";
import { ROUTES } from "@/lib/constants/routes";
import { parseConsentCookieHeader } from "@/lib/consent";
import {
  createKlaviyoProfileEvent,
  subscribeKlaviyoProfileById,
  upsertKlaviyoProfile,
} from "@/lib/klaviyo";
import { guideClaimEvent, newsletterProperties } from "@/lib/klaviyo-sync/contract";
import {
  readSubscribeConfig,
  SIGNUP_CUSTOM_SOURCE,
} from "@/lib/landing-pages/subscribe-config.server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createAnonClient } from "@/lib/supabase/anon";
import { utmFromCookieHeader, utmTagForConsent } from "@/lib/utm";
import { guideContentDisposition, readClaimedGuideFile } from "@/services/guides/guides.server";
import { LandingPageService } from "@/services/landing-pages/landing-pages.service";
import {
  landingSubscribeBody,
  landingSubscribeResponse,
} from "@/services/landing-pages/landing-subscribe.contracts";

/**
 * POST /api/landing-pages/subscribe
 *
 * **A landing page's email form, sent one way to Klaviyo.** Two sections post
 * it: the email sign-up, and a guide section's form for a signed-out reader.
 * The reader leaves an address, optionally a first and last name, and ticks
 * the consent box; this writes the profile to Klaviyo and subscribes it to the
 * newsletter list, which is single opt-in, so the reader is on the list as
 * soon as this answers. Klaviyo records the consent and handles every
 * unsubscribe from then on. **Nothing about the person is stored here** and
 * nothing is ever read back: a sign-up is not an account, and it does not
 * touch an account's marketing consent. An address that had unsubscribed is
 * subscribed again, which is what Klaviyo's subscribe call does.
 *
 * **The section decides what the reader gets, never the body.** The form names
 * only the page and its section; the route reads the page as a stranger would
 * and answers by the section's type. A sign-up answers `{ success: true }`. A
 * guide section also records the claim as a Klaviyo event, and answers with
 * the guide's PDF in the page's locale by the reader fallback — the guide the
 * live page's section names, which is the whole of the authorization: a
 * stranger may have any guide a live page offers them.
 *
 * **One answer for every sign-up that is not refused.** A new address and one
 * already on the list get the same 200, so the form cannot be used to learn
 * who is on the list.
 *
 * **What is passed with the address**: the names that were given, the
 * landing page's id, the page's locale, and the attribution cookie's UTM tag
 * only when the request's own consent cookie grants marketing — the registration route's
 * rule, through the same helper (`src/lib/utm.ts`), since counsel's ruling
 * covers any write of them. Without that grant the tag's five properties are
 * sent as null, as everywhere a tag is sent. Nothing else. The property names are the Klaviyo
 * contract's newsletter ones (`src/lib/klaviyo-sync/contract.ts`), apart from
 * the names the parent sync writes, since one address can be both. A claim's
 * event carries the guide, the page and the locale, under the contract's names.
 *
 * **The guide is read before Klaviyo hears anything**, so a reader is never
 * subscribed by a claim that then hands them nothing. **The Klaviyo calls are
 * upserts and one event**: the profile first, by the typed address, the one
 * call that names the reader by it; then the subscription and a claim's
 * event, both naming the profile by the id the first answered, so neither
 * can land on a profile of its own. Any of them
 * failing — refused, or unanswered within the client's timeout — answers 502,
 * and a retry repeats them harmlessly; a claim's event may then be recorded
 * twice, when Klaviyo had taken the first one before the timeout. A
 * misconfigured deployment (no key or list id) refuses every sign-up rather
 * than accepting it into nowhere.
 *
 * **Every accepted sign-up is a lead to the advertising platforms**, the
 * newsletter's and a guide claim's alike: reported after the response through
 * Meta's and Reddit's Conversions APIs (`@/lib/ad-conversions.server`) under
 * the id the form pushes its `generate_lead` under, so each platform counts
 * the pair once. Each reporter refuses without this request's own marketing
 * consent, and the session is gated as the page-event route gates it — an
 * anonymous reader or a signed-in parent, whose own account the report then
 * carries; anyone else is not reported. **The address typed into the form is
 * never sent**: it is not an account, and the privacy policy promises the
 * platforms a signed-in parent's details alone. A report failing is logged and
 * changes nothing about the sign-up, which has already been answered.
 */
export const POST = defineRoute({
  posture: "public",
  reason:
    "a landing page's reader signs up for email, or claims a guide by email, with no account and no session. It stores nothing about them and writes the address to Klaviyo's single opt-in newsletter list, answering a new address and one already on the list identically so it reveals nothing about who is subscribed. A guide claim hands out only the guide the live page's own section names, which any stranger reading that page is offered. An accepted sign-up is reported to the ad platforms as a lead only under the request's own marketing consent, carrying nothing typed into the form",
  body: landingSubscribeBody,
  response: landingSubscribeResponse,

  handler: async ({ request, body }) => {
    const configured = readSubscribeConfig();
    if (!configured.ok) {
      console.error(
        "[landing-pages/subscribe] Sign-ups are refused: not configured:",
        configured.missing.join(", "),
      );
      return NextResponse.json(
        { error: "Email sign-up is not available right now." },
        { status: 503 },
      );
    }

    // The page as a stranger reads it: live, and still holding the form the
    // reader filled in. A page unpublished or rewritten under an open tab is
    // a dead form, not a sign-up from a page that no longer asks for one.
    const page = await new LandingPageService(createAnonClient()).getPublishedPage(
      body.pageId,
    );
    const section = page?.sections.find((candidate) => candidate.id === body.sectionId);
    if (
      page === null ||
      section === undefined ||
      (section.type !== "subscribe" && section.type !== "guide")
    ) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const guide =
      section.type === "guide"
        ? await readClaimedGuideFile(createAdminClient(), section.guideId, body.locale)
        : null;

    // One id per form: the form keeps it across retries, so a retry after a
    // download that broke in the browser is the same lead to the platforms and
    // the same claim to Klaviyo, each dropping the repeat by it.
    const eventId = body.eventId ?? randomUUID();

    const cookieHeader = request.headers.get("cookie");
    const utm = utmTagForConsent(
      parseConsentCookieHeader(cookieHeader),
      utmFromCookieHeader(cookieHeader),
    );

    try {
      // The one write by address: it finds or creates the profile holding
      // it, and answers that profile's id, which the rest name.
      const profileId = await upsertKlaviyoProfile({
        email: body.email,
        firstName: body.firstName,
        lastName: body.lastName,
        locale: body.locale,
        properties: newsletterProperties(page.id, utm),
      });
      await subscribeKlaviyoProfileById(profileId, body.email, {
        listId: configured.config.listId,
        customSource: SIGNUP_CUSTOM_SOURCE,
      });
      if (section.type === "guide") {
        await createKlaviyoProfileEvent(
          profileId,
          guideClaimEvent({
            guideId: section.guideId,
            pageId: page.id,
            locale: body.locale,
            uniqueId: eventId,
            time: new Date().toISOString(),
          }),
        );
      }
    } catch (error) {
      // A refusal (logged by the Klaviyo client as its status and error codes,
      // and thrown as a fixed message), a timeout or a network failure. None of
      // them carries anything the visitor typed, and neither does this line:
      // the page id is the live page's own.
      console.error("[landing-pages/subscribe] Klaviyo refused the sign-up for page", page.id, error);
      return NextResponse.json(
        { error: "Could not sign you up. Please try again later." },
        { status: 502 },
      );
    }

    // The lead, after the response so a platform's round trip can neither
    // delay nor fail a sign-up Klaviyo has already taken. The page is stated
    // at its id address, which resolves in every locale, from the live row
    // rather than the body.
    after(async () => {
      try {
        const account = await trackedSessionAccount();
        if (account === null) return;
        await reportAdConversion(
          request,
          {
            event: "lead",
            leadSource: section.type === "guide" ? "guide" : "newsletter",
            guideId: section.type === "guide" ? section.guideId : null,
            sourcePath: ROUTES.landingPageIdPath(page.id),
            eventId,
          },
          account,
        );
      } catch (error) {
        console.error("[landing-pages/subscribe] could not report the lead", error);
      }
    });

    if (guide === null) return { success: true as const };

    return new NextResponse(guide.bytes, {
      headers: {
        // The store admits only bytes that start as a PDF.
        "Content-Type": "application/pdf",
        "Content-Disposition": guideContentDisposition("attachment", guide.fileName),
        // A claim is one reader's answer to one post; nothing keeps it.
        "Cache-Control": "private, no-store",
      },
    });
  },
});
