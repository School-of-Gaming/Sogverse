import { describe, expect, it } from "vitest";
import { groupLabel, ordinalToLetters } from "@/lib/group-label";

const asGroup = (letter: string) => `Group ${letter}`;

describe("groupLabel", () => {
  it("shows a name whenever there is one, whatever the ordinal", () => {
    expect(groupLabel({ name: "Dragons", fallbackOrdinal: null }, asGroup)).toBe("Dragons");
  });

  it("labels an unnamed group among several by its letter, through the formatter", () => {
    expect(groupLabel({ name: null, fallbackOrdinal: 2 }, asGroup)).toBe("Group B");
    expect(groupLabel({ name: null, fallbackOrdinal: 2 }, (l) => `Ryhmä ${l}`)).toBe("Ryhmä B");
  });

  it("shows nothing for a product's only group, unnamed", () => {
    expect(groupLabel({ name: null, fallbackOrdinal: null }, asGroup)).toBeNull();
  });
});

describe("ordinalToLetters", () => {
  it.each([
    [1, "A"],
    [2, "B"],
    [26, "Z"],
    [27, "AA"],
    [28, "AB"],
    [52, "AZ"],
    [53, "BA"],
    [702, "ZZ"],
    [703, "AAA"],
  ])("turns %i into %s", (ordinal, letters) => {
    expect(ordinalToLetters(ordinal)).toBe(letters);
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses %s", (ordinal) => {
    expect(() => ordinalToLetters(ordinal)).toThrow(RangeError);
  });
});
