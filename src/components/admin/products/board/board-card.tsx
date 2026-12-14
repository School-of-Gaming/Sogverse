"use client";

import {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { useDndMonitor, useDraggable } from "@dnd-kit/core";
import { Mail, MoreHorizontal, User } from "lucide-react";
import { useTranslations } from "next-intl";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Identicon } from "@/components/ui/identicon";
import { GameUsernameRow } from "@/components/game-account";
import { PausedMark } from "@/components/member-flair";
import { ROLE_BADGE_STYLES, ROLE_LABEL_KEYS } from "@/lib/constants/roles";
import { computeAge } from "@/lib/gamer-age-eligibility";
import { cn } from "@/lib/cn";
import { gamerBirthOf } from "@/lib/gamer-birth";
import { useTimezone } from "@/providers";
import type { GenderType } from "@/types";
import type { BoardCardData } from "./board-data";
import { BoardMenuContext, BoardMenuPanel, boardMenuRows } from "./board-menu";

// `satisfies` keeps the record exhaustive over GenderType while the values
// keep their literal types, so t(GENDER_KEY[gender]) typechecks unasserted.
const GENDER_KEY = {
  boy: "genderBoy",
  girl: "genderGirl",
  non_binary: "genderNonBinary",
} as const satisfies Record<GenderType, string>;

// The card's purely visual pieces, memoized: dnd-kit re-renders the card on
// every pointer move, but the identicon and the text don't need to reconcile.
// Their props are the card's fields spread flat, so the comparison holds
// however the adapter built the card object. Three pieces rather than one,
// because the `⋯` sits between them on the name line and is not visual only.

const CardAvatar = memo(function CardAvatar({ personId }: { personId: string }) {
  return (
    <Avatar className="h-7 w-7">
      <Identicon id={personId} size={28} />
    </Avatar>
  );
});

const CardName = memo(function CardName({
  firstName,
  adult,
}: {
  firstName: string;
  adult: boolean;
}) {
  const c = useTranslations("common");
  return (
    // A div, not a p: Badge renders a div, and a block element inside a p is
    // invalid HTML — the browser closes the p early and hydration fails on the
    // mismatch.
    <div className="flex min-w-0 flex-1 items-center gap-1.5 leading-tight">
      <span className="truncate">{firstName}</span>
      {adult && (
        /* Read off the shared role constants, the same badge the picker and
           the admin user list draw for a customer profile. An admin dragging
           cards between lanes needs "this one is a grown-up" to be the same
           shape everywhere they meet it. */
        <Badge
          variant="outline"
          className={cn(
            ROLE_BADGE_STYLES.customer,
            "shrink-0 px-1 py-0 text-[9px] font-normal leading-tight",
          )}
        >
          {c(ROLE_LABEL_KEYS.customer)}
        </Badge>
      )}
    </div>
  );
});

/**
 * A paused seat's mark, on a line of its own under everything else: an adult
 * and a child can both be paused, so it sits outside the two variants' lines.
 */
const CardPause = memo(function CardPause({
  paused,
  firstSessionBackAt,
  overdue,
}: {
  paused: boolean;
  firstSessionBackAt: string | null;
  overdue: boolean;
}) {
  if (!paused) return null;
  return (
    <div className="mt-1 flex min-w-0">
      <PausedMark
        paused
        firstSessionBackAt={firstSessionBackAt}
        overdue={overdue}
      />
    </div>
  );
});

type LinesProps = Omit<
  BoardCardData,
  "id" | "personId" | "firstName" | "paused" | "firstSessionBackAt" | "pauseOverdue"
>;

const CardLines = memo(function CardLines({
  birthYear,
  birthMonth,
  gender,
  parentFirstName,
  parentLastName,
  gamePlatform,
  gameUsername,
  gameExternalId,
  gameAvatarUrl,
  email,
}: LinesProps) {
  const t = useTranslations("admin.products.board.card");
  const timeZone = useTimezone();

  // An adult carries none of the three child-shaped facts — no gamer profile,
  // no linked game account — so the card simply does not draw those lines.
  // Three empty rows would read as a card that failed to load, and reserving
  // their height would leave a hole beside content that can never sit next to
  // it. What takes their place is the one thing the child variant has no room
  // for and no need of: the address, because there is no parent to name.
  if (email !== null) {
    return (
      <p
        className="flex items-center gap-1 text-[10px] leading-tight text-muted-foreground"
        aria-label={t("participantEmail", { email })}
      >
        <Mail className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate">{email}</span>
      </p>
    );
  }

  const detailParts: string[] = [];
  const birth = gamerBirthOf(birthYear, birthMonth);
  if (birth) {
    detailParts.push(t("age", { age: computeAge(birth, timeZone) }));
  }
  if (gender) {
    detailParts.push(t(GENDER_KEY[gender]));
  }
  const detail = detailParts.join(" / ");

  const parentName = [parentFirstName, parentLastName].filter(Boolean).join(" ");

  return (
    <>
      {detail && (
        <p className="text-[10px] leading-tight text-muted-foreground">{detail}</p>
      )}
      {parentName && (
        <p
          className="flex items-center gap-1 text-[10px] leading-tight text-muted-foreground"
          aria-label={t("parent", { name: parentName })}
        >
          <User className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{parentName}</span>
        </p>
      )}
      {/* No platform, no row — the same call the adult variant above makes. A
          product about Programming or Esports is about no single account a
          child holds, so there is nothing to draw and nothing that could later
          appear in that slot; a reserved empty line beside content that can
          never sit next to it would read as a card that failed to load. The
          card is simply shorter. */}
      {gamePlatform !== null && (
        <GameUsernameRow
          platform={gamePlatform}
          username={gameUsername}
          externalId={gameExternalId}
          // Three meanings, and the adapter picked one: omitted lets a
          // Minecraft row derive the face from the name, a string is the
          // Roblox render the adapter's one batched lookup resolved, and
          // null is the placeholder — what an unverified handle, an
          // in-flight batch and a fixture all pass.
          avatarUrl={gameAvatarUrl}
          // The compact figure. The card is a stack of four short lines in a
          // 16rem rail, and the whole body was taller than the other three put
          // together — the face carries the same identity at roughly the height
          // of the text beside it. Square on both platforms, so the card's
          // geometry is identical whichever one the product is about.
          figure="head"
          // A picture butting straight against the parent's name reads as
          // cramped. The gap is the call site's, not the row's: only this card
          // and the admin user page want it, so the component stays unpadded and
          // every other surface keeps its tight rhythm.
          className="mt-2"
        />
      )}
    </>
  );
});

/**
 * One person on the board: a card dragged by its body, with a `⋯` at the end
 * of its name line that opens the card's menu.
 *
 * **Why it is drawn this way — the owner's design for admin surfaces.** An
 * admin surface assumes a desktop and a mouse. A draggable card says it is
 * draggable through the cursor — the grab hand over its body, the closed hand
 * on the lifted copy — so it carries no handle icon. An action menu has no such
 * signal, so it has to be visible: an always-shown `⋯`. That was learned from
 * experience: when this card's menu opened only from a click on the card, it
 * was forgotten within months. The rule is SOG-UI's (`packages/sog-ui/CLAUDE.md`,
 * Interaction).
 *
 * **The body drags and the `⋯` does not.** dnd-kit's pointer listener is on
 * the whole card, and the `⋯` — with the panel it opens — stops its own
 * `pointerdown` before it gets there, so a press on either never starts a drag
 * however far the pointer then travels. A press on the body becomes a drag only
 * past the board's five pixels; short of that it is a click, and opens the same
 * menu the `⋯` does. Once a drag has started, dnd-kit swallows the click that
 * ends it, and the drag's start closes any open menu.
 *
 * **The `⋯` is the card's one tab stop, and the menu is the keyboard's way to
 * the card's actions.** The body takes no focus: two stops per card would
 * double a fifty-card board. Enter, Space or ArrowDown on the `⋯` opens the
 * menu on its first row, ArrowUp on its last, and Escape closes it with focus
 * back on the `⋯`. Its hit area is its 24×24 px fill — a mouse target, so
 * without the thumb-sized bleed the family card menu's trigger carries.
 *
 * **The `⋯` sits at the end of the name line, not in a column of its own**, so
 * the lines under the name — the game username above all — run the full width
 * of the text, and a long handle never wraps to make room for it. The panel
 * hangs from the `⋯` with its right edge on the `⋯`'s, as the family card
 * menu's does.
 *
 * Which rows the menu holds is the adapter's decision, handed down through
 * `BoardMenuContext`. A card with no context — the lifted copy, or a board
 * without a menu — draws no `⋯`; a busy card keeps it, disabled with the drag.
 */
export function BoardCard({
  card,
  busy,
}: {
  card: BoardCardData;
  /** A write for this card is saving — greyed out, undraggable and without a menu until it settles. */
  busy: boolean;
}) {
  const {
    id,
    personId,
    firstName,
    paused,
    firstSessionBackAt,
    pauseOverdue,
    ...lines
  } = card;
  const t = useTranslations("admin.products.board.menu");
  // No `attributes`: they would make the body a focusable button, and the `⋯`
  // is the card's one tab stop.
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `card-${id}`,
    data: { cardId: id, firstName },
    disabled: busy,
  });

  const menu = useContext(BoardMenuContext);
  const items = busy ? null : (menu?.itemsFor(id) ?? null);
  const hasMenu = items !== null && items.length > 0;

  const [open, setOpen] = useState(false);
  const menuOpen = open && hasMenu;
  const cardRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Which end to land focus on when the menu is opened from the keyboard — the
  // panel is not in the DOM until that open renders, so the intent waits here
  // for the effect below. A pointer open focuses nothing: a focused row wears
  // a filled ground, and a menu opened by a click would show a row selected.
  const focusOnOpenRef = useRef<"first" | "last" | null>(null);

  // A drag starting from this card closes its menu: the panel would otherwise
  // hang from a card that is being carried somewhere else.
  const monitor = useMemo(() => ({ onDragStart: () => setOpen(false) }), []);
  useDndMonitor(monitor);

  // Listeners only while the panel is open, as the session card menu does:
  // a board holds fifty cards, and at most one menu is ever open.
  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: globalThis.MouseEvent) {
      const target = event.target;
      if (
        cardRef.current !== null &&
        target instanceof Node &&
        cardRef.current.contains(target)
      ) {
        return;
      }
      setOpen(false);
    }
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const want = focusOnOpenRef.current;
    focusOnOpenRef.current = null;
    if (want === null) return;
    const rows = boardMenuRows(panelRef.current);
    if (rows.length === 0) return;
    (want === "first" ? rows[0] : rows[rows.length - 1]).focus();
  }, [menuOpen]);

  const setCardRef = (node: HTMLDivElement | null) => {
    cardRef.current = node;
    setNodeRef(node);
  };

  const handleBodyClick = (event: MouseEvent<HTMLDivElement>) => {
    // A click inside the `⋯` or its panel is theirs: the trigger toggles the
    // menu itself, and a row closes it on its own way out.
    const target = event.target;
    if (target instanceof Node && anchorRef.current?.contains(target)) return;
    setOpen((was) => !was);
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!hasMenu) return;
    const { key } = event;
    if (key === "Enter" || key === " " || key === "ArrowDown") {
      event.preventDefault();
      focusOnOpenRef.current = "first";
      setOpen(true);
    } else if (key === "ArrowUp") {
      event.preventDefault();
      focusOnOpenRef.current = "last";
      setOpen(true);
    }
  };

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key } = event;
    if (key === "Tab") {
      // Tabbing out of a menu closes it, so a panel is never left painted over
      // a board the keyboard has already left.
      setOpen(false);
      return;
    }
    if (
      key !== "ArrowDown" &&
      key !== "ArrowUp" &&
      key !== "Home" &&
      key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const rows = boardMenuRows(panelRef.current);
    if (rows.length === 0) return;
    if (key === "Home") return rows[0].focus();
    if (key === "End") return rows[rows.length - 1].focus();
    const active = document.activeElement;
    const current = active instanceof HTMLElement ? rows.indexOf(active) : -1;
    const step = key === "ArrowDown" ? 1 : -1;
    const next = (((current + step) % rows.length) + rows.length) % rows.length;
    rows[next].focus();
  };

  return (
    <div
      ref={setCardRef}
      {...listeners}
      // A pointer convenience: the `⋯` is the control a keyboard and a screen
      // reader reach, so the body carries no role of its own.
      onClick={hasMenu ? handleBodyClick : undefined}
      className={cn(
        "flex items-center gap-2 rounded-lg border border-border bg-lifted px-2.5 py-2 text-xs font-medium text-foreground transition-colors",
        // `py-2` rather than `py-1.5`: the card carries a picture, and the
        // extra 2px a side is what keeps the stack from touching its own border.
        // Shared drag-cursor class (globals.css): grab on hover. The grabbing
        // cursor while dragging comes from the DragOverlay's `drag-ghost`.
        busy ? "cursor-progress opacity-50" : "drag-handle",
        isDragging && "opacity-50",
      )}
    >
      <CardAvatar personId={personId} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <CardName firstName={firstName} adult={lines.email !== null} />
          {menu !== null && (
            <div
              ref={anchorRef}
              // The panel hangs from here. The negative margins take the 24px
              // fill back out of the name's 15px line, so the line is the same
              // height with or without it, and tuck it into the card's padding.
              className="relative -my-[4.5px] -mr-1 shrink-0"
              // Never a drag: dnd-kit's listener is on the card around this,
              // and a press that does not reach it cannot start one — on the
              // `⋯` or on a row of the panel it opened.
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button
                ref={triggerRef}
                type="button"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={t("label", { name: firstName })}
                // `aria-disabled` rather than `disabled`: a row's flow hands
                // focus back here and the card then goes busy while it saves,
                // and a disabled button would drop that focus on the floor.
                aria-disabled={!hasMenu || undefined}
                onClick={() => {
                  if (hasMenu) setOpen((was) => !was);
                }}
                onKeyDown={handleTriggerKeyDown}
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-act",
                  hasMenu && "hover:bg-hover hover:text-foreground",
                  menuOpen && "bg-hover text-foreground",
                )}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              </button>
              {menuOpen && (
                <BoardMenuPanel
                  ref={panelRef}
                  personId={personId}
                  firstName={firstName}
                  items={items}
                  onKeyDown={handlePanelKeyDown}
                  onNavigate={() => setOpen(false)}
                  onSelect={(itemId) => {
                    setOpen(false);
                    // Focus goes back to the `⋯` before the row's flow opens,
                    // so the dialog or sheet it opens hands focus back here
                    // when it closes, rather than to a row that has unmounted.
                    triggerRef.current?.focus();
                    menu.onSelect(id, itemId, firstName);
                  }}
                />
              )}
            </div>
          )}
        </div>
        <CardLines {...lines} />
        {/* Last on the card, after every line it already draws, so a card
            that is paused is only longer and nothing above it moves. */}
        <CardPause
          paused={paused}
          firstSessionBackAt={firstSessionBackAt}
          overdue={pauseOverdue}
        />
      </div>
    </div>
  );
}
