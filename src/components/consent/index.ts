/**
 * Cookie consent: the question, the answer, and everything gated on it.
 *
 * `ConsentProvider` holds the answer (seeded on the server by
 * `getServerConsent()` from `@/lib/consent.server`); `ConsentBanner` asks;
 * `AnalyticsScripts` and `GoogleTagManager` are the two things the answer
 * switches on; `GtmProductView` and `useGtmCheckoutStart` report a product
 * page's moments, and `useAdEventPush` the ones a form or panel commits;
 * `PrivacyChoicesLink` is the way back to the question.
 */
export { AnalyticsScripts } from "./analytics-scripts";
export { ConsentBanner } from "./consent-banner";
export {
  ConsentBannerView,
  type ConsentBannerPlacement,
} from "./consent-banner-view";
export {
  ConsentProvider,
  useConsent,
  useConsentOptional,
} from "./consent-provider";
export {
  GoogleTagManager,
  GtmProductView,
  useAdEventPush,
  useGtmCheckoutStart,
} from "./google-tag-manager";
export { PrivacyChoicesLink } from "./privacy-choices-link";
