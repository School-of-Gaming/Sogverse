import { afterAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";

/**
 * **Where the parent unlock gate lands**, through the real return-target
 * reader: the page the parent was sent away from, its query kept, or the
 * parent dashboard when the URL carries none or one that is not a page to
 * return to. The PIN pad stands in as a single button, since what the pad
 * asks is its own tests' business and this one is about the leg after it.
 */

vi.mock("@/services/pin/pin.queries", () => ({
  usePinIsSet: () => ({ data: true }),
}));

vi.mock("@/components/pin/pin-unlock-flow", () => ({
  PinUnlockFlow: ({ onUnlocked }: { onUnlocked: () => void }) => (
    <button type="button" onClick={onUnlocked}>
      unlock
    </button>
  ),
}));

import { UnlockGate } from "@/components/pin/unlock-gate";

// The gate reads its target off `window.location.search` and leaves with
// `window.location.href = …`, which jsdom cannot follow; a plain object stands
// in so the URL can be set and the destination read back.
const realLocation = window.location;
afterAll(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: realLocation,
  });
});

function unlockFrom(search: string): string {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { href: `http://localhost/fi/parent/unlock${search}`, search },
  });
  const view = render(<UnlockGate initialPinIsSet />);
  fireEvent.click(view.getByRole("button", { name: "unlock" }));
  view.unmount();
  return window.location.href;
}

describe("where the unlock gate lands", () => {
  it("lands on the page the parent was sent away from, with its query", () => {
    const target = "/fi/kauppa/5b0f1c2e-8d4a-4f6b-9c3e-2a7d1e0b4f58?date=2026-12-26";
    expect(unlockFrom(`?redirect=${encodeURIComponent(target)}`)).toBe(target);
  });

  it("lands on the parent dashboard without a target", () => {
    expect(unlockFrom("")).toBe("/parent");
  });

  it.each([
    ["off-site", "https://evil.example/fi/parent"],
    ["the gate itself", "/fi/parent/unlock"],
    ["not a page", "/api/auth/signout"],
  ])("lands on the parent dashboard for a target that is %s", (_kind, target) => {
    expect(unlockFrom(`?redirect=${encodeURIComponent(target)}`)).toBe("/parent");
  });
});
