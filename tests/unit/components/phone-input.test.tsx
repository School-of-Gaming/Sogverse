import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { isValidPhoneNumber, type Country } from "react-phone-number-input";
import { InternationalPhoneInput } from "@/components/ui/phone-input";

function renderField(defaultCountry: Country | undefined, value?: string) {
  const onChange = vi.fn<(value: string | undefined) => void>();
  const view = render(
    <InternationalPhoneInput
      id="phone"
      defaultCountry={defaultCountry}
      labels={undefined}
      value={value}
      onChange={onChange}
    />,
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
        <InternationalPhoneInput
          defaultCountry="FI"
          labels={undefined}
          value="+4915123456789"
          onChange={vi.fn()}
        />,
      );
    });
    expect(selectedCountry()).toBe("DE");
    await waitFor(() => expect(flag("Germany")).not.toBeNull());
  });

  it("offers every country, the listed-first ones at the top", () => {
    renderField(undefined);
    const options = screen
      .getAllByRole<HTMLOptionElement>("option")
      .map((option) => option.value);
    expect(options.slice(0, 7)).toEqual(["ZZ", "FI", "FR", "GB", "SE", "US", "|"]);
    expect(options.length).toBeGreaterThan(200);
  });
});
