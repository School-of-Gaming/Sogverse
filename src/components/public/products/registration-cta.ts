"use client";

import { useTranslations } from "next-intl";
import {
  registrationCtaKind,
  type RegistrationState,
} from "./derive-registration-state";

// CTA derivation for the browse-card layer. Returns `null` when the card
// should hide its CTA entirely (ended). Returns `{ kind: "disabled" }` for
// states where the action exists conceptually but isn't usable (full_closed,
// closed_post). Otherwise returns a primary "View" CTA regardless of which
// actionable state we're in.
//
// `kind` tells the card whether this is an offer or a statement of fact — the
// browse card renders the first as a worded hint with a chevron and the second
// as muted text; `labelText` is pre-resolved so the card doesn't need to know
// the i18n keys.
export interface RegistrationCta {
  kind: "primary" | "disabled";
  labelText: string;
}

export function useRegistrationCta(
  state: RegistrationState,
): RegistrationCta | null {
  const t = useTranslations("productBrowse.card");

  // The state→behaviour decision lives in `registrationCtaKind`; this hook
  // only resolves the matching label. Every primary state shares the same
  // "View" wording so the openable cards read identically row-to-row — the
  // seat-availability bar and the footer carry the state signal, not the CTA.
  const kind = registrationCtaKind(state);
  if (kind === null) return null;
  if (kind === "disabled") {
    // Two states share the muted dead-end label; the words say which —
    // "Full" (no seats) vs. a closed booking window, which closes only once
    // the last session has ended ("Already over").
    return {
      kind,
      labelText:
        state.kind === "closed_post" ? t("alreadyEnded") : t("fullDisabled"),
    };
  }
  return { kind, labelText: t("viewDetails") };
}
