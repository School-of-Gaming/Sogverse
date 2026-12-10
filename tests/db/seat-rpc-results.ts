import { z } from "zod";

/**
 * The answers of the RPCs that start and end seats and waitlist entries, as
 * the DB tests parse them. Each is written from the function's body in
 * `supabase/schema/functions/`, so real RPC output is checked against the
 * shape in CI. A feature's own `*.contracts.ts` is the home of the shape the
 * app parses with; a test of a writer whose contract has caught up parses
 * through the contract instead.
 */

const uuid = z.string();

export const kindOnly = z.object({ kind: z.string() });

/** create_booking's answer to a no-charge booking, settled on the spot. */
export const bookedSeat = z.object({
  kind: z.enum(["free_active", "external_active"]),
  seat_id: uuid,
  enrollment_id: uuid,
});

export const confirmed = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("settled"),
    seat_id: uuid.nullable(),
    enrollment_id: uuid.nullable(),
    idempotent: z.boolean(),
  }),
  z.object({
    kind: z.literal("duplicate_payment"),
    existing_seat_id: uuid.nullable(),
    existing_waitlist_entry_id: uuid.nullable(),
  }),
]);

export const enrolled = z.object({
  seat_id: uuid,
  enrollment_id: uuid,
  customer_id: uuid,
});

export const joined = z.object({
  waitlist_entry_id: uuid.nullable(),
  seat_id: uuid.nullable(),
  waitlist_position: z.number(),
  status: z.enum(["waitlisted", "active"]),
  idempotent: z.boolean(),
});

/** join_product_waitlist's answer on the call that filed the entry. */
export const joinedLine = joined.extend({ waitlist_entry_id: uuid });

export const promoted = z.object({
  kind: z.literal("promoted"),
  seat_id: uuid,
  enrollment_id: uuid,
  product_id: uuid,
  group_id: uuid.nullable(),
});

export const demoted = z.object({
  kind: z.literal("demoted"),
  seat_id: uuid,
  waitlist_entry_id: uuid,
  product_id: uuid,
});

export const sendResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("noop") }),
  z.object({
    kind: z.literal("offered"),
    waitlist_entry_id: uuid,
    product_id: uuid,
    customer_id: uuid,
    participant_id: uuid,
    sent_at: z.string(),
    deadline: z.string(),
    idempotent: z.boolean(),
  }),
]);

export const respondResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not_found") }),
  z.object({ kind: z.literal("stale") }),
  z.object({ kind: z.literal("expired"), waitlist_entry_id: uuid, product_id: uuid }),
  z.object({
    kind: z.literal("accepted"),
    waitlist_entry_id: uuid,
    seat_id: uuid,
    enrollment_id: uuid,
    product_id: uuid,
    group_id: uuid.nullable(),
    customer_id: uuid,
    participant_id: uuid,
  }),
  z.object({
    kind: z.literal("declined"),
    waitlist_entry_id: uuid,
    product_id: uuid,
    customer_id: uuid,
    participant_id: uuid,
    within_window: z.boolean(),
    already_notified: z.boolean(),
  }),
]);

export const claimedOffers = z.array(
  z.object({
    waitlist_entry_id: uuid,
    product_id: uuid,
    customer_id: uuid,
    participant_id: uuid,
    sent_at: z.string(),
  }),
);

export const leaveResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not_found") }),
  z.object({ kind: z.literal("noop") }),
  z.object({ kind: z.literal("left"), waitlist_entry_id: uuid, product_id: uuid }),
]);

/** admin_switch_club's answer: the seat it ended and the one it started. */
export const switchedClub = z.object({
  source_seat_id: uuid,
  target_seat_id: uuid,
  target_enrollment_id: uuid,
  source_product_id: uuid,
  target_product_id: uuid,
  group_id: uuid.nullable(),
  stripe_subscription_id: z.string(),
});

/** admin_move_seat's answer: the seat it ended and the one it started. */
export const movedSeat = z.object({
  source_seat_id: uuid,
  target_seat_id: uuid,
  target_enrollment_id: uuid,
  source_product_id: uuid,
  target_product_id: uuid,
  group_id: uuid.nullable(),
  customer_id: uuid,
  participant_id: uuid,
});

export const cancelResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not_found") }),
  z.object({ kind: z.literal("not_active") }),
  z.object({ kind: z.literal("subscription_pending") }),
  z.object({
    kind: z.literal("subscription"),
    stripe_subscription_id: z.string(),
    stripe_customer_id: z.string(),
    subscription_status: z.string(),
  }),
  z.object({ kind: z.literal("ended"), product_id: uuid }),
]);

/**
 * One element of a session document's `placements` (group_placements_document):
 * a placement period of the group, the input a session's register is placed
 * from.
 */
export const placementPeriod = z.object({
  participant_id: uuid,
  first_name: z.string(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
});
