import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { localizedPageMetadata } from "@/lib/metadata/localized-page";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";
import { readPhoneFieldSetup } from "@/lib/phone-field-setup.server";
import { RegisterGeduForm } from "@/components/auth";
import { readReturnTarget } from "@/lib/navigation/return-target";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("metadata");
  return {
    ...(await localizedPageMetadata(AUTH_STEP_PAGES.registerGedu, await getLocale())),
    title: t("pages.registerGedu"),
    description: t("descriptions.registerGedu"),
  };
}

/** The return target is read server-side — see the note on the register page. */
export default async function RegisterGeduPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Nothing here is prefetched. The language checkboxes enumerate the
  // `spoken_language` enum, a compile-time constant, so they paint complete on
  // the first frame with no read behind them. Coverage needs no prefetch
  // either: the field renders a fixed-height, initially-empty chip box, and
  // opening its dialog reads one indexed level of the tree.
  const [query, phoneField] = await Promise.all([searchParams, readPhoneFieldSetup()]);

  return (
    <RegisterGeduForm
      resolvedTarget={readReturnTarget(query)}
      phoneField={phoneField}
    />
  );
}
