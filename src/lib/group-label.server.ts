import "server-only";
import { createTranslator } from "use-intl/core";
import type { SupportedLocale } from "@/lib/constants/locales";
import { loadNamespace } from "@/i18n/namespace-loader";
import { commonMessages } from "@/i18n/namespaces/common";
import type { GroupFallbackFormatter } from "@/lib/group-label";

/**
 * The fallback label's formatter for a reader outside React — a route writing
 * a mail or a file — worded through the shared `common.groupFallbackName` in
 * that reader's locale.
 */
export async function getGroupFallbackFormatter(
  locale: SupportedLocale,
): Promise<GroupFallbackFormatter> {
  const common = await loadNamespace(commonMessages, locale);
  const t = createTranslator({ locale, messages: { common }, namespace: "common" });
  return (letter) => t("groupFallbackName", { letter });
}
