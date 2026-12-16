import { NextResponse, after } from "next/server";
import { z } from "zod";
import { respondViaResponseUrl } from "@/lib/slack-api.server";
import {
  answerFeedbackCommand,
  fileFeedback,
  redrawFeedbackModal,
} from "@/lib/slack-feedback/feedback.server";
import {
  blankSummaryErrors,
  feedbackInteraction,
  isFeedbackCommand,
} from "@/lib/slack-feedback/feedback-modal";
import { mintSlackLinkUrl, type SlackCaller } from "@/lib/slack-link-token.server";
import { verifySlackSignature } from "@/lib/slack-signature.server";
import {
  SLACK_ACCEPT_ACTION_ID,
  SLACK_PREVIEW_ACTION_PREFIX,
  buildSlackLinkFirstReply,
  buildSlackLinkReply,
  buildSlackPreviewPressReply,
  buildSlackRefusalReply,
  type SlackEphemeralReply,
} from "@/lib/substitution-notifications/slack-message";
import { drainSubstitutionNotifications } from "@/lib/substitution-notifications/sync.server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getOrigin } from "@/lib/url";

/**
 * POST /api/slack/interactions — the Slack app's one endpoint. The app's
 * manifest points both its slash command and its interactivity here, so the
 * route tells them apart by the form body: a `command` field is the slash
 * command, a `payload` field is an interaction.
 *
 * **Slack's signature is the whole gate** (`verifySlackSignature`): nothing is
 * parsed before it passes. **Every answer is an empty 200 within Slack's three
 * seconds**, and the work runs after it, answering through the request's
 * `response_url` — ephemeral, so only the person who acted sees it. The one
 * other answer is a feedback form submitted with a blank summary, which is
 * sent back at once with the field marked, so the form stays open.
 *
 * - **Commands are told apart by name.** The staging and prod apps name theirs
 *   differently so both can live in one workspace. `/link` and `/link-staging`
 *   mint a one-time token bound to the caller's Slack account and answer with
 *   a button to the page where a signed-in admin spends it. `/feedback` and
 *   `/feedback-staging` open the feedback form (`src/lib/slack-feedback/`),
 *   whose category pick and submission come back here as interactions. Any
 *   other command is acknowledged and ignored.
 * - **Accept on an offer** approves it as the admin the presser's Slack
 *   account is linked to, then syncs the request's messages in-process, so the
 *   channel's message changes under the presser's eyes. An unlinked presser
 *   gets the link button and nothing changes; a refusal gets its line.
 * - **A press on the admin tool's preview** — any control whose `action_id`
 *   carries the preview prefix — answers that it is a preview and touches
 *   nothing.
 *
 * Parsing is lenient: only the fields used are read, and anything this route
 * cannot place is acknowledged and ignored.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const verified = verifySlackSignature({
    rawBody,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
  });
  if (!verified) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const form = new URLSearchParams(rawBody);
  const origin = getOrigin(request);

  if (form.has("command")) {
    answerCommand(Object.fromEntries(form), origin);
    return acknowledge();
  }

  const payload = parsePayload(form.get("payload"));
  const press = buttonPress(payload);
  if (press?.kind === "preview") {
    after(respond(press.responseUrl, buildSlackPreviewPressReply()));
    return acknowledge();
  }
  if (press?.kind === "accept") {
    after(answerAccept(press, origin));
    return acknowledge();
  }

  const feedback = feedbackInteraction(payload);
  if (feedback?.kind === "pick") {
    after(redrawFeedbackModal(feedback));
  } else if (feedback?.kind === "submit") {
    // Answered at once, so the form stays open with the field marked.
    if (feedback.draft.summary === "") return NextResponse.json(blankSummaryErrors());
    // The empty 200 closes the form; the filing runs after it.
    after(fileFeedback(feedback));
  }
  return acknowledge();
}

/** Hand a slash command to its own answer, by name, deferred past the acknowledgement. */
function answerCommand(fields: Record<string, string>, origin: string): void {
  const parsed = slashCommand.safeParse(fields);
  if (!parsed.success) return;
  const { command, user_id, user_name, team_id, response_url } = parsed.data;
  const caller: SlackCaller = { userId: user_id, teamId: team_id, username: user_name };

  if (LINK_COMMANDS.has(command)) {
    after(answerLinkCommand(response_url, origin, caller));
  } else if (isFeedbackCommand(command)) {
    const opening = feedbackCommand.safeParse(fields);
    if (!opening.success) return;
    after(
      answerFeedbackCommand(
        {
          command,
          channelId: opening.data.channel_id,
          triggerId: opening.data.trigger_id,
          responseUrl: response_url,
          caller,
        },
        origin,
      ),
    );
  }
}

/** Slack's acknowledgement: an empty 200, which shows the person nothing. */
function acknowledge(): Response {
  return new Response(null, { status: 200 });
}

// ---------------------------------------------------------------- parsing

/** The link command: production's app names it `/link`, staging's `/link-staging`. */
const LINK_COMMANDS = new Set(["/link", "/link-staging"]);

/** The slice of a slash command's form body every command reads. */
const slashCommand = z.object({
  command: z.string(),
  user_id: z.string().min(1),
  user_name: z.string().optional(),
  team_id: z.string().min(1),
  response_url: z.string().min(1),
});

/** What the feedback command reads besides: where it was run, and the trigger a form opens on. */
const feedbackCommand = z.object({
  channel_id: z.string().min(1),
  trigger_id: z.string().min(1),
});

/** The slice of an interaction payload this route reads. */
const interactionPayload = z.object({
  type: z.unknown().optional(),
  user: z
    .object({
      id: z.unknown().optional(),
      username: z.unknown().optional(),
      name: z.unknown().optional(),
      team_id: z.unknown().optional(),
    })
    .optional(),
  team: z.object({ id: z.unknown().optional() }).nullish(),
  response_url: z.unknown().optional(),
  actions: z
    .array(z.object({ action_id: z.unknown().optional(), value: z.unknown().optional() }))
    .optional(),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AcceptPress {
  kind: "accept";
  offerId: string;
  responseUrl: string;
  caller: SlackCaller;
}

/** A press on a control of the admin tool's preview: answered, never acted on. */
interface PreviewPress {
  kind: "preview";
  responseUrl: string;
}

/** An interaction's `payload` field as JSON, or `null` when there is none or it is not JSON. */
function parsePayload(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * A press this route answers, out of an interaction's parsed `payload` — an
 * Accept, or anything on the preview prefix — or `null` for anything else.
 */
function buttonPress(json: unknown): AcceptPress | PreviewPress | null {
  const parsed = interactionPayload.safeParse(json);
  if (!parsed.success || parsed.data.type !== "block_actions") return null;
  const { user, team, response_url: responseUrl, actions } = parsed.data;

  const isPreview = actions?.some(
    (candidate) =>
      typeof candidate.action_id === "string" &&
      candidate.action_id.startsWith(SLACK_PREVIEW_ACTION_PREFIX),
  );
  if (isPreview) {
    return typeof responseUrl === "string" ? { kind: "preview", responseUrl } : null;
  }

  const action = actions?.find((candidate) => candidate.action_id === SLACK_ACCEPT_ACTION_ID);
  const offerId = action?.value;
  if (typeof offerId !== "string" || !UUID.test(offerId)) return null;

  const userId = user?.id;
  const teamId = team?.id ?? user?.team_id;
  const username = user?.username ?? user?.name;
  if (typeof userId !== "string" || typeof teamId !== "string") return null;
  if (typeof responseUrl !== "string") return null;
  return {
    kind: "accept",
    offerId,
    responseUrl,
    caller: {
      userId,
      teamId,
      username: typeof username === "string" ? username : undefined,
    },
  };
}

// ---------------------------------------------------------------- the link command

const LINK_FAILED = "Sorry, I couldn't create a link right now. Try again in a moment.";

async function answerLinkCommand(
  responseUrl: string,
  origin: string,
  caller: SlackCaller,
): Promise<void> {
  let reply: SlackEphemeralReply;
  try {
    reply = buildSlackLinkReply(await mintSlackLinkUrl(origin, caller));
  } catch (error) {
    console.error("Slack link token error:", error);
    reply = buildSlackRefusalReply(LINK_FAILED);
  }
  await respond(responseUrl, reply);
}

// ---------------------------------------------------------------- Accept

const ACCEPT_FAILED = "Something went wrong and nothing was accepted. Try again in a moment.";

/** The approval's answer: the request it seated someone on. */
const approvedRequest = z.object({ id: z.string() });

async function answerAccept(press: AcceptPress, origin: string): Promise<void> {
  const supabase = createAdminClient();
  let requestId: string;
  try {
    const { data, error } = await supabase.rpc(
      "approve_session_substitution_offer_for_slack_user",
      { p_slack_user_id: press.caller.userId, p_offer_id: press.offerId },
    );
    if (error) {
      if (error.code === SLACK_ADMIN_NOT_LINKED) {
        await respond(press.responseUrl, await linkFirstReply(origin, press.caller));
        return;
      }
      const line = slackApprovalRefusal(error);
      if (line === ACCEPT_FAILED) console.error("Slack accept error:", error);
      await respond(press.responseUrl, buildSlackRefusalReply(line));
      return;
    }
    requestId = approvedRequest.parse(data).id;
  } catch (error) {
    console.error("Slack accept error:", error);
    await respond(press.responseUrl, buildSlackRefusalReply(ACCEPT_FAILED));
    return;
  }

  // The approval stands whatever happens here: a sync that fails is retried
  // from the outbox, so the presser is told nothing about it.
  try {
    await drainSubstitutionNotifications({ requestIds: [requestId] });
  } catch (error) {
    console.error("Slack accept: notification sync failed:", error);
  }
}

/** `require_slack_linked_admin`'s refusal: no admin account is linked to this Slack user. */
const SLACK_ADMIN_NOT_LINKED = "P0034";

async function linkFirstReply(origin: string, caller: SlackCaller): Promise<SlackEphemeralReply> {
  try {
    return buildSlackLinkFirstReply(await mintSlackLinkUrl(origin, caller));
  } catch (error) {
    console.error("Slack link token error:", error);
    return buildSlackRefusalReply(
      "Nothing was accepted: your Slack account isn't linked to a School of Gaming admin account. Run the link command to link it.",
    );
  }
}

/**
 * The line a refused approval reads as — the web approval dialog's four
 * refusals, in English (the channel is staff-only and has no locale), told
 * apart by the same two signals: the SQLSTATE, then a phrase of the message
 * for the three that share `check_violation`. The dialog names the gedus; the
 * press carries only an offer id, so these lines name nobody. Anything
 * unmatched is the generic line, never the server's own words.
 */
function slackApprovalRefusal(error: { code?: string; message?: string }): string {
  const code = error.code ?? "";
  const message = error.message ?? "";
  if (code === "P0002") {
    return "That gedu has taken their offer back, so there is nobody to approve.";
  }
  if (code === "23514") {
    if (message.includes("is already")) {
      return "This session has already been settled by someone else.";
    }
    if (message.includes("no longer holds a seat")) {
      return "The absent gedu no longer has this session, so there is nothing to substitute for.";
    }
    if (message.includes("can no longer substitute")) {
      return "That gedu can no longer take this session.";
    }
  }
  return ACCEPT_FAILED;
}

/** Answer through the `response_url`; a failure there has nowhere left to go but the log. */
async function respond(responseUrl: string, reply: SlackEphemeralReply): Promise<void> {
  try {
    await respondViaResponseUrl(responseUrl, reply);
  } catch (error) {
    console.error("Slack response_url refused:", error);
  }
}
