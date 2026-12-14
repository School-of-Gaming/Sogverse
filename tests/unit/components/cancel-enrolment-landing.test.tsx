import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enParent from "@/../messages/en/parent.json";
import enFamily from "@/../messages/en/family.json";
import enCommon from "@/../messages/en/common.json";
import enPin from "@/../messages/en/pin.json";
import { CancelEnrolmentLanding } from "@/components/cancel-enrolment/cancel-enrolment-landing";
import type { CancelLinkState } from "@/lib/cancel-enrolment-link.server";
import type { CancelEnrollmentResponse } from "@/services/enrollments/enrollments.contracts";
import type { FamilyMember } from "@/services/family/family.contracts";

/**
 * The emailed cancel link's page, in each state the server can hand it.
 *
 *  1. **A cancellable place is the shared cancel form**, on the page's own
 *     heading and button row: it sends the cancel for this enrollment, turns
 *     into its confirmation, and leaves for My SOG from either way out. A seat
 *     that changed under the page asks the server again.
 *  2. **Every place with nothing to cancel says so** in one card with one way
 *     on, to My SOG — a monthly place already set to stop with its end date.
 *  3. **A child's session is asked for the parent**, through the gate every
 *     switch from a child's session pays, and comes back to this page.
 */

const mockPush = vi.fn();
const mockRefresh = vi.fn();
vi.mock("@/i18n/navigation", async () => {
  const { createElement } = await import("react");
  return {
    Link: ({ href, ...props }: { href: string } & Record<string, unknown>) =>
      createElement("a", { ...props, href }),
    useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
  };
});

vi.mock("@/providers", () => ({ useTimezone: () => "Europe/Helsinki" }));

const mockCancel = vi.fn<(input: object) => Promise<CancelEnrollmentResponse>>();
vi.mock("@/services/enrollments/enrollments.queries", () => ({
  useCancelEnrollment: () => ({ mutateAsync: mockCancel }),
}));

const mockCommitSwitch = vi.fn();
vi.mock("@/services/family/switch-account", () => ({
  commitAccountSwitch: (...args: unknown[]) => mockCommitSwitch(...args),
}));

const messages = { parent: enParent, family: enFamily, common: enCommon, pin: enPin };
const FORM = enParent.cancelEnrolment;
const PAGE = FORM.page;

const ENROLLMENT_ID = "c27f4e90-1b3d-4a5e-8f6a-2d9c0b1e3f47";
const PARENT: FamilyMember = {
  id: "0f3a9c52-6d1e-4b8a-9e27-5c4d1b8f0a63",
  role: "customer",
  first_name: "Kaisa",
  sign_in: null,
};

/** The English string with its placeholders filled, as the reader sees it. */
function fill(template: string, values: Record<string, string>) {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, value),
    template,
  );
}

function renderPage(state: CancelLinkState) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CancelEnrolmentLanding enrollmentId={ENROLLMENT_ID} state={state} />
    </NextIntlClientProvider>,
  );
}

const FREE_PLACE: CancelLinkState = {
  kind: "cancel",
  place: {
    cancelCase: { kind: "free" },
    productName: "Minecraft Club",
    gamerFirstName: "Aino",
    hasOnlinePart: true,
  },
};

function heading() {
  return screen.getByRole("heading", { level: 1 }).textContent;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("a place to cancel", () => {
  const names = { child: "Aino", product: "Minecraft Club" };

  it("is the cancel form, under the page's own heading", () => {
    renderPage(FREE_PLACE);

    expect(heading()).toBe(fill(FORM.free.title, names));
    expect(screen.getByText(fill(FORM.free.body, names))).toBeTruthy();
    expect(screen.getByLabelText(FORM.reason.label)).toBeTruthy();
    // The house order: the negative first in the DOM, the affirmative last.
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      FORM.free.dismiss,
      FORM.free.confirm,
    ]);
  });

  it("cancels this enrollment, confirms, and goes to My SOG", async () => {
    mockCancel.mockResolvedValue({ kind: "ended" });
    renderPage(FREE_PLACE);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: FORM.free.confirm }));
    });

    expect(mockCancel).toHaveBeenCalledWith({ enrollmentId: ENROLLMENT_ID });
    expect(heading()).toBe(fill(FORM.done.place.title, names));
    // The confirmation's one button takes the focus the form's buttons held.
    const ok = screen.getByRole("button", { name: FORM.done.close });
    expect(document.activeElement).toBe(ok);

    fireEvent.click(ok);
    expect(mockPush).toHaveBeenCalledWith("/parent");
  });

  it("goes to My SOG when the parent keeps the place", () => {
    renderPage(FREE_PLACE);
    fireEvent.click(screen.getByRole("button", { name: FORM.free.dismiss }));
    expect(mockPush).toHaveBeenCalledWith("/parent");
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it("asks the server again when the place changed under the page", async () => {
    mockCancel.mockResolvedValue({ kind: "not_active" });
    renderPage(FREE_PLACE);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: FORM.free.confirm }));
    });

    expect(mockRefresh).toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("nothing to cancel", () => {
  it("says when a monthly place already set to stop ends, in the reader's zone", () => {
    renderPage({
      kind: "endsOn",
      // Midnight UTC is 02:00 in Helsinki, still the first of March.
      accessUntil: new Date("2026-03-01T00:00:00.000Z"),
      productName: "Minecraft Club",
      gamerFirstName: "Aino",
    });

    expect(heading()).toBe(fill(PAGE.endsOn.title, { child: "Aino", date: "1 March 2026" }));
    expect(screen.getByText(fill(PAGE.endsOn.body, { product: "Minecraft Club" }))).toBeTruthy();
    expect(screen.getByRole("link", { name: PAGE.toMySog }).getAttribute("href")).toBe("/parent");
  });

  it("speaks to the reader about their own place", () => {
    renderPage({
      kind: "endsOn",
      accessUntil: new Date("2026-03-01T00:00:00.000Z"),
      productName: "Book Club",
      gamerFirstName: null,
    });
    expect(heading()).toBe(fill(PAGE.endsOn.titleSelf, { date: "1 March 2026" }));
  });

  it("says a place that is over can no longer be cancelled", () => {
    renderPage({ kind: "over", productName: "Minecraft Club", gamerFirstName: "Aino" });

    expect(heading()).toBe(PAGE.over.title);
    expect(
      screen.getByText(fill(PAGE.over.body, { child: "Aino", product: "Minecraft Club" })),
    ).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getByRole("link", { name: PAGE.toMySog })).toBeTruthy();
  });

  it("says the same thing for every id it cannot show", () => {
    renderPage({ kind: "unavailable" });

    expect(heading()).toBe(PAGE.unavailable.title);
    expect(screen.getByText(PAGE.unavailable.body)).toBeTruthy();
    expect(screen.getByRole("link", { name: PAGE.toMySog })).toBeTruthy();
  });
});

describe("a child's session", () => {
  const here = `/cancel/${ENROLLMENT_ID}`;
  const names = { parent: "Kaisa" };

  it("asks for the parent's PIN, and switches back to this page", async () => {
    mockCommitSwitch.mockReturnValue(new Promise(() => {}));
    renderPage({ kind: "switchToParent", parent: PARENT, viewerFirstName: "Aino", gate: "pin" });

    expect(heading()).toBe(fill(PAGE.switchToParent.title, names));
    expect(screen.getByText(fill(PAGE.switchToParent.bodyPin, names))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: fill(PAGE.switchToParent.action, names) }));
    expect(screen.getByText(enFamily.switchGate.pinTitle)).toBeTruthy();

    for (const digit of "1234") {
      fireEvent.click(screen.getByRole("button", { name: digit }));
    }
    await act(async () => {});

    expect(mockCommitSwitch).toHaveBeenCalledWith(PARENT, { pin: "1234", redirectUrl: here });
  });

  it("asks a child who signed in themselves to sign out, and to sign back in to this page", () => {
    renderPage({
      kind: "switchToParent",
      parent: PARENT,
      viewerFirstName: "Aino",
      gate: "signOut",
    });

    expect(screen.getByText(fill(PAGE.switchToParent.bodySignOut, names))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: fill(PAGE.switchToParent.action, names) }));

    const next = document.querySelector<HTMLInputElement>(
      'form[action="/api/auth/signout"] input[name="next"]',
    );
    expect(next?.value).toBe(`/login?redirect=${encodeURIComponent(here)}`);
    expect(mockCommitSwitch).not.toHaveBeenCalled();
  });
});
