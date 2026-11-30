/**
 * The age gate scene's scenarios, in a module with no client directive: the
 * renderer narrows a URL slug on the server, and a guard exported from the
 * client scene file cannot be called there.
 */
export const AGE_GATE_SCENARIOS = [
  "hard",
  "soft-below",
  "soft-both",
  "one-year",
] as const;

export type AgeGateSceneScenario = (typeof AGE_GATE_SCENARIOS)[number];

export function isAgeGateScenario(
  value: string,
): value is AgeGateSceneScenario {
  return AGE_GATE_SCENARIOS.some((scenario) => scenario === value);
}
