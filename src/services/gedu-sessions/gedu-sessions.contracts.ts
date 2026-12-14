import { z } from "zod";
import { groupFallbackOrdinal } from "@/lib/group-label";
import { SAVED_PRODUCT_SLOTS } from "@/lib/products/format-product-schedule";
import { Constants } from "@/types";
import { MAX_IMAGE_EDGE } from "@/lib/images/image-purposes";
import { NORMALIZE_IMAGE_ERROR_CODES } from "@/lib/images/normalize-image";
import { holidayBreakRows } from "@/lib/holiday-breaks";
import { plannedSessionRows } from "@/lib/planned-sessions";
import {
  voiceJoinInstructionsWireField,
  voiceRoomWireFields,
} from "@/lib/products/voice-room";
import { gamerCreationList } from "@/services/member-flair/member-flair.contracts";
import {
  substitutionRequestDocument,
  sessionStaffPeriod,
} from "@/services/session-substitution/session-substitution.contracts";

/**
 * Wire contracts for the gedu session-feed RPCs.
 *
 * Both reads return a JSONB document, which the type generator can only see as
 * `Json`, so these schemas — written from the function bodies in the migration
 * that defines them — are the structure. The db tests parse real RPC output
 * through the same schemas in CI, so Postgres and TypeScript cannot drift apart
 * quietly: a changed key fails the parse loudly instead of arriving as
 * `undefined` three components later.
 */

/**
 * The attendance vocabulary, and the code-side twin of the `status` CHECK on
 * `session_attendance`.
 *
 * A tuple rather than a Postgres enum because `late` and `excused` are expected
 * additions: widening a CHECK is a one-line migration, while widening an enum
 * reaches into every generated type that names it. The trade is that the two
 * lists have to be changed together — which is what this comment is for, and
 * what the db test that writes every member of this tuple through the RPC
 * proves.
 *
 * **`undefined` is the third state and it is not in here.** A roster member
 * with no mark is *unanswered*, never absent, and it is represented by the
 * absence of a key rather than by a value.
 */
export const SUPPORTED_ATTENDANCE_STATUSES = ["present", "absent"] as const;

export type AttendanceStatus = (typeof SUPPORTED_ATTENDANCE_STATUSES)[number];

export const attendanceStatus = z.enum(SUPPORTED_ATTENDANCE_STATUSES);

const productTranslationSummary = z.object({
  locale: z.string(),
  name: z.string(),
  description: z.string(),
  ...voiceJoinInstructionsWireField,
});

/**
 * One recurring slot in the product's schedule, as both session-feed reads emit
 * it and as the client's calendar walk consumes it.
 *
 * Exported because the admin product read returns the same three fields
 * for the same reason — its feed is built by the same merge, over the same
 * shape. One schema rather than two so a change to what a slot carries cannot
 * land on one surface and not the other.
 */
export const scheduleSlotSummary = z.object({
  weekday: z.number(),
  start_time: z.string(),
  duration_minutes: z.number(),
});

/**
 * One participant on the group's roster, as the workspace needs them.
 *
 * `parent_email` is **nullable**, and exactly one of it and `participant_email`
 * is populated on any row. For a child the link always exists — a gamer account
 * is created by a parent who signed up with an email — but a seat may be held
 * by an adult, who has no linked parent at all, so the RPC emits null here for
 * them and their own address in `participant_email` instead. Both consumers of
 * this one — the roster cell and the copy-all-addresses affordance — treat a
 * missing address as "no address", so neither needs a `?? ""`.
 */
/**
 * Whether a roster member is paused now — their parent paused the club in
 * Stripe's portal — and the start of the first session they can join again,
 * null when not paused or when there is none to name. A paused member keeps
 * their place on the roster; sessions inside the pause leave them off the
 * register. Nothing about billing: whether the resumption payment is overdue
 * is the admin's alone. Merged into every staff roster entry, and onto the
 * admin groups panel's seats.
 */
export const rosterPauseFields = {
  paused: z.boolean(),
  first_session_back_at: z.string().nullable(),
};

export const geduFeedRosterEntry = z.object({
  participant_id: z.string(),
  first_name: z.string(),
  /**
   * When the member's seat on the **product** began — not when it entered this
   * group, which is `placed_at` below. The feed renders neither.
   */
  seat_started_at: z.string(),
  /**
   * The child-shaped facts, null together on an adult seat: an adult has no
   * `gamer_profiles` row and no linked game account on either platform. The row
   * renders that as a deliberate absence rather than as missing data.
   */
  birth_year: z.number().nullable(),
  birth_month: z.number().nullable(),
  gender: z.enum(Constants.public.Enums.gender_type).nullable(),
  minecraft_username: z.string().nullable(),
  /** Present only once a username has been resolved against Mojang. */
  minecraft_uuid: z.string().nullable(),
  /**
   * The Roblox pair, on the same terms as the Minecraft one above and
   * independent of it — a child may have given one handle, both, or neither,
   * and which one the roster draws is decided by the product's topic (which
   * this document does not carry; the page takes it from the assigned-product
   * RPC).
   *
   * The account id is a **number**: Roblox's key is an int64 in a `bigint`
   * column where Mojang's is a dashed UUID in a text one. Present only once a
   * server-side lookup confirmed the account, which is the whole of "verified".
   */
  roblox_username: z.string().nullable(),
  roblox_user_id: z.number().nullable(),
  parent_email: z.string().nullable(),
  /**
   * The seat-holder's own address — emitted for an adult participant and null
   * for every child row, where `parent_email` is the contact instead. A gamer's
   * profile email is the synthetic `@gamer.sogverse.internal` handle, so "the
   * participant's email, whoever they are" would put a non-mailbox in front of
   * a gedu; the RPC decides which of the two fields a row gets, and exactly one
   * of them is ever populated.
   */
  participant_email: z.string().nullable(),
  /**
   * The staff-only flair, emitted for every roster row — note or no
   * note, stamp or no stamp — and in deliberate parity with the assigned-product
   * RPC's roster, because this is the copy the page renders.
   *
   * `placed_at` answers a different question from `seat_started_at` above it:
   * that one is when the seat on the **product** began, this one is when the
   * member's open placement in **this group** began, and a member moved between
   * two groups of one product has a fresh second and an unchanged first. It
   * travels unconditionally because a timestamp is a *fact* while the clubs-only
   * newcomer rule is a *presentation* rule the client applies through
   * `showsNewcomerBadge` — so null here never means "not a club". Never null: a
   * roster row is a member of the group now, which is an open placement.
   *
   * It is not what a session's register is measured against — that is the
   * document's `placements`, which keeps the periods that have ended too.
   *
   * `note` is the (group, member) staff note, null when no row exists — the
   * absence of a row is what "no note" means everywhere.
   * `note_updated_by_first_name` is null alongside a note only when the editor's
   * account is gone (`updated_by` is ON DELETE SET NULL), and the surface then
   * shows the note with no editor line.
   */
  placed_at: z.string(),
  note: z.string().nullable(),
  note_updated_by_first_name: z.string().nullable(),
  /**
   * The things this member made during the group's run, in the order
   * staff arranged them — and the one field on this roster that is **not
   * staff-only**: the member's own family reads the same list on their product
   * page. It rides here because the roster is where the per-gamer dialog is
   * opened from, and because the client tallies it against this same roster to
   * decide whether a flagged product's final session still owes creations.
   *
   * Always an array, never null: `[]` is what "no creations" looks like on the
   * wire, so no consumer has to decide what an absent list means. The list's
   * rules live with the write that produces it, which is why the shape is
   * imported rather than restated here.
   */
  creations: gamerCreationList,
  ...rosterPauseFields,
});

/**
 * One placement period of the group: a member placed in it from `started_at`
 * until `ended_at`, or still placed when that is null. Every period the group
 * has had travels, ended ones included, ordered by `started_at`; a member
 * placed in the group twice appears twice.
 *
 * It is what each session's **register** is placed from — everybody whose
 * period overlaps the session, whether or not they are in the group now — by
 * the overlap rule the session feed's register helper states, the twin of the
 * database's register.
 *
 * `pauses` is every pause of the placement's seat, ended ones and ones
 * scheduled ahead included, ordered by `started_at`: a member a pause covers
 * for the whole of a session is not on its register. `until` is where the
 * pause effectively ends by the database's clock — its end once it has ended,
 * else its planned resume while that is ahead — and null when no end is in
 * sight, so the register is placed without asking the app's clock.
 */
export const groupPlacementPause = z.object({
  started_at: z.string(),
  until: z.string().nullable(),
});

export const groupPlacementEntry = z.object({
  participant_id: z.string(),
  first_name: z.string(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  pauses: z.array(groupPlacementPause),
});

export type GroupPlacementEntry = z.infer<typeof groupPlacementEntry>;

/**
 * One photo attached to a session's report, as the gedu document carries it.
 *
 * Three fields and no fourth. The id is the whole address: the object it names
 * is `<id>.jpg` in the public bucket, derived by the URL helper rather than
 * stored, and the id is also the React key and the argument the remove control
 * sends. The dimensions are here because every renderer — the app gallery and
 * the report email alike — sizes its boxes by **arithmetic from these**, never
 * by measuring, which is what lets server HTML and first client paint agree and
 * keeps a mail laying out correctly with every image blocked.
 *
 * `created_by` is deliberately absent: it is safeguarding audit that answers
 * "who put this here", it gates nothing, and nothing renders it — the same
 * treatment `report_emailed_by` gets on the session row above.
 */
export const sessionImageSummary = z.object({
  id: z.string(),
  width: z.number(),
  height: z.number(),
});

export type SessionImageSummary = z.infer<typeof sessionImageSummary>;

/**
 * One stored session row.
 *
 * `attendance` is the sparse per-gamer map exactly as stored — a roster id
 * missing from it is unmarked, which is the state a present-list cannot
 * express.
 */
export const geduFeedSession = z.object({
  id: z.string(),
  /** Product-local calendar date, `YYYY-MM-DD`. The row's real identity. */
  session_date: z.string(),
  /** Snapshot of the scheduled instants, taken at materialization. */
  starts_at: z.string(),
  ends_at: z.string(),
  report: z.string().nullable(),
  gedu_note: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  created_by: z.string().nullable(),
  updated_by: z.string().nullable(),
  /**
   * The first name behind `updated_by`, so a card can sign itself without a
   * second lookup. Null when nothing has stamped the row, and null with
   * `updated_by` set only if the profile has gone (the FK is ON DELETE SET
   * NULL, so that pairing is unreachable today) — a consumer wants BOTH halves
   * before it names anybody.
   *
   * **This is the session's last editor, not the report's author, and the
   * imprecision is accepted rather than overlooked.** `updated_by` is stamped
   * by every recorded touch: materializing the row, saving either written
   * field, and each attendance mark or unmark. So a gedu who only corrected a
   * tick, or edited the private staff note, is named on a write-up somebody
   * else typed. In practice the gedu who touches one part of a session touches
   * all of it, and a dedicated per-field author column was judged not worth the
   * schema for that edge — so the chip claims "last edited by", which is
   * exactly what this answers. Do not close the gap by quietly adding a
   * report-author column.
   */
  updated_by_first_name: z.string().nullable(),
  /**
   * When this session's report was emailed to the group's families, and null
   * until it has been. The card reads it twice over: it is what replaces the
   * **Send to parents** button with the permanent sent line, and it is the
   * third thing a session owes (see `geduAssignmentSummary` below).
   *
   * Its audit partner `report_emailed_by` is deliberately **not** on the wire.
   * Nothing renders who pressed the button — the card's author chip is
   * `updated_by_first_name` above — so the column stays in the database.
   */
  report_emailed_at: z.string().nullable(),
  /**
   * The session's photos, oldest first — ordered `(created_at, id)` by the RPC,
   * which is the display order on every surface. An empty array when there are
   * none, never a missing key or a null, so the gallery has one shape to
   * handle.
   *
   * **This key was added to the gedu document in place**, and could be, because
   * the schemas in this file are tolerant of unknown keys: the app still
   * deployed during a release window ignores a key it does not know. The family
   * document's schema is `.strict()` at every level, so the same widening there
   * needed a versioned RPC instead.
   */
  images: z.array(sessionImageSummary),
  attendance: z.record(z.string(), attendanceStatus),
});

/**
 * One cancelled session on a group, as the staff documents carry it.
 *
 * Only dates the schedule still projects travel: a cancellation left behind by
 * a weekday move is inert and is never surfaced on its own. A cancelled date
 * never also has a stored session row — cancelling refuses a date with one, and
 * no row is materialized on a cancelled date.
 *
 * **The last four keys are admin-only**, keyed to the caller exactly as a
 * substitution reason is: they are JSON null for a gedu, who learns that the
 * session is off and nothing about why. The admin product document always
 * fills them.
 */
export const sessionCancellation = z.object({
  /** Product-local calendar date, `YYYY-MM-DD`. */
  session_date: z.string(),
  reason: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  cancelled_by: z.string().nullable(),
  cancelled_by_first_name: z.string().nullable(),
});

export type SessionCancellation = z.infer<typeof sessionCancellation>;

/**
 * SQLSTATE raised by every session write (notes, attendance, adding or
 * removing a photo, the report mail's claim, a substitution request or an
 * admin-set sub) aimed at a cancelled session — including one whose record was
 * kept when it was cancelled.
 */
export const SESSION_CANCELLED_SQLSTATE = "P0026";

/** The site, on in-person and hybrid products. `null` on an online one. */
export const geduFeedSite = z.object({
  location_id: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  public_note: z.string().nullable(),
  gedu_note: z.string().nullable(),
});

/** A gedu holding a trainee seat on a group, as the workspace documents name them. */
export const groupTrainee = z.object({
  id: z.string(),
  first_name: z.string(),
});

/**
 * Everything the group workspace renders for one group.
 *
 * The planned sessions arrive already expanded, from the database's one
 * expansion of the plan; the merge of stored rows and cancellations over them
 * happens on the client.
 */
export const geduGroupFeed = z.object({
  product: z.object({
    id: z.string(),
    product_type: z.enum(Constants.public.Enums.product_type),
    /**
     * Whether the product is low-commitment, which decides who a session
     * ahead names on its card — `src/components/session-feed/CLAUDE.md`.
     */
    billing_mode: z.enum(Constants.public.Enums.billing_mode),
    timezone: z.string(),
    start_date: z.string(),
    end_date: z.string().nullable(),
    delivery_mode: z.enum(Constants.public.Enums.delivery_mode),
    /** How the sessions are joined — `src/lib/products/voice-room.ts`. */
    ...voiceRoomWireFields,
    /** Gedu/admin-only lesson material. Never rendered to a family. */
    material_url: z.string().nullable(),
    /**
     * Does this product contractually require a creation from every
     * member? Staff-facing only — no family document carries it, and a family
     * sees nothing different on a flagged product.
     *
     * It is on this shell because the fourth completeness condition is derived
     * **client-side**, from this flag, the schedule and the roster's
     * `creations`: no document carries an "owed" field, so without the flag on
     * the wire there is no way to ask the question at all.
     */
    requires_gamer_creations: z.boolean(),
    translations: z.array(productTranslationSummary),
    schedule_slots: z.array(scheduleSlotSummary).nonempty(SAVED_PRODUCT_SLOTS).readonly(),
  }),
  group: z.object({
    id: z.string(),
    name: z.string().nullable(),
    fallback_ordinal: groupFallbackOrdinal,
    public_note: z.string().nullable(),
    gedu_note: z.string().nullable(),
  }),
  site: geduFeedSite.nullable(),
  /** The members of the group now. */
  roster: z.array(geduFeedRosterEntry),
  /**
   * Every placement period the group has had — who each session's register is
   * for, including members who have since left or moved.
   */
  placements: z.array(groupPlacementEntry),
  sessions: z.array(geduFeedSession),
  /**
   * Every assignment period the group has had, ended ones included, with its
   * role and bounds — the first of the two inputs the staffing derivation
   * takes, which places each session in the period containing its start. It is
   * on the document rather than derived from anything else here because nothing
   * else on the workspace knows who teaches the group: the roster is the
   * children. Not a list of who is on the group now.
   */
  gedus: z.array(sessionStaffPeriod),
  /**
   * Every **non-withdrawn** substitution request on the group, unbounded and in no
   * particular date order — exactly as this document already returns every
   * stored session row. A withdrawn request changes nothing about who is
   * expected, so it is the one status that does not travel.
   *
   * The client merges these onto its entries by date; a projected date with no
   * session row carries its requests like any other, which is why the list is
   * the group's rather than one date's. The admin-only fields inside each
   * element are keyed to the caller — this document is served to an admin too —
   * and that rule lives with the element's own schema.
   */
  substitutions: z.array(substitutionRequestDocument),
  /**
   * The group's cancelled sessions the schedule still projects, newest first.
   * The client lays these over its projected entries by date; the admin-only
   * fields inside each element are keyed to the caller, as above.
   */
  cancellations: z.array(sessionCancellation),
  /**
   * The gedus holding a **trainee seat** on this group, in the order they were added — chipped
   * in the workspace among the group's own gedus, marked Trainee. A trainee is
   * on no other list here.
   *
   * Required, like the workspace prop it feeds: the RPC always sends it, `[]`
   * for none, and a document without it would draw a group with its trainees
   * silently missing.
   */
  trainees: z.array(groupTrainee),
  /**
   * The product's planned sessions from its start date to its horizon — the
   * end date of a dated product; on an open-ended one, the eighth session that
   * has not ended and that the group has not cancelled — soonest first. Plain plan rows: `cancelled` is always `false` here,
   * and the cancellations above are laid over them by date.
   */
  planned_sessions: plannedSessionRows,
  /**
   * The holiday breaks over the plan's span, each with the sessions it
   * withdrew from the plan above. A holiday date carries its break and
   * nothing else: no stored session and no cancellation lands on one.
   */
  holiday_breaks: holidayBreakRows,
  /**
   * The run's last session this group has not cancelled, product-local
   * `YYYY-MM-DD`; null on an open-ended product, which has none.
   */
  final_session_date: z.string().nullable(),
  /**
   * What the reader's **temporary seat** reaches, or `null` where they hold the
   * group outright — an admin, or a gedu with a current period on it — and may
   * write and send every session.
   *
   * A substitute and a gedu taken off the group reach this document through
   * the same temporary arm, and the database answers for both:
   * `writes_every_session` is whether a live substitution lets them write any
   * session of the group, and `session_dates` are the product-local dates they
   * hold it for — the ones they substitute and the ones their ended assignment
   * still holds. Only those are theirs to send.
   *
   * The voice room admits less: `voice_dates` are the substitution dates alone,
   * because an ended assignment is in no room, and `teaches_product` is whether
   * the reader holds a current period on any group of the product, which
   * admits them to every room of it — this group's on every date included. The
   * window behind the dates is the database's; nothing here derives one.
   */
  viewer_temporary_seat: z
    .object({
      writes_every_session: z.boolean(),
      session_dates: z.array(z.string()),
      voice_dates: z.array(z.string()),
      teaches_product: z.boolean(),
    })
    .nullable(),
});

export type GeduGroupFeed = z.infer<typeof geduGroupFeed>;
export type ViewerTemporarySeatDocument = NonNullable<
  GeduGroupFeed["viewer_temporary_seat"]
>;
export type GeduFeedSession = z.infer<typeof geduFeedSession>;
export type GeduFeedRosterEntry = z.infer<typeof geduFeedRosterEntry>;
export type GeduFeedSite = z.infer<typeof geduFeedSite>;
export type GroupTrainee = z.infer<typeof groupTrainee>;

/**
 * One roster row as a **trainee** reads it — the redacted twin of
 * {@link geduFeedRosterEntry}, served by both trainee reads.
 *
 * What is missing is missing from the type, not nulled: no contact address of
 * any kind, an `age` in place of the birth year and month, and `has_note` — whether a
 * staff note exists — in place of the note and its editor. `creations` is
 * always `[]`, because a gamer sees only their own and a trainee sees what a
 * gamer on the group sees. A consumer therefore cannot render a parent's
 * address or a note's text from this row by accident: there is no field to
 * read it from.
 */
export const traineeRosterEntry = z.object({
  participant_id: z.string(),
  first_name: z.string(),
  seat_started_at: z.string(),
  placed_at: z.string(),
  /**
   * Whole years on the product's own calendar day, a year older from the 1st
   * of the birth month; null on an adult seat, which has no birth on file.
   */
  age: z.number().nullable(),
  gender: z.enum(Constants.public.Enums.gender_type).nullable(),
  minecraft_username: z.string().nullable(),
  minecraft_uuid: z.string().nullable(),
  roblox_username: z.string().nullable(),
  roblox_user_id: z.number().nullable(),
  has_note: z.boolean(),
  creations: gamerCreationList,
  ...rosterPauseFields,
});

export type TraineeRosterEntry = z.infer<typeof traineeRosterEntry>;

/**
 * A trainee feed's roster row: {@link traineeRosterEntry} with the member's
 * seat's `pauses`, in the shape a placement carries them
 * ({@link groupPlacementPause}). The feed carries no placement history, so
 * the trainee's registers are built from the members now, and their pauses are
 * what leaves a paused member off a session.
 */
export const traineeFeedRosterEntry = traineeRosterEntry.extend({
  pauses: z.array(groupPlacementPause),
});

/**
 * One stored session as a trainee reads it: the family-facing record and who
 * last touched it, with the staff note absent and an empty register — a gamer
 * sees only their own mark.
 */
export const traineeFeedSession = z.object({
  id: z.string(),
  session_date: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  report: z.string().nullable(),
  report_emailed_at: z.string().nullable(),
  updated_by: z.string().nullable(),
  updated_by_first_name: z.string().nullable(),
  images: z.array(sessionImageSummary),
  attendance: z.record(z.string(), attendanceStatus),
});

export type TraineeFeedSession = z.infer<typeof traineeFeedSession>;

/**
 * `get_trainee_group_feed` — the trainee's workspace document for their own
 * group: {@link geduGroupFeed}'s keys, with every staff-only field absent from
 * the wire and from this type.
 *
 * The group and the site carry their public notes only; the roster and the
 * sessions are the redacted twins above. `substitutions` is always empty — a
 * trainee is nobody's substitute and nobody's absence is theirs to know — so it
 * is not carried here at all, and the cancellations arrive with their admin
 * detail null, exactly as a gedu's do.
 */
export const traineeGroupFeed = z.object({
  product: geduGroupFeed.shape.product,
  group: z.object({
    id: z.string(),
    name: z.string().nullable(),
    fallback_ordinal: groupFallbackOrdinal,
    public_note: z.string().nullable(),
  }),
  site: z
    .object({
      location_id: z.string(),
      name: z.string(),
      address: z.string().nullable(),
      public_note: z.string().nullable(),
    })
    .nullable(),
  roster: z.array(traineeFeedRosterEntry),
  sessions: z.array(traineeFeedSession),
  gedus: z.array(sessionStaffPeriod),
  cancellations: z.array(sessionCancellation),
  trainees: z.array(groupTrainee),
  planned_sessions: geduGroupFeed.shape.planned_sessions,
  holiday_breaks: geduGroupFeed.shape.holiday_breaks,
  final_session_date: geduGroupFeed.shape.final_session_date,
});

export type TraineeGroupFeed = z.infer<typeof traineeGroupFeed>;

/**
 * One dashboard card's worth of assignment facts.
 *
 * `attention_count` is computed server-side against the same weekday
 * expansion the client uses, floored at `max(product start, epoch)`, and
 * counts a finished session until **all four** parts are in: everybody on the
 * session's register marked, a non-empty report written, that report emailed
 * to the families, and — on the run's FINAL session of a product with
 * `requires_gamer_creations` set — every member on THAT session's register who
 * is still in the group holding at least one creation. The dashboard
 * deliberately never fetches a feed to derive it — a page of cards would
 * otherwise be a page of history downloads.
 *
 * The register is one rule applied to both per-member parts: everybody whose
 * placement in the group overlaps the session, whether or not they are in the
 * group now. Growing a group therefore reopens neither the register of a
 * session that finished before the newcomer arrived nor the creations owed for
 * it, and a member who has since left stays on the registers they were placed
 * for. The report and the mail are unscoped — a session owes those whoever was
 * in the room.
 *
 * The fourth part fires on exactly one occurrence per run, and an open-ended
 * product (no `end_date`) has no final session, so it may be flagged and never
 * owes — documented behaviour, not an error.
 *
 * **A gedu owes only the sessions they were expected at**, whichever kind of
 * seat the row is: one inside an assignment period of theirs on the group, or
 * the one they substitute, and never a date they hold a non-withdrawn
 * substitution request on — they have said they cannot be there, whoever ends
 * up running it, while the request is still open, once it is substituted, and
 * for the second link of a sub-of-sub chain alike.
 *
 * **This derivation exists twice and the two must agree** — here in SQL for the
 * badge, and in TypeScript in the gedu feed's entry-state module for the card.
 * A change to either half is a change to both, in the same commit, or the badge
 * counts a session the card calls finished.
 */
export const geduAssignmentSummary = z.object({
  product_id: z.string(),
  group_id: z.string(),
  group_name: z.string().nullable(),
  group_fallback_ordinal: groupFallbackOrdinal,
  /**
   * Which kind of seat this row is. An `assignment` row is one per
   * standing assignment; a `substitution` row is
   * one per **unexpired substitution date** — substituted, the holder still certified,
   * the window not yet closed — so a sub gets a card from the moment the substitution
   * is theirs. The group's workspace opens later, 48 hours before the substituted
   * session, and a card that waited for it would hide the afternoon a sub had
   * agreed to take.
   *
   * The rollup keys on (product, group) rather than on product because of it: a
   * substitution's identity is (group, date), and one gedu may substitute on a sibling group
   * of a product they already teach.
   *
   * A `trainee` row is one per trainee seat, and its attention count is always
   * 0: what a session owes is the staff's work.
   *
   * An `ended_assignment` row is one per group the gedu was taken off and still
   * holds while a session of theirs on it is inside its substitute window; it
   * owes only those still-open sessions.
   */
  kind: z.enum(["assignment", "substitution", "trainee", "ended_assignment"]),
  /**
   * The date a `substitution` row is for; null on an `assignment` row.
   *
   * It is also what scopes the count beside it: a substitution owes exactly the one
   * date it substitutes for, which is the same four conditions applied to a set of one
   * occurrence rather than a second computation.
   */
  substitution_date: z.string().nullable(),
  /**
   * The register of the session the card's Join names — this group's next
   * session, or the date a substitution or an ended assignment is for — not a
   * count across the product. 0 when the row names no session.
   */
  group_participant_count: z.number(),
  /** The site name on in-person products; `null` when there is no building. */
  site_name: z.string().nullable(),
  attention_count: z.number(),
});

export const geduAssignmentSummaries = z.array(geduAssignmentSummary);

export type GeduAssignmentSummary = z.infer<typeof geduAssignmentSummary>;

/** What `set_group_session_notes` hands back — the row as it now stands. */
export const groupSessionNotesResult = z.object({
  id: z.string(),
  group_id: z.string(),
  session_date: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  report: z.string().nullable(),
  gedu_note: z.string().nullable(),
});

/**
 * What `record_attendance` hands back for one mark. A `null` status is the
 * revert-to-unmarked answer, and it means the row was deleted rather than
 * stored with an empty value.
 */
export const attendanceMarkResult = z.object({
  session_id: z.string(),
  participant_id: z.string(),
  status: attendanceStatus.nullable(),
});

/** What `set_group_notes` hands back. */
export const groupNotesResult = z.object({
  id: z.string(),
  public_note: z.string().nullable(),
  gedu_note: z.string().nullable(),
});

/**
 * What `set_site_notes` hands back.
 *
 * `address` is a **read-back, never an input.** The RPC does not accept an
 * address and never writes one — the site address belongs to the location
 * record and is an admin's to edit — so what comes back here is whatever was
 * already stored, echoed so a caller can see the current value without a second
 * round trip. It used to be a parameter, and that let a gedu's note save quietly
 * revert an admin's correction with a stale cached copy.
 */
export const siteNotesResult = z.object({
  location_id: z.string(),
  address: z.string().nullable(),
  public_note: z.string().nullable(),
  gedu_note: z.string().nullable(),
});

// ---------------------------------------------------------------------------
// Emailing a session report to the families
// ---------------------------------------------------------------------------

/**
 * The two SQLSTATEs `claim_group_session_report_email` refuses with, beside the
 * `42501` every gedu RPC raises when the caller does not teach the group.
 *
 * They are **codes rather than messages** because the route turns each into a
 * different answer, and a message is not a contract — a reworded `RAISE` would
 * silently reclassify a refusal. Both are in Postgres's application-defined
 * range and are declared here so the route matches a named value; the migration
 * that raises them names this file in return.
 */
export const SESSION_REPORT_NO_REPORT_SQLSTATE = "P0021";

/** @see SESSION_REPORT_NO_REPORT_SQLSTATE */
export const SESSION_REPORT_ALREADY_SENT_SQLSTATE = "P0022";

/**
 * What `claim_group_session_report_email` hands back once the send is claimed.
 *
 * The claim is the **first** write of the send, not a record of one: it stamps
 * the row and returns it, and only then does the route compose a single mail.
 * So the `report` here is what the route mails — read back from what the claim
 * committed rather than taken from the request — and `report_emailed_at` is the
 * timestamp a total failure would release the claim against.
 *
 * Non-nullable `report` is the deliberate tightening: the RPC refuses with
 * `SESSION_REPORT_NO_REPORT_SQLSTATE` when the report is empty after trimming,
 * so a row that got this far has one. A parse failure here would mean that
 * guard stopped holding, which is exactly the thing worth failing loudly over.
 */
export const sessionReportEmailClaim = z.object({
  id: z.string(),
  group_id: z.string(),
  session_date: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  report: z.string(),
  report_emailed_at: z.string(),
});

export type SessionReportEmailClaim = z.infer<typeof sessionReportEmailClaim>;

/**
 * Request body of `POST /api/gedu/sessions/email-report`.
 *
 * The session is named by (group, date) rather than by row id, exactly as every
 * other write on this surface names it: session rows are lazily materialized,
 * so the id is not something a caller reliably holds, while the pair is the
 * row's real identity and carries a unique constraint. Nothing else travels —
 * who to mail and what to say are both resolved server-side from the claim.
 */
export const emailSessionReportBody = z.object({
  groupId: z.string().uuid(),
  /**
   * The product-local calendar date, `YYYY-MM-DD`. A bare date with no zone and
   * no clock face: which instants it covers is the session row's business, and
   * re-anchoring it to anybody's timezone here would move it a day.
   */
  sessionDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "sessionDate must be a YYYY-MM-DD date"),
});

export type EmailSessionReportBody = z.infer<typeof emailSessionReportBody>;

/**
 * Response body of `POST /api/gedu/sessions/email-report` — the tally of one
 * fan-out, counted in **seats** on the session's register.
 *
 * `skipped` is a seat with no address to mail (neither a linked parent nor an
 * adult holding their own seat). It is counted rather than treated as a failure
 * because nothing went wrong with the send — there was nobody to send to — and
 * the staff copy is how that gap reaches a human.
 *
 * A `200` carrying `failed > 0` is a **partial** success and the claim stands:
 * the families who received the mail must not receive it twice. A fan-out where
 * every send failed is not this shape at all — it releases the claim and answers
 * an error, because nobody received anything and the gedu may retry.
 */
export const emailSessionReportResponse = z.object({
  sent: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});

export type EmailSessionReportResponse = z.infer<
  typeof emailSessionReportResponse
>;

// ---------------------------------------------------------------------------
// Session-report photos
// ---------------------------------------------------------------------------

/**
 * **How many photos one report may carry — the single point of control.**
 *
 * Nothing else in the system holds this number: the route passes it to the
 * insert RPC as a parameter, the RPC enforces it under the session row's lock,
 * and the editor hides its add affordance once a session holds this many. So
 * raising the cap is this one line and no migration. SQL keeps only a hard
 * sanity ceiling of 24, which exists so a buggy caller cannot ask for something
 * absurd — the two numbers are not derived from one another and are not meant
 * to be.
 */
export const SESSION_PHOTO_CAP = 5;

/**
 * The file input's `accept` list — and the reason the mainline iPhone path
 * needs no code at all.
 *
 * iOS Safari transcodes a photo-library pick to JPEG on its way through an
 * input whose accept list excludes HEIC, so naming only web formats here is
 * what makes an iPhone photo arrive decodable. Raw HEIC still comes in by the
 * side doors (a Files-app pick, a macOS drag-drop) and is refused by the
 * route's magic-byte check with copy the gedu can act on; there is deliberately
 * no decode shim.
 *
 * It is an `accept` attribute value, not a validation list. Nothing trusts it:
 * the browser re-encodes every pick to JPEG and the route verifies the bytes.
 */
export const SESSION_PHOTO_ACCEPT = "image/jpeg,image/png,image/webp";

/**
 * The longest edge the browser downscales to, and the JPEG quality it
 * re-encodes at. Passed explicitly into the normalization pass — that module
 * carries fallbacks so it can be exercised alone, but these are the values the
 * product uses and the place they are changed.
 */
export const SESSION_PHOTO_MAX_EDGE = 2048;

/** @see SESSION_PHOTO_MAX_EDGE */
export const SESSION_PHOTO_JPEG_QUALITY = 0.8;

/**
 * The SQLSTATE `add_group_session_image` refuses with when the session already
 * holds its cap, beside the `42501` every gedu RPC raises for a group the
 * caller does not teach.
 *
 * A code of its own because the UI answers it differently from every other
 * refusal — "remove one first", not "that did not work" — and because a
 * message is not a contract: a reworded `RAISE` must not be able to reclassify
 * it. Declared here so the route matches a named value; the migration that
 * raises it names this file in return.
 */
export const SESSION_PHOTO_CAP_REACHED_SQLSTATE = "P0023";

/**
 * **One vocabulary of refusals, wherever they arise.**
 *
 * A photo upload can fail in the browser (the decoder refuses a raw HEIC, a
 * canvas encode fails) or at the route (the bytes are not a JPEG, they are over
 * the cap, the session is full). The gedu does not care which side answered —
 * they care what to do next — so both halves travel as members of ONE union
 * that the UI resolves with `t()`. The two client codes are absorbed from the
 * normalization module rather than restated, so there is no second spelling of
 * `decodeFailed` to keep in step. **Removal answers from the same union**: the
 * strip that shows a photo is the strip that takes it away, so a refusal from
 * either direction has to reach one error slot.
 *
 * These are **keys, not copy**: nothing renders `err.message`, and a route's
 * own English is written for a log.
 *
 * - `decodeFailed` / `encodeFailed` — the browser pass, before any upload.
 * - `notJpeg` — the magic-byte check refused the bytes. The raw-HEIC door, and
 *   the one refusal whose copy tells the gedu to convert and try again.
 * - `tooLarge` — over the session photo purpose's byte cap in the image
 *   purpose registry.
 * - `badDimensions` — the claimed width/height are missing or past the
 *   platform's maximum edge.
 * - `capReached` — the session already holds {@link SESSION_PHOTO_CAP} photos.
 *   Reachable despite the editor hiding its add control, because two tabs can
 *   race and the RPC is what actually decides.
 * - `notAllowed` — not this caller's group, or not a role that may attach or
 *   remove.
 * - `removeFailed` — a REMOVAL did not complete. The photo is still on the card
 *   and the control beside it is the retry: this code is only ever answered
 *   while there is something left to retry against, which is the whole reason
 *   the delete route deletes the object before the row (see that route's
 *   docblock). Its copy says the photo was not removed and to try again — never
 *   that it was.
 * - `uploadFailed` — everything else on the ADD path: storage refused the
 *   object, the compensation ran, or the session date turned out not to be
 *   writable. One code because the gedu's next move is the same for all of
 *   them — try again.
 */
export const SESSION_PHOTO_ERROR_CODES = [
  ...NORMALIZE_IMAGE_ERROR_CODES,
  "notJpeg",
  "tooLarge",
  "badDimensions",
  "capReached",
  "notAllowed",
  "removeFailed",
  "uploadFailed",
] as const;

export type SessionPhotoErrorCode = (typeof SESSION_PHOTO_ERROR_CODES)[number];

/**
 * Narrow an error's `code` to the union above.
 *
 * A route's code arrives as an untyped string off the wire, and a UI that
 * looked it up blindly would render a missing translation key on the one path
 * where something already went wrong. Anything unrecognized falls back to
 * `uploadFailed` at the call site.
 */
export function isSessionPhotoErrorCode(
  value: unknown,
): value is SessionPhotoErrorCode {
  return (
    typeof value === "string" &&
    (SESSION_PHOTO_ERROR_CODES as readonly string[]).includes(value)
  );
}

/**
 * The non-file half of `POST /api/gedu/sessions/images`'s multipart form.
 *
 * The file travels beside these as a `File`; everything here arrives as a form
 * string, which is why the two numbers coerce. The session is named by (group,
 * date) rather than by row id, exactly as every other write on this surface
 * names it — session rows are lazily materialized, so the id is not something a
 * caller reliably holds, while the pair is the row's real identity.
 *
 * The dimensions are the CLIENT'S claim about the JPEG it just encoded, and
 * they are **an early plausibility refusal and nothing else** — what the row
 * stores is what the route's own `sharp` re-encode measured. They are still
 * sent, and still bounded here by the platform's maximum edge, because refusing an implausible claim before
 * any decode work happens is what gives the gedu the dimension copy rather than
 * a generic failure; a claim that passes this check and then decodes to
 * something else is refused just the same, by the route, against the measured
 * numbers.
 */
export const addSessionImageFields = z.object({
  groupId: z.string().uuid(),
  /** The product-local calendar date, `YYYY-MM-DD`. A bare date, no zone. */
  sessionDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "sessionDate must be a YYYY-MM-DD date"),
  width: z.coerce
    .number()
    .int()
    .positive()
    .max(MAX_IMAGE_EDGE),
  height: z.coerce
    .number()
    .int()
    .positive()
    .max(MAX_IMAGE_EDGE),
});

export type AddSessionImageFields = z.infer<typeof addSessionImageFields>;

/**
 * What the upload answers: the new row's id, and nothing else.
 *
 * The id is the whole of what the caller does not already know — it names the
 * object that was just stored, so the URL follows from it by helper. The width,
 * the height and the session are values the caller just sent.
 */
export const addSessionImageResponse = z.object({ id: z.string().uuid() });

export type AddSessionImageResponse = z.infer<typeof addSessionImageResponse>;

/**
 * The dynamic segment of `DELETE /api/gedu/sessions/images/[id]`.
 *
 * The photo id is the whole request: the RPC resolves the group from the row
 * itself, and that resolution is the authorization.
 */
export const deleteSessionImageParams = z.object({ id: z.string().uuid() });
