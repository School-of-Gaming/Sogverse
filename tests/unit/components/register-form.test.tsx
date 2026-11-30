import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { mockSupabaseClient } from "../../setup";

/**
 * Parent registration moved off `supabase.auth.signUp` and onto a server route,
 * because only the server can mint the verification token and send the welcome
 * mail. This file pins what that move must not have cost, and the three things
 * it added.
 *
 * What must not have changed:
 *  - the button is busy from the click all the way to the navigation, and comes
 *    back only on the outcomes where the parent has to try again;
 *  - success is a FULL-PAGE navigation, because the browser Supabase client
 *    seeds its session from cookies at construction and only a document unload
 *    rebuilds it (`src/CLAUDE.md`, auth state);
 *  - a registration that fails leaves the form usable and says why.
 *
 * What is new:
 *  - the request carries the optional home location and the UI locale, which
 *    used to be a second client write and nothing at all respectively;
 *  - a 409 is the "you already have an account" case, and it gets the
 *    translated message rather than whatever the server wrote;
 *  - a 400 carrying the weak-password code is the other refusal the parent can
 *    act on, and it too gets its own translated message — the generic one tells
 *    them to go and sign in, which is wrong when no account exists;
 *  - the optional marketing box, which starts unticked and whose answer travels
 *    in the same body as an explicit boolean either way;
 *  - the required acknowledgement above it — parent or legal guardian, and the
 *    terms — which is the only control on this form that can refuse a submit.
 *
 * The translations are stubbed to echo the key, so the assertions are about
 * which key the form reaches for, not about wording in `messages/`.
 */

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string) => key;
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "fi",
}));

const mockFreezeUntilNavigation = vi.fn();
const mockUnfreezeAuthState = vi.fn();
vi.mock("@/providers", () => ({
  useAuth: () => ({
    freezeUntilNavigation: mockFreezeUntilNavigation,
    unfreezeAuthState: mockUnfreezeAuthState,
  }),
}));

// The navigation itself is the hook's job and jsdom cannot perform it; what
// this file is about is that the form asks for it, once, with the right
// fallback.
const mockNavigateAfterAuth = vi.fn();
vi.mock("@/hooks/use-auth-redirect", () => ({
  useAuthRedirect: (redirect: string | null) => ({
    redirect,
    safeRedirect: redirect,
    status: null,
    navigateAfterAuth: (...args: unknown[]) => mockNavigateAfterAuth(...args),
  }),
}));

// A shut ad gate: what the form pushes once it is open is the sibling GTM
// suite's subject.
vi.mock("@/components/consent/google-tag-manager", () => ({
  useAdEventPush: () => ({ isOpen: false, push: () => {} }),
}));

// The picker browses the locations table; the form only needs a value from it.
vi.mock("@/components/locations/home-location-field", () => ({
  HomeLocationField: () => <div data-testid="home-location" />,
}));

import { RegisterForm } from "@/components/auth/register-form";
import { NO_COUNTRY_PHONE_FIELD } from "../../mocks/phone-field";
import { ROUTES } from "@/lib/constants/routes";

const mockFetch = vi.fn();

/**
 * A rendered form with every required field already answered — the text fields
 * and, by default, the required acknowledgement, which is as much a required
 * answer as the email is. A case that is *about* the unticked state opts out
 * with `{ acceptTerms: false }` rather than every other case restating a tick
 * it is not about.
 */
function renderForm({ acceptTerms = true }: { acceptTerms?: boolean } = {}) {
  const view = render(<RegisterForm redirect={null} phoneField={NO_COUNTRY_PHONE_FIELD} />);

  function fill(id: string, value: string) {
    const input = view.container.querySelector<HTMLInputElement>(`#${id}`);
    if (!input) throw new Error(`no field #${id}`);
    fireEvent.change(input, { target: { value } });
  }

  fill("firstName", "Marja");
  fill("lastName", "Virtanen");
  fill("email", "parent@example.test");
  fill("password", "a-long-enough-password");
  fill("confirmPassword", "a-long-enough-password");

  const form = view.container.querySelector("form");
  if (!form) throw new Error("no form");

  // Two checkboxes, both rendered by the shared `CheckboxRow`, which generates
  // its own ids — so they are found by position rather than by a literal id the
  // form no longer chooses. **The order is the assertion**: the required
  // acknowledgement is first because it sits directly above the optional
  // marketing row, and a change that swapped them would put the box that gates
  // the form below the one that does not.
  function boxes() {
    const found = view.container.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    if (found.length !== 2) {
      throw new Error(`expected 2 checkboxes, found ${found.length}`);
    }
    return found;
  }
  const termsBox = () => boxes()[0];
  const marketingBox = () => boxes()[1];

  if (acceptTerms) fireEvent.click(termsBox());

  return {
    ...view,
    fill,
    termsBox,
    marketingBox,
    // Async, because the handler awaits the route and then the sign-in: the
    // state updates that follow both land after the event has been dispatched.
    submit: () =>
      act(async () => {
        fireEvent.submit(form);
      }),
    button: () =>
      view.container.querySelector<HTMLButtonElement>('button[type="submit"]')!,
  };
}

/** The JSON body the form POSTed. */
function postedBody(): Record<string, unknown> {
  return JSON.parse(mockFetch.mock.calls[0][1].body);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue(
    new Response(JSON.stringify({ userId: "u1" }), { status: 200 }),
  );
  mockSupabaseClient.auth.signInWithPassword.mockResolvedValue({ error: null });
});

describe("RegisterForm", () => {
  it("registers through the route, not through the browser signUp", async () => {
    const form = renderForm();

    await form.submit();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe("/api/auth/register");
    // The old path. It cannot mint a verification token or send mail, which is
    // the whole reason this moved.
    expect(mockSupabaseClient.auth.signUp).not.toHaveBeenCalled();
  });

  it("sends the names and the UI locale, and no attribution", async () => {
    const form = renderForm();

    await form.submit();

    expect(postedBody()).toMatchObject({
      email: "parent@example.test",
      firstName: "Marja",
      lastName: "Virtanen",
      // The profile has no stored preference yet — it is created by this very
      // request — so the locale the form is being read in is the best answer
      // anyone has for the welcome mail.
      locale: "fi",
    });
    expect(postedBody()).not.toHaveProperty("utm");
  });

  it("omits the home location when none was picked", async () => {
    const form = renderForm();

    await form.submit();

    expect(postedBody()).not.toHaveProperty("homeLocationId");
  });

  // -- The optional phone number --

  it("sends the phone as E.164 when one was typed", async () => {
    const form = renderForm();
    form.fill("phone", "+358401234567");

    await form.submit();

    expect(postedBody()).toMatchObject({ phone: "+358401234567" });
  });

  it("omits the phone when none was typed", async () => {
    const form = renderForm();

    await form.submit();

    expect(postedBody()).not.toHaveProperty("phone");
  });

  it("refuses locally, and posts nothing, when the phone is not a valid number", async () => {
    const form = renderForm();
    form.fill("phone", "+3584");

    await form.submit();

    expect(mockFetch).not.toHaveBeenCalled();
    expect(form.container.textContent).toContain("invalidPhone");
    expect(form.button().disabled).toBe(false);
  });

  // -- The required acknowledgement --
  //
  // One box, two obligations: the registrant says they are the parent or legal
  // guardian, and agrees to the terms the account is opened under. It is the
  // only thing on this form that refuses a submit outright, which is why the
  // cases below pin the refusal as hard as the success.

  it("starts with the acknowledgement unticked", () => {
    const form = renderForm({ acceptTerms: false });

    // A declaration we ticked for them is a declaration nobody made.
    expect(form.termsBox().checked).toBe(false);
  });

  it("refuses locally, and posts nothing, when the acknowledgement is missing", async () => {
    const form = renderForm({ acceptTerms: false });

    await form.submit();

    // Nothing reached the route, so no account exists that we cannot say was
    // opened on any terms.
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockSupabaseClient.auth.signInWithPassword).not.toHaveBeenCalled();
    // `CheckboxRow` takes no `required`, so the refusal is the form's own — the
    // same mechanism, and the same translated Alert, the password-mismatch case
    // below uses.
    expect(form.container.textContent).toContain("register.termsRequired");
    expect(form.button().disabled).toBe(false);
  });

  it("sends the acknowledgement when the box is ticked", async () => {
    const form = renderForm();

    await form.submit();

    // Always the literal `true`: the submit returns before the fetch unless the
    // box is ticked, and the route's schema takes nothing else.
    expect(postedBody().acceptedTerms).toBe(true);
  });

  it("leaves the acknowledgement disabled through the navigation", async () => {
    const form = renderForm();

    await form.submit();

    expect(form.termsBox().disabled).toBe(true);
  });

  // -- The optional marketing box --

  it("starts with the marketing box unticked", () => {
    const form = renderForm();

    // An opt-in that arrives pre-ticked is not an opt-in.
    expect(form.marketingBox().checked).toBe(false);
  });

  it("sends the opt-in when the parent ticks the box", async () => {
    const form = renderForm();
    fireEvent.click(form.marketingBox());

    await form.submit();

    expect(postedBody().marketingConsent).toBe(true);
  });

  // The schema takes the field as optional so a client that predates the box
  // can still register — but this form always has an answer, and an untouched
  // box is a decline the parent made rather than a question nobody asked. So
  // the key is present on every request this form makes, and the route's
  // absent-means-false reading is never exercised from here.
  it("always sends an explicit boolean, false when the box was left alone", async () => {
    const form = renderForm();

    await form.submit();

    expect(postedBody()).toHaveProperty("marketingConsent");
    expect(postedBody().marketingConsent).toBe(false);
  });

  // Disabled from the loading flag like every other control on the form, so a
  // parent cannot change their answer between the POST and the navigation it
  // leads to. The success path leaves the flag set — the document is unloading
  // — which is the frame this reads.
  it("leaves the marketing box disabled through the navigation", async () => {
    const form = renderForm();

    await form.submit();

    expect(form.marketingBox().disabled).toBe(true);
  });

  it("signs in and hands the navigation its fallback on success", async () => {
    const form = renderForm();

    await form.submit();

    // Frozen before the sign-in, because Supabase fires SIGNED_IN synchronously
    // inside the call — freezing afterwards would be too late to stop the
    // header flashing signed-in chrome.
    expect(mockFreezeUntilNavigation).toHaveBeenCalledTimes(1);
    expect(mockSupabaseClient.auth.signInWithPassword).toHaveBeenCalledWith({
      email: "parent@example.test",
      password: "a-long-enough-password",
    });
    expect(mockNavigateAfterAuth).toHaveBeenCalledWith(ROUTES.selectProfile);
  });

  it("leaves the button busy through the navigation", async () => {
    const form = renderForm();

    await form.submit();

    // The document is unloading; re-enabling here is what lets a fast parent
    // register twice.
    expect(form.button().disabled).toBe(true);
  });

  it("shows the translated already-registered message on a 409", async () => {
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "That email is already registered." }), {
        status: 409,
      }),
    );
    const form = renderForm();

    await form.submit();

    // The status is what the form keys on — not the server's sentence, which is
    // in no particular language.
    expect(form.container.textContent).toContain("register.accountExists");
    expect(form.button().disabled).toBe(false);
    expect(mockSupabaseClient.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  // The status is a plain 400 — nothing is conflicting — so the code is the
  // only thing separating this from the generic refusal, whose sentence would
  // send the parent looking for a sign-in they never made.
  it("shows the translated weak-password message when the route sends that code", async () => {
    mockFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "That password was refused as too weak.",
          code: "WEAK_PASSWORD",
        }),
        { status: 400 },
      ),
    );
    const form = renderForm();

    await form.submit();

    expect(form.container.textContent).toContain("register.weakPassword");
    expect(form.container.textContent).not.toContain("refused as too weak");
    expect(form.button().disabled).toBe(false);
    expect(mockSupabaseClient.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  // The route's `error` is English written for a log; a refusal nobody
  // predicted gets the generic translated line, and the English goes to the
  // console.
  it("shows the translated generic message on any other refusal, never the route's", async () => {
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "That email could not be registered." }), {
        status: 400,
      }),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const form = renderForm();

    await form.submit();

    expect(form.container.textContent).toContain("register.failed");
    expect(form.container.textContent).not.toContain("could not be registered");
    expect(form.button().disabled).toBe(false);
    consoleError.mockRestore();
  });

  it("re-enables and unfreezes when the sign-in that follows fails", async () => {
    mockSupabaseClient.auth.signInWithPassword.mockResolvedValue({
      error: { message: "Invalid login credentials" },
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const form = renderForm();

    await form.submit();

    expect(form.container.textContent).toContain("signInAfterRegisterFailed");
    expect(form.container.textContent).not.toContain("Invalid login credentials");
    consoleError.mockRestore();
    expect(mockUnfreezeAuthState).toHaveBeenCalled();
    expect(form.button().disabled).toBe(false);
    expect(mockNavigateAfterAuth).not.toHaveBeenCalled();
  });

  it("refuses locally, and posts nothing, when the passwords disagree", async () => {
    const form = renderForm();
    form.fill("confirmPassword", "something-else");

    await form.submit();

    expect(mockFetch).not.toHaveBeenCalled();
    expect(form.container.textContent).toContain("resetPassword.passwordsDoNotMatch");
    expect(form.button().disabled).toBe(false);
  });
});

describe("the parent register page's Google button", () => {
  // The parent-account alert is read first, because it is context for either
  // path; the Google button comes directly after it and before any field, then
  // the "or" divider, then the fields, then the submit at the bottom.
  it("sits under the parent-account alert, above the divider, the fields and the submit", () => {
    const view = render(<RegisterForm redirect={null} phoneField={NO_COUNTRY_PHONE_FIELD} />);

    const alert = view.getByText("register.parentAccountAlertTitle");
    const google = view.getByRole("button", { name: "continue" });
    const divider = view.getByText("or");
    const firstName = view.container.querySelector("#firstName");
    if (!firstName) throw new Error("no first name field");
    const submit = view.container.querySelector('button[type="submit"]');
    if (!submit) throw new Error("no submit");

    const precedes = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(precedes(alert, google)).toBe(true);
    expect(precedes(google, divider)).toBe(true);
    expect(precedes(divider, firstName)).toBe(true);
    expect(precedes(firstName, submit)).toBe(true);
  });

  // The round trip through Google unloads the tab holding the visit's
  // attribution in memory, so it travels on the finish page's address — the
  // parent variant, so no `as`.
  it("sends the finish page, carrying the visit's attribution, as next", async () => {
    vi.mocked(mockSupabaseClient.auth.signInWithOAuth).mockResolvedValue({
      data: { provider: "google", url: "https://accounts.google.test" },
      error: null,
    });
    const view = render(<RegisterForm redirect={null} phoneField={NO_COUNTRY_PHONE_FIELD} />);
    const button = [...view.container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent.includes("continue"),
    );
    if (!button) throw new Error("no Google button");

    await act(async () => {
      fireEvent.click(button);
    });

    const [args] = vi.mocked(mockSupabaseClient.auth.signInWithOAuth).mock
      .calls[0];
    const next = new URL(args.options?.redirectTo ?? "").searchParams.get("next");
    if (!next) throw new Error("no next");
    const nextUrl = new URL(next, "https://internal.invalid");
    expect(nextUrl.pathname).toBe(ROUTES.completeRegistration);
    expect(nextUrl.searchParams.has("as")).toBe(false);
    expect(nextUrl.searchParams.has("redirect")).toBe(false);
  });

  // A parent who came from a product lands back on it once registered, so
  // the page's safe `?redirect=` rides the finish page's address too.
  it("carries the page's product-page redirect onto the finish page", async () => {
    vi.mocked(mockSupabaseClient.auth.signInWithOAuth).mockResolvedValue({
      data: { provider: "google", url: "https://accounts.google.test" },
      error: null,
    });
    const view = render(<RegisterForm redirect="/fi/kauppa/abc-123" phoneField={NO_COUNTRY_PHONE_FIELD} />);
    const button = [...view.container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent.includes("continue"),
    );
    if (!button) throw new Error("no Google button");

    await act(async () => {
      fireEvent.click(button);
    });

    const [args] = vi.mocked(mockSupabaseClient.auth.signInWithOAuth).mock
      .calls[0];
    const next = new URL(args.options?.redirectTo ?? "").searchParams.get("next");
    if (!next) throw new Error("no next");
    const nextUrl = new URL(next, "https://internal.invalid");
    expect(nextUrl.pathname).toBe(ROUTES.completeRegistration);
    expect(nextUrl.searchParams.get("redirect")).toBe("/fi/kauppa/abc-123");
  });
});
