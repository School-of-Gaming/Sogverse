import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { mockSupabaseClient } from "../../setup";

/**
 * **The Gedu register page's Google button asks for a Gedu account.** A Google
 * sign-in that finds no account goes on to the sign-up page, and only `as=gedu`
 * gets its Gedu variant — in the language this form is read in.
 *
 * The password path's one form-side refusal of its own, a Gedu with no spoken
 * language, is pinned at the end.
 */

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

let mockTarget: string | null = null;
vi.mock("@/hooks/use-auth-redirect", () => ({
  useAuthRedirect: () => ({
    target: mockTarget,
    status: null,
    completeSignIn: vi.fn(),
  }),
}));

// The fields this file is not about, and whose own dependencies (a phone
// library, the locations table, the game-account lookups) it has no use for.
vi.mock("@/components/gedu/coverage-areas-field", () => ({
  CoverageAreasField: () => <div />,
}));
vi.mock("@/components/ui/phone-input", () => ({
  InternationalPhoneInput: () => <div />,
}));
// One button speaking Finnish: what the form needs from the boxes is a
// selection, not the boxes.
vi.mock("@/components/ui/spoken-language-checkboxes", () => ({
  SpokenLanguageCheckboxes: ({ onChange }: { onChange: (codes: string[]) => void }) => (
    <button type="button" onClick={() => onChange(["fi"])}>
      speaks-finnish
    </button>
  ),
}));
vi.mock("@/components/game-account", () => ({
  GAME_PLATFORMS: {
    minecraft: { name: "Minecraft" },
    roblox: { name: "Roblox" },
  },
  GameUsernameEditableRow: () => <div />,
}));

import { RegisterGeduForm } from "@/components/auth/register-gedu-form";
import { NO_COUNTRY_PHONE_FIELD } from "../../mocks/phone-field";

const signInWithOAuth = vi.mocked(mockSupabaseClient.auth.signInWithOAuth);

/** Whether `a` comes before `b` in document order. */
function precedes(a: Element, b: Element): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

beforeEach(() => {
  vi.clearAllMocks();
  signInWithOAuth.mockResolvedValue({
    data: { provider: "google", url: "https://accounts.google.test" },
    error: null,
  });
});

describe("the Gedu register page's Google button", () => {
  // The certification alert is read first, because it is context for either
  // path; the Google button comes directly after it and before any field, then
  // the "or" divider, then the fields, then the submit at the bottom.
  it("sits under the certification alert, above the divider, the fields and the submit", () => {
    const view = render(<RegisterGeduForm redirect={null} phoneField={NO_COUNTRY_PHONE_FIELD} />);

    const alert = screen.getByText("registerGedu.certificationAlertTitle");
    const google = screen.getByRole("button", { name: "continue" });
    const divider = screen.getByText("or");
    const firstName = view.container.querySelector("#firstName");
    if (!firstName) throw new Error("no first name field");
    const submit = screen.getByRole("button", { name: "createAccount" });

    expect(precedes(alert, google)).toBe(true);
    expect(precedes(google, divider)).toBe(true);
    expect(precedes(divider, firstName)).toBe(true);
    expect(precedes(firstName, submit)).toBe(true);
  });

  it("asks for a Gedu account, in the form's language", async () => {
    render(<RegisterGeduForm redirect={null} phoneField={NO_COUNTRY_PHONE_FIELD} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "continue" }));
    });

    expect(signInWithOAuth).toHaveBeenCalledTimes(1);
    const [args] = signInWithOAuth.mock.calls[0];
    expect(args.provider).toBe("google");
    const target = new URL(args.options.redirectTo);
    expect(target.origin).toBe(window.location.origin);
    expect(target.pathname).toBe("/api/auth/callback");

    expect(target.searchParams.get("as")).toBe("gedu");
    expect(target.searchParams.get("locale")).toBe("fi");
    expect(target.searchParams.has("redirect")).toBe(false);
  });

  // A Gedu sent to a gated page who signs up with Google lands back on it.
  it("carries the page's return target to the callback", async () => {
    mockTarget = "/fi/gedu/clubs/abc-123?groupId=g";
    try {
      render(<RegisterGeduForm redirect={mockTarget} phoneField={NO_COUNTRY_PHONE_FIELD} />);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "continue" }));
      });

      const [args] = signInWithOAuth.mock.calls[0];
      expect(new URL(args.options.redirectTo).searchParams.get("redirect")).toBe(
        "/fi/gedu/clubs/abc-123?groupId=g",
      );
    } finally {
      mockTarget = null;
    }
  });
});

describe("the Gedu register form's spoken languages", () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", mockFetch);
    mockFetch.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    mockSupabaseClient.auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: null,
    });
  });

  function fillAccount(container: HTMLElement) {
    const set = (id: string, value: string) => {
      const input = container.querySelector<HTMLInputElement>(`#${id}`);
      if (!input) throw new Error(`no #${id}`);
      fireEvent.change(input, { target: { value } });
    };
    set("firstName", "Aino");
    set("lastName", "Virtanen");
    set("email", "aino@example.test");
    set("password", "a-long-password");
    set("confirmPassword", "a-long-password");
  }

  const submit = (container: HTMLElement) =>
    act(async () => {
      const form = container.querySelector("form");
      if (!form) throw new Error("no form");
      fireEvent.submit(form);
    });

  // A Gedu is offered substitutions only in a language they speak, so the
  // form refuses none — before anything is sent, and leaving it usable.
  it("refuses a submit with no spoken language, and posts nothing", async () => {
    const view = render(<RegisterGeduForm redirect={null} phoneField={NO_COUNTRY_PHONE_FIELD} />);
    fillAccount(view.container);

    await submit(view.container);

    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.getByText("registerGedu.spokenLanguagesRequired")).toBeTruthy();
    expect(screen.getByRole("button", { name: "createAccount" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("posts once a language is chosen", async () => {
    const view = render(<RegisterGeduForm redirect={null} phoneField={NO_COUNTRY_PHONE_FIELD} />);
    fillAccount(view.container);
    fireEvent.click(screen.getByRole("button", { name: "speaks-finnish" }));

    await submit(view.container);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("/api/gedu/register");
    expect(JSON.parse(init.body)).toMatchObject({ spokenLanguages: ["fi"] });
  });
});
