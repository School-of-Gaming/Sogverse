import "server-only";
import { cookies } from "next/headers";
import { z } from "zod";
import { cancelCaseForRow } from "@/components/family/enrollment-rollup";
import type { CancelEnrolmentPlace } from "@/components/family/CancelEnrolmentForm";
import { readSessionProvenance } from "@/lib/auth";
import type { SupportedLocale } from "@/lib/constants/locales";
import { byFirstName } from "@/lib/family-order";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import { hasVoiceRoom } from "@/lib/products/delivery-mode";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserWithProfile } from "@/lib/supabase/server";
import {
  EnrollmentsService,
  type MyEnrollmentRow,
} from "@/services/enrollments/enrollments.service";
import { resolveFamilyWithAdmin } from "@/services/family/family.server";
import type { FamilyMember } from "@/services/family/family.contracts";
import { switchGateFor } from "@/services/family/switch-gate";

/** Whose place it is and in what, as the page speaks about it. */
interface PlaceNames {
  productName: string;
  /** Whose place it is, or `null` when it is the reader's own. */
  gamerFirstName: string | null;
}

/**
 * What the emailed cancel link's page renders, resolved on the server before
 * the first frame.
 *
 * - `cancel` — a place the reader can cancel: the shared cancel form.
 * - `endsOn` — a monthly place already set to stop. Nothing is left to cancel,
 *   and the page says when it runs out.
 * - `over` — the place has ended, or it is a free session that has already
 *   started: nothing to cancel any more.
 * - `switchToParent` — a child's session. The page asks for the parent's
 *   account, through the same gate every other switch pays.
 * - `unavailable` — everything else: an id that names no place this parent
 *   pays for (whether or not it exists), and a reader who is not a parent.
 *   **One state for all of them**, so the page never says whether an id it
 *   cannot show belongs to somebody.
 */
export type CancelLinkState =
  | { kind: "cancel"; place: CancelEnrolmentPlace }
  | ({ kind: "endsOn"; accessUntil: Date } & PlaceNames)
  | ({ kind: "over" } & PlaceNames)
  | {
      kind: "switchToParent";
      parent: FamilyMember;
      viewerFirstName: string;
      /** What leaving this child's session costs (`switchGateFor`). */
      gate: "pin" | "signOut";
    }
  | { kind: "unavailable" };

/**
 * A parent's answer, from the rows My SOG's enrollment cards read — the same
 * read, so the page and the card can never disagree about a place.
 *
 * The read returns a place while it holds a seat, and once it has ended only
 * if its participant came to a session. A place given up before its first
 * session is not in it, so a second press of an old link on one lands on
 * `unavailable` rather than `over`. Both say there is nothing to do here, and
 * telling them apart would take a read of its own for no change in what the
 * reader can do.
 */
export function cancelLinkStateForParent({
  enrollmentId,
  readerId,
  rows,
  now,
  locale,
}: {
  enrollmentId: string;
  readerId: string;
  rows: readonly MyEnrollmentRow[];
  now: Date;
  locale: SupportedLocale;
}): CancelLinkState {
  const row = rows.find((candidate) => candidate.enrollmentId === enrollmentId);
  if (row === undefined) return { kind: "unavailable" };

  const names: PlaceNames = {
    productName: resolveRequiredTranslation(row.product.translations, locale).name,
    // A product for adults seats the reader themselves; every other place is a
    // child's.
    gamerFirstName:
      row.participant.id === readerId ? null : row.participant.firstName,
  };

  const cancelCase = cancelCaseForRow(row, now);
  if (cancelCase === null) return { kind: "over", ...names };
  if (cancelCase.kind === "alreadyCancelled") {
    return { kind: "endsOn", accessUntil: cancelCase.accessUntil, ...names };
  }
  return {
    kind: "cancel",
    place: {
      cancelCase,
      ...names,
      hasOnlinePart: hasVoiceRoom(row.product.deliveryMode),
    },
  };
}

/**
 * The page's state for whoever is signed in.
 *
 * The proxy has already put a signed-in reader here, past the PIN for a parent:
 * the route is neither public nor PIN-exempt, and it sits outside every role
 * prefix so a child's session reaches it rather than being sent to their own
 * dashboard. A read that fails throws, and the page shows the app's error
 * rather than telling a parent their place cannot be found.
 *
 * Nothing here writes. Cancelling is the cancel route's, which repeats every
 * check this makes.
 */
export async function resolveCancelLink(
  enrollmentId: string,
  locale: SupportedLocale,
): Promise<CancelLinkState> {
  // Only an enrollment id is a place. Refusing anything else here also keeps
  // the id safe to put back into this page's own path, which the switch to a
  // parent navigates to.
  if (!z.string().uuid().safeParse(enrollmentId).success) {
    return { kind: "unavailable" };
  }

  const viewer = await getUserWithProfile();
  if (viewer === null || viewer.profile === null) {
    throw new Error("The cancel link page was reached without a readable profile");
  }
  const { user, profile } = viewer;

  if (profile.role === "customer") {
    const supabase = await createClient();
    const rows = await new EnrollmentsService(supabase).getMyEnrollments("customer");
    return cancelLinkStateForParent({
      enrollmentId,
      readerId: user.id,
      rows,
      now: new Date(),
      locale,
    });
  }

  if (profile.role === "gamer") {
    return switchStateForGamer(user.id, profile.first_name, locale);
  }

  // An admin or a Gedu holds no places.
  return { kind: "unavailable" };
}

/**
 * A child's session asks for the parent's account. Whose place the link is
 * for is deliberately not looked at: the switch is the same whichever child it
 * is, and the parent's own read answers once the page loads as them.
 *
 * The family comes through the admin resolver, as /select-profile reads it,
 * because a gamer's own RLS view does not reach their parent's profile. The
 * gate is read the way the switch route reads it, so the page asks for exactly
 * what the route will charge.
 */
async function switchStateForGamer(
  userId: string,
  viewerFirstName: string,
  locale: SupportedLocale,
): Promise<CancelLinkState> {
  const supabase = await createClient();
  const [family, { data }] = await Promise.all([
    resolveFamilyWithAdmin(createAdminClient(), userId, "gamer"),
    supabase.auth.getClaims(),
  ]);
  const claims = data?.claims;
  if (!claims?.sub) {
    throw new Error("The cancel link page lost the session it was reached with");
  }

  // The family UI links one parent to a child today, so the first is the one;
  // `/select-profile` makes the same choice for its own switch to a parent.
  const parent = family
    .filter((member) => member.role === "customer")
    .sort(byFirstName(locale))
    .at(0);
  // A child with no linked parent is the one case the family resolver answers
  // with the child alone; there is nobody to switch to.
  if (parent === undefined) return { kind: "unavailable" };

  const gate = switchGateFor(
    "gamer",
    await readSessionProvenance({ claims, cookies: await cookies() }),
  );
  // A gamer viewer with a known provenance is always charged one of the two.
  if (gate.kind !== "pin" && gate.kind !== "signOut") {
    throw new Error(`A gamer's switch gate resolved to ${gate.kind}`);
  }

  return { kind: "switchToParent", parent, viewerFirstName, gate: gate.kind };
}
