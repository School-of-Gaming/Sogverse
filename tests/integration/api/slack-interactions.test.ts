import { createHash, createHmac, generateKeyPairSync, verify } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { expectLogged } from "../../helpers/console";
import { SITE_ORIGIN } from "../../mocks/site-origin";

/**
 * The Slack app's one endpoint — the link and feedback slash commands, the
 * Accept button, and the feedback form.
 *
 * A webhook: Slack's HMAC over the timestamp and the raw body is the whole
 * gate, so the properties worth pinning are that nothing happens for a
 * request that fails it (wrong signature, no signature, a stale timestamp),
 * that every answer is an empty 200 with the work deferred past Slack's three
 * seconds, and what each answer sends back through the `response_url`. The
 * signature is computed for real here, so the verifier is exercised rather
 * than mocked.
 */

const SIGNING_SECRET = "slack-signing-secret-for-tests";
vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING_SECRET);
// The origin the link URL is built on. The test requests carry no Host, so it
// is the configured site URL that is used.
vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE_ORIGIN);
vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test");
// The GitHub App's key is a real one, so the JWT it signs can be checked.
const { privateKey: GITHUB_KEY, publicKey: GITHUB_PUBLIC_KEY } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
vi.stubEnv("GITHUB_APP_ID", "123456");
vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "7890");
// As Vercel stores it: one line, its newlines escaped.
const GITHUB_KEY_ENV = GITHUB_KEY.export({ type: "pkcs8", format: "pem" })
  .toString()
  .replace(/\n/g, "\\n");
vi.stubEnv("GITHUB_APP_PRIVATE_KEY", GITHUB_KEY_ENV);
afterAll(() => vi.unstubAllEnvs());

const deferred: Promise<unknown>[] = [];
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (work: Promise<unknown>) => {
      deferred.push(work);
    },
  };
});

const mockInsert = vi.fn();
const mockFrom = vi.fn((_table: string) => ({ insert: mockInsert }));
/** What get_admin_for_slack_user answers, given its arguments: the admin, or P0034 for none. */
const mockLinkedAdmin = vi.fn();
/** Every other function the Slack app calls: the Accept approval. */
const mockRpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: mockFrom,
    rpc: (name: string, args: unknown) =>
      name === "get_admin_for_slack_user" ? mockLinkedAdmin(args) : mockRpc(name, args),
  }),
}));

/** The database's refusal for a Slack user with no admin account linked. */
const NOT_LINKED = {
  data: null,
  error: { code: "P0034", message: "SLACK_ADMIN_NOT_LINKED" },
};

const mockDrain = vi.fn();
vi.mock("@/lib/substitution-notifications/sync.server", () => ({
  drainSubstitutionNotifications: (...args: unknown[]) => mockDrain(...args),
}));

// The ephemeral answers go to Slack's response_url, and the feedback form's
// calls to Slack's Web API and GitHub's, over the network.
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const ISSUE_URL = "https://github.com/School-of-Gaming/Sogverse/issues/212";

/** Each host's success: Slack's Web API envelope, GitHub's token and issue, a hook's plain ok. */
function answerFetch(url: string): Response {
  if (url.startsWith("https://slack.com/api/")) {
    return Response.json({ ok: true, channel: "C0AN1584HU7", ts: "1712345678.000100" });
  }
  if (url.startsWith("https://api.github.com/app/installations/")) {
    return Response.json({ token: "ghs_installation" }, { status: 201 });
  }
  if (url.startsWith("https://api.github.com/repos/")) {
    return Response.json({ number: 212, html_url: ISSUE_URL }, { status: 201 });
  }
  return new Response("ok", { status: 200 });
}

import { POST } from "@/app/api/slack/interactions/route";

const RESPONSE_URL = "https://hooks.slack.com/commands/T0123/456/abc";
const OFFER_ID = "6f1c2c1e-6d43-4c1a-9a5e-2f8f0d1b7a10";
const REQUEST_ID = "0b7e2a56-3c1d-4f7e-8a2b-9c4d5e6f7a81";

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function sign(body: string, timestamp: number, secret = SIGNING_SECRET): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

function slackRequest(
  body: string,
  {
    timestamp = nowSeconds(),
    signature,
  }: { timestamp?: number; signature?: string | null } = {},
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    "x-slack-request-timestamp": String(timestamp),
  };
  const signed = signature === undefined ? sign(body, timestamp) : signature;
  if (signed !== null) headers["x-slack-signature"] = signed;
  return new Request("http://localhost:3000/api/slack/interactions", {
    method: "POST",
    headers,
    body,
  });
}

const FEEDBACK_CHANNEL = "C0AN1584HU7";

function slashCommandBody(command = "/link-staging", channelId = FEEDBACK_CHANNEL): string {
  return new URLSearchParams({
    command,
    text: "",
    channel_id: channelId,
    user_id: "U0123ABC",
    user_name: "kyle.sog",
    team_id: "T0123",
    response_url: RESPONSE_URL,
    trigger_id: "13345224609.738474920.8088930838d88f008e0",
  }).toString();
}

function acceptBody(
  overrides: Record<string, unknown> = {},
  actionId = "sub_accept",
): string {
  return new URLSearchParams({
    payload: JSON.stringify({
      type: "block_actions",
      user: { id: "U0123ABC", username: "kyle.sog", team_id: "T0123" },
      team: { id: "T0123" },
      response_url: RESPONSE_URL,
      actions: [{ action_id: actionId, value: OFFER_ID, type: "button" }],
      some_new_field: { kept: true },
      ...overrides,
    }),
  }).toString();
}

/** POST one request, let its deferred work land, return what was answered and sent. */
async function run(request: Request) {
  const response = await POST(request);
  await Promise.all(deferred);
  return { response, sent: sentRequests() };
}

/** Every request sent out, in order: where, the bearer it carried, and the JSON body. */
function sentRequests() {
  return mockFetch.mock.calls.map(([url, init]) => ({
    url: String(url),
    authorization: String(init.headers?.Authorization ?? ""),
    body: JSON.parse(String(init.body)),
  }));
}

function buttonUrl(body: { blocks: unknown[] }): string {
  return JSON.stringify(body.blocks).match(/"url":"([^"]+)"/)?.[1] ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
  deferred.length = 0;
  mockFetch.mockImplementation(async (url: unknown) => answerFetch(String(url)));
  mockInsert.mockResolvedValue({ error: null });
  mockLinkedAdmin.mockResolvedValue({
    data: {
      profile_id: "3d5b1f0e-8a4c-4f6e-9b2d-7c1a0e9f8b6d",
      first_name: "Timo",
      last_name: "Kaski",
    },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: { id: REQUEST_ID, status: "substituted" }, error: null });
  mockDrain.mockResolvedValue({ synced: 1, failed: 0, outOfTime: false });
});

describe("POST /api/slack/interactions — the signature", () => {
  it("refuses a request signed with another secret", async () => {
    const body = slashCommandBody();
    const { response } = await run(
      slackRequest(body, { signature: sign(body, nowSeconds(), "another-secret") }),
    );

    expect(response.status).toBe(401);
    expect(deferred).toHaveLength(0);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("refuses an unsigned request", async () => {
    const { response } = await run(slackRequest(slashCommandBody(), { signature: null }));

    expect(response.status).toBe(401);
    expect(deferred).toHaveLength(0);
  });

  it("refuses a body that is not the one signed", async () => {
    const timestamp = nowSeconds();
    const request = slackRequest(acceptBody({ actions: [] }), {
      timestamp,
      signature: sign(acceptBody(), timestamp),
    });

    const { response } = await run(request);

    expect(response.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("refuses a correctly signed request whose timestamp is more than five minutes off", async () => {
    for (const timestamp of [nowSeconds() - 6 * 60, nowSeconds() + 6 * 60]) {
      const { response } = await run(slackRequest(slashCommandBody(), { timestamp }));
      expect(response.status).toBe(401);
    }
    expect(deferred).toHaveLength(0);
  });

  it("accepts a timestamp a little off", async () => {
    const { response } = await run(
      slackRequest(slashCommandBody(), { timestamp: nowSeconds() - 4 * 60 }),
    );

    expect(response.status).toBe(200);
  });

  it("refuses everything where the environment has no signing secret", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "");
    const { response } = await run(slackRequest(slashCommandBody()));
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING_SECRET);

    expect(response.status).toBe(401);
  });
});

describe("POST /api/slack/interactions — the link command", () => {
  it("acknowledges with an empty 200 and answers later", async () => {
    const response = await POST(slackRequest(slashCommandBody()));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
  });

  it("answers production's and staging's names for it", async () => {
    for (const command of ["/link", "/link-staging"]) {
      mockFetch.mockClear();
      deferred.length = 0;
      const { sent } = await run(slackRequest(slashCommandBody(command)));
      expect(sent).toHaveLength(1);
      expect(buttonUrl(sent[0].body)).toContain("/link-slack?token=");
    }
  });

  it("acknowledges a command it does not know and does nothing", async () => {
    const { response, sent } = await run(slackRequest(slashCommandBody("/anything")));

    expect(response.status).toBe(200);
    expect(deferred).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("stores only the hash of the token it sends, for the Slack user who ran it", async () => {
    const { sent } = await run(slackRequest(slashCommandBody()));

    const url = buttonUrl(sent[0].body);
    const match = /^(.+)\/link-slack\?token=([A-Za-z0-9_-]{43})$/.exec(url);
    expect(match?.[1]).toBe(SITE_ORIGIN);
    const token = match?.[2] ?? "";
    expect(mockFrom).toHaveBeenCalledWith("slack_link_tokens");
    expect(mockInsert).toHaveBeenCalledWith({
      token_hash: createHash("sha256").update(token).digest("hex"),
      slack_user_id: "U0123ABC",
      slack_team_id: "T0123",
      slack_username: "kyle.sog",
    });
  });

  it("answers the caller alone, through the response_url, with the link on a button", async () => {
    const { sent } = await run(slackRequest(slashCommandBody()));

    expect(sent[0].url).toBe(RESPONSE_URL);
    expect(sent[0].body).toMatchObject({ response_type: "ephemeral", replace_original: false });
    expect(sent[0].body.text).toContain("expires in 10 minutes");
    expect(sent[0].body.text).not.toContain("link-slack");
  });

  it("sends a short failure line, never the cause, when the token cannot be stored", async () => {
    mockInsert.mockResolvedValue({ error: { message: "secret database detail" } });

    const { sent } = await run(slackRequest(slashCommandBody()));

    expect(sent[0].body.text).toContain("couldn't create a link");
    expect(JSON.stringify(sent[0].body)).not.toContain("secret database detail");
    expect(JSON.stringify(sent[0].body)).not.toContain("link-slack");
    expectLogged("error", "Slack link token error: { message: 'secret database detail' }");
  });

  it("never posts anywhere but Slack's own hooks host", async () => {
    const body = slashCommandBody().replace(
      encodeURIComponent(RESPONSE_URL),
      encodeURIComponent("https://evil.example/hook"),
    );

    const { sent } = await run(slackRequest(body));

    expect(sent).toHaveLength(0);
    expectLogged("error", "Slack response_url refused: SlackApiError: invalid_response_url");
  });
});

describe("POST /api/slack/interactions — Accept", () => {
  it("acknowledges with an empty 200 and approves afterwards", async () => {
    const response = await POST(slackRequest(acceptBody()));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    // Handed to after() rather than awaited before answering.
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  it("approves as the linked admin, then syncs that one request's messages", async () => {
    const { sent } = await run(slackRequest(acceptBody()));

    expect(mockRpc).toHaveBeenCalledWith("approve_session_substitution_offer_for_slack_user", {
      p_slack_user_id: "U0123ABC",
      p_offer_id: OFFER_ID,
    });
    expect(mockDrain).toHaveBeenCalledWith({ requestIds: [REQUEST_ID] });
    // The channel's message is the answer; nothing ephemeral is sent.
    expect(sent).toHaveLength(0);
  });

  it("tells an unlinked presser to link first, with a fresh link, and changes nothing", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0034", message: "SLACK_ADMIN_NOT_LINKED" },
    });

    const { sent } = await run(slackRequest(acceptBody()));

    expect(mockDrain).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ response_type: "ephemeral", replace_original: false });
    expect(sent[0].body.text).toContain("Nothing was accepted");
    expect(/^(.+)\/link-slack\?token=[A-Za-z0-9_-]{43}$/.exec(buttonUrl(sent[0].body))?.[1]).toBe(
      SITE_ORIGIN,
    );
    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({ slack_user_id: "U0123ABC", slack_team_id: "T0123" }),
    );
  });

  it.each([
    [{ code: "P0002", message: "Substitution offer not found" }, "taken their offer back"],
    [
      { code: "23514", message: "this substitution request is already substituted" },
      "already been settled",
    ],
    [
      { code: "23514", message: "gedu x no longer holds a seat on group y (z), so there is nothing to substitute for" },
      "no longer has this session",
    ],
    [
      { code: "23514", message: "gedu x can no longer substitute on group y on z" },
      "can no longer take this session",
    ],
  ])("answers a refusal with its own line (%o)", async (error, line) => {
    mockRpc.mockResolvedValue({ data: null, error });

    const { sent } = await run(slackRequest(acceptBody()));

    expect(mockDrain).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0].body.response_type).toBe("ephemeral");
    expect(sent[0].body.text).toContain(line);
    expect(JSON.stringify(sent[0].body)).not.toContain(error.message);
  });

  it("answers a refusal it does not recognise with a generic line, and logs it", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });

    const { sent } = await run(slackRequest(acceptBody()));

    expect(mockDrain).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0].body.response_type).toBe("ephemeral");
    expect(sent[0].body.text).toContain("Something went wrong");
    expect(JSON.stringify(sent[0].body)).not.toContain("boom");
    expectLogged("error", "Slack accept error: { code: 'XX000', message: 'boom' }");
  });

  it("tells the presser nothing when the sync after an approval fails", async () => {
    mockDrain.mockRejectedValue(new Error("claim failed"));

    const { sent } = await run(slackRequest(acceptBody()));

    expect(sent).toHaveLength(0);
    expectLogged("error", "Slack accept: notification sync failed: Error: claim failed");
  });

  it("answers a press on the preview's Accept as a preview, and touches nothing", async () => {
    const response = await POST(slackRequest(acceptBody({}, "subpreview_accept")));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockDrain).not.toHaveBeenCalled();
    const sent = mockFetch.mock.calls.map(([url, init]) => ({
      url: String(url),
      body: JSON.parse(String(init.body)),
    }));
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(RESPONSE_URL);
    expect(sent[0].body).toMatchObject({
      response_type: "ephemeral",
      replace_original: false,
      text: "This is a preview — nothing was approved.",
    });
  });

  it("answers any control on the preview prefix the same way, whatever its value", async () => {
    const { sent } = await run(
      slackRequest(
        acceptBody({ actions: [{ action_id: "subpreview_link", type: "button" }] }),
      ),
    );

    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0].body.text).toContain("This is a preview");
  });

  it("acknowledges a preview press with no response_url and does nothing", async () => {
    const { response, sent } = await run(
      slackRequest(acceptBody({ response_url: undefined }, "subpreview_accept")),
    );

    expect(response.status).toBe(200);
    expect(deferred).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("acknowledges and ignores what it cannot place", async () => {
    for (const body of [
      acceptBody({}, "some_other_action"),
      acceptBody({ actions: [{ action_id: "sub_accept", value: "not-a-uuid" }] }),
      acceptBody({ type: "view_submission" }),
      acceptBody({ user: undefined }),
      new URLSearchParams({ payload: "{not json" }).toString(),
      "",
    ]) {
      const { response } = await run(slackRequest(body));
      expect(response.status).toBe(200);
    }
    expect(deferred).toHaveLength(0);
    expect(mockRpc).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- feedback

const VIEW_ID = "V0123FEEDBACK";

/** What Slack files under the form's `view.state.values`. */
function formValues({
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
    feedback_category: {
      feedback_category: { type: "static_select", selected_option: { value: category } },
    },
    feedback_summary: { feedback_summary: { type: "plain_text_input", value: summary } },
    feedback_first_ran_into: {
      feedback_first_ran_into: { type: "static_select", selected_option: { value: firstRanInto } },
    },
    feedback_details: { feedback_details: { type: "plain_text_input", value: details } },
  };
}

function feedbackView(command = "/feedback-sogverse", values = formValues()) {
  return {
    id: VIEW_ID,
    callback_id: "feedback",
    private_metadata: command,
    state: { values },
  };
}

function interactionBody(payload: Record<string, unknown>): string {
  return new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
}

function submissionBody(command = "/feedback-sogverse", values = formValues()): string {
  return interactionBody({
    type: "view_submission",
    user: { id: "U0123ABC", username: "kyle.sog", team_id: "T0123" },
    team: { id: "T0123" },
    view: feedbackView(command, values),
  });
}

function categoryPickBody(category = "feature"): string {
  return interactionBody({
    type: "block_actions",
    user: { id: "U0123ABC", username: "kyle.sog", team_id: "T0123" },
    team: { id: "T0123" },
    container: { type: "view", view_id: VIEW_ID },
    view: feedbackView("/feedback-sogverse-staging", formValues({ category })),
    actions: [
      {
        type: "static_select",
        action_id: "feedback_category",
        block_id: "feedback_category",
        selected_option: { value: category },
      },
    ],
  });
}

/** The requests sent to one Slack Web API method or GitHub path. */
function sentTo(sent: ReturnType<typeof sentRequests>, ending: string) {
  return sent.filter((request) => request.url.endsWith(ending));
}

describe("POST /api/slack/interactions — the feedback command", () => {
  it("opens the form for a linked admin in the feedback channel", async () => {
    const { response, sent } = await run(slackRequest(slashCommandBody("/feedback-sogverse")));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://slack.com/api/views.open");
    expect(sent[0].authorization).toBe("Bearer xoxb-test");
    expect(sent[0].body).toMatchObject({
      trigger_id: "13345224609.738474920.8088930838d88f008e0",
      view: { type: "modal", callback_id: "feedback", private_metadata: "/feedback-sogverse" },
    });
    expect(mockLinkedAdmin).toHaveBeenCalledWith({ p_slack_user_id: "U0123ABC" });
  });

  it("remembers that staging's command opened it", async () => {
    const { sent } = await run(slackRequest(slashCommandBody("/feedback-sogverse-staging")));

    expect(sent[0].body.view.private_metadata).toBe("/feedback-sogverse-staging");
  });

  it("tells the caller where it works when run in any other channel, and opens nothing", async () => {
    const { sent } = await run(slackRequest(slashCommandBody("/feedback-sogverse", "C0OTHER")));

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(RESPONSE_URL);
    expect(sent[0].body).toMatchObject({
      response_type: "ephemeral",
      text: "Use /feedback-sogverse in <#C0AN1584HU7>.",
    });
    expect(mockLinkedAdmin).not.toHaveBeenCalled();
  });

  it("answers an unlinked caller with a fresh link and no form", async () => {
    mockLinkedAdmin.mockResolvedValue(NOT_LINKED);

    const { sent } = await run(slackRequest(slashCommandBody("/feedback-sogverse-staging")));

    expect(sentTo(sent, "views.open")).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(RESPONSE_URL);
    expect(sent[0].body.text).toContain("isn't linked to a School of Gaming admin account yet");
    expect(sent[0].body.text).toContain("run /feedback-sogverse-staging again");
    expect(/^(.+)\/link-slack\?token=[A-Za-z0-9_-]{43}$/.exec(buttonUrl(sent[0].body))?.[1]).toBe(
      SITE_ORIGIN,
    );
    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({ slack_user_id: "U0123ABC", slack_team_id: "T0123" }),
    );
  });

  it("says the form did not open when the linked-admin read fails, rather than offering a link", async () => {
    mockLinkedAdmin.mockResolvedValue({
      data: null,
      error: { code: "57014", message: "canceling statement due to statement timeout" },
    });

    const { sent } = await run(slackRequest(slashCommandBody("/feedback-sogverse")));

    expect(sentTo(sent, "views.open")).toHaveLength(0);
    expect(mockInsert).not.toHaveBeenCalled();
    const reply = sent.find((request) => request.url === RESPONSE_URL);
    expect(reply?.body.text).toContain("couldn't open the feedback form");
    expectLogged(
      "error",
      /Slack feedback: the form did not open:[\s\S]*canceling statement due to statement timeout/,
    );
  });

  it("says the form did not open when Slack refuses it, never why", async () => {
    mockFetch.mockImplementation(async (url: unknown) =>
      String(url).endsWith("views.open")
        ? Response.json({ ok: false, error: "expired_trigger_id" })
        : answerFetch(String(url)),
    );

    const { sent } = await run(slackRequest(slashCommandBody("/feedback-sogverse")));

    const reply = sent.find((request) => request.url === RESPONSE_URL);
    expect(reply?.body.text).toContain("couldn't open the feedback form");
    expect(JSON.stringify(reply?.body)).not.toContain("expired_trigger_id");
    expectLogged("error", "Slack feedback: the form did not open: SlackApiError: expired_trigger_id");
  });
});

describe("POST /api/slack/interactions — the feedback form", () => {
  it("redraws the form for the category picked, sending no view hash", async () => {
    const { response, sent } = await run(slackRequest(categoryPickBody("feature")));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://slack.com/api/views.update");
    expect(sent[0].body).toMatchObject({
      view_id: VIEW_ID,
      view: { callback_id: "feedback", private_metadata: "/feedback-sogverse-staging" },
    });
    expect(sent[0].body).not.toHaveProperty("hash");
    expect(JSON.stringify(sent[0].body.view)).toContain("What's the idea?");
  });

  it("acknowledges a submission with an empty 200, closing the form, and files after it", async () => {
    const response = await POST(slackRequest(submissionBody()));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    // Handed to after() rather than awaited before answering.
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    expect(sentTo(sentRequests(), "/repos/School-of-Gaming/Sogverse/issues")).toHaveLength(1);
  });

  it("files the issue as the GitHub App, credited to the linked admin", async () => {
    const { sent } = await run(slackRequest(submissionBody()));

    const [tokenRequest] = sentTo(sent, "/app/installations/7890/access_tokens");
    const jwt = tokenRequest.authorization.replace(/^Bearer /, "");
    const [header, payload, signature] = jwt.split(".");
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        GITHUB_PUBLIC_KEY,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
    expect(JSON.parse(Buffer.from(payload, "base64url").toString()).iss).toBe("123456");

    const [issueRequest] = sentTo(sent, "/repos/School-of-Gaming/Sogverse/issues");
    expect(issueRequest.authorization).toBe("Bearer ghs_installation");
    expect(issueRequest.body).toEqual({
      title: "Email search finds nobody",
      body: [
        "Searched for a parent by email.",
        "**First ran into this:** Parent",
        "---",
        "_Timo Kaski via Slack_",
      ].join("\n\n"),
      labels: ["bug"],
    });
  });

  it("labels an issue from staging's command as a test", async () => {
    const { sent } = await run(slackRequest(submissionBody("/feedback-sogverse-staging")));

    const [issueRequest] = sentTo(sent, "/repos/School-of-Gaming/Sogverse/issues");
    expect(issueRequest.body.labels).toEqual(["bug", "staging test"]);
  });

  it("posts the whole of it to the channel, and tells the reporter privately with the link", async () => {
    const { sent } = await run(slackRequest(submissionBody()));

    const [channelPost] = sentTo(sent, "chat.postMessage");
    expect(channelPost.body.channel).toBe(FEEDBACK_CHANNEL);
    const posted = JSON.stringify(channelPost.body.blocks);
    for (const part of [
      "Email search finds nobody",
      "Something's broken",
      "Parent",
      "Searched for a parent by email.",
      "Timo Kaski via Slack",
      `<${ISSUE_URL}|#212>`,
    ]) {
      expect(posted).toContain(part);
    }

    const [note] = sentTo(sent, "chat.postEphemeral");
    expect(note.body).toMatchObject({ channel: FEEDBACK_CHANNEL, user: "U0123ABC" });
    expect(JSON.stringify(note.body.blocks)).toContain(`<${ISSUE_URL}|#212>`);
    expect(JSON.stringify(note.body.blocks)).toContain("blur any parent or gamer details first");
  });

  it("checks the linked admin again on submission, and files nothing for an unlinked one", async () => {
    mockLinkedAdmin.mockResolvedValue(NOT_LINKED);

    const { sent } = await run(slackRequest(submissionBody()));

    expect(sent.filter((request) => request.url.includes("api.github.com"))).toHaveLength(0);
    expect(sentTo(sent, "chat.postMessage")).toHaveLength(0);
    const [note] = sentTo(sent, "chat.postEphemeral");
    expect(JSON.stringify(note.body)).toContain("wasn't filed");
    expect(JSON.stringify(note.body)).toContain("Email search finds nobody");
  });

  it("tells only the reporter when GitHub refuses, giving back what they wrote", async () => {
    mockFetch.mockImplementation(async (url: unknown) =>
      String(url).includes("/repos/")
        ? Response.json({ message: "Validation Failed" }, { status: 422 })
        : answerFetch(String(url)),
    );

    const { sent } = await run(slackRequest(submissionBody()));

    expect(sentTo(sent, "chat.postMessage")).toHaveLength(0);
    const [note] = sentTo(sent, "chat.postEphemeral");
    const json = JSON.stringify(note.body);
    expect(json).toContain("wasn't filed");
    expect(json).toContain("Email search finds nobody");
    expect(json).toContain("Searched for a parent by email.");
    expect(json).not.toContain("Validation Failed");
    expectLogged("error", "Slack feedback: not filed: GitHubApiError: GitHub API 422: Validation Failed");
  });

  it("files nothing where the GitHub App is not configured, and says so to the reporter", async () => {
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
    const { sent } = await run(slackRequest(submissionBody()));
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", GITHUB_KEY_ENV);

    expect(sent.filter((request) => request.url.includes("api.github.com"))).toHaveLength(0);
    expect(sentTo(sent, "chat.postMessage")).toHaveLength(0);
    expect(JSON.stringify(sentTo(sent, "chat.postEphemeral")[0].body)).toContain("wasn't filed");
    expectLogged("error", "Slack feedback: not filed: Error: The GitHub App is not configured");
  });

  it("keeps a form with a blank summary open, with the field marked", async () => {
    const response = await POST(
      slackRequest(submissionBody("/feedback-sogverse", formValues({ summary: "   " }))),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      response_action: "errors",
      errors: { feedback_summary: "Write a one-line summary." },
    });
    expect(deferred).toHaveLength(0);
  });

  it("acknowledges and ignores another app view's submission", async () => {
    const { response, sent } = await run(
      slackRequest(
        interactionBody({
          type: "view_submission",
          user: { id: "U0123ABC" },
          view: { ...feedbackView(), callback_id: "something_else" },
        }),
      ),
    );

    expect(response.status).toBe(200);
    expect(deferred).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
});
