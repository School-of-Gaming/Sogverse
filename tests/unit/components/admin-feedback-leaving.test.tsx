import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enAdmin from "@/../messages/en/admin.json";
import { FeedbackLeavingPage } from "@/components/admin/feedback/feedback-leaving-page";
import { TimezoneProvider } from "@/providers/timezone-provider";
import {
  leavingPlace,
  type AdminLeavingFeedback,
} from "@/services/leaving-feedback/leaving-feedback.service";

/**
 * Why parents cancelled: each answer's row says when, on what, who held the
 * place, the reason and what became of the place, and quotes the comment.
 *
 * Dates are instants shown in the viewer's zone, and the provider's seed only
 * answers the first render, so the runtime zone is pinned to Helsinki for this
 * file.
 */
beforeAll(() => {
  vi.stubEnv("TZ", "Europe/Helsinki");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const CLUB = { id: "8f0b7f0e-3c55-4a43-9a8e-0f6f0b1d2c11", type: "consumer_club" as const, name: "Roblox Obby Club" };

function answer(overrides: Partial<AdminLeavingFeedback>): AdminLeavingFeedback {
  return {
    id: "a1",
    givenAt: "2026-11-20T10:00:00Z",
    reason: "schedule_doesnt_fit",
    comment: null,
    product: CLUB,
    participant: { id: "5d7c1c55-2f61-4b8e-8d0b-6b7e0b2b6a01", name: "Joel Toivonen" },
    place: { kind: "held" },
    ...overrides,
  };
}

function wrap(rows: AdminLeavingFeedback[]) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ admin: enAdmin }}>
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <FeedbackLeavingPage rows={rows} />
      </TimezoneProvider>
    </NextIntlClientProvider>,
  );
}

function rowOf(name: string): HTMLElement {
  const group = screen.getByRole("link", { name }).closest<HTMLElement>("[role='rowgroup']");
  if (group === null) throw new Error(`No row for ${name}`);
  return group;
}

describe("why parents cancelled", () => {
  it("says what became of each place, and a reason or that none was picked", () => {
    wrap([
      answer({ id: "a1", participant: { id: "p1", name: "Aleksi" }, place: { kind: "ending", at: "2026-12-18T09:00:00Z" } }),
      answer({ id: "a2", participant: { id: "p2", name: "Saga" }, reason: "outgrown", place: { kind: "ended", at: "2026-11-08T12:00:00Z" } }),
      answer({ id: "a3", participant: { id: "p3", name: "Hilla" }, reason: null, comment: "Too much with two." }),
      answer({ id: "a4", participant: { id: "p4", name: "Kerttu" }, reason: "too_expensive", place: { kind: "ending", at: null } }),
      answer({ id: "a5", participant: { id: "p5", name: "Ella" }, place: { kind: "waitlisted" } }),
    ]);

    expect(within(rowOf("Aleksi")).getByText("Ends 18 Dec 2026")).toBeTruthy();
    expect(within(rowOf("Aleksi")).getByText("Schedule doesn't fit")).toBeTruthy();
    expect(within(rowOf("Saga")).getByText("Ended 8 Nov 2026")).toBeTruthy();
    expect(within(rowOf("Saga")).getByText("Outgrown")).toBeTruthy();
    expect(within(rowOf("Hilla")).getByText("Still enrolled")).toBeTruthy();
    expect(within(rowOf("Hilla")).getByText("No reason picked")).toBeTruthy();
    expect(within(rowOf("Hilla")).getByText("Too much with two.").tagName).toBe("BLOCKQUOTE");
    expect(within(rowOf("Kerttu")).getByText("Ending")).toBeTruthy();
    expect(within(rowOf("Kerttu")).getByText("Too expensive")).toBeTruthy();
    expect(within(rowOf("Ella")).getByText("On the waitlist")).toBeTruthy();
  });

  it("links the product and the person to their admin pages", () => {
    wrap([answer({})]);
    const row = rowOf("Joel Toivonen");
    expect(within(row).getByRole("link", { name: "Roblox Obby Club" }).getAttribute("href")).toMatch(
      /\/admin\/.+\/8f0b7f0e-3c55-4a43-9a8e-0f6f0b1d2c11$/,
    );
    expect(within(row).getByRole("link", { name: "Joel Toivonen" }).getAttribute("href")).toMatch(
      /\/admin\/users\/5d7c1c55-2f61-4b8e-8d0b-6b7e0b2b6a01$/,
    );
    expect(within(row).getByText("20 Nov 2026")).toBeTruthy();
  });

  it("says so when no parent has answered", () => {
    wrap([]);
    expect(screen.getByText("No feedback has been given yet.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("what became of a place", () => {
  const NOW = new Date("2026-12-01T12:00:00Z");
  const live = { ended_at: null, end_cause: null };

  it("is ended once its seat has, whatever its subscription says", () => {
    expect(
      leavingPlace(
        { ended_at: "2026-11-08T12:00:00Z", end_cause: "parent_left" },
        { status: "cancelled", current_period_end: null },
        NOW,
      ),
    ).toEqual({ kind: "ended", at: "2026-11-08T12:00:00Z" });
  });

  it("is ending while its subscription is cancelling, on the date it runs to", () => {
    expect(
      leavingPlace(live, { status: "canceling", current_period_end: "2026-12-18T09:00:00Z" }, NOW),
    ).toEqual({ kind: "ending", at: "2026-12-18T09:00:00Z" });
  });

  it("is still held when the parent backed out, or there was no subscription to cancel", () => {
    expect(leavingPlace(live, { status: "active", current_period_end: null }, NOW)).toEqual({ kind: "held" });
    expect(leavingPlace(live, null, NOW)).toEqual({ kind: "held" });
  });

  it("is on the waitlist when an admin has moved it there", () => {
    expect(
      leavingPlace(
        { ended_at: "2026-11-08T12:00:00Z", end_cause: "demoted_to_waitlist" },
        null,
        NOW,
      ),
    ).toEqual({ kind: "waitlisted" });
  });
});
