import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";

/**
 * **Where a password sign-in lands**, through the real return-target hook:
 * any page the visitor was sent away from, its query kept, or the
 * role's own landing when there is none. A parent whose target only names
 * their dashboard still meets the family selector.
 */

const signInWithPassword = vi.fn<
  (credentials: { email: string; password: string }) => Promise<unknown>
>();
const profileRow = { data: { role: "customer", locale: "fi" } as { role: string; locale: string } };

vi.mock("@/lib/supabase/client", () => ({
  getClient: () => ({
    auth: { signInWithPassword },
    from: () => ({
      select: () => ({
        eq: () => ({ single: () => Promise.resolve({ ...profileRow, error: null }) }),
      }),
    }),
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string) => key;
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "fi",
}));

vi.mock("@/providers", () => ({
  useAuth: () => ({
    freezeUntilNavigation: vi.fn(),
    unfreezeAuthState: vi.fn(),
  }),
}));

import { LoginForm } from "@/components/auth/login-form";

// The form leaves with `window.location.href = …`, which jsdom cannot follow;
// a plain object stands in so the destination can be read back.
const realLocation = window.location;
Object.defineProperty(window, "location", {
  configurable: true,
  writable: true,
  value: { href: "http://localhost/fi/login" },
});
afterAll(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: realLocation,
  });
});

async function signInWith(redirect: string | null, role: string) {
  profileRow.data = { role, locale: "fi" };
  const view = render(<LoginForm redirect={redirect} />);
  const fill = (id: string, value: string) => {
    const input = view.container.querySelector<HTMLInputElement>(`#${id}`);
    if (!input) throw new Error(`no field #${id}`);
    fireEvent.change(input, { target: { value } });
  };
  fill("identifier", "someone@example.test");
  fill("password", "a-long-enough-password");
  const form = view.container.querySelector("form");
  if (!form) throw new Error("no form");
  await act(async () => {
    fireEvent.submit(form);
  });
  return window.location.href;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.location.href = "http://localhost/fi/login";
  signInWithPassword.mockResolvedValue({
    data: { user: { id: "3f2b1c90-6a4e-4d21-9f77-0c8b5a1e2d34" } },
    error: null,
  });
});

describe("where the login form lands", () => {
  it("lands on any page the visitor was sent away from, with its query", async () => {
    expect(await signInWith("/fi/gedu/invoicing?month=2026-11", "gedu")).toBe(
      "/fi/gedu/invoicing?month=2026-11",
    );
  });

  it.each([
    ["gedu", "/gedu"],
    ["customer", "/select-profile"],
  ])("lands a %s on their role's own landing without a target", async (role, landing) => {
    expect(await signInWith(null, role)).toBe(landing);
  });

  it("sends a parent whose target is their dashboard to the family selector", async () => {
    expect(await signInWith("/fi/parent", "customer")).toBe("/select-profile");
  });

  it.each(["https://evil.example/fi/parent/billing", "/fi/parent/unlock"])(
    "ignores %s, which is not a page to return to",
    async (redirect) => {
      expect(await signInWith(redirect, "customer")).toBe("/select-profile");
    },
  );
});
