import { z } from "zod";
import type { SupportedLocale } from "@/lib/constants/locales";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import {
  groupFallbackOrdinal,
  groupLabel,
  type GroupFallbackFormatter,
} from "@/lib/group-label";
import { Constants, type DeliveryMode, type ProductType } from "@/types";

/**
 * Who answered, and through which channel. One question asked two ways is two
 * instruments, so a source is what keeps a gamer's own answer from ever being
 * averaged with a parent's answer about the same session.
 *
 * Only `gamer_online` is collected today. The admin page reads every figure
 * per source, so a new instrument (a parent's answer from the report mail, a
 * gamer's answer about an in-person session) joins as a new member here and a
 * new reader of its own table, without reshaping what the page already draws.
 */
export const FEEDBACK_SOURCES = ["gamer_online"] as const;

export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];

/** How a Gedu stood at the session an answer is about. */
export type AdminFeedbackGeduRole = "primary" | "assistant" | "substitute";

export interface AdminFeedbackGedu {
  id: string;
  name: string;
  role: AdminFeedbackGeduRole;
}

/** The product and group a session belongs to. */
export interface AdminFeedbackGroupRef {
  groupId: string;
  /**
   * What the group is called, in the reader's language: its name, or its
   * letter among its product's several groups — null for a product's only
   * group when it is unnamed, which is named by its product alone.
   */
  groupLabel: string | null;
  productId: string;
  productName: string;
  productType: ProductType;
  deliveryMode: DeliveryMode;
}

/**
 * One respondent's answer about one session.
 *
 * `answers` carries the stored item keys as they are, including keys the
 * source's catalogue has since retired: the reader ignores what it does not
 * know, exactly as the column's own comment says. A response with no rating
 * and no note is never sent.
 */
export interface AdminFeedbackResponse extends AdminFeedbackGroupRef {
  source: FeedbackSource;
  /** The session's day in its product's timezone, `YYYY-MM-DD`. */
  sessionDate: string;
  /** The gamer who answered, by first name alone: the UI never shows a gamer's surname. */
  respondent: { id: string; firstName: string };
  /** Every Gedu expected at that session; empty when none can be resolved. */
  gedus: AdminFeedbackGedu[];
  answers: Record<string, number>;
  note: string;
  /**
   * Whether this response counts toward the response rate: its session has a
   * recorded register that marks the respondent present. The rate is then
   * "of the gamers marked present, how many answered", and can never pass
   * 100%; a session nobody took the register for, or a gamer marked absent
   * who answered anyway, still counts everywhere else.
   */
  countsTowardRate: boolean;
  /** When the response was last saved — the last Done wins. */
  submittedAt: string;
}

/**
 * One session that could have produced responses for a source, with how many
 * could have answered. The denominator of the response rate: for
 * `gamer_online` it is every recorded online session in the range, with its
 * gamers marked present.
 */
export interface AdminFeedbackSession extends AdminFeedbackGroupRef {
  source: FeedbackSource;
  sessionDate: string;
  eligibleCount: number;
  gedus: AdminFeedbackGedu[];
}

/** Everything the admin feedback page draws, for one inclusive range of session days. */
export interface AdminFeedbackDataset {
  responses: AdminFeedbackResponse[];
  sessions: AdminFeedbackSession[];
}

/**
 * Runtime contract for `get_admin_session_feedback`, written from its body.
 * The generated type is `Json`, so this schema is the structure, and the db
 * test parses real Postgres output through it.
 *
 * The wire differs from the interfaces above in two fields: a product's name is
 * per locale in the database, so every entry carries the product's whole
 * translations array, and a group carries its name and fallback ordinal; and
 * {@link adminFeedbackDatasetFromRpc} names both in the reader's language.
 */
const productTranslation = z.object({ locale: z.string(), name: z.string() });

const adminFeedbackGedu = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(["primary", "assistant", "substitute"]),
}) satisfies z.ZodType<AdminFeedbackGedu>;

const wireEntry = {
  source: z.enum(FEEDBACK_SOURCES),
  groupId: z.string(),
  groupName: z.string().nullable(),
  groupFallbackOrdinal,
  productId: z.string(),
  productTranslations: z.array(productTranslation),
  productType: z.enum(Constants.public.Enums.product_type),
  deliveryMode: z.enum(Constants.public.Enums.delivery_mode),
  sessionDate: z.string(),
  gedus: z.array(adminFeedbackGedu),
};

export const adminFeedbackRpcResult = z.object({
  responses: z.array(
    z.object({
      ...wireEntry,
      respondent: z.object({ id: z.string(), firstName: z.string() }),
      answers: z.record(z.string(), z.number()),
      note: z.string(),
      countsTowardRate: z.boolean(),
      submittedAt: z.string(),
    }),
  ),
  sessions: z.array(
    z.object({
      ...wireEntry,
      eligibleCount: z.number().int().nonnegative(),
    }),
  ),
});

export type AdminFeedbackRpcResult = z.infer<typeof adminFeedbackRpcResult>;

type ProductTranslation = z.infer<typeof productTranslation>;

/**
 * One wire entry with its translations array swapped for the resolved product
 * name, and its group's name and ordinal for the group's label.
 */
function withNames<
  T extends {
    productTranslations: ProductTranslation[];
    groupName: string | null;
    groupFallbackOrdinal: number | null;
  },
>(
  entry: T,
  locale: SupportedLocale,
  formatFallback: GroupFallbackFormatter,
): Omit<T, "productTranslations" | "groupName" | "groupFallbackOrdinal"> & {
  productName: string;
  groupLabel: string | null;
} {
  const { productTranslations, groupName, groupFallbackOrdinal, ...rest } = entry;
  const productName = resolveRequiredTranslation(productTranslations, locale).name;
  return {
    ...rest,
    productName,
    groupLabel: groupLabel(
      { name: groupName, fallbackOrdinal: groupFallbackOrdinal },
      formatFallback,
    ),
  };
}

/**
 * The RPC's document as the page's dataset, every product named in `locale`
 * by the fallback every product name follows (the locale, then English, then
 * the first translation present), and every group labelled with the reader's
 * `formatFallback`.
 */
export function adminFeedbackDatasetFromRpc(
  raw: unknown,
  locale: SupportedLocale,
  formatFallback: GroupFallbackFormatter,
): AdminFeedbackDataset {
  const parsed = adminFeedbackRpcResult.parse(raw);
  const named = <T extends Parameters<typeof withNames>[0]>(entry: T) =>
    withNames(entry, locale, formatFallback);
  return {
    responses: parsed.responses.map(named),
    sessions: parsed.sessions.map(named),
  };
}
