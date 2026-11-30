import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { isValidPhoneNumber, type Country, type Labels } from "react-phone-number-input";
import svLabels from "react-phone-number-input/locale/sv.json";
import { InternationalPhoneInput } from "@/components/ui/phone-input";

/** The field reads only the page's locale from next-intl, never a message. */
function inLocale(locale: string, ui: ReactElement) {
  return (
    <NextIntlClientProvider locale={locale} messages={{}}>
      {ui}
    </NextIntlClientProvider>
  );
}

function renderField(
  defaultCountry: Country | undefined,
  { value, locale = "en", labels }: { value?: string; locale?: string; labels?: Labels } = {},
) {
  const onChange = vi.fn<(value: string | undefined) => void>();
  const view = render(
    inLocale(
      locale,
      <InternationalPhoneInput
        id="phone"
        defaultCountry={defaultCountry}
        labels={labels}
        value={value}
        onChange={onChange}
      />,
    ),
  );
  const input = view.container.querySelector<HTMLInputElement>("#phone");
  if (!input) throw new Error("no #phone");
  return { input, onChange };
}

/**
 * The drawn flag, by its country name. Queried off the DOM rather than by role:
 * the library hides the flag from assistive technology, since the select
 * beside it already names the country.
 */
function flag(countryName: string): Element | null {
  return document.querySelector(`.PhoneInputCountryIcon img[alt="${countryName}"]`);
}

/** The country the field's dropdown has selected; "ZZ" is International. */
function selectedCountry(): string {
  return screen.getByRole<HTMLSelectElement>("combobox").value;
}

function optionValues(): string[] {
  return screen.getAllByRole<HTMLOptionElement>("option").map((option) => option.value);
}

describe("InternationalPhoneInput", () => {
  it("reads a national number in the visitor's country", () => {
    const { input, onChange } = renderField("FR");
    expect(input.value).toBe("+33");
    // A French number typed the French way, after the prefilled code.
    fireEvent.change(input, { target: { value: "+33 06 12 34 56 78" } });
    expect(onChange).toHaveBeenLastCalledWith("+33612345678");
  });

  it("starts on no country, and a national number typed there is not valid anywhere", () => {
    const { input, onChange } = renderField(undefined);
    expect(selectedCountry()).toBe("ZZ");
    expect(input.value).toBe("");

    fireEvent.change(input, { target: { value: "06 12 34 56 78" } });

    const value = onChange.mock.lastCall?.[0];
    expect(value).toBe("+0612345678");
    expect(isValidPhoneNumber(value ?? "")).toBe(false);
  });

  it("takes a number from a country it does not list first, and loads its flag", async () => {
    const { input, onChange } = renderField(undefined);
    await act(async () => {
      fireEvent.change(input, { target: { value: "+49 151 23456789" } });
    });

    const value = onChange.mock.lastCall?.[0];
    expect(value).toBe("+4915123456789");
    expect(isValidPhoneNumber(value ?? "")).toBe(true);
    expect(selectedCountry()).toBe("DE");
    // Germany is not listed first, so its flag is fetched rather than bundled.
    await waitFor(() => expect(flag("Germany")).not.toBeNull());
  });

  it("keeps a saved number's own country whatever the starting country", async () => {
    await act(async () => {
      render(
        inLocale(
          "en",
          <InternationalPhoneInput
            defaultCountry="FI"
            labels={undefined}
            value="+4915123456789"
            onChange={vi.fn()}
          />,
        ),
      );
    });
    expect(selectedCountry()).toBe("DE");
    await waitFor(() => expect(flag("Germany")).not.toBeNull());
  });

  it("offers every country, the listed-first ones at the top", () => {
    renderField(undefined);
    const options = optionValues();
    expect(options.slice(0, 7)).toEqual(["ZZ", "FI", "FR", "GB", "SE", "US", "|"]);
    expect(options.length).toBeGreaterThan(200);
  });

  it("sorts the other countries in the page's language, whatever the runtime's", () => {
    // Swedish puts Å and Ö after Z; the runtime here sorts as English would.
    renderField(undefined, { locale: "sv", labels: svLabels });
    const options = optionValues();
    const zimbabwe = options.indexOf("ZW");
    expect(zimbabwe).toBeGreaterThan(7);
    // Åland and Österrike (Austria) come after Zimbabwe, not among the A's and O's.
    expect(options.indexOf("AX")).toBeGreaterThan(zimbabwe);
    expect(options.indexOf("AT")).toBeGreaterThan(zimbabwe);
  });
});
