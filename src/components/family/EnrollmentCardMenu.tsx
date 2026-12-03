"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal } from "lucide-react";
import { cn } from "@/lib/cn";

/** One row of an enrolment card's overflow menu. */
export interface EnrollmentCardMenuItem {
  /** The row's words, already translated — and its React key, being unique. */
  label: string;
  onSelect: () => void;
}

/**
 * The `⋯` in an enrolment card's top row, and the panel it opens.
 *
 * The session card's menu (`SessionCardMenu`) to the class — the panel's
 * ground, border and shadow, the row's fills, Escape handing focus back to the
 * trigger, the arrow keys, the outside-click listener that exists only while the
 * panel is open, focus returning from whatever a row opened — with two
 * differences the enrolment card forces.
 *
 * **The panel is portalled to `<body>`.** The card clips its own overflow, so a
 * panel hanging inside it would be cut off at the card's edge. Out there it is
 * placed from the trigger's own box on open and on resize, and it sits above
 * the card's stretched link by construction, since it is no longer inside the
 * card at all.
 *
 * **The trigger sits in a 20px row and is 44px tall.** The box is only the tap
 * area: it bleeds out of the row by negative margins, so the row is the same
 * height with or without it, and the visible 24px fill is an inner span pinned
 * to the same place whichever way the box bleeds. Mostly upward into the card's
 * padding (14px up, 10px down) — or, on a card wearing the payment badge over
 * its corner, almost all downward (2px up, 22px down), so the tap area starts
 * below the badge rather than under it.
 */
export function EnrollmentCardMenu({
  label,
  items,
  clearsCornerBadge,
  flowOpen = false,
}: {
  /** The trigger's and the panel's accessible name, already translated. */
  label: string;
  items: readonly EnrollmentCardMenuItem[];
  /** The card wears the payment badge over its corner — see above. */
  clearsCornerBadge: boolean;
  /**
   * Whether an overlay one of the rows opened is currently up. On its way back
   * down, focus returns to the `⋯` this menu drew.
   */
  flowOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(
    null,
  );

  const triggerRef = useRef<HTMLButtonElement>(null);
  /** The visible fill, which the panel hangs from rather than the tap area. */
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /**
   * Which end to land focus on when the menu is opened *by an arrow key* — the
   * panel is not in the DOM until it has been placed, so the intent is parked
   * here and spent by the effect below.
   */
  const focusOnOpenRef = useRef<"first" | "last" | null>(null);

  /**
   * Measured in the handler that opens the menu, so the panel is placed on the
   * same render that shows it.
   */
  function openMenu() {
    if (anchorRef.current !== null) {
      setPosition(panelPositionFor(anchorRef.current));
    }
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      // Two refs rather than one wrapper: the panel is portalled, so it is not
      // inside the trigger's DOM subtree.
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    }
    // The card reflows with the viewport, so the panel follows it.
    function place() {
      if (anchorRef.current !== null) {
        setPosition(panelPositionFor(anchorRef.current));
      }
    }
    window.addEventListener("resize", place);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /**
   * Whether a flow this menu opened has been up since focus was last handed
   * back — so the effect below fires on the way *down* only.
   */
  const flowWasOpenRef = useRef(false);
  useEffect(() => {
    if (flowOpen) {
      flowWasOpenRef.current = true;
      return;
    }
    if (!flowWasOpenRef.current) return;
    flowWasOpenRef.current = false;
    const trigger = triggerRef.current;
    // A cancel that ended the seat takes the menu off the card, and then there
    // is nothing to hand focus back to.
    if (trigger !== null && trigger.isConnected) trigger.focus();
  }, [flowOpen]);

  const placed = open && position !== null;
  useEffect(() => {
    if (!placed) return;
    const want = focusOnOpenRef.current;
    focusOnOpenRef.current = null;
    if (want === null) return;
    const rows = menuRows(panelRef.current);
    if (rows.length === 0) return;
    (want === "first" ? rows[0] : rows[rows.length - 1]).focus();
  }, [placed]);

  if (items.length === 0) return null;

  /**
   * Arrow-key movement across the rows. On the wrapper, which React still
   * reaches from the portalled panel, so ArrowDown from the closed trigger
   * opens the menu the way every other menu behaves.
   */
  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") {
      return;
    }
    event.preventDefault();
    if (!open) {
      if (key === "Home" || key === "End") return;
      focusOnOpenRef.current = key === "ArrowDown" ? "first" : "last";
      openMenu();
      return;
    }
    const rows = menuRows(panelRef.current);
    if (rows.length === 0) return;
    if (key === "Home") {
      rows[0].focus();
      return;
    }
    if (key === "End") {
      rows[rows.length - 1].focus();
      return;
    }
    const active = document.activeElement;
    const current = active instanceof HTMLElement ? rows.indexOf(active) : -1;
    const step = key === "ArrowDown" ? 1 : -1;
    const from = current === -1 ? (step === 1 ? -1 : 0) : current;
    const next = (((from + step) % rows.length) + rows.length) % rows.length;
    rows[next].focus();
  }

  return (
    // `z-10` lifts the trigger above the card's stretched link, the same lift
    // every other control on the card takes.
    <div className="relative z-10" onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => (open ? setOpen(false) : openMenu())}
        className={cn(
          "group/trigger -mr-2.5 flex h-11 w-11 items-start justify-center text-muted-foreground focus-visible:outline-none",
          // Both bleed the 44px box back to the row's 20px, and both put the
          // fill 2px above the row's top edge, centred on it.
          clearsCornerBadge ? "-mb-5.5 -mt-0.5" : "-mb-2.5 -mt-3.5 pt-3",
        )}
      >
        <span
          ref={anchorRef}
          className={cn(
            "flex h-6 w-6 items-center justify-center rounded-md transition-colors",
            "group-hover/trigger:bg-hover group-hover/trigger:text-foreground group-focus-visible/trigger:ring-2 group-focus-visible/trigger:ring-act",
            open && "bg-hover text-foreground",
          )}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </span>
      </button>

      {placed &&
        createPortal(
          <div
            ref={panelRef}
            role="menu"
            aria-label={label}
            style={{ top: position.top, left: position.left }}
            // The session card menu's panel, to the class, hung from the
            // fill's right edge.
            className="absolute z-50 w-56 -translate-x-full overflow-hidden rounded-md border border-border bg-card py-1 text-left shadow-lg"
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                data-enrollment-card-menu-item=""
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-hover hover:text-foreground focus:bg-lifted focus:text-foreground focus:outline-none"
              >
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * Where the panel hangs, in document coordinates: 4px under the fill, with its
 * right edge on the fill's.
 */
function panelPositionFor(anchor: HTMLElement): { top: number; left: number } {
  const rect = anchor.getBoundingClientRect();
  return {
    top: rect.bottom + window.scrollY + 4,
    left: rect.right + window.scrollX,
  };
}

/** The rows the arrow keys may land on, in DOM order. */
function menuRows(panel: HTMLElement | null): HTMLElement[] {
  if (panel === null) return [];
  return [
    ...panel.querySelectorAll<HTMLElement>("[data-enrollment-card-menu-item]"),
  ];
}
