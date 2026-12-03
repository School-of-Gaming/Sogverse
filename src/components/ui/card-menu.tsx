"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal } from "lucide-react";
import { LockGlyph } from "@/components/ui/locked-control";
import { cn } from "@/lib/cn";

interface CardMenuRow {
  /** React key, and what a test names the row by. */
  key: string;
  /** The row's words, already translated. */
  label: string;
}

/**
 * One row of a card's overflow menu: an action, or a disabled row.
 *
 * - **An action** runs `onSelect`. A **locked** one is an action this reader
 *   may not take: it wears the padlock, its hint is said to a screen reader
 *   after the label, and `onSelect` opens the explanation rather than the flow
 *   — the caller owns both halves; the menu only draws it.
 * - **A disabled row** has nothing to do and says why in its own label
 *   ("Already cancelled"): it is muted, has no hover fill, is announced as
 *   unavailable, and choosing it only closes the menu.
 */
export type CardMenuItem =
  | (CardMenuRow & {
      onSelect: () => void;
      locked?: { hint: string };
      disabled?: never;
    })
  | (CardMenuRow & { disabled: true; onSelect?: never; locked?: never });

/**
 * How the trigger sits in the row that holds it. Whichever it is, the tap area
 * is 44×44 CSS px — the thumb target the rest of the app is moving towards —
 * with the extra size pulled back out of the row by negative margins, so the
 * row is the same size with or without it.
 */
export type CardMenuTrigger =
  /**
   * A header's trailing cluster, beside buttons of its own height: the whole
   * 44px box is the visible fill, bleeding 6px above and below.
   */
  | "cluster"
  /**
   * A 20px line of small text: the visible fill is a 24px square sitting 2px
   * above the line's top edge, and the tap area bleeds mostly upward into the
   * card's padding (14px up, 10px down).
   */
  | "line"
  /**
   * The same line on a card wearing a badge over its top corner: the fill is
   * where `"line"` puts it, and the tap area bleeds almost all downward (2px up,
   * 22px down), so it starts below the badge rather than under it.
   */
  | "lineUnderCornerBadge";

/**
 * The `⋯` on a card, and the panel of actions it opens. The *items* are the
 * caller's; the trigger, the panel, the keyboard and the geometry live here
 * once, so every card's menu reads and behaves the same.
 *
 * **There is no dropdown primitive in the kit**, so this follows the account
 * menu's idiom (`src/components/layout/CLAUDE.md`): an absolutely-positioned
 * `role="menu"` panel, Escape closing it with focus handed back to the trigger,
 * and arrow keys moving across the rows. The panel and the rows take that
 * menu's classes to the character, so the menus in this app cannot drift apart.
 *
 * **The outside-click listener is attached only while the panel is open, and
 * that is the one place this departs from the account menu.** There is one
 * account menu per document and there are as many of these as there are cards
 * in a feed — fifty is ordinary — so the shared `useClickOutside`, which holds
 * a document listener for the whole life of its caller, would put fifty
 * always-live mousedown handlers on a page where at most one menu is ever open.
 *
 * **Focus comes back from whatever a row opened.** The row that opened a dialog
 * or a sheet went with the panel, so without this the close lands focus on
 * `<body>` and the next Tab restarts at the top of the page. The caller says
 * when its flow is up, because only the caller knows — the menu is long closed
 * by then.
 *
 * **No row carries a destructive tint, and that is the account menu's rule
 * rather than an omission**: sign-out is styled like every other row there,
 * because the only thing that colour marks in a panel is the line saying
 * something went wrong.
 *
 * **A mouse open focuses nothing.** The row's focus treatment is a filled
 * ground, so auto-focusing on every open painted a permanently-selected row —
 * and doubled it the moment the pointer landed. Focus on open belongs to the
 * keyboard.
 *
 * Renders nothing at all when it is handed no items: an empty panel is a
 * promise the surface cannot keep.
 */
export function CardMenu({
  label,
  items,
  flowOpen = false,
  trigger = "cluster",
  portal = false,
  aboveStretchedLink = false,
}: {
  /** The trigger's and the panel's accessible name, already translated. */
  label: string;
  items: readonly CardMenuItem[];
  /**
   * Whether an overlay one of the rows opened is currently up. On its way back
   * down, focus returns to the `⋯` this menu drew.
   */
  flowOpen?: boolean;
  trigger?: CardMenuTrigger;
  /**
   * Hang the panel from `<body>` rather than inside the card, for a card that
   * clips its own overflow and would cut the panel off at its edge. Out there
   * it is placed from the visible fill's box on open and on resize, and it sits
   * above anything on the card by construction.
   */
  portal?: boolean;
  /**
   * The card is a stretched link: lift the trigger above it, the lift every
   * other control on such a card takes, so a tap on the `⋯` is the menu's.
   */
  aboveStretchedLink?: boolean;
}) {
  const [open, setOpen] = useState(false);
  /** Where a portalled panel hangs, measured when it opens. */
  const [position, setPosition] = useState<{ top: number; left: number } | null>(
    null,
  );

  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  /**
   * The visible fill, when it is smaller than the tap area — a portalled panel
   * hangs from it rather than from the tap area.
   */
  const fillRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /**
   * Which end to land focus on when the menu is opened *by an arrow key* — the
   * panel is not in the DOM until that open renders (and, portalled, until it
   * has been placed), so the intent is parked here and spent by the effect
   * below.
   */
  const focusOnOpenRef = useRef<"first" | "last" | null>(null);

  /**
   * A portalled panel is measured in the handler that opens it, so it is
   * placed on the same render that shows it.
   */
  function openMenu() {
    if (portal) {
      const at = panelPositionFor(fillRef.current ?? triggerRef.current);
      if (at !== null) setPosition(at);
    }
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      // The panel is checked on its own as well, because a portalled one is
      // not inside the wrapper's DOM subtree.
      if (wrapperRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      // Escape hands focus back to what opened the menu; without this it lands
      // on <body> and the next Tab restarts at the top of the page.
      triggerRef.current?.focus();
    }
    // The card reflows with the viewport, so a portalled panel follows it.
    function onResize() {
      const at = panelPositionFor(fillRef.current ?? triggerRef.current);
      if (at !== null) setPosition(at);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    if (portal) window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
      if (portal) window.removeEventListener("resize", onResize);
    };
  }, [open, portal]);

  /**
   * Whether a flow this menu opened has been up since the last time focus was
   * handed back — so the effect below fires on the way *down* only, and a card
   * that simply renders with nothing open never steals focus.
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
    // A successful write can take the whole control off the card — the row's
    // action is no longer offered — and then there is nothing to hand focus
    // back to.
    if (trigger !== null && trigger.isConnected) trigger.focus();
  }, [flowOpen]);

  const shown = open && (!portal || position !== null);
  useEffect(() => {
    if (!shown) return;
    const want = focusOnOpenRef.current;
    focusOnOpenRef.current = null;
    if (want === null) return;
    const rows = menuRows(panelRef.current);
    if (rows.length === 0) return;
    (want === "first" ? rows[0] : rows[rows.length - 1]).focus();
  }, [shown]);

  if (items.length === 0) return null;

  /**
   * Arrow-key movement across the rows, which is what `role="menu"` promises a
   * screen-reader user. On the wrapper rather than the panel — React still
   * reaches it from a portalled panel — so ArrowDown from the closed trigger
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
    // From outside the list (the trigger), ArrowDown enters at the top and
    // ArrowUp at the bottom.
    const from = current === -1 ? (step === 1 ? -1 : 0) : current;
    const next = (((from + step) % rows.length) + rows.length) % rows.length;
    rows[next].focus();
  }

  const panel = (
    <div
      ref={panelRef}
      role="menu"
      aria-label={label}
      style={
        portal && position !== null
          ? { top: position.top, left: position.left }
          : undefined
      }
      // The account menu's panel, to the class: same width, radius, border,
      // ground, shadow and 4px of vertical padding. The clip is its
      // `overflow-y-auto` in the form a short panel can take — without it a
      // row's square fill paints over the panel's own rounded corners. Inline
      // it hangs 4px under the trigger with its right edge on the trigger's;
      // portalled, the same, measured from the visible fill.
      className={cn(
        "absolute z-50 w-56 overflow-hidden rounded-md border border-border bg-card py-1 text-left shadow-lg",
        portal ? "-translate-x-full" : "right-0 mt-1",
      )}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          data-card-menu-item=""
          // `aria-disabled` rather than `disabled`: the row stays reachable by
          // the arrow keys, as a menu's unavailable items are, and is announced
          // as unavailable rather than skipped.
          aria-disabled={item.disabled}
          onClick={() => {
            setOpen(false);
            // The row goes with the panel, so focus is handed to the trigger
            // first: a row that opens nothing leaves the reader on the `⋯`
            // rather than on `<body>`, and a flow a row opens moves it on
            // from there.
            triggerRef.current?.focus();
            item.onSelect?.();
          }}
          // The account menu's row, to the class — the fill tokens, the focus
          // ground, the padding and the text size all come from there. A
          // disabled row keeps the focus ground, so a keyboard reader still
          // sees where they are, and drops the hover fill that offers a click.
          className={cn(
            "flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors focus:bg-lifted focus:outline-none",
            item.disabled
              ? "cursor-default text-muted-foreground"
              : "hover:bg-hover hover:text-foreground focus:text-foreground",
          )}
        >
          {item.label}
          {item.locked !== undefined && (
            <LockGlyph className="ml-auto text-muted-foreground" />
          )}
          {item.locked !== undefined && (
            <span className="sr-only">
              {" "}
              {item.locked.hint}
            </span>
          )}
        </button>
      ))}
    </div>
  );

  return (
    <div
      ref={wrapperRef}
      className={cn("relative", aboveStretchedLink && "z-10")}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => (open ? setOpen(false) : openMenu())}
        className={
          trigger === "cluster"
            ? cn(
                "-my-1.5 -mr-2.5 flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors",
                "hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-act",
                open && "bg-hover text-foreground",
              )
            : cn(
                "group/trigger -mr-2.5 flex h-11 w-11 items-start justify-center text-muted-foreground focus-visible:outline-none",
                // Both bleed the 44px box back to the line's 20px, and both put
                // the fill 2px above the line's top edge, centred on it.
                trigger === "lineUnderCornerBadge"
                  ? "-mb-5.5 -mt-0.5"
                  : "-mb-2.5 -mt-3.5 pt-3",
              )
        }
      >
        {trigger === "cluster" ? (
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        ) : (
          <span
            ref={fillRef}
            className={cn(
              "flex h-6 w-6 items-center justify-center rounded-md transition-colors",
              "group-hover/trigger:bg-hover group-hover/trigger:text-foreground group-focus-visible/trigger:ring-2 group-focus-visible/trigger:ring-act",
              open && "bg-hover text-foreground",
            )}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </span>
        )}
      </button>

      {shown && (portal ? createPortal(panel, document.body) : panel)}
    </div>
  );
}

/**
 * Where a portalled panel hangs, in document coordinates: 4px under the
 * visible fill, with its right edge on the fill's. Takes the refs' nullable
 * values as React types them, and has nothing to say without an element.
 */
function panelPositionFor(
  anchor: HTMLElement | null,
): { top: number; left: number } | null {
  if (anchor === null) return null;
  const rect = anchor.getBoundingClientRect();
  return {
    top: rect.bottom + window.scrollY + 4,
    left: rect.right + window.scrollX,
  };
}

/** The rows the arrow keys may land on, in DOM order. */
function menuRows(panel: HTMLElement | null): HTMLElement[] {
  if (panel === null) return [];
  return [...panel.querySelectorAll<HTMLElement>("[data-card-menu-item]")];
}
