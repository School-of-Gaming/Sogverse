"use client";

import { useLocale, useTranslations } from "next-intl";
import { Card } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import { ROUTES } from "@/lib/constants/routes";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/date-format";
import { useTimezone } from "@/providers";
import type {
  AdminLeavingFeedback,
  LeavingPlace,
} from "@/services/leaving-feedback/leaving-feedback.service";
import { FeedbackShell } from "./feedback-shell";

/**
 * The table's columns from `lg`: when, the product, who held the place, the
 * reason and what became of the place. Below `lg` a row is a single column,
 * its cells one over the other.
 */
const ROW_GRID =
  "grid gap-y-0.5 lg:grid-cols-[7rem_minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1.5fr)_minmax(0,1.5fr)] lg:items-baseline lg:gap-x-4";

const COLUMNS = ["date", "product", "who", "reason", "place"] as const;

/**
 * **Why parents cancelled** — every answer a parent gave when cancelling,
 * newest first, each with what has since become of the place.
 */
export function FeedbackLeavingPage({ rows }: { rows: AdminLeavingFeedback[] }) {
  const t = useTranslations("admin.feedback");

  return (
    <FeedbackShell
      title={t("leaving.title")}
      subtitle={t("sources.parentLeaving")}
      back={{ view: "overview" }}
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <LeavingTable rows={rows} />
      )}
    </FeedbackShell>
  );
}

function LeavingTable({ rows }: { rows: AdminLeavingFeedback[] }) {
  const t = useTranslations("admin.feedback.leaving");

  return (
    <Card role="table" aria-label={t("title")}>
      <div
        role="rowgroup"
        className="sticky top-[var(--header-height)] z-10 hidden rounded-t-lg border-b border-border bg-card lg:block"
      >
        <div role="row" className={cn(ROW_GRID, "px-4 py-2")}>
          {COLUMNS.map((column) => (
            <div key={column} role="columnheader" className="text-xs font-medium text-muted-foreground">
              {t(`columns.${column}`)}
            </div>
          ))}
        </div>
      </div>
      <div className="divide-y divide-border">
        {rows.map((row) => (
          <LeavingRow key={row.id} row={row} />
        ))}
      </div>
    </Card>
  );
}

function LeavingRow({ row }: { row: AdminLeavingFeedback }) {
  const t = useTranslations("admin.feedback.leaving");
  const locale = useLocale();
  const timeZone = useTimezone();
  const linkClass = "hover:underline";

  return (
    <div role="rowgroup" className="space-y-2 px-4 py-3">
      <div role="row" className={ROW_GRID}>
        <div role="cell" className="text-sm tabular-nums text-muted-foreground">
          {formatDate(row.givenAt, locale, { dateStyle: "medium", timeZone })}
        </div>
        <div role="cell" className="min-w-0 text-sm">
          <Link href={ROUTES.admin.product(row.product.type, row.product.id)} className={linkClass}>
            {row.product.name}
          </Link>
        </div>
        <div role="cell" className="min-w-0 text-sm font-medium">
          <Link href={ROUTES.admin.user(row.participant.id)} className={linkClass}>
            {row.participant.name}
          </Link>
        </div>
        <div role="cell" className={cn("text-sm", row.reason === null && "text-muted-foreground")}>
          {row.reason === null ? t("noReason") : t(`reasons.${row.reason}`)}
        </div>
        <div role="cell" className="text-sm">
          <PlaceText place={row.place} />
        </div>
      </div>
      {row.comment !== null && (
        <div role="row">
          <div role="cell" aria-colspan={COLUMNS.length}>
            <blockquote className="whitespace-pre-wrap border-l-2 border-world pl-3 text-sm">
              {row.comment}
            </blockquote>
          </div>
        </div>
      )}
    </div>
  );
}

function PlaceText({ place }: { place: LeavingPlace }) {
  const t = useTranslations("admin.feedback.leaving.place");
  const locale = useLocale();
  const timeZone = useTimezone();
  const date = (at: string) => formatDate(at, locale, { dateStyle: "medium", timeZone });

  switch (place.kind) {
    case "ended":
      return t("ended", { date: date(place.at) });
    case "ending":
      return place.at === null ? t("ending") : t("endsOn", { date: date(place.at) });
    case "waitlisted":
      return t("waitlisted");
    case "held":
      return t("held");
  }
}
