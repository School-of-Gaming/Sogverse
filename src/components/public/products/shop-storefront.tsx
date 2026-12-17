"use client";

import { useTranslations } from "next-intl";
import {
  ArrowRight,
  Check,
  type LucideIcon,
} from "lucide-react";
import Image, { type StaticImageData } from "next/image";
import { Heading } from "@sog/ui";
import campsArt from "@/assets/marketing/shop/camps.jpg";
import clubsArt from "@/assets/marketing/shop/clubs.jpg";
import eventsArt from "@/assets/marketing/shop/events.jpg";
import giftsPanelArt from "@/assets/marketing/shop/gifts-panel.jpg";
import giftsArt from "@/assets/marketing/shop/gifts.jpg";
import merchArt from "@/assets/marketing/shop/merch.jpg";
import partiesPanelArt from "@/assets/marketing/shop/parties-panel.jpg";
import partiesArt from "@/assets/marketing/shop/parties.jpg";
import trialsArt from "@/assets/marketing/shop/trials.jpg";
import { SHOP_OFFERING_GRAMMAR, type ShopOfferingId } from "@sog/ui";
import {
  FAMILY_CLASSES,
  PRODUCT_TYPE_PRESENTATION,
} from "@/components/admin/dashboard/product-type-presentation";
import { COVER_HOVER_ZOOM } from "@/components/ui/cover-hover-zoom";
import { cn } from "@/lib/cn";
import { CATEGORY_TYPE, type ShopCategory } from "./shop-categories";
import { FINDER_BAR_ID } from "./product-browse-finder-bar";
import { useShopCategories } from "./use-shop-categories";

// What stands above the shop's filters: the page's title with the few things
// we promise every family, and the doors into the catalogue: free sessions
// first and two tiles wide, then six tiles. Shop-only — a
// school's page lists one municipality's clubs under its own title, so it has
// nothing for doors to split.
//
// Colour: the shop is a page where a parent is asked to pay, so it spends act
// as its one accent, and only where it marks state or an action — the trust
// list's ticks, a lit door's edge, the "Coming soon" marks, the free
// sessions door's way in. Each door's glyph is in its own colour from
// SOG-UI's tone grammar, a product type's or a coming-soon offering's: beside
// the door's title it names the door rather than drawing the eye, so the
// budget does not count it as a second accent.
//
// Artwork: every door and both coming-soon panels hold a picture the product
// team made for that placement, in a frame of a fixed shape, so the picture
// landing moves nothing.
// **A placement keeps one shape at every width, and the picture is never
// cropped** (owner ruling, 2026-12-14): the product team delivers one picture
// per placement, so a layout may move or resize a frame across breakpoints
// but never change its ratio. The shape lives only in `ART_FRAME`.

/** The shapes the artwork is drawn at, and the width each is drawn at per
 *  breakpoint, for the `srcset` pick. The tile is delivered at 1200 by 900
 *  and the wide frame at 1680 by 840. */
const ART_FRAME = {
  tile: {
    aspect: "aspect-[4/3]",
    sizes: "(min-width: 1024px) 272px, 50vw",
  },
  wide: {
    aspect: "aspect-[2/1]",
    sizes: "(min-width: 1152px) 560px, (min-width: 768px) 50vw, 100vw",
  },
  /** The featured door's frame: two tile frames and the 14px between them
   *  (the grid's gap and the two cards' borders), as tall as one. 2400 by 877
   *  is that shape at the full desktop width (552 by 202px), so from `lg` it
   *  lines up with the tiles beside it to within a pixel at any width; the
   *  14px is fixed while the tiles are not, so no ratio is exact everywhere
   *  (owner ruling, 2026-12-14). */
  feature: {
    aspect: "aspect-[2400/877]",
    sizes: "(min-width: 1024px) 552px, 100vw",
  },
} as const;

type ArtFrame = keyof typeof ART_FRAME;

/** Each placement's picture, delivered at its frame's size. */
const ART_PICTURE = {
  clubs: clubsArt,
  camps: campsArt,
  events: eventsArt,
  parties: partiesArt,
  gifts: giftsArt,
  merch: merchArt,
  trials: trialsArt,
  partiesPanel: partiesPanelArt,
  giftsPanel: giftsPanelArt,
} satisfies Record<string, StaticImageData>;

type ArtPlacement = keyof typeof ART_PICTURE;

/** Where the doors for products we do not sell yet take the reader. */
const COMING_SOON_ANCHORS = {
  parties: "shop-birthday-parties",
  gifts: "shop-gift-cards",
} as const;


export function ShopLead() {
  return (
    <div className="mb-6 space-y-6">
      <ShopHero />
      <ShopDoors />
    </div>
  );
}

function ShopHero() {
  const t = useTranslations("productBrowse.hero");
  // Only promises the product keeps, worded as the About page words them:
  // every one is a mechanism or a staffing commitment a parent can hold us to.
  const trust = [t("trust.everyLesson"), t("trust.trained"), t("trust.noPrivateMessages")];
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between lg:gap-10">
      <div className="max-w-2xl space-y-2">
        <Heading level={1} step="page-title">
          {t("title")}
        </Heading>
        <p className="text-muted-foreground">{t("subtitle")}</p>
      </div>
      <ul className="shrink-0 space-y-1.5 text-sm text-foreground">
        {trust.map((line) => (
          <li key={line} className="flex items-start gap-2">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-act" aria-hidden />
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface Door {
  key: ArtPlacement;
  icon: LucideIcon;
  /** The glyph's ink: its product type's or offering's colour. */
  ink: string;
  title: string;
  description: string;
  /** Whether the door is the view on screen. Absent on a door that only
   *  scrolls, or does nothing, which has no on or off. */
  active?: boolean;
  /** Something we do not sell yet. */
  comingSoon?: boolean;
  /** Absent on a door with nowhere to take the reader, which is a tile and
   *  not a button. */
  onClick?: () => void;
  /** The way in, worded, on the featured door: free sessions, the way in we
   *  most want a new family to take, drawn first and two tiles wide. */
  featureAction?: string;
}

/** A coming-soon offering's glyph and its colour, from SOG-UI's tone grammar. */
function offeringMark(offering: ShopOfferingId) {
  const { family, glyph } = SHOP_OFFERING_GRAMMAR[offering];
  return { icon: glyph, ink: FAMILY_CLASSES[family].text };
}

function ShopDoors() {
  const t = useTranslations("productBrowse");
  const { categories, toggleCategory, showOnly } = useShopCategories();

  // Every door takes the reader to what it changed, which is otherwise below
  // the fold, and off the screen entirely on a phone: a category door to the
  // filters, where its chip is lit and the products start, and a door for
  // something we do not sell yet to its panel. The target is always on the
  // page: the filters render on every shop page, and the panels render
  // whatever the filters show.
  //
  // The scroll starts in the first frame after the tap's render, never in the
  // tap: a smooth scroll runs on the clock, so one started before a heavy
  // render (a door re-filters the whole catalogue) has finished by the time
  // the page can paint again, and lands as a jump onto content already
  // changed. Started after it, the new filters and products are what scrolls.
  const scrollTo = (id: string) => {
    requestAnimationFrame(() => {
      const target = document.getElementById(id);
      if (target === null) throw new Error(`No #${id} to scroll to`);
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  // A category door shows just that category; the lit door closes again,
  // back to everything. The words are the Type filter's own, so a door and the
  // chip it lights in the filter summary say the same thing.
  const categoryDoor = (
    category: ShopCategory,
    title: string,
    description: string,
  ) => {
    const active = categories.includes(category);
    return {
      key: category,
      icon: PRODUCT_TYPE_PRESENTATION[CATEGORY_TYPE[category]].icon,
      ink: PRODUCT_TYPE_PRESENTATION[CATEGORY_TYPE[category]].text,
      title,
      description,
      active,
      onClick: () => {
        if (active) toggleCategory(category);
        else showOnly(category);
        scrollTo(FINDER_BAR_ID);
      },
    } satisfies Door;
  };

  // A door for something we do not sell yet changes no filter, because there
  // is nothing for one to narrow. Merch has no panel to scroll to, so its door
  // goes nowhere and is drawn as a tile.
  const trials = categoryDoor("trials", t("filters.typeTrials"), t("doors.trials"));
  const doors: Door[] = [
    { ...trials, featureAction: t("doors.trialsAction") },
    categoryDoor("clubs", t("filters.typeClubs"), t("doors.clubs")),
    categoryDoor("camps", t("filters.typeCamps"), t("doors.camps")),
    categoryDoor("events", t("filters.typeEvents"), t("doors.events")),
    {
      key: "parties",
      ...offeringMark("birthday_party"),
      title: t("comingSoon.parties.name"),
      description: t("comingSoon.parties.line"),
      comingSoon: true,
      onClick: () => scrollTo(COMING_SOON_ANCHORS.parties),
    },
    {
      key: "gifts",
      ...offeringMark("gift_card"),
      title: t("comingSoon.gifts.name"),
      description: t("comingSoon.gifts.line"),
      comingSoon: true,
      onClick: () => scrollTo(COMING_SOON_ANCHORS.gifts),
    },
    {
      key: "merch",
      ...offeringMark("merch"),
      title: t("comingSoon.merch.name"),
      description: t("comingSoon.merch.line"),
      comingSoon: true,
    },
  ];

  return (
    // A group, not a navigation landmark: most doors are filter toggles
    // (`aria-pressed`) rather than links.
    <div role="group" aria-label={t("doors.label")}>
      {/* Two across on a phone and four from `lg`; the featured door spans
          two, so its picture keeps one shape at every width (owner ruling,
          2026-12-14). The grid's
          top padding leaves room for a "Coming soon" mark riding over a
          tile's top edge. */}
      <ul className="grid grid-cols-2 gap-3 pt-2 lg:grid-cols-4">
        {doors.map((door) => (
          <li key={door.key} className={cn("flex", door.featureAction !== undefined && "col-span-2")}>
            <DoorTile door={door} comingSoonLabel={t("doors.comingSoon")} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A door's glyph tile: the plain lifted fill with no edge, even where the
 *  glyph is inked in a hue, because the door's title beside it names what the
 *  glyph marks, so per SOG-UI's glyph tile rule it needs no edge.
 *  Sized by the door it sits in. */
function DoorGlyph({ icon: Icon, ink, className, glyphClassName }: {
  icon: LucideIcon;
  ink: string;
  className: string;
  glyphClassName: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg bg-lifted",
        ink,
        className,
      )}
    >
      <Icon className={glyphClassName} />
    </span>
  );
}

/**
 * A placement's artwork, in a frame of a fixed shape, so nothing around it
 * moves when the bytes arrive. Decorative: the door's own title and line say
 * what it is. Rounded by the frame it sits in.
 */
function Art({
  placement,
  frame,
  eager = false,
  className,
}: {
  placement: ArtPlacement;
  frame: ArtFrame;
  /** The doors sit in the first screen, so they load at once; the panels
   *  further down wait until they are near. */
  eager?: boolean;
  className?: string;
}) {
  const { aspect, sizes } = ART_FRAME[frame];
  return (
    // The frame clips, so the picture leaning in stays inside it. Every door
    // and panel leans its picture in when pointed at, the ones that open
    // nothing included (owner ruling, 2026-12-17; `COVER_HOVER_ZOOM`).
    <span className={cn("block w-full shrink-0 overflow-hidden bg-lifted", aspect, className)}>
      <Image
        src={ART_PICTURE[placement]}
        alt=""
        sizes={sizes}
        loading={eager ? "eager" : "lazy"}
        className={cn("h-full w-full", COVER_HOVER_ZOOM)}
      />
    </span>
  );
}

function DoorTile({ door, comingSoonLabel }: { door: Door; comingSoonLabel: string }) {
  const shape =
    "relative flex w-full flex-col rounded-xl border bg-card text-left";
  const body = (
    <>
      {/* The art runs edge to edge across the top, so it takes the tile's
          inner radius there. The tile does not clip it instead, because the
          "Coming soon" mark rides over the tile's top edge. */}
      <Art
        placement={door.key}
        frame={door.featureAction === undefined ? "tile" : "feature"}
        eager
        className="rounded-t-[calc(var(--radius-xl)-1px)]"
      />
      {/* The glyph and the title share a line, and the door's line runs
          under both, across the tile's full width, at every width: what a
          door says on a wide screen it says on a phone too (owner feedback,
          2026-12-14). The featured door words its way in at the end of the
          title's line. */}
      <span className="grid flex-1 grid-cols-[auto_minmax(0,1fr)_auto] content-start items-center gap-x-2.5 gap-y-1.5 p-3">
        <DoorGlyph icon={door.icon} ink={door.ink} className="h-8 w-8" glyphClassName="h-4.5 w-4.5" />
        <span
          className={cn(
            "min-w-0 text-sm font-semibold text-foreground",
            door.featureAction === undefined && "col-span-2",
          )}
        >
          {door.title}
        </span>
        {door.featureAction !== undefined && (
          <span className="flex items-center gap-1 text-sm font-semibold text-act">
            <span className="hidden sm:inline">{door.featureAction}</span>
            <ArrowRight className="h-4 w-4" aria-hidden />
          </span>
        )}
        <span className="col-span-3 text-xs text-muted-foreground">
          {door.description}
        </span>
      </span>
      {door.comingSoon === true && <ComingSoonBadge label={comingSoonLabel} />}
    </>
  );
  if (door.onClick === undefined) {
    return <div className={cn(shape, "group border-border")}>{body}</div>;
  }
  return (
    <button
      type="button"
      onClick={door.onClick}
      aria-pressed={door.active}
      className={cn(
        shape,
        "group transition-colors hover:bg-hover",
        door.active ? "border-act" : "border-border",
      )}
    >
      {body}
    </button>
  );
}

/** The mark on a door or a panel for something we do not sell yet, riding
 *  over its top edge at the right: one mark, so a door and the panel it
 *  scrolls to say "coming soon" the same way. Its box is `relative` and does
 *  not clip, and whatever holds it leaves room above for the overhang. */
function ComingSoonBadge({ label }: { label: string }) {
  return (
    <span className="absolute -top-2 right-3 rounded-full border border-act bg-background px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap uppercase tracking-wider text-act">
      {label}
    </span>
  );
}

/**
 * The coming-soon panels, placed among the shop's sections — after the weekly
 * clubs, before the camps.
 */
export function ShopComingSoonPanels() {
  const t = useTranslations("productBrowse");
  const comingSoon = t("doors.comingSoon");
  return (
    // The top padding leaves room for the badges' overhang.
    <div className="grid gap-4 pt-2 md:grid-cols-2">
      <ComingSoonPanel
        id={COMING_SOON_ANCHORS.parties}
        art="partiesPanel"
        name={t("comingSoon.parties.name")}
        comingSoon={comingSoon}
        title={t("comingSoon.parties.title")}
        body={t("comingSoon.parties.body")}
      />
      <ComingSoonPanel
        id={COMING_SOON_ANCHORS.gifts}
        art="giftsPanel"
        name={t("comingSoon.gifts.name")}
        comingSoon={comingSoon}
        title={t("comingSoon.gifts.title")}
        body={t("comingSoon.gifts.body")}
      />
    </div>
  );
}

function ComingSoonPanel({
  id,
  art,
  name,
  comingSoon,
  title,
  body,
}: {
  id: string;
  art: ArtPlacement;
  /** What it is, the same word as its door. */
  name: string;
  comingSoon: string;
  title: string;
  body: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      // Scrolled to by its door, so it stops clear of the sticky site header.
      // The art runs across the top at every width, the one place a 2:1
      // picture fills its frame on a phone and on a desktop alike (owner
      // ruling, 2026-12-14). It takes the panel's inner radius at the top
      // rather than the panel clipping it, because the badge rides over the
      // panel's top edge, as on the doors.
      className="group relative scroll-mt-[calc(var(--header-height)+1rem)] rounded-xl border border-border bg-card"
    >
      <Art
        placement={art}
        frame="wide"
        className="rounded-t-[calc(var(--radius-xl)-1px)]"
      />
      <ComingSoonBadge label={comingSoon} />
      <div className="flex flex-col items-start gap-3 p-5 sm:p-6">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {name}
        </p>
        <Heading level={2} step="section" id={`${id}-title`}>
          {title}
        </Heading>
        <p className="text-sm text-muted-foreground">{body}</p>
      </div>
    </section>
  );
}
