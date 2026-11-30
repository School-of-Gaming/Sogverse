import { formatInTimeZone } from "date-fns-tz";
import { describe, it, expect } from "vitest";
import {
  buildCreateInput,
  buildUpdateInput,
  cloneFormState,
  existingFormState,
  validate,
} from "@/components/admin/products/product-build";
import {
  initialState,
  type FormState,
} from "@/components/admin/products/product-form-state";
import { PRODUCT_TYPE_CONFIG } from "@/components/admin/products/product-type-config";
import type {
  ProductAdminDetailRow,
} from "@/services/products/products.service";

// Validation + payload-building moved out of ProductForm so it can be
// tested without rendering. These tests cover the *complex, easily-broken*
// rules: per-product-type branching, weekday math (JS Sun-first vs schema
// Mon-first), end-date derivation for events, prices→cents conversion,
// scheduled-registration ISO assembly, and listing.

const consumerConfig = PRODUCT_TYPE_CONFIG.consumer_club;
const eventConfig = PRODUCT_TYPE_CONFIG.event;
const muniConfig = PRODUCT_TYPE_CONFIG.municipality_club;
const campConfig = PRODUCT_TYPE_CONFIG.camp;

/** A consumer-club state that passes every rule. Tests start from here
 *  and break exactly one rule at a time. */
function validConsumerState(): FormState {
  const s = initialState(consumerConfig, "en");
  s.translations.drafts = {
    en: {
      name: "Test Club",
      shortDescription: "A great club",
      longDescription: "",
      voiceJoinInstructions: "",
    },
  };
  s.topic = "minecraft_java";
  s.spokenLanguageCode = "en";
  s.deliveryMode = "online";
  s.locationId = null;
  s.startDate = "2026-09-01";
  s.endDate = "";
  s.scheduleSlots = [{ weekday: 1, start_time: "16:00", duration_minutes: 90 }];
  s.paidMode = "paid";
  s.prices = {
    eur: { session: "10.00", month: "30.00" },
  };
  // A paid club defaults uncapped (soft caps are opt-in), so the baseline
  // "capped club" opts back into a real seat count explicitly.
  s.uncapped = false;
  s.seatCount = "10";
  return s;
}

// A municipality club that passes validation — its fee section is the only one
// that surfaces the municipality fee row. Muni clubs need a location (the
// funding municipality) and an end date (weekly_bounded), and bill via external
// contract so no price is collected.
function validMuniState(): FormState {
  const s = initialState(muniConfig, "en");
  s.translations.drafts = {
    en: { name: "Muni Club", shortDescription: "A muni club", longDescription: "", voiceJoinInstructions: "" },
  };
  s.topic = "minecraft_java";
  s.spokenLanguageCode = "en";
  s.deliveryMode = "online";
  s.locationId = "00000000-0000-0000-0000-0000000000aa";
  s.startDate = "2026-09-01";
  s.endDate = "2026-12-01";
  s.scheduleSlots = [{ weekday: 1, start_time: "16:00", duration_minutes: 90 }];
  s.uncapped = false;
  s.seatCount = "12";
  return s;
}

// A camp that passes validation: multi_day_bounded, so it needs both dates, and
// paid by default, so it carries the upfront total in the `session` slot.
function validCampState(): FormState {
  const s = initialState(campConfig, "en");
  s.translations.drafts = {
    en: { name: "Test Camp", shortDescription: "A great camp", longDescription: "", voiceJoinInstructions: "" },
  };
  s.topic = "minecraft_java";
  s.spokenLanguageCode = "en";
  s.deliveryMode = "online";
  s.startDate = "2026-09-01";
  s.endDate = "2026-09-05";
  s.scheduleSlots = [
    { weekday: 0, start_time: "10:00", duration_minutes: 180 },
    { weekday: 2, start_time: "10:00", duration_minutes: 180 },
  ];
  s.prices = { eur: { session: "120.00", month: "" } };
  return s;
}

// An event that passes validation: single_date, so it needs no end date, and
// free by default — the paid cases below opt in and add a total.
function validEventState(): FormState {
  const s = initialState(eventConfig, "en");
  s.translations.drafts = {
    en: { name: "Test Event", shortDescription: "A great event", longDescription: "", voiceJoinInstructions: "" },
  };
  s.topic = "minecraft_java";
  s.spokenLanguageCode = "en";
  s.deliveryMode = "online";
  s.startDate = "2026-09-01";
  s.scheduleSlots = [{ weekday: 0, start_time: "18:00", duration_minutes: 90 }];
  s.seatCount = "30";
  return s;
}

describe("validate", () => {
  describe("translations", () => {
    it("requires at least one filled locale", () => {
      const s = validConsumerState();
      s.translations.drafts = {
        en: { name: "", shortDescription: "", longDescription: "", voiceJoinInstructions: "" },
      };
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "translationRequired",
      });
    });

    it("accepts a single non-en/non-fi locale (sv only)", () => {
      // Rule: any single locale is enough. Display falls back through
      // user-locale → en → first available, so a Swedish-only product
      // still resolves for any viewer.
      const s = validConsumerState();
      s.translations.drafts = {
        sv: { name: "Klubb", shortDescription: "En klubb", longDescription: "", voiceJoinInstructions: "" },
      };
      expect(validate(s, consumerConfig)).toBeNull();
    });

    it("rejects a half-filled locale tab", () => {
      const s = validConsumerState();
      s.translations.drafts = {
        en: {
          name: "Test Club",
          shortDescription: "A great club",
          longDescription: "",
          voiceJoinInstructions: "",
        },
        sv: { name: "Klubb", shortDescription: "", longDescription: "", voiceJoinInstructions: "" },
      };
      const result = validate(s, consumerConfig);
      // The locale *code*: the validator is pure, so the form resolves the
      // viewer-locale display name at the t() call site.
      expect(result).toEqual({
        messageKey: "translationIncomplete",
        values: { locale: "sv" },
      });
    });

    it("accepts whitespace-only as empty (trims for emptiness check)", () => {
      const s = validConsumerState();
      s.translations.drafts = {
        en: { name: "   ", shortDescription: "   ", longDescription: "", voiceJoinInstructions: "" },
      };
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "translationRequired",
      });
    });

    // A tab opened and not used is not a version: it is ignored here and left
    // out of the save, rather than refused as a half-filled one.
    it("ignores a blank tab beside a complete one", () => {
      const s = validConsumerState();
      s.translations.drafts = {
        ...s.translations.drafts,
        fi: { name: " ", shortDescription: "", longDescription: "\n", voiceJoinInstructions: "" },
      };
      expect(validate(s, consumerConfig)).toBeNull();
    });

    it("refuses a tab with only a long description as incomplete", () => {
      const s = validConsumerState();
      s.translations.drafts = {
        ...s.translations.drafts,
        fi: { name: "", shortDescription: "", longDescription: "Pitkä kuvaus", voiceJoinInstructions: "" },
      };
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "translationIncomplete",
        values: { locale: "fi" },
      });
    });

    it("names the first incomplete tab in locale order", () => {
      const s = validConsumerState();
      s.translations.drafts = {
        fr: { name: "Club", shortDescription: "", longDescription: "", voiceJoinInstructions: "" },
        en: { name: "Club", shortDescription: "A club", longDescription: "", voiceJoinInstructions: "" },
        sv: { name: "", shortDescription: "En klubb", longDescription: "", voiceJoinInstructions: "" },
      };
      // SUPPORTED_LOCALES puts sv before fr.
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "translationIncomplete",
        values: { locale: "sv" },
      });
    });
  });

  describe("identity", () => {
    it("requires a topic", () => {
      const s = validConsumerState();
      s.topic = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "topicRequired",
      });
    });

    it("requires spoken language", () => {
      const s = validConsumerState();
      s.spokenLanguageCode = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "spokenLanguageRequired",
      });
    });

    it("rejects an invalid material URL", () => {
      const s = validConsumerState();
      s.materialUrl = "not-a-url";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "materialUrlInvalid",
      });
    });

    it("accepts a blank material URL (optional field)", () => {
      const s = validConsumerState();
      s.materialUrl = "";
      expect(validate(s, consumerConfig)).toBeNull();
    });

    // The link field ends up as the `href` of an anchor somebody clicks, so
    // "parses as a URL" is not the bar — `new URL()` is perfectly happy with a
    // script URI, and storing one is a stored-XSS hole with an extra step. The
    // rule is an allow-list of the two web schemes, and these are the cases that
    // hold it there.
    const HOSTILE_SCHEMES = [
      "javascript:alert(1)",
      // Uppercased, because the URL parser normalizes the scheme and a
      // hand-rolled `startsWith("javascript:")` check would not.
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      // Parses fine and is not the web: a file path is not a lesson plan.
      "file:///etc/passwd",
    ];

    for (const hostile of HOSTILE_SCHEMES) {
      it(`rejects ${hostile.split(":")[0]}: as a material URL`, () => {
        const s = validConsumerState();
        s.materialUrl = hostile;
        expect(validate(s, consumerConfig)?.messageKey).toBe(
          "materialUrlInvalid",
        );
      });
    }

    it("accepts http and https on the link field", () => {
      // The allow-list has to stay an allow-list of *two*: dropping plain http
      // would break every link an admin has already saved.
      for (const scheme of ["http", "https"]) {
        const s = validConsumerState();
        s.materialUrl = `${scheme}://drive.sog.gg/lesson-plans`;
        expect(validate(s, consumerConfig), scheme).toBeNull();
      }
    });
  });

  describe("audience", () => {
    it("rejects a non-integer min age", () => {
      const s = validConsumerState();
      s.minAge = "5.5";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "minAgeInvalid",
      });
    });

    it("rejects max age below min", () => {
      const s = validConsumerState();
      s.minAge = "10";
      s.maxAge = "5";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "maxAgeInvalid",
      });
    });

    // The DB CHECK the form is standing in front of: a product nobody can take
    // a seat on is not a product. The section makes the state unreachable by
    // disabling the last remaining tick; this is the backstop behind it.
    it("rejects a product with no audience at all", () => {
      const s = validConsumerState();
      s.forGamers = false;
      s.forParents = false;
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "audienceRequired",
      });
    });

    // `Number("")` is 0, a perfectly valid age — so emptiness has to be its own
    // question, asked before the parse, and answered in its own words.
    it("rejects a blank min age while For gamers is ticked", () => {
      const s = validConsumerState();
      s.minAge = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "minAgeRequired",
      });
    });

    it("rejects a blank max age while For gamers is ticked", () => {
      const s = validConsumerState();
      s.maxAge = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "maxAgeRequired",
      });
    });

    it("rejects whitespace-only ages while For gamers is ticked", () => {
      const s = validConsumerState();
      s.minAge = "  ";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "minAgeRequired",
      });
    });

    it("accepts blank ages on a parents-only product", () => {
      const s = validConsumerState();
      s.forGamers = false;
      s.forParents = true;
      s.minAge = "";
      s.maxAge = "";
      expect(validate(s, consumerConfig)).toBeNull();
    });

    // Unticking For gamers hides the fields without emptying them, so whatever
    // was typed is still sitting in state at submit. It must not be judged: the
    // payload builder is going to drop it on the floor either way.
    it("ignores a stale, self-contradicting range once For gamers is unticked", () => {
      const s = validConsumerState();
      s.forGamers = false;
      s.forParents = true;
      s.minAge = "10";
      s.maxAge = "5";
      expect(validate(s, consumerConfig)).toBeNull();
    });

    it("still requires a valid range on a both-audience product", () => {
      const s = validConsumerState();
      s.forParents = true; // forGamers stays ticked
      s.minAge = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "minAgeRequired",
      });
    });
  });

  describe("location", () => {
    it("requires a site for in-person consumer clubs", () => {
      const s = validConsumerState();
      s.deliveryMode = "in_person";
      s.locationId = null;
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "siteRequired",
      });
    });

    it("requires a municipality for online municipality clubs", () => {
      const s = validConsumerState();
      s.deliveryMode = "online";
      s.locationId = null;
      expect(validate(s, muniConfig)).toEqual({
        messageKey: "municipalityRequired",
      });
    });

    it("requires a site for a hybrid product, even a municipality club", () => {
      const s = validConsumerState();
      s.deliveryMode = "hybrid";
      s.locationId = null;
      expect(validate(s, consumerConfig)).toEqual({ messageKey: "siteRequired" });
      expect(validate(s, muniConfig)).toEqual({ messageKey: "siteRequired" });
    });

    it("does not require a location for online consumer clubs", () => {
      const s = validConsumerState();
      s.deliveryMode = "online";
      s.locationId = null;
      expect(validate(s, consumerConfig)).toBeNull();
    });
  });

  describe("when", () => {
    it("requires a startDate", () => {
      const s = validConsumerState();
      s.startDate = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "startDateRequired",
      });
    });

    it("requires endDate for camps and municipality clubs", () => {
      const s = validConsumerState();
      s.startDate = "2026-09-01";
      s.endDate = "";
      // Camp uses multi_day_bounded — endDate is required.
      const campState = { ...s, scheduleSlots: s.scheduleSlots.slice(0, 1) };
      expect(validate(campState, campConfig)).toEqual({
        messageKey: "endDateRequired",
      });
      // Muni clubs always require a municipality, even online — give it one
      // so we get past the location check and reach the endDate check.
      const muniState = { ...s, locationId: "muni-id" };
      expect(validate(muniState, muniConfig)).toEqual({
        messageKey: "endDateRequired",
      });
    });

    it("does NOT require endDate for consumer clubs (weekly_ongoing)", () => {
      const s = validConsumerState();
      s.hasEndDate = false;
      s.endDate = "";
      expect(validate(s, consumerConfig)).toBeNull();
    });

    it("requires endDate for a consumer club once an end date is opted in", () => {
      const s = validConsumerState();
      s.hasEndDate = true;
      s.endDate = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "endDateRequired",
      });
    });

    it("does NOT require endDate for events (single_date)", () => {
      const s = validConsumerState();
      s.endDate = "";
      s.startDate = "2026-09-01";
      s.paidMode = "free";
      s.seatCount = "30";
      // Event needs a single slot.
      s.scheduleSlots = [
        { weekday: 0, start_time: "18:00", duration_minutes: 90 },
      ];
      expect(validate(s, eventConfig)).toBeNull();
    });

    it("requires at least one schedule slot", () => {
      const s = validConsumerState();
      s.scheduleSlots = [];
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "scheduleRequired",
      });
    });
  });

  describe("billing & seats", () => {
    it("rejects seat count of 0", () => {
      const s = validConsumerState();
      s.seatCount = "0";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "seatCountInvalid",
      });
    });

    it("asks for a blank seat count in its own words", () => {
      // Not "must be a positive integer" — nothing was typed, so there is
      // nothing wrong with what was typed, and the number-shaped complaint
      // sends the admin looking for a mistake they did not make.
      const s = validConsumerState();
      s.seatCount = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "seatCountRequired",
      });
    });

    it("requires a cap on a municipality club", () => {
      // The one type with no uncapped option: it is contracted for a specific
      // number of places. A stored uncapped muni row loads as capped-and-blank
      // (see existingFormState), so this is also the heal-on-write refusal.
      const s = validMuniState();
      s.seatCount = "";
      expect(validate(s, muniConfig)).toEqual({
        messageKey: "seatCountRequired",
      });
    });

    it("heals a stored uncapped municipality club into a required cap", () => {
      // The edit-path half of the rule above, which is why it belongs here and
      // not among the payload builders: nothing is built. Muni has no uncapped
      // option, so the row loads as capped-with-a-blank number and validation
      // demands the contracted figure before any payload can be built at all.
      const state = existingFormState(
        mockDetailRow({
          product_type: "municipality_club",
          billing_mode: "external_contract",
          seat_count: null,
          // A muni club is bounded and anchors to its funding municipality;
          // without these, validation stops before it reaches the seat count.
          end_date: "2026-12-01",
          location_id: "00000000-0000-0000-0000-0000000000aa",
        }),
        muniConfig,
        "en",
      );

      expect(state.uncapped).toBe(false);
      expect(state.seatCount).toBe("");
      expect(validate(state, muniConfig)).toEqual({
        messageKey: "seatCountRequired",
      });
    });

    it("accepts a free consumer club", () => {
      // Clubs became free-or-paid; a free one collects no price at all, so the
      // blank price map the paid path would refuse is fine here.
      const s = validConsumerState();
      s.paidMode = "free";
      s.prices = { eur: { session: "", month: "" } };
      expect(validate(s, consumerConfig)).toBeNull();
    });

    it("does NOT require seat count when free event is uncapped", () => {
      const s = validConsumerState();
      s.paidMode = "free";
      s.uncapped = true;
      s.seatCount = "";
      s.startDate = "2026-09-01";
      s.scheduleSlots = [
        { weekday: 0, start_time: "18:00", duration_minutes: 90 },
      ];
      expect(validate(s, eventConfig)).toBeNull();
    });

    it("allows a paid consumer club to be uncapped (no seat count)", () => {
      // Seat caps are orthogonal to billing — any type may opt out of a
      // seat count, not just free events, and no DB constraint ties a null
      // seat count to a free product.
      const s = validConsumerState();
      s.uncapped = true;
      s.seatCount = "";
      expect(validate(s, consumerConfig)).toBeNull();
    });

    it("rejects missing monthly price for paid consumer clubs", () => {
      const s = validConsumerState();
      s.prices.eur = { session: "8.50", month: "" };
      const result = validate(s, consumerConfig);
      expect(result).toEqual({
        messageKey: "priceMonthMissing",
        values: { currency: "EUR" },
      });
    });

    // A paid product's price is validated through the exact value the payload
    // will store, and it has to reach the currency's minimum charge at Stripe.
    // Zero is not a price the admin may type: "free" is the billing radio's
    // answer, and a €0 paid product would advertise a checkout the server has
    // nothing to charge for. The failure carries the minimum in *cents* — the
    // form formats it into the viewer's money string.
    const EUR_MINIMUM = { currency: "EUR", minimum: 50 };

    it("rejects a negative or malformed monthly price", () => {
      for (const month of ["-30.00", "abc", "1e999"]) {
        const s = validConsumerState();
        s.prices.eur = { session: "10.00", month };
        expect(validate(s, consumerConfig), month).toEqual({
          messageKey: "priceMonthInvalid",
          values: EUR_MINIMUM,
        });
      }
    });

    it("rejects a zero monthly price on a paid consumer club", () => {
      for (const month of ["0", "0.00", "0.001"]) {
        const s = validConsumerState();
        s.prices.eur = { session: "10.00", month };
        expect(validate(s, consumerConfig), month).toEqual({
          messageKey: "priceMonthInvalid",
          values: EUR_MINIMUM,
        });
      }
    });

    it("rejects a zero upfront total on a paid camp and a paid event", () => {
      for (const session of ["0", "0.00"]) {
        const camp = validCampState();
        camp.prices.eur = { session, month: "" };
        expect(validate(camp, campConfig), session).toEqual({
          messageKey: "priceSessionInvalid",
          values: EUR_MINIMUM,
        });

        const event = validEventState();
        event.paidMode = "paid";
        event.prices.eur = { session, month: "" };
        expect(validate(event, eventConfig), session).toEqual({
          messageKey: "priceSessionInvalid",
          values: EUR_MINIMUM,
        });
      }
    });

    // Under Stripe's €0.50 floor a price is not merely small, it is unsellable:
    // Stripe refuses the charge with `amount_too_small`, so the product saves
    // fine and then fails at checkout, on the family rather than on the admin
    // who typed it. Rejecting only zero left this whole band open.
    it("rejects a price below the currency's minimum charge", () => {
      for (const month of ["0.01", "0.49"]) {
        const s = validConsumerState();
        s.prices.eur = { session: "", month };
        expect(validate(s, consumerConfig), month).toEqual({
          messageKey: "priceMonthInvalid",
          values: EUR_MINIMUM,
        });
      }

      // The same band on the other shape: the floor is the currency's, so it
      // binds a camp's upfront total exactly as it binds a club's month, and
      // both ends of the band are checked on both.
      for (const session of ["0.01", "0.49"]) {
        const camp = validCampState();
        camp.prices.eur = { session, month: "" };
        expect(validate(camp, campConfig), session).toEqual({
          messageKey: "priceSessionInvalid",
          values: EUR_MINIMUM,
        });
      }
    });

    it("accepts a price exactly at the currency's minimum charge", () => {
      const s = validConsumerState();
      s.prices.eur = { session: "", month: "0.50" };
      expect(validate(s, consumerConfig)).toBeNull();

      const camp = validCampState();
      camp.prices.eur = { session: "0.50", month: "" };
      expect(validate(camp, campConfig)).toBeNull();
    });

    it("accepts a free camp with no price at all", () => {
      // Camps became free-or-paid alongside clubs and events; a free one
      // collects no price, so the blank map the paid path refuses is fine.
      const s = validCampState();
      s.paidMode = "free";
      s.prices = { eur: { session: "", month: "" } };
      expect(validate(s, campConfig)).toBeNull();
    });

    it("validates the monthly price for clubs and the session total for camps", () => {
      // Camp is upfront_total — month is irrelevant.
      const camp = validConsumerState();
      camp.scheduleSlots = [
        { weekday: 0, start_time: "10:00", duration_minutes: 180 },
        { weekday: 2, start_time: "10:00", duration_minutes: 180 },
        { weekday: 4, start_time: "10:00", duration_minutes: 180 },
      ];
      camp.startDate = "2026-09-01";
      camp.endDate = "2026-09-05";
      camp.prices = {
        eur: { session: "100", month: "" },
      };
      expect(validate(camp, campConfig)).toBeNull();

      // Consumer club needs the month price too.
      const club = validConsumerState();
      club.prices.eur = { session: "10.00", month: "" };
      const result = validate(club, consumerConfig);
      expect(result?.messageKey).toBe("priceMonthMissing");
    });

    it("skips pricing block entirely for municipality clubs (external billing)", () => {
      const s = validConsumerState();
      s.startDate = "2026-09-01";
      s.endDate = "2026-12-15";
      s.locationId = "muni-id";
      s.prices = {
        eur: { session: "", month: "" },
      };
      expect(validate(s, muniConfig)).toBeNull();
    });
  });

  describe("registration timing", () => {
    it("requires a date when registration mode is scheduled", () => {
      const s = validConsumerState();
      s.registrationOpensMode = "scheduled";
      s.registrationOpensDate = "";
      expect(validate(s, consumerConfig)).toEqual({
        messageKey: "registrationOpensDateRequired",
      });
    });

    it("does not require a date for immediate registration", () => {
      const s = validConsumerState();
      s.registrationOpensMode = "immediately";
      s.registrationOpensDate = "";
      expect(validate(s, consumerConfig)).toBeNull();
    });
  });

  it("returns null for a fully-valid consumer-club state (anchor)", () => {
    expect(validate(validConsumerState(), consumerConfig)).toBeNull();
  });
});

describe("buildCreateInput", () => {
  it("converts the monthly price to cents as price_cents for clubs", () => {
    // Consumer clubs charge a flat monthly subscription, so the monthly input
    // becomes price_cents and the session input is ignored. See decimalToCents
    // in src/lib/money.ts.
    const s = validConsumerState();
    s.prices.eur = { session: "10.005", month: "30.99" };
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.prices).toEqual([{ currency: "eur", price_cents: 3099 }]);
  });

  it("uses the upfront total as price_cents for upfront_total products (camp)", () => {
    const s = validConsumerState();
    s.scheduleSlots = [
      { weekday: 0, start_time: "10:00", duration_minutes: 180 },
    ];
    s.startDate = "2026-09-01";
    s.endDate = "2026-09-05";
    s.prices = {
      eur: { session: "100", month: "" },
    };
    const out = buildCreateInput(s, "camp", campConfig);
    expect(out.prices).toEqual([{ currency: "eur", price_cents: 10000 }]);
  });

  it("emits an empty prices array for external_contract billing (muni)", () => {
    const s = validConsumerState();
    s.startDate = "2026-09-01";
    s.endDate = "2026-12-15";
    s.locationId = "muni-id";
    const out = buildCreateInput(s, "municipality_club", muniConfig);
    expect(out.prices).toEqual([]);
    expect(out.billing_mode).toBe("external_contract");
  });

  it("writes a consumer club's end_date only when one is opted in", () => {
    // Ongoing (the default) → null; opting into a date carries it through.
    const ongoing = validConsumerState();
    expect(ongoing.hasEndDate).toBe(false);
    expect(
      buildCreateInput(ongoing, "consumer_club", consumerConfig).end_date
    ).toBe(null);

    const dated = validConsumerState();
    dated.hasEndDate = true;
    dated.endDate = "2026-12-15";
    expect(
      buildCreateInput(dated, "consumer_club", consumerConfig).end_date
    ).toBe("2026-12-15");
  });

  it("emits empty prices for free events", () => {
    const s = validConsumerState();
    s.paidMode = "free";
    s.startDate = "2026-09-01";
    s.scheduleSlots = [
      { weekday: 0, start_time: "18:00", duration_minutes: 90 },
    ];
    const out = buildCreateInput(s, "event", eventConfig);
    expect(out.prices).toEqual([]);
    expect(out.billing_mode).toBe("free");
  });

  it("emits empty prices for a free camp, exactly as for a free event", () => {
    // The enrollment path branches on billing_mode and never on type, so a free
    // camp is the same wire shape a free event is.
    const s = validCampState();
    s.paidMode = "free";
    s.prices = { eur: { session: "", month: "" } };
    const out = buildCreateInput(s, "camp", campConfig);
    expect(out.prices).toEqual([]);
    expect(out.billing_mode).toBe("free");
  });

  describe("event single-date special handling", () => {
    it("derives weekday from startDate using Mon-first (0=Mon..6=Sun)", () => {
      // 2026-09-06 is a Sunday → schema weekday should be 6.
      const s = validConsumerState();
      s.paidMode = "free";
      s.startDate = "2026-09-06";
      s.scheduleSlots = [
        { weekday: 0, start_time: "18:00", duration_minutes: 90 },
      ];
      const out = buildCreateInput(s, "event", eventConfig);
      expect(out.schedule_slots[0].weekday).toBe(6);
    });

    it("derives weekday for a Monday startDate (= 0)", () => {
      // 2026-09-07 is a Monday → schema weekday should be 0.
      const s = validConsumerState();
      s.paidMode = "free";
      s.startDate = "2026-09-07";
      s.scheduleSlots = [
        { weekday: 3, start_time: "18:00", duration_minutes: 90 },
      ];
      const out = buildCreateInput(s, "event", eventConfig);
      expect(out.schedule_slots[0].weekday).toBe(0);
    });

    it("mirrors end_date to start_date for events", () => {
      const s = validConsumerState();
      s.paidMode = "free";
      s.startDate = "2026-09-07";
      s.endDate = ""; // event end_date is hidden in the UI
      s.scheduleSlots = [
        { weekday: 0, start_time: "18:00", duration_minutes: 90 },
      ];
      const out = buildCreateInput(s, "event", eventConfig);
      expect(out.start_date).toBe("2026-09-07");
      expect(out.end_date).toBe("2026-09-07");
    });
  });

  describe("listing is its own knob", () => {
    // Listing says nothing about where a product is in its life: an unlisted
    // product is exactly as purchasable by link as a listed one, and its
    // lifecycle is derived from its dates either way. The payload carries no
    // lifecycle field at all, which is what makes that unambiguous.
    it("carries listing and nothing about the lifecycle", () => {
      const listed = validConsumerState();
      listed.isVisible = true;
      expect(
        buildCreateInput(listed, "consumer_club", consumerConfig).is_visible,
      ).toBe(true);

      const unlisted = validConsumerState();
      unlisted.isVisible = false;
      expect(
        buildCreateInput(unlisted, "consumer_club", consumerConfig).is_visible,
      ).toBe(false);
    });
  });

  describe("registration_opens_at assembly", () => {
    it("interprets the picked time in the product's zone, not the runner's timezone", () => {
      const s = validConsumerState();
      s.registrationOpensMode = "scheduled";
      s.registrationOpensDate = "2026-09-01";
      s.registrationOpensHour = "10";
      s.registrationOpensMinute = "30";
      const out = buildCreateInput(s, "consumer_club", consumerConfig);
      // 2026-09-01 10:30 Helsinki = EEST (UTC+3) → 07:30 UTC. Asserting the
      // exact ISO would silently start passing if we accidentally reverted
      // to browser-local parsing in any non-UTC test runner.
      expect(out.registration_opens_at).toBe("2026-09-01T07:30:00.000Z");
    });

    it("follows the picked zone — one wall clock, two instants", () => {
      // The same date and the same clock face in two zones must not produce the
      // same instant, or the picker is decorative. January, so both zones are
      // on standard time and the gap is the plain one-hour offset difference
      // (Helsinki UTC+2, Paris UTC+1) with no DST asymmetry to explain away.
      const wallClock = (timezone: string) => {
        const s = validConsumerState();
        s.timezone = timezone;
        s.registrationOpensMode = "scheduled";
        s.registrationOpensDate = "2026-01-15";
        s.registrationOpensHour = "09";
        s.registrationOpensMinute = "00";
        return buildCreateInput(s, "consumer_club", consumerConfig)
          .registration_opens_at;
      };

      expect(wallClock("Europe/Helsinki")).toBe("2026-01-15T07:00:00.000Z");
      expect(wallClock("Europe/Paris")).toBe("2026-01-15T08:00:00.000Z");
      expect(
        new Date(wallClock("Europe/Paris")).getTime() -
          new Date(wallClock("Europe/Helsinki")).getTime(),
      ).toBe(60 * 60 * 1000);
    });

    it("resolves immediate mode to ~now", () => {
      const s = validConsumerState();
      s.registrationOpensMode = "immediately";
      s.registrationOpensDate = "2026-09-01"; // ignored
      const before = Date.now();
      const out = buildCreateInput(s, "consumer_club", consumerConfig);
      const after = Date.now();
      const t = new Date(out.registration_opens_at).getTime();
      expect(t).toBeGreaterThanOrEqual(before);
      expect(t).toBeLessThanOrEqual(after);
    });
  });

  it("trims translation name and description", () => {
    const s = validConsumerState();
    s.translations.drafts = {
      en: {
        name: "  Padded Club  ",
        shortDescription: "  Padded desc  ",
        longDescription: "",
        voiceJoinInstructions: "",
      },
    };
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.translations[0]).toEqual({
      locale: "en",
      name: "Padded Club",
      short_description: "Padded desc",
      long_description: null,
      voice_join_instructions: null,
    });
  });

  it("sends every written tab in locale order and leaves a blank one out", () => {
    const s = validConsumerState();
    s.translations.drafts = {
      sv: { name: "Klubb", shortDescription: "En klubb", longDescription: "", voiceJoinInstructions: "" },
      fi: { name: "  ", shortDescription: "", longDescription: "\n\n", voiceJoinInstructions: "" },
      en: {
        name: "Club",
        shortDescription: "A club",
        longDescription: "# About\n",
        voiceJoinInstructions: "",
      },
    };
    const out = buildUpdateInput(s, consumerConfig);
    expect(out.translations).toEqual([
      {
        locale: "en",
        name: "Club",
        short_description: "A club",
        long_description: "# About",
        voice_join_instructions: null,
      },
      {
        locale: "sv",
        name: "Klubb",
        short_description: "En klubb",
        long_description: null,
        voice_join_instructions: null,
      },
    ]);
  });

  // Staff-facing, and it lands in its own table rather than on the product —
  // so the assertion is that it is emitted at all, and emitted trimmed.
  it("emits null material_url when blank, trims when set", () => {
    const s = validConsumerState();
    s.materialUrl = "";
    expect(
      buildCreateInput(s, "consumer_club", consumerConfig).material_url,
    ).toBeNull();
    s.materialUrl = "  https://drive.sog.gg/lesson-plans  ";
    expect(
      buildCreateInput(s, "consumer_club", consumerConfig).material_url,
    ).toBe("https://drive.sog.gg/lesson-plans");
  });

  it("rejects a material_url that is not a valid URL", () => {
    const s = validConsumerState();
    s.materialUrl = "drive.sog.gg/lesson-plans";
    expect(validate(s, consumerConfig)?.messageKey).toBe("materialUrlInvalid");
  });

  it("emits null seat_count when free event is uncapped", () => {
    const s = validConsumerState();
    s.paidMode = "free";
    s.uncapped = true;
    s.seatCount = "";
    s.startDate = "2026-09-01";
    s.scheduleSlots = [
      { weekday: 0, start_time: "18:00", duration_minutes: 90 },
    ];
    const out = buildCreateInput(s, "event", eventConfig);
    expect(out.seat_count).toBeNull();
  });

  it("emits null seat_count when a paid consumer club is uncapped", () => {
    const s = validConsumerState();
    s.uncapped = true;
    s.seatCount = ""; // ignored when uncapped
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.seat_count).toBeNull();
    expect(out.billing_mode).toBe("paid");
  });

  it("emits a free, hard-capped consumer club with no prices", () => {
    // The free club: billing_mode free, so the cap the RPC validates before it
    // writes the seat is a hard one, and no price rows are collected at all.
    const s = validConsumerState();
    s.paidMode = "free";
    s.uncapped = false;
    s.seatCount = "16";
    s.waitlistEnabled = true;
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.billing_mode).toBe("free");
    expect(out.seat_count).toBe(16);
    expect(out.waitlist_enabled).toBe(true);
    expect(out.prices).toEqual([]);
  });

  it("sends the zone the form holds, not a constant", () => {
    // The form used to pin every product to Helsinki. It is now a field, and
    // the whole point is that what the admin picked is what is written — a
    // build that quietly substituted a default would re-time every session of
    // a product authored anywhere else.
    const s = validConsumerState();
    expect(s.timezone).toBe("Europe/Helsinki"); // the create form's default
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.timezone).toBe("Europe/Helsinki");

    s.timezone = "Europe/Paris";
    const paris = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(paris.timezone).toBe("Europe/Paris");
  });
});

// The audience flags and the age range are one decision on the wire: ages are a
// property of the gamer audience, so they are present exactly when `for_gamers`
// is — enforced by a CHECK, which makes every shape below a save that either
// works or is refused outright.
describe("audience and ages on the wire", () => {
  it("creates a for-gamers product with its range by default", () => {
    // The create form's seeded audience, unread and unedited: children, with
    // the default range. Every product the form could make before audiences
    // existed had exactly this shape.
    const s = initialState(consumerConfig, "en");
    expect(s.forGamers).toBe(true);
    expect(s.forParents).toBe(false);

    const out = buildCreateInput(
      validConsumerState(),
      "consumer_club",
      consumerConfig,
    );
    expect(out.for_gamers).toBe(true);
    expect(out.for_parents).toBe(false);
    expect(out.min_age).toBe(7);
    expect(out.max_age).toBe(12);
  });

  it("emits null ages for a parents-only product, not 0 and not \"null\"", () => {
    const s = validConsumerState();
    s.forGamers = false;
    s.forParents = true;
    s.minAge = "";
    s.maxAge = "";
    const out = buildCreateInput(s, "consumer_club", consumerConfig);

    expect(out.for_gamers).toBe(false);
    expect(out.for_parents).toBe(true);
    // The two ways this has gone wrong: `Number("")` is 0 (a real age the DB
    // would store, and a CHECK violation on a product with no gamer audience),
    // and `String(null)` is "null" (which parses back as NaN).
    expect(out.min_age).toBeNull();
    expect(out.max_age).toBeNull();
    expect(out.min_age).not.toBe(0);
    expect(out.max_age).not.toBe(0);
  });

  // Unticking For gamers hides the age fields without emptying them, so the
  // typed range survives a mis-click for as long as the form is open. What must
  // not survive is the range reaching the database — the flag decides, not the
  // boxes.
  it("drops a still-typed range once For gamers is unticked", () => {
    const s = validConsumerState();
    s.forGamers = false;
    s.forParents = true;
    s.minAge = "7";
    s.maxAge = "12";
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.min_age).toBeNull();
    expect(out.max_age).toBeNull();
  });

  it("sends the soft limits with the range, and drops them with it", () => {
    const s = validConsumerState();
    s.minAge = "9";
    s.maxAge = "13";
    s.softMinAge = 8;
    s.softMaxAge = 15;
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.soft_min_age).toBe(8);
    expect(out.soft_max_age).toBe(15);

    s.forGamers = false;
    s.forParents = true;
    const dropped = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(dropped.soft_min_age).toBeNull();
    expect(dropped.soft_max_age).toBeNull();
  });

  it("sends a hard end as null", () => {
    const out = buildCreateInput(
      validConsumerState(),
      "consumer_club",
      consumerConfig,
    );
    expect(out.soft_min_age).toBeNull();
    expect(out.soft_max_age).toBeNull();
  });

  it("keeps the range on a both-audience product", () => {
    const s = validConsumerState();
    s.forParents = true;
    s.minAge = "9";
    s.maxAge = "14";
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.for_gamers).toBe(true);
    expect(out.for_parents).toBe(true);
    expect(out.min_age).toBe(9);
    expect(out.max_age).toBe(14);
  });

  // Every product type gets the checkboxes — the capability is deliberately not
  // narrowed to events, which is only where it is expected to be used first.
  it("carries the audience on every product type", () => {
    const camp = validConsumerState();
    camp.forGamers = false;
    camp.forParents = true;
    camp.minAge = "";
    camp.maxAge = "";
    camp.endDate = "2026-09-05";
    camp.prices = { eur: { session: "120.00", month: "" } };
    const out = buildCreateInput(camp, "camp", campConfig);
    expect(out.for_gamers).toBe(false);
    expect(out.for_parents).toBe(true);
    expect(out.min_age).toBeNull();
  });
});

// The Fennoa invoice customer is the municipality fee's neighbour on the
// payload — the same municipality-only shape, forced to null everywhere else so
// a stale draft cannot trip the DB CHECK — and answers the other half of the
// invoicing question: the fee says what a session costs, this says who is
// billed for it.
describe("the invoice customer on the wire", () => {
  it("creates a club with no customer by default", () => {
    const s = initialState(muniConfig, "en");
    expect(s.invoiceCustomerId).toBeNull();

    const out = buildCreateInput(
      validConsumerState(),
      "municipality_club",
      muniConfig,
    );
    // Present and null, never absent: the wire schema requires the field and
    // the RPC parameter is DEFAULT NULL, so a missing key would be a 400
    // rather than a club quietly left with no buyer.
    expect(out).toHaveProperty("invoice_customer_id");
    expect(out.invoice_customer_id).toBeNull();
  });

  it("carries a chosen customer through to both payloads", () => {
    const CUSTOMER_ID = "7c1f6a4e-2b58-4f0a-9d3c-51ae7b208f64";
    const s = validConsumerState();
    s.invoiceCustomerId = CUSTOMER_ID;
    expect(
      buildCreateInput(s, "municipality_club", muniConfig).invoice_customer_id,
    ).toBe(CUSTOMER_ID);
    expect(buildUpdateInput(s, muniConfig).invoice_customer_id).toBe(
      CUSTOMER_ID,
    );
  });

  it("emits an explicit null when a club is unlinked again", () => {
    // The update RPC assigns the column on every call, so "leave the buyer
    // alone" and "unlink the club" would be the same wire shape if the field
    // could go missing.
    const s = validConsumerState();
    s.invoiceCustomerId = null;
    const cleared = buildUpdateInput(s, muniConfig);
    expect(cleared).toHaveProperty("invoice_customer_id");
    expect(cleared.invoice_customer_id).toBeNull();
  });

  it("forces the customer to null for non-municipality products", () => {
    // A stale draft carried across a type change must not leak — the DB CHECK
    // (chk_products_invoice_customer_only_for_muni) refuses a customer on
    // anything but a municipality club, exactly as it refuses a muni fee.
    const s = validConsumerState();
    s.invoiceCustomerId = "7c1f6a4e-2b58-4f0a-9d3c-51ae7b208f64";
    expect(
      buildCreateInput(s, "consumer_club", consumerConfig)
        .invoice_customer_id,
    ).toBeNull();
    expect(buildUpdateInput(s, consumerConfig).invoice_customer_id).toBeNull();
  });
});

// The holiday calendars a club follows: a whole-set answer like the consent
// slugs, always present on the wire, and clubs-only like the invoice customer.
describe("the holiday calendars on the wire", () => {
  const CAL_A = "9a3e5f1c-2d4b-4c6a-8e7f-0b1c2d3e4f5a";
  const CAL_B = "4f2a8c6e-1b3d-4e5f-a7c9-d0e1f2a3b4c5";

  it("creates a club following no calendars by default", () => {
    expect(initialState(consumerConfig, "en").holidayCalendarIds).toEqual([]);
    const out = buildCreateInput(
      validConsumerState(),
      "consumer_club",
      consumerConfig,
    );
    // Present and empty, never absent: the RPC replaces the whole set and
    // reads a missing argument as "follows none".
    expect(out.holiday_calendar_ids).toEqual([]);
  });

  it("carries the picked calendars through to both payloads, for both club types", () => {
    const s = validConsumerState();
    s.holidayCalendarIds = [CAL_A, CAL_B];
    expect(
      buildCreateInput(s, "consumer_club", consumerConfig).holiday_calendar_ids,
    ).toEqual([CAL_A, CAL_B]);
    expect(buildUpdateInput(s, consumerConfig).holiday_calendar_ids).toEqual([
      CAL_A,
      CAL_B,
    ]);
    expect(buildUpdateInput(s, muniConfig).holiday_calendar_ids).toEqual([
      CAL_A,
      CAL_B,
    ]);
  });

  it("sends an empty array for camps and events, whatever the draft holds", () => {
    // A stale draft must not reach the RPC, which refuses a calendar on any
    // product that is not a club.
    const s = validConsumerState();
    s.holidayCalendarIds = [CAL_A];
    expect(
      buildCreateInput(s, "camp", campConfig).holiday_calendar_ids,
    ).toEqual([]);
    expect(buildUpdateInput(s, eventConfig).holiday_calendar_ids).toEqual([]);
  });
});

// The design tag rides on the same payload as the audience above but answers a
// different question — who the sessions were built for, not who may hold a seat
// — so it gets its own block rather than being folded into the audience cases.
describe("the design tag on the wire", () => {
  it("creates an untagged product by default", () => {
    const s = initialState(consumerConfig, "en");
    expect(s.tag).toBeNull();

    const out = buildCreateInput(
      validConsumerState(),
      "consumer_club",
      consumerConfig,
    );
    // Present and null, never absent. The wire schema requires the field and
    // the RPC parameter is DEFAULT NULL, so a missing key is a 400 rather than
    // a quietly untagged product.
    expect(out).toHaveProperty("tag");
    expect(out.tag).toBeNull();
  });

  it("carries a chosen tag through to the create payload", () => {
    const s = validConsumerState();
    s.tag = "neuroinclusive";
    expect(buildCreateInput(s, "consumer_club", consumerConfig).tag).toBe(
      "neuroinclusive",
    );
  });

  it("carries a chosen tag through to the update payload", () => {
    const s = validConsumerState();
    s.tag = "advanced";
    expect(buildUpdateInput(s, consumerConfig).tag).toBe("advanced");
  });

  // Clearing has to be expressible, and it has to travel as an explicit null:
  // the update RPC assigns every editable column, so a field that went missing
  // would make "leave the tag alone" and "clear the tag" the same wire shape.
  it("emits an explicit null when a tagged product is untagged again", () => {
    const s = validConsumerState();
    s.tag = "beginner";
    expect(buildUpdateInput(s, consumerConfig).tag).toBe("beginner");

    s.tag = null;
    const cleared = buildUpdateInput(s, consumerConfig);
    expect(cleared).toHaveProperty("tag");
    expect(cleared.tag).toBeNull();
  });

  it("carries the tag on every product type", () => {
    const camp = validConsumerState();
    camp.tag = "beginner";
    camp.endDate = "2026-09-05";
    camp.prices = { eur: { session: "120.00", month: "" } };
    expect(buildCreateInput(camp, "camp", campConfig).tag).toBe("beginner");
  });

});

// The region lock is a third dimension again: the audience says who may hold a
// seat, the tag says who the sessions were built for, and this says where those
// people have to live. Its wire discipline is the tag's — required-nullable,
// with an explicit null meaning "unlocked" — plus one rule of its own: a type
// that offers no lock never sends one.
describe("the region lock on the wire", () => {
  it("creates an unlocked product by default", () => {
    const s = initialState(consumerConfig, "en");
    expect(s.regionLockCountry).toBeNull();

    const out = buildCreateInput(
      validConsumerState(),
      "consumer_club",
      consumerConfig,
    );
    // Present and null, never absent — same reason as the tag: the RPC
    // parameter is DEFAULT NULL, so a missing key would unlock silently.
    expect(out).toHaveProperty("region_lock_country");
    expect(out.region_lock_country).toBeNull();
  });

  it("carries a chosen country through create and update alike", () => {
    const s = validConsumerState();
    s.regionLockCountry = "FI";
    expect(
      buildCreateInput(s, "consumer_club", consumerConfig).region_lock_country,
    ).toBe("FI");
    expect(buildUpdateInput(s, consumerConfig).region_lock_country).toBe("FI");
  });

  it("emits an explicit null when a locked product is unlocked again", () => {
    const s = validConsumerState();
    s.regionLockCountry = "SE";
    expect(buildUpdateInput(s, consumerConfig).region_lock_country).toBe("SE");

    s.regionLockCountry = null;
    const cleared = buildUpdateInput(s, consumerConfig);
    expect(cleared).toHaveProperty("region_lock_country");
    expect(cleared.region_lock_country).toBeNull();
  });

  it("forces null for a type that offers no lock", () => {
    // Municipality clubs are the one non-lockable type — their country is
    // settled by the separate countryBound mechanism — and the form hides the
    // control for them. A draft can still be *carrying* a code (a state object
    // built for another type, or a row locked before the flag existed), so the
    // payload builder is where the type's answer is imposed: one gate on the
    // write rather than one on every path to it.
    const s = validConsumerState();
    s.regionLockCountry = "FI";
    s.endDate = "2027-05-31";
    s.uncapped = false;
    s.seatCount = "12";
    expect(buildUpdateInput(s, muniConfig).region_lock_country).toBeNull();
    // And the lockable types are unaffected by that rule.
    expect(buildUpdateInput(s, campConfig).region_lock_country).toBe("FI");
  });
});

// The creation requirement is a staff-facing flag with the tag's "assign on
// every call" hazard and the OPPOSITE wire shape: the column is NOT NULL, so its
// RPC parameter defaults to `false` rather than to null, and the answer has to
// travel as a real boolean on every save. An omission would not be "no answer",
// it would be "unflag this product".
describe("the creation requirement on the wire", () => {
  it("creates an unflagged product by default", () => {
    expect(initialState(consumerConfig, "en").requiresGamerCreations).toBe(
      false,
    );

    const out = buildCreateInput(
      validConsumerState(),
      "consumer_club",
      consumerConfig,
    );
    expect(out).toHaveProperty("requires_gamer_creations");
    expect(out.requires_gamer_creations).toBe(false);
  });

  it("carries the flag through create and update alike", () => {
    const s = validConsumerState();
    s.requiresGamerCreations = true;
    expect(
      buildCreateInput(s, "consumer_club", consumerConfig)
        .requires_gamer_creations,
    ).toBe(true);
    expect(buildUpdateInput(s, consumerConfig).requires_gamer_creations).toBe(
      true,
    );
  });

  it("emits an explicit false when a flagged product is unflagged again", () => {
    const s = validConsumerState();
    s.requiresGamerCreations = true;
    expect(buildUpdateInput(s, consumerConfig).requires_gamer_creations).toBe(
      true,
    );

    s.requiresGamerCreations = false;
    const cleared = buildUpdateInput(s, consumerConfig);
    // Present and false, never absent — the RPC parameter's own default is
    // false, so a missing key and a deliberate unflag would be one request.
    expect(cleared).toHaveProperty("requires_gamer_creations");
    expect(cleared.requires_gamer_creations).toBe(false);
  });

  it("is offered on every product type — no config gate", () => {
    // The obligation comes from a sponsor's contract rather than from the kind
    // of product, and the database has no per-type rule for a gate to mirror.
    const s = validConsumerState();
    s.requiresGamerCreations = true;
    s.endDate = "2027-05-31";
    s.uncapped = false;
    s.seatCount = "12";
    expect(buildUpdateInput(s, muniConfig).requires_gamer_creations).toBe(true);
    expect(buildUpdateInput(s, campConfig).requires_gamer_creations).toBe(true);
    expect(buildUpdateInput(s, eventConfig).requires_gamer_creations).toBe(
      true,
    );
  });
});

describe("fees", () => {
  it("maps fee drafts to cents: fee→cents, volunteer→0, unknown/none→null", () => {
    const s = validConsumerState();
    s.primaryGeduFee = { status: "fee", amount: "25.00" };
    s.assistantGeduFee = { status: "volunteer", amount: "" };
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.primary_gedu_fee_cents).toBe(2500);
    expect(out.assistant_gedu_fee_cents).toBe(0);
  });

  it("defaults primary gedu to unknown (null) and assistant to none (null)", () => {
    const out = buildCreateInput(
      validConsumerState(),
      "consumer_club",
      consumerConfig,
    );
    expect(out.primary_gedu_fee_cents).toBeNull();
    expect(out.assistant_gedu_fee_cents).toBeNull();
  });

  it("forces municipality fee to null for non-municipality products", () => {
    const s = validConsumerState();
    // A stale muni draft (the section is hidden for consumer clubs) must not
    // leak — the DB CHECK rejects a muni fee on a non-muni product.
    s.municipalityFee = { status: "fee", amount: "50.00" };
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.municipality_fee_cents).toBeNull();
  });

  it("persists the municipality fee for municipality clubs", () => {
    const s = validConsumerState();
    s.municipalityFee = { status: "fee", amount: "40.00" };
    const out = buildCreateInput(s, "municipality_club", muniConfig);
    expect(out.municipality_fee_cents).toBe(4000);
  });

  it("rejects a 'fee' status with a missing or zero amount", () => {
    const s = validConsumerState();
    s.primaryGeduFee = { status: "fee", amount: "" };
    expect(validate(s, consumerConfig)).toEqual({
      messageKey: "primaryGeduFeeInvalid",
    });
    s.primaryGeduFee = { status: "fee", amount: "0" };
    expect(validate(s, consumerConfig)).toEqual({
      messageKey: "primaryGeduFeeInvalid",
    });
  });

  it("accepts unknown / volunteer / none without an amount", () => {
    const s = validConsumerState();
    s.primaryGeduFee = { status: "volunteer", amount: "" };
    s.assistantGeduFee = { status: "none", amount: "" };
    expect(validate(s, consumerConfig)).toBeNull();
  });

  it("ignores an invalid municipality fee draft on a non-muni club", () => {
    const s = validConsumerState();
    // The muni section is hidden for consumer clubs, so a stale invalid draft
    // must not block submit.
    s.municipalityFee = { status: "fee", amount: "" };
    expect(validate(s, consumerConfig)).toBeNull();
  });

  it("catches an invalid municipality fee on a municipality club", () => {
    const s = validMuniState();
    expect(validate(s, muniConfig)).toBeNull();
    s.municipalityFee = { status: "fee", amount: "" };
    expect(validate(s, muniConfig)).toEqual({
      messageKey: "municipalityFeeInvalid",
    });
  });

  it("round-trips cents back into fee drafts via existingFormState", () => {
    const state = existingFormState(
      mockDetailRow({
        primary_gedu_fee_cents: 2500,
        assistant_gedu_fee_cents: 0,
        municipality_fee_cents: null,
      }),
      consumerConfig,
      "en",
    );
    expect(state.primaryGeduFee).toEqual({ status: "fee", amount: "25.00" });
    expect(state.assistantGeduFee).toEqual({ status: "volunteer", amount: "" });
    expect(state.municipalityFee).toEqual({ status: "unknown", amount: "" });
  });
});

// The waitlist is the queue *behind* a cap, so `seat_count null` +
// `waitlist_enabled true` is not a configuration — it is a queue with nothing to
// queue for. The form can produce that pairing without anyone seeing it (the
// checkbox renders only while capped), so the payload derives the flag from the
// cap rather than copying the form's. These pin both directions of that.
describe("waitlist_enabled is derived from the cap, not copied", () => {
  it("submits no waitlist on an uncapped product, whatever the flag says", () => {
    const s = validConsumerState();
    s.uncapped = true;
    s.seatCount = "";
    s.waitlistEnabled = true; // ticked while capped, then switched to Unlimited

    const out = buildCreateInput(s, "consumer_club", consumerConfig);

    expect(out.seat_count).toBeNull();
    expect(out.waitlist_enabled).toBe(false);
  });

  it("corrects an already-stranded stored row on the next save", () => {
    // Rows predating this rule — and the column's own default — can hold the
    // pairing. Deriving on write means any later save of anything heals it,
    // rather than re-persisting the lie until someone edits the seat controls.
    const state = existingFormState(
      mockDetailRow({ seat_count: null, waitlist_enabled: true }),
      consumerConfig,
      "en",
    );
    expect(state.waitlistEnabled).toBe(true); // shown as stored, not wiped on load

    expect(buildUpdateInput(state, consumerConfig).waitlist_enabled).toBe(false);
  });

  it("restores the tick when the admin toggles Unlimited and back", () => {
    // The radio only moves `uncapped`, so the flag survives the detour — the
    // point of deriving on write rather than clearing in the handler.
    const capped = validConsumerState();
    capped.waitlistEnabled = true;

    const unlimited = { ...capped, uncapped: true };
    expect(buildCreateInput(unlimited, "consumer_club", consumerConfig)
      .waitlist_enabled).toBe(false);

    const limitedAgain = { ...unlimited, uncapped: false };
    const out = buildCreateInput(limitedAgain, "consumer_club", consumerConfig);
    expect(out.waitlist_enabled).toBe(true);
    expect(out.seat_count).toBe(10);
  });

  it("re-saves a stored capped event with its cap and waitlist intact", () => {
    // The invariant the event re-lock rests on: the form can no longer *create*
    // a capped event, and it must not quietly decap one created while the
    // controls were unlocked. The seat controls render disabled; a save of any
    // other field has to round-trip both values untouched. (The healing above
    // is scoped to uncapped rows — this row is capped, so nothing is derived
    // away.)
    const state = existingFormState(
      mockDetailRow({
        product_type: "event",
        billing_mode: "free",
        seat_count: 25,
        waitlist_enabled: true,
        end_date: "2026-09-01",
        schedule_slots: [
          { weekday: 1, start_time: "18:00", duration_minutes: 90 },
        ],
      }),
      eventConfig,
      "en",
    );
    expect(state.uncapped).toBe(false);
    expect(state.seatCount).toBe("25");
    expect(state.waitlistEnabled).toBe(true);

    expect(validate(state, eventConfig)).toBeNull();

    const out = buildUpdateInput(state, eventConfig);
    expect(out.seat_count).toBe(25);
    expect(out.waitlist_enabled).toBe(true);
  });

  it("normalises a locked type's future drop back to Right away", () => {
    // Deliberately the *opposite* call to the capped-event case above, and the
    // difference is what the lock means. A stored cap is data with money behind
    // it, so a re-lock must not silently decap a product families already see.
    // A registration window is the lock's own subject: "locked to Right away"
    // is not a statement about new events, it is what the type means. Deriving
    // `scheduled` here would also strand the form — both radios disabled on the
    // forbidden option, with only the date fields live.
    const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const state = existingFormState(
      mockDetailRow({ product_type: "event", registration_opens_at: future }),
      eventConfig,
      "en",
    );
    expect(state.registrationOpensMode).toBe("immediately");

    const before = Date.now();
    const out = buildUpdateInput(state, eventConfig);
    expect(new Date(out.registration_opens_at).getTime()).toBeGreaterThanOrEqual(
      before,
    );
  });

  it("still derives a scheduled drop where the chooser is unlocked", () => {
    // Municipality clubs are the one type that keeps the window, so the stored
    // timestamp must still round-trip into the pickers there. The instant is
    // pinned relative to *now* rather than to a literal date: a hardcoded
    // future timestamp is only in the future until it isn't, and this assertion
    // needs one that always is. 08:15Z is read back through the fixed Helsinki
    // zone, so the expected clock face is derived the same way rather than
    // hardcoded — the offset is +2 or +3 depending on where the 30-day hop
    // lands relative to DST.
    const opensAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    opensAt.setUTCHours(8, 15, 0, 0);
    const state = existingFormState(
      mockDetailRow({
        product_type: "municipality_club",
        registration_opens_at: opensAt.toISOString(),
      }),
      muniConfig,
      "en",
    );
    expect(state.registrationOpensMode).toBe("scheduled");
    expect(state.registrationOpensDate).toBe(
      formatInTimeZone(opensAt, "Europe/Helsinki", "yyyy-MM-dd"),
    );
    expect(
      `${state.registrationOpensHour}:${state.registrationOpensMinute}`,
    ).toBe(formatInTimeZone(opensAt, "Europe/Helsinki", "HH:mm"));
  });

  it("reads the drop's wall clock in the row's OWN zone, and seeds the picker from it", () => {
    // A Paris product's stored instant must come back as the Paris clock face
    // an admin typed, with the picker showing Paris. Reading it in a hardcoded
    // Helsinki would show a time nobody chose, and the next save would write
    // that misreading back as if they had.
    const opensAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    opensAt.setUTCHours(8, 15, 0, 0);
    const state = existingFormState(
      mockDetailRow({
        product_type: "municipality_club",
        timezone: "Europe/Paris",
        registration_opens_at: opensAt.toISOString(),
      }),
      muniConfig,
      "en",
    );
    expect(state.timezone).toBe("Europe/Paris");
    expect(state.registrationOpensMode).toBe("scheduled");
    expect(state.registrationOpensDate).toBe(
      formatInTimeZone(opensAt, "Europe/Paris", "yyyy-MM-dd"),
    );
    expect(
      `${state.registrationOpensHour}:${state.registrationOpensMinute}`,
    ).toBe(formatInTimeZone(opensAt, "Europe/Paris", "HH:mm"));
    // And the Paris clock face really is an hour off the Helsinki one, so the
    // assertion above is not passing on a coincidence.
    expect(state.registrationOpensHour).not.toBe(
      formatInTimeZone(opensAt, "Europe/Helsinki", "HH"),
    );
  });

  it("round-trips a non-default zone back onto the wire", () => {
    // Hydrate → build is the edit form's whole path, and an admin who edits the
    // name of a Paris product must not have its zone reset under them.
    const state = existingFormState(
      mockDetailRow({ timezone: "Europe/Paris" }),
      consumerConfig,
      "en",
    );
    expect(buildUpdateInput(state, consumerConfig).timezone).toBe(
      "Europe/Paris",
    );
  });
});

// A fully-populated detail row to clone from. Visible, with an image, two
// locale names, prices, a schedule, and a real start date — so the clone's
// "copy everything, append the suffix to names" contract can be checked
// against verbatim copies.
function mockDetailRow(
  overrides: Partial<ProductAdminDetailRow> = {},
): ProductAdminDetailRow {
  return {
    id: "prod-1",
    created_at: "2026-01-01T00:00:00Z",
    created_by: "admin-1",
    creator: { id: "admin-1", first_name: "Aino", last_name: "Admin" },
    updated_at: "2026-01-01T00:00:00Z",
    product_type: "consumer_club",
    billing_mode: "paid",
    is_visible: true,
    delivery_mode: "online",
    location_id: null,
    topic: "minecraft_java",
    for_gamers: true,
    for_parents: false,
    min_age: 8,
    max_age: 12,
    soft_min_age: 7,
    soft_max_age: null,
    tag: null,
    region_lock_country: null,
    requires_gamer_creations: false,
    voice_room_mode: "sogverse",
    external_voice_url: null,
    spoken_language_code: "en",
    // The lesson link rides on its own staff-only row, not on the product.
    product_staff_details: { material_url: "https://drive.sog.gg/x" },
    // The picture, as it really arrives: an id, and the catalogue entry it
    // points at embedded beside it. `image_path` is the derived column the
    // family surfaces read — the trigger writes it, nothing here does.
    image_id: "6f0f5e6c-1a4d-4b8a-9f27-2f6a0e5c9d31",
    image_path: "products/original.png",
    catalogue_images: { label: "Original art", path: "products/original.png" },
    start_date: "2026-09-01",
    end_date: null,
    seat_count: 10,
    waitlist_enabled: false,
    primary_gedu_fee_cents: null,
    assistant_gedu_fee_cents: null,
    municipality_fee_cents: null,
    invoice_customer_id: null,
    invoice_customer: null,
    registration_opens_at: "2020-01-01T00:00:00Z",
    timezone: "Europe/Helsinki",
    product_translations: [
      {
        product_id: "prod-1",
        locale: "en",
        name: "Summer Club",
        short_description: "A great club",
        long_description: null,
        voice_join_instructions: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        product_id: "prod-1",
        locale: "fi",
        name: "Kesäkerho",
        short_description: "Mahtava kerho",
        long_description: null,
        voice_join_instructions: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
    product_prices: [{ currency: "eur", price_cents: 3000 }],
    schedule_slots: [
      { weekday: 1, start_time: "16:00", duration_minutes: 90 },
    ],
    locations: null,
    product_required_consents: [],
    product_marketing_consents: [],
    product_gamer_photo_consents: [],
    product_holiday_calendars: [],
    ...overrides,
  };
}

describe("cloneFormState", () => {
  it("carries the source's picture, which two products may now share", () => {
    // The inverse of the old rule, and the point of the catalogue: a picture
    // is an entry any number of products point at, so cloning one no longer
    // risks one product's edit clobbering another's file — and a clone that
    // dropped it would only make the admin re-pick what they already had.
    const state = cloneFormState(
      mockDetailRow(),
      consumerConfig,
      "en",
      " (Copy)",
    );
    expect(state.imageId).toBe("6f0f5e6c-1a4d-4b8a-9f27-2f6a0e5c9d31");
  });

  it("appends the suffix to every locale's name, leaving descriptions intact", () => {
    const state = cloneFormState(
      mockDetailRow(),
      consumerConfig,
      "en",
      " (Copy)",
    );
    expect(state.translations.drafts.en).toEqual({
      name: "Summer Club (Copy)",
      shortDescription: "A great club",
      longDescription: "",
      voiceJoinInstructions: "",
    });
    expect(state.translations.drafts.fi).toEqual({
      name: "Kesäkerho (Copy)",
      shortDescription: "Mahtava kerho",
      longDescription: "",
      voiceJoinInstructions: "",
    });
  });

  it("copies dates, schedule, prices and visibility verbatim", () => {
    const state = cloneFormState(
      mockDetailRow(),
      consumerConfig,
      "en",
      " (Copy)",
    );
    expect(state.startDate).toBe("2026-09-01");
    expect(state.scheduleSlots).toEqual([
      { weekday: 1, start_time: "16:00", duration_minutes: 90 },
    ]);
    // consumer_club is a monthly product, so the stored price_cents loads into
    // the `month` slot; the unused `session` slot stays blank.
    expect(state.prices.eur).toEqual({ session: "", month: "30.00" });
    expect(state.isVisible).toBe(true);
  });

  // A tag is data, not identity, so a clone carries the source's tag like it
  // carries the dates and the schedule.
  it("copies the source's tag", () => {
    const state = cloneFormState(
      mockDetailRow({ tag: "neuroinclusive" }),
      consumerConfig,
      "en",
      " (Copy)",
    );
    expect(state.tag).toBe("neuroinclusive");
    expect(
      buildCreateInput(state, "consumer_club", consumerConfig).tag,
    ).toBe("neuroinclusive");
  });

  it("preserves a hidden source's visibility (does not force-hide)", () => {
    const state = cloneFormState(
      mockDetailRow({ is_visible: false }),
      consumerConfig,
      "en",
      " (Copy)",
    );
    expect(state.isVisible).toBe(false);
  });

  it("round-trips into a create payload that keeps the image", () => {
    const state = cloneFormState(
      mockDetailRow(),
      consumerConfig,
      "en",
      " (Copy)",
    );
    const out = buildCreateInput(state, "consumer_club", consumerConfig);
    expect(out.image_id).toBe("6f0f5e6c-1a4d-4b8a-9f27-2f6a0e5c9d31");
    expect(out.translations).toContainEqual({
      locale: "en",
      name: "Summer Club (Copy)",
      short_description: "A great club",
      long_description: null,
      voice_join_instructions: null,
    });
  });
});

/**
 * **The long description is markdown, and blank means the column holds NULL.**
 *
 * The field is optional and left empty far more often than it is filled, and
 * the column's CHECK refuses an empty string — NULL is the single spelling of
 * "this locale has no long description". So the case worth pinning is not the
 * copy travelling intact, it is what a cleared editor produces: an empty
 * ProseMirror document does not serialise to `""` but to whitespace, and
 * sending that would fail the save on a field the admin never touched.
 */
describe("long description", () => {
  function payloadFor(longDescription: string) {
    const state = validConsumerState();
    state.translations.drafts = {
      en: {
        name: "Test Club",
        shortDescription: "A great club",
        longDescription,
        voiceJoinInstructions: "",
      },
    };
    const out = buildCreateInput(state, "consumer_club", consumerConfig);
    return out.translations.find((t) => t.locale === "en");
  }

  it("sends authored markdown through unchanged apart from its outer padding", () => {
    const markdown =
      "# What happens\n\nWe build **redstone** together.\n\n- a headset\n- a mouse";
    expect(payloadFor(`\n${markdown}\n`)?.long_description).toBe(markdown);
  });

  it("folds a cleared editor to null rather than an empty string", () => {
    for (const blank of ["", "   ", "\n", "\n\n  \n"]) {
      expect(
        payloadFor(blank)?.long_description,
        JSON.stringify(blank),
      ).toBeNull();
    }
  });

  it("hydrates the form straight from the stored text, null as blank", () => {
    const markdown = "# Stored\n\nCopy that is already markdown.";
    const withCopy = existingFormState(
      mockDetailRow({
        product_translations: [
          {
            product_id: "prod-1",
            locale: "en",
            name: "Summer Club",
            short_description: "A great club",
            long_description: markdown,
            voice_join_instructions: null,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ],
      }),
      consumerConfig,
      "en",
    );
    expect(withCopy.translations.drafts.en?.longDescription).toBe(markdown);

    const withNone = existingFormState(mockDetailRow(), consumerConfig, "en");
    expect(withNone.translations.drafts.en?.longDescription).toBe("");
  });

  it("opens with the stored soft limits, and saves them back unchanged", () => {
    const state = existingFormState(mockDetailRow(), consumerConfig, "en");
    expect(state.softMinAge).toBe(7);
    expect(state.softMaxAge).toBeNull();

    const out = buildUpdateInput(state, consumerConfig);
    expect(out.soft_min_age).toBe(7);
    expect(out.soft_max_age).toBeNull();
  });
});

/**
 * **The optional marketing asks, from the form to the wire and back.**
 *
 * They travel on their own field beside the required slugs, and the two are
 * deliberately not the same shape of answer: a required document is a per-seat,
 * non-revocable condition, while a marketing ask is a question about the
 * parent's mailbox that they may decline. What is worth pinning is that the
 * field goes out on EVERY save — the writer replaces the whole set, so an
 * omitted answer would leave a stale ask behind — and that it goes out in a
 * stable registry order rather than in whatever order the boxes were clicked.
 */
describe("marketing consent types", () => {
  it("sends an empty array on a product that asks nothing", () => {
    const input = buildCreateInput(
      validConsumerState(),
      "consumer_club",
      consumerConfig,
    );
    // Explicitly `[]` rather than omitted: an empty array is how the ask set is
    // cleared, and the writer reads it exactly as it reads NULL.
    expect(input.marketing_consent_types).toEqual([]);
  });

  it("carries the picked types on create and on update alike", () => {
    const state = validConsumerState();
    state.marketingConsentTypes = new Set(["lynx_educate"]);

    expect(
      buildCreateInput(state, "consumer_club", consumerConfig)
        .marketing_consent_types,
    ).toEqual(["lynx_educate"]);
    // The update half is the load-bearing one: the RPC replaces the set on
    // every call, so an edit made for some other reason must still restate it.
    expect(
      buildUpdateInput(state, consumerConfig).marketing_consent_types,
    ).toEqual(["lynx_educate"]);
  });

  it("seeds the picker from the product's stored rows", () => {
    const state = existingFormState(
      mockDetailRow({
        product_marketing_consents: [{ consent_type: "lynx_educate" }],
      }),
      consumerConfig,
      "en",
    );
    expect(state.marketingConsentTypes).toEqual(new Set(["lynx_educate"]));
    // And it round-trips: what the form loaded is what the next save writes.
    expect(
      buildUpdateInput(state, consumerConfig).marketing_consent_types,
    ).toEqual(["lynx_educate"]);
  });
});

describe("the voice room on the wire", () => {
  it("starts a new product on a Sogverse room and sends it with no link", () => {
    const s = validConsumerState();
    expect(s.voiceRoomMode).toBe("sogverse");
    expect(validate(s, consumerConfig)).toBeNull();
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.voice_room_mode).toBe("sogverse");
    expect(out.external_voice_url).toBeNull();
    expect(out.translations[0].voice_join_instructions).toBeNull();
  });

  it("requires a meeting link on the external mode, and a web one", () => {
    const s = validConsumerState();
    s.voiceRoomMode = "external";
    s.externalVoiceUrl = "   ";
    expect(validate(s, consumerConfig)?.messageKey).toBe(
      "externalVoiceUrlRequired",
    );
    s.externalVoiceUrl = "javascript:alert(1)";
    expect(validate(s, consumerConfig)?.messageKey).toBe(
      "externalVoiceUrlInvalid",
    );
    s.externalVoiceUrl = "zoom.us/j/123";
    expect(validate(s, consumerConfig)?.messageKey).toBe(
      "externalVoiceUrlInvalid",
    );
  });

  it("sends the link as the parser's serialization, only on the external mode", () => {
    const s = validConsumerState();
    s.voiceRoomMode = "external";
    s.externalVoiceUrl = "  HTTPS://Zoom.us/j/123?pwd=x  ";
    expect(validate(s, consumerConfig)).toBeNull();
    const out = buildUpdateInput(s, consumerConfig);
    expect(out.voice_room_mode).toBe("external");
    expect(out.external_voice_url).toBe("https://zoom.us/j/123?pwd=x");

    // Moving off the mode keeps the typed link in state but sends none.
    s.voiceRoomMode = "sogverse";
    expect(buildUpdateInput(s, consumerConfig).external_voice_url).toBeNull();
    expect(s.externalVoiceUrl).not.toBe("");
  });

  it("requires join instructions in at least one language on the no-room mode", () => {
    const s = validConsumerState();
    s.voiceRoomMode = "none";
    expect(validate(s, consumerConfig)?.messageKey).toBe(
      "voiceJoinInstructionsRequired",
    );
    s.translations.drafts.en = {
      ...s.translations.drafts.en!,
      voiceJoinInstructions: "  \n ",
    };
    expect(validate(s, consumerConfig)?.messageKey).toBe(
      "voiceJoinInstructionsRequired",
    );
  });

  it("sends each language's instructions, trimmed, with a blank one as null", () => {
    const s = validConsumerState();
    s.voiceRoomMode = "none";
    s.translations.drafts.en = {
      ...s.translations.drafts.en!,
      voiceJoinInstructions: "  Call 0800 123 456.\n",
    };
    s.translations.drafts.fi = {
      name: "Kerho",
      shortDescription: "Mahtava kerho",
      longDescription: "",
      voiceJoinInstructions: "",
    };
    expect(validate(s, consumerConfig)).toBeNull();
    const out = buildUpdateInput(s, consumerConfig);
    expect(out.voice_room_mode).toBe("none");
    expect(out.external_voice_url).toBeNull();
    expect(
      out.translations.map((t) => [t.locale, t.voice_join_instructions]),
    ).toEqual([
      ["en", "Call 0800 123 456."],
      ["fi", null],
    ]);
  });

  it("sends no instructions under any other mode, and ignores a tab holding only them", () => {
    const s = validConsumerState();
    s.translations.drafts.en = {
      ...s.translations.drafts.en!,
      voiceJoinInstructions: "Stale instructions",
    };
    // A tab with nothing but hidden instructions in it is not a language.
    s.translations.drafts.sv = {
      name: "",
      shortDescription: "",
      longDescription: "",
      voiceJoinInstructions: "Gamla instruktioner",
    };
    expect(validate(s, consumerConfig)).toBeNull();
    const out = buildUpdateInput(s, consumerConfig);
    expect(out.translations.map((t) => t.locale)).toEqual(["en"]);
    expect(out.translations[0].voice_join_instructions).toBeNull();
  });

  it("puts an in-person product on a Sogverse room whatever the hidden choice holds", () => {
    const s = validConsumerState();
    s.voiceRoomMode = "external";
    s.externalVoiceUrl = "not a link";
    s.deliveryMode = "in_person";
    s.locationId = "site-1";
    // The choice is not asked of an in-person product, so it is not judged.
    expect(validate(s, consumerConfig)).toBeNull();
    const out = buildUpdateInput(s, consumerConfig);
    expect(out.voice_room_mode).toBe("sogverse");
    expect(out.external_voice_url).toBeNull();
  });

  it("builds a hybrid product at its site on a Sogverse room whatever the hidden choice holds", () => {
    const s = validConsumerState();
    s.voiceRoomMode = "none";
    s.externalVoiceUrl = "https://meet.example.com/abc";
    s.deliveryMode = "hybrid";
    s.locationId = "site-1";
    // Only an online product is asked how it is joined, so the hidden choice
    // is neither judged nor sent.
    expect(validate(s, consumerConfig)).toBeNull();
    const out = buildCreateInput(s, "consumer_club", consumerConfig);
    expect(out.delivery_mode).toBe("hybrid");
    expect(out.location_id).toBe("site-1");
    expect(out.voice_room_mode).toBe("sogverse");
    expect(out.external_voice_url).toBeNull();
  });

  it("loads a stored hybrid product back into the form as hybrid", () => {
    const form = existingFormState(
      mockDetailRow({ delivery_mode: "hybrid", location_id: "site-1" }),
      consumerConfig,
      "en",
    );
    expect(form.deliveryMode).toBe("hybrid");
    expect(buildUpdateInput(form, consumerConfig).delivery_mode).toBe("hybrid");
  });

  it("round-trips a stored choice through the edit form", () => {
    const external = existingFormState(
      mockDetailRow({
        voice_room_mode: "external",
        external_voice_url: "https://meet.example.com/abc",
      }),
      consumerConfig,
      "en",
    );
    expect(external.voiceRoomMode).toBe("external");
    expect(external.externalVoiceUrl).toBe("https://meet.example.com/abc");
    expect(buildUpdateInput(external, consumerConfig).external_voice_url).toBe(
      "https://meet.example.com/abc",
    );

    const base = mockDetailRow();
    const none = existingFormState(
      mockDetailRow({
        voice_room_mode: "none",
        product_translations: base.product_translations.map((t) => ({
          ...t,
          voice_join_instructions: t.locale === "fi" ? "Soita numeroon." : null,
        })),
      }),
      consumerConfig,
      "en",
    );
    expect(none.voiceRoomMode).toBe("none");
    expect(none.externalVoiceUrl).toBe("");
    expect(none.translations.drafts.fi?.voiceJoinInstructions).toBe(
      "Soita numeroon.",
    );
    expect(none.translations.drafts.en?.voiceJoinInstructions).toBe("");
    expect(
      buildUpdateInput(none, consumerConfig).translations.map(
        (t) => t.voice_join_instructions,
      ),
    ).toEqual([null, "Soita numeroon."]);
  });
});
