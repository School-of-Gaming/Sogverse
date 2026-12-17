import { describe, expect, it } from "vitest";
import {
  buildFeedbackChannelMessage,
  buildFeedbackFiledReply,
  buildFeedbackIssue,
  buildFeedbackNotFiledReply,
  buildFeedbackWrongChannelReply,
  feedbackCredit,
} from "@/lib/slack-feedback/feedback-messages";
import type { FeedbackDraft } from "@/lib/slack-feedback/feedback-modal";

const DRAFT: FeedbackDraft = {
  category: "bug",
  summary: "Email search finds nobody",
  firstRanInto: "parent",
  details: "Searched for a parent by email on the admin users page.\nNothing came back.",
};

const ISSUE = { number: 212, url: "https://github.com/School-of-Gaming/Sogverse/issues/212" };
const CREDIT = "Timo Kaski via Slack";

describe("feedbackCredit", () => {
  it("credits the admin's full name via Slack", () => {
    expect(feedbackCredit({ firstName: "Timo", lastName: "Kaski" })).toBe(CREDIT);
  });

  it("has no stray space for an admin with no last name", () => {
    expect(feedbackCredit({ firstName: "Timo", lastName: "" })).toBe("Timo via Slack");
  });
});

describe("buildFeedbackIssue", () => {
  it("titles the issue with the summary and labels it with the category", () => {
    const issue = buildFeedbackIssue({ draft: DRAFT, command: "/feedback-sogverse", credit: CREDIT });

    expect(issue.title).toBe("Email search finds nobody");
    expect(issue.labels).toEqual(["bug"]);
  });

  it("adds the staging test label from staging's command", () => {
    const issue = buildFeedbackIssue({
      draft: DRAFT,
      command: "/feedback-sogverse-staging",
      credit: CREDIT,
    });

    expect(issue.labels).toEqual(["bug", "staging test"]);
  });

  it("writes the details, who first ran into it, then the credit under a rule", () => {
    const { body } = buildFeedbackIssue({ draft: DRAFT, command: "/feedback-sogverse", credit: CREDIT });

    expect(body).toBe(
      [
        DRAFT.details,
        "**First ran into this:** A parent",
        "---",
        "_Timo Kaski via Slack_",
      ].join("\n\n"),
    );
  });

  it("leaves out who first ran into it when it was the reporter", () => {
    const { body } = buildFeedbackIssue({
      draft: { ...DRAFT, firstRanInto: "me" },
      command: "/feedback-sogverse",
      credit: CREDIT,
    });

    expect(body).toBe([DRAFT.details, "---", "_Timo Kaski via Slack_"].join("\n\n"));
  });

  it("leaves out empty details", () => {
    const { body } = buildFeedbackIssue({
      draft: { ...DRAFT, details: "" },
      command: "/feedback-sogverse",
      credit: CREDIT,
    });

    expect(body).toBe(["**First ran into this:** A parent", "---", "_Timo Kaski via Slack_"].join("\n\n"));
  });

  it("is only the credit when there is nothing else to say", () => {
    const { body } = buildFeedbackIssue({
      draft: { ...DRAFT, details: "", firstRanInto: "me" },
      command: "/feedback-sogverse",
      credit: CREDIT,
    });

    expect(body).toBe("_Timo Kaski via Slack_");
  });
});

describe("buildFeedbackChannelMessage", () => {
  it("carries everything the issue was filed with, and its link", () => {
    const message = buildFeedbackChannelMessage({ draft: DRAFT, credit: CREDIT, issue: ISSUE });
    const json = JSON.stringify(message.blocks);

    expect(json).toContain("Email search finds nobody");
    expect(json).toContain("Something's broken");
    expect(json).toContain(`<${ISSUE.url}|#212>`);
    expect(json).toContain("A parent");
    expect(json).toContain("Timo Kaski via Slack");
    expect(message.blocks).toContainEqual({
      type: "section",
      text: { type: "plain_text", text: DRAFT.details, emoji: false },
    });
    expect(message.text).toContain("#212");
  });

  it("leaves out who first ran into it when it was the reporter, and empty details", () => {
    const message = buildFeedbackChannelMessage({
      draft: { ...DRAFT, firstRanInto: "me", details: "" },
      credit: CREDIT,
      issue: ISSUE,
    });
    const json = JSON.stringify(message.blocks);

    expect(json).not.toContain("First ran into this");
    expect(message.blocks).toHaveLength(2);
  });

  it("escapes what the reporter and the admin's name put in mrkdwn", () => {
    const message = buildFeedbackChannelMessage({
      draft: { ...DRAFT, summary: "<!channel> & <https://evil.example|click>" },
      credit: "A <b> via Slack",
      issue: ISSUE,
    });
    const json = JSON.stringify(message);

    expect(json).not.toContain("<!channel>");
    expect(json).not.toContain("<https://evil.example");
    expect(json).toContain("&lt;!channel&gt; &amp; &lt;https://evil.example|click&gt;");
    expect(json).toContain("A &lt;b&gt; via Slack");
  });
});

describe("the reporter's replies", () => {
  it("links the filed issue and says how to add screenshots safely", () => {
    const json = JSON.stringify(buildFeedbackFiledReply(ISSUE));

    expect(json).toContain(`<${ISSUE.url}|#212>`);
    expect(json).toContain(
      "You can add screenshots on the issue page. It's public: blur any parent or gamer details first.",
    );
  });

  it("gives back what was written when nothing was filed", () => {
    const reply = buildFeedbackNotFiledReply("Your feedback wasn't filed.", {
      ...DRAFT,
      summary: "a <b> summary",
    });
    const json = JSON.stringify(reply);

    expect(json).toContain("wasn't filed");
    expect(json).toContain("a &lt;b&gt; summary");
    expect(reply.blocks).toContainEqual({
      type: "section",
      text: { type: "plain_text", text: DRAFT.details, emoji: false },
    });
  });

  it("names the command typed and the channel it works in", () => {
    expect(buildFeedbackWrongChannelReply("/feedback-sogverse-staging")).toMatchObject({
      response_type: "ephemeral",
      replace_original: false,
      text: "Use /feedback-sogverse-staging in <#C0AN1584HU7>.",
    });
  });
});
