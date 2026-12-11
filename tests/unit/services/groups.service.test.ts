import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createClient } from "@supabase/supabase-js";
import {
  GroupsService,
  type GroupChangeSet,
} from "@/services/groups/groups.service";
import { groupChangeSet } from "@/services/groups/groups.contracts";
import type { Database } from "@/types/database.types";

// The intent-named methods (createGroup, renameGroup, …) are thin adapters:
// each builds a single-action GroupChangeSet and POSTs it to the apply route.
// These tests pin the wire shape — exactly one field populated, the rest empty —
// so a future reader sees that single-action calls are the contract.

const PRODUCT_ID = "11111111-1111-1111-1111-111111111111";
const APPLY_URL = `/api/admin/products/${PRODUCT_ID}/groups/apply`;

const EMPTY: GroupChangeSet = {
  addedGroups: [],
  renamedGroups: [],
  deletedGroupIds: [],
  geduAssignmentsAdded: [],
  geduAssignmentsRemoved: [],
  seatMoves: [],
  traineesAdded: [],
  traineesRemoved: [],
};

describe("GroupsService intent methods", () => {
  // The fetch-based methods never touch the injected client, so a real (but
  // never-used) typed client satisfies the constructor without any casting.
  const service = new GroupsService(
    createClient<Database>("http://localhost:54321", "test-anon-key"),
  );
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  function mockApplyResponse(body: unknown = { tempMap: {} }) {
    // A fresh Response per call — a Response body is single-use, and some
    // tests drive the service through more than one request.
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(body)));
  }

  /** The JSON string body of the given fetch RequestInit. */
  function bodyOf(init: RequestInit | undefined): string {
    if (!init || typeof init.body !== "string") {
      throw new Error("expected a string request body");
    }
    return init.body;
  }

  /** The change set sent to the apply route on the most recent call. */
  function sentChangeSet(): GroupChangeSet {
    const call = fetchMock.mock.calls.at(-1);
    if (!call) throw new Error("expected fetch to have been called");
    const [, init] = call;
    return groupChangeSet.parse(JSON.parse(bodyOf(init)));
  }

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("createGroup sends only an unnamed addedGroup and returns the tempMap-resolved id", async () => {
    // The service mints its own tempId; echo it back as the tempMap key so we
    // can verify it resolves the real id the RPC would assign.
    fetchMock.mockImplementation((_url, init) => {
      const body = groupChangeSet.parse(JSON.parse(bodyOf(init)));
      const tempId = body.addedGroups[0].tempId;
      return Promise.resolve(
        jsonResponse({ tempMap: { [tempId]: "real-group-id" } }),
      );
    });

    const realId = await service.createGroup(PRODUCT_ID, [
      { geduId: "ge1", role: "primary" },
    ]);

    expect(fetchMock).toHaveBeenCalledWith(APPLY_URL, expect.anything());
    expect(realId).toBe("real-group-id");

    const sent = sentChangeSet();
    expect(sent.addedGroups).toHaveLength(1);
    expect(sent.addedGroups[0]).toMatchObject({
      // A group starts unnamed; what it is called is the label's.
      name: null,
      // Objects carrying a role, not bare ids: every assignment has a pay class.
      gedus: [{ geduId: "ge1", role: "primary" }],
    });
    expect({ ...sent, addedGroups: [] }).toEqual(EMPTY);
  });

  it("renameGroup sends only renamedGroups", async () => {
    mockApplyResponse();
    await service.renameGroup(PRODUCT_ID, "G1", "New name");
    const sent = sentChangeSet();
    expect(sent.renamedGroups).toEqual([{ groupId: "G1", name: "New name" }]);
    expect({ ...sent, renamedGroups: [] }).toEqual(EMPTY);
  });

  it("renameGroup to null clears the name", async () => {
    mockApplyResponse();
    await service.renameGroup(PRODUCT_ID, "G1", null);
    expect(sentChangeSet().renamedGroups).toEqual([{ groupId: "G1", name: null }]);
  });

  it("deleteGroup sends only deletedGroupIds", async () => {
    mockApplyResponse();
    await service.deleteGroup(PRODUCT_ID, "G1");
    const sent = sentChangeSet();
    expect(sent.deletedGroupIds).toEqual(["G1"]);
    expect({ ...sent, deletedGroupIds: [] }).toEqual(EMPTY);
  });

  it("moveSeat sends only seatMoves (group and unassign)", async () => {
    mockApplyResponse();
    await service.moveSeat(PRODUCT_ID, "s1", "G1");
    expect(sentChangeSet().seatMoves).toEqual([
      { seatId: "s1", toGroupId: "G1" },
    ]);

    await service.moveSeat(PRODUCT_ID, "s2", null);
    const sent = sentChangeSet();
    expect(sent.seatMoves).toEqual([{ seatId: "s2", toGroupId: null }]);
    expect({ ...sent, seatMoves: [] }).toEqual(EMPTY);
  });

  it("addGedu sends only geduAssignmentsAdded, defaulting to primary", async () => {
    mockApplyResponse();
    await service.addGedu(PRODUCT_ID, "G1", "ge1");
    const sent = sentChangeSet();
    expect(sent.geduAssignmentsAdded).toEqual([
      { groupId: "G1", geduId: "ge1", role: "primary" },
    ]);
    expect({ ...sent, geduAssignmentsAdded: [] }).toEqual(EMPTY);
  });

  it("addGedu carries the role it was given", async () => {
    // The same call is how a role CHANGE is saved: the RPC upserts on the pair
    // and updates the role, so re-adding somebody already there re-states it.
    mockApplyResponse();
    await service.addGedu(PRODUCT_ID, "G1", "ge1", "assistant");
    expect(sentChangeSet().geduAssignmentsAdded).toEqual([
      { groupId: "G1", geduId: "ge1", role: "assistant" },
    ]);
  });

  it("removeGedu sends only geduAssignmentsRemoved", async () => {
    mockApplyResponse();
    await service.removeGedu(PRODUCT_ID, "G1", "ge1");
    const sent = sentChangeSet();
    expect(sent.geduAssignmentsRemoved).toEqual([
      { groupId: "G1", geduId: "ge1" },
    ]);
    expect({ ...sent, geduAssignmentsRemoved: [] }).toEqual(EMPTY);
  });

  it("addTrainee sends only traineesAdded", async () => {
    mockApplyResponse();
    await service.addTrainee(PRODUCT_ID, "G1", "ge1");
    const sent = sentChangeSet();
    expect(sent.traineesAdded).toEqual([{ groupId: "G1", geduId: "ge1" }]);
    expect({ ...sent, traineesAdded: [] }).toEqual(EMPTY);
  });

  it("removeTrainee sends only traineesRemoved", async () => {
    mockApplyResponse();
    await service.removeTrainee(PRODUCT_ID, "G1", "ge1");
    const sent = sentChangeSet();
    expect(sent.traineesRemoved).toEqual([{ groupId: "G1", geduId: "ge1" }]);
    expect({ ...sent, traineesRemoved: [] }).toEqual(EMPTY);
  });

  it("reads a change set from a previous bundle, which carries no trainee fields", () => {
    const legacy = {
      addedGroups: [],
      renamedGroups: [],
      deletedGroupIds: [],
      geduAssignmentsAdded: [],
      geduAssignmentsRemoved: [],
      seatMoves: [],
    };
    expect(groupChangeSet.parse(legacy)).toEqual(EMPTY);
  });

  it("sends a seat's actions to the seat's route and an entry's to the entry's", async () => {
    // A seat and a waitlist entry are different things with routes of their
    // own, so each action names the kind it acts on in its URL.
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ ok: true })));
    const sent = () => {
      const call = fetchMock.mock.calls.at(-1);
      if (!call) throw new Error("expected fetch to have been called");
      const [url, init] = call;
      return {
        url,
        method: init?.method,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      };
    };
    const base = `/api/admin/products/${PRODUCT_ID}`;

    await service.demoteToWaitlist(PRODUCT_ID, "s1");
    expect(sent()).toEqual({
      url: `${base}/seats/s1`,
      method: "PATCH",
      body: { action: "demote" },
    });

    await service.removeSeat(PRODUCT_ID, "s1");
    expect(sent()).toEqual({ url: `${base}/seats/s1`, method: "DELETE", body: null });

    await service.promoteFromWaitlist(PRODUCT_ID, "w1", "G1");
    expect(sent()).toEqual({
      url: `${base}/waitlist/w1`,
      method: "PATCH",
      body: { action: "promote", groupId: "G1" },
    });

    await service.sendSeatOffer(PRODUCT_ID, "w1");
    expect(sent()).toEqual({
      url: `${base}/waitlist/w1`,
      method: "PATCH",
      body: { action: "invite" },
    });

    await service.removeWaitlistEntry(PRODUCT_ID, "w1");
    expect(sent()).toEqual({ url: `${base}/waitlist/w1`, method: "DELETE", body: null });
  });

  it("comp-enrolls through the seats route and hands back the new seat", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ seat_id: "s1", enrollment_id: "e1" }),
    );
    await expect(
      service.addParticipantToProduct(PRODUCT_ID, { participantId: "gamer-1" }),
    ).resolves.toEqual({ seat_id: "s1", enrollment_id: "e1" });
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/admin/products/${PRODUCT_ID}/seats`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("surfaces the route's error message when the request fails", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: "A Gedu can only run one group" }, 400),
    );

    await expect(service.addGedu(PRODUCT_ID, "G1", "ge1")).rejects.toThrow(
      "A Gedu can only run one group",
    );
  });
});
