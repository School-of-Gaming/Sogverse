import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { VoiceSessionPage } from "@/components/voice/VoiceSessionPage";
import { ROLE_DASHBOARD_PATHS } from "@/lib/constants/roles";
import { resolveInternalPath } from "@/lib/navigation/internal-path";
import { getUserWithProfile } from "@/lib/supabase/server";
import { redirectToSignIn } from "@/lib/navigation/return-target.server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("metadata.pages");
  return { title: t("voiceSession") };
}

/**
 * Authenticated group voice room. The `[id]` segment is
 * `product_groups.id` — the token endpoint derives the Daily room name
 * from the group + current session window, so there is no DB-side voice
 * room row to look up.
 *
 * Shared across gamers (participants), gedus (moderators of their assigned
 * product, including sister groups), and admins (moderators everywhere).
 * The proxy gates this branch behind a session via
 * `AUTH_REQUIRED_VOICE_PREFIX`; the token endpoint at `/api/voice/token`
 * does the role + assignment authorization and decides moderator rights.
 *
 * `backHref` defaults to the viewer's role-specific dashboard so leaving
 * the room lands them where their Sessions section lives. A `?back=<internal
 * path>` query overrides it, and the shared Join button puts one on every
 * link it renders: normally the page the user launched from, and on gedu
 * surfaces the group's own workspace, so a gedu leaving a room lands on the
 * feed they are about to write up rather than wherever they happened to click
 * Join. The value is run through `resolveInternalPath`, which accepts it only
 * if it resolves to a same-origin path (rejecting `//host`, `/\host`, absolute
 * URLs, etc.) so this surface can't be turned into an open redirect —
 * `backHref` is fed straight to `window.location.href` on leave.
 *
 * Every signed-in role may land here, customers included: a parent holding
 * their *own* seat on a for-parents product joins directly (their child's
 * seat still goes through `SwitchProfileDialog`, which swaps the session to
 * the gamer first). This page deliberately does no membership check of its
 * own — the token route is the boundary, and it refuses a caller with no
 * live seat in the group whatever their role. A page-level role
 * redirect here would be a second, weaker copy of that gate: it would let a
 * seatless *gamer* through while bouncing a seated parent.
 */
export default async function VoiceGroupSessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ back?: string | string[] }>;
}) {
  const { id } = await params;
  const sp = await searchParams;

  // The proxy lets only a signed-in visitor this far, so no session here means
  // it ended between the proxy and this render; sign-in brings them back.
  const result = await getUserWithProfile();
  if (result === null) {
    return redirectToSignIn();
  }

  // A failed profile read under a live session is thrown to the error
  // boundary, where a reload retries it. Sending it to sign-in would loop: the
  // proxy sends a signed-in visitor straight back here. Every resolved role is
  // allowed through — the token route decides who actually gets into the room.
  if (result.profile === null) {
    throw new Error("The voice room could not read the signed-in profile");
  }
  const { role } = result.profile;

  const backHref = resolveInternalPath(sp.back, ROLE_DASHBOARD_PATHS[role]);

  return (
    <VoiceSessionPage
      groupId={id}
      backHref={backHref}
      // The role is already resolved here, so the question of who is asked how
      // the session went is answered once, server-side, rather than derived a
      // second time in the browser.
      askForFeedback={role === "gamer"}
    />
  );
}
