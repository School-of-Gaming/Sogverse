import type {
  AppSupabaseClient,
  GeduAssignmentRole,
  ProductGroupsSnapshot,
} from "@/types";
import {
  parseJsonResponse,
  readErrorMessage,
} from "@/lib/api/json-response";
import {
  addSeatResponse,
  applyGroupChangesResult,
  productGroupsSnapshot,
  productSessionsBoard,
  sessionSeatCounts,
  type ApplyGroupChangesResult,
  type GroupChangeSet,
  type MoveDatedSeatBody,
  type ProductSessionsBoard,
  type SessionSeatCount,
} from "./groups.contracts";
import {
  adminAddToWaitlistResponse,
  type AdminAddToWaitlistBody,
  type AdminAddToWaitlistResponse,
  type AdminEnrollParticipantBody,
  type SeatActionBody,
  type WaitlistEntryActionBody,
} from "@/services/enrollments/enrollments.contracts";

/**
 * `GroupChangeSet` — a set of group-structure changes applied atomically by
 * `apply_group_changes`. One change or many — single-change calls are the
 * common case (the admin panel auto-saves each action), and the panel never
 * batches anymore. The set shape is retained because the RPC applies its parts
 * in a fixed order within one transaction, which is what makes destructive
 * actions (delete-group cascading gamers back to unassigned) safe.
 *
 * tempIds in addedGroups serve two purposes:
 *  - the RPC returns a tempId → realUuid map so the client can resolve them
 *  - geduAssignmentsAdded.groupId and seatMoves.toGroupId can reference
 *    a tempId from the same set (the RPC resolves them server-side)
 *
 * Prefer the intent-named methods below (createGroup, renameGroup, …) over
 * hand-building this shape at call sites — they keep callers expressing intent
 * while this generality stays an implementation detail of `applyChanges`.
 *
 * The schema itself lives in groups.contracts.ts, shared with the apply route.
 */
export type { ApplyGroupChangesResult, GroupChangeSet };

/** An empty change set — spread it and override the one field a method touches. */
function emptyChangeSet(): GroupChangeSet {
  return {
    addedGroups: [],
    renamedGroups: [],
    deletedGroupIds: [],
    geduAssignmentsAdded: [],
    geduAssignmentsRemoved: [],
    seatMoves: [],
    traineesAdded: [],
    traineesRemoved: [],
  };
}

export class GroupsService {
  constructor(private supabase: AppSupabaseClient) {}

  /** Loads the full Groups panel snapshot for a product (admin-only). */
  async getProductGroups(productId: string): Promise<ProductGroupsSnapshot> {
    const { data, error } = await this.supabase.rpc(
      "get_product_groups_with_details",
      { p_product_id: productId },
    );
    if (error) throw error;
    // The RPC returns `Json`; the contract schema is the structure.
    return productGroupsSnapshot.parse(data);
  }

  /**
   * The dates a product selling seats by session can be booked for, soonest
   * first — its sessions not yet ended, a running one included, to the booking
   * horizon — each with the seats held on that date: what the admin enrols a
   * gamer onto and what the product page counts bookings by. `weeksPastHorizon`
   * runs the list that many weeks further, for the admin, who has no horizon.
   * Empty for a product that sells open-ended seats.
   */
  async getSessionSeatCounts(
    productId: string,
    weeksPastHorizon = 0,
  ): Promise<SessionSeatCount[]> {
    const { data, error } = await this.supabase.rpc(
      "get_session_seat_counts",
      { p_product_id: productId, p_weeks_past_horizon: weeksPastHorizon },
    );
    if (error) throw error;
    return sessionSeatCounts.parse(data);
  }

  /**
   * The admin's sessions board of a product selling seats by session: each
   * date an admin can book, soonest first, with who is booked on it and its
   * open waitlist in line order. `weeksPastHorizon` runs it past the booking
   * horizon, as for `getSessionSeatCounts`. Empty for a product that sells
   * open-ended seats.
   */
  async getProductSessionsBoard(
    productId: string,
    weeksPastHorizon = 0,
  ): Promise<ProductSessionsBoard> {
    const { data, error } = await this.supabase.rpc(
      "get_product_sessions_board",
      { p_product_id: productId, p_weeks_past_horizon: weeksPastHorizon },
    );
    if (error) throw error;
    // The RPC returns `Json`; the contract schema is the structure.
    return productSessionsBoard.parse(data);
  }

  /**
   * Applies a change set via the apply route, which calls the
   * `apply_group_changes` RPC. Mutations always go through the API route, never
   * directly from the browser client — `apply_group_changes` is SECURITY DEFINER
   * and re-checks `get_user_role() = 'admin'` itself, so the route uses the
   * user-context client from `requireRole` (no admin client needed today).
   *
   * Callers should prefer the intent-named methods below; this is the shared
   * mechanism they all delegate to.
   */
  async applyChanges(
    productId: string,
    changes: GroupChangeSet,
  ): Promise<ApplyGroupChangesResult> {
    const response = await fetch(
      `/api/admin/products/${productId}/groups/apply`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes),
      },
    );
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to apply changes (${response.status})`,
        ),
      );
    }
    return parseJsonResponse(response, applyGroupChangesResult);
  }

  /**
   * Creates an unnamed group (optionally pre-assigning Gedus) and returns its
   * real id. A group starts unnamed and is named by a rename, if ever. The RPC
   * resolves the throwaway tempId to a real UUID and hands it back in
   * `tempMap`; we surface just that id so the caller can swap its optimistic
   * placeholder for the persisted row.
   */
  async createGroup(
    productId: string,
    gedus: GroupChangeSet["addedGroups"][number]["gedus"] = [],
  ): Promise<string> {
    const tempId = `temp-${crypto.randomUUID()}`;
    const { tempMap } = await this.applyChanges(productId, {
      ...emptyChangeSet(),
      addedGroups: [{ tempId, name: null, gedus }],
    });
    return tempMap[tempId];
  }

  /** Renames an existing group; a null name clears it. */
  async renameGroup(
    productId: string,
    groupId: string,
    name: string | null,
  ): Promise<void> {
    await this.applyChanges(productId, {
      ...emptyChangeSet(),
      renamedGroups: [{ groupId, name }],
    });
  }

  /**
   * Deletes a group. Its seat placements go with it, which leaves its members
   * in the unassigned inbox, and its Gedu assignments go too — which is why
   * this goes through the atomic change set rather than a bare DELETE.
   */
  async deleteGroup(productId: string, groupId: string): Promise<void> {
    await this.applyChanges(productId, {
      ...emptyChangeSet(),
      deletedGroupIds: [groupId],
    });
  }

  /**
   * Moves a seat into a group, or to the unassigned inbox when `toGroupId` is
   * null: its live placement ends and the next starts at one instant.
   */
  async moveSeat(
    productId: string,
    seatId: string,
    toGroupId: string | null,
  ): Promise<void> {
    await this.applyChanges(productId, {
      ...emptyChangeSet(),
      seatMoves: [{ seatId, toGroupId }],
    });
  }

  /**
   * Assigns a Gedu to a group in a role — or re-states the role of one already
   * there, which is the same call: the RPC ends the current period and starts
   * one in the new role, so a role change is one add rather than a remove
   * followed by an add.
   *
   * `primary` is the default because it is what every assignment was before
   * roles existed and what the add-gedu flow offers first; an `assistant` on a
   * product with no assistant fee set is allowed and flags nothing.
   */
  async addGedu(
    productId: string,
    groupId: string,
    geduId: string,
    role: GeduAssignmentRole = "primary",
  ): Promise<void> {
    await this.applyChanges(productId, {
      ...emptyChangeSet(),
      geduAssignmentsAdded: [{ groupId, geduId, role }],
    });
  }

  /** Unassigns a Gedu from a group. */
  async removeGedu(
    productId: string,
    groupId: string,
    geduId: string,
  ): Promise<void> {
    await this.applyChanges(productId, {
      ...emptyChangeSet(),
      geduAssignmentsRemoved: [{ groupId, geduId }],
    });
  }

  /**
   * Places a gedu on a group as a trainee. Certification is not asked about: a
   * trainee seat is how an uncertified educator shadows a group. The database
   * refuses a gedu who already holds any seat on the product, assigned or
   * trainee.
   */
  async addTrainee(
    productId: string,
    groupId: string,
    geduId: string,
  ): Promise<void> {
    await this.applyChanges(productId, {
      ...emptyChangeSet(),
      traineesAdded: [{ groupId, geduId }],
    });
  }

  /** Takes a trainee off a group. */
  async removeTrainee(
    productId: string,
    groupId: string,
    geduId: string,
  ): Promise<void> {
    await this.applyChanges(productId, {
      ...emptyChangeSet(),
      traineesRemoved: [{ groupId, geduId }],
    });
  }

  /**
   * Admin comp-enrollment: starts a seat for a participant directly on the
   * product, in their enrollment there, bypassing payment, seat caps,
   * registration windows, and the effective-status gate. The participant is a
   * child or, on a for-parents product, an adult taking a seat on their own
   * account; the RPC decides which by their role and refuses a wrong-audience
   * pick. On a trial the body also names the session they are booked onto.
   * Blocked server-side on subscription-billed clubs — recurring billing
   * makes a no-payment comp awkward and we don't model it.
   *
   * This deliberately does NOT go through `apply_group_changes`: starting a
   * seat is an enrollment-lifecycle action (its domain siblings are
   * create_booking / end_seat), distinct from mutating group structure. On
   * success the caller should invalidate `groupsKeys.byProduct(productId)` so
   * the new chip appears — in the product's only group when the product
   * charges nothing and has exactly one, and in Unassigned in every other case.
   * Which of the two is the database's decision, taken inside the enrollment
   * RPC under the product lock; nothing here picks a group or can predict one.
   */
  async addParticipantToProduct(
    productId: string,
    body: AdminEnrollParticipantBody,
  ): Promise<{ seat_id: string; enrollment_id: string }> {
    const response = await fetch(`/api/admin/products/${productId}/seats`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to add participant (${response.status})`,
        ),
      );
    }
    return parseJsonResponse(response, addSeatResponse);
  }

  /**
   * Offers a waitlisted family the seat that opened — the panel's Invite
   * control. Calls the waitlist entry's PATCH route with `invite`, which runs
   * `send_seat_offer` and mails the family.
   *
   * **It grants nothing.** The entry stays in line and only the offer stamp
   * changes, so there is no optimistic placement to make and nothing moves on
   * the board; what the settle refetch brings back is the stamp, and the
   * waitlist row redraws with the offer's standing on it.
   *
   * A second press while an offer is live is refused inside the RPC rather than
   * here (it answers `idempotent` and sends no second mail), but the panel does
   * not offer the control at all in that state — a live offer replaces the
   * button, which is the double-send guard a reader can actually see.
   */
  async sendSeatOffer(
    productId: string,
    waitlistEntryId: string,
  ): Promise<void> {
    const response = await fetch(
      `/api/admin/products/${productId}/waitlist/${waitlistEntryId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "invite" }),
      },
    );
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to offer the seat (${response.status})`,
        ),
      );
    }
  }

  /**
   * Puts a gamer in one date's line on a product that sells seats by session,
   * as an admin: the sessions board's Add to waitlist. Calls the product's
   * waitlist POST route, which runs admin_add_to_waitlist. On success the
   * caller should invalidate groupsKeys.byProduct(productId).
   */
  async addToWaitlist(
    productId: string,
    body: AdminAddToWaitlistBody,
  ): Promise<AdminAddToWaitlistResponse> {
    const response = await fetch(`/api/admin/products/${productId}/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to add to the waitlist (${response.status})`,
        ),
      );
    }
    return parseJsonResponse(response, adminAddToWaitlistResponse);
  }

  /**
   * Promotes a waitlist entry to a seat, placing it in `toGroupId` (null = the
   * unassigned inbox). On a product that sells seats by session `sessionDate`
   * names the date the seat is booked onto — the entry's own or another — and
   * the seat goes in the product's one group. Calls the waitlist entry's PATCH
   * route with `promote`, which runs promote_from_waitlist — no seat-count
   * gate, a deliberate admin override (see the route). On success the caller
   * should invalidate groupsKeys.byProduct(productId) so the chip moves from
   * the waitlist into its new home and the seat-count bar updates.
   */
  async promoteFromWaitlist(
    productId: string,
    waitlistEntryId: string,
    toGroupId: string | null,
    sessionDate?: string,
  ): Promise<void> {
    const body: WaitlistEntryActionBody = {
      action: "promote",
      groupId: toGroupId,
      sessionDate,
    };
    const response = await fetch(
      `/api/admin/products/${productId}/waitlist/${waitlistEntryId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to promote gamer (${response.status})`,
        ),
      );
    }
  }

  /**
   * Moves a place in one date's line to the back of another date's, on a
   * product that sells seats by session. Calls the waitlist entry's PATCH route
   * with `move`, which runs admin_move_waitlist_entry. On success the caller
   * should invalidate groupsKeys.byProduct(productId).
   */
  async moveWaitlistEntry(
    productId: string,
    waitlistEntryId: string,
    sessionDate: string,
  ): Promise<void> {
    const body: WaitlistEntryActionBody = { action: "move", sessionDate };
    const response = await fetch(
      `/api/admin/products/${productId}/waitlist/${waitlistEntryId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to move the place in line (${response.status})`,
        ),
      );
    }
  }

  /**
   * Demotes a seat to the BACK of the waitlist: the seat and its placement end,
   * and a waitlist entry is filed. On a product that sells seats by session
   * `sessionDate` names the date whose line the gamer joins; elsewhere it is
   * omitted. Calls the seat's PATCH route, which runs demote_to_waitlist. On
   * success the caller should invalidate groupsKeys.byProduct(productId).
   */
  async demoteToWaitlist(
    productId: string,
    seatId: string,
    sessionDate?: string,
  ): Promise<void> {
    const body: SeatActionBody = { action: "demote", sessionDate };
    const response = await fetch(
      `/api/admin/products/${productId}/seats/${seatId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to move gamer to waitlist (${response.status})`,
        ),
      );
    }
  }

  /**
   * Admin un-enrollment: ends a seat — the inverse of addParticipantToProduct.
   * Hits the seat's DELETE route, which calls admin_remove_seat, ending the
   * seat with cause 'admin_removed'. No refund is issued (see the route). On
   * success the caller should invalidate groupsKeys.byProduct(productId) so the
   * chip leaves the panel.
   */
  async removeSeat(productId: string, seatId: string): Promise<void> {
    const response = await fetch(
      `/api/admin/products/${productId}/seats/${seatId}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to remove gamer (${response.status})`,
        ),
      );
    }
  }

  /**
   * Moves a booking on a product selling seats by session to another of its
   * dates: the seat's date route calls admin_move_dated_seat, which ends the
   * old date's seat and starts one on the new date in the same enrollment,
   * placed in the product's one group, as every dated seat is. No seat cap and no booking horizon: an admin
   * overrides both. On success the caller should invalidate
   * groupsKeys.byProduct(productId), under which the sessions board sits.
   */
  async moveDatedSeat(
    productId: string,
    seatId: string,
    sessionDate: string,
  ): Promise<void> {
    const body: MoveDatedSeatBody = { sessionDate };
    const response = await fetch(
      `/api/admin/products/${productId}/seats/${seatId}/date`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to move the booking (${response.status})`,
        ),
      );
    }
  }

  /**
   * Takes a waitlist entry out of the line: the entry's DELETE route calls
   * admin_remove_waitlist_entry, which deletes it. On success the caller should
   * invalidate groupsKeys.byProduct(productId) so the chip leaves the panel.
   */
  async removeWaitlistEntry(
    productId: string,
    waitlistEntryId: string,
  ): Promise<void> {
    const response = await fetch(
      `/api/admin/products/${productId}/waitlist/${waitlistEntryId}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      throw new Error(
        await readErrorMessage(
          response,
          `Failed to remove gamer (${response.status})`,
        ),
      );
    }
  }
}
