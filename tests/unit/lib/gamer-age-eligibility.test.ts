import { describe, it, expect, afterEach, vi } from "vitest";
import { computeAge, gamerAgeFit } from "@/lib/gamer-age-eligibility";

/**
 * **Which children a product's age band refuses, and — the part worth the
 * test — which ones it must not.**
 *
 * Two things make this more than subtraction. The stored birth is a year and a
 * month, with no day, so every child's real age today is one of two adjacent
 * numbers and the helper has to pick a side deliberately at each end. And the two ends read the calendar at
 * different dates: the minimum is measured at the later of today and the
 * product's start date, the maximum today. Both choices favour the family, and
 * the cases below are written so that a change to either shows up as a child
 * being wrongly let in or wrongly locked out rather than as a number moving.
 *
 * Every date here is a bare `YYYY-MM-DD` string, which is what the helper takes
 * — so nothing in this file depends on the runtime's timezone.
 */

/**
 * An 8–12 band with hard ends, on a club that started before every `today`
 * below, which is the ordinary club: its lower end is measured today.
 */
const BAND = {
  minAge: 8,
  maxAge: 12,
  softMinAge: null,
  softMaxAge: null,
  startDate: "2026-01-01",
};

describe("inside the band", () => {
  it("passes a child comfortably in range", () => {
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2016, month: 3 }, today: "2026-09-10" }),
    ).toBeNull();
  });

  it("passes a child at each end of it", () => {
    // Exactly 8, and exactly 12 with the month still to run.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2018, month: 9 }, today: "2026-09-10" }),
    ).toBeNull();
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2014, month: 9 }, today: "2026-09-10" }),
    ).toBeNull();
  });
});

describe("the lower end resolves the unknown day in the child's favour", () => {
  it("refuses a child who cannot be old enough on any day of their month", () => {
    // Born some time in September 2019: seven whichever day it was.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2019, month: 9 }, today: "2026-09-10" }),
    ).toBe("under");
  });

  it("admits a child whose birthday month is this month", () => {
    // Born some time in September 2018. Born on the 1st they are already
    // eight; born on the 30th they are still seven for another twenty days.
    // The oldest they could be is what the minimum is tested against, so they
    // are in — and a helper measuring the youngest would lock them out for
    // three weeks of the month they turn eight in.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2018, month: 9 }, today: "2026-09-10" }),
    ).toBeNull();
  });

  it("refuses them on the last day before that month", () => {
    // One day earlier and no day of September can have happened yet.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2018, month: 9 }, today: "2026-08-31" }),
    ).toBe("under");
  });
});

describe("the lower end is measured at the start date, not at the click", () => {
  it("admits a child who turns old enough before the product starts", () => {
    // Seven today, eight when the club's first session runs. Refusing them a
    // seat in the weeks beforehand refuses them on a fact that is no longer
    // true by the time it matters.
    expect(
      gamerAgeFit({
        minAge: 8,
        maxAge: 12,
        softMinAge: null,
        softMaxAge: null,
        birth: { year: 2018, month: 11 },
        today: "2026-09-10",
        startDate: "2027-01-15",
      }),
    ).toBeNull();
  });

  it("admits a child who turns old enough exactly ON the start date", () => {
    // The boundary the rule is written at: their eighth birthday is the first
    // day of the club.
    expect(
      gamerAgeFit({
        minAge: 8,
        maxAge: 12,
        softMinAge: null,
        softMaxAge: null,
        birth: { year: 2019, month: 1 },
        today: "2026-09-10",
        startDate: "2027-01-01",
      }),
    ).toBeNull();
  });

  it("refuses a child who is still short on the start date", () => {
    expect(
      gamerAgeFit({
        minAge: 8,
        maxAge: 12,
        softMinAge: null,
        softMaxAge: null,
        birth: { year: 2019, month: 2 },
        today: "2026-09-10",
        startDate: "2027-01-01",
      }),
    ).toBe("under");
  });

  it("ignores a start date already in the past", () => {
    // A club that started in the spring is measured today, exactly as an
    // open-ended one is — the reference is the *later* of the two, and a past
    // start date is never it. Seven at the start, eight now, in either way.
    expect(
      gamerAgeFit({
        minAge: 8,
        maxAge: 12,
        softMinAge: null,
        softMaxAge: null,
        birth: { year: 2018, month: 6 },
        today: "2026-09-10",
        startDate: "2026-03-01",
      }),
    ).toBeNull();
  });
});

describe("the upper end resolves the unknown day in the child's favour", () => {
  it("admits a child whose thirteenth birthday month is this month", () => {
    // Born some time in September 2013. Born on the 1st they turned thirteen
    // nine days ago; born on the 30th they are still twelve. The youngest they
    // could be is what the maximum is tested against, so they are in.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2013, month: 9 }, today: "2026-09-10" }),
    ).toBeNull();
  });

  it("refuses them once the month is over", () => {
    // October: no day of September 2013 leaves them under thirteen any more.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2013, month: 9 }, today: "2026-10-01" }),
    ).toBe("over");
  });

  it("admits them right up to the day the youngest of them turns thirteen", () => {
    // September has 30 days, so the youngest possible birth date is the 30th
    // and the 29th is the last day on which *no* day of that month makes them
    // thirteen. The day after, the youngest of them has had their birthday and
    // the band has nothing left to be generous with.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2013, month: 9 }, today: "2026-09-29" }),
    ).toBeNull();
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2013, month: 9 }, today: "2026-09-30" }),
    ).toBe("over");
  });

  it("gets February's short month right", () => {
    // The last day of the birth month is computed, not assumed: February 2014
    // ends on the 28th, so the 28th of February is already the day the
    // youngest possible child turns thirteen. Were the month taken as 30 days
    // long — or as any length past the 28th — this pair would come out the
    // other way round.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2014, month: 2 }, today: "2027-02-27" }),
    ).toBeNull();
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2014, month: 2 }, today: "2027-02-28" }),
    ).toBe("over");
  });

  it("gets a leap February right", () => {
    // Born some time in February 2016, which had 29 days — so the youngest
    // they could be was born on the 29th, and the 28th of February 2029 is
    // still a day on which no day of that month has made them thirteen.
    // A month taken as 28 days long (2029's own February) would refuse them a
    // day early; the length has to come from the BIRTH month.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2016, month: 2 }, today: "2029-02-28" }),
    ).toBeNull();
    // The 1st of March is the first day past every possible birthday in that
    // month, leap day included.
    expect(
      gamerAgeFit({ ...BAND, birth: { year: 2016, month: 2 }, today: "2029-03-01" }),
    ).toBe("over");
  });

  it("is measured today whatever the start date says", () => {
    // A child who turns thirteen before the club starts is not refused for it:
    // the upper end is about who the product is for, and the family has
    // already decided that. The start date only ever moves the lower end.
    expect(
      gamerAgeFit({
        minAge: 8,
        maxAge: 12,
        softMinAge: null,
        softMaxAge: null,
        birth: { year: 2013, month: 12 },
        today: "2026-09-10",
        startDate: "2027-06-01",
      }),
    ).toBeNull();
  });
});

describe("a null bound never blocks", () => {
  it("lets a very young child through a product with no minimum", () => {
    expect(
      gamerAgeFit({
        minAge: null,
        maxAge: 12,
        softMinAge: null,
        softMaxAge: null,
        birth: { year: 2023, month: 5 },
        today: "2026-09-10",
        startDate: "2026-01-01",
      }),
    ).toBeNull();
  });

  it("lets a teenager through a product with no maximum", () => {
    expect(
      gamerAgeFit({
        minAge: 8,
        maxAge: null,
        softMinAge: null,
        softMaxAge: null,
        birth: { year: 2008, month: 5 },
        today: "2026-09-10",
        startDate: "2026-01-01",
      }),
    ).toBeNull();
  });

  it("refuses nobody at all when the product names neither", () => {
    expect(
      gamerAgeFit({
        minAge: null,
        maxAge: null,
        softMinAge: null,
        softMaxAge: null,
        birth: { year: 2008, month: 5 },
        today: "2026-09-10",
        startDate: "2026-01-01",
      }),
    ).toBeNull();
  });
});

/**
 * **A soft limit lets a child just outside the band be picked, with a note.**
 * The same 8–12 band, softened by two years at each end. What is worth pinning
 * is that a soft limit is read by exactly the core band's rules — the start
 * date and the family's side of the birth month at the lower end, today and the
 * youngest they could be at the upper — so the soft zone's edges move with the
 * band's and never contradict them.
 */
const SOFT_BAND = {
  minAge: 8,
  maxAge: 12,
  softMinAge: 6,
  softMaxAge: 14,
  startDate: "2026-01-01",
};

describe("soft limits", () => {
  it("still passes a child inside the band", () => {
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2016, month: 3 }, today: "2026-09-10" }),
    ).toBeNull();
  });

  it("marks a child below the band but inside the soft limit as soft", () => {
    // Seven, and six exactly at the limit: both inside it.
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2019, month: 3 }, today: "2026-09-10" }),
    ).toBe("softUnder");
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2020, month: 3 }, today: "2026-09-10" }),
    ).toBe("softUnder");
  });

  it("refuses a child below the soft limit too", () => {
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2021, month: 3 }, today: "2026-09-10" }),
    ).toBe("under");
  });

  it("marks a child above the band but inside the soft limit as soft", () => {
    // Thirteen, and fourteen exactly at the limit.
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2013, month: 3 }, today: "2026-09-10" }),
    ).toBe("softOver");
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2012, month: 3 }, today: "2026-09-10" }),
    ).toBe("softOver");
  });

  it("refuses a child above the soft limit too", () => {
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2011, month: 3 }, today: "2026-09-10" }),
    ).toBe("over");
  });

  it("keeps a side hard when only the other is softened", () => {
    // No soft lower limit: a seven-year-old is refused exactly as before,
    // while the softened upper end still lets a thirteen-year-old be picked.
    const upperOnly = { ...SOFT_BAND, softMinAge: null };
    expect(
      gamerAgeFit({ ...upperOnly, birth: { year: 2019, month: 3 }, today: "2026-09-10" }),
    ).toBe("under");
    expect(
      gamerAgeFit({ ...upperOnly, birth: { year: 2013, month: 3 }, today: "2026-09-10" }),
    ).toBe("softOver");
  });

  it("measures the soft lower limit at the start date", () => {
    // Five today, six by the first session: inside the soft limit when it
    // matters. With no start date to look ahead to, five is refused.
    expect(
      gamerAgeFit({
        ...SOFT_BAND,
        birth: { year: 2020, month: 11 },
        today: "2026-09-10",
        startDate: "2027-01-15",
      }),
    ).toBe("softUnder");
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2020, month: 11 }, today: "2026-09-10" }),
    ).toBe("under");
  });

  it("resolves the birth month in the family's favour at the soft lower limit", () => {
    // Born some time in September 2020: born on the 1st they are already six.
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2020, month: 9 }, today: "2026-09-10" }),
    ).toBe("softUnder");
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2020, month: 9 }, today: "2026-08-31" }),
    ).toBe("under");
  });

  it("resolves the birth month in the family's favour at the soft upper limit", () => {
    // Born some time in September 2011: the youngest of them turns fifteen on
    // the 30th, so the 29th is still inside the soft limit.
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2011, month: 9 }, today: "2026-09-29" }),
    ).toBe("softOver");
    expect(
      gamerAgeFit({ ...SOFT_BAND, birth: { year: 2011, month: 9 }, today: "2026-09-30" }),
    ).toBe("over");
  });

  it("measures the soft upper limit today whatever the start date says", () => {
    // Fourteen today and fifteen by the start: the upper end never looks ahead.
    expect(
      gamerAgeFit({
        ...SOFT_BAND,
        birth: { year: 2011, month: 12 },
        today: "2026-09-10",
        startDate: "2027-06-01",
      }),
    ).toBe("softOver");
  });
});

describe("computeAge", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts a child a year older from the 1st of their birth month", () => {
    // Fixed wall-clock instant: 2026-05-19 12:00 UTC.
    vi.setSystemTime(new Date("2026-05-19T12:00:00Z"));
    expect(computeAge({ year: 2010, month: 4 }, "Europe/Helsinki")).toBe(16);
    expect(computeAge({ year: 2010, month: 5 }, "Europe/Helsinki")).toBe(16);
    expect(computeAge({ year: 2010, month: 6 }, "Europe/Helsinki")).toBe(15);
  });

  it("turns the month in the supplied zone, not UTC", () => {
    // 2026-01-01 02:00 UTC is still 2025-12-31 in America/Los_Angeles.
    // A child born in January 2016 turns 10 on the UTC date, but in LA it is
    // still December and they are 9. computeAge must follow the LA calendar.
    vi.setSystemTime(new Date("2026-01-01T02:00:00Z"));
    expect(computeAge({ year: 2016, month: 1 }, "UTC")).toBe(10);
    expect(computeAge({ year: 2016, month: 1 }, "America/Los_Angeles")).toBe(9);
  });
});
