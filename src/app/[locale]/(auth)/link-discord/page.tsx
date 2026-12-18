import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import {
  DiscordLinkConfirm,
  DiscordLinkDead,
  DiscordLinkRefused,
} from "@/components/discord-link/discord-link";
import { readDiscordLinkToken } from "@/lib/discord-link-token.server";
import { redirectToSignIn } from "@/lib/navigation/return-target.server";
import { getUserWithProfile } from "@/lib/supabase/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("metadata.pages");
  return {
    title: t("linkDiscord"),
    robots: { index: false, follow: false },
  };
}

/**
 * `/link-discord?token=…` — where the Discord bot's `/link` reply sends a Gedu
 * or an admin to link the Discord account that ran it.
 *
 * The proxy sends a signed-out visitor to sign in, carrying this address with
 * its token, and lets every signed-in role through to the page, which then
 * decides:
 *
 * 1. **Not a Gedu or an admin** → refused, with no button.
 * 2. **No single token** → the dead-link card, sending them back to Discord.
 * 3. **An unknown, used or expired token** → its dead-link card, no button.
 * 4. Otherwise the question, naming the Discord account the token would link,
 *    so a Gedu sent a link someone else minted sees whose account it is
 *    before linking it. **Rendering spends nothing**: the token is only spent
 *    by the button's POST, so a link opened by a preview bot or a scanner is
 *    still good when its owner presses it.
 */
export default async function LinkDiscordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token: raw } = await searchParams;
  // A repeated `?token=a&token=b` names no one token.
  const token = typeof raw === "string" && raw !== "" ? raw : null;

  // A session that expired between the proxy's check and this read.
  const viewer = await getUserWithProfile();
  if (!viewer) return redirectToSignIn();

  const role = viewer.profile?.role;
  if (role !== "admin" && role !== "gedu") return <DiscordLinkRefused />;

  if (!token) return <DiscordLinkDead reason="missingToken" />;

  // A service-role read, because only the service role is granted the token
  // table; it never deletes or spends the token. Reached only past the role
  // gate above, so nobody but a Gedu or an admin learns whose a token is.
  const state = await readDiscordLinkToken(token);
  if (state.kind !== "live") return <DiscordLinkDead reason={state.kind} />;

  return (
    <DiscordLinkConfirm
      token={token}
      role={role}
      discordUsername={state.discordUsername}
    />
  );
}
