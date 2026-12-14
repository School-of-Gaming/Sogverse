"use client";

import { useState } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import { IdCard, User, Lock, LogOut, MailCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { Heading } from "@sog/ui";
import {
  Alert,
  AlertDescription,
  StatusLine,
} from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { codeTag } from "@/components/ui/inline-code";
import discordSymbol from "@/assets/partners/discord-symbol-blurple.svg";
import slackMark from "@/assets/partners/slack-mark-color.svg";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Avatar } from "@/components/ui/avatar";
import { Identicon } from "@/components/ui/identicon";
import { GameAccountCard } from "@/components/game-account";
import { InternationalPhoneInput } from "@/components/ui/phone-input";
import { SpokenLanguageCheckboxes } from "@/components/ui/spoken-language-checkboxes";
import { GeduCoverageEditor } from "@/components/gedu/gedu-coverage-editor";
import {
  GeduContractSettingsCard,
  type GeduContractSeed,
} from "@/components/gedu/contract/gedu-contract-settings-card";
import { HomeLocationField } from "@/components/locations/home-location-field";
import {
  MarketingPreferencesFields,
  MARKETING_CONSENT_ORDER,
  type SchoolOfGamingEmailState,
} from "@/components/settings/marketing-preferences-fields";
import { GamerPhotoConsentNotice } from "@/components/settings/gamer-photo-consent-notice";
import { McpServerCard } from "@/components/settings/mcp-server-card";
import { NotificationPreferencesCard } from "@/components/settings/notification-preferences-card";
import type { LocationPick } from "@/components/locations/location-picker-panel";
import { NAME_MIN_LENGTH, NAME_MAX_LENGTH } from "@/lib/constants/account-limits";
import { ROUTES } from "@/lib/constants/routes";
import { useAuth } from "@/providers";
import { isValidPhoneNumber } from "react-phone-number-input";
import {
  useUpdateProfile,
  useSendVerificationEmail,
} from "@/services/users/users.queries";
import { useLocationsByIds } from "@/services/locations/locations.queries";
import type { LocationWithChain } from "@/services/locations/locations.service";
import { toE164Digits } from "@/lib/constants/phone";
import type { PhoneFieldSetup } from "@/lib/phone-field-setup";
import {
  useMyMinecraftAccount,
  useUpdateMyMinecraft,
} from "@/services/minecraft/minecraft.queries";
import {
  useMyRobloxAccount,
  useUpdateMyRoblox,
} from "@/services/roblox/roblox.queries";
import {
  useMyMarketingConsents,
  useSetMarketingConsent,
} from "@/services/marketing-consents/marketing-consents.queries";
import {
  useMyEmailMarketing,
  useSetMyEmailMarketing,
} from "@/services/email-marketing/email-marketing.queries";
import { hasRealEmail, gamerUsernameFromEmail } from "@/lib/gamer-sign-in";
import { trimPersonName } from "@/lib/person-name-trim";
import {
  isGamerProfile,
  type GamerSignIn,
  type MarketingConsent,
  type MarketingConsentType,
  type ProfileUpdate,
  type SpokenLanguageCode,
} from "@/types";

/**
 * The baseline a failed marketing-consent read falls back to: nothing granted.
 *
 * Module-level so it is one stable array rather than a fresh one per render —
 * the value is read during render and never mutated, and a new identity each
 * time is churn with no reader.
 */
const NO_MARKETING_CONSENTS: readonly MarketingConsent[] = [];

/** Which sentence a refused personal-information save shows: a `settings` key. */
type ProfileSaveError =
  | "invalidPhone"
  | "firstNameRequired"
  | "lastNameRequired"
  | "failedToUpdateProfile";

/**
 * The read-only username row's id. A named constant rather than a literal in
 * the markup because the literal-string lint reads JSX attributes and cannot
 * tell a DOM id apart from copy.
 */
const GAMER_USERNAME_FIELD_ID = "settings-gamer-username";

/** The Discord row's id, a constant for the same reason as the one above. */
const DISCORD_FIELD_ID = "settings-discord";

/** The Slack row's id, likewise. */
const SLACK_FIELD_ID = "settings-slack";

/**
 * A keyed location read, as the picker's own value shape. The two are already
 * the same information — a row plus its ancestors, nearest first — so this only
 * renames the row half; there is nothing to look up and nothing to reconcile.
 */
function toLocationPick(row: LocationWithChain | undefined): LocationPick | null {
  if (!row) return null;
  return { location: row, ancestors: row.ancestors };
}

export function SettingsSectionContent({
  geduContractSeed,
  gamerSignIn,
  photoConsentGranted = false,
  mcpServerUrl,
  discordUsername,
  slackUsername,
  phoneField,
}: {
  /**
   * The Discord username this account has linked, read by the route; `null`
   * when it has linked none.
   *
   * **Absent means "neither an admin nor a Gedu"**, the same way
   * `mcpServerUrl`'s absence means "not an admin": only staff link a Discord
   * account, the route reads the link only for them, and so its presence is the
   * role test the field renders on.
   */
  discordUsername?: string | null;
  /**
   * The Slack username this account has linked, read by the route; `null` when
   * it has linked none.
   *
   * **Absent means "not an admin"**: only an admin links a Slack account, so
   * the route reads the link only for one, and its presence is the role test
   * the field renders on.
   */
  slackUsername?: string | null;
  /**
   * This environment's MCP endpoint, built by the route on the request's
   * trusted origin.
   *
   * **Absent means "not an admin"**, the same way `geduContractSeed`'s absence
   * means "not a gedu": the route builds it only for an admin, so its presence
   * is the role test the card renders on.
   */
  mcpServerUrl?: string;
  /**
   * Whether this child's parent has said photos and videos of them may be used,
   * read by the route before the page rendered.
   *
   * **Defaults to `false`, and for a non-gamer that default is never read** —
   * the card it feeds is rendered only for a gamer. For a gamer it is the
   * feature's own default rather than a placeholder: an unanswered question and
   * a stored "no" mean the same thing here, which is that the child stays out of
   * the photographs.
   */
  photoConsentGranted?: boolean;
  /**
   * How this gamer signs in, read by the route before the page rendered.
   *
   * **Absent means "not a gamer"**, the same way `geduContractSeed`'s absence
   * means "not a gedu": every other role holds a real mailbox by construction,
   * so there is nothing to resolve for them. Passed down rather than fetched
   * here because three of this card's rows key on it — see the route.
   */
  gamerSignIn?: GamerSignIn;
  /**
   * A gedu's contract acceptances as the route read them, with the moment it
   * read them. Threaded straight through to the card's data shell, which seeds
   * the very cache entry the hook reads.
   *
   * **Absent means "not a gedu", and nothing else.** The route reads only for a
   * gedu and fails rather than render this page without an answer, so there is
   * no failed-read value to carry and no third state for the card to be in.
   */
  geduContractSeed?: GeduContractSeed;
  /**
   * The phone field's starting country and country names, read by the route.
   * A saved number keeps its own country; the starting country only shows on
   * an empty field.
   */
  phoneField: PhoneFieldSetup;
}) {
  const t = useTranslations('settings');
  const c = useTranslations('common');
  const { user, profile, refreshProfile } = useAuth();
  const updateProfile = useUpdateProfile();
  const router = useRouter();
  // Game identities belong to the people who play: a child and the educator
  // running the session. A parent's own account has none.
  const showGameAccounts = profile?.role === "gamer" || profile?.role === "gedu";
  const isGedu = profile?.role === "gedu";
  const isGamer = isGamerProfile(profile);
  const isParent = profile?.role === "customer";
  const isAdmin = profile?.role === "admin";
  // **The question is whether this account's address reaches a person, not
  // whether its holder is a child.** Every adult holds a mailbox; a gamer holds
  // one only in `email` mode. The three rows below that used to test the role
  // test this instead, because the role was only ever standing in for it — and
  // it stopped being a safe stand-in the day a child could be given a real
  // address of their own.
  const hasMailbox = hasRealEmail({
    role: profile?.role ?? null,
    sign_in: gamerSignIn ?? null,
  });
  // A username-mode child's username lives in the local part of their synthetic
  // address and nowhere else, so it is read back out rather than looked up.
  const gamerUsername =
    gamerSignIn === "username" ? gamerUsernameFromEmail(profile?.email) : null;
  const { data: mcAccount } = useMyMinecraftAccount();
  const updateMyMc = useUpdateMyMinecraft();
  const { data: robloxAccount } = useMyRobloxAccount();
  const updateMyRoblox = useUpdateMyRoblox();

  const [firstName, setFirstName] = useState(profile?.first_name ?? "");
  const [lastName, setLastName] = useState(profile?.last_name ?? "");
  const [phone, setPhone] = useState(profile?.phone ? `+${profile.phone}` : "");
  const [spokenLanguages, setSpokenLanguages] = useState<SpokenLanguageCode[]>(
    profile?.spoken_languages ?? [],
  );
  const [isSaving, setIsSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<ProfileSaveError | null>(null);

  // ---------------------------------------------------------------------
  // Email verification
  //
  // The profile is seeded server-side in the root layout, so the verified /
  // unverified line is decided before the first paint and never arrives late —
  // nothing under it moves once the page is up. The gamer's sign-in mode is
  // seeded by the route for the same reason.
  //
  // Most gamers still have no line, because most gamers hold a synthetic
  // `@gamer.sogverse.internal` address that reaches no inbox and a "verified"
  // stamp on one would mean nothing. A gamer in `email` mode is the exception
  // and gets the whole field: a real mailbox, a real verification state, and the
  // button to re-send — the same three things every adult has, because it is the
  // same question about the same kind of address.
  // ---------------------------------------------------------------------
  const isEmailVerified = profile?.email_verified_at !== null && profile?.email_verified_at !== undefined;
  const sendVerification = useSendVerificationEmail();
  // Local, and deliberately not a shared hook (see the loading-state rule in
  // CLAUDE.md — the extraction was tried and rejected). `sending` is what the
  // button reads, because React Query's `isPending` flips false a render before
  // the outcome handlers run.
  const [sendingVerification, setSendingVerification] = useState(false);
  // Three outcomes rather than two: `rate_limited` is the per-hour limit the
  // send route enforces in the database, and it needs its own sentence because
  // "try again" — the advice a generic failure gives — is exactly the wrong
  // thing to tell someone who has already tried six times.
  const [verificationOutcome, setVerificationOutcome] = useState<
    "sent" | "rate_limited" | "failed" | null
  >(null);

  const handleSendVerificationEmail = () => {
    // Live before any render after the click. Every outcome clears it, because
    // the user stays on this page in all of them and a second send — after a
    // mail that never arrived, or to a second device — is a legitimate thing to
    // want. That includes the rate-limited one: the button has to come back for
    // the next attempt an hour later to be possible at all.
    setSendingVerification(true);
    setVerificationOutcome(null);
    sendVerification.mutate(undefined, {
      onSuccess: (outcome) => {
        setVerificationOutcome(outcome);
        setSendingVerification(false);
      },
      onError: () => {
        setVerificationOutcome("failed");
        setSendingVerification(false);
      },
    });
  };

  // ---------------------------------------------------------------------
  // Password reset
  //
  // The button sends the ordinary password-reset mail — the same route the
  // public forgot-password form posts to — and says so inline. It navigates
  // nowhere: the reset itself happens on /reset-password, which only works
  // with the single-use token the mail carries, so walking someone there
  // without one is a dead end (that was the bug this replaced).
  //
  // **The gate is a deliverable address, which is exactly what it looks like.**
  // A reset mail sent to a synthetic `@gamer.sogverse.internal` handle arrives
  // nowhere, so the button would be a click that does nothing — and the send
  // helper refuses such an address anyway. That covers a switch-only child (no
  // password to reset; the parent's switch mints the session) and a
  // username-mode one (a password their parent set and their parent resets, from
  // the child's card in My SOG). A child in `email` mode holds a mailbox and a
  // password of their own, so they get the button on the same terms as an adult.
  // ---------------------------------------------------------------------
  // Local and set synchronously before the request, for the same reason
  // `sendingVerification` above is. Every outcome clears it: the user stays on
  // this page, and asking for a second link — after a mail that never arrived,
  // or once the first has expired — is a legitimate thing to want.
  const [sendingPasswordReset, setSendingPasswordReset] = useState(false);
  // Two outcomes, not three. The forgot-password route enforces no rate limit
  // and answers 200 whatever it finds — that uniform answer is its enumeration
  // defence — so a server-side failure is indistinguishable from success here
  // and reads as "sent". `failed` therefore only fires on a network or
  // HTTP-level error, which is the accepted trade for not leaking which
  // addresses have accounts.
  const [passwordResetOutcome, setPasswordResetOutcome] = useState<
    "sent" | "failed" | null
  >(null);

  const handleSendPasswordReset = async (email: string) => {
    // Live before any render after the click — everything up to the first
    // `await` runs synchronously inside the event handler.
    setSendingPasswordReset(true);
    setPasswordResetOutcome(null);
    try {
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      setPasswordResetOutcome(response.ok ? "sent" : "failed");
    } catch {
      setPasswordResetOutcome("failed");
    } finally {
      setSendingPasswordReset(false);
    }
  };

  // ---------------------------------------------------------------------
  // The parent's own location
  //
  // Stored as a single `locations` id on the profile. The row behind it —
  // and the ancestor chain that renders its path — comes from one keyed read,
  // which is exactly the shape the picker hands back, so a place restored from
  // the database and a place just chosen are the same value to the field.
  // ---------------------------------------------------------------------
  // `isParent` is `profile?.role === "customer"`, which narrows `profile` to
  // non-null here — the field is only ever mounted for a parent anyway.
  const savedHomeLocationId = isParent ? profile.home_location_id : null;
  const { data: savedHomeLocationRows } = useLocationsByIds(
    savedHomeLocationId ? [savedHomeLocationId] : [],
  );

  /**
   * The saved value: `undefined` until the row lands, `null` once we know there
   * is none. With no id stored there is nothing to wait for, so that case
   * resolves synchronously and the field never blinks through an empty box on
   * its way to the prompt.
   *
   * A stored id that matches no row also lands here as `null` — a keyed read is
   * a lookup, not an assertion, and `ON DELETE SET NULL` means this should not
   * happen. Rendering it as "not chosen" is the honest answer either way.
   */
  const savedHomeLocation: LocationPick | null | undefined =
    savedHomeLocationId === null
      ? null
      : savedHomeLocationRows === undefined
        ? undefined
        : toLocationPick(savedHomeLocationRows[0]);

  /**
   * Any edit made on top of the saved value. Wrapped rather than held as a bare
   * `LocationPick | null`, because `null` is a real edit — the user cleared the
   * field — and would otherwise be indistinguishable from "no edit yet".
   */
  const [homeLocationEdit, setHomeLocationEdit] = useState<{
    pick: LocationPick | null;
  } | null>(null);
  const homeLocation = homeLocationEdit
    ? homeLocationEdit.pick
    : savedHomeLocation;

  // ---------------------------------------------------------------------
  // Marketing preferences
  //
  // A group inside this card rather than a card of its own, and therefore
  // saved by this card's button. Parents only: the consent is held by the adult
  // whose mailbox it is about, which is what the RPC's `assert_role('customer')`
  // guard enforces — for a gamer or a gedu the database would refuse the write,
  // so the group is not offered. The read is switched off for them for the same
  // reason: `useMyMarketingConsents` widens under an admin's own SELECT policy
  // and holds no grant for `anon`, so a caller that cannot promise a customer
  // session must not make it.
  // ---------------------------------------------------------------------
  const { data: marketingConsentRows, isError: marketingReadFailed } =
    useMyMarketingConsents({ enabled: isParent });
  const setMarketingConsent = useSetMarketingConsent();

  /**
   * The baseline the boxes render from and a save diffs against.
   *
   * **A failed read resolves to "nothing granted" rather than to "not known
   * yet".** The two states are the same `undefined` from the query's data, and
   * collapsing them left a parent staring at two boxes disabled forever with
   * nothing saying why — a dead control is a worse answer than a wrong-looking
   * one. So on an error the group renders unticked and *usable*, and the
   * ordinary change-only save logic runs against that empty baseline.
   *
   * **What makes an assumed-empty baseline safe is the change-only save.** An
   * untouched box equals the assumed baseline, so it is not written at all: a
   * parent who granted a consent months ago, hits a network blip today, and
   * saves an unrelated name change is not silently withdrawn — nothing about
   * their consents is sent. Only a box they actually moved is written, and it is
   * written as shown, because submitting the form is the parent saying the UI
   * state in front of them is what they want on file. Ticking something they
   * already held is then a no-op at the database, which the RPC handles by
   * appending no event.
   *
   * The loading path is untouched and still `undefined`: the boxes stay disabled
   * until the seed lands, which guards an edit/seed race rather than an error.
   */
  const marketingConsents = marketingReadFailed
    ? NO_MARKETING_CONSENTS
    : marketingConsentRows;

  /**
   * What the baseline says is granted. A consent with no row at all is a no.
   * Keyed rather than compared with `===`: the enum has one member today, so a
   * comparison between two of its values is always true and the linter refuses
   * it; a lookup keyed at the enum asks the question honestly when a second
   * joins.
   */
  const savedMarketingGranted = (consentType: MarketingConsentType) =>
    new Map<MarketingConsentType, boolean>(
      (marketingConsents ?? []).map((row) => [row.consent_type, row.granted]),
    ).get(consentType) ?? false;

  /**
   * Edits made on top of the saved answers, keyed by consent.
   *
   * The same wrapper-over-the-saved-value shape the home location above uses,
   * and for the same reason: `false` is a real edit — the parent unticked the
   * box — and a bare boolean map could not tell it from "not touched yet".
   * Untouched consents stay absent, which is what lets a save write only what
   * actually changed.
   */
  const [marketingEdits, setMarketingEdits] = useState<
    Partial<Record<MarketingConsentType, boolean>>
  >({});
  const marketingGranted = (consentType: MarketingConsentType) =>
    marketingEdits[consentType] ?? savedMarketingGranted(consentType);

  // School of Gaming's own email marketing lives in Klaviyo and is read and
  // written there live; Sogverse stores none of it. Parents only, like the
  // consents above. Edited like every other field here and committed by the
  // Save button — `null` is "not touched", so a save writes it only when the
  // parent actually moved the box.
  const emailMarketing = useMyEmailMarketing({ enabled: isParent });
  const setEmailMarketing = useSetMyEmailMarketing();
  const [emailMarketingEdit, setEmailMarketingEdit] = useState<boolean | null>(null);
  const savedEmailMarketing = emailMarketing.data?.subscribed;
  // A retry after a failure flies with the error still set: it is loading again.
  const schoolOfGamingEmail: SchoolOfGamingEmailState =
    savedEmailMarketing !== undefined
      ? { subscribed: emailMarketingEdit ?? savedEmailMarketing }
      : emailMarketing.isError && !emailMarketing.isFetching
        ? "failed"
        : "loading";

  const handleSaveProfile = async () => {
    if (!user) return;

    setIsSaving(true);
    setSuccessMessage(null);
    setSaveError(null);

    try {
      if (phone && !isValidPhoneNumber(phone)) {
        setSaveError("invalidPhone");
        setIsSaving(false);
        return;
      }

      // The profiles CHECK refuses a first name that is empty once trimmed;
      // saying so here keeps a refusal from reading as a failed save. A gamer
      // has no name field to leave empty: their name is read-only here.
      if (!isGamer && trimPersonName(firstName).length < NAME_MIN_LENGTH) {
        setSaveError("firstNameRequired");
        setIsSaving(false);
        return;
      }

      // Last name is required for non-gamers. This also gradually backfills
      // legacy rows that hold an empty last name from before it was required.
      if (!isGamer && trimPersonName(lastName).length < NAME_MIN_LENGTH) {
        setSaveError("lastNameRequired");
        setIsSaving(false);
        return;
      }

      const updates: ProfileUpdate = {
        spoken_languages: spokenLanguages,
      };

      // A gamer's save writes neither key. A child's name is changed by their
      // parent or an admin, never from the child's own session — the database
      // refuses that — so their settings show it read-only. And a child's phone
      // number is data we do not want to hold, so the field is not rendered
      // and the key not written: omitting it is what guarantees a save can
      // never store one.
      if (!isGamer) {
        // Trimmed on the way out. This write goes straight to Supabase from
        // the browser — no route, no contract — so nothing downstream will
        // strip whitespace the field picked up.
        updates.first_name = trimPersonName(firstName);
        updates.last_name = trimPersonName(lastName);
        updates.phone = toE164Digits(phone);
      }

      // Only when we know what the current value is. An unresolved read is
      // `undefined`, and writing `null` for it would clear a location the user
      // never touched and has not even been shown yet — omitting the key leaves
      // it alone. A cleared field is `null` and does have to be written.
      if (isParent && homeLocation !== undefined) {
        updates.home_location_id = homeLocation?.location.id ?? null;
      }

      await updateProfile.mutateAsync({ userId: user.id, updates });
      await refreshProfile();

      // Marketing consents are separate writes, because they are: each one is
      // an RPC that appends to the consent event log, not a profile column. So
      // they run after the profile update has landed, and **only for the
      // consents whose answer actually changed** — the RPC would no-op an
      // unchanged one, but a no-op still costs a round trip and still writes a
      // "source: settings" touch nobody made.
      //
      // Skipped entirely while the read is UNRESOLVED: the boxes were disabled,
      // so there are no edits, and comparing against a seed of `false` would
      // manufacture a write for a parent who is already opted in. A read that
      // FAILED is a different case and passes this gate deliberately — its
      // baseline is the empty one above, and the change-only comparison is what
      // keeps that safe: an untouched box matches the assumed baseline and is
      // never sent, so only a box the parent actually moved is written.
      //
      // **A refusal here throws into the catch below**, which is the deliberate
      // partial-failure shape: the profile half has already saved, so the
      // reader sees the error and no success line — the honest report of "some
      // of that did not land". The boxes keep showing what they chose (the
      // edits are local and a failed write leaves them untouched), so pressing
      // Save again re-attempts exactly the consents that still differ. The
      // profile update re-running with identical values is harmless.
      if (isParent && marketingConsents !== undefined) {
        for (const consentType of MARKETING_CONSENT_ORDER) {
          const next = marketingGranted(consentType);
          if (next === savedMarketingGranted(consentType)) continue;
          await setMarketingConsent.mutateAsync({
            consentType,
            granted: next,
            source: "settings",
          });
        }
      }

      // Klaviyo last, and only when the box was moved off what Klaviyo
      // answered — an unanswered read leaves the box unclickable, so there is
      // no edit to send. A refusal throws into the catch like the consents.
      if (
        isParent &&
        savedEmailMarketing !== undefined &&
        emailMarketingEdit !== null &&
        emailMarketingEdit !== savedEmailMarketing
      ) {
        await setEmailMarketing.mutateAsync(emailMarketingEdit);
      }

      setSuccessMessage(t('profileUpdated'));
    } catch (error: unknown) {
      // Both halves write straight to Supabase — a profile update and the
      // consent `.rpc()` calls — so a failure arrives as a PostgrestError
      // carrying raw Postgres English: a guard's message, a constraint name.
      // Showing a parent "new row violates row-level security policy" is worse
      // than useless: it is untranslated, it means nothing to them, and it
      // leaks the shape of the schema. So the reader gets our own sentence,
      // and the original goes to the console.
      console.error("[settings] profile save failed:", error);
      setSaveError("failedToUpdateProfile");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Heading level={1} step="section">{c('settings')}</Heading>
        <p className="text-muted-foreground">
          {t('subtitle')}
        </p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <User className="h-5 w-5" />
            <Heading level={2} step="card-title">{t('personalInformation')}</Heading>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex items-center gap-4">
            <Avatar className="h-16 w-16">
              <Identicon id={profile?.id || user?.id || ""} size={64} />
            </Avatar>
            <div>
              <p className="font-medium">
                {[profile?.first_name, !isGamer && profile?.last_name].filter(Boolean).join(" ")}
              </p>
              {/* Same question as the Email field below, so the same test: a
                  synthetic handle is not an address anyone would recognise as
                  theirs, and printing one under someone's name would be
                  showing them an implementation detail. */}
              {hasMailbox && (
                <p className="text-sm text-muted-foreground">
                  {profile?.email}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t('roleAccount', { role: profile?.role ?? 'unknown' })}
              </p>
            </div>
          </div>

          {successMessage && (
            <Alert variant="success">
              <AlertDescription>{successMessage}</AlertDescription>
            </Alert>
          )}

          {saveError && (
            <Alert variant="destructive">
              <AlertDescription>
                {t(saveError)}
              </AlertDescription>
            </Alert>
          )}

          {/* A gamer's own name, read-only, the same way as their username
              below: `readOnly` rather than `disabled`, so it can still be
              tabbed to and selected, with the one line under it saying who
              can change it. */}
          {isGamer ? (
            <Field
              label={c('firstName')}
              htmlFor="firstName"
              hint={t('gamerNameFromParent')}
            >
              {({ hintId }) => (
                <Input
                  id="firstName"
                  value={profile.first_name}
                  readOnly
                  className="bg-lifted"
                  aria-describedby={hintId}
                />
              )}
            </Field>
          ) : (
            <Field label={c('firstName')} htmlFor="firstName">
              <Input
                id="firstName"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder={t('firstNamePlaceholder')}
                maxLength={NAME_MAX_LENGTH}
                autoComplete="given-name"
              />
            </Field>
          )}

          {!isGamer && (
            <Field label={c('lastName')} htmlFor="lastName">
              <Input
                id="lastName"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder={t('lastNamePlaceholder')}
                maxLength={NAME_MAX_LENGTH}
                autoComplete="family-name"
              />
            </Field>
          )}

          {/* No phone for gamers — a child's phone number is data we do not
              want to hold. The save path omits the key for gamers too. */}
          {!isGamer && (
            <Field label={c('phoneNumber')} htmlFor="phone" optional>
              <InternationalPhoneInput
                {...phoneField}
                id="phone"
                value={phone || undefined}
                onChange={(value) => setPhone(value ?? "")}
              />
            </Field>
          )}

          <SpokenLanguageCheckboxes
            selected={spokenLanguages}
            onChange={setSpokenLanguages}
          />

          {/* Between the spoken languages and the location: the two questions
              about what we send a family and where they are, under the fields
              that say who they are. Parents only — see the block above. */}
          {isParent && (
            <MarketingPreferencesFields
              schoolOfGaming={schoolOfGamingEmail}
              onSchoolOfGamingChange={setEmailMarketingEdit}
              onSchoolOfGamingRetry={() => void emailMarketing.refetch()}
              granted={marketingGranted}
              onChange={(consentType, next) =>
                setMarketingEdits((current) => ({
                  ...current,
                  [consentType]: next,
                }))
              }
              disabled={marketingConsents === undefined || isSaving}
            />
          )}

          {isParent && (
            <Field
              label={t('location')}
              htmlFor="homeLocation"
              optional
            >
              <HomeLocationField
                id="homeLocation"
                value={homeLocation}
                onChange={(pick) => setHomeLocationEdit({ pick })}
                disabled={isSaving}
              />
            </Field>
          )}

          {/* A username-mode child's own name for themselves, read-only: they
              type it to sign in, so they have to be able to look it up, and
              nobody but their parent may change it. The sentence under it says
              where a new password comes from — the one thing a child locked out
              of this account needs to know, and a mechanism rather than a
              reassurance. */}
          {/* `readOnly`, not `disabled`, and a label that names the input: the
              username is the one value a child comes here to look up, and a
              disabled input is skipped by the keyboard entirely — so it could
              be neither tabbed to nor selected to copy, and the label above it
              named nothing. */}
          {gamerUsername && (
            <Field
              label={t('usernameLabel')}
              htmlFor={GAMER_USERNAME_FIELD_ID}
              hint={t('gamerPasswordFromParent')}
            >
              {({ hintId }) => (
                <Input
                  id={GAMER_USERNAME_FIELD_ID}
                  value={gamerUsername}
                  readOnly
                  className="bg-lifted"
                  aria-describedby={hintId}
                />
              )}
            </Field>
          )}

          {hasMailbox && (
            <Field label={c('email')}>
              <Input
                value={profile?.email || ""}
                disabled
                className="bg-lifted"
              />
              {isEmailVerified ? (
                <p className="flex items-center gap-1.5 text-sm text-foreground">
                  <MailCheck
                    className="h-4 w-4 shrink-0 text-success"
                    aria-hidden
                  />
                  {t('emailVerified')}
                </p>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="text-sm text-muted-foreground">
                      {t('emailNotVerified')}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleSendVerificationEmail}
                      disabled={sendingVerification}
                    >
                      {sendingVerification
                        ? c('sending')
                        : t('sendVerificationEmail')}
                    </Button>
                  </div>
                  {verificationOutcome === "sent" && (
                    <StatusLine status="success">
                      {t('verificationEmailSent')}
                    </StatusLine>
                  )}
                  {/* Warning rather than destructive: nothing broke, and the
                      wait is short — but no mail went out, so it cannot read as
                      success either. */}
                  {verificationOutcome === "rate_limited" && (
                    <StatusLine status="warning">
                      {t('verificationEmailRateLimited')}
                    </StatusLine>
                  )}
                  {verificationOutcome === "failed" && (
                    <StatusLine status="destructive">
                      {t('verificationEmailFailed')}
                    </StatusLine>
                  )}
                </div>
              )}
            </Field>
          )}

          {/* Read-only like the address above it: the link is made from
              Discord, by the bot's /link command, so the sentence under the
              field says how rather than offering a control here. */}
          {discordUsername !== undefined && (
            <Field
              label={t('discord.label')}
              brandMark={discordSymbol}
              htmlFor={DISCORD_FIELD_ID}
              hint={t.rich(
                discordUsername === null
                  ? 'discord.linkHint'
                  : 'discord.relinkHint',
                { code: codeTag },
              )}
            >
              {({ hintId }) => (
                <Input
                  id={DISCORD_FIELD_ID}
                  value={discordUsername === null ? "" : `@${discordUsername}`}
                  placeholder={t('discord.notLinked')}
                  disabled
                  className="bg-lifted"
                  aria-describedby={hintId}
                />
              )}
            </Field>
          )}

          {/* The Discord field's twin, for an admin: read-only, because the
              link is made from Slack, by the app's /link command. */}
          {slackUsername !== undefined && (
            <Field
              label={t('slack.label')}
              brandMark={slackMark}
              htmlFor={SLACK_FIELD_ID}
              hint={t.rich(
                slackUsername === null ? 'slack.linkHint' : 'slack.relinkHint',
                { code: codeTag },
              )}
            >
              {({ hintId }) => (
                <Input
                  id={SLACK_FIELD_ID}
                  value={slackUsername === null ? "" : `@${slackUsername}`}
                  placeholder={t('slack.notLinked')}
                  disabled
                  className="bg-lifted"
                  aria-describedby={hintId}
                />
              )}
            </Field>
          )}

          <Button onClick={handleSaveProfile} disabled={isSaving}>
            {isSaving ? c('saving') : c('saveChanges')}
          </Button>
        </CardContent>
      </Card>

      {/* The public team profile, for the two roles that have one. Straight
          under the account card, whose name and spoken languages the profile
          shows but does not edit. The role is seeded server-side, so the card
          is there on first paint. */}
      {(isGedu || profile?.role === "admin") && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <IdCard className="h-5 w-5" />
              <Heading level={2} step="card-title">{t('teamProfile.title')}</Heading>
            </div>
            <CardDescription>{t('teamProfile.description')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href={ROUTES.settingsTeamProfile}
              className={buttonVariants({ variant: "outline" })}
            >
              {t('teamProfile.edit')}
            </Link>
          </CardContent>
        </Card>
      )}

      {/* Under the team profile, the admin's other card: where an AI app
          connects to act as them. */}
      {mcpServerUrl && <McpServerCard url={mcpServerUrl} />}

      {isGedu && user && <GeduCoverageEditor geduId={user.id} />}

      {showGameAccounts && (
        <>
          <GameAccountCard
            platform="minecraft"
            title={t('minecraftAccount')}
            description={t('minecraftDescription')}
            username={mcAccount?.minecraft_username ?? null}
            externalId={mcAccount?.minecraft_uuid ?? null}
            onSave={(value) => updateMyMc.mutateAsync(value)}
            note={
              /* A courtesy credit, not a licence condition — mc-heads asks for
                 nothing and encourages this. One home is enough for a thank-you,
                 and this is the page where a person is looking at their own skin,
                 so it is the one that earns it. An anchor is fine here: the
                 no-off-site-links rule governs staff-authored copy shown to
                 families, not the app's own chrome. */
              <p className="text-xs text-muted-foreground">
                {t.rich('mcHeadsAttribution', {
                  link: (chunks) => (
                    <a
                      href="https://mc-heads.net"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-foreground"
                    >
                      {chunks}
                    </a>
                  ),
                })}
              </p>
            }
          />

          <GameAccountCard
            platform="roblox"
            title={t('robloxAccount')}
            description={t('robloxDescription')}
            username={robloxAccount?.roblox_username ?? null}
            externalId={robloxAccount?.roblox_user_id ?? null}
            onSave={(value) => updateMyRoblox.mutateAsync(value)}
          />
        </>
      )}

      {/* After the game identities and before security: what a child is called
          in a game, then what may be done with a picture of them, then the way
          out. Read-only — only their parent can answer it, from the child's page
          under the parent's My SOG. */}
      {isGamer && <GamerPhotoConsentNotice granted={photoConsentGranted} />}

      {/* The seed's presence is the role test: the route reads these rows only
          for a gedu, so a viewer who is not one has nothing to hand down and no
          card to render. */}
      {user && geduContractSeed && (
        <GeduContractSettingsCard geduId={user.id} seed={geduContractSeed} />
      )}

      {/* Which notifications reach the viewer, by channel. Shown only to a
          viewer with at least one toggle — today an admin, since the only
          kind is an admin's. */}
      {isAdmin && <NotificationPreferencesCard />}

      {/* Security is the last card on the page for every role — an owner
          ruling. The exit and the rarely-used credential actions come after the
          things people came to edit. */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Lock className="h-5 w-5" />
            <Heading level={2} step="card-title">{c('security')}</Heading>
          </div>
          <CardDescription>
            {t('securityDescription')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-3">
            {/* See the password-reset block above for why an account with no
                deliverable address has none. */}
            {profile && hasMailbox && (
              <Button
                variant="outline"
                onClick={() => handleSendPasswordReset(profile.email)}
                disabled={sendingPasswordReset}
              >
                {sendingPasswordReset ? c('sending') : t('resetPassword')}
              </Button>
            )}
            {profile?.role === "customer" && (
              <Button
                variant="outline"
                onClick={() => router.push(ROUTES.customer.changePin)}
              >
                {t('changePin')}
              </Button>
            )}
            <form action="/api/auth/signout" method="post">
              <Button type="submit" variant="destructive">
                <LogOut className="h-4 w-4" />
                {c('signOut')}
              </Button>
            </form>
          </div>
          {passwordResetOutcome === "sent" && (
            <StatusLine status="success">
              {t('resetPasswordEmailSent', { email: profile?.email ?? "" })}
            </StatusLine>
          )}
          {passwordResetOutcome === "failed" && (
            <StatusLine status="destructive">
              {t('resetPasswordEmailFailed')}
            </StatusLine>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

