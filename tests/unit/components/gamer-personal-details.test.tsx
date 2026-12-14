import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enAdmin from "@/../messages/en/admin.json";
import enCommon from "@/../messages/en/common.json";
import { GamerPersonalDetails } from "@/components/admin/gamer-personal-details";
import {
  createMockGamerExtProfile,
  createMockGamerProfile,
} from "../../mocks/supabase";

const messages = { admin: enAdmin, common: enCommon };
const t = enAdmin.users.gamerDetails;

/**
 * **An admin corrects a gamer's name from the personal-details dialog**, since
 * the gamer cannot from their own session. The names go out trimmed, a first
 * name that trims to nothing is stopped before anything is sent, and a last
 * name may be left empty.
 */

const updateGamerProfile = vi.hoisted(() => vi.fn());

vi.mock("@/providers", () => ({ useTimezone: () => "Europe/Helsinki" }));
vi.mock("@/services/gamers/gamers.queries", () => ({
  useGamerProfile: () => ({ data: undefined }),
  useUpdateGamerProfile: () => ({ mutateAsync: updateGamerProfile }),
}));
vi.mock("@/services/users/users.queries", () => ({
  useProfile: () => ({ data: undefined }),
  useUpdateUserSignInAddress: () => ({ mutateAsync: vi.fn() }),
}));

const GAMER_ID = "9b0c6f1e-3a52-4c1d-8f4e-2d7a6b9c1e30";

function openDialog() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <GamerPersonalDetails
        gamerId={GAMER_ID}
        initialProfile={createMockGamerExtProfile({
          user_id: GAMER_ID,
          sign_in: "parent",
        })}
        initialAccount={createMockGamerProfile({
          id: GAMER_ID,
          first_name: "Aino",
          last_name: "Virtanen",
        })}
      />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: t.edit }));
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function save() {
  fireEvent.click(screen.getByRole("button", { name: enCommon.save }));
}

beforeEach(() => {
  vi.clearAllMocks();
  updateGamerProfile.mockResolvedValue(undefined);
});

describe("the admin's gamer personal-details dialog", () => {
  it("opens on the gamer's stored names", () => {
    openDialog();

    expect(screen.getByLabelText(enCommon.firstName)).toHaveProperty(
      "value",
      "Aino",
    );
    expect(screen.getByLabelText(enCommon.lastName)).toHaveProperty(
      "value",
      "Virtanen",
    );
  });

  it("saves changed names trimmed, an empty last name included", async () => {
    openDialog();

    type(enCommon.firstName, "  Aina ");
    type(enCommon.lastName, " ");
    save();

    await waitFor(() => expect(updateGamerProfile).toHaveBeenCalledTimes(1));
    expect(updateGamerProfile.mock.calls[0][0]).toMatchObject({
      gamerId: GAMER_ID,
      edit: { firstName: "Aina", lastName: "" },
    });
  });

  it("refuses a first name that trims to nothing, sending nothing", () => {
    openDialog();

    type(enCommon.firstName, "   ");
    save();

    expect(screen.getByText(t.firstNameRequired)).toBeTruthy();
    expect(updateGamerProfile).not.toHaveBeenCalled();
  });

  it("sends nothing when no value changed", () => {
    openDialog();

    type(enCommon.firstName, "Aino ");
    save();

    expect(updateGamerProfile).not.toHaveBeenCalled();
  });
});
