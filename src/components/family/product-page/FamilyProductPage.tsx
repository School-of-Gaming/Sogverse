"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { SwitchProfileDialog } from "@/components/family/SwitchProfileDialog";
import { ROUTES } from "@/lib/constants/routes";
import { resolveLocale } from "@/lib/constants/locales";
import { buildFamilySessionFeed } from "@/lib/family-session-feed";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import {
  joinSwitchLanding,
  productVoiceRoom,
} from "@/lib/products/voice-room";
import { useAuth, useNow } from "@/providers";
import {
  useFamilyProductFeed,
} from "@/services/family-product-feed/family-product-feed.queries";
import {
  seedAge,
  useMyEnrollmentRows,
} from "@/services/enrollments/enrollments.queries";
import { type MyEnrollmentRow } from "@/services/enrollments/enrollments.service";
import type { SessionAudience } from "@/types";
import { FamilyProductNotFound } from "./FamilyProductNotFound";
import { FamilyProductPageBody } from "./FamilyProductPageBody";
import { FamilyProductPageSkeleton } from "./FamilyProductPageSkeleton";
import type { AppHrefObject } from "@/lib/constants/routes";
import { getPathname } from "@/i18n/navigation";

/**
 * The data shell behind `/parent/{clubs,camps,events,trials}/[id]` and its gamer
 * twin — one enrollment's page, keyed by **enrollment id**.
 *
 * **Two reads, and they answer different halves of the page.**
 *
 * The feed RPC answers everything about the club itself: whoever holds the
 * seat, the product shell and its schedule, the group and its note, the site,
 * the gedus, and the group's whole stored history. It is self-scoping, so an
 * enrollment that is not this caller's and one never placed in a group come
 * back as `unavailable` rather than as an error — both render the not-found
 * card.
 *
 * The enrollment rows answer everything about **this family's place in it**:
 * whether the card behind the subscription is failing, whether the seat is
 * paused and when the child is back, and when paid access runs out on a
 * membership the parent has cancelled. That is deliberately not
 * on the feed document — the feed describes a group, and a group does not have
 * a billing state — and it comes from the very cache entry the dashboard's
 * corner badge reads, under the same key, so a card that badges a problem and
 * the page it opens cannot disagree about whether there is one.
 *
 * **`accessUntil` is threaded into the builder, not just into the notice.** A
 * cancelled enrollment must show nothing past its paid window *anywhere*, so
 * the same instant that words the notice also bounds the feed. Pass it to one
 * and not the other and the page says "last session on the 14th" over a feed
 * listing the 21st.
 *
 * **The clock is not in either read.** The RPC returns the planned sessions and
 * the stored rows; the cut of an open-ended plan and the merge happen here, in
 * a `useMemo` over the shared 30-second clock, so entry kinds
 * advance while the page is open. Both this memo and the feed component read
 * `useNow()`, which is one context value — every consumer sees the same instant
 * in the same commit, so the live tag and the entry kind it depends on cannot
 * straddle a tick.
 *
 * **On a direct load both reads are already answered.** The route's server half
 * runs the same pair and hands them down — the feed hydrated under the hook's
 * own key, the rows as `initialData` — so the first frame is the finished page.
 * Everything below is written as though it had not: the skeleton and the
 * not-found card are what a client-side navigation, a refetch and a failed
 * prefetch still land on.
 */
export function FamilyProductPage({
  enrollmentId,
  audience,
  initialSessionRows,
}: {
  enrollmentId: string;
  /** Whose copy of the page this is — the URL prefix the route was reached by. */
  audience: SessionAudience;
  /**
   * The viewer's enrollment rows, server-prefetched — or `null` when
   * that prefetch failed, which is a different thing from no rows and is
   * treated as one below.
   */
  initialSessionRows: MyEnrollmentRow[] | null;
}) {
  const { data: result, isPending } = useFamilyProductFeed(enrollmentId);
  /**
   * Who is reading, so the page can tell "my child's club" from "my club".
   *
   * The URL cannot answer this — both live under `/parent` — and the feed
   * document deliberately does not either: it names the participant and stops
   * there, which is the shape the privacy line wants. Comparing that id with
   * the signed-in user is the whole derivation, and `useAuth` is the right
   * source for it because the id is **server-seeded**: the root layout hands
   * `initialUser` down, so SSR and the first client render agree and nothing on
   * the masthead re-words itself after hydration.
   */
  const { user } = useAuth();
  const rows = useMyEnrollmentRows(audience, {
    initialData: initialSessionRows ?? [],
    // A failed prefetch is seeded **stale**, so the client refetches on mount
    // rather than trusting an empty list for the next 60 seconds. The stake on
    // this page specifically: no rows means no paid-through instant, so a
    // cancelled enrollment would quietly lose its clamp and the future block
    // would run past the paid window, on a page that never asks again. The rule
    // itself is `seedAge`, shared with the dashboards' roll-up hooks.
    initialDataUpdatedAt: seedAge(initialSessionRows),
  });
  const now = useNow();
  const locale = resolveLocale(useLocale());

  /**
   * The join a parent clicked, held until the switch dialog resolves it. Same
   * shape as the dashboard's, minus the lookup: this page is about exactly one
   * enrollment, so there is only ever one destination to capture.
   */
  const [switching, setSwitching] = useState(false);

  const feed = result?.status === "ok" ? result.feed : null;

  /**
   * This enrollment's row among the viewer's enrollments.
   *
   * `null` is a real and harmless answer: an enrollment whose seats a parent
   * does not pay for is not in their read at all (a linked parent reaching the
   * page of a seat someone else pays for), and a rows read that failed
   * degrades to `[]`. Both leave the page
   * with no billing notice and no clamp, which is the same fallback the
   * dashboards take and is strictly the *quieter* wrong answer of the two
   * available.
   */
  const row = useMemo(
    () =>
      rows.find((candidate) => candidate.enrollmentId === enrollmentId) ?? null,
    [rows, enrollmentId],
  );
  const accessUntil = row?.subscriptionEndsAt ?? null;

  const entries = useMemo(
    () =>
      feed === null
        ? []
        : buildFamilySessionFeed({
            groupId: feed.group.id,
            plannedSessions: feed.planned_sessions,
            openEnded: feed.product.end_date === null,
            sessions: feed.sessions,
            cancellations: feed.cancellations,
            holidayBreaks: feed.holiday_breaks,
            now,
            accessUntil,
          }),
    [feed, now, accessUntil],
  );

  /**
   * The last session the paid window still covers — **the same rule the
   * dashboard card applies**, stated canonically beside the roll-up: the
   * furthest-out session inside the window if any are still to come, otherwise
   * the most recent one that already ran.
   *
   * Here it is a single array read, because the feed above is already exactly
   * that set. Entries are clamped at `accessUntil` and sorted newest-first, and
   * ordering by start and by end are the same ordering (one entry per
   * product-local date, so none overlap) — which means any future entry sorts
   * above every past one and `entries[0]` *is* the rule's answer in both
   * branches at once.
   *
   * Reading it off the rendered feed rather than re-deriving it is what stops
   * the notice naming a date the sessions beneath it disagree with. `null` only
   * when the window covers nothing at all, which is the case the notice has its
   * own sentence for.
   */
  // A cancelled date or a holiday break is not a session the window covers, so
  // it is stepped over.
  const lastSessionStart =
    entries.find(
      (entry) => entry.kind !== "cancelled" && entry.kind !== "holiday",
    )?.startsAt ?? null;

  if (isPending) return <FamilyProductPageSkeleton audience={audience} />;
  if (feed === null) return <FamilyProductNotFound audience={audience} />;

  const participant = {
    id: feed.participant.id,
    firstName: feed.participant.first_name,
  };
  /**
   * The parent's own seat: a `/parent` page whose participant is the reader.
   *
   * Resolved here rather than passed down from the route, because the route
   * prefix fixes the *role* and nothing more — a parent reaches their own club
   * and their child's through the same six URLs. It is deliberately conjoined
   * with the customer audience rather than derived from the id alone: on a
   * `/gamer` route the reader **is** the participant by definition, and calling
   * that a self seat would swap the child's own copy for the parent's.
   */
  const isSelfSeat = audience === "customer" && user?.id === participant.id;
  /** Whether the Join has an account switch behind it — a child's seat only. */
  const switchesAccount = audience === "customer" && !isSelfSeat;
  const productName =
    resolveRequiredTranslation(feed.product.translations, locale).name;
  const voiceHref = ROUTES.voice.groupSession(feed.group.id);
  const voiceRoom = productVoiceRoom(feed.product, feed.product.translations);

  return (
    <>
      <FamilyProductPageBody
        audience={isSelfSeat ? "self" : audience}
        productName={productName}
        schedule={{
          product_type: feed.product.product_type,
          timezone: feed.product.timezone,
          start_date: feed.product.start_date,
          end_date: feed.product.end_date,
          schedule_slots: feed.product.schedule_slots,
        }}
        plannedSessions={feed.planned_sessions}
        deliveryMode={feed.product.delivery_mode}
        voiceRoom={voiceRoom}
        participant={participant}
        group={{
          name: feed.group.name,
          fallbackOrdinal: feed.group.fallback_ordinal,
        }}
        // Handed over on both audiences: the body is what decides that a child
        // never meets a billing notice, and withholding the props here would
        // move that decision somewhere a future caller could get it wrong.
        paymentProblem={row?.paymentProblem ?? false}
        // From the same row as the dashboard card, so the card and the page
        // agree on whether the child is paused and when they are back.
        paused={row?.paused ?? false}
        firstSessionBackAt={row?.firstSessionBackAt ?? null}
        cancellation={
          accessUntil === null ? null : { accessUntil, lastSessionStart }
        }
        gedus={feed.gedus.map((gedu) => ({
          id: gedu.id,
          firstName: gedu.first_name,
        }))}
        groupPublicNote={feed.group.public_note}
        // Already this participant's own list and nobody else's — the
        // document carries a flat array rather than a map keyed by
        // participant, so there is no filtering to do here and none to forget.
        creations={feed.creations}
        site={
          feed.site === null
            ? null
            : {
                name: feed.site.name,
                address: feed.site.address,
                publicNote: feed.site.public_note,
              }
        }
        voiceHref={voiceHref}
        // A parent looking at their *child's* club is signed in as themselves
        // while the room is gated by the child's enrollment, so their Join is
        // intercepted: the dialog POSTs the account switch and then does the
        // full-page navigation itself, per the house auth rule. A gamer is
        // already the right person — and so is a parent on their own seat — so
        // both get no handler and the button stays a plain link.
        onJoinClick={switchesAccount ? () => setSwitching(true) : undefined}
        entries={entries}
        sourceTimeZone={feed.product.timezone}
      />

      {switching && (
        <JoinSwitchDialog
          gamer={participant}
          productName={productName}
          landing={joinSwitchLanding(voiceRoom, voiceHref)}
          onClose={() => setSwitching(false)}
        />
      )}
    </>
  );
}

/**
 * The account switch standing between a parent's Join and the room.
 *
 * The parent is signed in as themselves and the room is gated by the child's
 * enrollment, so joining means becoming the child first — in every voice room
 * mode, so that whoever joins is the child. A Sogverse room lands the child in
 * it; a meeting elsewhere or a product with no room lands them on their own
 * My SOG, where they press the Join themselves. The dialog POSTs the
 * switch and then does the full-page navigation itself — the house auth rule,
 * since the cookies that route sets never reach the browser client's in-memory
 * session and a soft navigation would land the room on a stale one.
 *
 * Its own component so the parent-only copy namespace is read on the parent's
 * copy of the page and nowhere else: a child's route has no account to switch
 * into and no business reaching for the vocabulary of one.
 */
function JoinSwitchDialog({
  gamer,
  productName,
  landing,
  onClose,
}: {
  gamer: { id: string; firstName: string };
  productName: string;
  /** Where the switch lands; `undefined` is the gamer's own My SOG. */
  landing: AppHrefObject | undefined;
  onClose: () => void;
}) {
  const t = useTranslations("parent");
  const locale = useLocale();

  return (
    <SwitchProfileDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      target={{ id: gamer.id, role: "gamer", first_name: gamer.firstName }}
      // The switch is a server round trip ending in a full-page navigation,
      // so it takes a concrete URL rather than a typed href — resolved in the
      // locale the parent is reading, so the child lands in the same language.
      redirectUrl={landing && getPathname({ href: landing, locale })}
      title={t("switchToGamer.title", { name: gamer.firstName, productName })}
      oneWayWarning={t("switchToGamer.oneWayWarning")}
    />
  );
}
