import { roleAwareName } from "@/components/admin/person-name";
import { seatAnswer } from "@/lib/constants/enrollments";
import type { SupportedLocale } from "@/lib/constants/locales";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import { walkPages } from "@/lib/supabase/paging";
import type {
  AppSupabaseClient,
  LeavingReason,
  ProductType,
  SeatEndCause,
} from "@/types";

/**
 * What became of the seat a parent was cancelling, read now: ended, ending on
 * the date its subscription runs to (`null` where Stripe sent no period end),
 * ended by an admin moving the family to the waitlist, or still held — a parent
 * sent to Stripe who backed out.
 */
export type LeavingPlace =
  | { kind: "ended"; at: string }
  | { kind: "ending"; at: string }
  | { kind: "waitlisted" }
  | { kind: "held" };

/** One answer a parent gave when cancelling, for the admin feedback pages. */
export interface AdminLeavingFeedback {
  id: string;
  givenAt: string;
  reason: LeavingReason | null;
  comment: string | null;
  product: { id: string; type: ProductType; name: string };
  /** Who held the place: a gamer, or the adult on their own place. */
  participant: { id: string; name: string };
  place: LeavingPlace;
}

/**
 * What the seat is now, from the seat — whether it holds its place, the
 * database's answer — and its subscription.
 */
export function leavingPlace(
  seat: { ended_at: string | null; is_held: boolean | null; end_cause: SeatEndCause | null },
  subscription: { status: string; cancel_at: string | null } | null,
): LeavingPlace {
  if (seat.ended_at !== null && !seatAnswer(seat.is_held)) {
    return seat.end_cause === "demoted_to_waitlist"
      ? { kind: "waitlisted" }
      : { kind: "ended", at: seat.ended_at };
  }
  if (subscription?.status === "canceling") {
    // The instant Stripe ends it. The table's CHECK holds every canceling row
    // to having one, which the generated type cannot say.
    if (subscription.cancel_at === null) {
      throw new Error("A canceling subscription has no cancel_at");
    }
    return { kind: "ending", at: subscription.cancel_at };
  }
  return { kind: "held" };
}

const LEAVING_FEEDBACK_COLUMNS = `id, reason, comment, created_at,
  seat:seats(ended_at, is_held, end_cause,
    enrollment:enrollments!seats_enrollment_fkey(
      product:products(id, product_type, translations:product_translations(locale, name)),
      participant:profiles!enrollments_participant_id_fkey(id, first_name, last_name, role)
    ),
    subscription:family_subscriptions(status, cancel_at))` as const;

/**
 * Parents' leaving feedback, read directly under the admin read policy on
 * `leaving_feedback` and the admin policies on the seat, product, profile and
 * subscription it joins: an admin may already see every one of those rows, so
 * there is no boundary for a function to cross.
 */
export class LeavingFeedbackService {
  constructor(private supabase: AppSupabaseClient) {}

  /** How many answers there are, without reading them. */
  async countAdminLeavingFeedback(): Promise<number> {
    const { count, error } = await this.supabase
      .from("leaving_feedback")
      .select("id", { count: "exact", head: true });
    if (error) throw error;
    if (count === null) throw new Error("An exact count came back without a count");
    return count;
  }

  /** Every answer, newest first, each product named in `locale`. */
  async getAdminLeavingFeedback(locale: SupportedLocale): Promise<AdminLeavingFeedback[]> {
    const rows = await walkPages("leavingFeedback", (from, to) =>
      this.supabase
        .from("leaving_feedback")
        .select(LEAVING_FEEDBACK_COLUMNS, { count: "exact" })
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to),
    );

    return rows.map(({ id, reason, comment, created_at, seat }) => {
      const { enrollment, subscription } = seat;
      const { product, participant } = enrollment;
      return {
        id,
        givenAt: created_at,
        reason,
        comment,
        product: {
          id: product.id,
          type: product.product_type,
          name: resolveRequiredTranslation(product.translations, locale).name,
        },
        participant: {
          id: participant.id,
          // A child, or on a product for adults the parent holding the seat.
          name: roleAwareName(participant),
        },
        place: leavingPlace(seat, subscription),
      };
    });
  }
}
