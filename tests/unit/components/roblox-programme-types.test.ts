import { describe, expect, it } from "vitest";
import { SHOP_PRODUCT_TYPES } from "@/components/public/products/shop-categories";
import { PROGRAMME_PRODUCT_TYPES } from "@/components/roblox/programme-filters";

/**
 * The Roblox programme runs its own try-it-free sessions as free events, so its
 * carousel draws from every shop type but the trial (owner ruling, 2026-12-11).
 */
describe("the Roblox programme's product types", () => {
  it("leaves the trial out", () => {
    expect(PROGRAMME_PRODUCT_TYPES).not.toContain("trial");
  });

  it("keeps every other shop type", () => {
    expect(PROGRAMME_PRODUCT_TYPES).toEqual(
      SHOP_PRODUCT_TYPES.filter((type) => type !== "trial"),
    );
    expect(SHOP_PRODUCT_TYPES).toContain("trial");
  });
});
