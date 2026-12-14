import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { EnrollmentCard } from "@/components/family/EnrollmentCard";
import { ParentDashboardPageBody } from "@/components/parent/parent-dashboard-page-body";
import {
  toFamilyEnrollments,
  type EnrollmentCancelCase,
  type FamilyEnrollmentSummary,
} from "@/components/family/enrollment-rollup";
import type { CancelEnrollmentResponse } from "@/services/enrollments/enrollments.contracts";
import type {
  MyEnrollmentRow,
  MyWaitlistRow,
} from "@/services/enrollments/enrollments.service";
import { INERT_HREF } from "@/lib/constants/routes";
import { hasVoiceRoom } from "@/lib/products/delivery-mode";
import type { DeliveryMode } from "@/types";

/**
 * Cancelling from the enrolment card: who meets the `⋯`, which of the four
 * forms its dialog opens in, what reaches the shell, and — on the same card —
 * which cards carry the "opens a page" chevron. The dialog is the page's, so
 * the cancel flows render the card inside the parent dashboard's body.
 *
 *  1. **The menu is the seat's own adult's.** Both adult arms draw it on a held
 *     seat, placed in a group or not, when the summary names a cancel case and
 *     the surface passed a cancel. A gamer's card, a finished run, a place in
 *     line and a summary with no case (a read that is not the seat's adult)
 *     draw none.
 *  2. **The form follows the seat's cancel case**, every form but a trial
 *     booking's asks why, from the reasons that fit a place that cost nothing
 *     or something and that can be joined online or not, and a subscription
 *     already set to stop gets a disabled "Already cancelled" row that opens
 *     nothing. A trial booked for a session still to come is a plain confirm.
 *  3. **Nothing is sent for a half left untouched**, and a purchase still
 *     being set up is answered in the dialog, which hands its buttons back.
 *     A place ended or a booking given up turns the dialog into its
 *     confirmation, which stays up through the refetch that takes the card's
 *     `⋯`, or the card, away.
 *  4. **The chevron is on exactly the cards that open a page.**
 *  5. **A seat booked for one date names that session in its schedule line**,
 *     where a club's states its weekly cadence, and so does a place in line
 *     waiting for one date. Finished, it ended on its date.
 */

// Keys echo, so an assertion names the copy the card reached for rather than
// the wording in messages/.
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string, values?: Record<string, unknown>) => {
      const full = namespace ? `${namespace}.${key}` : key;
      return values ? `${full}(${JSON.stringify(values)})` : full;
    };
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

const NOW = new Date("2026-02-11T12:00:00.000Z");
vi.mock("@/providers", () => ({
  useNow: () => NOW,
  useTimezone: () => "Europe/Helsinki",
  useAuth: () => ({ user: { id: "viewer", email: undefined } }),
}));

const SEAT_ID = "5d0e8f61-2b9a-4c1e-9f7d-3a6b8c2e4f10";
const ENROLLMENT_ID = "c27f4e90-1b3d-4a5e-8f6a-2d9c0b1e3f47";
const NS = "parent.cancelEnrolment";
/** The guide is dismissed, so the footer holds only the Join. */
const PREP_READY = new Set([SEAT_ID]);

function enrollment(
  overrides: Partial<FamilyEnrollmentSummary> = {},
): FamilyEnrollmentSummary {
  return {
    id: ENROLLMENT_ID,
    liveSeatId: SEAT_ID,
    productName: "Minecraft Club",
    productType: "consumer_club",
    topic: "esports",
    deliveryMode: "online",
    voiceRoom: { mode: "sogverse" },
    prepWindowEnd: null,
    nextSessionStart: new Date(NOW.getTime() + 3 * 86_400_000),
    nextSessionEnd: new Date(NOW.getTime() + 3 * 86_400_000 + 5_400_000),
    cancelledAhead: [],
    hasVoiceRoom: true,
    voiceHref: INERT_HREF,
    siteName: null,
    openHref: INERT_HREF,
    endDate: null,
    timezone: "Europe/Helsinki",
    seatEndedOn: null,
    waitlistPosition: null,
    seatOfferSentAt: null,
    seatOfferDeadline: null,
    awaiting: false,
    paymentProblem: false,
    paused: false,
    firstSessionBackAt: null,
    cancellation: null,
    cancelCase: { kind: "monthly" },
    scheduleLines: [],
    ...overrides,
  };
}

type Cancel = (feedback: object) => Promise<CancelEnrollmentResponse>;

const GAMER_ID = "4c66fc68-a0e9-42de-8245-563c7edf8314";

/**
 * The parent dashboard's body with one child holding these cards — the page
 * hosts the cancel dialog, so this is the smallest tree the whole flow runs in.
 */
function childPage(
  enrollments: readonly FamilyEnrollmentSummary[],
  cancel: Cancel | null,
) {
  return (
    <ParentDashboardPageBody
      gamers={[{ id: GAMER_ID, firstName: "Aino", enrollments }]}
      prepDismissed={PREP_READY}
      billingCard={null}
      helpForm={null}
      onCancelEnrolment={cancel === null ? undefined : (_, feedback) => cancel(feedback)}
    />
  );
}

/** The reader's own seat, on a page with no children. */
function selfPage(enrollments: readonly FamilyEnrollmentSummary[], cancel: Cancel) {
  return (
    <ParentDashboardPageBody
      gamers={[]}
      self={{ id: GAMER_ID, firstName: "Kirsi", enrollments }}
      prepDismissed={PREP_READY}
      billingCard={null}
      helpForm={null}
      onCancelEnrolment={(_, feedback) => cancel(feedback)}
    />
  );
}

function renderChildCard(
  overrides: Partial<FamilyEnrollmentSummary> = {},
  // `null` passes no cancel at all; a default parameter would swallow
  // `undefined`.
  cancel: Cancel | null = vi.fn(),
) {
  return render(childPage([enrollment(overrides)], cancel));
}

/** The card alone, for what it draws rather than what its `⋯` opens. */
function renderBareChildCard(overrides: Partial<FamilyEnrollmentSummary> = {}) {
  return render(
    <EnrollmentCard
      enrollment={enrollment(overrides)}
      prepDismissed={PREP_READY}
      audience="customer"
      gamerFirstName="Aino"
      onCancelEnrolment={vi.fn()}
    />,
  );
}

function trigger(): HTMLElement | null {
  return screen.queryByRole("button", {
    name: new RegExp(`^${NS}\\.menu\\.moreOptions`),
  });
}

/** Open the `⋯`, then pick its one row — two commits, as a hand would. */
function openCancelDialog(): void {
  act(() => {
    trigger()!.click();
  });
  act(() => {
    screen.getByRole("menuitem", { name: `${NS}.menu.trigger` }).click();
  });
}

/** The reason picker, by its label, or `null` where the form asks none. */
function reasonPicker(): HTMLSelectElement | null {
  return screen.queryByRole("combobox", {
    name: new RegExp(`^${NS}\\.reason\\.label`),
  });
}

function chevron(container: HTMLElement): Element | null {
  return container.querySelector(".lucide-chevron-right");
}

beforeEach(() => {
  vi.stubGlobal("location", { href: "" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("who meets the ⋯", () => {
  it("is on a child's held seat, and on a seat not yet in a group", () => {
    renderChildCard();
    expect(trigger()).not.toBeNull();
    cleanup();

    renderChildCard({ awaiting: true });
    expect(trigger()).not.toBeNull();
  });

  it("is on the adult's own seat", () => {
    render(selfPage([enrollment()], vi.fn()));
    expect(trigger()).not.toBeNull();
  });

  it("is not on a finished run, by the seat's end or by the run's", () => {
    renderChildCard({
      seatEndedOn: "2026-02-07",
      nextSessionStart: null,
      nextSessionEnd: null,
    });
    expect(trigger()).toBeNull();
    cleanup();

    renderChildCard({
      endDate: "2026-02-01",
      nextSessionStart: null,
      nextSessionEnd: null,
    });
    expect(trigger()).toBeNull();
  });

  it("is not on a place in line, which keeps its own leave", () => {
    renderChildCard({
      waitlistPosition: 2,
      nextSessionStart: null,
      nextSessionEnd: null,
    });
    expect(trigger()).toBeNull();
  });

  it("is not drawn where the read named no cancel form, or no cancel was passed", () => {
    // A summary with no form is a read that is not the seat's adult.
    renderChildCard({ cancelCase: null });
    expect(trigger()).toBeNull();
    cleanup();

    renderChildCard({}, null);
    expect(trigger()).toBeNull();
  });

  it("is never on a gamer's own card", () => {
    render(
      <EnrollmentCard
        enrollment={enrollment()}
        prepDismissed={PREP_READY}
        audience="gamer"
      />,
    );
    expect(trigger()).toBeNull();
  });
});

describe("the form the dialog opens in", () => {
  const cases: [EnrollmentCancelCase, string][] = [
    [{ kind: "free" }, "free"],
    [{ kind: "oneOff" }, "oneOff"],
    [{ kind: "monthly" }, "monthly"],
  ];

  it.each(cases)("opens the %o form, naming the child", (cancelCase, kind) => {
    renderChildCard({ cancelCase });
    openCancelDialog();

    expect(
      screen.getByRole("heading", {
        name: (name) => name.startsWith(`${NS}.${kind}.title(`),
      }),
    ).toBeTruthy();
    expect(screen.getByText(`${NS}.${kind}.confirm`)).toBeTruthy();
    const picker = reasonPicker();
    expect(picker!.value).toBe("");
  });

  /** The reasons offered, in order, past the empty invitation. */
  function offeredReasons(): (string | null)[] {
    const options = within(reasonPicker()!).getAllByRole("option");
    expect(options[0].getAttribute("value")).toBe("");
    return options.slice(1).map((option) => option.getAttribute("value"));
  }

  /** A place delivered this way, with the voice room that follows from it. */
  function deliveredAs(deliveryMode: DeliveryMode): Partial<FamilyEnrollmentSummary> {
    return { deliveryMode, hasVoiceRoom: hasVoiceRoom(deliveryMode) };
  }

  it.each(["oneOff", "monthly"] as const)(
    "offers the cost first on the paid %s form",
    (kind) => {
      renderChildCard({ cancelCase: { kind }, ...deliveredAs("online") });
      openCancelDialog();

      expect(offeredReasons()).toEqual([
        "too_expensive",
        "schedule_doesnt_fit",
        "friends_left",
        "gedu_mismatch",
        "not_what_we_expected",
        "moving_to_another_club",
        "technical_problems",
        "outgrown",
        "other",
      ]);
      const options = within(reasonPicker()!).getAllByRole("option");
      expect(options[1].textContent).toMatch(new RegExp(`^${NS}\\.reason\\.tooExpensive\\(`));
    },
  );

  it("leaves technical problems out of a paid place met only in person", () => {
    renderChildCard({ cancelCase: { kind: "monthly" }, ...deliveredAs("in_person") });
    openCancelDialog();

    expect(offeredReasons()).toEqual([
      "too_expensive",
      "schedule_doesnt_fit",
      "friends_left",
      "gedu_mismatch",
      "not_what_we_expected",
      "moving_to_another_club",
      "outgrown",
      "other",
    ]);
  });

  it("offers technical problems on a paid hybrid place, which can be joined online", () => {
    renderChildCard({ cancelCase: { kind: "monthly" }, ...deliveredAs("hybrid") });
    openCancelDialog();

    expect(offeredReasons()).toEqual([
      "too_expensive",
      "schedule_doesnt_fit",
      "friends_left",
      "gedu_mismatch",
      "not_what_we_expected",
      "moving_to_another_club",
      "technical_problems",
      "outgrown",
      "other",
    ]);
  });

  it("leaves the cost out of a free place online", () => {
    renderChildCard({ cancelCase: { kind: "free" }, ...deliveredAs("online") });
    openCancelDialog();

    expect(offeredReasons()).toEqual([
      "schedule_doesnt_fit",
      "friends_left",
      "gedu_mismatch",
      "not_what_we_expected",
      "moving_to_another_club",
      "technical_problems",
      "outgrown",
      "other",
    ]);
  });

  it("leaves out both on a free place met only in person", () => {
    renderChildCard({ cancelCase: { kind: "free" }, ...deliveredAs("in_person") });
    openCancelDialog();

    expect(offeredReasons()).toEqual([
      "schedule_doesnt_fit",
      "friends_left",
      "gedu_mismatch",
      "not_what_we_expected",
      "moving_to_another_club",
      "outgrown",
      "other",
    ]);
  });

  it("asks nothing on a trial booking, and sends nothing but the cancel", async () => {
    const onCancel = vi.fn<Cancel>(() =>
      Promise.resolve({ kind: "booking_cancelled" }),
    );
    renderChildCard(
      { productType: "trial", cancelCase: { kind: "trialBooking" } },
      onCancel,
    );
    openCancelDialog();

    expect(
      screen.getByRole("heading", {
        name: (name) => name.startsWith(`${NS}.trialBooking.title(`),
      }),
    ).toBeTruthy();
    expect(reasonPicker()).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(`${NS}.trialBooking.dismiss`)).toBeTruthy();

    await act(async () => {
      screen.getByText(`${NS}.trialBooking.confirm`).click();
    });

    expect(onCancel).toHaveBeenCalledWith({});
  });

  it("offers a disabled row and no dialog where the place is already cancelled", () => {
    renderChildCard({
      cancelCase: { kind: "alreadyCancelled", accessUntil: new Date("2026-03-01T00:00:00.000Z") },
    });
    act(() => {
      trigger()!.click();
    });

    // The label is the row's whole name, and the row is announced as
    // unavailable rather than offered as an action.
    const row = screen.getByRole("menuitem", {
      name: `${NS}.menu.alreadyCancelled`,
    });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("menuitem", { name: `${NS}.menu.trigger` })).toBeNull();

    act(() => {
      row.click();
    });

    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.queryByRole("heading", { name: (name) => name.startsWith(`${NS}.`) }),
    ).toBeNull();
    expect(reasonPicker()).toBeNull();
    // Nothing opened, so the reader is left on the `⋯` they started from.
    expect(document.activeElement).toBe(trigger());
  });

  it("speaks to the reader on their own seat", () => {
    render(selfPage([enrollment({ cancelCase: { kind: "free" } })], vi.fn()));
    openCancelDialog();

    expect(
      screen.getByRole("heading", { name: new RegExp(`^${NS}\\.free\\.titleSelf`) }),
    ).toBeTruthy();
    expect(
      within(reasonPicker()!).getByRole("option", {
        name: new RegExp(`^${NS}\\.reason\\.outgrownSelf\\(`),
      }),
    ).toBeTruthy();
  });
});

describe("pressing the affirmative", () => {
  it("sends nothing it was not given", async () => {
    const onCancel = vi.fn<Cancel>(() => Promise.resolve({ kind: "ended" }));
    renderChildCard({ cancelCase: { kind: "free" } }, onCancel);
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.free.confirm`).click();
    });

    expect(onCancel).toHaveBeenCalledWith({});
  });

  it("sends the reason picked and the comment trimmed", async () => {
    const onCancel = vi.fn<Cancel>(() => Promise.resolve({ kind: "ended" }));
    renderChildCard({ cancelCase: { kind: "oneOff" } }, onCancel);
    openCancelDialog();

    fireEvent.change(reasonPicker()!, { target: { value: "schedule_doesnt_fit" } });
    const box = screen.getByRole("textbox");
    act(() => {
      // React listens for the native input event; set the value the way a
      // keystroke would and fire it.
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setter.call(box, "  moved house  ");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      screen.getByText(`${NS}.oneOff.confirm`).click();
    });

    expect(onCancel).toHaveBeenCalledWith({
      reason: "schedule_doesnt_fit",
      comment: "moved house",
    });
  });

  it("goes to Stripe on a portal answer, and stays committed", async () => {
    const onCancel = vi.fn<Cancel>(() =>
      Promise.resolve({ kind: "portal", url: "https://billing.example/session" }),
    );
    renderChildCard({ cancelCase: { kind: "monthly" } }, onCancel);
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.monthly.confirm`).click();
    });

    expect(window.location.href).toBe("https://billing.example/session");
    expect(
      screen.getByText(`${NS}.monthly.confirm`).closest("button")!.disabled,
    ).toBe(true);
  });

  it("asks for another try while the purchase is still being set up", async () => {
    const onCancel = vi.fn<Cancel>(() =>
      Promise.resolve({ kind: "subscription_pending" }),
    );
    renderChildCard({ cancelCase: { kind: "monthly" } }, onCancel);
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.monthly.confirm`).click();
    });

    expect(screen.getByRole("alert").textContent).toContain(
      `${NS}.tryAgainShortly`,
    );
    expect(
      screen.getByText(`${NS}.monthly.confirm`).closest("button")!.disabled,
    ).toBe(false);
  });

  it("names a failure in the dialog and hands the buttons back", async () => {
    const onCancel = vi.fn<Cancel>(() => Promise.reject(new Error("502")));
    renderChildCard({ cancelCase: { kind: "free" } }, onCancel);
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.free.confirm`).click();
    });

    expect(screen.getByRole("alert").textContent).toContain(`${NS}.error`);
    expect(
      screen.getByText(`${NS}.free.confirm`).closest("button")!.disabled,
    ).toBe(false);
  });

  it("closes once the seat is no longer one to cancel", async () => {
    const onCancel = vi.fn<Cancel>(() => Promise.resolve({ kind: "not_active" }));
    renderChildCard({ cancelCase: { kind: "free" } }, onCancel);
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.free.confirm`).click();
    });

    expect(screen.queryByText(`${NS}.free.confirm`)).toBeNull();
  });

  it("hands back to the ⋯ when the parent keeps the place", () => {
    renderChildCard({ cancelCase: { kind: "free" } });
    openCancelDialog();

    act(() => {
      screen.getByText(`${NS}.free.dismiss`).click();
    });

    expect(screen.queryByText(`${NS}.free.confirm`)).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });
});

describe("the confirmation", () => {
  it("says the place is cancelled, naming the child, and stays up as the refetch ends the seat", async () => {
    const onCancel = vi.fn<Cancel>(() => Promise.resolve({ kind: "ended" }));
    const view = renderChildCard({ cancelCase: { kind: "oneOff" } }, onCancel);
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.oneOff.confirm`).click();
    });

    // The form is gone, and the confirmation names the child and the product.
    expect(reasonPicker()).toBeNull();
    expect(screen.queryByText(`${NS}.oneOff.confirm`)).toBeNull();
    expect(
      screen.getByRole("heading", {
        name: (name) =>
          name.startsWith(`${NS}.done.place.title(`) &&
          name.includes('"child":"Aino"') &&
          name.includes('"product":"Minecraft Club"'),
      }),
    ).toBeTruthy();
    const ok = screen.getByRole("button", { name: `${NS}.done.close` });
    // The button that had focus went with the form; the one left takes it.
    expect(document.activeElement).toBe(ok);

    // The refetch: the seat has ended, so the card has lost its `⋯`.
    view.rerender(
      childPage(
        [
          enrollment({
            cancelCase: { kind: "oneOff" },
            liveSeatId: null,
            seatEndedOn: "2026-02-11",
            nextSessionStart: null,
            nextSessionEnd: null,
          }),
        ],
        onCancel,
      ),
    );
    expect(trigger()).toBeNull();
    expect(screen.getByRole("button", { name: `${NS}.done.close` })).toBeTruthy();

    act(() => {
      screen.getByRole("button", { name: `${NS}.done.close` }).click();
    });
    expect(screen.queryByRole("button", { name: `${NS}.done.close` })).toBeNull();
  });

  it("says a trial booking is cancelled, and stays up as the refetch takes the card", async () => {
    const onCancel = vi.fn<Cancel>(() =>
      Promise.resolve({ kind: "booking_cancelled" }),
    );
    const view = renderChildCard(
      { productType: "trial", cancelCase: { kind: "trialBooking" } },
      onCancel,
    );
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.trialBooking.confirm`).click();
    });
    view.rerender(childPage([], onCancel));

    expect(screen.queryByText(`${NS}.trialBooking.confirm`)).toBeNull();
    expect(
      screen.getByRole("heading", {
        name: (name) => name.startsWith(`${NS}.done.booking.title(`),
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: `${NS}.done.close` })).toBeTruthy();
  });

  it("speaks to the reader on their own seat, after their section has gone", async () => {
    const onCancel = vi.fn<Cancel>(() => Promise.resolve({ kind: "ended" }));
    const view = render(selfPage([enrollment({ cancelCase: { kind: "free" } })], onCancel));
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.free.confirm`).click();
    });
    view.rerender(selfPage([], onCancel));

    expect(
      screen.getByRole("heading", {
        name: (name) => name.startsWith(`${NS}.done.place.titleSelf(`),
      }),
    ).toBeTruthy();
  });

  it("closes on Escape once it is showing", async () => {
    const onCancel = vi.fn<Cancel>(() => Promise.resolve({ kind: "ended" }));
    renderChildCard({ cancelCase: { kind: "free" } }, onCancel);
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.free.confirm`).click();
    });
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(screen.queryByRole("button", { name: `${NS}.done.close` })).toBeNull();
  });

  it("says a trial session already under way can no longer be cancelled", async () => {
    const onCancel = vi.fn<Cancel>(() =>
      Promise.resolve({ kind: "session_started" }),
    );
    renderChildCard(
      { productType: "trial", cancelCase: { kind: "trialBooking" } },
      onCancel,
    );
    openCancelDialog();

    await act(async () => {
      screen.getByText(`${NS}.trialBooking.confirm`).click();
    });

    expect(screen.getByRole("alert").textContent).toContain(
      `${NS}.sessionStarted`,
    );
  });
});

describe("the chevron", () => {
  it("is on a card that opens a page — a placed seat, and a finished one", () => {
    const placed = renderBareChildCard();
    expect(chevron(placed.container)).not.toBeNull();
    cleanup();

    const finished = renderBareChildCard({
      seatEndedOn: "2026-02-07",
      nextSessionStart: null,
      nextSessionEnd: null,
    });
    expect(chevron(finished.container)).not.toBeNull();
  });

  it("is not on a seat not yet in a group, nor on a place in line", () => {
    const unplaced = renderBareChildCard({ awaiting: true });
    expect(chevron(unplaced.container)).toBeNull();
    cleanup();

    const queued = renderBareChildCard({
      waitlistPosition: 2,
      nextSessionStart: null,
      nextSessionEnd: null,
    });
    expect(chevron(queued.container)).toBeNull();
  });
});

describe("the schedule line", () => {
  // A Saturday 17:00–18:00 product in Helsinki, read by a viewer in Helsinki.
  // The trial seat is booked for Saturday 14 Feb, and its plan is that one
  // session, as the read hands it over.
  const SATURDAY = { weekday: 5, startTime: "17:00", durationMinutes: 60 };
  const BOOKED = {
    date: "2026-02-14",
    startsAt: new Date("2026-02-14T15:00:00.000Z"),
    endsAt: new Date("2026-02-14T16:00:00.000Z"),
    cancelled: false,
    paused: false,
  };

  function row(
    type: MyEnrollmentRow["product"]["type"],
    sessionDate: string | null,
  ): MyEnrollmentRow {
    return {
      enrollmentId: ENROLLMENT_ID,
      liveSeatId: SEAT_ID,
      participant: { id: GAMER_ID, firstName: "Aino" },
      product: {
        id: "product-1",
        type,
        topic: "esports",
        timezone: "Europe/Helsinki",
        startDate: "2026-01-03",
        endDate: null,
        deliveryMode: "online",
        voiceRoom: { mode: "sogverse" },
        site: null,
        translations: [
          {
            locale: "en",
            name: "Minecraft Club",
            short_description: "",
            long_description: null,
            voice_join_instructions: null,
            product_id: "product-1",
            created_at: "",
            updated_at: "",
          },
        ],
      },
      groupId: "33333333-3333-3333-3333-333333333333",
      seatStartedAt: new Date("2026-02-01T09:00:00.000Z"),
      sessionDate,
      placedAt: new Date("2026-02-01T09:00:00.000Z"),
      endedAt: null,
      slots: [SATURDAY],
      paymentProblem: false,
      paused: false,
      firstSessionBackAt: null,
      subscriptionEndsAt: null,
      seatPayment: "none",
      plan: [BOOKED],
    };
  }

  /** The card as My SOG draws it: the row through the roll-up, in the viewer's zone. */
  function renderFromRow(
    sessionRow: MyEnrollmentRow | null,
    waitlistRow: MyWaitlistRow | null = null,
  ) {
    const [entry] = toFamilyEnrollments({
      sessionRows: sessionRow === null ? [] : [sessionRow],
      waitlistRows: waitlistRow === null ? [] : [waitlistRow],
      now: NOW,
      locale: "en",
      timeZone: "Europe/Helsinki",
    });
    return render(
      <EnrollmentCard
        enrollment={entry.enrollment}
        prepDismissed={PREP_READY}
        audience="customer"
        gamerFirstName="Aino"
        onCancelEnrolment={vi.fn()}
      />,
    );
  }

  it("names a dated seat's booked date and time", () => {
    renderFromRow(row("trial", BOOKED.date));
    expect(screen.getByText("14 Feb 2026 · 17:00–18:00")).toBeTruthy();
    expect(screen.queryByText("Saturday · 17:00–18:00")).toBeNull();
  });

  it("leaves a club's weekly cadence as it was", () => {
    renderFromRow(row("consumer_club", null));
    expect(screen.getByText("Saturday · 17:00–18:00")).toBeTruthy();
  });

  it("dates a finished trial by its day, not by the midnight its seat ran to", () => {
    // Booked for Friday 19 Dec, so the seat ran to the Helsinki midnight
    // closing it, which is already 20 Dec there.
    renderFromRow({
      ...row("trial", "2025-12-19"),
      liveSeatId: null,
      endedAt: new Date("2025-12-19T22:00:00.000Z"),
      plan: [],
    });
    expect(
      screen.getByText('activityCard.endedOn({"date":"19 Dec 2025"})'),
    ).toBeTruthy();
  });

  it("names the date a place in line waits for, not the weekly cadence", () => {
    const { product, slots } = row("trial", null);
    renderFromRow(null, {
      waitlistEntryId: "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
      participant: { id: "4c66fc68-a0e9-42de-8245-563c7edf8314", firstName: "Aino" },
      product: {
        type: product.type,
        topic: product.topic,
        timezone: product.timezone,
        startDate: product.startDate,
        endDate: product.endDate,
        deliveryMode: product.deliveryMode,
        voiceRoom: product.voiceRoom,
        translations: product.translations,
      },
      slots,
      sessionDate: BOOKED.date,
      plan: [BOOKED],
      position: 2,
      seatOfferSentAt: null,
      seatOfferDeadline: null,
    });
    expect(screen.getByText("14 Feb 2026 · 17:00–18:00")).toBeTruthy();
    expect(screen.queryByText("Saturday · 17:00–18:00")).toBeNull();
  });
});
