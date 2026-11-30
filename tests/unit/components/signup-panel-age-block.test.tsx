import { describe, it, expect, vi } from "vitest";
import { act, render, renderHook } from "@testing-library/react";
import {
  SignupPanelView,
  type AuthState,
  type SignupPanelViewProps,
  type SignupParticipantChoice,
} from "@/components/public/products/signup-panel-view";
import { useSignupPanelFields } from "@/components/public/products/use-signup-panel-fields";
import type {
  GamerPhotoConsentType,
  MarketingConsentType,
  ProductBrowseRow,
} from "@/types";

/**
 * **A child outside the product's age band is refused where the parent can see
 * it**, in the same place and the same treatment as a child who already holds a
 * seat: the row is disabled, muted, and says why in its status slot.
 *
 * Three things are worth pinning, and only one of them is the label:
 *
 *  - the row is genuinely not a target — `disabled`, not merely dimmed;
 *  - the hook's preselection **skips** it, because a preselected row the CTA
 *    would refuse is a panel that looks ready and is not;
 *  - already-enrolled **outranks** it on a row that carries both, because
 *    holding a seat is the more specific fact about that child on that product
 *    and it is the one answering the parent's actual question.
 *
 * Translations are stubbed to echo their key and the values interpolated into
 * it, so the assertions are about which key is reached for and which band is
 * handed to it — never about the wording in `messages/`.
 */
vi.mock("next-intl", () => {
  type TagFn = (chunks: unknown) => unknown;
  const t = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key;
  t.rich = (key: string, values?: Record<string, TagFn>) =>
    Object.values(values ?? {}).reduce<unknown>(
      (chunks, tag) => tag(chunks),
      key,
    );
  return { useTranslations: () => t, useLocale: () => "en" };
});

vi.mock("@/providers", () => ({
  useNow: () => new Date("2026-09-10T09:00:00Z"),
  useTimezone: () => "Europe/Helsinki",
}));

// Real UUIDs, hardcoded: every row carries an identicon, and a readable
// stand-in renders a degenerate one. Never generated at test time.
const OONA_ID = "6aaac864-5ea7-451b-8d02-93f9ae6f25b5";
const ELIAS_ID = "c4f1a9e6-2b7d-4e83-95a1-6d0c3f8b2e57";
const SOFIA_ID = "9b3e7c25-8d41-4a06-b7f9-1e5a0c6d3842";
const PARENT_ID = "5b0f2b6d-6ad9-4a02-8f75-3a3d2a4a7c11";
const AINO_ID = "3602b88d-9cf9-424e-86ea-80cca9c55cc6";
const VEETI_ID = "58b1c671-4611-43cd-9982-d69ba155036c";

/** A 8–12 product, the band every refused fixture below is outside of. */
const BAND = { min: 8, max: 12 } as const;

/** In the band, and the row a working panel should land on. */
const OONA: SignupParticipantChoice = { id: OONA_ID, name: "Oona", age: 10 };
/** Two years short of the product's minimum. */
const ELIAS: SignupParticipantChoice = {
  id: ELIAS_ID,
  name: "Elias",
  age: 6,
  ageBlock: { kind: "under", ...BAND },
};
/** Two years past its maximum. */
const SOFIA: SignupParticipantChoice = {
  id: SOFIA_ID,
  name: "Sofia",
  age: 14,
  ageBlock: { kind: "over", ...BAND },
};

/** A year short of the minimum, inside the product's soft lower limit. */
const AINO: SignupParticipantChoice = {
  id: AINO_ID,
  name: "Aino",
  age: 7,
  ageNote: { side: "below", ...BAND },
};
/** A year past the maximum, inside its soft upper limit. */
const VEETI: SignupParticipantChoice = {
  id: VEETI_ID,
  name: "Veeti",
  age: 13,
  ageNote: { side: "above", ...BAND },
};

/** The reader's own row, on a product whose audience admits adults. */
const SELF: SignupParticipantChoice = {
  id: PARENT_ID,
  name: "Marja",
  age: null,
  isSelf: true,
};

/**
 * The ready state these rows sit in. `gamerCount` is the account's children,
 * never the picker's rows, so the parent's own row is discounted from it — the
 * same distinction the adapter draws.
 */
const readyWith = (
  participants: readonly SignupParticipantChoice[],
): AuthState => ({
  kind: "ready",
  participants,
  gamerCount: participants.filter((p) => p.isSelf !== true).length,
});

function panel(
  participants: readonly SignupParticipantChoice[],
  selectedParticipantId: string | null,
  overrides: Partial<SignupPanelViewProps> = {},
): SignupPanelViewProps {
  const authState: AuthState = readyWith(participants);
  return {
    productType: "municipality_club",
    forGamers: true,
    state: {
      kind: "open",
      seatCount: null,
      seatsLeft: null,
      waitlistEnabled: false,
    },
    authState,
    pricingOption: { kind: "external" },
    selectedParticipantId,
    onSelectParticipant: () => {},
    onAddGamer: () => {},
    agreed: true,
    onAgreedChange: () => {},
    requiredConsentSlugs: [],
    consentAgreements: new Set<string>(),
    onConsentAgreementChange: () => {},
    marketingConsentTypes: [],
    marketingConsents: new Set<MarketingConsentType>(),
    onMarketingConsentChange: () => {},
    gamerPhotoConsentTypes: [],
    gamerPhotoConsentsEnabled: true,
    gamerPhotoConsents: new Set<GamerPhotoConsentType>(),
    onGamerPhotoConsentChange: () => {},
    onSubmit: () => {},
    onJoinWaitlist: () => {},
    currency: "eur",
    locale: "en",
    ...overrides,
  };
}

const rows = (c: HTMLElement) => [
  ...c.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
];

/** A product the hook can build its pricing from — none of it is under test. */
const PRODUCT: Pick<
  ProductBrowseRow,
  | "product_type"
  | "billing_mode"
  | "product_prices"
  | "for_gamers"
  | "start_date"
  | "timezone"
> = {
  product_type: "municipality_club",
  billing_mode: "external_contract",
  product_prices: [],
  for_gamers: true,
  start_date: "2026-01-12",
  timezone: "Europe/Helsinki",
};

function fieldsFor(participants: readonly SignupParticipantChoice[]) {
  const { result } = renderHook(() =>
    useSignupPanelFields(PRODUCT, readyWith(participants), [], [], []),
  );
  return result.current;
}

/** The product's band as a refused row names it. */
const BAND_LABEL = 'gamerBand:{"min":8,"max":12}';

describe("a row outside the band is refused in place", () => {
  it("disables it and says it is too young, beside the whole band", () => {
    const { container } = render(
      <SignupPanelView {...panel([OONA, ELIAS], OONA_ID)} />,
    );
    const [oona, elias] = rows(container);
    expect(oona.disabled).toBe(false);
    expect(elias.disabled).toBe(true);
    expect(elias.textContent).toContain("gamerTooYoung");
    expect(elias.textContent).toContain(BAND_LABEL);
  });

  it("disables it and says it is too old, beside the whole band", () => {
    const { container } = render(
      <SignupPanelView {...panel([OONA, SOFIA], OONA_ID)} />,
    );
    const [, sofia] = rows(container);
    expect(sofia.disabled).toBe(true);
    expect(sofia.textContent).toContain("gamerTooOld");
    expect(sofia.textContent).toContain(BAND_LABEL);
  });

  it("still prints the age pill on a refused row", () => {
    // The band refuses the seat, not the child: how old they are is the fact
    // the refusal is about, and hiding it would leave the label unexplained.
    const { container } = render(
      <SignupPanelView {...panel([OONA, SOFIA], OONA_ID)} />,
    );
    expect(container.textContent).toContain('agePill:{"age":14}');
  });
});

describe("already enrolled beats out of band", () => {
  it("says the seat, not the age, on a row carrying both", () => {
    // The child aged out between enrolling and today. They are on the product;
    // that is what the parent needs to be told, and the age would read as a
    // refusal of a seat they already hold.
    const { container } = render(
      <SignupPanelView
        {...panel([{ ...SOFIA, signupState: "active" }], null)}
      />,
    );
    const [sofia] = rows(container);
    expect(sofia.disabled).toBe(true);
    expect(sofia.textContent).toContain(
      "gamerAlreadySignedUp.municipality_club",
    );
    expect(sofia.textContent).not.toContain("gamerTooOld");
  });
});

describe("preselection skips a refused row", () => {
  it("lands on the first child inside the band, not the first row", () => {
    expect(fieldsFor([ELIAS, OONA]).selectedParticipantId).toBe(OONA_ID);
  });

  it("selects nobody when every child is outside it", () => {
    // The panel still renders — the picker shows each row's reason and the CTA
    // stays disabled, naming the band (below).
    expect(fieldsFor([ELIAS, SOFIA]).selectedParticipantId).toBeNull();
  });

  it("skips a refused row whichever reason it carries", () => {
    expect(
      fieldsFor([{ ...OONA, signupState: "active" }, SOFIA, ELIAS])
        .selectedParticipantId,
    ).toBeNull();
  });

  it("drops a user pick the band refuses back to the first selectable row", () => {
    // The rows are not static: a parent can pick a child, and the panel can
    // then learn — from a birth year and month landing, or from the parent editing them —
    // that the row they picked is out of band. A selection the CTA would
    // refuse is a panel that looks ready and is not, so the pick is discarded
    // rather than held, and the default takes over.
    const inBand: SignupParticipantChoice = { ...ELIAS, ageBlock: undefined };
    const { result, rerender } = renderHook(
      ({ participants }: { participants: readonly SignupParticipantChoice[] }) =>
        useSignupPanelFields(PRODUCT, readyWith(participants), [], [], []),
      { initialProps: { participants: [OONA, inBand] } },
    );

    act(() => result.current.onSelectParticipant(ELIAS_ID));
    expect(result.current.selectedParticipantId).toBe(ELIAS_ID);

    rerender({ participants: [OONA, ELIAS] });
    expect(result.current.selectedParticipantId).toBe(OONA_ID);
  });

  it("preselects the parent's own row when every child is refused", () => {
    // A both-audiences product with an out-of-band roster: the children are
    // all refused, and the reader's own seat is the one thing left the panel
    // can offer. It is an ordinary member of the selectable list, so "the
    // first selectable row" lands on it with no special case — and the CTA is
    // live rather than pointing at an add-a-child row.
    expect(fieldsFor([ELIAS, SOFIA, SELF]).selectedParticipantId).toBe(
      PARENT_ID,
    );
  });
});

/**
 * **A child in the product's soft zone is picked like any other, with a note.**
 * Outside the band but inside the soft limit on that side: the row is a
 * target, its name is not muted, and the slot a refusal would take names the
 * side and the band instead. Nothing about it counts as a refusal — not the
 * preselection, which only prefers a child inside the band when there is one,
 * and not the CTA's "nobody fits".
 */
describe("a row in the soft zone is selectable, with a note", () => {
  const SOFT_BAND_LABEL = 'gamerSoftBand:{"min":8,"max":12}';

  it("leaves it enabled and notes it is below the band", () => {
    const { container } = render(
      <SignupPanelView {...panel([OONA, AINO], OONA_ID)} />,
    );
    const [, aino] = rows(container);
    expect(aino.disabled).toBe(false);
    expect(aino.textContent).toContain('gamerSoftBelow:{"min":8}');
    expect(aino.textContent).toContain(SOFT_BAND_LABEL);
    expect(aino.textContent).not.toContain("gamerTooYoung");
    expect(aino.querySelector(".text-muted-foreground.font-medium")).toBeNull();
  });

  it("leaves it enabled and notes it is above the band", () => {
    const { container } = render(
      <SignupPanelView {...panel([OONA, VEETI], OONA_ID)} />,
    );
    const [, veeti] = rows(container);
    expect(veeti.disabled).toBe(false);
    expect(veeti.textContent).toContain('gamerSoftAbove:{"max":12}');
    expect(veeti.textContent).toContain(SOFT_BAND_LABEL);
  });

  it("keeps the note on the row once it is selected", () => {
    const { container } = render(
      <SignupPanelView {...panel([AINO], AINO_ID)} />,
    );
    const [aino] = rows(container);
    expect(aino.getAttribute("aria-checked")).toBe("true");
    expect(aino.textContent).toContain(SOFT_BAND_LABEL);
  });

  it("says the seat, not the note, on a soft-zone child already enrolled", () => {
    const { container } = render(
      <SignupPanelView
        {...panel([{ ...VEETI, signupState: "active" }], null)}
      />,
    );
    const [veeti] = rows(container);
    expect(veeti.disabled).toBe(true);
    expect(veeti.textContent).not.toContain("gamerSoftAbove");
  });

  it("is preselected when no child is inside the band", () => {
    expect(fieldsFor([ELIAS, AINO, SOFIA]).selectedParticipantId).toBe(AINO_ID);
  });

  it("gives way to a child inside the band in the preselection", () => {
    expect(fieldsFor([AINO, VEETI, OONA]).selectedParticipantId).toBe(OONA_ID);
  });

  it("keeps the CTA live, not naming the band, beside refused siblings", () => {
    const { container } = render(
      <SignupPanelView {...panel([ELIAS, VEETI, SOFIA], VEETI_ID)} />,
    );
    expect(cta(container).textContent).not.toContain("ctaOutOfBand");
    expect(cta(container).disabled).toBe(false);
  });
});

/** The panel's last button, which is the CTA. */
const cta = (c: HTMLElement) => {
  const last = [...c.querySelectorAll("button")].at(-1);
  if (last === undefined) throw new Error("no CTA rendered");
  return last;
};
const checkboxes = (c: HTMLElement) => [
  ...c.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
];

/**
 * **When every child is outside the band, the CTA says so.** "Add a gamer to
 * continue" sent parents to add the same child again; the band is the whole
 * answer, so it is what the button names. Every other way of having nobody to
 * pick keeps the label it had.
 */
describe("the CTA names the band when it is the whole answer", () => {
  it("names it for several children", () => {
    const { container } = render(
      <SignupPanelView {...panel([ELIAS, SOFIA], null)} />,
    );
    expect(cta(container).disabled).toBe(true);
    expect(cta(container).textContent).toBe(
      'ctaOutOfBand:{"min":8,"max":12,"count":2}',
    );
  });

  it("names it for one child", () => {
    const { container } = render(
      <SignupPanelView {...panel([ELIAS], null)} />,
    );
    expect(cta(container).textContent).toBe(
      'ctaOutOfBand:{"min":8,"max":12,"count":1}',
    );
  });

  it("keeps add-a-gamer for a family holding a seat beside refused children", () => {
    // The seat is what this family is told about; the band is not the whole
    // answer for them.
    const { container } = render(
      <SignupPanelView
        {...panel([{ ...OONA, signupState: "active" }, ELIAS, SOFIA], null)}
      />,
    );
    expect(cta(container).textContent).toBe("ctaAddGamer");
  });

  it("keeps add-a-gamer on an empty roster", () => {
    const { container } = render(<SignupPanelView {...panel([], null)} />);
    expect(cta(container).textContent).toBe("ctaAddGamer");
  });

  it("leaves a panel with the reader's own selectable seat alone", () => {
    const { container } = render(
      <SignupPanelView {...panel([ELIAS, SOFIA, SELF], PARENT_ID)} />,
    );
    expect(cta(container).textContent).not.toContain("ctaOutOfBand");
    expect(cta(container).disabled).toBe(false);
  });
});

/**
 * **With nobody to sign up, the consents cannot be answered.** The photo rows'
 * rule, applied to every box: they stay on screen and stop taking ticks,
 * because a tickable box under a button that can never go live reads as a step
 * the parent has missed.
 */
describe("the consents are disabled while nobody can be picked", () => {
  const withConsents: Partial<SignupPanelViewProps> = {
    agreed: false,
    // A slug no bundle claims, which draws a plain required row: a bundle's
    // two links would nest under this file's tag-applying `t.rich` stub.
    requiredConsentSlugs: ["unmapped-document"],
    marketingConsentTypes: ["lynx_educate"],
  };
  // The document's row, the rules row and the marketing row.
  const BOXES = 3;

  it("disables every box when every child is outside the band", () => {
    const { container } = render(
      <SignupPanelView
        {...panel([ELIAS, SOFIA], null, withConsents)}
      />,
    );
    const boxes = checkboxes(container);
    expect(boxes).toHaveLength(BOXES);
    for (const box of boxes) expect(box.disabled).toBe(true);
    // And the button does not send the reader to them.
    expect(cta(container).textContent).toContain("ctaOutOfBand");
  });

  it("disables them on an empty roster too", () => {
    const { container } = render(
      <SignupPanelView {...panel([], null, withConsents)} />,
    );
    const boxes = checkboxes(container);
    expect(boxes).toHaveLength(BOXES);
    for (const box of boxes) expect(box.disabled).toBe(true);
    expect(cta(container).textContent).toBe("ctaAddGamer");
  });

  it("enables them once somebody can be picked", () => {
    const { container } = render(
      <SignupPanelView
        {...panel([OONA, ELIAS, SOFIA], OONA_ID, withConsents)}
      />,
    );
    const boxes = checkboxes(container);
    expect(boxes).toHaveLength(BOXES);
    for (const box of boxes) expect(box.disabled).toBe(false);
    expect(cta(container).textContent).toBe("ctaAgreeConsent");
  });

  it("enables them for the reader's own seat beside refused children", () => {
    const { container } = render(
      <SignupPanelView
        {...panel([ELIAS, SOFIA, SELF], PARENT_ID, withConsents)}
      />,
    );
    const boxes = checkboxes(container);
    expect(boxes).toHaveLength(BOXES);
    for (const box of boxes) expect(box.disabled).toBe(false);
  });
});
