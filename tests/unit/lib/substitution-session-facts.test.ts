import { describe, it, expect } from "vitest";
import {
  buildSessionFacts,
  sessionClockFace,
  sessionFactsProduct,
  sessionWhere,
  sessionWindowOf,
} from "@/lib/substitution-session-facts";
import type {
  SessionProductDocument,
} from "@/services/session-substitution/session-substitution.contracts";

/**
 * The one derivation every substitution surface describes a session through.
 *
 * 1. **Online or where has three answers, not two.** Remote; in person at a
 *    named site; and hybrid, taught online with the gamers' site named. A
 *    session that attends a site but carries none is refused, never online.
 * 2. **A remote product never carries a building**, whatever the row says.
 * 3. **An orphaned date keeps its date and has no instants** — the read
 *    carries none for a date the plan no longer has — so every surface still
 *    shows it, by its date alone.
 * 4. **The name is the reader's locale's**, through the usual fallback.
 */

/** 0 = Monday, the app's own convention. 2026-08-17 is a Monday. */
const MONDAY = "2026-08-17";
const TUESDAY = "2026-08-18";

/**
 * The instants a read carries for each date, as the plan states them: the
 * Monday session at 17:00–18:30 Helsinki, and nothing for the Tuesday, which
 * the plan does not have.
 */
const WIRE_WINDOWS: Record<string, { starts_at: string | null; ends_at: string | null }> = {
  [MONDAY]: {
    starts_at: "2026-08-17T17:00:00+03:00",
    ends_at: "2026-08-17T18:30:00+03:00",
  },
  [TUESDAY]: { starts_at: null, ends_at: null },
};

function document(
  overrides: Partial<SessionProductDocument> = {},
): SessionProductDocument {
  return {
    id: "consumer-club-1",
    product_type: "consumer_club",
    tag: null,
    topic: "minecraft_java",
    spoken_language_code: "fi",
    timezone: "Europe/Helsinki",
    delivery_mode: "in_person",
    voice_room_mode: "sogverse",
    external_voice_url: null,
    start_date: "2026-08-10",
    end_date: null,
    site_name: "Sellon kirjasto, Espoo",
    translations: [
      { locale: "en", name: "Minecraft Club Espoo", description: "", voice_join_instructions: null },
      { locale: "fi", name: "Minecraft-klubi Espoo", description: "", voice_join_instructions: null },
    ],
    schedule_slots: [{ weekday: 0, start_time: "17:00", duration_minutes: 90 }],
    ...overrides,
  };
}

function facts(
  overrides: Partial<SessionProductDocument> = {},
  sessionDate = MONDAY,
) {
  return buildSessionFacts({
    product: sessionFactsProduct(document(overrides)),
    sessionDate,
    ...sessionWindowOf(WIRE_WINDOWS[sessionDate]),
    locale: "fi",
  });
}

describe("buildSessionFacts", () => {
  it("states an in-person session at its site, between the instants the read carries", () => {
    const result = facts();

    expect(result).toMatchObject({
      sessionDate: MONDAY,
      timezone: "Europe/Helsinki",
      productName: "Minecraft-klubi Espoo",
      productType: "consumer_club",
      topic: "minecraft_java",
      spokenLanguageCode: "fi",
      deliveryMode: "in_person",
      siteName: "Sellon kirjasto, Espoo",
    });
    expect(result.startsAt?.toISOString()).toBe("2026-08-17T14:00:00.000Z");
    expect(result.endsAt?.toISOString()).toBe("2026-08-17T15:30:00.000Z");
  });

  it("states an online session as online, never at a building", () => {
    // An online municipality club can carry a location; it still has no venue.
    const result = facts({ delivery_mode: "online", site_name: "Vantaan kaupungintalo" });

    expect(result.deliveryMode).toBe("online");
    expect(result.siteName).toBeNull();
    expect(sessionWhere(result)).toEqual({ kind: "online" });
  });

  it("refuses a session that attends a site but carries none", () => {
    // The schema requires a site on every product that is not online, so a
    // missing one is a broken invariant, never "online".
    expect(() =>
      sessionWhere(facts({ delivery_mode: "in_person", site_name: null })),
    ).toThrow();
    expect(() =>
      sessionWhere(facts({ delivery_mode: "hybrid", site_name: null })),
    ).toThrow();
  });

  it("states a hybrid session as taught online, naming the gamers' site", () => {
    // The gedu joins a hybrid session through the voice room, so a sub is not
    // sent to the building — but the gamers are there, so it is still named.
    const result = facts({ delivery_mode: "hybrid", site_name: "Kallion ala-aste" });

    expect(result.deliveryMode).toBe("hybrid");
    expect(result.siteName).toBe("Kallion ala-aste");
    expect(sessionWhere(result)).toEqual({
      kind: "hybrid",
      siteName: "Kallion ala-aste",
    });
  });

  it("keeps an orphaned date's date and gives it no instants", () => {
    // The schedule meets on Mondays; a request on a Tuesday is an orphan, and
    // the read carries no instants for it.
    const result = facts({}, TUESDAY);

    expect(result.sessionDate).toBe(TUESDAY);
    expect(result.startsAt).toBeNull();
    expect(result.endsAt).toBeNull();
  });

  it("falls back to English for a locale the product has no name in", () => {
    const result = buildSessionFacts({
      product: sessionFactsProduct(document()),
      sessionDate: MONDAY,
      ...sessionWindowOf(WIRE_WINDOWS[MONDAY]),
      locale: "sv",
    });

    expect(result.productName).toBe("Minecraft Club Espoo");
  });
});

describe("sessionClockFace", () => {
  it("states the clock face in the zone it is asked for", () => {
    expect(sessionClockFace(facts(), "Europe/Helsinki")).toBe("17:00–18:30");
    expect(sessionClockFace(facts(), "Europe/Stockholm")).toBe("16:00–17:30");
  });

  it("states no time for an orphaned date", () => {
    expect(sessionClockFace(facts({}, TUESDAY), "Europe/Helsinki")).toBeNull();
  });
});
