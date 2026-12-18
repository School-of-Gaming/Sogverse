import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";

/**
 * The sign-up page's form: the register form's questions minus the address and
 * password a provider sign-in already supplied. What this pins is what it must
 * share with the register forms (the terms refusal before anything is sent,
 * the prefilled but editable names), that both variants post to the one
 * sign-up route saying which account they create, the full-page navigation
 * once the account exists, and what each refusal the route names does.
 *
 * Translations echo the key, so assertions are about which key the form
 * reaches for.
 */

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string) => key;
    // A `link` tag renders its link around the key, so a link's address can
    // be asserted on; every other rich string is just its key.
    t.rich = (
      key: string,
      values?: { link?: (chunks: string) => React.ReactNode },
    ) => (values?.link ? values.link(key) : key);
    return t;
  },
  useLocale: () => "fi",
}));

// The hook's own job, the navigation, is not this file's; what is, is which
// target the form hands it and which role it completes the sign-in as.
const mockUseAuthRedirect = vi.fn<(resolvedTarget: string | null) => void>();
const mockCompleteSignIn = vi.fn();
vi.mock("@/hooks/use-auth-redirect", () => ({
  useAuthRedirect: (resolvedTarget: string | null) => {
    mockUseAuthRedirect(resolvedTarget);
    return {
      status: null,
      completeSignIn: (...args: unknown[]) => mockCompleteSignIn(...args),
    };
  },
}));

const mockPushGtmEvent = vi.fn();
vi.mock("@/components/consent/google-tag-manager", () => ({
  useAdEventPush: () => ({
    isOpen: true,
    push: (...args: unknown[]) => mockPushGtmEvent(...args),
  }),
}));
// Which product the push names is that helper's own subject; here it names none.
vi.mock("@/lib/gtm-sign-up", () => ({
  gtmSignUpProduct: () => Promise.resolve(null),
}));

// Fields whose own dependencies (the locations table, a phone library, the
// game-account lookups) this file has no use for.
vi.mock("@/components/locations/home-location-field", () => ({
  HomeLocationField: () => <div />,
}));
vi.mock("@/components/gedu/coverage-areas-field", () => ({
  CoverageAreasField: () => <div />,
}));
vi.mock("@/components/ui/phone-input", () => ({
  InternationalPhoneInput: () => <div />,
}));
// The language boxes stand in as one button speaking Finnish: what this file
// needs from them is a selection, not the boxes. A button, not a checkbox, so
// the terms tick stays the form's only checkbox.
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

import { ProviderSignUpForm } from "@/components/auth/provider-sign-up-form";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";
import { localizeInternalPath } from "@/lib/navigation/locale-path";
import { NO_COUNTRY_PHONE_FIELD } from "../../mocks/phone-field";
import { expectLogged } from "../../helpers/console";

const CANCEL_ACTION = "/api/auth/sign-up/cancel";

// A refusal that ends the sign-up leaves with `window.location.href = …`,
// which jsdom refuses to navigate. A plain object makes the assignment
// observable: the full-page move to the login page is the point.
const realLocation = window.location;
Object.defineProperty(window, "location", {
  configurable: true,
  writable: true,
  value: { href: "http://localhost/" },
});
afterAll(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: realLocation,
  });
});

const mockFetch = vi.fn();

function renderForm(
  variant: "parent" | "gedu",
  { redirect = null }: { redirect?: string | null } = {},
) {
  const view = render(
    <ProviderSignUpForm
      variant={variant}
      email="parent@example.test"
      initialFirstName="Marja"
      initialLastName="Virtanen"
      resolvedTarget={redirect}
      phoneField={NO_COUNTRY_PHONE_FIELD}
    />,
  );
  const form = view.container.querySelector<HTMLFormElement>(
    `form:not([action="${CANCEL_ACTION}"])`,
  );
  if (!form) throw new Error("no form");
  const input = (id: string) => {
    const found = view.container.querySelector<HTMLInputElement>(`#${id}`);
    if (!found) throw new Error(`no #${id}`);
    return found;
  };
  const submitButton = () => {
    const found = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!found) throw new Error("no submit");
    return found;
  };
  const submit = () =>
    act(async () => {
      fireEvent.submit(form);
    });
  return { view, input, submit, submitButton };
}

function tickTerms(view: ReturnType<typeof render>) {
  const [terms] = view.container.querySelectorAll<HTMLInputElement>(
    'input[type="checkbox"]',
  );
  fireEvent.click(terms);
}

function pickFinnish(view: ReturnType<typeof render>) {
  const button = [...view.container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === "speaks-finnish",
  );
  if (!button) throw new Error("no language picker");
  fireEvent.click(button);
}

function sentBody(): Record<string, unknown> {
  const [, init] = mockFetch.mock.calls[0];
  return JSON.parse(init.body);
}

function refusedWith(status: number, code?: string) {
  mockFetch.mockResolvedValue(
    new Response(JSON.stringify({ error: "Refused in English", code }), { status }),
  );
}

/** A parent form, filled and submitted. */
async function submitParent() {
  const rendered = renderForm("parent");
  tickTerms(rendered.view);
  await rendered.submit();
  return rendered;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.location.href = "http://localhost/";
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue(
    new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );
});

describe("ProviderSignUpForm", () => {
  it("prefills the names the provider gave, and shows the address as settings does: disabled", () => {
    const { input } = renderForm("parent");

    expect(input("firstName").value).toBe("Marja");
    expect(input("lastName").value).toBe("Virtanen");
    expect(input("email").value).toBe("parent@example.test");
    expect(input("email").disabled).toBe(true);
  });

  it("offers another account through a form post to the cancel route", () => {
    const { view } = renderForm("parent");

    const cancel = view.container.querySelector<HTMLFormElement>(
      `form[action="${CANCEL_ACTION}"]`,
    );
    expect(cancel?.method).toBe("post");
    expect(cancel?.textContent).toContain("useAnotherAccount");
    // The login page it lands on opens in the language this page was read in.
    expect(
      cancel?.querySelector<HTMLInputElement>('input[type="hidden"][name="locale"]')?.value,
    ).toBe("fi");
  });

  it("posts the page the sign-in set out for with the way out, when there is one", () => {
    const hidden = (view: ReturnType<typeof render>) =>
      view.container.querySelector<HTMLInputElement>(
        `form[action="${CANCEL_ACTION}"] input[type="hidden"][name="redirect"]`,
      );

    expect(hidden(renderForm("parent").view)).toBeNull();
    expect(
      hidden(renderForm("parent", { redirect: "/fi/gedu/clubs/abc-123" }).view)?.value,
    ).toBe("/fi/gedu/clubs/abc-123");
  });

  it("refuses the parent submit without the terms tick, and posts nothing", async () => {
    const { view, submit, submitButton } = renderForm("parent");

    await submit();

    expect(mockFetch).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain("register.termsRequired");
    expect(submitButton().disabled).toBe(false);
  });

  it("posts the parent's answers as a parent sign-up and navigates in full", async () => {
    const { submitButton } = await submitParent();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe("/api/auth/sign-up");
    const { eventId, ...answers } = sentBody();
    expect(answers).toEqual({
      as: "parent",
      firstName: "Marja",
      lastName: "Virtanen",
      locale: "fi",
      marketingConsent: false,
      acceptedTerms: true,
    });
    // The route's lead and the browser's `sign_up` go out under one id, so
    // each platform counts the account once.
    expect(eventId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(mockPushGtmEvent.mock.calls).toEqual([
      [
        {
          event: "sign_up",
          event_id: eventId,
          ecommerce: null,
          page_path: AUTH_STEP_PAGES.register,
        },
      ],
    ]);
    expect(mockCompleteSignIn).toHaveBeenCalledWith("customer");
    // The document is unloading: the button stays busy.
    expect(submitButton().disabled).toBe(true);
  });

  it("posts the Gedu variant as a Gedu sign-up, with no terms to tick", async () => {
    const { view, submit } = renderForm("gedu");

    expect(
      view.container.querySelectorAll('input[type="checkbox"]'),
    ).toHaveLength(0);

    pickFinnish(view);
    await submit();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe("/api/auth/sign-up");
    expect(sentBody()).toMatchObject({
      as: "gedu",
      firstName: "Marja",
      lastName: "Virtanen",
      locale: "fi",
      spokenLanguages: ["fi"],
      locationIds: [],
    });
    expect(mockPushGtmEvent).not.toHaveBeenCalled();
    expect(mockCompleteSignIn).toHaveBeenCalledWith("gedu");
  });

  // A Gedu is offered substitutions only in a language they speak, so the
  // form refuses none, before anything is sent and leaving it usable.
  it("refuses the Gedu submit with no spoken language, and posts nothing", async () => {
    const { view, submit, submitButton } = renderForm("gedu");

    await submit();

    expect(mockFetch).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain(
      "registerGedu.spokenLanguagesRequired",
    );
    expect(submitButton().disabled).toBe(false);
  });

  it.each(["parent", "gedu"] as const)(
    "hands the %s variant's navigation the page it came from",
    async (variant) => {
      const { view, submit } = renderForm(variant, {
        redirect: "/fi/kauppa/abc-123",
      });
      if (variant === "parent") tickTerms(view);
      else pickFinnish(view);

      await submit();

      expect(mockUseAuthRedirect).toHaveBeenLastCalledWith("/fi/kauppa/abc-123");
      expect(mockCompleteSignIn).toHaveBeenCalledTimes(1);
    },
  );

  describe("a refusal", () => {
    it.each([
      ["SIGN_UP_EXPIRED", 401, "sign_up_expired"],
      ["SIGN_UP_RETRY", 401, "sign_up_retry"],
    ])("%s sends the person to login to start again", async (code, status, error) => {
      refusedWith(status, code);

      const { submitButton } = await submitParent();

      // In the page's own language: a reader mid-sign-up has no stored one.
      expect(window.location.href).toBe(
        `${localizeInternalPath(AUTH_STEP_PAGES.login, "fi")}?error=${error}`,
      );
      // Still busy: the document is about to unload.
      expect(submitButton().disabled).toBe(true);
      expect(mockCompleteSignIn).not.toHaveBeenCalled();
      expect(mockPushGtmEvent).not.toHaveBeenCalled();
    });

    it("carries the page the sign-in set out for to login", async () => {
      refusedWith(401, "SIGN_UP_EXPIRED");
      const { view, submit } = renderForm("parent", {
        redirect: "/fi/gedu/clubs/abc-123?groupId=g",
      });
      tickTerms(view);

      await submit();

      const login = new URL(window.location.href, "http://localhost");
      expect(login.pathname).toBe(localizeInternalPath(AUTH_STEP_PAGES.login, "fi"));
      expect(login.searchParams.get("error")).toBe("sign_up_expired");
      expect(login.searchParams.get("redirect")).toBe("/fi/gedu/clubs/abc-123?groupId=g");
    });

    it("links to a login that carries the page the sign-in set out for", async () => {
      refusedWith(409, "ACCOUNT_EXISTS");
      const { view, submit } = renderForm("parent", { redirect: "/fi/parent/billing" });
      tickTerms(view);

      await submit();

      const link = [...view.container.querySelectorAll("a")].find(
        (anchor) => anchor.textContent === "alreadyExists",
      );
      expect(link?.getAttribute("href")).toBe(
        `${AUTH_STEP_PAGES.login}?redirect=${encodeURIComponent("/fi/parent/billing")}`,
      );
    });

    it.each([
      ["ACCOUNT_EXISTS", 409, "alreadyExists"],
      ["ACCOUNT_CREATED_SIGN_IN_FAILED", 500, "signInFailed"],
    ])(
      "%s says the account is there, links to login and keeps the button disabled",
      async (code, status, key) => {
        refusedWith(status, code);

        const { view, submitButton } = await submitParent();

        const link = [...view.container.querySelectorAll("a")].find(
          (anchor) => anchor.textContent === key,
        );
        expect(link?.getAttribute("href")).toBe(AUTH_STEP_PAGES.login);
        // Sending again would be refused: the account exists.
        expect(submitButton().disabled).toBe(true);
        expect(window.location.href).toBe("http://localhost/");
        expect(mockCompleteSignIn).not.toHaveBeenCalled();
      },
    );

    it("of any other kind re-enables and shows the translated try-again line, never the route's English", async () => {
      refusedWith(500);

      const { view, submitButton } = await submitParent();

      expect(view.container.textContent).toContain("failed");
      expect(view.container.textContent).not.toContain("Refused in English");
      expect(submitButton().disabled).toBe(false);
      expect(mockCompleteSignIn).not.toHaveBeenCalled();
      expectLogged("error", "[provider-sign-up-form] sign-up refused: 500 Refused in English");
    });
  });

  function findSwitchLink(view: ReturnType<typeof render>) {
    return [...view.container.querySelectorAll("a")].find((anchor) =>
      anchor.textContent.startsWith("switchTo"),
    );
  }

  it("gives the parent form no way to the Gedu one", () => {
    // A Gedu registers from the Gedu registration page. Someone on the parent
    // form started anywhere else, and the parent form is where they belong.
    const { view } = renderForm("parent");

    expect(findSwitchLink(view)).toBeUndefined();
  });

  it("offers the Gedu form a way to the parent one, asked for outright", () => {
    // A bare address shows the form the sign-in asked for, which is the Gedu one.
    const { view } = renderForm("gedu");

    const link = findSwitchLink(view);
    if (!link) throw new Error("no switch link");
    const url = new URL(link.getAttribute("href") ?? "", "https://internal.invalid");
    expect(link.textContent).toBe("switchToParent");
    expect(url.pathname).toBe(AUTH_STEP_PAGES.signUp);
    expect(url.searchParams.get("as")).toBe("parent");
  });
});
