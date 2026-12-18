import { z } from "zod";

/**
 * Wire contracts for which admin a Slack user acts as, decided in the database
 * by `require_slack_linked_admin` and reached by every Slack-facing function.
 */

/**
 * The SQLSTATE every Slack-facing function raises when the Slack user id has
 * no admin account linked to it — no link at all, or links only to accounts
 * that are not admins. The Slack app answers it by asking the person to link
 * their account.
 */
export const SLACK_ADMIN_NOT_LINKED_SQLSTATE = "P0034";

/** `get_admin_for_slack_user`: which admin a Slack user id acts as. */
export const slackLinkedAdmin = z.object({
  profile_id: z.string(),
  first_name: z.string(),
  /** May be empty: `profiles.last_name` allows it. */
  last_name: z.string(),
});
