import { headers } from "next/headers";
import type { GeduContractSeed } from "@/components/gedu/contract/gedu-contract-settings-card";
import { SettingsSectionContent } from "@/components/settings/settings-section-content";
import { ATTACHABLE_GAMER_PHOTO_CONSENT_TYPES } from "@/lib/constants/gamer-photo-consents";
import { MCP_ENDPOINT_PATH } from "@/lib/mcp/auth";
import { readPhoneFieldSetup } from "@/lib/phone-field-setup.server";
import { createClient, getUserWithProfile } from "@/lib/supabase/server";
import { getOrigin } from "@/lib/url";
// Imported from the service module rather than the package index because that
// index re-exports `"use client"` query hooks, which a server component would
// pull in as client references.
import { resolveGamerPhotoConsents } from "@/services/gamer-photo-consents/resolve-gamer-photo-consents";
import { DiscordLinkService } from "@/services/discord-link/discord-link.service";
import { SlackLinkService } from "@/services/slack-link/slack-link.service";
import { GeduContractService } from "@/services/gedu/gedu-contract.service";
import type { AppSupabaseClient, GamerSignIn } from "@/types";

/**
 * The signed-in gedu's contract acceptances, and the moment they were read.
 *
 * Read with the viewer's **own** RLS-scoped client, never the admin one: the
 * `gedus_read_own_contract_acceptances` policy already scopes a gedu to their
 * own rows, so Postgres is the access gate and there is no service-role bypass
 * on this path. It is the same select the client hook would fire, one network
 * hop earlier, so both paths share one shape and the seed cannot disagree with
 * the refetch.
 *
 * **A failure is not caught.** It throws, and the page throws with it — see the
 * route below for why this page does not degrade the way its neighbours do. The
 * moment is stamped here, next to the read it describes, so a payload replayed
 * from the router cache is aged rather than taken for fresh.
 */
async function readGeduContractSeed(
  supabase: AppSupabaseClient,
  geduId: string,
): Promise<GeduContractSeed> {
  const acceptances = await new GeduContractService(supabase).getAcceptances(
    geduId,
  );
  return { acceptances, fetchedAt: Date.now() };
}

/**
 * How this gamer signs in, resolved before the first byte.
 *
 * Three things on this page key on it — whether the Email field exists at all,
 * whether the verify line and button do, and whether the password-reset button
 * does — so a value that arrived a round trip after the page would insert a
 * whole field into the middle of a form somebody was already reading. Reading it
 * here is what keeps that from being a shift (`src/CLAUDE.md`, "Layout &
 * Scrolling"): the body paints once, in its final shape.
 *
 * **A failed or missing read answers `parent`, and that is the conservative
 * answer rather than a fallback that pretends.** `parent` is the mode that shows
 * no address, no verification state and no password affordance — exactly what
 * every gamer's settings page showed before the modes existed — so the worst
 * this can do is withhold something, never invent a credential.
 */
async function readGamerSignIn(
  supabase: AppSupabaseClient,
  gamerId: string,
): Promise<GamerSignIn> {
  const { data } = await supabase
    .from("gamer_profiles")
    .select("sign_in")
    .eq("user_id", gamerId)
    .maybeSingle();
  return data?.sign_in ?? "parent";
}

/**
 * What this child's parent has said about photographs of them, resolved before
 * the first byte.
 *
 * **Read here rather than in the body, and the reason is the sentence's own
 * length.** The card states one of two sentences and they do not wrap to the
 * same number of lines, so a value arriving a round trip after the page would
 * grow the card and push the security card below it down — a shift on data's own
 * schedule. The alternatives were to reserve the taller sentence's height, which
 * leaves a hole under the shorter one at every width and in every locale, or to
 * paint the card late, which is the same shift wearing a different coat. This
 * page already blocks on a server read for exactly this reason one function up,
 * so the body paints once in its final shape and there is nothing to reserve.
 *
 * **A failed or missing read answers `false`, which is not a fallback but the
 * feature's own default.** An absent row means the question was never put to
 * this child's parent, and that renders identically to a stored "no"
 * everywhere: the child stays out of the photographs. So the conservative
 * answer and the honest one are the same answer, and the worst a network blip
 * can do here is tell a child their parent has not said yes — never the
 * reverse.
 */
async function readGamerPhotoConsentGranted(
  supabase: AppSupabaseClient,
  gamerId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("gamer_photo_consents")
    .select("gamer_id, consent_type, granted, updated_at")
    .eq("gamer_id", gamerId);
  // The same conjunction every staff surface resolves: allowed only where every
  // attachable consent is granted. Reused rather than restated so this sentence
  // cannot say yes on the day a second partner joins the enum while a gedu's
  // roster, reading the same rows, says no.
  return (
    resolveGamerPhotoConsents(data ?? [], ATTACHABLE_GAMER_PHOTO_CONSENT_TYPES).get(
      gamerId,
    ) ?? false
  );
}

/**
 * The Discord username an admin or a Gedu has linked, or `null` when they have
 * not linked one. Read here so the Discord field paints with its value and its
 * matching sentence underneath, rather than changing both a round trip later.
 * The owner's own row, through their own client: RLS is the gate.
 */
async function readDiscordUsername(
  supabase: AppSupabaseClient,
  profileId: string,
): Promise<string | null> {
  const link = await new DiscordLinkService(supabase).getLink(profileId);
  return link?.discord_username ?? null;
}

/**
 * The Slack username an admin has linked, or `null` when they have not linked
 * one — read for the Discord username's reason, and the same way.
 */
async function readSlackUsername(
  supabase: AppSupabaseClient,
  profileId: string,
): Promise<string | null> {
  const link = await new SlackLinkService(supabase).getLink(profileId);
  return link?.slack_username ?? null;
}

/**
 * `/settings` — one page for every role, and a data shell in front of it.
 *
 * The body is a client component that reads the viewer's profile from the auth
 * provider, so almost nothing here needs resolving server-side. The exceptions
 * are the cards whose body a read decides — a gedu's contract card, a gamer's
 * sign-in fields and photo sentence, a staff member's linked Discord account,
 * an admin's linked Slack account — and reading them here is what lets each
 * paint at its final height. An admin's MCP card needs no read, but its URL is
 * built here, because only the server knows the trusted origin to build it on.
 *
 * **Each role is read for only what it renders.** A query for a card that will
 * not exist is a round trip for nothing — the role is resolved from the
 * `getClaims()`-verified profile, never from request input. That also makes each
 * seed's presence the role test the body uses: it exists exactly when this route
 * saw that role.
 *
 * **This page renders whole or it fails, which is a deliberate deviation from
 * the parent dashboard's precedent.** That dashboard swallows a failed prefetch
 * and seeds nothing, because its seeds *enrich* a page that is already useful
 * without them and it is the highest-traffic page we have — degrading there
 * keeps a working page working. Nothing of the sort is true here: this page
 * already hard-depends on a server identity read to render at all, it is a
 * low-traffic utility page, and the owner ruled for two-state simplicity over a
 * third state that exists only for an error nobody sees. So the gedu, Discord and
 * Slack reads throw and the page errors like any other server render.
 *
 * The accepted cost, stated plainly: every settings visit but a parent's blocks
 * on its reads before the first byte.
 */
export default async function SettingsPage() {
  // Every role's body takes the phone field's setup; a gamer's renders no
  // phone field, but one shape for every role is simpler than a fourth role
  // test.
  const [userWithProfile, phoneField] = await Promise.all([
    getUserWithProfile(),
    readPhoneFieldSetup(),
  ]);

  if (userWithProfile?.profile?.role === "gamer") {
    // The child's own rows, read with the child's own client: the
    // `gamers_read_own_gamer_profile` and `gamers_read_own_photo_consents`
    // policies scope them, so Postgres is the gate and there is no service-role
    // bypass on this path. Both reads go out together — neither decides the
    // other, and a gamer's settings visit already blocks on the first.
    const supabase = await createClient();
    const [gamerSignIn, photoConsentGranted] = await Promise.all([
      readGamerSignIn(supabase, userWithProfile.user.id),
      readGamerPhotoConsentGranted(supabase, userWithProfile.user.id),
    ]);
    return (
      <SettingsSectionContent
        gamerSignIn={gamerSignIn}
        photoConsentGranted={photoConsentGranted}
        phoneField={phoneField}
      />
    );
  }

  if (userWithProfile?.profile?.role === "admin") {
    // The MCP card shows this environment's own endpoint, so the origin is the
    // request's — through `getOrigin`, which trusts the Host header only when it
    // names this deployment, never the raw header and never the browser's.
    const supabase = await createClient();
    const [requestHeaders, discordUsername, slackUsername] = await Promise.all([
      headers(),
      readDiscordUsername(supabase, userWithProfile.user.id),
      readSlackUsername(supabase, userWithProfile.user.id),
    ]);
    const mcpServerUrl = `${getOrigin(requestHeaders)}${MCP_ENDPOINT_PATH}`;
    return (
      <SettingsSectionContent
        mcpServerUrl={mcpServerUrl}
        discordUsername={discordUsername}
        slackUsername={slackUsername}
        phoneField={phoneField}
      />
    );
  }

  if (userWithProfile?.profile?.role !== "gedu") {
    return <SettingsSectionContent phoneField={phoneField} />;
  }

  // One client, threaded — the same shape the sibling /gedu/contract route
  // uses. The read helper takes it rather than building a second one.
  const supabase = await createClient();
  const [geduContractSeed, discordUsername] = await Promise.all([
    readGeduContractSeed(supabase, userWithProfile.user.id),
    readDiscordUsername(supabase, userWithProfile.user.id),
  ]);

  return (
    <SettingsSectionContent
      geduContractSeed={geduContractSeed}
      discordUsername={discordUsername}
      phoneField={phoneField}
    />
  );
}
