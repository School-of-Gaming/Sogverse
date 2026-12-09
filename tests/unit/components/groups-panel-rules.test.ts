import { describe, expect, it } from "vitest";
import {
  canCompEnroll,
  chipGameIdentity,
  dragSubjectsFrom,
  heldProductIds,
  isSubscriptionShaped,
  isSwitchTarget,
  moveAudienceBlock,
  noSubscriptionMoveTarget,
  orderSwitchTargets,
  readDropData,
  readChipDragData,
  resolveDrop,
  robloxIdsFrom,
  seatMenuItems,
  seatOfferAvailability,
  showUnassignedSection,
  switchTargetFacts,
  switchTargetSeats,
  type DragSubject,
  type SwitchTargetSource,
} from "@/components/admin/products/groups/panel-rules";
import { effectiveStatus } from "@/lib/products/effective-status";
import type { ProductGroupsSnapshot } from "@/types";
import {
  groupMember,
  groupSeat,
  groupWaitlistEntry,
} from "../../mocks/groups-panel";

// resolveDrop's third argument, named at the call sites so the boolean reads.
// It answers one question: can this product's seat exist without a monthly
// Stripe subscription? A paid camp or event can — its payment is a one-off
// settled out of band, and the admin's drag is trusted there.
const SUBSCRIPTION_CLUB = true;
const ONE_OFF = false;

// A seat placed in a group, no subscription — the boring case each test bends
// one field of.
const member: DragSubject = {
  kind: "seat",
  seatId: "seat-1",
  currentGroupId: "group-1",
  hasLiveSubscription: false,
  row: groupSeat("seat-1"),
};

const waitlisted: DragSubject = {
  kind: "waitlistEntry",
  waitlistEntryId: "entry-1",
  hasPaymentMarker: false,
};

const toGroup2 = { kind: "move", toGroupId: "group-2" } as const;
const toUnassigned = { kind: "move", toGroupId: null } as const;
const toWaitlist = { kind: "waitlist" } as const;

describe("readChipDragData", () => {
  it("reads a well-formed chip payload", () => {
    expect(readChipDragData({ chipId: "p1", firstName: "Aino" })).toEqual({
      chipId: "p1",
      firstName: "Aino",
    });
  });

  it("rejects anything that isn't one", () => {
    expect(readChipDragData(null)).toBeNull();
    expect(readChipDragData(undefined)).toBeNull();
    expect(readChipDragData("p1")).toBeNull();
    expect(readChipDragData({ chipId: "p1" })).toBeNull();
    expect(readChipDragData({ firstName: "Aino" })).toBeNull();
    expect(readChipDragData({ chipId: 7, firstName: "Aino" })).toBeNull();
  });
});

describe("readDropData", () => {
  it("reads each droppable's payload", () => {
    expect(readDropData({ waitlist: true })).toEqual({ kind: "waitlist" });
    expect(readDropData({ toGroupId: "group-1" })).toEqual({
      kind: "move",
      toGroupId: "group-1",
    });
    // The unassigned inbox is a move to "no group".
    expect(readDropData({ toGroupId: null })).toEqual({
      kind: "move",
      toGroupId: null,
    });
  });

  it("rejects anything that isn't one", () => {
    expect(readDropData(null)).toBeNull();
    expect(readDropData({})).toBeNull();
    expect(readDropData({ toGroupId: 7 })).toBeNull();
  });
});

describe("resolveDrop — ordinary moves", () => {
  it("moves a seat into another group", () => {
    expect(resolveDrop(toGroup2, member, SUBSCRIPTION_CLUB)).toEqual({
      kind: "move",
      seatId: "seat-1",
      toGroupId: "group-2",
    });
  });

  it("moves a seat back to the unassigned inbox", () => {
    expect(resolveDrop(toUnassigned, member, SUBSCRIPTION_CLUB)).toEqual({
      kind: "move",
      seatId: "seat-1",
      toGroupId: null,
    });
  });

  it("does nothing when a chip is dropped back where it started", () => {
    expect(
      resolveDrop(
        { kind: "move", toGroupId: "group-1" },
        member,
        SUBSCRIPTION_CLUB,
      ),
    ).toEqual({ kind: "none" });
    expect(
      resolveDrop(toUnassigned, { ...member, currentGroupId: null }, ONE_OFF),
    ).toEqual({ kind: "none" });
  });
});

describe("resolveDrop — promoting off the waitlist", () => {
  it("refuses a never-paid waitlister on a subscription-billed club", () => {
    expect(resolveDrop(toGroup2, waitlisted, SUBSCRIPTION_CLUB)).toEqual({
      kind: "blocked",
      reason: "unpaidPromote",
    });
    // Same refusal into the unassigned inbox — the seat is what needs the
    // subscription, not the group.
    expect(resolveDrop(toUnassigned, waitlisted, SUBSCRIPTION_CLUB)).toEqual({
      kind: "blocked",
      reason: "unpaidPromote",
    });
  });

  it("promotes a never-paid waitlister plainly on a one-off paid camp or event", () => {
    // The narrowed rule. A paid camp's seat is a single payment the admin
    // settles out of band (an invoice, a transfer, a comp) — there is no
    // recurring charge to leave unaccounted for, so the drag is trusted and no
    // dialog fires. Only a monthly club seat needs the subscription the panel
    // cannot create.
    expect(resolveDrop(toGroup2, waitlisted, ONE_OFF)).toEqual({
      kind: "promote",
      waitlistEntryId: "entry-1",
      toGroupId: "group-2",
    });
    expect(resolveDrop(toUnassigned, waitlisted, ONE_OFF)).toEqual({
      kind: "promote",
      waitlistEntryId: "entry-1",
      toGroupId: null,
    });
  });

  it("promotes a demoted-after-paying family plainly, even on a subscription club", () => {
    // The payment marker survives demotion — this is the family who genuinely
    // paid, was moved to the waitlist, and is being put back. Keying the
    // refusal on the product alone would trap them there forever.
    expect(
      resolveDrop(
        toGroup2,
        { ...waitlisted, hasPaymentMarker: true },
        SUBSCRIPTION_CLUB,
      ),
    ).toEqual({
      kind: "promote",
      waitlistEntryId: "entry-1",
      toGroupId: "group-2",
    });
  });
});

describe("resolveDrop — demoting onto the waitlist", () => {
  it("demotes a seat with no subscription", () => {
    expect(resolveDrop(toWaitlist, member, SUBSCRIPTION_CLUB)).toEqual({
      kind: "demote",
      seatId: "seat-1",
    });
    expect(resolveDrop(toWaitlist, member, ONE_OFF)).toEqual({
      kind: "demote",
      seatId: "seat-1",
    });
  });

  it("refuses a seat behind a live subscription", () => {
    // Keyed to the seat's subscription, not the product's shape — a club
    // flipped to free can still have subscribed members.
    for (const shape of [SUBSCRIPTION_CLUB, ONE_OFF]) {
      expect(
        resolveDrop(toWaitlist, { ...member, hasLiveSubscription: true }, shape),
      ).toEqual({ kind: "blocked", reason: "liveSubscription" });
    }
  });

  it("does nothing when a waitlisted chip is dropped back on the waitlist", () => {
    expect(resolveDrop(toWaitlist, waitlisted, SUBSCRIPTION_CLUB)).toEqual({
      kind: "none",
    });
  });
});

describe("dragSubjectsFrom", () => {
  // One product as the panel sees it: a subscribed member in a group, a plain
  // seat in the inbox, and two waitlisters who differ only in whether money
  // ever arrived for them.
  const snapshot: ProductGroupsSnapshot = {
    product_id: "product-1",
    groups: [
      {
        id: "group-1",
        name: "Group A",
        created_at: "2026-01-01T00:00:00Z",
        gedus: [],
        trainees: [],
        members: [
          groupMember("p-subscribed", {
            has_live_subscription: true,
            has_payment_marker: true,
          }),
        ],
      },
    ],
    unassigned: [groupSeat("p-inbox")],
    waitlist: [
      groupWaitlistEntry("p-queued"),
      groupWaitlistEntry("p-demoted", { has_payment_marker: true }),
    ],
  };

  const subjects = dragSubjectsFrom(snapshot);

  it("places each chip where the snapshot has it, under its own id", () => {
    expect(subjects.get("p-subscribed")).toMatchObject({
      kind: "seat",
      seatId: "p-subscribed",
      currentGroupId: "group-1",
    });
    expect(subjects.get("p-inbox")).toMatchObject({
      kind: "seat",
      seatId: "p-inbox",
      currentGroupId: null,
    });
    expect(subjects.get("p-queued")).toEqual({
      kind: "waitlistEntry",
      waitlistEntryId: "p-queued",
      hasPaymentMarker: false,
    });
  });

  it("takes both money facts off the snapshot's items", () => {
    // Neither is a separate read: the snapshot RPC carries them, so the flags a
    // drag is decided on came from the same document as the chip.
    expect(subjects.get("p-subscribed")).toMatchObject({
      hasLiveSubscription: true,
    });
    expect(subjects.get("p-inbox")).toMatchObject({
      hasLiveSubscription: false,
    });
    // The waitlist is where the marker decides something, and it separates the
    // two entries the RPC reports identically in every other respect.
    expect(subjects.get("p-demoted")).toMatchObject({ hasPaymentMarker: true });
  });

  it("knows nothing before the snapshot lands", () => {
    // Not "everyone is unpaid" — the panel refuses a drop it has no subject
    // for, so an empty map writes nothing rather than deciding wrongly.
    expect(dragSubjectsFrom(undefined).size).toBe(0);
    expect(subjects.get("p-not-here")).toBeUndefined();
  });

  it("feeds resolveDrop the refusal the panel shows", () => {
    // The end-to-end shape: snapshot → subject → outcome, on a subscription
    // club. Same queue, same drop, opposite answers — decided by the marker
    // alone.
    expect(
      resolveDrop(toGroup2, subjects.get("p-queued")!, SUBSCRIPTION_CLUB),
    ).toEqual({ kind: "blocked", reason: "unpaidPromote" });
    expect(
      resolveDrop(toGroup2, subjects.get("p-demoted")!, SUBSCRIPTION_CLUB),
    ).toEqual({
      kind: "promote",
      waitlistEntryId: "p-demoted",
      toGroupId: "group-2",
    });
    expect(
      resolveDrop(toWaitlist, subjects.get("p-subscribed")!, SUBSCRIPTION_CLUB),
    ).toEqual({ kind: "blocked", reason: "liveSubscription" });
  });
});

describe("chipGameIdentity", () => {
  // A child who holds both handles, so every case below is decided by the
  // product's platform rather than by which column happens to be filled in.
  function child(overrides: Parameters<typeof groupSeat>[1] = {}) {
    return groupSeat("p-1", {
      participant_minecraft_username: "Notch",
      participant_minecraft_uuid: "8f3a1c92-77de-4b01-9c2e-a1b2c3d4e5f6",
      participant_roblox_username: "AinoBuilds",
      participant_roblox_user_id: 261,
      ...overrides,
    });
  }

  it("draws the Minecraft columns on a Minecraft product", () => {
    expect(chipGameIdentity(child(), "minecraft", undefined)).toEqual({
      gamePlatform: "minecraft",
      gameUsername: "Notch",
      gameExternalId: "8f3a1c92-77de-4b01-9c2e-a1b2c3d4e5f6",
      gameAvatarUrl: undefined,
    });
  });

  it("leaves a Minecraft row to find its own face", () => {
    // Not null — omitted. The skin host is addressable by username, so the row
    // derives the render itself; an explicit null would be the placeholder and
    // would silently strip every Minecraft face on the panel.
    expect(chipGameIdentity(child(), "minecraft", {}).gameAvatarUrl).toBe(
      undefined,
    );
  });

  it("draws the Roblox columns on a Roblox product, never the Minecraft ones", () => {
    const identity = chipGameIdentity(child(), "roblox", {
      "261": "https://tr.rbxcdn.com/aino-headshot",
    });
    expect(identity.gamePlatform).toBe("roblox");
    expect(identity.gameUsername).toBe("AinoBuilds");
    expect(identity.gameExternalId).toBe(261);
    expect(identity.gameAvatarUrl).toBe("https://tr.rbxcdn.com/aino-headshot");
  });

  it("takes the render the response named, not one it was handed by position", () => {
    // The single failure worse than no picture: one child wearing another's
    // face. The map is read by this participation's own id and nothing else.
    const renders = {
      "99": "https://tr.rbxcdn.com/somebody-else",
      "261": "https://tr.rbxcdn.com/aino-headshot",
    };
    expect(chipGameIdentity(child(), "roblox", renders).gameAvatarUrl).toBe(
      "https://tr.rbxcdn.com/aino-headshot",
    );
  });

  it("falls back to the placeholder for every way a render can be absent", () => {
    // In flight (or failed — renders are never retried): no map at all.
    expect(chipGameIdentity(child(), "roblox", undefined).gameAvatarUrl).toBe(
      null,
    );
    // Answered, and Roblox has no render for this account.
    expect(
      chipGameIdentity(child(), "roblox", { "261": null }).gameAvatarUrl,
    ).toBe(null);
    // The response somehow omitted an id we asked about.
    expect(chipGameIdentity(child(), "roblox", {}).gameAvatarUrl).toBe(null);
  });

  it("keeps an unverified Roblox handle on the silhouette", () => {
    // No id to ask about, and resolving the *name* would draw whichever
    // stranger happens to own it beside a child's. The name still shows.
    const identity = chipGameIdentity(
      child({ participant_roblox_user_id: null }),
      "roblox",
      { "261": "https://tr.rbxcdn.com/aino-headshot" },
    );
    expect(identity.gameUsername).toBe("AinoBuilds");
    expect(identity.gameExternalId).toBe(null);
    expect(identity.gameAvatarUrl).toBe(null);
  });

  it("draws no identity at all for a topic about no game account", () => {
    // Both handles are on the row and neither is the product's business.
    expect(chipGameIdentity(child(), null, undefined)).toEqual({
      gamePlatform: null,
      gameUsername: null,
      gameExternalId: null,
      gameAvatarUrl: null,
    });
  });
});

describe("robloxIdsFrom", () => {
  function roblox(robloxUserId: number | null) {
    return {
      participant_roblox_username: robloxUserId === null ? "typed_only" : "Aino",
      participant_roblox_user_id: robloxUserId,
    };
  }

  const snapshot: ProductGroupsSnapshot = {
    product_id: "product-1",
    groups: [
      {
        id: "group-1",
        name: "Group A",
        created_at: "2026-01-01T00:00:00Z",
        gedus: [],
        trainees: [],
        members: [
          groupMember("p-grouped", roblox(261)),
          groupMember("p-typed", roblox(null)),
        ],
      },
    ],
    unassigned: [groupSeat("p-inbox", roblox(12))],
    waitlist: [groupWaitlistEntry("p-queued", roblox(7))],
  };

  it("collects every verified id on the panel, in one list", () => {
    // Groups, inbox and waitlist together: the whole page is one request, and
    // a section left out would leave its chips permanently on the silhouette.
    // Duplicates are fine here — the hook normalizes the list into its key.
    expect([...robloxIdsFrom(snapshot, "roblox")].sort((a, b) => a - b)).toEqual(
      [7, 12, 261],
    );
  });

  it("asks Roblox nothing on any other product", () => {
    // An empty list disables the query outright, so a Minecraft or topic-less
    // product spends none of the shared per-IP budget.
    expect(robloxIdsFrom(snapshot, "minecraft")).toEqual([]);
    expect(robloxIdsFrom(snapshot, null)).toEqual([]);
    expect(robloxIdsFrom(undefined, "roblox")).toEqual([]);
  });
});

describe("isSubscriptionShaped / canCompEnroll", () => {
  // One predicate, two consumers, and they are deliberately the same question:
  // a seat that only a monthly subscription can create is both the one an admin
  // cannot comp-enroll and the one a never-paid promotion must not hand out.
  it("is true only for a consumer club that charges", () => {
    expect(isSubscriptionShaped("consumer_club", "paid")).toBe(true);
    expect(isSubscriptionShaped("consumer_club", "free")).toBe(false);
    expect(isSubscriptionShaped("camp", "paid")).toBe(false);
    expect(isSubscriptionShaped("event", "paid")).toBe(false);
    expect(isSubscriptionShaped("municipality_club", "external_contract")).toBe(
      false,
    );
  });

  it("refuses comp-enrollment on exactly that shape", () => {
    expect(canCompEnroll("consumer_club", "paid")).toBe(false);
  });

  it("allows a free club, exactly like a free event", () => {
    expect(canCompEnroll("consumer_club", "free")).toBe(true);
    expect(canCompEnroll("event", "free")).toBe(true);
  });

  it("allows every other type on any billing", () => {
    expect(canCompEnroll("camp", "paid")).toBe(true);
    expect(canCompEnroll("event", "paid")).toBe(true);
    expect(canCompEnroll("municipality_club", "external_contract")).toBe(true);
  });
});

describe("showUnassignedSection", () => {
  // The inbox is hidden on exactly one combination — the product qualifies for
  // automatic placement (charges nothing AND has exactly one group) and nobody
  // is waiting in it — because there the rule is said by the card's absence
  // rather than by a caption. Every case below moves one input off that
  // combination and expects the card back.
  //
  // Only the length of the group list is read, but the parameter is typed to
  // rows with an id so that passing the waitlist or the inbox in that slot is a
  // compile error — hence real ids here rather than bare names.
  const none: readonly { id: string }[] = [];
  const one = [{ id: "75a6920e-dcdf-411b-bd8a-698c851f3335" }];
  const two = [...one, { id: "3a83c4ea-3a0b-4f73-88f1-d716117834c3" }];
  const three = [...two, { id: "0af8e50a-acdc-4c17-adec-16941f981927" }];

  it("hides an empty inbox on a no-charge product with exactly one group", () => {
    expect(showUnassignedSection("free", one, 0)).toBe(false);
    expect(showUnassignedSection("external_contract", one, 0)).toBe(false);
  });

  it("shows the inbox whenever anyone is actually in it", () => {
    // The half that must never be traded away: a gamer with no group who is
    // off screen is a gamer nobody can seat. Qualifying or not, they show.
    expect(showUnassignedSection("free", one, 1)).toBe(true);
    expect(showUnassignedSection("external_contract", one, 3)).toBe(true);
  });

  it("shows the inbox on a no-charge product with no groups", () => {
    // Nothing to place into, so every arriving seat lands here.
    expect(showUnassignedSection("free", none, 0)).toBe(true);
    expect(showUnassignedSection("external_contract", none, 0)).toBe(true);
  });

  it("shows the inbox on a no-charge product with several groups", () => {
    // Which group a child belongs in is a decision that stays a human's, so
    // the seat waits here and the admin needs to see it waiting.
    expect(showUnassignedSection("free", two, 0)).toBe(true);
    expect(showUnassignedSection("external_contract", two, 0)).toBe(true);
    expect(showUnassignedSection("free", three, 0)).toBe(true);
  });

  it("shows the inbox on a paid product, whatever its groups", () => {
    // The billing half settles it on its own: a paid seat is written by the
    // Stripe webhook, which places nobody, so the group count never matters.
    expect(showUnassignedSection("paid", one, 0)).toBe(true);
    expect(showUnassignedSection("paid", none, 0)).toBe(true);
    expect(showUnassignedSection("paid", two, 0)).toBe(true);
  });
});

describe("seatOfferAvailability", () => {
  /**
   * The two conditions `send_seat_offer` refuses on, asked here only to decide
   * what the panel draws. The three answers are three different things to tell
   * an admin, and collapsing any pair of them loses the distinction the union
   * exists for.
   */

  it("allows a no-charge product with exactly one group", () => {
    expect(seatOfferAvailability("free", 1)).toEqual({ kind: "available" });
    expect(seatOfferAvailability("external_contract", 1)).toEqual({
      kind: "available",
    });
  });

  it("says nothing at all on a paid product, whatever its groups", () => {
    // Not `needsOneGroup` even when the group count is also wrong: the billing
    // is the answer, it is a property of the product rather than of this page,
    // and no arrangement of groups would change it.
    expect(seatOfferAvailability("paid", 1)).toEqual({ kind: "unavailable" });
    expect(seatOfferAvailability("paid", 0)).toEqual({ kind: "unavailable" });
    expect(seatOfferAvailability("paid", 3)).toEqual({ kind: "unavailable" });
  });

  it("names the group count when a no-charge product has the wrong number", () => {
    // Both directions are the same refusal: with none there is nowhere to place
    // an acceptance, and with several there is a choice nobody may make on the
    // family's behalf. The count rides along because the card states it.
    expect(seatOfferAvailability("free", 0)).toEqual({
      kind: "needsOneGroup",
      groupCount: 0,
    });
    expect(seatOfferAvailability("free", 2)).toEqual({
      kind: "needsOneGroup",
      groupCount: 2,
    });
  });
});

// ---------------------------------------------------------------------------
// The club switch's picker
// ---------------------------------------------------------------------------

// The instant every case below is read at. Fixed rather than `new Date()`, so a
// case about "has this club started" is about the dates it names and not about
// the day the suite happens to run.
const NOW = new Date("2026-06-15T09:00:00Z");

// An ordinary running club with no range, no lock and no cap — the boring
// target each test below bends one field of.
const runningClub: SwitchTargetSource = {
  minAge: null,
  maxAge: null,
  regionLockCountry: null,
  startDate: "2026-01-01",
  status: "running",
  seatCount: null,
};

// Seats counted across both seat arms of the snapshot; the waitlist holds
// nobody's seat and must not count towards the cap.
function snapshotOf(
  grouped: number[],
  unassigned: number,
  waitlist = 0,
): ProductGroupsSnapshot {
  const ids = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => `${prefix}-${i}`);
  return {
    product_id: "target",
    groups: grouped.map((count, i) => ({
      id: `group-${i}`,
      name: `Group ${i}`,
      created_at: "2026-01-01T00:00:00Z",
      gedus: [],
      trainees: [],
      members: ids(count, `g${i}`).map((id) => groupMember(id)),
    })),
    unassigned: ids(unassigned, "inbox").map((id) => groupSeat(id)),
    waitlist: ids(waitlist, "queue").map((id) => groupWaitlistEntry(id)),
  };
}

describe("switchTargetSeats", () => {
  it("counts both seat arms against the cap", () => {
    expect(switchTargetSeats(snapshotOf([4, 3], 2), 12)).toEqual({
      taken: 9,
      capacity: 12,
    });
  });

  it("never counts the waitlist", () => {
    expect(switchTargetSeats(snapshotOf([2], 0, 9), 6)).toEqual({
      taken: 2,
      capacity: 6,
    });
  });

  it("states the cap with no count while the snapshot is in flight", () => {
    expect(switchTargetSeats(undefined, 6)).toEqual({
      taken: null,
      capacity: 6,
    });
  });

  it("says nothing at all about an uncapped club", () => {
    expect(switchTargetSeats(snapshotOf([50], 50), null)).toBeNull();
    expect(switchTargetSeats(undefined, null)).toBeNull();
  });
});

describe("switchTargetFacts", () => {
  it("states nothing about a club with no range, no cap, no lock and a start behind it", () => {
    expect(switchTargetFacts(runningClub, 11, undefined)).toEqual([]);
  });

  it("states a closed range beside the gamer's age", () => {
    expect(
      switchTargetFacts({ ...runningClub, minAge: 8, maxAge: 12 }, 14, undefined),
    ).toEqual([{ kind: "ageRange", minAge: 8, maxAge: 12, gamerAge: 14 }]);
  });

  it("states a range open at either end", () => {
    expect(
      switchTargetFacts({ ...runningClub, minAge: 8 }, 11, undefined),
    ).toEqual([{ kind: "ageRange", minAge: 8, maxAge: null, gamerAge: 11 }]);
    expect(
      switchTargetFacts({ ...runningClub, maxAge: 12 }, 11, undefined),
    ).toEqual([{ kind: "ageRange", minAge: null, maxAge: 12, gamerAge: 11 }]);
  });

  it("carries no age for an adult seat, which has no date of birth", () => {
    expect(
      switchTargetFacts(
        { ...runningClub, minAge: 8, maxAge: 12 },
        null,
        undefined,
      ),
    ).toEqual([{ kind: "ageRange", minAge: 8, maxAge: 12, gamerAge: null }]);
  });

  it("states the seats of a capped club, and holds the line before the snapshot lands", () => {
    expect(
      switchTargetFacts({ ...runningClub, seatCount: 12 }, 11, snapshotOf([4], 2)),
    ).toEqual([{ kind: "seats", taken: 6, capacity: 12 }]);
    expect(
      switchTargetFacts({ ...runningClub, seatCount: 12 }, 11, undefined),
    ).toEqual([{ kind: "seats", taken: null, capacity: 12 }]);
  });

  it("states a region lock whatever country it names", () => {
    expect(
      switchTargetFacts({ ...runningClub, regionLockCountry: "FI" }, 11, undefined),
    ).toEqual([{ kind: "regionLocked", country: "FI" }]);
  });

  it("states a start for a pending club and for no other status", () => {
    expect(
      switchTargetFacts(
        { ...runningClub, status: "pending", startDate: "2026-09-01" },
        11,
        undefined,
      ),
    ).toEqual([{ kind: "notStarted", startDate: "2026-09-01" }]);
    for (const status of ["running", "completed"] as const) {
      expect(switchTargetFacts({ ...runningClub, status }, 11, undefined)).toEqual(
        [],
      );
    }
  });

  it("agrees with the chip a club's own dates derive", () => {
    // The fact is keyed to the derived status, never to the date read on its
    // own, so the sheet's caption and its chip cannot disagree about a club.
    const club = {
      ...runningClub,
      status: effectiveStatus(
        {
          start_date: "2026-12-01",
          end_date: null,
          timezone: "Europe/Helsinki",
        },
        NOW,
      ),
      startDate: "2026-12-01",
    };
    expect(club.status).toBe("pending");
    expect(switchTargetFacts(club, 11, undefined)).toEqual([
      { kind: "notStarted", startDate: "2026-12-01" },
    ]);
  });

  it("carries every fact that applies, in the order they are stated", () => {
    expect(
      switchTargetFacts(
        {
          minAge: 8,
          maxAge: 12,
          regionLockCountry: "SE",
          startDate: "2026-09-01",
          status: "pending",
          seatCount: 6,
        },
        14,
        snapshotOf([2], 1),
      ).map((fact) => fact.kind),
    ).toEqual(["ageRange", "seats", "regionLocked", "notStarted"]);
  });
});

describe("heldProductIds", () => {
  const row = (state: "seated" | "ended" | "waitlisted", productId: string) => ({
    state,
    product: { id: productId },
  });

  it("covers a seat that holds its place and a place in line", () => {
    // The two the move's already_on_target refusal is about.
    expect([
      ...heldProductIds([
        row("seated", "club-a"),
        row("waitlisted", "club-b"),
      ]),
    ]).toEqual(["club-a", "club-b"]);
  });

  it("ignores an enrollment whose seats have ended", () => {
    // It leaves the gamer free — a new seat joins it — so the club stays
    // pressable.
    expect(heldProductIds([row("ended", "club-a")]).size).toBe(0);
  });

  it("answers an empty set for no rows", () => {
    expect(heldProductIds([]).size).toBe(0);
  });
});

describe("orderSwitchTargets", () => {
  const source = {
    id: "source",
    spoken_language_code: "en",
    schedule_slots: [{ weekday: 1 }],
    start_date: "2026-01-01",
  };

  // Four clubs covering each rung of the order, deliberately listed in the
  // wrong one.
  const otherLanguage = {
    id: "c-other-language",
    spoken_language_code: "fi",
    schedule_slots: [{ weekday: 1 }],
    start_date: "2025-01-01",
  };
  const sameLanguageOtherDay = {
    id: "c-other-day",
    spoken_language_code: "en",
    schedule_slots: [{ weekday: 4 }],
    start_date: "2025-01-01",
  };
  const sameLanguageSameDayLate = {
    id: "c-late",
    spoken_language_code: "en",
    schedule_slots: [{ weekday: 1 }, { weekday: 3 }],
    start_date: "2026-09-01",
  };
  const sameLanguageSameDayEarly = {
    id: "c-early",
    spoken_language_code: "en",
    schedule_slots: [{ weekday: 1 }],
    start_date: "2026-02-01",
  };

  it("puts likeness first: language, then a shared weekday, then start date", () => {
    expect(
      orderSwitchTargets(
        [
          otherLanguage,
          sameLanguageOtherDay,
          sameLanguageSameDayLate,
          sameLanguageSameDayEarly,
        ],
        source,
      ).map((row) => row.id),
    ).toEqual(["c-early", "c-late", "c-other-day", "c-other-language"]);
  });

  it("breaks the final tie on the id", () => {
    const twinB = { ...sameLanguageSameDayEarly, id: "c-b" };
    const twinA = { ...sameLanguageSameDayEarly, id: "c-a" };
    expect(
      orderSwitchTargets([twinB, twinA], source).map((row) => row.id),
    ).toEqual(["c-a", "c-b"]);
  });

  it("orders by start date alone when the source club is unknown", () => {
    expect(
      orderSwitchTargets(
        [sameLanguageSameDayLate, otherLanguage],
        null,
      ).map((row) => row.id),
    ).toEqual(["c-other-language", "c-late"]);
  });

  it("leaves the input array untouched", () => {
    const input = [sameLanguageSameDayLate, sameLanguageSameDayEarly];
    orderSwitchTargets(input, source);
    expect(input.map((row) => row.id)).toEqual(["c-late", "c-early"]);
  });
});

describe("isSwitchTarget", () => {
  const club = {
    id: "club-b",
    product_type: "consumer_club",
    billing_mode: "paid",
    end_date: null,
    timezone: "Europe/Helsinki",
  } as const;

  it("admits a paid consumer club whose term has not ended", () => {
    expect(isSwitchTarget(club, "club-a", NOW)).toBe(true);
    expect(
      isSwitchTarget({ ...club, end_date: "2026-12-31" }, "club-a", NOW),
    ).toBe(true);
  });

  it("refuses the product the seat is already on", () => {
    expect(isSwitchTarget(club, "club-b", NOW)).toBe(false);
  });

  it("refuses anything that is not subscription-shaped", () => {
    // A free club creates no subscription for the seat's to move onto, and a
    // camp or event is paid once rather than monthly.
    expect(
      isSwitchTarget({ ...club, billing_mode: "free" }, "club-a", NOW),
    ).toBe(false);
    expect(
      isSwitchTarget(
        { ...club, billing_mode: "external_contract" },
        "club-a",
        NOW,
      ),
    ).toBe(false);
    expect(
      isSwitchTarget({ ...club, product_type: "camp" }, "club-a", NOW),
    ).toBe(false);
    expect(
      isSwitchTarget(
        { ...club, product_type: "municipality_club" },
        "club-a",
        NOW,
      ),
    ).toBe(false);
  });

  it("refuses a club whose last day has passed", () => {
    expect(
      isSwitchTarget({ ...club, end_date: "2026-01-31" }, "club-a", NOW),
    ).toBe(false);
  });

  it("reads the last day in the club's own zone", () => {
    // A club is over the day AFTER its end date, read where the club is: at
    // 2026-06-14T22:00Z a club ending on the 14th is finished in Helsinki and
    // still running in Los Angeles.
    const midnightish = new Date("2026-06-14T22:00:00Z");
    const ending = { ...club, end_date: "2026-06-14" };
    expect(isSwitchTarget(ending, "club-a", midnightish)).toBe(false);
    expect(
      isSwitchTarget(
        { ...ending, timezone: "America/Los_Angeles" },
        "club-a",
        midnightish,
      ),
    ).toBe(true);
  });
});

describe("seatMenuItems", () => {
  const subscribed: DragSubject = { ...member, hasLiveSubscription: true };

  it("offers a subscribed seat the paid switch, and its removal disabled", () => {
    // Removal is refused for exactly this seat by the database, and the
    // switch exists exactly for it — the same split resolveDrop makes.
    expect(seatMenuItems(subscribed)).toEqual([
      { action: "switchClub", disabledReason: null },
      { action: "remove", disabledReason: "subscriptionLive" },
    ]);
  });

  it("offers an active seat with no subscription the move and the removal", () => {
    // Whatever the product charges: a paid camp's seat was paid for once,
    // and only the seat moves.
    expect(seatMenuItems(member)).toEqual([
      { action: "move", disabledReason: null },
      { action: "remove", disabledReason: null },
    ]);
  });

  it("offers a waitlist entry its removal alone, always pressable", () => {
    // An entry holds no seat to move, and no subscription stands behind a
    // place in line.
    expect(seatMenuItems(waitlisted)).toEqual([
      { action: "remove", disabledReason: null },
    ]);
    expect(seatMenuItems({ ...waitlisted, hasPaymentMarker: true })).toEqual([
      { action: "remove", disabledReason: null },
    ]);
  });
});

describe("moveAudienceBlock", () => {
  const audiences = [
    { for_gamers: true, for_parents: false },
    { for_gamers: false, for_parents: true },
    { for_gamers: true, for_parents: true },
  ] as const;

  it("closes a product not open to parents to an adult's own seat, as gamers only", () => {
    expect(audiences.map((a) => moveAudienceBlock(a, true))).toEqual([
      "gamersOnly",
      null,
      null,
    ]);
  });

  it("closes a product not open to gamers to a child's seat, as parents only", () => {
    expect(audiences.map((a) => moveAudienceBlock(a, false))).toEqual([
      null,
      "parentsOnly",
      null,
    ]);
  });
});

describe("noSubscriptionMoveTarget", () => {
  const product = {
    id: "camp-b",
    product_type: "camp",
    billing_mode: "free",
    end_date: null,
    timezone: "Europe/Helsinki",
  } as const;

  it("admits every product not billed monthly, paid or free, of every type", () => {
    const shapes = [
      { product_type: "camp", billing_mode: "free" },
      { product_type: "camp", billing_mode: "paid" },
      { product_type: "event", billing_mode: "free" },
      { product_type: "event", billing_mode: "paid" },
      { product_type: "consumer_club", billing_mode: "free" },
      { product_type: "municipality_club", billing_mode: "external_contract" },
    ] as const;
    for (const shape of shapes) {
      expect(
        noSubscriptionMoveTarget({ ...product, ...shape }, "club-a", NOW),
      ).toBe("target");
    }
    expect(
      noSubscriptionMoveTarget({ ...product, end_date: "2026-06-15" }, "club-a", NOW),
    ).toBe("target");
  });

  it("lists a club billed monthly as needing a subscription, not as a target", () => {
    expect(
      noSubscriptionMoveTarget(
        { ...product, product_type: "consumer_club", billing_mode: "paid" },
        "club-a",
        NOW,
      ),
    ).toBe("needsSubscription");
  });

  it("hides the product the seat is already on", () => {
    expect(noSubscriptionMoveTarget(product, "camp-b", NOW)).toBe("hidden");
  });

  it("hides a product whose last day has passed, read in its own zone", () => {
    expect(
      noSubscriptionMoveTarget({ ...product, end_date: "2026-06-14" }, "club-a", NOW),
    ).toBe("hidden");
    // Over is over whatever the billing: a finished monthly club is not shown
    // disabled, it is not shown.
    expect(
      noSubscriptionMoveTarget(
        {
          ...product,
          product_type: "consumer_club",
          billing_mode: "paid",
          end_date: "2026-06-14",
        },
        "club-a",
        NOW,
      ),
    ).toBe("hidden");
    const midnightish = new Date("2026-06-14T22:00:00Z");
    const ending = { ...product, end_date: "2026-06-14" };
    expect(noSubscriptionMoveTarget(ending, "club-a", midnightish)).toBe("hidden");
    expect(
      noSubscriptionMoveTarget(
        { ...ending, timezone: "America/Los_Angeles" },
        "club-a",
        midnightish,
      ),
    ).toBe("target");
  });
});
