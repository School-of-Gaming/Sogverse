"use client";

import {
  keepPreviousData,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { getClient } from "@/lib/supabase/client";
import { adminDashboardKeys } from "@/services/admin-dashboard/admin-dashboard.keys";
import { GroupsService } from "./groups.service";
import type {
  GeduAssignmentRole,
  GroupGeduDetail,
  GroupTraineeDetail,
  ProductGroupsSnapshot,
  ProductGroupWithDetails,
} from "@/types";
import type {
  GroupMemberDetail,
  GroupPanelPerson,
  GroupSeatDetail,
  GroupWaitlistEntryDetail,
} from "./groups.contracts";
import type {
  AdminAddToWaitlistBody,
  AdminEnrollParticipantBody,
} from "@/services/enrollments/enrollments.contracts";

export const groupsKeys = {
  all: ["groups"] as const,
  byProduct: (productId: string) =>
    [...groupsKeys.all, "product", productId] as const,
  /**
   * Under the product's snapshot on purpose: every panel action invalidates
   * that key, and a prefix match carries the refetch here, so a seat added,
   * moved or removed is counted on its session without a list of its own.
   */
  sessions: (productId: string, weeksPastHorizon = 0) =>
    [...groupsKeys.byProduct(productId), "sessions", weeksPastHorizon] as const,
  /** Under the product's snapshot, for the same reason as `sessions`. */
  sessionsBoard: (productId: string, weeksPastHorizon = 0) =>
    [...groupsKeys.byProduct(productId), "sessions-board", weeksPastHorizon] as const,
};

export function useProductGroups(productId: string) {
  const supabase = getClient();
  const service = new GroupsService(supabase);

  return useQuery({
    queryKey: groupsKeys.byProduct(productId),
    queryFn: () => service.getProductGroups(productId),
  });
}

/**
 * The bookable dates of a product selling seats by session, with the seats
 * held on each, to the booking horizon or `weeksPastHorizon` weeks further for
 * an admin looking past it. Read only for such a product: `enabled` is the
 * caller's knowledge of its shape. A longer
 * list keeps the shorter one on screen while it loads, so the sessions already
 * offered stay where they are.
 */
export function useSessionSeatCounts(
  productId: string,
  enabled: boolean,
  weeksPastHorizon = 0,
) {
  const service = new GroupsService(getClient());

  return useQuery({
    queryKey: groupsKeys.sessions(productId, weeksPastHorizon),
    queryFn: () => service.getSessionSeatCounts(productId, weeksPastHorizon),
    enabled: enabled && !!productId,
    placeholderData: keepPreviousData,
  });
}

/**
 * The admin's sessions board of a product selling seats by session: each
 * bookable date with its register and its open waitlist. Read only for such a
 * product: `enabled` is the caller's knowledge of its shape.
 */
export function useProductSessionsBoard(
  productId: string,
  enabled: boolean,
  weeksPastHorizon = 0,
) {
  const service = new GroupsService(getClient());

  return useQuery({
    queryKey: groupsKeys.sessionsBoard(productId, weeksPastHorizon),
    queryFn: () => service.getProductSessionsBoard(productId, weeksPastHorizon),
    enabled: enabled && !!productId,
    placeholderData: keepPreviousData,
  });
}

// ─── Per-action auto-save ──────────────────────────────────────────────────
//
// Each panel action persists immediately. The shared shape:
//  - onMutate optimistically patches the cached snapshot for *transform*
//    actions (move/rename/addGedu/create) so the new state shows at once, and
//    snapshots the previous cache for rollback.
//  - onError rolls back (the snap-back is the only error signal — no toast).
//  - onSettled invalidates so the panel reconciles with server truth, which is
//    also how a second admin's concurrent edits land (last-write-wins).
//
// Destructive actions (delete group, remove Gedu) are NOT optimistically
// removed: the element stays visible but greyed/disabled while saving (see the
// pending registry below), then disappears on the settle refetch. That matches
// the "greyed while saving, gone once the DB confirms" model.

/** Distinct namespace so mutation keys don't collide with the query key. */
const groupMutationBase = (productId: string) =>
  [...groupsKeys.byProduct(productId), "mutation"] as const;

/**
 * What every action in this panel invalidates: the product's own snapshot, and
 * the admin dashboard.
 *
 * The dashboard's ops queue is built out of exactly these facts — seats sitting
 * in no group, a group with members and no educator, people queueing while seats
 * stand open, how full a product is — and it is a *separate* cache entry with a
 * sixty-second staleness. Without this, an admin who fixes the thing the
 * dashboard sent them here to fix goes back to a page still telling them to fix
 * it, which is the failure mode that teaches a reader to stop believing the
 * queue. Every action here is uniformly included rather than picked over: each
 * one moves at least one of those facts, and a per-hook judgment is a list that
 * goes stale the first time somebody adds a hook.
 *
 * It is scoped to *admin* mutations deliberately. The dashboard query only ever
 * exists in an admin's own cache, so a customer-side write (joining a waitlist,
 * enrolling) has nothing to invalidate in the browser it happens in — its effect
 * reaches the dashboard through that page's own next read.
 *
 * Exported because one panel action does not live in this file: the club switch
 * moves a seat between two products, so it invalidates the groups **root**
 * rather than one product's key — but it is the same admin action against the
 * same two caches, and a second copy of this pair is how the dashboard starts
 * getting refreshed by some of the panel's writes and not others.
 */
export function invalidateGroupChange(
  queryClient: QueryClient,
  key: QueryKey,
): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: key }),
    queryClient.invalidateQueries({ queryKey: adminDashboardKeys.all }),
  ]).then(() => undefined);
}

// Display order is owned by the server: get_product_groups_with_details orders
// a group's members by placed_at, the unassigned inbox by seat_started_at, the
// waitlist by waitlisted_at, and group Gedus by their assignment time, so the
// most recently arrived item is last. A move starts a placement, a promote a
// seat, a demote a waitlist entry, and a new Gedu gets a fresh assignment row —
// each stamped now, exactly where the optimistic patches below append the item.
// So the optimistic order and the settle-refetch order agree by construction:
// the client just renders the array it's given and appends, with no client-side
// re-sort and no comparing browser vs server clocks (that mismatch was the
// source of the chip-reorder flicker).

type SeatItem = GroupSeatDetail;
type WaitlistItem = GroupWaitlistEntryDetail;

// ─── Optimistic cache patches (pure) ─────────────────────────────────────────

/**
 * The person half of an item, field by field — what a promote or a demote
 * carries across when one kind of item becomes the other.
 */
function personOf(item: GroupPanelPerson): GroupPanelPerson {
  return {
    participant_id: item.participant_id,
    participant_first_name: item.participant_first_name,
    participant_birth_year: item.participant_birth_year,
    participant_birth_month: item.participant_birth_month,
    participant_gender: item.participant_gender,
    participant_minecraft_username: item.participant_minecraft_username,
    participant_minecraft_uuid: item.participant_minecraft_uuid,
    participant_roblox_username: item.participant_roblox_username,
    participant_roblox_user_id: item.participant_roblox_user_id,
    parent_first_name: item.parent_first_name,
    parent_last_name: item.parent_last_name,
    parent_email: item.parent_email,
    participant_email: item.participant_email,
  };
}

/** A seat's destination: a group, or the unassigned inbox when null. */
function withSeatLanded(
  snapshot: ProductGroupsSnapshot,
  seat: SeatItem,
  toGroupId: string | null,
  now: string,
): ProductGroupsSnapshot {
  if (toGroupId === null) {
    return { ...snapshot, unassigned: [...snapshot.unassigned, seat] };
  }
  // The new placement starts now; the note on the (group, member) pair is not
  // drawn by the panel, so the settle refetch is what fills it in.
  const member: GroupMemberDetail = {
    ...seat,
    placed_at: now,
    note: null,
    note_updated_by_first_name: null,
  };
  return {
    ...snapshot,
    groups: snapshot.groups.map((g) =>
      g.id === toGroupId ? { ...g, members: [...g.members, member] } : g,
    ),
  };
}

/** The snapshot without one seat, and the seat taken out (undefined if absent). */
function withoutSeat(
  snapshot: ProductGroupsSnapshot,
  seatId: string,
): { rest: ProductGroupsSnapshot; seat: SeatItem | undefined } {
  let seat: SeatItem | undefined;
  const take = <T extends SeatItem>(list: T[]): T[] =>
    list.filter((item) => {
      if (item.seat_id === seatId) {
        seat = item;
        return false;
      }
      return true;
    });
  const rest: ProductGroupsSnapshot = {
    ...snapshot,
    groups: snapshot.groups.map((g) => ({ ...g, members: take(g.members) })),
    unassigned: take(snapshot.unassigned),
  };
  return { rest, seat };
}

/**
 * The optimistic patches behind every chip drag. Each pulls the item out of
 * where it sits and appends it to its destination.
 *
 * Append-to-end is load-bearing: the server orders each list by a stamp the
 * action writes as "now" (see above), so the item lands last on refetch too —
 * optimistic and settle agree and nothing reorders. Each returns the snapshot
 * untouched if the id isn't found.
 *
 * A promote and a demote turn one kind of item into the other, and the new
 * item's id is minted by the database. Until the settle refetch brings it, the
 * optimistic item carries the id of the item it came from — which is also the
 * id the pending registry greys, so the chip stays greyed and undraggable
 * under the borrowed id, and no action can be taken on it.
 */
function withSeatMoved(
  snapshot: ProductGroupsSnapshot,
  seatId: string,
  toGroupId: string | null,
): ProductGroupsSnapshot {
  const { rest, seat } = withoutSeat(snapshot, seatId);
  if (!seat) return snapshot;
  return withSeatLanded(rest, seat, toGroupId, new Date().toISOString());
}

function withEntryPromoted(
  snapshot: ProductGroupsSnapshot,
  waitlistEntryId: string,
  toGroupId: string | null,
): ProductGroupsSnapshot {
  const entry = snapshot.waitlist.find(
    (w) => w.waitlist_entry_id === waitlistEntryId,
  );
  if (!entry) return snapshot;
  const now = new Date().toISOString();
  const seat: SeatItem = {
    ...personOf(entry),
    seat_id: entry.waitlist_entry_id,
    enrollment_id: entry.waitlist_entry_id,
    seat_started_at: now,
    // A promotion creates no subscription, and it carries the entry's booking
    // onto the seat, so the payment marker travels with it.
    has_live_subscription: false,
    has_payment_marker: entry.has_payment_marker,
    // A seat just started from the line has no pause.
    paused: false,
    first_session_back_at: null,
    pause_overdue: false,
  };
  return withSeatLanded(
    {
      ...snapshot,
      waitlist: snapshot.waitlist.filter((w) => w !== entry),
    },
    seat,
    toGroupId,
    now,
  );
}

function withSeatDemoted(
  snapshot: ProductGroupsSnapshot,
  seatId: string,
): ProductGroupsSnapshot {
  const { rest, seat } = withoutSeat(snapshot, seatId);
  if (!seat) return snapshot;
  // A demote files the ended seat's booking on the entry, so the payment
  // marker travels with it, and a new entry has no offer.
  const entry: WaitlistItem = {
    ...personOf(seat),
    waitlist_entry_id: seat.seat_id,
    // The groups panel demotes a seat with no date: a dated seat's demote is
    // the sessions board's (useDemoteDatedSeat), so this entry waits for none.
    session_date: null,
    waitlisted_at: new Date().toISOString(),
    has_payment_marker: seat.has_payment_marker,
    seat_offer_sent_at: null,
    seat_offer_expiry_notified_at: null,
    seat_offer_deadline: null,
  };
  return { ...rest, waitlist: [...rest.waitlist, entry] };
}

/**
 * The groups with every `fallback_ordinal` predicted as the database's
 * `fallback_ordinal` will compute it, for the two optimistic patches that can
 * change one: an add, which can turn a product's lone unnamed group into one of
 * several, and a rename, which can name or unname a group. Each card then
 * reads its label off its own row the same way before and after the settle
 * refetch.
 *
 * The snapshot's groups are in creation order — the database sends them so,
 * and an optimistic add appends the newest last — so a group's place in the
 * array is its place in that order.
 */
function withFallbackOrdinals(
  groups: ProductGroupWithDetails[],
): ProductGroupWithDetails[] {
  const several = groups.length > 1;
  return groups.map((g, index) => ({
    ...g,
    fallback_ordinal: g.name === null && several ? index + 1 : null,
  }));
}

function withGroupRenamed(
  snapshot: ProductGroupsSnapshot,
  groupId: string,
  name: string | null,
): ProductGroupsSnapshot {
  return {
    ...snapshot,
    groups: withFallbackOrdinals(
      snapshot.groups.map((g) => (g.id === groupId ? { ...g, name } : g)),
    ),
  };
}

function withGeduAdded(
  snapshot: ProductGroupsSnapshot,
  groupId: string,
  gedu: GroupGeduDetail,
): ProductGroupsSnapshot {
  return {
    ...snapshot,
    groups: snapshot.groups.map((g) => {
      if (g.id !== groupId) return g;
      // Already on the pill list: this is a ROLE CHANGE, which the RPC applies
      // as the same add (it ends the current period and starts one in the new
      // role). The old
      // no-op would have left the select showing the value the admin just
      // replaced until the settle refetch landed.
      if (g.gedus.some((existing) => existing.id === gedu.id)) {
        return {
          ...g,
          gedus: g.gedus.map((existing) =>
            existing.id === gedu.id ? { ...existing, role: gedu.role } : existing,
          ),
        };
      }
      return { ...g, gedus: [...g.gedus, gedu] };
    }),
  };
}

function withTraineeAdded(
  snapshot: ProductGroupsSnapshot,
  groupId: string,
  trainee: GroupTraineeDetail,
): ProductGroupsSnapshot {
  return {
    ...snapshot,
    groups: snapshot.groups.map((g) => {
      // Unlike an assignment, a trainee seat has no upsert — the RPC refuses a
      // duplicate — so an id already on the list is left as it is and the
      // refused write rolls the cache back to this same state.
      if (g.id !== groupId || g.trainees.some((t) => t.id === trainee.id)) {
        return g;
      }
      return { ...g, trainees: [...g.trainees, trainee] };
    }),
  };
}

function withGroupAdded(
  snapshot: ProductGroupsSnapshot,
  group: ProductGroupWithDetails,
): ProductGroupsSnapshot {
  return {
    ...snapshot,
    groups: withFallbackOrdinals([...snapshot.groups, group]),
  };
}

// ─── Mutation hooks ──────────────────────────────────────────────────────────

interface MoveVars {
  seatId: string;
  toGroupId: string | null;
}

export function useMoveSeat(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "move"],
    mutationFn: ({ seatId, toGroupId }: MoveVars) =>
      service.moveSeat(productId, seatId, toGroupId),
    onMutate: async ({ seatId, toGroupId }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProductGroupsSnapshot>(key);
      if (previous) {
        queryClient.setQueryData(
          key,
          withSeatMoved(previous, seatId, toGroupId),
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => {
      invalidateGroupChange(queryClient, key);
    },
  });
}

interface RenameVars {
  groupId: string;
  /** Null clears the group's name. */
  name: string | null;
}

export function useRenameGroup(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "rename"],
    mutationFn: ({ groupId, name }: RenameVars) =>
      service.renameGroup(productId, groupId, name),
    onMutate: async ({ groupId, name }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProductGroupsSnapshot>(key);
      if (previous) {
        queryClient.setQueryData(key, withGroupRenamed(previous, groupId, name));
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => {
      invalidateGroupChange(queryClient, key);
    },
  });
}

export function useCreateGroup(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "create"],
    mutationFn: () => service.createGroup(productId),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProductGroupsSnapshot>(key);
      if (previous) {
        // The temp id is throwaway — the settle refetch replaces this card with
        // the persisted row (real id, server-assigned created_at). A new group
        // is unnamed, and last in creation order; its fallback ordinal is set
        // with every other group's as it is added.
        const optimistic: ProductGroupWithDetails = {
          id: `temp-${crypto.randomUUID()}`,
          name: null,
          fallback_ordinal: null,
          created_at: new Date().toISOString(),
          gedus: [],
          trainees: [],
          members: [],
        };
        queryClient.setQueryData(key, withGroupAdded(previous, optimistic));
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => {
      invalidateGroupChange(queryClient, key);
    },
  });
}

interface AddGeduVars {
  groupId: string;
  geduId: string;
  firstName: string;
  email: string | null;
  /**
   * The role to assign in, defaulting to `primary` — what every assignment was
   * before roles existed, and what the add-gedu flow offers first. Passing an
   * existing pill's id with a different role is how a role change is saved: the
   * RPC ends that assignment period and starts one in the new role.
   */
  role?: GeduAssignmentRole;
}

export function useAddGedu(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "addGedu"],
    mutationFn: ({ groupId, geduId, role }: AddGeduVars) =>
      service.addGedu(productId, groupId, geduId, role ?? "primary"),
    onMutate: async ({ groupId, geduId, firstName, email, role }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProductGroupsSnapshot>(key);
      if (previous) {
        queryClient.setQueryData(
          key,
          withGeduAdded(previous, groupId, {
            id: geduId,
            first_name: firstName,
            email,
            role: role ?? "primary",
          }),
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => {
      invalidateGroupChange(queryClient, key);
    },
  });
}

// ─── Destructive-action mutation config (shared) ─────────────────────────────
//
// Delete-group, remove-Gedu and remove-gamer share a shape: no optimistic
// removal — the element greys via the pending registry while saving, then the
// settle refetch drops it. The subtle, easy-to-regress part is WHERE the
// invalidation lives. We await it INSIDE mutationFn (not in onSettled) so the
// mutation stays `pending` — and the element stays greyed — until the snapshot
// without it has actually landed. Invalidating in onSettled flips status to
// success the moment the write resolves, un-greying the element for the frame
// or two before the refetch removes it (a visible grey → ungrey → gone
// flicker). This reasoning lives here once so all three can't drift apart.
function destructiveSettle<TVars>(
  queryClient: QueryClient,
  key: QueryKey,
  run: (vars: TVars) => Promise<void>,
) {
  return {
    mutationFn: async (vars: TVars) => {
      await run(vars);
      await invalidateGroupChange(queryClient, key);
    },
    // Removal failed — the element is still in the snapshot. Reconcile with
    // server truth; it un-greys as the mutation leaves pending.
    onError: () => {
      invalidateGroupChange(queryClient, key);
    },
  };
}

interface RemoveGeduVars {
  groupId: string;
  geduId: string;
}

export function useRemoveGedu(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "removeGedu"],
    ...destructiveSettle(queryClient, key, ({ groupId, geduId }: RemoveGeduVars) =>
      service.removeGedu(productId, groupId, geduId),
    ),
  });
}

interface AddTraineeVars {
  groupId: string;
  geduId: string;
  firstName: string;
  email: string | null;
}

/**
 * Place a gedu on a group as a trainee. The transform shape `useAddGedu` has:
 * the pill appears at once, a refused write rolls it back.
 */
export function useAddTrainee(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "addTrainee"],
    mutationFn: ({ groupId, geduId }: AddTraineeVars) =>
      service.addTrainee(productId, groupId, geduId),
    onMutate: async ({ groupId, geduId, firstName, email }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProductGroupsSnapshot>(key);
      if (previous) {
        queryClient.setQueryData(
          key,
          withTraineeAdded(previous, groupId, {
            id: geduId,
            first_name: firstName,
            email,
          }),
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => {
      invalidateGroupChange(queryClient, key);
    },
  });
}

/** Take a trainee off a group — destructive, so greyed until the refetch drops it. */
export function useRemoveTrainee(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "removeTrainee"],
    ...destructiveSettle(queryClient, key, ({ groupId, geduId }: RemoveGeduVars) =>
      service.removeTrainee(productId, groupId, geduId),
    ),
  });
}

interface DeleteVars {
  groupId: string;
}

export function useDeleteGroup(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "delete"],
    ...destructiveSettle(queryClient, key, ({ groupId }: DeleteVars) =>
      service.deleteGroup(productId, groupId),
    ),
  });
}

/**
 * Admin comp-enrollment mutation — starts a seat for a participant (a child, or
 * an adult on a for-parents product) directly on a product. The seat's group is
 * the enrollment RPC's decision, not this mutation's: a product that charges
 * nothing and has exactly one group places it there, everything else leaves it
 * unplaced. So the invalidated snapshot is also how the caller finds out where
 * the chip went — it may appear in a group column rather than in the Unassigned
 * card. Kept as a plain mutation: it doesn't go through apply_group_changes
 * (enrollment lifecycle, not group structure) and the picker lacks the full
 * seat item to optimistically insert, so it just refetches on success.
 */
export function useAdminAddParticipantToProduct(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());

  return useMutation({
    mutationFn: (body: AdminEnrollParticipantBody) =>
      service.addParticipantToProduct(productId, body),
    onSuccess: () => {
      invalidateGroupChange(queryClient, groupsKeys.byProduct(productId));
    },
  });
}

/**
 * Admin waitlist add — a gamer put in one date's line on a product that sells
 * seats by session. A plain mutation like the comp-enrollment beside it: the
 * picker has no full entry to insert optimistically, so the board refetches.
 */
export function useAdminAddToWaitlist(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());

  return useMutation({
    mutationFn: (body: AdminAddToWaitlistBody) =>
      service.addToWaitlist(productId, body),
    onSuccess: () => {
      invalidateGroupChange(queryClient, groupsKeys.byProduct(productId));
    },
  });
}

/**
 * Admin un-enrollment mutation — ends a seat (inverse of
 * useAdminAddParticipantToProduct). Destructive, so no optimistic removal: the
 * chip greys via the pending registry (`removes`) while in flight and
 * disappears on the settle refetch, matching the delete-group / remove-Gedu
 * model (shared `destructiveSettle` config, which also documents the flicker it
 * avoids). Keyed into groupMutationBase so the pending registry can surface it.
 */
export function useAdminRemoveSeat(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "removeSeat"],
    ...destructiveSettle(queryClient, key, ({ seatId }: { seatId: string }) =>
      service.removeSeat(productId, seatId),
    ),
  });
}

/**
 * Takes a waitlist entry out of the line. The same destructive shape as
 * {@link useAdminRemoveSeat}: greyed while in flight, gone on the refetch.
 */
export function useAdminRemoveWaitlistEntry(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "removeWaitlistEntry"],
    ...destructiveSettle(
      queryClient,
      key,
      ({ waitlistEntryId }: { waitlistEntryId: string }) =>
        service.removeWaitlistEntry(productId, waitlistEntryId),
    ),
  });
}

/**
 * Move a booking on a product selling seats by session to another of its
 * dates — the sessions board's drag of a booked card onto another date.
 *
 * **No optimistic patch.** The move ends one seat and starts another, so the
 * card on the new date is a different seat with an id only the server knows;
 * an invented one would be swapped out under the admin's eye on the refetch.
 * It takes the destructive shape instead: the card greys where it is (the
 * pending registry's `moves`, under the same `move` key as a group move) and
 * the invalidation is awaited inside the mutation, so it stays grey until the
 * board with the card on its new date has landed. The promise rejects with the
 * route's sentence on a refusal, for the board to say why nothing moved.
 */
export function useMoveDatedSeat(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "move"],
    ...destructiveSettle(
      queryClient,
      key,
      ({ seatId, sessionDate }: { seatId: string; sessionDate: string }) =>
        service.moveDatedSeat(productId, seatId, sessionDate),
    ),
  });
}

/**
 * The sessions board's demote: a booked date sent to the back of one date's
 * line. Not optimistic, like the board's move: the card greys where it is and
 * lands in the line when the refetch does, awaited inside the mutation so it
 * never flickers back to its old lane first.
 */
export function useDemoteDatedSeat(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "demote"],
    ...destructiveSettle(
      queryClient,
      key,
      ({ seatId, sessionDate }: { seatId: string; sessionDate: string }) =>
        service.demoteToWaitlist(productId, seatId, sessionDate),
    ),
  });
}

/**
 * The sessions board's move of a place in one date's line to the back of
 * another date's, settled the way the board's other moves are.
 */
export function useMoveWaitlistEntry(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "move"],
    ...destructiveSettle(
      queryClient,
      key,
      ({
        waitlistEntryId,
        sessionDate,
      }: {
        waitlistEntryId: string;
        sessionDate: string;
      }) => service.moveWaitlistEntry(productId, waitlistEntryId, sessionDate),
    ),
  });
}

/**
 * Promote a waitlist entry to a seat in a group or the unassigned inbox. Uses
 * the same optimistic-then-settle shape as useMoveSeat — the chip lands in its
 * destination immediately (append-to-end, matching the server's order) so
 * there's no grey-then-jump and no reconcile flicker as it crosses the
 * waitlist boundary. Rolls back on error; settle refetch is the source of truth.
 */
export function usePromoteFromWaitlist(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "promote"],
    mutationFn: ({
      waitlistEntryId,
      toGroupId,
      sessionDate,
    }: {
      waitlistEntryId: string;
      toGroupId: string | null;
      /** On a product selling seats by session, the date the seat is for. */
      sessionDate?: string;
    }) =>
      service.promoteFromWaitlist(
        productId,
        waitlistEntryId,
        toGroupId,
        sessionDate,
      ),
    onMutate: async ({ waitlistEntryId, toGroupId }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProductGroupsSnapshot>(key);
      if (previous) {
        queryClient.setQueryData(
          key,
          withEntryPromoted(previous, waitlistEntryId, toGroupId),
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => {
      invalidateGroupChange(queryClient, key);
    },
  });
}

/**
 * Offer a waitlisted family the seat that opened.
 *
 * **No optimistic patch, deliberately.** Every other action in this panel moves
 * a chip, and an optimistic patch is what keeps the chip from jumping; this one
 * moves nothing — it stamps a column and sends a mail — so the only thing to
 * show is the stamp itself, and the only honest source of that is the server
 * (the RPC returns the instant it actually wrote, which is what the emailed
 * deadline is signed over). Inventing a client-side "now" here would draw a
 * deadline a minute or two away from the one in the family's inbox.
 *
 * **It greys no chip, and `useGroupPending` deliberately classifies it into
 * nothing.** The key sits under `groupMutationBase` like every other action
 * here, so the registry's filter selects it — but there is no branch for it,
 * because greying a chip is how this panel says "this person is going
 * somewhere" and an invite moves nobody. The in-flight state belongs to the
 * row's own Invite button, which holds itself committed from the click until
 * the control is replaced.
 *
 * Settling through `invalidateGroupChange` so the dashboard's attention queue —
 * which subtracts live offers from a product's open seats — stops nagging
 * about a seat that has just been offered.
 */
export function useSendSeatOffer(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "seatOffer"],
    // The invalidation is awaited INSIDE the mutation rather than left to
    // onSettled, which is `destructiveSettle`'s trick above applied to a
    // different consumer. There it keeps a mutation `pending` so an element
    // stays greyed; here nothing greys and what depends on the timing is the
    // PROMISE this hook hands back. The row's Invite button clears its
    // committed state when that promise settles, so resolving in onSettled —
    // the moment the write returns, before the snapshot carrying the new stamp
    // has landed — would re-enable the button for the frame or two before the
    // control it belongs to is replaced.
    mutationFn: async ({ waitlistEntryId }: { waitlistEntryId: string }) => {
      await service.sendSeatOffer(productId, waitlistEntryId);
      await invalidateGroupChange(queryClient, key);
    },
    // The offer did not go out — reconcile with server truth so the row shows
    // whatever it really has, and let the control come back.
    onError: () => {
      invalidateGroupChange(queryClient, key);
    },
  });
}

/**
 * Demote a seat to the back of the waitlist. Same optimistic-then-settle shape
 * as promote: the chip moves to the end of the waitlist immediately (matching
 * the server's waitlisted_at order), so crossing the boundary doesn't flicker.
 */
export function useDemoteToWaitlist(productId: string) {
  const queryClient = useQueryClient();
  const service = new GroupsService(getClient());
  const key = groupsKeys.byProduct(productId);

  return useMutation({
    mutationKey: [...groupMutationBase(productId), "demote"],
    mutationFn: ({ seatId }: { seatId: string }) =>
      service.demoteToWaitlist(productId, seatId),
    onMutate: async ({ seatId }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProductGroupsSnapshot>(key);
      if (previous) {
        queryClient.setQueryData(key, withSeatDemoted(previous, seatId));
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => {
      invalidateGroupChange(queryClient, key);
    },
  });
}

// ─── Pending registry ────────────────────────────────────────────────────────
//
// Derives which elements have an in-flight mutation from React Query's mutation
// state, keyed by entity id (concurrency-safe — independent actions grey out
// independently). Components grey/disable off this rather than a single
// mutation's `isPending`.

interface PendingVars {
  /** The chip's id: a seat id, or a waitlist entry id. */
  chipId?: string;
  groupId?: string;
  geduId?: string;
}

/**
 * Narrow a mutation's `unknown` variables to the id fields the pending
 * registry reads. Field-by-field checks instead of an assertion: variables
 * that don't carry an id (or aren't an object at all) simply contribute
 * nothing, matching how the registry already treats absent ids.
 */
function toPendingVars(variables: unknown): PendingVars | undefined {
  if (typeof variables !== "object" || variables === null) return undefined;
  const vars: PendingVars = {};
  if ("seatId" in variables && typeof variables.seatId === "string") {
    vars.chipId = variables.seatId;
  }
  if (
    "waitlistEntryId" in variables &&
    typeof variables.waitlistEntryId === "string"
  ) {
    vars.chipId = variables.waitlistEntryId;
  }
  if ("groupId" in variables && typeof variables.groupId === "string") {
    vars.groupId = variables.groupId;
  }
  if ("geduId" in variables && typeof variables.geduId === "string") {
    vars.geduId = variables.geduId;
  }
  return vars;
}

export interface GroupPending {
  /** chip ids (seat or waitlist entry) with an in-flight move, promote or demote */
  moves: Set<string>;
  /** chip ids (seat or waitlist entry) with an in-flight admin removal */
  removes: Set<string>;
  /** group ids with an in-flight rename */
  renames: Set<string>;
  /** group ids with an in-flight delete */
  deletes: Set<string>;
  /** `${groupId}:${geduId}` for an in-flight add/remove Gedu */
  gedus: Set<string>;
  /** `${groupId}:${geduId}` for an in-flight add/remove trainee */
  trainees: Set<string>;
  /** a group create is in flight */
  creating: boolean;
}

export function useGroupPending(productId: string): GroupPending {
  const entries = useMutationState({
    filters: { mutationKey: groupMutationBase(productId), status: "pending" },
    select: (mutation) => {
      const action = mutation.options.mutationKey?.at(-1);
      return {
        action: typeof action === "string" ? action : undefined,
        vars: toPendingVars(mutation.state.variables),
      };
    },
  });

  const moves = new Set<string>();
  const removes = new Set<string>();
  const renames = new Set<string>();
  const deletes = new Set<string>();
  const gedus = new Set<string>();
  const trainees = new Set<string>();
  let creating = false;

  for (const { action, vars } of entries) {
    if (
      (action === "move" || action === "promote" || action === "demote") &&
      vars?.chipId
    ) {
      // Promote/demote grey the chip the same way a move does — it's in flight
      // and shouldn't be re-dragged until the snapshot settles. The optimistic
      // item of a promote or demote borrows this same id (see the patches
      // above), so it is the chip in its new place that greys.
      moves.add(vars.chipId);
    } else if (
      (action === "removeSeat" || action === "removeWaitlistEntry") &&
      vars?.chipId
    ) {
      removes.add(vars.chipId);
    } else if (action === "rename" && vars?.groupId) {
      renames.add(vars.groupId);
    } else if (action === "delete" && vars?.groupId) {
      deletes.add(vars.groupId);
    } else if (
      (action === "addGedu" || action === "removeGedu") &&
      vars?.groupId &&
      vars.geduId
    ) {
      gedus.add(`${vars.groupId}:${vars.geduId}`);
    } else if (
      (action === "addTrainee" || action === "removeTrainee") &&
      vars?.groupId &&
      vars.geduId
    ) {
      trainees.add(`${vars.groupId}:${vars.geduId}`);
    } else if (action === "create") {
      creating = true;
    }
  }

  return { moves, removes, renames, deletes, gedus, trainees, creating };
}
