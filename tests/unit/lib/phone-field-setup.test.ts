import { afterEach, describe, expect, it, vi } from "vitest";

const requestHeaders = vi.hoisted(() => ({ current: new Headers() }));
const requestLocale = vi.hoisted(() => ({ current: "en" }));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(requestHeaders.current),
}));
vi.mock("next-intl/server", () => ({
  getLocale: () => Promise.resolve(requestLocale.current),
}));

import { phoneStartCountry, VISITOR_COUNTRY_HEADER } from "@/lib/phone-field-setup";
import { readPhoneFieldSetup } from "@/lib/phone-field-setup.server";

describe("phoneStartCountry", () => {
  it("starts on the visitor's country when the header names one", () => {
    expect(phoneStartCountry("FR")).toBe("FR");
    expect(phoneStartCountry("FI")).toBe("FI");
    // Not one of the countries listed first: every country is a start.
    expect(phoneStartCountry("DE")).toBe("DE");
  });

  it("starts on no country when the header is missing", () => {
    expect(phoneStartCountry(null)).toBeUndefined();
    expect(phoneStartCountry(undefined)).toBeUndefined();
    expect(phoneStartCountry("")).toBeUndefined();
  });

  it("starts on no country when the header names none the field knows", () => {
    // Vercel's value for a country it could not work out.
    expect(phoneStartCountry("XX")).toBeUndefined();
    // Vercel sends upper case; anything else is not its header.
    expect(phoneStartCountry("fr")).toBeUndefined();
    expect(phoneStartCountry("FRA")).toBeUndefined();
    expect(phoneStartCountry(" FR")).toBeUndefined();
  });
});

describe("readPhoneFieldSetup", () => {
  afterEach(() => {
    requestHeaders.current = new Headers();
    requestLocale.current = "en";
  });

  it("starts on the header's country with the page's country names", async () => {
    requestHeaders.current = new Headers({ [VISITOR_COUNTRY_HEADER]: "FR" });
    requestLocale.current = "fi";

    const setup = await readPhoneFieldSetup();

    expect(setup.defaultCountry).toBe("FR");
    expect(setup.labels?.FR).toBe("Ranska");
  });

  it("does not take a country from the page's language", async () => {
    requestLocale.current = "sv";

    const setup = await readPhoneFieldSetup();

    expect(setup.defaultCountry).toBeUndefined();
    expect(setup.labels?.SE).toBe("Sverige");
  });

  it.each([
    ["fi", "Saksa"],
    ["sv", "Tyskland"],
    ["fr", "Allemagne"],
  ])("loads the %s country names", async (locale, germany) => {
    requestLocale.current = locale;
    expect((await readPhoneFieldSetup()).labels?.DE).toBe(germany);
  });

  it.each(["en", "tlh"])("leaves %s on the library's English names", async (locale) => {
    requestLocale.current = locale;
    expect((await readPhoneFieldSetup()).labels).toBeUndefined();
  });
});
