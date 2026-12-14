"use client";

import { useId, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Pencil, Radio } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { LockExplanation } from "@/components/ui/locked-control";
import { Markdown } from "@/components/ui/markdown";
import { WithheldText } from "@/components/ui/withheld-text";
import { isWithheld, type Withheld } from "@/lib/withheld";
import {
  SessionAttributionChip,
  SessionPhotoGallery,
  SessionReport,
  hasReport,
  type SessionLabels,
  type SessionPhoto,
} from "@/components/session-feed";
import { cn } from "@/lib/cn";
import { AttendanceSummary } from "./AttendanceSummary";
import { CollapsibleRegion } from "./CollapsibleRegion";
import {
  editorStateFromEntry,
  isEditableEntry,
  isLiveEntry,
  isPlannableEntry,
  planEditorStateFromEntry,
  type SessionCompleteness,
} from "./entry-state";
import type { SessionReportSendResult } from "./send-report";
import {
  SessionCreationsBlock,
  type SessionCreationsState,
} from "./SessionCreationsBlock";
import { SessionPhotoStrip } from "./SessionPhotoStrip";
import type { SessionPhotoEditing } from "./staged-photos";
import { SessionPlanEditor } from "./SessionPlanEditor";
import { SessionRecordEditor } from "./SessionRecordEditor";
import { SessionReportSend } from "./SessionReportSend";
import { SessionStaffingRegion } from "./SessionStaffingRegion";
import { SessionSubstitutionMenu } from "./SessionSubstitutionMenu";
import type { SessionSubstitutionRequestDraft } from "./SessionSubstitutionRequestDialog";
import { StaffNoteBlock } from "./StaffNoteBlock";
import type {
  AttendanceMarks,
  ExpectedAtSession,
  SessionEntryDraft,
  ScheduledSessionFeedEntry,
  SessionFeedGamer,
} from "./types";

interface SessionFeedItemProps {
  entry: ScheduledSessionFeedEntry;
  /** This session's register — who it was for, from the group's placements. */
  register: readonly SessionFeedGamer[];
  /** Who this card names before the session starts, or `null` once it has. */
  expected: ExpectedAtSession | null;
  labels: SessionLabels;
  /**
   * Whether this is the soonest session still ahead of us. It changes the
   * future tag's wording, not its weight — every future session is tagged.
   */
  prominent?: boolean;
  /**
   * The instant this card reads the clock at — **the same one the entries were
   * built from**, passed down rather than read from the provider here.
   *
   * It decides three things that must never disagree: whether the session is
   * live (the tag), and which of the two editors opens (a live entry takes the
   * record editor, because the register is open from the session's start — the
   * roll-call case).
   *
   * **Threading it is what makes the workspace's editor freeze work.** That
   * page stops the feed's clock while an editor is open so no entry can be
   * reclassified under somebody typing into it; a component that called the
   * ticking clock itself would step straight around that freeze and swap the
   * mounted editor mid-edit, destroying the draft. One instant for the entries
   * and for liveness, or the two come apart.
   */
  now: Date;
  /**
   * Whether this entry's report may be clamped. The feed passes `false` for the
   * most recent past session, whose write-up is what the weekly loop came to
   * read.
   */
  clampReport?: boolean;
  /**
   * What this entry's header says about itself, or `null` when it says nothing.
   * Computed by the feed and handed down: the timeline marker beside this card
   * needs the same answer, and walking the roster twice per row to reach it is a
   * cost a fifty-week feed pays fifty times over.
   */
  completeness: SessionCompleteness | null;
  /** Whether this entry is the one currently expanded into an editor. */
  editing: boolean;
  /**
   * Whether this entry's editor is mid-save. Owned by the feed, because the
   * feed is what runs the save and what closes the editor once it lands.
   */
  committing: boolean;
  /** Why this entry's last save was refused, or `null`. */
  saveError: string | null;
  /**
   * When this session's report was emailed to the families, formatted in the
   * viewer's zone — `null` until it has been.
   *
   * Formatted by the feed rather than here, alongside every other clock face on
   * the card, so one place owns the viewer's zone and this component keeps
   * taking its dates as strings.
   */
  sentAtLabel: string | null;
  /** Whether this entry's send is in flight. Owned by the feed, like the save. */
  sending: boolean;
  /** The counts the last send answered with — a receipt, not the record. */
  sendResult: SessionReportSendResult | null;
  /** Why this entry's last send was refused, or `null`. */
  sendError: string | null;
  /** Email this session's report to the families. */
  onSendReport: () => void;
  /**
   * The explanations for the writes this surface handed in **locked**, or
   * `null` for each one it handed in as a function. A locked write keeps its
   * control on the card — the editor still opens and still takes typing — and
   * the control explains itself instead of acting.
   */
  saveLock: LockExplanation | null;
  sendLock: LockExplanation | null;
  photoLock: LockExplanation | null;
  /**
   * The "I can't make this session" row, locked. Shown on every future card,
   * because a reader who holds no seat on the session is never "expected" and
   * the row would otherwise never appear — and the point of a lock is that it
   * does.
   */
  substitutionLock: LockExplanation | null;
  /**
   * This entry's staged photo edit, and the controls that change it.
   *
   * **It belongs to the feed, not to this card**, for the same reason the save
   * itself does: a Save that half-lands has to leave behind exactly what still
   * needs doing, and only the component that awaits the save knows what that
   * is. The card renders it and edits it; it never commits it.
   */
  photoEditing: SessionPhotoEditing;
  /**
   * Who on the register may be photographed, or `null` on a product that does not
   * ask the question. Handed straight to the photo block on whichever editor
   * this card opens; the card itself has no other use for it.
   */
  photoConsents: ReadonlyMap<string, boolean> | null;
  /**
   * What this session owes in creations, or `null` — which is every entry but
   * one, on every product but a flagged one.
   *
   * Only a flagged run's **final** session is ever handed this, and the feed is
   * what decides that: it holds the obligation, so a card never has to work out
   * whether it is the last one. Its `owed` half is read off the same derivation
   * as the header's needs-attention line, which is why the two can never
   * disagree.
   */
  creations: SessionCreationsState | null;
  /**
   * Hand the Edit button up to the feed as it mounts.
   *
   * The feed is what shuts this editor — on cancel, and on a save that has
   * landed — so the feed is also what has to put focus back on the control that
   * opened it. Cancel and Save live *inside* the region that goes `inert` the
   * moment it shuts, so the focused element stops being focusable in the same
   * frame and the browser drops focus to the document body; a keyboard user who
   * saved would land at the top of the page and have to tab back through the
   * whole feed.
   */
  registerEditButton: (node: HTMLButtonElement | null) => void;
  /**
   * File "I can't make this session" for **this** session — bound to the entry
   * by the feed, so the card never has to turn its own id back into the (group,
   * date) pair a substitution request is keyed by.
   *
   * Absent on a surface that is not a gedu looking at their own session, which
   * is what withholds the action; see the staffing region's own note on why the
   * surface decides by what it supplies.
   */
  onRequestSubstitution?: (draft: SessionSubstitutionRequestDraft) => void | Promise<void>;
  /** Take the viewer's own open request back. Awaited, like the save. */
  onWithdrawSubstitutionRequest?: (requestId: string) => void | Promise<void>;
  /**
   * This surface's own overflow menu for this entry, or nothing.
   *
   * **One slot, in the header's trailing cluster, for whoever is looking.** A
   * gedu's card fills it from `onRequestSubstitution` below; an admin's is
   * handed this node, which draws the same `⋯` over the office's actions and
   * renders its flows behind it. The two are mutually exclusive — a surface
   * supplies one or the other — so the cluster never holds two menus, and an
   * admin's card is exactly the gedu's card with different rows in it
   * *(owner, 2026-09)*.
   */
  sessionMenu?: ReactNode;
  /** Open this entry's editor (or close it if it is already open). */
  onToggleEdit: () => void;
  onCancelEdit: () => void;
  onSave: (draft: SessionEntryDraft) => void;
}

/**
 * One row of the feed: the session's date and state, what was recorded about
 * it, and — for everything that can still be written up or planned — the editor
 * that expands in place beneath it.
 *
 * The header carries the date and every control, and it is the one part that
 * never moves: the display body and the editor are two sibling collapsing
 * regions *below* it, so opening the editor grows the card downward instead of
 * sliding the button that was just clicked out from under the cursor.
 *
 * **Neither direction animates.** Opening is instant because closing has to be
 * — the close is chased by a scroll correction that holds the card *below* this
 * one still, and a correction cannot chase a running transition — and a swap
 * that animated one way and snapped the other would read as a bug rather than
 * as a decision.
 *
 * **The body reads in the order the work is done: attendance, then the report,
 * then the gedu note.** Attendance and the report are both owed, but attendance
 * is the one whose state cannot be read off the body — a missing report is
 * visibly missing, whereas "5 of 8 marked" has to be counted for you — so it is
 * the first line under the date rather than something found by scrolling past a
 * write-up. The editor takes the same order, which means the collapsed card and
 * the open one say the same things in the same sequence.
 *
 * **One edit affordance, everywhere.** Every editable entry — past or future,
 * written up or not — opens through the same icon-and-text Edit button in the
 * same corner. A card whose whole header was the click target taught a
 * different gesture for one state, which is exactly the state a gedu meets
 * least often and would have to relearn each time.
 *
 * **Who is running the session is its own region, under the header and outside
 * both collapsing ones.** It carries the staffing line on a date with something
 * outstanding, the viewer's own "I can't make this session" or the status of
 * the absence they already filed, and the slot a shell with more power than a
 * gedu puts its staffing editor in. It draws nothing on an ordinary card, which
 * is nearly all of them — see the region's own note for why the line is
 * withheld on a date with no request on it.
 *
 * **A past session says one of two things, or nothing.** An owed session missing
 * either half — a register that is not finished, a report that was never written
 * — is an alert icon and label on an otherwise ordinary card. It used to wear a
 * tinted background too, which made the feed's most common transient state look
 * like a failure and painted half the page in the warning tone for a gedu catching up after
 * half term. Both halves present is the one state that earns a mark of its own,
 * a green check, because it is what the gedu is aiming at and nothing else on the
 * card can tell them they have arrived. Everything else is silent: a future
 * session, a pre-epoch gap, a session still running, an unfinished session
 * nobody is owed one for.
 *
 * **A past session's write-up carries the one action on this card that leaves
 * the platform.** Under the report, and only there, sits the button that emails
 * it to the families of the children marked present — the same button before, during and after the
 * send, saying when it went once it has gone. It is under the report rather
 * than up in the header with Edit because it is about the report: it sends
 * that text, to those families, and a control in the corner would have been
 * one more thing in the row that already carries the state and the editor.
 *
 * **One card of a flagged run carries a fourth obligation, and it carries the
 * means to discharge it.** The final session's card draws the creations block
 * under its register, in the collapsed state and in the open editor alike, so a
 * gedu who opens the session to fix what it is flagged for finds out who it is
 * waiting on and gets to that member's dialog from there. It lists the members
 * the session owes a creation from — those its register marks present — so it
 * appears as the register fills, neutral while the session runs and
 * warning-toned once it has ended owing something.
 *
 * **The report counts as owed work, and that reverses an earlier call.** A
 * marked-off session with nothing written used to be deliberately silent, on the
 * argument that the report was optional and a badge would nag for work nobody
 * owed. The family surfaces render the report as the main thing a parent comes
 * to read, so a session without one is missing the half that faces outward — and
 * a card that says nothing about it is hiding the more visible of the two gaps.
 *
 * **A pre-epoch gap is a bare dashed line that still opens an editor.** It gets
 * no card and no alert, because nothing is owed for it and it must not compete
 * with the narrative around it — but *owed* and *editable* are different
 * questions, and a gedu who wants to write up a session from before the
 * platform started asking is welcome to. So the line carries the same Edit
 * affordance every other entry does, in a quieter weight, and expands into the
 * same record editor. The moment anything is saved on it, it stops being a gap
 * and renders as an ordinary past entry that owes nothing.
 *
 * **Every future session carries a tag, in the info tone.** The one running
 * right now says so, in the shared live copy the family feed also reads and in
 * a filled tone — a session in progress is the one thing on this feed worth
 * spotting from across the room. The next one says so by name, the rest say
 * "future session", and all of them are the same blue —
 * the boundary between what has happened and what has not is the one thing a
 * reader must never have to work out from a date. The tone is info rather than
 * the brand's act because the two signals in this feed sit inches apart
 * ("this is coming up" and "this owes you work") and act is close enough to
 * the warning tone that a column of cards read as one wash of attention. Info
 * separates on hue, so the two are told apart from across the room.
 *
 * **Which editor opens follows whether the session has STARTED, not which side
 * of the divider it sits on.** Anything begun takes the record editor
 * (attendance + notes), including the session in progress — which is a `future`
 * entry, because the kind flips at the *end*. That is the roll-call case: a gedu
 * marks the register and writes the report while the club is running, and the
 * affordance has to be on the card in front of them. Only a session that has not
 * started yet gets the notes-only editor, because attendance is a record of
 * something happening. No entry ever offers both, and neither carries a Join —
 * rooms are joined from the group surfaces, never from a session card.
 *
 * **Closing the editor hands focus back to the Edit button, and the feed does
 * it.** The reason it is not done here is that this component no longer decides
 * when the editor shuts: a save closes it only once the write has landed, which
 * only the feed knows about. So the button is handed upward as it mounts and
 * the feed restores focus on both closing paths. Why it has to be restored at
 * all is above, on `registerEditButton`.
 */
export function SessionFeedItem({
  entry,
  register,
  expected,
  labels,
  prominent = false,
  now,
  clampReport = true,
  completeness,
  editing,
  committing,
  saveError,
  sentAtLabel,
  sending,
  sendResult,
  sendError,
  onSendReport,
  saveLock,
  sendLock,
  photoLock,
  substitutionLock,
  photoEditing,
  photoConsents,
  creations,
  registerEditButton,
  onRequestSubstitution,
  onWithdrawSubstitutionRequest,
  sessionMenu = null,
  onToggleEdit,
  onCancelEdit,
  onSave,
}: SessionFeedItemProps) {
  const t = useTranslations("gedu.sessionFeed");
  const b = useTranslations("sessionBadge");
  // All three off the one instant handed down, through the module that owns the
  // rule — so the card cannot drift from the predicates the tests aim at, and
  // the two editors stay exact complements (exactly one ever opens).
  const live = isLiveEntry(entry, now);
  // Whether this session is the viewer's to write at all — false only for a
  // reader on a temporary seat, on a date the seat does not reach. Neither
  // editor opens then, and the card carries no Edit: the database would refuse
  // the save.
  const writable = entry.staffing.viewerMayWrite;
  const recordable = writable && isEditableEntry(entry, now);
  const plannable = writable && isPlannableEntry(entry, now);
  const editorId = useId();

  /**
   * This session's photos, or an empty run.
   *
   * A pre-epoch gap has no field for them and can have none — a photo needs a
   * stored row, and a gap is the absence of one — so the two carded kinds
   * answer and the third answers with nothing.
   */
  const photos: readonly SessionPhoto[] =
    entry.kind === "no_record" ? [] : entry.images;

  /**
   * The photo block, on **every** editor this card can open — the pre-epoch
   * row's and the future session's plan editor included.
   *
   * Two exclusions used to live here and both have gone, each for its own
   * reason. The no_record editor's was attach-on-pick: a photo committing the
   * moment it was picked would have materialized the session and turned the
   * quiet dashed row into a card mid-edit. Photos are draft scope now — a Save
   * carries text and photos together — so nothing mutates until the gedu
   * commits. It mattered in practice: on a group whose past sessions all predate
   * the record-keeping epoch, the exclusion left no photo affordance anywhere on
   * the page (owner-found).
   *
   * The **plan** editor's exclusion was the plan's own reasoning — photos
   * document what happened — and the owner has reversed it: a gedu who can write
   * notes about next Monday has no reason to be refused a picture of it. So one
   * block, one slot and one set of staged semantics on both sides of the
   * present; what still separates the two editors is the register, which a
   * session that has not started cannot take.
   */
  const photoStrip = (
    <SessionPhotoStrip
      open={editing}
      photos={photos}
      // Greyed with everything else while the card commits: what is staged here
      // is part of what this Save is carrying.
      disabled={committing}
      // The register travels with the answers rather than beside them: the
      // block draws one row per person on it and marks it from the map, so the
      // two are one datum and a card could not render either half alone.
      consent={
        photoConsents === null ? null : { roster: register, allowed: photoConsents }
      }
      lock={photoLock}
      {...photoEditing}
    />
  );

  /**
   * The creations block, or `null` on every card that is not a flagged run's
   * last one.
   *
   * **Built twice, in two states of one component**, because the card and the
   * open editor are two sibling regions and only one of them is on screen at a
   * time — exactly the arrangement the attendance summary and the attendance
   * roster already have. The editor's copy greys with the save; the card's has
   * no save to grey with. Building it here rather than in either place is what
   * keeps the two saying the same thing in the same slot, which is the rule the
   * whole card is arranged around.
   */
  const creationsBlock = (inEditor: boolean) =>
    creations === null ? null : (
      <SessionCreationsBlock
        members={creations.members}
        withCreations={creations.withCreations}
        owed={creations.owed}
        disabled={inEditor && committing}
        onOpenMember={creations.onOpenMember}
      />
    );

  /**
   * Who is running this one, and what this surface may do about it.
   *
   * **Outside both collapsing regions**, so it is on the card whether an editor
   * is open or not: staffing is a fact about the session rather than part of
   * anybody's draft, and nothing in it is committed by the editor's Save.
   */
  const staffingRegion = (
    <SessionStaffingRegion
      staffing={entry.staffing}
      onWithdrawSubstitutionRequest={onWithdrawSubstitutionRequest}
    />
  );

  /**
   * The filing action for this card, or `undefined` where there is none.
   *
   * Three conditions, and they are the same three the action has always
   * carried. The **kind** is the date test: filing is for a session dated today
   * or later in the product's zone, and a `future` entry is exactly that by
   * construction — the kind flips at the session's *end*, so a future entry has
   * not finished, and a session that has not finished cannot be dated before
   * today in the zone its own day is measured in. Asking the clock a second
   * time here would be a second answer free to disagree with the tag two inches
   * away. **Expected** is the derivation's own sentence: a gedu who has already
   * filed is no longer expected, which is what makes the menu and the status
   * block below mutually exclusive without either of them testing for the
   * other. And the **callback** is how a surface says whose card this is — the
   * admin shell supplies a staffing editor in that slot instead.
   */
  const fileSubstitution =
    entry.kind === "future" && entry.staffing.viewerIsExpected
      ? onRequestSubstitution
      : undefined;

  const recordEditor = recordable && (
    <CollapsibleRegion open={editing} instant id={editorId}>
      <SessionRecordEditor
        open={editing}
        entry={entry}
        register={register}
        initialState={editorStateFromEntry(entry)}
        committing={committing}
        error={saveError}
        photoStrip={photoStrip}
        creationsBlock={creationsBlock(true)}
        saveLock={saveLock}
        onCancel={onCancelEdit}
        onSave={onSave}
      />
    </CollapsibleRegion>
  );

  // Pre-epoch gaps aren't part of the story and aren't work — a single quiet
  // dashed line, deliberately not a card. The Edit affordance is on it anyway,
  // because nothing about the epoch says this session cannot be written up.
  if (entry.kind === "no_record") {
    return (
      <div className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <SessionDateLine labels={labels} muted />
          <div className="flex items-center gap-2">
            <span>{t("noRecordLabel")}</span>
            {recordable && (
              <Button
                ref={registerEditButton}
                type="button"
                variant="ghost"
                size="sm"
                onClick={onToggleEdit}
                aria-expanded={editing}
                aria-controls={editorId}
                // Shorter and quieter than the card's Edit button: this row is a
                // 2rem line, and a full-size control in it would make the muted
                // gaps the tallest rows in the feed.
                className="-my-1 h-6 gap-1 px-2 text-[11px]"
              >
                <Pencil className="h-3 w-3" aria-hidden />
                {t("edit")}
              </Button>
            )}
          </div>
        </div>
        {/* A pre-epoch gap carries the region like any other row, and on an
            ordinary one it draws nothing at all: the line renders only on a
            date with a request, and no gedu can file one on a date this far in
            the past. What it is here for is the admin path, which may record an
            off-platform substitution on any date the schedule projects. */}
        {staffingRegion}
        {recordEditor}
      </div>
    );
  }

  /**
   * Who to sign this card with, or `null` for no chip.
   *
   * Three conditions, and the last is this feed's own. There has to be a
   * write-up to attribute — the shared trimmed test, so a report of one newline
   * signs nothing — and somebody to name. And **the chip is withheld while this
   * entry's editor is open**: Cancel and Save sit in the bottom-right corner of
   * the expanded card, exactly where the chip hangs, and a chip floating over an
   * unsaved draft would be claiming authorship of text that is not stored yet.
   * It comes back when the editor closes, over whatever was actually saved.
   *
   * The pre-epoch dashed line never reaches here — it returns above — which is
   * the right answer twice over: it is a row rather than a card, and it has no
   * stored row behind it to have been edited by anybody.
   */
  const signedBy =
    !editing && hasReport(entry.report) ? entry.lastEditedBy : null;

  /**
   * The send row, under the report it is about — and only where both of its
   * conditions hold: the session has finished, and somebody has written it up.
   * A future or running session has nothing to send yet, and an unwritten one
   * has nothing to say; both render no row at all rather than a disabled
   * button, because a control that cannot be pressed on most of the feed is
   * noise on every card it appears on.
   *
   * Whether the report has *already* gone is not one of the conditions: the
   * same button stays on the card afterwards to say so, which is why the block
   * is gated on there being a report rather than on the send being available.
   */
  const reportSend =
    entry.kind === "past" &&
    hasReport(entry.report) &&
    // A session the viewer may not send keeps the row only to say it went.
    (entry.staffing.viewerMaySend || sentAtLabel !== null) ? (
      <SessionReportSend
        sentAtLabel={sentAtLabel}
        sending={sending}
        result={sendResult}
        error={sendError}
        lock={sendLock}
        onSend={onSendReport}
      />
    ) : null;

  const card = (
    <Card
      className={cn(
        "p-4 sm:p-5",
        // Room for the chip, derived from its geometry and not from taste: it
        // stands 30px tall plus a 2px ring and hangs 10px below the card, so
        // 22px of it rises above the card's bottom border — past a 16/20px pad
        // and over the last block of content. 32px at BOTH breakpoints (the
        // chip's size does not change with the viewport) leaves ~11px between
        // the content's bottom edge and the top of the chip. Re-derive this if
        // the chip's height or its `-bottom-*` offset ever moves.
        //
        // **Re-checked when photos landed, and it did not have to change.** The
        // gallery can now be the card's last block — a report with photos and no
        // gedu note ends on a row of thumbnails — but the reservation is derived
        // from the *chip's* geometry, not from what happens to be underneath it,
        // and the chip's size does not change. The ~11px it leaves clears a
        // thumbnail's bottom border exactly as it clears the staff-note box's.
        signedBy !== null && "pb-8 sm:pb-8",
      )}
    >
      {/* Wrapping, because the trailing cluster does not shrink: a badge, a
          completeness mark, Edit and the overflow menu together are wider than
          a 360px card leaves beside the date, and a row that cannot wrap would
          push the card past its own container instead. Nothing about the
          desktop arrangement changes — there is room there for all of it on one
          line. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SessionDateLine labels={labels} />
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {entry.kind === "future" && (
            // The live tag is the same shared `sessionBadge` copy the family
            // feed reads, marked by a broadcast dot rather than by a ground
            // behind the word: a session happening right now is the one thing
            // on this feed worth finding from across the room. "Next session"
            // on a club that is running would be technically true and read as
            // a mistake.
            <Badge
              variant="outline"
              className="gap-1 text-[10px] uppercase tracking-wide text-info"
            >
              {live && <Radio className="h-3 w-3" aria-hidden />}
              {live ? b("live") : prominent ? b("nextSession") : b("upcoming")}
            </Badge>
          )}
          {completeness === "needs_attention" && (
            <span className="flex items-center gap-1.5 text-xs font-medium text-warning">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
              {t("needsAttentionLabel")}
            </span>
          )}
          {completeness === "complete" && (
            <span className="flex items-center gap-1.5 text-xs font-medium text-success">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
              {t("completeLabel")}
            </span>
          )}
          {(recordable || plannable) && (
            <Button
              ref={registerEditButton}
              type="button"
              variant="ghost"
              size="sm"
              onClick={onToggleEdit}
              aria-expanded={editing}
              aria-controls={editorId}
              className="-my-1 gap-1.5"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
              {t("edit")}
            </Button>
          )}
          {/* Last in the trailing cluster, which is both the convention for an
              overflow menu and what the layout rule asks of a control only some
              cards carry: it grows the group leftward into the row's own slack
              and every mark before it holds its position. */}
          {fileSubstitution !== undefined && (
            <SessionSubstitutionMenu onRequestSubstitution={fileSubstitution} />
          )}
          {substitutionLock !== null && entry.kind === "future" && (
            <SessionSubstitutionMenu lock={substitutionLock} />
          )}
          {/* The other role's menu, in the very same place: a surface supplies
              this or the callback above, never both. */}
          {sessionMenu}
        </div>
      </div>

      {staffingRegion}

      <CollapsibleRegion open={!editing} instant>
        <SessionEntryBody
          entry={entry}
          register={register}
          expected={expected}
          live={live}
          clampReport={clampReport}
          reportAction={reportSend}
          creationsBlock={creationsBlock(false)}
        />
      </CollapsibleRegion>

      {recordEditor}

      {plannable && (
        <CollapsibleRegion open={editing} instant id={editorId}>
          <SessionPlanEditor
            open={editing}
            initialState={planEditorStateFromEntry(entry)}
            committing={committing}
            error={saveError}
            photoStrip={photoStrip}
            creationsBlock={creationsBlock(true)}
            staffNoteWithheld={isWithheld(entry.staffNote)}
            saveLock={saveLock}
            onCancel={onCancelEdit}
            onSave={onSave}
          />
        </CollapsibleRegion>
      )}
    </Card>
  );

  // The wrapper gives the chip a positioning context of **exactly one card**,
  // so its offsets resolve against this row rather than against whatever
  // ancestor happens to be positioned. It is **unconditional** — present on
  // every carded entry, signed or not — because it is what keeps the card's
  // subtree identity stable across state flips. It used to appear and vanish
  // with the chip, which meant toggling this entry's editor swapped the whole
  // card for a structurally different tree: React discarded the node mid-flush,
  // taking the Edit button the feed refocuses on close and the report's
  // Read-more state with it. The shell wraps the whole card — collapsible
  // regions and all — so the row still renders exactly one element either way.
  return (
    <div className="relative">
      {card}
      {signedBy !== null && (
        <SessionAttributionChip
          id={signedBy.id}
          firstName={signedBy.firstName}
        />
      )}
    </div>
  );
}

/** Date on top, the clock face (plus viewer zone abbrev) underneath. */
function SessionDateLine({
  labels,
  muted = false,
}: {
  labels: SessionLabels;
  muted?: boolean;
}) {
  if (muted) {
    return (
      <span className="flex items-center gap-2 tabular-nums">
        <span>{labels.date}</span>
        <span className="opacity-70">{labels.timeRange}</span>
      </span>
    );
  }
  return (
    <div className="min-w-0">
      <p className="text-sm font-semibold leading-tight">{labels.date}</p>
      <p className="text-xs tabular-nums text-muted-foreground">
        {labels.timeRange}
        {labels.timeZoneAbbrev !== null && (
          <span className="ml-1.5">{labels.timeZoneAbbrev}</span>
        )}
      </p>
    </div>
  );
}

function SessionEntryBody({
  entry,
  register,
  expected,
  live,
  clampReport,
  reportAction,
  creationsBlock,
}: {
  entry: ScheduledSessionFeedEntry;
  register: readonly SessionFeedGamer[];
  expected: ExpectedAtSession | null;
  /** Whether this is the session in progress — see the attendance note below. */
  live: boolean;
  clampReport: boolean;
  /**
   * What hangs under the report, or `null`. Today that is the send row on a
   * past session; a future one is handed nothing, because there is nothing to
   * send about a session that has not happened.
   */
  reportAction: ReactNode;
  /**
   * The creations block, in the same slot the open editor gives it — under the
   * register and above the report — so the collapsed card and the expanded one
   * say the same things in the same sequence. `null` on every card but a
   * flagged run's last.
   */
  creationsBlock: ReactNode;
}) {
  const t = useTranslations("gedu.sessionFeed");

  switch (entry.kind) {
    case "future": {
      // A withheld gedu note always draws its padlocked block, so the card is
      // never bare and the "no notes yet" line would be describing a card that
      // visibly has something on it.
      const hasNotes =
        hasText(entry.report) ||
        hasText(entry.staffNote) ||
        isWithheld(entry.staffNote);
      /*
       * **A live session shows its register; a session still ahead has no
       * marks to show**, only who is expected, above. Both are `future` entries
       * — the kind flips at the session's end — so the difference is the
       * clock, not the shape.
       *
       * The attendance line is conditional here rather than unconditional as it
       * is on a past entry, and each half of that is deliberate. On a session
       * that has not begun there is genuinely nothing to say: the register
       * cannot be opened before the start, so the map is empty and a "0 of 8
       * marked" line would be inventing a deficit out of a session nobody could
       * have marked yet. On the session in progress there very much is — a gedu
       * who marks six of eight and saves stays on a `future` entry (the save
       * must not move the card mid-roll-call), and if the line were suppressed
       * they would look at the card they just saved and see no trace of the
       * work. That is the bug this condition exists to prevent, and it is the
       * card a gedu spends the whole session looking at.
       *
       * Gated on *having marks* rather than on being live alone, so the moment
       * the session opens the card does not immediately grow a "0 of 8" scold
       * for a register nobody has had a chance to touch. The line appears with
       * the first mark and stays.
       *
       * The report renders bare either way, exactly as on a past entry — no
       * "Planned" heading over it. Written before the session and written after
       * it are the same field at two moments; labelling one made the feed claim
       * a distinction the model does not have.
       */
      const marks = entry.attendance;
      const showAttendance =
        live && register.some((gamer) => marks[gamer.id] !== undefined);
      return (
        <div className="space-y-3 pb-1 pt-3">
          {/* Before the start, who is expected takes the slot the register's
              chips take once it opens — the two never share a card. An empty
              list draws nothing, which is every paid card today. */}
          {expected !== null && <ExpectedChips expected={expected} />}
          {showAttendance && (
            <AttendanceSummary register={register} attendance={marks} />
          )}
          {creationsBlock}
          <WrittenFields entry={entry} clampReport={clampReport} />
          {/* A future session with nothing on it still needs a line, or the
              card is a bare date with no reason to exist on the page. It stays
              up alongside a live register too: "no notes yet" is still true
              then, and it is the standing reminder that the other owed half of
              the session has not been written. */}
          {!hasNotes && (
            <p className="text-sm text-muted-foreground">{t("noNotesYet")}</p>
          )}
        </div>
      );
    }

    case "past":
      // Attendance leads: it is the mandatory half, and its own headline ("3 of
      // 8 marked") says more about what this row still wants than a paragraph
      // of prose could. It is unconditional — a part-marked or wholly unmarked
      // sheet is exactly the case the gedu came back for.
      //
      // Report and attendance are otherwise independent: a session can carry a
      // full report and still owe its register, so the report renders either
      // way. `pb-1` is for the attendance disclosure's focus ring, since this
      // region clips its own overflow.
      return (
        <div className="space-y-3 pb-1 pt-3">
          <AttendanceSummary
            register={register}
            attendance={entry.attendance}
          />
          {creationsBlock}
          <WrittenFields
            entry={entry}
            clampReport={clampReport}
            reportAction={reportAction}
          />
        </div>
      );

    case "no_record":
      // Rendered as a bare line by the item shell — it never reaches here.
      return null;
  }
}

/**
 * Who a session ahead names, in the register's own chips: unmarked on a
 * low-commitment product, where it is everybody booked, and marked absent
 * where it is the few who have said they will not come.
 */
function ExpectedChips({ expected }: { expected: ExpectedAtSession }) {
  const t = useTranslations("gedu.sessionFeed");
  const notComing = expected.kind === "not_coming";
  return (
    <AttendanceSummary
      register={expected.gamers}
      attendance={
        notComing
          ? Object.fromEntries(
              expected.gamers.map((gamer) => [gamer.id, "absent" as const]),
            )
          : NO_MARKS
      }
      label={notComing ? t("notComingLegend") : t("bookedLegend")}
    />
  );
}

const NO_MARKS: AttendanceMarks = {};

/**
 * What an entry has to show for itself — the family-facing report, the photos
 * beside it, then the gedu-only note in its padlocked panel.
 *
 * One component for both sides of the present, because they render identically
 * on both: a note written on Sunday about Monday and one written on Tuesday
 * about Monday are the same field at two moments, and the display used to say so
 * twice in byte-identical markup. A future entry's "nothing written yet" line is
 * not here, because a past entry says the same thing a different way — the
 * missing report is one of the gaps its header is already alerting on, and a
 * second line in the body restating it would be the same nag twice.
 *
 * **The photos sit inside the report's own block, under the write-up and above
 * the Send.** They are content, like the text — the same shared gallery a family
 * reads them through — and they go out in the same mail that button sends, so a
 * gedu about to press it sees the whole of what is going. That also makes the
 * order identical to the open editor's, where the strip sits in exactly this
 * slot: the collapsed card and the expanded one say the same things in the same
 * sequence.
 *
 * The block renders for photos *without* a report, which is a state the model
 * genuinely has — a session photographed on the night and written up later. The
 * send row is still gated on there being a write-up to send, so nothing offers
 * to mail a report that does not exist.
 */
function WrittenFields({
  entry,
  clampReport,
  reportAction = null,
}: {
  entry: Extract<ScheduledSessionFeedEntry, { kind: "future" | "past" }>;
  clampReport: boolean;
  /** Rendered inside the report block, under the write-up itself. */
  reportAction?: ReactNode;
}) {
  const g = useTranslations("gedu.groupWorkspace");
  return (
    <>
      {(hasText(entry.report) || entry.images.length > 0) && (
        <div className="space-y-2">
          {hasText(entry.report) && (
            <SessionReport markdown={entry.report} clamped={clampReport} />
          )}
          {/* Draws nothing at all on an empty run, so no space is held open for
              photos a session may never have. */}
          <SessionPhotoGallery photos={entry.images} />
          {reportAction}
        </div>
      )}
      {/* Withheld, the block is drawn on every card whether or not a note
          was written: filler that appeared only where a note exists would
          tell the reader which sessions have one. */}
      {isWithheld(entry.staffNote) ? (
        <StaffNoteBlock>
          <WithheldText label={g("staffNoteWithheld")} lines={2} />
        </StaffNoteBlock>
      ) : (
        hasText(entry.staffNote) && (
          <StaffNoteBlock>
            <Markdown emphasis="quiet">{entry.staffNote}</Markdown>
          </StaffNoteBlock>
        )
      )}
    </>
  );
}

/** A nullable stored field that actually has something in it. */
function hasText(value: string | null | Withheld): value is string {
  return typeof value === "string" && value.length > 0;
}
