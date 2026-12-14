"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@/i18n/navigation";
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "next-intl";
import { Card, CardContent } from "@/components/ui/card";
import type { GameAccountStatus } from "@/components/game-account";
import {
  GroupWorkspace,
  type RosterMemberFlair,
} from "@/components/group-workspace/GroupWorkspace";
import { deriveRosterFlairMaps } from "@/components/group-workspace/derive-roster-flair";
import { createGameUsernameSave } from "@/components/group-workspace/game-username-save";
import type { GroupNotesDraft } from "@/components/group-workspace/GroupNotesPanel";
import { createSessionEntrySaves } from "@/components/group-workspace/session-entry-saves";
import type { SiteNotesDraft } from "@/components/group-workspace/SitePanel";
import type { MemberPause } from "@/components/group-workspace/types";
import {
  nextSessionRegisterSize,
  resolveFeedMembers,
  resolvePlacements,
} from "@/components/gedu/session-feed";
import { showsNewcomerBadge } from "@/components/member-flair";
import type { SetSessionSubstitutionDraft } from "@/components/admin/products/session-staffing-editor";
import {
  AdminCancelledSessionMenu,
  AdminSessionMenu,
  type SessionExistingRecord,
} from "@/components/admin/products/session-cancellation";
import { buildGeduSessionFeed } from "@/lib/gedu-session-feed";
import { sessionEntryId } from "@/lib/session-occurrence";
import { markCancelled } from "@/lib/voice-window";
import { ROUTES } from "@/lib/constants/routes";
import { useNow } from "@/providers";
import {
  useAdminAddSessionImage,
  useAdminCancelSession,
  useAdminDeleteSessionImage,
  useAdminEmailSessionReport,
  useAdminProductSessions,
  useAdminRecordAttendance,
  useAdminRestoreSession,
  useAdminSetGroupNotes,
  useAdminSetSessionNotes,
  useAdminSetSiteNotes,
} from "@/services/admin-sessions/admin-sessions.queries";
import {
  adminSessionKeys,
} from "@/services/admin-sessions/admin-sessions.keys";
import {
  type AdminProductSessions,
  type AdminSessionGroup,
} from "@/services/admin-sessions/admin-sessions.contracts";
import {
  resolveGamerPhotoConsents,
} from "@/services/gamer-photo-consents/resolve-gamer-photo-consents";
import {
  useGamerPhotoConsentsForGamers,
} from "@/services/gamer-photo-consents/gamer-photo-consents.queries";
import {
  useProductGamerPhotoConsentTypes,
} from "@/services/gamer-photo-consents/product-gamer-photo-consents.queries";
import {
  useGeduGroupFeed,
} from "@/services/gedu-sessions/gedu-sessions.queries";
import {
  type GeduGroupFeed,
} from "@/services/gedu-sessions/gedu-sessions.contracts";
import { useProductGroups } from "@/services/groups/groups.queries";
import {
  useSetGamerGroupCreations,
  useSetGamerGroupNote,
} from "@/services/member-flair/member-flair.queries";
import {
  useUpdateGroupMemberMinecraft,
} from "@/services/minecraft/minecraft.queries";
import { useProductAdmin } from "@/services/products/products.queries";
import {
  type ProductAdminDetailRow,
} from "@/services/products/products.service";
import {
  useRobloxRenders,
  useUpdateGroupMemberRoblox,
} from "@/services/roblox/roblox.queries";
import {
  useClearSessionSubstitution,
  useSetSessionSubstitution,
  useWithdrawSessionSubstitutionRequestAsAdmin,
} from "@/services/session-substitution/session-substitution.queries";
import type {
  GeduAssignedProduct,
  ProductGroupsSnapshot,
  ProductType,
} from "@/types";
import type { DatedSessionFeedEntry } from "@/components/gedu/session-feed";
import { platformForTopic } from "@/lib/products/topics";
import { sessionRequirements } from "@/lib/products/session-requirements";
import type { AppHref } from "@/lib/constants/routes";

interface AdminGroupDetailsPageProps {
  productType: ProductType;
  productId: string;
  groupId: string;
}

/**
 * One group of one product, as an **admin** sees it — which is to say exactly
 * as the gedu teaching it sees it.
 *
 * **One body, two shells.** The page under the chrome is `GroupWorkspace`, the
 * same component `/gedu/clubs|camps|events/[id]` renders: the same masthead,
 * the same standing notes, the same reference rail with its roster, its
 * newcomer badges and its per-gamer dialogs, and the same session timeline with its
 * registers and its Send. Nothing here is an
 * admin-styled copy of any of it. The admin's view of a group used to be a
 * re-composition at the foot of the product page — a group selector in front of
 * a subset of the same components — and it was a second arrangement of the same
 * material that could only ever drift from the first. A per-group page cannot:
 * whatever a gedu's workspace grows, this grows with it.
 *
 * **What the shell owns is where the data comes from, and it comes from two
 * documents rather than one.**
 *
 * - The **admin product session record** answers the product's schedule, its
 *   timezone, its site and every group's stored sessions and standing notes.
 *   It is the document the admin write hooks below invalidate, which is what
 *   makes a saved report, a ticked register or an edited note repaint the card
 *   it was made on.
 * - The **group feed** answers who is in this group — the roster, and with it
 *   the staff-only flair. That is the copy a note write invalidates, so a note
 *   written here reaches the gedu's own page and the voice room without a
 *   reload, and theirs reaches this one.
 *
 * Two other reads ride along and are almost always already answered: the admin
 * product row (for the topic, which decides which game identity the roster
 * draws) and the groups snapshot (for each group's gedus). An admin reaches
 * this page from the product details page, which has read both under the same
 * keys.
 *
 * **The newcomer badge is drawn here.** An earlier decision kept it off every
 * admin surface; this page supersedes that for the one surface whose whole
 * claim is that an admin sees what a gedu sees. The clubs-only gate is the
 * gedu shell's, unchanged and in the same place — the shell, never the row.
 */
export function AdminGroupDetailsPage({
  productType,
  productId,
  groupId,
}: AdminGroupDetailsPageProps) {
  const t = useTranslations("admin.products");
  const s = useTranslations("admin.products.sessions");
  const backHref = ROUTES.admin.product(productType, productId);
  // This page's own route — where leaving a voice room joined from here lands,
  // instead of the body's gedu-workspace default (which the proxy would bounce
  // an admin off, via /gedu, onto /admin and away from this group).
  const selfHref = ROUTES.admin.productGroup(productType, productId, groupId);

  const product = useProductAdmin(productId);
  const sessions = useAdminProductSessions(productId);
  const feed = useGeduGroupFeed(groupId);
  const groups = useProductGroups(productId);

  /**
   * Every read is settled before a word of the body is painted.
   *
   * The session record is the slow one — a term of sessions for every group on
   * the product — so the wait is announced immediately with a structured
   * skeleton rather than discovered by a timer. The other three are folded into
   * the same gate deliberately: each of them feeds something *inside* the body
   * (the roster, the gedu chips, the game identity on a row), so letting one
   * land late would grow a card under whoever is reading it.
   */
  if (
    product.isPending ||
    sessions.isPending ||
    feed.isPending ||
    groups.isPending
  ) {
    return (
      <PageFrame backHref={backHref}>
        <GroupDetailsSkeleton />
      </PageFrame>
    );
  }

  if (!product.data) {
    return (
      <PageFrame backHref={backHref}>
        <NoticeCard>{t("detailsPage.notFound")}</NoticeCard>
      </PageFrame>
    );
  }

  const group = sessions.data?.groups.find(
    (candidate) => candidate.id === groupId,
  );

  // One answer for three different misses — the record failed to load, the URL
  // names a group this product does not have, or the feed refused. All three
  // leave the page with nothing to show for this group, and none of them is
  // something an admin can act on beyond trying again.
  if (sessions.data === undefined || group === undefined || !feed.data) {
    return (
      <PageFrame backHref={backHref}>
        <NoticeCard>{s("loadFailed")}</NoticeCard>
      </PageFrame>
    );
  }

  return (
    <PageFrame backHref={backHref}>
      <Workspace
        product={product.data}
        sessions={sessions.data}
        group={group}
        feed={feed.data}
        snapshot={groups.data}
        selfHref={selfHref}
      />
    </PageFrame>
  );
}

/**
 * The page's own chrome: a back link to the product this group belongs to, and
 * whatever the state below it turned out to be.
 *
 * Hardcoded copy and a hardcoded destination, so it is readable and clickable
 * from the first frame and lands on the pixel it will still be on once four
 * reads have settled.
 */
function PageFrame({
  backHref,
  children,
}: {
  backHref: AppHref;
  children: React.ReactNode;
}) {
  const c = useTranslations("common");

  return (
    <div className="space-y-2" data-reserve-scroll-gutter>
      <Link
        href={backHref}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        {c("back")}
      </Link>
      {children}
    </div>
  );
}

/** Whether a stored note holds anything once whitespace is set aside. */
function hasText(value: string | null): boolean {
  return value !== null && value.trim() !== "";
}

function NoticeCard({ children }: { children: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="py-8 text-center text-muted-foreground">
        {children}
      </CardContent>
    </Card>
  );
}

/**
 * The workspace while its reads are in the air — ghosts in the shape of the
 * masthead, the standing notes, the timeline and the rail beside it.
 *
 * Nothing here survives into the loaded state, which is what makes the swap
 * free of the layout rule: the bars are not moved, they are replaced.
 */
function GroupDetailsSkeleton() {
  const s = useTranslations("admin.products.sessions");

  return (
    <div className="mx-auto max-w-7xl py-6 sm:py-10">
      {/* The bars say nothing to a screen reader, so the wait is announced in
          words instead. */}
      <p role="status" className="sr-only">
        {s("loading")}
      </p>

      <div aria-hidden>
        <header className="space-y-2 border-b border-border pb-5">
          <div className="h-3 w-16 animate-pulse rounded bg-lifted" />
          <div className="h-8 w-72 max-w-full animate-pulse rounded-md bg-lifted" />
          <div className="h-4 w-48 animate-pulse rounded bg-lifted" />
        </header>

        <div className="mt-6 h-32 animate-pulse rounded-lg border border-border bg-lifted" />

        <div className="mt-6 grid items-start gap-6 lg:grid-cols-3 lg:gap-8">
          <div className="min-w-0 space-y-3 lg:col-span-2">
            {[0, 1, 2, 3].map((row) => (
              <div
                key={row}
                className="h-24 animate-pulse rounded-lg border border-border bg-lifted"
              />
            ))}
          </div>
          <aside className="min-w-0 space-y-4">
            <div className="h-64 animate-pulse rounded-lg border border-border bg-lifted" />
            <div className="h-32 animate-pulse rounded-lg border border-border bg-lifted" />
          </aside>
        </div>
      </div>
    </div>
  );
}

/**
 * Everything loaded: fold four documents into the one shape the shared body
 * takes, own the editors' open/closed state, and hand every save to the write
 * behind it.
 *
 * Split from the shell above so the hooks below can be written against non-null
 * data rather than around it — there is no branch in here about whether the
 * group exists.
 */
function Workspace({
  product,
  sessions,
  group,
  feed,
  snapshot,
  selfHref,
}: {
  product: ProductAdminDetailRow;
  sessions: AdminProductSessions;
  /** This page's group, already found in the record above by the shell. */
  group: AdminSessionGroup;
  feed: GeduGroupFeed;
  /** This page's own route — handed to the body as the voice rooms' way back. */
  selfHref: AppHref;
  /**
   * The admin groups snapshot, and the only source on this page for who teaches
   * each group. `undefined` when that read failed, which renders every group's
   * gedu list as empty rather than failing the page — the roster, the notes and
   * the sessions are all still true, and this is the one fact that is not.
   */
  snapshot: ProductGroupsSnapshot | undefined;
}) {
  const s = useTranslations("admin.products.sessions");
  const liveNow = useNow();
  const queryClient = useQueryClient();
  const groupId = group.id;
  const productId = product.id;

  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  /**
   * The clock the feed was built against while an editor is open, or `null`
   * while none is.
   *
   * **The feed's clock stops while somebody is typing into it**, for the same
   * reason it does on the gedu workspace: entry kind is derived from `now`, so
   * a tick can reclassify a session under the editor bound to it — a `future`
   * entry becomes `past` the instant its start slips by, the notes-only editor
   * is swapped for the record editor, and the draft in it is gone with no error
   * and nothing to retry. The catch-up reflow when the editor closes is the
   * direct result of the admin's own Save or Cancel.
   */
  const [feedNow, setFeedNow] = useState<Date | null>(null);
  const [groupNotesEditing, setGroupNotesEditing] = useState(false);
  const [siteNotesEditing, setSiteNotesEditing] = useState(false);
  const [gameStatuses, setGameStatuses] = useState<
    Record<string, GameAccountStatus>
  >({});

  /**
   * Which game identity this product's surfaces are about, `null` for a topic
   * that has none. The body answers the same question from the same column for
   * its rows; this copy exists because the *save* has to pick a mutation and the
   * render batch has to know whether to ask at all.
   */
  const platform = platformForTopic(product.topic);

  const setSessionNotes = useAdminSetSessionNotes(productId, groupId);
  const recordAttendance = useAdminRecordAttendance(productId, groupId);
  const emailSessionReport = useAdminEmailSessionReport(productId, groupId);
  // The photo block's two writes, product-keyed and made by the card's Save.
  // The block itself came free with the shared card; what does not travel is
  // which document a saved photo has to reappear in, which is why these are
  // bound here rather than inherited.
  const addSessionImage = useAdminAddSessionImage(productId, groupId);
  const deleteSessionImage = useAdminDeleteSessionImage(productId);
  const setGroupNotes = useAdminSetGroupNotes(productId, groupId);
  const setSiteNotes = useAdminSetSiteNotes(productId);
  // Both platforms' mutations, unconditionally: a hook cannot be called behind
  // a branch, and the one that is never fired costs nothing but the object it
  // returns.
  //
  // **Both of these work for an admin.** The routes and the RPCs behind them are
  // gedu-or-admin — an admin already holds exactly this edit on the
  // admin users page, on any user and with no group involved at all, so a
  // narrower posture here would be the odd one out rather than a boundary. The
  // target-role check still binds: a game account belongs to a child, so a
  // row keyed to an adult seat is refused for gedu and admin alike.
  const updateMinecraft = useUpdateGroupMemberMinecraft(groupId);
  const updateRoblox = useUpdateGroupMemberRoblox(groupId);
  // The two writes behind the roster's per-member dialog. Both invalidate the
  // feed — this page's roster copy — along with every other document carrying a
  // member's flair, so an edit here relights the button on the gedu's page too.
  const setGamerNote = useSetGamerGroupNote(groupId);
  const setGamerCreations = useSetGamerGroupCreations(groupId);
  // The three admin substitution writes. They are the one capability this shell holds
  // that the gedu shell does not, and they are bound here for the same reason
  // every other write on this page is: which document has to be read again
  // afterwards is the shell's knowledge, not the shared body's.
  const setSessionSubstitution = useSetSessionSubstitution();
  const clearSessionSubstitution = useClearSessionSubstitution();
  const withdrawSubstitutionRequest = useWithdrawSessionSubstitutionRequestAsAdmin();
  // Cancelling and restoring a session — the other power this shell holds that
  // the gedu's does not. Both settle by awaiting this page's own document, as
  // the staffing writes do.
  const cancelSession = useAdminCancelSession(groupId);
  const restoreSession = useAdminRestoreSession(groupId);

  /**
   * What each date already holds, for the cancel dialog's line about it. Read
   * off the record itself rather than from what a card shows, and counted only
   * when something is on it: a row with everything cleared off it has nothing
   * for a cancellation to keep.
   */
  const existingRecords = useMemo(() => {
    const byDate = new Map<string, SessionExistingRecord>();
    for (const session of group.sessions) {
      if (session.report_emailed_at !== null) {
        byDate.set(session.session_date, "emailed");
      } else if (
        hasText(session.report) ||
        hasText(session.gedu_note) ||
        session.images.length > 0 ||
        Object.keys(session.attendance).length > 0
      ) {
        byDate.set(session.session_date, "recorded");
      }
    }
    return byDate;
  }, [group.sessions]);

  /**
   * The account ids whose Roblox figure this roster needs — verified rows only,
   * and only on a Roblox product. One call for the whole list, never one per
   * row: the upstream cost is per request against a shared per-minute budget.
   */
  const robloxIds = useMemo(
    () =>
      platform === "roblox"
        ? feed.roster
            .map((member) => member.roblox_user_id)
            .filter((id): id is number => id !== null)
        : [],
    [platform, feed.roster],
  );
  const { data: robloxAvatarUrls } = useRobloxRenders(robloxIds, "full");

  const now = feedNow ?? liveNow;

  const entries = useMemo(
    () =>
      buildGeduSessionFeed({
        groupId,
        plannedSessions: sessions.planned_sessions,
        openEnded: sessions.product.end_date === null,
        sessions: group.sessions,
        // The staffing derivation's two inputs, from the admin product
        // document's own copy of them — same shapes as the gedu feed's, because
        // one card component renders both.
        gedus: group.gedus,
        substitutions: group.substitutions,
        // With every admin field filled — this document is admin-only.
        cancellations: group.cancellations,
        // The product's breaks, like its plan: one copy for every group.
        holidayBreaks: sessions.holiday_breaks,
        // **No viewer.** An admin is not a member of the group's staff, so
        // there is nobody here for "am I expected" to be about: the shell
        // supplies the staffing editor in that slot instead, as it already does
        // for the site panel.
        viewerId: null,
        // An admin holds every group outright: every session is theirs to
        // write and send.
        viewerSeat: null,
        now,
      }),
    [
      groupId,
      sessions.planned_sessions,
      sessions.product.end_date,
      group.sessions,
      group.gedus,
      group.substitutions,
      group.cancellations,
      sessions.holiday_breaks,
      now,
    ],
  );

  // What a sub seated from a card here has to bring — the picker and the
  // confirm warn about a gap, and neither refuses it.
  const requirements = useMemo(
    () => sessionRequirements(product, product.locations?.name ?? null),
    [product],
  );

  // The attendance checklist takes id + first name, and beside the members now
  // travel the group's placement periods, which each session's register is
  // placed from — through the shared resolver the gedu shell uses, so no
  // surface can decide who a register is for differently from the others. The
  // family contact data stays on this side of the map, most deliberately of
  // all.
  const feedMembers = useMemo(
    () => resolveFeedMembers(feed.roster, feed.placements),
    [feed.roster, feed.placements],
  );

  /**
   * Who on this roster may be photographed, or `null` on a product that asks no
   * photo consent — read here exactly as the gedu shell reads it, because an
   * admin's claim on this page is that they see what the gedu sees. The two
   * shells differ in where their documents come from and in nothing else, so a
   * different answer to this question on one of them would be the drift the
   * shared body exists to prevent.
   */
  const { data: askedPhotoConsents } = useProductGamerPhotoConsentTypes(
    sessions.product.id,
  );
  const rosterIds = useMemo(
    () => feedMembers.roster.map((member) => member.id),
    [feedMembers],
  );
  const { data: photoConsentRows } = useGamerPhotoConsentsForGamers(rosterIds, {
    enabled: (askedPhotoConsents?.length ?? 0) > 0,
  });
  const photoConsents = useMemo(
    () =>
      askedPhotoConsents && askedPhotoConsents.length > 0
        ? resolveGamerPhotoConsents(photoConsentRows ?? [], askedPhotoConsents)
        : null,
    [askedPhotoConsents, photoConsentRows],
  );

  /**
   * The assignment-shaped document the shared body takes, assembled from the
   * three reads that each own a piece of it.
   *
   * - The **groups and their order** are the session record's, which is already
   *   ordered the way the groups panel orders them.
   * - **This group's roster** is the feed's.
   * - **Every group's headcount** is the register of the session its Join
   *   names, counted from the session record's placements, plan and that
   *   group's cancellations by the rule the database counts a gedu's groups by,
   *   on the live clock the Join reads.
   * - The **gedus** are the snapshot's, because no other document here knows
   *   who teaches a group.
   *
   * `my_group_id` is the group in the URL. On the gedu side that field means
   * "the one that is yours"; here it means "the one this page is about", which
   * is the same question the body asks it — which group do I render in full.
   */
  const gedusByGroup = useMemo(
    () => new Map((snapshot?.groups ?? []).map((g) => [g.id, g.gedus])),
    [snapshot],
  );

  /**
   * Who in this group is paused now, so the roster marks them exactly as the
   * groups panel does. The snapshot is the one read here that carries a
   * pause; the group feed is shared with gedus and does not. Until the
   * snapshot lands, or if it fails, nobody is marked.
   */
  const pausedMembers = useMemo(
    () =>
      new Map<string, MemberPause>(
        (snapshot?.groups.find((g) => g.id === groupId)?.members ?? [])
          .filter((member) => member.paused)
          .map((member) => [
            member.participant_id,
            {
              firstSessionBackAt: member.first_session_back_at,
              overdue: member.pause_overdue,
            },
          ]),
      ),
    [snapshot, groupId],
  );

  const data = useMemo<GeduAssignedProduct>(
    () => ({
      product: {
        id: product.id,
        product_type: product.product_type,
        topic: product.topic,
        timezone: sessions.product.timezone,
        start_date: sessions.product.start_date,
        end_date: sessions.product.end_date,
        delivery_mode: sessions.product.delivery_mode,
        // The feed's copy, beside the translations whose instructions go
        // with it.
        voice_room_mode: feed.product.voice_room_mode,
        external_voice_url: feed.product.external_voice_url,
        // The feed's copy rather than the admin row's: the two shells are in
        // deliberate parity on the gedu side, and taking the flag from the same
        // document the roster's creations come from is what keeps the
        // client-side owed derivation reading one consistent picture.
        requires_gamer_creations: feed.product.requires_gamer_creations,
        translations: feed.product.translations,
        schedule_slots: sessions.product.schedule_slots,
      },
      my_group_id: groupId,
      groups: sessions.groups.map((candidate) => ({
        id: candidate.id,
        name: candidate.name,
        fallback_ordinal: candidate.fallback_ordinal,
        created_at: candidate.created_at,
        is_my_group: candidate.id === groupId,
        participant_count: nextSessionRegisterSize(
          markCancelled(
            sessions.planned_sessions,
            new Set(candidate.cancellations.map((c) => c.session_date)),
          ),
          resolvePlacements(candidate.placements),
          liveNow,
        ),
        gedus: (gedusByGroup.get(candidate.id) ?? []).map((gedu) => ({
          id: gedu.id,
          first_name: gedu.first_name,
          role: gedu.role,
        })),
        roster: candidate.id === groupId ? feed.roster : null,
      })),
      // The plan is the product's and travels once on the session record; the
      // final session is this group's, because its cancellations can move it.
      planned_sessions: sessions.planned_sessions,
      final_session_date: group.final_session_date,
    }),
    [
      product,
      sessions,
      group.final_session_date,
      feed.product.translations,
      feed.product.voice_room_mode,
      feed.product.external_voice_url,
      feed.product.requires_gamer_creations,
      feed.roster,
      groupId,
      gedusByGroup,
      liveNow,
    ],
  );

  /**
   * The roster's per-member overlay, built from **the same roster copy the rail
   * renders** — the feed's.
   *
   * **The turn is the gedu shell's**, imported rather than reproduced: the
   * clubs-only gate and the absence-is-none convention are rules about the
   * document, not about who is reading it, and a second copy of them is a second
   * place for a badge to appear on a camp. What this shell owns is only the
   * gate's input — the product type it reads it from, which is the admin row's
   * here and the assignment document's there.
   */
  const drawsNewcomerBadge = showsNewcomerBadge(product.product_type);
  const flairMaps = useMemo(
    () => deriveRosterFlairMaps(feed.roster, drawsNewcomerBadge),
    [feed.roster, drawsNewcomerBadge],
  );

  /**
   * The flair the body takes, with the write attached.
   *
   * **The mutation's promise goes straight through.** The dialog holds its own
   * `committing` flag, awaits this and closes only once it lands, so nothing
   * here derives a disabled state from `isPending` — that flag flips false a
   * beat before the dialog closes, which is exactly the frame the button must
   * not re-enable in.
   */
  const memberFlair: RosterMemberFlair = {
    now,
    ...flairMaps,
    onSaveNote: async (participantId, text) => {
      await setGamerNote.mutateAsync({ participantId, note: text });
    },
    onSaveCreations: async (participantId, creations) => {
      await setGamerCreations.mutateAsync({ participantId, creations });
    },
  };

  /**
   * Open or close an entry's editor, stopping and restarting the feed's clock
   * with it. Taken in the same handler as the open — not in an effect after it
   * — so there is no render in between on which the tick could still land.
   */
  const handleEditEntry = (entryId: string | null) => {
    setFeedNow(entryId === null ? null : liveNow);
    setEditingEntryId(entryId);
  };

  /**
   * Save and Send for one session card, bound to this group's entries and this
   * surface's product-keyed mutations.
   *
   * **The same implementation the gedu workspace runs**, imported rather than
   * reproduced: the attendance diff, the notes-before-marks ordering and the
   * partial-failure classification are rules about the record, not about who is
   * looking at it.
   */
  const { saveEntry, sendReport, addPhoto, removePhoto } =
    createSessionEntrySaves({
      groupId,
      entries,
      placements: feedMembers.placements,
      setSessionNotes,
      recordAttendance,
      emailSessionReport,
      addSessionImage,
      deleteSessionImage,
    });

  const handleSaveGroupNotes = async (draft: GroupNotesDraft) => {
    await setGroupNotes.mutateAsync({
      publicNote: draft.publicNote,
      geduNote: draft.staffNote,
    });
  };

  /**
   * Persist the site's shared notes.
   *
   * The address is **not** sent: it belongs to the location record and the RPC
   * does not accept one. It travels on its own write beside this — which is
   * what stops a page loaded before somebody corrected the address from quietly
   * reverting the correction on the next note save.
   */
  const handleSaveSiteNotes = async (draft: SiteNotesDraft) => {
    if (sessions.site === null) return;
    await setSiteNotes.mutateAsync({
      locationId: sessions.site.location_id,
      publicNote: draft.publicNote,
      geduNote: draft.staffNote,
    });
  };

  /**
   * Where this site's record is edited — **not here.**
   *
   * The notes above are the building's shared staff content and stay writable on
   * this page for gedu and admin alike. The name and the address are the site
   * *record*, shared by every product running in the building, and this page is
   * scoped to one group of one product: a rename typed here would read as a
   * change to this group and land on all of them. So the panel offers a link to
   * `/admin/sites/[id]`, whose scope says what it is, and nothing on this page
   * writes the record.
   *
   * That also restores the plain reading of "an admin sees what the gedu sees":
   * the two shells now pass the site section exactly the same capability, and
   * differ only in whether there is a page to send the viewer to.
   */
  const siteEditHref =
    sessions.site === null ? undefined : ROUTES.admin.site(sessions.site.location_id);

  /**
   * The three admin staffing writes, each finished off by reading this page's
   * own document again.
   *
   * **The awaited invalidation is the half the mutation cannot supply.** Every
   * substitution write invalidates five roots in its `onSuccess` without waiting for
   * any of them, which is right for the four documents this page is not reading
   * and not enough for the one it is: the editor holds its committing flag
   * until the promise it is given settles, so a promise that resolved on the
   * receipt would re-enable a control over the staffing the write has just
   * changed. Awaiting the admin-sessions key means the card is already rebuilt
   * from the new `substitutions` by the time the editor lets go.
   */
  const settleSubstitutionWrite = async () => {
    await queryClient.invalidateQueries({ queryKey: adminSessionKeys.all });
  };

  const handleSetSubstitution = async (
    sessionDate: string,
    draft: SetSessionSubstitutionDraft,
  ) => {
    await setSessionSubstitution.mutateAsync({ groupId, sessionDate, ...draft });
    await settleSubstitutionWrite();
  };

  const handleClearSubstitution = async (requestId: string) => {
    await clearSessionSubstitution.mutateAsync({ requestId });
    await settleSubstitutionWrite();
  };

  const handleWithdrawRequest = async (requestId: string) => {
    await withdrawSubstitutionRequest.mutateAsync({ requestId });
    await settleSubstitutionWrite();
  };

  /**
   * The staffing editor this shell draws on every card — **past sessions
   * included**, because recording an off-platform substitution after the fact is what
   * the admin path exists for.
   *
   * The date is read back off the entry's id rather than re-derived from its
   * instant, exactly as the card's own saves read it: the id is what the row is
   * keyed by in Postgres, so the two agree by construction and cannot drift if a
   * snapshot's instant ever disagrees with the date it was filed under.
   */
  const renderSessionMenu = (entry: DatedSessionFeedEntry) => {
    const sessionDate = entry.id.slice(sessionEntryId(groupId, "").length);
    const handleCancelSession = async (reason: string) => {
      await cancelSession.mutateAsync({ sessionDate, reason });
    };

    // A cancelled session carries no staffing to edit — its requests are hidden
    // until it is restored — so its menu is the cancellation's own.
    if (entry.kind === "cancelled") {
      return (
        <AdminCancelledSessionMenu
          sessionDate={sessionDate}
          reason={entry.reason}
          onCancelSession={handleCancelSession}
          onRestoreSession={async () => {
            await restoreSession.mutateAsync({ sessionDate });
          }}
        />
      );
    }

    return (
      <AdminSessionMenu
        staffing={entry.staffing}
        sessionDate={sessionDate}
        requirements={requirements}
        onSetSubstitution={(draft) => handleSetSubstitution(sessionDate, draft)}
        onClearSubstitution={handleClearSubstitution}
        onWithdrawRequest={handleWithdrawRequest}
        existingRecord={existingRecords.get(sessionDate) ?? "none"}
        onCancelSession={handleCancelSession}
      />
    );
  };

  /**
   * An admin correcting a child's game username, with the platform's real round
   * trip behind it — **the same implementation the gedu workspace runs**,
   * imported rather than reproduced, so a save that finds an account lands
   * **verified** and one the platform does not know lands `unverified` with the
   * name still saved.
   */
  const handleSaveGameUsername = createGameUsernameSave({
    platform,
    updateMinecraft,
    updateRoblox,
    setGameStatuses,
  });

  return (
    <GroupWorkspace
      data={data}
      entries={entries}
      // The frame above already carries this page's back link, held in place
      // across the skeleton and the loaded state — a second one inside the
      // body would double it, and the body's own default points at /gedu.
      backLink={null}
      // Leaving a voice room joined from this page lands back on this page.
      workspaceHref={selfHref}
      // The body's default heading is "My Group", which is a claim only the
      // gedu teaching it can make — an admin holds no group here. The card
      // already carries the group's own name, so the heading is just the
      // category word.
      groupHeading={s("railGroupHeading")}
      // The very instant `entries` were built from — frozen while an editor is
      // open. Anything fresher would step around the freeze and reclassify a
      // card under somebody typing into it.
      feedNow={now}
      feedMembers={feedMembers}
      billingMode={product.billing_mode}
      // The same answer the gedu shell hands the same body: `null` on a product
      // that asks no photo consent, and the roster's permissions on one that
      // does.
      photoConsents={photoConsents}
      sourceTimeZone={sessions.product.timezone}
      materialUrl={feed.product.material_url}
      groupPublicNote={group.public_note}
      groupStaffNote={group.gedu_note}
      groupNotesEditing={groupNotesEditing}
      onGroupNotesEditingChange={setGroupNotesEditing}
      onSaveGroupNotes={handleSaveGroupNotes}
      site={
        sessions.site === null
          ? null
          : {
              name: sessions.site.name,
              address: sessions.site.address,
              publicNote: sessions.site.public_note,
              staffNote: sessions.site.gedu_note,
            }
      }
      siteNotesEditing={siteNotesEditing}
      onSiteNotesEditingChange={setSiteNotesEditing}
      onSaveSiteNotes={handleSaveSiteNotes}
      // The one thing this page adds to the site section a gedu sees: a way to
      // the site's own page, where its record is edited. Not a capability — the
      // two shells write exactly the same fields here.
      siteEditHref={siteEditHref}
      editingEntryId={editingEntryId}
      onEditEntry={handleEditEntry}
      onSaveEntry={saveEntry}
      onSendReport={sendReport}
      onAddPhoto={addPhoto}
      onRemovePhoto={removePhoto}
      onSaveGameUsername={handleSaveGameUsername}
      // The admin shell's one extra power over the gedu's, and the body learns
      // it by being handed one: an editor, and neither of the two substitution
      // callbacks a gedu speaks for their own seat with.
      renderSessionMenu={renderSessionMenu}
      gameStatuses={gameStatuses}
      robloxAvatarUrls={robloxAvatarUrls}
      memberFlair={memberFlair}
      // The same group feed the gedu shell reads, so the same trainees: an
      // admin sees who is shadowing the group exactly as its gedus do.
      trainees={feed.trainees}
      // A staff document carries every sister group in full, so no row is
      // ever drawn by name alone.
      namedOnlyRoomLock={null}
      // An admin may enter every room of the product.
      voiceSessionDates={null}
      // A pause is a payment fact, drawn on the roster only here: the feed
      // leaves it out because a gedu reads that document too.
      pausedMembers={pausedMembers}
    />
  );
}
