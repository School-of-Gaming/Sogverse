import { formatInTimeZone } from "date-fns-tz";
import {
  formatProductSchedule,
  formatSingleSession,
  mapScheduleSlots,
  scheduleCardLines,
  type ScheduleSlots,
} from "@/lib/products/format-product-schedule";
import { formatDateOnly } from "@/lib/date-format";
import { INERT_HREF, ROUTES } from "@/lib/constants/routes";
import { formattingLocale, type SupportedLocale } from "@/lib/constants/locales";
import { VOICE_CONFIG } from "@/lib/constants/voice";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import { localizedLocationName } from "@/lib/locations/localized-name";
import { runEndedOn, runLiveness, type RunLiveness } from "@/lib/product-run";
import { nextRunning, type PlannedSession } from "@/lib/planned-sessions";
import type { FamilyMember } from "@/services/family/family.service";
import type {
  MyEnrollmentRow,
  MyWaitlistRow,
  SeatPayment,
} from "@/services/enrollments/enrollments.service";
import type { DeliveryMode, ProductTopic, ProductType } from "@/types";
import {
  gamersAttendSite,
  hasVoiceRoom as modeHasVoiceRoom,
} from "@/lib/products/delivery-mode";
import type { ProductVoiceRoom } from "@/lib/products/voice-room";
import type { SessionCancellation } from "@/components/parent/session-card-badge";
import type {
  AppHref,
  MaybeInertHref,
  MaybeInertHrefObject,
} from "@/lib/constants/routes";

/**
 * One **enrollment** — one participant on one product, however many times they
 * left and rejoined — rolled up to the single card the parent and gamer
 * dashboards both render. A place in a waitlist is drawn as a card in the same
 * list, so it is rolled up to the same shape.
 *
 * The family dashboards used to enumerate *occurrences*: a weekly club emitted
 * eight near-identical rows, a camp one per scheduled day, and a family with two
 * children met a screen of cards that mostly said the same thing twice. The
 * question a parent actually opens the page with is shorter — what is each of my
 * children signed up for, when does it run, and is anything wrong — so the unit
 * of the page is the enrollment, exactly as the gedu dashboard's unit is the
 * assignment.
 *
 * The summary is deliberately **flat and pre-derived**: the next session, the
 * schedule in words, and the three exceptional states (a waitlist place, a
 * failing card, a cancelled subscription) all arrive resolved. Nothing here
 * queries, and nothing here formats — a fixture and a live data shell can
 * produce the same shape, which is what lets one page body serve a preview scene
 * and the real route.
 */
export interface FamilyEnrollmentSummary {
  /**
   * The card's stable key and what its actions name: the enrollment's id on a
   * seat's card — its page, its cancel — and the waitlist entry's on a place in
   * line — its leave and its answer to a seat offer.
   */
  id: string;
  /**
   * The seat the enrollment holds, `null` once its seats have all ended and on
   * every place in line. What a payment-problem badge routes its portal session
   * by, and what the prep guide's "I'm ready" is remembered against — so a
   * family rejoining a club is offered the guide for the new seat's first
   * sessions, and a move between groups, which keeps the seat, re-asks nobody.
   */
  liveSeatId: string | null;
  /** Translated product name — the card's title. */
  productName: string;
  productType: ProductType;
  /**
   * The product's topic — what the card asks whether there is a "Before the
   * first session" guide to offer, and which guide.
   *
   * Carried raw rather than pre-resolved into a boolean, because the surface
   * that draws the affordance is also the surface that opens the guide: a
   * resolved "has prep" flag would have to be joined back to the topic to
   * render a single word of it.
   */
  topic: ProductTopic;
  /**
   * How the product is delivered: online, in person or hybrid.
   *
   * **The fact `hasVoiceRoom` is derived from, carried whole because the prep
   * guide asks it a different question.** `hasVoiceRoom` asks whether there is
   * a room to join; the guide also asks whose machines the sessions happen on,
   * which decides whether it includes the install and the test or only the
   * accounts. The guide's resolver asks both of the mode itself.
   */
  deliveryMode: DeliveryMode;
  /**
   * The instant this enrollment stops being offered the prep guide, or `null`
   * for an offer with no end in sight.
   *
   * **The guide is for the family's first two sessions and nobody else.** A
   * family who has been turning up happily for months is set up by definition,
   * and asking them to confirm a "Before the first session" dialog to get their
   * card back would be the platform noticing them for the first time on the
   * day we shipped this. So the offer is bounded by the run's own beginning
   * *for them*: from the moment the seat became theirs to the end of the second
   * session that starts at or after it. See `topicPrepWindowEnd`.
   *
   * **The end travels, not an is-it-open boolean**, because the card holds the
   * live clock and the summary does not: a window closing while a page is open
   * has to close on the card too. `null` means no end — a seat nobody has been
   * placed in yet, or a run with no session left ahead — and there the offer
   * stands until the family says they are ready.
   */
  prepWindowEnd: Date | null;
  /**
   * Start of the soonest session still worth showing, or `null` when there is
   * none: a waitlisted enrollment with no placement, or a run whose schedule has
   * been exhausted.
   */
  nextSessionStart: Date | null;
  /** End of that session. `null` exactly when `nextSessionStart` is. */
  nextSessionEnd: Date | null;
  /**
   * The starts of the cancelled sessions that fall before the next one that
   * runs, soonest first, one per date — or every cancelled one left when none
   * runs. The next session is never a cancelled one, so neither is the Join
   * or the Live badge it drives. Empty on a card with no group behind it.
   */
  cancelledAhead: readonly Date[];
  /**
   * Whether this product has a voice room at all — an online or hybrid one.
   * An in-person enrollment renders **no** Join affordance rather than a locked
   * one: a locked button promises it will open, and a camp in a library has no
   * room behind it that ever will.
   */
  hasVoiceRoom: boolean;
  /**
   * How the product's sessions are joined, with the join instructions still
   * per locale. Meaningful only where `hasVoiceRoom` is true; an in-person
   * product is always `sogverse`.
   */
  voiceRoom: ProductVoiceRoom;
  /** Where the Join navigates. `"#"` keeps it inert. */
  voiceHref: MaybeInertHrefObject;
  /**
   * The site the gamers attend — an in-person or hybrid enrollment's — `null`
   * for an online one. The in-person counterpart of the Join button; a hybrid
   * card carries both, because a hybrid product happens at the site and in the
   * room at once.
   */
  siteName: string | null;
  /** Where a click anywhere on the card navigates — the product's own page. */
  openHref: MaybeInertHref;
  /** The product's last day as a bare `YYYY-MM-DD`, or `null` when open-ended. */
  endDate: string | null;
  /**
   * The day the enrollment's last seat ended, as a bare `YYYY-MM-DD` in the
   * product's zone — a seat booked for one date ended on that date, though it
   * runs to the midnight after it — or `null` while it holds a seat (and on
   * every waitlist place).
   *
   * A finished enrollment is a finished card whatever the product's own dates
   * say: it
   * sorts into the finished band, says when it ended, and opens its page, whose
   * feed stops at the end. See `enrollmentEndedOn`.
   */
  seatEndedOn: string | null;
  /** The zone `endDate` is a date **in** — the product's own. */
  timezone: string;
  /**
   * 1-based place in line when this card is a waitlist entry, `null` on an
   * enrollment's. A place in line is a card in the same list as every
   * enrollment — the family is *in* something, they are just waiting on a seat
   * — so it is a state of this summary rather than a separate band.
   */
  waitlistPosition: number | null;
  /**
   * When a seat was offered to this family, or `null` if none ever has been.
   * Only a place in line can carry one — an offer is made to a waitlist entry —
   * so it is `null` on every enrollment's card by construction.
   *
   * **The raw stamp travels, not a live-or-lapsed verdict**, even though this
   * roll-up already holds a clock. The card is where the answer is *acted* on:
   * an offer that lapses while a parent is looking at it has to flip in place
   * rather than vanish, and after they answer, the card has to keep showing the
   * lapsed state the server just reported. Both need the card to hold state of
   * its own against this value, and a pre-chewed boolean would leave it nothing
   * to hold that state against.
   */
  seatOfferSentAt: string | null;
  /**
   * When that offer lapses, as the database's `seat_offer_deadline` states it,
   * or `null` exactly when {@link seatOfferSentAt} is. The card compares it
   * with the clock and never works it out from the stamp.
   */
  seatOfferDeadline: string | null;
  /**
   * The seat is bought and paid for and nobody has been put in a group yet
   * (`group_id IS NULL`) — the time between a purchase landing and an admin
   * placing the seat in a group, which happens before the first session.
   *
   * **The family is never told about it.** Placement is School of Gaming's job,
   * not something a family waits on, so the card draws an unplaced seat as a
   * plain seat — its schedule, its site, its prep guide — and says nothing
   * about groups or matching. What the flag changes is only what cannot exist
   * yet: no group means no voice room, no feed and no page, so the card has no
   * Join, no link, no chevron and no Live badge.
   *
   * Never true at the same time as `waitlistPosition !== null`: a waitlisted
   * row has no seat to be unplaced in.
   *
   * It *can* be true on a product that has already ended — an admin never
   * placed the seat before the run finished. The card then sorts into the
   * finished band like any ended seat and stays inert, because there is
   * genuinely no page behind an unplaced seat, ended or not, and the feed RPC
   * would refuse it.
   */
  awaiting: boolean;
  /**
   * The family has a payment to sort out: the card behind the subscription is
   * failing, or a pause's restart payment did not go through (then `paused` is
   * true as well).
   */
  paymentProblem: boolean;
  /**
   * The seat is paused now: the child keeps the place and joins nothing until
   * the pause ends. A pause only scheduled ahead is not this; its sessions are
   * simply never the card's next session. Always `false` off a held seat.
   */
  paused: boolean;
  /**
   * While `paused`, the start of the first session the child can join again —
   * the date the card names, never a billing date. `null` when not paused, and
   * on a pause with no return to name (made by hand, or overdue).
   */
  firstSessionBackAt: Date | null;
  /** Set when the parent has cancelled this club's subscription. */
  cancellation: SessionCancellation | null;
  /**
   * What the card's cancel menu offers for this seat, or `null` where there is
   * nothing to cancel from here: a place in line, an ended seat, a run over by
   * its dates, and every card on a gamer's own read, which is not the seat's
   * adult.
   *
   * One derived answer rather than the payment facts behind it, so nothing
   * about money rides on a child's summary beyond which form to show.
   */
  cancelCase: EnrollmentCancelCase | null;
  /**
   * The product's schedule in words ("Monday · 16:30–18:00"), from the shared
   * product-schedule formatter, so a family reads the same sentence the public
   * product page shows them — or, on a seat booked for one date, that one
   * session, in the line an event's card states its date in.
   */
  scheduleLines: readonly string[];
}

/**
 * What cancelling a held seat does, decided from how money touches it.
 *
 * - `free` — no money touched it (free, municipality, comped): it ends now.
 * - `oneOff` — paid once at checkout: it ends now, and a refund is asked for
 *   by email.
 * - `monthly` — a subscription that renews: the parent finishes on Stripe.
 * - `alreadyCancelled` — a subscription already set to stop: there is nothing
 *   left to cancel, so the menu says so and opens nothing. It carries the
 *   instant the place runs out, which the emailed cancel link's page names.
 * - `trialBooking` — a trial booked for a session still to come: cancelling
 *   gives the booking up, and nothing is asked on the way out, because a
 *   session not yet had leaves nothing to say about it.
 */
export type EnrollmentCancelCase =
  | { kind: "free" }
  | { kind: "oneOff" }
  | { kind: "monthly" }
  | { kind: "alreadyCancelled"; accessUntil: Date }
  | { kind: "trialBooking" };

/**
 * What cancelling a held seat does. `accessUntil` is the instant a
 * subscription already set to stop runs out — the same value the card's
 * won't-renew line is drawn from, so a card that says it will not renew always
 * says it is already cancelled too.
 */
export function enrollmentCancelCase(
  payment: SeatPayment,
  accessUntil: Date | null,
): EnrollmentCancelCase {
  switch (payment) {
    case "none":
      return { kind: "free" };
    case "once":
      return { kind: "oneOff" };
    case "subscription":
      return accessUntil === null
        ? { kind: "monthly" }
        : { kind: "alreadyCancelled", accessUntil };
  }
}

/**
 * What cancelling a trial's seat does: a booking still to come is given up,
 * and once its session has started there is nothing the family can cancel,
 * so the card offers no menu. The seat holds its whole date, so what decides
 * is the booked session's start: the plan's row for the seat's date.
 */
export function trialCancelCase(
  sessionDate: string | null,
  plan: readonly PlannedSession[],
  now: Date,
): EnrollmentCancelCase | null {
  const session = bookedSession(sessionDate, plan);
  return session !== undefined && session.startsAt.getTime() > now.getTime()
    ? { kind: "trialBooking" }
    : null;
}

/**
 * What cancelling one enrollment row offers its adult, or `null` where there
 * is nothing to cancel: an ended seat, a run over by its dates while its seat
 * is still held, a gamer's read (which carries no payment, because it is not
 * the seat's adult), and a trial whose session has started. A dated seat is
 * free, so its case turns on its session rather than on money.
 *
 * Exported because two surfaces ask it of the same row and must agree: the
 * card's cancel menu, and the page the emailed cancel link opens.
 */
export function cancelCaseForRow(
  row: MyEnrollmentRow,
  now: Date,
): EnrollmentCancelCase | null {
  const { covered, lockedJoin } = seatPlan(row);
  const { next } = nextSessionFor(covered, now, lockedJoin);
  return seatCancelCase(row, next === null ? null : next.startsAt, now);
}

/**
 * {@link cancelCaseForRow} with the row's next session already found, so the
 * roll-up, which finds it for the card anyway, does not scan the plan twice.
 *
 * A run over by its dates is over by the same test the card's finished state
 * uses, asked of the same next session, so the menu and the page withhold the
 * cancel exactly where the card reads as finished. Its seat may still be held,
 * and cancelling it would record a family who completed the run as one who
 * left.
 */
function seatCancelCase(
  row: MyEnrollmentRow,
  nextSessionStart: Date | null,
  now: Date,
): EnrollmentCancelCase | null {
  if (row.endedAt !== null || row.seatPayment === null) return null;
  const { endDate, timezone } = row.product;
  if (runEndedOn({ endDate, timezone, nextSessionStart }, now) !== null) {
    return null;
  }
  return row.sessionDate !== null
    ? trialCancelCase(row.sessionDate, row.plan, now)
    : enrollmentCancelCase(row.seatPayment, row.subscriptionEndsAt);
}

/**
 * The sessions a seat's card works from: its plan up to the end of the paid
 * window, less every session a pause covers, and whether its Join stays
 * locked, which decides which of them the card can still name
 * (`sessionsAhead`).
 *
 * **A paused session is never one the card names**, whether the pause is under
 * way or only scheduled: the child cannot join it, so the next session is the
 * first one after the pause. While paused that is the first session back.
 */
function seatPlan(row: MyEnrollmentRow): {
  covered: readonly PlannedSession[];
  lockedJoin: boolean;
} {
  const subEnd = row.subscriptionEndsAt;
  return {
    covered: row.plan.filter(
      (session) =>
        !session.paused &&
        (subEnd === null || session.startsAt.getTime() <= subEnd.getTime()),
    ),
    lockedJoin:
      row.groupId === null && modeHasVoiceRoom(row.product.deliveryMode),
  };
}

/** A dated seat's session: the plan's row for the seat's date. */
function bookedSession(
  sessionDate: string | null,
  plan: readonly PlannedSession[],
): PlannedSession | undefined {
  return plan.find(({ date }) => date === sessionDate);
}

/**
 * The last day of a finished run, or `null` while it is still going.
 *
 * The same question the gedu dashboard asks of an assignment, asked of an
 * enrollment: the underlying test is a zone-aware "is this product's final
 * calendar day behind us, with nothing left on the schedule", which is a fact
 * about the product and not about who is looking at it. Wrapped rather than
 * imported at each call site so a family surface names the family concept.
 */
export function enrollmentEndedOn(
  enrollment: Pick<
    FamilyEnrollmentSummary,
    "endDate" | "timezone" | "nextSessionStart" | "seatEndedOn"
  >,
  now: Date,
): string | null {
  // An ended seat is over from its own last day, or from the run's if the run
  // finished first — a seat removed after its camp ran ended with the camp.
  const runEnded = runEndedOn(enrollment, now);
  const { seatEndedOn } = enrollment;
  if (seatEndedOn === null) return runEnded;
  if (runEnded === null) return seatEndedOn;
  return runEnded < seatEndedOn ? runEnded : seatEndedOn;
}

/**
 * Whether this enrollment's next session is running, and whether its room is
 * open, as of one instant — asked together off one clock so the card's gradient,
 * its Live badge and its Join button can never disagree.
 */
export function enrollmentLiveness(
  enrollment: Pick<
    FamilyEnrollmentSummary,
    "nextSessionStart" | "nextSessionEnd" | "hasVoiceRoom"
  >,
  now: Date,
): RunLiveness {
  return runLiveness(enrollment, now);
}

/**
 * How many of the family's *own* sessions the "Before the first session" guide
 * is offered across.
 *
 * Two rather than one, because the first session is where a setup problem is
 * discovered rather than where it stops mattering: a family who could not get
 * the account working on Monday is exactly the family who wants the steps again
 * before Wednesday. Two rather than a fixed number of days, because a club
 * meeting weekly and a camp meeting every morning are the same two sessions of
 * experience at wildly different distances from the purchase.
 */
export const TOPIC_PREP_WINDOW_SESSIONS = 2;

/**
 * The instant the prep offer closes, given the occurrences ahead of the moment
 * the seat became this family's.
 *
 * **Only occurrences that start at or after the moment count.** A family placed
 * mid-session did not attend that one, so it teaches them nothing and must not
 * spend half their window; a family placed fifteen minutes before a session
 * gets that session and the one after it. A session starting at the very
 * moment is theirs whole. A trial's one session is always ahead of its
 * moment: a dated seat and its placement start at its date's product-local
 * midnight, or when booked on the day itself before the session ends, so that
 * session is its window; booked while it is under way, none is ahead, the
 * third answer below.
 *
 * Three answers, and the third is the one worth stating outright:
 *
 * - two or more ahead → the **end of the second**, which is the ordinary case;
 * - exactly one ahead → the end of that one, which is what a single-afternoon
 *   event has and all it could ever have;
 * - none ahead → **`null`, meaning no end at all.** A seat nobody has been
 *   placed in yet lands here, a family with the whole setup ahead of them and
 *   no date to measure it against. Closing the offer on them would withhold
 *   the guide from precisely the reader it is written for.
 *
 * Takes the occurrences rather than fetching them, so the same rule serves the
 * live roll-up and a fixture. They are expected soonest-first, which is the
 * order the plan arrives in.
 */
export function topicPrepWindowEnd(
  occurrences: readonly { start: Date; end: Date }[],
  startMoment: Date,
): Date | null {
  const theirs = occurrences.filter(
    (occurrence) => occurrence.start.getTime() >= startMoment.getTime(),
  );
  if (theirs.length === 0) return null;
  const last = theirs[Math.min(TOPIC_PREP_WINDOW_SESSIONS, theirs.length) - 1];
  return last.end;
}

/**
 * One row's prep-window end — the whole derivation, from the row alone.
 *
 * **Nothing here reads the clock.** The answer comes from the two stamps on the
 * row and the seat's planned sessions, all of which are fixed for as long as
 * the row is; that is what lets the dashboards compute it once per row instead
 * of once per row per tick, and it is the property to preserve if this ever
 * grows a branch.
 *
 * The plan reaches back to the day the seat became the family's, so the
 * sessions after that moment are in it however long ago it was. A cancelled
 * session still counts: the window measures the family's first stretch of the
 * run, not which evenings of it went ahead.
 *
 * An unplaced seat gets no end at all: its sessions are not theirs to count
 * until somebody puts them in a group, and it is the state with the most setup
 * still ahead of it.
 */
export function prepWindowEndForRow(row: MyEnrollmentRow): Date | null {
  if (row.groupId === null) return null;
  return topicPrepWindowEnd(
    row.plan.map((session) => ({ start: session.startsAt, end: session.endsAt })),
    laterStamp(row.seatStartedAt, row.placedAt),
  );
}

/**
 * Every row's prep-window end, keyed by enrollment — the form the dashboards
 * hold it in.
 *
 * **This exists to keep the derivation off the per-tick path.** The roll-up is
 * re-derived on every beat of the shared 30-second clock, because what is next
 * and which band a card sorts into both move with the clock; the prep window
 * does not move at all, and scanning each seat's plan for it twice a minute on
 * the two hottest pages in the app is work with no answer to show for it.
 * Computed on the rows and handed to the roll-up, it is computed again only
 * when the rows themselves change.
 *
 * A caller that passes nothing still gets the right cards: the roll-up falls
 * back to deriving each row's window itself, which is what every fixture and
 * test does.
 */
export function prepWindowEndsForRows(
  sessionRows: readonly MyEnrollmentRow[],
): ReadonlyMap<string, Date | null> {
  return new Map(
    sessionRows.map((row) => [row.enrollmentId, prepWindowEndForRow(row)]),
  );
}

/**
 * When the seat became this family's: **the later of when the seat started and
 * when it was put in its group.**
 *
 * A seat bought outright is placed within a day or two, and there the two
 * stamps are near enough that either would do; a seat placed later than that —
 * or moved to another group — counts from the placement, which is when the
 * family's run in that group begins. The later one is right in both cases and
 * needs no branch.
 */
export function laterStamp(a: Date, b: Date | null): Date {
  if (b === null) return a;
  return b.getTime() > a.getTime() ? b : a;
}

/**
 * The three bands a card can be in, in the order a family reads them.
 *
 * 0. **Running** — a seat held and a session ahead. What the page is for.
 * 1. **Waiting** — a waitlist place, or a run whose schedule has been used up
 *    without the product having formally ended. Nothing to turn up to yet, but
 *    nothing over either.
 * 2. **Finished** — the run's last day is behind us.
 */
function bandOf(endedOn: string | null, nextSessionStart: Date | null): number {
  if (endedOn !== null) return 2;
  if (nextSessionStart === null) return 1;
  return 0;
}

/**
 * Sort one gamer's enrollments the way that gamer's week actually runs:
 * **soonest session first, with every finished run beneath every live one.**
 *
 * A finished run is demoted rather than dropped. Its reports and its record are
 * still worth reaching, and a camp that ended last week is the first thing a
 * parent goes looking for when they want the photos — but it contributes nothing
 * to "what is happening this week", which is the question the top of the list
 * has to answer. Inside the finished band the order is most-recently-ended
 * first: the bare `YYYY-MM-DD` dates compare chronologically as strings, so this
 * needs no parsing.
 *
 * Waitlist places sit between the two. They are not a fact about this week (no
 * session to turn up to) and they are emphatically not history — a seat could
 * open tomorrow — so they land after everything scheduled and before everything
 * over.
 *
 * The final tiebreak compares product *names*, which are user-visible text in
 * the viewer's language, so the collation has to be the viewer's too — hence
 * the required `locale`. Left to the runtime default, a Finnish parent's list
 * would file "Ämpäri Club" before "Bomb Club" instead of after "Zelda Club",
 * and the ordering would differ between their phone and the server that
 * rendered their first paint. Required rather than defaulted: a fallback here
 * would be the runtime collation wearing a disguise.
 */
export function sortFamilyEnrollments(
  enrollments: readonly FamilyEnrollmentSummary[],
  now: Date,
  locale: SupportedLocale,
): FamilyEnrollmentSummary[] {
  // Endedness is resolved once per enrollment and carried through the sort
  // rather than recomputed inside the comparator: it is a zone-aware date parse,
  // and a comparator would run it O(n log n) times to answer the same question
  // about the same instant every time.
  const ranked = enrollments.map((enrollment) => {
    const endedOn = enrollmentEndedOn(enrollment, now);
    return {
      enrollment,
      endedOn,
      band: bandOf(endedOn, enrollment.nextSessionStart),
    };
  });

  ranked.sort((a, b) => {
    if (a.band !== b.band) return a.band - b.band;
    if (a.band === 0) {
      const aStart = a.enrollment.nextSessionStart;
      const bStart = b.enrollment.nextSessionStart;
      // Band 0 is defined by both being non-null; the guards keep that a fact
      // the compiler agrees with rather than one a comment asserts.
      if (aStart !== null && bStart !== null && aStart.getTime() !== bStart.getTime()) {
        return aStart.getTime() - bStart.getTime();
      }
    }
    if (a.band === 2 && a.endedOn !== null && b.endedOn !== null) {
      if (a.endedOn !== b.endedOn) return a.endedOn < b.endedOn ? 1 : -1;
    }
    return a.enrollment.productName.localeCompare(
      b.enrollment.productName,
      formattingLocale(locale),
    );
  });

  return ranked.map((entry) => entry.enrollment);
}

// ---------------------------------------------------------------------------
// Service rows → summaries
// ---------------------------------------------------------------------------

/**
 * **The roll-up runs client-side, not in the data shell**, and that is a
 * constraint rather than a convenience.
 *
 * Two of the fields it produces are functions of things a server cannot know
 * once and be done with. `scheduleLines` is rendered in the *viewer's* zone and
 * locale, and `nextSessionStart` has to advance as sessions start and finish —
 * a summary built once at request time would go on naming a session the family
 * is already sitting in. So the server prefetches the **rows**, and a client
 * hook runs this mapping over them against the shared 30-second clock.
 *
 * What is emphatically *not* produced here is anything about whether a room is
 * open right now. Liveness is derived per tick from `useNow()` and the shared
 * voice-window arithmetic, by the card itself; a summary carrying an `isOpen`
 * boolean gives one card two clocks, which is a bug this codebase has already
 * fixed once on the gedu side.
 */
export interface FamilyRollUpArgs {
  /** Every enrollment: a seat held, placed or unplaced, or all seats ended. */
  sessionRows: readonly MyEnrollmentRow[];
  /** Waitlist entries, each with its live place in line. */
  waitlistRows: readonly MyWaitlistRow[];
  /** The instant every derivation is anchored to — the shared clock's tick. */
  now: Date;
  /** Viewer's UI locale, for the product name and the site name. */
  locale: SupportedLocale;
  /** Viewer's IANA zone — the schedule sentence is stated in it. */
  timeZone: string;
  /**
   * Each row's prep-window end, keyed by enrollment — precomputed, because
   * it is the one derivation here that does not move with the clock.
   *
   * The roll-up runs on every tick of the shared 30-second clock; this answer
   * depends only on the row, so a caller that holds the rows computes it once
   * with `prepWindowEndsForRows` and hands it in, keeping a scan of each
   * seat's plan off the dashboards' hottest path. Optional, and a row the
   * map does not mention is derived here as before — the result is the same
   * either way, which is what makes the map an optimisation rather than a
   * second source of truth.
   */
  prepWindowEnds?: ReadonlyMap<string, Date | null>;
  /**
   * Where a card's stretched link goes, per enrollment.
   *
   * A seam rather than a computed href: the family product page does not exist
   * yet, and a mapping that named a route before there was one behind it would
   * be manufacturing a link that 404s. Everything unresolved collapses to `"#"`,
   * which the card already renders as a real anchor that goes nowhere. The
   * shell that adds the routes fills this in; nothing else about the mapping
   * changes when it does.
   *
   * Never consulted for a waitlist place or an unplaced seat — neither has a
   * page behind it, and the card refuses to be a link at all in both states.
   */
  openHref?: (enrollment: {
    enrollmentId: string;
    productType: ProductType;
  }) => AppHref;
}

/**
 * One enrollment, with **whoever holds the seat** — the grouping's raw material.
 *
 * The id is the participant's, not a child's, and the distinction is the whole
 * reason this type was renamed: a product may be for parents, so the person in
 * the seat can be the account holder themselves. Everything downstream keys off
 * this id without caring which of the two it is.
 */
export interface FamilyEnrollmentEntry {
  participantId: string;
  enrollment: FamilyEnrollmentSummary;
}

/**
 * One person's section of a family dashboard: who they are, and what they are
 * in.
 *
 * **A person, not a child.** The parent's own enrollments come back in exactly
 * this shape, because a section is a heading with a face and a name over a list
 * of cards whichever of them it is about — what differs is only what the page
 * puts *beside* the heading and which audience the cards are rendered for, and
 * both of those are the page's business rather than this type's.
 */
export interface FamilyParticipantEnrollments {
  /**
   * The participant's profile id. It seeds the identicon, so it has to be the
   * real UUID — the pattern is derived from the id's hex bytes.
   */
  id: string;
  firstName: string;
  /** Already sorted: running, then waiting, then finished. */
  enrollments: readonly FamilyEnrollmentSummary[];
}

/**
 * The parent dashboard's whole cast: the children, and the reader themselves
 * when they hold a seat of their own.
 *
 * **Two fields rather than one list with a role flag on each entry**, because
 * the two are not interchangeable to the page that renders them: a child's
 * section carries a Manage link to their identity page and an empty-state card
 * when nothing is booked, and the reader's carries neither — it does not exist
 * at all unless there is something in it. Handing the body one list would make
 * every one of those a per-entry conditional on a flag, which is the shape that
 * lets a caller forget one.
 */
export interface FamilyDashboardEnrollments {
  /** One section per linked child, in the order the sections appear. */
  gamers: FamilyParticipantEnrollments[];
  /**
   * The reader's own seats, or `null` when they hold none — which is the
   * overwhelmingly common case and the reason the section is conditional.
   */
  self: FamilyParticipantEnrollments | null;
}

/**
 * Every enrollment the two reads describe, as flat summaries tagged with whose
 * they are — **one list, not two bands**.
 *
 * The unification is the point. A family holding a seat and a family holding a
 * place in line are both *in* something; splitting the page by our own `status`
 * column asked a parent to learn the distinction before they could read their
 * own dashboard. The two reads stay separate because their failure semantics
 * differ, and they meet here, once, in memory.
 *
 * Order is not meaningful — `sortFamilyEnrollments` decides that, per child.
 */
export function toFamilyEnrollments(
  args: FamilyRollUpArgs,
): FamilyEnrollmentEntry[] {
  return [
    ...args.sessionRows.map((row) => ({
      participantId: row.participant.id,
      enrollment: sessionSummary(row, args),
    })),
    ...args.waitlistRows.map((row) => ({
      participantId: row.participant.id,
      enrollment: waitlistSummary(row, args),
    })),
  ];
}

/**
 * The parent dashboard's whole shape: one section per child, in the order the
 * sections appear, each carrying that child's sorted cards — **plus the
 * reader's own section when they hold a seat themselves.**
 *
 * **The family read includes the reader**, and one linked parent may see
 * another, so the child list is filtered to `role === 'gamer'` before anything
 * else happens. That filter used to be the end of it, and that was the bug: a
 * product may be for parents, so an enrollment can be bucketed under the
 * reader's own id, match no `gamer` member, and vanish — a seat paid for and
 * shown nowhere. The reader now gets their bucket back, **and only when it has
 * something in it**: a parent is not a standing section on their own dashboard,
 * because the page is about their children and a permanently empty heading
 * carrying their own face would say so wrongly.
 *
 * **The reader is the family list's only `customer` member — that is the real
 * invariant, and it is stronger than "at most one has a bucket".** Both
 * resolvers build the list as the reader plus their linked gamers (the RLS
 * profile policies expose exactly that; the admin-side resolver pins the
 * parent ids to the caller), so a co-parent is never in the list at all and
 * `find(role === "customer")` yields the reader or nothing. Separately, both
 * enrollment reads are scoped to `customer_id = auth.uid()`, so an adult
 * participant on any row here is the reader — belt to the invariant's braces,
 * written down because a future widening of the family list would land on
 * this reasoning first. There is deliberately no de-duplication in the other
 * direction either: each read is filtered to one audience's column, so no
 * enrollment can match both the customer arm and the gamer arm and a card
 * cannot render twice.
 *
 * Children are ordered by **first name**, collated in the viewer's own locale.
 * There is no meaningful order in the data — no birth order is recorded and a
 * purchase order would reshuffle the page every time a club was bought — and
 * the one thing a parent scrolling for a particular child needs is that the
 * sections are where they were yesterday. Which is also why the collation is
 * not the runtime's: a Finnish family's Ämmi belongs after Zeno, and a sort
 * that agreed with that on the server and disagreed on the phone would move
 * the sections under the reader on hydration.
 *
 * **The id breaks a tie, because a first name does not have to be unique.** Two
 * children in one family can share one, and neither read that feeds this — the
 * server's RLS-scoped `profiles` select nor the client's family query — imposes
 * an order of its own. With the comparator returning 0 the two sections would
 * come out in whatever order Postgres happened to hand the rows back, which is
 * free to differ between the prefetch and the client refetch: the same
 * hydration-time shuffle the locale pinning above exists to prevent, reached
 * from the other side. The id is arbitrary as an ordering, and that is fine —
 * what it buys is that it is the *same* arbitrary order every time.
 *
 * A child with nothing booked still gets a section: their absence from the rows
 * is exactly the empty state the page renders for them.
 */
export function rollUpFamilyEnrollments(
  args: FamilyRollUpArgs & { family: readonly FamilyMember[] },
): FamilyDashboardEnrollments {
  const byParticipant = new Map<string, FamilyEnrollmentSummary[]>();
  for (const { participantId, enrollment } of toFamilyEnrollments(args)) {
    const bucket = byParticipant.get(participantId);
    if (bucket) bucket.push(enrollment);
    else byParticipant.set(participantId, [enrollment]);
  }

  const sectionFor = (member: FamilyMember): FamilyParticipantEnrollments => ({
    id: member.id,
    firstName: member.first_name,
    // A row whose participant is not in the family list is dropped rather than
    // rendered under a heading nobody can name. RLS makes that impossible in
    // practice — both reads are scoped to the same account the family read is
    // — so this is a shape guarantee, not a filter with a job.
    enrollments: sortFamilyEnrollments(
      byParticipant.get(member.id) ?? [],
      args.now,
      args.locale,
    ),
  });

  const reader = args.family.find((member) => member.role === "customer");
  const readerSection = reader ? sectionFor(reader) : null;
  const self =
    readerSection && readerSection.enrollments.length > 0 ? readerSection : null;

  return {
    gamers: args.family
      .filter((member) => member.role === "gamer")
      .sort(
        (a, b) =>
          a.first_name.localeCompare(b.first_name, formattingLocale(args.locale)) ||
          a.id.localeCompare(b.id),
      )
      .map(sectionFor),
    self,
  };
}

/**
 * The same mapping for a child's own dashboard, which has exactly one person on
 * it and therefore no grouping to do — just this gamer's cards, sorted.
 *
 * It filters by id rather than trusting the reads to be self-scoped, because
 * the family read a gamer gets back carries their siblings too, and the day
 * somebody prefetches the sessions rows with the wrong audience is the day a
 * child's dashboard would quietly show their brother's club.
 */
export function rollUpGamerEnrollments(
  args: FamilyRollUpArgs & { gamerId: string },
): FamilyEnrollmentSummary[] {
  return sortFamilyEnrollments(
    toFamilyEnrollments(args)
      .filter((entry) => entry.participantId === args.gamerId)
      .map((entry) => entry.enrollment),
    args.now,
    args.locale,
  );
}

/**
 * The winding-down state a cancelled membership's card renders — and the part
 * that actually needed deciding, **whether the card may name a date at all.**
 *
 * **One rule for which session is last; a narrower rule for naming it.** The
 * rule itself is shared with the club page and unchanged: the last session a
 * paid window covers is the furthest-out one inside it if any are still to
 * come, and otherwise the most recent one that already ran. What differs is
 * that this surface may only *say* the answer when it is still to come. The club page says it in both cases, because it reads a feed merged
 * from the group's stored rows and so has the better answer available.
 *
 * **"Better" rather than "certain", and the distinction is worth keeping
 * straight.** The page takes the newest entry of its feed, and that feed merges
 * stored rows over projected occurrences — so where a row exists the date it
 * names is that row's own snapshot of when the session actually ran, and where
 * none exists it is a projection off the current schedule, exactly the kind of
 * guess this card refuses to make. The page is therefore not immune to the
 * moved-club case; what it is immune to is *contradicting itself*, because the
 * date in the notice is read off the very list of sessions rendered beneath it.
 *
 * **Why the card must not answer the second case itself.** The dashboard read
 * fetches no session rows — only the plan, which is the product's *current*
 * schedule laid over its term — so a past session named here would be a
 * projection, and a projection is not a record. Move a club from Mondays to
 * Wednesdays mid-term and the plan behind today happily holds a Wednesday that
 * never ran, while the club
 * page, where a row exists, names the Monday that did. That was a card and a
 * page contradicting each other about the same enrollment, in the surface a
 * parent checks *most* often, in exactly the situation they are most likely to
 * be checking it. The card has no list of its own to be consistent with and no
 * rows to fall back on, so it has nothing to offer but the guess.
 *
 * So the fallback returns `lastSessionStart: null` and the card drops to copy
 * that names no session, stating instead when access ends — which the
 * subscription row tells us outright and nothing has to guess. **This is a
 * deliberate information downgrade, not a gap waiting to be filled**: the card
 * gives up a date it could only have invented, keeps the not-renewing marking
 * the plan requires, and points at a page with the fuller answer. Giving the
 * card a truthful date means giving it the stored history, not a better plan.
 */
function cancellationFor(
  /** The instant paid access ends — `null` on a healthy subscription. */
  accessUntil: Date | null,
  /**
   * The planned sessions still to come that run, already bounded by the paid
   * window and sorted soonest-first.
   */
  remaining: readonly { startsAt: Date }[],
): SessionCancellation | null {
  if (accessUntil === null) return null;

  // Nothing left inside the window. The membership is still winding down and
  // still has to say so — it just has no session it may honestly name.
  if (remaining.length === 0) {
    return { accessUntil, lastSessionStart: null, isLastSession: false };
  }

  return {
    accessUntil,
    lastSessionStart: remaining[remaining.length - 1].startsAt,
    // "This *is* the last one" — a claim about the session the card is
    // otherwise pointing at, so it needs one still to come and it needs to be
    // the only one left.
    isLastSession: remaining.length === 1,
  };
}

/**
 * The session a seat's card names next, and the cancelled ones before it.
 *
 * A session stays the next one until it closes, the voice window after its end
 * — the same margin the Join keeps the room open for. A cancelled session is
 * never the next one: the card names, joins and lights up for the first
 * session that runs, and names the cancelled ones before it on a line of their
 * own.
 *
 * **A Join that stays locked skips every session whose window has opened.**
 * That is an unplaced online seat: it cannot open a room, so its locked Join
 * must always name a session still to come — on the exact boundary the Join
 * opens on, so the time it names is never one whose window is already open. If
 * placement is late, the time rolls on to the next session, and on the last
 * one the Join is simply gone; both were accepted for a state that placement
 * before the first session keeps from arising.
 */
export function nextSessionFor<T extends PlannedSession>(
  plan: readonly T[],
  now: Date,
  lockedJoin: boolean,
): { next: T | null; cancelledAhead: T[] } {
  const closeMarginMs = VOICE_CONFIG.SESSION_WINDOW_AFTER_MINUTES * 60_000;
  return nextRunning(sessionsAhead(plan, now, lockedJoin), now, closeMarginMs);
}

/**
 * The sessions a card can still name: all of them, or for a Join that stays
 * locked only those whose window has not opened. One set, so the Join and the
 * winding-down line count the same sessions.
 */
function sessionsAhead<T extends PlannedSession>(
  plan: readonly T[],
  now: Date,
  lockedJoin: boolean,
): readonly T[] {
  if (!lockedJoin) return plan;
  const opensBeforeMs = VOICE_CONFIG.SESSION_WINDOW_BEFORE_MINUTES * 60_000;
  return plan.filter(
    (session) => session.startsAt.getTime() - opensBeforeMs > now.getTime(),
  );
}

/**
 * An enrollment's card: the seat the family holds, placed or not — or, when its
 * seats have all ended, a finished card with nothing ahead of it.
 *
 * **Everything the card shows stops at the paid window.** When a parent has
 * cancelled, the card reads only the planned sessions starting by the instant
 * paid access ends (the plan already stops at the product's own last day), so
 * the next session
 * the card names is one the family can actually attend and the sort cannot
 * float a cancelled club above a live one on the strength of a session nobody
 * is entitled to.
 */
function sessionSummary(
  row: MyEnrollmentRow,
  { now, locale, timeZone, openHref, prepWindowEnds }: FamilyRollUpArgs,
): FamilyEnrollmentSummary {
  const { product } = row;
  const awaiting = row.groupId === null;
  const hasVoiceRoom = modeHasVoiceRoom(product.deliveryMode);
  const subEnd = row.subscriptionEndsAt;
  // A finished enrollment has nothing ahead of it, and the reads already say
  // so: its plan is empty (sessions are planned for live seats only) and its
  // subscription, cancelled with the seat, is neither past due nor
  // canceling — so no session, no badge and no winding-down line reach it
  // from here. Its last group is still named, though, so the room is the one
  // thing the card has to withhold itself.
  const ended = row.endedAt !== null;

  const closeMarginMs = VOICE_CONFIG.SESSION_WINDOW_AFTER_MINUTES * 60_000;
  const { covered, lockedJoin } = seatPlan(row);
  const { next, cancelledAhead } = nextSessionFor(covered, now, lockedJoin);
  // What the paid window still covers, for the winding-down line: the family
  // does not attend a cancelled session, so it cannot be their last one.
  const running = sessionsAhead(covered, now, lockedJoin).filter(
    (session) =>
      !session.cancelled &&
      session.endsAt.getTime() + closeMarginMs > now.getTime(),
  );

  const precomputedPrepWindowEnd = prepWindowEnds?.get(row.enrollmentId);

  return {
    // **Anchored where the family's own run begins**, rather than at `now`:
    // the next session answers what is coming, and the prep window is a
    // question about what came *first* for this family, which on a club
    // running since February is months behind it.
    //
    // It is also the one field here the clock has nothing to do with, so a
    // caller re-deriving these cards on every tick supplies it precomputed and
    // the plan is not scanned again. `undefined` means the caller offered no
    // answer for this row — `null` is an answer, and a real one.
    prepWindowEnd:
      precomputedPrepWindowEnd !== undefined
        ? precomputedPrepWindowEnd
        : prepWindowEndForRow(row),
    id: row.enrollmentId,
    liveSeatId: row.liveSeatId,
    productName: resolveRequiredTranslation(product.translations, locale).name,
    productType: product.type,
    topic: product.topic,
    deliveryMode: product.deliveryMode,
    nextSessionStart: next === null ? null : next.startsAt,
    nextSessionEnd: next === null ? null : next.endsAt,
    cancelledAhead: cancelledAhead.map((session) => session.startsAt),
    hasVoiceRoom,
    voiceRoom: product.voiceRoom,
    // The room is keyed by group, so an unplaced seat has no destination —
    // the same inert `"#"` an in-person product gets, and for the same reason:
    // there is nothing to navigate to. An unplaced seat's Join is never lit,
    // so the href is never followed. A finished enrollment still names its
    // last group, so it is withheld here: the family no longer belongs in
    // that room.
    voiceHref:
      hasVoiceRoom && row.groupId !== null && !ended
        ? ROUTES.voice.groupSession(row.groupId)
        : INERT_HREF,
    // Named exactly where the gamers attend a site — in person or hybrid — so
    // a hybrid card names it beside its Join, and an online one never does
    // whatever the row says. The read already gates this; the card's claim
    // about where the family goes does not depend on it.
    siteName:
      gamersAttendSite(product.deliveryMode) && product.site !== null
        ? localizedLocationName(product.site, locale)
        : null,
    // Nothing to open behind an unplaced seat: no group means no feed and no
    // page, which is the same reason the card drops its chevron and its anchor.
    openHref:
      awaiting || openHref === undefined
        ? INERT_HREF
        : openHref({
            enrollmentId: row.enrollmentId,
            productType: product.type,
          }),
    endDate: product.endDate,
    timezone: product.timezone,
    seatEndedOn:
      row.endedAt === null
        ? null
        : seatEndedOn(row.endedAt, row.sessionDate, product.timezone),
    waitlistPosition: null,
    // A seat is not a queue place, and an offer is made only to a waitlist
    // entry — so there is nothing here to carry, ever.
    seatOfferSentAt: null,
    seatOfferDeadline: null,
    awaiting,
    paymentProblem: row.paymentProblem,
    // A finished enrollment's seat has ended, and a pause ends with its seat.
    paused: row.paused && !ended,
    firstSessionBackAt: row.paused && !ended ? row.firstSessionBackAt : null,
    // Emitted for the whole of a winding-down membership's life, including the
    // stretch after its last session has run — that is when a parent is most
    // likely to be looking. What varies is whether it carries a date: only a
    // session still to come is one this surface is entitled to state. See
    // `cancellationFor`.
    cancellation: cancellationFor(subEnd, running),
    cancelCase: seatCancelCase(row, next === null ? null : next.startsAt, now),
    scheduleLines:
      row.sessionDate === null
        ? scheduleLinesFor(
            {
              type: product.type,
              startDate: product.startDate,
              endDate: product.endDate,
              timezone: product.timezone,
              slots: row.slots,
            },
            { locale, timeZone, now },
          )
        : bookedSessionLines(
            row.sessionDate,
            bookedSession(row.sessionDate, row.plan),
            product.timezone,
            { locale, timeZone },
          ),
  };
}

/**
 * The product-local day a seat ended on.
 *
 * A seat booked for one date holds that whole day, so it ends at the midnight
 * closing it — the next day's first instant, whose own date is a day late. It
 * ended on its date; one removed or given up earlier ended on the day that
 * happened, which is never after its date.
 */
function seatEndedOn(
  endedAt: Date,
  sessionDate: string | null,
  timezone: string,
): string {
  const endedOnDay = formatInTimeZone(endedAt, timezone, "yyyy-MM-dd");
  return sessionDate !== null && endedOnDay > sessionDate ? sessionDate : endedOnDay;
}

/**
 * A seat, or a place in line, booked for one date names that session, not the
 * product's cadence: the family is coming once, and "Saturday · 17:00–18:00"
 * would read as every Saturday. Stated in the line an event's card uses for
 * its one date, in the viewer's zone, from the plan's row for the date.
 *
 * Without that row the line names the booked date alone — a product-local
 * calendar date, rendered as itself. A seat's plan holds it only while the
 * seat holds its place, so a finished card has none; a place in line has none
 * once the plan stops holding its date.
 */
function bookedSessionLines(
  sessionDate: string,
  session: PlannedSession | undefined,
  sourceTimeZone: string,
  { locale, timeZone }: { locale: SupportedLocale; timeZone: string },
): string[] {
  if (session === undefined) return [formatDateOnly(sessionDate, locale)];
  return scheduleCardLines(
    formatSingleSession({
      startsAt: session.startsAt,
      endsAt: session.endsAt,
      sourceTimeZone,
      locale,
      timeZone,
    }),
  );
}

/**
 * A waitlist entry — a place in line, stated as a card in the same list as
 * every enrollment.
 *
 * It carries **no next session**, because no occurrence of this product is
 * theirs to turn up to; the schedule sentence still renders, because that is a
 * fact about the product and it is exactly what a family weighing up whether to
 * stay in the queue wants to read. A place waiting for one date names that
 * date's session instead, as a seat booked for it would. And it links nowhere:
 * `openHref` is not even consulted, since there is no page behind a queue
 * position.
 */
function waitlistSummary(
  row: MyWaitlistRow,
  { now, locale, timeZone }: FamilyRollUpArgs,
): FamilyEnrollmentSummary {
  const { product } = row;
  return {
    id: row.waitlistEntryId,
    liveSeatId: null,
    productName: resolveRequiredTranslation(product.translations, locale).name,
    productType: product.type,
    topic: product.topic,
    deliveryMode: product.deliveryMode,
    // A queue place never offers the guide — there is no seat to get ready for
    // — so there is no window to state either. `null` here would mean "no end
    // in sight", which is the *opposite* of what a waitlist place is, and it is
    // safe only because the card refuses the offer outright on a waitlisted
    // enrollment before it ever asks about the window.
    prepWindowEnd: null,
    nextSessionStart: null,
    nextSessionEnd: null,
    cancelledAhead: [],
    hasVoiceRoom: modeHasVoiceRoom(product.deliveryMode),
    voiceRoom: product.voiceRoom,
    voiceHref: INERT_HREF,
    siteName: null,
    openHref: INERT_HREF,
    endDate: product.endDate,
    timezone: product.timezone,
    seatEndedOn: null,
    waitlistPosition: row.position,
    seatOfferSentAt: row.seatOfferSentAt,
    seatOfferDeadline: row.seatOfferDeadline,
    awaiting: false,
    // Both are facts about a subscription, and a queue position is not one:
    // nothing has been charged for a place in line, so there is nothing to be
    // past due on and nothing to wind down.
    paymentProblem: false,
    paused: false,
    firstSessionBackAt: null,
    cancellation: null,
    // A place in line has its own leave; nothing here is a seat to cancel.
    cancelCase: null,
    scheduleLines:
      row.sessionDate === null
        ? scheduleLinesFor(
            {
              type: product.type,
              startDate: product.startDate,
              endDate: product.endDate,
              timezone: product.timezone,
              slots: row.slots,
            },
            { locale, timeZone, now },
          )
        : bookedSessionLines(
            row.sessionDate,
            bookedSession(row.sessionDate, row.plan),
            product.timezone,
            { locale, timeZone },
          ),
  };
}

/**
 * The product's cadence in words, through the same formatter the public browse
 * cards and the gedu dashboard use — so a family reads the identical sentence
 * wherever they meet the product, in their own zone.
 *
 * Deliberately blind to the enrollment: a cancelled membership does not change
 * what day the club runs on, and neither does a place in line.
 */
function scheduleLinesFor(
  product: {
    type: ProductType;
    startDate: string;
    endDate: string | null;
    timezone: string;
    slots: ScheduleSlots<{ weekday: number; startTime: string; durationMinutes: number }>;
  },
  { locale, timeZone, now }: { locale: SupportedLocale; timeZone: string; now: Date },
): string[] {
  return scheduleCardLines(
    formatProductSchedule({
      product: {
        product_type: product.type,
        start_date: product.startDate,
        end_date: product.endDate,
        timezone: product.timezone,
        schedule_slots: mapScheduleSlots(product.slots, (slot) => ({
          weekday: slot.weekday,
          start_time: slot.startTime,
          duration_minutes: slot.durationMinutes,
        })),
      },
      locale,
      timeZone,
      now,
    }),
  );
}
