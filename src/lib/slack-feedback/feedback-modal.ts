import { z } from "zod";
import type { SlackBlock } from "@/lib/substitution-notifications/slack-message";

/**
 * **The feedback form** an admin opens with `/feedback-sogverse` — the modal itself, and
 * reading back what Slack sends about it: a category picked (which redraws the
 * form) and the form submitted.
 *
 * Pure. Every string is English, as the rest of the Slack app's: the channel is
 * staff-only and has no locale.
 */

/** The one channel the command works in, for staging's app and production's alike. */
export const FEEDBACK_CHANNEL_ID = "C0AN1584HU7";

/**
 * The commands that open the form: production's app registers `/feedback-sogverse`,
 * staging's `/feedback-sogverse-staging`, so both fit in one workspace. The view
 * remembers which one opened it, and an issue filed from staging's is labelled
 * as a test.
 */
const FEEDBACK_COMMANDS = ["/feedback-sogverse", "/feedback-sogverse-staging"] as const;
export type FeedbackCommand = (typeof FEEDBACK_COMMANDS)[number];

export function isFeedbackCommand(name: string): name is FeedbackCommand {
  return (FEEDBACK_COMMANDS as readonly string[]).includes(name);
}

/** The categories, each the GitHub label an issue of that category carries. */
const CATEGORY_LABELS = ["bug", "issue", "feature", "idea"] as const;
export type FeedbackCategory = (typeof CATEGORY_LABELS)[number];

/** How each category reads, and what the details field asks for it. */
export const FEEDBACK_CATEGORIES: Record<
  FeedbackCategory,
  { label: string; emoji: string; detailsLabel: string; detailsPlaceholder: string }
> = {
  bug: {
    label: "Something's broken",
    emoji: ":beetle:",
    detailsLabel: "What happened?",
    detailsPlaceholder:
      "What were you doing, what went wrong, and on what device? If it wasn't just now, say when.",
  },
  issue: {
    label: "Something's not right",
    emoji: ":thinking_face:",
    detailsLabel: "What happened?",
    detailsPlaceholder:
      "What happened, and what did you or they expect instead? How do people get around it today?",
  },
  feature: {
    label: "Feature request",
    emoji: ":bulb:",
    detailsLabel: "What's the idea?",
    detailsPlaceholder:
      "What should Sogverse do, and for whom? What problem does it solve, and how is it handled today?",
  },
  idea: {
    label: "Big idea",
    emoji: ":rocket:",
    detailsLabel: "What's the idea?",
    detailsPlaceholder: "What's the idea, and why does it matter for SOG? Who is it for?",
  },
};

const FIRST_RAN_INTO_VALUES = ["admin", "gedu", "parent", "gamer", "partner"] as const;
export type FirstRanInto = (typeof FIRST_RAN_INTO_VALUES)[number];

/**
 * Who first ran into it. The form starts on Admin, since an admin is who runs the
 * command.
 */
export const FIRST_RAN_INTO: Record<FirstRanInto, string> = {
  admin: "Admin",
  gedu: "Gedu",
  parent: "Parent",
  gamer: "Gamer",
  partner: "Partner (School / Municipality / Client)",
};

/** The modal's `callback_id`: how its submission is told apart. */
const FEEDBACK_CALLBACK_ID = "feedback";

/**
 * Each input's `block_id`, which is also its element's `action_id`. **They never
 * change between draws**: a redraw keeps what was typed and picked only in the
 * blocks whose two ids it keeps.
 */
export const FEEDBACK_FIELD = {
  category: "feedback_category",
  summary: "feedback_summary",
  firstRanInto: "feedback_first_ran_into",
  details: "feedback_details",
} as const;

/** GitHub caps an issue title at 256 characters. */
const SUMMARY_MAX = 256;
/** Slack's cap on a text input. */
const DETAILS_MAX = 3000;

const NEUTRAL_DETAILS_LABEL = "Details";
const NEUTRAL_DETAILS_PLACEHOLDER = "Pick a category first, then tell us what happened or what the idea is.";

const DETAILS_HINT =
  "This becomes a public GitHub issue. No names, emails, usernames or passwords of parents or gamers. Give their Sogverse ID instead. Pasting their message? Remove those first.";

function plain(text: string): { type: "plain_text"; text: string; emoji: true } {
  return { type: "plain_text", text, emoji: true };
}

function option(value: string, label: string): SlackBlock {
  return { text: plain(label), value };
}

/**
 * The form, with the details field worded for `category` (neutral before one is
 * picked). The category select redraws the form when it changes, so the details
 * field always asks the question its category needs.
 */
export function buildFeedbackModal({
  command,
  category,
}: {
  command: FeedbackCommand;
  category: FeedbackCategory | null;
}): SlackBlock {
  const details = category === null ? null : FEEDBACK_CATEGORIES[category];
  return {
    type: "modal",
    callback_id: FEEDBACK_CALLBACK_ID,
    private_metadata: command,
    title: plain("Feedback"),
    submit: plain("Send"),
    close: plain("Cancel"),
    blocks: [
      {
        type: "input",
        block_id: FEEDBACK_FIELD.category,
        dispatch_action: true,
        label: plain("Category"),
        element: {
          type: "static_select",
          action_id: FEEDBACK_FIELD.category,
          placeholder: plain("Pick one"),
          options: Object.entries(FEEDBACK_CATEGORIES).map(([value, { label, emoji }]) =>
            option(value, `${emoji} ${label}`),
          ),
        },
      },
      {
        type: "input",
        block_id: FEEDBACK_FIELD.summary,
        label: plain("Summary in one line"),
        element: {
          type: "plain_text_input",
          action_id: FEEDBACK_FIELD.summary,
          max_length: SUMMARY_MAX,
        },
      },
      {
        type: "input",
        block_id: FEEDBACK_FIELD.firstRanInto,
        label: plain("Who first ran into this?"),
        element: {
          type: "static_select",
          action_id: FEEDBACK_FIELD.firstRanInto,
          initial_option: option("admin", FIRST_RAN_INTO.admin),
          options: Object.entries(FIRST_RAN_INTO).map(([value, label]) => option(value, label)),
        },
      },
      {
        type: "input",
        block_id: FEEDBACK_FIELD.details,
        optional: true,
        label: plain(details?.detailsLabel ?? NEUTRAL_DETAILS_LABEL),
        hint: plain(DETAILS_HINT),
        element: {
          type: "plain_text_input",
          action_id: FEEDBACK_FIELD.details,
          multiline: true,
          max_length: DETAILS_MAX,
          placeholder: plain(details?.detailsPlaceholder ?? NEUTRAL_DETAILS_PLACEHOLDER),
        },
      },
    ],
  };
}

/** What the reporter filled in. `summary` and `details` are trimmed; `details` may be empty. */
export interface FeedbackDraft {
  category: FeedbackCategory;
  summary: string;
  firstRanInto: FirstRanInto;
  details: string;
}

/**
 * The answer to a submission whose summary is only whitespace — an issue
 * cannot be titled with nothing: the form stays open with the field marked.
 */
export function blankSummaryErrors(): { response_action: "errors"; errors: Record<string, string> } {
  return {
    response_action: "errors",
    errors: { [FEEDBACK_FIELD.summary]: "Write a one-line summary." },
  };
}

// ---------------------------------------------------------------- reading Slack's payloads

/**
 * The view as Slack sends it back. `private_metadata` is the command that opened
 * it, and Slack signs it along with the rest, so it is trusted as written.
 */
const feedbackView = z.object({
  id: z.string(),
  callback_id: z.literal(FEEDBACK_CALLBACK_ID),
  private_metadata: z.enum(FEEDBACK_COMMANDS),
});

const selected = <Values extends readonly [string, ...string[]]>(values: Values) =>
  z.object({ selected_option: z.object({ value: z.enum(values) }) });

/**
 * Everything a submitted form holds, each input's state filed under its
 * `block_id` and then its `action_id`. Slack enforces the required fields and
 * offers only the options the form lists, so a form missing one or holding any
 * other value is not this form's, and is not read.
 */
const submittedValues = z.object({
  [FEEDBACK_FIELD.category]: z.object({
    [FEEDBACK_FIELD.category]: selected(CATEGORY_LABELS),
  }),
  [FEEDBACK_FIELD.summary]: z.object({
    [FEEDBACK_FIELD.summary]: z.object({ value: z.string() }),
  }),
  [FEEDBACK_FIELD.firstRanInto]: z.object({
    [FEEDBACK_FIELD.firstRanInto]: selected(FIRST_RAN_INTO_VALUES),
  }),
  [FEEDBACK_FIELD.details]: z.object({
    [FEEDBACK_FIELD.details]: z.object({ value: z.string().nullable() }),
  }),
});

const categoryPick = z.object({
  type: z.literal("block_actions"),
  view: feedbackView,
  actions: z.array(
    z.object({
      action_id: z.unknown().optional(),
      selected_option: z.object({ value: z.unknown() }).nullish(),
    }),
  ),
});

const submission = z.object({
  type: z.literal("view_submission"),
  user: z.object({ id: z.string().min(1) }),
  view: feedbackView.extend({ state: z.object({ values: submittedValues }) }),
});

/** A category picked on an open form: redraw that view for it. */
export interface FeedbackCategoryPick {
  kind: "pick";
  viewId: string;
  command: FeedbackCommand;
  category: FeedbackCategory;
}

/** The form submitted by the Slack user `userId`. */
export interface FeedbackSubmission {
  kind: "submit";
  command: FeedbackCommand;
  userId: string;
  draft: FeedbackDraft;
}

const categoryLabel = z.enum(CATEGORY_LABELS);

/**
 * A feedback form's interaction, out of an interaction's parsed `payload` — a
 * category picked or the form submitted — or `null` for anything else,
 * including any other app view's.
 */
export function feedbackInteraction(
  json: unknown,
): FeedbackCategoryPick | FeedbackSubmission | null {
  const pick = categoryPick.safeParse(json);
  if (pick.success) {
    const action = pick.data.actions.find(
      (candidate) => candidate.action_id === FEEDBACK_FIELD.category,
    );
    const category = categoryLabel.safeParse(action?.selected_option?.value);
    if (!category.success) return null;
    return {
      kind: "pick",
      viewId: pick.data.view.id,
      command: pick.data.view.private_metadata,
      category: category.data,
    };
  }

  const submitted = submission.safeParse(json);
  if (!submitted.success) return null;
  const { view, user } = submitted.data;
  const values = view.state.values;
  return {
    kind: "submit",
    command: view.private_metadata,
    userId: user.id,
    draft: {
      category: values[FEEDBACK_FIELD.category][FEEDBACK_FIELD.category].selected_option.value,
      summary: values[FEEDBACK_FIELD.summary][FEEDBACK_FIELD.summary].value.trim(),
      firstRanInto:
        values[FEEDBACK_FIELD.firstRanInto][FEEDBACK_FIELD.firstRanInto].selected_option.value,
      details: (values[FEEDBACK_FIELD.details][FEEDBACK_FIELD.details].value ?? "").trim(),
    },
  };
}
