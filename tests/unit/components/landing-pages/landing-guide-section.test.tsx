import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SITE_ORIGIN } from "../../../mocks/site-origin";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enCommon from "@/../messages/en/common.json";
import enLandingPage from "@/../messages/en/landingPage.json";
import enSubscribe from "@/../messages/en/landingSubscribe.json";
import enRichText from "@/../messages/en/richText.json";
import fiCommon from "@/../messages/fi/common.json";
import fiLandingPage from "@/../messages/fi/landingPage.json";
import fiSubscribe from "@/../messages/fi/landingSubscribe.json";
import fiRichText from "@/../messages/fi/richText.json";
import type { SupportedLocale } from "@/lib/constants/locales";
import type { LandingSection, LandingSectionTexts } from "@/lib/landing-pages/sections";
import { LandingPageBody } from "@/components/landing-pages/landing-page-body";

vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.test");
vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_ORIGIN);
afterAll(() => vi.unstubAllEnvs());

const mockAuth = vi.fn();
vi.mock("@/providers/auth-provider", () => ({ useAuth: () => mockAuth() }));

// Whether the advertising gate is open is `useAdEventPush`'s own subject; here
// only what the form hands it.
const pushed = vi.hoisted(() => vi.fn());
vi.mock("@/components/consent/google-tag-manager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/consent/google-tag-manager")>()),
  useAdEventPush: () => ({ isOpen: true, push: (event: unknown) => pushed(event) }),
}));

const en = {
  common: enCommon,
  landingPage: enLandingPage,
  landingSubscribe: enSubscribe,
  richText: enRichText,
};
const fi = {
  common: fiCommon,
  landingPage: fiLandingPage,
  landingSubscribe: fiSubscribe,
  richText: fiRichText,
};

/**
 * **A landing page's guide section** shows every reader the same section, and
 * only its download depends on who is looking: signed in, whatever the role, a
 * link to the download route in the page's language; signed out, the email
 * form in its guide offer, which posts the page and the section and saves the
 * file the route answers with, pushing a `generate_lead` naming the guide.
 * Pinned too: a guide the read did not answer leaving the section out.
 */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HERO = id(1);
const GUIDE_SECTION = id(2);
const GUIDE = id(3);

const SECTIONS: LandingSection[] = [
  { id: HERO, type: "hero" },
  { id: GUIDE_SECTION, type: "guide", background: "default", guideId: GUIDE },
];

const TEXTS: LandingSectionTexts = {
  [HERO]: { headline: "Gaming, explained" },
  [GUIDE_SECTION]: {
    eyebrow: "Free guide",
    heading: "A parent's guide to gaming",
    description: "Everything we tell parents, in one PDF.",
  },
};

function renderGuide({
  guideIds = [GUIDE],
  locale = "en",
  preview = false,
}: { guideIds?: string[]; locale?: SupportedLocale; preview?: boolean } = {}) {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === "fi" ? fi : en}>
      <LandingPageBody
        sections={SECTIONS}
        pictures={{}}
        testimonials={{}}
        guideIds={guideIds}
        sectionTexts={TEXTS}
        textLocale={locale}
        locale={locale}
        products={null}
        pageId={id(4)}
        preview={preview}
      />
    </NextIntlClientProvider>,
  );
}

function signedIn(role: "admin" | "customer" | "gamer" | "gedu") {
  mockAuth.mockReturnValue({
    user: { id: id(50), email: "reader@example.com" },
    profile: { id: id(50), role },
    isLoading: false,
  });
}

describe("the guide section", () => {
  beforeEach(() => {
    mockAuth.mockReturnValue({ user: null, profile: null, isLoading: false });
  });

  it("shows its words to every reader", () => {
    renderGuide();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "A parent's guide to gaming",
    );
    expect(screen.getByText("Free guide")).toBeTruthy();
    expect(screen.getByText("Everything we tell parents, in one PDF.")).toBeTruthy();
  });

  it.each(["admin", "customer", "gamer", "gedu"] as const)(
    "downloads in the page's language for a signed-in %s",
    (role) => {
      signedIn(role);
      renderGuide();
      const download = screen.getByRole("link", { name: "Download the guide" });
      expect(download.getAttribute("href")).toBe(`/api/guides/${GUIDE}/download?locale=en`);
      expect(download.hasAttribute("download")).toBe(true);
      expect(screen.queryByRole("button", { name: enSubscribe.guideButton })).toBeNull();
    },
  );

  it("offers a signed-out reader the guide by email, naming it in the consent", () => {
    renderGuide();
    expect(screen.queryByRole("link", { name: "Download the guide" })).toBeNull();
    expect(screen.getByLabelText(enSubscribe.email)).toBeTruthy();
    expect(screen.getByRole("checkbox").closest("label, div")?.textContent).toContain(
      "I want the guide",
    );
    const claim = screen.getByRole("button", { name: enSubscribe.guideButton });
    expect(claim.hasAttribute("disabled")).toBe(true);
  });

  it("draws the signed-out look while the session is still being looked for", () => {
    mockAuth.mockReturnValue({ user: null, profile: null, isLoading: true });
    renderGuide();
    expect(screen.getByRole("button", { name: enSubscribe.guideButton })).toBeTruthy();
  });

  describe("a signed-out reader's claim", () => {
    const BYTES = "%PDF-1.7 the guide";
    const mockFetch = vi.fn();
    const saved: { href: string; download: string }[] = [];

    beforeEach(() => {
      pushed.mockReset();
      mockFetch.mockReset().mockResolvedValue(
        new Response(BYTES, {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename="Opas _.pdf"; filename*=UTF-8''Opas%20%C3%A4.pdf`,
          },
        }),
      );
      vi.stubGlobal("fetch", mockFetch);
      // jsdom has no object URLs, and an anchor's click there navigates nowhere.
      URL.createObjectURL = vi.fn(() => "blob:guide");
      URL.revokeObjectURL = vi.fn();
      saved.length = 0;
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
        saved.push({ href: this.getAttribute("href") ?? "", download: this.download });
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      // The object URL stubs stay: the form lets its URL go when testing
      // library unmounts it, after this hook.
      vi.restoreAllMocks();
    });

    async function claim() {
      fireEvent.change(screen.getByLabelText(enSubscribe.email), {
        target: { value: "aino@example.com" },
      });
      fireEvent.click(screen.getByRole("checkbox"));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: enSubscribe.guideButton }));
      });
    }

    it("posts the page and the section, never the guide, and saves the answer at once", async () => {
      renderGuide();
      await claim();

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe("/api/landing-pages/subscribe");
      const body = JSON.parse(init.body);
      expect(body).toMatchObject({ pageId: id(4), sectionId: GUIDE_SECTION, locale: "en" });
      expect(JSON.stringify(body)).not.toContain(GUIDE);

      await waitFor(() => expect(saved).toEqual([{ href: "blob:guide", download: "Opas ä.pdf" }]));
      expect(screen.getByText(enSubscribe.guideSuccessTitle)).toBeTruthy();
    });

    it("pushes a guide lead naming the guide, under the id it posted", async () => {
      renderGuide();
      await claim();

      await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1));
      const { eventId } = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
      expect(pushed).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "generate_lead",
          event_id: eventId,
          lead_source: "guide",
          guide_id: GUIDE,
        }),
      );
    });

    it("saves the same file again without posting again", async () => {
      renderGuide();
      await claim();
      const again = await screen.findByRole("link", { name: enSubscribe.downloadAgain });
      expect(again.getAttribute("href")).toBe("blob:guide");
      expect(again.getAttribute("download")).toBe("Opas ä.pdf");
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("says the guide did not download when the claim fails, and lets the reader try again", async () => {
      mockFetch.mockResolvedValue(new Response(JSON.stringify({ error: "x" }), { status: 502 }));
      renderGuide();
      await claim();
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toContain(enSubscribe.guideError),
      );
      expect(saved).toEqual([]);
      expect(pushed).not.toHaveBeenCalled();
      expect(
        screen.getByRole("button", { name: enSubscribe.guideButton }).hasAttribute("disabled"),
      ).toBe(false);
    });

    it("draws the form in the admin's preview with its button disabled, posting nothing", async () => {
      renderGuide({ preview: true });
      await claim();
      expect(
        screen.getByRole("button", { name: enSubscribe.guideButton }).hasAttribute("disabled"),
      ).toBe(true);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  it("asks for the download in the page's language", () => {
    signedIn("customer");
    renderGuide({ locale: "fi" });
    expect(screen.getByRole("link", { name: "Lataa opas" }).getAttribute("href")).toBe(
      `/api/guides/${GUIDE}/download?locale=fi`,
    );
  });

  it("leaves the section out when the read answered nothing for its guide", () => {
    const { container } = renderGuide({ guideIds: [] });
    expect(container.querySelectorAll("section")).toHaveLength(1);
  });
});
