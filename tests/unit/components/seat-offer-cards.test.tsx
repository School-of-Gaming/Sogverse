import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { WaitlistCard } from "@/components/admin/products/groups/waitlist-card";
import { EnrollmentCard } from "@/components/family/EnrollmentCard";
import { NO_TOPIC_PREP_READY } from "@/components/topic-prep/topic-prep-cookie";
import type { FamilyEnrollmentSummary } from "@/components/family/enrollment-rollup";
import { groupWaitlistEntry } from "../../mocks/groups-panel";

/**
 * What an offer looks like on the two cards that draw one.
 *
 * The comparison behind it is tested on its own (`seat-offer-state.test.ts`);
 * this file is about the decisions only a rendered card makes, and there are
 * five of them worth pinning:
 *
 *  1. **A live offer replaces the Invite button.** That absence *is* the
 *     double-send guard an admin can see, and it is invisible to any test of
 *     the pure rules.
 *  2. **An expired one brings the button back**, because the database allows a
 *     re-offer and an admin who is not shown that has lost the seat.
 *  3. **A family card mounted on an already-lapsed offer draws no block at
 *     all**, while one whose offer lapses *under the reader* keeps its block in
 *     place. Same data, opposite answers, decided by which of them the card was
 *     mounted on — the whole of the no-shift-on-time's-schedule rule here.
 *  4. **The leave-waitlist link steps aside while an offer stands**, because
 *     "No, thank you" is the same act with the right words on it — and so does
 *     the place in line, because a family whose turn has come up is not in line
 *     any more.
 *  5. **Disabled and spinning are two states.** The buttons stay inert through
 *     a refusal and the spinner does not, and the spinner sits on whichever
 *     button was pressed — neither is visible to anything but a render.
 */

// Keys echo, so an assertion names the copy the card reached for rather than
// the wording in messages/.
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string, values?: Record<string, unknown>) => {
      const full = namespace ? `${namespace}.${key}` : key;
      return values ? `${full}(${JSON.stringify(values)})` : full;
    };
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

// The two providers both cards read. Stubbed rather than wrapped, so a case
// can move the clock without a provider re-render getting in the way.
const clock = vi.hoisted(() => ({ now: new Date() }));
vi.mock("@/providers", () => ({
  useNow: () => clock.now,
  useTimezone: () => "Europe/Helsinki",
  // The family card reads the viewer's id to key the prep guide's dismissal.
  // Nothing here is about that guide — these cards are waitlisted, which is the
  // one state that never offers it — but the read happens on every card.
  useAuth: () => ({ user: { id: "viewer-1", email: null } }),
}));

// dnd-kit and the chip are the waitlist card's other half and are not what this
// file is about.
vi.mock("@dnd-kit/core", () => ({
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
}));
vi.mock("@/components/admin/products/board/board-card", () => ({
  BoardCard: ({ card }: { card: { firstName: string } }) => (
    <div>{card.firstName}</div>
  ),
}));

const NOW = new Date("2026-08-26T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

/**
 * An offer as the database hands it back: the stamp, and the deadline its
 * `seat_offer_deadline` computed field states. The cards read the deadline and
 * never work one out from the stamp.
 */
interface Offer {
  sentAt: string;
  deadline: string;
}

function offer(sentAtMs: number, deadlineMs: number): Offer {
  return {
    sentAt: new Date(sentAtMs).toISOString(),
    deadline: new Date(deadlineMs).toISOString(),
  };
}

const OFFERED_TWO_DAYS_AGO = offer(
  NOW.getTime() - 2 * DAY,
  NOW.getTime() + 3 * DAY,
);
/**
 * Sent an hour ago on an event whose booking closes one minute from `NOW` —
 * a deadline far short of five days after the stamp, so a card that worked the
 * deadline out from the stamp would read days left where there is a minute.
 */
const OFFERED_ALMOST_OUT = offer(
  NOW.getTime() - 60 * 60 * 1000,
  NOW.getTime() + 60_000,
);
const OFFERED_AND_LAPSED = offer(
  NOW.getTime() - 5 * DAY - 60_000,
  NOW.getTime() - 60_000,
);

const WAITLIST_ENTRY_ID = "0d4dd1e6-2e0b-4ee6-8f6f-6d3d3f7d3f0b";
const PARTICIPANT_ID = "a3a1d0f9-6b3f-4c3d-9a1e-2f0b7c5d8e41";

beforeEach(() => {
  clock.now = NOW;
});

// ---------------------------------------------------------------------------
// The admin waitlist card
// ---------------------------------------------------------------------------

function queued(seatOffer: Offer | null) {
  return groupWaitlistEntry(WAITLIST_ENTRY_ID, {
    participant_id: PARTICIPANT_ID,
    seat_offer_sent_at: seatOffer?.sentAt ?? null,
    seat_offer_deadline: seatOffer?.deadline ?? null,
  });
}

function renderWaitlist(
  seatOffer: Offer | null,
  seatOffers: Parameters<typeof WaitlistCard>[0]["seatOffers"] = {
    kind: "available",
  },
  onSendSeatOffer?: (waitlistEntryId: string) => Promise<void>,
) {
  render(
    <WaitlistCard
      entries={[queued(seatOffer)]}
      pendingChipIds={new Set()}
      gamePlatform={null}
      robloxRenders={undefined}
      seatOffers={seatOffers}
      onSendSeatOffer={onSendSeatOffer}
    />,
  );
}

const PANEL = "admin.products.groupsPanel.waitlist.seatOffer";

describe("WaitlistCard — the offer states", () => {
  it("offers Invite on a queued row nobody has asked yet", () => {
    renderWaitlist(null, { kind: "available" }, vi.fn());
    expect(screen.getByText(`${PANEL}.invite`)).toBeTruthy();
    expect(screen.queryByText(`${PANEL}.noAnswer`)).toBeNull();
  });

  it("replaces the button with the time left while an offer is live", () => {
    renderWaitlist(OFFERED_TWO_DAYS_AGO, { kind: "available" }, vi.fn());

    // Three days of a five-day window, and — the load-bearing half — no way to
    // press Invite again.
    expect(screen.getByText(`${PANEL}.leftDays({"count":3})`)).toBeTruthy();
    expect(screen.queryByText(`${PANEL}.invite`)).toBeNull();
    expect(screen.queryByText(`${PANEL}.inviteAgain`)).toBeNull();
  });

  it("counts down to the deadline it is handed, and stops inside the last hour", () => {
    renderWaitlist(OFFERED_ALMOST_OUT, { kind: "available" }, vi.fn());
    expect(screen.getByText(`${PANEL}.leftLastHour`)).toBeTruthy();
  });

  it("says nobody answered, and lets the admin ask again", () => {
    renderWaitlist(OFFERED_AND_LAPSED, { kind: "available" }, vi.fn());
    expect(screen.getByText(`${PANEL}.noAnswer`)).toBeTruthy();
    expect(screen.getByText(`${PANEL}.inviteAgain`)).toBeTruthy();
  });

  it("commits the button on the click and holds it there", async () => {
    // The promise never settles, which is the whole point: between the click
    // and the refetched snapshot there must be no frame where the button is
    // pressable again.
    const send = vi.fn(() => new Promise<void>(() => {}));
    renderWaitlist(null, { kind: "available" }, send);

    const button = screen.getByText(`${PANEL}.invite`).closest("button");
    await act(async () => {
      button?.click();
    });

    expect(send).toHaveBeenCalledWith(WAITLIST_ENTRY_ID);
    expect(
      screen.getByText(`${PANEL}.invite`).closest("button")?.disabled,
    ).toBe(true);
  });

  it("draws nothing at all on a paid product", () => {
    // Not a disabled button and not a note: the refusal is a property of the
    // product, and repeating it down the length of a queue is noise an admin
    // can do nothing with.
    renderWaitlist(null, { kind: "unavailable" }, vi.fn());
    expect(screen.queryByText(`${PANEL}.invite`)).toBeNull();
    expect(screen.queryByText(new RegExp(`${PANEL}.needsOneGroup`))).toBeNull();
  });

  it("explains the group count once, below the queue rather than above it", () => {
    renderWaitlist(null, { kind: "needsOneGroup", groupCount: 2 }, vi.fn());

    expect(screen.queryByText(`${PANEL}.invite`)).toBeNull();
    expect(
      screen.getByText(`${PANEL}.needsOneGroup({"count":2})`),
    ).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// The family's own card
// ---------------------------------------------------------------------------

const FAMILY = "parent.waitlist.seatOffer";

function waitlistedEnrollment(
  seatOffer: Offer | null,
): FamilyEnrollmentSummary {
  return {
    id: WAITLIST_ENTRY_ID,
    liveSeatId: null,
    productName: "Fortnite Creative Club",
    productType: "consumer_club",
    topic: "fortnite",
    deliveryMode: "online",
    voiceRoom: { mode: "sogverse" },
    // A queue place carries no prep window: it never offers the guide, so
    // there is nothing to bound. See the roll-up.
    prepWindowEnd: null,
    nextSessionStart: null,
    nextSessionEnd: null,
    cancelledAhead: [],
    hasVoiceRoom: true,
    voiceHref: "#",
    siteName: null,
    openHref: "#",
    endDate: null,
    timezone: "Europe/Helsinki",
    seatEndedOn: null,
    waitlistPosition: 3,
    seatOfferSentAt: seatOffer?.sentAt ?? null,
    seatOfferDeadline: seatOffer?.deadline ?? null,
    awaiting: false,
    paymentProblem: false,
    paused: false,
    firstSessionBackAt: null,
    cancellation: null,
    cancelCase: null,
    scheduleLines: [],
  };
}

function renderFamilyCard(
  seatOffer: Offer | null,
  onRespondToSeatOffer?: (
    accept: boolean,
  ) => Promise<"accepted" | "declined" | "expired">,
) {
  return render(
    <EnrollmentCard
      enrollment={waitlistedEnrollment(seatOffer)}
      prepDismissed={NO_TOPIC_PREP_READY}
      audience="customer"
      gamerFirstName="Aino"
      onLeaveWaitlist={() => {}}
      onRespondToSeatOffer={onRespondToSeatOffer}
    />,
  );
}

describe("EnrollmentCard — the family's seat offer", () => {
  it("draws the block, with both answers, while the offer is live", () => {
    renderFamilyCard(OFFERED_TWO_DAYS_AGO, vi.fn());

    expect(screen.getByText(`${FAMILY}.title`)).toBeTruthy();
    expect(screen.getByText(`${FAMILY}.accept`)).toBeTruthy();
    expect(screen.getByText(`${FAMILY}.decline`)).toBeTruthy();
  });

  it("stands the leave link down while an offer is live", () => {
    // Two destructive affordances a centimetre apart would be one of them
    // silently doing less: declining also tells staff the seat is free.
    renderFamilyCard(OFFERED_TWO_DAYS_AGO, vi.fn());
    expect(screen.queryByText("parent.waitlist.leave.trigger")).toBeNull();

    // …and it is back on an ordinary queue place.
    screen.getByText(`${FAMILY}.title`);
  });

  it("keeps the leave link on a queue place with no offer", () => {
    renderFamilyCard(null, vi.fn());
    expect(screen.getByText("parent.waitlist.leave.trigger")).toBeTruthy();
    expect(screen.queryByText(`${FAMILY}.title`)).toBeNull();
  });

  /**
   * The two halves of the supersession, pinned against each other. "You're #3
   * in line" and "a seat has opened, will you take it?" answer the same
   * question and only the second is still true — so the position line is a
   * property of *not* having an offer, and nothing else on the card may bring
   * it back.
   */
  it("drops the place in line while an offer stands, and keeps it otherwise", () => {
    const position = `parent.waitlist.footerReassuranceCustomer({"position":3})`;

    const { unmount } = renderFamilyCard(OFFERED_TWO_DAYS_AGO, vi.fn());
    expect(screen.getByText(`${FAMILY}.title`)).toBeTruthy();
    expect(screen.queryByText(position)).toBeNull();
    unmount();

    renderFamilyCard(null, vi.fn());
    expect(screen.getByText(position)).toBeTruthy();
  });

  /**
   * The latch reaches this too. A block held in place because the window closed
   * under the reader is still a block saying a seat was offered, and a position
   * reappearing beneath it would be the page changing on the clock's own
   * schedule — the exact move the latch exists to prevent.
   */
  it("keeps the place in line away while the lapsed block is still latched", () => {
    const { rerender } = renderFamilyCard(OFFERED_ALMOST_OUT, vi.fn());

    act(() => {
      clock.now = new Date(NOW.getTime() + 120_000);
    });
    rerender(
      <EnrollmentCard
        enrollment={waitlistedEnrollment(OFFERED_ALMOST_OUT)}
        prepDismissed={NO_TOPIC_PREP_READY}
        audience="customer"
        gamerFirstName="Aino"
        onLeaveWaitlist={() => {}}
        onRespondToSeatOffer={vi.fn()}
      />,
    );

    expect(screen.getByText(`${FAMILY}.lapsed`)).toBeTruthy();
    expect(
      screen.queryByText(`parent.waitlist.footerReassuranceCustomer({"position":3})`),
    ).toBeNull();
  });

  it("draws no block at all for an offer that lapsed before the visit", () => {
    // History, not a question. There is nothing to answer and nothing to say.
    renderFamilyCard(OFFERED_AND_LAPSED, vi.fn());
    expect(screen.queryByText(`${FAMILY}.title`)).toBeNull();
    expect(screen.getByText("parent.waitlist.leave.trigger")).toBeTruthy();
  });

  /**
   * The window binds accepting and nothing else, and the two buttons
   * are where that shows on this card: the seat can no longer be claimed, but
   * a family telling us they cannot come is news we want whenever it arrives
   * and is the one answer that frees the row. So Accept goes inert and Decline
   * stays live — asserted as a pair, because either one alone would pass while
   * the rule was half implemented.
   */
  it("keeps the block in place when the window closes, and keeps Decline live", () => {
    const { rerender } = renderFamilyCard(OFFERED_ALMOST_OUT, vi.fn());
    expect(screen.getByText(`${FAMILY}.accept`)).toBeTruthy();

    // The clock crosses the deadline. Nothing the parent did.
    act(() => {
      clock.now = new Date(NOW.getTime() + 120_000);
    });
    rerender(
      <EnrollmentCard
        enrollment={waitlistedEnrollment(OFFERED_ALMOST_OUT)}
        prepDismissed={NO_TOPIC_PREP_READY}
        audience="customer"
        gamerFirstName="Aino"
        onLeaveWaitlist={() => {}}
        onRespondToSeatOffer={vi.fn()}
      />,
    );

    // Same block, same buttons, same place — and the block now says so.
    expect(screen.getByText(`${FAMILY}.lapsed`)).toBeTruthy();
    expect(
      screen.getByText(`${FAMILY}.accept`).closest("button")?.disabled,
    ).toBe(true);
    expect(
      screen.getByText(`${FAMILY}.decline`).closest("button")?.disabled,
    ).toBe(false);
  });

  /**
   * The same split on a card that reached the lapsed state through a SERVER
   * REFUSAL rather than through the clock. The two routes in are different —
   * one is the deadline passing under the reader, the other is an `expired`
   * answer to a press — and the committing latch is what tells them apart:
   * held, as it is for every other terminal answer, it leaves Decline dead on
   * exactly the visit where the parent has just proved they are trying to
   * answer. So the latch clears here and nowhere else.
   *
   * `invalid` is deliberately not the same case and keeps the latch: there the
   * row itself is gone, nothing pressed could succeed, and the refetch takes
   * the block away.
   */
  it("leaves Decline pressable after the server refuses a late accept", async () => {
    const respond = vi.fn().mockResolvedValue("expired" as const);
    const { container } = renderFamilyCard(OFFERED_ALMOST_OUT, respond);

    await act(async () => {
      screen.getByText(`${FAMILY}.accept`).closest("button")?.click();
    });

    expect(respond).toHaveBeenCalledWith(true);
    expect(screen.getByText(`${FAMILY}.lapsed`)).toBeTruthy();
    // The seat cannot be claimed any more…
    expect(
      screen.getByText(`${FAMILY}.accept`).closest("button")?.disabled,
    ).toBe(true);
    // …and the one answer the window never governed is still there to give.
    expect(
      screen.getByText(`${FAMILY}.decline`).closest("button")?.disabled,
    ).toBe(false);
    // Nothing is still in flight, so nothing may still be spinning — the
    // clearing latch must not bring a spinner back with it.
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  it("draws a server refusal as the lapsed state rather than an error", async () => {
    // The parent pressed after the window closed. The server says `expired`,
    // which is an answer and not a fault, so the block flips exactly as it
    // would have on the clock alone.
    const respond = vi.fn().mockResolvedValue("expired" as const);
    const { container } = renderFamilyCard(OFFERED_ALMOST_OUT, respond);

    await act(async () => {
      screen.getByText(`${FAMILY}.accept`).closest("button")?.click();
    });

    expect(respond).toHaveBeenCalledWith(true);
    expect(screen.getByText(`${FAMILY}.lapsed`)).toBeTruthy();
    expect(
      screen.queryByText(new RegExp(`${FAMILY}.error`)),
    ).toBeNull();

    // The buttons stay inert — that latch survives the refusal on purpose —
    // but nothing is still working, so nothing may still be spinning. The two
    // used to be one flag, and this state was the one where that showed.
    expect(container.querySelector(".animate-spin")).toBeNull();
    expect(
      screen.getByText(`${FAMILY}.accept`).closest("button")?.disabled,
    ).toBe(true);
  });

  it("spins the button the parent actually pressed", async () => {
    // Declining goes through a confirmation that closes on confirm, so the
    // block is on screen for the whole of the request — and the spinner has to
    // be on Decline, not on the button nobody touched. The promise never
    // settles, which is what holds the in-flight frame still to look at.
    const respond = vi.fn(() => new Promise<"declined">(() => {}));
    renderFamilyCard(OFFERED_TWO_DAYS_AGO, respond);

    await act(async () => {
      screen.getByText(`${FAMILY}.decline`).closest("button")?.click();
    });
    await act(async () => {
      screen.getByText(`${FAMILY}.confirmCta`).closest("button")?.click();
    });

    expect(respond).toHaveBeenCalledWith(false);
    expect(
      screen
        .getByText(`${FAMILY}.decline`)
        .closest("button")
        ?.querySelector(".animate-spin"),
    ).toBeTruthy();
    expect(
      screen
        .getByText(`${FAMILY}.accept`)
        .closest("button")
        ?.querySelector(".animate-spin"),
    ).toBeNull();
    // Both inert either way: one answer is in flight and the other must not be
    // reachable behind it.
    expect(
      screen.getByText(`${FAMILY}.accept`).closest("button")?.disabled,
    ).toBe(true);
  });

  it("offers the child their own copy to read and no way to answer it", () => {
    // The respond route is authorized to the purchasing parent, so a button
    // here could only ever produce a refusal.
    render(
      <EnrollmentCard
        enrollment={waitlistedEnrollment(OFFERED_TWO_DAYS_AGO)}
        prepDismissed={NO_TOPIC_PREP_READY}
        audience="gamer"
      />,
    );

    expect(screen.getByText(`${FAMILY}.bodyGamer`)).toBeTruthy();
    expect(screen.queryByText(`${FAMILY}.accept`)).toBeNull();
  });
});
