"use client";

import { useLocale, useTranslations } from "next-intl";
import { useNow, useTimezone } from "@/providers";
import { resolveLocale } from "@/lib/constants/locales";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import { useTopicLabel } from "@/lib/products/use-topic-label";
import { catalogueImageSrc } from "@/lib/images/catalogue-image-url";
import { DEFAULT_CURRENCY } from "@/lib/constants/currency";
import type { ProductBrowseRow } from "@/types";
import type {
  SeatCounts,
} from "@/services/enrollments/enrollments.service";
import { deriveRegistrationState } from "./derive-registration-state";
import { formatProductLocation } from "@/lib/products/format-product-location";
import { productPageHref } from "@/lib/products/product-page-href";
import { audienceLabelKey } from "@/lib/products/product-audience";
import { formatProductPrice, statesAPrice } from "./format-product-price";
import {
  formatProductSchedule,
  pageZoneAbbrev,
  SCHEDULE_PART_SEPARATOR,
  scheduleCardLines,
  withTz,
  type ProductScheduleSummary,
} from "@/lib/products/format-product-schedule";
import { formatInTimeZone } from "date-fns-tz";
import { formatCompactDateRange } from "@/lib/date-format";
import {
  type BrowseCardFooterLeft,
  type LocationLine,
  type ProductBrowseCardViewProps,
} from "./browse-card-shell";
import { ProductBrowseCardView } from "./product-browse-card-view";
import { productTagLabelKey } from "./product-tag";
import type { AppHref } from "@/lib/constants/routes";

interface ProductBrowseCardProps {
  product: ProductBrowseRow;
  /**
   * Seat counts for this product. Pre-fetched at the browse-page
   * level (one query for the whole grid) and threaded through. `null` while
   * the counts query is in flight — card falls back to 0/0/0.
   */
  counts?: SeatCounts | null;
  /**
   * Detail-page URL override. Defaults to the product's own page at the
   * reader's locale (`productPageHref`) — the storefront `/shop/[id]`, or a
   * municipality club's page under its town's `/schools/<slug>`; the
   * per-municipality schools page passes the slug the reader is on, so the
   * card, and the detail page it opens, stay in that URL namespace.
   */
  detailHref?: AppHref;
  /**
   * True when rendered on a single-municipality page, where the municipality is
   * already named in the page header. An online muni club then drops its
   * (redundant) municipality name and shows the generic "Online" label, like
   * any other online product.
   */
  municipalityScoped?: boolean;
  /** The title's outline level, the view's to default. */
  titleLevel?: ProductBrowseCardViewProps["titleLevel"];
}

// Adapter: resolves a `ProductBrowseRow` into the display props
// `ProductBrowseCardView` consumes. All locale / currency / time /
// seat-count lookups happen here, and so do the two resolutions the row
// cannot hand over as-is — the image path into a URL and the tag into a
// value-plus-label pair — so the View stays purely presentational. That's
// what lets the UI Components page render every state by hand without forging
// a full BrowseRow, and it is why the View renders no message keys of its own.
export function ProductBrowseCard({
  product,
  counts,
  detailHref,
  municipalityScoped = false,
  titleLevel,
}: ProductBrowseCardProps) {
  const viewProps = useBrowseCardViewProps(
    product,
    counts,
    detailHref,
    municipalityScoped,
  );
  return <ProductBrowseCardView {...viewProps} titleLevel={titleLevel} />;
}

/**
 * The row→view-props resolution above, as a hook.
 *
 * Split out of the component so a surface that already holds a row can build
 * the same props without going through the card — and so a component that is a
 * hook call plus a view stays exactly that.
 */
export function useBrowseCardViewProps(
  product: ProductBrowseRow,
  counts: SeatCounts | null | undefined,
  detailHref: AppHref | undefined,
  municipalityScoped: boolean,
): ProductBrowseCardViewProps {
  const t = useTranslations("productBrowse.card");
  // Shared with the filter chips and the detail page's overview card, so the
  // words a parent filtered by are the words the card answers with.
  const tAudience = useTranslations("productAudience");
  // Same namespace the detail page's hero and tag note read, so one product
  // wears one word wherever a family meets it.
  const tTag = useTranslations("productTag");
  const uiLocale = resolveLocale(useLocale());
  const timeZone = useTimezone();
  // `useNow()` is seeded server-side at request time, so SSR and the first
  // client render agree — no hydration drift in the converted schedule.
  const now = useNow();
  const topicLabel = useTopicLabel();
  const currency = DEFAULT_CURRENCY;

  const tr = resolveRequiredTranslation(
    product.product_translations,
    uiLocale,
  );

  // Only seats count. A parent part-way through Stripe Checkout holds nothing —
  // the seat starts when the payment lands —
  // so this count and the capacity gate in the database read the same rows.
  // On a trial, whose cap is per session, it is the roomiest session's.
  const participationsCount = counts?.heldAgainstCap ?? 0;

  const state = deriveRegistrationState({
    product,
    now,
    participationsCount,
  });

  const schedule = formatProductSchedule({ product, locale: uiLocale, timeZone, now });

  const { whenLead, whenDetail } = useWhenLines(product, schedule);

  // Muni clubs are externally funded — the footer shows a seat-fill bar instead
  // of a price. `total: null` (no seat count set yet) renders nothing, leaving
  // the footer-left empty; every other product states its price there.
  //
  // This bar is the only seat information on any browse card. Nothing else here
  // reads `seat_count`, deliberately: caps are legal on every product type, and
  // a capacity printed on a capped non-muni product reads as availability and
  // is at its most misleading on a product that is full. Fullness belongs to the details page.
  //
  // **The guard is what makes the price line's missing external shape a
  // compile-time fact rather than a convention.** It asks the one question two
  // surfaces need answered the same way — this footer, and the grid's price
  // filter, which has to know that a product billed off-platform states no
  // price to filter on — and it answers it as a narrowing, so the formatter
  // below type-checks only on the branch where a price exists. Drop the guard
  // and the call stops compiling, which is the point.
  const footerLeft: BrowseCardFooterLeft = statesAPrice(product)
    ? {
        kind: "price",
        price: formatProductPrice({
          prices: product.product_prices,
          billingMode: product.billing_mode,
          productType: product.product_type,
          currency,
          locale: uiLocale,
        }),
      }
    : {
        kind: "seats",
        seats: {
          filled: participationsCount,
          total: product.seat_count,
          waitlistEnabled: product.waitlist_enabled,
        },
      };

  // The badge-or-nothing decision (gamers-only stays unbadged) lives in
  // product-audience.ts with the rest of the audience vocabulary, so this
  // card, the overview card and the style-guide grid cannot drift apart.
  const audienceLabelMessageKey = audienceLabelKey(product);
  const audienceLabel =
    audienceLabelMessageKey === null ? null : tAudience(audienceLabelMessageKey);

  const locationLine = resolveLocationLine(
    product,
    t("online"),
    uiLocale,
    municipalityScoped,
  );

  return {
    name: tr.name,
    productType: product.product_type,
    description: tr.short_description,
    // The shared row-level resolution owns the empty-string-means-no-image
    // rule; null paints the wordmark banner.
    imageSrc: catalogueImageSrc("product", product.image_path),
    // The value travels with the label because the view picks the chip's icon
    // from it; two loose props could be handed a label belonging to a
    // different tag. Null is untagged, which is most products.
    tag:
      product.tag === null
        ? null
        : { value: product.tag, label: tTag(productTagLabelKey(product.tag)) },
    topicLabel: topicLabel(product.topic),
    whenLead,
    whenDetail,
    ageLine:
      product.min_age !== null && product.max_age !== null
        ? t("ages", { min: product.min_age, max: product.max_age })
        : null,
    audienceLabel,
    locationLine,
    spokenLanguageCode: product.spoken_language_code,
    footerLeft,
    state,
    detailHref: detailHref ?? productPageHref(product, uiLocale),
  };
}

/** The `weekly` message's select keys, by weekday index (0=Mon..6=Sun). */
const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/**
 * A product's when, as a browse card leads with it.
 *
 * Every time in it is the shared schedule formatter's, already in the viewer's
 * zone, with the zone named on the same terms as every other card line; this
 * only words it for the card's first line:
 *
 * - **A weekly club** reads as a habit: "Thursdays · 18:00–19:30". A time that
 *   recurs on several days keeps the formatter's short list ("Mon, Wed ·
 *   16:00–17:30").
 * - **A camp** leads with its dates ("27–30 Dec"); its weekdays and times
 *   drop to the detail line. How many days hold a session is not stated: that
 *   count is the database's session plan (holidays left out), which the browse
 *   read does not carry, and walking the weekdays here would be a second
 *   expansion of it.
 * - **An event** leads with its date and time, the line it always had.
 */
export function useWhenLines(
  product: ProductBrowseRow,
  schedule: ProductScheduleSummary,
): { whenLead: string; whenDetail: string | null } {
  const t = useTranslations("productBrowse.card");
  const uiLocale = resolveLocale(useLocale());
  const timeZone = useTimezone();
  const now = useNow();

  switch (schedule.kind) {
    case "tbd":
      // The admin form refuses a product with no schedule, so none is listed.
      throw new Error("A listed product always has a schedule");
    case "recurring": {
      const line = schedule.groups
        .map((group) => {
          const days =
            group.weekdays.length === 1
              ? t("weekly", { day: WEEKDAY_KEYS[group.weekdays[0]] })
              : group.weekdaysLabel;
          return `${days}${SCHEDULE_PART_SEPARATOR}${group.startTime}–${group.endTime}`;
        })
        .join(", ");
      return { whenLead: withTz(line, pageZoneAbbrev(schedule)), whenDetail: null };
    }
    case "ranged": {
      const { start_date: start, end_date: end } = product;
      // A camp's end date is required by the schema (only a weekly club may
      // run open-ended); the generated type cannot say so.
      if (end === null) {
        throw new Error("A ranged schedule belongs to a camp, which has an end date");
      }
      // The formatter's second line, where it has one, is the camp's weekdays
      // and times.
      const lines = scheduleCardLines(schedule);
      return {
        whenLead: formatCompactDateRange(
          start,
          end,
          uiLocale,
          formatInTimeZone(now, timeZone, "yyyy-MM-dd"),
        ),
        whenDetail: lines.length > 1 ? lines[1] : null,
      };
    }
    case "single":
      return { whenLead: scheduleCardLines(schedule)[0], whenDetail: null };
  }
}

// Card stays compact: site name only (no parent) for in-person, the site
// name and "Online" beside it for hybrid, city name for online municipality
// clubs, and a generic "Online" label for online non-muni products. The online row shows even though it's
// content-light — the parallel structure keeps every card visually
// stable across formats so the eye lands on the same meta line.
//
// `municipalityScoped` collapses an online muni club's city name to the generic
// "Online" label: on a single-municipality page the name is already in the page
// header, so repeating it on every card is noise.
function resolveLocationLine(
  product: ProductBrowseRow,
  onlineLabel: string,
  locale: string,
  municipalityScoped: boolean,
): LocationLine {
  const loc = formatProductLocation(product, locale);
  if (!loc) return { kind: "online", label: onlineLabel };
  if (loc.kind === "site") {
    return product.delivery_mode === "hybrid"
      ? { kind: "hybrid", label: loc.site, onlineLabel }
      : { kind: "in_person", label: loc.site };
  }
  if (municipalityScoped) return { kind: "online", label: onlineLabel };
  return { kind: "online_muni", label: loc.name };
}

