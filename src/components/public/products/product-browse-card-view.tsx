"use client";

import { Card, CardContent } from "@/components/ui/card";
import { ProductBanner } from "@/components/ui/product-banner";
import {
  BrowseCardFooter,
  StretchedCardLink,
  useBrowseCardShell,
  type ProductBrowseCardViewProps,
} from "./browse-card-shell";
import { ProductMediaChips } from "./product-chips";
import { ProductFacts } from "./product-facts";
import { ProductTypeGlyph } from "./product-type-mark";
import { ScheduleLine } from "./schedule-line";
import { Heading } from "@sog/ui";

// Pure presentational browse card. Takes already-resolved display props —
// the adapter (`product-browse-card.tsx`) does the locale / currency /
// schedule / price / registration-state / image / tag resolution before
// calling this.
//
// Splitting along this boundary lets the UI Components page render any
// combination of states by hand, without faking a ProductBrowseRow that
// satisfies the type checker.

/**
 * **The browse card body.**
 *
 * How it arranges its facts, and why:
 *
 * - **Media on top.** A full-card-width 3:2 image rather than a small square
 *   beside the text, which is what frees the title and the meta list to run the
 *   whole width. A product with no image gets the same wordmark treatment at
 *   the same ratio, so an imaged card and an un-imaged one are the same height
 *   on the grid.
 * - **When it runs comes first.** The body opens on the schedule, above the
 *   name: product names are not unique (one club runs in several languages,
 *   for several ages, on several days), and the time is what tells two cards
 *   of the same name apart. The grids are ordered by it too.
 * - **One chip on the picture: the tag**, bottom-left, who the product is
 *   *designed* for (`product-tag.ts`), in the corner the detail hero wears it.
 *   Who may hold the seat (the audience badge, or the age range when there is
 *   no badge, never both) is one of the compact facts under the name, with the
 *   game, the language and the place (`product-facts.tsx`).
 * - **The description sits below the facts, not above them.** It runs beneath
 *   the meta rows at `line-clamp-3` — two lines was tried and overruled: a real
 *   short description is a sentence or two of prose, and clamping it at two
 *   cuts most of them mid-thought. The cards are free to differ in height for
 *   it; no reserved title or description height (reserved dead space was
 *   rejected).
 *
 * Everything below the rule, and everything about whether the card opens, is
 * **shared code rather than a copy**: `useBrowseCardShell` decides openability
 * and hands back the card's own class string, `BrowseCardFooter` renders the
 * footer, and `StretchedCardLink` renders the link with its `cardLink`
 * accessible name. See `browse-card-shell.tsx` for the two rules that hold
 * structurally there rather than being restated here.
 */
export function ProductBrowseCardView({
  name,
  productType,
  description,
  topicLabel,
  whenLead,
  whenDetail,
  ageLine,
  audienceLabel,
  locationLine,
  spokenLanguageCode,
  footerLeft,
  state,
  detailHref,
  tag,
  imageSrc,
  titleLevel = 3,
}: ProductBrowseCardViewProps) {
  // Openability, the card's class string, and the footer's inputs — all of it
  // shared rather than restated here.
  const shell = useBrowseCardShell(state, detailHref);

  // Who it is for, resolved once: the badge is the coarser fact and wins when
  // both exist, and the range stands in on the ordinary gamers-only card.
  const whoLabel = audienceLabel ?? ageLine;

  return (
    <Card className={shell.cardClassName}>
      {/* The media block. `relative` is what the two chips are positioned
          against; the card's own `overflow-hidden` is what rounds the top two
          corners of whatever is painted here. */}
      <div className="relative">
        {/* The shared 3:2 crop — the same component the detail hero and the
            confirmation summary paint, so one stored file is cropped one way
            everywhere a family meets it. A product with no picture gets the
            wordmark at the same ratio, so the grid does not develop short
            cards; the picture is decorative here (the card's accessible name
            and the title beneath already say the product's name), which is why
            the component carries no alt. */}
        {/* The card's own width, breakpoint by breakpoint, so the browser
            fetches a card-sized file rather than a viewport-sized one. Read
            off the grid in `product-browse-results.tsx`: one column in a
            `px-4` container below `sm`; two columns from `sm` inside the
            640/768 container caps (296px, then 360px); three from `lg` in
            the column capped at `max-w-6xl` (~320px at 1024, ~362px once the
            cap is reached, so one 368 covers all of it). Rounded up, never
            down — an under-claimed width is a blurry card. */}
        <ProductBanner
          src={imageSrc}
          zoomOnHover={shell.openHref !== undefined}
          sizes="(min-width: 1024px) 368px, (min-width: 768px) 360px, (min-width: 640px) 296px, calc(100vw - 2rem)"
        />

        {/* Only the tag rides on the picture. Who the product is for moved
            down into the facts beside the language and the place, where a
            parent comparing same-named cards reads it with the rest. Nothing
            else is ever overlaid: the price stays in the footer, where a seat
            bar can take its place. */}
        <ProductMediaChips tag={tag} whoLabel={null} />
      </div>

      <CardContent className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex flex-col gap-1.5">
          {/* When it runs leads, above the name: the same name appears on
              several cards (another language, another age, another day), and
              the time is what tells them apart. Its glyph is the product
              type's, in its hue: the owner's experiment with product-type
              colour on public pages (`product-type-mark.tsx`). */}
          <p className="flex items-start gap-1.5 text-sm font-semibold text-foreground">
            <ProductTypeGlyph
              productType={productType}
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span className="min-w-0">
              <ScheduleLine line={whenLead} />
            </span>
          </p>

          {/* The clamp stays (a name has no upper bound), but at full card
              width it should be rare, which is what the long-name fixture on
              the shop scene is there to check. */}
          <div className="line-clamp-2">
            <Heading level={titleLevel} step="card-title">
              {name}
            </Heading>
          </div>

          <ProductFacts
            topicLabel={topicLabel}
            spokenLanguageCode={spokenLanguageCode}
            whoLabel={whoLabel}
            locationLine={locationLine}
          />

          {whenDetail !== null && (
            <p className="text-xs text-muted-foreground">
              <ScheduleLine line={whenDetail} />
            </p>
          )}
        </div>

        {/* Truthiness, not a null check, for the same reason the image
            resolution uses it: `short_description` is a plain text column and
            an empty string is representable in it, which would otherwise render
            an empty paragraph and the flex gap above it as a hole. */}
        {description && (
          <p className="line-clamp-3 text-sm text-muted-foreground">
            {description}
          </p>
        )}

        <BrowseCardFooter shell={shell} footerLeft={footerLeft} />
      </CardContent>

      {/* Nothing on this card owns a click of its own — the overlaid chips are
          labels, not controls — so the shared stretched link is the whole of
          its interactivity. */}
      <StretchedCardLink shell={shell} name={name} />
    </Card>
  );
}
