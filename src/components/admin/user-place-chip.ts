import type {
  AdminGamerPlace,
  AdminPlaceState,
} from "@/services/enrollments/enrollments.service";

/**
 * What the chip at the end of a gamer's place says on the admin user page: the
 * place's own state, or the pause a seated place is in now. A pause takes the
 * chip over because it answers the same question the state does — is this
 * child coming to the club — and a paused seat read as Active would answer it
 * wrongly. A pause only scheduled ahead is not paused, and reads as its state.
 */
export type UserPlaceChip = AdminPlaceState | "paused" | "pausedPaymentFailed";

export function userPlaceChipOf(
  place: Pick<AdminGamerPlace, "state" | "pause">,
): UserPlaceChip {
  if (place.pause?.paused !== true) return place.state;
  return place.pause.overdue ? "pausedPaymentFailed" : "paused";
}

/**
 * What the chip's hover adds to its word, as an instant the page formats: the
 * first session back for a paused place, or the start of a pause still ahead —
 * a place that reads as its own state, since the child comes until it begins.
 * Nothing for a place with no pause, and nothing for a paused place with no
 * session back to name.
 */
export type UserPlaceChipHint = { kind: "back" | "pausingFrom"; at: string };

export function userPlaceChipHintOf(
  place: Pick<AdminGamerPlace, "pause">,
): UserPlaceChipHint | null {
  const pause = place.pause;
  if (pause === null) return null;
  if (pause.paused) {
    return pause.firstSessionBackAt === null
      ? null
      : { kind: "back", at: pause.firstSessionBackAt };
  }
  return pause.startsAt === null ? null : { kind: "pausingFrom", at: pause.startsAt };
}

/**
 * The chip's styles, on the lifecycle chip's one shape: a neutral edge, no
 * fill, and the word in the state's own colour.
 *
 * Per state, on the same reading the product lifecycle chip takes: `seated` is
 * success, the state where the thing is working; `waitlisted` and `paused` are
 * info — a fact an admin needs and did not ask for, where a warning on every
 * such row would be table noise rather than a nudge; a pause whose restart
 * payment failed is a warning, the one state here an admin has to raise with
 * the family; `ended` spends no colour at all, because it is the quiet end and
 * a mark on every finished seat would be the loudest thing in a long list.
 * None of them spends the brand's world colour: world carries lore, display
 * and identity in SOG-UI's tone grammar, and a lifecycle state is not a place
 * in the world. One shape for every state, so a reader never re-learns the
 * chip per row.
 *
 * The colour never carries the meaning alone: the word is the state's name and
 * the hue reinforces it, so removing the colour loses nothing.
 */
export const USER_PLACE_CHIP_STYLES: Record<UserPlaceChip, string> = {
  seated: "border border-border bg-transparent text-success",
  waitlisted: "border border-border bg-transparent text-info",
  paused: "border border-border bg-transparent text-info",
  pausedPaymentFailed: "border border-border bg-transparent text-warning",
  ended: "border border-border bg-transparent text-muted-foreground",
};
