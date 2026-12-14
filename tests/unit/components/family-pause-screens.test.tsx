import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enFamilyProduct from "@/../messages/en/familyProduct.json";
import enFamilyEnrollment from "@/../messages/en/familyEnrollment.json";
import enProductType from "@/../messages/en/productType.json";
import enCommon from "@/../messages/en/common.json";
import enSessionBadge from "@/../messages/en/sessionBadge.json";
import enSessionFeed from "@/../messages/en/sessionFeed.json";
import enVoiceButton from "@/../messages/en/voiceButton.json";
import enActivityCard from "@/../messages/en/activityCard.json";
import enParent from "@/../messages/en/parent.json";
import enTopicPrep from "@/../messages/en/topicPrep.json";
import { EnrollmentCard } from "@/components/family/EnrollmentCard";
import type { FamilyEnrollmentSummary } from "@/components/family/enrollment-rollup";
import {
  FamilyProductPageBody,
  type FamilyProductPageAudience,
} from "@/components/family/product-page/FamilyProductPageBody";
import { buildFamilySessionFeed } from "@/lib/family-session-feed";
import { INERT_HREF } from "@/lib/constants/routes";
import type { FamilyFeedSession } from "@/services/family-product-feed/family-product-feed.contracts";
import { NowProvider } from "@/providers/now-provider";
import { TimezoneProvider } from "@/providers/timezone-provider";
import { planSessions } from "../../mocks/planned-sessions";

/**
 * ============================================================================
 * What a family sees while a child's club is paused.
 * ============================================================================
 *
 * - **The card stays, marked paused, with the first session back in the Join's
 *   slot and no Join.** A pause whose restart payment failed keeps all of that
 *   and wears the payment badge, worded for that case. The child's own card
 *   says the same minus the badge, and reads "Away" rather than "Paused".
 * - **A pause only scheduled ahead leaves the card as it was.** Its Join still
 *   stands; it just never names a session the pause covers.
 * - **The club page lists the sessions inside the pause, marked paused, never
 *   as the next one, with no Join while paused** — and every report stays
 *   readable.
 */

const messages = {
  familyProduct: enFamilyProduct,
  familyEnrollment: enFamilyEnrollment,
  productType: enProductType,
  common: enCommon,
  sessionBadge: enSessionBadge,
  sessionFeed: enSessionFeed,
  voiceButton: enVoiceButton,
  activityCard: enActivityCard,
  parent: enParent,
  topicPrep: enTopicPrep,
};

/** Tuesday 17 March 2026, 11:00 Helsinki. The club meets Mondays at 16:30. */
const NOW = new Date("2026-03-17T09:00:00.000Z");
const TZ = "Europe/Helsinki";
/** Real generated UUIDs: they seed identicons. */
const AINO = { id: "a085e922-7f74-4f6f-b614-71369cb05e6e", firstName: "Aino" };
const SEAT_ID = "5d0e8f61-2b9a-4c1e-9f7d-3a6b8c2e4f10";
const GROUP = "0b7f3c52-61a4-4d0e-9c8b-2f5e7a1d9c36";

/** Monday 30 March 2026, 16:30 Helsinki — after the clocks went forward. */
const BACK = new Date("2026-03-30T13:30:00.000Z");

afterEach(cleanup);

// Times are instants shown in the viewer's zone, and the provider's seed only
// answers the first render, so the runtime zone is pinned for this file.
beforeAll(() => {
  vi.stubEnv("TZ", TZ);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

// The card's prep guide keys its dismissal to whoever is reading; nothing
// here is about that, so the reader is anybody.
vi.mock("@/providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers")>()),
  useAuth: () => ({ user: { id: "viewer", email: undefined } }),
}));

function withProviders(node: React.ReactNode, now: Date = NOW) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <TimezoneProvider initialTimezone={TZ}>
        <NowProvider initialNow={now}>{node}</NowProvider>
      </TimezoneProvider>
    </NextIntlClientProvider>
  );
}

/* -------------------------------------------------------------------------- */
/*  The card                                                                  */
/* -------------------------------------------------------------------------- */

function summary(
  overrides: Partial<FamilyEnrollmentSummary> = {},
): FamilyEnrollmentSummary {
  return {
    id: "c27f4e90-1b3d-4a5e-8f6a-2d9c0b1e3f47",
    liveSeatId: SEAT_ID,
    productName: "Minecraft Club",
    productType: "consumer_club",
    topic: "esports",
    deliveryMode: "online",
    voiceRoom: { mode: "sogverse" },
    prepWindowEnd: null,
    nextSessionStart: new Date("2026-03-23T14:30:00.000Z"),
    nextSessionEnd: new Date("2026-03-23T16:00:00.000Z"),
    cancelledAhead: [],
    hasVoiceRoom: true,
    voiceHref: INERT_HREF,
    siteName: null,
    openHref: INERT_HREF,
    endDate: null,
    timezone: TZ,
    seatEndedOn: null,
    waitlistPosition: null,
    seatOfferSentAt: null,
    seatOfferDeadline: null,
    awaiting: false,
    paymentProblem: false,
    paused: false,
    firstSessionBackAt: null,
    cancellation: null,
    cancelCase: null,
    scheduleLines: ["Monday · 16:30–18:00"],
    ...overrides,
  };
}

/** The roll-up's paused card: its next session is the first session back. */
const PAUSED = {
  paused: true,
  firstSessionBackAt: BACK,
  nextSessionStart: BACK,
  nextSessionEnd: new Date(BACK.getTime() + 5_400_000),
} as const;

/** The prep guide is dismissed, so the Join's slot holds only the Join. */
const PREP_READY = new Set([SEAT_ID]);

function renderCard(
  enrollment: FamilyEnrollmentSummary,
  audience: "customer" | "gamer" = "customer",
) {
  return render(
    withProviders(
      audience === "gamer" ? (
        <EnrollmentCard
          enrollment={enrollment}
          prepDismissed={PREP_READY}
          audience="gamer"
        />
      ) : (
        <EnrollmentCard
          enrollment={enrollment}
          prepDismissed={PREP_READY}
          audience="customer"
          gamerFirstName="Aino"
          onOpenPortal={vi.fn()}
          onJoinClick={vi.fn()}
        />
      ),
    ),
  );
}

const joinButton = () => screen.queryByRole("button", { name: /^Opens/ });
const backLine = () => screen.queryByText(/^Back on /);
const pausedMarker = () => screen.queryByText(enSessionBadge.paused);
const awayMarker = () => screen.queryByText("Away");

describe("the My SOG card", () => {
  it("draws a running club as before: a Join, no marker", () => {
    // A pause only scheduled ahead reaches the card as this too: not paused,
    // with the roll-up's next session, which steps over the paused ones (the
    // roll-up's own tests cover that).
    renderCard(summary());
    expect(joinButton()).not.toBeNull();
    expect(pausedMarker()).toBeNull();
    expect(backLine()).toBeNull();
  });

  it("paused: the marker, the first session back with its time, and no Join", () => {
    renderCard(summary(PAUSED));
    expect(pausedMarker()).not.toBeNull();
    expect(joinButton()).toBeNull();
    const line = backLine();
    // The first session back's own date: every fixture session starts at
    // 16:30, so a bare "30" would be satisfied by the time alone.
    expect(line?.textContent).toMatch(/30 Mar/);
    // In the viewer's zone: 16:30 in Helsinki.
    expect(line?.textContent).toMatch(/16:30/);
    expect(
      screen.queryByRole("button", { name: enParent.billing.alert.tooltip }),
    ).toBeNull();
  });

  it("paused by hand with no return: the marker alone, no date and no Join", () => {
    renderCard(
      summary({
        paused: true,
        firstSessionBackAt: null,
        nextSessionStart: null,
        nextSessionEnd: null,
      }),
    );
    expect(pausedMarker()).not.toBeNull();
    expect(backLine()).toBeNull();
    expect(joinButton()).toBeNull();
  });

  it("overdue: still paused, and the payment badge worded for a restart", () => {
    renderCard(
      summary({
        paused: true,
        paymentProblem: true,
        firstSessionBackAt: null,
        nextSessionStart: null,
        nextSessionEnd: null,
      }),
    );
    expect(pausedMarker()).not.toBeNull();
    expect(joinButton()).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: enParent.billing.alert.pausedTooltip,
      }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: enParent.billing.alert.tooltip }),
    ).toBeNull();
  });

  it("a failing card on a running club keeps the card's own wording", () => {
    renderCard(summary({ paymentProblem: true }));
    expect(
      screen.queryByRole("button", { name: enParent.billing.alert.tooltip }),
    ).not.toBeNull();
  });

  it("the child's own card: away, back on its date, and nothing about payment", () => {
    renderCard(summary({ ...PAUSED, paymentProblem: true }), "gamer");
    // A planned absence to the child: "Away", never the parent's "Paused".
    expect(awayMarker()).not.toBeNull();
    expect(pausedMarker()).toBeNull();
    expect(screen.queryByText(/paus/i)).toBeNull();
    expect(backLine()?.textContent).toMatch(/30 Mar/);
    expect(joinButton()).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: enParent.billing.alert.pausedTooltip,
      }),
    ).toBeNull();
    expect(screen.queryByRole("img", { name: /ask a parent/i })).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/*  The club page                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The Monday plan, with the dates a pause of the seat covers flagged: the
 * spring term, or an open-ended club planned well past the eight-session
 * horizon, as the document carries one.
 */
function plan(pausedDates: readonly string[], openEnded: boolean, now: Date) {
  return planSessions({
    timezone: TZ,
    slots: [{ weekday: 0, startTime: "16:30", durationMinutes: 90 }],
    startDate: "2026-02-02",
    endDate: openEnded ? null : "2026-04-27",
    now,
    openEndedDays: 200,
  }).map((session) => ({
    ...session,
    paused: pausedDates.includes(session.date),
  }));
}

function storedRow(
  sessionDate: string,
  startsAt: string,
  endsAt: string,
  report: string,
): FamilyFeedSession {
  return {
    id: `row-${sessionDate}`,
    session_date: sessionDate,
    starts_at: startsAt,
    ends_at: endsAt,
    report,
    updated_by: null,
    updated_by_first_name: null,
    images: [],
    attendance: null,
  };
}

function renderPage(args: {
  audience: FamilyProductPageAudience;
  pausedDates: readonly string[];
  paused: boolean;
  firstSessionBackAt?: Date | null;
  paymentProblem?: boolean;
  sessions?: FamilyFeedSession[];
  openEnded?: boolean;
  now?: Date;
}) {
  const openEnded = args.openEnded ?? false;
  const now = args.now ?? NOW;
  const plannedSessions = plan(args.pausedDates, openEnded, now);
  const entries = buildFamilySessionFeed({
    groupId: GROUP,
    plannedSessions,
    openEnded,
    sessions: args.sessions ?? [],
    cancellations: [],
    holidayBreaks: [],
    now,
  });
  return render(
    withProviders(
      <FamilyProductPageBody
        audience={args.audience}
        productName="Minecraft Club"
        schedule={{
          product_type: "consumer_club",
          timezone: TZ,
          start_date: "2026-02-02",
          end_date: openEnded ? null : "2026-04-27",
          schedule_slots: [
            { weekday: 0, start_time: "16:30", duration_minutes: 90 },
          ],
        }}
        plannedSessions={plannedSessions}
        deliveryMode="online"
        voiceRoom={{ mode: "sogverse" }}
        participant={AINO}
        group={{ name: null, fallbackOrdinal: null }}
        paymentProblem={args.paymentProblem ?? false}
        paused={args.paused}
        firstSessionBackAt={args.firstSessionBackAt ?? null}
        gedus={[]}
        groupPublicNote={null}
        creations={[]}
        site={null}
        voiceHref={{ pathname: "/voice/group/[id]", params: { id: GROUP } }}
        onJoinClick={vi.fn()}
        entries={entries}
        sourceTimeZone={TZ}
      />,
      now,
    ),
  );
}

/** The next ten Mondays, 23 March to 25 May: more than the eight-session horizon. */
const TEN_MONDAYS = [
  "2026-03-23",
  "2026-03-30",
  "2026-04-06",
  "2026-04-13",
  "2026-04-20",
  "2026-04-27",
  "2026-05-04",
  "2026-05-11",
  "2026-05-18",
  "2026-05-25",
];

/** Three months of Mondays, 23 March to 15 June; back on 22 June. */
const THREE_MONTHS = [...TEN_MONDAYS, "2026-06-01", "2026-06-08", "2026-06-15"];

/** Two Mondays skipped: 16 March (behind), 23 March (ahead); back on the 30th. */
const PAUSED_DATES = ["2026-03-16", "2026-03-23"];

describe("the club page", () => {
  it("paused: says so with the first session back, and draws no Join", () => {
    renderPage({
      audience: "customer",
      pausedDates: PAUSED_DATES,
      paused: true,
      firstSessionBackAt: BACK,
    });
    expect(screen.queryByText(/^This club is paused\. The place is kept/)?.textContent).toMatch(
      /30 Mar at 16:30/,
    );
    expect(joinButton()).toBeNull();
  });

  it("marks the session inside the pause and keeps Next for the first one back", () => {
    renderPage({
      audience: "customer",
      pausedDates: PAUSED_DATES,
      paused: true,
      firstSessionBackAt: BACK,
    });
    expect(screen.getAllByText("Paused")).toHaveLength(1);
    expect(screen.queryByText("Away")).toBeNull();
    expect(screen.getAllByText(enSessionBadge.nextSession)).toHaveLength(1);
  });

  it("keeps reports readable, the one written during the pause included", () => {
    renderPage({
      audience: "customer",
      pausedDates: PAUSED_DATES,
      paused: true,
      firstSessionBackAt: BACK,
      sessions: [
        storedRow(
          "2026-03-16",
          "2026-03-16T14:30:00.000Z",
          "2026-03-16T16:00:00.000Z",
          "We built a lighthouse.",
        ),
      ],
    });
    expect(screen.queryByText("We built a lighthouse.")).not.toBeNull();
  });

  it("paused with no return: a notice with no date", () => {
    renderPage({
      audience: "self",
      pausedDates: ["2026-03-23", "2026-03-30", "2026-04-06"],
      paused: true,
    });
    expect(screen.queryByText(enFamilyProduct.pausedNoticeNoDate)).not.toBeNull();
    expect(joinButton()).toBeNull();
  });

  it("overdue: the restart notice for the parent, naming the child", () => {
    renderPage({
      audience: "customer",
      pausedDates: ["2026-03-23", "2026-03-30"],
      paused: true,
      paymentProblem: true,
    });
    expect(screen.queryByText(/didn’t go through.*Aino can come back/)).not.toBeNull();
    expect(screen.queryByText(/update your card/)).toBeNull();
  });

  it("overdue on the child's page: only that they are away", () => {
    renderPage({
      audience: "gamer",
      pausedDates: ["2026-03-23", "2026-03-30"],
      paused: true,
      paymentProblem: true,
    });
    expect(
      screen.queryByText(
        "You’re away from this club for now. Your place is saved for you.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText(/payment|Pay /i)).toBeNull();
  });

  it("the child's page with a date: away in their own words, the sessions tagged Away, and no Join", () => {
    renderPage({
      audience: "gamer",
      pausedDates: PAUSED_DATES,
      paused: true,
      firstSessionBackAt: BACK,
    });
    expect(
      screen.queryByText(
        /^You’re away from this club for now, and your place is saved for you\. You’re back on /,
      )?.textContent,
    ).toMatch(/30 Mar at 16:30\.$/);
    expect(screen.getAllByText("Away")).toHaveLength(1);
    expect(screen.queryByText(enSessionBadge.paused)).toBeNull();
    expect(screen.queryByText(/paus/i)).toBeNull();
    expect(joinButton()).toBeNull();
  });

  it("a pause only scheduled ahead: the Join stays and names the session after it", () => {
    renderPage({
      audience: "customer",
      pausedDates: ["2026-03-23"],
      paused: false,
    });
    expect(screen.queryByText(/^This club is paused/)).toBeNull();
    const join = joinButton();
    expect(join?.textContent).toMatch(/30 Mar/);
    expect(screen.getAllByText(enSessionBadge.paused)).toHaveLength(1);
  });

  it("a scheduled pause longer than the horizon still leaves a Join, naming the first session after it", () => {
    renderPage({
      audience: "customer",
      pausedDates: TEN_MONDAYS,
      paused: false,
      openEnded: true,
    });
    expect(joinButton()?.textContent).toMatch(/1 Jun/);
  });

  it("a three-month pause lists through to the first session back, and marks it next", () => {
    renderPage({
      audience: "customer",
      pausedDates: THREE_MONTHS,
      paused: true,
      firstSessionBackAt: new Date("2026-06-22T13:30:00.000Z"),
      openEnded: true,
    });
    expect(screen.getAllByText(enSessionBadge.paused)).toHaveLength(13);
    const next = screen.getByText(enSessionBadge.nextSession);
    expect(next.closest("li")?.textContent).toMatch(/22 Jun/);
  });

  it("paused while a session runs: that session is neither Live nor next", () => {
    // Monday 23 March, 17:00 Helsinki: the session has been running half an
    // hour, and the pause began during it, so it is not paused throughout.
    renderPage({
      audience: "customer",
      pausedDates: ["2026-03-30"],
      paused: true,
      firstSessionBackAt: new Date("2026-04-06T13:30:00.000Z"),
      now: new Date("2026-03-23T15:00:00.000Z"),
    });
    expect(screen.queryByText(enSessionBadge.live)).toBeNull();
    expect(screen.getAllByText(enSessionBadge.paused)).toHaveLength(2);
    const next = screen.getByText(enSessionBadge.nextSession);
    expect(next.closest("li")?.textContent).toMatch(/6 Apr/);
  });
});
