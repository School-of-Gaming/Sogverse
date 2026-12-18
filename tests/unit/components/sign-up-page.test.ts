import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { redirect } from "@/i18n/navigation";
import { ProviderSignUpForm } from "@/components/auth";
import type { PendingSignUpState } from "@/lib/pending-sign-up.server";

/**
 * The `/sign-up` page decides from the pending sign-up which of two things a
 * visitor gets: the form, or the login page with the sentence that explains
 * why not. What is pinned is that choice, and what the form is handed: the
 * auth row's address, the provider's names, the page to land on, and the
 * variant the cookie asked for unless the address names one.
 *
 * The page is an async server component; it is awaited and the element it
 * returns inspected.
 */

const mockCookieGet = vi.fn();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => mockCookieGet(name) }),
}));

vi.mock("next-intl/server", () => ({
  getLocale: () => Promise.resolve("fi"),
  getTranslations: () => Promise.resolve((key: string) => key),
}));

const mockResolvePendingSignUp = vi.fn<
  (value: string | undefined) => Promise<PendingSignUpState>
>();
vi.mock("@/lib/pending-sign-up.server", () => ({
  resolvePendingSignUp: (value: string | undefined) =>
    mockResolvePendingSignUp(value),
}));

vi.mock("@/lib/phone-field-setup.server", async () => {
  const { NO_COUNTRY_PHONE_FIELD } = await import("../../mocks/phone-field");
  return { readPhoneFieldSetup: () => Promise.resolve(NO_COUNTRY_PHONE_FIELD) };
});

import SignUpPage from "@/app/[locale]/(auth)/sign-up/page";

/** Next's redirects throw to stop the render; the setup's stub only records. */
class Redirected extends Error {}

const READY: PendingSignUpState = {
  kind: "ready",
  pending: {
    authUserId: "user-1",
    issuedAtMs: 0,
    as: "gedu",
    redirect: "/fi/kauppa/abc-123",
  },
  email: "new@example.test",
  userMetadata: { full_name: "Aino Maria Virtanen" },
};

function renderPage(as?: string | string[]) {
  return SignUpPage({
    searchParams: Promise.resolve(as === undefined ? {} : { as }),
  }) as Promise<ReactElement<Record<string, unknown>> | null>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(redirect).mockImplementation(() => {
    throw new Redirected();
  });
  mockCookieGet.mockReturnValue({ value: "the-cookie" });
  mockResolvePendingSignUp.mockResolvedValue(READY);
});

describe("SignUpPage", () => {
  it("reads the pending sign-up cookie", async () => {
    await renderPage();

    expect(mockCookieGet).toHaveBeenCalledWith("sog_pending_sign_up");
    expect(mockResolvePendingSignUp).toHaveBeenCalledWith("the-cookie");
  });

  it("hands the form the row's address, the provider's names and the page to land on", async () => {
    const element = await renderPage();

    expect(element?.type).toBe(ProviderSignUpForm);
    expect(element?.props).toMatchObject({
      variant: "gedu",
      email: "new@example.test",
      initialFirstName: "Aino Maria",
      initialLastName: "Virtanen",
      resolvedTarget: "/fi/kauppa/abc-123",
    });
  });

  it.each<[string | string[], string]>([
    ["parent", "parent"],
    ["gedu", "gedu"],
    ["admin", "gedu"],
    [["parent", "gedu"], "gedu"],
  ])("shows ?as=%s as the %s form", async (as, variant) => {
    const element = await renderPage(as);

    expect(element?.props.variant).toBe(variant);
  });

  it.each([
    ["expired", { pathname: "/login", query: { error: "sign_up_expired" } }],
    ["retry", { pathname: "/login", query: { error: "sign_up_retry" } }],
    ["exists", { pathname: "/login", query: {} }],
  ] as const)("sends a sign-up that is %s to the login page", async (kind, href) => {
    mockResolvePendingSignUp.mockResolvedValue({ kind, redirect: null });

    await expect(renderPage()).rejects.toBeInstanceOf(Redirected);

    expect(redirect).toHaveBeenCalledWith({ href, locale: "fi" });
  });

  it.each([
    ["expired", { error: "sign_up_expired" }],
    ["retry", { error: "sign_up_retry" }],
    ["exists", {}],
  ] as const)(
    "carries the page the sign-in set out for to the login page when %s",
    async (kind, query) => {
      const target = "/fi/gedu/clubs/abc-123?groupId=g";
      mockResolvePendingSignUp.mockResolvedValue({ kind, redirect: target });

      await expect(renderPage()).rejects.toBeInstanceOf(Redirected);

      expect(redirect).toHaveBeenCalledWith({
        href: { pathname: "/login", query: { ...query, redirect: target } },
        locale: "fi",
      });
    },
  );
});
