import { getLocale } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { ROUTES } from "@/lib/constants/routes";

// Trials are listed with every other product type, narrowed by type, so the
// segment their pages hang off lands on that list. Its query travels with it.
export default async function TrialsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  redirect({
    href: ROUTES.admin.productList("trial", await searchParams),
    locale: await getLocale(),
  });
}
