import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MyEnrollmentRow } from "@/services/enrollments/enrollments.service";
import type { FamilyMember } from "@/services/family/family.contracts";
import type { SeatPlannedSession } from "@/lib/planned-sessions";
import type { ProductTranslation } from "@/types";

/**
 * The emailed cancel link's page, resolved on the server: which state a reader
 * meets, from My SOG's own enrollment read for a parent, and from the switch
 * gate for a child's session. Every other reader, and an id that names no
 * place of theirs, meets one state that says nothing about whether it exists.
 */

const mockGetUserWithProfile = vi.fn();
const mockGetClaims = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims: mockGetClaims } }),
  getUserWithProfile: () => mockGetUserWithProfile(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const mockGetMyEnrollments = vi.fn();
vi.mock("@/services/enrollments/enrollments.service", () => ({
  EnrollmentsService: vi.fn(function EnrollmentsService() {
    return { getMyEnrollments: mockGetMyEnrollments };
  }),
}));

const mockResolveFamily = vi.fn();
vi.mock("@/services/family/family.server", () => ({
  resolveFamilyWithAdmin: (...args: unknown[]) => mockResolveFamily(...args),
}));

const mockReadProvenance = vi.fn();
vi.mock("@/lib/auth", () => ({
  readSessionProvenance: (...args: unknown[]) => mockReadProvenance(...args),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import {
  cancelLinkStateForParent,
  resolveCancelLink,
} from "@/lib/cancel-enrolment-link.server";

const NOW = new Date("2026-02-11T12:00:00.000Z");
const PARENT_ID = "0f3a9c52-6d1e-4b8a-9e27-5c4d1b8f0a63";
const AINO_ID = "4c66fc68-a0e9-42de-8245-563c7edf8314";
const ENROLLMENT_ID = "c27f4e90-1b3d-4a5e-8f6a-2d9c0b1e3f47";

function translations(name: string): ProductTranslation[] {
  return [
    {
      locale: "en",
      name,
      short_description: "",
      long_description: null,
      voice_join_instructions: null,
      product_id: "p",
      created_at: "",
      updated_at: "",
    },
  ];
}

/** One session on `date`, starting `startsAt`, an hour long. */
function session(date: string, startsAt: string): SeatPlannedSession {
  const start = new Date(startsAt);
  return {
    date,
    startsAt: start,
    endsAt: new Date(start.getTime() + 3_600_000),
    cancelled: false,
    paused: false,
  };
}

function row(
  overrides: Partial<Omit<MyEnrollmentRow, "product">> & {
    product?: Partial<MyEnrollmentRow["product"]>;
  } = {},
): MyEnrollmentRow {
  const { product, ...rest } = overrides;
  return {
    enrollmentId: ENROLLMENT_ID,
    liveSeatId: "5d0e8f61-2b9a-4c1e-9f7d-3a6b8c2e4f10",
    participant: { id: AINO_ID, firstName: "Aino" },
    product: {
      id: "product-1",
      type: "consumer_club",
      topic: "minecraft_java",
      timezone: "Europe/Helsinki",
      startDate: "2025-10-01",
      endDate: null,
      deliveryMode: "online",
      voiceRoom: { mode: "sogverse" },
      site: null,
      translations: translations("Minecraft Club"),
      ...(product ?? {}),
    },
    groupId: null,
    seatStartedAt: new Date("2026-01-28T09:00:00.000Z"),
    sessionDate: null,
    placedAt: null,
    endedAt: null,
    slots: [{ weekday: 4, startTime: "17:00", durationMinutes: 90 }],
    paymentProblem: false,
    paused: false,
    firstSessionBackAt: null,
    subscriptionEndsAt: null,
    seatPayment: "none",
    plan: [],
    ...rest,
  };
}

function forParent(rows: MyEnrollmentRow[], enrollmentId = ENROLLMENT_ID) {
  return cancelLinkStateForParent({
    enrollmentId,
    readerId: PARENT_ID,
    rows,
    now: NOW,
    locale: "en",
  });
}

describe("cancelLinkStateForParent", () => {
  it("offers the form for a child's place, naming the child and the product", () => {
    expect(forParent([row({ seatPayment: "none" })])).toEqual({
      kind: "cancel",
      place: {
        cancelCase: { kind: "free" },
        productName: "Minecraft Club",
        gamerFirstName: "Aino",
        hasOnlinePart: true,
      },
    });
  });

  it("speaks to the reader on their own place, and knows an in-person one has no online part", () => {
    const state = forParent([
      row({
        seatPayment: "once",
        participant: { id: PARENT_ID, firstName: "Kaisa" },
        product: { deliveryMode: "in_person" },
      }),
    ]);
    expect(state).toEqual({
      kind: "cancel",
      place: {
        cancelCase: { kind: "oneOff" },
        productName: "Minecraft Club",
        gamerFirstName: null,
        hasOnlinePart: false,
      },
    });
  });

  it("takes the form from how money touches the seat, as the card does", () => {
    const state = forParent([row({ seatPayment: "subscription" })]);
    expect(state.kind === "cancel" && state.place.cancelCase).toEqual({ kind: "monthly" });
  });

  it("gives up a free session still to come", () => {
    const state = forParent([
      row({
        sessionDate: "2026-02-14",
        plan: [session("2026-02-14", "2026-02-14T15:00:00.000Z")],
      }),
    ]);
    expect(state.kind === "cancel" && state.place.cancelCase).toEqual({
      kind: "trialBooking",
    });
  });

  it("says when a monthly place already set to stop ends", () => {
    const accessUntil = new Date("2026-03-01T00:00:00.000Z");
    expect(
      forParent([row({ seatPayment: "subscription", subscriptionEndsAt: accessUntil })]),
    ).toEqual({
      kind: "endsOn",
      accessUntil,
      productName: "Minecraft Club",
      gamerFirstName: "Aino",
    });
  });

  it("has nothing to cancel on an ended place", () => {
    expect(
      forParent([row({ endedAt: new Date("2026-02-01T10:00:00.000Z"), liveSeatId: null })]),
    ).toEqual({ kind: "over", productName: "Minecraft Club", gamerFirstName: "Aino" });
  });

  // A finished camp is over whether or not its seat was ever ended: cancelling
  // a seat still held after the run would record a family who completed the
  // camp as one who left.
  it("has nothing to cancel on a finished run, by the seat's end or by the run's dates", () => {
    const camp = {
      seatPayment: "once" as const,
      product: { type: "camp" as const, startDate: "2026-02-02", endDate: "2026-02-06" },
      plan: [
        session("2026-02-05", "2026-02-05T08:00:00.000Z"),
        session("2026-02-06", "2026-02-06T08:00:00.000Z"),
      ],
    };
    const over = { kind: "over", productName: "Minecraft Club", gamerFirstName: "Aino" };

    expect(
      forParent([
        row({ ...camp, endedAt: new Date("2026-02-06T22:00:00.000Z"), liveSeatId: null }),
      ]),
    ).toEqual(over);
    expect(forParent([row({ ...camp, endedAt: null })])).toEqual(over);
  });

  it("has nothing to cancel on a free session that has started", () => {
    const state = forParent([
      row({
        sessionDate: "2026-02-11",
        plan: [session("2026-02-11", "2026-02-11T11:30:00.000Z")],
      }),
    ]);
    expect(state.kind).toBe("over");
  });

  it("cannot find a place the read does not hold", () => {
    expect(forParent([row()], "a1b2c3d4-0000-4000-8000-000000000000")).toEqual({
      kind: "unavailable",
    });
    expect(forParent([])).toEqual({ kind: "unavailable" });
  });
});

describe("resolveCancelLink", () => {
  const parent: FamilyMember = {
    id: PARENT_ID,
    role: "customer",
    first_name: "Kaisa",
    sign_in: null,
  };
  const aino: FamilyMember = { id: AINO_ID, role: "gamer", first_name: "Aino", sign_in: "parent" };

  function signedInAs(role: string, id: string, firstName: string) {
    mockGetUserWithProfile.mockResolvedValue({
      user: { id },
      profile: { id, role, first_name: firstName },
    });
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: id, session_id: "s" } } });
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads a parent's own places, as My SOG does", async () => {
    signedInAs("customer", PARENT_ID, "Kaisa");
    mockGetMyEnrollments.mockResolvedValue([row({ seatPayment: "subscription" })]);

    const state = await resolveCancelLink(ENROLLMENT_ID, "en");

    expect(mockGetMyEnrollments).toHaveBeenCalledWith("customer");
    expect(state.kind === "cancel" && state.place.gamerFirstName).toBe("Aino");
  });

  it("asks a child's session handed over by a parent for the parent's PIN", async () => {
    signedInAs("gamer", AINO_ID, "Aino");
    mockResolveFamily.mockResolvedValue([aino, parent]);
    mockReadProvenance.mockResolvedValue("family");

    expect(await resolveCancelLink(ENROLLMENT_ID, "en")).toEqual({
      kind: "switchToParent",
      parent,
      viewerFirstName: "Aino",
      gate: "pin",
    });
    expect(mockResolveFamily).toHaveBeenCalledWith(expect.anything(), AINO_ID, "gamer");
    expect(mockGetMyEnrollments).not.toHaveBeenCalled();
  });

  it("asks a child who signed in themselves to sign out", async () => {
    signedInAs("gamer", AINO_ID, "Aino");
    mockResolveFamily.mockResolvedValue([aino, parent]);
    mockReadProvenance.mockResolvedValue("own");

    const state = await resolveCancelLink(ENROLLMENT_ID, "en");
    expect(state.kind === "switchToParent" && state.gate).toBe("signOut");
  });

  it("has nobody to switch to for a child with no linked parent", async () => {
    signedInAs("gamer", AINO_ID, "Aino");
    mockResolveFamily.mockResolvedValue([aino]);
    mockReadProvenance.mockResolvedValue("family");

    expect(await resolveCancelLink(ENROLLMENT_ID, "en")).toEqual({ kind: "unavailable" });
  });

  it.each(["admin", "gedu"])("shows an %s the same state as a stranger's id", async (role) => {
    signedInAs(role, PARENT_ID, "Staff");
    expect(await resolveCancelLink(ENROLLMENT_ID, "en")).toEqual({ kind: "unavailable" });
    expect(mockGetMyEnrollments).not.toHaveBeenCalled();
  });

  it("reads nothing for an id that is not an enrollment id", async () => {
    expect(await resolveCancelLink("not-an-id", "en")).toEqual({ kind: "unavailable" });
    expect(await resolveCancelLink("../../admin", "en")).toEqual({ kind: "unavailable" });
    expect(mockGetUserWithProfile).not.toHaveBeenCalled();
  });
});
