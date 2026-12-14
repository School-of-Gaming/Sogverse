import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enGedu from "@/../messages/en/gedu.json";
import enSessionBadge from "@/../messages/en/sessionBadge.json";
import enSessionFeed from "@/../messages/en/sessionFeed.json";
import enCommon from "@/../messages/en/common.json";
import { NO_SESSION_STAFFING } from "@/lib/session-staffing";
import { NowProvider } from "@/providers/now-provider";
import { TimezoneProvider } from "@/providers/timezone-provider";
import { SessionFeed } from "@/components/gedu/session-feed/SessionFeed";
import type {
  FutureSessionFeedEntry,
  SessionFeedMembers,
} from "@/components/gedu/session-feed/types";
import type { BillingMode } from "@/types";

const messages = {
  gedu: enGedu,
  sessionBadge: enSessionBadge,
  sessionFeed: enSessionFeed,
  common: enCommon,
};

// Nothing below opens a note field.
vi.mock("@/components/ui/rich-text-editor", () =>
  import("../../mocks/rich-text-editor"),
);

/**
 * ============================================================================
 * Who a session that has not started names on its card.
 * ============================================================================
 *
 * A free product expects no-shows, so nobody is assumed to be coming and every
 * card ahead lists its whole register — on a trial, exactly who booked that
 * date. Any other product assumes everybody is coming and lists only who has
 * said they will not, which nothing records yet: its cards ahead look as they
 * always have.
 */

const copy = messages.gedu.sessionFeed;

const TUULI = { id: "0c6b2f4e-8a1d-4e7b-9f35-2d8c1a6e4b90", firstName: "Tuuli" };
const VAINO = { id: "7e3a9d15-4c2b-4f86-a0d7-5b1e8c3f9a24", firstName: "Väinö" };

const MINUTE = 60 * 1000;
const WEEK = 7 * 24 * 60 * MINUTE;

/** Monday 16 March 2026, 16:30–18:00 Helsinki, and the Monday after it. */
const WEEK_ONE = new Date("2026-03-16T14:30:00.000Z");
const WEEK_TWO = new Date(WEEK_ONE.getTime() + WEEK);
const LENGTH = 90 * MINUTE;
/** The Friday before the first of them. */
const NOW = new Date("2026-03-13T09:00:00.000Z");

function future(startsAt: Date): FutureSessionFeedEntry {
  return {
    kind: "future",
    id: `group-1:${startsAt.toISOString()}`,
    startsAt,
    endsAt: new Date(startsAt.getTime() + LENGTH),
    staffing: NO_SESSION_STAFFING,
    report: null,
    staffNote: null,
    attendance: {},
    images: [],
    lastEditedBy: null,
  };
}

/** Furthest away first, as the feed is handed them. */
const ENTRIES = [future(WEEK_TWO), future(WEEK_ONE)];

/** A trial: each gamer is placed for the one session they booked. */
const TRIAL_MEMBERS: SessionFeedMembers = {
  roster: [TUULI, VAINO],
  placements: [
    placedFor(TUULI, WEEK_ONE),
    placedFor(VAINO, WEEK_TWO),
  ],
};

/** A club: both members placed long ago and still there. */
const CLUB_MEMBERS: SessionFeedMembers = {
  roster: [TUULI, VAINO],
  placements: [TUULI, VAINO].map((gamer) => ({
    participantId: gamer.id,
    firstName: gamer.firstName,
    startedAt: new Date("2026-01-05T09:00:00.000Z"),
    endedAt: null,
    pauses: [],
  })),
};

function placedFor(gamer: typeof TUULI, startsAt: Date) {
  return {
    participantId: gamer.id,
    firstName: gamer.firstName,
    startedAt: startsAt,
    endedAt: new Date(startsAt.getTime() + LENGTH),
    pauses: [],
  };
}

/**
 * The feed, with the later session revealed: it opens on the next one alone,
 * and these cases are about every card ahead.
 */
function renderFeed(
  billingMode: BillingMode,
  members: SessionFeedMembers,
  now: Date = NOW,
) {
  const view = render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <NowProvider initialNow={now}>
          <SessionFeed
            entries={ENTRIES}
            now={now}
            members={members}
            billingMode={billingMode}
            sourceTimeZone="Europe/Helsinki"
            editingEntryId={null}
            onEditEntry={() => {}}
            onSaveEntry={() => {}}
            onSendReport={() =>
              Promise.resolve({ sent: 0, failed: 0, skipped: 0 })
            }
            onAddPhoto={() => Promise.resolve("")}
            onRemovePhoto={() => Promise.resolve()}
          />
        </NowProvider>
      </TimezoneProvider>
    </NextIntlClientProvider>,
  );
  fireEvent.click(view.getByRole("button", { name: "1 more upcoming session" }));
  return view;
}

function names(list: HTMLElement): string[] {
  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent.replace(copy.unmarkedLabel, ""));
}

afterEach(() => {
  cleanup();
});

describe("a free product's cards ahead", () => {
  it("list each session's own register: on a trial, who booked that date", () => {
    const view = renderFeed("free", TRIAL_MEMBERS);
    const [weekTwo, weekOne] = view.getAllByRole("list", {
      name: copy.bookedLegend,
    });
    expect(names(weekOne)).toEqual(["Tuuli"]);
    expect(names(weekTwo)).toEqual(["Väinö"]);
  });

  it("list them unmarked", () => {
    const view = renderFeed("free", CLUB_MEMBERS);
    for (const list of view.getAllByRole("list", { name: copy.bookedLegend })) {
      expect(within(list).getAllByText(copy.unmarkedLabel)).toHaveLength(2);
    }
  });

  it("give way to the register once the session starts", () => {
    // Mid-way through week one: that card is live, week two is still ahead.
    const view = renderFeed(
      "free",
      TRIAL_MEMBERS,
      new Date(WEEK_ONE.getTime() + 30 * MINUTE),
    );
    const lists = view.getAllByRole("list", { name: copy.bookedLegend });
    expect(lists).toHaveLength(1);
    expect(names(lists[0])).toEqual(["Väinö"]);
  });
});

describe("a paid, contract or subscription club's cards ahead", () => {
  it.each(["paid", "external_contract"] as const)(
    "name nobody on a %s product, as before",
    (mode) => {
      const view = renderFeed(mode, CLUB_MEMBERS);
      expect(view.queryByRole("list", { name: copy.bookedLegend })).toBeNull();
      expect(
        view.queryByRole("list", { name: copy.notComingLegend }),
      ).toBeNull();
      expect(
        view.queryByRole("list", { name: copy.attendanceLegend }),
      ).toBeNull();
      expect(view.queryByText("Tuuli")).toBeNull();
      expect(view.queryByText("Väinö")).toBeNull();
    },
  );
});
