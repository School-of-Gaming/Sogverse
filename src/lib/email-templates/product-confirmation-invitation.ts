import { formatInTimeZone } from "date-fns-tz";
import {
  isUtcZone,
  ZONE_RULE_TIMEZONES,
} from "@/lib/calendar-invitations/ics-primitives";
import {
  buildInvitation,
  occurrenceDatesThrough,
  type InvitationOverride,
  type InvitationRecurrence,
} from "@/lib/calendar-invitations/invitation";
import { SENDER_NAME, SUPPORT_EMAIL } from "@/lib/constants/brand";
import { VOICE_CONFIG } from "@/lib/constants/voice";
import type { PlannedSession } from "@/lib/planned-sessions";
import { gamersAttendSite, hasVoiceRoom } from "@/lib/products/delivery-mode";
import type { ScheduleSlots } from "@/lib/products/format-product-schedule";
import type { DeliveryMode, ProductType } from "@/types";
import type { EmailTranslator } from "./translator";

/**
 * The signup confirmation's calendar invitation — a product's schedule as one
 * iCalendar object, and the sentences the document itself states.
 *
 * **The mail's own schedule section is not composed here**, and that is the
 * boundary worth knowing. The mail states the schedule in the words every
 * product surface prints, through the shared formatter
 * (`@/lib/products/product-overview-facts`), so one product's schedule has one
 * rendering. What is here is the document: its properties, and the notes a parent reads
 * inside the entry weeks later.
 *
 * **It lives here rather than beside the builder because it knows what a club
 * is.** `src/lib/calendar-invitations/` mirrors RFC 5545 and is deliberately
 * ignorant of products, seats and Gedus; this module is the other half of that
 * boundary — it reads a product's schedule and composes a family's invitation
 * from it, and it hands the builder a plain description of one calendar object.
 *
 * **Pure, and `now` is an argument.** No database, no request, no environment,
 * no clock of its own: which occurrence a `DTSTART` lands on is a function of
 * when the mail is composed, and a test that read the wall clock would be true
 * only on the day it was written. It also has to run in a browser bundle — the
 * template registry is imported by the admin testing page — so nothing here
 * touches `Buffer` or `server-only`.
 *
 * **Every sentence goes through the translator.** The reader is a parent — or,
 * on the child's own copy of the mail, the child — in their own language,
 * reading the document inside their calendar app weeks later; the only strings that stay as they are are marks and content — the
 * product's own name and short description, the site's name, address and public
 * note, "My SOG", and the support address.
 */

/** One weekly slot, normalised: `0` = Monday … `6` = Sunday, `HH:MM`. */
export interface InvitationSlot {
  weekday: number;
  /** `HH:MM`, in the product's own zone. */
  startTime: string;
  durationMinutes: number;
}

/** One planned session, as `planned_session_dates` states it. */
export type InvitationPlannedSession = Pick<PlannedSession, "date" | "startsAt" | "endsAt">;

export interface ProductConfirmationInvitationInput {
  /** The seat this invitation is for — one calendar entry per seat. */
  seatId: string;
  /** The participant's first name; the buyer's own on a self seat. */
  participantName: string;
  isSelfSeat: boolean;
  /**
   * True on the child's own copy of the mail. The same calendar object either
   * way — same identifier, same schedule, same organizer — read by the child
   * instead of the parent, which changes the two things a reader is in: who the
   * attendee is, and whether the entry's title names them. See `summaryOf` and
   * the attendee below.
   */
  gamerCopy?: boolean;
  productName: string;
  productType: ProductType;
  /** The product's own short description, in the reader's locale. */
  shortDescription: string | null;
  /** The IANA zone the product is authored in. */
  timezone: string;
  /** Product-local `YYYY-MM-DD`, or `null` on an open-ended run. */
  endDate: string | null;
  /** The weekly slots: the rule's shape, never its dates. */
  slots: ScheduleSlots<InvitationSlot>;
  /**
   * The product's planned sessions over `invitationPlanWindow`'s span, soonest
   * first, exactly as the database plans them. Every date the document states
   * comes from here.
   */
  plannedSessions: readonly InvitationPlannedSession[];
  /**
   * How the product is delivered. A hybrid product's location is its site, and
   * its notes say how to join the voice room as well as where the site is.
   */
  deliveryMode: DeliveryMode;
  /**
   * The site's display name in the reader's locale, for an in-person or hybrid
   * product.
   */
  siteName: string | null;
  siteAddress: string | null;
  /** The FAMILY-facing site note — how to find the room, where to park. */
  siteNote: string | null;
  /**
   * **This copy's own reader**, and the entry's one attendee: the paying parent
   * on the parent's copy, the child on theirs. Not "the payer" — a document is
   * composed per recipient, and a client decides whether to offer the RSVP by
   * matching the attendee against the mailbox it is reading, so an entry naming
   * somebody else is an entry the reader cannot answer.
   */
  attendeeName: string;
  attendeeEmail: string;
  /**
   * Absolute link to My SOG — the same one the mail's own button carries.
   *
   * **The dashboard rather than this seat's own page, because that page needs a
   * group and most seats have none at the moment this mail is composed.** A
   * paid signup lands the seat unplaced; a free or externally-billed one is
   * placed only where the product has exactly one group to place it in; an
   * accepted seat offer is the same. The seat's page answers a request for an
   * unplaced seat with a 404, so the link that reads as the most specific would
   * be the link most likely to be broken — and this one is broken in a document
   * a parent still holds weeks later. My SOG always resolves, and it is one
   * click from there to the seat once it has a group.
   */
  dashboardUrl: string;
  /** When the mail is being composed. */
  now: Date;
}

export interface ProductConfirmationInvitation {
  /** The object's identity — what a later update or cancellation must restate. */
  uid: string;
  ics: string;
}

const DAY_MS = 86_400_000;

/**
 * How far past today an open-ended run's plan is read: a year and a day, so a
 * club's same weekday a year on is still inside it.
 *
 * It bounds the one thing that needs a last day on a rule that has none — the
 * `EXDATE` list, which names every day the rule states and the plan does not.
 * Past the window the rule stands alone, so an open-ended club's invitation
 * excludes nothing more than a year out.
 */
const OPEN_ENDED_PLAN_DAYS = 366;

/**
 * The span of the plan an invitation is composed from, both ends inclusive and
 * product-local: from today in the product's own zone — a session that has
 * already been is never put in a calendar — to the run's end date, or a year
 * and a day on where it has none.
 *
 * Exported because the plan is read where the database is and composed here:
 * the sender asks `planned_session_dates` for exactly this span and the
 * composer walks the rule over exactly this span, so the two cannot disagree
 * about which days an exclusion could cover.
 */
export function invitationPlanWindow({
  now,
  timezone,
  endDate,
}: {
  now: Date;
  timezone: string;
  endDate: string | null;
}): { from: string; to: string } {
  const from = formatInTimeZone(now, timezone, "yyyy-MM-dd");
  return { from, to: endDate ?? addDays(from, OPEN_ENDED_PLAN_DAYS) };
}

/** A `YYYY-MM-DD` date `days` later, by UTC-pinned calendar arithmetic. */
function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const later = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return formatInTimeZone(later, "UTC", "yyyy-MM-dd");
}

// --- The schedule, as the calendar has to state it ---

/** A slot's clock face and length, as one comparable key. */
function shapeOf(slot: InvitationSlot): string {
  return `${slot.startTime}|${slot.durationMinutes}`;
}

/** A planned session's clock face in the product's zone, and its length. */
function faceOf(
  session: InvitationPlannedSession,
  timezone: string,
): { time: string; durationMinutes: number } {
  return {
    time: formatInTimeZone(session.startsAt, timezone, "HH:mm"),
    durationMinutes: Math.round(
      (session.endsAt.getTime() - session.startsAt.getTime()) / 60_000,
    ),
  };
}

/**
 * The seat's first session: the session the invitation's `DTSTART` lands on,
 * and the one the mail's "what happens next" names — one rule, so the mail and
 * the file beside it cannot name two different days.
 *
 * It is the first planned session that has not yet begun, which is the
 * product's start only for a seat taken before the run begins: a family joining
 * a club mid-term starts at the next session. An event is one session on one
 * day, so it is that session — the earliest, should its day carry two — and an
 * event whose session has begun has none. Nothing planned ahead is `null` too.
 */
export function firstSessionAhead({
  productType,
  plannedSessions,
  now,
}: {
  productType: ProductType;
  plannedSessions: readonly InvitationPlannedSession[];
  now: Date;
}): InvitationPlannedSession | null {
  if (productType === "event") {
    const session = plannedSessions.at(0);
    return session === undefined || session.startsAt.getTime() < now.getTime()
      ? null
      : session;
  }
  return (
    plannedSessions.find((session) => session.startsAt.getTime() >= now.getTime()) ?? null
  );
}

interface ResolvedSchedule {
  start: { date: string; time: string };
  durationMinutes: number;
  recurrence: InvitationRecurrence;
  excludedDates: string[];
  overrides: InvitationOverride[];
}

/**
 * A product's plan as the one calendar object that states it, or `null` where
 * no such object exists.
 *
 * **The slots give the rule its shape and the plan gives it its dates.** The
 * `BYDAY` is the slots' weekdays and the `UNTIL` the end date, because that is
 * the compact notation every client draws; which days actually happen comes
 * from the plan, which is the database's and nobody else's:
 *
 * - `DTSTART` is the first planned session that has not yet begun. A signup
 *   after a club has begun must not put finished sessions in a calendar, and
 *   `RRULE` counts `DTSTART` as its first instance, so moving it forward moves
 *   the whole run forward with it.
 * - An override is a planned session at another clock face or length than the
 *   master's. A mixed-time camp is the case today: a rule states one clock
 *   face, and RFC 5545's answer is an extra component per disagreeing
 *   occurrence under the same identifier.
 * - An `EXDATE` is a day the rule states inside the plan's window that the plan
 *   does not hold. The plan is the term crossed with the slots, less the
 *   club's holiday breaks, so the list is exactly the slot days those breaks
 *   cover inside the plan's window, and a club following no calendar states
 *   none. Nothing here knows of breaks, only of days the plan does not hold.
 *
 * A cancelled session is not excluded: a cancellation is a group's, not the
 * plan's, and the plan is read without them.
 *
 * Four shapes answer `null`, and each of them is a real product rather than a
 * fault: no planned session still ahead, an event whose one
 * session has begun, two different sessions on one weekday, and the one shape
 * RFC 5545 cannot express under a single identifier — a mixed-time run with no
 * last day. The caller sends the plain mail for all of them.
 */
function resolveSchedule({
  slots,
  productType,
  endDate,
  timezone,
  plannedSessions,
  now,
}: {
  slots: ScheduleSlots<InvitationSlot>;
  productType: ProductType;
  endDate: string | null;
  timezone: string;
  plannedSessions: readonly InvitationPlannedSession[];
  now: Date;
}): ResolvedSchedule | null {
  const first = firstSessionAhead({ productType, plannedSessions, now });
  if (first === null) return null;

  if (productType === "event") {
    const face = faceOf(first, timezone);
    return {
      start: { date: first.date, time: face.time },
      durationMinutes: face.durationMinutes,
      recurrence: { kind: "none" },
      excludedDates: [],
      overrides: [],
    };
  }

  // The plan is soonest first, so the sessions not yet begun open on `first`.
  const ahead = plannedSessions.filter(
    (session) => session.startsAt.getTime() >= now.getTime(),
  );

  if (new Set(slots.map(shapeOf)).size > 1) {
    // Two slots on one weekday at different times cannot both be stated: the
    // rule produces one occurrence per weekday, and a `RECURRENCE-ID` names an
    // occurrence rather than a session. It is not a shape the admin form can
    // produce — a camp names each day once — so the answer is no invitation
    // rather than an invitation missing a session nobody would notice.
    const perWeekday = new Map<number, string>();
    for (const slot of slots) {
      const seen = perWeekday.get(slot.weekday);
      if (seen !== undefined && seen !== shapeOf(slot)) return null;
      perWeekday.set(slot.weekday, shapeOf(slot));
    }
    // And an unbounded run at two clock faces has no last day to stop writing
    // overrides at. It is not creatable today — a consumer club is the only
    // product without an end date and its form gives it one slot — and the
    // right answer if it ever becomes creatable is one series per distinct
    // time under its own identifier, which is a different document.
    if (endDate === null) return null;
  }

  const recurrence: InvitationRecurrence = {
    kind: "weekly",
    weekdays: [...new Set(slots.map((slot) => slot.weekday))].sort((a, b) => a - b),
    interval: 1,
    // An open-ended consumer club states no last day, which is the honest
    // answer: the family's seat renews until somebody cancels it.
    until: endDate,
    count: null,
  };

  const master = faceOf(first, timezone);
  const planned = new Set<string>();
  const overrides: InvitationOverride[] = [];
  for (const session of ahead) {
    // One occurrence per day: a rule cannot state two, and the slots that
    // could put two different ones on one day were refused above.
    if (planned.has(session.date)) continue;
    planned.add(session.date);
    const face = faceOf(session, timezone);
    if (face.time === master.time && face.durationMinutes === master.durationMinutes) {
      continue;
    }
    overrides.push({
      date: session.date,
      time: face.time,
      durationMinutes: face.durationMinutes,
    });
  }

  // The rule walked over the same window the plan was read for, so a day can
  // only be excluded where the plan had the chance to hold it.
  const { to } = invitationPlanWindow({ now, timezone, endDate });
  const excludedDates = occurrenceDatesThrough(first.date, recurrence, to).filter(
    (date) => !planned.has(date),
  );

  return {
    start: { date: first.date, time: master.time },
    durationMinutes: master.durationMinutes,
    recurrence,
    excludedDates,
    overrides,
  };
}

/**
 * Where the sessions happen — online, at a named site with its own note, or on
 * a hybrid product both: the site first, then how the voice room is joined.
 */
function placeInWords({
  t,
  deliveryMode,
  siteName,
  siteAddress,
  siteNote,
}: {
  t: EmailTranslator;
  deliveryMode: DeliveryMode;
  siteName: string | null;
  siteAddress: string | null;
  siteNote: string | null;
}): string[] {
  // Interpolated from the constant the voice room itself reads, never typed:
  // the two would drift the first time the window moved, and the mail is the
  // copy a parent plans around.
  const minutes = VOICE_CONFIG.SESSION_WINDOW_BEFORE_MINUTES;
  if (!gamersAttendSite(deliveryMode)) {
    return [t("productConfirmation.invite.whereOnline", { minutes })];
  }

  const lines: string[] = [];
  if (siteName) lines.push(t("productConfirmation.invite.whereInPerson", { site: siteName }));
  if (siteAddress) {
    lines.push(t("productConfirmation.invite.whereAddress", { address: siteAddress }));
  }
  // The public site note is where "the door on the north side, ring the bell"
  // lives. It is admin-authored content rather than copy, so it travels
  // verbatim in whatever language it was written in.
  if (siteNote) lines.push(siteNote);
  if (hasVoiceRoom(deliveryMode)) {
    lines.push(t("productConfirmation.invite.whereHybridRoom", { minutes }));
  }
  return lines;
}

/**
 * The entry's title.
 *
 * **It names the participant only when the reader is not the participant.** A
 * child's seat in a *parent's* calendar names the child, because that calendar
 * holds more than one of these and "Minecraft 101" twice over says nothing
 * about who is going. A parent's own seat names nobody: they are the
 * participant, and reading their own name back at them is the shape of an entry
 * about somebody else — and the child's own copy is that same case, in the
 * child's own calendar, which is why the two share a branch rather than each
 * having a rule.
 */
function summaryOf(
  t: EmailTranslator,
  { isSelfSeat, gamerCopy, productName, participantName }: {
    isSelfSeat: boolean;
    gamerCopy?: boolean;
    productName: string;
    participantName: string;
  },
): string {
  return isSelfSeat || gamerCopy === true
    ? productName
    : t("productConfirmation.invite.summary", { productName, participantName });
}

/**
 * The `LOCATION` property: a site and its address — a hybrid product's too,
 * since that is where the gamers go — or the online answer.
 */
function locationOf(
  t: EmailTranslator,
  { deliveryMode, siteName, siteAddress }: {
    deliveryMode: DeliveryMode;
    siteName: string | null;
    siteAddress: string | null;
  },
): string {
  if (!gamersAttendSite(deliveryMode)) {
    return t("productConfirmation.invite.locationOnline");
  }
  if (!siteName) return "";
  return siteAddress
    ? t("productConfirmation.invite.locationInPerson", {
        site: siteName,
        address: siteAddress,
      })
    : siteName;
}

/**
 * The `DESCRIPTION`: what the entry says when a parent opens it in their
 * calendar, weeks after the mail it arrived in has been archived.
 *
 * Plain text, in the reader's locale, paragraphs separated by blank lines — the
 * builder escapes it, so there is no markup here and none would survive. Four
 * of them, in order: where it happens, the My SOG link, the product's own short
 * description, and how to reach a human.
 *
 * **The order is what a parent opens this entry to find out.** It is read on
 * the way somewhere — five minutes before a session, on a phone, looking for
 * the door on the north side or the link to the voice room — so the place goes
 * first and the way back into My SOG second. The product's marketing sentence
 * is the one paragraph nobody opens a calendar entry to read; it is worth
 * carrying, because it is what the family chose, and it belongs below the two
 * things that are useful in a hurry.
 *
 * **It does not open on a sentence saying who is signed up for what**, because
 * the entry has already said that: its title names the product and the child,
 * and a reader is looking at it while they read. The mail opens with that
 * sentence and should — it arrives among fifty others and has to say what it is
 * about — but repeating it here spends the first line of the notes on the one
 * fact the entry cannot fail to convey.
 *
 * **The schedule is deliberately not among them, and this is the one absence
 * worth explaining.** Everything a schedule sentence would say — which days,
 * what time, in which zone, between which dates — is already stated by the
 * properties around it, and a calendar client renders *those*: it draws the
 * recurrence in its own words, in the reader's own zone, and it keeps doing so
 * when a later message moves the run. A sentence beside them would be a second
 * copy that cannot be updated, so the first thing a client corrected would be
 * the first thing the entry contradicted. The mail is the other case and keeps
 * its schedule section: nothing renders an email's recurrence for a reader, so
 * there the words are the only statement there is.
 *
 * **The sentence saying where the sessions are is out for the neighbouring
 * reason**: it is the mail's "what happens next" bullet, and the entry already
 * carries the My SOG link that sentence points at.
 *
 * What is absent for a third reason is money and the age range: an entry in a
 * calendar is read by whoever the calendar is shared with, and neither is
 * theirs.
 */
function descriptionOf({
  t,
  input,
  placeLines,
}: {
  t: EmailTranslator;
  input: ProductConfirmationInvitationInput;
  placeLines: string[];
}): string {
  const { shortDescription, dashboardUrl } = input;

  const paragraphs: string[] = [];

  if (placeLines.length > 0) paragraphs.push(placeLines.join("\n"));

  // A sentence promising a link and carrying none is worse than no sentence,
  // and the builder omits a blank `URL` for the same reason — so the paragraph
  // and the property are both skipped rather than half-written.
  if (dashboardUrl.trim() !== "") {
    paragraphs.push(t("productConfirmation.invite.link", { url: dashboardUrl.trim() }));
  }

  if (shortDescription?.trim()) paragraphs.push(shortDescription.trim());

  paragraphs.push(
    t("productConfirmation.invite.questions", { supportEmail: SUPPORT_EMAIL }),
  );

  return paragraphs.join("\n\n");
}

/**
 * The whole invitation, or `null` where the product's schedule states no
 * calendar object at all.
 *
 * **`null` is silence, not an error.** Every shape behind it is a product a
 * family can legitimately sign up to — one that has finished, a waitlist join
 * with no seat behind it, one whose stored zone this
 * build ships no transition rules for — and the mail those families get is the
 * mail this feature replaced, with nothing attached and no session-times
 * section. A confirmation that failed because a calendar could not be composed
 * would be the wrong thing to break.
 *
 * **The identifier is derived from the seat, and that is what makes an update
 * possible later.** One entry per seat, so two children in one club are two
 * events in the parent's calendar rather than one they cannot tell apart, and a
 * seat started on another product — a club switch, a move — is a fresh event of
 * its own.
 * Sending a change or a cancellation is out of scope here — but it is the same
 * identifier with a higher `SEQUENCE` and a `METHOD` of `REQUEST` or `CANCEL`,
 * which is exactly why the identifier is a function of the row rather than
 * minted per render.
 *
 * **It is a function of the seat and not of the recipient, so the parent's copy
 * and the child's carry the same one** — which is what it means for the two to
 * be one calendar object seen by two people, and what would let one later
 * message update both entries. The copies land in different calendars, so there
 * is nothing for a shared identifier to collide with; keying it on the reader
 * instead would mint two objects for one seat and make a cancellation a thing
 * you have to remember to send twice.
 */
export function composeProductConfirmationInvitation(
  t: EmailTranslator,
  locale: string,
  input: ProductConfirmationInvitationInput,
): ProductConfirmationInvitation | null {
  // **A zone with no transition rules is silence, not a document with a note in
  // it.** The builder answers an unknown zone with an `X-SOGVERSE-NOTE` saying
  // this build ships no `VTIMEZONE` for it — a diagnostic written for the
  // explorer, where somebody typed the zone and wants to know what happened. A
  // family's mail has no such reader: they get an entry whose clock face rests
  // entirely on their client's own database, plus a line of our engineering
  // vocabulary inside their calendar. The zone table and the admin picker are
  // held in lockstep precisely so a product cannot name a zone with no rules;
  // what still reaches here is a stored `products.timezone` the picker no
  // longer offers, and the honest answer to that is the plain mail. UTC is the
  // exception at both ends: its times are absolute instants, so it needs no
  // rules and gets no note.
  if (!isUtcZone(input.timezone) && !ZONE_RULE_TIMEZONES.includes(input.timezone)) {
    return null;
  }

  const schedule = resolveSchedule({
    slots: input.slots,
    productType: input.productType,
    endDate: input.endDate,
    timezone: input.timezone,
    plannedSessions: input.plannedSessions,
    now: input.now,
  });
  if (schedule === null) return null;

  const placeLines = placeInWords({
    t,
    deliveryMode: input.deliveryMode,
    siteName: input.siteName,
    siteAddress: input.siteAddress,
    siteNote: input.siteNote,
  });

  const uid = `${input.seatId}@sogverse`;

  const built = buildInvitation({
    uid,
    // The first message about this object. An update states the same
    // identifier with a higher number; nothing sends one yet.
    sequence: 0,
    // It asks the family to answer, and it names them as the one being asked.
    method: "request",
    status: "confirmed",

    timezone: input.timezone,
    // A wall clock under a TZID, never an instant: what the schedule promises
    // is a clock face, and a session at 16:00 stays at 16:00 across the two
    // days a year the offset moves.
    timeForm: "tzid",
    allDay: false,
    start: schedule.start,
    durationMinutes: schedule.durationMinutes,
    recurrence: schedule.recurrence,
    excludedDates: schedule.excludedDates,
    overrides: schedule.overrides,

    // The support inbox, not the unattended sending address: an RSVP is a
    // reply, and a reply about a child's seat has to reach somebody.
    organizer: { name: SENDER_NAME, email: SUPPORT_EMAIL },
    // **This copy's own reader, whoever that is.** A client offers the RSVP
    // only when the attendee matches the mailbox it is reading, so the parent's
    // document names the parent and the child's names the child — the same
    // object, addressed to each of the two people who received it. Naming the
    // parent in both would leave the child holding an entry they cannot answer;
    // naming the child in both would take the answer away from the one person
    // who may give it. A child with no mailbox of their own never reaches here:
    // no copy is composed for them at all.
    attendee: {
      name: input.attendeeName,
      email: input.attendeeEmail,
      role: "REQ-PARTICIPANT",
      partstat: "NEEDS-ACTION",
      rsvp: true,
    },

    summary: summaryOf(t, input),
    description: descriptionOf({ t, input, placeLines }),
    location: locationOf(t, input),
    url: input.dashboardUrl.trim(),

    // A day before, then an hour before, **in that order and for that
    // reason**: an Exchange mailbox keeps exactly one alarm per item and keeps
    // the first, so the reminder that has to survive is the one a parent can
    // still act on — the day before is when a session is fitted around
    // everything else.
    alarms: [
      { minutesBefore: 1440, action: "display", anchor: "start" },
      { minutesBefore: 60, action: "display", anchor: "start" },
    ],
    // No email alarm is written, so nothing reads this; it is the attendee's
    // address because that is the only one the document knows.
    alarmEmail: input.attendeeEmail,

    // The child is somewhere for that hour and the parent is not free to book
    // over it — a session that showed as free is a session a dentist
    // appointment lands on top of.
    showAs: "busy",

    now: input.now,
  });

  if (!built.ok) return null;

  return { uid, ics: built.ics };
}
