import { HydrationBoundary, QueryClient, dehydrate } from "@tanstack/react-query";
import { getLocale } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { ROUTES, type AppHrefObject } from "@/lib/constants/routes";
import { createClient } from "@/lib/supabase/server";
import {
  FamilyProductFeedService,
  type FamilyProductFeedResult,
} from "@/services/family-product-feed/family-product-feed.service";
import {
  familyProductFeedKeys,
} from "@/services/family-product-feed/family-product-feed.keys";
import {
  EnrollmentsService,
  type MyEnrollmentRow,
} from "@/services/enrollments/enrollments.service";
import type { SessionAudience } from "@/types";
import { FamilyProductPage } from "./FamilyProductPage";

/**
 * The server half of a family product page — the one entry point behind all eight
 * of `/parent/{clubs,camps,events,trials}/[id]` and `/gamer/{clubs,camps,events,trials}/[id]`.
 *
 * **Why it exists: without it a direct load paints a skeleton and nothing
 * else.** The page's reads are client queries, and a client query does not run
 * during SSR, so the server's HTML would be the loading state by construction
 * and the page would only assemble itself a round trip after the JavaScript
 * arrived. Doing the same reads here and handing the results down means the
 * first frame the browser paints is the finished page.
 *
 * **Six routes share this rather than each pasting the prefetch.** They differ
 * only in their URL prefix and in which audience they are — the data behind
 * them is the same, and one copy of it is one place to fix.
 *
 * **Two mechanisms, one per read, and the difference is not arbitrary.** The
 * feed is hydrated into the query cache because its hook fetches on its own and
 * a seeded cache is what stops it; the enrollment rows go down as a prop
 * because their hook *requires* `initialData` — every consumer prefetches them
 * for geometry, and the hook's signature is what makes forgetting impossible.
 */
export async function FamilyProductWorkspace({
  enrollmentId,
  audience,
}: {
  /** The id in the URL: an enrollment's, or one of its seats' on an older link. */
  enrollmentId: string;
  /** Which role's copy of the page this is — fixed by the URL prefix. */
  audience: SessionAudience;
}) {
  // Independently settled rather than one `Promise.all` over both, so a failure
  // on either side costs only its own read. They run concurrently regardless:
  // the page blocks on the slower of the two either way.
  const [feed, sessionRows] = await Promise.all([
    readFeed(enrollmentId),
    readSessionRows(audience),
  ]);

  // Only a refusal can be an older link: a seat id is no enrollment, so the
  // page read refuses it exactly as it refuses another family's id. Asked
  // after the refusal rather than before every load, so the ordinary visit
  // pays nothing for links that are rarely followed. Outside any `try`:
  // `redirect` throws to do its work.
  if (feed?.status === "unavailable" && feed.reason === "not_yours") {
    const target = await enrollmentPageOf(enrollmentId, audience);
    if (target !== null) redirect({ href: target, locale: await getLocale() });
  }

  // A refusal is seeded; a fault is not. `unavailable` is a real answer, and
  // caching it lets the not-found card paint on the first frame too. A read
  // that threw is a failure to find out and is left out of the cache entirely:
  // the shell then fetches on mount behind its skeleton, exactly as it does
  // without a prefetch. The write names the hook's own key factory, not a
  // literal — a key one segment off does not fail, it hydrates an entry nobody
  // asks for and the prefetch silently buys nothing. The result is plain JSON,
  // so it dehydrates unchanged.
  const queryClient = new QueryClient();
  if (feed !== null) {
    queryClient.setQueryData(familyProductFeedKeys.feed(enrollmentId), feed);
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <FamilyProductPage
        enrollmentId={enrollmentId}
        audience={audience}
        // `null` — the read failed — is handed on rather than flattened to
        // `[]`, so the shell can seed the cache as already stale and let the
        // client fetch the rows it could not get here.
        initialSessionRows={sessionRows}
      />
    </HydrationBoundary>
  );
}

/**
 * The page read for the id in the URL, or `null` when it failed.
 *
 * Neither a refusal nor a fault may take the route down, because neither is
 * something the page cannot render: a refusal is the not-found card, and a
 * fault is the client's own fetch behind the skeleton.
 */
async function readFeed(
  enrollmentId: string,
): Promise<FamilyProductFeedResult | null> {
  try {
    const supabase = await createClient();
    return await new FamilyProductFeedService(supabase).getProductFeed(
      enrollmentId,
    );
  } catch {
    return null;
  }
}

/**
 * Where an older link's seat id is redirected: its enrollment's page, in the
 * same role root. `null` when the id is no seat of the caller's family either,
 * or names an enrollment that has no page (never placed) — the refusal card
 * then stands, as it does for any id the caller may not read.
 *
 * The enrollment's page read supplies the product type the URL's segment is
 * built from, and it is also what decides whether there is a page to land on
 * at all, so a redirect never lands on a refusal.
 */
async function enrollmentPageOf(
  id: string,
  audience: SessionAudience,
): Promise<AppHrefObject | null> {
  try {
    const service = new FamilyProductFeedService(await createClient());
    const resolved = await service.resolveEnrollmentId(id);
    if (resolved === null || resolved === id) return null;
    const result = await service.getProductFeed(resolved);
    if (result.status !== "ok") return null;
    const productType = result.feed.product.product_type;
    return audience === "customer"
      ? ROUTES.customer.enrollment(productType, resolved)
      : ROUTES.gamer.enrollment(productType, resolved);
  } catch {
    // A fault while resolving leaves the refusal card, which is what the page
    // shows for any id it cannot read.
    return null;
  }
}

/**
 * The viewer's enrollment rows, for this enrollment's own billing
 * state: the failing-card flag and the paid-through instant a cancelled
 * membership clamps everything at.
 *
 * The whole set rather than this one row, because it is the *same read* under
 * the same cache key the dashboards use — so a click through from a badged card
 * arrives with the rows already warm, and the badge and the notice can never be
 * looking at two different answers.
 *
 * **`null` means the read failed, and that is emphatically not the same as no
 * rows.** An empty answer is a fact, and caching it as fresh is right. A
 * failure is the *absence* of an answer, and seeding it as though it were one
 * is how a cancelled enrollment silently loses its clamp: no rows means no
 * paid-through instant, which means no notice and a future block running past
 * the paid window — on a page that looks complete while being wrong, and that
 * (with a 60-second `staleTime` over seeded data) never corrects itself. The
 * distinction has to survive the trip for the shell to be able to mark the seed
 * stale, so it is carried rather than flattened.
 */
async function readSessionRows(
  audience: SessionAudience,
): Promise<MyEnrollmentRow[] | null> {
  try {
    const supabase = await createClient();
    return await new EnrollmentsService(supabase).getMyEnrollments(audience);
  } catch {
    return null;
  }
}
