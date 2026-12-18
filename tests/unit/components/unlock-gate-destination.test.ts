import { describe, it, expect } from "vitest";

import { resolveUnlockDestination } from "@/components/pin/unlock-gate";
import { ROUTES } from "@/lib/constants/routes";

/**
 * Where entering the parent PIN sends the reader.
 *
 * Two properties, and the second is why this file exists. The target is the
 * **raw, localized** path the proxy's bounce carried, so the parent returns to
 * the page they were on rather than to its English twin — and the loop guard
 * that drops the gate itself therefore has to *normalize* before comparing,
 * because `/fi/parent/unlock` is not string-equal to the route it names. With
 * the comparison left raw, unlocking navigated straight back to the gate.
 */
describe("resolveUnlockDestination", () => {
  it("returns a localized target untouched", () => {
    expect(resolveUnlockDestination("/fi/kauppa")).toBe("/fi/kauppa");
  });

  it("drops the gate itself under a locale prefix", () => {
    for (const locale of ["en", "fi", "sv"]) {
      expect(resolveUnlockDestination(`/${locale}/parent/unlock`)).toBe(
        ROUTES.customer.dashboard,
      );
    }
  });

  it("keeps the query the parent had, such as a shop trial's date", () => {
    const product = "/fi/kauppa/5b0f1c2e-8d4a-4f6b-9c3e-2a7d1e0b4f58?date=2026-12-26";
    expect(resolveUnlockDestination(product)).toBe(product);
  });

  it("drops the gate when it carries a query of its own", () => {
    expect(
      resolveUnlockDestination("/fi/parent/unlock?redirect=%2Ffi%2Fkauppa"),
    ).toBe(ROUTES.customer.dashboard);
  });

  it("drops the gate on its bare path too", () => {
    expect(resolveUnlockDestination(ROUTES.customer.unlock)).toBe(
      ROUTES.customer.dashboard,
    );
  });

  it("falls back to the dashboard for a missing or off-origin target", () => {
    for (const target of [null, "https://evil.example/x", "//evil.example"]) {
      expect(resolveUnlockDestination(target)).toBe(
        ROUTES.customer.dashboard,
      );
    }
  });
});
