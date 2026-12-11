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
 * On a trial the admin picks who first, then which date. Every eligible Add is
 * live from the start, and pressing one moves the sheet to a step titled with
 * the person, listing the dates ahead with their state: the seats left or Full
 * when booking (a full date is still offered: admins are trusted), the line's
 * size when waiting, and a cancelled date refused with its reason. Choosing a
 * date is the action, and a booking returns the sheet to the list with the
 * person marked added; a refusal stays on the date step, said on its row. An
 * admin has no booking horizon, so the step reads later dates on request. A
 * gamer waiting in a date's line holds their one place on the trial, so they
 * are refused as a booked gamer is, naming the date they wait for.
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
  { cancelled = false, waitlistCount = 0 } = {},
): SessionSeatCount {
  return {
    session: {
      date,
      startsAt: new Date(startsAt),
      endsAt: new Date(Date.parse(startsAt) + 90 * 60_000),
      cancelled,
    },
    bookedCount,
    waitlistCount,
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
              session("2026-12-22", "2026-12-22T15:00:00.000Z", 6, {
                waitlistCount: 3,
              }),
              session("2026-12-29", "2026-12-29T15:00:00.000Z", 0, {
                cancelled: true,
              }),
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
  it("opens on the list with every eligible Add live, no date asked for", () => {
    openPicker(async () => {});

    expect(screen.getByText("Add a participant")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" }).hasAttribute("disabled")).toBe(
      false,
    );
    expect(screen.queryByRole("button", { name: /Tue 15 Dec/ })).toBeNull();
  });

  it("moves to a step titled with the person, listing each date with its seats", () => {
    openPicker(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(screen.getByText("Book Oona onto…")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Search a parent/)).toBeNull();
    expect(dateChoices()).toEqual([
      { name: "Tue 15 Dec, 17:00 4 seats left", disabled: false },
      { name: "Tue 22 Dec, 17:00 Full", disabled: false },
      { name: "Tue 29 Dec, 17:00 Cancelled", disabled: true },
    ]);
  });

  it("books onto the date chosen, then returns to the list with the person added", async () => {
    const onAdd = vi.fn(async () => {});
    openPicker(onAdd);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    fireEvent.click(screen.getByRole("button", { name: /Tue 22 Dec/ }));
    expect(onAdd).toHaveBeenCalledWith(CHILD_ID, "2026-12-22");

    expect(await screen.findByRole("button", { name: "Added" })).toBeTruthy();
    expect(screen.queryByText("Book Oona onto…")).toBeNull();
  });

  it("holds every date and Back while the choice is written", () => {
    openPicker(() => new Promise<void>(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    fireEvent.click(screen.getByRole("button", { name: /Tue 15 Dec/ }));
    expect(dateChoices().every((choice) => choice.disabled)).toBe(true);
    expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("puts the person in the line of the date chosen when opened for the waitlist", async () => {
    const onAdd = vi.fn(async () => {});
    openPicker(onAdd, new Map(), "waitlist");
    expect(screen.getByText("Add to waitlist")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(screen.getByText("Add Oona to the waitlist for…")).toBeTruthy();
    expect(dateChoices()).toEqual([
      { name: "Tue 15 Dec, 17:00 No one waiting", disabled: false },
      { name: "Tue 22 Dec, 17:00 3 waiting", disabled: false },
      { name: "Tue 29 Dec, 17:00 Cancelled", disabled: true },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Tue 22 Dec/ }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(CHILD_ID, "2026-12-22"));
    expect(await screen.findByRole("button", { name: "Added" })).toBeTruthy();
  });

  it("returns to the list on Back, having added nobody", () => {
    const onAdd = vi.fn(async () => {});
    openPicker(onAdd);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Add a participant")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" }).hasAttribute("disabled")).toBe(
      false,
    );
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("says a refusal on the date it was for, and lets the admin choose again", async () => {
    const onAdd = vi.fn(async () => {
      throw new Error("Oona is already booked onto another date.");
    });
    openPicker(onAdd);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    fireEvent.click(screen.getByRole("button", { name: /Tue 15 Dec/ }));
    const refused = await screen.findByRole("button", {
      name: /Oona is already booked onto another date\./,
    });
    expect(refused.textContent).toContain("Tue 15 Dec");
    expect(screen.getByText("Book Oona onto…")).toBeTruthy();
    expect(refused.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(
      false,
    );
  });

  it("refuses a waiting gamer, naming the date they wait for", () => {
    openPicker(async () => {}, new Map([[CHILD_ID, "2026-12-22"]]));

    const waiting = screen.getByRole("button", { name: "Waiting for Tue 22 Dec" });
    expect(waiting.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("reads four weeks further on each press of Show later dates, adding the later dates", () => {
    openPicker(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(laterReads).toHaveBeenLastCalledWith(TRIAL_ID, false, 0);

    laterSessions = [
      session("2026-12-15", "2026-12-15T15:00:00.000Z", 2),
      session("2026-12-22", "2026-12-22T15:00:00.000Z", 6),
      session("2027-01-12", "2027-01-12T15:00:00.000Z", 1),
    ];
    fireEvent.click(screen.getByRole("button", { name: "Show later dates" }));
    expect(laterReads).toHaveBeenLastCalledWith(TRIAL_ID, true, 4);
    expect(dateChoices().map((choice) => choice.name)).toEqual([
      "Tue 15 Dec, 17:00 4 seats left",
      "Tue 22 Dec, 17:00 Full",
      "Tue 12 Jan, 17:00 5 seats left",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Show later dates" }));
    expect(laterReads).toHaveBeenLastCalledWith(TRIAL_ID, true, 8);
  });
});

/** The date step's choices, by the text each reads and whether it can be pressed. */
function dateChoices(): { name: string; disabled: boolean }[] {
  return screen
    .getAllByRole("button", { name: /^\w{3} \d+ \w{3}, / })
    .map((button) => ({
      name: button.textContent.replace(/(\d{2}:\d{2})/, "$1 "),
      disabled: button.hasAttribute("disabled"),
    }));
}
