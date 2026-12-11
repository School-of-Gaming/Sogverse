"use client";

import { createContext, forwardRef, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/cn";
import { ROUTES } from "@/lib/constants/routes";
import type { BoardMenu, BoardMenuItem } from "./board-data";

/**
 * The board's menu, handed to every card on it.
 *
 * A context rather than props, because the cards are drawn by the adapter's
 * lanes, none of which has any business with the menu, and threading two
 * callbacks through each of them would make all of them re-render on every
 * change to either. The drag overlay's card is handed `null`, so the lifted
 * copy of a card draws no `⋯` and opens no menu.
 */
export const BoardMenuContext = createContext<BoardMenu | null>(null);

/**
 * The panel of one card's menu. It hangs 4px under the card's `⋯` with its
 * right edge on the `⋯`'s, as the family card menu's panel does, and absolutely,
 * so opening it moves nothing on the board.
 *
 * It is drawn inside the card, beside the `⋯`, so it sets back what the card
 * sets for its own text — the weight, and the grab cursor the body wears.
 *
 * **The first row is a link to the person's admin user page, drawn here rather
 * than handed in by the adapter.** It is not an action on the card and nothing
 * about the card decides it — every card is a person with a page — so it is a
 * real anchor (Ctrl- or middle-click opens a new tab) rather than a press the
 * panel routes through `onSelect`. A separator sets it apart from the actions
 * below, the account menu's divider.
 *
 * **Disabled rows stay in the list and stay focusable**, with the reason under
 * the label: a row the action cannot apply to is shown with its reason rather
 * than left out, and a row the arrow keys skipped would be a reason a keyboard
 * user never hears. `aria-disabled` rather than `disabled` is what keeps it in
 * the focus order.
 *
 * Its geometry and its rows are the account menu's and the session card
 * menu's (`src/components/layout/CLAUDE.md`), to the class, so the menus in
 * this app read as one control.
 */
export const BoardMenuPanel = forwardRef<
  HTMLDivElement,
  {
    /** The person's profile id — whoever the card is about. */
    personId: string;
    firstName: string;
    items: readonly BoardMenuItem[];
    onSelect: (itemId: string) => void;
    /** The user page link was followed; the menu closes behind it. */
    onNavigate: () => void;
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  }
>(function BoardMenuPanel(
  { personId, firstName, items, onSelect, onNavigate, onKeyDown },
  ref,
) {
  const t = useTranslations("admin.products.board.menu");

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={t("label", { name: firstName })}
      onKeyDown={onKeyDown}
      className="absolute right-0 top-full z-50 mt-1 w-64 cursor-default overflow-hidden rounded-md border border-border bg-card py-1 text-left font-normal shadow-lg"
    >
      <Link
        href={ROUTES.admin.user(personId)}
        role="menuitem"
        data-board-menu-item=""
        onClick={onNavigate}
        className="flex w-full px-3 py-2 text-left text-sm transition-colors hover:bg-hover hover:text-foreground focus:bg-lifted focus:text-foreground focus:outline-none"
      >
        {t("goToUser", { name: firstName })}
      </Link>
      <div role="separator" className="my-1 h-px bg-border" />
      {items.map((item) => {
        const disabled = item.disabledNote !== null;
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            data-board-menu-item=""
            aria-disabled={disabled || undefined}
            onClick={() => {
              if (!disabled) onSelect(item.id);
            }}
            className={cn(
              "flex w-full flex-col items-start px-3 py-2 text-left text-sm transition-colors focus:bg-lifted focus:text-foreground focus:outline-none",
              disabled
                ? "cursor-default text-muted-foreground"
                : "hover:bg-hover hover:text-foreground",
            )}
          >
            {item.label}
            {/* The space keeps the label and the reason two words apart in
                the row's accessible name; the column layout collapses it. */}
            {item.disabledNote !== null && " "}
            {item.disabledNote !== null && (
              <span className="mt-0.5 text-xs text-muted-foreground">
                {item.disabledNote}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
});

/** The rows the arrow keys may land on, in DOM order. */
export function boardMenuRows(panel: HTMLElement | null): HTMLElement[] {
  if (panel === null) return [];
  return [...panel.querySelectorAll<HTMLElement>("[data-board-menu-item]")];
}
