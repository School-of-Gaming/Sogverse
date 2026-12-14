import { describe, it, expect, vi, beforeEach } from "vitest";
// First among the imports, and load-bearing: the `vi.mock` factories below run
// during this file's import phase and read their module bodies out of here.
import {
  gameAccountModule,
  geduCoverageEditorModule,
  homeLocationFieldModule,
  locationsServiceModule,
  notificationPreferencesCardModule,
  emailMarketingServiceModule,
  marketingConsentsServiceModule,
  minecraftServiceModule,
  providersModule,
  robloxServiceModule,
} from "../../mocks/settings-page";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enSettings from "@/../messages/en/settings.json";
import enCommon from "@/../messages/en/common.json";
import { SettingsSectionContent } from "@/components/settings/settings-section-content";
import { NO_COUNTRY_PHONE_FIELD } from "../../mocks/phone-field";
import { createMockGamerProfile, createMockProfile } from "../../mocks/supabase";
import type { Profile } from "@/types";

const messages = { settings: enSettings, common: enCommon };

/**
 * **A gamer's name is their parent's or an admin's to change, never theirs.**
 * The database refuses a gamer changing their own name, so the settings page
 * must neither offer the edit nor send the keys: once a parent has renamed the
 * child while this page was open, a save carrying the old name would be
 * refused whole, taking the gamer's spoken languages down with it.
 */

const auth: { profile: Profile } = { profile: createMockGamerProfile() };
const mutateAsync = vi.hoisted(() => vi.fn());

vi.mock("@/providers", () => providersModule(() => auth.profile));
vi.mock("@/services/users/users.queries", () => ({
  useUpdateProfile: () => ({ mutateAsync }),
  useSendVerificationEmail: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/services/locations/locations.queries", () => locationsServiceModule());
vi.mock("@/services/minecraft/minecraft.queries", () => minecraftServiceModule());
vi.mock("@/services/roblox/roblox.queries", () => robloxServiceModule());
vi.mock("@/components/settings/notification-preferences-card", () =>
  notificationPreferencesCardModule(),
);
vi.mock("@/services/marketing-consents/marketing-consents.queries", () => marketingConsentsServiceModule());
vi.mock("@/services/email-marketing/email-marketing.queries", () => emailMarketingServiceModule());
vi.mock("@/components/game-account", () => gameAccountModule());
vi.mock("@/components/gedu/gedu-coverage-editor", () => geduCoverageEditorModule());
vi.mock("@/components/locations/home-location-field", () =>
  homeLocationFieldModule(),
);

function renderAs(profile: Profile) {
  auth.profile = profile;
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SettingsSectionContent
        phoneField={NO_COUNTRY_PHONE_FIELD}
        gamerSignIn={profile.role === "gamer" ? "parent" : undefined}
      />
    </NextIntlClientProvider>,
  );
}

function save() {
  fireEvent.click(
    screen.getByRole("button", { name: messages.common.saveChanges }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a gamer's own settings", () => {
  it("shows their first name read-only, saying who can change it", () => {
    renderAs(createMockGamerProfile({ first_name: "Aino" }));

    const field = screen.getByLabelText(messages.common.firstName);
    expect(field).toHaveProperty("value", "Aino");
    expect(field).toHaveProperty("readOnly", true);
    expect(
      screen.getByText(messages.settings.gamerNameFromParent),
    ).toBeTruthy();
  });

  it("saves without sending either name", async () => {
    renderAs(createMockGamerProfile({ first_name: "Aino" }));

    save();

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const { updates } = mutateAsync.mock.calls[0][0];
    expect(updates).not.toHaveProperty("first_name");
    expect(updates).not.toHaveProperty("last_name");
    expect(updates).toHaveProperty("spoken_languages");
  });
});

describe("a parent's settings", () => {
  it("keeps the name editable and saves it, trimmed", async () => {
    renderAs(createMockProfile({ first_name: "Maija", last_name: "Virtanen" }));

    const field = screen.getByLabelText(messages.common.firstName);
    expect(field).toHaveProperty("readOnly", false);
    expect(screen.queryByText(messages.settings.gamerNameFromParent)).toBeNull();

    fireEvent.change(field, { target: { value: " Maria " } });
    save();

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0].updates).toMatchObject({
      first_name: "Maria",
      last_name: "Virtanen",
    });
  });
});
