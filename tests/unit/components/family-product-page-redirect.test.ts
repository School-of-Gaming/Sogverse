import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "@/i18n/navigation";
import {
  FamilyProductFeedService,
  type FamilyProductFeedResult,
} from "@/services/family-product-feed/family-product-feed.service";
import { EnrollmentsService } from "@/services/enrollments/enrollments.service";
import { familyProductFeed } from "@/services/family-product-feed/family-product-feed.contracts";
import type { ProductType } from "@/types";
import {
  createFetchStubbedClient,
  postgrestJson,
} from "../../mocks/postgrest-fetch";

/**
 * The family product page is addressed by enrollment id, and an older link —
 * an emailed session report's, above all — names one of the enrollment's seats
 * instead. What is pinned here is the server half's answer to such a link: a
 * real, locale-prefixed redirect to the enrollment's page in the same role
 * root; and that every id it cannot resolve to a page keeps the refusal card,
 * as any id the caller may not read does.
 *
 * The page read and the resolve are stubbed at the service, whose own mapping
 * of the database's refusals is pinned at the bottom of the file.
 */

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => Promise.resolve({}),
}));
vi.mock("next-intl/server", () => ({
  getLocale: () => Promise.resolve("fi"),
}));
// The client shell is a whole page of its own; what this file asks is only
// which id the server half hands it.
vi.mock("@/components/family/product-page/FamilyProductPage", () => ({
  FamilyProductPage: () => null,
}));

import { FamilyProductWorkspace } from "@/components/family/product-page/FamilyProductWorkspace";

/** Next's redirects throw to stop the render; the setup's stub only records. */
class Redirected extends Error {}

const SEAT_ID = "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const ENROLLMENT_ID = "0a9b8c7d-6e5f-4a3b-9c1d-2e3f4a5b6c7d";

/**
 * A page read that answered: the smallest document the contract accepts, of a
 * product of the given type — the one fact a redirect reads off it.
 */
function shown(productType: ProductType): FamilyProductFeedResult {
  return {
    status: "ok",
    feed: familyProductFeed.parse({
      participant: { id: "a3c5e7f9-1b2d-4e6f-8a0c-2e4f6a8c0e1f", first_name: "Aino" },
      product: {
        id: "f0e1d2c3-b4a5-4968-8776-655443322110",
        product_type: productType,
        timezone: "Europe/Helsinki",
        start_date: "2026-09-01",
        end_date: null,
        delivery_mode: "online",
        voice_room_mode: "sogverse",
        external_voice_url: null,
        translations: [
          {
            locale: "en",
            name: "Minecraft Club",
            description: "",
            voice_join_instructions: null,
          },
        ],
        schedule_slots: [
          { weekday: 2, start_time: "17:00:00", duration_minutes: 90 },
        ],
      },
      group: {
        id: "1d2e3f4a-5b6c-4d7e-8f90-a1b2c3d4e5f6",
        name: "Group 1",
        fallback_ordinal: null,
        public_note: null,
      },
      site: null,
      gedus: [],
      creations: [],
      sessions: [],
      cancellations: [],
      planned_sessions: [],
      holiday_breaks: [],
    }),
  };
}

const NOT_YOURS: FamilyProductFeedResult = {
  status: "unavailable",
  reason: "not_yours",
};
const UNPLACED: FamilyProductFeedResult = {
  status: "unavailable",
  reason: "unplaced",
};

const getProductFeed = vi.spyOn(FamilyProductFeedService.prototype, "getProductFeed");
const resolveEnrollmentId = vi.spyOn(
  FamilyProductFeedService.prototype,
  "resolveEnrollmentId",
);
vi.spyOn(EnrollmentsService.prototype, "getMyEnrollments").mockResolvedValue([]);

/** The page reads per id: what each id in the URL answers. */
function feeds(answers: Record<string, FamilyProductFeedResult>) {
  getProductFeed.mockImplementation((id) => Promise.resolve(answers[id]));
}

beforeEach(() => {
  vi.mocked(redirect).mockReset();
  vi.mocked(redirect).mockImplementation(() => {
    throw new Redirected();
  });
  getProductFeed.mockReset();
  resolveEnrollmentId.mockReset();
});

describe("FamilyProductWorkspace — an older link's seat id", () => {
  it("redirects to the enrollment's page, in the reader's locale", async () => {
    feeds({ [SEAT_ID]: NOT_YOURS, [ENROLLMENT_ID]: shown("camp") });
    resolveEnrollmentId.mockResolvedValue(ENROLLMENT_ID);

    await expect(
      FamilyProductWorkspace({ enrollmentId: SEAT_ID, audience: "customer" }),
    ).rejects.toBeInstanceOf(Redirected);

    expect(resolveEnrollmentId).toHaveBeenCalledWith(SEAT_ID);
    expect(redirect).toHaveBeenCalledWith({
      href: { pathname: "/parent/camps/[id]", params: { id: ENROLLMENT_ID } },
      locale: "fi",
    });
  });

  it("stays in the child's own root on a gamer's page", async () => {
    feeds({ [SEAT_ID]: NOT_YOURS, [ENROLLMENT_ID]: shown("municipality_club") });
    resolveEnrollmentId.mockResolvedValue(ENROLLMENT_ID);

    await expect(
      FamilyProductWorkspace({ enrollmentId: SEAT_ID, audience: "gamer" }),
    ).rejects.toBeInstanceOf(Redirected);

    expect(redirect).toHaveBeenCalledWith({
      href: { pathname: "/gamer/clubs/[id]", params: { id: ENROLLMENT_ID } },
      locale: "fi",
    });
  });
});

describe("FamilyProductWorkspace — no redirect", () => {
  it("asks nothing more of an enrollment id the page read answers", async () => {
    feeds({ [ENROLLMENT_ID]: shown("consumer_club") });

    await FamilyProductWorkspace({
      enrollmentId: ENROLLMENT_ID,
      audience: "customer",
    });

    expect(resolveEnrollmentId).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("does not resolve an id that is the caller's but never placed", async () => {
    feeds({ [ENROLLMENT_ID]: UNPLACED });

    await FamilyProductWorkspace({
      enrollmentId: ENROLLMENT_ID,
      audience: "customer",
    });

    expect(resolveEnrollmentId).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("keeps the refusal for an id the caller may not read at all", async () => {
    feeds({ [SEAT_ID]: NOT_YOURS });
    resolveEnrollmentId.mockResolvedValue(null);

    await FamilyProductWorkspace({ enrollmentId: SEAT_ID, audience: "customer" });

    expect(redirect).not.toHaveBeenCalled();
  });

  it("does not redirect to an enrollment that has no page", async () => {
    feeds({ [SEAT_ID]: NOT_YOURS, [ENROLLMENT_ID]: UNPLACED });
    resolveEnrollmentId.mockResolvedValue(ENROLLMENT_ID);

    await FamilyProductWorkspace({ enrollmentId: SEAT_ID, audience: "customer" });

    expect(redirect).not.toHaveBeenCalled();
  });

  it("keeps the refusal when resolving fails", async () => {
    feeds({ [SEAT_ID]: NOT_YOURS });
    resolveEnrollmentId.mockRejectedValue(new Error("network"));

    await FamilyProductWorkspace({ enrollmentId: SEAT_ID, audience: "customer" });

    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("FamilyProductFeedService.resolveEnrollmentId", () => {
  // The real method, here: the stub above stands in for it everywhere else.
  beforeAll(() => {
    resolveEnrollmentId.mockRestore();
  });

  /** The real client over a fake transport answering the RPC with `response`. */
  function serviceAnswering(response: Response) {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
    return {
      service: new FamilyProductFeedService(createFetchStubbedClient(fetchMock)),
      fetchMock,
    };
  }

  /** A PostgREST error response carrying a specific SQLSTATE. */
  function sqlError(code: string, message: string, status: number): Response {
    return postgrestJson({ message, code, details: null, hint: null }, status);
  }

  it("hands back the enrollment the id names", async () => {
    const { service, fetchMock } = serviceAnswering(postgrestJson(ENROLLMENT_ID));

    await expect(service.resolveEnrollmentId(SEAT_ID)).resolves.toBe(
      ENROLLMENT_ID,
    );
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/rest/v1/rpc/resolve_my_enrollment");
    expect(init?.body).toBe(JSON.stringify({ p_id: SEAT_ID }));
  });

  it("answers null for the refusal, which is no oracle for ids", async () => {
    const { service } = serviceAnswering(sqlError("42501", "Forbidden", 403));

    await expect(service.resolveEnrollmentId(SEAT_ID)).resolves.toBeNull();
  });

  it("throws any other failure", async () => {
    const { service } = serviceAnswering(
      sqlError("XX000", "internal error", 500),
    );

    await expect(service.resolveEnrollmentId(SEAT_ID)).rejects.toMatchObject({
      code: "XX000",
    });
  });
});
