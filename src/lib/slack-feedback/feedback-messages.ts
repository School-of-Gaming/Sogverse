import {
  escapeSlack,
  type SlackBlock,
  type SlackEphemeralReply,
  type SlackMessage,
} from "@/lib/substitution-notifications/slack-message";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CHANNEL_ID,
  FIRST_RAN_INTO,
  type FeedbackCommand,
  type FeedbackDraft,
} from "./feedback-modal";
import type { FiledGitHubIssue, GitHubIssueDraft } from "./github-issues.server";

/**
 * **What a filed piece of feedback becomes**: the GitHub issue, the channel's
 * message about it, and the replies only the reporter sees.
 *
 * Pure. English, like the rest of the Slack app. Every value the reporter typed
 * that lands in mrkdwn is escaped; the details go out as plain text, which needs
 * no escaping and holds their full 3,000 characters under a section's cap.
 */

/** The label every issue filed through staging's command carries besides its category. */
const STAGING_TEST_LABEL = "staging test";

/** The credit an issue and its message carry: the linked admin, via Slack. */
export function feedbackCredit(admin: { firstName: string; lastName: string }): string {
  return `${`${admin.firstName} ${admin.lastName}`.trim()} via Slack`;
}

/** The issue: the summary as its title, the details and the credit as its body. */
export function buildFeedbackIssue({
  draft,
  command,
  credit,
}: {
  draft: FeedbackDraft;
  command: FeedbackCommand;
  credit: string;
}): GitHubIssueDraft {
  const above: string[] = [];
  if (draft.details !== "") above.push(draft.details);
  if (draft.firstRanInto !== "me") {
    above.push(`**First ran into this:** ${FIRST_RAN_INTO[draft.firstRanInto]}`);
  }
  // The rule sets the credit apart from what is above it; alone, it needs none.
  const footer = above.length === 0 ? [`_${credit}_`] : ["---", `_${credit}_`];
  return {
    title: draft.summary,
    body: [...above, ...footer].join("\n\n"),
    labels:
      command === "/feedback-sogverse-staging" ? [draft.category, STAGING_TEST_LABEL] : [draft.category],
  };
}

function mrkdwnSection(text: string): SlackBlock {
  return { type: "section", text: { type: "mrkdwn", text } };
}

function plainSection(text: string): SlackBlock {
  return { type: "section", text: { type: "plain_text", text, emoji: false } };
}

function field(name: string, value: string): { type: "mrkdwn"; text: string } {
  return { type: "mrkdwn", text: `*${name}*\n${value}` };
}

/** Where an issue lives, as a Slack link reading `#212`. */
function issueLink(issue: FiledGitHubIssue): string {
  return `<${issue.url}|#${issue.number}>`;
}

/**
 * The channel's message about a filed issue: everything it was filed with —
 * the summary, the category, the link, who first ran into it, who filed it and
 * the details.
 */
export function buildFeedbackChannelMessage({
  draft,
  credit,
  issue,
}: {
  draft: FeedbackDraft;
  credit: string;
  issue: FiledGitHubIssue;
}): SlackMessage {
  const category = FEEDBACK_CATEGORIES[draft.category];
  const fields = [
    field("Category", category.label),
    field("Issue", issueLink(issue)),
  ];
  if (draft.firstRanInto !== "me") {
    fields.push(field("First ran into this", FIRST_RAN_INTO[draft.firstRanInto]));
  }
  fields.push(field("From", escapeSlack(credit)));

  const blocks: SlackBlock[] = [
    mrkdwnSection(`${category.emoji} *${escapeSlack(draft.summary)}*`),
    { type: "section", fields },
  ];
  if (draft.details !== "") blocks.push(plainSection(draft.details));
  return {
    text: `${category.label}: ${escapeSlack(draft.summary)} (#${issue.number}), ${escapeSlack(credit)}`,
    blocks,
  };
}

/** The reporter's private note once the issue is filed. */
export function buildFeedbackFiledReply(issue: FiledGitHubIssue): SlackMessage {
  const line = `:white_check_mark: Filed as ${issueLink(issue)}. You can add screenshots on the issue page. It's public: blur any parent or gamer details first.`;
  return { text: `Filed as #${issue.number}.`, blocks: [mrkdwnSection(line)] };
}

/**
 * The reporter's private note when nothing was filed: why, and what they wrote,
 * so none of it is lost.
 */
export function buildFeedbackNotFiledReply(line: string, draft: FeedbackDraft): SlackMessage {
  const blocks: SlackBlock[] = [
    mrkdwnSection(`:warning: ${escapeSlack(line)} Here's what you wrote:`),
    mrkdwnSection(`*${escapeSlack(draft.summary)}*`),
  ];
  if (draft.details !== "") blocks.push(plainSection(draft.details));
  return { text: `${escapeSlack(line)} Your summary: ${escapeSlack(draft.summary)}`, blocks };
}

/** The command run outside the feedback channel: where it works. */
export function buildFeedbackWrongChannelReply(command: FeedbackCommand): SlackEphemeralReply {
  const line = `Use ${command} in <#${FEEDBACK_CHANNEL_ID}>.`;
  return {
    response_type: "ephemeral",
    replace_original: false,
    text: line,
    blocks: [mrkdwnSection(line)],
  };
}
