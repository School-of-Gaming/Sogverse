import { formatInTimeZone } from "date-fns-tz";
import { addCalendarDays, mondayOf } from "@/lib/calendar-date";
import type { SupportedLocale } from "@/lib/constants/locales";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import {
  OPEN_ENDED_OCCURRENCE_CAP,
  trimOpenEndedFuture,
  type PlannedSession,
} from "@/lib/planned-sessions";
import { sessionEntryId } from "@/lib/session-occurrence";
import type { GeduAssignmentRow } from "@/lib/gedu-assignment-rollup";
import {
  groupLabel,
  type GroupFallbackFormatter,
  type GroupNaming,
} from "@/lib/group-label";
import { gamersAttendSite } from "@/lib/products/delivery-mode";
import type { DeliveryMode, ProductType } from "@/types";

/**
 * **The sessions a gedu is expected at and could file an absence for**, built
 * from the seats they already hold.
 *
 * The Substitutions page offers a second way into "I can't make this session" —
 * a picker, for a gedu who knows the date they cannot make and does not want to
 * go and find its card — and this is the list that picker is over. It reads
 * the *same* planned sessions the database hands every other surface, off the
 * *same* assignment rows the dashboard's roll-up consumes, so the picker cannot
 * offer a session the group's own feed does not have: nothing here expands a
 * schedule.
 *
 * Pure, and the clock enters as an argument.
 */

/** One session the viewer holds a seat at, in the shape a picker row renders. */
export interface GeduUpcomingSession {
  /**
   * `${group}:${date}` — the session's own identity everywhere in the app, and
   * the key the write is made on.
   */
  key: string;
  groupId: string;
  /** Product-local `YYYY-MM-DD`, which is what the write is keyed by. */
  sessionDate: string;
  /** When it runs. Never null: a session with no instant is not offered. */
  startsAt: Date;
  endsAt: Date;
  /** The product's own zone, which `sessionDate` is a date in. */
  timezone: string;
  productId: string;
  /** Translated, in the viewer's locale, exactly as a card resolves one. */
  productName: string;
  productType: ProductType;
  /** The viewer's group's name and fallback ordinal, for `groupLabel()`. */
  groupNaming: GroupNaming;
  deliveryMode: DeliveryMode;
  /** The building, on an in-person or hybrid product; `null` on an online one. */
  siteName: string | null;
}

/**
 * The viewer's own upcoming sessions, **soonest first**.
 *
 * **How far ahead is not this module's decision.** It is the app's one
 * forward-looking rule, the one every list of what is coming already uses: an
 * open-ended product projects its next {@link OPEN_ENDED_OCCURRENCE_CAP}
 * occurrences and a dated one projects everything up to its end date. The cap
 * is imported rather than restated, so the picker cannot drift from the feed
 * whose cards carry the same action.
 *
 * Both kinds of seat are walked, because both are seats the viewer is expected
 * at and can file against: a standing **assignment** contributes the
 * occurrences that rule projects, and a live **substitution** contributes the
 * one afternoon it covers. That is the same pair the card's own condition
 * admits — a sub asking for a sub is the case — so the picker and the cards
 * offer the same set.
 *
 * A cancelled session is not in the list either, on either kind of seat.
 *
 * A session already finished is not in the list: no window is kept past a
 * session's end (a close margin of 0), which is the card's rule too —
 * the entry's kind flips at the session's end, and a finished card offers
 * nothing. A session **in progress** is still offered, on both surfaces, for
 * the same reason the write accepts it: the database's test is the date.
 *
 * One entry per (group, date). Two slots landing on one calendar day are one
 * session as far as Postgres is concerned — that pair is the row's unique key —
 * so the earlier instant wins and the later is dropped rather than offering two
 * rows whose write is the same write.
 */
export function buildGeduUpcomingSessions({
  rows,
  locale,
  now,
}: {
  rows: readonly GeduAssignmentRow[];
  locale: SupportedLocale;
  now: Date;
}): GeduUpcomingSession[] {
  const bySession = new Map<string, GeduUpcomingSession>();

  for (const row of rows) {
    // A trainee seat is not a seat anybody is expected to cover: a trainee
    // cannot ask for a substitute (the card shows that row locked), so the
    // picker over "sessions I could be absent from" does not offer theirs.
    if (row.kind === "trainee") continue;
    // An ended assignment's sessions all started before it ended, so none is
    // ahead to be absent from.
    if (row.kind === "ended_assignment") continue;
    const timezone = row.product.timezone;
    const sessions =
      row.kind === "substitution"
        ? substitutionSession(row, now)
        : upcomingSessions(row, now);

    for (const session of sessions) {
      // A cancelled session is not one anybody is expected at, and the write
      // is refused on it — so it is not offered. It still counts towards an
      // open-ended run's cap, as it does in the group's feed, where it stands
      // as a cancelled line: the picker's horizon stays the feed's.
      if (session.cancelled) continue;
      const key = sessionEntryId(row.groupId, session.date);
      const existing = bySession.get(key);
      if (
        existing !== undefined &&
        existing.startsAt.getTime() <= session.startsAt.getTime()
      ) {
        continue;
      }
      bySession.set(key, {
        key,
        groupId: row.groupId,
        sessionDate: session.date,
        startsAt: session.startsAt,
        endsAt: session.endsAt,
        timezone,
        productId: row.product.id,
        productName:
          resolveRequiredTranslation(row.product.translations, locale).name,
        productType: row.product.productType,
        groupNaming: row.groupNaming,
        deliveryMode: row.product.deliveryMode,
        // Never carried by an online product, whatever the row says: an online
        // municipality club's location is the municipality, not a building.
        siteName: gamersAttendSite(row.product.deliveryMode)
          ? row.product.siteName
          : null,
      });
    }
  }

  return [...bySession.values()].sort(bySoonest);
}

/**
 * What the session is — "Minecraft Club — Monday B" — as the web picker and the
 * Discord bot both name it: the product alone when its group shows no label.
 */
export function upcomingSessionWhat(
  session: Pick<GeduUpcomingSession, "productName" | "groupNaming">,
  formatGroupFallback: GroupFallbackFormatter,
): string {
  const group = groupLabel(session.groupNaming, formatGroupFallback);
  return group === null
    ? session.productName
    : `${session.productName} — ${group}`;
}

/**
 * **Which sessions the gedu has already asked a substitute for**, by
 * {@link GeduUpcomingSession.key}, from their live requests.
 *
 * The list above is built from seats, and a seat does not say whether its
 * holder has filed an absence on one of its dates — so the live requests are a
 * read of their own, and this turns them into the keys the list is matched
 * against. The two ways into the write answer a match differently: the web
 * picker keeps the row and disables it, and the Discord bot, whose dropdown
 * cannot disable an option, leaves it out.
 */
export function alreadyRequestedSessionKeys(
  requests: ReadonlyArray<{ group_id: string; session_date: string }>,
): Set<string> {
  return new Set(
    requests.map((request) =>
      sessionEntryId(request.group_id, request.session_date),
    ),
  );
}

/**
 * A standing seat's planned sessions that have not yet ended, under the app's
 * forward-looking rule: a run with a last day is read to that day — its plan
 * already stops there — and an open-ended one stops at the cap, cancelled
 * sessions counted.
 *
 * No grace after the end: a session that has finished is not one anybody can
 * be absent from, and the card stops offering at the same instant.
 */
function upcomingSessions(
  row: GeduAssignmentRow,
  now: Date,
): readonly PlannedSession[] {
  const plan =
    row.product.endDate === null
      ? trimOpenEndedFuture(
          row.upcomingSessions,
          now,
          OPEN_ENDED_OCCURRENCE_CAP,
          0,
        )
      : row.upcomingSessions;
  return plan.filter((session) => session.endsAt.getTime() > now.getTime());
}

/**
 * The one afternoon a substitution seat covers, if it is still ahead —
 * otherwise nothing.
 *
 * It is one dated seat rather than a schedule, so the forward rule above has
 * nothing to say about it: what bounds it is the substitution's own date, and
 * the database stopped returning the seat once it expired.
 *
 * A date the plan no longer has carries no instants, and such a seat is left
 * out rather than offered dateless: the write is refused for a session the
 * plan does not name, so a row for it could only ever fail.
 */
function substitutionSession(
  row: GeduAssignmentRow,
  now: Date,
): PlannedSession[] {
  const { substitutionDate, substitutionStartsAt, substitutionEndsAt } = row;
  if (
    substitutionDate === null ||
    substitutionStartsAt === null ||
    substitutionEndsAt === null
  ) {
    return [];
  }
  if (substitutionEndsAt.getTime() <= now.getTime()) return [];
  return [
    {
      date: substitutionDate,
      startsAt: substitutionStartsAt,
      endsAt: substitutionEndsAt,
      cancelled: row.substitutionCancelled,
    },
  ];
}

/** Soonest first, then by product name, then by group — a total order. */
function bySoonest(a: GeduUpcomingSession, b: GeduUpcomingSession): number {
  const byStart = a.startsAt.getTime() - b.startsAt.getTime();
  if (byStart !== 0) return byStart;
  const byName = a.productName.localeCompare(b.productName);
  if (byName !== 0) return byName;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * ============================================================================
 * Weeks
 * ============================================================================
 *
 * Five weekly clubs over a term is sixty-odd rows, and a reader who is ill
 * tomorrow should not scroll a term to say so. So the list is grouped by the
 * week each session falls in **in the viewer's own zone**, and the surface
 * opens on the two weeks almost every absence is in.
 */

/** One week's worth of the list, in the order the sessions run. */
export interface GeduUpcomingSessionWeek {
  /** The Monday the week starts on, as a bare `YYYY-MM-DD`. */
  weekStart: string;
  sessions: GeduUpcomingSession[];
}

/**
 * The Monday of the week an instant falls in, **for a reader in `timeZone`**.
 *
 * Two steps, and the split is the point: the instant becomes a calendar date in
 * the *viewer's* zone (which is what decides whether a 23:30 Sunday session is
 * this week or next for them), and the Monday is then found by bare-date
 * arithmetic, which is UTC-pinned and therefore exact across a DST week. Doing
 * the week step on a zoned clock instead is the arithmetic the date rules ban:
 * a local week is 168 hours except twice a year.
 */
export function viewerWeekStart(instant: Date, timeZone: string): string {
  return mondayOf(formatInTimeZone(instant, timeZone, "yyyy-MM-dd"));
}

/**
 * The sessions grouped into weeks, ascending, **with empty weeks absent**.
 *
 * A gap between two weeks is a gap in the schedule, and a heading over nothing
 * is furniture claiming there is something under it. The sessions arrive
 * ordered, so each week's own order is inherited rather than re-sorted.
 *
 * **A session already running belongs to this week, whenever it began.** The
 * list carries an in-progress session — the write accepts one, so the picker
 * offers one — and a slot that started before local midnight on Sunday started
 * in the viewer's *previous* week. Bucketed by its own start it would head the
 * list under a "week of 9 Mar" heading nobody is looking for, and it would put
 * a week before this one at the top of the list, which is what
 * {@link initiallyShownWeeks} must never have to skip over. So the week is
 * taken from the later of the session's start and now.
 */
export function groupSessionsByWeek(
  sessions: readonly GeduUpcomingSession[],
  timeZone: string,
  now: Date,
): GeduUpcomingSessionWeek[] {
  const weeks = new Map<string, GeduUpcomingSession[]>();
  for (const session of sessions) {
    const anchor =
      session.startsAt.getTime() < now.getTime() ? now : session.startsAt;
    const weekStart = viewerWeekStart(anchor, timeZone);
    const bucket = weeks.get(weekStart);
    if (bucket === undefined) weeks.set(weekStart, [session]);
    else bucket.push(session);
  }
  return [...weeks.entries()]
    .map(([weekStart, weekSessions]) => ({ weekStart, sessions: weekSessions }))
    .sort((a, b) => (a.weekStart < b.weekStart ? -1 : 1));
}

/**
 * Which weeks the picker opens on: **this one and the next**.
 *
 * That is where an absence almost always is — somebody is ill tomorrow, or has
 * something on next Tuesday — and it is the shortest list that answers the
 * common case without a scroll. A holiday six weeks out is the other case and
 * it is one press away.
 *
 * **A term that has not started yet would otherwise open on nothing**, so where
 * neither of those two weeks carries a session the first two weeks that do are
 * shown instead.
 *
 * **The answer is always a prefix of the list**, and that is what lets the
 * reveal append *below* what is on screen rather than insert above it — the
 * direction the layout rule asks nothing for. It holds because no week in the
 * list is earlier than this one: a session yet to start is in its own week, and
 * one already running is bucketed into this week whatever local Sunday it began
 * on (see {@link groupSessionsByWeek}).
 */
export function initiallyShownWeeks(
  weeks: readonly GeduUpcomingSessionWeek[],
  now: Date,
  timeZone: string,
): string[] {
  const thisWeek = viewerWeekStart(now, timeZone);
  const nextWeek = addCalendarDays(thisWeek, 7);
  const near = weeks
    .filter((week) => week.weekStart === thisWeek || week.weekStart === nextWeek)
    .map((week) => week.weekStart);
  if (near.length > 0) return near;
  return weeks.slice(0, 2).map((week) => week.weekStart);
}

/**
 * Which of the three headings a week takes, so the component names it and this
 * module never holds a translated word.
 */
export function weekHeadingKind(
  weekStart: string,
  now: Date,
  timeZone: string,
): "this" | "next" | "later" {
  const thisWeek = viewerWeekStart(now, timeZone);
  if (weekStart === thisWeek) return "this";
  if (weekStart === addCalendarDays(thisWeek, 7)) return "next";
  return "later";
}
