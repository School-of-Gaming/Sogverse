import { describe, it, expect, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  groupsKeys,
  useCreateGroup,
  useRenameGroup,
} from "@/services/groups/groups.queries";
import type { ProductGroupsSnapshot, ProductGroupWithDetails } from "@/types";

/**
 * The optimistic patches that can change what a group card is called: adding
 * a group and renaming one. Each card reads its label off its own row's name
 * and fallback ordinal, so the patch has to predict the ordinal the database
 * will compute — otherwise a product's lone unnamed group would show no letter
 * until the settle refetch, beside a new card that already had one.
 */

// The writes never settle inside a case, so what is asserted is the patched
// cache and nothing the refetch would replace.
vi.mock("@/services/groups/groups.service", () => ({
  GroupsService: class {
    createGroup = () => new Promise(() => {});
    renameGroup = () => new Promise(() => {});
  },
}));

const PRODUCT = "product-1";

function group(
  id: string,
  name: string | null,
  fallbackOrdinal: number | null,
): ProductGroupWithDetails {
  return {
    id,
    name,
    fallback_ordinal: fallbackOrdinal,
    created_at: "2026-01-01T00:00:00Z",
    gedus: [],
    trainees: [],
    members: [],
  };
}

function setUp(groups: ProductGroupWithDetails[]) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const snapshot: ProductGroupsSnapshot = {
    product_id: PRODUCT,
    groups,
    unassigned: [],
    waitlist: [],
  };
  queryClient.setQueryData(groupsKeys.byProduct(PRODUCT), snapshot);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const ordinals = () =>
    queryClient
      .getQueryData<ProductGroupsSnapshot>(groupsKeys.byProduct(PRODUCT))
      ?.groups.map((g) => [g.name, g.fallback_ordinal]);
  return { wrapper, ordinals };
}

describe("adding a group, optimistically", () => {
  it("letters a lone unnamed group as A and the new one as B", async () => {
    const { wrapper, ordinals } = setUp([group("g1", null, null)]);
    const { result } = renderHook(() => useCreateGroup(PRODUCT), { wrapper });

    act(() => result.current.mutate());

    await waitFor(() =>
      expect(ordinals()).toEqual([
        [null, 1],
        [null, 2],
      ]),
    );
  });

  it("letters the new group by its place after named ones", async () => {
    const { wrapper, ordinals } = setUp([
      group("g1", "Ryhmä A", null),
      group("g2", "Ryhmä B", null),
    ]);
    const { result } = renderHook(() => useCreateGroup(PRODUCT), { wrapper });

    act(() => result.current.mutate());

    await waitFor(() =>
      expect(ordinals()).toEqual([
        ["Ryhmä A", null],
        ["Ryhmä B", null],
        [null, 3],
      ]),
    );
  });

  it("leaves a product's first group, unnamed, without a letter", async () => {
    const { wrapper, ordinals } = setUp([]);
    const { result } = renderHook(() => useCreateGroup(PRODUCT), { wrapper });

    act(() => result.current.mutate());

    await waitFor(() => expect(ordinals()).toEqual([[null, null]]));
  });
});

describe("renaming a group, optimistically", () => {
  it("drops the letter of a group that is named", async () => {
    const { wrapper, ordinals } = setUp([
      group("g1", null, 1),
      group("g2", null, 2),
    ]);
    const { result } = renderHook(() => useRenameGroup(PRODUCT), { wrapper });

    act(() => result.current.mutate({ groupId: "g1", name: "Tiistai" }));

    await waitFor(() =>
      expect(ordinals()).toEqual([
        ["Tiistai", null],
        [null, 2],
      ]),
    );
  });

  it("letters a group whose name is cleared, by its place", async () => {
    const { wrapper, ordinals } = setUp([
      group("g1", "Ryhmä A", null),
      group("g2", "Ryhmä B", null),
    ]);
    const { result } = renderHook(() => useRenameGroup(PRODUCT), { wrapper });

    act(() => result.current.mutate({ groupId: "g2", name: null }));

    await waitFor(() =>
      expect(ordinals()).toEqual([
        ["Ryhmä A", null],
        [null, 2],
      ]),
    );
  });
});
