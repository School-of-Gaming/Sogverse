"use client";

import { useState } from "react";
import { MaybeInertLink } from "@/components/ui/maybe-inert-link";
import {
  CalendarClock,
  CalendarOff,
  ChevronRight,
  Hourglass,
  MapPin,
  Pause,
  Radio,
  RefreshCwOff,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { JoinVoiceButton } from "@/components/voice/JoinVoiceButton";
import { Button } from "@/components/ui/button";
import { TopicPrepDialog } from "@/components/topic-prep/TopicPrepDialog";
import { useTopicPrepDismissal } from "@/components/topic-prep/use-topic-prep-dismissal";
import { resolveTopicPrep } from "@/lib/products/topic-prep";
import type { TopicPrepPlan } from "@/lib/products/topics";
import { useNow, useTimezone } from "@/providers";
import { cn } from "@/lib/cn";
import { formatDate, formatDateOnly, formatTime } from "@/lib/date-format";
import { PaymentProblemBadge } from "@/components/parent/PaymentProblemBadge";
import { seatOfferState, type SeatOfferState } from "@/lib/seat-offer-state";
import type { SeatOfferRespondResponse } from "@/services/enrollments/seat-offer.contracts";
import { CancelledAheadNotice } from "@/components/session-feed/CancelledAheadNotice";
import { CardMenu } from "@/components/ui/card-menu";
import { SeatOfferBlock } from "./SeatOfferBlock";
import type { CancelEnrolmentPlace } from "./CancelEnrolmentForm";
import {
  enrollmentEndedOn,
  enrollmentLiveness,
  type EnrollmentCancelCase,
  type FamilyEnrollmentSummary,
} from "./enrollment-rollup";

/**
 * One card per **enrollment** on the family dashboards — the parent's, under the
 * child's own heading, and the gamer's, under the type noun.
 *
 * It lives with the family components rather than the parent's because both
 * dashboards render it: a card the child's page draws is not a parent component
 * that the child's page borrows. Its copy sits in role-neutral namespaces for
 * the same reason, and then one step further — the type noun, the "ended" date
 * and the Live badge are the *same* keys the gedu's
 * assignment card reads, because they are the same concepts and a duplicate is
 * a drift waiting to happen.
 *
 * It is the family-side sibling of the gedu dashboard's assignment card and
 * borrows that card's grammar wholesale, because the two answer the same shaped
 * question from opposite ends of the same session. The rows are the same rows in
 * every state — **identity, schedule, footer** — which is what lets two cards
 * differ in what they say without differing in what they *are*.
 *
 * - **The eyebrow is the type noun and the title is the product.** "Club" over
 *   "Minecraft Monday Club": the noun places it, the name identifies it. Both
 *   clubs collapse to one word, exactly as they do for a gedu — the split
 *   between a consumer club and a municipality one is a billing arrangement, and
 *   a family standing in the room has no reason to meet it. The eyebrow shares
 *   its row with the Live badge and the `⋯`, on the right; the name has the
 *   full width of the row beneath.
 * - **No child's name anywhere on the card.** This is the single largest change
 *   from the session cards it replaces, and it is what the parent page's shape
 *   buys: every card already sits under a heading carrying that child's face and
 *   first name, so repeating "For Aino" on each of Aino's three cards was the
 *   page saying the same word four times down one column. On the gamer's own
 *   dashboard there was never anyone else it could belong to.
 * - **The footer answers "where is this happening" — and is absent when there is
 *   no answer.** An online product answers with the Join button (lit inside its
 *   window, locked and naming the next session outside it); an in-person one
 *   with its site and a pin; a hybrid one with both; a waitlisted one with the
 *   family's place in line and what happens when a seat opens; a finished one
 *   with the day it ended. Those are exclusive by construction, apart from a
 *   hybrid card's pair, so the row is populated rather than
 *   reserved — and on a card where every branch comes up empty the row is not
 *   drawn at all, since an empty flex row would add a band of nothing under the
 *   schedule. The footer is still drawn there when the prep guide is on offer,
 *   because the guide is something to do rather than a way of saying nothing.
 * - **The Live badge reserves nothing.** It is the one thing here that appears
 *   on a *clock tick* rather than on something the reader did, and it lands in
 *   the eyebrow's row, to the left of the `⋯`, where the row's slack takes it:
 *   the row keeps its height, the name below has a row of its own, and the
 *   right-packed `⋯` does not move. Everything else on the card is settled
 *   before it first paints.
 *
 * **Two states, one grammar: a seat and a queue place.** A seat not yet placed
 * in a group (`group_id IS NULL`) is still a seat, and is drawn as one — its
 * schedule, its site, its prep guide, and not one word about placement.
 * Putting a seat in a group before its first session is School of Gaming's
 * job, not something the family is told about or waits on, so nothing on the
 * card may make the seat look pending or incomplete. The card only leaves out
 * what does not exist yet: with no group there is no room, no feed and no
 * page, so it has no link, no chevron and no Live badge, and its Join stays
 * locked, naming the next session whose room has yet to open.
 *
 * **The corner means exactly one thing: an alarm the parent can act on.**
 * Across the product the corner badge means "this needs attention" — the
 * payment badge here, the backlog badge on a gedu's card — so nothing that is
 * merely *information* may wear it. The `⋯` is not a corner badge: it sits in
 * the card's top row, and on a card wearing the payment badge its tap area
 * starts where the badge ends. The waitlist place lives in the footer
 * sentence, and the parent's own cancellation lives as a quiet won't-renew
 * line under the schedule: a cancellation is confirmation that their action
 * was fulfilled, not a problem to fix, and dressing it as an alarm would make
 * the corner mean two things. Neither billing signal renders on the gamer's
 * own dashboard at all — billing is a parent concern, and a child's card must
 * not carry an alarm the child cannot act on. The badge is a *sibling* of the
 * Card, not a child — a card that clips its own overflow would otherwise cut it
 * in half.
 *
 * **The whole card is one link — except the two cards with nothing behind
 * them, which are no link at all.** A queue place and a seat not yet in a
 * group both reach no product page, so those cards drop the
 * stretched anchor, the chevron and the hover lift together: nothing about a
 * card may promise "there is more inside" when there is not. On the cards that
 * do link, an invisible stretched anchor covers the card, the chevron in its
 * bottom-right corner marks that there is more inside, and **every control
 * lifts itself above the anchor** so it keeps receiving its own clicks — the
 * Join, the prep affordance in either of its shapes, and the `⋯`. The chevron
 * sits under the `⋯` column, centred on the card's last line, and floats over
 * the card rather than taking room in it, so the centred footer stays centred;
 * the footer keeps clear of its corner on both sides, and a last line of
 * left-aligned text keeps clear of it on the right. Nothing that is merely *text* is lifted:
 * the site name, the ended-on date and the waitlist sentence stay under the
 * anchor, because a lifted sentence is a strip of card that swallows clicks and
 * does nothing. The test is whether the thing has a click of its own to
 * receive. No `<a>` inside `<a>`, so middle-click and prefetch both behave, and
 * a dialog one of these controls opens is portalled out of the card entirely,
 * so nothing inside it can land on the anchor.
 *
 * **The prep affordance is offered once and then it is gone.** A topic can
 * carry a "Before the first session" guide, and a family who has just bought a
 * seat needs it; a family six weeks into a club has a working setup, and a
 * card still pointing them at "create the account" is spending its one
 * affordance slot on something they did in February. So it renders until the
 * viewer says they are ready and never again — no reopen link, nothing left
 * behind. Where it sits depends on what else the card has to offer:
 *
 * - **In the Join's slot, while the room is closed.** The locked "Opens Thu at
 *   17:00" button is inert — it states a fact the schedule row above has
 *   already stated — so until the guide is dismissed, the one button that slot
 *   can hold is the one with something to do behind it. The locked Join comes
 *   back the moment the family says they are ready.
 * - **Beside a lit Join, as a quiet text link.** A room that is open now is the
 *   whole point of the card and is never gated, delayed or dressed down, so the
 *   guide steps aside into the same muted link treatment the leave-waitlist
 *   affordance uses.
 * - **Under the footer sentence, on the cards with no Join at all** — the
 *   in-person card naming its site.
 * - **Nowhere on a queue place or a finished run.** There is no seat to get
 *   ready for in the first, and the second is history.
 *
 * **Leaving a waitlist is the queue card's counterpart of the Join.** A quiet
 * muted text link under the footer sentence, parent-only, opening a confirm
 * dialog — the single interactive thing on an otherwise inert card, exactly as
 * the Join is the single interactive thing on a live one. Not a corner badge:
 * the corner means an alarm, and there is nothing wrong with a place in line.
 *
 * **The footer is part of the card.** Lifting the whole footer row rather than
 * the button was the easy version of that and quietly cost a click target: the
 * site name, the ended-on date and the waitlist sentence rode up with it, so
 * the bottom strip of every card without a Join swallowed clicks and did
 * nothing. Only the button is interactive, so only the button sits above the
 * anchor.
 *
 * **Cancelling sits behind the `⋯`, and only the seat's own adult meets it.**
 * One item, "Cancel enrolment", opening the page's cancel dialog, whose form
 * depends on how money touches the seat — or, on a seat whose subscription is
 * already set to stop, a disabled "Already cancelled" that opens nothing. It
 * is drawn only on the adult arms, only on a held
 * seat — placed in a group or not — and only where the summary carries a
 * cancel form, which the read gives exactly the adult the seat is billed to.
 * Never on a finished run, never on a place in line (it has its own leave),
 * and never on a gamer's own dashboard, whose arm has no billing props at all.
 *
 * **A finished run is quiet history, not a fault.** Its identity and schedule
 * drop a tone, its gradient can never light, and the footer names the day it
 * ended — while the card keeps its hover, its focus ring and its link at full
 * strength, because the record behind it is the whole reason it is still here.
 *
 * **A paused seat keeps its card and says when the child is back.** A quiet
 * "Paused" marker joins the eyebrow row, and the Join's slot names the first
 * session back instead — a session, never a billing date, because My SOG is
 * about sessions and billing lives in the portal. There is no Join and no Live
 * badge while paused, exactly as on any seat that cannot join. A pause whose
 * restart payment failed keeps all of that and wears the payment badge too,
 * worded for that case. The child's own card says the same, minus the badge.
 */
interface EnrollmentCardCommonProps {
  enrollment: FamilyEnrollmentSummary;
  /**
   * The seats this viewer has already finished the prep guide for, read from
   * the cookie by whatever rendered the page.
   *
   * **A set handed down rather than a question the card asks**, and that is the
   * whole of the fix it belongs to: the answer lives in a cookie precisely so
   * the *server* can read it, and a card that went looking for it itself could
   * only find it a tick after hydration — which is how the Join button used to
   * flash in the slot the guide was about to take.
   *
   * Required rather than optional: a surface that forgets it would offer every
   * family a guide they have already finished with, and that failure is
   * invisible to whoever renders the card. A surface with nothing dismissed
   * passes `NO_TOPIC_PREP_READY`.
   */
  prepDismissed: ReadonlySet<string>;
}

/**
 * The half of the card only an **adult's** dashboard may hand it — the two
 * parent-side arms share it, because both are the same person looking at the
 * same page.
 *
 * Split out of the gamer arm rather than left optional on one flat interface,
 * so "the child's body never receives parent-only props" is something the
 * compiler enforces instead of something a reviewer has to notice. Every one of
 * these is an adult's concern — money, and a queue place worth money — and a
 * child's card must not carry an action the child cannot or should not take.
 */
interface EnrollmentCardBillingProps {
  /**
   * Open Stripe's Customer Portal instead of the badge doing it itself. The
   * live parent dashboard passes nothing and gets the real portal session; a
   * preview scene passes a no-op, which is what keeps a fixture page from
   * POSTing.
   */
  onOpenPortal?: () => void;
  /**
   * Give up this place in line. Fires only after the parent confirms in the
   * dialog the card opens; the card owns the dialog, the shell owns the
   * mutation. Absent means the affordance is not drawn at all, which is what a
   * surface with no mutation behind it (a preview scene passes a no-op instead)
   * would otherwise have to fake.
   */
  onLeaveWaitlist?: () => void;
  /**
   * That leave is in flight. Dims the card and locks the link, and is held by
   * the *shell* across the row's disappearance rather than derived from a
   * mutation's pending flag — which flips false before the invalidation, let
   * alone the refetch, and would re-enable the link under the parent's cursor.
   */
  leavingWaitlist?: boolean;
  /**
   * Answer the seat offer standing on this enrollment, and hand back what the
   * server made of it. The card owns the confirmation and the committed state;
   * the shell owns the mutation, exactly as with the leave above.
   *
   * The **outcome matters here in a way it does not for a leave**: two of the
   * four answers ("the window closed", "this offer has already been answered")
   * are not failures and must not read as one — they turn the block into its
   * lapsed state. Absent means the block renders without buttons, which is what
   * a fixture-fed surface wants and what a child's card gets anyway.
   */
  onRespondToSeatOffer?: (
    accept: boolean,
  ) => Promise<SeatOfferRespondResponse["outcome"]>;
  /**
   * Open the cancel dialog for this seat, handed the place as the card states
   * it. The card owns only the `⋯` menu; the **page** hosts the dialog,
   * because the cancel's refetch takes the `⋯` off this card, or the card off
   * the page, while the dialog still has its confirmation to show.
   *
   * Absent means no menu. Present, the menu is still drawn only where the
   * summary names a cancel form — a held seat on the adult's own read, never a
   * place in line, and never a finished run.
   */
  onCancelEnrolment?: (place: CancelEnrolmentPlace) => void;
  /**
   * The dialog this card's `⋯` opened is up, so the menu hands focus back to
   * the `⋯` when it closes — where the `⋯` is still there to take it.
   */
  cancelFlowOpen?: boolean;
}

/**
 * A **child's** enrollment, on the parent's dashboard.
 *
 * The one thing this arm adds over the self seat below is the account switch: a
 * parent joining their child's room has to become that child first, and the
 * confirm dialog behind a waitlist place has to name which child is losing the
 * place.
 */
interface EnrollmentCardParentProps extends EnrollmentCardBillingProps {
  audience: "customer";
  /**
   * The child this enrollment belongs to.
   *
   * **Never rendered on the card face** — the card deliberately carries no
   * child's name, because it always sits under a heading that already does.
   * It exists for the leave-waitlist dialog, which is an overlay above the
   * whole page and therefore has no heading of its own to borrow: "Aino will
   * lose their place in line" has to name her, or the parent of three children
   * is being asked to confirm something irreversible about an unnamed one.
   */
  gamerFirstName: string;
  /**
   * Intercept the Join instead of letting it navigate.
   *
   * The parent is signed in as themselves and the voice room is gated on the
   * *gamer's* enrollment, so a direct navigation would always be refused. The
   * shell opens the switch-profile dialog, which POSTs the account switch and
   * then does a full-page navigation — the house auth rule, since cookies a
   * server route changed never reach the browser client's singleton. It wins
   * in every voice room mode: a Sogverse room lands the child in it, and a
   * meeting elsewhere or a product with no room lands them on their own My
   * SOG, where they press the Join themselves.
   *
   * Optional so the prop can exist before the shell that fills it: with nothing
   * passed the button falls back to being a plain link, which is exactly what
   * the gamer's own card does.
   */
  onJoinClick?: () => void;
}

/**
 * The **parent's own seat**, on the parent's dashboard.
 *
 * A product may be for parents, and then the person in the seat is the account
 * holder. Everything an adult's card carries is still here — the payment
 * corner badge, the won't-renew line, the leave-waitlist link — because it is
 * still their money.
 *
 * **The Join is direct, and it is direct by omission.** There is no
 * `onJoinClick` on this arm at all: the parent is already the person the room
 * is gated on, so there is nobody to switch into, and the button falls back to
 * the plain link it is on a child's own dashboard. Making that a missing
 * property rather than an unpassed one is what stops a future shell wiring the
 * switch dialog to a seat that has no second account behind it.
 *
 * There is no first name either. The one place the parent arm needs a name is
 * the leave-waitlist dialog, which has to say *whose* place is being given up;
 * here it is the reader's own, so the copy says so in the second person and has
 * nobody to name.
 */
interface EnrollmentCardSelfProps extends EnrollmentCardBillingProps {
  audience: "self";
}

/**
 * The child's own card: the enrollment, and nothing else. Everything the two
 * adult variants add is deliberately unavailable here rather than merely
 * unused.
 */
interface EnrollmentCardGamerProps {
  audience: "gamer";
}

/**
 * Whose dashboard this renders on, and whose seat it is. Billing never reaches
 * the child's card — the payment corner badge and the won't-renew line are
 * adult-only — and the waitlist footer speaks *to* the reader on their own page
 * and on the parent's own seat, *about* the child on a child's card.
 */
export type EnrollmentCardProps = EnrollmentCardCommonProps &
  (
    | EnrollmentCardParentProps
    | EnrollmentCardSelfProps
    | EnrollmentCardGamerProps
  );

/**
 * The place-in-line sentence, per audience. **The parent's own seat reuses the
 * parent's string deliberately**: it already reads "we'll email you the moment
 * a seat opens", which is true of a seat they hold themselves and names nobody.
 * Only the child's copy differs, because there the mail goes to somebody else.
 */
const WAITLIST_FOOTER_KEY = {
  customer: "footerReassuranceCustomer",
  self: "footerReassuranceCustomer",
  gamer: "footerReassuranceGamer",
} as const;

export function EnrollmentCard(props: EnrollmentCardProps) {
  const { enrollment, prepDismissed } = props;
  // Narrowed once, so every adult-only branch below reads as one question ("is
  // there somebody paying behind this card?") rather than repeating the
  // audience check beside each of the props it guards. Both parent arms answer
  // it; only the child's does not.
  const billing: EnrollmentCardBillingProps | null =
    props.audience === "gamer" ? null : props;
  // The narrower half: a *child's* seat on a parent's dashboard, which is the
  // only shape with an account switch behind its Join and a name to put in the
  // leave dialog.
  const childSeat = props.audience === "customer" ? props : null;
  const audience = props.audience;
  const p = useTranslations("productType");
  const c = useTranslations("activityCard");
  const b = useTranslations("sessionBadge");
  const f = useTranslations("familyEnrollment");
  const w = useTranslations("parent.waitlist");
  const locale = useLocale();
  const timeZone = useTimezone();
  const now = useNow();

  const {
    liveSeatId,
    productName,
    productType,
    topic,
    deliveryMode,
    prepWindowEnd,
    nextSessionStart,
    nextSessionEnd,
    hasVoiceRoom,
    voiceHref,
    voiceRoom,
    siteName,
    openHref,
    waitlistPosition,
    seatOfferSentAt,
    seatOfferDeadline,
    awaiting,
    paymentProblem,
    paused,
    firstSessionBackAt,
    cancellation,
    scheduleLines,
  } = enrollment;

  const waitlisted = waitlistPosition !== null;

  /**
   * The seat offer this card should draw, or `null` for no block at all.
   *
   * **The clock alone does not decide it, and that is the whole subtlety.** An
   * offer that already lapsed before the parent arrived is history — there is
   * nothing to answer and nothing to say, so a fresh load of one draws nothing.
   * An offer that lapses *while the parent is looking at it* is a different
   * thing entirely: the block is on screen, a finger may already be travelling
   * towards Accept, and taking it away would pull the rest of the page up on
   * time's own schedule. So the card remembers which stamp it has seen live and
   * keeps that one's block, inert, until the card is next loaded.
   *
   * The remembered value is the **stamp**, not a boolean, so a fresh offer
   * arriving after an old one lapsed is recognised as new rather than swallowed
   * by a latch that is already set.
   */
  const offer = seatOfferState(seatOfferDeadline, now);
  const [liveOfferSeen, setLiveOfferSeen] = useState<string | null>(
    offer.kind === "live" ? seatOfferSentAt : null,
  );
  if (offer.kind === "live" && liveOfferSeen !== seatOfferSentAt) {
    // Adjusting state during render — React's own pattern for a value derived
    // from props that must survive later prop changes. It runs at most once per
    // offer and re-renders before anything is painted.
    setLiveOfferSeen(seatOfferSentAt);
  }
  const seatOffer: Extract<SeatOfferState, { kind: "live" | "expired" }> | null =
    offer.kind === "live"
      ? offer
      : offer.kind === "expired" && liveOfferSeen === seatOfferSentAt
        ? offer
        : null;
  const endedOn = enrollmentEndedOn(enrollment, now);
  const { inProgress, voiceIsOpen } = enrollmentLiveness(enrollment, now);
  const hasNext = nextSessionStart !== null && nextSessionEnd !== null;
  /**
   * Holding a seat, placed in a group or not, with the run still going — what
   * the site line asks, because the site belongs to the product rather than to
   * a group.
   */
  const seated = endedOn === null && !waitlisted;
  /**
   * Holding a seat **in a group**, with the run still going.
   *
   * An unplaced seat is excluded because with no group there is no room, no
   * feed and no page, so a lit Join or a Live badge would be describing
   * something that does not exist yet.
   */
  const running = seated && !awaiting && !paused;
  /**
   * Whether the Join is lit. Only a seat in a group has a room to open, so an
   * unplaced seat's Join stays locked whatever the clock says.
   */
  const joinOpen = running && voiceIsOpen;
  /**
   * Whether there is a page behind this card. Two cards have none — a queue
   * position and an unplaced seat — and both drop the anchor, the chevron and
   * the hover lift together: nothing about the card may promise "there is more
   * inside" when there is not.
   */
  const opensAPage = !waitlisted && !awaiting;
  // Derived per tick from the shared clock, then gated on the seat: an unplaced
  // seat's product may well be mid-session, but not for this family, and a lit
  // card would be inviting a child into a room that has not been created.
  const live = running && (voiceIsOpen || inProgress);
  /**
   * The "Before the first session" guide, if this card has one to offer.
   *
   * Two questions, asked in the order that makes the second cheap. **Does the
   * enrollment want one at all**: a seat that is theirs, placed in a group or
   * not, on a run that has not finished. A queue place is excluded
   * because there is nothing to get ready for until a seat exists, and a
   * finished run because the first session it names is behind them.
   *
   * **And does the topic have one for this form of product**, which is
   * `resolveTopicPrep`'s to answer and nothing else's: it knows whether the
   * topic carries a guide and what of it survives the in-person filter, and it
   * answers `null` for a label-only topic in person. A topic where School of
   * Gaming supplies the machine and the login answers with its one note, and
   * the card offers that like any other guide.
   *
   * The dismissal comes in as a prop, so all three questions are answerable on
   * the server and this card paints its final footer on the first frame.
   */
  const prepPlan = seated ? resolveTopicPrep(topic, deliveryMode) : null;
  const prepDismissal = useTopicPrepDismissal(
    liveSeatId,
    liveSeatId !== null && prepDismissed.has(liveSeatId),
  );
  /**
   * **Is the offer still this family's to take** — the fourth question, and the
   * one that keeps a release day quiet.
   *
   * The guide is written for a family's first two sessions; past the end of the
   * second one they have been turning up for as long as anybody could learn
   * anything from it, and a card asking them to confirm a "Before the first
   * session" dialog to get its Join button back would be an insult with an
   * extra click on it. `null` is no end at all — an unplaced seat, a run with
   * no session left ahead — and the offer stands until it is answered.
   */
  const prepWindowOpen =
    prepWindowEnd === null || now.getTime() < prepWindowEnd.getTime();
  /**
   * The same answer, **frozen at the card's first render**.
   *
   * The live one is safe in the Join's slot: that slot holds a button either
   * way, so a window closing on the clock's own schedule swaps button for
   * button and nothing moves. On the two *additive* placements the button would
   * simply vanish mid-read, shrinking the card and pulling the column up under
   * whoever was looking at it — a change on data's own schedule, which is
   * exactly what the layout rule forbids. So those two ask this instead: the
   * offer they were drawn with is the offer they keep until the page is loaded
   * again.
   */
  const [prepWindowOpenAtFirstPaint] = useState(prepWindowOpen);
  /** Somewhere to offer, and nobody has finished with it yet. */
  const prepUnanswered = prepPlan !== null && !prepDismissal.ready;
  /**
   * Whether this card draws a Join at all — the question the prep affordance's
   * placement turns on, and the same three conditions the footer's Join branch
   * uses, named once so the two cannot drift apart. A seat not yet in a group
   * draws one too, locked: the family sees the same button any seat shows.
   */
  const hasJoin = seated && hasVoiceRoom && hasNext && !paused;
  /**
   * The first session back, where the Join would be: a paused seat has no
   * Join, so the line naming the session it joins again takes that slot.
   * Absent on a pause with no return to name, which the eyebrow's marker
   * alone says.
   */
  const backLine = seated && paused && firstSessionBackAt !== null;
  /**
   * The locked Join's slot, taken over while there is a guide to read — and
   * given back the moment the window closes, on the live clock, because a
   * button-for-button swap in one slot moves nothing.
   */
  const prepInJoinSlot = prepUnanswered && prepWindowOpen && hasJoin && !joinOpen;
  /** A lit Join keeps its slot; the guide steps down to a quiet link below it. */
  const prepBesideJoin =
    prepUnanswered && prepWindowOpenAtFirstPaint && hasJoin && joinOpen;
  /**
   * No Join to sit in or beside — the in-person card naming its site. The
   * button goes under the sentence.
   */
  const prepUnderSentence =
    prepUnanswered && prepWindowOpenAtFirstPaint && !hasJoin;
  const leaving = billing?.leavingWaitlist ?? false;
  /** The one interactive element a waitlisted card has, and adults only. */
  const onLeaveWaitlist = waitlisted ? billing?.onLeaveWaitlist : undefined;
  const onRespondToSeatOffer = billing?.onRespondToSeatOffer;
  /**
   * **A live offer supersedes the place in line, so the position is not drawn
   * while the block is.** "You're #3 in line" and "a seat has opened, will you
   * take it?" are two answers to one question, and only the second is still
   * true: their turn has come up. Left in, the number would read as a queue the
   * family is still waiting out, directly under the thing saying they are not.
   *
   * It follows the block exactly — the live offer *and* the in-view-lapsed
   * latch — because the lapsed block is still the block, still saying a seat was
   * offered, and a position reappearing under it on the clock's own schedule is
   * the shift the latch exists to prevent. When no block renders (a fresh load
   * of an expired or absent offer) the position shows as it always did.
   *
   * **No new shift class comes with this.** The removal and the block's arrival
   * are one edit driven by one snapshot: the same refetch that grows the card by
   * a block shrinks it by a line, and both are already inside the cost the
   * block's own note at the end of the card accounts for. The leave link steps
   * aside on the same trigger, a few lines down, for a different reason.
   */
  const showsWaitlistPosition = waitlisted && seatOffer === null;
  // Whether the footer has anything to say, asked before it is drawn. The four
  // branches below are exclusive by construction, and on a card where none of
  // them lands the row is left out rather than rendered empty. A waitlisted card
  // with an offer standing on it is such a card: its position line is
  // superseded and its leave link has stood down, so the row would be a band of
  // nothing between the schedule and the block.
  //
  // **The prep offer counts as something to say, and it has to.** It is not one
  // of those four branches — it lives in the footer's second row — so a card
  // where every sentence branch comes up empty and the guide is on offer would
  // drop the whole footer and take the affordance down with it. Two real cards
  // are in exactly that state: an in-person seat whose site has no name yet,
  // and an online one with a room but nothing left on its schedule. Both are a
  // family who has just paid and has a setup to do, which is the one moment
  // this guide exists for.
  const hasFooter =
    endedOn !== null ||
    showsWaitlistPosition ||
    hasJoin ||
    backLine ||
    (seated && siteName !== null) ||
    prepUnderSentence;
  /** The won't-renew line under the schedule — adults only, on a held seat. */
  const showsCancellation = billing !== null && cancellation !== null && seated;
  /**
   * What this card's `⋯` offers, or `null` for no menu at all.
   *
   * The summary names a case only on the adult's own read of a held seat in a
   * run still going — the read is keyed to the seat's customer, so whoever sees
   * the menu is the one adult the cancel will accept. The card still asks its
   * own `seated` too, the test every seat-only part of it shares, because not
   * every summary it is handed comes from the roll-up: the preview fixtures
   * build theirs by hand, and a finished card there must not grow a menu
   * either. Nothing is drawn where the surface passed no cancel at all.
   */
  const onCancelEnrolment = billing?.onCancelEnrolment;
  const cancelCase: EnrollmentCancelCase | null =
    onCancelEnrolment !== undefined && seated ? enrollment.cancelCase
      : null;
  /**
   * The line the "opens a page" chevron rides on: the card's last, read off
   * the same conditions that draw the rows below, latest-drawn first. Only a
   * card that opens a page has one, and such a card never carries a seat offer
   * or a leave link, so the footer's second row and its sentence row are the
   * only places it can end.
   */
  const chevronLine:
    | "prep"
    | "site"
    | "join"
    | "back"
    | "ended"
    | "cancellation"
    | "schedule"
    | null = !opensAPage
    ? null
    : prepBesideJoin || prepUnderSentence
      ? "prep"
      : seated && siteName !== null
        ? "site"
        : hasJoin
          ? "join"
          : backLine
            ? "back"
            : endedOn !== null
              ? "ended"
              : showsCancellation
                ? "cancellation"
                : "schedule";

  return (
    // A plain `relative` shell so the corner badge can hang off the card's edge
    // without the card's own `overflow-hidden` cutting it in half.
    <div className="relative">
      <Card
        aria-busy={leaving}
        className={cn(
          // A card is lit from its leading edge: a 2px rule at full value, on
          // the plain card ground. The rule is drawn in the neutral edge on
          // every card from the start, so a card that lights up changes colour
          // and nothing beside it moves.
          "group relative overflow-hidden border-l-2 transition-[box-shadow,opacity,border-color]",
          opensAPage && "hover:shadow-lg focus-within:shadow-lg",
          live && "border-l-act",
          // Dimmed in place while the leave is in flight, so the card that is
          // about to disappear says so without moving. Matches the treatment
          // the badge-era waitlist card used, for continuity.
          leaving && "opacity-50",
        )}
      >
        <CardContent className="flex flex-col gap-4 p-5">
          <div className="space-y-1">
            {/* The top row: the type noun on the left, and on the right the
                Live badge, then the `⋯`. Held at 20px whatever it holds — the
                badge is shorter, and the `⋯`'s tap area bleeds out of it — so
                nothing arriving here moves the name below.

                **The order on the right is load-bearing.** The badge turns on
                with the clock rather than with anything the reader did, and
                the cluster is packed against the right edge, so a badge
                arriving to the *left* of the `⋯` grows into the row's slack
                and the `⋯` holds its place to the pixel. Put after it, the
                badge would push the `⋯` out from under a finger. */}
            <div className="flex min-h-5 items-center justify-between gap-2">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {p(productType)}
              </p>
              <div className="flex shrink-0 items-center gap-2">
                {live && (
                  <Badge
                    variant="outline"
                    className="gap-1 px-2 py-0 text-[10px] uppercase tracking-wide text-success"
                  >
                    <Radio className="h-3 w-3" aria-hidden />
                    {b("live")}
                  </Badge>
                )}
                {/* Never beside the Live badge — a paused seat is not live —
                    and it arrives with the card, so it takes the same slack
                    the Live badge would. */}
                {seated && paused && (
                  <Badge
                    variant="outline"
                    className="gap-1 px-2 py-0 text-[10px] uppercase tracking-wide text-muted-foreground"
                  >
                    <Pause className="h-3 w-3" aria-hidden />
                    {/* "Away" to the child: a pause is their parent's
                        payment word, and to them it is time off. */}
                    {b(audience === "gamer" ? "away" : "paused")}
                  </Badge>
                )}
                {cancelCase !== null && onCancelEnrolment !== undefined && (
                  <CancelEnrolmentMenu
                    productName={productName}
                    clearsCornerBadge={paymentProblem}
                    flowOpen={billing?.cancelFlowOpen ?? false}
                    onOpen={
                      cancelCase.kind === "alreadyCancelled"
                        ? null
                        : () =>
                            onCancelEnrolment({
                              cancelCase,
                              productName,
                              // `null` is the parent's own seat: nobody to
                              // name, so the dialog says "you" instead.
                              gamerFirstName: childSeat?.gamerFirstName ?? null,
                              hasOnlinePart: hasVoiceRoom,
                            })
                    }
                  />
                )}
              </div>
            </div>
            {/* The name has the whole width to itself. It keeps its weight and
                loses its tone on a finished run: a parent looking for last
                term's camp still has to read the name, they just must not trip
                over it while looking for this term's. */}
            <p
              className={cn(
                "text-lg font-semibold leading-tight",
                endedOn !== null && "text-muted-foreground",
              )}
            >
              {productName}
            </p>
          </div>

          {/* The cancelled sessions the card passes over before the next one
              the Join names, as a warning panel read before anything else in
              the body — the schedule line below still claims those dates, and
              a family who misses the notice turns up for nothing. Present only
              while there are some, and only on a seat on a run still
              going, which is the only card with sessions to pass over.

              **First in the body is safe only because the dates arrive with
              the card**: they are part of the same enrollment read, so the
              panel is on the first paint or never. Fed from a read of its own,
              it would land above rows already painted and push them down —
              such a source would have to be joined to this one, not moved
              lower. */}
          {seated && <CancelledAheadNotice starts={enrollment.cancelledAhead} />}

          {/* The product's schedule in words, from the same formatter the public
              product page and the gedu dashboard use, in the viewer's zone
              wherever it appears. It is not the next session restated: the next
              session is a fact about one imminent evening, and the affordance
              that acts on it already carries it — the locked Join reads "Opens
              Thu 12 Feb at 17:00", and once it starts the corner badge says so.
              A seat booked for one date is the exception: its schedule *is*
              that one session, so the row names it as an event's card names
              its date. The row is always here: every product has a schedule. */}
          <div
            className={cn(
              "flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground",
              chevronLine === "schedule" && "pr-7",
            )}
          >
            <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0">
              {scheduleLines.map((line) => (
                <span key={line} className="block tabular-nums">
                  {line}
                </span>
              ))}
            </span>
            {chevronLine === "schedule" && <OpensAPageChevron onLastLine />}
          </div>

          {/* The parent's own cancellation, as information rather than an
              alarm: the corner means "this needs your attention", and a
              membership the parent themselves wound down is confirmation, not
              a problem — so it reads as a quiet line under the schedule, the
              same demotion the waitlist position made for the same reason. The
              date is the last session, never the billing period end — a parent
              tracks sessions, not billing instants. The line exists only on a
              cancelled card ("populated, not padded"), so cards differ in
              height by state; it cannot appear mid-read except as the direct
              echo of the parent cancelling in the portal they just came from.

              **The final covered session is named as final.** Once the walk has
              nothing left behind it, "last session 18 Mar" and the Join button
              beside it are describing the same evening, and a parent reading
              the first would have no way to tell that the second is their
              child's last one. The line says so outright instead — the same
              distinction the corner badge of the old design drew by swapping
              its whole label.

              **And once nothing is left inside the window, the line names no
              session at all.** The roll-up hands over `lastSessionStart: null`
              there, because the only date this surface could offer would be one
              projected backwards from the product's *current* schedule — and a
              club moved to another weekday mid-term makes that projection an
              evening that never ran, contradicting the stored history the club
              page shows. So the third branch states when access ends, which the
              subscription row knows outright. Strictly less information, all of
              it true. */}
          {showsCancellation && (
            <p
              className={cn(
                "flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground",
                chevronLine === "cancellation" && "pr-7",
              )}
            >
              <RefreshCwOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0">
                {cancellation.lastSessionStart === null
                  ? f("wontRenewAccessEnds", {
                      date: formatDate(cancellation.accessUntil, locale, {
                        month: "short",
                        day: "numeric",
                        timeZone,
                      }),
                    })
                  : f(
                      cancellation.isLastSession
                        ? "wontRenewLastSession"
                        : "wontRenew",
                      {
                        date: formatDate(cancellation.lastSessionStart, locale, {
                          month: "short",
                          day: "numeric",
                          timeZone,
                        }),
                      },
                    )}
              </span>
              {chevronLine === "cancellation" && <OpensAPageChevron onLastLine />}
            </p>
          )}

          {/* Four flat conditions rather than a nested chain. A run that is
              over has neither a session left to join nor a site anybody is
              travelling to, so the end date wins over all of them; the rest
              are exclusive by construction except the Join and the site, which
              a hybrid seat draws side by side — its sessions happen at the
              site and in the room at once — wrapping onto two lines where the
              row is too narrow for both.

              No minimum height: these cards stack in one column on a phone, so
              there is no grid row to square off, and every branch below puts
              something real in the row. Holding a button's worth of height under
              a single line of site text would be dead space on the majority of
              cards — and where no branch lands at all, the row itself does not
              render.

              **Every control in here lifts itself, and nothing else does.** The
              lift used to sit on the row, which also lifted the site name, the
              ended-on date and the waitlist sentence — none of them a control —
              and turned the bottom strip of most cards into a dead zone. So the
              `z-10` goes on each thing with a click of its own to receive: the
              Join or the prep affordance holding that slot, and the affordance
              again in the row beneath it. Text takes none of it. */}
          {hasFooter && (
            <div
              className={cn(
                "flex flex-col items-center gap-2",
                // Clear of the chevron's corner on both sides, so the footer
                // stays centred: only a line long enough to reach the corner
                // wraps or truncates any sooner.
                opensAPage && "px-7",
              )}
            >
              <div className="flex w-full flex-wrap items-center justify-center gap-x-4 gap-y-2">
                {endedOn !== null && (
                  // Date-only and UTC-pinned: an end date is a calendar date with no
                  // clock face on it, so it must read the same everywhere rather
                  // than tipping a day either side of a viewer's midnight.
                  <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                    <CalendarOff className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="truncate">
                      {c("endedOn", { date: formatDateOnly(endedOn, locale) })}
                    </span>
                    {chevronLine === "ended" && <OpensAPageChevron />}
                  </span>
                )}
                {endedOn === null && showsWaitlistPosition && (
                  // The place in line leads the sentence, in body text rather than
                  // on the corner: the corner is this product's grammar for "this
                  // needs attention", and a queue position is information, not a
                  // fault. `tabular-nums` so the digits keep their width when
                  // somebody ahead gives up their spot — the one number on this
                  // page that can change while a parent is looking at it.
                  //
                  // Absent entirely once a seat has been offered — see
                  // `showsWaitlistPosition` above: a family being asked whether
                  // they want the seat is not in line for it any more.
                  <span className="flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground">
                    <Hourglass className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    <span className="min-w-0 tabular-nums">
                      {w(WAITLIST_FOOTER_KEY[audience], {
                        position: waitlistPosition,
                      })}
                    </span>
                  </span>
                )}
                {hasJoin && (
                  // A control owns its clicks, so it is lifted above the
                  // stretched link covering the card — whichever of the two
                  // controls this slot is holding. The lift is a span of its
                  // own inside a plain one, because the chevron beside it has
                  // to find its place against the card, not against the lift.
                  <span className="flex items-center">
                    <span className="relative z-10">
                      {prepInJoinSlot ? (
                        // **Button for button, in one slot.** The locked Join is
                        // inert and says only what the schedule row above it has
                        // already said, so while there is a guide to read it
                        // gives the slot up — and takes it straight back when the
                        // family says they are ready. Same slot, same size, so
                        // the swap that follows the storage read moves nothing on
                        // the card and nothing in the column of cards below it.
                        <TopicPrepAffordance
                          variant="button"
                          plan={prepPlan}
                          onReady={prepDismissal.markReady}
                        />
                      ) : (
                        <JoinVoiceButton
                          voiceRoom={voiceRoom}
                          voiceIsOpen={joinOpen}
                          voiceHref={voiceHref}
                          // Present only on a *child's* card seen by their
                          // parent, where joining means switching account first.
                          // Passing nothing leaves the button the plain link it
                          // has always been — which is the child's own card, and
                          // equally the parent's own seat, where the room is
                          // already gated on the person clicking.
                          onJoinClick={childSeat?.onJoinClick}
                          opensDate={formatDate(nextSessionStart, locale, {
                            weekday: "short",
                            month: "short",
                            day: "numeric",
                            timeZone,
                          })}
                          opensTime={formatTime(
                            nextSessionStart,
                            locale,
                            timeZone,
                          )}
                        />
                      )}
                    </span>
                    {chevronLine === "join" && <OpensAPageChevron />}
                  </span>
                )}
                {/* The Join's slot on a paused seat: the session the child
                    comes back to, stated as the locked Join states its
                    session — weekday, date and time, in the viewer's zone.
                    Never drawn with a Join, so the two never share the row. */}
                {backLine && (
                  <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                    <CalendarClock className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="truncate tabular-nums">
                      {f("firstSessionBack", {
                        date: formatDate(firstSessionBackAt, locale, {
                          weekday: "short",
                          month: "short",
                          day: "numeric",
                          timeZone,
                        }),
                        time: formatTime(firstSessionBackAt, locale, timeZone),
                      })}
                    </span>
                    {chevronLine === "back" && <OpensAPageChevron />}
                  </span>
                )}
                {/* The site is the product's, so a seat not yet in a group
                    names it like any other. It is carried exactly when the
                    gamers attend one, so a hybrid card names it after its
                    Join. */}
                {seated && siteName !== null && (
                  <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                    <MapPin className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="truncate">{siteName}</span>
                    {chevronLine === "site" && <OpensAPageChevron />}
                  </span>
                )}
              </div>

              {/* The prep affordance's other two homes, both of them this
                  second row — under whatever the row above ended up saying.

                  **Beside a lit Join it is a muted text link**, the same
                  treatment the leave-waitlist affordance takes and for the same
                  reason: the card has one loud thing on it and that thing is
                  the room, which is open now and is never gated or dressed
                  down by anything this feature does.

                  **On a card with no Join it is the button**, because there is
                  nothing else on the card to be quieter than: an in-person card
                  names its building, which is not something to do.

                  It arrives after mount rather than being reserved, and the
                  cost is named rather than hidden: the button appears one tick
                  after hydration and grows the card downward, pushing the cards
                  below it down the column. The alternative was a button's worth
                  of hole held open under the footer of every card whose family
                  has already said they are ready — permanent dead space on the
                  common card, to save a shift on the first visit of a card that
                  has not been dismissed yet. It lands at the very end of the
                  footer, which is where the layout's slack already is, and
                  nothing above it moves. */}
              {(prepBesideJoin || prepUnderSentence) && (
                <span className="flex items-center">
                  <span className="relative z-10">
                    <TopicPrepAffordance
                      variant={prepBesideJoin ? "link" : "button"}
                      plan={prepPlan}
                      onReady={prepDismissal.markReady}
                    />
                  </span>
                  {chevronLine === "prep" && <OpensAPageChevron />}
                </span>
              )}

              {/* Under the sentence it acts on, not over the corner. The
                  design this replaced put it in the corner, where the product's
                  grammar reserves the space for an alarm the parent must act on
                  — and a queue place is not one. Down here it is the exact
                  counterpart of the Join on a live card: the single interactive
                  thing on an otherwise inert card, sitting in the same zone,
                  reading as an offer rather than a warning. No `z-10` needed,
                  because the card it appears on renders no stretched anchor for
                  it to sit above. */}
              {onLeaveWaitlist !== undefined &&
                billing !== null &&
                // Hidden while a seat is being offered. "No, thank you" in the
                // block below is the same act with better words on it — it
                // deletes the queue place either way, and it also tells staff
                // the seat is free again — so two destructive links a
                // centimetre apart would be one of them silently doing less.
                seatOffer === null && (
                  <LeaveWaitlistLink
                    productName={productName}
                    // `null` is the parent's own seat: nobody to name, so the
                    // dialog says "you" instead.
                    gamerFirstName={childSeat?.gamerFirstName ?? null}
                    leaving={leaving}
                    onConfirm={onLeaveWaitlist}
                  />
                )}
            </div>
          )}

          {/* **Last in the card, and the order is load-bearing.** An offer
              lands on a card that is already on screen — a background refetch,
              or a page a parent left open — so anywhere further up it would
              push the eyebrow, the product's name and the schedule down the
              viewport while somebody was reading them. At the end of the run it
              grows into the card's own slack instead, and everything already
              painted inside the card holds its place. It also reads right
              there, as the one thing on this card there is to do.

              **What it does not do is cost nothing, and the remainder is worth
              naming.** This card sits in a vertical stack of cards, so the
              block appearing makes the card taller and pushes every card below
              it down the page — while the footer above shrinks in the same
              edit, because both of the things it had to say are superseded by
              the block: the place in line (their turn is up, so they are not in
              line) and the leave link ("No, thank you" is the same act with
              better words on it). All of it is one snapshot's worth of change
              and all of it is on data's own schedule, which is
              the kind this rule does not permit. End-of-run is the best of the
              three options rather than a clean one: reserving the block's space
              on every waitlisted card would hold a hole open on the many cards
              that never receive an offer, and putting it higher would move the
              card's own contents as well as the cards below. What is bought is
              that nothing *inside* the card moves under the reader; what is
              paid is the stack below it. A later tidy-up that reorders this on
              aesthetic grounds gives back the bought half silently. */}
          {seatOffer !== null && (
            <SeatOfferBlock
              offer={seatOffer}
              gamerFirstName={childSeat?.gamerFirstName ?? null}
              // A child sees that a seat has opened and that a parent has been
              // asked; only the parent may answer. The route and the database
              // both key the answer on the purchasing customer, so a button on
              // the gamer's copy could produce nothing but a refusal.
              onRespond={billing !== null ? onRespondToSeatOffer : undefined}
            />
          )}
        </CardContent>

        {/* The whole card, as one link — an empty anchor stretched over it, named
            by the product it opens. The ring is inset because the card clips its
            own overflow, so keyboard focus lights the card's edge rather than
            being shaved off it. Sits below the Join, which lifts itself with
            `z-10` to keep receiving its own clicks. A waitlisted card and an
            unplaced one render no anchor at all — neither has a page behind it
            yet. */}
        {opensAPage && (
          <MaybeInertLink
            href={openHref}
            aria-label={productName}
            className="absolute inset-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-act"
          />
        )}
      </Card>

      {/* Outside the card, over its corner, so it never eats a click meant for
          the card body. The corner carries exactly one thing: an alarm the
          parent can act on. Information — the waitlist position, the
          won't-renew line — lives in the card body instead. */}
      {/* A failing card is a live seat's subscription, so a badged card
          always holds the seat the portal session is opened for. */}
      {billing !== null && paymentProblem && liveSeatId !== null && (
        <PaymentProblemBadge
          seatId={liveSeatId}
          // The badge's own audience is about who may open a portal, which is
          // the account holder in both adult cases — a parent's own seat is
          // billed to exactly the same Stripe customer as their child's.
          audience="customer"
          showAlert
          paused={paused}
          onOpenPortal={billing.onOpenPortal}
          // 2px higher over a card with a `⋯`, so the badge ends where the
          // `⋯`'s tap area begins rather than over it.
          className={cancelCase !== null ? "-top-2.5" : undefined}
        />
      )}
    </div>
  );
}

/**
 * The "opens a page" chevron, in the card's bottom-right corner.
 *
 * **Placed by the line it rides on, not by a measurement.** It is absolutely
 * positioned with only its right edge set, so it sits 20px in from the card's
 * edge — under the `⋯` column — while its height is left to its *static
 * position*: where it would have landed as the only item of the flex line it
 * is written into. Written into the card's last line, it is centred on that
 * line whatever the line holds — a 36px button, a 20px line of text, the last
 * line of a row that wrapped — and nothing in the line moves for it, because
 * an absolute box takes no room. That only holds while nothing between it and
 * the card is positioned, which is why the lifted controls beside it are
 * wrapped in a plain span of their own.
 *
 * `onLastLine` is for a row of text that may wrap: it sits on the row's bottom
 * line, the height of one line of the card's text, rather than on the middle
 * of the whole row.
 *
 * Decorative: the stretched link is what is named and focused, so the chevron
 * is hidden from assistive technology and lets every click through.
 */
function OpensAPageChevron({ onLastLine = false }: { onLastLine?: boolean }) {
  return (
    <ChevronRight
      aria-hidden
      className={cn(
        "pointer-events-none absolute right-5 h-5 w-5 text-muted-foreground transition-transform group-focus-within:translate-x-0.5 group-hover:translate-x-0.5",
        onLastLine ? "self-end" : "self-center",
      )}
    />
  );
}

/** React's key for the cancel menu's one row — never rendered. */
const CANCEL_MENU_ITEM_KEY = "cancel";

/**
 * The `⋯` and its one row — the card's half of cancelling. The dialog the row
 * opens is the page's (`onCancelEnrolment`).
 *
 * **A seat already cancelled gets a disabled row that opens nothing.** Its
 * subscription is already set to stop, so there is nothing left to cancel: the
 * row says "Already cancelled", muted and announced as unavailable, and
 * choosing it only closes the menu. The label is the whole of what it says.
 *
 * Private to the card for the same reason the leave link is: the menu's name
 * carries the product, and where the trigger sits is a statement about the
 * card's own top row.
 */
function CancelEnrolmentMenu({
  productName,
  clearsCornerBadge,
  flowOpen,
  onOpen,
}: {
  productName: string;
  /** The card wears the payment badge over its corner. */
  clearsCornerBadge: boolean;
  /** The dialog the row opened is up. */
  flowOpen: boolean;
  /** Open the cancel dialog, or `null` where the place is already cancelled. */
  onOpen: (() => void) | null;
}) {
  const t = useTranslations("parent.cancelEnrolment");

  return (
    <CardMenu
      label={t("menu.moreOptions", { product: productName })}
      items={[
        onOpen === null
          ? {
              key: CANCEL_MENU_ITEM_KEY,
              label: t("menu.alreadyCancelled"),
              disabled: true,
            }
          : {
              key: CANCEL_MENU_ITEM_KEY,
              label: t("menu.trigger"),
              onSelect: onOpen,
            },
      ]}
      flowOpen={flowOpen}
      // The top row is a 20px line, and the payment badge hangs over the
      // card's corner when there is one.
      trigger={clearsCornerBadge ? "lineUnderCornerBadge" : "line"}
      // The card clips its own overflow, so a panel hanging inside it would
      // be cut off at the card's edge.
      portal
      aboveStretchedLink
    />
  );
}

/**
 * "Get ready", plus the dialog it opens — the card's half of the prep guide.
 *
 * **Two shapes, one act.** The button is what a card offers when it has no
 * other action on it; the link is what it offers beside a lit Join, in the
 * muted treatment the leave-waitlist affordance already established for
 * "something quiet you may do here". Same words, same dialog, same dismissal:
 * the shape is a statement about what else is on the card, never about what
 * the affordance does.
 *
 * **Only the dialog's own affirmative dismisses.** Escape, the backdrop and a
 * plain close leave the affordance standing, so a parent who opens the guide
 * to check one step and closes it again has not accidentally thrown it away.
 *
 * Private to the card for the same reason the leave link is: the placement is
 * defined relative to a footer this card owns, and the two shapes are a
 * statement about this card's other affordances. The dialog itself is shared,
 * because a second surface offering the guide is offering the same guide.
 */
function TopicPrepAffordance({
  variant,
  plan,
  onReady,
}: {
  /** `button` where the card has no other action; `link` beside a lit Join. */
  variant: "button" | "link";
  /** The guide behind it, resolved once by the card that offers it. */
  plan: TopicPrepPlan;
  /** Record the dismissal. Fired by the dialog's affirmative and nothing else. */
  onReady: () => void;
}) {
  const t = useTranslations("topicPrep");
  const [open, setOpen] = useState(false);

  return (
    <>
      {variant === "button" ? (
        <Button size="sm" onClick={() => setOpen(true)}>
          {t("triggerLabel")}
        </Button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded text-xs font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-act"
        >
          {t("triggerLabel")}
        </button>
      )}

      <TopicPrepDialog
        open={open}
        onOpenChange={setOpen}
        plan={plan}
        onReady={onReady}
      />
    </>
  );
}

/**
 * "Leave waitlist", as a quiet text link under the queue sentence, plus the
 * confirm dialog it opens.
 *
 * **Muted, never destructive, until the dialog.** Nothing is wrong with a place
 * in line, so the affordance that opens the decision stays as quiet as the
 * sentence above it; the red belongs on the confirm button, where the
 * irreversible choice is actually made. The dialog carries the one thing a
 * parent will not think of on their own — rejoining puts them at the back — as
 * the same destructive callout the admin group panel uses.
 *
 * Private to the card because the card is the only thing that can draw it: the
 * copy names the product and, on a child's seat, the child; and the placement is
 * defined relative to a footer sentence that exists nowhere else.
 */
function LeaveWaitlistLink({
  productName,
  gamerFirstName,
  leaving,
  onConfirm,
}: {
  productName: string;
  /**
   * Whose place it is, or `null` when it is the reader's own.
   *
   * The dialog is an overlay above the whole page and has no heading of its own
   * to borrow, so "Aino will lose their place in line" has to name her, or the
   * parent of three children is being asked to confirm something irreversible
   * about an unnamed one. On their own seat there is nobody to name and naming
   * them anyway would have the page addressing the reader in the third person.
   */
  gamerFirstName: string | null;
  /** The leave is in flight — locks the link; the card carries the dimming. */
  leaving: boolean;
  onConfirm: () => void;
}) {
  const t = useTranslations("parent.waitlist.leave");
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={leaving}
        className="rounded text-xs font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-act disabled:cursor-default disabled:hover:text-muted-foreground"
      >
        {t("trigger")}
      </button>

      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("confirmTitle")}
        description={
          gamerFirstName === null
            ? t("confirmDescriptionSelf", { product: productName })
            : t("confirmDescription", {
                name: gamerFirstName,
                product: productName,
              })
        }
        confirmLabel={t("confirmCta")}
        onConfirm={onConfirm}
      >
        <Alert variant="destructive">
          <AlertDescription>{t("backOfLineWarning")}</AlertDescription>
        </Alert>
      </ConfirmDialog>
    </>
  );
}
