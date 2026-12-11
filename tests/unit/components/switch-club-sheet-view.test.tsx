import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import {
  SwitchClubConfirmStage,
  SwitchClubPickerStage,
  type SwitchClubPickerRow,
} from "@/components/admin/products/groups/switch-club-sheet-view";
import { SwitchClubCommitError } from "@/services/enrollments/switch-club.queries";
import type { SwitchClubCheckResponse } from "@/services/enrollments/switch-club.contracts";

/**
 * The switch sheet's two stages, drawn from fixtures alone: no query, no
 * route, no sheet around them. What each stage shows is decided by the props
 * its container hands it, and these cases pin that mapping.
 */

// Keys echo with their namespace, and with any values after them, so a case
// can read which message a line is and what it was told.
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      `${namespace ? `${namespace}.${key}` : key}${
        values === undefined ? "" : ` ${JSON.stringify(values)}`
      }`;
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

const SWITCH = "admin.products.groupsPanel.switchClub";
const MOVE = `${SWITCH}.noSubscription`;

const ROWS: SwitchClubPickerRow[] = [
  {
    id: "4f0b7f0e-0d0e-4c43-9a33-5a8d1b3c2e11",
    name: "Minecraft Monday",
    status: "running",
    location: "Helsinki Library",
    facts: "Mon 17:00 · 1 Sep 2026",
    unavailable: null,
  },
  {
    id: "a6c1e9d2-7b45-4f0e-8c3a-2d9b6e1f4a70",
    name: "Minecraft Monday",
    status: "pending",
    location: "Online",
    facts: "Mon 18:00 · 1 Sep 2026",
    unavailable: "alreadyHolds",
  },
  {
    id: "c3d8b2a1-5e6f-4a7b-9c0d-1e2f3a4b5c6d",
    name: "Roblox Club",
    status: "running",
    location: "Espoo",
    facts: "Wed 17:00 · 3 Sep 2026",
    unavailable: "needsSubscription",
  },
];

type PickerProps = ComponentProps<typeof SwitchClubPickerStage>;

function renderPicker(overrides: Partial<PickerProps> = {}) {
  const props: PickerProps = {
    mode: "subscription",
    gamerName: "Aino",
    search: "",
    onSearchChange: vi.fn(),
    rows: ROWS,
    loading: false,
    hasCandidates: true,
    onSelect: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<SwitchClubPickerStage {...props} />);
  return props;
}

/** The button a picker row is, found by its location line. */
function rowButton(location: string): HTMLButtonElement {
  return screen.getByText(location).closest("button")!;
}

describe("SwitchClubPickerStage", () => {
  it("lists every row, and draws the unavailable disabled with their reason in place of the status", () => {
    const props = renderPicker();

    const open = rowButton("Helsinki Library");
    expect(open.disabled).toBe(false);
    expect(open.textContent).toContain("Minecraft Monday");
    expect(open.textContent).toContain("Mon 17:00 · 1 Sep 2026");
    expect(open.textContent).toContain("admin.products.status.running");

    const held = rowButton("Online");
    expect(held.disabled).toBe(true);
    expect(held.textContent).toContain(`${SWITCH}.picker.alreadyHolds`);
    expect(held.textContent).not.toContain("admin.products.status.");

    const monthly = rowButton("Espoo");
    expect(monthly.disabled).toBe(true);
    expect(monthly.textContent).toContain(`${SWITCH}.picker.needsSubscription`);

    // The rows keep the order they were handed.
    const locations = screen
      .getAllByRole("listitem")
      .map((item) => within(item).getByTitle(/./).textContent);
    expect(locations).toEqual(["Helsinki Library", "Online", "Espoo"]);

    fireEvent.click(held);
    fireEvent.click(open);
    expect(props.onSelect).toHaveBeenCalledTimes(1);
    expect(props.onSelect).toHaveBeenCalledWith(ROWS[0].id);
  });

  it("hands the search up and keeps the confirm dead", () => {
    const props = renderPicker();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "mine" },
    });
    expect(props.onSearchChange).toHaveBeenCalledWith("mine");
    expect(
      screen
        .getByRole("button", { name: `${SWITCH}.confirm` })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "common.cancel" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("draws the skeleton, not the list, while the catalogue loads", () => {
    renderPicker({ loading: true });

    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(`${SWITCH}.picker.empty`)).toBeNull();
  });

  it("says nothing is listable", () => {
    renderPicker({ rows: [], hasCandidates: false });
    expect(screen.getByText(`${SWITCH}.picker.empty`)).toBeTruthy();
  });

  it("says the search matched nothing, in the move's own words", () => {
    renderPicker({ mode: "no_subscription", rows: [], hasCandidates: true });
    expect(screen.getByText(`${MOVE}.picker.noMatch`)).toBeTruthy();
    expect(
      screen.getByText(`${MOVE}.description ${JSON.stringify({ name: "Aino" })}`),
    ).toBeTruthy();
  });
});

type ConfirmProps = ComponentProps<typeof SwitchClubConfirmStage>;

const GROUPS = [
  {
    id: "0e7d5a3b-9c21-4f68-b0a4-7e3c1d2f5b96",
    naming: { name: "Group A", fallbackOrdinal: null },
    gedus: "Mikko",
    memberCount: 4,
  },
  {
    id: "6b2f9e1c-3a7d-4e50-8d6c-9f1a2b3c4d5e",
    // Unnamed, the second of the target's groups: labelled by its letter.
    naming: { name: null, fallbackOrdinal: 2 },
    gedus: "",
    memberCount: 0,
  },
];

function subscriptionCheck(
  overrides: Partial<Extract<SwitchClubCheckResponse, { kind: "subscription" }>> = {},
): SwitchClubCheckResponse {
  return {
    kind: "subscription",
    currency: "eur",
    currentAmountCents: 3900,
    targetAmountCents: 4900,
    refusals: [],
    subscriptionEndsAt: null,
    settlement: "prorate",
    nextChargeAt: null,
    ...overrides,
  };
}

function renderConfirm(overrides: Partial<ConfirmProps> = {}) {
  const props: ConfirmProps = {
    mode: "subscription",
    gamerName: "Aino",
    target: {
      id: ROWS[0].id,
      name: "Minecraft Monday",
      status: "pending",
      location: "Helsinki Library",
      facts: "Mon 17:00 · 1 Sep 2026",
    },
    groups: GROUPS,
    groupId: null,
    onGroupChange: vi.fn(),
    check: subscriptionCheck(),
    checkFailed: false,
    facts: [
      { kind: "ageRange", minAge: 8, maxAge: 12, gamerAge: 10 },
      { kind: "seats", taken: 6, capacity: 10 },
      { kind: "notStarted", startDate: "2026-09-01" },
    ],
    timeZone: "Europe/Helsinki",
    failure: null,
    retryable: false,
    conflicted: false,
    committing: false,
    confirmDisabled: false,
    onBack: vi.fn(),
    onClose: vi.fn(),
    onConfirm: vi.fn(),
    ...overrides,
  };
  render(<SwitchClubConfirmStage {...props} />);
  return props;
}

describe("SwitchClubConfirmStage", () => {
  it("states the chosen club, the money and the club's facts", () => {
    renderConfirm();

    expect(screen.getByText("Minecraft Monday")).toBeTruthy();
    expect(screen.getByText("Helsinki Library")).toBeTruthy();
    expect(screen.getByText("admin.products.status.pending")).toBeTruthy();
    expect(screen.getByText(`${SWITCH}.prices.current`)).toBeTruthy();
    expect(screen.getByText(`${SWITCH}.prices.proration`)).toBeTruthy();

    expect(screen.getByText(/facts\.ageRangeWithGamer/).textContent).toContain(
      '"age":10',
    );
    expect(screen.getByText(/facts\.seats/).textContent).toContain('"taken":6');
    // The paid switch's not-started line, not the move's.
    expect(screen.getByText(/switchClub\.facts\.notStarted/)).toBeTruthy();
  });

  it("offers the groups as one choice, unassigned first, and hands a pick up", () => {
    const props = renderConfirm();

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(radios[0].matches(":checked")).toBe(true);
    expect(radios[1].matches(":checked")).toBe(false);
    expect(radios[0].closest("label")!.textContent).toBe(
      `${SWITCH}.group.unassigned`,
    );
    // A group's gedus and its head count, on one line under its name.
    expect(radios[1].closest("label")!.textContent).toBe(
      `Group AMikko · ${SWITCH}.group.members ${JSON.stringify({ count: 4 })}`,
    );

    // An unnamed group among several reads as its letter.
    expect(radios[2].closest("label")!.textContent).toBe(
      `common.groupFallbackName ${JSON.stringify({ letter: "B" })}${SWITCH}.group.members ${JSON.stringify({ count: 0 })}`,
    );

    fireEvent.click(radios[2]);
    expect(props.onGroupChange).toHaveBeenCalledWith(GROUPS[1].id);
  });

  it("puts the facts on the name's line of a target's only group, unnamed", () => {
    renderConfirm({
      groups: [
        {
          id: GROUPS[0].id,
          naming: { name: null, fallbackOrdinal: null },
          gedus: "Mikko",
          memberCount: 4,
        },
      ],
    });

    const option = screen.getAllByRole("radio")[1].closest("label")!;
    expect(option.textContent).toBe(
      `Mikko · ${SWITCH}.group.members ${JSON.stringify({ count: 4 })}`,
    );
    expect(option.textContent).not.toContain("groupFallbackName");
  });

  it("shows the check's refusals in place of the money", () => {
    renderConfirm({
      check: subscriptionCheck({ refusals: ["latest_invoice_not_paid"] }),
    });

    expect(
      screen.getByText(
        `${SWITCH}.refusals.latestInvoiceNotPaid ${JSON.stringify({ name: "Aino" })}`,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(`${SWITCH}.prices.current`)).toBeNull();
  });

  it("waits for the move's answer before saying what the family experiences", () => {
    renderConfirm({ mode: "no_subscription", check: undefined });
    expect(screen.queryByText(`${MOVE}.family.label`)).toBeNull();
  });

  it("says what the family experiences once the move is answered", () => {
    renderConfirm({
      mode: "no_subscription",
      check: { kind: "no_subscription", refusals: [] },
      facts: [{ kind: "notStarted", startDate: "2026-09-01" }],
    });

    expect(screen.getByText(`${MOVE}.family.label`)).toBeTruthy();
    expect(screen.getByText(`${MOVE}.family.money`)).toBeTruthy();
    // The move's not-started line says nothing about paying.
    expect(screen.getByText(/noSubscription\.notStarted/)).toBeTruthy();
    expect(screen.queryByText(/switchClub\.facts\.notStarted/)).toBeNull();
  });

  it("holds every control while a press is in flight", () => {
    renderConfirm({ committing: true, confirmDisabled: true });

    expect(
      screen.getByRole("button", { name: `${SWITCH}.back` }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "common.cancel" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: `${SWITCH}.confirm` })
        .hasAttribute("disabled"),
    ).toBe(true);
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio.matches(":disabled")).toBe(true);
    }
  });

  it("invites the retry where the money moved and the route had an outage", () => {
    const props = renderConfirm({
      failure: new SwitchClubCommitError("outage", {
        stripeUpdated: true,
        status: 500,
      }),
      retryable: true,
    });

    expect(screen.getByText(`${SWITCH}.commit.stripeUpdated`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `${SWITCH}.confirm` }));
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("names a refusal the press came back with, and the stuck money under it", () => {
    renderConfirm({
      failure: new SwitchClubCommitError("refused", {
        refusals: ["seat_not_active"],
        stripeUpdated: true,
        status: 409,
      }),
      confirmDisabled: true,
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(`${SWITCH}.refusals.seatNotActive`);
    expect(alert.textContent).toContain(`${SWITCH}.commit.stripeUpdatedStuck`);
  });
});
