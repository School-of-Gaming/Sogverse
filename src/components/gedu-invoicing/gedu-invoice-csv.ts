import { formattingLocale, type SupportedLocale } from "@/lib/constants/locales";
import { groupLabel, type GroupFallbackFormatter } from "@/lib/group-label";
import {
  compareGroupNaming,
  type GeduInvoice,
  type GeduInvoiceClub,
  type GeduInvoiceLine,
} from "./build-gedu-invoicing";
import {
  holidayLabel,
  otherGeduName,
  STATUS_LABEL_KEY,
  type GeduInvoicingTranslator,
} from "./gedu-invoice-export";
import { ROLE_LABEL_KEY, SEGMENT_LABEL_KEY } from "./gedu-invoicing-labels";

/**
 * One gedu's month as CSV: raw rows for the gedu's own spreadsheet.
 *
 * **One row per dated line, of every kind** — paid, not recorded, upcoming,
 * cancelled, away and holiday — sorted by date, then club, so the file is the page's
 * dates laid flat. A line that does not pay carries an amount of `0,00`, so the
 * amount column sums to the invoice total; a line whose club has no fee set
 * leaves both money cells blank, because an unset fee is never zero.
 *
 * **Written for a Finnish Excel opened by double-click**, whatever the page's
 * locale: a byte-order mark so Excel reads UTF-8, semicolons because the comma
 * is the decimal separator there, a decimal comma with two decimals and no
 * thousands separator, CRLF line ends, and RFC 4180 quoting. The words —
 * headers, segments, roles, statuses — are in the page's locale.
 *
 * Pure: no clock, no I/O. The result is the whole file as a string, BOM
 * included, for a `text/csv; charset=utf-8` response.
 */
export function buildGeduInvoiceCsv({
  invoice,
  locale,
  t,
  formatGroupFallback,
}: {
  invoice: GeduInvoice;
  /** For ordering club names on a shared date the way the reader sorts them. */
  locale: SupportedLocale;
  t: GeduInvoicingTranslator;
  /** Labels an unnamed group among several, in the page's locale. */
  formatGroupFallback: GroupFallbackFormatter;
}): string {
  const header = [
    t("export.columnDate"),
    t("export.columnWeek"),
    t("export.columnSegment"),
    t("columnClub"),
    t("export.columnGroup"),
    t("export.columnLocation"),
    t("columnRole"),
    t("export.columnStatus"),
    t("export.columnOtherGedu"),
    t("export.columnFeeExclVat"),
    t("export.columnAmountExclVat"),
  ];

  const rows = csvLines(invoice, locale).map(({ club, line }) => [
    line.date,
    String(line.isoWeek),
    t(SEGMENT_LABEL_KEY[club.segment]),
    csvText(club.name),
    // Empty for a club's only, unnamed group, which has no label to give.
    csvText(groupLabel(line.groupNaming, formatGroupFallback) ?? ""),
    csvText(club.locationName ?? ""),
    t(ROLE_LABEL_KEY[club.role]),
    line.kind === "holiday"
      ? holidayLabel(line, t)
      : t(STATUS_LABEL_KEY[line.kind]),
    csvText(otherGeduName(line) ?? ""),
    club.feeCents === null ? "" : csvMoney(club.feeCents),
    club.feeCents === null
      ? ""
      : csvMoney(line.kind === "paid" ? club.feeCents : 0),
  ]);

  return (
    BYTE_ORDER_MARK +
    [header, ...rows]
      .map((fields) => fields.map(csvField).join(DELIMITER) + LINE_END)
      .join("")
  );
}

/** Every dated line of the month with the club line it sits under, in file order. */
export function csvLines(
  invoice: GeduInvoice,
  locale: SupportedLocale,
): { club: GeduInvoiceClub; line: GeduInvoiceLine }[] {
  return invoice.clubs
    .flatMap((club) => club.lines.map((line) => ({ club, line })))
    .sort(
      (a, b) =>
        // ISO dates order as strings.
        compare(a.line.date, b.line.date) ||
        a.club.name.localeCompare(b.club.name, formattingLocale(locale)) ||
        compareGroupNaming(a.line.groupNaming, b.line.groupNaming, locale) ||
        // Primary before assistant, as the page orders a club's two lines.
        ROLE_RANK[a.club.role] - ROLE_RANK[b.club.role] ||
        compare(a.club.productId, b.club.productId),
    );
}

/** Cents as `1234,50`: decimal comma, two decimals, no thousands separator. */
export function csvMoney(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new Error(`csvMoney: not a non-negative integer of cents: ${cents}`);
  }
  const euros = Math.floor(cents / 100);
  const rest = cents % 100;
  return `${euros},${String(rest).padStart(2, "0")}`;
}

/**
 * A cell somebody typed — a club, group or location name, a gedu's name —
 * made inert for a spreadsheet: a value opening with a character Excel reads
 * as the start of a formula gets a leading `'`, so it is shown as text rather
 * than evaluated (OWASP's CSV injection rule). Cells the file generates itself
 * — dates, weeks, money, the localised words — never need it and never get it.
 */
export function csvText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** RFC 4180: quote a field holding the delimiter, a quote or a line break. */
export function csvField(value: string): string {
  return /[;"\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

const ROLE_RANK = { primary: 0, assistant: 1 } as const satisfies Record<
  GeduInvoiceClub["role"],
  number
>;

const BYTE_ORDER_MARK = "\uFEFF";
const DELIMITER = ";";
const LINE_END = "\r\n";

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
