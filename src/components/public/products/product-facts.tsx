"use client";

import { Gamepad2, Globe, MapPin, UserRound } from "lucide-react";
import { LanguageFlag } from "@/components/ui/language-flag";
import type { SpokenLanguageCode } from "@/types";
import type { LocationLine } from "./browse-card-shell";
import { TagGlyph, type ProductCardTag } from "./product-chips";

/**
 * The compact facts under a product's name on every browse surface: the game,
 * the language it is run in, who it is for, and where. One component for the
 * card, the By day rows and the event rows, so a parent comparing two of them
 * reads the same facts in the same order.
 *
 * Who it is for is the audience badge where there is one ("For parents"), the
 * age range otherwise, never both: the same exclusive pair the detail hero's
 * corner chip shows.
 *
 * Plain inline facts, each behind its glyph, rather than a row of boxed
 * pills: a card does not contain boxes, and a row of them at card width wraps
 * into a second row of borders.
 */
export function ProductFacts({
  topicLabel,
  spokenLanguageCode,
  whoLabel,
  locationLine,
  tag,
}: {
  topicLabel: string | null;
  spokenLanguageCode: SpokenLanguageCode;
  whoLabel: string | null;
  locationLine: LocationLine;
  /** Shown inline on a row, which has no picture to lay its chip on. A card
   *  passes nothing: its tag rides on the picture. */
  tag?: ProductCardTag | null;
}) {
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {topicLabel !== null && (
        <li className="flex min-w-0 items-center gap-1">
          <Gamepad2 className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{topicLabel}</span>
        </li>
      )}
      <li className="flex items-center">
        <LanguageFlag code={spokenLanguageCode} />
      </li>
      {whoLabel !== null && (
        <li className="flex items-center gap-1 whitespace-nowrap">
          <UserRound className="h-3 w-3 shrink-0" aria-hidden />
          {whoLabel}
        </li>
      )}
      <li className="flex min-w-0 items-center gap-1">
        {locationLine.kind === "in_person" || locationLine.kind === "hybrid" ? (
          <MapPin className="h-3 w-3 shrink-0" aria-hidden />
        ) : (
          <Globe className="h-3 w-3 shrink-0" aria-hidden />
        )}
        <span className="truncate">{locationLine.label}</span>
        {/* The site truncates and the "Online" after it does not: it is the
            shorter half, and the one that says the product is hybrid. */}
        {locationLine.kind === "hybrid" && (
          <>
            <Globe className="ml-1 h-3 w-3 shrink-0" aria-hidden />
            <span className="shrink-0">{locationLine.onlineLabel}</span>
          </>
        )}
      </li>
      {/* The tag keeps the act ink it wears on a picture: it is the one fact
          here that is not on every product. */}
      {tag && (
        <li className="flex items-center gap-1 whitespace-nowrap font-medium text-act">
          <TagGlyph tag={tag.value} className="h-3 w-3 shrink-0" />
          {tag.label}
        </li>
      )}
    </ul>
  );
}
