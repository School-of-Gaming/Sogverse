import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { GroupsPanelView } from "@/components/admin/products/groups/groups-panel-view";
import type { GroupPending } from "@/services/groups/groups.queries";
import type { ProductGroupsSnapshot, ProductGroupWithDetails } from "@/types";

/**
 * What a group card is called, in the three states a group's naming can be in:
 * a name an admin gave it, shown as it is; an unnamed group among several,
 * shown as its letter in a muted style; and a product's only group, unnamed,
 * which shows a muted "Name this group" prompt rather than any name. Also the
 * rename field, which clears the name when it is saved empty.
 *
 * Translations echo their keys and the values handed to them, so a case reads
 * which message a title is and what it was told.
 */
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      `${namespace ? `${namespace}.${key}` : key}${
        values === undefined ? "" : ` ${JSON.stringify(values)}`
      }`;
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DragOverlay: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PointerSensor: function PointerSensor() {},
  useSensor: () => ({}),
  useSensors: () => [],
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  useDraggable: () => ({
    setNodeRef: () => {},
    attributes: {},
    listeners: {},
    transform: null,
    isDragging: false,
  }),
  useDndContext: () => ({ active: null }),
}));

const PANEL = "admin.products.groupsPanel";

const IDS = {
  first: "3f6b2d8e-1a4c-4e7b-9d5f-0c2a8e6b4d13",
  second: "b7e4a1c9-5d2f-4a38-8c6e-2f9d1b7a5e40",
} as const;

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

const NO_PENDING: GroupPending = {
  moves: new Set<string>(),
  removes: new Set<string>(),
  renames: new Set<string>(),
  deletes: new Set<string>(),
  gedus: new Set<string>(),
  trainees: new Set<string>(),
  creating: false,
};

function renderPanel(
  groups: ProductGroupWithDetails[],
  actions: {
    onRenameGroup?: (groupId: string, name: string | null) => void;
    onCreateGroup?: () => void;
  } = {},
) {
  const snapshot: ProductGroupsSnapshot = {
    product_id: "product-1",
    groups,
    unassigned: [],
    waitlist: [],
  };
  render(
    <GroupsPanelView
      snapshot={snapshot}
      isLoading={false}
      pending={NO_PENDING}
      switchingSeatId={null}
      productType="consumer_club"
      billingMode="paid"
      topic="minecraft_java"
      seatCount={null}
      waitlistEnabled={false}
      voiceAvailable={false}
      voiceRoom={{ mode: "sogverse" }}
      voiceIsOpen={false}
      opensDate=""
      opensTime=""
      robloxRenders={undefined}
      actions={{
        onMoveSeat: () => {},
        onPromote: () => {},
        onDemote: () => {},
        onRemoveSeat: () => {},
        onRemoveWaitlistEntry: () => {},
        onRenameGroup: actions.onRenameGroup ?? (() => {}),
        onDeleteGroup: () => {},
        onCreateGroup: actions.onCreateGroup ?? (() => {}),
        onRemoveGedu: () => {},
        onRequestAddGedu: () => {},
        onRequestAddParticipant: () => {},
        onRequestAddTrainee: () => {},
        onRemoveTrainee: () => {},
      }}
    />,
  );
}

const fallback = (letter: string) =>
  `common.groupFallbackName ${JSON.stringify({ letter })}`;

describe("a group card's title", () => {
  it("shows a named group's name as a name", () => {
    renderPanel([group(IDS.first, "Ryhmä A", null)]);

    const title = screen.getByText("Ryhmä A");
    expect(title.classList.contains("text-muted-foreground")).toBe(false);
    expect(
      screen.getByRole("button", {
        name: `${PANEL}.group.editAria ${JSON.stringify({ name: "Ryhmä A" })}`,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: `${PANEL}.group.deleteAria ${JSON.stringify({ name: "Ryhmä A" })}`,
      }),
    ).toBeTruthy();
  });

  it("shows an unnamed group among several as its letter, muted", () => {
    renderPanel([
      group(IDS.first, "Ryhmä A", null),
      group(IDS.second, null, 2),
    ]);

    const title = screen.getByText(fallback("B"));
    expect(title.classList.contains("text-muted-foreground")).toBe(true);
    expect(
      screen.getByRole("button", {
        name: `${PANEL}.group.deleteAria ${JSON.stringify({ name: fallback("B") })}`,
      }),
    ).toBeTruthy();
  });

  it("prompts for a name on a product's only group, unnamed, and names no group", () => {
    renderPanel([group(IDS.first, null, null)]);

    const title = screen.getByText(`${PANEL}.group.namePlaceholder`);
    expect(title.classList.contains("text-muted-foreground")).toBe(true);
    expect(screen.queryByText(/groupFallbackName/)).toBeNull();
    expect(
      screen.getByRole("button", { name: `${PANEL}.group.namePlaceholder` }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: `${PANEL}.group.deleteAriaUnnamed` }),
    ).toBeTruthy();
  });
});

describe("renaming a group", () => {
  function rename(
    groupState: ProductGroupWithDetails,
    editAria: string,
    typed: string,
  ) {
    const onRenameGroup = vi.fn();
    renderPanel([groupState], { onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: editAria }));
    const field = screen.getByPlaceholderText(`${PANEL}.group.namePlaceholder`);
    fireEvent.change(field, { target: { value: typed } });
    fireEvent.click(
      screen.getByRole("button", { name: `${PANEL}.group.saveNameAria` }),
    );
    return onRenameGroup;
  }

  const named = group(IDS.first, "Ryhmä A", null);
  const namedAria = `${PANEL}.group.editAria ${JSON.stringify({ name: "Ryhmä A" })}`;

  it("clears the name when saved empty", () => {
    expect(rename(named, namedAria, "")).toHaveBeenCalledWith(IDS.first, null);
  });

  it("clears the name when saved as only whitespace", () => {
    expect(rename(named, namedAria, "   ")).toHaveBeenCalledWith(IDS.first, null);
  });

  it("names an unnamed group with the trimmed text", () => {
    expect(
      rename(
        group(IDS.first, null, null),
        `${PANEL}.group.namePlaceholder`,
        "  Tiistai  ",
      ),
    ).toHaveBeenCalledWith(IDS.first, "Tiistai");
  });

  it("writes nothing when an unnamed group is saved still empty", () => {
    expect(
      rename(group(IDS.first, null, null), `${PANEL}.group.namePlaceholder`, " "),
    ).not.toHaveBeenCalled();
  });
});

describe("adding a group", () => {
  it("asks for a group with no name", () => {
    const onCreateGroup = vi.fn();
    renderPanel([group(IDS.first, "Ryhmä A", null)], { onCreateGroup });
    fireEvent.click(screen.getByRole("button", { name: `${PANEL}.addGroup` }));
    expect(onCreateGroup).toHaveBeenCalledTimes(1);
  });
});
