import { z } from "zod";
import { groupFallbackOrdinal } from "@/lib/group-label";
import { SAVED_PRODUCT_SLOTS } from "@/lib/products/format-product-schedule";
import { plannedSessionRows } from "@/lib/planned-sessions";
import {
  voiceJoinInstructionsWireField,
  voiceRoomWireFields,
} from "@/lib/products/voice-room";
import { Constants } from "@/types";
import { gamerCreationList } from "@/services/member-flair/member-flair.contracts";
import {
  sessionProductDocument,
  sessionStaffGedu,
} from "@/services/session-substitution/session-substitution.contracts";
import {
  geduGroupFeed,
  rosterPauseFields,
  traineeRosterEntry,
} from "@/services/gedu-sessions/gedu-sessions.contracts";

/**
 * Runtime contracts for the gedu assignment RPCs. The generated types can't
 * see inside these functions — `get_my_assigned_products` is RETURNS TABLE
 * (every column non-nullable from the column type alone, jsonb degraded to
 * `Json`) and `get_gedu_assigned_product` is a JSONB document (`Json`) — so
 * these schemas are the source of the structure, written from the RPC bodies
 * in supabase/schema/functions/. The db tests parse real RPC output through the
 * same schemas, so CI verifies they stay true to Postgres.
 */

const productTranslationSummary = z.object({
  locale: z.string(),
  name: z.string(),
  description: z.string(),
  ...voiceJoinInstructionsWireField,
});

const scheduleSlotSummary = z.object({
  weekday: z.number(),
  start_time: z.string(),
  duration_minutes: z.number(),
});

/** One row of `get_my_assigned_products`. */
const myAssignedProductRow = z.object({
  /**
   * The seat's product, in the one shape every substitution surface reads a
   * session's product in — the sub's own card on My SOG is drawn from this
   * read, so it states the session exactly as the pool and the admin page do.
   */
  product: sessionProductDocument,
  group_id: z.string(),
  group_count: z.number(),
  /**
   * The register of the session the row's card names, in this row's group: the
   * group's next session on a standing seat, the dated one on a substitution or
   * an ended assignment. 0 when the row names no session.
   */
  participant_count: z.number(),
  /**
   * Which kind of seat the row is: a current `assignment`, a live
   * `substitution` on one date, a `trainee` seat, or an `ended_assignment` — a
   * group the gedu was taken off and still holds while a session of theirs on
   * it is inside its substitute window. Arms of one RPC because they share
   * every product fact and the dashboard card differs in its chrome rather
   * than in the facts it needs.
   */
  kind: z.enum(["assignment", "substitution", "trainee", "ended_assignment"]),
  /** The substitution date on a `substitution` row; null on an `assignment` row. */
  substitution_date: z.string().nullable(),
  /**
   * Whether a `substitution` row's own date is cancelled, asked of that date
   * itself because the card stands for days after it; false on the other kinds.
   */
  substitution_cancelled: z.boolean(),
  /**
   * A standing seat's group's planned sessions, from the day before
   * product-local today to the group's plan horizon, soonest first, each
   * flagged where the group cancelled it. Empty on a `substitution` row, which
   * is one afternoon rather than a run.
   */
  upcoming_sessions: plannedSessionRows,
  /**
   * The instants of the session the row is dated by — the substituted session
   * on a `substitution` row, `last_session_date`'s on an `ended_assignment`
   * row — from the plan; null on a date the plan no longer has, and on the
   * other kinds.
   */
  substitution_starts_at: z.string().nullable(),
  substitution_ends_at: z.string().nullable(),
  /**
   * The latest session still open to the gedu on an `ended_assignment` row;
   * null on the other kinds.
   */
  last_session_date: z.string().nullable(),
});

export type MyAssignedProductRow = z.infer<typeof myAssignedProductRow>;

/** Rows of `get_my_assigned_products`. */
export const myAssignedProductRows = z.array(myAssignedProductRow);

/** The `get_gedu_assigned_product` JSONB document (types/index.ts interfaces). */
export const geduAssignedProduct = z.object({
  product: z.object({
    id: z.string(),
    product_type: z.enum(Constants.public.Enums.product_type),
    /**
     * What the product is about — and therefore which game identity, if any,
     * its surfaces show. Non-nullable because the column is (every product has
     * a topic); the topic → platform mapping lives in `src/lib/products/topics`
     * rather than in the RPC, so a topic changing sides is a code decision
     * rather than a migration.
     */
    topic: z.enum(Constants.public.Enums.product_topic),
    timezone: z.string(),
    start_date: z.string(),
    end_date: z.string().nullable(),
    delivery_mode: z.enum(Constants.public.Enums.delivery_mode),
    /** How the sessions are joined — `src/lib/products/voice-room.ts`. */
    ...voiceRoomWireFields,
    /**
     * Does this product contractually require a creation from every
     * member? Staff-facing only. Carried here in deliberate parity with the
     * gedu group feed's shell, for the reason every other field on this
     * document is: the page composes both, and a field on one shell and not the
     * other is exactly the drift that parity exists to prevent.
     */
    requires_gamer_creations: z.boolean(),
    translations: z.array(productTranslationSummary),
    schedule_slots: z.array(scheduleSlotSummary).nonempty(SAVED_PRODUCT_SLOTS).readonly(),
  }),
  my_group_id: z.string(),
  groups: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullable(),
      fallback_ordinal: groupFallbackOrdinal,
      created_at: z.string(),
      is_my_group: z.boolean(),
      /**
       * The register of the group's next session — the one its Join names —
       * so on a trial the bookings for that date; 0 with no session ahead.
       */
      participant_count: z.number(),
      /**
       * The group's educators, each with the assignment role they hold —
       * primary or assistant. Every staff read that *lists* a group's gedus
       * carries it, because "who is on this group" and "in what capacity" are
       * one answer and the role is a pay class rather than a figure.
       */
      gedus: z.array(sessionStaffGedu),
      // Populated only on the caller's own group; null on sister groups.
      roster: z
        .array(
          z.object({
            participant_id: z.string(),
            first_name: z.string(),
            birth_year: z.number().nullable(),
            birth_month: z.number().nullable(),
            minecraft_username: z.string().nullable(),
            minecraft_uuid: z.string().nullable(),
            /**
             * The Roblox pair, independent of the Minecraft one: a
             * child may have given one, both or neither. The account id is a
             * number because Roblox's key is an int64 `bigint`, and its
             * presence is the whole of "verified".
             */
            roblox_username: z.string().nullable(),
            roblox_user_id: z.number().nullable(),
            gender: z.enum(Constants.public.Enums.gender_type).nullable(),
            parent_email: z.string().nullable(),
            /**
             * The seat-holder's own address, for an adult participant; null on
             * a child row, where `parent_email` is the contact. Present here
             * for parity with the gedu feed's roster, which is the copy every
             * rendered roster actually comes from — one roster shape with two
             * definitions is how the two drift.
             */
            participant_email: z.string().nullable(),
            /**
             * The staff-only flair, emitted for every roster row — note
             * or no note, stamp or no stamp.
             *
             * `placed_at` is when the member's open placement in **this
             * group** began, as against when their seat on the product began:
             * a move between two groups of one product resets it. It is emitted
             * unconditionally because a timestamp is a *fact* and the clubs-only
             * newcomer rule is a *presentation* rule the client applies through
             * `showsNewcomerBadge`. Never null: a roster row is a member of the
             * group now, which is an open placement.
             *
             * `note` is the (group, member) staff note, null when no row exists
             * — the absence of a row is what "no note" means everywhere.
             * `note_updated_by_first_name` is null alongside a note only when
             * the editor's account is gone, and the surface then shows the note
             * with no editor line.
             *
             * Kept in parity with the gedu feed's roster entry, which is the
             * copy every rendered roster actually comes from.
             */
            placed_at: z.string(),
            note: z.string().nullable(),
            note_updated_by_first_name: z.string().nullable(),
            /**
             * The member's creations, always an array and never null.
             * The one field on this roster that is not staff-only — the
             * member's own family reads the same list — and kept in parity with
             * the gedu feed's roster entry for the same reason the rest of this
             * row is: one roster shape with two definitions is how the two
             * drift.
             */
            creations: gamerCreationList,
            ...rosterPauseFields,
          })
        )
        .nullable(),
    })
  ),
  /**
   * The plan and the caller's group's final session, in the gedu group
   * feed's shapes and in parity with it: the page composes both documents.
   */
  planned_sessions: geduGroupFeed.shape.planned_sessions,
  final_session_date: geduGroupFeed.shape.final_session_date,
});

/**
 * The `get_trainee_assigned_product` JSONB document — the trainee's door to a
 * product, and the redacted twin of {@link geduAssignedProduct}.
 *
 * `groups` holds every group of the product in two shapes, told apart by
 * `is_my_group`. The caller's **own** group carries its size, its gedus and the
 * redacted roster the trainee workspace document serves. A **sibling** group
 * carries its name and nothing else — it is shown so the trainee can see it
 * exists, while its size, staff and members are nothing a gamer on this group
 * is shown — and the missing fields are absent from the type, so a consumer
 * cannot draw a sibling's roster or headcount by accident.
 */
export const traineeAssignedProduct = z.object({
  product: geduAssignedProduct.shape.product,
  my_group_id: z.string(),
  groups: z.array(
    z.discriminatedUnion("is_my_group", [
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        fallback_ordinal: groupFallbackOrdinal,
        created_at: z.string(),
        is_my_group: z.literal(true),
        participant_count: z.number(),
        gedus: z.array(sessionStaffGedu),
        roster: z.array(traineeRosterEntry),
      }),
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        fallback_ordinal: groupFallbackOrdinal,
        created_at: z.string(),
        is_my_group: z.literal(false),
      }),
    ]),
  ),
  planned_sessions: geduAssignedProduct.shape.planned_sessions,
  final_session_date: geduAssignedProduct.shape.final_session_date,
});

export type TraineeAssignedProduct = z.infer<typeof traineeAssignedProduct>;
