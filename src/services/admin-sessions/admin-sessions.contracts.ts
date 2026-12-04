import { z } from "zod";
import { SAVED_PRODUCT_SLOTS } from "@/lib/products/format-product-schedule";
import { Constants } from "@/types";
import {
  geduFeedSession,
  geduGroupFeed,
  geduFeedSite,
  scheduleSlotSummary,
  sessionCancellation,
} from "@/services/gedu-sessions/gedu-sessions.contracts";
import {
  substitutionRequestDocument,
  sessionStaffPeriod,
} from "@/services/session-substitution/session-substitution.contracts";

/**
 * Wire contract for the admin product's session document.
 *
 * `get_admin_product_sessions` returns one JSONB blob the type generator can
 * only see as `Json`, so this schema — written from the function body in the
 * migration that defines it — is the structure, and the db tests parse real RPC
 * output through it in CI.
 *
 * **The session and site shapes are imported, never restated.** The admin
 * surface renders the *gedu's own* feed component over the *same* session rows,
 * and its site panel is the gedu's site panel; a second copy of either schema
 * would be a second place for the database's shape to be described, and the two
 * would drift the first time a column was added to one and not the other. What
 * this file owns is only the part that is genuinely new: a product-keyed
 * envelope carrying every group at once.
 */

/**
 * One person on a group's register.
 *
 * Deliberately *not* the gedu feed's roster entry, which carries dates of
 * birth, game identities and contact addresses. The only thing this surface
 * does with a roster is take the attendance register, so it asks for the id to
 * key a mark by and the name to print beside the checkbox — and the groups
 * panel on the same page already answers "who are these people" through its own
 * admin read.
 */
export const adminSessionRosterEntry = z.object({
  participant_id: z.string(),
  first_name: z.string(),
});

/** One group on the product: its standing notes, its register, its history. */
export const adminSessionGroup = z.object({
  id: z.string(),
  name: z.string(),
  /** Sort key, and the one the groups panel on the same page orders by. */
  created_at: z.string(),
  public_note: z.string().nullable(),
  gedu_note: z.string().nullable(),
  roster: z.array(adminSessionRosterEntry),
  sessions: z.array(geduFeedSession),
  /**
   * The group's assignment periods, ended ones included, with their roles and
   * bounds, and every non-withdrawn substitution request
   * on it — the staffing derivation's two inputs, in the gedu feed's shapes
   * verbatim.
   *
   * They are imported rather than restated for the same reason the session and
   * site shapes above are: **one card component renders both documents**, so a
   * second description of either would be a second place the database's shape
   * is written down.
   *
   * The one difference is not in the shape but in what rides inside it — the
   * reason and its note travel on every element here, because this document is
   * admin-only end to end and the reason is what the staffing editor shows
   * beside a request.
   */
  gedus: z.array(sessionStaffPeriod),
  substitutions: z.array(substitutionRequestDocument),
  /**
   * The group's cancelled sessions the schedule still projects, newest first,
   * in the gedu feed's shape — with every admin field filled, because this
   * document is admin-only end to end.
   */
  cancellations: z.array(sessionCancellation),
  /**
   * The run's last session this group has not cancelled, product-local
   * `YYYY-MM-DD`; null on an open-ended product. Per group, because each
   * group's cancellations can move it.
   */
  final_session_date: geduGroupFeed.shape.final_session_date,
});

/**
 * Everything the admin product page's Sessions panel renders, for every group
 * on the product, in one read.
 *
 * The planned sessions arrive expanded, once for every group, as on the gedu
 * feed; the merge that lays each group's stored rows and cancellations over
 * them happens on the client, in the module both surfaces call.
 */
export const adminProductSessions = z.object({
  product: z.object({
    id: z.string(),
    timezone: z.string(),
    start_date: z.string(),
    end_date: z.string().nullable(),
    /** Decides whether there is a building — and so a site panel — at all. */
    delivery_mode: z.enum(Constants.public.Enums.delivery_mode),
    schedule_slots: z.array(scheduleSlotSummary).nonempty(SAVED_PRODUCT_SLOTS).readonly(),
  }),
  /** The site, on in-person and hybrid products. `null` on an online one. */
  site: geduFeedSite.nullable(),
  groups: z.array(adminSessionGroup),
  /**
   * The product's planned sessions from its start date to its horizon, in the
   * gedu feed's shape. The plan is the product's, so it travels once rather
   * than on every group.
   */
  planned_sessions: geduGroupFeed.shape.planned_sessions,
  /** The holiday breaks over the plan's span, in the gedu feed's shape. */
  holiday_breaks: geduGroupFeed.shape.holiday_breaks,
});

/**
 * What `cancel_session` returns: the cancellation with every admin field, plus
 * the group it belongs to. Cancelling a cancelled session re-words it — the
 * reason is replaced and the stamp moves to the calling admin.
 */
export const cancelSessionResult = sessionCancellation.extend({
  group_id: z.string(),
});

export type AdminProductSessions = z.infer<typeof adminProductSessions>;
export type AdminSessionGroup = z.infer<typeof adminSessionGroup>;
export type CancelSessionResult = z.infer<typeof cancelSessionResult>;
