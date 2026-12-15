"use client";

import { useMemo } from "react";
import {
  useQuery,
  useMutation,
  useQueryClient,
  keepPreviousData,
} from "@tanstack/react-query";
import { getClient } from "@/lib/supabase/client";
import {
  GamerService,
  type ChildAddedConversion,
  type GamerProfileEdit,
  type GamerUpdate,
} from "./gamers.service";
import { minecraftKeys } from "@/services/minecraft/minecraft.queries";
import { robloxKeys } from "@/services/roblox/roblox.queries";
import { familyKeys } from "@/services/family/family.queries";
import { userKeys } from "@/services/users/users.queries";
import type { CreateGamerInput, GamerProfile } from "@/types";
import type { GamerBirthMonthYear } from "@/lib/gamer-birth";

export const gamerKeys = {
  all: ["gamers"] as const,
  myGamers: () => [...gamerKeys.all, "my-gamers"] as const,
  myParents: () => [...gamerKeys.all, "my-parents"] as const,
  linkedGamers: (parentId: string) =>
    [...gamerKeys.all, "linked", parentId] as const,
  linkedParents: (gamerId: string) =>
    [...gamerKeys.all, "linked-parents", gamerId] as const,
  links: (parentId: string) => [...gamerKeys.all, "links", parentId] as const,
  gamerProfile: (gamerId: string) =>
    [...gamerKeys.all, "gamer-profile", gamerId] as const,
  // Keyed on the ids asked about, sorted so the same set of children asked
  // about in a different order is one cache entry rather than a second fetch of
  // identical rows.
  births: (userIds: readonly string[]) =>
    [...gamerKeys.all, "births", [...userIds].sort().join(",")] as const,
};

// Defaults to enabled so dashboard call sites (which are already gated to
// signed-in customers by the proxy) can call it with no argument. Public
// surfaces must pass `enabled: isCustomer` — the underlying RPC is
// granted only to `authenticated`, so calling it logged-out throws a 401.
export function useMyGamers({ enabled = true }: { enabled?: boolean } = {}) {
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useQuery({
    queryKey: gamerKeys.myGamers(),
    queryFn: () => service.getMyGamers(),
    enabled,
  });
}

export function useMyParents() {
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useQuery({
    queryKey: gamerKeys.myParents(),
    queryFn: () => service.getMyParents(),
  });
}

export function useLinkedGamers(parentId: string) {
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useQuery({
    queryKey: gamerKeys.linkedGamers(parentId),
    queryFn: () => service.getLinkedGamers(parentId),
    enabled: !!parentId,
  });
}

export function useLinkedParents(gamerId: string) {
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useQuery({
    queryKey: gamerKeys.linkedParents(gamerId),
    queryFn: () => service.getLinkedParents(gamerId),
    enabled: !!gamerId,
  });
}

export function useCreateGamer() {
  const queryClient = useQueryClient();
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useMutation({
    mutationFn: ({
      parentId,
      input,
      conversion,
    }: {
      parentId: string;
      input: CreateGamerInput;
      conversion: ChildAddedConversion;
    }) => service.createGamerAccount(parentId, input, conversion),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gamerKeys.myGamers() });
      queryClient.invalidateQueries({ queryKey: familyKeys.list() });
    },
  });
}

export function useUpdateGamer() {
  const queryClient = useQueryClient();
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useMutation({
    mutationFn: ({
      gamerId,
      updates,
    }: {
      gamerId: string;
      updates: GamerUpdate;
    }) => service.updateGamer(gamerId, updates),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: gamerKeys.myGamers() });
      queryClient.invalidateQueries({
        queryKey: gamerKeys.gamerProfile(variables.gamerId),
      });
      queryClient.invalidateQueries({ queryKey: minecraftKeys.all });
      // The stored rows only — never the Roblox root, which would drag every
      // mounted avatar lookup into a refetch against a per-IP rate limit.
      queryClient.invalidateQueries({ queryKey: robloxKeys.accounts() });
      // The family list carries each child's sign-in mode, and an edit here is
      // one of the two things that can change it (the other is creation, which
      // already invalidates this key). The switcher reads that mode to decide
      // whether a sibling is reachable at all, so a stale one is a tile that
      // offers a credential the account no longer has.
      queryClient.invalidateQueries({ queryKey: familyKeys.list() });
    },
  });
}

/**
 * Re-send the verification mail to a child who signs in with a real address.
 *
 * No cache to invalidate — nothing about the parent's view changes until the
 * child clicks the link — so this exists as a hook purely so the button gets the
 * same pending/error handling every other write on the page has.
 */
export function useSendGamerVerificationEmail() {
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useMutation({
    mutationFn: (gamerId: string) =>
      service.sendGamerVerificationEmail(gamerId),
  });
}

/**
 * The birth year and month of each named child, keyed by id, for a surface
 * rendering a whole roster at once.
 *
 * The sign-in hook above in every respect that matters — bounded by the ids the
 * caller is already holding, a `Map` because every caller looks a child up by
 * id, memoised so a re-render hands the same identity down, and read under the
 * caller's own RLS so a parent gets their own children and nobody else's.
 *
 * **`isPending` is the load-bearing part here, and it means "has never
 * resolved" rather than "is not resolved right now".** The enrolment panel
 * decides from this whether a picker row is selectable at all, so a birth
 * landing after first paint would flip a row from enabled to disabled under a
 * parent who may already have clicked it — a change on data's own schedule,
 * which the layout rules forbid. The detail page holds its skeleton on this
 * the same way it holds it on the roster itself.
 *
 * **Which is exactly why the key changing must not re-open that wait.** The
 * cache key is the id list, and the id list grows the moment a parent adds a
 * child through the enrolment panel's own dialog — so without
 * `placeholderData` the new key would be pending, the page would return to its
 * skeleton, and the panel would unmount with every ticked box and the new
 * child's preselection in it. `keepPreviousData` holds the previous map across
 * the re-key instead: the child who has just arrived carries no birth for
 * one round trip (no age pill, blocked by nothing) and gains one when the read
 * lands. That late arrival is a change inside the row the parent themselves
 * just created, by the action they just took, which is what the layout rule
 * permits — and the alternative is losing their work outright.
 *
 * `userIds` is optional for the same reason it is on the sign-in hook: absent
 * (or empty) is "nothing to ask about yet", which answers with an empty map,
 * fires no query, and is pending for exactly as long as that takes — nothing.
 * A caller must read that as *nothing known yet*, never as *no children here*.
 *
 * **`failureCount` rather than `isError`**, for the caller that has to decide
 * whether to keep waiting: `isError` only turns over once the last retry is
 * spent, so a caller gating a skeleton on it would hold the page through the
 * whole retry window. The first failed attempt is enough to know this read is
 * not going to answer in time.
 */
export function useGamerBirths(userIds?: readonly string[]) {
  const supabase = getClient();
  const service = new GamerService(supabase);

  const ids = useMemo(() => userIds ?? [], [userIds]);

  const { data, isPending, isError, failureCount } = useQuery({
    queryKey: gamerKeys.births(ids),
    queryFn: () => service.getGamerBirths(ids),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
  });

  const map = useMemo(
    () =>
      new Map<string, GamerBirthMonthYear>(
        (data ?? []).map((row) => [
          row.user_id,
          { year: row.birth_year, month: row.birth_month },
        ]),
      ),
    [data],
  );

  // A disabled query stays `pending` forever; nothing is in flight, so nothing
  // is pending.
  const pending = ids.length > 0 && isPending;

  return useMemo(
    () => ({ map, isPending: pending, isError, failureCount }),
    [map, pending, isError, failureCount],
  );
}

/**
 * `initialData` is for a server component that has already read the row and is
 * handing it down: the island paints complete on its first frame with nothing
 * arriving late enough to move anything.
 */
export function useGamerProfile(
  gamerId: string,
  { initialData }: { initialData?: GamerProfile } = {},
) {
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useQuery({
    queryKey: gamerKeys.gamerProfile(gamerId),
    queryFn: () => service.getGamerProfile(gamerId),
    enabled: !!gamerId,
    initialData,
  });
}

/**
 * An admin correcting a gamer's name, birth year and month and gender.
 *
 * The write returns both stored rows, so each cache is *set* from its row before
 * being invalidated: the admin page's name heading and its age line read their
 * values back from these keys, and seeding them means the saved state is on
 * screen in the same tick the save resolves rather than a refetch later. The
 * invalidates that follow are what keep any other mounted reader honest.
 *
 * The people lists are marked stale too, because a name is what a person is
 * listed and found by; nothing holding one is mounted on the page this runs
 * from, so that costs a stale mark rather than a refetch.
 *
 * Scope stops there on purpose. Age and name also appear on the group and
 * roster surfaces, but those read them through their own RPC-backed keys on
 * pages this admin is not looking at; dragging them into a refetch from here
 * would cost every one of those queries for a value nobody is reading.
 */
export function useUpdateGamerProfile() {
  const queryClient = useQueryClient();
  const supabase = getClient();
  const service = new GamerService(supabase);

  return useMutation({
    mutationFn: ({
      gamerId,
      edit,
    }: {
      gamerId: string;
      edit: GamerProfileEdit;
    }) => service.updateGamerProfile(gamerId, edit),
    onSuccess: ({ gamerProfile, account }, { gamerId }) => {
      queryClient.setQueryData(gamerKeys.gamerProfile(gamerId), gamerProfile);
      queryClient.setQueryData(userKeys.detail(gamerId), account);
      queryClient.invalidateQueries({
        queryKey: gamerKeys.gamerProfile(gamerId),
      });
      queryClient.invalidateQueries({ queryKey: userKeys.detail(gamerId) });
      queryClient.invalidateQueries({ queryKey: userKeys.lists() });
    },
  });
}

