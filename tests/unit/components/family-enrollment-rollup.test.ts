import { describe, expect, it } from "vitest";
import {
  enrollmentEndedOn,
  enrollmentLiveness,
  rollUpFamilyEnrollments,
  rollUpGamerEnrollments,
  sortFamilyEnrollments,
  toFamilyEnrollments,
  topicPrepWindowEnd,
  type FamilyEnrollmentSummary,
} from "@/components/family/enrollment-rollup";
import type { SupportedLocale } from "@/lib/constants/locales";
import type { FamilyMember } from "@/services/family/family.service";
import type {
  MyEnrollmentRow,
  MyWaitlistRow,
} from "@/services/enrollments/enrollments.service";
import type { DeliveryMode, ProductTranslation } from "@/types";
import { INERT_HREF, type AppHref } from "@/lib/constants/routes";
import { planSessions } from "../../mocks/planned-sessions";

/**
 * The order of a child's cards is the order their week actually runs, and it is
 * the one thing about the family dashboards a reader cannot recover for
 * themselves: the cards carry a schedule sentence, not a rank. So what is
 * pinned here is the banding — what is happening before what is waiting before
 * what is over — and the soonest-session ordering inside the running band, which
 * is the rule the top of the page is built on.
 *
 * Every case is expressed as ids in, ids out, so a fixture says only what the
 * sort is allowed to read: the next session, the end date, and the name that
 * breaks a tie.
 *
 * The second half of the file covers the mapping that *produces* those
 * summaries out of the two service reads: which row becomes which state, and
 * where a cancelled membership stops.
 */

const TZ = "Europe/Helsinki";

/** Mid-afternoon on a Wednesday, well clear of any local midnight. */
const NOW = new Date("2026-02-11T13:00:00Z");

/** Minutes from `NOW`, as an instant. */
function fromNow(minutes: number): Date {
  return new Date(NOW.getTime() + minutes * 60_000);
}

/**
 * One enrollment, named by its id, carrying only what the sort reads. Sessions
 * are given as minutes from `NOW` so a case reads as "an hour out" rather than
 * as a timestamp somebody has to date-check.
 */
function enrollment(
  id: string,
  fields: {
    startsInMinutes?: number;
    endDate?: string;
    productName?: string;
  } = {},
): FamilyEnrollmentSummary {
  const start =
    fields.startsInMinutes === undefined
      ? null
      : fromNow(fields.startsInMinutes);
  return {
    id,
    liveSeatId: null,
    productName: fields.productName ?? id,
    productType: "consumer_club",
    // Neither is read by the sort; both are required of the shape, and the
    // card is where they mean anything.
    topic: "minecraft_java",
    deliveryMode: "online",
    voiceRoom: { mode: "sogverse" },
    // Not read by the sort either; the window rule has its own describe below.
    prepWindowEnd: null,
    nextSessionStart: start,
    nextSessionEnd: start === null ? null : new Date(start.getTime() + 5_400_000),
    cancelledAhead: [],
    hasVoiceRoom: true,
    voiceHref: "#",
    siteName: null,
    openHref: INERT_HREF,
    endDate: fields.endDate ?? null,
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
    scheduleLines: [],
  };
}

function sortedIds(
  enrollments: readonly FamilyEnrollmentSummary[],
  locale: SupportedLocale = "en",
): string[] {
  return sortFamilyEnrollments(enrollments, NOW, locale).map(
    (e) => e.id,
  );
}

/** One card of each band, deliberately built in the wrong order. */
const RUNNING = enrollment("running", { startsInMinutes: 60 });
const WAITING = enrollment("waiting");
const FINISHED = enrollment("finished", { endDate: "2026-01-31" });

describe("sortFamilyEnrollments — bands", () => {
  const cases: { name: string; input: FamilyEnrollmentSummary[] }[] = [
    { name: "already in order", input: [RUNNING, WAITING, FINISHED] },
    { name: "exactly reversed", input: [FINISHED, WAITING, RUNNING] },
    { name: "finished first", input: [FINISHED, RUNNING, WAITING] },
    { name: "waiting first", input: [WAITING, FINISHED, RUNNING] },
  ];

  it.each(cases)(
    "puts running before waiting before finished ($name)",
    ({ input }) => {
      expect(sortedIds(input)).toEqual(["running", "waiting", "finished"]);
    },
  );

  // A run with an end date still ahead of it is not finished, whatever its
  // schedule looks like — the band is a fact about the date, not about whether
  // anything is left on the calendar.
  it("keeps a dated run that has not ended yet out of the finished band", () => {
    const dated = enrollment("dated", {
      startsInMinutes: 120,
      endDate: "2026-06-30",
    });
    expect(sortedIds([WAITING, dated])).toEqual(["dated", "waiting"]);
  });

  // The endedness test needs both halves: a product whose last day has passed
  // but which still has a session on the books is somebody's data problem, and
  // the card that says "this is happening" has to win over the one that says
  // "this is over".
  it("treats a past end date with a session still ahead as running", () => {
    const contradictory = enrollment("contradictory", {
      startsInMinutes: 30,
      endDate: "2026-01-31",
    });
    expect(sortedIds([FINISHED, contradictory])).toEqual([
      "contradictory",
      "finished",
    ]);
  });
});

describe("sortFamilyEnrollments — inside a band", () => {
  // The whole point of the running band: tonight's club is above next Monday's,
  // however they arrived.
  it("orders the running band by soonest session", () => {
    const input = [
      enrollment("next-week", { startsInMinutes: 60 * 24 * 7 }),
      enrollment("tonight", { startsInMinutes: 180 }),
      enrollment("tomorrow", { startsInMinutes: 60 * 24 }),
      enrollment("in-an-hour", { startsInMinutes: 60 }),
    ];
    expect(sortedIds(input)).toEqual([
      "in-an-hour",
      "tonight",
      "tomorrow",
      "next-week",
    ]);
  });

  // Two clubs on the same evening have no ordering of their own, so the name is
  // the tiebreak — stable, and the same on every render.
  it("falls back to the product name when two sessions start together", () => {
    const input = [
      enrollment("beta", { startsInMinutes: 90, productName: "Roblox Club" }),
      enrollment("alpha", { startsInMinutes: 90, productName: "Minecraft Club" }),
    ];
    expect(sortedIds(input)).toEqual(["alpha", "beta"]);
  });

  // Product names are user-visible text in the viewer's language, so the
  // tiebreak has to collate the way that viewer's alphabet does. Ä is a letter
  // of its own at the end of the Finnish alphabet, not a decorated A, and the
  // runtime default gets that wrong for every non-Finnish server that renders
  // a Finnish family's first paint.
  it("collates the name tiebreak in the viewer's locale, not the runtime's", () => {
    const input = [
      enrollment("umlaut", { startsInMinutes: 90, productName: "Ämpäri Club" }),
      enrollment("bee", { startsInMinutes: 90, productName: "Bomb Club" }),
    ];
    expect(sortedIds(input, "fi")).toEqual(["bee", "umlaut"]);
    expect(sortedIds(input, "en")).toEqual(["umlaut", "bee"]);
  });

  // Inside the finished band the most recent run leads: a camp that ended last
  // week is what a parent is looking for, not one from two years ago.
  it("orders the finished band most-recently-ended first", () => {
    const input = [
      enrollment("last-year", { endDate: "2025-06-30" }),
      enrollment("last-week", { endDate: "2026-02-06" }),
      enrollment("last-month", { endDate: "2026-01-10" }),
    ];
    expect(sortedIds(input)).toEqual(["last-week", "last-month", "last-year"]);
  });
});

// ---------------------------------------------------------------------------
// Service rows → summaries
// ---------------------------------------------------------------------------

/**
 * The mapping's fixtures are deliberately scheduled in **UTC**, so a slot's
 * weekday and clock face are the same numbers the assertions read back and no
 * case needs a zone conversion done in the reader's head. The one thing that is
 * not about clock arithmetic — that a cancelled membership stops where the
 * money stopped — is expressed as instants, which are zoneless anyway.
 */

const PRODUCT_TZ = "UTC";
const AINO = "4c66fc68-a0e9-42de-8245-563c7edf8314";
const OTSO = "13ab5d23-716f-4ecb-8958-67acbd3820e6";
const PARENT = "9c39bfb5-67de-4bed-832d-ecb629c5298f";
const GROUP = "33333333-3333-3333-3333-333333333333";

/** Friday 17:00-18:30 UTC — the first one after NOW is Fri 2026-02-13. */
const FRIDAY_SLOT = { weekday: 4, startTime: "17:00", durationMinutes: 90 };
const FIRST_FRIDAY = "2026-02-13T17:00:00.000Z";
const THIRD_FRIDAY = "2026-02-27T17:00:00.000Z";
/** The last one *before* NOW — what a used-up paid window falls back to. */
const PREVIOUS_FRIDAY = "2026-02-06T17:00:00.000Z";

function translations(name: string): ProductTranslation[] {
  return [
    {
      locale: "en",
      name,
      short_description: "",
      long_description: null,
      voice_join_instructions: null,
      product_id: "p",
      created_at: "",
      updated_at: "",
    },
  ];
}

/**
 * Where a fixture's product starts, and so its plan: well before any seat
 * stamp a case uses, as the database's span reaches back to the day the seat
 * became the family's.
 */
const PLAN_FROM = "2025-10-01";

/**
 * One seat. Its plan is laid out from the fixture's slots and date bounds the
 * way the database plans them, with `cancelledDates` — the dates the seat's
 * group cancelled — flagged in it, so a case states a schedule and a
 * cancellation rather than a list of instants.
 */
function sessionRow(
  overrides: Partial<Omit<MyEnrollmentRow, "product" | "plan">> & {
    product?: Partial<MyEnrollmentRow["product"]>;
    cancelledDates?: readonly string[];
    /** The dates a pause of the seat covers, flagged as the read flags them. */
    pausedDates?: readonly string[];
  } = {},
): MyEnrollmentRow {
  const {
    product: productOverrides,
    cancelledDates = [],
    pausedDates = [],
    ...rest
  } = overrides;
  const product: MyEnrollmentRow["product"] = {
    id: "product-1",
    type: "consumer_club",
    topic: "minecraft_java",
    timezone: PRODUCT_TZ,
    startDate: PLAN_FROM,
    endDate: null,
    deliveryMode: "online",
    voiceRoom: { mode: "sogverse" },
    site: null,
    translations: translations("Minecraft Explorers Club"),
    ...(productOverrides ?? {}),
  };
  const slots = rest.slots ?? [FRIDAY_SLOT];
  const cancelled = new Set(cancelledDates);
  const plan = planSessions({
    timezone: product.timezone,
    slots,
    startDate: product.startDate,
    endDate: product.endDate,
    now: NOW,
  }).map((session) => ({
    ...session,
    cancelled: cancelled.has(session.date),
    paused: pausedDates.includes(session.date),
  }));
  return {
    enrollmentId: "enrollment-1",
    liveSeatId: "seat-1",
    participant: { id: AINO, firstName: "Aino" },
    product,
    groupId: overrides.groupId === undefined ? GROUP : overrides.groupId,
    // A seat taken a fortnight ago and placed the same day — the ordinary
    // shape, and far enough back that the prep window's own cases can move it
    // without the other cases caring.
    seatStartedAt: new Date("2026-01-28T09:00:00.000Z"),
    sessionDate: null,
    placedAt: new Date("2026-01-28T09:00:00.000Z"),
    endedAt: null,
    slots,
    paymentProblem: false,
    paused: false,
    firstSessionBackAt: null,
    subscriptionEndsAt: null,
    seatPayment: null,
    plan,
    ...rest,
  };
}

function waitlistRow(
  overrides: Partial<Omit<MyWaitlistRow, "product">> & {
    product?: Partial<MyWaitlistRow["product"]>;
  } = {},
): MyWaitlistRow {
  const { product, ...rest } = overrides;
  return {
    waitlistEntryId: "waitlist-1",
    participant: { id: AINO, firstName: "Aino" },
    product: {
      type: "consumer_club",
      topic: "fortnite",
      timezone: PRODUCT_TZ,
      startDate: PLAN_FROM,
      endDate: null,
      deliveryMode: "online",
      voiceRoom: { mode: "sogverse" },
      translations: translations("Fortnite Creative Club"),
      ...(product ?? {}),
    },
    slots: [FRIDAY_SLOT],
    sessionDate: null,
    plan: [],
    position: 3,
    // No seat has been offered to this family, which is the ordinary case for
    // a queue place — the roll-up carries the stamp through untouched, and the
    // card is what decides whether to draw anything from it.
    seatOfferSentAt: null,
    seatOfferDeadline: null,
    ...rest,
  };
}

function mapOne(
  args: {
    sessionRows?: MyEnrollmentRow[];
    waitlistRows?: MyWaitlistRow[];
    openHref?: (e: { enrollmentId: string }) => AppHref;
  } = {},
): FamilyEnrollmentSummary {
  const entries = toFamilyEnrollments({
    sessionRows: args.sessionRows ?? [],
    waitlistRows: args.waitlistRows ?? [],
    now: NOW,
    locale: "en",
    timeZone: "UTC",
    openHref: args.openHref,
  });
  expect(entries).toHaveLength(1);
  return entries[0].enrollment;
}

describe("toFamilyEnrollments — a seat", () => {
  it("names the next occurrence and points the Join at the group's room", () => {
    const summary = mapOne({ sessionRows: [sessionRow()] });
    expect(summary.nextSessionStart?.toISOString()).toBe(FIRST_FRIDAY);
    expect(summary.nextSessionEnd?.toISOString()).toBe(
      "2026-02-13T18:30:00.000Z",
    );
    expect(summary.hasVoiceRoom).toBe(true);
    expect(summary.voiceHref).toEqual({
      pathname: "/voice/group/[id]",
      params: { id: GROUP },
    });
    expect(summary.awaiting).toBe(false);
    expect(summary.waitlistPosition).toBeNull();
  });

  it("states the product's cadence in words", () => {
    expect(mapOne({ sessionRows: [sessionRow()] }).scheduleLines).toEqual([
      "Friday · 17:00–18:30",
    ]);
  });

  // The card opens a page that does not exist yet, so the mapping asks its
  // caller rather than inventing a route — and answers "#" when nobody does.
  it("resolves the open href through the seam, defaulting to inert", () => {
    expect(mapOne({ sessionRows: [sessionRow()] }).openHref).toBe(INERT_HREF);
    expect(
      mapOne({
        sessionRows: [sessionRow()],
        openHref: (e) => ({
          pathname: "/parent/clubs/[id]",
          params: { id: e.enrollmentId },
        }),
      }).openHref,
    ).toEqual({
      pathname: "/parent/clubs/[id]",
      params: { id: "enrollment-1" },
    });
  });

  /**
   * The two facts the prep affordance is decided from, carried untouched on
   * both kinds of row — including the waitlist row, where the card will draw
   * nothing from them. A queue place still describes a real product, and
   * inventing a topic or a form for it would be stating something untrue about
   * the thing the family is queueing for.
   *
   * `deliveryMode` travels whole beside `hasVoiceRoom` rather than being read
   * off it: the prep guide asks the mode two questions of its own, and the
   * assertion is what keeps a later divergence from silently printing the
   * in-person guide on an online club.
   */
  it("carries the topic and the product's form onto both kinds of card", () => {
    const seat = mapOne({
      sessionRows: [
        sessionRow({ product: { topic: "roblox_studio", deliveryMode: "in_person" } }),
      ],
    });
    expect(seat.topic).toBe("roblox_studio");
    expect(seat.deliveryMode).toBe("in_person");

    const queued = mapOne({
      waitlistRows: [waitlistRow({ product: { topic: "pokemon_go" } })],
    });
    expect(queued.topic).toBe("pokemon_go");
    expect(queued.deliveryMode).toBe("online");
  });

  it("names the site on an in-person product and never on an online one", () => {
    const site = { name: "Kirjasto Oodi", name_i18n: null };
    expect(
      mapOne({
        sessionRows: [sessionRow({ product: { deliveryMode: "in_person", site } })],
      }).siteName,
    ).toBe("Kirjasto Oodi");
    // An online product has no building, whatever the row carries.
    expect(
      mapOne({ sessionRows: [sessionRow({ product: { deliveryMode: "online", site } })] })
        .siteName,
    ).toBeNull();
  });

  it("gives a hybrid seat both the voice room and the site", () => {
    // Hybrid is hybrid for everyone on it: the gamers meet at the site and the
    // sessions are joined in the room too, so the card carries the Join's
    // destination and names the building beside it.
    const site = { name: "Kallion ala-aste", name_i18n: null };
    const seat = mapOne({
      sessionRows: [sessionRow({ product: { deliveryMode: "hybrid", site } })],
    });
    expect(seat.deliveryMode).toBe("hybrid");
    expect(seat.hasVoiceRoom).toBe(true);
    expect(seat.voiceHref).not.toBe(INERT_HREF);
    expect(seat.siteName).toBe("Kallion ala-aste");
  });

  it("resolves the site name into the viewer's locale", () => {
    const entries = toFamilyEnrollments({
      sessionRows: [
        sessionRow({
          product: {
            deliveryMode: "in_person",
            site: { name: "Helsinki", name_i18n: { sv: "Helsingfors" } },
          },
        }),
      ],
      waitlistRows: [],
      now: NOW,
      locale: "sv",
      timeZone: "UTC",
    });
    expect(entries[0].enrollment.siteName).toBe("Helsingfors");
  });
});

describe("toFamilyEnrollments — cancelled sessions", () => {
  const SECOND_FRIDAY = "2026-02-20T17:00:00.000Z";

  it("names the next session that runs, skipping a cancelled one", () => {
    const summary = mapOne({
      sessionRows: [sessionRow({ cancelledDates: ["2026-02-13"] })],
    });
    expect(summary.nextSessionStart?.toISOString()).toBe(SECOND_FRIDAY);
    expect(summary.cancelledAhead.map((d) => d.toISOString())).toEqual([
      FIRST_FRIDAY,
    ]);
  });

  it("names every cancelled session before the next one, soonest first", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({ cancelledDates: ["2026-02-13", "2026-02-20"] }),
      ],
    });
    expect(summary.nextSessionStart?.toISOString()).toBe(THIRD_FRIDAY);
    expect(summary.cancelledAhead.map((d) => d.toISOString())).toEqual([
      FIRST_FRIDAY,
      SECOND_FRIDAY,
    ]);
  });

  it("says nothing about a cancellation after the next session", () => {
    const summary = mapOne({
      sessionRows: [sessionRow({ cancelledDates: ["2026-02-20"] })],
    });
    expect(summary.nextSessionStart?.toISOString()).toBe(FIRST_FRIDAY);
    expect(summary.cancelledAhead).toEqual([]);
  });

  it("never lights the Join for a cancelled session in progress", () => {
    // Wednesday 12:30–14:00 UTC: NOW (13:00) is in the middle of it.
    const now = { weekday: 2, startTime: "12:30", durationMinutes: 90 };
    const running = mapOne({ sessionRows: [sessionRow({ slots: [now] })] });
    expect(enrollmentLiveness(running, NOW).voiceIsOpen).toBe(true);

    const cancelled = mapOne({
      sessionRows: [
        sessionRow({ slots: [now], cancelledDates: ["2026-02-11"] }),
      ],
    });
    expect(cancelled.nextSessionStart?.toISOString()).toBe(
      "2026-02-18T12:30:00.000Z",
    );
    expect(enrollmentLiveness(cancelled, NOW)).toEqual({
      inProgress: false,
      voiceIsOpen: false,
    });
    expect(cancelled.cancelledAhead.map((d) => d.toISOString())).toEqual([
      "2026-02-11T12:30:00.000Z",
    ]);
  });

  it("has no next session when every one left is cancelled, and names them all", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          product: { endDate: "2026-02-20" },
          cancelledDates: ["2026-02-13", "2026-02-20"],
        }),
      ],
    });
    expect(summary.nextSessionStart).toBeNull();
    expect(summary.cancelledAhead).toHaveLength(2);
  });

  it("never names a cancelled session as a winding-down membership's last", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          subscriptionEndsAt: new Date("2026-02-28T00:00:00Z"),
          cancelledDates: ["2026-02-27"],
        }),
      ],
    });
    expect(summary.cancellation?.lastSessionStart?.toISOString()).toBe(
      SECOND_FRIDAY,
    );
  });
});

describe("toFamilyEnrollments — an unplaced seat", () => {
  // The whole point of the state: the seat is real and the schedule is real,
  // but there is no group, so there is nothing to join and nothing to open.
  it("is awaiting, with a schedule, an inert room and no page", () => {
    const summary = mapOne({ sessionRows: [sessionRow({ groupId: null })] });
    expect(summary.awaiting).toBe(true);
    expect(summary.nextSessionStart?.toISOString()).toBe(FIRST_FRIDAY);
    expect(summary.scheduleLines).not.toEqual([]);
    expect(summary.voiceHref).toBe("#");
    expect(summary.openHref).toBe(INERT_HREF);
  });

  it("keeps the open href inert even when the caller offers one", () => {
    expect(
      mapOne({
        sessionRows: [sessionRow({ groupId: null })],
        openHref: () => ({
          pathname: "/parent/clubs/[id]",
          params: { id: "anything" },
        }),
      }).openHref,
    ).toBe("#");
  });
});

/**
 * An unplaced seat cannot open a room, so its locked Join must never name a
 * session whose window has opened: once one has, the card names the next. The
 * room opens five minutes before the start, so the first Friday's window opens
 * at 16:55.
 */
describe("toFamilyEnrollments — an unplaced seat's next session", () => {
  const SECOND_FRIDAY = "2026-02-20T17:00:00.000Z";

  function nextAt(
    at: string,
    groupId: string | null,
    cancelledDates?: string[],
    deliveryMode: DeliveryMode = "online",
  ) {
    const [entry] = toFamilyEnrollments({
      sessionRows: [
        sessionRow({ groupId, cancelledDates, product: { deliveryMode, site: null } }),
      ],
      waitlistRows: [],
      now: new Date(at),
      locale: "en",
      timeZone: "UTC",
    });
    return entry.enrollment;
  }

  it("names the following week's session while this week's is running", () => {
    expect(
      nextAt("2026-02-13T17:30:00Z", null).nextSessionStart?.toISOString(),
    ).toBe(SECOND_FRIDAY);
  });

  it("rolls on the moment the window opens, not when the session starts", () => {
    expect(
      nextAt("2026-02-13T16:55:00Z", null).nextSessionStart?.toISOString(),
    ).toBe(SECOND_FRIDAY);
    expect(
      nextAt("2026-02-13T16:54:59Z", null).nextSessionStart?.toISOString(),
    ).toBe(FIRST_FRIDAY);
  });

  it("leaves a placed seat on the session in progress", () => {
    expect(
      nextAt("2026-02-13T17:30:00Z", GROUP).nextSessionStart?.toISOString(),
    ).toBe(FIRST_FRIDAY);
  });

  it("leaves an unplaced in-person seat on the session in progress, having no Join to lock", () => {
    expect(
      nextAt("2026-02-13T17:30:00Z", null, undefined, "in_person").nextSessionStart?.toISOString(),
    ).toBe(FIRST_FRIDAY);
  });

  it("names only the cancelled sessions before the one it shows", () => {
    const summary = nextAt("2026-02-13T17:30:00Z", null, [
      "2026-02-13",
      "2026-02-20",
    ]);
    expect(summary.nextSessionStart?.toISOString()).toBe(THIRD_FRIDAY);
    expect(summary.cancelledAhead.map((d) => d.toISOString())).toEqual([
      SECOND_FRIDAY,
    ]);
  });
});

describe("toFamilyEnrollments — a paused seat", () => {
  // Paused from before NOW through the next two Fridays; back on the 27th.
  const PAUSED = ["2026-02-13", "2026-02-20"];

  it("is paused, names the first session back, and points at it next", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          pausedDates: PAUSED,
          paused: true,
          firstSessionBackAt: new Date(THIRD_FRIDAY),
        }),
      ],
    });
    expect(summary.paused).toBe(true);
    expect(summary.firstSessionBackAt?.toISOString()).toBe(THIRD_FRIDAY);
    // A paused session is never the next one, nor a cancelled one ahead.
    expect(summary.nextSessionStart?.toISOString()).toBe(THIRD_FRIDAY);
    expect(summary.cancelledAhead).toEqual([]);
    expect(summary.paymentProblem).toBe(false);
  });

  it("overdue: stays paused with no date, nothing next, and the payment problem", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          // Once the planned resume passes unpaid, every session is paused.
          pausedDates: ["2026-02-13", "2026-02-20", "2026-02-27", "2026-03-06"],
          product: { endDate: "2026-03-06" },
          paused: true,
          firstSessionBackAt: null,
          paymentProblem: true,
        }),
      ],
    });
    expect(summary.paused).toBe(true);
    expect(summary.firstSessionBackAt).toBeNull();
    expect(summary.nextSessionStart).toBeNull();
    expect(summary.paymentProblem).toBe(true);
  });

  it("made by hand with no return: paused, no date, no payment problem", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          pausedDates: ["2026-02-13", "2026-02-20", "2026-02-27", "2026-03-06"],
          product: { endDate: "2026-03-06" },
          paused: true,
          firstSessionBackAt: null,
        }),
      ],
    });
    expect(summary.paused).toBe(true);
    expect(summary.firstSessionBackAt).toBeNull();
    expect(summary.paymentProblem).toBe(false);
  });

  it("scheduled ahead: not paused, but its sessions are never next", () => {
    const summary = mapOne({
      sessionRows: [sessionRow({ pausedDates: ["2026-02-13"] })],
    });
    expect(summary.paused).toBe(false);
    expect(summary.firstSessionBackAt).toBeNull();
    expect(summary.nextSessionStart?.toISOString()).toBe(
      "2026-02-20T17:00:00.000Z",
    );
  });

  it("an ended seat is never paused", () => {
    const summary = mapOne({
      sessionRows: [
        {
          ...sessionRow({
            endedAt: new Date("2026-02-01T00:00:00.000Z"),
            paused: true,
            firstSessionBackAt: new Date(THIRD_FRIDAY),
          }),
          plan: [],
        },
      ],
    });
    expect(summary.paused).toBe(false);
    expect(summary.firstSessionBackAt).toBeNull();
  });
});

describe("toFamilyEnrollments — a place in line", () => {
  it("carries the position and the schedule, and nothing a seat would", () => {
    const summary = mapOne({ waitlistRows: [waitlistRow()] });
    expect(summary.waitlistPosition).toBe(3);
    expect(summary.scheduleLines).toEqual(["Friday · 17:00–18:30"]);
    // No occurrence of this product is theirs to turn up to.
    expect(summary.nextSessionStart).toBeNull();
    expect(summary.nextSessionEnd).toBeNull();
    expect(summary.awaiting).toBe(false);
    expect(summary.openHref).toBe(INERT_HREF);
    expect(summary.voiceHref).toBe("#");
    expect(summary.paymentProblem).toBe(false);
    expect(summary.cancellation).toBeNull();
  });

  it("still says whether the product has a room at all", () => {
    expect(
      mapOne({ waitlistRows: [waitlistRow({ product: { deliveryMode: "in_person" } })] })
        .hasVoiceRoom,
    ).toBe(false);
  });

  describe("waiting for one date", () => {
    // A trial's place in line for Friday 20 Feb, as the read hands it over:
    // the entry's date, and the plan's session on it.
    const DATE = "2026-02-20";
    const SESSION = {
      date: DATE,
      startsAt: new Date("2026-02-20T17:00:00Z"),
      endsAt: new Date("2026-02-20T18:30:00Z"),
      cancelled: false,
    };

    it("names its date's session, not the weekly cadence", () => {
      const summary = mapOne({
        waitlistRows: [
          waitlistRow({ product: { type: "trial" }, sessionDate: DATE, plan: [SESSION] }),
        ],
      });
      expect(summary.scheduleLines).toEqual(["20 Feb 2026 · 17:00–18:30"]);
      expect(summary.waitlistPosition).toBe(3);
    });

    it("states the session in the viewer's zone", () => {
      const [entry] = toFamilyEnrollments({
        sessionRows: [],
        waitlistRows: [
          waitlistRow({ product: { type: "trial" }, sessionDate: DATE, plan: [SESSION] }),
        ],
        now: NOW,
        locale: "en",
        timeZone: "Asia/Tokyo",
      });
      expect(entry.enrollment.scheduleLines).toEqual([
        "21 Feb 2026 · 02:00–03:30 (GMT+9)",
      ]);
    });

    it("names the date alone once the plan no longer holds it", () => {
      const summary = mapOne({
        waitlistRows: [
          waitlistRow({ product: { type: "trial" }, sessionDate: DATE, plan: [] }),
        ],
      });
      expect(summary.scheduleLines).toEqual(["20 Feb 2026"]);
    });
  });
});

describe("toFamilyEnrollments — an ended seat", () => {
  // Ended on Monday 9 Feb, product-local; the club itself runs on.
  const ENDED_AT = new Date("2026-02-09T10:00:00Z");

  it("is a finished card: nothing ahead, no Join, and the day it ended", () => {
    // As the reads hand it over: no plan (sessions are planned for active
    // seats only), and a subscription cancelled with the seat is neither past
    // due nor canceling. The group survives, which is why the room is withheld.
    const summary = mapOne({
      sessionRows: [
        {
          ...sessionRow({
            liveSeatId: null,
            endedAt: ENDED_AT,
            paymentProblem: false,
            subscriptionEndsAt: null,
          }),
          plan: [],
        },
      ],
      openHref: (e) => ({
        pathname: "/parent/clubs/[id]",
        params: { id: e.enrollmentId },
      }),
    });
    expect(summary.seatEndedOn).toBe("2026-02-09");
    expect(summary.nextSessionStart).toBeNull();
    expect(summary.cancelledAhead).toEqual([]);
    expect(summary.voiceHref).toBe(INERT_HREF);
    expect(summary.cancellation).toBeNull();
    expect(summary.paymentProblem).toBe(false);
    // Its page stays open: the feed serves it up to the end.
    expect(summary.openHref).toEqual({
      pathname: "/parent/clubs/[id]",
      params: { id: "enrollment-1" },
    });
  });

  it("sorts into the finished band on the day it ended", () => {
    const ended = { ...enrollment("ended"), seatEndedOn: "2026-02-09" };
    expect(sortedIds([ended, FINISHED, WAITING, RUNNING])).toEqual([
      "running",
      "waiting",
      "ended",
      "finished",
    ]);
  });

  it("ended with its run when the run finished first", () => {
    const ended = {
      ...enrollment("ended", { endDate: "2026-01-31" }),
      seatEndedOn: "2026-02-09",
    };
    expect(enrollmentEndedOn(ended, NOW)).toBe("2026-01-31");
  });
});

describe("toFamilyEnrollments — a seat booked for one date", () => {
  // A trial booked for Friday 20 Feb, as the read hands it over: the seat's
  // date, and a plan holding that one session. The product's cadence is the
  // weekly Friday slot, which is exactly what the card must not state.
  const BOOKED = "2026-02-20";
  function datedRow(overrides: Partial<MyEnrollmentRow> = {}): MyEnrollmentRow {
    const row = sessionRow({ product: { type: "trial" }, sessionDate: BOOKED });
    return {
      ...row,
      plan: row.plan.filter(({ date }) => date === BOOKED),
      ...overrides,
    };
  }

  it("names its booked session, not the weekly cadence", () => {
    expect(mapOne({ sessionRows: [datedRow()] }).scheduleLines).toEqual([
      "20 Feb 2026 · 17:00–18:30",
    ]);
  });

  it("states the session in the viewer's zone, naming the zone", () => {
    const [entry] = toFamilyEnrollments({
      sessionRows: [datedRow()],
      waitlistRows: [],
      now: NOW,
      locale: "en",
      timeZone: "Asia/Tokyo",
    });
    // 17:00 UTC is 02:00 the next morning in Tokyo, so the date moves too.
    expect(entry.enrollment.scheduleLines).toEqual([
      "21 Feb 2026 · 02:00–03:30 (GMT+9)",
    ]);
  });

  it("takes the times from the plan's row for its date", () => {
    // A session the plan states differently from the slot — the plan is what
    // the family is coming to.
    const session = {
      date: BOOKED,
      startsAt: new Date("2026-02-20T15:30:00Z"),
      endsAt: new Date("2026-02-20T16:15:00Z"),
      cancelled: false,
      paused: false,
    };
    expect(
      mapOne({ sessionRows: [datedRow({ plan: [session] })] }).scheduleLines,
    ).toEqual(["20 Feb 2026 · 15:30–16:15"]);
  });

  it("names the date alone on a finished card, which has no plan", () => {
    const summary = mapOne({
      sessionRows: [
        datedRow({
          liveSeatId: null,
          endedAt: new Date("2026-02-21T00:00:00Z"),
          plan: [],
        }),
      ],
    });
    expect(summary.scheduleLines).toEqual(["20 Feb 2026"]);
  });

  it("leaves a club seat on its weekly cadence", () => {
    expect(mapOne({ sessionRows: [sessionRow()] }).scheduleLines).toEqual([
      "Friday · 17:00–18:30",
    ]);
  });

  describe("once it has ended", () => {
    // A trial booked for Friday 19 Dec in Helsinki: its seat holds the whole
    // product-local day, so it ends at the midnight closing it, 22:00 UTC.
    const DECEMBER = "2025-12-19";
    function endedOn(endedAt: string): string | null {
      const row = sessionRow({
        product: { type: "trial", timezone: "Europe/Helsinki" },
        sessionDate: DECEMBER,
        liveSeatId: null,
        endedAt: new Date(endedAt),
      });
      const summary = mapOne({ sessionRows: [{ ...row, plan: [] }] });
      expect(enrollmentEndedOn(summary, NOW)).toBe(summary.seatEndedOn);
      return summary.seatEndedOn;
    }

    it("ended on its date, not on the midnight after it", () => {
      expect(endedOn("2025-12-19T22:00:00Z")).toBe(DECEMBER);
    });

    it("ended on the day a gamer was removed during it", () => {
      expect(endedOn("2025-12-19T14:30:00Z")).toBe(DECEMBER);
      // Half past midnight in Helsinki, still the 18th in UTC.
      expect(endedOn("2025-12-18T22:30:00Z")).toBe(DECEMBER);
    });

    it("ended on the earlier day a seat was ended before its date", () => {
      expect(endedOn("2025-12-17T10:00:00Z")).toBe("2025-12-17");
    });
  });
});

describe("toFamilyEnrollments — a cancelled membership", () => {
  // The settled decision: nothing renders past the paid window. The walk is
  // bounded by the access instant, so the last covered session is the last
  // thing the card can name.
  it("marks the final covered session as the last", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({ subscriptionEndsAt: new Date("2026-02-20T00:00:00Z") }),
      ],
    });
    expect(summary.nextSessionStart?.toISOString()).toBe(FIRST_FRIDAY);
    expect(summary.cancellation?.lastSessionStart?.toISOString()).toBe(
      FIRST_FRIDAY,
    );
    expect(summary.cancellation?.isLastSession).toBe(true);
  });

  it("names the last session without claiming this one is it", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({ subscriptionEndsAt: new Date("2026-02-28T00:00:00Z") }),
      ],
    });
    expect(summary.nextSessionStart?.toISOString()).toBe(FIRST_FRIDAY);
    expect(summary.cancellation?.lastSessionStart?.toISOString()).toBe(
      THIRD_FRIDAY,
    );
    expect(summary.cancellation?.isLastSession).toBe(false);
  });

  // A session the family is no longer entitled to must not float their card to
  // the top of the page, so the clamp has to bite on the next session too.
  it("lists nothing to come once the paid window is used up", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({ subscriptionEndsAt: new Date("2026-02-12T00:00:00Z") }),
      ],
    });
    expect(summary.nextSessionStart).toBeNull();
  });

  /**
   * The stretch between the final session and the period end — several days on
   * a monthly sub, and exactly when a parent is most likely to be checking.
   *
   * The membership is still winding down, so the card still says so. What it
   * does **not** do any more is name a date: see the regression pair below for
   * why naming one here was a bug rather than a feature.
   */
  it("keeps the not-renewing mark after the last session has run", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({ subscriptionEndsAt: new Date("2026-02-12T00:00:00Z") }),
      ],
    });
    expect(summary.cancellation).not.toBeNull();
    expect(summary.cancellation?.accessUntil.toISOString()).toBe(
      "2026-02-12T00:00:00.000Z",
    );
    // Nothing is still to come, so no card can be "the last one".
    expect(summary.cancellation?.isLastSession).toBe(false);
  });

  it("stops at the product's own last day when that comes first", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          product: { endDate: "2026-02-13" },
          subscriptionEndsAt: new Date("2026-06-30T00:00:00Z"),
        }),
      ],
    });
    expect(summary.cancellation?.lastSessionStart?.toISOString()).toBe(
      FIRST_FRIDAY,
    );
    expect(summary.cancellation?.isLastSession).toBe(true);
  });

  /*
   * ---------------------------------------------------------------------
   * The card must never name a date it only projected.
   * ---------------------------------------------------------------------
   *
   * This pair is easy to misread as a missing feature, so here is the whole
   * scenario in full.
   *
   * A club runs on Mondays. Halfway through the term an admin moves it to
   * Wednesdays. The stored session rows for the Mondays that already ran are
   * still there — they are records of evenings that happened — but the
   * product's `schedule_slots` now say Wednesday, and **Wednesday is all the
   * dashboard read knows**: it fetches the product's current schedule and no
   * session rows at all.
   *
   * Now a parent cancels, and the paid window has no session left in it. To
   * name "the last session" the roll-up would have to walk the schedule
   * *backwards* — and that walk runs over Wednesdays, so it would confidently
   * produce a Wednesday on which nothing ever happened. Meanwhile the club
   * page, which loads the group's stored history through the feed RPC, names
   * the real Monday. Two surfaces, one enrollment, two different dates, and the
   * wrong one on the surface a parent looks at most.
   *
   * So the roll-up stops guessing: with nothing left in the window it emits a
   * cancellation carrying `lastSessionStart: null`, and the card drops to copy
   * that names no session and states when access ends instead — a fact the
   * subscription row holds outright.
   *
   * **This is a deliberate information downgrade, not an unfinished feature.**
   * The card gives up a date it could only have invented. Giving it a truthful
   * one means giving it the stored history — a second read the dashboard does
   * not do and should not start doing for one line of copy. The club page is
   * where the real answer lives, and the card links to it.
   *
   * The forward case is untouched and is asserted alongside, because the fix
   * must not cost the common case its date: a projection *forwards* names a
   * session that is genuinely still scheduled, which is a promise about the
   * future rather than a claim about the past, and the club page agrees with it.
   */
  it("names no date once the paid window has no session left to project", () => {
    // Access ends 12 Feb; the schedule's remaining occurrences are all after
    // it, so the forward walk comes back empty.
    const summary = mapOne({
      sessionRows: [
        sessionRow({ subscriptionEndsAt: new Date("2026-02-12T00:00:00Z") }),
      ],
    });

    // Still winding down, and still says so.
    expect(summary.cancellation).not.toBeNull();
    // But names no session: the only candidate would be a backward projection
    // off the current schedule, which a mid-term schedule change makes a
    // fabrication. PREVIOUS_FRIDAY is exactly the date the old code emitted.
    expect(summary.cancellation?.lastSessionStart).toBeNull();
    expect(summary.cancellation?.lastSessionStart?.toISOString()).not.toBe(
      PREVIOUS_FRIDAY,
    );
    // The access instant is a fact off the subscription row, so it survives —
    // it is what the date-less copy renders instead.
    expect(summary.cancellation?.accessUntil.toISOString()).toBe(
      "2026-02-12T00:00:00.000Z",
    );
  });

  it("still names the date when a session is genuinely still to come", () => {
    // Access ends 20 Feb, which leaves FIRST_FRIDAY inside the window. The
    // forward walk finds it, so the card may name it — and does.
    const summary = mapOne({
      sessionRows: [
        sessionRow({ subscriptionEndsAt: new Date("2026-02-20T00:00:00Z") }),
      ],
    });

    expect(summary.cancellation?.lastSessionStart?.toISOString()).toBe(
      FIRST_FRIDAY,
    );
    expect(summary.cancellation?.isLastSession).toBe(true);
  });
});

describe("rollUpFamilyEnrollments — the page's shape", () => {
  const FAMILY: FamilyMember[] = [
    { id: PARENT, role: "customer", first_name: "Sanna" },
    { id: OTSO, role: "gamer", first_name: "Otso" },
    { id: AINO, role: "gamer", first_name: "Aino" },
  ];

  function rollUp(
    rows: {
      sessionRows?: MyEnrollmentRow[];
      waitlistRows?: MyWaitlistRow[];
    },
    locale: SupportedLocale = "en",
  ) {
    return rollUpFamilyEnrollments({
      family: FAMILY,
      sessionRows: rows.sessionRows ?? [],
      waitlistRows: rows.waitlistRows ?? [],
      now: NOW,
      locale,
      timeZone: "UTC",
    });
  }

  // The family read hands back the reader as well as their children. With
  // nothing of their own booked they are not a section — the page is about the
  // children, and a standing empty heading with the reader's face would say
  // otherwise every week.
  it("leaves a seatless parent out and orders the children by first name", () => {
    const { gamers, self } = rollUp({});
    expect(gamers.map((g) => g.firstName)).toEqual(["Aino", "Otso"]);
    expect(self).toBeNull();
  });

  // The sections are the page's skeleton, and a Finnish family's Ämmi belongs
  // after Zeno rather than before Bea. The runtime default would put her first
  // — and would put her in a different place on the server than in the browser
  // the moment the two disagree, moving every section under the reader on
  // hydration.
  it("collates the children in the viewer's locale, not the runtime's", () => {
    const family: FamilyMember[] = [
      { id: PARENT, role: "customer", first_name: "Sanna" },
      { id: AINO, role: "gamer", first_name: "Ämmi" },
      { id: OTSO, role: "gamer", first_name: "Bea" },
    ];
    const names = (locale: SupportedLocale) =>
      rollUpFamilyEnrollments({
        family,
        sessionRows: [],
        waitlistRows: [],
        now: NOW,
        locale,
        timeZone: "UTC",
      }).gamers.map((g) => g.firstName);

    expect(names("fi")).toEqual(["Bea", "Ämmi"]);
    expect(names("en")).toEqual(["Ämmi", "Bea"]);
  });

  // Two children in one family may share a first name, and neither the server
  // prefetch nor the client refetch imposes an order on the rows it hands back
  // — so with no tiebreak the two sections would sit in whatever order Postgres
  // chose that time, and could swap on hydration. The id is arbitrary as an
  // ordering; being the *same* arbitrary order on both sides is the point.
  it("breaks a shared first name on the id, whatever order the rows arrive in", () => {
    const twins = (order: FamilyMember[]) =>
      rollUpFamilyEnrollments({
        family: order,
        sessionRows: [],
        waitlistRows: [],
        now: NOW,
        locale: "en",
        timeZone: "UTC",
      }).gamers.map((g) => g.id);

    const first: FamilyMember = { id: AINO, role: "gamer", first_name: "Aino" };
    const second: FamilyMember = { id: OTSO, role: "gamer", first_name: "Aino" };

    // OTSO's id collates ahead of AINO's, so it leads either way round.
    expect(twins([first, second])).toEqual([OTSO, AINO]);
    expect(twins([second, first])).toEqual([OTSO, AINO]);
  });

  it("gives a child with nothing booked an empty section rather than none", () => {
    const { gamers } = rollUp({ sessionRows: [sessionRow()] });
    expect(gamers.map((g) => g.enrollments.length)).toEqual([1, 0]);
  });

  // The unification: a seat and a place in line are one list, sorted together.
  it("puts a seat and a waitlist place in one list, running first", () => {
    const [aino] = rollUp({
      waitlistRows: [waitlistRow()],
      sessionRows: [sessionRow()],
    }).gamers;
    expect(aino.enrollments.map((e) => e.id)).toEqual([
      "enrollment-1",
      "waitlist-1",
    ]);
  });

  it("files each row under the child it belongs to", () => {
    const { gamers } = rollUp({
      sessionRows: [
        sessionRow(),
        sessionRow({
          enrollmentId: "enrollment-2",
          participant: { id: OTSO, firstName: "Otso" },
        }),
      ],
    });
    expect(gamers[0].enrollments.map((e) => e.id)).toEqual([
      "enrollment-1",
    ]);
    expect(gamers[1].enrollments.map((e) => e.id)).toEqual([
      "enrollment-2",
    ]);
  });
});

/**
 * **The silent drop.**
 *
 * A product can be sold to a parent, so an enrollment row can be bucketed
 * under the reader's own id. The roll-up used to iterate only the family
 * members whose role was `gamer`, so that bucket matched nobody and vanished —
 * a seat the parent had paid for appeared on no surface at all, which is the
 * bug this whole step exists to close.
 *
 * The pair of assertions is what makes each case mean something: the seat has
 * to come back, and it has to come back **once**, in its own section rather
 * than folded under a child.
 */
describe("rollUpFamilyEnrollments — the parent's own seat", () => {
  const FAMILY: FamilyMember[] = [
    { id: PARENT, role: "customer", first_name: "Sanna" },
    { id: AINO, role: "gamer", first_name: "Aino" },
  ];

  function rollUp(rows: {
    sessionRows?: MyEnrollmentRow[];
    waitlistRows?: MyWaitlistRow[];
  }) {
    return rollUpFamilyEnrollments({
      family: FAMILY,
      sessionRows: rows.sessionRows ?? [],
      waitlistRows: rows.waitlistRows ?? [],
      now: NOW,
      locale: "en",
      timeZone: "UTC",
    });
  }

  /** A row whose participant is the parent — an adult holding their own seat. */
  const selfSeat = sessionRow({
    enrollmentId: "parents-evening",
    participant: { id: PARENT, firstName: "Sanna" },
  });

  it("keeps the seat rather than dropping it", () => {
    const { self } = rollUp({ sessionRows: [selfSeat] });
    expect(self?.id).toBe(PARENT);
    expect(self?.firstName).toBe("Sanna");
    expect(self?.enrollments.map((e) => e.id)).toEqual([
      "parents-evening",
    ]);
  });

  it("keeps it out of every child's section", () => {
    const { gamers } = rollUp({ sessionRows: [selfSeat, sessionRow()] });
    expect(gamers.map((g) => g.id)).toEqual([AINO]);
    expect(gamers[0].enrollments.map((e) => e.id)).toEqual([
      "enrollment-1",
    ]);
  });

  it("sorts the parent's own cards by the same rules as a child's", () => {
    const { self } = rollUp({
      sessionRows: [selfSeat],
      waitlistRows: [
        waitlistRow({
          waitlistEntryId: "parents-queue",
          participant: { id: PARENT, firstName: "Sanna" },
        }),
      ],
    });
    // A seat with a session ahead sorts above a place in line, exactly as it
    // does under a child's heading.
    expect(self?.enrollments.map((e) => e.id)).toEqual([
      "parents-evening",
      "parents-queue",
    ]);
  });

  it("gives a waitlist place of their own a section too", () => {
    // The queue is a seat's equal on this page, so a parent whose *only*
    // enrollment is a place in line still gets a heading.
    const { self } = rollUp({
      waitlistRows: [
        waitlistRow({
          waitlistEntryId: "parents-queue",
          participant: { id: PARENT, firstName: "Sanna" },
        }),
      ],
    });
    expect(self?.enrollments.map((e) => e.id)).toEqual([
      "parents-queue",
    ]);
  });

  it("stays null for the parent of a family that only books for children", () => {
    // The common case, and the reason the section is conditional: a heading
    // with the reader's own face over nothing would tell them every week that
    // they had signed up for something and then failed to.
    expect(rollUp({ sessionRows: [sessionRow()] }).self).toBeNull();
  });
});

describe("rollUpGamerEnrollments — one child's own page", () => {
  it("returns only that child's cards, sorted", () => {
    const mine = rollUpGamerEnrollments({
      gamerId: AINO,
      sessionRows: [
        sessionRow(),
        sessionRow({
          enrollmentId: "someone-elses",
          participant: { id: OTSO, firstName: "Otso" },
        }),
      ],
      waitlistRows: [waitlistRow()],
      now: NOW,
      locale: "en",
      timeZone: "UTC",
    });
    expect(mine.map((e) => e.id)).toEqual([
      "enrollment-1",
      "waitlist-1",
    ]);
  });
});

// ---------------------------------------------------------------------------
// The prep guide's window
// ---------------------------------------------------------------------------

/**
 * **How long a family is offered the "Before the first session" guide.**
 *
 * The rule is the family's own first two sessions: from the moment the seat
 * became theirs to the end of the second session that starts after it. It
 * exists because the alternative — offering it to everybody — means a family
 * who has been turning up happily since February is asked to confirm a dialog
 * about their first session to get their card's button back.
 *
 * Two sessions rather than one, because the first session is where a setup
 * problem is *discovered* rather than where it stops mattering; and sessions
 * rather than days, because a weekly club and a daily camp are the same amount
 * of experience at wildly different distances from the purchase.
 */
describe("topicPrepWindowEnd", () => {
  const at = (iso: string, minutes: number) => ({
    start: new Date(iso),
    end: new Date(Date.parse(iso) + minutes * 60_000),
  });

  const MOMENT = new Date("2026-02-01T12:00:00.000Z");

  it("ends with the second session, when there are two or more", () => {
    const end = topicPrepWindowEnd(
      [
        at("2026-02-06T17:00:00.000Z", 90),
        at("2026-02-13T17:00:00.000Z", 90),
        at("2026-02-20T17:00:00.000Z", 90),
      ],
      MOMENT,
    );

    expect(end?.toISOString()).toBe("2026-02-13T18:30:00.000Z");
  });

  it("ends with the only session there is — which is what an event has", () => {
    const end = topicPrepWindowEnd(
      [at("2026-02-06T17:00:00.000Z", 240)],
      MOMENT,
    );

    expect(end?.toISOString()).toBe("2026-02-06T21:00:00.000Z");
  });

  /**
   * No end at all rather than an end in the past. A product with nothing on its
   * schedule and a seat nobody has placed both land here, and both are a family
   * with the whole setup ahead of them and no date to measure it against.
   */
  it("has no end when nothing is scheduled after the moment", () => {
    expect(topicPrepWindowEnd([], MOMENT)).toBeNull();
  });

  /**
   * A family placed mid-session did not attend that one, so it must not spend
   * half their window; a family placed fifteen minutes before one gets that
   * session and the one after it.
   */
  it("counts only the sessions that start after the moment", () => {
    const quarterHourBefore = new Date("2026-02-06T16:45:00.000Z");

    const end = topicPrepWindowEnd(
      [
        // In progress when they were placed — theirs to sit in, but not theirs
        // to learn from, and it does not count.
        at("2026-02-06T16:00:00.000Z", 90),
        at("2026-02-06T17:00:00.000Z", 90),
        at("2026-02-13T17:00:00.000Z", 90),
      ],
      quarterHourBefore,
    );

    expect(end?.toISOString()).toBe("2026-02-13T18:30:00.000Z");
  });

  /**
   * A trial seat and its placement start when the booked session does, and
   * that session is its whole plan — so a session starting at the very moment
   * is theirs, and its end closes the window.
   */
  it("counts a session starting at the moment — a trial's booked session", () => {
    const booked = at("2026-02-06T17:00:00.000Z", 90);

    expect(topicPrepWindowEnd([booked], booked.start)?.toISOString()).toBe(
      "2026-02-06T18:30:00.000Z",
    );
  });
});

describe("toFamilyEnrollments — the prep window on a row", () => {
  /** The default row: a seat taken on 28 January, placed the same day. */
  it("closes with the second session after the seat was taken", () => {
    const summary = mapOne({ sessionRows: [sessionRow()] });

    // Fridays: 30 Jan is their first, 6 Feb their second — both behind NOW, so
    // this card offers nothing, which is what every long-standing seat looks
    // like the day this ships.
    expect(summary.prepWindowEnd?.toISOString()).toBe(
      "2026-02-06T18:30:00.000Z",
    );
  });

  /**
   * **The later of the two stamps, and the reason it is the later one.** A
   * seat placed long after it started begins the family's run in that group
   * at the placement; counting from the seat's start would hand them a window
   * that closed before they had anything to prepare for.
   */
  it("counts from the placement, not from the seat's start, when it is later", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          seatStartedAt: new Date("2025-11-03T09:00:00.000Z"),
          placedAt: new Date("2026-02-13T16:45:00.000Z"),
        }),
      ],
    });

    // Placed a quarter of an hour before the 13 February session: that one is
    // theirs and so is the following Friday.
    expect(summary.prepWindowEnd?.toISOString()).toBe(
      "2026-02-20T18:30:00.000Z",
    );
  });

  it("takes the seat's start when it is the later of the two", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          seatStartedAt: new Date("2026-02-13T16:45:00.000Z"),
          placedAt: new Date("2026-02-01T09:00:00.000Z"),
        }),
      ],
    });

    expect(summary.prepWindowEnd?.toISOString()).toBe(
      "2026-02-20T18:30:00.000Z",
    );
  });

  /**
   * **The multi-slot walk, through the real schedule expansion.** A camp
   * meeting three mornings a week is where the walk's own trimming could hide
   * the answer: the session in progress at the moment of placement is emitted
   * too, sorts ahead of everything, and is then filtered out for having started
   * before the seat was theirs. The cases above all run one slot, so this is
   * the one that would notice a cap too small to survive that.
   */
  it("counts the family's next two sessions across a camp's several days", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          product: { type: "camp", endDate: "2026-02-27" },
          slots: [
            { weekday: 0, startTime: "17:00", durationMinutes: 90 },
            { weekday: 2, startTime: "17:00", durationMinutes: 90 },
            { weekday: 4, startTime: "17:00", durationMinutes: 90 },
          ],
          // Placed half an hour into the Wednesday session: that one is not
          // theirs — they were not in it — so the window is the Friday and the
          // Monday after it.
          seatStartedAt: new Date("2026-02-11T17:30:00.000Z"),
          placedAt: new Date("2026-02-11T17:30:00.000Z"),
        }),
      ],
    });

    expect(summary.prepWindowEnd?.toISOString()).toBe(
      "2026-02-16T18:30:00.000Z",
    );
  });

  it("ends with the run's only remaining session on a one-session product", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          seatStartedAt: new Date("2026-02-11T09:00:00.000Z"),
          placedAt: new Date("2026-02-11T09:00:00.000Z"),
          product: { endDate: "2026-02-14" },
        }),
      ],
    });

    expect(summary.prepWindowEnd?.toISOString()).toBe(
      "2026-02-13T18:30:00.000Z",
    );
  });

  it("has no end when the schedule projects nothing after the seat was taken", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          seatStartedAt: new Date("2026-02-11T09:00:00.000Z"),
          placedAt: new Date("2026-02-11T09:00:00.000Z"),
          product: { endDate: "2026-02-12" },
        }),
      ],
    });

    expect(summary.prepWindowEnd).toBeNull();
  });

  /** Nobody has been placed, so there are no sessions of theirs to count. */
  it("has no end on an unplaced seat", () => {
    const summary = mapOne({
      sessionRows: [sessionRow({ groupId: null, placedAt: null })],
    });

    expect(summary.prepWindowEnd).toBeNull();
  });

  /** A queue place never offers the guide, so it states no window either. */
  it("carries no window on a waitlist place", () => {
    const summary = mapOne({ waitlistRows: [waitlistRow()] });

    expect(summary.prepWindowEnd).toBeNull();
  });
});

describe("toFamilyEnrollments — the cancel case a seat carries", () => {
  const ACCESS_UNTIL = new Date("2026-03-01T00:00:00.000Z");

  it("follows how money touches the seat", () => {
    expect(
      mapOne({ sessionRows: [sessionRow({ seatPayment: "none" })] }).cancelCase,
    ).toEqual({ kind: "free" });
    expect(
      mapOne({ sessionRows: [sessionRow({ seatPayment: "once" })] }).cancelCase,
    ).toEqual({ kind: "oneOff" });
    expect(
      mapOne({ sessionRows: [sessionRow({ seatPayment: "subscription" })] })
        .cancelCase,
    ).toEqual({ kind: "monthly" });
  });

  it("is already cancelled exactly when the card says it will not renew", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({
          seatPayment: "subscription",
          subscriptionEndsAt: ACCESS_UNTIL,
        }),
      ],
    });
    expect(summary.cancellation).not.toBeNull();
    expect(summary.cancelCase).toEqual({
      kind: "alreadyCancelled",
      accessUntil: ACCESS_UNTIL,
    });
  });

  it("names none on a run over by its dates, though its seat is still held", () => {
    const summary = mapOne({
      sessionRows: [
        sessionRow({ seatPayment: "once", product: { endDate: "2026-02-06" } }),
      ],
    });
    expect(summary.seatEndedOn).toBeNull();
    expect(summary.cancelCase).toBeNull();
  });

  it("names none on a gamer's read, an ended seat, or a place in line", () => {
    expect(
      mapOne({ sessionRows: [sessionRow({ seatPayment: null })] }).cancelCase,
    ).toBeNull();
    expect(
      mapOne({
        sessionRows: [
          sessionRow({
            seatPayment: "once",
            liveSeatId: null,
            endedAt: new Date("2026-02-01T12:00:00.000Z"),
          }),
        ],
      }).cancelCase,
    ).toBeNull();
    expect(mapOne({ waitlistRows: [waitlistRow()] }).cancelCase).toBeNull();
  });

  // A dated seat holds its whole date, so the case is asked of the row's date
  // rather than its product's type, and what decides is the booked session's
  // start, the plan's row for the seat's date: a booking still to come is given
  // up with nothing asked, and a session under way or over is no longer the
  // family's to cancel.
  it("is a trial booking until the booked session starts, and none from then", () => {
    const trialRow = (sessionDate: string | null) =>
      sessionRow({
        seatPayment: "none",
        sessionDate,
        product: { type: "trial" },
      });
    const { plan } = trialRow(null);
    const ahead = plan.find(({ startsAt }) => startsAt.getTime() > NOW.getTime());
    const behind = plan.findLast(({ startsAt }) => startsAt.getTime() <= NOW.getTime());
    if (ahead === undefined || behind === undefined) {
      throw new Error("the fixture's plan has a session on each side of now");
    }

    expect(mapOne({ sessionRows: [trialRow(ahead.date)] }).cancelCase).toEqual({
      kind: "trialBooking",
    });
    expect(mapOne({ sessionRows: [trialRow(behind.date)] }).cancelCase).toBeNull();
  });
});
