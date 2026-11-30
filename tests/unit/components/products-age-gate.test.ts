import { describe, expect, it } from "vitest";
import {
  AGE_LINE_AGES,
  ageGateWrites,
  ageToFraction,
  fractionToAge,
  keyTargetAge,
  moveHandle,
  readAgeGate,
  setSoftEnd,
  summarizeAgeGate,
  zoneOf,
  type AgeGate,
} from "@/components/admin/products/age-gate";
import {
  MAX_ENROLLMENT_AGE,
  MAX_PRODUCT_AGE,
  MIN_ENROLLMENT_AGE,
  MIN_PRODUCT_AGE,
} from "@/lib/constants/gamer-age";

const HARD: AgeGate = { coreMin: 9, coreMax: 13, softMin: null, softMax: null };

describe("readAgeGate", () => {
  it("reads the form's strings as the core, with no soft ends", () => {
    expect(
      readAgeGate({ minAge: "9", maxAge: "13", softMinAge: null, softMaxAge: null }),
    ).toEqual(HARD);
  });

  it("clamps a stored range outside the product range onto the line", () => {
    expect(
      readAgeGate({ minAge: "0", maxAge: "99", softMinAge: null, softMaxAge: null }),
    ).toEqual({
      coreMin: MIN_PRODUCT_AGE,
      coreMax: MAX_PRODUCT_AGE,
      softMin: null,
      softMax: null,
    });
  });

  it("throws on a blank age rather than drawing one", () => {
    expect(() =>
      readAgeGate({ minAge: "", maxAge: "13", softMinAge: null, softMaxAge: null }),
    ).toThrow();
  });
});

describe("ageGateWrites", () => {
  // Stored before the line existed: 18 is past the product range, so the line
  // draws it as 17.
  const fields = { minAge: "13", maxAge: "18", softMinAge: null, softMaxAge: null };
  const read = readAgeGate(fields);

  it("writes only the soft end a toggle adds, leaving a clamped core as stored", () => {
    expect(ageGateWrites(read, setSoftEnd(read, "below", true))).toEqual({
      softMinAge: 12,
    });
    expect(ageGateWrites(read, setSoftEnd(read, "above", true))).toEqual({
      softMaxAge: 18,
    });
  });

  it("writes only the core end whose handle moved", () => {
    expect(ageGateWrites(read, moveHandle(read, "coreMin", 11))).toEqual({
      minAge: "11",
    });
    expect(ageGateWrites(read, moveHandle(read, "coreMax", 15))).toEqual({
      maxAge: "15",
    });
  });

  it("writes a soft end the core pushed along with the core end", () => {
    const soft = { ...HARD, softMin: 8 };
    expect(ageGateWrites(soft, moveHandle(soft, "coreMin", 8))).toEqual({
      minAge: "8",
      softMinAge: 7,
    });
  });

  it("writes nothing for a gate that did not change", () => {
    expect(ageGateWrites(read, read)).toEqual({});
  });
});

describe("moveHandle", () => {
  it("stops a core handle at its partner, allowing a one-year range", () => {
    expect(moveHandle(HARD, "coreMin", 15)).toMatchObject({ coreMin: 13, coreMax: 13 });
    expect(moveHandle(HARD, "coreMax", 4)).toMatchObject({ coreMin: 9, coreMax: 9 });
  });

  it("bounds the core by the product range", () => {
    expect(moveHandle(HARD, "coreMin", 0).coreMin).toBe(MIN_PRODUCT_AGE);
    expect(moveHandle(HARD, "coreMax", 99).coreMax).toBe(MAX_PRODUCT_AGE);
  });

  it("bounds a soft handle by the enrolment range and the core", () => {
    const soft = { ...HARD, softMin: 8, softMax: 14 };
    expect(moveHandle(soft, "softMin", 0).softMin).toBe(MIN_ENROLLMENT_AGE);
    expect(moveHandle(soft, "softMin", 11).softMin).toBe(8);
    expect(moveHandle(soft, "softMax", 99).softMax).toBe(MAX_ENROLLMENT_AGE);
    expect(moveHandle(soft, "softMax", 10).softMax).toBe(14);
  });

  it("pushes a soft zone outward when the core moves into it", () => {
    const soft = { ...HARD, softMin: 8, softMax: 14 };
    expect(moveHandle(soft, "coreMin", 7)).toMatchObject({ coreMin: 7, softMin: 6 });
    expect(moveHandle(soft, "coreMax", 17)).toMatchObject({ coreMax: 17, softMax: 18 });
  });

  it("leaves a soft handle where it stands when the core moves away", () => {
    const soft = { ...HARD, softMin: 8 };
    expect(moveHandle(soft, "coreMin", 11)).toMatchObject({ coreMin: 11, softMin: 8 });
  });

  it("does nothing to a soft end that does not exist", () => {
    expect(moveHandle(HARD, "softMin", 7)).toBe(HARD);
  });
});

describe("setSoftEnd", () => {
  it("adds a one-year zone against the core and takes it away again", () => {
    const below = setSoftEnd(HARD, "below", true);
    expect(below.softMin).toBe(8);
    expect(setSoftEnd(below, "below", false).softMin).toBeNull();
    expect(setSoftEnd(HARD, "above", true).softMax).toBe(14);
  });

  it("always has room, even with the core at the ends of the product range", () => {
    const widest = { ...HARD, coreMin: MIN_PRODUCT_AGE, coreMax: MAX_PRODUCT_AGE };
    expect(setSoftEnd(widest, "below", true).softMin).toBe(MIN_ENROLLMENT_AGE);
    expect(setSoftEnd(widest, "above", true).softMax).toBe(MAX_ENROLLMENT_AGE);
  });
});

describe("keyTargetAge", () => {
  it("steps by a year, a page, or to the handle's bounds", () => {
    expect(keyTargetAge(HARD, "coreMin", "ArrowLeft")).toBe(8);
    expect(keyTargetAge(HARD, "coreMin", "ArrowUp")).toBe(10);
    expect(keyTargetAge(HARD, "coreMax", "PageUp")).toBe(16);
    expect(keyTargetAge(HARD, "coreMin", "Home")).toBe(MIN_PRODUCT_AGE);
    expect(keyTargetAge(HARD, "coreMin", "End")).toBe(13);
    expect(keyTargetAge(HARD, "coreMin", "Enter")).toBeNull();
  });
});

describe("the line's geometry", () => {
  it("spans the enrolment range", () => {
    expect(AGE_LINE_AGES[0]).toBe(MIN_ENROLLMENT_AGE);
    expect(AGE_LINE_AGES.at(-1)).toBe(MAX_ENROLLMENT_AGE);
  });

  it("round-trips every age through a handle's position on either edge", () => {
    for (const age of AGE_LINE_AGES) {
      expect(fractionToAge(ageToFraction(age, "start"), "start")).toBe(age);
      expect(fractionToAge(ageToFraction(age, "end"), "end")).toBe(age);
    }
  });

  it("places a one-year core's two handles a cell apart", () => {
    expect(ageToFraction(9, "end") - ageToFraction(9, "start")).toBeCloseTo(
      1 / AGE_LINE_AGES.length,
    );
  });
});

describe("zones and the summary", () => {
  const gate = { ...HARD, softMin: 8 };

  it("puts each age in its zone", () => {
    expect(zoneOf(gate, 7)).toBe("out");
    expect(zoneOf(gate, 8)).toBe("soft");
    expect(zoneOf(gate, 9)).toBe("core");
    expect(zoneOf(gate, 13)).toBe("core");
    expect(zoneOf(gate, 14)).toBe("out");
  });

  it("states a soft end by its furthest age and a hard end by the core's", () => {
    expect(summarizeAgeGate(gate)).toEqual({
      core: { kind: "range", min: 9, max: 13 },
      below: { kind: "soft", age: 8 },
      above: { kind: "hard", age: 13 },
    });
  });

  it("states a one-year core as a single age", () => {
    expect(summarizeAgeGate({ ...HARD, coreMax: 9 }).core).toEqual({
      kind: "single",
      age: 9,
    });
  });
});
