/**
 * What a group is called wherever it is shown.
 *
 * A group's name is NULL when it was never named. A name, once set, is always
 * shown. An unnamed group shows no name when it is its product's only group,
 * and among several it is labelled by its place in the product's groups by
 * creation order — the database's `fallback_ordinal`, NULL in both of the other
 * cases — as a letter, in the reader's language through the shared
 * `common.groupFallbackName` message ("Group {letter}").
 */

import { z } from "zod";

/** A group's `fallback_ordinal` as every read carries it on the wire. */
export const groupFallbackOrdinal = z.number().int().positive().nullable();

/** The two fields every group read carries for its label. */
export interface GroupNaming {
  name: string | null;
  fallbackOrdinal: number | null;
}

/**
 * Turns the letter into the reader's label, e.g.
 * `(letter) => t("groupFallbackName", { letter })` with a `common` translator.
 */
export type GroupFallbackFormatter = (letter: string) => string;

/**
 * The group's label, or null when it shows none: its name when it has one,
 * else its fallback letter formatted for the reader, else nothing.
 */
export function groupLabel(
  group: GroupNaming,
  formatFallback: GroupFallbackFormatter,
): string | null {
  if (group.name !== null) return group.name;
  if (group.fallbackOrdinal !== null) {
    return formatFallback(ordinalToLetters(group.fallbackOrdinal));
  }
  return null;
}

/**
 * A 1-based place as spreadsheet column letters: 1 is A, 26 is Z, 27 is AA,
 * 52 is AZ, 703 is AAA. Throws on anything but a positive integer, which no
 * group's place can be.
 */
export function ordinalToLetters(ordinal: number): string {
  if (!Number.isInteger(ordinal) || ordinal < 1) {
    throw new RangeError(`A group's place is a positive integer, not ${ordinal}`);
  }
  let letters = "";
  let rest = ordinal;
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    letters = String.fromCharCode(65 + digit) + letters;
    rest = (rest - 1 - digit) / 26;
  }
  return letters;
}
