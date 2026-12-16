import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

/** The admin a Slack account acts as, by the name their work is credited to. */
export interface SlackLinkedAdmin {
  firstName: string;
  lastName: string;
}

/**
 * The admin account a Slack user id acts as, or `null` when there is none: the
 * account linked to that Slack user whose role is admin, and among several the
 * most recently linked — the same choice the database makes for an Accept press.
 *
 * The id comes from Slack's signed request and the read needs no session, so it
 * runs on the service-role client, which every row here is granted to.
 */
export async function findSlackLinkedAdmin(slackUserId: string): Promise<SlackLinkedAdmin | null> {
  const { data, error } = await createAdminClient()
    .from("slack_links")
    .select("profile:profiles!inner(first_name, last_name, role)")
    .eq("slack_user_id", slackUserId)
    .eq("profile.role", "admin")
    .order("linked_at", { ascending: false })
    .order("profile_id")
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (data === null) return null;
  return {
    firstName: data.profile.first_name,
    lastName: data.profile.last_name,
  };
}
