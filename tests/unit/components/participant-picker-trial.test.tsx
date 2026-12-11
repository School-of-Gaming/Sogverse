import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enAdmin from "@/../messages/en/admin.json";
import enCommon from "@/../messages/en/common.json";
import { ParticipantPickerSheet } from "@/components/admin/products/participant-picker-sheet";
import { TimezoneProvider } from "@/providers/timezone-provider";
import type { SessionSeatCount } from "@/services/groups/groups.contracts";
import type {
  UserListEntry,
  UserListGamer,
} from "@/services/users/users.contracts";

/**
 * On a trial the admin books a gamer onto one session, so the picker asks which
 * before any Add can go, and every Add carries the session chosen. A full
 * session is offered all the same, named full: admins are trusted, and the
 * count is the fact they weigh. A cancelled one is not offered at all. An
 * admin has no booking horizon, so the picker reads later sessions on request.
 * A gamer waiting in a session's line holds their one place on the trial, so
 * they are refused as a booked gamer is, naming the date they wait for. Opened
 * to put gamers in line, the same picker says so, and every Add carries the
 * session whose line they join.
 */

// Real UUIDs, hardcoded: rows draw identicons from the id's hex bytes.
const PARENT_ID = "4f0c2a3e-58b1-4b0e-a7a3-0f61c1e5d2b4";
const CHILD_ID = "b7e1d6c2-3a4f-4e59-8c0d-2f9a6b1e7c35";

const CHILD: UserListGamer = {
  id: CHILD_ID,
  first_name: "Oona",
  last_name: "Virtanen",
  email: "oona@gamer.sogverse.internal",
  email_verified_at: null,
  role: "gamer",
  created_at: "2026-01-01T00:00:00.000Z",
  sign_in: "parent",
};

const PARENT: UserListEntry = {
  id: PARENT_ID,
  first_name: "Marja",
  last_name: "Virtanen",
  email: "marja@example.test",
  email_verified_at: null,
  role: "customer",
  phone: null,
  currency: null,
  locale: "en",
  home_location_id: null,
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  utm_content: null,
  utm_term: null,
  registration_marketing_consent: null,
  signup_intent_kind: null,
  signup_intent_id: null,
  spoken_languages: [],
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  certified: false,
  criminal_record_check_passed: false,
  linked_gamers: [CHILD],
  qualifications: [],
};

vi.mock("@/services/users/users.queries", () => ({
  useUserList: () => ({
    data: { rows: [PARENT], total: 1 },
    isPending: false,
    isPlaceholderData: false,
    hasNextPage: false,
    isFetching: false,
    isFetchingNextPage: false,
    fetchNextPage: () => Promise.resolve(),
  }),
}));

/** Every read of the admin's longer list: the product, whether it runs, and how far. */
const laterReads = vi.fn();
let laterSessions: SessionSeatCount[] | undefined;

vi.mock("@/services/groups/groups.queries", () => ({
  useSessionSeatCounts: (productId: string, enabled: boolean, weeks: number) => {
    laterReads(productId, enabled, weeks);
    return { data: enabled ? laterSessions : undefined };
  },
}));

const TRIAL_ID = "e3c1a7b2-9d4f-4b6e-8a15-3f2c7d9e0b41";

function session(
  date: string,
  startsAt: string,
  bookedCount: number,
  cancelled = false,
): SessionSeatCount {
  return {
    session: {
      date,
      startsAt: new Date(startsAt),
      endsAt: new Date(Date.parse(startsAt) + 90 * 60_000),
      cancelled,
    },
    bookedCount,
    waitlistCount: 0,
  };
}

function openPicker(
  onAddParticipant: (id: string, date: string | null) => Promise<void>,
  waitingFor: ReadonlyMap<string, string> = new Map(),
  mode: "book" | "waitlist" = "book",
) {
  render(
    <NextIntlClientProvider locale="en" messages={{ admin: enAdmin, common: enCommon }}>
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <ParticipantPickerSheet
          open
          onOpenChange={() => {}}
          audience="gamers"
          enrolledParticipantIds={new Set()}
          trial={{
            productId: TRIAL_ID,
            sessions: [
              session("2026-12-15", "2026-12-15T15:00:00.000Z", 2),
              session("2026-12-22", "2026-12-22T15:00:00.000Z", 6),
              session("2026-12-29", "2026-12-29T15:00:00.000Z", 0, true),
            ],
            seatCount: 6,
            timeZone: "Europe/Helsinki",
            waitingFor,
            mode,
          }}
          onAddParticipant={onAddParticipant}
        />
      </TimezoneProvider>
    </NextIntlClientProvider>,
  );
}

// The provider's seed answers only the first render; after mount it takes the
// runtime's zone, so the runtime is pinned to Helsinki for this file.
beforeAll(() => {
  vi.stubEnv("TZ", "Europe/Helsinki");
});
beforeEach(() => {
  laterReads.mockClear();
  laterSessions = undefined;
});
afterAll(() => {
  vi.unstubAllEnvs();
});

describe("the participant picker on a trial", () => {
  it("offers every session ahead that runs, a full one named full, and no cancelled one", () => {
    openPicker(async () => {});

    const options = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options).toEqual([
      "Choose a session",
      "Tue 15 Dec, 17:00 · 2 of 6 booked",
      "Tue 22 Dec, 17:00 · 6 of 6 booked, full",
    ]);
  });

  it("holds every Add until a session is chosen, then books onto it", async () => {
    const onAdd = vi.fn(async () => {});
    openPicker(onAdd);

    const add = screen.getByRole("button", { name: "Add" });
    expect(add.hasAttribute("disabled")).toBe(true);

    fireEvent.change(screen.getByLabelText("Session"), {
      target: { value: "2026-12-22" },
    });
    expect(add.hasAttribute("disabled")).toBe(false);

    fireEvent.click(add);
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(CHILD_ID, "2026-12-22"));
  });

  it("refuses a waiting gamer, naming the date they wait for", () => {
    openPicker(async () => {}, new Map([[CHILD_ID, "2026-12-22"]]));
    fireEvent.change(screen.getByLabelText("Session"), {
      target: { value: "2026-12-15" },
    });

    const waiting = screen.getByRole("button", { name: "Waiting for Tue 22 Dec" });
    expect(waiting.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("reads four weeks further on each press of Show later dates, adding the later sessions", () => {
    openPicker(async () => {});
    expect(laterReads).toHaveBeenLastCalledWith(TRIAL_ID, false, 0);

    laterSessions = [
      session("2026-12-15", "2026-12-15T15:00:00.000Z", 2),
      session("2026-12-22", "2026-12-22T15:00:00.000Z", 6),
      session("2027-01-12", "2027-01-12T15:00:00.000Z", 1),
    ];
    fireEvent.click(screen.getByRole("button", { name: "Show later dates" }));
    expect(laterReads).toHaveBeenLastCalledWith(TRIAL_ID, true, 4);
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      "Choose a session",
      "Tue 15 Dec, 17:00 · 2 of 6 booked",
      "Tue 22 Dec, 17:00 · 6 of 6 booked, full",
      "Tue 12 Jan, 17:00 · 1 of 6 booked",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Show later dates" }));
    expect(laterReads).toHaveBeenLastCalledWith(TRIAL_ID, true, 8);
  });

  it("puts gamers in a session's line when opened for the waitlist", async () => {
    const onAdd = vi.fn(async () => {});
    openPicker(onAdd, new Map(), "waitlist");

    expect(screen.getByText("Add to waitlist")).toBeTruthy();
    expect(screen.queryByText("Add a participant")).toBeNull();

    fireEvent.change(screen.getByLabelText("Session"), {
      target: { value: "2026-12-22" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(CHILD_ID, "2026-12-22"));
  });
});
