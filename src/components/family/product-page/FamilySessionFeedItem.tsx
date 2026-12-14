"use client";

import { Check, Minus, Pause, Radio } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  ATTENDANCE_TONE,
  SessionAttributionChip,
  SessionPhotoGallery,
  SessionReport,
  hasReport,
  type AttendanceMark,
  type SessionLabels,
} from "@/components/session-feed";
import { cn } from "@/lib/cn";
import type { SessionAudience } from "@/types";
import type { FamilyFutureSessionEntry, FamilyPastSessionEntry } from "./types";

interface FamilySessionFeedItemProps {
  /** A cancelled session never reaches a card — the feed draws it as a line. */
  entry: FamilyFutureSessionEntry | FamilyPastSessionEntry;
  labels: SessionLabels;
  /**
   * Whether this is the soonest session still ahead. Changes the tag's wording,
   * not its weight — every future session is tagged, because the boundary
   * between what has happened and what has not is the one thing a reader must
   * never have to work out from a date.
   */
  prominent: boolean;
  /**
   * Whether this session has started and not yet finished.
   *
   * Only a future entry can be one — a session in progress is still ahead of
   * the family in every sense that matters to them — and it swaps the tag's
   * wording for the one thing worth saying about it. "Next session" on a club
   * that is running right now is technically true and reads as a mistake.
   */
  live: boolean;
  /**
   * Whether to render the child's attendance mark at all.
   *
   * `false` on the gamer's own copy of this page. The mark is a parent-facing
   * signal — it exists so the adult paying for the club knows whether their
   * child turned up — and a child does not need their own page telling them
   * they were not there. It is the same data either way; who it is *for* is
   * what differs, so this is a rendering decision rather than a data one.
   */
  showAttendance: boolean;
  /**
   * Who is reading. A session inside a pause is tagged "Paused" for a parent,
   * who paused the club, and "Away" for the child, who has no payment context
   * and is simply not coming for a while.
   */
  audience: SessionAudience;
}

/**
 * One row of the family feed: the session's date, what the gedu wrote about it,
 * and — on the parent's copy — whether this child was there.
 *
 * It is the gedu row's read-only sibling and shares its grammar deliberately:
 * same card, same date line, same quiet dashed line for a session nobody wrote
 * up. One deliberate divergence: **reports render in full, never clamped.** The
 * gedu clamps because their feed is a work queue — attendance sheets and
 * editors that last month's prose must not bury. Here the reports *are* the
 * page, the reader edits nothing, and the chunked past reveal already bounds
 * how much lands at once — so a Read-more would only put a tap between a
 * family and the thing they came to read. What it also does not share is
 * everything that made the gedu's row a workspace — no editor, no completeness
 * ladder, no warning-toned "owed" state, no roster. Those are staff workflow, and a
 * family reading warnings about paperwork they cannot do anything about
 * would be reading the platform's problems rather than their child's club.
 *
 * **A past session with nothing on it renders as a quiet line, not a card.** No
 * report, no photos and no mark means there is genuinely nothing to say about
 * that evening; a full card holding one apologetic sentence would give an
 * absence of paperwork the same weight on the page as an actual write-up. The
 * corollary is the same rule read forwards: **a session with photos and no
 * write-up is a card**, because pictures of what the group built are something
 * to show. The chip is untouched by that — signing needs prose to sign.
 *
 * **A card with a write-up on it is signed**, with the chip straddling its
 * bottom-right corner — and it is signed identically for a parent and for the
 * child. Attendance is the parent-only signal on this row because it is a fact
 * about the child that the adult paying for the club needs; who wrote the
 * write-up is a fact about the write-up, and a child reading their own club's
 * page has the same reason to know whose voice it is.
 */
export function FamilySessionFeedItem({
  entry,
  labels,
  prominent,
  live,
  showAttendance,
  audience,
}: FamilySessionFeedItemProps) {
  const t = useTranslations("familyProduct");
  const b = useTranslations("sessionBadge");

  const attendance =
    entry.kind === "past" && showAttendance ? entry.attendance : null;
  // The shared trimmed test, which the feed's own quiet-row check also calls:
  // a report of whitespace is no report, and must fall through to the quiet
  // dashed line rather than rendering a full card around an empty body.
  const written = hasReport(entry.report);
  const photos = entry.images;

  // Nothing written, nothing photographed, and nothing to say about who was
  // there — the one row that is not a card. It still carries its date, because
  // the session did happen and a family scrolling the term should see the week
  // is not missing.
  //
  // **Photos alone are enough to earn a card**, and that is the rule the quiet
  // line is scoped by rather than an exception to it: the dashed row is for a
  // session with genuinely nothing to show, and five pictures of what the group
  // built is something to show. The attribution chip is unmoved by this — it
  // still needs a write-up to sign, so a photos-only card is an unsigned one.
  if (
    entry.kind === "past" &&
    !written &&
    photos.length === 0 &&
    attendance === null
  ) {
    return (
      <div className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="flex items-center gap-2 tabular-nums">
            <span>{labels.date}</span>
            <span className="opacity-70">{labels.timeRange}</span>
          </span>
          <span>{t("noWriteUp")}</span>
        </div>
      </div>
    );
  }

  // Signed only where there is something to sign. Both halves have to hold: a
  // card with no write-up has nothing to attribute, and a row nothing has
  // stamped (or whose editor's profile has gone) has nobody to name.
  const editor = written ? entry.lastEditedBy : null;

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
        // the chip's height or its `-bottom-*` offset ever moves. The gedu row
        // reserves the same space from the same numbers.
        editor !== null && "pb-8 sm:pb-8",
      )}
    >
      {/* The header row is date on the left and one status on the right, and
          which status it is follows the side of the present the entry is on: a
          tag ahead of now, an attendance mark behind it. They can never both
          be there, so the row never has to reserve space for the other one. */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-tight">{labels.date}</p>
          <p className="text-xs tabular-nums text-muted-foreground">
            {labels.timeRange}
            {labels.timeZoneAbbrev !== null && (
              <span className="ml-1.5">{labels.timeZoneAbbrev}</span>
            )}
          </p>
        </div>

        {/* A session the child is paused for keeps its place in the list
            with a quiet tag in the status slot, and no Live or Next: it is
            not one they come to. Whatever is written on it still shows. */}
        {entry.kind === "future" && entry.paused && (
          <Badge
            variant="outline"
            className="shrink-0 gap-1 text-[10px] uppercase tracking-wide text-muted-foreground"
          >
            <Pause className="h-3 w-3" aria-hidden />
            {b(audience === "gamer" ? "away" : "paused")}
          </Badge>
        )}

        {entry.kind === "future" && !entry.paused && (
          // FUTURE FEED ROW — not permanently read-only.
          //
          // A parent-facing **planned absence** ("she has a dentist
          // appointment, she'll miss the 14th") is a designed-for feature that
          // is expected to land on exactly this row: it is the only place in
          // the product where a family is already looking at a specific future
          // occurrence of their own child's club. Nothing is built for it here
          // and no space is held for it — but whoever adds it should know this
          // row was written expecting them, and that its right-hand slot is
          // where the affordance is meant to go.
          // A running session is marked by its own glyph rather than by a
          // ground behind the word: the tag is one label in one blue either
          // way, and the broadcast dot is what says it is happening now.
          <Badge
            variant="outline"
            className="shrink-0 gap-1 text-[10px] uppercase tracking-wide text-info"
          >
            {live && <Radio className="h-3 w-3" aria-hidden />}
            {live
              ? b("live")
              : prominent
                ? b("nextSession")
                : b("upcoming")}
          </Badge>
        )}

        {attendance !== null && <AttendanceMarkChip mark={attendance} />}
      </div>

      {/* The write-up and the pictures of it are one block, because they are
          one thing: what the gedu sent home about this session. The padding
          lives on the block rather than on the report, so a card carrying only
          photos sits the same distance below its date line as a card carrying
          only prose — and a card with neither draws nothing at all, holding no
          space open for content that is not coming. */}
      {(written || photos.length > 0) && (
        <div className="space-y-3 pt-3">
          {written && (
            <SessionReport markdown={entry.report ?? ""} clamped={false} />
          )}
          {/* Every box is arithmetic from the stored dimensions, so the row is
              the right shape in the server's HTML and nothing under it moves as
              the JPEGs decode. */}
          <SessionPhotoGallery photos={photos} />
        </div>
      )}
    </Card>
  );

  // The wrapper gives the chip a positioning context of **exactly one card**,
  // so its offsets resolve against this row rather than against whatever
  // ancestor happens to be positioned. It is **unconditional** — every carded
  // entry gets it, signed or not — so the card's subtree identity does not
  // change when the chip appears or disappears, and both feeds return the same
  // shape for a card. The row still renders exactly one element either way.
  return (
    <div className="relative">
      {card}
      {editor !== null && (
        <SessionAttributionChip id={editor.id} firstName={editor.firstName} />
      )}
    </div>
  );
}

/**
 * Whether this child was at this session — and the most carefully toned thing
 * on the page.
 *
 * **The tone is the shared one**, not a decision made here: "present" is a small
 * positive, "not present" is muted and neutral and never destructive, and the
 * reason lives with the token map along with what happens to it when a
 * `planned_absent` value lands. The glyph is this chip's own, because this set
 * has two states and the gedu's register has three — the dash is free here and
 * spoken for there.
 *
 * The *wording* still has to cover both kinds of absence at once, since the enum
 * cannot yet tell an arranged one from a no-show; that is the same constraint
 * the tone is chosen under, and it eases in the same change.
 *
 * **An unmarked session renders nothing at all**, which is why there is no third
 * branch here: the caller passes `null` and no chip exists. A gap in the gedu's
 * register is not a fact about a child, and a family shown "not marked" would
 * read it as one.
 */
function AttendanceMarkChip({ mark }: { mark: AttendanceMark }) {
  const t = useTranslations("familyProduct");
  const present = mark === "present";

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-xs font-medium",
        ATTENDANCE_TONE[mark].text,
      )}
    >
      {present ? (
        <Check className="h-3.5 w-3.5" aria-hidden />
      ) : (
        <Minus className="h-3.5 w-3.5" aria-hidden />
      )}
      {present ? t("attendancePresent") : t("attendanceNotPresent")}
    </span>
  );
}
