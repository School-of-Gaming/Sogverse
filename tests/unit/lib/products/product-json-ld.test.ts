import { afterAll, describe, expect, it, vi } from "vitest";
import { SITE_ORIGIN } from "../../../mocks/site-origin";
import {
  productJsonLd,
  statesSessionCount,
  type ProductJsonLdSubject,
} from "@/lib/products/product-json-ld";
import { planSessions } from "../../../mocks/planned-sessions";

vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
afterAll(() => vi.unstubAllEnvs());

const SITE = SITE_ORIGIN;
const PATH = "/en/shop/3f8a2c1e-6b4d-4e9a-8c7f-2d1e0b9a8c76";
const STAMP = "2026-08-01T00:00:00.000Z";
const PRODUCT_ID = "3f8a2c1e-6b4d-4e9a-8c7f-2d1e0b9a8c76";

/** A weekly online club, paid monthly — every column a fully-typed default. */
function product(overrides: Partial<ProductJsonLdSubject> = {}): ProductJsonLdSubject {
  return {
    product_type: "consumer_club",
    billing_mode: "paid",
    product_translations: [
      {
        product_id: PRODUCT_ID,
        locale: "en",
        name: "Minecraft club",
        short_description: "Build together every week.",
        long_description: null,
        voice_join_instructions: null,
        created_at: STAMP,
        updated_at: STAMP,
      },
    ],
    product_prices: [
      {
        product_id: PRODUCT_ID,
        currency: "eur",
        price_cents: 4900,
        created_at: STAMP,
        updated_at: STAMP,
      },
    ],
    schedule_slots: [{ weekday: 2, start_time: "17:00:00", duration_minutes: 60 }],
    locations: null,
    delivery_mode: "online",
    for_gamers: true,
    min_age: 8,
    max_age: 12,
    start_date: "2026-09-01",
    end_date: "2026-12-15",
    timezone: "Europe/Helsinki",
    image_path: "products/minecraft.jpg",
    spoken_language_code: "fi",
    ...overrides,
  };
}

const SITE_ROW = {
  id: "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
  name: "Tapiolan koulu",
  name_i18n: null,
  type: "site" as const,
  parent: {
    id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    name: "Espoo",
    name_i18n: { sv: "Esbo" },
    type: "municipality" as const,
  },
};

/**
 * The plan's dates as the page reads them: the whole term, for a product whose
 * block states a session count, and nothing otherwise.
 */
function plannedDatesOf(subject: ProductJsonLdSubject): string[] | null {
  if (!statesSessionCount(subject)) return null;
  return planSessions({
    slots: subject.schedule_slots.map((slot) => ({
      weekday: slot.weekday,
      startTime: slot.start_time,
      durationMinutes: slot.duration_minutes,
    })),
    startDate: subject.start_date,
    endDate: subject.end_date,
    timezone: subject.timezone,
  }).map((session) => session.date);
}

function build(
  subject: ProductJsonLdSubject,
  plannedDates: readonly string[] | null = plannedDatesOf(subject),
) {
  return productJsonLd({
    siteUrl: SITE,
    canonicalPath: PATH,
    product: subject,
    locale: "en",
    plannedDates,
  });
}

describe("productJsonLd", () => {
  it("states a club as a Course with a weekly course instance", () => {
    expect(build(product())).toEqual({
      "@context": "https://schema.org",
      "@type": "Course",
      name: "Minecraft club",
      description: "Build together every week.",
      url: `${SITE}${PATH}`,
      image:
        "http://127.0.0.1:54321/storage/v1/object/public/product-images/products/minecraft.jpg",
      inLanguage: "fi",
      audience: { "@type": "PeopleAudience", suggestedMinAge: 8, suggestedMaxAge: 12 },
      offers: {
        "@type": "Offer",
        url: `${SITE}${PATH}`,
        price: "49.00",
        priceCurrency: "EUR",
        category: "Subscription",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: "49.00",
          priceCurrency: "EUR",
          billingDuration: "P1M",
        },
      },
      provider: {
        "@type": "Organization",
        "@id": `${SITE}/#organization`,
        name: "School of Gaming",
        url: SITE,
      },
      hasCourseInstance: {
        "@type": "CourseInstance",
        courseMode: "Online",
        courseSchedule: [
          {
            "@type": "Schedule",
            repeatFrequency: "Weekly",
            // Every Wednesday from Tue 1 Sep to Tue 15 Dec 2026.
            repeatCount: 15,
            byDay: "https://schema.org/Wednesday",
            startTime: "17:00:00",
            duration: "PT60M",
            startDate: "2026-09-01",
            endDate: "2026-12-15",
            scheduleTimezone: "Europe/Helsinki",
          },
        ],
      },
    });
  });

  it("states no repeat count for an open-ended club, since it has none", () => {
    const course = build(product({ end_date: null }));

    expect(course).toMatchObject({
      hasCourseInstance: {
        courseSchedule: [{ repeatFrequency: "Weekly", startDate: "2026-09-01" }],
      },
    });
    const json = JSON.stringify(course);
    expect(json).not.toContain("repeatCount");
    expect(json).not.toContain("endDate");
  });

  it("emits no Course for a club whose page shows no description", () => {
    const [translation] = product().product_translations;
    expect(
      build(product({ product_translations: [{ ...translation, short_description: "" }] })),
    ).toBeNull();
  });

  it("names an onsite club's place as the page does", () => {
    const course = build(product({ delivery_mode: "in_person", locations: SITE_ROW }));

    expect(course).toMatchObject({
      hasCourseInstance: {
        courseMode: "Onsite",
        location: {
          "@type": "Place",
          name: "Tapiolan koulu",
          address: { "@type": "PostalAddress", addressLocality: "Espoo" },
        },
      },
    });
  });

  it("states a hybrid club as a blended course at its place", () => {
    const course = build(product({ delivery_mode: "hybrid", locations: SITE_ROW }));

    expect(course).toMatchObject({
      hasCourseInstance: {
        courseMode: "Blended",
        location: { "@type": "Place", name: "Tapiolan koulu" },
      },
    });
  });

  it("states a hybrid camp as a mixed-attendance Event at its place and its page", () => {
    const camp = build(
      product({
        product_type: "camp",
        delivery_mode: "hybrid",
        locations: SITE_ROW,
        start_date: "2027-06-07",
        end_date: "2027-06-11",
      }),
    );

    expect(camp).toMatchObject({
      eventAttendanceMode: "https://schema.org/MixedEventAttendanceMode",
      location: [
        { "@type": "Place", name: "Tapiolan koulu" },
        { "@type": "VirtualLocation", url: `${SITE}${PATH}` },
      ],
    });
  });

  it("states a camp as a scheduled, dated Event at its place, organised and run by School of Gaming", () => {
    const camp = build(
      product({
        product_type: "camp",
        delivery_mode: "in_person",
        locations: SITE_ROW,
        start_date: "2027-06-07",
        end_date: "2027-06-11",
      }),
    );

    expect(camp).toMatchObject({
      "@type": "Event",
      eventStatus: "https://schema.org/EventScheduled",
      startDate: "2027-06-07",
      endDate: "2027-06-11",
      eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
      location: {
        "@type": "Place",
        name: "Tapiolan koulu",
        address: { "@type": "PostalAddress", addressLocality: "Espoo" },
      },
      organizer: { "@id": `${SITE}/#organization`, name: "School of Gaming", url: SITE },
      performer: { "@id": `${SITE}/#organization`, name: "School of Gaming", url: SITE },
      offers: { price: "49.00", priceCurrency: "EUR", category: "Paid" },
    });
    expect(camp).not.toHaveProperty("hasCourseInstance");
  });

  it("states a camp with no description without one, rather than an empty one", () => {
    const [translation] = product().product_translations;
    const camp = build(
      product({
        product_type: "camp",
        product_translations: [{ ...translation, short_description: "" }],
      }),
    );

    expect(camp).toMatchObject({ "@type": "Event", name: "Minecraft club" });
    expect(camp).not.toHaveProperty("description");
  });

  it("states a timed event as an instant in the product's timezone, ending its slot's length later", () => {
    const event = build(
      product({
        product_type: "event",
        start_date: "2026-11-14",
        end_date: "2026-11-14",
        schedule_slots: [{ weekday: 5, start_time: "12:00:00", duration_minutes: 90 }],
      }),
    );

    expect(event).toMatchObject({
      "@type": "Event",
      startDate: "2026-11-14T12:00:00+02:00",
      endDate: "2026-11-14T13:30:00+02:00",
    });
  });

  it("puts an online event at its page", () => {
    expect(
      build(product({ product_type: "event", end_date: "2026-09-01", schedule_slots: [] })),
    ).toMatchObject({
      "@type": "Event",
      startDate: "2026-09-01",
      eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
      location: { "@type": "VirtualLocation", url: `${SITE}${PATH}` },
    });
  });

  it("states a free product as a free offer", () => {
    expect(build(product({ billing_mode: "free" }))).toMatchObject({
      offers: { "@type": "Offer", price: "0", priceCurrency: "EUR", category: "Free" },
    });
  });

  it("states no price the page does not show, no ages it does not show and no picture it does not have", () => {
    const course = build(
      product({ product_prices: [], min_age: null, max_age: null, image_path: null }),
    );

    expect(course).not.toHaveProperty("offers");
    expect(course).not.toHaveProperty("audience");
    expect(course).not.toHaveProperty("image");
  });

  it("states no availability or seats — they are live", () => {
    const json = JSON.stringify(build(product()));

    expect(json).not.toContain("availability");
    expect(json).not.toContain("seat");
  });
});

describe("a club's session count", () => {
  /** What a course states when its slots repeat these many times, in slot order. */
  function counted(...repeatCounts: number[]) {
    return {
      hasCourseInstance: {
        courseSchedule: repeatCounts.map((repeatCount) => ({ repeatCount })),
      },
    };
  }

  it("counts each slot's planned dates on its own weekday", () => {
    // Tue 1 Sep – Tue 15 Dec 2026: sixteen Tuesdays, fifteen Wednesdays.
    const course = build(
      product({
        schedule_slots: [
          { weekday: 1, start_time: "17:00:00", duration_minutes: 60 },
          { weekday: 2, start_time: "17:00:00", duration_minutes: 60 },
        ],
      }),
    );
    expect(course).toMatchObject(counted(16, 15));
  });

  it("counts across a daylight-saving change with no drift", () => {
    // Europe's clocks go back on Sun 25 Oct 2026; calendar dates do not care.
    const course = build(
      product({
        start_date: "2026-10-19",
        end_date: "2026-11-01",
        schedule_slots: [{ weekday: 6, start_time: "10:00:00", duration_minutes: 60 }],
      }),
    );
    expect(course).toMatchObject(counted(2));
  });

  it("claims no session the plan does not hold", () => {
    // A Wednesday taken out of the plan — a holiday, once the plan knows them.
    const subject = product();
    const plan = plannedDatesOf(subject)!.filter((date) => date !== "2026-10-21");
    expect(build(subject, plan)).toMatchObject(counted(14));
  });

  it("asks for no plan for an open-ended club, an event or a camp", () => {
    expect(statesSessionCount(product({ end_date: null }))).toBe(false);
    expect(statesSessionCount(product({ product_type: "event" }))).toBe(false);
    expect(statesSessionCount(product({ product_type: "camp" }))).toBe(false);
    expect(statesSessionCount(product({ product_type: "municipality_club" }))).toBe(true);
  });
});
