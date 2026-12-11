"use client";

import { Link } from "@/i18n/navigation";
import { Heading } from "@sog/ui";
import { useLocale, useTranslations } from "next-intl";
import {
  Coins,
  Building2,
  ReceiptText,
  UserMinus,
  UserRoundX,
  UserX,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/date-format";
import { groupLabel } from "@/lib/group-label";
import { useTimezone } from "@/providers";
import {
  PRODUCT_ISSUE_KINDS,
  type ProductAttention,
  type ProductIssue,
  type ProductIssueKind,
} from "./admin-dashboard-data";
import { PRODUCT_TYPE_PRESENTATION } from "./product-type-presentation";

/**
 * The queue, one card per product.
 *
 * The hierarchy is the admin's own: **which product needs me → what in it → who
 * it concerns.** So a card is a product, its lines are that product's problems
 * in priority order, and a group or a person is named inside the line rather
 * than being the thing you have to find first. The earlier design inverted that
 * — ten category lists, one product's three problems scattered across three of
 * them — and every fix started with the admin reassembling a product from its
 * pieces.
 *
 * **Nothing folds.** There is no "show all", no cap and no collapsed remainder:
 * an admin who does not see a row does not do the work, and the goal of the
 * panel is an empty one. A queue long enough to be uncomfortable is a queue
 * telling the truth about the platform, and hiding its tail would only make the
 * page feel better than the platform is.
 *
 * The grid is why this section is now the full width of the page. Cards tile two
 * and three across on the viewports admins actually work at, which is what makes
 * "no truncated names, nothing folded" affordable — the same content in a
 * two-thirds column was a single tall stack.
 */

interface IssuePresentation {
  icon: LucideIcon;
  /**
   * `warning` where somebody is already affected, `muted` where the cost is
   * still only a loose end — a group nobody is in and nobody teaches, a gedu fee
   * nobody has set, a municipality fee missing from a form. All three are real
   * and have to be fixed, but painting them the same colour as a child nobody is
   * teaching would flatten the ranking the card just spent its ordering on.
   *
   * **The split tracks the ranking rather than cutting across it**: the warning
   * kinds are a prefix of `PRODUCT_ISSUE_KINDS` and the muted ones are the rest,
   * so the colour and the order tell the same story and a reader who has learnt
   * one has learnt the other. A new kind therefore does not get to pick its tone
   * freely — its rank picks it, and a kind that wants a tone its neighbours do
   * not have is a kind that is ranked wrong.
   */
  tone: "warning" | "muted";
}

/**
 * Exported for the invariant test: the prefix property the doc comment above
 * asserts is a relationship between this map and `PRODUCT_ISSUE_KINDS`, and
 * nothing in the type system holds it, so a test has to read both.
 */
export const ISSUE_PRESENTATION: Record<ProductIssueKind, IssuePresentation> = {
  "unassigned-gamers": { icon: UserRoundX, tone: "warning" },
  "group-without-gedu": { icon: UserX, tone: "warning" },
  "waitlist-open-seats": { icon: Users, tone: "warning" },
  "dated-waitlist-open-seats": { icon: Users, tone: "warning" },
  // Deliberately the near-twin of the `UserX` two entries up: it is the same
  // fact about the same kind of thing — this group has no educator — and the
  // tone is what carries the difference between a group somebody is enrolled in
  // and one with nobody in it at all.
  "empty-group-without-gedu": { icon: UserMinus, tone: "muted" },
  "missing-gedu-fee": { icon: Coins, tone: "muted" },
  "missing-municipality-fee": { icon: Building2, tone: "muted" },
  // A receipt rather than the `Building2` above it: the two lines are adjacent
  // and say almost the same thing, so repeating the glyph would leave the pair
  // reading as one sentence printed twice. What differs is what is missing — a
  // price the city pays, and the party the invoice is addressed to.
  "missing-invoice-customer": { icon: ReceiptText, tone: "muted" },
};

/** Rank of an issue kind — lower is worse. Drives both sorts on this page. */
function severityOf(kind: ProductIssueKind): number {
  return PRODUCT_ISSUE_KINDS.indexOf(kind);
}

/**
 * Worst problem first; then the product with more of them; then by name so the
 * order is stable between two products in identical trouble.
 */
function compareProducts(a: ProductAttention, b: ProductAttention): number {
  const worstA = Math.min(...a.issues.map((issue) => severityOf(issue.kind)));
  const worstB = Math.min(...b.issues.map((issue) => severityOf(issue.kind)));
  if (worstA !== worstB) return worstA - worstB;
  if (a.issues.length !== b.issues.length) return b.issues.length - a.issues.length;
  return a.name.localeCompare(b.name);
}

export function ProductAttentionGrid({
  products,
}: {
  products: readonly ProductAttention[];
}) {
  const t = useTranslations("admin.dashboard.attention");
  // Sorted here rather than trusted from the feed: the ranking is a property of
  // the design, so a shell handing the products over in a different order would
  // silently change what the page means.
  const ordered = [...products].sort(compareProducts);

  return (
    <section aria-label={t("productsLabel")} className="space-y-3">
      <div className="flex items-baseline gap-2">
        <Heading level={3} step="label">{t("productsHeading")}</Heading>
        <span className="text-xs font-normal text-muted-foreground">
          {ordered.length}
        </span>
      </div>
      <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
        {ordered.map((product) => (
          <li key={product.productId}>
            <ProductCard product={product} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProductCard({ product }: { product: ProductAttention }) {
  const tType = useTranslations("admin.products.types");
  const presentation = PRODUCT_TYPE_PRESENTATION[product.productType];
  const Icon = presentation.icon;
  const issues = [...product.issues].sort(
    (a, b) => severityOf(a.kind) - severityOf(b.kind),
  );
  // Built outside the JSX: it is two translated values joined by a separator,
  // and the separator is the only literal in it.
  const title = `${tType(`${presentation.i18nKey}.label`)} · ${product.name}`;

  return (
    <Link
      href={product.href}
      title={title}
      className="flex h-full flex-col gap-2 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-hover"
    >
      <span className="flex items-start gap-2">
        {/* The same tinted sidebar glyph the schedule chips and the key wear.
            The card used to carry a bare colour bar, which meant the one section
            an admin reads first was the one section whose colour nothing on the
            page explained. `mt-0.5` lines it up with the first line of a name
            that wraps to two. */}
        <Icon
          className={cn("mt-0.5 h-4 w-4 shrink-0", presentation.text)}
          aria-hidden
        />
        {/* Wraps rather than truncates. A product's name is how an admin knows
            which of five Minecraft clubs this is, so it is the last thing on the
            card that may be shortened — and since it may not be, the card grows
            instead. */}
        <span className="text-sm font-medium leading-snug">{product.name}</span>
      </span>

      <ul className="space-y-1">
        {issues.map((issue) => (
          <li key={issue.id}>
            <IssueLine issue={issue} />
          </li>
        ))}
      </ul>
    </Link>
  );
}

/**
 * One issue's sentence, chosen by its `kind`.
 *
 * A `switch` rather than a key built by string surgery: the kinds are kebab-case
 * on the wire and camelCase in the catalog, and each carries a different set of
 * values, so this is the one place where the two vocabularies are matched up and
 * the compiler checks every arm of it. Adding a kind fails here until it is
 * given a message.
 */
function useIssueText(issue: ProductIssue): string {
  const t = useTranslations("admin.dashboard.attention.issues");
  const c = useTranslations("common");
  const formatFallback = (letter: string) =>
    c("groupFallbackName", { letter });
  const locale = useLocale();
  const timeZone = useTimezone();

  switch (issue.kind) {
    case "unassigned-gamers":
      return t("unassignedGamers", { count: issue.values.count });
    case "group-without-gedu": {
      // The card's heading is the product, so the line names only the group —
      // and nothing at all for a product's only, unnamed group.
      const group = groupLabel(issue.values.group, formatFallback);
      return group === null
        ? t("onlyGroupWithoutGedu")
        : t("groupWithoutGedu", { group });
    }
    case "waitlist-open-seats":
      // Two sentences rather than one with a zero-arm, because "· 0 awaiting an
      // answer" is a clause about nothing, and every locale would have to spell
      // out how to suppress it. The common case — nobody has been asked yet —
      // keeps the line it always had.
      return issue.values.offers > 0
        ? t("waitlistOpenSeatsWithOffers", {
            waiting: issue.values.waiting,
            open: issue.values.open,
            offers: issue.values.offers,
          })
        : t("waitlistOpenSeats", {
            waiting: issue.values.waiting,
            open: issue.values.open,
          });
    case "dated-waitlist-open-seats": {
      // The date has a time of day, so it is the reader's own clock.
      const when = formatDate(issue.values.startsAt, locale, {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone,
      });
      return issue.values.offers > 0
        ? t("datedWaitlistOpenSeatsWithOffers", {
            when,
            waiting: issue.values.waiting,
            open: issue.values.open,
            offers: issue.values.offers,
          })
        : t("datedWaitlistOpenSeats", {
            when,
            waiting: issue.values.waiting,
            open: issue.values.open,
          });
    }
    case "empty-group-without-gedu": {
      const group = groupLabel(issue.values.group, formatFallback);
      return group === null
        ? t("emptyOnlyGroupWithoutGedu")
        : t("emptyGroupWithoutGedu", { group });
    }
    case "missing-gedu-fee":
      return t("missingGeduFee");
    case "missing-municipality-fee":
      return t("missingMunicipalityFee");
    case "missing-invoice-customer":
      return t("missingInvoiceCustomer");
  }
}

function IssueLine({ issue }: { issue: ProductIssue }) {
  const presentation = ISSUE_PRESENTATION[issue.kind];
  const Icon = presentation.icon;
  const text = useIssueText(issue);

  return (
    <span className="flex items-start gap-1.5 text-xs leading-snug">
      <Icon
        className={cn(
          "mt-0.5 h-3.5 w-3.5 shrink-0",
          presentation.tone === "warning"
            ? "text-warning"
            : "text-muted-foreground",
        )}
        aria-hidden
      />
      <span
        className={
          presentation.tone === "warning"
            ? "text-foreground"
            : "text-muted-foreground"
        }
      >
        {text}
      </span>
    </span>
  );
}
