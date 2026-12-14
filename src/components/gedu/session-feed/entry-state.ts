/**
 * Pure derivations over the **gedu's** session feed — what a past session still
 * owes, the attendance counts and both editors' state. Everything here is a plain
 * function of its arguments — no React, no clock, no network — so the feed
 * components stay presentational and the same helpers can back an optimistic
 * cache update once the feed is wired to real data.
 *
 * All of it is workspace-only, which is why it is here rather than in the shared
 * feed module: what is owed, what has been recorded and what may be edited are
 * facts about staff work. The feed's *structural* arithmetic — which entries are
 * ahead of now, which one is next, how much of the past is on screen — is shared
 * with the family's read-only feed and lives in `@/components/session-feed`.
 */

import { expectsNoShows } from "@/lib/constants/billing";
import { VOICE_CONFIG } from "@/lib/constants/voice";
import { nextRunning, type PlannedSession } from "@/lib/planned-sessions";
import { isWithheld, type Withheld } from "@/lib/withheld";
import { hasReport } from "@/components/session-feed";
import type { BillingMode } from "@/types";
import type {
  AttendanceMarks,
  ExpectedAtSession,
  FutureSessionFeedEntry,
  SessionEditorState,
  SessionFeedEntry,
  SessionFeedGamer,
  SessionFeedMembers,
  SessionFeedPause,
  SessionFeedPlacement,
  SessionPlanDraft,
  SessionPlanEditorState,
  SessionRecordDraft,
} from "./types";

/**
 * Whether this entry is the session happening **right now** — started, not yet
 * finished.
 *
 * Identical arithmetic to the family feed's live tag, including the exclusive
 * `endsAt` boundary, and deliberately so: the kind flips at the same instant the
 * tag stops being live, so there is no tick in which an entry is live but past,
 * or future but untagged. A conjunction with `kind === "future"` rather than a
 * bare time test, so that the one thing the caller renders and the one thing the
 * builder decided cannot come apart.
 *
 * **This is the primitive the two editor predicates below are built from**, so
 * the module holds one rule about the clock rather than three that have to be
 * kept in step with each other.
 */
export function isLiveEntry(entry: SessionFeedEntry, now: Date): boolean {
  return (
    entry.kind === "future" &&
    entry.startsAt.getTime() <= now.getTime() &&
    now.getTime() < entry.endsAt.getTime()
  );
}

/**
 * **The clock these predicates take must be the one the entries were built
 * from, not a fresher read.**
 *
 * The builder guarantees a `future` entry has not ended — that is what the kind
 * means — and everything below leans on it. Hand them a `now` that has run past
 * an entry's `endsAt` while the entry itself is still the `future` one built at
 * an earlier instant, and the pair is incoherent: the entry says "not over", the
 * clock says otherwise.
 *
 * That is not hypothetical, which is why it is written down here. The workspace
 * deliberately **freezes** the feed's clock while an editor is open, so nothing
 * can be reclassified under somebody who is typing into it. If liveness were
 * then read from a ticking provider instead of from that frozen instant, the
 * open editor would be swapped for the other editor mid-edit and the draft would
 * go with it. One instant in, one coherent set of answers out.
 */

/**
 * Whether an entry can be expanded into the **write-up** editor.
 *
 * **Owed and editable are different questions.** Being owed turns on the epoch
 * and the session's *end*, and lives on the entry's `owed` flag rather than
 * here. Every past session is editable, back to the product's start date: a
 * gedu who wants to record attendance on a session from before the platform
 * started asking is doing something useful, and refusing them an editor to
 * enforce a deadline that was never set is the wrong shape of "no". So a
 * pre-epoch `no_record` gap opens the same editor as last week's session — it
 * simply keeps its muted rendering and never alerts, because *nothing is owed*
 * for it.
 *
 * **A `future` entry can be editable, and that is the roll-call case.** Since
 * the kind flips at the session's *end*, the session happening right now is a
 * future entry — and the register opens at its start, so it takes the record
 * editor exactly as a past entry does. Only a future session that is *not* live
 * is excluded, for a reason the epoch has nothing to do with: attendance is a
 * record of what happened, so a session that has not started cannot take one.
 * It gets the notes-only editor instead.
 *
 * This is why the predicate needs `now` at all. Editability used to be readable
 * off the kind alone, because the kind flipped at the start — the two questions
 * were the same question wearing one flag. They are separate now, and this is
 * the one that asks about the clock.
 *
 * **Phrased as "is live" rather than "has started", and the difference shows up
 * only on an incoherent pair.** Under the invariant above the two are the same
 * test, since a `future` entry has by definition not ended. Building both
 * predicates on {@link isLiveEntry} is what makes this one and
 * {@link isPlannableEntry} exact complements *by construction* rather than by
 * two conditions that happen to line up — so no clock, coherent or not, can
 * produce an entry offering two editors or none.
 */
export function isEditableEntry(entry: SessionFeedEntry, now: Date): boolean {
  // A cancelled session takes no record — the database refuses every write on
  // it — so it opens neither editor.
  if (entry.kind === "cancelled") return false;
  return entry.kind !== "future" || isLiveEntry(entry, now);
}

/**
 * Whether an entry can be expanded into the **notes-only** editor: a future
 * session that is not currently running.
 *
 * The exact complement of {@link isEditableEntry} over every kind but
 * `cancelled` — the negation of the same expression — so every session that can
 * take a record gets one editor and none gets both. A cancelled one gets
 * neither.
 *
 * It still narrows, and soundly: anything it accepts is a future entry. The
 * narrowing is simply *wider* than the runtime test, which additionally requires
 * the session not to be live — a condition no type can carry, since it is a fact
 * about the clock rather than about the shape.
 */
export function isPlannableEntry(
  entry: SessionFeedEntry,
  now: Date,
): entry is FutureSessionFeedEntry {
  return entry.kind === "future" && !isLiveEntry(entry, now);
}

/**
 * What a flagged product's **final session** owes in creations, as the client
 * derives it — the fourth thing a session can be incomplete for.
 *
 * `null` everywhere it does not apply, which is almost everywhere: a product
 * whose `requires_gamer_creations` is false, and every surface that has no
 * roster creations to hand. That is the whole of the flag's reach into this
 * module — there is no boolean here, because "no obligation" and "the flag is
 * off" are one state and one is enough.
 */
export interface CreationsObligation {
  /**
   * The feed entry id of the run's **last computed occurrence on or before the
   * end date**, or `null` when the run has none.
   *
   * An id rather than a date because that is what an entry carries, and the id
   * is `(group, product-local date)` — the same pair Postgres keys a session by
   * — so comparing ids is comparing occurrences. `null` is an open-ended
   * product: no final session, so nothing ever owes.
   */
  finalEntryId: string | null;
  /** Participant ids holding at least one creation in this group. */
  withCreations: ReadonlySet<string>;
}

/**
 * Whether this entry is that final session **and** a member it owes a creation
 * from (see {@link creationsMembers}) has none yet.
 *
 * **It says nothing about the clock or the epoch**, deliberately — the caller
 * pairs it with `owed` in the same breath as the emailed test, which is what
 * keeps this in step with the SQL, whose fourth condition sits inside the same
 * epoch-floored, already-finished occurrence set as the other three.
 */
export function entryOwesCreations(
  entry: SessionFeedEntry,
  members: SessionFeedMembers,
  creations: CreationsObligation | null,
): boolean {
  if (creations === null || creations.finalEntryId === null) return false;
  if (entry.id !== creations.finalEntryId) return false;
  return creationsMembers(entry, members).some(
    (gamer) => !creations.withCreations.has(gamer.id),
  );
}

/**
 * The members the final session **owes a creation from** — the one place the
 * rule lives, asked of the final session's entry. In register order, so a
 * block listing them reads like the register above it. Whether a creation is
 * already in is not part of this question: the callers ask it separately,
 * because the block on the card lists the owed members with and without one.
 *
 * A member is owed from when all three hold:
 *
 * - **On the session's register** — see {@link sessionRegister}. The owner's
 *   principle: *if a gamer was in the group at the time of the last session
 *   then that gedu owes that gamer a creation.* So a member placed into the
 *   group after the final session had already ended owes nothing and cannot
 *   reopen a finished run, and one card cannot omit somebody from its register
 *   and bill them for a creation in the next block down.
 * - **Marked present on it** (owner ruling, 2026-12-08). A gamer marked absent
 *   made nothing at the session the creation is the work of; an unmarked one
 *   owes nothing either, and leaves no hole, because the register keeps the
 *   session unfinished until everybody on it has a mark. It reads the entry's
 *   **stored** marks, so an entry carrying none — a `no_record` gap — owes
 *   nothing, the same answer the SQL twin gives for a date with no attendance
 *   rows.
 * - **Still in the group**, because a creation can be filed only for a member:
 *   one who was at the final session and has since left owes nothing. The
 *   dashboard's SQL twin narrows the same way.
 */
export function creationsMembers(
  entry: SessionFeedEntry,
  members: SessionFeedMembers,
): SessionFeedGamer[] {
  if (entry.kind !== "past" && entry.kind !== "future") return [];
  const current = new Set(members.roster.map((gamer) => gamer.id));
  return sessionRegister(entry, members.placements).filter(
    (gamer) =>
      current.has(gamer.id) && entry.attendance[gamer.id] === "present",
  );
}

/**
 * What a past session says about itself, or nothing at all.
 *
 * Two states, because two is how many a card can usefully wear:
 *
 * - `needs_attention` — the session is **owed** and one of the things it owes is
 *   missing. The warning tone, and the count behind every alert badge.
 * - `complete` — everybody on the session's register has an answer, a report has
 *   been written for the families, *and* (on an owed session) that report has
 *   been emailed to them. The target state, and the green check.
 *
 * **Every part is owed work, and that is a deliberate reversal.** The report
 * used to be optional: a session marked off with nothing written sat on a silent
 * middle rung, on the argument that a badge there would nag somebody for work
 * they did not owe. The family surfaces settled that argument the other way. The
 * report is what a parent opens their child's page to read — it *is* the
 * product of the session as far as they are concerned — so a session nobody
 * wrote up is a session whose most visible half is missing, and the gedu's own
 * feed has to say so. The register still doubles as the ran-confirmation the
 * gedu is paid on; the report is now the other thing the platform asks for, and
 * neither buys off the other.
 *
 * There is no third value, because the third thing a card can do is say nothing,
 * and `null` already means that.
 */
export type SessionCompleteness = "needs_attention" | "complete";

/**
 * What a feed entry's header shows, or `null` when it shows nothing.
 *
 * Three sorts of entry are silent. A **future** session has nothing to be
 * complete about and a `no_record` gap has nothing on it and nothing owed for
 * it — neither is a past session at all. The third is a past session that is
 * unfinished but **owes nothing**, and the caller has already collapsed two
 * cases into that one flag: a session from before the enforcement epoch, which
 * the platform never asked for, and a session that has started but not yet
 * **ended**, which the gedu is still in the middle of teaching. Both stay
 * neutral however little is on them, and both can still reach `complete` —
 * somebody who goes back and finishes an old session earns the check for it.
 *
 * **A session with an empty register is never flagged.** There was no register
 * to take and no family to write to, so an empty group must not turn into a
 * backlog of one alert per week — and nor must a group whose first members were
 * placed after its first weeks had already run. The test is the session's
 * **register** (see {@link sessionRegister}), never the current roster: a group
 * that fills up later owes nothing for the weeks before it did. It is the same exemption the dashboard's server-side count applies,
 * and the two have to agree or the badge and the feed behind it tell different
 * stories. It is only the *warning* that is suppressed: a week that was finished
 * while the group still had children in it keeps its check when the last of
 * them leaves, rather than a whole year of history going grey the day a club
 * empties out.
 *
 * Attendance is measured against the session's register, never the stored
 * map's keys. A child placed into the group after a session had already
 * finished is not on it, so a session that was complete the night it ran stays
 * complete when the group grows; a child who has since left or moved is still
 * on it, so their departure neither finishes nor reopens it.
 *
 * **The reading this replaced was not a stricter preference; it rested on a
 * false premise.** It held that a late joiner reopened a finished session
 * because nobody had yet said whether that child was there — but there is no
 * unanswered question. The child was not in the group. Presenting an
 * unanswerable question as the honest one, and then requiring a false answer to
 * clear it, is what a gedu actually met: two members added mid-term, every
 * finished session in the group's history reopened, and no way to silence them
 * but to record absences that never happened. Do not restore it.
 *
 * **A pre-session plan discharges the report half, and that is accepted, not
 * enforced away.** The plan editor and the write-up editor deliberately share
 * one field — the plan is the skeleton the write-up grows from — so a session
 * whose text was written *before* it ran reads as reported here and in the
 * dashboard's SQL twin, and that same text is what the family page shows for
 * the session until the gedu revises it. The platform cannot tell a plan from
 * a write-up and does not try: updating the text after the session into what
 * actually happened is the gedu's professional responsibility (owner decision,
 * 2026-08-05). What the machine asks after is the field being non-empty;
 * what fills it honestly is the job.
 *
 * **The third part — the report reaching the families — is asked of owed
 * sessions only, and the asymmetry is deliberate.** This branch has no epoch
 * floor of its own (only the warning below has one), so asking it of everything
 * would strip the green check from every finished session in history and let it
 * be earned back only by mailing a months-old write-up to families. A session
 * the platform never asked for stays finished on the parts it was actually
 * asked for. The dashboard's SQL twin already floors at the epoch, so it needs
 * no equivalent guard and the two still agree.
 *
 * **There is no "nobody to mail" exemption.** A group whose seats carry no
 * contact is still sent to — mailing nobody, and telling staff so — because the
 * send is also what finishes the session: carving it out here would leave such
 * a session flagged for ever with nothing the gedu could do about it, and would
 * force the SQL twin to grow its own notion of mailability to agree.
 *
 * **The fourth part — the creations — belongs to exactly one session of a
 * flagged run, and rides beside the email test for the same reason.** The
 * owner's framing is that creations are the *final session's* work: on a product
 * that contractually requires one per member, that session is not finished until
 * every member on **that session's register** who is marked present on it and
 * still in the group has at least one (see {@link creationsMembers}) — the same
 * register, on the same entry, so a card cannot omit somebody from its own
 * register, or record them absent, and bill them for a creation on it in the
 * next block down. It sits inside the `owed` branch because the SQL's own fourth condition
 * sits inside an occurrence set that is floored at the epoch — so a pre-epoch
 * final session ignores it here exactly as the badge ignores it there, and
 * history keeps its check.
 *
 * **A session the viewer was not expected at is nobody's warning to them.** A
 * gedu owes only the sessions they were expected at: inside an assignment
 * period of theirs, or the one they substitute — never one before they joined
 * the group or after they left it, and never a date they said they cannot
 * make, whether it is still waiting for a substitution, already substituted, or
 * the second link of a sub-of-sub chain. So the warning is withheld from *that*
 * viewer, and returns if they withdraw their request. It is read off the
 * entry's own staffing rather than re-derived, so the date the rule is applied
 * to can never be a different date from the one the card is about. A surface
 * with no viewer withholds nothing. The check is not withheld with it: a
 * session somebody else finished is finished, and saying so is more use than
 * silence. The same holds for a session the viewer may no longer send — a gedu
 * taken off the group whose window on it has closed — which the SQL drops from
 * an ended card's count in the same way.
 *
 * **This derivation exists twice — here for the card, and in SQL for the
 * dashboard badge — and now on FOUR conditions.** A change to either half is a
 * change to both, in the same commit: a badge counting a session the card calls
 * finished is worse than either being wrong alone. The SQL side derives the
 * final session from the schedule with a seven-day walk back from the end date;
 * the client derives the same date the same way and hands it in as
 * {@link CreationsObligation}. The absence rule above is the same pairing: the
 * SQL drops such a date out of the count, and this drops it out of the warning.
 */
export function entryCompleteness(
  entry: SessionFeedEntry,
  members: SessionFeedMembers,
  creations: CreationsObligation | null = null,
): SessionCompleteness | null {
  if (entry.kind !== "past") return null;
  const register = sessionRegister(entry, members.placements);
  const finished =
    attendanceTally(register, entry.attendance).complete &&
    hasReport(entry.report) &&
    (!entry.owed ||
      (entry.reportEmailedAt !== null &&
        !entryOwesCreations(entry, members, creations)));
  if (finished) return "complete";
  // A session the viewer was not expected at is not their work outstanding:
  // one before their period began or after it ended, another gedu's date a
  // substitute is not covering, or a date they said they cannot make — whoever
  // ends up running it, and whether the request is still open, already
  // substituted, or the second link of a sub-of-sub chain. The green check is
  // deliberately NOT withheld the same way: a session somebody else finished
  // is finished, and the viewer seeing so is the truth.
  //
  // A surface with no viewer withholds nothing, which is what keeps the admin
  // group page flagging a session the admin still has to chase.
  if (entry.staffing.hasViewer && !entry.staffing.viewerIsExpected) return null;
  // Nor is one the viewer can no longer finish: a gedu taken off the group
  // keeps only the sessions still in their window, and a session they may not
  // send is out of their reach — the dashboard's ended card drops it the same
  // way. Read off the staffing, so the date is the card's own.
  if (!entry.staffing.viewerMaySend) return null;
  return entry.owed && register.length > 0 ? "needs_attention" : null;
}

/**
 * Whether an entry is outstanding work — the alert state, derived rather than
 * stored.
 *
 * It means exactly one thing: **a session that has finished, dated on or after
 * the enforcement epoch, whose register is unfinished, whose report has not
 * been written, whose report has not been emailed to the families, or which is
 * the final session of a creations-requiring run with a member still owing
 * one.** Any one gap on its own is enough, so an entry carrying a full report
 * with half a roster unmarked is flagged, so is one marked off to the last child
 * with nothing written for the families, and so is one written up and never sent
 * — a write-up nobody was told about is one nobody reads. A session older than
 * the epoch is never flagged however little is on it, which is the whole of what
 * the epoch does — and a session still under way is not flagged either, because
 * the hour it would be nagging about has not run out yet.
 *
 * **A partial save does not discharge it.** Saving is always allowed, so the
 * flag cannot be "has anything been recorded" or half a roster would silence
 * it; it stays up until the last child has an answer and the write-up is in,
 * which is precisely what brings the gedu back to finish.
 */
export function entryNeedsAttention(
  entry: SessionFeedEntry,
  members: SessionFeedMembers,
  creations: CreationsObligation | null = null,
): boolean {
  // Reads the state rather than re-deriving it, so the epoch and empty-register
  // exemptions above are applied exactly once and the badge can never disagree
  // with the card.
  return entryCompleteness(entry, members, creations) === "needs_attention";
}

/**
 * Whether an entry has reached the target state — marked off, reported, the
 * report sent to the families, and (on a flagged run's final session) every
 * member's creation supplied.
 */
export function entryIsComplete(
  entry: SessionFeedEntry,
  members: SessionFeedMembers,
  creations: CreationsObligation | null = null,
): boolean {
  return entryCompleteness(entry, members, creations) === "complete";
}

/** How many entries are the gedu's outstanding work — the alert-badge count. */
export function countEntriesNeedingAttention(
  entries: readonly SessionFeedEntry[],
  members: SessionFeedMembers,
  creations: CreationsObligation | null = null,
): number {
  return entries.filter((entry) =>
    entryNeedsAttention(entry, members, creations),
  ).length;
}

/* ------------------------------------------------------------------ */
/*  Attendance marks                                                   */
/* ------------------------------------------------------------------ */

/**
 * Whether one placement period puts its member on a session's register — **the
 * one place the rule lives**, the TypeScript twin of the database's
 * `group_placements_during`.
 *
 * The rule (owner, 2026-12-08): a gamer is on a session's register when their
 * placement in the group **overlaps** the session — placed before it ended, and
 * not moved out or gone before it started — because a gamer can arrive late or
 * leave early and still have attended. Both intervals are half-open,
 * `[startedAt, endedAt)` against `[startsAt, endsAt)`, and an open placement
 * runs on for ever. A session whose end equals its start is that one instant,
 * and a placement counts when it holds it.
 *
 * A placement whose seat is paused for the whole session is off it — see
 * {@link isPausedThroughout}, the twin of the database's
 * `seat_paused_throughout`.
 *
 * Gedus are not placed by this: a gedu is expected at the session whose start
 * instant their assignment period contains, because they run it.
 *
 * It takes the session structurally, by its two instants, so a fixture builder
 * holding an occurrence's start/end pair can ask the same question.
 */
export function isPlacedDuringSession(
  placement: Pick<SessionFeedPlacement, "startedAt" | "endedAt" | "pauses">,
  session: Pick<SessionFeedEntry, "startsAt" | "endsAt">,
): boolean {
  return (
    overlapsSession(placement, session) &&
    !isPausedThroughout(placement.pauses, session)
  );
}

/**
 * Whether one placement period overlaps a session, paused or not — the
 * group's **membership** over it, the TypeScript twin of the database's
 * `group_members_during`. The register is this less a seat paused for the
 * whole session ({@link isPlacedDuringSession}); the members it leaves off
 * are who the session names as not coming ({@link sessionNotComing}).
 */
function overlapsSession(
  placement: Pick<SessionFeedPlacement, "startedAt" | "endedAt">,
  session: Pick<SessionFeedEntry, "startsAt" | "endsAt">,
): boolean {
  const starts = session.startsAt.getTime();
  const ends = session.endsAt.getTime();
  const placed = placement.startedAt.getTime();
  const left = placement.endedAt?.getTime() ?? null;
  if (left !== null && left <= starts) return false;
  return ends > starts ? placed < ends : placed <= starts;
}

/**
 * Whether one of a seat's pauses covers the whole of a session — the
 * TypeScript twin of the database's `seat_paused_throughout`, asked only by
 * {@link isPlacedDuringSession}.
 *
 * A pause covers `[startsAt, endsAt)` when it started at or before the start
 * and its `until` is at or after the end, a `null` until running on for ever. A
 * session whose end equals its start is that one instant, and the pause has to
 * hold it: its `until` falls after the instant. A pause starting or ending
 * mid-session covers nothing of it. `until` is the database's answer, so the
 * app's clock is never consulted.
 */
export function isPausedThroughout(
  pauses: readonly SessionFeedPause[],
  session: Pick<SessionFeedEntry, "startsAt" | "endsAt">,
): boolean {
  const starts = session.startsAt.getTime();
  const ends = session.endsAt.getTime();
  return pauses.some((pause) => {
    if (pause.startedAt.getTime() > starts) return false;
    if (pause.until === null) return true;
    const until = pause.until.getTime();
    return until >= ends && until > starts;
  });
}

/**
 * A session's **register**: everybody with a placement period in the group that
 * overlaps it (see {@link isPlacedDuringSession}), whether or not they are in
 * the group now — one row per person however many of their periods overlap,
 * in the order their first such period began.
 *
 * **This is what every per-session question is asked over**: the tally, the
 * register and read-side chips, the creations obligation, which marks a save
 * may write and who the report is mailed to. A member placed after the session
 * ended is not on it, so growing a group never reopens a finished session; a
 * member who has since left or moved is, so a past register stays accurate and
 * a gedu can still correct their mark.
 */
export function sessionRegister(
  session: Pick<SessionFeedEntry, "startsAt" | "endsAt">,
  placements: readonly SessionFeedPlacement[],
): SessionFeedGamer[] {
  const register: SessionFeedGamer[] = [];
  const seen = new Set<string>();
  for (const placement of placements) {
    if (seen.has(placement.participantId)) continue;
    if (!isPlacedDuringSession(placement, session)) continue;
    seen.add(placement.participantId);
    register.push({
      id: placement.participantId,
      firstName: placement.firstName,
    });
  }
  return register;
}

/**
 * Who will **not come** to a session: everybody with a place in the group at
 * some point during it (a placement period overlapping it — the membership)
 * who is nonetheless not on its register, because their seat is paused for
 * the whole of it ({@link isPausedThroughout}). The twin of the database's
 * `group_members_during` less `group_placements_during`, in the register's
 * order. A member paused for only part of the session is on its register and
 * not named here; one never placed for it is in neither.
 *
 * To the staff who run the session this is a **planned absence**, not a
 * pause: the card names them under "Not coming" and says nothing about why.
 * Whether a pause covers the session is the database's answer, carried on
 * each placement's `pauses`, so the app's clock is never consulted.
 */
export function sessionNotComing(
  session: Pick<SessionFeedEntry, "startsAt" | "endsAt">,
  placements: readonly SessionFeedPlacement[],
): SessionFeedGamer[] {
  const onRegister = new Set(
    sessionRegister(session, placements).map((gamer) => gamer.id),
  );
  const away: SessionFeedGamer[] = [];
  const seen = new Set<string>();
  for (const placement of placements) {
    if (seen.has(placement.participantId)) continue;
    if (onRegister.has(placement.participantId)) continue;
    if (!overlapsSession(placement, session)) continue;
    seen.add(placement.participantId);
    away.push({ id: placement.participantId, firstName: placement.firstName });
  }
  return away;
}

/**
 * Who a session that has not started names on its card — or `null` for every
 * other session, which shows its attendance instead.
 *
 * On a low-commitment product it is the session's whole register, which on a
 * trial is exactly who booked that date. On any other — where attendance is
 * expected, so a planned absence is the news — it is `notComing`, the members
 * who will not come ({@link sessionNotComing}). They are off the register by
 * definition, so the two lists never share a gamer.
 */
export function expectedAtSession(
  entry: SessionFeedEntry,
  register: readonly SessionFeedGamer[],
  notComing: readonly SessionFeedGamer[],
  billingMode: BillingMode,
  now: Date,
): ExpectedAtSession | null {
  if (!isPlannableEntry(entry, now)) return null;
  if (expectsNoShows(billingMode)) return { kind: "register", gamers: register };
  return { kind: "not_coming", gamers: notComing };
}

/**
 * A group's **headcount**: how many are on the register of its next session —
 * the one its Join names, in progress or the soonest ahead that is not
 * cancelled ({@link nextRunning}, closing with the voice window) — or 0 when no
 * session is ahead.
 *
 * One rule for every product, the twin of the count the database hands a gedu's
 * card and workspace: on a club it is the group now unless somebody joins or
 * leaves before that session, and on a product selling seats by session it is
 * the number booked on that date. `plan` carries the group's own cancellations.
 */
export function nextSessionRegisterSize(
  plan: readonly PlannedSession[],
  placements: readonly SessionFeedPlacement[],
  now: Date,
): number {
  const { next } = nextRunning(
    plan,
    now,
    VOICE_CONFIG.SESSION_WINDOW_AFTER_MINUTES * 60_000,
  );
  return next === null ? 0 : sessionRegister(next, placements).length;
}

/**
 * Resolve a group document's placement periods into the shape the register is
 * placed from — the single place the wire's columns become `Date`s, so no
 * surface can resolve them differently and place a register of its own.
 */
export function resolvePlacements(
  rows: readonly {
    participant_id: string;
    first_name: string;
    started_at: string;
    ended_at: string | null;
    pauses: readonly { started_at: string; until: string | null }[];
  }[],
): SessionFeedPlacement[] {
  return rows.map((row) => ({
    participantId: row.participant_id,
    firstName: row.first_name,
    startedAt: new Date(row.started_at),
    endedAt: row.ended_at === null ? null : new Date(row.ended_at),
    pauses: row.pauses.map((pause) => ({
      startedAt: new Date(pause.started_at),
      until: pause.until === null ? null : new Date(pause.until),
    })),
  }));
}

/**
 * Resolve a group document's roster and placement periods into what the feed
 * takes — every shell builds its {@link SessionFeedMembers} through this, so the
 * register is placed the same way on every surface.
 *
 * The roster crosses as an id and a first name and nothing more: a session card
 * has no business holding a list of parents' mailboxes, and who the report
 * reaches is resolved server-side by the route that mails them.
 */
export function resolveFeedMembers(
  roster: readonly { participant_id: string; first_name: string }[],
  placements: Parameters<typeof resolvePlacements>[0],
): SessionFeedMembers {
  return {
    roster: roster.map((member) => ({
      id: member.participant_id,
      firstName: member.first_name,
    })),
    placements: resolvePlacements(placements),
  };
}

export interface AttendanceTally {
  /** People on the register marked present. */
  present: number;
  /** People on the register carrying any mark at all, present or absent. */
  marked: number;
  /** How many the register is **for**. */
  total: number;
  /** Whether everybody on the register has been marked. */
  complete: boolean;
}

/**
 * The one attendance derivation: how many are present, how far through the
 * register the marking has got, and whether it is finished.
 *
 * These three questions were three functions and are one because they are one
 * count over one list — every caller that wanted the headline also wanted to
 * know which headline to show.
 *
 * Everything is counted **over the register** (see {@link sessionRegister}),
 * never over the map's keys. A stored mark for somebody not on it is outside
 * all three counts, `present` included, so "3 of 5 marked" is a statement about
 * the same five people from both ends and can never read "6 of 5".
 */
export function attendanceTally(
  register: readonly SessionFeedGamer[],
  attendance: AttendanceMarks,
): AttendanceTally {
  let present = 0;
  let marked = 0;
  for (const gamer of register) {
    const mark = attendance[gamer.id];
    if (mark === undefined) continue;
    marked += 1;
    if (mark === "present") present += 1;
  }
  return {
    present,
    marked,
    total: register.length,
    complete: marked === register.length,
  };
}

/* ------------------------------------------------------------------ */
/*  The write-up editor                                                */
/* ------------------------------------------------------------------ */

/**
 * Seed the editor from whatever the entry currently is.
 *
 * A past entry's marks come across exactly as stored, which is what makes the
 * editor resumable: a gedu who marked three children on the night and saved
 * reopens the sheet on those three marks with the other five still unanswered,
 * rather than on a blank sheet or on five invented absences.
 *
 * A pre-epoch gap seeds an empty sheet with empty notes, because that is
 * exactly what it is: an occurrence nobody has ever written anything against.
 * It is the same blank editor a never-touched recent session opens on, which is
 * the point — the epoch changes what is *asked for*, not what the editor is.
 *
 * Nothing is ever pre-ticked, and there is no shortcut anywhere that fills the
 * blanks in. Pre-ticking everyone present — or offering one button that does —
 * would be the convenient thing to do and is exactly what this model exists to
 * stop: a gedu could then save a room they never looked at, and the stored
 * record would claim eight children attended on the strength of one click.
 * Every mark is somebody deciding about one child.
 *
 * Every stored mark is seeded, a mark for somebody off the register included:
 * the sheet draws and counts only the register, and a save writes only the
 * register's marks that changed (the shells' save diff), so a stored mark for
 * anybody else is carried through untouched and never cleared.
 */
export function editorStateFromEntry(entry: SessionFeedEntry): SessionEditorState {
  if (
    entry.kind === "no_record" ||
    entry.kind === "cancelled" ||
    entry.kind === "holiday"
  ) {
    return { attendance: {}, report: "", staffNote: "" };
  }
  return {
    attendance: { ...entry.attendance },
    report: entry.report ?? "",
    staffNote: storedStaffNote(entry.staffNote),
  };
}

/**
 * Collapse the editor's working state into the draft it saves as.
 *
 * **It always produces a draft.** It used to refuse an incomplete sheet, and
 * that refusal cost more than it bought: the gedu who was interrupted halfway
 * through a roster saved *nothing*, so the three marks they had made were lost
 * and the next attempt started from zero. Partial marks travel through here
 * unchanged — the sparse map is the stored shape, so there is still no code
 * path that turns "unmarked" into a stored mark, and the entry it lands on goes
 * on flagging itself until the roster is finished.
 */
export function draftFromEditorState(state: SessionEditorState): SessionRecordDraft {
  return {
    kind: "past",
    attendance: state.attendance,
    report: state.report.trim(),
    staffNote: state.staffNote.trim(),
  };
}

/**
 * Replace an entry with what the save turned it into, keeping its identity and
 * schedule. An unrecorded session becomes a recorded one here — which is the
 * whole point of the inline editor: the feed keeps its shape and one row
 * changes state.
 *
 * **A pre-epoch gap saved into becomes an ordinary past entry that owes
 * nothing.** That is the same transition the server-backed merge makes when the
 * row it just wrote comes back: the gap stops being a gap the moment there is
 * something on it, and it carries `owed: false` forward so finishing an old
 * session can never turn it to the warning tone.
 *
 * **A live entry stays future, and that is load-bearing.** Taking the register
 * during a session must not move the card: flipping it to `past` would drop it
 * below the divider, swap its Live tag for a completeness state and reorder the
 * feed under a gedu who is mid-roll-call — a save doing all that at 14:30 of a
 * session running to 23:00, on the surface they are actively working in. The
 * session is still running, so the entry is still `future`; only its contents
 * changed. The clock moves it when the clock is ready, on the tick that passes
 * its end instant.
 *
 * Empty text collapses back to `null` so a cleared note stops rendering its
 * block.
 *
 * **The last editor is carried through rather than rewritten**, because this
 * function does not know who is saving and must not guess. The stamp is the
 * database's — every recorded touch writes it server-side — so the authoritative
 * answer arrives with the refetched row; folding a draft in locally is about the
 * entry's *contents*, and inventing an editor here would put a name on the card
 * that the next read could contradict. A gap saved into therefore stays unsigned
 * until the row comes back, which is the honest state: nothing is stored yet.
 */
export function applyDraftToEntry(
  entry: SessionFeedEntry,
  draft: SessionRecordDraft,
): SessionFeedEntry {
  // A cancelled session or a holiday break takes no record, so there is
  // nothing to fold in.
  if (entry.kind === "cancelled" || entry.kind === "holiday") return entry;
  // The staffing rides through untouched, like the identity and the schedule
  // beside it: who is expected at a session is not something writing up that
  // session changes.
  const { id, startsAt, endsAt, staffing } = entry;
  const written = {
    report: draft.report.length > 0 ? draft.report : null,
    staffNote: foldedStaffNote(
      entry.kind === "no_record" ? null : entry.staffNote,
      draft.staffNote,
    ),
    attendance: draft.attendance,
    // Carried through untouched, and never *from* the draft. Photos are draft
    // scope now, but they are committed by their own two writes rather than by
    // the notes-and-marks save this draft describes — so by the time a draft is
    // folded in, the entry already carries whatever the photo writes made of
    // it, and reading them off the draft could only overwrite that with an
    // older list. A gap being saved into has none, which is the truth: there
    // was no row to hang one off.
    images: entry.kind === "no_record" ? [] : entry.images,
    lastEditedBy: entry.kind === "no_record" ? null : entry.lastEditedBy,
  };

  if (entry.kind === "future") {
    return { kind: "future", id, startsAt, endsAt, staffing, ...written };
  }

  return {
    kind: "past",
    id,
    startsAt,
    endsAt,
    staffing,
    owed: entry.kind === "past" ? entry.owed : false,
    // Carried through untouched, for the same reason the last editor is: the
    // stamp belongs to the database. Saving a report cannot have emailed it,
    // and a gap saved into has never been emailed at all — so folding a draft
    // in locally must not invent, or drop, the one fact that decides whether
    // the card offers a Send button or a sent line.
    reportEmailedAt: entry.kind === "past" ? entry.reportEmailedAt : null,
    ...written,
  };
}

/* ------------------------------------------------------------------ */
/*  Notes on a future session                                          */
/* ------------------------------------------------------------------ */

/** Seed the future-session editor from what that session currently says. */
export function planEditorStateFromEntry(
  entry: FutureSessionFeedEntry,
): SessionPlanEditorState {
  return {
    report: entry.report ?? "",
    staffNote: storedStaffNote(entry.staffNote),
  };
}

/** Collapse the future-session editor's working state into its draft. */
export function planDraftFromEditorState(
  state: SessionPlanEditorState,
): SessionPlanDraft {
  return {
    kind: "plan",
    report: state.report.trim(),
    staffNote: state.staffNote.trim(),
  };
}

/**
 * Fold saved notes back into their future entry, keeping identity and schedule.
 * Emptied text collapses to `null` so a cleared note stops rendering its block,
 * exactly as on the past side.
 */
export function applyPlanDraftToEntry(
  entry: FutureSessionFeedEntry,
  draft: SessionPlanDraft,
): FutureSessionFeedEntry {
  return {
    ...entry,
    report: draft.report.length > 0 ? draft.report : null,
    staffNote: foldedStaffNote(entry.staffNote, draft.staffNote),
  };
}

/**
 * The stored gedu note as an editor seeds from it — `""` for none, and `""`
 * for a withheld one too, because a reader who is not sent the note has
 * nothing to seed with. Their editor draws filler in that slot and never
 * reads this back.
 */
function storedStaffNote(note: string | null | Withheld): string {
  return typeof note === "string" ? note : "";
}

/**
 * The gedu note after a draft is folded in locally. A withheld note stays
 * withheld — folding a draft must not turn "not sent to you" into "empty".
 */
function foldedStaffNote(
  current: string | null | Withheld,
  drafted: string,
): string | null | Withheld {
  if (isWithheld(current)) return current;
  return drafted.length > 0 ? drafted : null;
}
