import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ApiError } from "@/lib/api/api-error";
import type { SessionDateChoice } from "@/components/public/products/session-date-choices";
import { asObject } from "../../helpers/json";

/**
 * **A trial is booked one date at a time, and the panel asks which.**
 *
 * The page hands the panel the bookable dates; the panel picks the soonest
 * with room for the parent, lets them pick another, and sends the date picked
 * with the booking, or with the waitlist join when the date is full — each
 * date keeps its own line. A refusal about the date sits beside the dates, and
 * one about the gamer by the button.
 */

vi.mock("next-intl", () => {
  const t = (key: string, values?: Record<string, string | number>) =>
    values ? `${key}:${JSON.stringify(values)}` : key;
  t.rich = (key: string) => key;
  return { useTranslations: () => t, useLocale: () => "en" };
});

vi.mock("@/providers", () => ({
  useNow: () => new Date("2026-01-05T12:00:00Z"),
  useTimezone: () => "Europe/Helsinki",
}));

vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => ({
    user: { id: "11111111-1111-4111-8111-111111111111" },
    refreshProfile: () => {},
  }),
}));

vi.mock("@/components/family", () => ({ AddGamerDialog: () => null }));
vi.mock("@/components/public/products/region-lock/set-location-dialog", () => ({
  SetLocationDialog: () => null,
}));

interface Handlers {
  onSuccess: (response: unknown) => void;
  onError: (error: unknown) => void;
}
const createMutate = vi.fn<(input: unknown, handlers: Handlers) => void>();
const waitlistMutate = vi.fn<(input: unknown, handlers: Handlers) => void>();

vi.mock("@/services/enrollments/enrollments.queries", () => ({
  useCreateBooking: () => ({ mutate: createMutate }),
  useJoinWaitlist: () => ({ mutate: waitlistMutate }),
}));
vi.mock("@/services/users/users.queries", () => ({
  useUpdateProfile: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/services/marketing-consents/marketing-consents.queries", () => ({
  useSetMarketingConsent: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/services/gamer-photo-consents/gamer-photo-consents.queries", () => ({
  useSetGamerPhotoConsent: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/components/consent/google-tag-manager", () => ({
  useAdEventPush: () => ({ isOpen: true, push: () => {} }),
}));

import { SignupPanel } from "@/components/public/products/signup-panel";
import type { AuthState } from "@/components/public/products/signup-panel-view";

const PRODUCT = {
  id: "7c9e1f42-3a55-4c8e-b1d6-9f0a2e4c7b83",
  product_type: "trial" as const,
  billing_mode: "free" as const,
  product_prices: [],
  topic: "roblox_studio" as const,
  product_translations: [
    { locale: "en", name: "Roblox Studio free session", short_description: "" },
  ],
  for_gamers: true,
  start_date: "2026-01-12",
  timezone: "Europe/Helsinki",
};

const CHILD_ID = "0a4e3f21-6c8d-4f0b-9a17-2b5e8c1d4f60";
const AUTH: AuthState = {
  kind: "ready",
  participants: [{ id: CHILD_ID, name: "Aino", age: 11 }],
  gamerCount: 1,
};

/** A date as the page hands it over, starting 16:00 Helsinki time, on a
 *  trial capped at four a date. */
function date(
  key: string,
  availability: SessionDateChoice["availability"],
  seats: SessionDateChoice["seats"] = {
    seatCount: 4,
    seatsLeft: availability === "room" ? 3 : 0,
  },
): SessionDateChoice {
  return {
    date: key,
    startsAt: new Date(`${key}T14:00:00Z`),
    endsAt: new Date(`${key}T15:30:00Z`),
    availability,
    seats,
  };
}

/** A row's seat bar, read by its accessible label. */
const seatBar = (row: HTMLElement) => within(row).queryByRole("progressbar");

/** The trial's state as the page derives it; the dates decide the button. */
const OPEN = {
  kind: "open",
  seatCount: 4,
  seatsLeft: 3,
  waitlistEnabled: true,
} as const;

function panel(
  sessionDates: readonly SessionDateChoice[],
  {
    authState = AUTH,
    carriedDate = null,
  }: { authState?: AuthState; carriedDate?: string | null } = {},
) {
  return (
    <SignupPanel
      product={PRODUCT}
      requiredConsentSlugs={[]}
      marketingConsentTypes={[]}
      gamerPhotoConsentTypes={[]}
      state={OPEN}
      authState={authState}
      regionGate={{ kind: "unlocked" }}
      homeLocationName={null}
      onLocationConfirmed={() => {}}
      onCheckoutStart={() => {}}
      sessionDates={sessionDates}
      carriedDate={carriedDate}
    />
  );
}

/** The trial's page as a signed-out visitor meets it. */
const SIGNED_OUT: AuthState = {
  kind: "unauthenticated",
  returnPath: "/fi/kauppa/7c9e1f42-3a55-4c8e-b1d6-9f0a2e4c7b83",
};

/** Where a sign-in or create-account link brings the visitor back to. */
function returnPathOf(name: "ctaSignIn" | "ctaCreateAccount"): string | null {
  const href = screen.getByRole("link", { name }).getAttribute("href");
  if (href === null) throw new Error(`no href on ${name}`);
  return new URL(href, "https://x.invalid").searchParams.get("redirect");
}

const checkedDates = () =>
  within(dates())
    .getAllByRole("radio")
    .map((row) => row.getAttribute("aria-checked"));

const cta = (container: HTMLElement) => {
  const buttons = [...container.querySelectorAll("button")];
  return buttons[buttons.length - 1];
};

function agree(container: HTMLElement) {
  const rules = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!rules) throw new Error("no agreement box");
  fireEvent.click(rules);
}

const dates = () =>
  screen.getByRole("radiogroup", { name: "sessionDates.heading" });
/** The date row whose label names this day. */
function dateRow(day: string): HTMLElement {
  const row = within(dates())
    .getAllByRole("radio")
    .find((candidate) => candidate.textContent.includes(day));
  if (row === undefined) throw new Error(`no row for ${day}`);
  return row;
}

beforeEach(() => {
  createMutate.mockReset();
  waitlistMutate.mockReset();
});

describe("the dates offered", () => {
  it("shows each date's day and time in the viewer's zone, and its own room in the seat bar", () => {
    render(panel([date("2026-01-12", "room"), date("2026-01-19", "waitlist")]));
    const rows = within(dates()).getAllByRole("radio");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Mon 12 Jan");
    expect(rows[0].textContent).toContain("16:00–17:30");
    expect(seatBar(rows[0])?.getAttribute("aria-valuenow")).toBe("3");
    expect(seatBar(rows[0])?.getAttribute("aria-valuemax")).toBe("4");
    // A full date with a line to join reads zero, with the bar's waitlist chip.
    expect(seatBar(rows[1])?.getAttribute("aria-valuenow")).toBe("0");
    expect(rows[1].textContent).toContain("waitlistAvailable");
    expect(rows[0].textContent).not.toContain("waitlistAvailable");
  });

  it("draws no bar on a trial with no cap, and marks the picked row", () => {
    render(
      panel([date("2026-01-12", "room", null), date("2026-01-19", "room", null)]),
    );
    const rows = within(dates()).getAllByRole("radio");
    expect(rows.map(seatBar)).toEqual([null, null]);
    expect(rows[0].textContent).toContain("selected");
    expect(rows[1].textContent).not.toContain("selected");
  });

  it("picks the soonest date with room for the parent", () => {
    render(
      panel([
        date("2026-01-12", "waitlist"),
        date("2026-01-19", "room"),
        date("2026-01-26", "room"),
      ]),
    );
    const checked = within(dates())
      .getAllByRole("radio")
      .map((row) => row.getAttribute("aria-checked"));
    expect(checked).toEqual(["false", "true", "false"]);
  });

  it("shows a full date with no line to join, and does not let it be picked", () => {
    render(panel([date("2026-01-12", "full"), date("2026-01-19", "room")]));
    const [full] = within(dates()).getAllByRole("radio");
    expect(full).toHaveProperty("disabled", true);
    expect(seatBar(full)?.getAttribute("aria-valuenow")).toBe("0");
    expect(full.textContent).not.toContain("waitlistAvailable");
  });
});

describe("the date reaches the booking", () => {
  it("books the date picked for the parent", () => {
    const { container } = render(panel([date("2026-01-12", "room")]));
    agree(container);
    // The echoing translator names the verb by its key.
    expect(cta(container).textContent).toBe('ctaActive:{"verb":"trial"}');
    fireEvent.click(cta(container));
    expect(asObject(createMutate.mock.calls[0][0]).sessionDate).toBe("2026-01-12");
  });

  it("books the date the parent picks instead", () => {
    const { container } = render(
      panel([date("2026-01-12", "room"), date("2026-01-19", "room")]),
    );
    fireEvent.click(dateRow("19 Jan"));
    agree(container);
    fireEvent.click(cta(container));
    expect(asObject(createMutate.mock.calls[0][0]).sessionDate).toBe("2026-01-19");
  });

  it("joins a full date's own waitlist, naming the date", () => {
    const { container } = render(
      panel([date("2026-01-12", "room"), date("2026-01-19", "waitlist")]),
    );
    fireEvent.click(dateRow("19 Jan"));
    agree(container);
    expect(cta(container).textContent).toBe("ctaWaitlistDate");
    fireEvent.click(cta(container));
    expect(createMutate).not.toHaveBeenCalled();
    expect(asObject(waitlistMutate.mock.calls[0][0]).sessionDate).toBe("2026-01-19");
  });

  it("asks for a date when none is picked for the parent", () => {
    const { container } = render(panel([date("2026-01-12", "waitlist")]));
    agree(container);
    expect(cta(container).textContent).toBe("ctaPickDate");
    expect(cta(container)).toHaveProperty("disabled", true);
  });

  it("says there is nothing to book when no date is open", () => {
    const { container } = render(panel([]));
    agree(container);
    expect(screen.getByText("sessionDates.none")).toBeTruthy();
    expect(cta(container).textContent).toBe("ctaNoDates");
    expect(cta(container)).toHaveProperty("disabled", true);
  });
});

describe("a refusal sits beside what it is about", () => {
  it("puts a refusal of the date beside the dates, and clears it on another pick", () => {
    const { container } = render(
      panel([date("2026-01-12", "room"), date("2026-01-19", "room")]),
    );
    agree(container);
    fireEvent.click(cta(container));
    act(() =>
      createMutate.mock.calls[0][1].onError(
        new ApiError("refused", 400, "trial_session_ended"),
      ),
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("trialRefusal.sessionEnded");
    expect(dates().parentElement?.contains(alert)).toBe(true);

    fireEvent.click(dateRow("19 Jan"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("puts a refusal of the gamer by the button", () => {
    const { container } = render(panel([date("2026-01-12", "room")]));
    agree(container);
    fireEvent.click(cta(container));
    act(() =>
      createMutate.mock.calls[0][1].onError(
        new ApiError("refused", 409, "trial_already_booked"),
      ),
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("trialRefusal.alreadyBooked");
    expect(dates().parentElement?.contains(alert)).toBe(false);
  });

  it("translates the waitlist's own refusals too", () => {
    const { container } = render(panel([date("2026-01-12", "waitlist")]));
    fireEvent.click(dateRow("12 Jan"));
    agree(container);
    fireEvent.click(cta(container));
    act(() =>
      waitlistMutate.mock.calls[0][1].onError(
        new ApiError("refused", 409, "trial_session_has_room"),
      ),
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("trialRefusal.sessionHasRoom");
    expect(dates().parentElement?.contains(alert)).toBe(true);
  });
});

describe("a signed-out visitor", () => {
  it("sees the dates and their room above the sign-in links", () => {
    render(
      panel(
        [date("2026-01-12", "room"), date("2026-01-19", "waitlist")],
        { authState: SIGNED_OUT },
      ),
    );
    const rows = within(dates()).getAllByRole("radio");
    expect(rows).toHaveLength(2);
    expect(seatBar(rows[0])?.getAttribute("aria-valuenow")).toBe("3");
    expect(rows[1].textContent).toContain("waitlistAvailable");
    // The dates come first, then the way in.
    const signIn = screen.getByRole("link", { name: "ctaSignIn" });
    expect(
      dates().compareDocumentPosition(signIn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("carries the picked date on both links' return path, and follows a new pick", () => {
    render(
      panel([date("2026-01-12", "room"), date("2026-01-19", "room")], {
        authState: SIGNED_OUT,
      }),
    );
    expect(returnPathOf("ctaSignIn")).toBe(
      "/fi/kauppa/7c9e1f42-3a55-4c8e-b1d6-9f0a2e4c7b83?date=2026-01-12",
    );

    fireEvent.click(dateRow("19 Jan"));
    expect(checkedDates()).toEqual(["false", "true"]);
    for (const link of ["ctaSignIn", "ctaCreateAccount"] as const) {
      expect(returnPathOf(link)).toBe(
        "/fi/kauppa/7c9e1f42-3a55-4c8e-b1d6-9f0a2e4c7b83?date=2026-01-19",
      );
    }
    // Picking books nothing.
    expect(createMutate).not.toHaveBeenCalled();
    expect(waitlistMutate).not.toHaveBeenCalled();
  });

  it("carries no date when none is picked", () => {
    render(panel([date("2026-01-12", "waitlist")], { authState: SIGNED_OUT }));
    expect(returnPathOf("ctaSignIn")).toBe(
      "/fi/kauppa/7c9e1f42-3a55-4c8e-b1d6-9f0a2e4c7b83",
    );
  });
});

describe("a date carried back by signing in", () => {
  it("is picked on arrival, and booked only when the parent presses the button", () => {
    const { container } = render(
      panel([date("2026-01-12", "room"), date("2026-01-19", "room")], {
        carriedDate: "2026-01-19",
      }),
    );
    expect(checkedDates()).toEqual(["false", "true"]);
    expect(createMutate).not.toHaveBeenCalled();

    agree(container);
    fireEvent.click(cta(container));
    expect(asObject(createMutate.mock.calls[0][0]).sessionDate).toBe("2026-01-19");
  });

  it("is ignored when it is no longer listed, for the soonest with room", () => {
    render(
      panel([date("2026-01-12", "room"), date("2026-01-19", "room")], {
        carriedDate: "2026-01-05",
      }),
    );
    expect(checkedDates()).toEqual(["true", "false"]);
  });
});
