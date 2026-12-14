import type {
  BoardCardData,
  BoardCardIdentity,
} from "@/components/admin/products/board/board-data";
import {
  isNoChargeBillingMode,
  isSubscriptionShaped,
} from "@/lib/constants/billing";
import type { GamePlatform } from "@/lib/constants/game-platforms";
import type { EffectiveProductStatus } from "@/lib/products/effective-status";
import type { AdminPlaceState } from "@/services/enrollments/enrollments.service";
import type {
  GroupPanelPerson,
  GroupSeatDetail,
} from "@/services/groups/groups.contracts";
import type { RobloxRenderMap } from "@/services/roblox/roblox.contracts";
import { formatInTimeZone } from "date-fns-tz";
import type {
  BillingMode,
  ProductGroupsSnapshot,
  ProductType,
} from "@/types";

/** The pause a seat of the groups panel carries, as its card draws it. */
type SeatPause = Pick<
  GroupSeatDetail,
  "paused" | "first_session_back_at" | "pause_overdue"
>;

/**
 * The Groups panel's pure rules: how a drop payload is read, what a drop
 * resolves to, whether the panel may comp-enroll onto this product, and which
 * game identity — if any — its chips are about.
 *
 * They live outside the panel component so each one can be exercised directly —
 * the interesting cases (a never-paid waitlister promoted onto a subscription-
 * billed club, a subscribed member dragged onto the waitlist, which rows a
 * seat's menu offers) are decisions, not rendering, and a decision that only
 * exists inside a drag handler can't be tested without simulating a pointer.
 *
 * Every chip is one of two things: a SEAT (a group member or an inbox item) or
 * a WAITLIST ENTRY. Its `chipId` is the seat's id or the entry's, and the
 * subject read off the snapshot says which, so every action is handed the id
 * of the kind it acts on.
 */

// ---------------------------------------------------------------------------
// The drop payload reader. A droppable's `data.current` is an untyped record,
// so this narrows it by checking the discriminating fields for real. An unknown
// shape returns null and the drop does nothing — a drag must never throw.
// ---------------------------------------------------------------------------

/**
 * Payload attached by the droppables: group columns and the unassigned card
 * carry `{ toGroupId }` (null = unassigned inbox); the waitlist card carries
 * `{ waitlist: true }`.
 */
export type DropData =
  | { kind: "move"; toGroupId: string | null }
  | { kind: "waitlist" };

export function readDropData(value: unknown): DropData | null {
  if (typeof value !== "object" || value === null) return null;
  if ("waitlist" in value && value.waitlist === true) {
    return { kind: "waitlist" };
  }
  if ("toGroupId" in value) {
    const { toGroupId } = value;
    if (typeof toGroupId === "string" || toGroupId === null) {
      return { kind: "move", toGroupId };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Drop resolution
// ---------------------------------------------------------------------------

/**
 * Why a drop wrote nothing. Both are money problems the panel cannot fix by
 * dragging, so the drop is refused and a dialog explains the manual path.
 */
export type BlockedDropReason =
  /** Seating a never-paid waitlister on a product whose seat needs a sub. */
  | "unpaidPromote"
  /** Demoting a member whose seat is behind a live Stripe subscription. */
  | "liveSubscription";

export type DropOutcome =
  /** Nothing to do: dropped back where it started, or already there. */
  | { kind: "none" }
  | { kind: "move"; seatId: string; toGroupId: string | null }
  | { kind: "promote"; waitlistEntryId: string; toGroupId: string | null }
  | { kind: "demote"; seatId: string }
  | { kind: "blocked"; reason: BlockedDropReason };

/** The dragged chip's own facts, read off the panel's snapshot. */
export type DragSubject =
  | {
      kind: "seat";
      seatId: string;
      /** The group the seat is placed in now, or null for the unassigned inbox. */
      currentGroupId: string | null;
      /**
       * A live Stripe subscription stands behind the seat — carried by the
       * groups snapshot, and the exact condition both `demote_to_waitlist` and
       * `admin_remove_seat` refuse on. "Live" excludes a cancelled row: a
       * dunning-dead subscription bills nothing and must not hold the seat.
       */
      hasLiveSubscription: boolean;
      /**
       * The snapshot row that drew the chip — what the seat menu hands the
       * shell when it asks for the switch sheet, so the sheet is opened on the
       * very row the menu was decided from.
       */
      row: GroupSeatDetail;
    }
  | {
      kind: "waitlistEntry";
      waitlistEntryId: string;
      /**
       * Money once arrived for this family's place (a booking of a paid shape).
       * Demotion files the ended seat's booking on the entry, so a camper who
       * paid and was later demoted still has one and promotes plainly; a family
       * who joined the queue without paying never has one.
       */
      hasPaymentMarker: boolean;
    };

/**
 * Every draggable chip's facts, keyed by chip id, read in one pass over the
 * snapshot the panel already has. Both money questions a drop can ask — the
 * live subscription behind a seat, and whether money ever arrived for a
 * waitlist entry — are fields on the snapshot's items, so a drag is decided
 * from the same document that drew the chip and no second query can disagree
 * with it.
 *
 * A chip that is not in the map cannot be reasoned about, and the panel refuses
 * the drop rather than guessing; every chip it renders comes from this snapshot,
 * so that is a state it should not reach.
 */
export function dragSubjectsFrom(
  snapshot: ProductGroupsSnapshot | undefined,
): Map<string, DragSubject> {
  const subjects = new Map<string, DragSubject>();
  if (!snapshot) return subjects;

  const addSeat = (
    seat: ProductGroupsSnapshot["unassigned"][number],
    currentGroupId: string | null,
  ) => {
    subjects.set(seat.seat_id, {
      kind: "seat",
      seatId: seat.seat_id,
      currentGroupId,
      hasLiveSubscription: seat.has_live_subscription,
      row: seat,
    });
  };

  for (const group of snapshot.groups) {
    for (const member of group.members) addSeat(member, group.id);
  }
  for (const seat of snapshot.unassigned) addSeat(seat, null);
  for (const entry of snapshot.waitlist) {
    subjects.set(entry.waitlist_entry_id, {
      kind: "waitlistEntry",
      waitlistEntryId: entry.waitlist_entry_id,
      hasPaymentMarker: entry.has_payment_marker,
    });
  }

  return subjects;
}

/**
 * What a completed drag should do. Every refusal is decided here rather than at
 * the mutation, so a blocked drop writes nothing at all — the panel shows the
 * dialog and the snapshot is left exactly as it was.
 *
 * The demote refusal keys on the seat's own live subscription, which is the
 * same condition the database refuses on, so the dialog and the RPC always
 * agree. The promote refusal — a never-paid waitlister — keys on the product
 * being subscription-shaped, not on it merely costing money: a one-off paid
 * camp or event is handled out of band and the admin's drag is trusted there.
 * It also asks for the payment marker, because demotion preserves it, so a
 * camper who genuinely paid and was later demoted promotes back plainly rather
 * than being trapped on the queue forever.
 */
export function resolveDrop(
  drop: DropData,
  subject: DragSubject,
  subscriptionShaped: boolean,
): DropOutcome {
  if (subject.kind === "waitlistEntry") {
    if (drop.kind === "waitlist") return { kind: "none" };
    if (subscriptionShaped && !subject.hasPaymentMarker) {
      return { kind: "blocked", reason: "unpaidPromote" };
    }
    return {
      kind: "promote",
      waitlistEntryId: subject.waitlistEntryId,
      toGroupId: drop.toGroupId,
    };
  }

  if (drop.kind === "waitlist") {
    if (subject.hasLiveSubscription) {
      return { kind: "blocked", reason: "liveSubscription" };
    }
    return { kind: "demote", seatId: subject.seatId };
  }
  if (subject.currentGroupId === drop.toGroupId) return { kind: "none" };
  return { kind: "move", seatId: subject.seatId, toGroupId: drop.toGroupId };
}

// ---------------------------------------------------------------------------
// The seat menu
// ---------------------------------------------------------------------------

/**
 * What a seat's menu offers. Three actions, and each one leaves the seat off
 * this product — the menu is the only way a seat does:
 *
 *  - `switchClub` — the paid club switch, for an active seat a live
 *    subscription stands behind.
 *  - `move` — the no-subscription move, for an active seat no live
 *    subscription stands behind, onto any product that is not billed monthly.
 *  - `remove` — the removal confirm.
 */
export type SeatMenuAction = "switchClub" | "move" | "remove";

/**
 * Why a row is drawn disabled. Each is stated in the row itself, so an admin
 * reads the reason where they reached for the action rather than in a refusal
 * after it.
 *
 *  - `subscriptionLive` — removal would leave a live subscription billing for a
 *    seat that no longer exists. The family cancels it in My SOG, and the
 *    seat ends with the subscription.
 */
export type SeatMenuDisabledReason = "subscriptionLive";

export interface SeatMenuItem {
  action: SeatMenuAction;
  /** Null when the row can be pressed. */
  disabledReason: SeatMenuDisabledReason | null;
}

/**
 * The rows of one seat's menu, in the order they are drawn.
 *
 * Read off the same subject a drop is resolved from, so the menu and the drag
 * cannot disagree about a seat. A live subscription is what makes removal
 * impossible and the paid switch possible: removal ends the seat and marks its
 * family_subscriptions row cancelled, so a live subscription would go on
 * billing a family the database says has left — and `admin_remove_seat`
 * refuses exactly this, whatever the product type.
 *
 * A waitlist entry offers removal alone, always pressable: it holds no seat to
 * move, and no subscription stands behind a place in line.
 *
 * The move is offered on every seat with no subscription behind it, whatever
 * the product charges: a paid camp's seat was paid for once, and only the seat
 * moves — a difference in price is the admin's to settle in Stripe.
 */
export function seatMenuItems(subject: DragSubject): SeatMenuItem[] {
  if (subject.kind === "waitlistEntry") {
    return [{ action: "remove", disabledReason: null }];
  }

  if (subject.hasLiveSubscription) {
    return [
      { action: "switchClub", disabledReason: null },
      { action: "remove", disabledReason: "subscriptionLive" },
    ];
  }

  return [
    { action: "move", disabledReason: null },
    { action: "remove", disabledReason: null },
  ];
}

// ---------------------------------------------------------------------------
// The subscription-shaped product
// ---------------------------------------------------------------------------

/**
 * Re-exported, not defined here. The predicate lives in
 * `src/lib/constants/billing.ts` beside `isNoChargeBillingMode`, because it has
 * a SQL twin and a caller outside this panel — the admin club switch — and a
 * rule kept in lockstep with the database belongs with the other one, not in a
 * panel's rule file. Importers may keep reading it from here.
 */
export { isSubscriptionShaped };

/**
 * Whether the panel offers its add-gamer affordance. Mirrors the enrollment
 * RPC's own refusal: the one shape an admin cannot comp is a seat that requires
 * a Stripe subscription nobody is creating. A free club comps exactly like a
 * free event or a camp does. The RPC refuses independently (defense in depth);
 * this only decides whether the button is worth offering.
 */
export function canCompEnroll(
  productType: ProductType,
  billingMode: BillingMode,
): boolean {
  return !isSubscriptionShaped(productType, billingMode);
}

// ---------------------------------------------------------------------------
// Automatic placement into a single group
// ---------------------------------------------------------------------------

/**
 * The enrollment writers' own predicate: a product where an arriving seat is
 * written straight into the only group there is. Charges nothing AND has
 * exactly one group — and deliberately nothing else, in particular not whether
 * that group has a gedu assigned, because an unstaffed group is still the only
 * place the seat can go.
 *
 * **One function, because two panel decisions ask this exact question and it
 * has to be the same question.** Whether the Unassigned card is drawn at all
 * and whether a waitlisted family can be offered a seat are two readings of one
 * rule; derived independently they could only drift apart, and the drift would
 * be invisible because each reads correct on its own.
 *
 * **This is also where the lockstep with the SQL is anchored.** The panel only
 * *reflects* the rule — the database applies it, in the enrollment writers and
 * in `send_seat_offer`'s CHECKs — so the two can disagree only if one is
 * changed alone. The billing half is one named set on each side,
 * `isNoChargeBillingMode` here and `public.is_no_charge` there, rather than an
 * IN-list retyped in both: a fourth billing mode added later arrives here as
 * "does not auto-place" and is refused there too, by construction.
 */
export function autoPlacesIntoSingleGroup(
  billingMode: BillingMode,
  groupCount: number,
): boolean {
  return isNoChargeBillingMode(billingMode) && groupCount === 1;
}

/**
 * Whether the panel draws the Unassigned card at all.
 *
 * The rule is communicated by the card's *absence*, not by a caption: on a
 * product where every arriving seat is written straight into the only group
 * there is, an inbox is a box nothing can ever land in, and an empty box
 * captioned "nothing lands here" is worse than no box. So the section is hidden
 * on exactly one combination — the product qualifies for automatic placement
 * AND nobody is sitting in the inbox — and shows in every other case, which is
 * how a paid product, a product with no groups and a product with several all
 * go on looking exactly as they did.
 *
 * **Anyone actually waiting wins, always.** A gamer with no group who is not on
 * screen is a gamer nobody can seat, so a non-empty inbox shows the card even
 * on a qualifying product. Rows that predate the placement rule are the main
 * way that happens.
 *
 * The qualifying half is {@link autoPlacesIntoSingleGroup}, which is also what
 * the seat offer asks, so the card's absence and the Invite control can only
 * ever be reasoning about the same product.
 *
 * **Hidden-and-empty is a stable state, which is what makes hiding safe.** Every
 * event that could put a row in the inbox of a qualifying product either
 * disqualifies the product or fills the inbox, and both draw the card:
 *
 *  - a new enrollment is placed in the only group, so the inbox stays empty;
 *  - deleting that group leaves zero groups, which disqualifies the product on
 *    its own — and where the group had members, they are reset to unassigned,
 *    so the inbox fills as well;
 *  - adding a second group disqualifies the product on the spot;
 *  - a chip can only be dragged into the inbox while the card is drawn, so a
 *    drag can fill a visible inbox but can never reach a hidden one.
 *
 * So there is no path to a hidden card with someone inside it. Four edits can
 * flip the answer — adding a group, deleting one, the last inbox row being
 * moved out, and the product's billing mode being changed — and each is an
 * admin's own action rather than data landing on its own schedule. The one
 * caveat is that the acting admin need not be *this* one: another admin's edit
 * arrives here on a refetch, exactly as it already does for the chips.
 *
 * `groups` is only ever measured, never read, and is still typed as rows with
 * an id rather than as the count the predicate wants: the two arguments beside
 * it are a billing mode and a number, so a list handed over in the wrong slot —
 * the waitlist, the inbox — is caught by the compiler here instead of returning
 * a plausible-looking wrong answer. The measuring happens at the call below, so
 * that protection costs nothing the shared predicate has to know about.
 */
export function showUnassignedSection(
  billingMode: BillingMode,
  groups: readonly { id: string }[],
  unassignedCount: number,
): boolean {
  if (unassignedCount > 0) return true;
  return !autoPlacesIntoSingleGroup(billingMode, groups.length);
}

// ---------------------------------------------------------------------------
// The seat offer
// ---------------------------------------------------------------------------

/**
 * Whether this product can offer a waitlisted family the seat that opened, and
 * — when it cannot — whether that is worth saying out loud.
 *
 * The two conditions are the database's own, and they are asked here only to
 * decide what the panel draws; `send_seat_offer` refuses independently.
 *
 * **The three answers are three different things to tell an admin, which is
 * why this is a union rather than a boolean.**
 *
 *  - `available` — draw the Invite control on every queued row.
 *  - `needsOneGroup` — a no-charge product whose group count is not one.
 *    Accepting has to place the child somewhere, and a family is never asked
 *    to choose between groups, so the offer needs exactly one destination.
 *    This is **fixable, and the fix is on this very page** — the group columns
 *    are directly above the waitlist — so the panel says so.
 *  - `unavailable` — the product charges for its seat. Nothing an admin does
 *    on this page changes that, and the reason is a property of the product
 *    rather than of any row, so the panel says nothing at all rather than
 *    repeating a permanently dead control down the length of the queue.
 */
export type SeatOfferAvailability =
  | { kind: "available" }
  | { kind: "needsOneGroup"; groupCount: number }
  | { kind: "unavailable" };

export function seatOfferAvailability(
  billingMode: BillingMode,
  groupCount: number,
): SeatOfferAvailability {
  // No-charge — the two billing modes where accepting a seat costs the family
  // nothing and creates no Stripe object, so a yes can be honoured on the spot.
  // A paid seat would need a checkout in the middle of the answer, which is a
  // different feature. Asked on its own here, and not only through the shared
  // predicate below, because the three answers need the two halves apart: the
  // billing half is permanent and silent, the group half is fixable on this
  // page and is said out loud.
  if (!isNoChargeBillingMode(billingMode)) return { kind: "unavailable" };
  // The same rule the Unassigned card is hidden by — an offer needs exactly one
  // destination for the same reason an inbox has nothing to catch.
  if (!autoPlacesIntoSingleGroup(billingMode, groupCount)) {
    return { kind: "needsOneGroup", groupCount };
  }
  return { kind: "available" };
}

// ---------------------------------------------------------------------------
// The chip's game identity
// ---------------------------------------------------------------------------

/** The topic is about no game account: every chip drops its identity row. */
const NO_GAME_IDENTITY: BoardCardIdentity = {
  gamePlatform: null,
  gameUsername: null,
  gameExternalId: null,
  gameAvatarUrl: null,
};

/**
 * Which identity one chip draws, decided by the product's platform rather than
 * by what the place happens to carry. A child may hold both handles;
 * the chip shows the one the product is about, and nothing at all when the
 * product is about neither.
 *
 * Minecraft leaves `gameAvatarUrl` off, because its skin host is addressable by
 * username and the row can find the face itself. Roblox cannot — a render only
 * exists once something resolved it server-side by account id — so this hands
 * over whatever the batch found, and the placeholder in every other case: an
 * unverified handle has no id to ask about, and resolving the *name* would draw
 * whichever stranger owns it beside a child's.
 */
export function chipGameIdentity(
  person: GroupPanelPerson,
  platform: GamePlatform | null,
  renders: RobloxRenderMap | undefined,
): BoardCardIdentity {
  if (platform === null) return NO_GAME_IDENTITY;

  if (platform === "minecraft") {
    return {
      gamePlatform: "minecraft",
      gameUsername: person.participant_minecraft_username,
      gameExternalId: person.participant_minecraft_uuid,
      // Omitted on purpose — see the type's note.
      gameAvatarUrl: undefined,
    };
  }

  const robloxUserId = person.participant_roblox_user_id;
  return {
    gamePlatform: "roblox",
    gameUsername: person.participant_roblox_username,
    gameExternalId: robloxUserId,
    gameAvatarUrl:
      robloxUserId === null ? null : (renders?.[String(robloxUserId)] ?? null),
  };
}

/**
 * One seat or waitlist entry as a card on the board: the person in the place,
 * and the identity the product's topic decides. `cardId` is the seat's id or
 * the entry's — the id a drop and the seat menu are decided from.
 *
 * A place that carries a pause is drawn with it. A seat of the groups panel —
 * a member or an unassigned one — always does; a waitlist entry holds no seat
 * and so no pause, and a sessions board's booking is read without one; both
 * are drawn unpaused.
 */
export function boardCardOf(
  person: GroupPanelPerson & Partial<SeatPause>,
  cardId: string,
  platform: GamePlatform | null,
  renders: RobloxRenderMap | undefined,
): BoardCardData {
  return {
    paused: person.paused ?? false,
    firstSessionBackAt: person.first_session_back_at ?? null,
    pauseOverdue: person.pause_overdue ?? false,
    id: cardId,
    personId: person.participant_id,
    firstName: person.participant_first_name,
    birthYear: person.participant_birth_year,
    birthMonth: person.participant_birth_month,
    gender: person.participant_gender,
    parentFirstName: person.parent_first_name,
    parentLastName: person.parent_last_name,
    email: person.participant_email,
    ...chipGameIdentity(person, platform, renders),
  };
}

/**
 * Every Roblox account id on the panel, in one pass over the snapshot — the
 * list the single batched lookup is made from.
 *
 * **One request for the whole page, never one per chip.** The upstream cost is
 * per request against a per-IP budget the entire serverless fleet shares, and
 * this panel is the fifty-plus-chip surface that would drain it. Ids repeat
 * freely here (siblings may share one game account); the hook normalizes the
 * list into its cache key, so a duplicate costs nothing.
 *
 * Empty for any other platform, which disables the query outright — a Minecraft
 * or topic-less product asks Roblox nothing.
 */
export function robloxIdsFrom(
  snapshot: ProductGroupsSnapshot | undefined,
  platform: GamePlatform | null,
): number[] {
  if (platform !== "roblox" || !snapshot) return [];

  const ids: number[] = [];
  const add = (p: GroupPanelPerson) => {
    if (p.participant_roblox_user_id !== null) {
      ids.push(p.participant_roblox_user_id);
    }
  };

  for (const group of snapshot.groups) group.members.forEach(add);
  snapshot.unassigned.forEach(add);
  snapshot.waitlist.forEach(add);

  return ids;
}

// ---------------------------------------------------------------------------
// The club switch's target facts
// ---------------------------------------------------------------------------

/**
 * What is worth stating about the club an admin is about to move a subscribed
 * seat onto. Every one is **information, never a refusal and never a warning**:
 * admins are trusted, the switch RPC enforces none of them, and an admin
 * moving a seat has already made the judgment each of these facts would
 * second-guess. The hard refusals are the money ones, and they come back from
 * the check route.
 *
 * They are stated on the second stage only, about the one club that has been
 * chosen — the listing above it carries no facts of this kind at all. Drawn
 * down a list of otherwise-fine clubs they taught an admin to skip the column,
 * which cost the ones that matter more than it was worth.
 *
 * Three of the four are answered by the club catalogue row the picker already
 * holds — its age range, its region lock and its status. The fourth, the seat
 * count, needs the target's own groups snapshot, which the second stage reads
 * anyway to offer the groups.
 */
export type SwitchTargetFact =
  /**
   * The club's authored range, and the seat holder's age where there is one.
   * `gamerAge` is null on an adult seat, which carries no birth month: the
   * range is stated alone rather than beside a guessed age.
   */
  | {
      kind: "ageRange";
      minAge: number | null;
      maxAge: number | null;
      gamerAge: number | null;
    }
  /**
   * How full the club is, against its own cap. `taken` is null while the
   * snapshot is still in flight — the line holds its space and says nothing,
   * because a count invented from a document nobody has read would be a claim
   * nothing checked.
   */
  | { kind: "seats"; taken: number | null; capacity: number }
  /** The club admits families in one country only. */
  | { kind: "regionLocked"; country: string }
  /** The club has not started; a switch onto it bills prorated from today. */
  | { kind: "notStarted"; startDate: string };

/** The target club's own columns, as the admin product list row carries them. */
export interface SwitchTargetSource {
  minAge: number | null;
  maxAge: number | null;
  regionLockCountry: string | null;
  startDate: string;
  /** The club's derived lifecycle status, as the sheet's own chip states it. */
  status: EffectiveProductStatus;
  seatCount: number | null;
}

/**
 * Every seat the target holds now — placed and unassigned alike — against its
 * own cap, or null where there is no cap or no snapshot yet.
 *
 * The waitlist is not counted, because a queued family holds no seat; the
 * snapshot's two seat arms are exactly what a cap is about. An uncapped club
 * states nothing at all: "12 of ∞" is not a fact anyone needs.
 */
export function switchTargetSeats(
  snapshot: ProductGroupsSnapshot | undefined,
  seatCount: number | null,
): { taken: number | null; capacity: number } | null {
  if (seatCount === null) return null;
  if (snapshot === undefined) return { taken: null, capacity: seatCount };
  return {
    taken:
      snapshot.groups.reduce((sum, g) => sum + g.members.length, 0) +
      snapshot.unassigned.length,
    capacity: seatCount,
  };
}

/**
 * The facts about one chosen target, in the order they are stated.
 *
 * The age range is stated whenever either end is authored — an open-ended range
 * is honoured on the end it has — and is silent on a club that authored
 * neither, where there is nothing to say. Everything else is present only when
 * it is true of this club: an unlocked club states no region, one that has
 * already begun states no start.
 *
 * "Has not started" is not a second opinion about the dates: it is the club's
 * derived lifecycle status, `pending` and nothing else. The status is derived
 * once by the sheet, which states it as a chip beside the club's name and hands
 * the same value in here, so the chip and the fact cannot disagree about
 * whether the club has begun.
 */
export function switchTargetFacts(
  target: SwitchTargetSource,
  gamerAge: number | null,
  snapshot: ProductGroupsSnapshot | undefined,
): SwitchTargetFact[] {
  const facts: SwitchTargetFact[] = [];

  if (target.minAge !== null || target.maxAge !== null) {
    facts.push({
      kind: "ageRange",
      minAge: target.minAge,
      maxAge: target.maxAge,
      gamerAge,
    });
  }

  const seats = switchTargetSeats(snapshot, target.seatCount);
  if (seats !== null) facts.push({ kind: "seats", ...seats });

  if (target.regionLockCountry !== null) {
    facts.push({ kind: "regionLocked", country: target.regionLockCountry });
  }
  if (target.status === "pending") {
    facts.push({ kind: "notStarted", startDate: target.startDate });
  }

  return facts;
}

/** What the ordering reads off a candidate — and off the club the seat leaves. */
export interface SwitchTargetOrderRow {
  id: string;
  spoken_language_code: string;
  schedule_slots: readonly { weekday: number }[];
  start_date: string;
}

/**
 * The picker's order: the clubs most like the one the family is leaving first.
 *
 * A family changing club is usually changing one thing about it, so the two
 * facts that decide whether a club is a candidate for them at all — the
 * language it is delivered in, and the day of the week it lands on — sort ahead
 * of everything else. Same spoken language first; within that, a club running
 * on a day the source club runs on; then the earliest start date, so what is
 * about to begin sits above what began long ago. The id breaks the final tie,
 * so the list is stable across renders rather than left to the sort's own hand.
 *
 * `source` is null only if the seat's own club is missing from the catalogue
 * read; the likeness halves then have nothing to compare against and the order
 * is the start date alone.
 */
export function orderSwitchTargets<T extends SwitchTargetOrderRow>(
  candidates: readonly T[],
  source: SwitchTargetOrderRow | null,
): T[] {
  const sourceWeekdays = new Set(
    (source?.schedule_slots ?? []).map((slot) => slot.weekday),
  );
  const likeness = (row: T): [number, number] => [
    source !== null && row.spoken_language_code === source.spoken_language_code
      ? 0
      : 1,
    row.schedule_slots.some((slot) => sourceWeekdays.has(slot.weekday)) ? 0 : 1,
  ];

  return [...candidates].sort((a, b) => {
    const [aLanguage, aDay] = likeness(a);
    const [bLanguage, bDay] = likeness(b);
    if (aLanguage !== bLanguage) return aLanguage - bLanguage;
    if (aDay !== bDay) return aDay - bDay;
    if (a.start_date !== b.start_date) {
      return a.start_date < b.start_date ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Whether a club is a legal destination for a switch: subscription-shaped (the
 * predicate whose SQL twin the RPC asks of every target), not yet over, and not
 * the product the seat is already on. A finished club is dropped because moving
 * a family onto one is never the answer to "they changed their mind"; spoken
 * language and region are deliberately **not** filtered on — the admin knows the
 * family, and the region lock is a warning above rather than a gate.
 *
 * "Not yet over" is the end date against the club's OWN today, which is the
 * whole of the test: a lifecycle is pending or running exactly while its end
 * date has not passed.
 */
export function isSwitchTarget(
  candidate: {
    id: string;
    product_type: ProductType;
    billing_mode: BillingMode;
    end_date: string | null;
    timezone: string;
  },
  sourceProductId: string,
  now: Date,
): boolean {
  if (candidate.id === sourceProductId) return false;
  if (!isSubscriptionShaped(candidate.product_type, candidate.billing_mode)) {
    return false;
  }
  if (candidate.end_date === null) return true;
  return candidate.end_date >= formatInTimeZone(now, candidate.timezone, "yyyy-MM-dd");
}

/**
 * Where a product stands in the no-subscription move's picker, for a seat no
 * live subscription stands behind:
 *
 *  - `target` — a legal destination: not the product the seat is on, not yet
 *    over, and not subscription-shaped. Every other type and billing mode
 *    qualifies — a free or municipality club, any camp or event, paid or free —
 *    because only the seat moves, and no money follows it either way.
 *  - `needsSubscription` — a club billed monthly and not yet over. A seat there
 *    exists only behind a subscription, which only checkout creates, so the row
 *    is drawn disabled with that reason rather than hidden: an admin looking for
 *    the club finds it and learns why it cannot be chosen.
 *  - `hidden` — the seat's own product, or one that is over.
 *
 * "Not yet over" is read exactly as {@link isSwitchTarget} reads it — the end
 * date against the product's own today.
 */
export type NoSubscriptionMoveTarget = "target" | "needsSubscription" | "hidden";

export function noSubscriptionMoveTarget(
  candidate: {
    id: string;
    product_type: ProductType;
    billing_mode: BillingMode;
    end_date: string | null;
    timezone: string;
  },
  sourceProductId: string,
  now: Date,
): NoSubscriptionMoveTarget {
  if (candidate.id === sourceProductId) return "hidden";
  if (
    candidate.end_date !== null &&
    candidate.end_date < formatInTimeZone(now, candidate.timezone, "yyyy-MM-dd")
  ) {
    return "hidden";
  }
  return isSubscriptionShaped(candidate.product_type, candidate.billing_mode)
    ? "needsSubscription"
    : "target";
}

/**
 * Why a product is closed to this seat's holder in the no-subscription move,
 * or null when it is open to them — the audience rule the move's RPC refuses
 * on, asked of the picker's rows so the admin meets it as a disabled row:
 *
 *  - `gamersOnly` — the holder is an adult on their own seat, and the product
 *    is not open to parents.
 *  - `parentsOnly` — the holder is a child, and the product is not open to
 *    gamers.
 */
export type MoveAudienceBlock = "gamersOnly" | "parentsOnly";

export function moveAudienceBlock(
  candidate: { for_gamers: boolean; for_parents: boolean },
  holderIsAdult: boolean,
): MoveAudienceBlock | null {
  if (holderIsAdult) return candidate.for_parents ? null : "gamersOnly";
  return candidate.for_gamers ? null : "parentsOnly";
}

/** What the held-place derivation reads off one of the gamer's places. */
export interface HeldPlaceRow {
  state: AdminPlaceState;
  product: { id: string };
}

/**
 * The products the gamer already holds a place on, in the sense the move's
 * `already_on_target` refusal means it: a seat that holds its place, or a
 * waitlist entry. An enrollment whose seats have all ended leaves the gamer
 * free — a new seat joins it — and is ignored.
 *
 * The switch picker draws these clubs disabled, so an admin never reaches the
 * second stage on a club the move is bound to refuse. The route's refusal stays
 * the backstop: this is a snapshot, and the database is the truth.
 */
export function heldProductIds(rows: readonly HeldPlaceRow[]): Set<string> {
  const held = new Set<string>();
  for (const row of rows) {
    if (row.state !== "ended") held.add(row.product.id);
  }
  return held;
}
