import { z } from "zod";
import { groupFallbackOrdinal } from "@/lib/group-label";
import { Constants } from "@/types";
import { plannedSessionRow } from "@/lib/planned-sessions";

/**
 * Contracts for the admin groups API (the apply route and the admin
 * comp-enrollment route). The route parses its request body with the body
 * schema, and BOTH ends validate the result shape: the route parses the RPC's
 * `Json` return before responding, the service parses the response it
 * receives — so the wire contract is checked where it's produced and where
 * it's consumed.
 */

/**
 * The pay class an assignment carries. Every assignment has one, and
 * the panel's per-pill select is what writes it.
 */
export const geduAssignmentRole = z.enum(
  Constants.public.Enums.gedu_assignment_role
);

export const groupChangeSet = z.object({
  addedGroups: z.array(
    z.object({
      tempId: z.string(),
      /** Null adds an unnamed group, which is what the panel's Add group does. */
      name: z.string().nullable(),
      /**
       * The educators to create the group with, each with their role. An object
       * rather than a bare id because there is no longer such a thing as an
       * assignment without a pay class.
       */
      gedus: z.array(
        z.object({ geduId: z.string(), role: geduAssignmentRole })
      ),
    })
  ),
  /** A null name clears the group's name, leaving it unnamed. */
  renamedGroups: z.array(
    z.object({ groupId: z.string(), name: z.string().nullable() })
  ),
  deletedGroupIds: z.array(z.string()),
  /**
   * Assignments to create **or re-state**. Re-stating a current assignment in
   * another role is a role change — the RPC ends that period and starts one in
   * the new role — so changing somebody's role is one added element rather
   * than a remove plus an add, which is what lets the panel save a role change
   * the moment it is made, as the one element of an otherwise empty change set.
   * The panel stages nothing: every assignment action is its own save.
   */
  geduAssignmentsAdded: z.array(
    z.object({
      groupId: z.string(),
      geduId: z.string(),
      role: geduAssignmentRole,
    })
  ),
  geduAssignmentsRemoved: z.array(
    z.object({ groupId: z.string(), geduId: z.string() })
  ),
  /**
   * Seats to move between groups: the seat's live placement ends and the next
   * starts at one instant.
   */
  seatMoves: z.array(
    z.object({
      seatId: z.string(),
      /** null = unassign (back to inbox); a tempId resolves via the new-group map */
      toGroupId: z.string().nullable(),
    })
  ),
  /**
   * Trainee seats to place and to remove. No role: a trainee is not paid. The
   * RPC removes these with the assignment removes and adds them after the
   * assignment adds, so the one-seat-per-product rule judges the batch's end
   * state. An added
   * seat has no upsert, so placing somebody already seated on the product is
   * refused.
   *
   * Defaulted rather than required on the way in, for the deploy window: a
   * browser still on the previous bundle posts a set without them.
   */
  traineesAdded: z
    .array(z.object({ groupId: z.string(), geduId: z.string() }))
    .default([]),
  traineesRemoved: z
    .array(z.object({ groupId: z.string(), geduId: z.string() }))
    .default([]),
});

export type GroupChangeSet = z.infer<typeof groupChangeSet>;

/** `apply_group_changes` result: throwaway tempId → persisted group UUID. */
export const applyGroupChangesResult = z.object({
  tempMap: z.record(z.string()),
});

export type ApplyGroupChangesResult = z.infer<typeof applyGroupChangesResult>;

/** Response of POST /api/admin/products/[id]/seats (comp-enrollment). */
export const addSeatResponse = z.object({
  seat_id: z.string(),
  enrollment_id: z.string(),
});

/**
 * `get_session_seat_counts` rows: the dates a product selling seats by session
 * can be booked for — its planned sessions not yet ended, to the booking
 * horizon or weeks past it for an admin — each with the seats held on that date,
 * the open places in its waitlist, and whether every group has it cancelled.
 * The session is parsed by the shared plan row schema, so it reads as the same
 * `PlannedSession` every other reader of the plan does.
 */
export const sessionSeatCounts = z.array(
  z
    .object({
      session_date: z.string(),
      starts_at: z.string(),
      ends_at: z.string(),
      held_count: z.number().int().nonnegative(),
      waitlist_count: z.number().int().nonnegative(),
      cancelled: z.boolean(),
    })
    .strict()
    .transform(({ held_count, waitlist_count, ...session }) => ({
      session: plannedSessionRow.parse(session),
      bookedCount: held_count,
      waitlistCount: waitlist_count,
    })),
);

export type SessionSeatCount = z.output<typeof sessionSeatCounts>[number];

/**
 * The person a panel item is about — whoever holds the place, and the contact
 * behind them. Every item of the snapshot carries it, a seat and a waitlist
 * entry alike, from the one person document the database builds each with.
 */
const groupPanelPerson = z.object({
  participant_id: z.string(),
  participant_first_name: z.string(),
  /**
   * The child-shaped facts. Null together on an adult's place, which carries
   * no gamer profile and no linked game account — the chip renders that absence
   * deliberately rather than as a gap (parent game-account linking is out of
   * scope; the slot is meant to be empty).
   */
  participant_birth_year: z.number().nullable(),
  participant_birth_month: z.number().nullable(),
  participant_gender: z.enum(Constants.public.Enums.gender_type).nullable(),
  participant_minecraft_username: z.string().nullable(),
  participant_minecraft_uuid: z.string().nullable(),
  /**
   * The Roblox half of the same story, independent of the Minecraft
   * pair above it: a child may have given one handle, both, or neither, and
   * the chip draws whichever the product's topic is about.
   *
   * The account id is a JSON **number** rather than a string — Roblox's key is
   * an int64 in a `bigint` column, where Mojang's is a dashed UUID in a text
   * one. Null means no lookup ever confirmed the account; presence is the whole
   * of "verified", exactly as the uuid is for Minecraft.
   */
  participant_roblox_username: z.string().nullable(),
  participant_roblox_user_id: z.number().nullable(),
  /**
   * The contact standing behind a *child's* place — not the participant, which
   * is why these three carry neither a `gamer_` nor a `participant_` prefix.
   * Null on an adult's place, which has no linked parent.
   */
  parent_first_name: z.string().nullable(),
  parent_last_name: z.string().nullable(),
  /**
   * The linked parent's real address on a child's place, from the same parent
   * the two names come from. Null on an adult's place, whose address is
   * `participant_email`.
   */
  parent_email: z.string().nullable(),
  /**
   * The place-holder's own address, emitted only for an adult participant —
   * who has no linked parent, so the two name fields above are null for them
   * and this is the only contact the chip can show. Null on every child's
   * place, where a gamer profile's email is the synthetic
   * `@gamer.sogverse.internal` handle rather than a mailbox.
   *
   * Exactly one of `parent_first_name`/`participant_email` is populated on any
   * item, and which one it is decides the chip's variant.
   */
  participant_email: z.string().nullable(),
});

/**
 * A seat live now with no live placement — an item of the unassigned inbox, and
 * the seat half of every group member.
 */
export const groupSeatDetail = groupPanelPerson.extend({
  seat_id: z.string(),
  enrollment_id: z.string(),
  seat_started_at: z.string(),
  /**
   * Whether a live Stripe subscription stands behind this seat — the condition
   * `demote_to_waitlist` and `admin_remove_seat` refuse on, resolved
   * server-side so the panel's dialogs can fire from the drag handler without a
   * round trip per chip. A cancelled subscription is left out, so this is
   * "live", not "ever existed".
   */
  has_live_subscription: z.boolean(),
  /** Whether money ever arrived for this seat: its booking is a paid shape. */
  has_payment_marker: z.boolean(),
  /**
   * Whether the seat is paused now — the parent paused the club in Stripe's
   * portal — by the database's clock. The seat keeps its place in the group.
   */
  paused: z.boolean(),
  /**
   * While paused, the start of the first session the member can join again;
   * null when not paused or when there is none to name. Never a billing date.
   */
  first_session_back_at: z.string().nullable(),
  /**
   * Paused past the pause's planned resume: Stripe keeps the subscription
   * paused until the resumption payment goes through, so the family has a
   * payment to sort out. Admin-only; no educator's document carries it.
   */
  pause_overdue: z.boolean(),
});

/**
 * A seat placed in a group now. Members are ordered by `placed_at`, so a seat
 * moved into a group lands last, where the optimistic patch appends it.
 *
 * The staff-only note rides here for shape parity with the group feeds, which
 * carry it on the same (group, member) pair. The groups panel draws no note —
 * a chip there is a drag handle, and a note is a control — and the group
 * details page reads it off the group *feed*, which is the copy a note write
 * invalidates.
 */
export const groupMemberDetail = groupSeatDetail.extend({
  placed_at: z.string(),
  note: z.string().nullable(),
  note_updated_by_first_name: z.string().nullable(),
});

/**
 * A place in line on the product's waitlist. An entry holds no seat, so it
 * carries no subscription.
 */
export const groupWaitlistEntryDetail = groupPanelPerson.extend({
  waitlist_entry_id: z.string(),
  /**
   * The date the place waits for, on a product selling seats by session, where
   * each date is its own line; null on every other product, whose one line is
   * the product's.
   */
  session_date: z.string().nullable(),
  waitlisted_at: z.string(),
  /**
   * Whether money once arrived for this family's place: the booking the entry
   * joined with, or the booking of the seat a demote ended. Demotion preserves
   * it, so a family that paid and was later demoted reads true, while one that
   * only ever joined the queue reads false. That difference is the promote
   * dialog's condition on a subscription-shaped product.
   */
  has_payment_marker: z.boolean(),
  /**
   * The seat offer. The waitlist card shows whether a family has been asked and
   * how long they have left. Whether an offer is LIVE is derived here rather
   * than sent — a stored "offered" flag would need sweeping back out when the
   * offer lapsed, and a derived one is simply true or false whenever anybody
   * asks. `seat_offer_deadline` is the database's own answer to when the offer
   * lapses (five days after it was sent, or the moment the product's booking
   * closes, the end of its last planned session, when that is sooner), null
   * when none was sent; the card compares it with the clock and never works it
   * out itself.
   *
   * `seat_offer_expiry_notified_at` says staff have already been told this
   * offer lapsed. It is orthogonal to live-vs-expired: it records a
   * notification, not the offer's standing.
   */
  seat_offer_sent_at: z.string().nullable(),
  seat_offer_expiry_notified_at: z.string().nullable(),
  seat_offer_deadline: z.string().nullable(),
});

export const groupGeduDetail = z.object({
  id: z.string(),
  first_name: z.string(),
  email: z.string().nullable(),
  /**
   * The assignment role this pill carries, and what its role select reads and
   * writes back. This panel is the **permanent** assignment editor; the session
   * card's staffing editor is a different tool for a different question, and the
   * two deliberately do not link to one another.
   */
  role: geduAssignmentRole,
});

/** One trainee seat on a group: a gedu shadowing it, placed by an admin. */
export const groupTraineeDetail = z.object({
  id: z.string(),
  first_name: z.string(),
  email: z.string().nullable(),
});

export const productGroupWithDetails = z.object({
  id: z.string(),
  /** Null when the group was never named — its label is `groupLabel()`'s. */
  name: z.string().nullable(),
  /**
   * The group's place among the product's groups by creation order, set only
   * on an unnamed group of a product with several; `groupLabel()` turns it
   * into the group's letter.
   */
  fallback_ordinal: groupFallbackOrdinal,
  created_at: z.string(),
  gedus: z.array(groupGeduDetail),
  /** The group's trainee seats, in placement order. */
  trainees: z.array(groupTraineeDetail),
  /** The seats placed in the group now, in placement order. */
  members: z.array(groupMemberDetail),
});

/**
 * The `get_product_groups_with_details` JSONB document backing the admin
 * Groups panel. The RPC returns `Json`; this schema is the structure,
 * written from the function body in supabase/schema/functions/ and
 * re-verified against real Postgres by the db tests that parse through it.
 */
export const productGroupsSnapshot = z.object({
  product_id: z.string(),
  groups: z.array(productGroupWithDetails),
  /** The live seats with no live placement, oldest first. */
  unassigned: z.array(groupSeatDetail),
  /**
   * The product's one line: its open waitlist entries in line order
   * (waitlisted_at, id). The groups panel is a dateless product's — a product
   * selling seats by session shows its per-date lines on the sessions board
   * instead. A position is the index + 1, computed in the UI; it is never
   * stored.
   */
  waitlist: z.array(groupWaitlistEntryDetail),
});

/**
 * A seat booked on one date of a product selling seats by session, on the
 * sessions board: the person the groups panel draws, and the group the seat is
 * placed in now, null while it is in the unassigned inbox.
 */
export const sessionBoardSeat = groupPanelPerson.extend({
  seat_id: z.string(),
  enrollment_id: z.string(),
  seat_started_at: z.string(),
  start_cause: z.enum(Constants.public.Enums.seat_start_cause),
  group_id: z.string().nullable(),
});

/** A place in one date's line on the sessions board, with its place in it. */
export const sessionBoardWaitlistEntry = groupPanelPerson.extend({
  waitlist_entry_id: z.string(),
  session_date: z.string(),
  waitlisted_at: z.string(),
  waitlist_position: z.number().int().positive(),
  seat_offer_sent_at: z.string().nullable(),
  seat_offer_expiry_notified_at: z.string().nullable(),
  /** When the offer lapses, the database's `seat_offer_deadline`; null with no offer. */
  seat_offer_deadline: z.string().nullable(),
});

/**
 * One upcoming date of the sessions board: its session, its cap (the product's,
 * which is per date), who is booked and who waits, in line order.
 */
export const sessionBoardSession = z.object({
  session_date: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  seat_count: z.number().int().nullable(),
  cancelled: z.boolean(),
  held_count: z.number().int().nonnegative(),
  waitlist_count: z.number().int().nonnegative(),
  /** Open entries of the date holding a live offer. */
  live_offer_count: z.number().int().nonnegative(),
  register: z.array(sessionBoardSeat),
  waitlist: z.array(sessionBoardWaitlistEntry),
});

/**
 * The `get_product_sessions_board` JSONB document: one entry per date an admin
 * can book, soonest first, and none for a product that sells open-ended seats.
 */
export const productSessionsBoard = z.object({
  product_id: z.string(),
  sessions: z.array(sessionBoardSession),
});

/**
 * Body of POST /api/admin/products/[id]/seats/[seatId]/date — the sessions
 * board's drag of a booked card onto another date: the date it moves to,
 * product-local `YYYY-MM-DD`.
 */
export const moveDatedSeatBody = z.object({
  sessionDate: z.string().date("sessionDate must be a YYYY-MM-DD date"),
});

export type MoveDatedSeatBody = z.infer<typeof moveDatedSeatBody>;

/** `admin_move_dated_seat` result. */
export const moveDatedSeatRpcResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("moved"),
    product_id: z.string(),
    from_seat_id: z.string(),
    from_session_date: z.string(),
    /** Whether the old date's seat was deleted (its session had not started) rather than ended. */
    from_deleted: z.boolean(),
    seat_id: z.string(),
    enrollment_id: z.string(),
    session_date: z.string(),
    group_id: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("noop"),
    seat_id: z.string(),
    product_id: z.string(),
  }),
]);

/**
 * The compile-time shapes for the Groups panel, derived from the schemas above
 * so the wire contract and the type can't drift. Re-exported through `@/types`
 * (see types/index.ts) so consumers keep a single import surface.
 */
export type GroupPanelPerson = z.infer<typeof groupPanelPerson>;
export type GroupSeatDetail = z.infer<typeof groupSeatDetail>;
export type GroupMemberDetail = z.infer<typeof groupMemberDetail>;
export type GroupWaitlistEntryDetail = z.infer<typeof groupWaitlistEntryDetail>;
export type GroupGeduDetail = z.infer<typeof groupGeduDetail>;
export type GroupTraineeDetail = z.infer<typeof groupTraineeDetail>;
export type ProductGroupWithDetails = z.infer<typeof productGroupWithDetails>;
export type ProductGroupsSnapshot = z.infer<typeof productGroupsSnapshot>;
export type SessionBoardSession = z.infer<typeof sessionBoardSession>;
export type ProductSessionsBoard = z.infer<typeof productSessionsBoard>;
