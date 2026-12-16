import "server-only";
import {
  openSlackView,
  postSlackBlocks,
  postSlackEphemeral,
  respondViaResponseUrl,
  updateSlackView,
} from "@/lib/slack-api.server";
import { mintSlackLinkUrl, type SlackCaller } from "@/lib/slack-link-token.server";
import { findSlackLinkedAdmin } from "@/lib/slack-linked-admin.server";
import {
  buildSlackFeedbackLinkFirstReply,
  buildSlackRefusalReply,
  type SlackEphemeralReply,
  type SlackMessage,
} from "@/lib/substitution-notifications/slack-message";
import {
  buildFeedbackChannelMessage,
  buildFeedbackFiledReply,
  buildFeedbackIssue,
  buildFeedbackNotFiledReply,
  buildFeedbackWrongChannelReply,
  feedbackCredit,
} from "./feedback-messages";
import {
  FEEDBACK_CHANNEL_ID,
  buildFeedbackModal,
  type FeedbackCategoryPick,
  type FeedbackCommand,
  type FeedbackSubmission,
} from "./feedback-modal";
import { fileGitHubIssue } from "./github-issues.server";

/**
 * **The feedback command's three steps**, each run after Slack has had its
 * empty 200: open the form, redraw it for a picked category, file what was
 * submitted. Every failure is answered to the person who acted, never in the
 * channel, and logged.
 */

const FORM_FAILED = "Sorry, I couldn't open the feedback form. Try again in a moment.";
const LINK_FAILED =
  "Your Slack account isn't linked to a School of Gaming admin account yet, and I couldn't create a link right now. Try again in a moment.";
const NOT_FILED = "Your feedback wasn't filed. Try again in a moment.";
const NOT_FILED_UNLINKED =
  "Your feedback wasn't filed: your Slack account isn't linked to a School of Gaming admin account. Run the command again to link it.";

/** The command as Slack sent it, with what opening the form needs. */
export interface FeedbackCommandRun {
  command: FeedbackCommand;
  channelId: string;
  triggerId: string;
  responseUrl: string;
  caller: SlackCaller;
}

/**
 * Open the form for a linked admin in the feedback channel. Anywhere else the
 * caller is told where it works; unlinked, they get the link button instead.
 * The `trigger_id` lives three seconds, so the one read before it is spent is
 * the linked-admin check.
 */
export async function answerFeedbackCommand(run: FeedbackCommandRun, origin: string): Promise<void> {
  if (run.channelId !== FEEDBACK_CHANNEL_ID) {
    await respond(run.responseUrl, buildFeedbackWrongChannelReply(run.command));
    return;
  }
  try {
    if ((await findSlackLinkedAdmin(run.caller.userId)) === null) {
      await respond(run.responseUrl, await linkFirstReply(origin, run));
      return;
    }
    await openSlackView(run.triggerId, buildFeedbackModal({ command: run.command, category: null }));
  } catch (error) {
    console.error("Slack feedback: the form did not open:", error);
    await respond(run.responseUrl, buildSlackRefusalReply(FORM_FAILED));
  }
}

async function linkFirstReply(origin: string, run: FeedbackCommandRun): Promise<SlackEphemeralReply> {
  try {
    return buildSlackFeedbackLinkFirstReply(await mintSlackLinkUrl(origin, run.caller), run.command);
  } catch (error) {
    console.error("Slack link token error:", error);
    return buildSlackRefusalReply(LINK_FAILED);
  }
}

/**
 * Redraw the form for the category just picked. A refusal leaves the form as it
 * was — still usable, its details field worded for the earlier pick — so it is
 * only logged; `hash_conflict` is a second pick's redraw having won the race.
 */
export async function redrawFeedbackModal(pick: FeedbackCategoryPick): Promise<void> {
  try {
    await updateSlackView(
      pick.viewId,
      pick.hash,
      buildFeedbackModal({ command: pick.command, category: pick.category }),
    );
  } catch (error) {
    console.error("Slack feedback: the form was not redrawn:", error);
  }
}

/**
 * File a submitted form as a GitHub issue, credited to the admin the submitter's
 * Slack account is linked to — checked again here, since the form says nothing
 * about who may submit it. Then the channel gets the whole of it and the
 * reporter a private note with the link; a failure to file tells the reporter
 * alone, with what they wrote.
 */
export async function fileFeedback(submission: FeedbackSubmission): Promise<void> {
  const { draft } = submission;
  let issue: { number: number; url: string };
  let credit: string;
  try {
    const admin = await findSlackLinkedAdmin(submission.userId);
    if (admin === null) {
      await tellReporter(submission.userId, buildFeedbackNotFiledReply(NOT_FILED_UNLINKED, draft));
      return;
    }
    credit = feedbackCredit(admin);
    issue = await fileGitHubIssue(buildFeedbackIssue({ draft, command: submission.command, credit }));
  } catch (error) {
    console.error("Slack feedback: not filed:", error);
    await tellReporter(submission.userId, buildFeedbackNotFiledReply(NOT_FILED, draft));
    return;
  }

  // The issue stands whatever happens here, so each post is tried on its own.
  try {
    await postSlackBlocks(FEEDBACK_CHANNEL_ID, buildFeedbackChannelMessage({ draft, credit, issue }));
  } catch (error) {
    console.error(`Slack feedback: #${issue.number} filed, but the channel post failed:`, error);
  }
  await tellReporter(submission.userId, buildFeedbackFiledReply(issue));
}

/** A private note to the reporter in the feedback channel; a failure has nowhere left to go but the log. */
async function tellReporter(userId: string, message: SlackMessage): Promise<void> {
  try {
    await postSlackEphemeral(FEEDBACK_CHANNEL_ID, userId, message);
  } catch (error) {
    console.error("Slack feedback: the reporter's note failed:", error);
  }
}

/** Answer through the `response_url`; a failure there has nowhere left to go but the log. */
async function respond(responseUrl: string, reply: SlackEphemeralReply): Promise<void> {
  try {
    await respondViaResponseUrl(responseUrl, reply);
  } catch (error) {
    console.error("Slack response_url refused:", error);
  }
}
