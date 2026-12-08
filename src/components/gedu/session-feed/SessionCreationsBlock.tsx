"use client";

import { AlertTriangle, Check, Eye, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/cn";
import { isOwedCreationOnEntry } from "./entry-state";
import type { ScheduledSessionFeedEntry, SessionFeedGamer } from "./types";

/**
 * What the run's **final session** still owes in creations, itemized per member,
 * on the session surface where the rest of that session's work is done.
 *
 * **It exists because a session cannot flag work a gedu has no way to provide
 * from where they were flagged** *(owner)*. The final card of a flagged run goes
 * warning-toned for a fourth reason nobody could see on it: a gedu opened the editor,
 * found the register full and the report written, and had nothing to fix. The
 * itemization was on the roster the whole time — a tone on a button in the rail
 * — which is the right place for *who*, and no place at all for a gedu working
 * the card. So the card carries the same answer, beside the register it belongs
 * next to.
 *
 * **It is a route to the one dialog, never a second editor.** Every chip opens
 * that member's per-gamer dialog, which is where a creation is authored on every
 * surface in the product — the roster's button, the voice room's row and this.
 * The one-authoring-surface rule is what forbids the obvious alternative of a
 * title-and-URL pair inline on the card.
 *
 * **It lists owed work only: the members the final session owes a creation
 * from**, on the one rule the completeness derivation uses — expected on the
 * session and marked present on its register (owner ruling, 2026-12-08). A
 * member marked absent, or not yet marked, is not on it: they made nothing at
 * this session. Creations for anybody else are still added through the
 * roster's button, which reaches the same dialog.
 *
 * **Every owed member gets a chip, not only the ones still missing**, for the
 * same reason the roster's button is on every row: an added creation is the
 * state a gedu most often wants to *correct* (a link typed wrong is invisible
 * from here), and a list showing only the gaps would say nothing about whether
 * the rest is right. The check and the plus say which is which, and the
 * accessible name says it in words rather than leaving it to a glyph.
 *
 * **Two tones.** While the session is still running nothing is owed yet, so
 * the block is neutral for the members already marked present. Once the session
 * has ended and the condition is unmet it takes the warning tone, which is
 * exactly when the card's own needs-attention line fires — the two are read off
 * one derivation, so a warning-toned block always sits under a warning-toned
 * header. Not the converse: a header takes the tone for any of four unmet
 * conditions, so a card owing nothing but its report is warning-toned over a
 * perfectly calm block.
 *
 * **An empty owed set renders nothing at all** — before anybody is marked
 * present, and on a final session nobody attended: there is nobody to owe, so
 * there is nothing to say and no space to hold for it.
 */
export function SessionCreationsBlock({
  entry,
  roster,
  withCreations,
  owed,
  disabled = false,
  onOpenMember,
}: {
  /**
   * The session this block belongs to — the run's final one, read for its end
   * instant and its stored marks, which decide who it owes a creation from.
   */
  entry: ScheduledSessionFeedEntry;
  /**
   * The group's current roster — the tally runs over the members of it this
   * session owes a creation from, never over the creations map.
   */
  roster: readonly SessionFeedGamer[];
  /** Who already has at least one creation in this group. */
  withCreations: ReadonlySet<string>;
  /**
   * Whether this session is *owed* the missing creations right now — the
   * session has ended, it is owed at all, and somebody is still missing. False
   * while the session is still running, which is the neutral half.
   */
  owed: boolean;
  /**
   * Greyed with the rest of an editor while its save is in flight.
   *
   * The creations are **not** part of that draft — they are written through
   * their own dialog and their own RPC — so this is not the usual "what you type
   * now will not be carried" lock. It is that a modal opening over a card that
   * is mid-commit is not a state worth having, and the block comes back the
   * instant the save lands.
   */
  disabled?: boolean;
  /** Open one member's per-gamer dialog — the one authoring surface. */
  onOpenMember: (participantId: string) => void;
}) {
  const t = useTranslations("gedu.sessionFeed");

  // The members this final session owes a creation from — see the note above.
  // Everything below counts and lists over this, never over the whole roster.
  const owing = roster.filter((gamer) => isOwedCreationOnEntry(entry, gamer));

  if (owing.length === 0) return null;

  const added = owing.filter((gamer) => withCreations.has(gamer.id)).length;

  return (
    <div
      // One ground either way: what an owed block changes is its mark and its
      // title, never the panel behind them.
      className="space-y-2 rounded-md border border-border bg-lifted p-2.5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        {/* The eye is the dialog's own mark for the family-visible half, so the
            two surfaces name one thing the same way; the alert replaces it only
            once the session is actually owed, which is the same glyph the card's
            header is wearing three lines above it. */}
        <p
          className={cn(
            "flex items-center gap-1.5 text-sm font-medium leading-none",
            owed && "text-warning",
          )}
        >
          {owed ? (
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden />
          )}
          {t("creationsTitle")}
        </p>
        {/* The count is what makes the state legible without the colour — and
            it is the answer to "what is this card missing", which the shared
            needs-attention label cannot give because it stands for four
            different obligations. */}
        <span
          className={cn(
            "text-xs tabular-nums",
            owed ? "text-warning" : "text-muted-foreground",
          )}
        >
          {t("creationsAddedCount", { added, total: owing.length })}
        </span>
      </div>

      <p className="text-xs text-muted-foreground">{t("creationsHint")}</p>

      <ul className="flex flex-wrap gap-1.5">
        {owing.map((gamer) => {
          const has = withCreations.has(gamer.id);
          return (
            <li key={gamer.id}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onOpenMember(gamer.id)}
                aria-label={
                  has
                    ? t("creationsMemberDone", { name: gamer.firstName })
                    : t("creationsMemberMissing", { name: gamer.firstName })
                }
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-act focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  "disabled:cursor-not-allowed disabled:opacity-50",
                  has
                    ? "bg-lifted text-muted-foreground hover:text-foreground"
                    : owed
                      ? "font-semibold text-warning"
                      : "text-foreground hover:bg-hover",
                )}
              >
                {has ? (
                  <Check className="h-3 w-3" aria-hidden />
                ) : (
                  <Plus className="h-3 w-3" aria-hidden />
                )}
                {gamer.firstName}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * What a card needs in order to draw the block above — handed down whole,
 * `null` on every entry that is not a flagged run's final session.
 *
 * The callback travels *with* the data rather than beside it, because the two
 * are one decision: a surface that can derive the obligation is by construction
 * the surface that owns the per-gamer dialog, and a card given one without the
 * other could only render a signal nobody can act on.
 */
export interface SessionCreationsState {
  /** Who already has at least one creation in this group. */
  withCreations: ReadonlySet<string>;
  /** Whether the missing ones are owed *now* — see the block's own prop. */
  owed: boolean;
  /** Open one member's per-gamer dialog. */
  onOpenMember: (participantId: string) => void;
}
