import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { SLACK_ADMIN_NOT_LINKED_SQLSTATE, slackLinkedAdmin } from "./slack-linked-admin.contracts";

/** The admin a Slack account acts as, by the name their work is credited to. */
export interface SlackLinkedAdmin {
  firstName: string;
  lastName: string;
}

/**
 * The admin account a Slack user id acts as, or `null` when there is none. The
 * choice — role admin now, the most recently linked of several — is the
 * database's, the same one an Accept press acts on.
 *
 * The id comes from Slack's signed request and the read needs no session, so it
 * runs on the service-role client, the one role the function is granted to.
 */
export async function findSlackLinkedAdmin(slackUserId: string): Promise<SlackLinkedAdmin | null> {
  const { data, error } = await createAdminClient().rpc("get_admin_for_slack_user", {
    p_slack_user_id: slackUserId,
  });
  if (error) {
    if (error.code === SLACK_ADMIN_NOT_LINKED_SQLSTATE) return null;
    throw error;
  }
  const admin = slackLinkedAdmin.parse(data);
  return { firstName: admin.first_name, lastName: admin.last_name };
}
