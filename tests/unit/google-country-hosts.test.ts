import { describe, expect, it } from "vitest";

import { GOOGLE_COUNTRY_HOSTS } from "@/lib/google-country-hosts";

describe("GOOGLE_COUNTRY_HOSTS", () => {
  it("lists hosts", () => {
    expect(GOOGLE_COUNTRY_HOSTS.length).toBeGreaterThan(0);
  });

  // The form Google's CSP guidance gives, so every subdomain of each country
  // domain is covered, not only www.
  it("names only https://*.google.<tld> patterns", () => {
    for (const host of GOOGLE_COUNTRY_HOSTS) {
      const [scheme, tld] = host.split("://*.google.");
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

  // The proxy names *.google.com by hand beside the list.
  it("leaves out *.google.com", () => {
    expect(GOOGLE_COUNTRY_HOSTS).not.toContain("https://*.google.com");
  });
});
