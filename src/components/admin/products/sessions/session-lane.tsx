"use client";

import { Heading } from "@sog/ui";
import { CalendarDays, Hourglass } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { CardContent, CardHeader } from "@/components/ui/card";
import { BoardCard } from "@/components/admin/products/board/board-card";
import { BoardLane, BoardZone } from "@/components/admin/products/board/board-lane";
import { SeatCapacitySummary } from "@/components/admin/products/seat-capacity-summary";
import { boardCardOf, type SeatOfferAvailability } from "@/components/admin/products/groups/panel-rules";
import { SeatOfferControl } from "@/components/admin/products/groups/waitlist-card";
import type { GamePlatform } from "@/lib/constants/game-platforms";
import type { SessionBoardSession } from "@/services/groups/groups.contracts";
import type { RobloxRenderMap } from "@/services/roblox/roblox.contracts";
import { bookedDrop, waitlistDrop } from "./sessions-rules";

interface SessionLaneProps {
  session: SessionBoardSession;
  /** The date and time, in the viewer's zone, as the lane's heading. */
  when: string;
  /** Whether the product opens a waitlist once a date is full — the bar's copy. */
  waitlistEnabled: boolean;
  /** Card ids with a write in flight — greyed and undraggable. */
  busyCardIds: ReadonlySet<string>;
  gamePlatform: GamePlatform | null;
  robloxRenders: RobloxRenderMap | undefined;
  /** Whether a queued family can be offered a seat that opened, and why not. */
  seatOffers: SeatOfferAvailability;
  /** Send the offer; omitted on a shell with no write behind it. */
  onSendSeatOffer?: (waitlistEntryId: string) => Promise<void>;
}

/**
 * One upcoming date of the sessions board: who is booked on it, against its
 * cap, and who waits for it.
 *
 * The lane itself is the date's bookings as a drop zone — a booking dropped
 * here moves to this date, a place in this date's line dropped here is booked
 * onto it. The waitlist is a zone inside it that takes no card, so a card let
 * go over the line ends there rather than being booked by the lane around it.
 * It is drawn only while somebody waits: an empty line on every date is
 * nothing to read and nothing to drop on.
 *
 * A date every group has cancelled keeps its place, named cancelled, and
 * takes no drop.
 */
export function SessionLane({
  session,
  when,
  waitlistEnabled,
  busyCardIds,
  gamePlatform,
  robloxRenders,
  seatOffers,
  onSendSeatOffer,
}: SessionLaneProps) {
  const t = useTranslations("admin.products.sessionsPanel");
  const tSessions = useTranslations("admin.products.trialSessions");
  const tWaitlist = useTranslations("admin.products.groupsPanel.waitlist");
  const date = session.session_date;
  const canInvite = seatOffers.kind === "available" && onSendSeatOffer;

  return (
    <BoardLane
      id={`session-${date}`}
      drop={bookedDrop(date)}
      edge="solid"
      refuses={session.cancelled}
    >
      <CardHeader className="pb-3">
        {/* The date on the left and its capacity beside it, wrapping under it
            when the lane is narrow — the board header's own arrangement. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex min-w-0 items-center gap-2">
            <CalendarDays className="h-5 w-5 shrink-0 text-muted-foreground" />
            <Heading level={3} step="label">
              {when}
            </Heading>
            {session.cancelled && (
              <Badge variant="outline">{tSessions("cancelled")}</Badge>
            )}
          </div>
          {session.seat_count !== null && !session.cancelled && (
            <SeatCapacitySummary
              taken={session.held_count}
              limit={session.seat_count}
              waitlistEnabled={waitlistEnabled}
            />
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {session.register.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noBookings")}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {session.register.map((seat) => (
              <BoardCard
                key={seat.seat_id}
                card={boardCardOf(seat, seat.seat_id, gamePlatform, robloxRenders)}
                busy={busyCardIds.has(seat.seat_id)}
              />
            ))}
          </div>
        )}

        {session.waitlist.length > 0 && (
          <BoardZone
            id={`session-waitlist-${date}`}
            drop={waitlistDrop(date)}
            // A waitlist takes no card: a booking is cancelled or moved,
            // never sent back to wait, and a place waits for its own date.
            refuses
            className="border border-dashed border-border p-3"
          >
            <div className="mb-2 flex items-center gap-2">
              <Hourglass className="h-4 w-4 text-muted-foreground" aria-hidden />
              <Heading level={4} step="label">
                {tWaitlist("title")}
              </Heading>
              <Badge variant="outline" className="ml-1">
                {session.waitlist.length}
              </Badge>
            </div>
            <ol className="space-y-2">
              {session.waitlist.map((entry) => (
                <li
                  key={entry.waitlist_entry_id}
                  className="flex items-center gap-2.5"
                >
                  {/* tabular-nums keeps the rank column from reflowing as the
                      line grows past single digits. */}
                  <span className="w-5 shrink-0 text-right text-xs font-semibold tabular-nums text-muted-foreground">
                    {entry.waitlist_position}
                  </span>
                  <BoardCard
                    card={boardCardOf(
                      entry,
                      entry.waitlist_entry_id,
                      gamePlatform,
                      robloxRenders,
                    )}
                    busy={busyCardIds.has(entry.waitlist_entry_id)}
                  />
                  {/* LAST in the row, as on the groups panel's waitlist: the
                      offer's standing changes on refetch, and right-packed at
                      the end it grows into the row's slack while the rank and
                      the card hold their places. */}
                  {seatOffers.kind === "available" && (
                    <SeatOfferControl
                      deadline={entry.seat_offer_deadline}
                      onInvite={
                        canInvite
                          ? () => onSendSeatOffer(entry.waitlist_entry_id)
                          : undefined
                      }
                    />
                  )}
                </li>
              ))}
            </ol>
            {seatOffers.kind === "needsOneGroup" && (
              <p className="mt-3 text-xs text-foreground">
                {tWaitlist("seatOffer.needsOneGroup", {
                  count: seatOffers.groupCount,
                })}
              </p>
            )}
          </BoardZone>
        )}
      </CardContent>
    </BoardLane>
  );
}
