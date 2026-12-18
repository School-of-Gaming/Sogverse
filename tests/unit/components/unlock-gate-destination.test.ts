import { describe, it, expect } from "vitest";

import { resolveReturnTarget } from "@/lib/navigation/return-target";

/**
 * Where entering the parent PIN sends the reader: the return target the
 * proxy's bounce carried, read as a return target, or the dashboard when that
 * reads as none.
 *
 * Two properties, and the second is why this file exists. The target is the
 * **raw, localized** path the proxy's bounce carried, so the parent returns to
 * the page they were on rather than to its English twin — and the gate itself
 * is never a target, under any locale prefix and with any query, so unlocking
 * can never navigate straight back to the gate it just left.
 */
describe("the unlock gate's return target", () => {
  it("returns a localized target untouched", () => {
    expect(resolveReturnTarget("/fi/kauppa")).toBe("/fi/kauppa");
  });

  it("is never the gate itself under a locale prefix", () => {
    for (const locale of ["en", "fi", "sv"]) {
      expect(resolveReturnTarget(`/${locale}/parent/unlock`)).toBeNull();
    }
  });

  it("keeps the query the parent had, such as a shop trial's date", () => {
    const product = "/fi/kauppa/5b0f1c2e-8d4a-4f6b-9c3e-2a7d1e0b4f58?date=2026-12-26";
    expect(resolveReturnTarget(product)).toBe(product);
  });

  it("is never the gate when it carries a query of its own", () => {
    expect(resolveReturnTarget("/fi/parent/unlock?redirect=%2Ffi%2Fkauppa")).toBeNull();
  });

  it("is never the gate on its bare path", () => {
    expect(resolveReturnTarget("/parent/unlock")).toBeNull();
  });

  it("is none for a missing or off-origin target", () => {
    for (const target of [null, "https://evil.example/x", "//evil.example"]) {
      expect(resolveReturnTarget(target)).toBeNull();
    }
  });
});
