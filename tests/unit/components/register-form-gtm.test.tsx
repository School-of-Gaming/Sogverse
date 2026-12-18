import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { mockSupabaseClient } from "../../setup";

/**
 * **When a registration counts as a sign-up.**
 *
 * What the event means is the whole of it: an account exists and nothing has
 * been signed up *for*. So it is pushed on the one outcome where that is true —
 * the route answered yes — and on none of the refusals, where no account was
 * created for anything to be reported about.
 *
 * The moment matters as much as the outcome. The push goes out before the
 * sign-in that follows it, which puts a full network round trip between the
 * event and the navigation that unloads the document. Reversing the two would
 * leave a tag racing the unload for no gain, and the account exists either way
 * — which is why a *failed* sign-in does not retract the report.
 *
 * **This is the parent door, and it is the only registration that reports
 * anything.** A gedu registration is an application to work with us rather than
 * a family signing up for a thing, so it is not a conversion: its form posts to
 * its own route, that route reports nothing on the server side, and the form
 * pushes nothing here. There is no event to assert on, which is the point — if
 * the push ever appears on that form, it was copied across from this one.
 *
 * As everywhere else, the transport is not the subject: whether the gate is
 * open is `useAdEventPush`'s decision and has its own coverage.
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

vi.mock("@/hooks/use-auth-redirect", () => ({
  useAuthRedirect: () => ({
    status: null,
    completeSignIn: vi.fn(),
  }),
}));

// The picker browses the locations table; nothing here needs a value from it.
vi.mock("@/components/locations/home-location-field", () => ({
  HomeLocationField: () => <div data-testid="home-location" />,
}));

const pushed = vi.hoisted(() => vi.fn());
const gate = vi.hoisted(() => ({ isOpen: true }));
vi.mock("@/components/consent/google-tag-manager", () => ({
  useAdEventPush: () => ({
    isOpen: gate.isOpen,
    push: (event: unknown) => pushed(event),
  }),
}));

// Which product a redirect names is that helper's own subject; here it is only
// asked, and answers with whatever the case sets.
const signUpProduct = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gtm-sign-up", () => ({
  gtmSignUpProduct: (redirect: unknown) => signUpProduct(redirect),
}));

import { RegisterForm } from "@/components/auth/register-form";
import { NO_COUNTRY_PHONE_FIELD } from "../../mocks/phone-field";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";
import { expectLogged } from "../../helpers/console";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The id the form sent the route with. */
function sentEventId(): unknown {
  const [, init] = mockFetch.mock.calls[0];
  return JSON.parse(String(init.body)).eventId;
}

const mockFetch = vi.fn();

/** A rendered form with every required answer already given. */
function renderForm({ acceptTerms = true }: { acceptTerms?: boolean } = {}) {
  const view = render(<RegisterForm resolvedTarget={null} phoneField={NO_COUNTRY_PHONE_FIELD} />);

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

  // The required acknowledgement is the first of the two boxes — the same
  // by-position lookup the sibling suite uses, because `CheckboxRow` generates
  // its own ids.
  const termsBox = () =>
    view.container.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    )[0];

  if (acceptTerms) fireEvent.click(termsBox());

  return {
    ...view,
    fill,
    // Async, because the handler awaits the route and then the sign-in.
    submit: () =>
      act(async () => {
        fireEvent.submit(form);
      }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue(
    new Response(JSON.stringify({ userId: "u1" }), { status: 200 }),
  );
  mockSupabaseClient.auth.signInWithPassword.mockResolvedValue({ error: null });
  signUpProduct.mockResolvedValue(null);
  gate.isOpen = true;
});

describe("a parent account that now exists", () => {
  it("pushes sign_up under the id the route was sent, naming no product", async () => {
    const form = renderForm();

    await form.submit();

    // Nothing has been signed up *for*, and this sign-up started from no
    // product page, so the event names none — and no price or outcome. Its id
    // is the one the route's lead went out under, so each platform counts the
    // account once.
    const eventId = sentEventId();
    expect(eventId).toMatch(UUID);
    expect(pushed.mock.calls).toEqual([
      [
        {
          event: "sign_up",
          event_id: eventId,
          ecommerce: null,
          page_path: AUTH_STEP_PAGES.register,
        },
      ],
    ]);
  });

  it("names the product the sign-up started from when there is one", async () => {
    const product = {
      items: [
        {
          item_id: "8f0c1c55-6b0e-4a43-9d1a-2f4b8c7e9a10",
          item_name: "Roblox Studio Club",
          item_category: "roblox_studio",
          quantity: 1,
        },
      ],
    };
    signUpProduct.mockResolvedValue(product);
    const form = renderForm();

    await form.submit();

    expect(pushed.mock.calls[0][0]).toMatchObject({
      event: "sign_up",
      ecommerce: product,
    });
  });

  // A read for a push nothing would take is skipped.
  it("reads no product while the advertising gate is shut", async () => {
    gate.isOpen = false;
    const form = renderForm();

    await form.submit();

    expect(signUpProduct).not.toHaveBeenCalled();
    expect(pushed.mock.calls[0][0]).toMatchObject({ ecommerce: null });
  });

  it("sends a fresh id with every attempt", async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "nope" }), { status: 400 }),
    );
    const form = renderForm();

    await form.submit();
    expectLogged("error", "[register-form] registration refused: 400 nope");
    await form.submit();

    const ids = mockFetch.mock.calls.map(
      ([, init]) => JSON.parse(String(init.body)).eventId,
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("pushes before the sign-in, not after it", async () => {
    const form = renderForm();

    await form.submit();

    // The sign-in is a full network round trip, and the navigation that unloads
    // the document is behind it. Pushing first is what buys a tag that headroom.
    expect(pushed.mock.invocationCallOrder[0]).toBeLessThan(
      mockSupabaseClient.auth.signInWithPassword.mock.invocationCallOrder[0],
    );
  });

  it("still reports the account when the sign-in that follows fails", async () => {
    mockSupabaseClient.auth.signInWithPassword.mockResolvedValue({
      error: { message: "Invalid login credentials" },
    });
    const form = renderForm();

    await form.submit();

    // The account was created; the parent merely has not got into it yet. A
    // report retracted here would undercount every registration whose sign-in
    // hiccupped, and the event does not claim a session.
    expect(pushed).toHaveBeenCalledTimes(1);
    expectLogged(
      "error",
      "[register-form] sign-in after registration failed: { message: 'Invalid login credentials' }",
    );
  });
});

describe("a registration that never happened", () => {
  it("reports nothing when the route refuses", async () => {
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "That email is already registered." }), {
        status: 409,
      }),
    );
    const form = renderForm();

    await form.submit();

    expect(pushed).not.toHaveBeenCalled();
  });

  it("reports nothing when the form refuses before it asks", async () => {
    const form = renderForm({ acceptTerms: false });

    await form.submit();

    expect(mockFetch).not.toHaveBeenCalled();
    expect(pushed).not.toHaveBeenCalled();
  });
});
