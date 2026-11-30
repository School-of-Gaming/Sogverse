import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { ConsentProvider, GoogleTagManager } from "@/components/consent";
import {
  GtmProductView,
  useAdEventPush,
  useGtmCheckoutStart,
} from "@/components/consent/google-tag-manager";
import type { ConsentState } from "@/lib/consent";
import type { DocumentAdScripts } from "@/lib/gtm";

/**
 * ============================================================================
 * The advertising gate, and the once-per-page counting behind it.
 * ============================================================================
 *
 * The gate opens only for marketing consent, a client render, a document the
 * proxy issued for the ad scripts, and a viewer who may be tracked — anonymous
 * or a signed-in parent. What this file asserts is the *decision*: the
 * functions it calls are standing in, and their own suite covers the token-page
 * check they make at each event and what they push.
 *
 * One page view per page **reached**: a re-render is not a view, and a return
 * to a page after another one is.
 */

const CONTAINER_ID = "GTM-5WS8TXL4";
const AD_SCRIPTS: DocumentAdScripts = { nonce: "bm9uY2U=" };

const mockPathname = vi.hoisted(() => ({ value: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname.value,
}));

const mockAuth = vi.hoisted(() => ({
  user: null as { id: string } | null,
  profile: null as { id: string; role: string } | null,
  isLoading: false,
}));
vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => mockAuth,
}));

vi.mock("@/providers/utm-provider", () => {
  const none = {
    utm: { source: null, medium: null, campaign: null, content: null, term: null },
    utmLandedAt: null,
    clickIds: {},
  };
  return { useUtm: () => none };
});

const reportPageView = vi.hoisted(() => vi.fn((..._args: unknown[]) => true));
const reportProductView = vi.hoisted(() => vi.fn((..._args: unknown[]) => true));
const reportCheckoutStart = vi.hoisted(() =>
  vi.fn((..._args: unknown[]) => true),
);
const pushAdEvent = vi.hoisted(() => vi.fn((..._args: unknown[]) => true));
vi.mock("@/lib/gtm", () => ({
  reportPageView: (...args: unknown[]) => reportPageView(...args),
  reportProductView: (...args: unknown[]) => reportProductView(...args),
  reportCheckoutStart: (...args: unknown[]) => reportCheckoutStart(...args),
  pushAdEvent: (...args: unknown[]) => pushAdEvent(...args),
}));

const GRANTED_BOTH: ConsentState = {
  analytics: true,
  marketing: true,
  decidedAt: "2026-09-01T08:00:00.000Z",
};
const ANALYTICS_ONLY: ConsentState = { ...GRANTED_BOTH, marketing: false };

interface DocumentSetup {
  consent?: ConsentState | null;
  adScripts?: DocumentAdScripts | null;
}

function inDocument(
  children: ReactNode,
  { consent = GRANTED_BOTH, adScripts = AD_SCRIPTS }: DocumentSetup = {},
) {
  return (
    <ConsentProvider initial={consent} adScripts={adScripts}>
      {children}
    </ConsentProvider>
  );
}

function renderContainer(document: DocumentSetup = {}) {
  const view = render(inDocument(<GoogleTagManager />, document));
  return {
    ...view,
    navigate: (pathname: string) => {
      mockPathname.value = pathname;
      view.rerender(inDocument(<GoogleTagManager />, document));
    },
  };
}

function signIn(role: string | null) {
  mockAuth.user = { id: "11111111-1111-4111-8111-111111111111" };
  mockAuth.profile =
    role === null ? null : { id: "11111111-1111-4111-8111-111111111111", role };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_GTM_CONTAINER_ID", CONTAINER_ID);
  mockPathname.value = "/";
  mockAuth.user = null;
  mockAuth.profile = null;
  mockAuth.isLoading = false;
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("the gate", () => {
  it.each([
    ["no answer at all", { consent: null }],
    ["a refusal", { consent: { ...GRANTED_BOTH, analytics: false, marketing: false } }],
    ["an analytics-only answer", { consent: ANALYTICS_ONLY }],
    // The document's CSP is fixed at load: one issued without the ad scripts
    // never loads them, whatever page the tab moves to.
    ["a document not issued for the ad scripts", { adScripts: null }],
  ] as [string, DocumentSetup][])("is shut for %s", (_label, document) => {
    renderContainer(document);

    expect(reportPageView).not.toHaveBeenCalled();
  });

  it.each([
    ["a gamer", "gamer"],
    ["an admin", "admin"],
    ["a gedu", "gedu"],
    // Signed in, profile unreadable: it may be a child's account.
    ["a signed-in viewer whose role is unknown", null],
  ])("is shut for %s", (_label, role) => {
    signIn(role);

    renderContainer();

    expect(reportPageView).not.toHaveBeenCalled();
  });

  it("is shut while the session is still loading", () => {
    mockAuth.isLoading = true;

    renderContainer();

    expect(reportPageView).not.toHaveBeenCalled();
  });

  it("opens for an anonymous visitor, with no parent and the document's nonce", () => {
    renderContainer();

    expect(reportPageView).toHaveBeenCalledExactlyOnceWith(
      {
        containerId: CONTAINER_ID,
        nonce: AD_SCRIPTS.nonce,
        consent: GRANTED_BOTH,
        parent: null,
      },
      {},
    );
  });

  it("opens for a signed-in parent, carrying their profile", () => {
    signIn("customer");

    renderContainer();

    expect(reportPageView.mock.calls[0][0]).toMatchObject({
      parent: mockAuth.profile,
    });
  });

  // The server twins run without a container.
  it("opens with no container id configured, naming none", () => {
    vi.stubEnv("NEXT_PUBLIC_GTM_CONTAINER_ID", "your-gtm-container-id");

    renderContainer();

    expect(reportPageView.mock.calls[0][0]).toMatchObject({ containerId: null });
  });
});

describe("GoogleTagManager — the page view", () => {
  it("reports a parent's private page like any other", () => {
    signIn("customer");
    mockPathname.value = "/fi/parent/gamers/abc";

    renderContainer();

    expect(reportPageView).toHaveBeenCalledTimes(1);
  });

  it("reports nothing more when the component merely re-renders", () => {
    mockPathname.value = "/shop";
    const { navigate } = renderContainer();

    navigate("/shop");

    expect(reportPageView).toHaveBeenCalledTimes(1);
  });

  it("reports each page a visitor walks through, and a return to one", () => {
    mockPathname.value = "/shop";
    const { navigate } = renderContainer();

    navigate("/parent");
    navigate("/shop");

    expect(reportPageView).toHaveBeenCalledTimes(3);
  });
});

/**
 * A product page's two events: the view, once per product page reached, and
 * the click into the sign-up flow, once per page however often it is pressed.
 */
const PRODUCT_ID = "8f0c1c55-6b0e-4a43-9d1a-2f4b8c7e9a10";

interface Product {
  id: string;
  product_type: "consumer_club" | "municipality_club";
  billing_mode: "paid";
  topic: "roblox_studio";
  product_translations: { locale: string; name: string }[];
  product_prices: { currency: string; price_cents: number }[];
}

const ROBLOX_CLUB: Product = {
  id: PRODUCT_ID,
  product_type: "consumer_club",
  billing_mode: "paid",
  topic: "roblox_studio",
  product_translations: [{ locale: "en", name: "Roblox Studio Club" }],
  product_prices: [{ currency: "eur", price_cents: 4900 }],
};

const ECOMMERCE = {
  items: [
    {
      item_id: PRODUCT_ID,
      item_name: "Roblox Studio Club",
      item_category: "roblox_studio",
      price: 49,
      quantity: 1,
    },
  ],
  value: 49,
  currency: "EUR",
};

describe("GtmProductView", () => {
  beforeEach(() => {
    mockPathname.value = `/fi/kauppa/${PRODUCT_ID}`;
  });

  it("reports nothing until the product has been read, then reports it once", () => {
    const view = render(inDocument(<GtmProductView product={null} />));
    expect(reportProductView).not.toHaveBeenCalled();

    view.rerender(inDocument(<GtmProductView product={ROBLOX_CLUB} />));
    view.rerender(inDocument(<GtmProductView product={{ ...ROBLOX_CLUB }} />));

    expect(reportProductView).toHaveBeenCalledTimes(1);
    expect(reportProductView.mock.calls[0][1]).toEqual({
      event: "view_item",
      ecommerce: ECOMMERCE,
      advertised: true,
    });
  });

  it("reports a product we do not advertise, saying so", () => {
    render(
      inDocument(
        <GtmProductView
          product={{ ...ROBLOX_CLUB, product_type: "municipality_club" }}
        />,
      ),
    );

    expect(reportProductView.mock.calls[0][1]).toMatchObject({
      advertised: false,
    });
  });

  it("reports nothing behind a shut gate", () => {
    signIn("gamer");

    render(inDocument(<GtmProductView product={ROBLOX_CLUB} />));

    expect(reportProductView).not.toHaveBeenCalled();
  });
});

function CheckoutButton({ product }: { product: Product | null }) {
  const report = useGtmCheckoutStart(product);
  return <button onClick={report}>start</button>;
}

describe("useGtmCheckoutStart", () => {
  beforeEach(() => {
    mockPathname.value = `/shop/${PRODUCT_ID}`;
  });

  function click(view: ReturnType<typeof render>) {
    fireEvent.click(view.getByRole("button"));
  }

  it("reports add_to_cart from the click, once per page however often it is pressed", () => {
    const view = render(inDocument(<CheckoutButton product={ROBLOX_CLUB} />));

    click(view);
    click(view);

    expect(reportCheckoutStart).toHaveBeenCalledTimes(1);
    expect(reportCheckoutStart.mock.calls[0][1]).toEqual({
      event: "add_to_cart",
      ecommerce: ECOMMERCE,
      advertised: true,
    });
  });

  // A click refused on a token page leaves the page's one report unspent.
  it("tries again on the next click when the report did not go out", () => {
    reportCheckoutStart.mockReturnValueOnce(false);
    const view = render(inDocument(<CheckoutButton product={ROBLOX_CLUB} />));

    click(view);
    click(view);

    expect(reportCheckoutStart).toHaveBeenCalledTimes(2);
  });

  it("reports nothing behind a shut gate", () => {
    signIn("gamer");
    const view = render(inDocument(<CheckoutButton product={ROBLOX_CLUB} />));

    click(view);

    expect(reportCheckoutStart).not.toHaveBeenCalled();
  });
});

const SIGN_UP = {
  event: "sign_up",
  event_id: "3f2b7c1e-9a4d-4e8b-b6c5-0d1e2f3a4b5c",
  ecommerce: null,
  page_path: "/register",
} as const;

function PushButton() {
  const { isOpen, push } = useAdEventPush();
  return (
    <button data-open={String(isOpen)} onClick={() => push(SIGN_UP)}>
      push
    </button>
  );
}

describe("useAdEventPush", () => {
  it("pushes through the open gate", () => {
    const view = render(inDocument(<PushButton />));

    fireEvent.click(view.getByRole("button"));

    expect(view.getByRole("button").dataset.open).toBe("true");
    expect(pushAdEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ parent: null }),
      SIGN_UP,
    );
  });

  it("pushes nothing behind a shut gate", () => {
    const view = render(inDocument(<PushButton />, { adScripts: null }));

    fireEvent.click(view.getByRole("button"));

    expect(view.getByRole("button").dataset.open).toBe("false");
    expect(pushAdEvent).not.toHaveBeenCalled();
  });

  it("is shut with no consent provider above it", () => {
    const view = render(<PushButton />);

    fireEvent.click(view.getByRole("button"));

    expect(pushAdEvent).not.toHaveBeenCalled();
  });
});
