import { beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "@/i18n/navigation";

/**
 * A server component that finds no session cannot read its own URL, so it
 * bounces to login with the target the proxy stamped on the request.
 */

const requestHeaders = new Headers();
vi.mock("next/headers", () => ({
  headers: async () => requestHeaders,
}));

vi.mock("next-intl/server", () => ({
  getLocale: () => Promise.resolve("fi"),
}));

import { redirectToSignIn } from "@/lib/navigation/return-target.server";

class Redirected extends Error {}

beforeEach(() => {
  vi.clearAllMocks();
  requestHeaders.delete("x-return-target");
  vi.mocked(redirect).mockImplementation(() => {
    throw new Redirected();
  });
});

describe("redirectToSignIn", () => {
  it("bounces to login carrying the stamped target, in the request's locale", async () => {
    requestHeaders.set("x-return-target", "/fi/gedu/contract?v=3");

    await expect(redirectToSignIn()).rejects.toBeInstanceOf(Redirected);

    expect(redirect).toHaveBeenCalledWith({
      href: { pathname: "/login", query: { redirect: "/fi/gedu/contract?v=3" } },
      locale: "fi",
    });
  });

  it("bounces to a bare login when the request carries no target", async () => {
    await expect(redirectToSignIn()).rejects.toBeInstanceOf(Redirected);

    expect(redirect).toHaveBeenCalledWith({
      href: { pathname: "/login", query: {} },
      locale: "fi",
    });
  });
});
