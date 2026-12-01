import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { asObject } from "../../helpers/json";

/**
 * **The confirmation page's purchase push: only on the server's yes.** The
 * route claims the booking's one report; the browser pushes the purchase and
 * the seat's enrolment under the same derived ids only when its own request
 * was the one that claimed it, and never asks while the gate is shut. Whether
 * the push reaches the container is the pusher's own subject.
 */

const gate = vi.hoisted(() => ({ isOpen: true }));
const pushed = vi.hoisted(() => vi.fn());
vi.mock("@/components/consent/google-tag-manager", () => ({
  useAdEventPush: () => ({
    isOpen: gate.isOpen,
    push: (event: unknown) => pushed(event),
  }),
}));

import { PurchaseAdReport } from "@/components/public/products/purchase-ad-report";

const SESSION_ID = "cs_test_abc123";
const BOOKING_ID = "55555555-5555-4555-8555-555555555555";
const PARTICIPATION_ID = "44444444-4444-4444-8444-444444444444";
const PRODUCT_ID = "22222222-2222-4222-8222-222222222222";
const PAGE = `/fi/kauppa/vahvistus?session_id=${SESSION_ID}`;

const PRODUCT = {
  id: PRODUCT_ID,
  product_type: "consumer_club" as const,
  billing_mode: "paid" as const,
  topic: "roblox_studio" as const,
  product_translations: [{ locale: "en", name: "Roblox Studio Club" }],
  product_prices: [{ currency: "eur", price_cents: 4900 }],
};

const ITEM = {
  item_id: PRODUCT_ID,
  item_name: "Roblox Studio Club",
  item_category: "roblox_studio",
  price: 49,
  quantity: 1,
};

type FetchCall = (input: string, init: RequestInit) => Promise<Response>;
let fetchMock: Mock<FetchCall>;

/** A discounted first month, below the club's listed €49. */
const PAID = { value: 9, currency: "EUR" };

function answer(
  body:
    | { claimed: false }
    | { claimed: true; purchase: { value: number; currency: string } | null },
) {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function renderReport(product: typeof PRODUCT = PRODUCT) {
  return render(
    <PurchaseAdReport
      checkoutSessionId={SESSION_ID}
      bookingId={BOOKING_ID}
      participationId={PARTICIPATION_ID}
      currency="eur"
      product={product}
    />,
  );
}

beforeEach(() => {
  gate.isOpen = true;
  pushed.mockReset();
  fetchMock = vi.fn<FetchCall>();
  answer({ claimed: true, purchase: PAID });
  vi.stubGlobal("fetch", fetchMock);
  window.history.pushState({}, "", PAGE);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.pushState({}, "", "/");
});

describe("PurchaseAdReport", () => {
  it("asks once, with the session and the page, and on a claim pushes the amount paid as the purchase and the enrolment under the derived ids", async () => {
    const { rerender } = renderReport();
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(2));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/purchase-events");
    expect(asObject(JSON.parse(String(init.body)))).toEqual({
      checkoutSessionId: SESSION_ID,
      pagePath: PAGE,
    });

    expect(pushed).toHaveBeenNthCalledWith(1, {
      event: "purchase",
      event_id: BOOKING_ID,
      page_path: "/shop/confirmation",
      // What the server answered was charged, not the listed €49.
      ecommerce: {
        items: [{ ...ITEM, price: 9 }],
        value: 9,
        currency: "EUR",
        transaction_id: BOOKING_ID,
      },
      advertised: true,
    });
    // The enrolment describes the product at its listed price.
    expect(pushed).toHaveBeenNthCalledWith(2, {
      event: "enrolment",
      event_id: PARTICIPATION_ID,
      page_path: "/shop/confirmation",
      outcome: "enrolled",
      ecommerce: { items: [ITEM], value: 49, currency: "EUR" },
      advertised: true,
    });

    // A re-render of the same mount asks nothing again.
    rerender(
      <PurchaseAdReport
        checkoutSessionId={SESSION_ID}
        bookingId={BOOKING_ID}
        participationId={PARTICIPATION_ID}
        currency="eur"
        product={{ ...PRODUCT }}
      />,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pushes nothing when the server says this visit did not claim it", async () => {
    answer({ claimed: false });
    renderReport();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();

    expect(pushed).not.toHaveBeenCalled();
  });

  it("pushes nothing when the request fails", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 500 }));
    renderReport();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();

    expect(pushed).not.toHaveBeenCalled();
  });

  it("asks nothing while the advertising gate is shut", () => {
    gate.isOpen = false;
    renderReport();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(pushed).not.toHaveBeenCalled();
  });

  it("pushes the enrolment alone when the checkout charged nothing", async () => {
    answer({ claimed: true, purchase: null });
    renderReport();
    await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1));

    expect(pushed).toHaveBeenCalledWith({
      event: "enrolment",
      event_id: PARTICIPATION_ID,
      page_path: "/shop/confirmation",
      outcome: "enrolled",
      ecommerce: { items: [ITEM], value: 49, currency: "EUR" },
      advertised: true,
    });
  });
});
