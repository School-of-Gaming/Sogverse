import {
  MAX_ENROLLMENT_AGE,
  MAX_PRODUCT_AGE,
  MIN_ENROLLMENT_AGE,
  MIN_PRODUCT_AGE,
} from "@/lib/constants/gamer-age";

/**
 * **A product's age gate, as the admin edits it on the age line.**
 *
 * - The **core** range is the ages the product is made for, and the one the shop
 *   advertises (`products.min_age` / `max_age`). Both ends are inclusive, and a
 *   one-year range has them equal.
 * - A **soft** end, where there is one, sits strictly outside the core: soft is
 *   always wider than hard. `null` is no soft zone, which makes that end hard
 *   (`products.soft_min_age` / `soft_max_age`). A parent is shown a note for a
 *   child in a soft zone; nothing refuses a seat on either.
 *
 * The core is bounded by the product range and a soft end by the enrolment
 * range, which is one year wider on each side. That padding is what guarantees a
 * soft zone always has room: the core can never reach an end of the line, so
 * there is always at least one age left outside it.
 */
export interface AgeGate {
  coreMin: number;
  coreMax: number;
  softMin: number | null;
  softMax: number | null;
}

/** The four handles on the age line, in the order they sit along it. */
export type AgeGateHandle = "softMin" | "coreMin" | "coreMax" | "softMax";

/** Every handle, in the order they sit along the line. */
export const AGE_GATE_HANDLES: readonly AgeGateHandle[] = [
  "softMin",
  "coreMin",
  "coreMax",
  "softMax",
];

/** One end of the core range, the side a soft zone grows from. */
export type AgeGateEnd = "below" | "above";

/** The ages the line draws, youngest first: every age a handle can reach. */
export const AGE_LINE_AGES: readonly number[] = Array.from(
  { length: MAX_ENROLLMENT_AGE - MIN_ENROLLMENT_AGE + 1 },
  (_, i) => MIN_ENROLLMENT_AGE + i,
);

/** How far PageUp and PageDown move a handle, in years. */
export const AGE_PAGE_STEP = 3;

/** The core range a product starts with when its gamer audience is switched on. */
export const NEW_PRODUCT_AGE_RANGE = { min: MIN_PRODUCT_AGE, max: 12 } as const;

/**
 * Where an age sits along the line, from 0 (left) to 1 (right). Each age is a
 * point, evenly spaced from the youngest at one end to the oldest at the other,
 * and a handle stands on the point of the age it holds, right above its label.
 */
export function ageToFraction(age: number): number {
  return (age - MIN_ENROLLMENT_AGE) / (AGE_LINE_AGES.length - 1);
}

/** The age whose point is nearest a point along the line. */
export function fractionToAge(fraction: number): number {
  return MIN_ENROLLMENT_AGE + Math.round(fraction * (AGE_LINE_AGES.length - 1));
}

/**
 * The handle a drag that began on `pressed` moves, once the pointer has
 * reached `pointerAge`; null while that is still undecided.
 *
 * A handle alone on its point is simply the one pressed. Handles holding the
 * same age stand on the same point, so a press there lands on all of them, and
 * the first move away decides: of the handles on that point, the ones that can
 * step towards the pointer are the candidates, and the outermost of them in
 * that direction is taken. A one-year core's pair thereby splits the way the
 * drag goes, its lower handle leftward and its upper one rightward. Until the
 * pointer leaves the point, or while no handle there can move its way, nothing
 * is decided and the drag moves nothing.
 */
export function dragHandleFor(
  gate: AgeGate,
  pressed: AgeGateHandle,
  pointerAge: number,
): AgeGateHandle | null {
  const age = gate[pressed];
  if (age === null) {
    throw new Error(`The ${pressed} handle is not on the line to be pressed`);
  }
  const stacked = AGE_GATE_HANDLES.filter((handle) => gate[handle] === age);
  if (stacked.length === 1) return pressed;
  if (pointerAge === age) return null;
  const leftward = pointerAge < age;
  const candidates = stacked.filter((handle) => {
    const { min, max } = handleBounds(gate, handle);
    return leftward ? min < age : max > age;
  });
  return (leftward ? candidates.at(0) : candidates.at(-1)) ?? null;
}

/** The form fields an age gate is read from and written back to. */
export interface AgeGateFields {
  minAge: string;
  maxAge: string;
  softMinAge: number | null;
  softMaxAge: number | null;
}

/**
 * The gate the form's fields describe.
 *
 * The core arrives as the two strings the form has always held, because the
 * payload builder and validation read them as typed. They are never blank here:
 * a product with a gamer audience carries both ages (a CHECK on `products`
 * demands it), a new product starts with them, and switching the gamer audience
 * on seeds them. So a value that is not a whole number is a broken invariant and
 * throws rather than drawing a range nobody chose.
 *
 * A stored age outside the product range is clamped into it for drawing. The
 * column admits any age from zero, and a product saved before this control
 * existed may carry one; it reads as the nearest age the line can show, and
 * only a move of that end's own handle, or a change to the soft zone beside it,
 * writes a new value over it (`ageGateWrites`).
 *
 * The soft ends are taken as they are: only `moveHandle` and `setSoftEnd` write
 * them, and both keep a soft end strictly outside the core.
 */
export function readAgeGate(fields: AgeGateFields): AgeGate {
  const coreMin = clamp(parseAge(fields.minAge), MIN_PRODUCT_AGE, MAX_PRODUCT_AGE);
  return {
    coreMin,
    coreMax: clamp(parseAge(fields.maxAge), coreMin, MAX_PRODUCT_AGE),
    softMin: fields.softMinAge,
    softMax: fields.softMaxAge,
  };
}

/**
 * The field writes that carry a change from the gate as read to the next one:
 * only the values that differ, plus the core end beside a soft end that changed.
 *
 * A core end the line clamped for drawing is therefore rewritten only when its
 * own handle moves, or when the soft zone on its side changes. Moving the other
 * end leaves the stored string as it was, so a range saved before this control
 * existed is not narrowed by a click that was about something else. A soft
 * zone, though, is placed against the core as drawn, and stored beside a
 * clamped core it could land on it (a stored 6 drawn as 7, with a soft limit of
 * 6), which the database refuses: so that end is saved as drawn.
 */
export function ageGateWrites(read: AgeGate, next: AgeGate): Partial<AgeGateFields> {
  const belowChanged = next.softMin !== read.softMin;
  const aboveChanged = next.softMax !== read.softMax;
  return {
    ...(next.coreMin !== read.coreMin || belowChanged
      ? { minAge: String(next.coreMin) }
      : {}),
    ...(next.coreMax !== read.coreMax || aboveChanged
      ? { maxAge: String(next.coreMax) }
      : {}),
    ...(belowChanged ? { softMinAge: next.softMin } : {}),
    ...(aboveChanged ? { softMaxAge: next.softMax } : {}),
  };
}

function parseAge(raw: string): number {
  const age = Number(raw);
  if (raw.trim() === "" || !Number.isInteger(age)) {
    throw new Error(`An age gate needs a whole-number age, got "${raw}"`);
  }
  return age;
}

/**
 * The ages a handle may take, given where the others stand.
 *
 * A core handle may not pass its partner (an equal pair is a one-year range)
 * and is otherwise bounded by the product range alone: moving into a soft zone
 * pushes the zone outward rather than stopping the core (`moveHandle`). A soft
 * handle stays strictly outside the core and inside the enrolment range.
 */
export function handleBounds(
  gate: AgeGate,
  handle: AgeGateHandle,
): { min: number; max: number } {
  switch (handle) {
    case "softMin":
      return { min: MIN_ENROLLMENT_AGE, max: gate.coreMin - 1 };
    case "coreMin":
      return { min: MIN_PRODUCT_AGE, max: gate.coreMax };
    case "coreMax":
      return { min: gate.coreMin, max: MAX_PRODUCT_AGE };
    case "softMax":
      return { min: gate.coreMax + 1, max: MAX_ENROLLMENT_AGE };
  }
}

/**
 * Move one handle to an age, clamped to its bounds.
 *
 * A core end that moves into its soft zone pushes the soft handle ahead of it,
 * so the zone keeps at least one year and soft stays wider than hard. A core end
 * moving away leaves the soft handle where it stands, which widens the zone:
 * the soft limit is an age the admin chose, not a distance from the core.
 */
export function moveHandle(
  gate: AgeGate,
  handle: AgeGateHandle,
  age: number,
): AgeGate {
  const { min, max } = handleBounds(gate, handle);
  const next = clamp(age, min, max);
  switch (handle) {
    case "softMin":
      return gate.softMin === null ? gate : { ...gate, softMin: next };
    case "softMax":
      return gate.softMax === null ? gate : { ...gate, softMax: next };
    case "coreMin":
      return {
        ...gate,
        coreMin: next,
        softMin: gate.softMin === null ? null : Math.min(gate.softMin, next - 1),
      };
    case "coreMax":
      return {
        ...gate,
        coreMax: next,
        softMax: gate.softMax === null ? null : Math.max(gate.softMax, next + 1),
      };
  }
}

/**
 * Add or remove the soft zone at one end. A new zone starts one year wide,
 * right against the core, which the enrolment padding always leaves room for.
 */
export function setSoftEnd(gate: AgeGate, end: AgeGateEnd, on: boolean): AgeGate {
  if (end === "below") {
    return { ...gate, softMin: on ? gate.coreMin - 1 : null };
  }
  return { ...gate, softMax: on ? gate.coreMax + 1 : null };
}

/**
 * Where an end's soft-zone toggle stands, as a position in ages: halfway
 * between the core end and the next age outward. It is the same spot whether
 * the end is hard or soft, so the toggle stays put as it switches, and a soft
 * zone growing outward leaves it beside the core knob rather than taking it
 * along with the soft handle.
 */
export function softToggleAt(gate: AgeGate, end: AgeGateEnd): number {
  return end === "below" ? gate.coreMin - 0.5 : gate.coreMax + 0.5;
}

/**
 * The age a key takes a handle to, or null for a key the slider does not use.
 *
 * Arrows step a year (left and down are younger), PageUp and PageDown step
 * `AGE_PAGE_STEP`, and Home and End go to the handle's own bounds, which for a
 * core handle facing its partner means meeting it.
 */
export function keyTargetAge(
  gate: AgeGate,
  handle: AgeGateHandle,
  key: string,
): number | null {
  const age = gate[handle];
  if (age === null) return null;
  const { min, max } = handleBounds(gate, handle);
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return age - 1;
    case "ArrowRight":
    case "ArrowUp":
      return age + 1;
    case "PageDown":
      return age - AGE_PAGE_STEP;
    case "PageUp":
      return age + AGE_PAGE_STEP;
    case "Home":
      return min;
    case "End":
      return max;
    default:
      return null;
  }
}

/** Which zone an age on the line falls in. */
export type AgeZone = "core" | "soft" | "out";

export function zoneOf(gate: AgeGate, age: number): AgeZone {
  if (age >= gate.coreMin && age <= gate.coreMax) return "core";
  if (gate.softMin !== null && age >= gate.softMin && age < gate.coreMin) {
    return "soft";
  }
  if (gate.softMax !== null && age <= gate.softMax && age > gate.coreMax) {
    return "soft";
  }
  return "out";
}

/** One end of the gate in words: soft from an age, or hard beyond the core. */
export type AgeGateEndSummary =
  | { kind: "soft"; age: number }
  | { kind: "hard"; age: number };

/**
 * The gate as the facts its summary line states, for the caller to word.
 *
 * A soft end names the furthest age it admits; a hard end names the core age it
 * stops at, so "hard above 13" reads true whatever the line looks like.
 */
export interface AgeGateSummary {
  core: { kind: "range"; min: number; max: number } | { kind: "single"; age: number };
  below: AgeGateEndSummary;
  above: AgeGateEndSummary;
}

export function summarizeAgeGate(gate: AgeGate): AgeGateSummary {
  return {
    core:
      gate.coreMin === gate.coreMax
        ? { kind: "single", age: gate.coreMin }
        : { kind: "range", min: gate.coreMin, max: gate.coreMax },
    below:
      gate.softMin === null
        ? { kind: "hard", age: gate.coreMin }
        : { kind: "soft", age: gate.softMin },
    above:
      gate.softMax === null
        ? { kind: "hard", age: gate.coreMax }
        : { kind: "soft", age: gate.softMax },
  };
}

/**
 * A stored product's soft limits, youngest first, each worded on the details
 * page as the summary line words a soft end. A hard end has no entry.
 */
export function productSoftLimits(product: {
  soft_min_age: number | null;
  soft_max_age: number | null;
}): { side: AgeGateEnd; age: number }[] {
  return [
    ...(product.soft_min_age === null
      ? []
      : [{ side: "below" as const, age: product.soft_min_age }]),
    ...(product.soft_max_age === null
      ? []
      : [{ side: "above" as const, age: product.soft_max_age }]),
  ];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
