import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import {
  SlackLinkConfirm,
  SlackLinkDead,
  SlackLinkRefused,
} from "@/components/slack-link/slack-link";
import { redirectToSignIn } from "@/lib/navigation/return-target.server";
import { readSlackLinkToken } from "@/lib/slack-link-token.server";
import { getUserWithProfile } from "@/lib/supabase/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("metadata.pages");
  return {
    title: t("linkSlack"),
    robots: { index: false, follow: false },
  };
}

/**
 * `/link-slack?token=…` — where the Slack app's link command sends an admin to
 * link the Slack account that ran it, so its Accept buttons act as them.
 *
 * The proxy sends a signed-out visitor to sign in, carrying this address with
 * its token, and lets every signed-in role through to the page, which then
 * decides, exactly as `/link-discord` does:
 *
 * 1. **Not an admin** → refused, with no button.
 * 2. **No single token** → the dead-link card, sending them back to Slack.
 * 3. **An unknown, used or expired token** → its dead-link card, no button.
 * 4. Otherwise the question, naming the Slack account the token would link.
 *    **Rendering spends nothing**: only the button's POST does.
 */
export default async function LinkSlackPage({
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

  if (viewer.profile?.role !== "admin") return <SlackLinkRefused />;

  if (!token) return <SlackLinkDead reason="missingToken" />;

  // A service-role read, because only the service role is granted the token
  // table; it never deletes or spends the token. Reached only past the admin
  // gate above, so nobody else learns whose a token is.
  const state = await readSlackLinkToken(token);
  if (state.kind !== "live") return <SlackLinkDead reason={state.kind} />;

  return <SlackLinkConfirm token={token} slackUsername={state.slackUsername} />;
}
