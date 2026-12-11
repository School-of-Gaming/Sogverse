"use client";

import { CalendarX, ChevronRight, Lock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Card, CardContent } from "@/components/ui/card";
import { MaybeInertLink } from "@/components/ui/maybe-inert-link";
import { SessionFeedAlertBadge } from "@/components/gedu/session-feed";
import { SeatKindBadge } from "./SeatKindBadge";
import { JoinVoiceButton } from "@/components/voice/JoinVoiceButton";
import { SubstitutionSessionFacts } from "@/components/session-substitution/SubstitutionSessionFacts";
import { INERT_HREF } from "@/lib/constants/routes";
import type { GeduSubstitutionSummary } from "@/lib/gedu-assignment-rollup";
import { groupLabel } from "@/lib/group-label";
import { useNow, useTimezone } from "@/providers";
import { runLiveness } from "@/lib/product-run";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/date-format";

/**
 * One card per **live substitution** — a single afternoon this gedu is standing in
 * for, beside the groups they actually hold.
 *
 * **Its own card rather than an assignment card with a date on it.** An
 * assignment card answers questions about a *run*: what the cadence is, when
 * the next one is, how many children are in the group week after week, whether
 * the run has ended. A substitution has none of those — it is one session — and a card
 * that answered them would be telling a sub they teach the club every week. So
 * this one says only what a sub needs: which product and group, when it is,
 * whether it is online or where, how to get in, and whether the write-up is
 * still owed. When and where are the shared session facts, so the session reads
 * here as it read in the pool the sub took it from.
 *
 * **It lives in the same grid as the assignment cards, at the head of its type
 * noun's section.** A substitution is one of the things a gedu runs this week, so
 * splitting it into a section of its own would put the same week's work in two
 * places and give a gedu with one substitution a whole heading for one card. Substitutions
 * lead their section because they are dated, one-off, and the thing most easily
 * forgotten — an assignment recurs and will be there again next week.
 *
 * **The link carries the group.** A sub has no assignment row to resolve a
 * group from, and one substituting a sibling group of a product they already teach
 * would otherwise land on their own group's workspace: the right product, the
 * wrong roster. The query param is built in the roll-up, so this card simply
 * renders whichever href it was handed.
 *
 * **A group the gedu was taken off draws this card too**, while a session of
 * theirs on it is still inside its window: they are treated like a substitute,
 * so the card is the substitute's, named as their former group in the eyebrow,
 * dated by the latest session still open to them, and with no Join.
 *
 * **The badge is the badge**. What a substitution owes is the same four things every
 * session owes, counted over a set of one — so the corner mark is the one every
 * other card wears, and a sub who has not sent their report finds it in the
 * same sweep.
 *
 * **A substitution that has not opened yet is LOCKED, not absent.** The workspace
 * opens 48 hours before the substituted session, and until then every gate behind
 * this card refuses — so the card states the session and says when it opens,
 * and its two ways in (the stretched link and the corner badge) are inert. A
 * link that led to the workspace's "not assigned" empty state would be the
 * worst of both: a sub who *is* substituting, told they are not. **A date the
 * schedule no longer projects is no exception**: it has no session start, so
 * the 48 hours run back from product-local midnight of that date, exactly as
 * the SQL's own fallback does.
 *
 * **Online or where is stated at all times; the footer holds the way in.** A
 * sub planning their week needs to know whether to travel the moment the
 * substitution is theirs, not 48 hours before it, so that line sits with the
 * date and never moves. The footer is the one zone that changes: while the
 * workspace is shut it says when it opens, and once it is open it holds the
 * Join on a remote product and nothing on an in-person one — the building is
 * already on the card. It is the same reserved height in every state, so the
 * card does not move when the lock lifts.
 */
export function GeduSubstitutionCard({ substitution }: { substitution: GeduSubstitutionSummary }) {
  const t = useTranslations("gedu.substitution");
  const p = useTranslations("productType");
  const g = useTranslations("common");
  const b = useTranslations("sessionBadge");
  const locale = useLocale();
  const timeZone = useTimezone();
  const now = useNow();

  const {
    seat,
    session,
    groupNaming,
    accessOpensAt,
    cancelled,
    hasVoiceRoom,
    voiceHref,
    voiceRoom,
    openHref,
    attentionCount,
  } = substitution;
  const { productName, productType, startsAt, endsAt } = session;
  const groupName = groupLabel(groupNaming, (letter) =>
    g("groupFallbackName", { letter }),
  );

  /**
   * Whether the group is still shut to this sub.
   *
   * Asked of the same clock the Join below reads, deliberately: two clocks in
   * one card is a card that can say the room is open while claiming the group
   * is not. An orphaned date locks like any other — the roll-up counts its 48
   * hours back from product-local midnight of the substitution date, which is
   * the database's own fallback, so this card and every gate behind it open
   * together.
   */
  const locked = now < accessOpensAt;
  const href = locked ? INERT_HREF : openHref;

  /**
   * Whether the room is open, from the same shared derivation the assignment
   * card asks — against the substituted session's own instants rather than a
   * group's plan, because a substitution *is* one session.
   *
   * An orphaned date (one the plan no longer holds) has no instants and
   * is therefore never live, which is right: there is no session to walk into.
   */
  const { voiceIsOpen } = runLiveness(
    { nextSessionStart: startsAt, nextSessionEnd: endsAt, hasVoiceRoom },
    now,
  );

  return (
    // The same shell the assignment card uses: a `relative` wrapper so the
    // corner badge can hang off a card that clips its own overflow.
    <div className="relative h-full">
      <Card
        className={cn(
          "group relative h-full overflow-hidden border-l-2 transition-[box-shadow,transform,border-color]",
          // A locked card leads nowhere, so it does not offer itself as a
          // control either — the geometry is untouched, which is what keeps the
          // grid from moving when the lock lifts.
          !locked && "cursor-pointer hover:shadow-lg focus-within:shadow-lg",
        )}
      >
        <CardContent className="flex h-full flex-col gap-3 p-5">
          <div className="min-w-0 space-y-1">
            {/* The assignment card's eyebrow row. Two words in the eyebrow's
                slot, because this card's own kind has to be legible before its
                name — a sub scanning a grid must not read it as another group
                of theirs — and the chevron across from them. The type leads and
                the badge follows it, as on the trainee card, so every card's
                eyebrow starts in the same place, and on both cards the product
                name has the row below to itself. */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  {p(productType)}
                </span>
                <SeatKindBadge>
                  {seat === "ended_assignment"
                    ? t("endedCardEyebrow")
                    : t("cardEyebrow")}
                </SeatKindBadge>
              </div>
              <ChevronRight
                aria-hidden
                className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
              />
            </div>
            <p className="text-lg font-semibold leading-tight wrap-anywhere">
              {productName}
            </p>
            {groupName !== null && (
              <p className="text-sm font-medium text-muted-foreground">
                {groupName}
              </p>
            )}
          </div>

          {/* The one date this card is about — not a cadence, because a
              substitution has none — and whether it is online or where, which
              stands through the lock. No topic or language: the sub took the
              session knowing both, and the assignment cards beside this one
              state neither. */}
          <SubstitutionSessionFacts facts={session} variant="card" tags={false} />

          {/* The way in, with one answer at a time and the same reserved
              button height in every state, so a substitution card and an
              assignment card in one grid row are the same height and nothing
              moves when the lock lifts. While the workspace is shut the answer
              is when it opens; on a remote product the room takes the zone back
              the moment it does. An in-person product has no Join, and its
              building is already stated above, so the zone is left empty
              rather than saying it twice. */}
          <div className="mt-auto flex min-h-9 items-center justify-center">
            {cancelled && (
              // A session an admin called off: nothing to join and nowhere to
              // go, so the footer says so in the feed's own neutral word.
              <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                <CalendarX className="h-4 w-4 shrink-0" aria-hidden />
                <span className="min-w-0">{b("cancelled")}</span>
              </span>
            )}
            {!cancelled && locked && (
              // The same words and the same lock the Join wears when its room
              // is shut, because a sub reading one has already read the other.
              <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                <Lock className="h-4 w-4 shrink-0" aria-hidden />
                <span className="min-w-0">
                  {t("accessOpens", {
                    date: formatDate(accessOpensAt, locale, {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                      timeZone,
                    }),
                    time: formatDate(accessOpensAt, locale, {
                      hour: "2-digit",
                      minute: "2-digit",
                      timeZone,
                    }),
                  })}
                </span>
              </span>
            )}
            {!cancelled && !locked && hasVoiceRoom && startsAt !== null && (
              <span className="relative z-10">
                <JoinVoiceButton
                  voiceRoom={voiceRoom}
                  voiceIsOpen={voiceIsOpen}
                  voiceHref={voiceHref}
                  opensDate={formatDate(startsAt, locale, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    timeZone,
                  })}
                  opensTime={formatDate(startsAt, locale, {
                    hour: "2-digit",
                    minute: "2-digit",
                    timeZone,
                  })}
                  // Leaving the room lands on the substituted group's workspace,
                  // which is where the write-up happens — the same href the
                  // card itself opens, so the two agree by construction.
                  backHref={openHref === INERT_HREF ? undefined : openHref}
                />
              </span>
            )}
          </div>
        </CardContent>

        <MaybeInertLink
          href={href}
          aria-label={
            locked
              ? t("cardLockedLabel", { product: productName })
              : seat === "ended_assignment"
                ? t("endedCardOpenLabel", { product: productName })
                : t("cardOpenLabel", { product: productName })
          }
          className="absolute inset-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-act"
        />
      </Card>

      <SessionFeedAlertBadge
        count={attentionCount}
        variant="corner"
        href={href}
      />
    </div>
  );
}
