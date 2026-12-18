import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { sessionSeatCounts } from "@/services/groups/groups.contracts";
import { groupsKeys } from "@/services/groups/groups.queries";
import { useSessionDateRows } from "@/components/public/products/use-session-date-rows";

const getSessionSeatCounts = vi.fn();
vi.mock("@/services/groups/groups.service", () => ({
  GroupsService: class {
    getSessionSeatCounts = getSessionSeatCounts;
  },
}));

const PRODUCT_ID = "8c0f3a51-2d6e-4b7a-9e15-3f4c2a1b6d70";

/** The rows as the read answers them, through the contract the service parses with. */
const ROWS = sessionSeatCounts.parse(
  ["2026-01-12", "2026-01-19"].map((date) => ({
    session_date: date,
    starts_at: `${date}T14:00:00+00:00`,
    ends_at: `${date}T15:30:00+00:00`,
    held_count: 1,
    waitlist_count: 0,
    cancelled: false,
  })),
);

function setup() {
  // Retries off, so a failed attempt settles at once; the latch reads the
  // failure count, which the first failed attempt raises either way.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useSessionDateRows(PRODUCT_ID, true), {
    wrapper,
  });
  return { client, ...hook };
}

beforeEach(() => {
  getSessionSeatCounts.mockReset();
});

describe("the bookable dates the detail page reads", () => {
  it("keeps the dates on screen when a refetch after a successful read fails", async () => {
    getSessionSeatCounts.mockResolvedValueOnce(ROWS);
    const { client, result } = setup();
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.rows).toBe(ROWS);

    // A refetch — window focus, a seat change, a booking — that fails.
    getSessionSeatCounts.mockRejectedValueOnce(new Error("network blip"));
    await act(() =>
      client
        .refetchQueries({ queryKey: groupsKeys.sessions(PRODUCT_ID) })
        .catch(() => undefined),
    );
    await waitFor(() =>
      expect(
        client.getQueryState(groupsKeys.sessions(PRODUCT_ID))?.status,
      ).toBe("error"),
    );

    expect(result.current.rows).toBe(ROWS);
    expect(result.current.pending).toBe(false);
  });

  it("shows no dates for the mount when the first read fails, even once a retry succeeds", async () => {
    getSessionSeatCounts.mockRejectedValueOnce(new Error("down"));
    const { client, result } = setup();
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.rows).toEqual([]);

    // A later read that answers does not insert the list under the reader.
    getSessionSeatCounts.mockResolvedValueOnce(ROWS);
    await act(() =>
      client.refetchQueries({ queryKey: groupsKeys.sessions(PRODUCT_ID) }),
    );
    await waitFor(() =>
      expect(
        client.getQueryState(groupsKeys.sessions(PRODUCT_ID))?.status,
      ).toBe("success"),
    );
    expect(result.current.rows).toEqual([]);
  });
});
