import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  FEEDBACK_FIELD,
  blankSummaryErrors,
  buildFeedbackModal,
  feedbackInteraction,
} from "@/lib/slack-feedback/feedback-modal";

const text = z.object({ text: z.string() });

/** The slice of the form's input blocks these tests read. */
const inputBlock = z.object({
  block_id: z.string(),
  dispatch_action: z.boolean().optional(),
  optional: z.boolean().optional(),
  label: text,
  hint: text.optional(),
  element: z.object({
    action_id: z.string(),
    placeholder: text.optional(),
    initial_option: z.object({ value: z.string() }).optional(),
    options: z.array(z.object({ value: z.string(), text })).optional(),
    max_length: z.number().optional(),
  }),
});
type InputBlock = z.infer<typeof inputBlock>;

function blocksOf(view: Record<string, unknown>): InputBlock[] {
  return z.array(inputBlock).parse(view.blocks);
}

function detailsOf(view: Record<string, unknown>): InputBlock {
  const block = blocksOf(view).find((candidate) => candidate.block_id === FEEDBACK_FIELD.details);
  if (block === undefined) throw new Error("no details block");
  return block;
}

/** What Slack files under `view.state.values` for a filled-in form. */
function stateValues({
  category = "bug",
  summary = "Email search finds nobody",
  firstRanInto = "parent",
  details = "Searched for a parent by email.",
}: {
  category?: string;
  summary?: string;
  firstRanInto?: string;
  details?: string | null;
} = {}) {
  return {
    [FEEDBACK_FIELD.category]: {
      [FEEDBACK_FIELD.category]: {
        type: "static_select",
        selected_option: { value: category, text: { type: "plain_text", text: "x" } },
      },
    },
    [FEEDBACK_FIELD.summary]: {
      [FEEDBACK_FIELD.summary]: { type: "plain_text_input", value: summary },
    },
    [FEEDBACK_FIELD.firstRanInto]: {
      [FEEDBACK_FIELD.firstRanInto]: {
        type: "static_select",
        selected_option: { value: firstRanInto, text: { type: "plain_text", text: "x" } },
      },
    },
    [FEEDBACK_FIELD.details]: {
      [FEEDBACK_FIELD.details]: { type: "plain_text_input", value: details },
    },
  };
}

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: "V0123",
    callback_id: "feedback",
    private_metadata: "/feedback-sogverse",
    state: { values: stateValues() },
    ...overrides,
  };
}

describe("buildFeedbackModal", () => {
  it("is the one-screen Feedback form, remembering the command that opened it", () => {
    const modal = buildFeedbackModal({ command: "/feedback-sogverse-staging", category: null });

    expect(modal).toMatchObject({
      type: "modal",
      callback_id: "feedback",
      private_metadata: "/feedback-sogverse-staging",
      title: { text: "Feedback" },
    });
    expect(blocksOf(modal).map((block) => block.label.text)).toEqual([
      "Category",
      "Summary in one line",
      "Who first ran into this?",
      "Details",
    ]);
  });

  it("lists the four categories by their GitHub labels, and redraws when one is picked", () => {
    const [category] = blocksOf(buildFeedbackModal({ command: "/feedback-sogverse", category: null }));

    expect(category.dispatch_action).toBe(true);
    expect(category.element.options?.map((o) => [o.value, o.text.text])).toEqual([
      ["bug", ":beetle: Something's broken"],
      ["issue", ":thinking_face: Something's not right"],
      ["feature", ":bulb: Feature request"],
      ["idea", ":rocket: Big idea"],
    ]);
  });

  it("starts who-ran-into-it on Admin", () => {
    const who = blocksOf(buildFeedbackModal({ command: "/feedback-sogverse", category: null }))[2];

    expect(who.element.initial_option?.value).toBe("admin");
    expect(who.element.options?.map((o) => o.text.text)).toEqual([
      "Admin",
      "Gedu",
      "Parent",
      "Gamer",
      "Partner (School / Municipality / Client)",
    ]);
  });

  it("caps the summary at GitHub's title limit and keeps the details optional", () => {
    const blocks = blocksOf(buildFeedbackModal({ command: "/feedback-sogverse", category: null }));

    expect(blocks[1].element.max_length).toBe(256);
    expect(blocks[3].optional).toBe(true);
  });

  it.each([
    ["bug", "What happened?", "What were you doing"],
    ["issue", "What happened?", "what did you or they expect instead"],
    ["feature", "What's the idea?", "What should Sogverse do"],
    ["idea", "What's the idea?", "why does it matter for SOG"],
  ] as const)("asks for %s's details in its own words", (category, label, placeholder) => {
    const details = detailsOf(buildFeedbackModal({ command: "/feedback-sogverse", category }));

    expect(details.label.text).toBe(label);
    expect(details.element.placeholder?.text).toContain(placeholder);
  });

  it("keeps every placeholder under Slack's 150 characters", () => {
    for (const category of [null, "bug", "issue", "feature", "idea"] as const) {
      const details = detailsOf(buildFeedbackModal({ command: "/feedback-sogverse", category }));
      expect(details.element.placeholder?.text.length).toBeLessThanOrEqual(150);
    }
  });

  it("always warns that the issue is public", () => {
    for (const category of [null, "bug"] as const) {
      const details = detailsOf(buildFeedbackModal({ command: "/feedback-sogverse", category }));
      expect(details.hint?.text).toContain("This becomes a public GitHub issue.");
    }
  });

  it("keeps every block and element id across a redraw, so what was typed survives", () => {
    const ids = (category: "bug" | null) =>
      blocksOf(buildFeedbackModal({ command: "/feedback-sogverse", category })).map((block) => [
        block.block_id,
        block.element.action_id,
      ]);

    expect(ids("bug")).toEqual(ids(null));
  });
});

describe("feedbackInteraction", () => {
  it("reads a category pick as a redraw of that view", () => {
    expect(
      feedbackInteraction({
        type: "block_actions",
        view: view(),
        actions: [
          { action_id: FEEDBACK_FIELD.category, selected_option: { value: "feature" } },
        ],
      }),
    ).toEqual({
      kind: "pick",
      viewId: "V0123",
      command: "/feedback-sogverse",
      category: "feature",
    });
  });

  it("reads a submission, trimmed", () => {
    expect(
      feedbackInteraction({
        type: "view_submission",
        user: { id: "U0123ABC" },
        view: view({
          private_metadata: "/feedback-sogverse-staging",
          state: { values: stateValues({ summary: "  Email search finds nobody ", details: "\n x \n" }) },
        }),
      }),
    ).toEqual({
      kind: "submit",
      command: "/feedback-sogverse-staging",
      userId: "U0123ABC",
      draft: {
        category: "bug",
        summary: "Email search finds nobody",
        firstRanInto: "parent",
        details: "x",
      },
    });
  });

  it("reads empty details as empty", () => {
    const read = feedbackInteraction({
      type: "view_submission",
      user: { id: "U0123ABC" },
      view: view({ state: { values: stateValues({ details: null }) } }),
    });

    expect(read?.kind === "submit" && read.draft.details).toBe("");
  });

  it("places nothing that is not this form's", () => {
    for (const payload of [
      { type: "view_submission", user: { id: "U1" }, view: view({ callback_id: "other" }) },
      { type: "view_submission", user: { id: "U1" }, view: view({ private_metadata: "/sub" }) },
      {
        type: "view_submission",
        user: { id: "U1" },
        view: view({ state: { values: stateValues({ category: "chore" }) } }),
      },
      {
        type: "block_actions",
        view: view(),
        actions: [{ action_id: FEEDBACK_FIELD.category, selected_option: { value: "chore" } }],
      },
      { type: "block_actions", actions: [{ action_id: "sub_accept", value: "x" }] },
      null,
    ]) {
      expect(feedbackInteraction(payload)).toBeNull();
    }
  });
});

describe("blankSummaryErrors", () => {
  it("marks the summary field", () => {
    expect(blankSummaryErrors()).toEqual({
      response_action: "errors",
      errors: { [FEEDBACK_FIELD.summary]: "Write a one-line summary." },
    });
  });
});
