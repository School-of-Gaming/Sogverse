import type { GameAccountExternalId } from "@/components/game-account";
import type { GamePlatform } from "@/lib/constants/game-platforms";
import type { GenderType } from "@/types";

/**
 * The board's data: the shapes an adapter fills to draw a board, and the reader
 * for the payload a card carries while it is dragged.
 *
 * A board is lanes of cards, every card a person. Which lanes exist, what a
 * drop on one means and what a card's menu offers are the adapter's; the board
 * owns how a card looks, how it is dragged and how its menu opens.
 */

/**
 * The game identity a card draws, resolved by the adapter. Flat rather than an
 * object the card destructures, because the card's content is memoized against
 * dnd-kit re-rendering the wrapper on every pointer move, and a freshly built
 * object would defeat that comparison on every frame of a drag.
 *
 * `gameAvatarUrl` carries the row's three-meaning `avatarUrl` unchanged:
 * `undefined` lets the platform derive one from the name (which is what a
 * Minecraft row wants and the only platform that can), and an explicit `null`
 * is the drawn placeholder.
 */
export interface BoardCardIdentity {
  /** `null` for a topic about no single game account — the card draws no row. */
  gamePlatform: GamePlatform | null;
  gameUsername: string | null;
  gameExternalId: GameAccountExternalId | null;
  gameAvatarUrl: string | null | undefined;
}

/** One card on the board: the person it is about, as the adapter read them. */
export interface BoardCardData extends BoardCardIdentity {
  /**
   * What the card is, in the adapter's terms — the id a drop, the menu and the
   * overlay lookup are handed back. Unique on the board.
   */
  id: string;
  /** The person's profile id: their identicon, and their admin user page. */
  personId: string;
  firstName: string;
  /** The child's birth year and month; null together on an adult. */
  birthYear: number | null;
  birthMonth: number | null;
  gender: GenderType | null;
  parentFirstName: string | null;
  parentLastName: string | null;
  /**
   * The person's own address, on an adult only — and the card's whole
   * discriminator: non-null means a grown-up holds this place themselves, so
   * the card draws the address where a child's card names the parent.
   */
  email: string | null;
  /**
   * Paused now, with the first session they can join again (null when none
   * can be named), and whether the payment to restart has failed. A card for
   * someone holding no club seat — a waitlist entry, a booked session — is
   * never paused.
   */
  paused: boolean;
  firstSessionBackAt: string | null;
  pauseOverdue: boolean;
}

/** A card as a drop hands it to the adapter: which one, and whose name. */
export interface BoardDroppedCard {
  id: string;
  name: string;
}

/**
 * Reads the payload a card attaches to its drag. dnd-kit's `data.current` is
 * an untyped record, so the fields are checked for real; an unknown shape is
 * null and the drop does nothing — a drag must never throw.
 */
export function readCardDragData(value: unknown): BoardDroppedCard | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("cardId" in value) || typeof value.cardId !== "string") {
    return null;
  }
  if (!("firstName" in value) || typeof value.firstName !== "string") {
    return null;
  }
  return { id: value.cardId, name: value.firstName };
}

/**
 * What a drop zone registers with dnd-kit: the adapter's payload, and — on a
 * zone that takes no drop right now — `refuses: true` beside it.
 *
 * **A zone that refuses stays registered rather than being `disabled`.** A
 * disabled droppable leaves dnd-kit's list, and a drop over it then lands on
 * whatever zone surrounds it: a card dropped on a lane's refusing waitlist
 * would be read as a drop on the lane. Registered and marked, the refusing
 * zone is still what the pointer is over, and the board drops nothing there.
 */
export function boardDropData(
  drop: Record<string, unknown>,
  refuses: boolean,
): Record<string, unknown> {
  return refuses ? { ...drop, refuses: true } : drop;
}

/** Whether a zone's registered data says it takes no drop right now. */
export function dropRefused(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "refuses" in value &&
    value.refuses === true
  );
}

/** One action row of a card's menu, already in the reader's words. */
export interface BoardMenuItem {
  /** The adapter's name for the action, handed back when the row is pressed. */
  id: string;
  label: string;
  /**
   * Why the row cannot be pressed, said in the row itself; null when it can.
   * A disabled row stays in the list and in the focus order, so the reason is
   * read where the admin reached for the action.
   */
  disabledNote: string | null;
}

/**
 * The menu a card's `⋯` opens, as does a press on the card that does not
 * become a drag. Every menu
 * leads with a link to the person's admin user page, drawn by the board; these
 * are the action rows below it.
 */
export interface BoardMenu {
  /** The card's action rows, or null for a card that opens no menu. */
  itemsFor: (cardId: string) => readonly BoardMenuItem[] | null;
  onSelect: (cardId: string, itemId: string, name: string) => void;
}
