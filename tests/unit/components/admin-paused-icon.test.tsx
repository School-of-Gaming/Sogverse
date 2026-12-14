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
  ParticipantSessionRow,
  RedactedRosterMember,
  WorkspaceRosterMember,
} from "@/components/group-workspace/types";
import { BoardCard } from "@/components/admin/products/board/board-card";
import { boardCardOf } from "@/components/admin/products/groups/panel-rules";
import { UserPlacePauseMark } from "@/components/admin/user-place-pause-mark";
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
 * A paused place as an admin sees it on the user page: a pause icon beside the
 * club's name, its detail in its title and accessible name — the first session
 * back in the viewer's zone, or the restart payment that failed. The group
 * page's roster and the product page's gamer chip draw nothing about a pause,
 * for an admin as for a gedu or a trainee.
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
    frame(<PausedIcon paused firstSessionBackAt={BACK_AT} overdue={false} />);
    // In UTC it would still be Tuesday the 16th.
    const mark = icon("Paused · back Wed 17 Feb");
    expect(mark.getAttribute("title")).toBe("Paused · back Wed 17 Feb");
    expect(mark.className).toContain("text-info");
    expect(mark.className).not.toContain("text-warning");
  });

  it("says only Paused when there is no session back to name", () => {
    frame(<PausedIcon paused firstSessionBackAt={null} overdue={false} />);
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
    frame(<PausedIcon paused={false} firstSessionBackAt={BACK_AT} overdue={false} />);
    expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
  });

  it("is an icon and nothing else: no visible words", () => {
    frame(<PausedIcon paused firstSessionBackAt={BACK_AT} overdue={false} />);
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

function renderRow(participant: WorkspaceRosterMember) {
  return frame(
    <ul>
      <ParticipantRosterRow
        participant={participant}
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
  it("draws nothing about a pause for anyone, the staff row and the trainee's redacted twin alike", () => {
    for (const member of [rosterMember(), redactedMember()]) {
      const { container } = renderRow(member);
      expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
      expect(container.textContent).not.toMatch(/paus|away|back/i);
      cleanup();
    }
  });
});

describe("the admin groups panel's card", () => {
  it("draws nothing about a pause, for a seat and a waitlist entry alike", () => {
    for (const member of [groupMember("seat-1"), groupWaitlistEntry("entry-1")]) {
      const { container } = frame(
        <BoardCard card={boardCardOf(member, "seat-1", null, undefined)} busy={false} />,
      );
      expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
      expect(container.textContent).not.toMatch(/paus/i);
      cleanup();
    }
  });
});

describe("a gamer's place on the admin user page", () => {
  it("names the first session back in the info ink", () => {
    frame(
      <UserPlacePauseMark
        pause={{ paused: true, overdue: false, firstSessionBackAt: BACK_AT }}
      />,
    );
    const mark = icon("Paused · back Wed 17 Feb");
    expect(mark.getAttribute("title")).toBe("Paused · back Wed 17 Feb");
    expect(mark.className).toContain("text-info");
  });

  it("says only Paused when there is no session back to name", () => {
    frame(
      <UserPlacePauseMark
        pause={{ paused: true, overdue: false, firstSessionBackAt: null }}
      />,
    );
    const mark = icon("Paused");
    expect(mark.getAttribute("title")).toBe("Paused");
    expect(mark.className).toContain("text-info");
  });

  it("says the restart payment failed, in the warning ink", () => {
    frame(
      <UserPlacePauseMark
        pause={{ paused: true, overdue: true, firstSessionBackAt: null }}
      />,
    );
    const mark = icon("Paused · restart payment failed");
    expect(mark.getAttribute("title")).toBe("Paused · restart payment failed");
    expect(mark.className).toContain("text-warning");
  });

  it("marks neither a seat that is not paused nor a waitlist entry", () => {
    frame(
      <UserPlacePauseMark
        pause={{ paused: false, overdue: false, firstSessionBackAt: null }}
      />,
    );
    expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
    cleanup();
    frame(<UserPlacePauseMark pause={null} />);
    expect(screen.queryByRole("img", { name: /Paused/ })).toBeNull();
  });
});
