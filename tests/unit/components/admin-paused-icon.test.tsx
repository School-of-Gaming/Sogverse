import { describe, it, expect, afterAll, afterEach, beforeAll, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { NextIntlClientProvider } from "next-intl";
import enAdmin from "@/../messages/en/admin.json";
import enCommon from "@/../messages/en/common.json";
import enGameAccount from "@/../messages/en/gameAccount.json";
import enGedu from "@/../messages/en/gedu.json";
import enMemberFlair from "@/../messages/en/memberFlair.json";
import { PausedIcon } from "@/components/member-flair";
import { ParticipantRosterRow } from "@/components/group-workspace/ParticipantRosterRow";
import type {
  MemberPause,
  ParticipantSessionRow,
  RedactedRosterMember,
  WorkspaceRosterMember,
} from "@/components/group-workspace/types";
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
 * A paused member as an admin sees them: a pause icon beside the name, its
 * detail in its title and accessible name — the first session back in the
 * viewer's zone, or the restart payment that failed — and no line added. A
 * gedu's or a trainee's roster draws nothing about a pause.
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

/** The icon, found by the accessible name that carries its detail. */
function icon(name: string): HTMLElement {
  return screen.getByRole("img", { name });
}

describe("PausedIcon", () => {
  it("names the first session back as a weekday and date in the viewer's zone, in the info ink", () => {
    frame(<PausedIcon paused firstSessionBackAt={BACK_AT} />);
    // In UTC it would still be Tuesday the 16th.
    const mark = icon("Paused · back Wed 17 Feb");
    expect(mark.getAttribute("title")).toBe("Paused · back Wed 17 Feb");
    expect(mark.className).toContain("text-info");
    expect(mark.className).not.toContain("text-warning");
  });

  it("says only Paused when there is no session back to name", () => {
    frame(<PausedIcon paused firstSessionBackAt={null} />);
    expect(icon("Paused").getAttribute("title")).toBe("Paused");
  });

  it("says the restart payment failed when the pause is overdue, in the warning ink", () => {
    frame(<PausedIcon paused firstSessionBackAt={BACK_AT} overdue />);
    const mark = icon("Paused · restart payment failed");
    expect(mark.getAttribute("title")).toBe("Paused · restart payment failed");
    expect(mark.className).toContain("text-warning");
    expect(mark.className).not.toContain("text-info");
  });

  it("draws nothing for a member who is not paused, a scheduled pause included", () => {
    // A pause only scheduled ahead reaches the admin as paused: false.
    frame(<PausedIcon paused={false} firstSessionBackAt={BACK_AT} />);
    expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
  });

  it("is an icon and nothing else: no visible words", () => {
    frame(<PausedIcon paused firstSessionBackAt={BACK_AT} />);
    expect(screen.queryByText(/Paused/)).toBeNull();
  });
});

function rosterMember(): ParticipantSessionRow {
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
    placed_at: "2026-01-01T00:00:00.000Z",
    note: null,
    note_updated_by_first_name: null,
    creations: [],
  };
}

/** The trainee's twin of the same member: contact and note text absent. */
function redactedMember(): RedactedRosterMember {
  return {
    participant_id: "5b0e8f3c-2a7d-4c19-9e6b-83d4f1a2c705",
    first_name: "Milo",
    seat_started_at: "2026-01-01T00:00:00.000Z",
    placed_at: "2026-01-01T00:00:00.000Z",
    age: null,
    gender: null,
    minecraft_username: null,
    minecraft_uuid: null,
    roblox_username: null,
    roblox_user_id: null,
    has_note: false,
    creations: [],
  };
}

function renderRow(participant: WorkspaceRosterMember, pause?: MemberPause) {
  return frame(
    <ul>
      <ParticipantRosterRow
        participant={participant}
        pause={pause}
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
  it("draws nothing about a pause on a gedu's or a trainee's roster, which hands no pause in", () => {
    for (const member of [rosterMember(), redactedMember()]) {
      const { container } = renderRow(member);
      expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
      expect(container.textContent).not.toMatch(/paus|away|back/i);
      cleanup();
    }
  });

  it("ends an admin's name line with the icon, adding no line", () => {
    const { container: plain } = renderRow(rosterMember());
    const plainLines = plain.querySelector(".space-y-1")?.childElementCount;
    cleanup();

    renderRow(rosterMember(), { firstSessionBackAt: BACK_AT, overdue: false });
    const mark = icon("Paused · back Wed 17 Feb");
    // Last of the run on the name line, so nothing before it moves when the
    // snapshot that carries it lands after the row.
    const line = mark.parentElement;
    expect(line?.textContent.startsWith("Milo")).toBe(true);
    expect(line?.lastElementChild).toBe(mark);
    expect(mark.closest(".space-y-1")?.childElementCount).toBe(plainLines);
  });

  it("titles each state for the admin: no date, and the failed restart", () => {
    renderRow(rosterMember(), { firstSessionBackAt: null, overdue: false });
    expect(icon("Paused").getAttribute("title")).toBe("Paused");
    cleanup();
    renderRow(rosterMember(), { firstSessionBackAt: BACK_AT, overdue: true });
    expect(icon("Paused · restart payment failed").className).toContain(
      "text-warning",
    );
  });
});

describe("the admin groups panel's card", () => {
  const card = (member: Parameters<typeof boardCardOf>[0]) =>
    frame(<BoardCard card={boardCardOf(member, "seat-1", null, undefined)} busy={false} />);

  /** The card's column of lines, under the avatar's neighbour. */
  const linesOf = (container: HTMLElement) =>
    container.querySelector(".min-w-0.flex-1")?.childElementCount;

  it("puts the icon straight after the name, in the info ink, and adds no line", () => {
    const { container: plain } = card(groupMember("seat-1"));
    const plainLines = linesOf(plain);
    cleanup();

    const { container } = card(
      groupMember("seat-1", { paused: true, first_session_back_at: BACK_AT }),
    );
    const mark = icon("Paused · back Wed 17 Feb");
    expect(mark.className).toContain("text-info");
    expect(mark.previousElementSibling?.textContent).toBe("Aino");
    expect(linesOf(container)).toBe(plainLines);
  });

  it("says only Paused when there is no session back", () => {
    card(groupMember("seat-1", { paused: true }));
    expect(icon("Paused").className).toContain("text-info");
  });

  it("turns to the warning ink when the restart payment failed", () => {
    card(groupMember("seat-1", { paused: true, first_session_back_at: BACK_AT, pause_overdue: true }));
    expect(icon("Paused · restart payment failed").className).toContain(
      "text-warning",
    );
  });

  it("marks neither a seat that is not paused nor a waitlist entry", () => {
    card(groupMember("seat-1"));
    expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
    cleanup();
    card(groupWaitlistEntry("entry-1"));
    expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
  });
});
