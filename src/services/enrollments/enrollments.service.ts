import type {
  AppSupabaseClient,
  DeliveryMode,
  Json,
  Product,
  ProductTopic,
  ProductType,
  ProductTranslation,
  PurchaseShape,
  SessionAudience,
} from "@/types";
import {
  isSupportedCurrency,
  type SupportedCurrency,
} from "@/lib/constants/currency";
import { seatAnswer } from "@/lib/constants/enrollments";
import { gamersAttendSite } from "@/lib/products/delivery-mode";
import { chunkKeys } from "@/lib/supabase/paging";
import { sellsSeatsBySession } from "@/lib/products/seat-shape";
import type { QueryData } from "@supabase/supabase-js";
import {
  parseJsonResponse,
  readApiError,
  readErrorMessage,
} from "@/lib/api/json-response";
import {
  adminSeatPauseState,
  cancelEnrollmentResponse,
  createBookingResponse,
  isCancelingSubscriptionState,
  joinWaitlistResponse,
  leaveWaitlistResponse,
  myEnrollmentSubscriptionStates,
  myPlannedSessions,
  myWaitlistPositions,
  waitlistPositionResult,
  type AdminSeatPauseState,
  type CancelEnrollmentBody,
  type CancelEnrollmentResponse,
  type CreateBookingResponse,
  type JoinWaitlistResponse,
  type LeaveWaitlistResponse,
} from "./enrollments.contracts";
import {
  seatOfferRespondResponse,
  seatOfferSweepResponse,
  type SeatOfferRespondResponse,
  type SeatOfferSweepResponse,
} from "./seat-offer.contracts";
import {
  plannedSessionRows,
  type PlannedSession,
  type SeatPlannedSession,
} from "@/lib/planned-sessions";
import type { GroupNaming } from "@/lib/group-label";
import {
  mapScheduleSlots,
  requireScheduleSlots,
  type ScheduleSlots,
} from "@/lib/products/format-product-schedule";
import {
  productVoiceRoom,
  type ProductVoiceRoom,
} from "@/lib/products/voice-room";
import { GroupsService } from "@/services/groups/groups.service";
import type { SessionSeatCount } from "@/services/groups/groups.contracts";

/**
 * A site's name as it comes off the row — the canonical `name` plus the
 * `locale -> name` override map — resolved to the viewer's locale at render
 * time by the shared location-name helper.
 *
 * Kept raw for the same reason the product translations are: resolving here
 * would put the viewer's locale in the query cache key, so switching locale
 * would refetch a row whose only locale-dependent part is a string lookup.
 */
export interface ProductSiteName {
  name: string;
  name_i18n: Json | null;
}

/**
 * Row shape returned by `getMyEnrollments()` — one per enrollment, which is
 * one family card on My SOG. The family dashboards need the enrollment's
 * planned sessions (what is next, and when the prep window closes), the
 * per-product slot list and date bounds (the schedule sentence and whether the
 * run has ended) and the timezone those are stated in.
 *
 * An enrollment is one participant on one product, ever: leaving and rejoining
 * adds a seat to it, never a second card. Its card shows while it holds a
 * seat; once its seats have all ended it stays only if its participant was
 * seated at a session, and comes back with `endedAt` set as a finished card
 * that opens its page up to the end. A place in a waitlist is not an
 * enrollment and is read by `getMyWaitlistEntries`.
 *
 * Everything seat-shaped below is about the enrollment's **current seat**: the
 * one it holds now, or, when it holds none, the last one it held.
 *
 * "Holds" is the seat's `is_held`, the database's answer on its own clock:
 * the card is current until its seat ends.
 */
export interface MyEnrollmentRow {
  /** The `enrollments.id` — what the card and the family product page are about. */
  enrollmentId: string;
  /**
   * The seat the enrollment holds, or `null` when its seats have all ended.
   * Carried so the payment-problem badge can name the exact subscription it is
   * complaining about when it opens the billing portal — a parent can own
   * several Stripe customers, and a portal session covers only one.
   */
  liveSeatId: string | null;
  /**
   * Whoever is enrolled. A child on a parent's dashboard, or the parent
   * themselves on a seat they bought for themselves — the read is keyed on the
   * participant column, so a self seat lands here with no special case.
   */
  participant: {
    id: string;
    firstName: string;
  };
  product: {
    id: string;
    type: ProductType;
    /**
     * The product's topic. Carried so a family surface can ask whether the
     * topic has a "Before the first session" guide to offer — the enrolment
     * card's prep affordance is the only reader today.
     */
    topic: ProductTopic;
    timezone: string;
    /**
     * Inclusive start date in the product's local calendar (YYYY-MM-DD). Read
     * by the schedule sentence, which anchors a dated run's slots to it.
     */
    startDate: string;
    /**
     * Inclusive end date in the product's local calendar (YYYY-MM-DD), null
     * for ongoing clubs. Read by the schedule sentence and by whether the run
     * has ended; the plan below already stops at it.
     */
    endDate: string | null;
    /**
     * How the product is delivered. The dashboard asks `hasVoiceRoom` of it,
     * together with `groupId`, to gate whether the Join Voice link gets a real
     * destination — an in-person product has no voice room, so the button
     * stays inert.
     */
    deliveryMode: DeliveryMode;
    /**
     * The site an in-person or hybrid product runs at, `null` on an online one.
     *
     * Gated on `gamersAttendSite` rather than on whether the join found a row:
     * an online municipality club carries a `location_id` too (the municipality
     * that commissioned it), and that is an administrative fact, not a
     * building anybody travels to. Answering "where is this happening" with a
     * municipality name on a card whose sessions are in a voice room would be
     * worse than saying nothing. Every in-person product has a location by
     * schema CHECK, so `null` here means "no building involved" rather than
     * "not loaded".
     */
    site: ProductSiteName | null;
    /**
     * How the product's sessions are joined — the Sogverse room, a meeting
     * elsewhere, or written instructions per locale. Always `sogverse` on an
     * in-person product.
     */
    voiceRoom: ProductVoiceRoom;
    /**
     * Raw translation rows. The dashboard resolves to the viewer's UI locale
     * at render time so the cache key doesn't need to include locale (and a
     * locale switch doesn't refetch).
     */
    translations: ProductTranslation[];
  };
  /**
   * The group of the current seat's placement: on a seat holding its place
   * the placement holding one — from booking on a trial, whose placement is
   * its booked session — and `null` while nobody has placed it (no voice
   * access, no page);
   * on a finished enrollment the last placement its last seat had, which is
   * the page the finished card opens. The dashboard treats null as "no voice
   * destination" — the button stays inert exactly like an in-person product.
   */
  groupId: string | null;
  /**
   * When the current seat started.
   *
   * Read for one thing: the family dashboards bound the "Before the first
   * session" guide to this family's first sessions, and that needs to know when
   * the run began *for them* rather than when the product's did. A club has run
   * since February; a family who joined it last week has their first session
   * ahead of them.
   */
  seatStartedAt: Date;
  /**
   * The date the current seat is for, product-local `YYYY-MM-DD`, on a product
   * that sells seats by session; `null` on every other product. The seat holds
   * that whole day, so the session's own instants are the plan's row for this
   * date (`plan`), which is the one session a dated seat's plan holds.
   */
  sessionDate: string | null;
  /**
   * When the current seat entered the group in `groupId`, `null` while nobody
   * has placed it.
   *
   * The other half of the same question, and the half that matters to a seat
   * started unplaced: the prep window counts from the placement rather than
   * from the day the seat began.
   */
  placedAt: Date | null;
  /**
   * When the enrollment's last seat ended, `null` while it holds a seat.
   *
   * A finished enrollment — returned only once its participant was seated at a
   * session — draws on the family's dashboard as a finished card, exactly like
   * a seat on a product whose dates have passed: no next session,
   * no Join, and a link to its page, whose feed the database bounds at the end.
   */
  endedAt: Date | null;
  /**
   * The product's weekly slots, for the schedule sentence alone: which
   * sessions are planned comes from `plan`, never from walking these.
   */
  slots: ScheduleSlots<{
    weekday: number;
    startTime: string;
    durationMinutes: number;
  }>;
  /**
   * The live seat's club subscription has a payment the family has to sort
   * out: it is `past_due` (a card declined or expired), or its pause is
   * overdue — the planned resume passed and Stripe keeps it paused until the
   * resumption payment goes through. Drives the payment-problem badge on the
   * session cards. Always `false` for non-subscription products and healthy
   * subs. Sourced from `get_my_enrollment_subscription_states`, not the row
   * itself — see `getMyEnrollments`.
   */
  paymentProblem: boolean;
  /**
   * The live seat is paused now: the parent paused the subscription in
   * Stripe's portal. The child keeps their seat and group; the plan's sessions
   * inside the pause are flagged `paused` and are not joined. A pause only
   * scheduled ahead is not paused yet. Sourced from
   * `get_my_enrollment_subscription_states`.
   */
  paused: boolean;
  /**
   * While `paused`, the start of the first session the child can join again —
   * what a card names instead of any billing date. `null` when not paused, when
   * the pause has no planned resume or it passed (then `paymentProblem` is
   * true), or when no session is left to name. The plan always reaches it.
   */
  firstSessionBackAt: Date | null;
  /**
   * When this club's subscription is scheduled to end (our `canceling`
   * status), the instant Stripe ends it and the family's access with it (the
   * stored `cancel_at`: the period end for a cancellation from the portal, or
   * whatever date staff set in Stripe). `null` for healthy/past_due subs and
   * non-subscription products. Drives two things: the card reads only the
   * planned sessions starting on or before this instant (both audiences),
   * and the parent dashboard shows an "access until {date}" badge. Sourced
   * from `get_my_enrollment_subscription_states` — see `getMyEnrollments`.
   */
  subscriptionEndsAt: Date | null;
  /**
   * How money touches the live seat, for the adult cancelling it — `null` on a
   * gamer's read, which has no cancel and no right to the billing rows.
   *
   * On the customer read it is the seat's customer asking, by the read's own
   * filter, so a value here also says the reader is the one adult who may
   * cancel the seat. Mirrors the cancel RPC's own split: a subscription that
   * can still bill (anything but cancelled), or a subscription checkout whose
   * subscription row has not landed yet, is `subscription`; a seat paid for at
   * checkout in one go is `once`; everything else — free, municipality,
   * comped, a subscription Stripe gave up on — is `none`.
   */
  seatPayment: SeatPayment | null;
  /**
   * The enrollment's planned sessions, soonest first, each flagged when its
   * group cancelled it (never on an unplaced seat) and `paused` when a pause
   * of the seat covers the whole of it (one scheduled ahead included). The
   * span runs from the day before the earlier of today and the day the seat
   * became the family's, to the plan's horizon raised to a cancelled
   * membership's paid-through date and to the first session back from a pause
   * — enough for the next session that runs, every session a winding-down
   * membership still covers, the first session back, and the prep window.
   * Sourced from `get_my_planned_sessions` — see `getMyEnrollments`.
   */
  plan: readonly SeatPlannedSession[];
}

/**
 * How money touches a held seat: never, once at checkout, or through a
 * subscription. See `MyEnrollmentRow.seatPayment`.
 */
export type SeatPayment = "none" | "once" | "subscription";

/**
 * Row shape returned by `getMyWaitlistEntries()` — one waitlist entry, with
 * the live position that makes it a card. The counterpart to
 * `MyEnrollmentRow`: that one covers enrollments, which have seats, a
 * placement and a schedule; this one covers places in line, which have none of
 * those and so never appear in the sessions list.
 *
 * **It carries roughly the enrollment read's product shell**, because a
 * waitlist place is a card in the same list as every enrollment: it wears the
 * same type eyebrow and states the same schedule in words, so a family reading
 * "you are #3 for this" can see what "this" would cost them on a Tuesday. That
 * needs the product type, the slots, the source zone the slots are wall-clock
 * times in, and the date bounds the schedule formatter reads for a dated run.
 *
 * What it still does not carry is anything that only a *seat* produces: no
 * group, no subscription state, and no site. A waitlisted family has no
 * placement to derive a next session from and no billing relationship to be in
 * trouble with, and their card's footer is the queue sentence, so nothing
 * downstream has a use for them. The product's own id is absent for the same
 * reason — a waitlisted card links nowhere.
 */
export interface MyWaitlistRow {
  /** The `waitlist_entries.id`, and what the leave action names. */
  waitlistEntryId: string;
  /** Whoever holds the queued spot — a child, or the parent themselves. */
  participant: {
    id: string;
    firstName: string;
  };
  product: {
    /** The type noun the card's eyebrow reads. */
    type: ProductType;
    /**
     * The product's topic. A waitlisted card never draws the prep affordance —
     * there is no seat behind it and nothing to get ready for — but the summary
     * this row becomes states the product's topic either way, exactly as it
     * states whether the product has a room.
     */
    topic: ProductTopic;
    /** The zone the slot times below are wall-clock times **in**. */
    timezone: string;
    /**
     * Inclusive start date in the product's local calendar (YYYY-MM-DD). The
     * schedule formatter anchors a camp's slots to their first in-range date
     * from this.
     */
    startDate: string;
    /** Inclusive end date in the product's local calendar, null when open-ended. */
    endDate: string | null;
    /**
     * How the product is delivered. No Join is ever drawn on a waitlisted
     * card — there is no seat behind it — but the summary this row becomes says
     * whether the product *has* a room, and inventing "no room" for every
     * waitlist place would be stating something untrue about the product.
     */
    deliveryMode: DeliveryMode;
    /**
     * How the product's sessions are joined. Nothing is joined from a
     * waitlisted card; it is carried for the same reason `deliveryMode` is.
     */
    voiceRoom: ProductVoiceRoom;
    /**
     * Raw translation rows, resolved to the viewer's UI locale at render time —
     * same arrangement as the enrollment read, so the cache key stays
     * locale-free and switching locale doesn't refetch.
     */
    translations: ProductTranslation[];
  };
  /** The product's weekly slots, for the schedule sentence. */
  slots: ScheduleSlots<{
    weekday: number;
    startTime: string;
    durationMinutes: number;
  }>;
  /**
   * The date the entry waits for, product-local `YYYY-MM-DD`, on a product
   * that sells seats by session; `null` on every other product.
   */
  sessionDate: string | null;
  /**
   * The plan's session on `sessionDate`, as `planned_session_dates` states it:
   * the one session a dated entry waits for, so its card names it rather than
   * the weekly slots. Empty on an undated entry, and on a dated one whose date
   * the plan no longer holds.
   */
  plan: readonly PlannedSession[];
  /**
   * 1-based position in line, recomputed live by the RPC rather than read from
   * the stamped-at-join value, so it shrinks as people ahead leave.
   */
  position: number;
  /**
   * When a seat was offered to this family, or null if none ever has been.
   *
   * It comes off the entry rather than the position RPC, and deliberately: the
   * RPC is `SECURITY DEFINER` and counts past the caller's RLS, so everything
   * it returns is data the caller may not be entitled to — its comment bounds
   * that surface to an id and an integer. This value is the caller's own entry,
   * readable under their own policies, so it belongs in the select beside
   * every other field on this shape.
   *
   * It names WHICH offer this is; whether that offer is still live is
   * {@link seatOfferDeadline}'s to say.
   */
  seatOfferSentAt: string | null;
  /**
   * When that offer lapses, or null if none was sent — the database's
   * `seat_offer_deadline` computed field, selected off the same entry for the
   * same reason. It is the one definition of the deadline: five days after the
   * offer, or the moment the product's booking closes, the end of its last
   * planned session, when that is sooner. An offer whose deadline has passed reads as an ordinary
   * queue place again: the entry is still in line, and an admin may offer it
   * afresh.
   */
  seatOfferDeadline: string | null;
}

/**
 * What a participant holds on one product, as the admin "assigned products"
 * surfaces state it:
 *
 * - `seated` — the enrollment's current seat holds its place (`is_held`);
 * - `ended` — the enrollment's seats have all ended;
 * - `waitlisted` — a place in the product's line, which is not an enrollment.
 */
export type AdminPlaceState = "seated" | "ended" | "waitlisted";

/**
 * One product a gamer is on, for the admin user-detail page's "Assigned
 * products" and the club switch's picker: an enrollment (`seated` or `ended`)
 * or a waitlist entry. A participant demoted onto a waitlist has both — the
 * enrollment whose seat ended, and the entry — and both are listed, because
 * both are true.
 */
export interface AdminGamerPlace {
  /** The enrollment's id, or the waitlist entry's. */
  id: string;
  participantId: string;
  state: AdminPlaceState;
  product: {
    id: string;
    product_type: ProductType;
    product_translations: ProductTranslation[];
  };
  /**
   * The group of the current seat's placement — its live one when `seated`,
   * the last one it had when `ended` — or `null` when it was never placed and
   * always on a waitlist entry. A group is here whether or not it has a name:
   * a seated place with `null` here is one waiting to be placed, never one in
   * an unnamed group.
   */
  group: GroupNaming | null;
  /**
   * The instant the place is ordered by, newest first within a gamer: the
   * current seat's start, or the moment the entry joined the line.
   */
  since: string;
  /**
   * The current seat's pause, by the database's clock (the seat's computed
   * field `pause_state`, which answers an admin and is NULL for anyone else —
   * so this admin read throws rather than read a NULL as not paused). `null`
   * on a waitlist entry, which holds no seat.
   */
  pause: AdminSeatPauseState | null;
}

/**
 * Per-product seat counts for the browse + detail surfaces.
 */
export interface SeatCounts {
  productId: string;
  /** Seats that hold their place on the product. */
  activeCount: number;
  /**
   * The seats the product's cap is measured against, and so what its sign-up
   * state is read from: `activeCount` itself, except on a trial, whose cap is
   * per session — there it is the seats held on the roomiest session a family
   * may book now (`trialHeldAgainstCap`).
   */
  heldAgainstCap: number;
  waitlistCount: number;
  /**
   * Per-gamer signup state for the logged-in customer's children on this
   * product, keyed by `participant_id`. A gamer with neither a seat that holds
   * its place nor a waitlist entry is simply absent from the map. The detail
   * page's signup form uses this to disable each already-signed-up child in
   * the picker and label them in place.
   *
   * A parent part-way through Stripe Checkout has no seat at all, so their
   * gamer stays selectable — which is what we want: an abandoned checkout must
   * leave the child free to try again.
   */
  myGamerStates: Record<string, "active" | "waitlisted">;
}

/**
 * A product as the seat counts take it: its type, which decides whether its
 * seats are counted per session, and its cap, which a trial with nothing to
 * book reads as reached. Every surface counting seats already holds its rows.
 */
export type SeatCountedProduct = Pick<Product, "id" | "product_type" | "seat_count">;

/**
 * The seats a trial's cap is measured against: a trial has room while any
 * session a family may book now has room, so it is the count on the roomiest
 * of them — the fewest held on a session that is not cancelled. With no such
 * session there is nothing to book, which reads as the cap reached: the cap
 * itself, or nothing on a trial with no cap, which never fills.
 */
export function trialHeldAgainstCap(
  seatCount: number | null,
  sessions: readonly Pick<SessionSeatCount, "session" | "bookedCount">[],
): number {
  const bookable = sessions.filter(({ session }) => !session.cancelled);
  if (bookable.length === 0) return seatCount ?? 0;
  return Math.min(...bookable.map(({ bookedCount }) => bookedCount));
}

export type CreateBookingInput = {
  productId: string;
  participantId: string;
  purchaseShape: PurchaseShape;
  currency: SupportedCurrency;
  /**
   * The consent documents the parent ticked, as slugs — empty on the
   * overwhelming majority of products, which require none.
   *
   * Required here although the wire field is optional, and the asymmetry is the
   * point: the wire has to tolerate an omission so the database gets to give
   * the authoritative refusal, while a *caller* stating the answer explicitly
   * is what keeps a new signup surface from forgetting the question exists.
   */
  consentedDocuments: string[];
  /**
   * The answer to the product's School of Gaming mailing box, or `null` when
   * the product does not ask. Required for the same reason the documents are:
   * a caller has to state it.
   */
  schoolOfGamingMarketingOptIn: boolean | null;
  /**
   * The id the caller pushes its `enrolment` event under once this answers,
   * minted fresh for every attempt — the route's conversion report for the
   * same seat shares it, so each platform counts the two as one.
   */
  eventId: string;
  /**
   * The session a trial is booked for, by its product-local `YYYY-MM-DD`
   * date, or `null` for any other product. Required for the same reason the
   * documents are: a caller has to state it, and the route refuses a trial
   * booked without one.
   */
  sessionDate: string | null;
};

/**
 * What a Checkout Session's booking says about the purchase. `seat_gone` is a
 * settled booking whose seat has since ended: an old link, revisited.
 */
export type CheckoutConfirmation =
  | {
      state: "settled";
      /** A paid booking starts a seat, never a place in line. */
      confirmation: Extract<SignupConfirmation, { status: "active" }>;
      /** The booking's own id: the purchase's id in every advertising report. */
      bookingId: string;
      /** The currency the purchase was made in. */
      currency: SupportedCurrency;
    }
  | { state: "duplicate" }
  | { state: "pending" }
  | { state: "seat_gone" };

/** The facts every signup confirmation carries, whichever place it is. */
interface SignupConfirmationFacts {
  productId: string;
  /**
   * The payer — the profile the confirmation email is always sent to. The page
   * names that address only when the payer is the one reading.
   */
  customerId: string;
  /** The participant's first name — a child's, or the buyer's own on a self seat. */
  participantName: string;
  /**
   * Whether the place is the buyer's own, i.e. `participant_id = customer_id`.
   *
   * Read from the **row**, not from the viewer. That is the structural
   * definition of a self seat and it answers identically for both readers RLS
   * lets in here — a parent reading their own purchase, and a gamer who somehow
   * has the `?p=` link to their own seat. Comparing the participant against
   * `auth.uid()` would call the second of those a self seat and put the whole
   * confirmation into the second person about a child's own signup.
   */
  isSelfSeat: boolean;
}

/**
 * The place behind a just-completed signup, for the purchase confirmation
 * page: a seat that started, or a place in a waitlist. The page joins this to
 * the full product detail (via `useProductDetail`) for pricing + schedule, so
 * this shape carries only what the product row can't: which product, who it's
 * for, and which kind of place it is.
 */
export type SignupConfirmation =
  | ({ status: "active"; seatId: string } & SignupConfirmationFacts)
  | ({
      status: "waitlisted";
      /** What the waitlist-position read names. */
      waitlistEntryId: string;
    } & SignupConfirmationFacts);

export type {
  CancelEnrollmentResponse,
  CreateBookingResponse,
  JoinWaitlistResponse,
  LeaveWaitlistResponse,
} from "./enrollments.contracts";

export type JoinWaitlistInput = {
  productId: string;
  participantId: string;
  /** Ticked consent document slugs — see `CreateBookingInput`. A queue
   *  place is held to the same enrolment conditions as a seat. */
  consentedDocuments: string[];
  /** The School of Gaming mailing answer — see `CreateBookingInput`. */
  schoolOfGamingMarketingOptIn: boolean | null;
  /** The conversion's shared id — see `CreateBookingInput`. */
  eventId: string;
  /**
   * The date whose line to join, on a product selling seats by session, where
   * each date keeps its own waitlist; `null` on every other product. Required
   * for the reason `CreateBookingInput`'s is.
   */
  sessionDate: string | null;
};

/**
 * A booking's JSON body with an unasked School of Gaming box left off the wire
 * rather than sent as null: absent is the one spelling the routes read as "not
 * asked".
 */
function bookingBody<T extends { schoolOfGamingMarketingOptIn: boolean | null }>(
  input: T,
): string {
  const { schoolOfGamingMarketingOptIn, ...rest } = input;
  return JSON.stringify(
    schoolOfGamingMarketingOptIn === null
      ? rest
      : { ...rest, schoolOfGamingMarketingOptIn },
  );
}

export type LeaveWaitlistInput = {
  waitlistEntryId: string;
};

/**
 * A parent ending the live seat of an enrollment they pay for: the enrollment,
 * and the reason and comment they gave, either of which may be left out.
 */
export type CancelEnrollmentInput = CancelEnrollmentBody;

/**
 * A parent's answer to a seat offer, given in My SOG. `accept: false` is a
 * decline, which deletes the queue place — the same act the emailed "No, thank
 * you" performs, and the reason the card puts a confirmation in front of it.
 */
export type InAppSeatOfferResponseInput = {
  waitlistEntryId: string;
  accept: boolean;
};

export class EnrollmentsService {
  constructor(private supabase: AppSupabaseClient) {}

  /**
   * Admin-only: every product the given gamers are on — their enrollments,
   * seated or ended, and their waitlist entries — with product chrome (for the
   * name + the type→admin-route link) and the current placement's group name.
   * Returns `[]` for empty input.
   *
   * Reachable only under the admin RLS policies on the four tables. Ordered by
   * gamer then newest place, so the page can group per child with a stable
   * within-child order.
   */
  async getPlacesForGamers(gamerIds: string[]): Promise<AdminGamerPlace[]> {
    if (gamerIds.length === 0) return [];

    const [
      { data: enrollments, error },
      { data: entries, error: entriesError },
    ] = await Promise.all([
      buildGamerEnrollmentsQuery(this.supabase, gamerIds),
      buildGamerWaitlistQuery(this.supabase, gamerIds),
    ]);
    if (error) throw error;
    if (entriesError) throw entriesError;

    const places: AdminGamerPlace[] = [
      ...enrollments.flatMap((enrollment): AdminGamerPlace[] => {
        const seat = currentSeatOf(enrollment.seats);
        if (seat === null) return [];
        const placement = lastPlacementOf(seat.seat_placements);
        return [
          {
            id: enrollment.id,
            participantId: enrollment.participant_id,
            state: seatAnswer(seat.is_held) ? "seated" : "ended",
            product: enrollment.product,
            group:
              placement === null
                ? null
                : {
                    name: placement.group.name,
                    fallbackOrdinal: placement.group.fallback_ordinal,
                  },
            since: seat.started_at,
            pause: adminSeatPauseState.parse(seat.pause_state),
          },
        ];
      }),
      ...entries.map(
        (entry): AdminGamerPlace => ({
          id: entry.id,
          participantId: entry.participant_id,
          state: "waitlisted",
          product: entry.product,
          group: null,
          since: entry.waitlisted_at,
          pause: null,
        }),
      ),
    ];

    return places.sort(
      (a, b) =>
        a.participantId.localeCompare(b.participantId) ||
        Date.parse(b.since) - Date.parse(a.since),
    );
  }

  /**
   * Admin-only: the pause of each seat named, keyed by its id, as the seat's
   * computed field `pause_state` answers an admin — the database's answer on
   * its own clock. A seat deleted since its id was read is absent from the map; a
   * non-admin's NULL throws rather than read as not paused.
   */
  async getPauseStatesForSeats(
    seatIds: readonly string[],
  ): Promise<Map<string, AdminSeatPauseState>> {
    const states = new Map<string, AdminSeatPauseState>();
    // One row per id, so each chunk is bounded by construction.
    const answers = await Promise.all(
      chunkKeys(seatIds).map((batch) =>
        this.supabase.from("seats").select("id, pause_state").in("id", batch),
      ),
    );
    for (const { data, error } of answers) {
      if (error) throw error;
      for (const row of data) {
        states.set(row.id, adminSeatPauseState.parse(row.pause_state));
      }
    }
    return states;
  }

  /**
   * The logged-in user's enrollments — one per family card — joined with the
   * bits the family dashboards need: per-product weekly slots, start/end-date
   * bounds and timezone, and each enrollment's seats with their placements.
   *
   * An enrollment is returned while it holds a seat, and once its seats have
   * all ended only if its participant was seated at a session
   * (`was_seated_at_a_session`): then it is the family's history, shown as a
   * finished card. One given up or removed before its first session is not
   * returned at all. A held seat with no placement holding a place is
   * returned too: the schedule lives on the *product* (`schedule_slots`), not
   * the group, so an unplaced gamer's sessions are identical to a placed one's
   * — the only
   * difference is there's no voice room to join yet. The adapter keys off
   * `groupId` (null → a plain card whose Join stays locked and which opens no
   * page) so a parent sees their purchase reflected immediately instead of an
   * empty section while an admin places the gamer in a group.
   *
   * Each row carries its planned sessions as the database expands them; what
   * is next is the client-side roll-up's to decide, because it re-derives on
   * the shared clock. This method hands back the raw rows with everything the
   * roll-up needs in one round trip.
   *
   * Audience selects which column the read is keyed off:
   *   - 'customer' → the enrollments holding a seat the parent pays for
   *     (`seats.customer_id = auth.uid()`), across all their kids, with only
   *     the seats they pay for: a customer sees the seats they pay for.
   *   - 'gamer' → `participant_id = auth.uid()`: only the logged-in gamer's
   *     enrollments.
   * The matching RLS policies gate the other audience out either way; the
   * filter is here so the network call doesn't drag rows the policy would
   * just reject.
   */
  async getMyEnrollments(
    audience: SessionAudience,
  ): Promise<MyEnrollmentRow[]> {
    const { data: claims } = await this.supabase.auth.getClaims();
    const userId = claims?.claims.sub;
    if (!userId) return [];

    // Fetch the enrollments and the subscription-state signals concurrently.
    // The signals come from `get_my_enrollment_subscription_states` rather than
    // a `family_subscriptions` embed because gamers have no SELECT access to
    // that table — the RPC self-scopes via auth.uid() and returns only the
    // enrollment and seat ids, status, period end and scheduled end (no money),
    // so it works identically for both audiences. One RPC carries both the
    // past_due flag and the canceling access-until date; the client derives
    // each below.
    const [
      { data, error },
      { data: subRows, error: subError },
      { data: planRows, error: planError },
    ] = await Promise.all([
      audience === "customer"
        ? buildMyEnrollmentsQuery(this.supabase).eq("seats.customer_id", userId)
        : buildMyEnrollmentsQuery(this.supabase).eq("participant_id", userId),
      this.supabase.rpc("get_my_enrollment_subscription_states"),
      // The plan comes from its own self-scoped read: the database expands it,
      // and the cancellations folded into it are a table no client role can
      // read, so the select above cannot embed it.
      this.supabase.rpc("get_my_planned_sessions"),
    ]);

    if (error) throw error;
    // Not secondary like the badges: without the plan no card can name a
    // session, and an empty one would tell a family nothing is ahead of them.
    if (planError) throw planError;

    // The read answers for every enrollment the caller is party to, in either
    // role; the rows above are one audience's, so only their plans are picked
    // up.
    const planByEnrollment = new Map<string, SeatPlannedSession[]>();
    for (const { enrollmentId, session } of myPlannedSessions.parse(planRows)) {
      const plan = planByEnrollment.get(enrollmentId);
      if (plan) plan.push(session);
      else planByEnrollment.set(enrollmentId, [session]);
    }

    // The badges are a secondary signal — if the state query fails, degrade to
    // "no problem / not canceling" rather than breaking the whole list.
    if (subError) {
      console.error(
        "[getMyEnrollments] subscription-state signals failed:",
        subError,
      );
    }
    // Past_due → payment-problem badge. Canceling → `cancel_at`, the instant
    // Stripe ends the subscription and access ends, used both to clamp the
    // session list and to render the access-until badge.
    const states = myEnrollmentSubscriptionStates.parse(subRows ?? []);
    // Past_due or an overdue pause → payment-problem badge. Paused now → the
    // paused card, with the first session back.
    const problemIds = new Set(
      states.filter((s) => s.payment_problem).map((s) => s.enrollment_id),
    );
    const pausedIds = new Set(
      states.filter((s) => s.paused).map((s) => s.enrollment_id),
    );
    const firstBack = new Map<string, Date>();
    for (const s of states) {
      if (s.first_session_back_at !== null) {
        firstBack.set(s.enrollment_id, new Date(s.first_session_back_at));
      }
    }
    const cancelEnds = new Map<string, Date>();
    for (const s of states) {
      if (isCancelingSubscriptionState(s)) {
        cancelEnds.set(s.enrollment_id, new Date(s.cancel_at));
      }
    }

    return data.flatMap((row) => {
      const seat = currentSeatOf(row.seats);
      // `seats!inner` returns only an enrollment with a seat in the read: not
      // one whose seats went with the erasure of the parent who paid for them,
      // nor, on the customer read, one with no seat this parent pays for.
      if (seat === null) return [];
      if (!showsOnMySog(row, seat)) return [];
      return [
        toMyEnrollmentRow(row, seat, {
          paymentProblem: problemIds.has(row.id),
          paused: pausedIds.has(row.id),
          firstSessionBackAt: firstBack.get(row.id) ?? null,
          subscriptionEndsAt: cancelEnds.get(row.id) ?? null,
          plan: planByEnrollment.get(row.id) ?? [],
          // Only the customer read is the seat's own adult; a gamer's read
          // sees neither embed (no policy on either table) and may not cancel
          // anyway.
          seatPayment: audience === "customer" ? seatPaymentOf(seat) : null,
        }),
      ];
    });
  }

  /**
   * The logged-in user's waitlist entries, with each one's live position —
   * the waitlist cards on both dashboards. The complement of
   * `getMyEnrollments`: between them the two reads cover every place a family
   * has on a product.
   *
   * Audience selects the owner column exactly as it does for the enrollment
   * read ('customer' → every child's spot the parent joined; 'gamer' → only
   * the logged-in child's), with the matching RLS policy gating the other one
   * out regardless.
   *
   * Two reads, not N+1. The entries come back through the caller's own RLS;
   * the positions come from `get_my_waitlist_positions`, which self-scopes on
   * `auth.uid()` and is SECURITY DEFINER because a position counts entries the
   * caller may not see. Calling the single-entry `get_waitlist_position` per
   * card would issue N round trips answered at N different instants — an admin
   * promotion landing mid-flight nulls one card's position while its
   * neighbours keep a staler one.
   *
   * An entry with no position in the map is DROPPED rather than rendered. The
   * two reads run concurrently, so a promotion landing between them leaves an
   * entry the select still returned and the RPC no longer ranks; that family
   * now holds a seat, and showing them a waitlist card — at a fabricated
   * position, since `position` is required — would be worse than showing
   * nothing. Nothing here schedules a retry, so the entry simply stays absent
   * until some independent refetch — a remount, or React Query's
   * refetch-on-window-focus once the cached data has gone stale — runs both
   * reads again. By then both agree it was promoted, so it never comes back:
   * it appears as an enrollment instead.
   *
   * An entry waiting for one date then reads that date's session from the
   * plan (`planned_session_dates`), after the two reads and concurrently with
   * each other: the instants are the plan's, which the entry does not carry.
   * Each is a fact about the product, so no instant mismatch arises between
   * them as it would between positions.
   */
  async getMyWaitlistEntries(
    audience: SessionAudience,
  ): Promise<MyWaitlistRow[]> {
    const { data: claims } = await this.supabase.auth.getClaims();
    const userId = claims?.claims.sub;
    if (!userId) return [];

    const audienceColumn =
      audience === "customer" ? "customer_id" : "participant_id";

    const [{ data, error }, { data: positionRows, error: positionError }] =
      await Promise.all([
        buildMyWaitlistQuery(this.supabase, audienceColumn, userId),
        this.supabase.rpc("get_my_waitlist_positions"),
      ]);

    if (error) throw error;
    // Unlike the enrollment read's badge signals, this one can't degrade: the
    // position IS the card. Failing loudly beats a band of positionless cards.
    if (positionError) throw positionError;

    const positions = new Map(
      myWaitlistPositions
        .parse(positionRows)
        .map((row) => [row.waitlist_entry_id, row.waitlist_position]),
    );
    const ranked = data.flatMap((row) => {
      const position = positions.get(row.id);
      return position === undefined ? [] : [{ row, position }];
    });

    // A dated entry's card names its session, whose instants are the plan's:
    // one read of the date per dated entry, and none for a family with none.
    return Promise.all(
      ranked.map(async ({ row, position }) =>
        toMyWaitlistRow(
          row,
          position,
          row.session_date === null
            ? []
            : await readDatePlan(this.supabase, row.product.id, row.session_date),
        ),
      ),
    );
  }

  /**
   * Aggregate counts feeding the seat-left pill and the "already signed up"
   * detection for the listed products.
   *
   * The counts are derived by the database when read
   * (`get_product_seat_counts`, the same for every caller); `myGamerStates` is
   * derived per customer from the seats they pay for and the waitlist entries
   * they hold on each product.
   */
  async getSeatCounts(
    products: readonly SeatCountedProduct[],
  ): Promise<SeatCounts[]> {
    if (products.length === 0) return [];
    const productIds = products.map((product) => product.id);

    const [{ data: countsData, error: countsErr }, trialCaps] =
      await Promise.all([
        this.supabase.rpc("get_product_seat_counts", {
          p_product_ids: productIds,
        }),
        this.trialHeldAgainstCaps(products),
      ]);
    if (countsErr) throw countsErr;

    const countsByProduct = new Map<string, SeatCounts>();
    for (const id of productIds) {
      const row = countsData.find((r) => r.product_id === id);
      const activeCount = row?.held_count ?? 0;
      countsByProduct.set(id, {
        productId: id,
        activeCount,
        heldAgainstCap: trialCaps.get(id) ?? activeCount,
        waitlistCount: row?.waitlist_count ?? 0,
        myGamerStates: {},
      });
    }

    // Per-gamer signup state on each of the listed products. A seat that holds
    // its place locks a child out of the picker as "signed up" and outranks a
    // place in line; an ended seat leaves the child free to sign up again.
    const { data: claims } = await this.supabase.auth.getClaims();
    const userId = claims?.claims.sub;
    if (userId) {
      const [{ data: seats }, { data: entries }] = await Promise.all([
        this.supabase
          .from("seats")
          .select("product_id, participant_id")
          .eq("customer_id", userId)
          .in("product_id", productIds)
          .eq("is_held", true),
        // A place whose date's session has ended waits for nothing, and the
        // child is free to sign up again (`is_open`, the database's answer).
        this.supabase
          .from("waitlist_entries")
          .select("product_id, participant_id")
          .eq("customer_id", userId)
          .in("product_id", productIds)
          .eq("is_open", true),
      ]);
      for (const entry of entries ?? []) {
        const counts = countsByProduct.get(entry.product_id);
        if (counts) counts.myGamerStates[entry.participant_id] = "waitlisted";
      }
      for (const seat of seats ?? []) {
        const counts = countsByProduct.get(seat.product_id);
        if (counts) {
          counts.myGamerStates[seat.participant_id] = "active";
        }
      }
    }

    return [...countsByProduct.values()];
  }

  /**
   * `heldAgainstCap` for each product among them that sells its seats by
   * session — a trial — by id; the others are absent. Such a product's seats
   * are counted per date, one read per product, all at once — the shop lists
   * few — and a call with none of them reads nothing here.
   */
  private async trialHeldAgainstCaps(
    products: readonly SeatCountedProduct[],
  ): Promise<Map<string, number>> {
    const trials = products.filter((product) =>
      sellsSeatsBySession(product.product_type),
    );
    const groups = new GroupsService(this.supabase);
    const sessions = await Promise.all(
      trials.map((trial) => groups.getSessionSeatCounts(trial.id)),
    );
    return new Map(
      trials.map((trial, index) => [
        trial.id,
        trialHeldAgainstCap(trial.seat_count, sessions[index]),
      ]),
    );
  }

  /**
   * The place behind a just-completed signup, for the purchase confirmation
   * page (`/shop/confirmation?p=<id>`): a seat a free or municipality signup
   * started, or a waitlist entry a join filed, by its id. Gated entirely by
   * RLS: the customer policies (`customer_id = auth.uid()`) are the intended
   * path — a parent reading their own purchase. RLS *also* lets a gamer read
   * their OWN seat or entry, so a logged-in child who somehow has the `?p=`
   * link can load their own confirmation. That's not the intended flow but it's
   * harmless: own data only (no IDOR), and the product detail is public anyway.
   * Returns null when the id matches nothing the caller may see (a stale or
   * forged `?p=` link), which the page renders as a friendly "couldn't find
   * that order" fallback.
   *
   * A seat that no longer holds its place has no confirmation to show: an
   * ended seat is kept as history, and an old link to it reads as null like a
   * seat that is gone, never as "enrolled".
   */
  async getConfirmation(id: string): Promise<SignupConfirmation | null> {
    const [
      { data: seat, error },
      { data: entry, error: entryError },
    ] = await Promise.all([
      this.supabase
        .from("seats")
        .select(
          `
            id, product_id, participant_id, customer_id, is_held,
            enrollment:enrollments!seats_enrollment_fkey!inner(
              participant:profiles!enrollments_participant_id_fkey!inner(first_name)
            )
          `,
        )
        .eq("id", id)
        .maybeSingle(),
      this.supabase
        .from("waitlist_entries")
        .select(
          `
            id, product_id, participant_id, customer_id,
            participant:profiles!waitlist_entries_participant_id_fkey!inner(first_name)
          `,
        )
        .eq("id", id)
        .maybeSingle(),
    ]);

    if (error) throw error;
    if (entryError) throw entryError;

    if (seat) {
      if (!seatAnswer(seat.is_held)) return null;
      return {
        status: "active",
        seatId: seat.id,
        productId: seat.product_id,
        customerId: seat.customer_id,
        participantName: seat.enrollment.participant.first_name,
        isSelfSeat: seat.participant_id === seat.customer_id,
      };
    }
    if (entry) {
      return {
        status: "waitlisted",
        waitlistEntryId: entry.id,
        productId: entry.product_id,
        customerId: entry.customer_id,
        participantName: entry.participant.first_name,
        isSelfSeat: entry.participant_id === entry.customer_id,
      };
    }
    return null;
  }

  /**
   * The read for a paid signup, which arrives holding a Stripe Checkout Session
   * id instead of a seat id — no seat existed when the `success_url` was
   * built. The booking records the Session, and the seat it started as
   * `booked` records the booking (a seat a switch, a move or a promotion
   * started later can carry the same booking, which is why the start cause
   * picks it out).
   *
   * `bookings` is readable only by the customer who booked, so a session id
   * belonging to someone else reads as null rather than as anyone's order.
   */
  async getConfirmationByCheckoutSession(
    checkoutSessionId: string,
  ): Promise<CheckoutConfirmation | null> {
    const { data, error } = await this.supabase
      .from("bookings")
      .select(
        `
          id, status, currency, participant_id, customer_id,
          participant:profiles!bookings_participant_id_fkey(first_name),
          seats!seats_booking_id_fkey(id, product_id, start_cause, is_held)
        `,
      )
      .eq("stripe_checkout_session_id", checkoutSessionId)
      .maybeSingle();

    if (error) throw error;
    if (!data) return null;

    if (data.status !== "settled") return { state: data.status };
    const seat = data.seats.find((s) => s.start_cause === "booked");
    if (!seat || !seatAnswer(seat.is_held)) {
      return { state: "seat_gone" };
    }
    // A booking with a Checkout Session has a paid shape, so a currency
    // (chk_bookings_shape_iff_currency), and checkout takes only a supported one.
    if (!isSupportedCurrency(data.currency)) {
      throw new Error(
        `booking ${data.id} is settled in an unsupported currency: ${data.currency}`,
      );
    }

    return {
      state: "settled",
      bookingId: data.id,
      currency: data.currency,
      confirmation: {
        status: "active",
        seatId: seat.id,
        productId: seat.product_id,
        customerId: data.customer_id,
        participantName: data.participant.first_name,
        isSelfSeat: data.participant_id === data.customer_id,
      },
    };
  }

  /**
   * The caller's 1-based position on a product's waitlist for one of their own
   * waitlist entries — the "you're #N" read for the post-join summary.
   * Recomputed live from (waitlisted_at, id), so it shrinks as people ahead
   * leave — unlike the stamped-at-join value join_waitlist returns.
   *
   * Backed by the get_waitlist_position RPC: SECURITY DEFINER so it can count
   * past the caller's RLS, but owner-authorized (customer_id OR participant_id)
   * and returns ONLY the integer. Null when the entry is unknown or not the
   * caller's — the contract schema makes that nullability explicit (codegen
   * types the RPC as a bare number). Uses the injected RLS-scoped client, like
   * the other read methods.
   */
  async getWaitlistPosition(waitlistEntryId: string): Promise<number | null> {
    const { data, error } = await this.supabase.rpc("get_waitlist_position", {
      p_waitlist_entry_id: waitlistEntryId,
    });
    if (error) throw error;
    return waitlistPositionResult.parse(data);
  }

  // ------------------------------------------------------------------
  // Write methods — fetch() to API routes. The injected supabase client
  // is intentionally unused here (per the service-layer pattern in
  // CLAUDE.md). We hit our own endpoints because they need server-side
  // Stripe + admin-client work.
  // ------------------------------------------------------------------

  async createBooking(
    input: CreateBookingInput,
  ): Promise<CreateBookingResponse> {
    // No session is left off the wire rather than sent as null: absent is
    // what the route reads as "not a trial booking".
    const { sessionDate, ...rest } = input;
    const response = await fetch("/api/checkout/products/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bookingBody(sessionDate === null ? rest : { ...rest, sessionDate }),
    });
    if (!response.ok) {
      // An `ApiError` rather than a bare `Error`: the panel branches on the
      // consent-refusal code this route can attach, and only this shape carries
      // it. The message is unchanged either way.
      throw await readApiError(response, "Failed to start checkout");
    }
    return parseJsonResponse(response, createBookingResponse);
  }

  async joinWaitlist(input: JoinWaitlistInput): Promise<JoinWaitlistResponse> {
    // Absent for no date, as on the signup door above.
    const { sessionDate, ...rest } = input;
    const response = await fetch("/api/waitlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bookingBody(sessionDate === null ? rest : { ...rest, sessionDate }),
    });
    if (!response.ok) {
      // Same shape as the signup door above, and for the same reason: this
      // route can refuse a stale consent list too.
      throw await readApiError(response, "Failed to join waitlist");
    }
    return parseJsonResponse(response, joinWaitlistResponse);
  }

  /**
   * Give up a waitlist spot — the same collection the join POSTs to, addressed
   * with DELETE. Parent-only, and enforced in the database rather than here:
   * the route is role-gated to `customer` and the RPC underneath keys on
   * `customer_id = auth.uid()`, so a gamer's call would be refused even if the
   * UI ever offered them the button.
   */
  async leaveWaitlist(
    input: LeaveWaitlistInput,
  ): Promise<LeaveWaitlistResponse> {
    const response = await fetch("/api/waitlist", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(response, "Failed to leave waitlist"),
      );
    }
    return parseJsonResponse(response, leaveWaitlistResponse);
  }

  /**
   * End the live seat of an enrollment the parent pays for. `ended` means it
   * is over; `portal` means it carries a subscription and is still held, and
   * the caller navigates the whole page to the returned Stripe portal URL to
   * cancel it there. Parent-only, enforced by the route's role gate and by the
   * RPC keying on the seat's customer.
   */
  async cancelEnrollment(
    input: CancelEnrollmentInput,
  ): Promise<CancelEnrollmentResponse> {
    const response = await fetch("/api/enrollments/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(response, "Failed to cancel enrolment"),
      );
    }
    return parseJsonResponse(response, cancelEnrollmentResponse);
  }

  /**
   * Answer a seat offer from inside My SOG — the same yes-or-no the emailed
   * links carry, given by a parent who is already signed in.
   *
   * The body names only the waitlist entry: the session is the credential
   * here, and the route proves the entry belongs to the caller under their own
   * RLS before it reads the stored stamp. There is no token to send and none to
   * check.
   *
   * **Every outcome is a 200**, including the two the card has to draw as a
   * lapsed offer rather than as a failure: `expired` is the window closing
   * between the paint and the press, and `invalid` is the offer having already
   * been answered or superseded. A rejection from this method therefore means
   * the request itself did not land, which is the only case the parent should
   * be asked to try again.
   */
  async respondToSeatOffer(
    input: InAppSeatOfferResponseInput,
  ): Promise<SeatOfferRespondResponse> {
    const response = await fetch("/api/waitlist/seat-offer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(response, "Failed to answer the seat offer"),
      );
    }
    return parseJsonResponse(response, seatOfferRespondResponse);
  }

  /**
   * Ask the server to notice any seat offers whose deadline has passed,
   * and tell staff about them.
   *
   * **This is the whole of the feature's clock, and it is an observation rather
   * than a schedule.** Nothing in a database notices time passing; instead an
   * admin arriving at a surface that would care about a lapsed offer says so,
   * and the route claims and mails whatever it finds. The claim is exactly-once
   * inside one statement, so several admins landing together produce one mail
   * between them.
   *
   * Cheap and usually empty — the common answer is `{ claimed: 0 }`, which is
   * why callers may fire it on mount without thinking about it.
   */
  async sweepSeatOffers(): Promise<SeatOfferSweepResponse> {
    const response = await fetch("/api/admin/seat-offers/sweep", {
      method: "POST",
    });
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(response, "Failed to sweep seat offers"),
      );
    }
    return parseJsonResponse(response, seatOfferSweepResponse);
  }
}

// ---------------------------------------------------------------------------
// Query builders and adapters between the raw select shape and the row shape
// exposed to UI. Each builder is standalone so its row type can be inferred
// via `QueryData` with no hand-written shape and no cast (select string and
// type stay in lockstep — drift is a compile error).
// ---------------------------------------------------------------------------

/** A seat period as a read selects it: when it started and when it ended. */
interface SeatPeriodColumns {
  started_at: string;
  ended_at: string | null;
}

/**
 * The enrollment's current seat: the last one it started. Seats of one
 * enrollment never overlap, so the last to start is the live one whenever any
 * is live, and otherwise the one whose end finished the enrollment. `null` for
 * an empty list: an enrollment can hold no seat once the parent who paid for
 * its seats is erased, since their seats go with them and the enrollment stays.
 */
function currentSeatOf<T extends SeatPeriodColumns>(seats: readonly T[]): T | null {
  let current: T | null = null;
  for (const seat of seats) {
    if (current === null || seat.started_at > current.started_at) current = seat;
  }
  return current;
}

/**
 * A seat's placement to show: its live one, or the last it had. A seat is in
 * at most one group at a time, so the last to start is that one.
 */
function lastPlacementOf<T extends SeatPeriodColumns>(
  placements: readonly T[],
): T | null {
  return currentSeatOf(placements);
}

/**
 * Builds the admin "assigned products" enrollment read: every enrollment of the
 * given gamers with its seats, their placements' group names and product chrome.
 * `products!inner` mirrors the schema — `enrollments.product_id` is NOT NULL
 * with ON DELETE CASCADE, so an enrollment never outlives its product.
 */
function buildGamerEnrollmentsQuery(
  supabase: AppSupabaseClient,
  gamerIds: string[],
) {
  return supabase
    .from("enrollments")
    .select(
      `
        id, participant_id,
        product:products!inner(id, product_type, product_translations(*)),
        seats!seats_enrollment_fkey(
          started_at, ended_at, is_held, pause_state,
          seat_placements!seat_placements_seat_fkey(
            started_at, ended_at,
            group:product_groups!seat_placements_group_fkey!inner(name, fallback_ordinal)
          )
        )
      `,
    )
    .in("participant_id", gamerIds);
}

/** The admin read's waitlist half, with the same product chrome. */
function buildGamerWaitlistQuery(
  supabase: AppSupabaseClient,
  gamerIds: string[],
) {
  return supabase
    .from("waitlist_entries")
    .select(
      `
        id, participant_id, waitlisted_at,
        product:products!inner(id, product_type, product_translations(*))
      `,
    )
    .in("participant_id", gamerIds)
    // A place whose date's session has ended waits for nothing.
    .eq("is_open", true);
}

/**
 * Builds the family enrollment read. `!inner` on the product and participant
 * embeds (NOT-NULL FKs, so an inner join drops nothing) lets the inferred row
 * treat them as non-null; `!inner` on the seats lets the customer audience's
 * filter on `seats.customer_id` keep only the enrollments holding a seat they
 * pay for, and only those seats.
 */
function buildMyEnrollmentsQuery(supabase: AppSupabaseClient) {
  return supabase.from("enrollments").select(
    `
      id,
      participant_id,
      was_seated_at_a_session,
      product:products!inner(
        id, product_type, topic, timezone, start_date, end_date, delivery_mode,
        voice_room_mode, external_voice_url,
        product_translations(*),
        schedule_slots(weekday, start_time, duration_minutes),
        location:locations(name, name_i18n)
      ),
      participant:profiles!enrollments_participant_id_fkey!inner(first_name),
      seats!seats_enrollment_fkey!inner(
        id, customer_id, session_date, started_at, ended_at, is_held,
        booking:bookings(purchase_shape),
        subscription:family_subscriptions(status),
        seat_placements!seat_placements_seat_fkey(group_id, started_at, ended_at)
      )
    `,
  );
}

type RawMyEnrollmentRow = QueryData<
  ReturnType<typeof buildMyEnrollmentsQuery>
>[number];

type RawMySeat = RawMyEnrollmentRow["seats"][number];

/**
 * Builds the waitlist read for one audience — the counterpart to the
 * enrollment builder, and the same shape of thing: `!inner` on both NOT-NULL-FK
 * embeds so the inferred row treats `product` and `participant` as non-null.
 *
 * The product shell it selects mirrors the enrollment builder's minus the
 * parts only a seat produces — see `MyWaitlistRow` for why each half is where
 * it is. No location embed: a waitlisted card's footer is the queue sentence,
 * so there is no site line for one to fill. The product's id is selected only
 * to read a dated entry's session from the plan, and goes no further.
 *
 * `seat_offer_sent_at` and the `seat_offer_deadline` computed field are the
 * two columns here that are not about the product, and they are selected
 * rather than asked of the position RPC on purpose: that RPC
 * is SECURITY DEFINER and counts past the caller's RLS, so its answer is
 * deliberately bounded to an id and an integer. This is the caller's own entry,
 * under their own policies.
 *
 * Ordered by the line's own order — oldest first, `id` breaking sub-tick ties,
 * the same tiebreaker the position derivation uses — so the cards keep a
 * stable order that means something (longest wait at the top).
 */
function buildMyWaitlistQuery(
  supabase: AppSupabaseClient,
  audienceColumn: "customer_id" | "participant_id",
  userId: string,
) {
  return supabase
    .from("waitlist_entries")
    .select(
      `
        id,
        participant_id,
        session_date,
        seat_offer_sent_at,
        seat_offer_deadline,
        product:products!inner(
          id, product_type, topic, timezone, start_date, end_date, delivery_mode,
          voice_room_mode, external_voice_url,
          product_translations(*),
          schedule_slots(weekday, start_time, duration_minutes)
        ),
        participant:profiles!waitlist_entries_participant_id_fkey!inner(
          first_name
        )
      `,
    )
    .eq(audienceColumn, userId)
    // A place whose date's session has ended waits for nothing: no card.
    .eq("is_open", true)
    .order("waitlisted_at", { ascending: true })
    .order("id", { ascending: true });
}

type RawMyWaitlistRow = QueryData<ReturnType<typeof buildMyWaitlistQuery>>[number];

/**
 * Whether an enrollment has a card on My SOG: while its current seat holds its
 * place, and once it holds none only if its participant was seated at a
 * session — on the register of one that has started and was not cancelled.
 * A place given up or removed before its first session leaves no card. Both
 * halves are the database's answers, so no clock here decides either.
 */
function showsOnMySog(row: RawMyEnrollmentRow, seat: RawMySeat): boolean {
  return seatAnswer(seat.is_held) || seatAnswer(row.was_seated_at_a_session);
}

function toMyEnrollmentRow(
  row: RawMyEnrollmentRow,
  seat: RawMySeat,
  signals: Pick<
    MyEnrollmentRow,
    | "paymentProblem"
    | "paused"
    | "firstSessionBackAt"
    | "subscriptionEndsAt"
    | "plan"
    | "seatPayment"
  >,
): MyEnrollmentRow {
  // Both non-null via the `!inner` joins in buildMyEnrollmentsQuery.
  const { product, participant } = row;
  const held = seatAnswer(seat.is_held);
  const placement = lastPlacementOf(seat.seat_placements);
  // On a held seat its last placement places it now while that placement is
  // open or runs to the seat's own end, as a dated seat's day does; one
  // that ends before the seat does was a regroup's out of every group. Both
  // ends are the database's instants, so no clock here decides it.
  const placedNow =
    placement !== null &&
    (!held ||
      placement.ended_at === null ||
      (seat.ended_at !== null &&
        Date.parse(placement.ended_at) === Date.parse(seat.ended_at)))
      ? placement
      : null;
  return {
    enrollmentId: row.id,
    liveSeatId: held ? seat.id : null,
    participant: { id: row.participant_id, firstName: participant.first_name },
    product: {
      id: product.id,
      type: product.product_type,
      topic: product.topic,
      timezone: product.timezone,
      startDate: product.start_date,
      endDate: product.end_date,
      deliveryMode: product.delivery_mode,
      // The join is gated here rather than in the select, because the select
      // cannot express it: an online municipality club has a `location_id` and
      // no site. See `MyEnrollmentRow.product.site`.
      site: gamersAttendSite(product.delivery_mode) ? product.location : null,
      voiceRoom: productVoiceRoom(product, product.product_translations),
      translations: product.product_translations,
    },
    groupId: placedNow?.group_id ?? null,
    // Parsed here rather than carried as text, so every consumer works in
    // instants and none of them re-parses the same string per render tick.
    seatStartedAt: new Date(seat.started_at),
    sessionDate: seat.session_date,
    placedAt: placedNow === null ? null : new Date(placedNow.started_at),
    endedAt:
      !held && seat.ended_at !== null ? new Date(seat.ended_at) : null,
    slots: mapScheduleSlots(requireScheduleSlots(product.schedule_slots), (s) => ({
      weekday: s.weekday,
      startTime: s.start_time,
      durationMinutes: s.duration_minutes,
    })),
    ...signals,
  };
}

/**
 * How money touches a seat, from its subscription row and the booking it
 * carries — the same split `cancel_my_enrollment` makes, so the dialog a
 * parent opens describes what the cancel will actually do.
 */
function seatPaymentOf(seat: RawMySeat): SeatPayment {
  const { subscription, booking } = seat;
  if (subscription !== null && subscription.status !== "cancelled") {
    return "subscription";
  }
  const shape = booking?.purchase_shape ?? null;
  // Bought through a subscription Checkout whose subscription row has not
  // landed yet: the cancel answers "try again shortly", from the monthly form.
  if (shape === "subscription_monthly" && subscription === null) {
    return "subscription";
  }
  return shape === "single_payment" ? "once" : "none";
}

/**
 * The plan's session on one date of a product, as `planned_session_dates`
 * expands it: empty when the plan holds no session that day. It reads the
 * product and its schedule as every caller does, so it answers a gamer as it
 * answers their parent.
 */
async function readDatePlan(
  supabase: AppSupabaseClient,
  productId: string,
  date: string,
): Promise<PlannedSession[]> {
  const { data, error } = await supabase.rpc("planned_session_dates", {
    p_product_id: productId,
    p_from: date,
    p_to: date,
  });
  if (error) throw error;
  return plannedSessionRows.parse(data);
}

function toMyWaitlistRow(
  row: RawMyWaitlistRow,
  position: number,
  plan: readonly PlannedSession[],
): MyWaitlistRow {
  // Both non-null via the `!inner` joins in buildMyWaitlistQuery.
  const { product, participant } = row;
  return {
    waitlistEntryId: row.id,
    participant: { id: row.participant_id, firstName: participant.first_name },
    product: {
      type: product.product_type,
      topic: product.topic,
      timezone: product.timezone,
      startDate: product.start_date,
      endDate: product.end_date,
      deliveryMode: product.delivery_mode,
      voiceRoom: productVoiceRoom(product, product.product_translations),
      translations: product.product_translations,
    },
    slots: mapScheduleSlots(requireScheduleSlots(product.schedule_slots), (s) => ({
      weekday: s.weekday,
      startTime: s.start_time,
      durationMinutes: s.duration_minutes,
    })),
    sessionDate: row.session_date,
    plan,
    position,
    seatOfferSentAt: row.seat_offer_sent_at,
    seatOfferDeadline: row.seat_offer_deadline,
  };
}
