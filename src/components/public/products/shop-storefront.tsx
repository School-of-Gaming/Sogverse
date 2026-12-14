"use client";

import { useTranslations } from "next-intl";
import {
  ArrowRight,
  Cake,
  Check,
  Gamepad2,
  Gift,
  PartyPopper,
  Shirt,
  Tent,
  Ticket,
  type LucideIcon,
} from "lucide-react";
import { Heading } from "@sog/ui";
import { cn } from "@/lib/cn";
import type { ShopCategory } from "./shop-categories";
import { useShopCategories } from "./use-shop-categories";

// What stands above the shop's filters: the page's title with the few things
// we promise every family, and the doors into the catalogue — six tiles, and
// under them free sessions as the one door drawn full width. Shop-only — a
// school's page lists one municipality's clubs under its own title, so it has
// nothing for doors to split.
//
// Colour: the shop is a page where a parent is asked to pay, so it spends act
// as its one accent, and only where it marks state or an action — the trust
// list's ticks, a lit door's edge, the "Coming soon" marks, the free-session
// door's way in. The doors' glyphs are neutral until their artwork arrives,
// and the product-type colours are the admin's and stay there (owner rulings,
// 2026-12-14).

/** Where the doors for products we do not sell yet take the reader. */
export const COMING_SOON_ANCHORS = {
  parties: "shop-birthday-parties",
  gifts: "shop-gift-cards",
} as const;

/** Each category door's own glyph, saying what the category is: the admin's
 *  product-type glyphs, without their colours. */
const CATEGORY_ICON: Record<ShopCategory, LucideIcon> = {
  clubs: Gamepad2,
  camps: Tent,
  events: PartyPopper,
  trials: Ticket,
};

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
  key: string;
  icon: LucideIcon;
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
}

function ShopDoors() {
  const t = useTranslations("productBrowse");
  const { categories, toggleCategory, showOnly } = useShopCategories();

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
      icon: CATEGORY_ICON[category],
      title,
      description,
      active,
      onClick: () => (active ? toggleCategory(category) : showOnly(category)),
    } satisfies Door;
  };

  // A door for something we do not sell yet scrolls to its panel; it changes
  // no filter, because there is nothing for one to narrow. Merch has no panel
  // to scroll to, so its door goes nowhere and is drawn as a tile.
  const scrollTo = (id: string) => () =>
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  const trials = categoryDoor("trials", t("filters.typeTrials"), t("doors.trials"));
  const doors: Door[] = [
    categoryDoor("clubs", t("filters.typeClubs"), t("doors.clubs")),
    categoryDoor("camps", t("filters.typeCamps"), t("doors.camps")),
    categoryDoor("events", t("filters.typeEvents"), t("doors.events")),
    {
      key: "parties",
      icon: Cake,
      title: t("comingSoon.parties.name"),
      description: t("comingSoon.parties.line"),
      comingSoon: true,
      onClick: scrollTo(COMING_SOON_ANCHORS.parties),
    },
    {
      key: "gifts",
      icon: Gift,
      title: t("comingSoon.gifts.name"),
      description: t("comingSoon.gifts.line"),
      comingSoon: true,
      onClick: scrollTo(COMING_SOON_ANCHORS.gifts),
    },
    {
      key: "merch",
      icon: Shirt,
      title: t("comingSoon.merch.name"),
      description: t("comingSoon.merch.line"),
      comingSoon: true,
    },
  ];

  return (
    // A group, not a navigation landmark: most doors are filter toggles
    // (`aria-pressed`) rather than links.
    <div role="group" aria-label={t("doors.label")} className="space-y-6">
      {/* Two across on a phone, six across from `lg`. The tiles' own top
          padding leaves room for a "Coming soon" mark riding over their top
          edge. */}
      <ul className="grid grid-cols-2 gap-3 pt-2 lg:grid-cols-6">
        {doors.map((door) => (
          <li key={door.key} className="flex">
            <DoorTile door={door} comingSoonLabel={t("doors.comingSoon")} />
          </li>
        ))}
      </ul>
      <FreeSessionsDoor
        icon={trials.icon}
        title={trials.title}
        description={trials.description}
        active={trials.active}
        onClick={trials.onClick}
        action={t("doors.trialsAction")}
      />
    </div>
  );
}

/** A door's glyph tile. Its glyph is the quiet ink, so per SOG-UI's glyph-tile
 *  rule it has no hue to draw and keeps the plain lifted fill. Sized by the
 *  door it sits in. */
function DoorGlyph({ icon: Icon, className, glyphClassName }: {
  icon: LucideIcon;
  className: string;
  glyphClassName: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg bg-lifted text-muted-foreground",
        className,
      )}
    >
      <Icon className={glyphClassName} />
    </span>
  );
}

function DoorTile({ door, comingSoonLabel }: { door: Door; comingSoonLabel: string }) {
  const shape = cn(
    "relative flex w-full items-center gap-3 rounded-xl border bg-card p-3 text-left lg:flex-col lg:items-start lg:p-4",
    // Below `lg` the title sits level with the "Coming soon" mark on the top
    // edge, so the tile pads its top clear of the mark, and its bottom the
    // same, to keep its title level with the neighbouring tile's.
    door.comingSoon === true && "py-5 lg:py-4",
  );
  const body = (
    <>
      <DoorGlyph icon={door.icon} className="h-9 w-9" glyphClassName="h-5 w-5" />
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-foreground">
          {door.title}
        </span>
        {/* The line under the title is for a wide screen, where the doors
            are the first thing read. On a phone the title says enough and
            six two-line tiles would push the cards a screen further down. */}
        <span className="mt-1 hidden text-xs text-muted-foreground lg:block">
          {door.description}
        </span>
      </span>
      {door.comingSoon === true && (
        <span className="absolute -top-2 right-3 rounded-full border border-act bg-background px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap uppercase tracking-wider text-act">
          {comingSoonLabel}
        </span>
      )}
    </>
  );
  if (door.onClick === undefined) {
    return <div className={cn(shape, "border-border")}>{body}</div>;
  }
  return (
    <button
      type="button"
      onClick={door.onClick}
      aria-pressed={door.active}
      className={cn(
        shape,
        "transition-colors hover:bg-hover",
        door.active ? "border-act" : "border-border",
      )}
    >
      {body}
    </button>
  );
}

/**
 * Free sessions, the shop's one door drawn full width: the way in we most want
 * a new family to take. It is a category door like the tiles above it, lit and
 * closed the same way, and its line shows at every width, since it is the one
 * door with the room for it.
 */
function FreeSessionsDoor({
  icon,
  title,
  description,
  active,
  onClick,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  active: boolean;
  onClick: () => void;
  /** The way in, beside the arrow from `sm`. */
  action: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      // On a phone the glyph, the title and the arrow share the first row and
      // the line takes the full width under them; from `sm` the line sits
      // under the title, between the glyph and the way in.
      className={cn(
        "grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-4 text-left transition-colors hover:bg-hover sm:gap-x-4 sm:gap-y-0.5 sm:p-5",
        active ? "border-act" : "border-border",
      )}
    >
      <DoorGlyph icon={icon} className="h-11 w-11 sm:row-span-2" glyphClassName="h-6 w-6" />
      <span className="min-w-0 font-semibold text-foreground">{title}</span>
      {/* On a phone the arrow alone: the label would crowd the title. */}
      <span className="flex items-center gap-1.5 text-sm font-semibold text-act sm:row-span-2">
        <span className="hidden sm:inline">{action}</span>
        <ArrowRight className="h-5 w-5" aria-hidden />
      </span>
      <span className="col-span-3 text-sm text-muted-foreground sm:col-span-1 sm:col-start-2">
        {description}
      </span>
    </button>
  );
}

/**
 * The coming-soon panels, placed among the shop's sections — after the weekly
 * clubs, before the camps.
 */
export function ShopComingSoonPanels() {
  const t = useTranslations("productBrowse.comingSoon");
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <ComingSoonPanel
        id={COMING_SOON_ANCHORS.parties}
        eyebrow={t("parties.eyebrow")}
        title={t("parties.title")}
        body={t("parties.body")}
      />
      <ComingSoonPanel
        id={COMING_SOON_ANCHORS.gifts}
        eyebrow={t("gifts.eyebrow")}
        title={t("gifts.title")}
        body={t("gifts.body")}
      />
    </div>
  );
}

function ComingSoonPanel({
  id,
  eyebrow,
  title,
  body,
}: {
  id: string;
  eyebrow: string;
  title: string;
  body: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      // Scrolled to by its door, so it stops clear of the sticky site header.
      className="flex scroll-mt-[calc(var(--header-height)+1rem)] flex-col items-start gap-3 rounded-xl border border-border bg-card p-5 sm:p-6"
    >
      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {eyebrow}
      </p>
      <Heading level={2} step="section" id={`${id}-title`}>
        {title}
      </Heading>
      <p className="text-sm text-muted-foreground">{body}</p>
    </section>
  );
}
