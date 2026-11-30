import { describe, it, expect, vi, beforeEach } from "vitest";
// First among the imports, and load-bearing: the `vi.mock` factories below run
// during this file's import phase, and each reads its module body out of here.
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
  usersServiceModule,
} from "../../mocks/settings-page";
import { staticImageModule } from "../../mocks/static-image";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enSettings from "@/../messages/en/settings.json";
import enCommon from "@/../messages/en/common.json";
import { SettingsSectionContent } from "@/components/settings/settings-section-content";
import { NO_COUNTRY_PHONE_FIELD } from "../../mocks/phone-field";
import { createMockProfile } from "../../mocks/supabase";
import type { Profile } from "@/types";

const messages = { settings: enSettings, common: enCommon };

/**
 * **The Discord field is staff's, and it shows the link the route read.** The
 * route reads a link only for an admin or a Gedu, so the prop's presence is the
 * role test: no prop, no field. Linked or not, the field is read-only and the
 * sentence under it says how to link from Discord — worded for the state it is
 * in.
 */

const auth: { profile: Profile } = { profile: createMockProfile({ role: "gedu" }) };

vi.mock("@/providers", () => providersModule(() => auth.profile));
vi.mock("@/services/users/users.queries", () => usersServiceModule());
vi.mock("@/services/locations/locations.queries", () => locationsServiceModule());
vi.mock("@/services/minecraft/minecraft.queries", () => minecraftServiceModule());
vi.mock("@/services/roblox/roblox.queries", () => robloxServiceModule());
vi.mock("@/components/settings/notification-preferences-card", () =>
  notificationPreferencesCardModule(),
);
vi.mock("@/services/marketing-consents/marketing-consents.queries", () =>
  marketingConsentsServiceModule(),
);
vi.mock("@/services/email-marketing/email-marketing.queries", () =>
  emailMarketingServiceModule(),
);
vi.mock("@/components/game-account", () => gameAccountModule());
vi.mock("@/components/gedu/gedu-coverage-editor", () =>
  geduCoverageEditorModule(),
);
vi.mock("@/components/locations/home-location-field", () =>
  homeLocationFieldModule(),
);
vi.mock("@/components/gedu/contract/gedu-contract-settings-card", () => ({
  GeduContractSettingsCard: () => <div data-testid="gedu-contract-card" />,
}));
vi.mock("@/assets/partners/discord-symbol-blurple.svg", () =>
  staticImageModule("/discord-symbol-blurple.svg", 127, 96),
);

/** The catalogue's sentences as read: the `<code>` tags render, never print. */
const plain = (message: string) => message.replace(/<\/?code>/g, "");
const copy = {
  ...messages.settings.discord,
  linkHint: plain(messages.settings.discord.linkHint),
  relinkHint: plain(messages.settings.discord.relinkHint),
};

function renderSettings(discordUsername?: string | null) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SettingsSectionContent phoneField={NO_COUNTRY_PHONE_FIELD} discordUsername={discordUsername} />
    </NextIntlClientProvider>,
  );
}

/**
 * A matcher for a paragraph reading `text` whole. A plain string matcher reads
 * only an element's own text nodes, so it would never find a sentence whose
 * command sits in a `<code>` child, and an absence check would pass vacuously.
 */
function sentence(text: string) {
  return (_: string, element: Element | null) =>
    element?.tagName === "P" && element.textContent === text;
}

/** The text of the hint the field points at with `aria-describedby`. */
function describedBy(field: HTMLElement): string | null {
  const id = field.getAttribute("aria-describedby");
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
}

beforeEach(() => {
  auth.profile = createMockProfile({ role: "gedu" });
});

describe("the Discord field", () => {
  it("shows a linked account as @username, read-only, with the switch sentence", () => {
    renderSettings("gedu.aino");

    const field = screen.getByLabelText<HTMLInputElement>(copy.label);
    expect(field.value).toBe("@gedu.aino");
    expect(field.disabled).toBe(true);
    expect(describedBy(field)).toBe(copy.relinkHint);
    expect(screen.queryByText(sentence(copy.linkHint))).toBeNull();
  });

  it("shows an unlinked account as empty, saying how to link one", () => {
    auth.profile = createMockProfile({ role: "admin" });
    renderSettings(null);

    const field = screen.getByLabelText<HTMLInputElement>(copy.label);
    expect(field.value).toBe("");
    expect(field.placeholder).toBe(copy.notLinked);
    expect(field.disabled).toBe(true);
    expect(describedBy(field)).toBe(copy.linkHint);
  });

  it("sets the command to type as code inside the hint", () => {
    renderSettings(null);

    const field = screen.getByLabelText(copy.label);
    const hint = document.getElementById(field.getAttribute("aria-describedby") ?? "");
    const command = hint?.querySelector("code");
    expect(command?.textContent).toBe("/link");
  });

  it.each(["customer", "gamer"] as const)(
    "is absent for a %s, whose route hands down no link",
    (role) => {
      auth.profile = createMockProfile({ role });
      renderSettings();

      expect(screen.queryByLabelText(copy.label)).toBeNull();
      expect(screen.queryByText(sentence(copy.linkHint))).toBeNull();
    },
  );
});
