import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { NextIntlClientProvider } from "next-intl";
import enAdmin from "@/../messages/en/admin.json";
import enCommon from "@/../messages/en/common.json";
import enGameAccount from "@/../messages/en/gameAccount.json";
import enGedu from "@/../messages/en/gedu.json";
import enMemberFlair from "@/../messages/en/memberFlair.json";
import { ParticipantRosterRow } from "@/components/group-workspace/ParticipantRosterRow";
import type {
  ParticipantSessionRow,
  RedactedRosterMember,
  WorkspaceRosterMember,
} from "@/components/group-workspace/types";
import { BoardCard } from "@/components/admin/products/board/board-card";
import { boardCardOf } from "@/components/admin/products/groups/panel-rules";
import {
  USER_PLACE_CHIP_STYLES,
  userPlaceChipOf,
} from "@/components/admin/user-place-chip";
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
 * A paused place as an admin sees it: on the user page the place's own status
 * chip says Paused where it would say Active, in the info ink, and in the
 * warning ink once the restart payment has failed. The group page's roster and
 * the product page's gamer chip draw nothing about a pause, for an admin as
 * for a gedu or a trainee.
 */

afterEach(cleanup);

function frame(node: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TimezoneProvider initialTimezone="Europe/Helsinki">
        <DndContext>{node}</DndContext>
      </TimezoneProvider>
    </NextIntlClientProvider>,
  );
}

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
  const BACK_AT = "2027-02-16T23:30:00.000Z";

  it("says Paused in Active's place, in the info ink", () => {
    const chip = userPlaceChipOf({
      state: "seated",
      pause: { paused: true, overdue: false, firstSessionBackAt: BACK_AT },
    });
    expect(chip).toBe("paused");
    expect(USER_PLACE_CHIP_STYLES[chip]).toContain("text-info");
  });

  it("says the payment failed, in the warning ink, when the restart did not go through", () => {
    const chip = userPlaceChipOf({
      state: "seated",
      pause: { paused: true, overdue: true, firstSessionBackAt: null },
    });
    expect(chip).toBe("pausedPaymentFailed");
    expect(USER_PLACE_CHIP_STYLES[chip]).toContain("text-warning");
  });

  it("keeps the place's own state for a seat that is not paused, a pause only scheduled ahead included", () => {
    // A pause only scheduled ahead reaches the admin as paused: false.
    expect(
      userPlaceChipOf({
        state: "seated",
        pause: { paused: false, overdue: false, firstSessionBackAt: BACK_AT },
      }),
    ).toBe("seated");
    expect(
      userPlaceChipOf({
        state: "ended",
        pause: { paused: false, overdue: false, firstSessionBackAt: null },
      }),
    ).toBe("ended");
  });

  it("keeps Waitlisted for a waitlist entry, which holds no seat and so no pause", () => {
    expect(userPlaceChipOf({ state: "waitlisted", pause: null })).toBe("waitlisted");
  });
});
