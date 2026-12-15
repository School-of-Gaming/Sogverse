// The palette as a hex, for the renderers that cannot read a CSS variable:
// email clients, the identicon, the satori-drawn Open Graph cards.
//
// Every value below is derived from `@sog/ui`, which is the one place a
// School of Gaming colour is authored, so a hue moves in the package and this
// module follows without an edit. A hex typed into one would be a colour
// Sogverse had defined for itself.
//
// Nothing in this file is typed by conversion or by eye, and nothing in it is
// composited either: a flattened tint is the brand colour at an alpha
// step in a solid's clothes, which is a colour we do not have.

import { BRAND as SOG_BRAND, NEUTRALS, STATUS_INK, statusHex } from "@sog/ui";

/**
 * The brand fills and the foreground each one carries.
 *
 * The two are always named together because they are not independent choices:
 * act is a light colour and only a dark label reads on it (#121212 at 9.6:1;
 * white is 2.0:1), world is a dark colour and only a light label
 * reads on it (#ffffff at 6.4:1; the dark label is 2.9:1). They are mirror
 * images, so a button that swaps its fill and keeps its label has not changed
 * colour, it has broken. That pairing is the library's own — a fill and its
 * foreground are one entry there — so an email's label comes from the same
 * decision the app's button renders, rather than from a value that matches today.
 */
export const BRAND = {
  act: SOG_BRAND.act.hex,
  actForeground: SOG_BRAND.act.foreground,
  world: SOG_BRAND.world.hex,
  worldForeground: SOG_BRAND.world.foreground,
} as const;

/** The grounds, the ink on them, and the greys between. */
export const DARK_THEME = {
  bg: NEUTRALS.background.hex,
  card: NEUTRALS.card.hex,
  foreground: NEUTRALS.foreground.hex,
  border: NEUTRALS.border.hex,
  mutedFg: NEUTRALS.mutedForeground.hex,
} as const;

/**
 * The one colour a printed document is set in: the brand's ink, on the white
 * of the paper. It is the value the dark theme spends as its ground, put back
 * to its first job.
 *
 * There is no grey beside it on purpose. The library's quiet ink is a grey
 * tuned to read on the near-black ground and is too faint on white, and the
 * library has no light palette to take a paper grey from — so a printed
 * document builds its hierarchy from weight, size and rules, all in this ink.
 * The brand's colour arrives on paper the way it does on screen, at its
 * authored value on a rule, a fill or the mark: `BRAND.act` with
 * `BRAND.actForeground` on it.
 */
export const PRINT_INK = NEUTRALS.background.hex;

/**
 * The edges a printed document marks a state with, on the white of the paper.
 *
 * A status on paper is the library's status panel: a coloured edge around no
 * ground, with the words in `PRINT_INK`. The hue is never set as type here —
 * the statuses are measured against the dark grounds and not against white, and
 * a light yellow word on white would not read — so the edge is the only place
 * the colour goes, and the sentence beside it carries the meaning on its own,
 * which is also what a black-and-white printer leaves.
 */
export const PRINT_STATUS_EDGE = {
  success: statusHex("success"),
  warning: statusHex("warning"),
} as const;

// No Yty-Element colour is mirrored here. None of the renderers that cannot
// read a CSS variable draws one — the mail, the identicon and the OG cards all
// spend brand and neutral values only — and a mirror with no consumer is a
// value nobody can check. A renderer that needs a family reads `YTY_FAMILIES`
// from the library directly, which is where the colour is authored.

/**
 * The status fills, and the foreground each carries.
 *
 * Derived, not spelled: the four status colours are the library's, and
 * `info` resolves through Wit — a status is a fact and a fact takes a family —
 * so a retune of Wit moves this mail's callout with it.
 *
 * Only `info` is here, because only `info` has been needed. Mirroring a colour
 * no mail uses would put an unmeasured value in the palette and read as an
 * invitation to reach for it; add `destructive`/`success`/`warning` when a mail
 * actually needs one.
 *
 * The foreground is named beside the fill because a fill and its foreground are
 * one decision, and under the library that decision is **ink**: every status
 * fill is light enough to take a dark label and none of them is dark enough to
 * take a white one. `palette-contrast.test.ts` keeps white-on-info pinned as a
 * rejected pairing, so the reason is held by a test.
 */
export const STATUS = {
  info: statusHex("info"),
  infoForeground: STATUS_INK,
} as const;

// Footers use mutedFg (7.70:1) like every other secondary text in the product,
// with no dimmer grey of their own: small, grey and legal are three different
// things, and a grey that reads as small print falls below AA on the background.
