import { PRODUCT_TYPE_PRESENTATION } from "@/components/admin/dashboard/product-type-presentation";
import { cn } from "@/lib/cn";
import type { ProductType } from "@/types";

// EXPERIMENT, requested by the owner and pending his ruling: the product-type
// colours, which SOG-UI's tone grammar (`PRODUCT_KIND_GRAMMAR` in
// `packages/sog-ui/src/tokens/grammar.ts`) and the admin presentation it feeds
// call admin-only, are spent here on the public shop and school pages — on the
// shop's doors, its section headings, and the when line of every card and row.
// Only who may see them departs from the rule; how they are drawn does not: the
// glyph inked in its family at full value, a tile that is the lifted neutral
// with an edge in that hue, and a label always beside the mark. Revert this
// file and its call sites together if the ruling goes the other way.
//
// Trials take the grammar's trial row as it stands: the club's glow, told apart
// by the ticket glyph. The grammar settles that shared family for admin
// surfaces only, and names the first family-facing surface as the place it is
// reopened, so the same ruling decides whether a trial keeps it here.

/** A product type's glyph, inked in its family. Decorative: a label is always beside it. */
export function ProductTypeGlyph({
  productType,
  className,
}: {
  productType: ProductType;
  className?: string;
}) {
  const { icon: Icon, text } = PRODUCT_TYPE_PRESENTATION[productType];
  return <Icon className={cn(text, className)} aria-hidden />;
}

/** A product type's glyph tile: the lifted neutral, edged in the glyph's hue. */
export function ProductTypeTile({
  productType,
  className,
  glyphClassName,
}: {
  productType: ProductType;
  /** The tile's size and corner radius. */
  className?: string;
  /** The glyph's size. */
  glyphClassName?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center border bg-lifted",
        PRODUCT_TYPE_PRESENTATION[productType].border,
        className,
      )}
    >
      <ProductTypeGlyph productType={productType} className={glyphClassName} />
    </span>
  );
}

/** A product type's hue as an edge, for an object that is not a glyph tile. */
export function productTypeEdge(productType: ProductType): string {
  return PRODUCT_TYPE_PRESENTATION[productType].border;
}
