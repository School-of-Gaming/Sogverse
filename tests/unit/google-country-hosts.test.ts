import { describe, expect, it } from "vitest";

import { GOOGLE_COUNTRY_HOSTS } from "@/lib/google-country-hosts";

describe("GOOGLE_COUNTRY_HOSTS", () => {
  it("lists hosts", () => {
    expect(GOOGLE_COUNTRY_HOSTS.length).toBeGreaterThan(0);
  });

  it("names only www.google.<tld> origins", () => {
    for (const host of GOOGLE_COUNTRY_HOSTS) {
      const [scheme, tld] = host.split("://www.google.");
      expect(scheme).toBe("https");
      const labels = tld.split(".");
      expect(labels.length).toBeLessThanOrEqual(2);
      for (const label of labels) {
        expect(label).toMatch(/^[a-z]{2,}$/);
      }
    }
  });

  it("names each host once", () => {
    expect(new Set(GOOGLE_COUNTRY_HOSTS).size).toBe(GOOGLE_COUNTRY_HOSTS.length);
  });

  // The proxy names www.google.com by hand beside the list.
  it("leaves out www.google.com", () => {
    expect(GOOGLE_COUNTRY_HOSTS).not.toContain("https://www.google.com");
  });
});
