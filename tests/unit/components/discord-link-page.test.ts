import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import {
  DiscordLinkConfirm,
  DiscordLinkDead,
  DiscordLinkRefused,
} from "@/components/discord-link/discord-link";

/**
 * The proxy sends a signed-out visitor to sign in, carrying the token on the
 * return target; the page decides for every signed-in role. What is pinned is which card it chooses for
 * whom; that only a Gedu or an admin causes the token to be looked up, so
 * nobody else learns whose it is; and that the lookup is a read — the token is
 * only spent by the confirm button's POST.
 *
 * The page is an async server component; it is awaited and the element it
 * returns inspected.
 */

const mockGetUserWithProfile = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getUserWithProfile: () => mockGetUserWithProfile(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: () => Promise.resolve((key: string) => key),
}));

const mockRedirectToSignIn = vi.fn();
vi.mock("@/lib/navigation/return-target.server", () => ({
  redirectToSignIn: () => mockRedirectToSignIn(),
}));

/** The token row the service-role read finds, or null for none. */
let tokenRow: { discord_username: string; expires_at: string } | null = null;
const mockFrom = vi.fn();
const mockSelect = vi.fn();
const mockEq = vi.fn();
const mockDelete = vi.fn();
const mockRpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mockFrom, rpc: mockRpc }),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import LinkDiscordPage from "@/app/[locale]/(auth)/link-discord/page";

/** A redirect throws to stop the render; the mocked one throws this. */
class Redirected extends Error {}

const HOUR = 60 * 60 * 1000;

function signedInAs(role: string) {
  mockGetUserWithProfile.mockResolvedValue({
    user: { id: `${role}-id`, email: `${role}@example.test` },
    profile: { role, email: `${role}@example.test` },
  });
}

function renderPage(token: string | string[] | null) {
  return LinkDiscordPage({
    searchParams: Promise.resolve(token === null ? {} : { token }),
  }) as Promise<ReactElement<Record<string, unknown>> | null>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRedirectToSignIn.mockImplementation(() => {
    throw new Redirected();
  });
  tokenRow = {
    discord_username: "kyle_sog",
    expires_at: new Date(Date.now() + HOUR).toISOString(),
  };
  mockFrom.mockReturnValue({ select: mockSelect, delete: mockDelete });
  mockSelect.mockReturnValue({ eq: mockEq });
  mockEq.mockImplementation(() => ({
    maybeSingle: () => Promise.resolve({ data: tokenRow, error: null }),
  }));
});

describe("the Discord link page", () => {
  // A session that expired between the proxy's check and the page's own read.
  it("sends a reader whose session is gone to sign in, reading no token", async () => {
    mockGetUserWithProfile.mockResolvedValue(null);

    await expect(renderPage("tok-1")).rejects.toBeInstanceOf(Redirected);

    expect(mockRedirectToSignIn).toHaveBeenCalledOnce();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("refuses a parent or a gamer, with no button and no token read", async () => {
    for (const role of ["customer", "gamer"]) {
      signedInAs(role);
      const element = await renderPage("tok-1");
      expect(element?.type).toBe(DiscordLinkRefused);
    }
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("asks a Gedu or an admin, naming the Discord account the token would link", async () => {
    for (const role of ["gedu", "admin"]) {
      signedInAs(role);
      const element = await renderPage("tok-1");
      expect(element?.type).toBe(DiscordLinkConfirm);
      expect(element?.props).toEqual({
        token: "tok-1",
        role,
        discordUsername: "kyle_sog",
      });
    }
    // The row is found by the token's hash, the same one the bot stored.
    expect(mockFrom).toHaveBeenCalledWith("discord_link_tokens");
    expect(mockSelect).toHaveBeenCalledWith("discord_username, expires_at");
    expect(mockEq).toHaveBeenCalledWith(
      "token_hash",
      createHash("sha256").update("tok-1").digest("hex"),
    );
  });

  it("never spends the token on a GET", async () => {
    signedInAs("gedu");
    await renderPage("tok-1");

    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("shows the used card, with no button, for a token it cannot find", async () => {
    signedInAs("gedu");
    tokenRow = null;

    const element = await renderPage("tok-1");
    expect(element?.type).toBe(DiscordLinkDead);
    expect(element?.props).toEqual({ reason: "used" });
  });

  it("shows the expired card, with no button, for a token past its time", async () => {
    signedInAs("admin");
    tokenRow = {
      discord_username: "kyle_sog",
      expires_at: new Date(Date.now() - HOUR).toISOString(),
    };

    const element = await renderPage("tok-1");
    expect(element?.type).toBe(DiscordLinkDead);
    expect(element?.props).toEqual({ reason: "expired" });
  });

  it("sends a Gedu back to Discord when the address carries no single token", async () => {
    signedInAs("gedu");

    for (const token of [null, "", ["a", "b"]]) {
      const element = await renderPage(token);
      expect(element?.type).toBe(DiscordLinkDead);
      expect(element?.props).toEqual({ reason: "missingToken" });
    }
    expect(mockFrom).not.toHaveBeenCalled();
  });
});
