"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { ROUTES } from "@/lib/constants/routes";
import { selectClubsInMunicipality } from "@/lib/schools/municipalities";
import {
  useVisibleProductsByTypes,
} from "@/services/products/products.queries";
import {
  useSeatCounts,
} from "@/services/enrollments/enrollments.queries";
import {
  type SeatCounts,
} from "@/services/enrollments/enrollments.service";
import type { ProductBrowseRow } from "@/types";
import { BrowseSearchProvider } from "@/components/public/products/browse-search";
import { ProductBrowseResults } from "@/components/public/products/product-browse-results";
import { Heading } from "@sog/ui";

// The per-municipality clubs page (`/schools/<slug>`). A shop browse page
// narrowed to one municipality: same filters + card grid (via
// <ProductBrowseResults>), less the filters a school page withholds — Type,
// Audience and Price, because everything here is a municipality club; the
// reasons are written beside that decision in `browse-surface.ts`. One
// unheaded section, so the grid reads as a plain grid under this page's own h1
// rather than repeating "Clubs" beneath it.
//
// The page only renders for a municipality that runs clubs — the route 404s
// otherwise (see `[municipalityName]/page.tsx`) — so there's no bespoke empty
// state here; a transient client refetch returning nothing falls back to
// <ProductBrowseResults>'s generic empty card.
//
// `initialProducts` is *every* visible municipality club (the same set the
// /schools page fetches), so it seeds React Query's `["municipality_club"]`
// cache exactly and the client refetch is flicker-free. Narrowing to this
// municipality happens client-side through the shared resolved-membership
// helper — the same rule the server prefetch and the /schools list use, so all
// three agree. It has to be a resolution rather than a `location_id` match:
// this municipality's clubs are anchored at two levels (the municipality itself
// when online, a site inside it when in-person), and an equality test would
// keep only the online ones. Delivery mode is filtered separately, by the
// filters' Format row.
interface MunicipalityClubsBrowseProps {
  municipalityId: string;
  /** The slug the user is on (the URL param), used to build child detail-page
   *  URLs so they stay in this municipality's namespace. */
  municipalitySlug: string;
  /** Display name in the viewer's locale, for the heading copy. */
  municipalityName: string;
  /** Every visible municipality club (server-prefetched), not just this one's. */
  initialProducts: ProductBrowseRow[];
  /** Seat counts for *this* municipality's clubs (server-prefetched). */
  initialCounts: SeatCounts[];
}

export function MunicipalityClubsBrowse({
  municipalityId,
  municipalitySlug,
  municipalityName,
  initialProducts,
  initialCounts,
}: MunicipalityClubsBrowseProps) {
  const t = useTranslations("schools.municipality");

  const { data: allClubs } = useVisibleProductsByTypes(["municipality_club"], {
    initialData: initialProducts,
  });
  const clubs = useMemo(
    () => selectClubsInMunicipality(allClubs ?? [], municipalityId),
    [allClubs, municipalityId],
  );

  const { data: counts } = useSeatCounts(clubs, {
    initialData: initialCounts,
  });

  const sections = useMemo(
    () => [{ id: "municipality-clubs", kind: "clubs" as const, products: clubs }],
    [clubs],
  );

  return (
    <div className="py-8 sm:py-12">
      {/* The heading is a centred reading column over the results' wider
          centred column (see <ProductBrowseResults>), so the two share one
          centre and the heading reads as a title over the cards. */}
      <header className="mx-auto max-w-3xl px-4 text-center">
        <Heading level={1} step="section" align="center">
          {t("heading", { name: municipalityName })}
        </Heading>
      </header>

      <div className="mt-8">
        <BrowseSearchProvider>
          <ProductBrowseResults
            sections={sections}
            counts={counts ?? []}
            surface="municipality"
            productHref={(id) =>
              ROUTES.schoolMunicipalityProduct(municipalitySlug, id)
            }
            municipalityScoped
          />
        </BrowseSearchProvider>
      </div>
    </div>
  );
}
