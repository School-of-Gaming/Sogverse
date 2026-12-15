import "server-only";
import type { AdAccount } from "@/lib/ad-identity";
import type {
  AdvertisedProductDetails,
  LeadSource,
  PurchasedProductDetails,
  ReportedEnrolmentOutcome,
} from "@/lib/marketing-events";
import { reportMetaConversion } from "@/lib/meta-conversions.server";
import { reportRedditConversion } from "@/lib/reddit-conversions.server";

/**
 * A conversion our servers report, handed once to every advertising platform.
 *
 * **One call per conversion, every platform behind it.** A route names what it
 * committed and hands it here, so a route cannot report to one platform and
 * forget another, and a new platform is one line below rather than an edit to
 * every caller. The product arrives already described in each platform's
 * fields by `advertisedProductDetails()`, so the platforms are told the same
 * facts about it.
 *
 * Each platform's reporter applies the gates itself — its own switch, the
 * request's consent cookie — and never throws, so one platform refusing,
 * timing out or being switched off changes nothing about another's report.
 * Callers hand this to `after()`, so the response has already gone out.
 *
 * The rules for what each event means and carries live in the reporters and
 * in `@/lib/marketing-events`; this type only has the words a route needs.
 *
 * `eventId` is the id the browser minted for the same moment and sent in the
 * request body (`conversionEventIdValue`), which it pushes its own event under
 * once the route has answered — so a container tag's browser event and this
 * report are one conversion to each platform. Absent, one is minted here, once
 * for every platform. It is untrusted input and is only ever a dedup key.
 *
 * A `lead` is an address left on a landing page's email form
 * (`/api/landing-pages/subscribe`): what the form gave the reader, and the
 * guide where that was one. It names no product and no person beyond whatever
 * `account` the session carries — the address typed into the form is not an
 * account and is never sent.
 *
 * A `start_trial` is a free trial session booked, reported by the booking
 * route in place of the `enrolment` that seat would otherwise be: the product
 * as an enrolment names it, and no outcome.
 *
 * A `purchase` is a paid seat, reported beside that seat's `enrolment` from
 * the confirmation page the parent lands on after paying
 * (`/api/purchase-events`). Its product always states the amount Stripe
 * charged at checkout, and its id is the booking's own, which the browser's
 * push of it shares.
 *
 * The last three are the browser's own moments — a page reached, a product
 * page's product shown, the click into the sign-up flow — reported here as the
 * server twins of the pushes the browser has already made (`/api/page-events`).
 * They always carry the browser's id, since a twin with no browser event to
 * match has nothing to be the twin of.
 *
 * `account` is the parent the report is about — the one the request acts as,
 * never a child or a participant — read whole by `readAdProfile()`, and every
 * event kind carries it; `NO_AD_ACCOUNT` for an anonymous visitor.
 */
export type AdConversion =
  | {
      event: "account_created" | "child_added";
      product?: AdvertisedProductDetails;
      sourcePath: string;
      eventId?: string;
    }
  | {
      event: "lead";
      leadSource: LeadSource;
      guideId: string | null;
      sourcePath: string;
      eventId?: string;
    }
  | {
      event: "enrolment";
      outcome: ReportedEnrolmentOutcome;
      product: AdvertisedProductDetails;
      sourcePath: string;
      eventId?: string;
    }
  | {
      event: "start_trial";
      product: AdvertisedProductDetails;
      sourcePath: string;
      eventId?: string;
    }
  | {
      event: "purchase";
      product: PurchasedProductDetails;
      sourcePath: string;
      eventId: string;
    }
  | {
      event: "page_view";
      sourcePath: string;
      eventId: string;
    }
  | {
      event: "product_view" | "checkout_start";
      product: AdvertisedProductDetails;
      sourcePath: string;
      eventId: string;
    };

export async function reportAdConversion(
  request: Request,
  conversion: AdConversion,
  account: AdAccount,
): Promise<void> {
  const eventId = conversion.eventId ?? crypto.randomUUID();
  await Promise.all([
    reportMetaConversion(
      request,
      forPlatform(conversion, "meta", eventId),
      account,
    ),
    reportRedditConversion(
      request,
      forPlatform(conversion, "reddit", eventId),
      account,
    ),
  ]);
}

/** The same conversion, with the product in one platform's fields. */
function forPlatform<Platform extends keyof AdvertisedProductDetails>(
  conversion: AdConversion,
  platform: Platform,
  eventId: string,
) {
  const { sourcePath } = conversion;
  switch (conversion.event) {
    case "account_created":
    case "child_added":
      return {
        event: conversion.event,
        product: conversion.product?.[platform],
        sourcePath,
        eventId,
      };
    case "lead":
      return {
        event: conversion.event,
        leadSource: conversion.leadSource,
        guideId: conversion.guideId,
        sourcePath,
        eventId,
      };
    case "enrolment":
      return {
        event: conversion.event,
        outcome: conversion.outcome,
        product: conversion.product[platform],
        sourcePath,
        eventId,
      };
    case "page_view":
      return { event: conversion.event, sourcePath, eventId };
    case "start_trial":
      return {
        event: conversion.event,
        product: conversion.product[platform],
        sourcePath,
        eventId,
      };
    case "purchase":
      return {
        event: conversion.event,
        product: conversion.product[platform],
        sourcePath,
        eventId,
      };
    case "product_view":
    case "checkout_start":
      return {
        event: conversion.event,
        product: conversion.product[platform],
        sourcePath,
        eventId,
      };
  }
}
