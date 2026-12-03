"use client";

import { useTranslations } from "next-intl";
import { Cake, Check, Gift, Play, Shirt, type LucideIcon } from "lucide-react";
import { Heading } from "@sog/ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useRegisterInterest } from "./register-interest";
import { ProductTypeTile, productTypeEdge } from "./product-type-mark";
import { CATEGORY_TYPE, type ShopCategory } from "./shop-categories";
import type { ProductType } from "@/types";
import { useBrowseFilters } from "./use-browse-filters";
import { useShopCategories } from "./use-shop-categories";

// What stands above the shop's filters: the page's title with the few things
// we promise every family, the doors into the catalogue, and the merch strip.
// Shop-only — a school's page lists one municipality's clubs under its own
// title, so it has nothing for doors to split.
//
// Colour: the shop is a page where a parent is asked to pay, so it spends act
// as its one accent — the trust list's ticks, a lit door's edge, the "New"
// marks. The doors that are product types are the exception, an owner-requested
// experiment departing from the "admin-only" note on `PRODUCT_KIND_GRAMMAR`
// pending his ruling (`product-type-mark.tsx`): they wear their type's glyph
// tile, and lit, their type's hue on the door's edge in place of act.

/** Where the doors for products we do not sell yet take the reader. */
export const COMING_SOON_ANCHORS = {
  parties: "shop-birthday-parties",
  gifts: "shop-gift-cards",
} as const;

export function ShopLead() {
  return (
    <div className="mb-6 space-y-6">
      <ShopHero />
      <ShopDoors />
      <MerchStrip />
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

type Door = {
  key: string;
  title: string;
  description: string;
  /** Whether the door is the view on screen. Absent on a door that only
   *  scrolls, which has no on or off. */
  active?: boolean;
  isNew?: boolean;
  onClick: () => void;
} & (
  /** A door into one product type wears that type's glyph tile. */
  | { productType: ProductType }
  /** Any other door keeps a neutral tile with its own glyph. */
  | { icon: LucideIcon }
);

function ShopDoors() {
  const t = useTranslations("productBrowse");
  const { categories, toggleCategory, showOnly } = useShopCategories();
  const { price, togglePrice } = useBrowseFilters();

  // A category door shows just that category; the lit door closes again,
  // back to everything. The words are the Type filter's own, so a door and the
  // chip it lights in the filter summary say the same thing.
  const categoryDoor = (
    category: ShopCategory,
    title: string,
    description: string,
  ): Door => {
    const active = categories.includes(category);
    return {
      key: category,
      productType: CATEGORY_TYPE[category],
      title,
      description,
      active,
      onClick: () => (active ? toggleCategory(category) : showOnly(category)),
    };
  };

  // A door for something we do not sell yet scrolls to its panel; it changes
  // no filter, because there is nothing for one to narrow.
  const scrollTo = (id: string) => () =>
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  const doors: Door[] = [
    categoryDoor("clubs", t("filters.typeClubs"), t("doors.clubs")),
    categoryDoor("camps", t("filters.typeCamps"), t("doors.camps")),
    {
      // Try for free is the Price row's Free chip under a parent's words.
      key: "free",
      icon: Play,
      title: t("doors.freeTitle"),
      description: t("doors.free"),
      active: price === "free",
      onClick: () => togglePrice("free"),
    },
    categoryDoor("events", t("filters.typeEvents"), t("doors.events")),
    {
      key: "parties",
      icon: Cake,
      title: t("comingSoon.parties.name"),
      description: t("comingSoon.label"),
      isNew: true,
      onClick: scrollTo(COMING_SOON_ANCHORS.parties),
    },
    {
      key: "gifts",
      icon: Gift,
      title: t("comingSoon.gifts.name"),
      description: t("comingSoon.label"),
      isNew: true,
      onClick: scrollTo(COMING_SOON_ANCHORS.gifts),
    },
  ];

  return (
    // A group, not a navigation landmark: most doors are filter toggles
    // (`aria-pressed`) rather than links.
    <div role="group" aria-label={t("doors.label")}>
      {/* Two across on a phone, six across from `lg`. The tiles' own top
          padding leaves room for a "New" mark riding over their top edge. */}
      <ul className="grid grid-cols-2 gap-3 pt-2 lg:grid-cols-6">
        {doors.map((door) => (
          <li key={door.key} className="flex">
            <DoorTile door={door} newLabel={t("doors.new")} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function DoorTile({ door, newLabel }: { door: Door; newLabel: string }) {
  // A lit door's edge is its type's hue where it has one, act where it has not.
  const litEdge = "productType" in door ? productTypeEdge(door.productType) : "border-act";
  return (
    <button
      type="button"
      onClick={door.onClick}
      aria-pressed={door.active}
      className={cn(
        "relative flex w-full items-center gap-3 rounded-xl border bg-card p-3 text-left transition-colors hover:bg-hover lg:flex-col lg:items-start lg:p-4",
        door.active ? litEdge : "border-border",
      )}
    >
      {"icon" in door ? (
        // A lit neutral door draws its glyph tile in act too, so the door on
        // screen is the one with colour in it, not only the one with a
        // brighter edge. A product type's tile is coloured lit or not.
        <span
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-lifted",
            door.active ? "border-act text-act" : "border-transparent text-muted-foreground",
          )}
        >
          <door.icon className="h-5 w-5" aria-hidden />
        </span>
      ) : (
        <ProductTypeTile
          productType={door.productType}
          className="h-9 w-9 rounded-lg"
          glyphClassName="h-5 w-5"
        />
      )}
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
      {door.isNew && (
        <span className="absolute -top-2 right-3 rounded-full border border-act bg-background px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-act">
          {newLabel}
        </span>
      )}
    </button>
  );
}

function MerchStrip() {
  const t = useTranslations("productBrowse.comingSoon");
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
      <Shirt className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 text-sm text-foreground">{t("merch")}</p>
      <NotifyMeButton about={t("merchName")} />
    </div>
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
      {/* The party panel takes world on its edge: the one second colour this
          page spends, to set the one celebration on it apart from the
          catalogue around it. It carries no trust or safety copy, which is
          the line world never crosses on a parent's page. */}
      <ComingSoonPanel
        id={COMING_SOON_ANCHORS.parties}
        edgeClassName="border-world"
        eyebrow={t("parties.eyebrow")}
        title={t("parties.title")}
        body={t("parties.body")}
        about={t("parties.name")}
      />
      <ComingSoonPanel
        id={COMING_SOON_ANCHORS.gifts}
        edgeClassName="border-border"
        eyebrow={t("gifts.eyebrow")}
        title={t("gifts.title")}
        body={t("gifts.body")}
        about={t("gifts.name")}
      />
    </div>
  );
}

function ComingSoonPanel({
  id,
  edgeClassName,
  eyebrow,
  title,
  body,
  about,
}: {
  id: string;
  edgeClassName: string;
  eyebrow: string;
  title: string;
  body: string;
  /** What Notify me is about, as the form names it. */
  about: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      // Scrolled to by its door, so it stops clear of the sticky site header.
      className={cn(
        "flex scroll-mt-[calc(var(--header-height)+1rem)] flex-col items-start gap-3 rounded-xl border bg-card p-5 sm:p-6",
        edgeClassName,
      )}
    >
      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {eyebrow}
      </p>
      <Heading level={2} step="section" id={`${id}-title`}>
        {title}
      </Heading>
      <p className="text-sm text-muted-foreground">{body}</p>
      <NotifyMeButton about={about} />
    </section>
  );
}

/**
 * Notify me, for a product we do not sell yet: opens the register-interest
 * form, already about that product.
 */
function NotifyMeButton({ about }: { about: string }) {
  const t = useTranslations("productBrowse.comingSoon");
  const openInterest = useRegisterInterest();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="shrink-0"
      onClick={() => openInterest({ kind: "comingSoon", tag: about })}
    >
      {t("notifyMe")}
    </Button>
  );
}
