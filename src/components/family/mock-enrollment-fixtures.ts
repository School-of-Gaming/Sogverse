import {
  calendarDate,
  fixturePlan,
  type FixtureSlot,
} from "@/components/preview/fixture-clock";
import {
  formatProductSchedule,
  mapScheduleSlots,
  type ScheduleSlots,
  scheduleCardLines,
} from "@/lib/products/format-product-schedule";
import type { SupportedLocale } from "@/lib/constants/locales";
import { VOICE_CONFIG } from "@/lib/constants/voice";
import type { DeliveryMode, ProductTopic, ProductType } from "@/types";
import { gamersAttendSite, hasVoiceRoom } from "@/lib/products/delivery-mode";
import {
  enrollmentCancelCase,
  nextSessionFor,
  topicPrepWindowEnd,
  type FamilyEnrollmentSummary,
} from "./enrollment-rollup";
import { INERT_HREF } from "@/lib/constants/routes";
import type { SeatPayment } from "@/services/enrollments/enrollments.service";

/**
 * The shared half of the family dashboards' fixtures: turning a short
 * description of an enrollment ("a remote club, running right now, with a
 * failing card") into the summary both page bodies consume.
 *
 * **Nothing here is hand-written narrative.** The next session is read off the
 * fixture product's plan with the same rule the live dashboards read theirs
 * with, including the case where one is in progress; the schedule sentence comes out of the same product-schedule
 * formatter the public browse cards use. So a preview shows the real
 * derivations — a Join that opens when the window really opens, a cadence line
 * in the viewer's own zone — rather than a plausible imitation of them.
 *
 * Everything is computed from a `now` the caller supplies, so a scene can hold
 * one instant and get a deterministic page out of it. What is authored is only
 * what a schedule cannot derive: the names, the sites, and which enrollment is
 * carrying which exceptional state.
 */

/**
 * The zone the fixture products are authored in — the one every real Sogverse
 * product uses. Deliberately not the viewer's: a schedule slot is a weekday plus
 * a clock face *there*, and deriving one from the viewer's zone would put a
 * session on the wrong day either side of midnight.
 */
export const FIXTURE_TIMEZONE = "Europe/Helsinki";

/** The instant, locale and zone a whole page of fixtures is derived from. */
export interface FixtureClock {
  now: Date;
  locale: SupportedLocale;
  /** Viewer's IANA zone — every time on the page renders in it. */
  timeZone: string;
}

export interface EnrollmentFixtureSpec {
  /**
   * Stable key — the summary's `id`. A fixture holding a seat uses it as its
   * seat id too, which is what a payment badge routes by and what the prep
   * guide's dismissal is keyed on.
   */
  id: string;
  productName: string;
  productType: ProductType;
  /**
   * Online products have a voice room and no site; in-person the reverse; a
   * hybrid one has both.
   */
  deliveryMode: DeliveryMode;
  /**
   * The product's topic, which decides *which* "Before the first session" guide
   * the card offers.
   *
   * **Optional, and it defaults to a label-only topic**, which on an in-person
   * fixture is still no guide at all. On one with a voice room it is the
   * shortest guide there is — the one shared step about the room's mic and
   * camera — because every product with a room has that step whatever its
   * topic. A fixture
   * that is about the affordance itself names a topic with a longer one:
   * `roblox_studio` is the long one, three steps with per-platform notes and a
   * checklist, which is the one worth judging a scrolling dialog against.
   */
  topic?: ProductTopic;
  slots: ScheduleSlots<FixtureSlot>;
  startedDaysAgo: number;
  /**
   * Days ago the seat became this family's — the moment the prep window is
   * measured from, and therefore the difference between a card that offers the
   * guide and one that does not.
   *
   * **Defaults to `0`, the family who has just enrolled**, because that is the
   * reader every prep placement is drawn for and a fixture is worth nothing if
   * it shows the card in a state nobody is looking at. A fixture that wants the
   * *closed* window — the family who has been turning up for weeks, whom this
   * feature must leave alone — says so with a value far enough back that two of
   * the product's sessions have run since.
   *
   * Ignored on an unplaced seat, which has no sessions of its own yet and so
   * carries no window end at all.
   */
  enrolledDaysAgo?: number;
  /**
   * Days after `now` the run ends, or `null` for an open-ended club. Negative
   * puts the last day in the past, which is what makes a card a finished one.
   */
  endsInDays: number | null;
  /** The site, on in-person products. A remote product has no building. */
  siteName?: string | null;
  /** 1-based place in line, when this enrollment is a waitlist place. */
  waitlistPosition?: number | null;
  /**
   * Hours ago a seat was offered to this family. Only meaningful alongside
   * `waitlistPosition`, and given as an offset rather than a stamp so a
   * scenario reads as "asked yesterday, four days left" rather than as a date
   * somebody has to check against the five-day window. The deadline is the
   * plain five days after it: no fixture product's booking closes that soon.
   */
  seatOfferedHoursAgo?: number;
  /**
   * The seat is paid for and nobody has been placed in a group yet. Mutually
   * exclusive with `waitlistPosition` by construction — a waitlisted family has
   * no seat to be unplaced in — and the builder does not police it, because a
   * fixture that set both would be describing a row the database cannot hold.
   */
  awaiting?: boolean;
  /**
   * The family has a payment to sort out. Beside `paused` it is a pause whose
   * restart payment did not go through.
   */
  paymentProblem?: boolean;
  /**
   * The seat is paused now, skipping this many of the soonest sessions still
   * open; the one after them is the first session back. `"all"` is a pause
   * with no return to name — one made by hand, or one whose restart payment
   * failed.
   */
  pausedSessions?: number | "all";
  /**
   * How money touches the seat, which decides the cancel dialog it opens.
   *
   * Defaults to what the product type usually means: a subscription behind a
   * consumer club and behind any card carrying a subscription's state (a
   * failing payment, a cancellation), one payment for a camp or an event, and
   * nothing for a municipality club. Ignored on a place in line and an ended
   * seat, which have nothing to cancel.
   */
  seatPayment?: SeatPayment;
  /**
   * Days from `now` that paid access runs out, when the parent has cancelled.
   * `null`/omitted for a healthy subscription and for everything that isn't one.
   */
  cancelledAccessInDays?: number | null;
  /**
   * The cancelled membership has no session left inside its paid window, so the
   * card is not entitled to name one — the roll-up emits `lastSessionStart:
   * null` and the line states when access ends instead.
   *
   * A spec flag of its own because it is a genuinely different rendering rather
   * than a different date, and the reason it exists is invisible from the card:
   * the dashboard read holds only the product's *current* schedule, so the only
   * way to name a session that already ran would be to project one backwards,
   * and a schedule edited mid-term makes that projection an evening that never
   * happened. Only meaningful alongside `cancelledAccessInDays`.
   */
  cancelledWithNoSessionLeft?: boolean;
  /**
   * How many of the soonest upcoming session dates an admin has cancelled. The
   * card then names the next session after them and lists them on their own
   * line — the same split the live roll-up makes.
   */
  cancelledUpcomingSessions?: number;
  /**
   * Days ago the seat ended — a cancelled membership that has run out, or a
   * seat an admin removed. The card is then a finished one whatever the
   * product's own dates say: nothing ahead, no Join, and the day it ended.
   */
  seatEndedDaysAgo?: number;
}

export function buildEnrollmentFixture(
  { now, locale, timeZone }: FixtureClock,
  spec: EnrollmentFixtureSpec,
): FamilyEnrollmentSummary {
  const startDate = calendarDate(now, -spec.startedDaysAgo, FIXTURE_TIMEZONE);
  const endDate =
    spec.endsInDays === null
      ? null
      : calendarDate(now, spec.endsInDays, FIXTURE_TIMEZONE);
  const waitlistPosition = spec.waitlistPosition ?? null;
  const seatOfferSentMs =
    spec.seatOfferedHoursAgo === undefined
      ? null
      : now.getTime() - spec.seatOfferedHoursAgo * 3_600_000;
  const seatOfferSentAt =
    seatOfferSentMs === null ? null : new Date(seatOfferSentMs).toISOString();
  // What the database's `seat_offer_deadline` hands back for an offer on a
  // product still running well past it: five days after the stamp.
  const seatOfferDeadline =
    seatOfferSentMs === null
      ? null
      : new Date(seatOfferSentMs + 5 * 24 * 3_600_000).toISOString();

  // A waitlisted family holds no seat, so no occurrence of this product is
  // theirs to turn up to — the schedule still renders (it is a fact about the
  // product), but the next session does not.
  const seatEndedOn =
    spec.seatEndedDaysAgo === undefined
      ? null
      : calendarDate(now, -spec.seatEndedDaysAgo, FIXTURE_TIMEZONE);

  // A waitlisted family holds no seat, and an ended seat holds one no longer, so
  // no occurrence of this product is theirs to turn up to — the schedule still
  // renders (it is a fact about the product), but the next session does not.
  const { next, cancelledAhead } =
    waitlistPosition !== null || seatEndedOn !== null
      ? { next: null, cancelledAhead: [] }
      : nextOccurrence({
          now,
          slots: spec.slots,
          startDate,
          endDate,
          cancelledUpcoming: spec.cancelledUpcomingSessions ?? 0,
          pausedUpcoming: spec.pausedSessions ?? 0,
          lockedJoin: (spec.awaiting ?? false) && hasVoiceRoom(spec.deliveryMode),
        });
  const paused =
    spec.pausedSessions !== undefined &&
    waitlistPosition === null &&
    seatEndedOn === null;

  const scheduleLines = scheduleCardLines(
    formatProductSchedule({
      product: {
        product_type: spec.productType,
        start_date: startDate,
        end_date: endDate,
        timezone: FIXTURE_TIMEZONE,
        schedule_slots: mapScheduleSlots(spec.slots, (slot) => ({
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

  const cancelledAccessInDays = spec.cancelledAccessInDays ?? null;
  const accessUntil =
    cancelledAccessInDays === null
      ? null
      : new Date(now.getTime() + cancelledAccessInDays * 86_400_000);

  return {
    id: spec.id,
    liveSeatId:
      waitlistPosition !== null || seatEndedOn !== null ? null : spec.id,
    productName: spec.productName,
    productType: spec.productType,
    // Derived rather than authored, exactly as the next session is: the window
    // runs to the end of the second session that starts after the family
    // enrolled, so a fixture states *when they enrolled* and the same rule the
    // live roll-up runs decides whether the card still offers anything. An
    // unplaced seat has no sessions of its own yet, and its offer has no end.
    prepWindowEnd:
      spec.awaiting === true
        ? null
        : prepWindowEndFromSchedule({
            slots: spec.slots,
            startMoment: new Date(
              now.getTime() - (spec.enrolledDaysAgo ?? 0) * 86_400_000,
            ),
            startDate,
            endDate,
          }),
    // A label-only topic by default: it brings no steps of its own, so an
    // untouched in-person fixture draws no prep affordance and one with a room
    // draws the shortest guide in the product. Every fixture carries its own
    // id, its seat's and half the dismissal key, so a card dismissed in a demo
    // takes no other card's guide away with it.
    topic: spec.topic ?? "esports",
    deliveryMode: spec.deliveryMode,
    voiceRoom: { mode: "sogverse" },
    nextSessionStart: next?.start ?? null,
    nextSessionEnd: next?.end ?? null,
    cancelledAhead: cancelledAhead.map((occurrence) => occurrence.start),
    hasVoiceRoom: hasVoiceRoom(spec.deliveryMode),
    // Left inert on purpose: a preview has no room to join, so the Join button
    // collapses to its inert form while still rendering its real open/locked
    // state.
    voiceHref: INERT_HREF,
    // Carried exactly where the gamers attend a site, as the live read does:
    // never on an online product, whatever the spec says.
    siteName: gamersAttendSite(spec.deliveryMode) ? (spec.siteName ?? null) : null,
    // Inert for the same reason the Join is: a fixture surface must not
    // navigate to a page that would go looking for data. Still a real href, so
    // the card is a real link rather than a div pretending to be one — the
    // semantics are what this mock is for.
    openHref: INERT_HREF,
    endDate,
    timezone: FIXTURE_TIMEZONE,
    seatEndedOn,
    waitlistPosition,
    seatOfferSentAt,
    seatOfferDeadline,
    awaiting: spec.awaiting ?? false,
    paymentProblem: spec.paymentProblem ?? false,
    paused,
    // The live roll-up reads this from the row; here it is the session the
    // skipped ones leave next, which is what the row's value names.
    firstSessionBackAt:
      paused && spec.pausedSessions !== "all" ? (next?.start ?? null) : null,
    cancellation:
      accessUntil === null
        ? null
        : {
            accessUntil,
            // `null` is the window-exhausted case: no session left to name, so
            // the line falls back to stating when access ends. Otherwise the
            // line names the enrollment's final session — and on a run with
            // several left, this card is not it.
            lastSessionStart:
              spec.cancelledWithNoSessionLeft === true
                ? null
                : (next?.start ?? now),
            isLastSession: false,
          },
    cancelCase:
      waitlistPosition !== null || seatEndedOn !== null
        ? null
        : enrollmentCancelCase(
            spec.seatPayment ?? defaultSeatPayment(spec),
            accessUntil,
          ),
    scheduleLines,
  };
}

/** See `EnrollmentFixtureSpec.seatPayment`. */
function defaultSeatPayment(spec: EnrollmentFixtureSpec): SeatPayment {
  if (
    spec.paymentProblem === true ||
    (spec.cancelledAccessInDays ?? null) !== null
  ) {
    return "subscription";
  }
  switch (spec.productType) {
    case "consumer_club":
      return "subscription";
    case "municipality_club":
    case "trial":
      return "none";
    case "camp":
    case "event":
      return "once";
  }
}

/**
 * The soonest session still worth showing that is not cancelled, and the
 * cancelled ones ahead of it — the rule the roll-up behind the live dashboards
 * reads its plan with, including an in-progress session, which is precisely
 * when the Join button matters, and an unplaced seat skipping every session
 * whose window has opened. The first `cancelledUpcoming` sessions that have not
 * closed are the cancelled ones.
 */
function nextOccurrence({
  now,
  slots,
  startDate,
  endDate,
  cancelledUpcoming,
  pausedUpcoming,
  lockedJoin,
}: {
  now: Date;
  slots: ScheduleSlots<FixtureSlot>;
  startDate: string;
  endDate: string | null;
  cancelledUpcoming: number;
  /** Sessions still open the seat is paused for, soonest first, or all. */
  pausedUpcoming: number | "all";
  lockedJoin: boolean;
}): {
  next: { start: Date; end: Date } | null;
  cancelledAhead: { start: Date; end: Date }[];
} {
  const closeMarginMs = VOICE_CONFIG.SESSION_WINDOW_AFTER_MINUTES * 60_000;
  const planOf = (cancelledDates: readonly string[]) =>
    fixturePlan({
      slots,
      timeZone: FIXTURE_TIMEZONE,
      startDate,
      endDate,
      now,
      cancelledDates,
    });
  const cancelledDates = planOf([])
    .filter((session) => session.endsAt.getTime() + closeMarginMs > now.getTime())
    .slice(0, cancelledUpcoming)
    .map((session) => session.date);
  // A paused session is never one the card names, so the roll-up leaves it
  // out of the plan it reads; the fixture does the same.
  const open = planOf(cancelledDates).filter(
    (session) => session.endsAt.getTime() + closeMarginMs > now.getTime(),
  );
  const pausedDates = new Set(
    (pausedUpcoming === "all" ? open : open.slice(0, pausedUpcoming)).map(
      (session) => session.date,
    ),
  );
  const { next, cancelledAhead } = nextSessionFor(
    planOf(cancelledDates).filter((session) => !pausedDates.has(session.date)),
    now,
    lockedJoin,
  );
  const occurrence = (session: { startsAt: Date; endsAt: Date }) => ({
    start: session.startsAt,
    end: session.endsAt,
  });
  return {
    next: next === null ? null : occurrence(next),
    cancelledAhead: cancelledAhead.map(occurrence),
  };
}

/**
 * The prep window's end for a fixture: the shared rule over the fixture
 * product's plan as it stood the moment the seat became theirs.
 */
function prepWindowEndFromSchedule({
  slots,
  startMoment,
  startDate,
  endDate,
}: {
  slots: ScheduleSlots<FixtureSlot>;
  startMoment: Date;
  startDate: string;
  endDate: string | null;
}): Date | null {
  const plan = fixturePlan({
    slots,
    timeZone: FIXTURE_TIMEZONE,
    startDate,
    endDate,
    now: startMoment,
  });
  return topicPrepWindowEnd(
    plan.map((session) => ({ start: session.startsAt, end: session.endsAt })),
    startMoment,
  );
}
