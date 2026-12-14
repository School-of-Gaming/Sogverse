import { describe, it, expect, afterAll, afterEach, beforeAll, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { NextIntlClientProvider } from "next-intl";
import enAdmin from "@/../messages/en/admin.json";
import enCommon from "@/../messages/en/common.json";
import enGameAccount from "@/../messages/en/gameAccount.json";
import enGedu from "@/../messages/en/gedu.json";
import enMemberFlair from "@/../messages/en/memberFlair.json";
import { PausedMark } from "@/components/member-flair";
import { ParticipantRosterRow } from "@/components/group-workspace/ParticipantRosterRow";
import type { ParticipantSessionRow } from "@/components/group-workspace/types";
import { BoardCard } from "@/components/admin/products/board/board-card";
import { boardCardOf } from "@/components/admin/products/groups/panel-rules";
import { TimezoneProvider } from "@/providers";
import { groupMember, groupWaitlistEntry } from "../../mocks/groups-panel";

const messages = {
  admin: enAdmin,
  common: enCommon,
  gameAccount: enGameAccount,
  gedu: enGedu,
  memberFlair: enMemberFlair,
};

/**
 * A paused member on a staff roster: the mark at the end of their row, the
 * first session back in the viewer's zone, and — for an admin alone — the
 * restart payment that failed.
 */

afterEach(cleanup);

// The viewer is in Helsinki. The provider's seed answers only the first
// render, so the runtime zone is pinned too.
beforeAll(() => {
  vi.stubEnv("TZ", "Europe/Helsinki");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

/** Tue 16 Feb 2027, 23:30 UTC: already Wed 17 Feb in Helsinki. */
const BACK_AT = "2027-02-16T23:30:00.000Z";

function frame(node: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <DndContext>{node}</DndContext>
      </TimezoneProvider>
    </NextIntlClientProvider>,
  );
}

describe("PausedMark", () => {
  it("names the first session back as a weekday and date in the viewer's zone", () => {
    frame(<PausedMark paused firstSessionBackAt={BACK_AT} />);
    // In UTC it would still be Tuesday the 16th.
    expect(screen.getByText("Paused · back Wed 17 Feb")).toBeTruthy();
  });

  it("says only Paused when there is no session back to name", () => {
    frame(<PausedMark paused firstSessionBackAt={null} />);
    expect(screen.getByText("Paused")).toBeTruthy();
  });

  it("draws nothing for a member who is not paused, a scheduled pause included", () => {
    // A pause only scheduled ahead reaches the roster as paused: false.
    frame(<PausedMark paused={false} firstSessionBackAt={null} />);
    expect(screen.queryByText(/Paused/)).toBeNull();
  });

  it("says the restart payment failed when the pause is overdue", () => {
    frame(<PausedMark paused firstSessionBackAt={null} overdue />);
    expect(screen.getByText("Paused · restart payment failed")).toBeTruthy();
  });
});

function rosterMember(
  overrides: Partial<ParticipantSessionRow> = {},
): ParticipantSessionRow {
  return {
    participant_id: "5b0e8f3c-2a7d-4c19-9e6b-83d4f1a2c705",
    first_name: "Milo",
    birth_year: null,
    birth_month: null,
    minecraft_username: null,
    minecraft_uuid: null,
    roblox_username: null,
    roblox_user_id: null,
    gender: null,
    parent_email: "parent@example.com",
    participant_email: null,
    paused: false,
    first_session_back_at: null,
    placed_at: "2026-01-01T00:00:00.000Z",
    note: null,
    note_updated_by_first_name: null,
    creations: [],
    ...overrides,
  };
}

function renderRow(participant: ParticipantSessionRow, pauseOverdue?: boolean) {
  return frame(
    <ul>
      <ParticipantRosterRow
        participant={participant}
        pauseOverdue={pauseOverdue}
        platform={null}
        newcomerJoinedAt={null}
        flairNow={new Date("2026-12-14T12:00:00.000Z")}
        hasContent={false}
        onOpenFlair={() => {}}
      />
    </ul>,
  );
}

describe("the roster row", () => {
  it("ends its name line with the paused mark and the first session back", () => {
    renderRow(rosterMember({ paused: true, first_session_back_at: BACK_AT }));
    const mark = screen.getByText("Paused · back Wed 17 Feb");
    // Last of the run on the name line, so nothing before it moves.
    const line = mark.closest("span.inline-flex")?.parentElement;
    expect(line?.lastElementChild).toBe(mark.closest("span.inline-flex"));
  });

  it("marks a paused member with no date as Paused", () => {
    renderRow(rosterMember({ paused: true }));
    expect(screen.getByText("Paused")).toBeTruthy();
  });

  it("marks nobody who is not paused, nor one whose pause is only scheduled", () => {
    renderRow(rosterMember());
    expect(screen.queryByText(/Paused/)).toBeNull();
  });

  it("says the restart payment failed where the admin's page hands that in", () => {
    renderRow(
      rosterMember({ paused: true, first_session_back_at: BACK_AT }),
      true,
    );
    expect(screen.getByText("Paused · restart payment failed")).toBeTruthy();
  });
});

describe("the admin groups panel's card", () => {
  const card = (member: Parameters<typeof boardCardOf>[0]) =>
    frame(<BoardCard card={boardCardOf(member, "seat-1", null, undefined)} busy={false} />);

  it("carries a paused seat's first session back", () => {
    card(groupMember("seat-1", { paused: true, first_session_back_at: BACK_AT }));
    expect(screen.getByText("Paused · back Wed 17 Feb")).toBeTruthy();
  });

  it("says the restart payment failed on an overdue pause", () => {
    card(groupMember("seat-1", { paused: true, pause_overdue: true }));
    expect(screen.getByText("Paused · restart payment failed")).toBeTruthy();
  });

  it("marks neither a seat that is not paused nor a waitlist entry", () => {
    card(groupMember("seat-1"));
    expect(screen.queryByText(/Paused/)).toBeNull();
    cleanup();
    card(groupWaitlistEntry("entry-1"));
    expect(screen.queryByText(/Paused/)).toBeNull();
  });
});
