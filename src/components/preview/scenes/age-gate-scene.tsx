"use client";

import { useState } from "react";
import { useLocale } from "next-intl";
import { AudienceSection } from "@/components/admin/products/sections/audience-section";
import {
  initialState,
  type FormState,
} from "@/components/admin/products/product-form-state";
import { PRODUCT_TYPE_CONFIG } from "@/components/admin/products/product-type-config";
import { resolveLocale } from "@/lib/constants/locales";

/**
 * The age gate prototype, in the product form's audience section.
 *
 * The live section body over a club's new-product state, seeded per scenario.
 * It renders that section alone rather than the whole form: the form's other
 * sections reach the image catalogue and its create path writes, and the age
 * line is the only thing under review. Every handle and toggle works against
 * local state, so each scenario is a starting point rather than the only state
 * it can show.
 */

export const AGE_GATE_SCENARIOS = [
  "hard",
  "soft-below",
  "soft-both",
  "one-year",
] as const;

export type AgeGateSceneScenario = (typeof AGE_GATE_SCENARIOS)[number];

export function isAgeGateScenario(s: string): s is AgeGateSceneScenario {
  return (AGE_GATE_SCENARIOS as readonly string[]).includes(s);
}

const SEEDS: Record<
  AgeGateSceneScenario,
  Pick<FormState, "minAge" | "maxAge" | "softMinAge" | "softMaxAge">
> = {
  hard: { minAge: "9", maxAge: "13", softMinAge: null, softMaxAge: null },
  "soft-below": { minAge: "9", maxAge: "13", softMinAge: 8, softMaxAge: null },
  "soft-both": { minAge: "9", maxAge: "13", softMinAge: 8, softMaxAge: 15 },
  "one-year": { minAge: "13", maxAge: "13", softMinAge: 12, softMaxAge: null },
};

const CONFIG = PRODUCT_TYPE_CONFIG.consumer_club;

export function AgeGateScene({ scenario }: { scenario: AgeGateSceneScenario }) {
  // Keyed by scenario so stepping between them starts each from its own seed
  // rather than from whatever the last one was dragged to.
  return <AgeGateSceneBody key={scenario} scenario={scenario} />;
}

function AgeGateSceneBody({ scenario }: { scenario: AgeGateSceneScenario }) {
  const uiLocale = resolveLocale(useLocale());
  const [state, setState] = useState<FormState>(() => ({
    ...initialState(CONFIG, uiLocale),
    ...SEEDS[scenario],
  }));
  return <AudienceSection state={state} setState={setState} config={CONFIG} />;
}
