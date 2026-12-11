import { describe, it, expect } from "vitest";
import { formatInTimeZone } from "date-fns-tz";
import { addCalendarDays, addCalendarMonths } from "@/lib/calendar-date";
import { planSessions } from "../../mocks/planned-sessions";
import {
  buildAdminDashboardData,
  buildGeduTasks,
  productCancellations,
  viewerZoneAbbrev,
} from "@/components/admin/dashboard/build-admin-dashboard-data";
import { runningSessionCount } from "@/components/admin/dashboard/admin-dashboard-data";
import type {
  AdminDashboardAttentionProduct,
  AdminDashboardScheduleProduct,
  AdminDashboardSnapshot,
} from "@/types";

/**
 * The snapshot → page mapping, which is where every calendar decision on the
 * admin dashboard is actually made: which weeks can be stepped through, which
 * weekday a session lands on for the person reading it, and what collapses into
 * one line of the coming-up feed.
 *
 * The clock is pinned to a known Monday so a week's arithmetic has a fixed
 * answer, and the zones are chosen for what they disagree about: Helsinki and
 * New York change their clocks a week apart, which is the only way a
 * DST-crossing week is visible at all.
 */

const HELSINKI = "Europe/Helsinki";
const NEW_YORK = "America/New_York";
const LOS_ANGELES = "America/Los_Angeles";

/** Monday 17 August 2026, mid-morning in Helsinki. */
const NOW = new Date("2026-08-17T09:20:00+03:00");
const TODAY = "2026-08-17";

interface Cancellation {
  group_id: string;
  session_date: string;
}

/**
 * A schedule product as the RPC sends it, its `planned_sessions` laid out from
 * its slots and term the way the database plans them: over the product's own
 * window, `[product-local today − 30 days, + 4 months)` at `now`, each date
 * carrying the groups `cancellations` names on it.
 */
function scheduleProduct(
  overrides: Partial<Omit<AdminDashboardScheduleProduct, "planned_sessions">> & {
    id: string;
    cancellations?: readonly Cancellation[];
    /** A session's own count, by its date; any other reads `active_count`. */
    sessionCounts?: Readonly<Record<string, number>>;
  },
  now: Date = NOW,
): AdminDashboardScheduleProduct {
  const { cancellations = [], sessionCounts = {}, ...fields } = overrides;
  const product = {
    product_type: "consumer_club" as const,
    translations: [{ locale: "en", name: `Product ${overrides.id}` }],
    timezone: HELSINKI,
    start_date: "2026-08-10",
    end_date: null as string | null,
    seat_count: 12 as number | null,
    active_count: 9,
    waitlist_count: 0,
    schedule_slots: [
      { weekday: 0, start_time: "17:00", duration_minutes: 90 },
    ],
    group_ids: [] as string[],
    holiday_breaks: [],
    ...fields,
  };

  const productToday = formatInTimeZone(now, product.timezone, "yyyy-MM-dd");
  const windowStart = addCalendarDays(productToday, -30);
  const windowLast = addCalendarDays(addCalendarMonths(productToday, 4), -1);
  const plan = planSessions({
    timezone: product.timezone,
    slots: product.schedule_slots.map((slot) => ({
      weekday: slot.weekday,
      startTime: slot.start_time,
      durationMinutes: slot.duration_minutes,
    })),
    startDate: product.start_date > windowStart ? product.start_date : windowStart,
    endDate:
      product.end_date !== null && product.end_date < windowLast
        ? product.end_date
        : windowLast,
    now,
  });

  return {
    ...product,
    planned_sessions: plan.map((session) => ({
      session_date: session.date,
      starts_at: session.startsAt.toISOString(),
      ends_at: session.endsAt.toISOString(),
      cancelled_group_ids: cancellations
        .filter((one) => one.session_date === session.date)
        .map((one) => one.group_id)
        .sort(),
      held_count: sessionCounts[session.date] ?? product.active_count,
    })),
  };
}

function attentionProduct(
  overrides: Partial<AdminDashboardAttentionProduct> & { id: string },
): AdminDashboardAttentionProduct {
  return {
    product_type: "consumer_club",
    translations: [{ locale: "en", name: `Product ${overrides.id}` }],
    unassigned_count: 0,
    groups_without_gedu: [],
    dated_waitlist: [],
    empty_groups_without_gedu: [],
    waitlist: null,
    missing_gedu_fee: false,
    missing_municipality_fee: false,
    missing_invoice_customer: false,
    ...overrides,
  };
}

function snapshot(
  overrides: Partial<AdminDashboardSnapshot> = {},
): AdminDashboardSnapshot {
  return {
    gedu_tasks: [],
    attention_products: [],
    schedule_products: [],
    ...overrides,
  };
}

function build(
  input: AdminDashboardSnapshot,
  viewerTimeZone = HELSINKI,
  now = NOW,
) {
  return buildAdminDashboardData({
    snapshot: input,
    locale: "en",
    viewerTimeZone,
    now,
  });
}

function week(data: ReturnType<typeof build>, weekStart: string) {
  const found = data.weeks.find((entry) => entry.weekStart === weekStart);
  if (found === undefined) {
    throw new Error(`No week ${weekStart} in [${data.weeks.map((w) => w.weekStart).join(", ")}]`);
  }
  return found;
}

describe("the week window", () => {
  const data = build(snapshot());

  it("opens on the week containing today", () => {
    expect(data.weeks[data.currentWeekIndex].weekStart).toBe("2026-08-17");
  });

  it("offers only weeks lying wholly inside the snapshot's own window", () => {
    // The RPC sends [today - 30 days, today + 4 months), less a day at each end
    // (see the straddle case below), so a half-covered week is never offered.
    expect(data.weeks[0].weekStart).toBe("2026-07-20");
    expect(data.weeks[data.weeks.length - 1].weekStart).toBe("2026-12-07");
  });

  it("steps a whole number of weeks with no gaps", () => {
    for (let index = 1; index < data.weeks.length; index += 1) {
      const previous = new Date(`${data.weeks[index - 1].weekStart}T00:00:00Z`);
      const current = new Date(`${data.weeks[index].weekStart}T00:00:00Z`);
      expect(current.getTime() - previous.getTime()).toBe(7 * 86_400_000);
    }
  });

  it("drops a boundary week the viewer's calendar reaches and the product's does not", () => {
    // 00:30 on Thursday the 20th in Helsinki is still 14:30 on Wednesday the
    // 19th in Los Angeles. The offered window is measured from the viewer's
    // Wednesday and so opens on Monday 20 July — but every product window is
    // measured from today in the *product's* zone, exactly as the RPC measures
    // it, so this club's own window opens on Tuesday 21 July and its Monday
    // session was never sent. Offering that week would show an empty Monday for
    // a club that met.
    const now = new Date("2026-08-20T00:30:00+03:00");
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({ id: "club", start_date: "2026-06-01" }, now),
        ],
      }),
      LOS_ANGELES,
      now,
    );

    expect(data.weeks.some((entry) => entry.weekStart === "2026-07-20")).toBe(
      false,
    );
    expect(data.weeks[0].weekStart).toBe("2026-07-27");
    // And the first week that *is* offered is fully covered.
    expect(week(data, "2026-07-27").chips).toHaveLength(1);
  });

  it("takes the far edge's day off before the months, not after the clamp", () => {
    // 01:00 on 1 March in Helsinki is still 15:00 on 28 February in Los
    // Angeles, so a product authored there walks to `2026-02-28 + 4 months` =
    // 28 June (exclusive) — the month clamp landing on the short month's last
    // day. Shrinking the viewer's edge *after* its own `+ 4 months` asks the
    // clamp a different question (1 July, less a day, is 30 June) and offers
    // the week of 22 June, whose 28th the data does not cover. Taking the day
    // off `today` first makes both sides ask 28 February.
    const now = new Date("2026-03-01T01:00:00+02:00");
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "club",
            timezone: LOS_ANGELES,
            start_date: "2026-01-05",
            end_date: "2026-12-14",
          }, now),
        ],
      }),
      HELSINKI,
      now,
    );

    expect(data.weeks.some((entry) => entry.weekStart === "2026-06-22")).toBe(
      false,
    );
    expect(data.weeks[data.weeks.length - 1].weekStart).toBe("2026-06-15");
  });
});

describe("resolving a week's sessions", () => {
  it("places a weekly slot on its own weekday, every week of the term", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "club",
            start_date: "2026-08-10",
            end_date: "2026-09-07",
            schedule_slots: [
              { weekday: 0, start_time: "17:00", duration_minutes: 90 },
            ],
          }),
        ],
      }),
    );

    expect(week(data, "2026-08-17").chips).toMatchObject([
      { weekday: 0, startTime: "17:00", durationMinutes: 90 },
    ]);
    // The term's last day is a Monday and is included...
    expect(week(data, "2026-09-07").chips).toHaveLength(1);
    // ...and the Monday after it is not.
    expect(week(data, "2026-09-14").chips).toHaveLength(0);
  });

  it("resolves nothing before a term starts", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({ id: "club", start_date: "2026-09-07" }),
        ],
      }),
    );

    expect(week(data, "2026-08-17").chips).toHaveLength(0);
    expect(week(data, "2026-09-07").chips).toHaveLength(1);
  });

  it("counts each session's own seats on its chip, which on a trial are its bookings", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "trial",
            product_type: "trial",
            start_date: "2026-08-10",
            seat_count: 6,
            active_count: 8,
            sessionCounts: { "2026-08-17": 3, "2026-08-24": 5 },
          }),
        ],
      }),
    );

    expect(week(data, "2026-08-17").chips).toMatchObject([
      { activeCount: 3, seatCount: 6 },
    ]);
    expect(week(data, "2026-08-24").chips).toMatchObject([
      { activeCount: 5, seatCount: 6 },
    ]);
  });

  it("marks a chip when its product is in the attention queue, and only then", () => {
    const data = build(
      snapshot({
        attention_products: [
          attentionProduct({ id: "flagged", unassigned_count: 3 }),
        ],
        schedule_products: [
          scheduleProduct({ id: "flagged" }),
          scheduleProduct({ id: "healthy" }),
        ],
      }),
    );

    const chips = week(data, "2026-08-17").chips;
    expect(
      Object.fromEntries(
        chips.map((chip) => [chip.productId, chip.needsAttention]),
      ),
    ).toEqual({ flagged: true, healthy: false });
  });
});

describe("cancelled sessions", () => {
  const GROUP_A = "a0000000-0000-4000-8000-00000000000a";
  const GROUP_B = "b0000000-0000-4000-8000-00000000000b";

  /** A Monday-and-Wednesday club with two groups. */
  function twoGroupClub(
    cancelled: Cancellation[],
    overrides: Partial<Parameters<typeof scheduleProduct>[0]> = {},
  ) {
    return scheduleProduct({
      id: "club",
      schedule_slots: [
        { weekday: 0, start_time: "17:00", duration_minutes: 90 },
        { weekday: 2, start_time: "17:00", duration_minutes: 90 },
      ],
      group_ids: [GROUP_A, GROUP_B],
      cancellations: cancelled,
      ...overrides,
    });
  }

  function chipOn(data: ReturnType<typeof build>, weekday: number) {
    const chip = week(data, "2026-08-17").chips.find(
      (entry) => entry.weekday === weekday,
    );
    if (chip === undefined) throw new Error(`No chip on weekday ${weekday}`);
    return chip;
  }

  it("marks a date every group cancelled as cancelled, and keeps it on the row", () => {
    const data = build(
      snapshot({
        schedule_products: [
          twoGroupClub([
            { group_id: GROUP_A, session_date: "2026-08-19" },
            { group_id: GROUP_B, session_date: "2026-08-19" },
          ]),
        ],
      }),
    );

    expect(chipOn(data, 2).cancellation).toEqual({ kind: "all" });
    expect(chipOn(data, 0).cancellation).toEqual({ kind: "none" });
  });

  it("notes a date only some groups cancelled, which still runs", () => {
    const data = build(
      snapshot({
        schedule_products: [
          twoGroupClub([{ group_id: GROUP_B, session_date: "2026-08-19" }]),
        ],
      }),
    );

    expect(chipOn(data, 2).cancellation).toEqual({
      kind: "some",
      cancelled: 1,
      groups: 2,
    });
  });

  it("counts a group with nothing cancelled as running, however little else names it", () => {
    // Group C appears in no cancellation and in no other fact on the page; it
    // is still one of the product's groups, so two of three is not "every".
    const data = build(
      snapshot({
        schedule_products: [
          twoGroupClub(
            [
              { group_id: GROUP_A, session_date: "2026-08-19" },
              { group_id: GROUP_B, session_date: "2026-08-19" },
            ],
            {
              group_ids: [
                GROUP_A,
                GROUP_B,
                "c0000000-0000-4000-8000-00000000000c",
              ],
            },
          ),
        ],
      }),
    );

    expect(chipOn(data, 2).cancellation).toEqual({
      kind: "some",
      cancelled: 2,
      groups: 3,
    });
  });

  it("decides on the product's date, not the viewer's", () => {
    // Monday 09:00 in Helsinki is Sunday evening in Los Angeles; the Monday
    // cancellation still finds the chip that lands on the viewer's Sunday.
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "club",
            schedule_slots: [
              { weekday: 0, start_time: "09:00", duration_minutes: 60 },
            ],
            group_ids: [GROUP_A],
            cancellations: [
              { group_id: GROUP_A, session_date: "2026-08-24" },
            ],
          }),
        ],
      }),
      LOS_ANGELES,
    );

    const sunday = week(data, "2026-08-17").chips.find(
      (chip) => chip.weekday === 6,
    );
    expect(sunday?.cancellation).toEqual({ kind: "all" });
  });

  it("leaves a fully cancelled date out of the week's session count, and keeps a partly cancelled one in it", () => {
    const data = build(
      snapshot({
        schedule_products: [
          twoGroupClub([
            { group_id: GROUP_A, session_date: "2026-08-17" },
            { group_id: GROUP_A, session_date: "2026-08-19" },
            { group_id: GROUP_B, session_date: "2026-08-19" },
          ]),
        ],
      }),
    );

    const chips = week(data, "2026-08-17").chips;
    expect(chips).toHaveLength(2);
    expect(runningSessionCount(chips)).toBe(1);
  });

  it("carries a milestone date's cancellation onto the coming-up line", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "lan",
            product_type: "event",
            start_date: "2026-08-19",
            end_date: "2026-08-19",
            schedule_slots: [
              { weekday: 2, start_time: "17:00", duration_minutes: 240 },
            ],
            group_ids: [GROUP_A],
            cancellations: [
              { group_id: GROUP_A, session_date: "2026-08-19" },
            ],
          }),
          twoGroupClub([{ group_id: GROUP_A, session_date: "2026-08-24" }], {
            id: "starter",
            start_date: "2026-08-24",
          }),
        ],
      }),
    );

    const items = data.comingUp.flatMap((day) =>
      day.cohorts.flatMap((cohort) =>
        cohort.items.map((item) => [item.id, item.cancellation] as const),
      ),
    );
    expect(Object.fromEntries(items)).toEqual({
      lan: { kind: "all" },
      starter: { kind: "some", cancelled: 1, groups: 2 },
    });
  });

  it("ignores a cancellation naming a group outside the product's list", () => {
    const decide = productCancellations({
      group_ids: [GROUP_A],
      planned_sessions: [
        {
          session_date: "2026-08-19",
          starts_at: "2026-08-19T14:00:00.000Z",
          ends_at: "2026-08-19T15:30:00.000Z",
          cancelled_group_ids: [GROUP_B],
          held_count: 0,
        },
      ],
    });
    expect(decide("2026-08-19")).toEqual({ kind: "none" });
  });
});

describe("holiday breaks", () => {
  interface BreakSpec {
    id: string;
    startDate: string;
    endDate: string;
    names?: { locale: string; name: string }[];
  }

  /**
   * A product whose `breaks` withdraw their dates from its plan, the way the
   * RPC answers: a withdrawn date is gone from `planned_sessions` and listed
   * instead on the break that took it, earliest break first.
   */
  function withBreaks(
    product: AdminDashboardScheduleProduct,
    breaks: readonly BreakSpec[],
  ): AdminDashboardScheduleProduct {
    const taken = new Set<string>();
    const holidayBreaks = breaks.map((spec) => {
      const withdrawn = product.planned_sessions.filter(
        (session) =>
          !taken.has(session.session_date) &&
          spec.startDate <= session.session_date &&
          session.session_date <= spec.endDate,
      );
      for (const session of withdrawn) taken.add(session.session_date);
      return {
        id: spec.id,
        startDate: spec.startDate,
        endDate: spec.endDate,
        names: spec.names ?? [{ locale: "en", name: `Break ${spec.id}` }],
        withdrawnSessions: withdrawn.map((session) => ({
          date: session.session_date,
          startsAt: new Date(session.starts_at),
          endsAt: new Date(session.ends_at),
          cancelled: false,
        })),
      };
    });
    return {
      ...product,
      planned_sessions: product.planned_sessions.filter(
        (session) => !taken.has(session.session_date),
      ),
      holiday_breaks: holidayBreaks,
    };
  }

  /** A Monday-and-Wednesday club. */
  function club(id = "club") {
    return scheduleProduct({
      id,
      schedule_slots: [
        { weekday: 0, start_time: "17:00", duration_minutes: 90 },
        { weekday: 2, start_time: "17:00", duration_minutes: 90 },
      ],
    });
  }

  it("keeps a withdrawn session on its row, marked with the break's name in the reader's locale", () => {
    const data = build(
      snapshot({
        schedule_products: [
          withBreaks(club(), [
            {
              id: "day-off",
              startDate: "2026-08-19",
              endDate: "2026-08-19",
              names: [
                { locale: "en", name: "Staff day" },
                { locale: "fi", name: "Koulutuspäivä" },
              ],
            },
          ]),
        ],
      }),
    );

    const chips = week(data, "2026-08-17").chips;
    expect(
      chips.map((chip) => [chip.weekday, chip.startTime, chip.holidayBreak]),
    ).toEqual([
      [0, "17:00", null],
      [2, "17:00", "Staff day"],
    ]);
    expect(chips[1].cancellation).toEqual({ kind: "none" });
  });

  it("leaves the week's session count what the plan says it is", () => {
    const data = build(
      snapshot({
        schedule_products: [
          withBreaks(club(), [
            { id: "day-off", startDate: "2026-08-19", endDate: "2026-08-19" },
          ]),
        ],
      }),
    );

    // Two chips on the row, one session: the break's date was never planned.
    const chips = week(data, "2026-08-17").chips;
    expect(chips).toHaveLength(2);
    expect(runningSessionCount(chips)).toBe(1);
    // And the weeks it does not touch are as they were.
    expect(runningSessionCount(week(data, "2026-08-24").chips)).toBe(2);
  });

  it("still shows a product whose whole week is a break, with nothing running", () => {
    const data = build(
      snapshot({
        schedule_products: [
          withBreaks(club(), [
            {
              id: "autumn",
              startDate: "2026-10-12",
              endDate: "2026-10-18",
              names: [{ locale: "en", name: "Autumn break" }],
            },
          ]),
        ],
      }),
    );

    const chips = week(data, "2026-10-12").chips;
    expect(chips.map((chip) => [chip.productId, chip.holidayBreak])).toEqual([
      ["club", "Autumn break"],
      ["club", "Autumn break"],
    ]);
    expect(runningSessionCount(chips)).toBe(0);
  });

  it("places a withdrawn session on the viewer's weekday, as a planned one is", () => {
    const data = build(
      snapshot({
        schedule_products: [
          withBreaks(
            scheduleProduct({
              id: "club",
              schedule_slots: [
                { weekday: 0, start_time: "09:00", duration_minutes: 60 },
              ],
            }),
            [{ id: "day-off", startDate: "2026-08-24", endDate: "2026-08-24" }],
          ),
        ],
      }),
      LOS_ANGELES,
    );

    // Monday 09:00 in Helsinki is Sunday 23:00 in Los Angeles, the week before.
    expect(week(data, "2026-08-17").chips).toMatchObject([
      { weekday: 6, startTime: "23:00", holidayBreak: "Break day-off" },
    ]);
  });

  it("shows nothing for a break whose sessions fall outside the offered weeks", () => {
    const product = club();
    const data = build(
      snapshot({
        schedule_products: [
          {
            ...product,
            holiday_breaks: [
              {
                id: "far",
                startDate: "2027-02-15",
                endDate: "2027-02-21",
                names: [{ locale: "en", name: "Ski break" }],
                withdrawnSessions: [
                  {
                    date: "2027-02-15",
                    startsAt: new Date("2027-02-15T17:00:00+02:00"),
                    endsAt: new Date("2027-02-15T18:30:00+02:00"),
                    cancelled: false,
                  },
                ],
              },
              {
                id: "untouched",
                startDate: "2026-09-01",
                endDate: "2026-09-01",
                names: [{ locale: "en", name: "No session that day" }],
                withdrawnSessions: [],
              },
            ],
          },
        ],
      }),
    );

    expect(
      data.weeks.flatMap((entry) => entry.chips).filter(
        (chip) => chip.holidayBreak !== null,
      ),
    ).toEqual([]);
  });
});

describe("re-grouping into the viewer's week", () => {
  it("moves a Helsinki Monday morning onto the viewer's Sunday evening", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "club",
            schedule_slots: [
              { weekday: 0, start_time: "09:00", duration_minutes: 90 },
            ],
          }),
        ],
      }),
      LOS_ANGELES,
    );

    // 09:00 Helsinki (UTC+3 in August) is 23:00 the previous day in Los
    // Angeles (UTC-7) — a different weekday, in a different week.
    expect(week(data, "2026-08-10").chips).toMatchObject([
      { weekday: 6, startTime: "23:00" },
    ]);
    expect(week(data, "2026-08-17").chips).toMatchObject([
      { weekday: 6, startTime: "23:00" },
    ]);
  });

  it("keeps the authored wall clock when the viewer reads in the authoring zone", () => {
    const data = build(
      snapshot({
        schedule_products: [scheduleProduct({ id: "club" })],
      }),
      HELSINKI,
    );

    expect(week(data, "2026-08-17").chips).toMatchObject([
      { weekday: 0, startTime: "17:00" },
    ]);
  });

  it("follows each zone's own DST transition across the week they disagree on", () => {
    // The EU falls back on 25 October 2026, the US on 1 November. In the week
    // between, Helsinki is UTC+2 and New York is UTC-4 — six hours apart rather
    // than the usual seven — so the same 17:00 slot reads an hour later.
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "club",
            end_date: "2026-11-30",
            schedule_slots: [
              { weekday: 0, start_time: "17:00", duration_minutes: 90 },
            ],
          }),
        ],
      }),
      NEW_YORK,
    );

    expect(week(data, "2026-10-19").chips).toMatchObject([
      { weekday: 0, startTime: "10:00" },
    ]);
    expect(week(data, "2026-10-26").chips).toMatchObject([
      { weekday: 0, startTime: "11:00" },
    ]);
    // Once New York follows a week later, the seven-hour gap is back.
    expect(week(data, "2026-11-02").chips).toMatchObject([
      { weekday: 0, startTime: "10:00" },
    ]);
  });

  it("names the viewer's zone only when something actually converted", () => {
    // Resolved against the live clock rather than the day-granular half, so a
    // DST transition is reflected the moment it happens rather than at the
    // following midnight — which is why it is asked for separately here too.
    const products = [scheduleProduct({ id: "club" })];
    expect(viewerZoneAbbrev(products, HELSINKI, "en", NOW)).toBeNull();
    expect(viewerZoneAbbrev(products, NEW_YORK, "en", NOW)).not.toBeNull();
  });

  it("follows the viewer's own DST transition within the day it happens", () => {
    // Helsinki goes to EEST at 03:00 on 29 March 2026. Both instants are the
    // same calendar day for the viewer, so a day-sampled clock would have given
    // one answer for both.
    const products = [scheduleProduct({ id: "club", timezone: NEW_YORK })];
    expect(
      viewerZoneAbbrev(
        products,
        HELSINKI,
        "en",
        new Date("2026-03-29T00:30:00+02:00"),
      ),
    ).toBe("EET");
    expect(
      viewerZoneAbbrev(
        products,
        HELSINKI,
        "en",
        new Date("2026-03-29T12:00:00+03:00"),
      ),
    ).toBe("EEST");
  });
});

describe("the coming-up feed", () => {
  it("collapses same-date, same-type milestones into one cohort", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "a",
            product_type: "municipality_club",
            start_date: "2026-09-07",
            end_date: "2026-11-27",
          }),
          scheduleProduct({
            id: "b",
            product_type: "municipality_club",
            start_date: "2026-09-07",
            end_date: "2026-11-27",
          }),
          scheduleProduct({
            id: "c",
            product_type: "municipality_club",
            start_date: "2026-09-07",
            end_date: "2026-11-27",
          }),
        ],
      }),
    );

    const startDay = data.comingUp.find((day) => day.date === "2026-09-07");
    expect(startDay?.cohorts).toHaveLength(1);
    expect(startDay?.cohorts[0]).toMatchObject({
      kind: "starts",
      productType: "municipality_club",
    });
    expect(startDay?.cohorts[0].items.map((item) => item.id)).toEqual([
      "a",
      "b",
      "c",
    ]);

    const endDay = data.comingUp.find((day) => day.date === "2026-11-27");
    expect(endDay?.cohorts[0]).toMatchObject({ kind: "ends" });
    expect(endDay?.cohorts[0].items).toHaveLength(3);
  });

  it("keeps different product types in separate cohorts, in the page's order", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "camp",
            product_type: "camp",
            start_date: "2026-09-07",
            end_date: "2026-09-11",
          }),
          scheduleProduct({
            id: "club",
            product_type: "consumer_club",
            start_date: "2026-09-07",
            end_date: "2026-12-01",
          }),
        ],
      }),
    );

    const day = data.comingUp.find((entry) => entry.date === "2026-09-07");
    expect(day?.cohorts.map((cohort) => cohort.productType)).toEqual([
      "consumer_club",
      "camp",
    ]);
  });

  it("counts a trial's start against the session it starts with", () => {
    const data = build(
      snapshot({
        schedule_products: [
          // A Wednesday start for a Monday slot: the first session is the 24th.
          scheduleProduct({
            id: "trial",
            product_type: "trial",
            start_date: "2026-08-19",
            seat_count: 6,
            active_count: 7,
            sessionCounts: { "2026-08-24": 2, "2026-08-31": 5 },
          }),
        ],
      }),
    );

    const day = data.comingUp.find((entry) => entry.date === "2026-08-19");
    expect(day?.cohorts[0].items).toMatchObject([
      { id: "trial", activeCount: 2, seatCount: 6 },
    ]);
  });

  it("calls a single-date product a run rather than a start", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "lan",
            product_type: "event",
            start_date: "2026-08-19",
            end_date: "2026-08-19",
          }),
        ],
      }),
    );

    expect(data.comingUp).toHaveLength(1);
    expect(data.comingUp[0]).toMatchObject({ date: "2026-08-19" });
    expect(data.comingUp[0].cohorts[0].kind).toBe("runs");
  });

  it("says nothing about a milestone already past, or beyond the horizon", () => {
    const data = build(
      snapshot({
        schedule_products: [
          scheduleProduct({
            id: "already-running",
            start_date: "2026-08-10",
            end_date: "2027-05-30",
          }),
          scheduleProduct({
            id: "starts-today",
            start_date: TODAY,
            end_date: "2027-05-30",
          }),
        ],
      }),
    );

    // The horizon is the rest of this month plus three more — to 1 December —
    // so neither term's end appears, and only today's start does.
    expect(data.comingUp).toHaveLength(1);
    expect(data.comingUp[0].cohorts[0].items.map((item) => item.id)).toEqual([
      "starts-today",
    ]);
  });
});

describe("the attention queue", () => {
  it("carries each fact structurally, in priority order, dropping the ones that are fine", () => {
    const data = build(
      snapshot({
        attention_products: [
          attentionProduct({
            id: "club",
            translations: [{ locale: "en", name: "Minecraft-klubi Espoo" }],
            unassigned_count: 1,
            groups_without_gedu: [
              { id: "g1", name: "Tiistai A", fallback_ordinal: null },
              { id: "g2", name: null, fallback_ordinal: 2 },
            ],
            empty_groups_without_gedu: [
              { id: "g3", name: "Tiistai C", fallback_ordinal: null },
            ],
            waitlist: { waitlist_count: 3, open_seats: 1, live_offer_count: 0 },
            missing_gedu_fee: true,
            missing_invoice_customer: true,
          }),
        ],
      }),
    );

    expect(data.products[0]).toMatchObject({
      productId: "club",
      name: "Minecraft-klubi Espoo",
      href: { pathname: "/admin/consumer-clubs/[id]", params: { id: "club" } },
    });
    // Nothing is worded here: the mapping is pure, so an issue leaves as the
    // message key its `kind` names plus the values that key interpolates. The
    // sentences live in `messages/` and the cards do the joining.
    expect(
      data.products[0].issues.map(({ id: _id, ...issue }) => issue),
    ).toEqual([
      { kind: "unassigned-gamers", values: { count: 1 } },
      // Each group line carries its product's name and the group's naming as a
      // pair, for the card to label in the reader's language.
      {
        kind: "group-without-gedu",
        values: {
          group: { name: "Tiistai A", fallbackOrdinal: null },
        },
      },
      {
        kind: "group-without-gedu",
        values: {
          group: { name: null, fallbackOrdinal: 2 },
        },
      },
      { kind: "waitlist-open-seats", values: { waiting: 3, open: 1, offers: 0 } },
      // Below the waitlist line and above the fee: an empty unstaffed group is
      // a loose end rather than a child nobody is looking after, and this is
      // where the queue says so.
      {
        kind: "empty-group-without-gedu",
        values: {
          group: { name: "Tiistai C", fallbackOrdinal: null },
        },
      },
      { kind: "missing-gedu-fee" },
      // Last, because it is the bottom of the ranking: a blank field on a form,
      // below every line about a person.
      { kind: "missing-invoice-customer" },
    ]);
    // The ids are asserted whole rather than counted, because a count only
    // proves they differ — it does not pin *how*. Each is product, kind and,
    // where a kind can repeat on one card, the group it is about; that last
    // part is what keeps three group lines from sharing a React key, and the
    // kind infix is what keeps a populated and an empty group line legible as
    // two different lines wherever an id is read back.
    expect(data.products[0].issues.map((issue) => issue.id)).toEqual([
      "club-unassigned-gamers",
      "club-group-without-gedu-g1",
      "club-group-without-gedu-g2",
      "club-waitlist-open-seats",
      "club-empty-group-without-gedu-g3",
      "club-missing-gedu-fee",
      "club-missing-invoice-customer",
    ]);
  });

  it("emits the missing invoice customer as its own line, beside the fee and never instead of it", () => {
    // The two invoicing gaps are one flag each on the wire and two lines on the
    // card, and a club can be in either state without the other. A pass that
    // folded them — or that read one flag for both — would produce a card
    // missing a line the admin has to act on, which is the failure a count of
    // issues would not catch.
    const both = build(
      snapshot({
        attention_products: [
          attentionProduct({
            id: "club",
            product_type: "municipality_club",
            missing_municipality_fee: true,
            missing_invoice_customer: true,
          }),
        ],
      }),
    );

    expect(
      both.products[0].issues.map(({ id: _id, ...issue }) => issue),
    ).toEqual([
      { kind: "missing-municipality-fee" },
      { kind: "missing-invoice-customer" },
    ]);

    const customerOnly = build(
      snapshot({
        attention_products: [
          attentionProduct({
            id: "club",
            product_type: "municipality_club",
            missing_invoice_customer: true,
          }),
        ],
      }),
    );

    expect(
      customerOnly.products[0].issues.map(({ id: _id, ...issue }) => issue),
    ).toEqual([{ kind: "missing-invoice-customer" }]);
  });

  it("keeps an empty unstaffed group out of the populated group's line", () => {
    // The two arrays are disjoint on the wire, and the mapping reads each one
    // exactly once. A pass that folded them together would produce the right
    // number of lines with the wrong ranks and the wrong tint — the one failure
    // mode a count of issues would not catch.
    const data = build(
      snapshot({
        attention_products: [
          attentionProduct({
            id: "club",
            // The product's only group, unnamed.
            empty_groups_without_gedu: [
              { id: "g1", name: null, fallback_ordinal: null },
            ],
          }),
        ],
      }),
    );

    expect(
      data.products[0].issues.map(({ id: _id, ...issue }) => issue),
    ).toEqual([
      {
        kind: "empty-group-without-gedu",
        values: {
          group: { name: null, fallbackOrdinal: null },
        },
      },
    ]);
  });

  it("carries the live seat-offer count into the waitlist fact", () => {
    // The RPC only lists a product whose open seats exceed its live offers, so
    // this is the shape the card has to explain: four queued, two seats free,
    // one family already asked — and therefore one offer still to send. The
    // count would be silently droppable without this case, and the line would
    // go back to reading as though nobody had been asked at all.
    const data = build(
      snapshot({
        attention_products: [
          attentionProduct({
            id: "club",
            waitlist: { waitlist_count: 4, open_seats: 2, live_offer_count: 1 },
          }),
        ],
      }),
    );

    expect(
      data.products[0].issues.map(({ id: _id, ...issue }) => issue),
    ).toEqual([
      { kind: "waitlist-open-seats", values: { waiting: 4, open: 2, offers: 1 } },
    ]);
  });

  it("gives each date of a product sold a date at a time its own waitlist line", () => {
    // A trial's cap and line are per date, so its pressure arrives per date
    // with the product-wide pair null — and a trial whose only problem it is
    // must still carry a line, or its card in the queue would say nothing.
    const data = build(
      snapshot({
        attention_products: [
          attentionProduct({
            id: "trial",
            product_type: "trial",
            waitlist: null,
            dated_waitlist: [
              {
                session_date: "2026-11-02",
                starts_at: "2026-11-02T14:00:00+00:00",
                waitlist_count: 3,
                open_seats: 1,
                live_offer_count: 0,
              },
              {
                session_date: "2026-11-09",
                starts_at: "2026-11-09T14:00:00+00:00",
                waitlist_count: 2,
                open_seats: 2,
                live_offer_count: 1,
              },
            ],
          }),
        ],
      }),
    );

    expect(data.products[0].issues).toEqual([
      {
        id: "trial-dated-waitlist-open-seats-2026-11-02",
        kind: "dated-waitlist-open-seats",
        values: { startsAt: "2026-11-02T14:00:00+00:00", waiting: 3, open: 1, offers: 0 },
      },
      {
        id: "trial-dated-waitlist-open-seats-2026-11-09",
        kind: "dated-waitlist-open-seats",
        values: { startsAt: "2026-11-09T14:00:00+00:00", waiting: 2, open: 2, offers: 1 },
      },
    ]);
  });

  it("prefers the viewer's locale for a product's name, falling back to English", () => {
    const data = build(
      snapshot({
        attention_products: [
          attentionProduct({
            id: "club",
            translations: [
              { locale: "en", name: "Minecraft Club Espoo" },
              { locale: "fi", name: "Minecraft-klubi Espoo" },
            ],
            missing_gedu_fee: true,
          }),
        ],
      }),
    );
    expect(data.products[0].name).toBe("Minecraft Club Espoo");

    const finnish = buildAdminDashboardData({
      snapshot: snapshot({
        attention_products: [
          attentionProduct({
            id: "club",
            translations: [
              { locale: "en", name: "Minecraft Club Espoo" },
              { locale: "fi", name: "Minecraft-klubi Espoo" },
            ],
            missing_gedu_fee: true,
          }),
        ],
      }),
      locale: "fi",
      viewerTimeZone: HELSINKI,
      now: NOW,
    });
    expect(finnish.products[0].name).toBe("Minecraft-klubi Espoo");
  });
});

/**
 * Built against the *ticking* clock rather than the day-granular half — a wait
 * has to age while the page sits open — so it is asked for on its own here,
 * exactly as the shell asks for it.
 */
describe("the Gedu tasks", () => {
  it("names the wait relative to the page's own clock, and only the wait", () => {
    const queue = buildGeduTasks(
      [
        {
          id: "38763617-b031-49af-9fd4-3320e7509019",
          first_name: "Venla",
          last_name: "Salminen",
          created_at: "2026-08-15T09:20:00+03:00",
          // One candidate has signed the current contract and one has not, so
          // the fixture pair covers both standings a queue card can show.
          certification: {
            contract_accepted_at: "2026-08-16T10:00:00+03:00",
            criminal_record_check_at: null,
          },
          team_profile_awaiting_review: false,
        },
        {
          id: "4889fea4-0602-438f-adfe-2cef72d485ff",
          first_name: "Helmi",
          last_name: "Koskinen",
          created_at: "2026-06-17T09:20:00+03:00",
          certification: {
            contract_accepted_at: null,
            criminal_record_check_at: null,
          },
          team_profile_awaiting_review: false,
        },
      ],
      "en",
      NOW,
      HELSINKI,
    );

    // The relative phrase and nothing else: `Intl` formats it per locale, and
    // the sentence around it ("registered …") is the card's translated copy.
    expect(queue[0]).toMatchObject({
      name: "Venla Salminen",
      registeredAgo: "2 days ago",
    });
    expect(queue[1].registeredAgo).toBe("2 months ago");
  });

  it("dates an acceptance in the viewer's zone, and says nothing where there is none", () => {
    // 00:40 on the 16th in Helsinki is still 17:40 on the 15th in Los Angeles.
    // An acceptance is an instant, so it converts — a queue that rendered the
    // stored date as itself would put a signature on the wrong day for every
    // reader west of the product.
    const candidates = [
      {
        id: "38763617-b031-49af-9fd4-3320e7509019",
        first_name: "Venla",
        last_name: "Salminen",
        created_at: "2026-08-15T09:20:00+03:00",
        certification: {
          contract_accepted_at: "2026-08-16T00:40:00+03:00",
          criminal_record_check_at: null,
        },
        team_profile_awaiting_review: false,
      },
      {
        id: "4889fea4-0602-438f-adfe-2cef72d485ff",
        first_name: "Helmi",
        last_name: "Koskinen",
        created_at: "2026-06-17T09:20:00+03:00",
        certification: {
          contract_accepted_at: null,
          criminal_record_check_at: null,
        },
        team_profile_awaiting_review: false,
      },
    ];

    const helsinki = buildGeduTasks(candidates, "en", NOW, HELSINKI);
    expect(helsinki[0].certification?.contractAcceptedOn).toBe("16 Aug 2026");
    // Never signed, and "signed a version that has since been superseded", are
    // the same null on the wire and the same silence here: the question is
    // standing under the terms in force today.
    expect(helsinki[1].certification?.contractAcceptedOn).toBeNull();

    const losAngeles = buildGeduTasks(
      candidates,
      "en",
      NOW,
      LOS_ANGELES,
    );
    expect(losAngeles[0].certification?.contractAcceptedOn).toBe("15 Aug 2026");
  });

  it("dates a criminal record check in the viewer's zone, independently of the contract", () => {
    // The same midnight-straddling instant as above, on the other standing —
    // and the two candidates disagree with each other on both counts, which is
    // what would catch a mapping that read one field into the other.
    const candidates = [
      {
        id: "38763617-b031-49af-9fd4-3320e7509019",
        first_name: "Venla",
        last_name: "Salminen",
        created_at: "2026-08-15T09:20:00+03:00",
        certification: {
          contract_accepted_at: null,
          criminal_record_check_at: "2026-08-16T00:40:00+03:00",
        },
        team_profile_awaiting_review: false,
      },
      {
        id: "4889fea4-0602-438f-adfe-2cef72d485ff",
        first_name: "Helmi",
        last_name: "Koskinen",
        created_at: "2026-06-17T09:20:00+03:00",
        certification: {
          contract_accepted_at: "2026-08-16T00:40:00+03:00",
          criminal_record_check_at: null,
        },
        team_profile_awaiting_review: false,
      },
    ];

    const helsinki = buildGeduTasks(candidates, "en", NOW, HELSINKI);
    expect(helsinki[0].certification?.criminalRecordCheckOn).toBe("16 Aug 2026");
    expect(helsinki[0].certification?.contractAcceptedOn).toBeNull();
    // No check recorded, and one recorded as unacceptable, are the same false
    // in the column and so the same null on the wire: both mean the check has
    // not been satisfied, and the queue does not pretend to tell them apart.
    expect(helsinki[1].certification?.criminalRecordCheckOn).toBeNull();

    const losAngeles = buildGeduTasks(
      candidates,
      "en",
      NOW,
      LOS_ANGELES,
    );
    expect(losAngeles[0].certification?.criminalRecordCheckOn).toBe("15 Aug 2026");
  });
});

describe("an empty platform", () => {
  it("still offers a full week window, with nothing in it", () => {
    const data = build(snapshot());

    expect(data.products).toEqual([]);
    expect(buildGeduTasks([], "en", NOW, HELSINKI)).toEqual([]);
    expect(data.comingUp).toEqual([]);
    expect(data.weeks.length).toBeGreaterThan(0);
    expect(data.weeks.every((entry) => entry.chips.length === 0)).toBe(true);
    expect(data.weeks[data.currentWeekIndex].weekStart).toBe("2026-08-17");
  });
});
