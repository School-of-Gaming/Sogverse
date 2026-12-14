import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

import { CancelEnrolmentLanding } from "@/components/cancel-enrolment/cancel-enrolment-landing";
import { resolveCancelLink } from "@/lib/cancel-enrolment-link.server";
import { DEFAULT_LOCALE, isSupportedLocale } from "@/lib/constants/locales";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("metadata.pages");
  return {
    title: t("cancelEnrolment"),
    // A page about one family's place, reached from their own mail: nothing to
    // index and every reason not to be crawled.
    robots: { index: false, follow: false },
  };
}

/**
 * Landing page for the emailed cancel link (`/cancel/<enrollmentId>`), which
 * Klaviyo sends with a family's place.
 *
 * **Nothing happens on the GET.** Cancelling is the cancel route, behind a
 * button the parent presses, so a mail scanner following the link changes
 * nothing.
 *
 * Unlike `/seat-offer` the link carries no token: the session is the
 * credential. The proxy bounces a signed-out reader to sign-in and a locked
 * parent to the PIN, each carrying this path back, and lets a child's session
 * through, because the route sits outside every role prefix — so this page can
 * ask for the parent instead of the child landing on their own dashboard.
 *
 * **The state is resolved here, before the first frame**, so a dead link says
 * so immediately. The cancel route and its database function repeat every
 * ownership check, so this is the UI gate and nothing more.
 */
export default async function CancelEnrolmentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const rawLocale = await getLocale();
  const locale = isSupportedLocale(rawLocale) ? rawLocale : DEFAULT_LOCALE;
  const state = await resolveCancelLink(id, locale);
  return <CancelEnrolmentLanding enrollmentId={id} state={state} />;
}
