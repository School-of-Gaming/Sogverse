import type { ComponentProps, ReactNode } from "react";
import Image from "next/image";
import { Heading } from "@sog/ui";
import { Link } from "@/i18n/navigation";
import { AlertTriangle, ArrowLeft, Package, Users } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";

import { ROLE_BADGE_STYLES, ROLE_LABEL_KEYS } from "@/lib/constants/roles";
import { ROUTES } from "@/lib/constants/routes";
import { resolveLocale } from "@/lib/constants/locales";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import { NavChevron } from "@/components/ui/nav-chevron";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Avatar } from "@/components/ui/avatar";
import { Identicon } from "@/components/ui/identicon";
import { PausedIcon } from "@/components/member-flair";
import { GeduCoverageEditor } from "@/components/gedu/gedu-coverage-editor";
import { GeduCertificationCard } from "@/components/admin/gedu-certification-card";
import { GeduQualificationsCard } from "@/components/admin/gedu-qualifications-card";
import { GeduSpokenLanguagesCard } from "@/components/admin/gedu-spoken-languages-card";
import { UserGameAccountsCard } from "@/components/admin/user-game-accounts-card";
import { UserMarketingCard } from "@/components/admin/user-marketing-card";
import { UserGamerPhotoConsentCard } from "@/components/admin/user-gamer-photo-consent-card";
import { GamerPersonalDetails } from "@/components/admin/gamer-personal-details";
import { GamerUsernameLine, UserEmailLine } from "@/components/admin/user-email-line";
import { hasRealEmail } from "@/lib/gamer-sign-in";
import { cn } from "@/lib/cn";
import { groupLabel, type GroupNaming } from "@/lib/group-label";
import { formatDate } from "@/lib/date-format";
import { createClient, getUserWithProfile } from "@/lib/supabase/server";
import { getServerTimezone } from "@/lib/timezone.server";
import { utmTagFromColumns } from "@/lib/utm";
import { UsersService } from "@/services/users/users.service";
import { GamerService } from "@/services/gamers/gamers.service";
import { MinecraftService } from "@/services/minecraft/minecraft.service";
import { RobloxService } from "@/services/roblox/roblox.service";
import {
  EnrollmentsService,
  type AdminGamerPlace,
  type AdminPlaceState,
} from "@/services/enrollments/enrollments.service";
// From the service module, for the reason given for the contract service below.
import {
  AssignmentsService,
  type AdminGeduSeatRow,
} from "@/services/assignments/assignments.service";
import {
  GeduProfilesService,
  type GeduCertificationDetail,
} from "@/services/gedu/gedu-profiles.service";
// Imported from the service module rather than the package index because that
// index re-exports `"use client"` query hooks, which a server component would
// pull in as client references.
import { GeduContractService } from "@/services/gedu/gedu-contract.service";
import {
  GeduQualificationsService,
  type HeldGeduQualification,
} from "@/services/gedu/gedu-qualifications.service";
import { TeamProfilesService } from "@/services/team-profiles/team-profiles.service";
import {
  DiscordLinkService,
  type DiscordLinkSummary,
} from "@/services/discord-link/discord-link.service";
import type { TeamProfileRecord } from "@/services/team-profiles/team-profiles.types";
import { UserTeamProfileCard } from "@/components/admin/user-team-profile-card";
import { teamMemberPublicAddress } from "@/components/team/team-address";
import {
  SlackLinkService,
  type SlackLinkSummary,
} from "@/services/slack-link/slack-link.service";
import discordSymbol from "@/assets/partners/discord-symbol-blurple.svg";
import slackMark from "@/assets/partners/slack-mark-color.svg";
import type { GeduContractAcceptance } from "@/types";

/**
 * A place's state, on the lifecycle chip's one shape: a neutral edge, no fill,
 * and the word in the state's own colour.
 *
 * Per state, on the same reading the product lifecycle chip takes: `seated` is
 * success, the state where the thing is working; `waitlisted` is info — a fact
 * an admin needs and did not ask for, where a warning on every queued row would
 * be table noise rather than a nudge; `ended` spends no colour at all, because
 * it is the quiet end and a mark on every finished seat would be the loudest
 * thing in a long list. None of them spends the brand's world colour: world
 * carries lore, display and identity in SOG-UI's tone grammar, and a lifecycle
 * state is not a place in the world. One shape for every state, so a reader
 * never re-learns the chip per row.
 *
 * The colour never carries the meaning alone: the word is the state's name and
 * the hue reinforces it, so removing the colour loses nothing.
 */
const STATUS_BADGE_STYLES: Record<AdminPlaceState, string> = {
  seated: "border border-border bg-transparent text-success",
  waitlisted: "border border-border bg-transparent text-info",
  ended: "border border-border bg-transparent text-muted-foreground",
};

/**
 * A person's team profile record, and its public page's address while it is
 * live (`teamMemberPublicAddress`) — the list read only for a live profile.
 */
async function readTeamProfile(
  service: TeamProfilesService,
  userId: string,
): Promise<{ record: TeamProfileRecord | null; publicAddress: string | null }> {
  const record = await service.getTeamProfile(userId);
  return {
    record,
    publicAddress:
      record === null
        ? null
        : await teamMemberPublicAddress(record, () =>
            service.listPublicTeamProfiles(),
          ),
  };
}

/**
 * The chip a gedu's seat wears. A role is not a state, so every role takes the
 * same quiet chip — the lifecycle chip's neutral edge with no colour — and the
 * word alone says which it is.
 */
const SEAT_BADGE_STYLE = "border border-border bg-transparent text-muted-foreground";

/**
 * One assigned-product row: the product's name over one line about the group,
 * with a chip at the end, linking into the admin product pages. Shared by the
 * two roles that have such rows — a gamer's places and a gedu's seats
 * — so the two sections read as one design; each decides its own line, chip
 * and destination.
 */
function AssignedProductRow({
  href,
  name,
  nameMark,
  detail,
  badgeLabel,
  badgeClassName,
}: {
  href: ComponentProps<typeof Link>["href"];
  name: string;
  /** A small mark drawn directly after the name, on its line; none by default. */
  nameMark?: ReactNode;
  detail: ReactNode;
  badgeLabel: string;
  badgeClassName: string;
}) {
  return (
    <Link
      href={href}
      className="group flex items-center justify-between rounded-lg border border-border p-3 transition-colors hover:bg-hover hover:text-foreground"
    >
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          <span className="truncate">{name}</span>
          {nameMark}
        </p>
        {detail}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Badge variant="outline" className={badgeClassName}>
          {badgeLabel}
        </Badge>
        <NavChevron size="sm" />
      </div>
    </Link>
  );
}

/**
 * A place's line under the product name: its group, or why it has none.
 *
 * A seated place with no group is unplaced — the gamer has paid in but isn't
 * in a cohort yet, so the admin needs to assign one. That row gets a warning
 * treatment to flag the action. A waitlist entry has no group by design, and
 * an ended enrollment that was never placed has nothing left to place, so
 * those stay neutral. A placed one shows its group's label, and no line at all
 * when the group is its product's only one and unnamed.
 */
function PlaceGroupLine({
  placed,
  groupLabel,
  state,
  unassignedLabel,
  needsGroupLabel,
}: {
  /** Whether the place has a group — named or not. */
  placed: boolean;
  groupLabel: string | null;
  state: AdminPlaceState;
  unassignedLabel: string;
  needsGroupLabel: string;
}) {
  if (!placed) {
    return state === "seated" ? (
      <p className="flex items-center gap-1 truncate text-xs font-medium text-warning">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        {needsGroupLabel}
      </p>
    ) : (
      <p className="truncate text-xs text-muted-foreground">{unassignedLabel}</p>
    );
  }
  if (groupLabel === null) return null;
  return <p className="truncate text-xs text-muted-foreground">{groupLabel}</p>;
}

export default async function AdminUserDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: userId } = await params;
  const [t, c, tRole, tGroups, locale, timeZone] = await Promise.all([
    getTranslations("admin.users"),
    getTranslations("common"),
    getTranslations("admin.geduRole"),
    getTranslations("admin.products.groupsPanel"),
    getLocale(),
    getServerTimezone(),
  ]);

  const supabase = await createClient();
  const usersService = new UsersService(supabase);
  const gamerService = new GamerService(supabase);
  const minecraftService = new MinecraftService(supabase);
  const robloxService = new RobloxService(supabase);

  const profile = await usersService.getProfile(userId).catch(() => null);

  if (!profile) {
    return (
      <div className="mx-auto max-w-6xl space-y-6">
        <Link href={ROUTES.admin.users} className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> {t('backToUsers')}
        </Link>
        <p className="text-muted-foreground">{t('userNotFound')}</p>
      </div>
    );
  }

  const isCustomer = profile.role === "customer";
  const isGamer = profile.role === "gamer";
  const isGedu = profile.role === "gedu";
  // The two roles with a public team profile: office staff and Gedus.
  const hasTeamProfile = isGedu || profile.role === "admin";
  // The same two roles, and the only ones that can link a Discord account.
  const canLinkDiscord = isGedu || profile.role === "admin";
  // Only an admin can link a Slack account.
  const canLinkSlack = profile.role === "admin";

  // Game identities belong to the people who play — a child, and the educator
  // running the session. A parent's or another admin's account has none, which
  // is also what the write route refuses as a target.
  const showGameAccounts = isGamer || isGedu;

  // Whether the reference column beside the main one has anything in it: game
  // accounts, a gedu's spoken languages and coverage, the marketing card and a
  // gamer's photo consent. An admin's page holds none of them, so it stays one
  // column at full width rather than leaving a hole on the right. The whole
  // column renders behind this flag, so it has to cover every card's own
  // condition there: a card whose condition widens past it vanishes silently.
  const hasAside = showGameAccounts || isCustomer || isGedu;

  // Where this account came from, handed to the marketing card as the tag the
  // five columns store, or null when none was captured.
  //
  // A display choice, not a data invariant: every account is born `customer`,
  // so one promoted to admin after registering through a tagged link still
  // carries its attribution — this page just doesn't surface it there.
  const attribution = utmTagFromColumns(profile);

  const [
    linkedGamers,
    linkedParents,
    gamerProfile,
    minecraftAccount,
    robloxAccount,
    geduCertification,
    geduAcceptances,
    geduQualifications,
    { record: teamProfile, publicAddress: teamProfileAddress },
    viewer,
    discordLink,
    slackLink,
    geduSeats,
    klaviyoProfileId,
  ] = await Promise.all([
    isCustomer
      ? gamerService.getLinkedGamers(userId).catch(() => [])
      : Promise.resolve([]),
    isGamer
      ? gamerService.getLinkedParents(userId).catch(() => [])
      : Promise.resolve([]),
    isGamer
      ? gamerService.getGamerProfile(userId).catch(() => null)
      : Promise.resolve(null),
    showGameAccounts
      ? minecraftService.getMinecraftAccount(userId).catch(() => null)
      : Promise.resolve(null),
    showGameAccounts
      ? robloxService.getRobloxAccount(userId).catch(() => null)
      : Promise.resolve(null),
    isGedu
      ? new GeduProfilesService(supabase).getOne(userId).catch(() => null)
      : Promise.resolve<GeduCertificationDetail | null>(null),
    // Every contract version this educator has accepted, newest first — a
    // bounded set (at most one row per version ever published) read by
    // primary-key prefix, so it costs this page nothing to fetch alongside the
    // certification row it is going to be read next to. Admin RLS permits the
    // cross-user read; the card compares them against the version in force.
    isGedu
      ? new GeduContractService(supabase).getAcceptances(userId).catch(() => null)
      : Promise.resolve<GeduContractAcceptance[] | null>(null),
    // The qualifications this educator holds — at most one row per
    // qualification, read by the gedu's id. A failure answers `null` so the
    // card asks again from the browser rather than drawing every box unticked.
    isGedu
      ? new GeduQualificationsService(supabase).getForGedu(userId).catch(() => null)
      : Promise.resolve<HeldGeduQualification[] | null>(null),
    // The team profile, read here so its card paints complete: its status
    // and summary differ in height from one profile to the next. Not caught:
    // the id has already matched a profile, so it cannot be malformed, and a
    // failed read shown as no profile would be the wrong answer. A live
    // profile's public address follows it, judged against the public list.
    hasTeamProfile
      ? readTeamProfile(new TeamProfilesService(supabase), userId)
      : Promise.resolve({ record: null, publicAddress: null }),
    // Who is looking, so the card can send an admin to their own profile
    // through settings. Cached for the request: the layout has read it.
    hasTeamProfile ? getUserWithProfile() : Promise.resolve(null),
    // At most one row, by primary key; admin RLS permits the cross-user read.
    // Not caught, for the team profile's reason: a failed read shown as "not
    // linked" would be the wrong answer.
    canLinkDiscord
      ? new DiscordLinkService(supabase).getLink(userId)
      : Promise.resolve<DiscordLinkSummary | null>(null),
    // The same, for the Slack link only an admin can hold.
    canLinkSlack
      ? new SlackLinkService(supabase).getLink(userId)
      : Promise.resolve<SlackLinkSummary | null>(null),
    // The products a gedu is on — lead assignments and trainee seats, read
    // by the gedu's id. Admin RLS permits the cross-user read on both tables.
    // A failure reads as no seats, the way a gamer's places do below.
    isGedu
      ? new AssignmentsService(supabase)
          .getSeatsForGedu(userId)
          .catch(() => [] as AdminGeduSeatRow[])
      : Promise.resolve<AdminGeduSeatRow[]>([]),
    // The Klaviyo profile a parent is bound to, for the marketing card's link:
    // one row by primary key. A parent found unbound is filed for
    // the sync that binds them, so a reload shows the link once it has run.
    // Not caught, for the team profile's reason: a failed read shown as "not
    // in Klaviyo yet" would be the wrong answer.
    isCustomer
      ? usersService.getKlaviyoProfileId(userId)
      : Promise.resolve<string | null>(null),
  ]);

  // Products this user is on. For a gamer, their own enrollments and waitlist
  // entries; for a parent, every one across their linked gamers (grouped per
  // child below). The admin RLS policies permit the cross-user read. Fetched after the block above because the parent case
  // needs the linked-gamer ids first.
  const assignedGamerIds = isGamer
    ? [userId]
    : isCustomer
      ? linkedGamers.map((g) => g.id)
      : [];
  const assignedPlaces = assignedGamerIds.length
    ? await new EnrollmentsService(supabase)
        .getPlacesForGamers(assignedGamerIds)
        .catch(() => [] as AdminGamerPlace[])
    : [];

  const placesByGamer = new Map<string, AdminGamerPlace[]>();
  for (const place of assignedPlaces) {
    const list = placesByGamer.get(place.participantId) ?? [];
    list.push(place);
    placesByGamer.set(place.participantId, list);
  }

  // Whether this account's stored address is a mailbox rather than one of our
  // synthetic handles. True for every adult by construction, and for a child
  // only in sign-in mode `email` — which is also the only child whose address is
  // worth printing or whose verification state means anything.
  const accountHasMailbox = hasRealEmail({
    role: profile.role,
    sign_in: gamerProfile?.sign_in ?? null,
  });

  const uiLocale = resolveLocale(locale);
  const statusLabels: Record<AdminPlaceState, string> = {
    seated: t("participationStatus.active"),
    waitlisted: t("participationStatus.waitlisted"),
    ended: t("participationStatus.ended"),
  };

  // A group's label on this page: its name, its letter among several, or
  // nothing for a product's only group, unnamed.
  const labelOf = (group: GroupNaming) =>
    groupLabel(group, (letter) => c("groupFallbackName", { letter }));

  const renderAssignedProducts = (rows: AdminGamerPlace[]) =>
    rows.map((row) => {
      const product = row.product;
      const name = resolveRequiredTranslation(
        product.product_translations,
        uiLocale,
      ).name.trim();
      return (
        <AssignedProductRow
          key={row.id}
          href={ROUTES.admin.product(product.product_type, product.id)}
          name={name}
          // Paused now, by the database's clock. The read carries no first
          // session back, so the icon's title says only "Paused".
          nameMark={<PausedIcon paused={row.paused} firstSessionBackAt={null} />}
          detail={
            <PlaceGroupLine
              placed={row.group !== null}
              groupLabel={row.group === null ? null : labelOf(row.group)}
              state={row.state}
              unassignedLabel={t("unassignedGroup")}
              needsGroupLabel={t("needsGroup")}
            />
          }
          badgeLabel={statusLabels[row.state]}
          badgeClassName={STATUS_BADGE_STYLES[row.state]}
        />
      );
    });

  // A gedu's seat row links to the group itself rather than to the product:
  // a seat is on one group, and that group's page is where it is changed.
  const renderGeduSeats = (rows: AdminGeduSeatRow[]) =>
    rows.map((row) => {
      const product = row.product;
      const name = resolveRequiredTranslation(
        product.product_translations,
        uiLocale,
      ).name.trim();
      const label = labelOf({
        name: row.group.name,
        fallbackOrdinal: row.group.fallback_ordinal,
      });
      return (
        <AssignedProductRow
          key={row.group.id}
          href={ROUTES.admin.productGroup(
            product.product_type,
            product.id,
            row.group.id,
          )}
          name={name}
          detail={
            label === null ? null : (
              <p className="truncate text-xs text-muted-foreground">{label}</p>
            )
          }
          badgeLabel={
            row.role === "trainee" ? tGroups("trainee.role") : tRole(row.role)
          }
          badgeClassName={SEAT_BADGE_STYLE}
        />
      );
    });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <Link href={ROUTES.admin.users} className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> {t('backToUsers')}
      </Link>

      {/* User Summary */}
      <Card>
        <CardContent className="flex items-center gap-6 pt-6">
          <Avatar className="h-16 w-16">
            <Identicon id={profile.id} size={64} />
          </Avatar>
          <div className="flex-1">
            <Heading level={1} step="section">
              {[profile.first_name, profile.last_name].filter(Boolean).join(" ")}
            </Heading>
            {/* A username-mode child's username. A synthetic handle is never
                printed as an address: it names no inbox, and for a child in
                `parent` mode nobody ever types it. */}
            {gamerProfile?.sign_in === "username" && (
              <GamerUsernameLine userId={userId} initialProfile={profile} />
            )}
            {/* The address wherever a mailbox stands behind it. An adult's line
                carries the pencil that corrects it; a child's does not, because
                a gamer's one editor is the personal-details dialog below, which
                edits their sign-in identifier alongside the rest. */}
            {accountHasMailbox && profile.email && (
              <UserEmailLine
                userId={userId}
                initialProfile={profile}
                editable={!isGamer}
              />
            )}
            {/* The linked Discord account, for the two roles that can link
                one. Read-only: only its holder links it, from Discord. Discord's
                own mark, as shipped, is the line's only label, so it carries the
                service's name as its alt text. */}
            {canLinkDiscord && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Image
                  src={discordSymbol}
                  alt="Discord"
                  height={16}
                  unoptimized
                  className="shrink-0"
                />
                <span>
                  {discordLink
                    ? `@${discordLink.discord_username}`
                    : t("discordNotLinked")}
                </span>
              </p>
            )}
            {/* The linked Slack account, for an admin, the one role that can
                link one — the Discord line's twin, labelled the same way by
                Slack's own mark. */}
            {canLinkSlack && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Image
                  src={slackMark}
                  alt="Slack"
                  height={16}
                  unoptimized
                  className="shrink-0"
                />
                <span>
                  {slackLink
                    ? `@${slackLink.slack_username}`
                    : t("slackNotLinked")}
                </span>
              </p>
            )}
            {/* Age and gender, with a pencil that opens their editor — which
                also edits the child's email address or username where their
                sign-in mode has one. The line itself is a client island seeded
                with the rows this page already read, so it paints complete and
                restates itself after a save without a reload. Absent only when
                that read failed, which is what the read-only line before it did
                with a missing row. */}
            {isGamer && gamerProfile && (
              <GamerPersonalDetails
                gamerId={userId}
                initialProfile={gamerProfile}
                initialAccount={profile}
              />
            )}
            {/* The Minecraft row used to sit here, read-only. It moved into the
                editable Game accounts card below: an admin who can change these
                needs one place that shows both platforms and holds the outcome
                of a save, and a summary line that could go stale the moment the
                card underneath it was used is the wrong second home. The line
                above kept its place for the opposite reason — its editor is a
                dialog over the same values, so there is no second home to
                disagree with. */}
            <div className="mt-2 flex items-center gap-3">
              <Badge variant="outline" className={ROLE_BADGE_STYLES[profile.role]}>
                {c(ROLE_LABEL_KEYS[profile.role])}
              </Badge>
              <span className="text-sm text-muted-foreground">
                {t('joined')} {profile.created_at ? formatDate(profile.created_at, locale, { dateStyle: "medium", timeZone }) : t('unknown')}
              </span>
            </div>
            {/* The account's UTM attribution used to sit here, inside the
                identity summary. It has moved into the Marketing card at the
                foot of the reference column, which is now the page's one section about
                marketing: where the account came from, and what its holder has
                agreed to since. */}
          </div>
        </CardContent>
      </Card>

      {/* Below the summary, which spans the page as its header, two columns
          from `xl`: on the left, what this person is and what they are doing —
          linked accounts, assigned products, a gedu's standing and their team
          profile; on the right, reference and settings. Below `xl` the right
          column follows the left in one stack.

          Each column is its own run, and that is load-bearing: the cards that
          fetch after first paint (coverage, the marketing consents, the photo
          consents) sit in the right column, so whatever they change can only
          push what sits below them there — never a card in the left column. */}
      <div
        className={cn(
          "grid grid-cols-1 items-start gap-6",
          hasAside && "xl:grid-cols-3",
        )}
      >
        <div className="space-y-6 xl:col-span-2">
          {/* Linked Accounts (customers → gamers, gamers → parents) */}
          {(isCustomer || isGamer) && (
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Users className="h-5 w-5 text-act" />
                  <Heading level={2} step="card-title">
                    {isCustomer ? t('linkedGamers') : t('linkedParents')}
                  </Heading>
                </div>
              </CardHeader>
              <CardContent>
                {isCustomer && linkedGamers.length > 0 && (
                  <div className="space-y-4">
                    {linkedGamers.map((gamer) => {
                      const rows = placesByGamer.get(gamer.id) ?? [];
                      return (
                        <div key={gamer.id} className="space-y-2">
                          <Link
                            href={ROUTES.admin.user(gamer.id)}
                            className="group flex items-center justify-between rounded-lg border border-border p-3 transition-colors hover:bg-hover hover:text-foreground"
                          >
                            <div className="flex items-center gap-3">
                              <Avatar className="h-8 w-8">
                                <Identicon id={gamer.id} size={32} />
                              </Avatar>
                              <div>
                                <p className="text-sm font-medium">
                                  {gamer.first_name}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <Badge variant="outline" className={ROLE_BADGE_STYLES.gamer}>
                                {c("roleGamer")}
                              </Badge>
                              <NavChevron size="sm" />
                            </div>
                          </Link>

                          {/* This gamer's assigned products, nested under the link */}
                          <div className="ml-4 space-y-2 border-l border-border pl-4">
                            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                              <Package className="h-3.5 w-3.5" />
                              {t('assignedProducts')}
                            </p>
                            {rows.length > 0 ? (
                              renderAssignedProducts(rows)
                            ) : (
                              <p className="text-sm text-muted-foreground">
                                {t('noAssignedProducts')}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {isCustomer && linkedGamers.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t('noConnectedGamers')}</p>
                )}
                {isGamer && linkedParents.length > 0 && (
                  <div className="space-y-2">
                    {linkedParents.map((parent) => (
                      <Link
                        key={parent.id}
                        href={ROUTES.admin.user(parent.id)}
                        className="group flex items-center justify-between rounded-lg border border-border p-3 transition-colors hover:bg-hover hover:text-foreground"
                      >
                        <div className="flex items-center gap-3">
                          <Avatar className="h-8 w-8">
                            <Identicon id={parent.id} size={32} />
                          </Avatar>
                          <div>
                            <p className="text-sm font-medium">
                              {parent.first_name}
                            </p>
                            <p className="text-xs text-muted-foreground ">
                              {parent.email}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className={ROLE_BADGE_STYLES.customer}>
                            {c("roleParent")}
                          </Badge>
                          <NavChevron size="sm" />
                        </div>
                      </Link>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* A gamer's own assigned products. (For parents, these are nested per
              child inside the Linked Gamers card above — no separate section.) */}
          {isGamer && (
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Package className="h-5 w-5 text-act" />
                  <Heading level={2} step="card-title">{t('assignedProducts')}</Heading>
                </div>
              </CardHeader>
              <CardContent>
                {placesByGamer.get(userId)?.length ? (
                  <div className="space-y-2">
                    {renderAssignedProducts(placesByGamer.get(userId)!)}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{t('noAssignedProducts')}</p>
                )}
              </CardContent>
            </Card>
          )}

          {/* Gedu certification (with the contract standing and the criminal record
              check inside it) — first in the main column, ahead of the game
              accounts deliberately. It is the highest-impact thing on an
              educator's page: whether they may be assigned to a group at all, and
              the two facts that decide it. A game username is a detail beside
              that, so it sits in the reference column and does not get the
              position an admin's eye lands on first — and in the single stack below
              `xl` it comes after every main-column card. */}
          {isGedu && (
            <GeduCertificationCard
              geduId={userId}
              initial={geduCertification}
              initialAcceptances={geduAcceptances}
            />
          )}

          {/* The educator's qualifications, directly after certification: the
              other standing an admin grants an educator, though unlike
              certification it gates nothing. */}
          {isGedu && (
            <GeduQualificationsCard geduId={userId} initial={geduQualifications} />
          )}

          {/* The groups this educator is on, each with the role they hold there —
              the gamer's Assigned Products card in the same shape, after the two
              cards that decide whether they may be placed at all. */}
          {isGedu && (
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Package className="h-5 w-5 text-act" />
                  <Heading level={2} step="card-title">{t('assignedProducts')}</Heading>
                </div>
              </CardHeader>
              <CardContent>
                {geduSeats.length > 0 ? (
                  <div className="space-y-2">{renderGeduSeats(geduSeats)}</div>
                ) : (
                  <p className="text-sm text-muted-foreground">{t('noAssignedProducts')}</p>
                )}
              </CardContent>
            </Card>
          )}

          {/* The public team profile, for the two roles that have one. Seeded by
              the read above, so it is in its final shape on first paint.

              In the main column rather than the reference one, though it is a
              setting: the card's body is the public page itself, which lays itself
              out by its own width, so in a third of the page an admin would be
              reading its phone layout. Two thirds gets the portrait beside the
              text at the usual desktop widths, though not the page's widest
              headline step, which the column never reaches under the page's
              width cap; the owner judged that close enough to review by. */}
          {hasTeamProfile && (
            <UserTeamProfileCard
              userId={userId}
              initial={teamProfile}
              publicAddress={teamProfileAddress}
              isViewer={viewer?.user.id === userId}
            />
          )}
        </div>

        {hasAside && (
          <div className="space-y-6">
            {/* Both game identities, editable. Admins have always had the database
                permission to fix these (a `FOR ALL` policy over `is_admin()` on both
                tables); this is the surface that finally uses it. */}
            {showGameAccounts && (
              <UserGameAccountsCard
                userId={userId}
                personName={profile.first_name}
                initialMinecraft={minecraftAccount}
                initialRoblox={robloxAccount}
              />
            )}

            {/* Spoken languages and coverage areas, the two answers substitute
                matching reads, side by side. The languages are seeded from the
                profile row this page already read. */}
            {isGedu && <GeduSpokenLanguagesCard geduId={userId} initialProfile={profile} />}
            {isGedu && <GeduCoverageEditor geduId={userId} />}

            {/* Everything about marketing, in one card: where the account came from,
                and what its holder has agreed to since.

                Last in the reference column, and the position is load-bearing: the
                consent half is fetched client-side after first paint, so at the end
                of the run its arrival is paid for out of the page's own slack and
                nothing already painted moves. A later tidy-up that files it beside
                the summary card, or above another card in this column, on aesthetic
                grounds would reintroduce that shift silently.

                Parents and educators, because those are the two roles that can carry
                an attribution — a gamer's five columns are NULL by construction.
                Only a customer can hold a marketing consent, so `customerId` is null
                for an educator and their card is the attribution block alone. */}
            {(isCustomer || isGedu) && (
              <UserMarketingCard
                attribution={attribution}
                customerId={isCustomer ? userId : null}
                klaviyoProfileId={klaviyoProfileId}
              />
            )}

            {/* The gamer's counterpart to the card above, in the same last position
                and for the same reason: its rows are fetched client-side after first
                paint, so at the end of the run their arrival is paid for out of the
                page's own slack. Only a gamer has a photo consent — the subject is a
                child's image — so no other role sees it, the way no gamer sees the
                marketing card. */}
            {isGamer && <UserGamerPhotoConsentCard gamerId={userId} />}
          </div>
        )}
      </div>
    </div>
  );
}
