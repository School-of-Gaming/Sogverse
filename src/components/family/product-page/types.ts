/**
 * Shape of the **family product page** — the page a parent (or, in a lighter
 * variant, the gamer themselves) opens from their dashboard for one enrollment.
 *
 * **The page is participant-scoped**: one page per (participant × product),
 * titled by the product and attributed to whoever holds the seat — a child on
 * most of them, and the reader themselves on a for-parents product, where the
 * attribution turns into the second person rather than naming them at
 * themselves. Attendance is per-participant, and every feature queued behind
 * this one — planned absences, per-participant notes, a line to the gedu — is
 * per-participant too. A product-scoped page would have had to grow a person
 * selector the moment the second of those landed.
 *
 * **These types are the privacy boundary, and that is their main job.** The
 * gedu's feed entry carries a staff note, the whole group's attendance map and
 * an `owed` flag; the family's carries a report, one participant's mark, and
 * the first name of whoever last edited the session — which is the same quantum
 * of information the page already gives for every gedu on the group, and is the
 * only staff-shaped thing on it. Narrowing the *type* rather than filtering in
 * a component is
 * what makes
 * "never render staff notes or another child's attendance on a family surface" a
 * compile-time fact instead of a rule somebody has to remember. Anything that
 * would have to be stripped on the way in has no field to be stripped from.
 *
 * **The separation is structural on the component side too.** This module builds
 * its feed out of the shared session-feed module, which contains no staff-note
 * component, no attendance roster and no editor at all — so a family page cannot
 * import one by reaching for a neighbouring export. The workspace's own module
 * is never imported from anywhere under `components/family/`, and that is the
 * invariant worth keeping rather than a habit worth following.
 *
 * Presentation types, deliberately independent of any table: the feed mixes
 * sessions that have a stored record with occurrences that only exist as an
 * *absence*, exactly as the gedu's does. Whoever feeds the page reconciles the
 * schedule against the stored records and emits one entry per occurrence.
 */

import type { AttendanceMark, SessionPhoto } from "@/components/session-feed";

interface FamilySessionEntryBase {
  /**
   * Stable key for the occurrence — not necessarily a stored row id, since an
   * unrecorded occurrence has no row behind it.
   */
  id: string;
  /** Absolute instant the session starts; rendered in the viewer's zone. */
  startsAt: Date;
  /** Absolute instant the session ends; rendered in the viewer's zone. */
  endsAt: Date;
  /**
   * The gedu who last touched this session, from the stored row's audit column
   * — `null` on an occurrence with no row behind it, and `null` too when the
   * row has never been stamped or the person behind the stamp is gone.
   *
   * **It is the session's last editor, not the report's author, and the
   * imprecision is accepted rather than overlooked.** The column is stamped by
   * every recorded touch: materializing the row, saving either written field,
   * and each attendance mark or unmark. So a gedu who only corrected a tick is
   * named beside a write-up somebody else typed. In practice the gedu who
   * touches one part of a session touches all of it, and a per-field author
   * column was judged not worth the schema for that edge — which is why the
   * field is called *last edited by* rather than *author*. Do not close the gap
   * by quietly adding a report-author column; that is a product decision, not a
   * refactor.
   *
   * **It is carried on both kinds** because a plan written before a session and
   * a write-up written after it are the same field at two moments. What renders
   * it is narrower than what carries it: the chip appears only on a card that
   * actually has a report, so a session with an editor and nothing written
   * shows no attribution at all.
   */
  lastEditedBy: FamilyProductGedu | null;
  /**
   * The photos attached to this session, oldest first — empty when there are
   * none, never a missing field, so a renderer has one shape to handle.
   *
   * **They are content, and they are the family's half of the report.** A gedu
   * attaches them to document what happened, and the card draws them under the
   * write-up on both feeds through the same shared gallery — which is also why
   * the type is the shared component one rather than anything of this module's:
   * the staff document and the family document carry the same three fields, and
   * a locally-declared shape both satisfy is what lets one gallery serve two
   * surfaces across the privacy zone.
   *
   * **Carried on both kinds**, because one future entry can be the session
   * *in progress* — the hour a gedu is standing in with something worth
   * photographing in front of them — and a family reading that card should see
   * what has already been attached to it. An occurrence with no stored row
   * behind it has none.
   *
   * It says nothing about attendance and nothing about whether a report is
   * owed: a session with photos and no write-up is still a session with no
   * write-up. What it *does* change is the shape of the row — a past session
   * with photos has something to show, so it renders as a card rather than as
   * the quiet dashed line.
   */
  images: readonly SessionPhoto[];
}

/**
 * A session still ahead of this family.
 *
 * It carries the report field and nothing else, for the same reason the gedu's
 * future entry does: a report written before a session and one written after it
 * are the same field at two moments. Most future sessions have nothing on them
 * and render as a dated row.
 */
export interface FamilyFutureSessionEntry extends FamilySessionEntryBase {
  kind: "future";
  /**
   * What the gedu has said in advance about this one, as markdown. `null` —
   * the common case — renders a bare dated row.
   */
  report: string | null;
  /**
   * This participant is paused for the whole session — a pause under way or
   * one scheduled ahead. The session is still listed, marked paused, and is
   * never the next session; whatever the gedu has written on it still shows.
   * Only a session still ahead carries the mark: one that has happened reads
   * as any past session does.
   */
  paused: boolean;
}

/**
 * A session that has already happened, as this one participant's family sees
 * it.
 *
 * **There is no `no_record` kind here, and its absence is deliberate.** The
 * gedu's feed distinguishes a pre-epoch occurrence from a recent unwritten one
 * because the enforcement epoch decides what a gedu is *owed for* — which is a
 * staff-workflow fact and means nothing to a parent. To a family both are the
 * same thing: a session that ran with nothing written down about it. So a past
 * entry with no report and no mark renders as the quiet placeholder line, and
 * the epoch never reaches this surface at all.
 */
export interface FamilyPastSessionEntry extends FamilySessionEntryBase {
  kind: "past";
  /** The gedu's write-up for the families, as markdown. `null` = unwritten. */
  report: string | null;
  /**
   * What was recorded about **this participant**, or `null` when nobody marked
   * them.
   *
   * Three states, and only two of them render. `null` shows nothing at all: an
   * unmarked session is a gap in the gedu's paperwork, not information about a
   * child, and a family reading "unmarked" would reasonably take it as a claim
   * about their kid rather than about the register.
   *
   * The group's marks are not here and there is no shape for them to arrive in.
   */
  attendance: AttendanceMark | null;
}

/**
 * A session that has been called off, in its dated place on either side of now.
 *
 * **The date and nothing else.** A family is told that the session is off,
 * never why: the reason and who cancelled it are staff facts, and this type has
 * no field for them to arrive in. It has no report, photos or mark either: a
 * record kept under the cancellation stays hidden until the session is
 * restored.
 */
export interface FamilyCancelledSessionEntry {
  kind: "cancelled";
  id: string;
  /** Product-local `YYYY-MM-DD` the cancellation is keyed by. */
  sessionDate: string;
  startsAt: Date;
  endsAt: Date;
  /**
   * Whether the session had not yet ended at the feed's `now` — the same
   * end-instant split the other two kinds are classified on.
   */
  upcoming: boolean;
}

/**
 * A holiday break that took sessions out of this club's plan — one line per
 * break, in date order by the sessions it withdrew.
 *
 * **Never planned, not cancelled.** A cancellation is an admin calling off a
 * session that was going to run; a holiday date was never going to run at all,
 * so it carries none of a session's fields and is never the next session.
 */
export interface FamilyHolidayEntry {
  kind: "holiday";
  /** Keyed by the break, so two lines can never share one. */
  id: string;
  /** The start of the first session the break withdrew inside the feed. */
  startsAt: Date;
  /** The end of the last session the break withdrew inside the feed. */
  endsAt: Date;
  /** The break's own bare dates, both inclusive — what the line names. */
  startDate: string;
  endDate: string;
  /** Every locale the name is written in; the line picks the reader's. */
  names: readonly { locale: string; name: string }[];
  /** Whether the last withdrawn session had not yet ended at the feed's `now`. */
  upcoming: boolean;
}

/**
 * One occurrence in a family's feed: which side of now it is on, that it has
 * been called off, or a holiday break where no session was planned.
 */
export type FamilySessionEntry =
  | FamilyFutureSessionEntry
  | FamilyPastSessionEntry
  | FamilyCancelledSessionEntry
  | FamilyHolidayEntry;

/**
 * The site an in-person product runs at, as a family may read it.
 *
 * **The public half only.** The site record also carries a staff note (door
 * codes, who locks up, where the key is signed out) and this type has nowhere
 * to put it.
 */
export interface FamilyProductSite {
  name: string;
  /** Street address, or `null` when the site record has none. */
  address: string | null;
  /** The site note written for families. `null` = nothing standing to say. */
  publicNote: string | null;
}

/**
 * One thing this participant made during the group's run — a published game, a
 * project, a world — as the family reads it.
 *
 * **Staff-authored, family-visible, and the only such field on this page that
 * carries a link.** The justification for the exception (the link *is* the
 * content; a title with nothing to open is a description of something the
 * family cannot reach) is written where the wire shape is declared, in the
 * family feed's contracts.
 *
 * **The url is raw text and may be anything at all.** Staff are trusted and the
 * column is stored without validation, so this type promises a string and not a
 * URL: the render side parses it and builds an anchor only for http(s),
 * degrading anything else — a `javascript:` value above all — to the title in
 * plain text. That is why `title` is required rather than optional; it is the
 * label the degrade path needs.
 *
 * **Declared here rather than imported from the feed contracts**, like every
 * other shape in this module: the page body takes structural props so a fixture
 * and the live query satisfy it alike, and the compiler checks the wire shape
 * against this one where the data shell hands it over. The *rules* of a
 * creation (the caps, the non-blank fields) are a single database CHECK and
 * live in one place on the service side; what a component needs is two strings.
 *
 * **A flat list for one participant, and never a map keyed by participant** —
 * the same type-level privacy move the attendance mark makes. Another child's
 * work has nowhere to live on this page.
 */
export interface FamilyCreation {
  /** Short staff-authored label. Always present; the degrade path's text. */
  title: string;
  /** Raw stored text, *expected* to be a URL and not guaranteed to be one. */
  url: string;
}

/** One gedu, as a first-name chip. The id seeds their identicon. */
export interface FamilyProductGedu {
  /** Real UUID — the identicon is hashed out of its hex bytes. */
  id: string;
  firstName: string;
}
