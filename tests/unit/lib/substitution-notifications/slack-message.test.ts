import { describe, expect, it } from "vitest";
import { SITE_ORIGIN } from "../../../mocks/site-origin";
import {
  SLACK_ACCEPT_ACTION_ID,
  buildSlackLinkFirstReply,
  buildSlackLinkReply,
  buildSlackPreviewPressReply,
  buildSlackRefusalReply,
  buildSubstitutionSlackMessage,
  escapeSlack,
  type SlackBlock,
} from "@/lib/substitution-notifications/slack-message";
import { buildSubstitutionSlackPreviewSet } from "@/lib/substitution-notifications/slack-preview";
import { deriveNotificationState } from "@/lib/substitution-notifications/state";
import type { SubstitutionNotificationSnapshot } from "@/lib/substitution-notifications/snapshot.contracts";
import {
  SNAPSHOT_IDS,
  filledRequest,
  notificationSnapshot,
  snapshotCandidate,
  snapshotDm,
} from "../../../mocks/substitution-notifications";

/**
 * The staff channel's message, as the Block Kit Slack is sent: where the
 * request stands first, the facts an admin answers an absence with, the
 * offers as cards with Accept only while open, every gedu in a table with how
 * the bot reached them, the closed states, Slack's caps and the escaping its
 * mrkdwn needs — and the admin tool's preview set built from it.
 */

function render(snapshot: SubstitutionNotificationSnapshot) {
  return buildSubstitutionSlackMessage({ snapshot, state: deriveNotificationState(snapshot) });
}

function allText(blocks: SlackBlock[]): string {
  return JSON.stringify(blocks);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function cards(blocks: SlackBlock[]): Record<string, unknown>[] {
  return blocks.filter((block) => block.type === "carousel").flatMap((block) => records(block.elements));
}

function buttons(blocks: SlackBlock[]): Record<string, unknown>[] {
  return cards(blocks).flatMap((card) => records(card.actions));
}

function cardTitle(card: Record<string, unknown>): unknown {
  return isRecord(card.title) ? card.title.text : undefined;
}

const GEDUS_CAPTION = "Gedus this request concerns";
const FACTS_CAPTION = "About this request";

/** A data table's rows as plain strings, header first — the gedus' by default. */
function tableRows(blocks: SlackBlock[], caption = GEDUS_CAPTION): string[][] {
  const table = blocks.find((block) => block.type === "data_table" && block.caption === caption);
  if (!table || !Array.isArray(table.rows)) return [];
  return table.rows.map((row: unknown) =>
    records(row).map((cell) => (typeof cell.text === "string" ? cell.text : "")),
  );
}

const offers = [
  snapshotCandidate({
    gedu_id: SNAPSHOT_IDS.eero,
    first_name: "Eero",
    last_name: "Mäki",
    discord_user_id: "222",
    response: "offer",
    offer_id: SNAPSHOT_IDS.offerEero,
    responded_at: "2026-10-08T10:00:00.000Z",
  }),
  snapshotCandidate({
    gedu_id: SNAPSHOT_IDS.aino,
    first_name: "Aino",
    last_name: "Korhonen",
    discord_user_id: "111",
    response: "offer",
    offer_id: SNAPSHOT_IDS.offerAino,
    responded_at: "2026-10-08T09:00:00.000Z",
  }),
];

describe("buildSubstitutionSlackMessage", () => {
  it("leads with where the request stands, then states who is absent, why, and the session's facts", () => {
    const { text, blocks } = render(
      notificationSnapshot({
        request: { reason: "other", reason_note: "Family matter" },
        required_qualifications: ["neuroinclusive"],
      }),
    );
    const body = allText(blocks);
    expect(blocks[0]).toMatchObject({ type: "section", text: { text: expect.stringContaining("Needs a substitute") } });
    expect(blocks[1]).toMatchObject({ type: "header", text: { text: "Minecraft Club" } });
    expect(blocks[3]).toMatchObject({ type: "data_table", caption: FACTS_CAPTION });
    const facts = tableRows(blocks, FACTS_CAPTION);
    expect(facts.map((row) => row[0])).toEqual([
      "Detail",
      "Absent",
      "Role",
      "Reason",
      "Where",
      "Language",
      "Topic",
      "Qualifications",
      "Fee",
    ]);
    expect(Object.fromEntries(facts)).toMatchObject({
      Absent: "Ville Virtanen",
      Reason: "Other",
      Where: "Kallio School",
      Language: "Finnish",
      Qualifications: "Neuroinclusive",
      Fee: "€45.00 per session",
    });
    // Every fact on the table's one page.
    expect(blocks[3].page_size).toBe(facts.length);
    expect(body).toContain("Family matter");
    expect(body).toMatch(/Wed 14 Oct, 16:00.*17:30/);
    expect(text).toMatch(/^Substitute needed: Minecraft Club – A, Wed 14 Oct/);
  });

  it("labels an unnamed group among several by its letter, in English", () => {
    const { text, blocks } = render(
      notificationSnapshot({
        request: { group_name: null, group_fallback_ordinal: 2 },
        candidates: offers,
      }),
    );
    expect(blocks[2]).toMatchObject({
      type: "section",
      text: { text: expect.stringMatching(/^\*Group B\* · Wed 14 Oct/) },
    });
    expect(text).toMatch(/^Substitute needed: Minecraft Club – Group B, Wed 14 Oct/);
    expect(JSON.stringify(buttons(blocks)[0].confirm)).toContain("Minecraft Club – Group B,");
  });

  it("names no group when the product's only group was never named", () => {
    const { text, blocks } = render(
      notificationSnapshot({
        request: { group_name: null, group_fallback_ordinal: null },
        candidates: offers,
      }),
    );
    // The when alone, with no separator left behind.
    expect(blocks[2]).toMatchObject({
      type: "section",
      text: { text: expect.stringMatching(/^Wed 14 Oct/) },
    });
    expect(text).toMatch(/^Substitute needed: Minecraft Club, Wed 14 Oct/);
    expect(JSON.stringify(buttons(blocks)[0].confirm)).toContain("for Minecraft Club, Wed 14 Oct");
  });

  it("says a hybrid session is taught remotely, naming the site the gamers are at", () => {
    // A sub on a hybrid session joins through the voice room, so the message
    // must not send them to the building; the gamers' site is still named.
    const base = notificationSnapshot();
    const { blocks } = render(
      notificationSnapshot({ product: { ...base.product, delivery_mode: "hybrid" } }),
    );
    expect(Object.fromEntries(tableRows(blocks, FACTS_CAPTION))).toMatchObject({
      Where: "Remote, gamers at Kallio School",
    });
  });

  it("never sends an alert block, which Slack refuses in a message", () => {
    const { blocks } = render(notificationSnapshot({ candidates: offers }));
    expect(blocks.map((block) => block.type)).not.toContain("alert");
  });

  it("open: one card per offer in a carousel, oldest first, each with a confirmed Accept carrying its offer id", () => {
    const { blocks } = render(notificationSnapshot({ candidates: offers }));
    expect(cards(blocks).map(cardTitle)).toEqual(["Aino Korhonen", "Eero Mäki"]);
    const accepts = buttons(blocks);
    expect(accepts.map((a) => a.value)).toEqual([SNAPSHOT_IDS.offerAino, SNAPSHOT_IDS.offerEero]);
    for (const accept of accepts) {
      expect(accept).toMatchObject({ type: "button", action_id: SLACK_ACCEPT_ACTION_ID, style: "primary" });
      expect(accept.confirm).toBeDefined();
    }
    expect(allText(cards(blocks))).toContain("Offered 8 Oct, 12:00");
  });

  it("says so where nobody has offered yet", () => {
    const { blocks } = render(notificationSnapshot({ candidates: [snapshotCandidate({ gedu_id: SNAPSHOT_IDS.aino })] }));
    expect(cards(blocks)).toEqual([]);
    expect(allText(blocks)).toContain("No offers yet");
  });

  it("lists every gedu in the table: offers, declines, then the rest, with how the bot reached them", () => {
    const { blocks } = render(
      notificationSnapshot({
        candidates: [
          snapshotCandidate({ gedu_id: SNAPSHOT_IDS.requester, first_name: "Noora", discord_user_id: "333" }),
          snapshotCandidate({ gedu_id: SNAPSHOT_IDS.lumi, first_name: "Lumi", response: "decline", eligible: false }),
          ...offers.map((offer) =>
            offer.gedu_id === SNAPSHOT_IDS.aino ? { ...offer, phone: "358401234567" } : offer,
          ),
        ],
        dms: [
          snapshotDm({ gedu_id: SNAPSHOT_IDS.aino, message_id: "m1", channel_id: "c1" }),
          snapshotDm({ gedu_id: SNAPSHOT_IDS.eero, delivery_error: "DiscordApiError (50007)" }),
        ],
      }),
    );
    expect(tableRows(blocks)).toEqual([
      ["Gedu", "Phone", "Discord", "Answer"],
      ["Aino Korhonen", "+358401234567", "DM'd", "Offered"],
      ["Eero Mäki", "—", "DM failed", "Offered"],
      ["Lumi Example", "—", "not on Discord", "Declined"],
      ["Noora Example", "—", "not DM'd", "—"],
    ]);
  });

  it("filled: the seated gedu leads the cards and the table as Accepted, and no offer keeps its button", () => {
    // Eero offered first, so he leads while the request is open.
    const { blocks } = render(
      notificationSnapshot({
        request: filledRequest(),
        candidates: [...offers].reverse().map((offer) =>
          offer.gedu_id === SNAPSHOT_IDS.eero ? { ...offer, responded_at: "2026-10-08T08:00:00.000Z" } : offer,
        ),
      }),
    );
    expect(cards(blocks).map(cardTitle)).toEqual([":white_check_mark: Aino Korhonen", "Eero Mäki"]);
    expect(allText([cards(blocks)[0]])).toContain("Accepted by Admin Person, 9 Oct, 12:00");
    expect(allText([cards(blocks)[1]])).toContain("Offered 8 Oct, 11:00");
    expect(buttons(blocks)).toEqual([]);
    expect(tableRows(blocks).slice(1).map((row) => [row[0], row[3]])).toEqual([
      ["Aino Korhonen", "Accepted"],
      ["Eero Mäki", "Offered"],
    ]);
  });

  it("filled by an admin's seating of a gedu who never answered: they lead the table as Accepted", () => {
    const { blocks } = render(
      notificationSnapshot({
        request: filledRequest(),
        candidates: [
          offers[0],
          snapshotCandidate({ gedu_id: SNAPSHOT_IDS.lumi, first_name: "Lumi", response: "decline" }),
          snapshotCandidate({ gedu_id: SNAPSHOT_IDS.aino, first_name: "Aino", last_name: "Korhonen", eligible: false }),
        ],
      }),
    );
    expect(cards(blocks).map(cardTitle)).toEqual(["Eero Mäki"]);
    expect(tableRows(blocks).slice(1).map((row) => [row[0], row[3]])).toEqual([
      ["Aino Korhonen", "Accepted"],
      ["Eero Mäki", "Offered"],
      ["Lumi Example", "Declined"],
    ]);
  });

  it("a cancelled session with a sub seated reads as plain cancelled: no one is marked Accepted", () => {
    const { blocks } = render(
      notificationSnapshot({ request: filledRequest(), is_cancelled: true, candidates: offers }),
    );
    expect(allText([blocks[0]])).toContain("*Session cancelled*");
    expect(cards(blocks).map(cardTitle)).not.toContain(":white_check_mark: Aino Korhonen");
    expect(allText(blocks)).not.toContain("Accepted");
  });

  it("tags no one as no longer eligible: a card holds only its title, subtitle and actions", () => {
    const { blocks } = render(notificationSnapshot({ candidates: [{ ...offers[0], eligible: false }] }));
    expect(JSON.stringify(blocks)).not.toMatch(/eligib/i);
    expect(cards(blocks)[0]).not.toHaveProperty("body");
  });

  it("closed: the cards stay, every button goes, and the first line says how it closed", () => {
    const cases: [Parameters<typeof notificationSnapshot>[0], string][] = [
      [{ request: filledRequest() }, "*Filled by Aino Korhonen*, approved by Admin Person"],
      [{ request: { status: "withdrawn" } }, "*Withdrawn*"],
      [{ is_cancelled: true }, "*Session cancelled*"],
      [{ product_today: "2026-10-20" }, "*Session passed*"],
    ];
    for (const [overrides, line] of cases) {
      const { blocks } = render(notificationSnapshot({ ...overrides, candidates: offers }));
      expect(cards(blocks)).toHaveLength(2);
      expect(buttons(blocks)).toEqual([]);
      expect(allText(blocks)).not.toContain('"actions"');
      expect(allText([blocks[0]])).toContain(line);
    }
  });

  it("escapes & < > in what people typed wherever it is mrkdwn", () => {
    const { blocks } = render(
      notificationSnapshot({
        request: { reason_note: "<!channel> & <b>", group_name: "A&B" },
        candidates: [snapshotCandidate({ gedu_id: SNAPSHOT_IDS.aino, first_name: "<@U1>" })],
      }),
    );
    const mrkdwnText = blocks
      .filter((block) => block.type === "section")
      .map((block) => JSON.stringify(block))
      .join("");
    expect(mrkdwnText).not.toContain("<!channel>");
    expect(mrkdwnText).toContain("&lt;!channel&gt; &amp; &lt;b&gt;");
    expect(mrkdwnText).toContain("A&amp;B");
    // The table's cells are raw text, which Slack never parses for mentions.
    expect(tableRows(blocks)[1][0]).toBe("<@U1> Example");
    expect(escapeSlack("a<b>&c")).toBe("a&lt;b&gt;&amp;c");
  });

  it("escapes what people typed in the fallback text too", () => {
    const { text } = render(
      notificationSnapshot({
        request: {
          ...filledRequest(),
          group_name: "<!channel> & co",
          substitute: { id: SNAPSHOT_IDS.aino, first_name: "<!here>", last_name: "<b>" },
        },
      }),
    );
    expect(text).not.toContain("<!channel>");
    expect(text).not.toContain("<!here>");
    expect(text).toContain("&lt;!channel&gt; &amp; co");
    expect(text).toContain("&lt;!here&gt; &lt;b&gt;");
  });

  it("stays under Slack's caps with many gedus and long names", () => {
    const many = Array.from({ length: 300 }, (_, index) =>
      snapshotCandidate({
        gedu_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        first_name: `Gedu${index}`,
        last_name: "Withaveryveryverylongsurname".repeat(index === 0 ? 10 : 1),
        response: index % 3 === 0 ? "offer" : index % 3 === 1 ? "decline" : null,
        offer_id: index % 3 === 0 ? `00000000-0000-4000-9000-${String(index).padStart(12, "0")}` : null,
        responded_at: "2026-10-08T09:00:00.000Z",
      }),
    );
    const { blocks } = render(notificationSnapshot({ candidates: many, request: { reason_note: "x".repeat(500) } }));
    expect(blocks.length).toBeLessThan(50);
    for (const block of blocks) {
      const text = isRecord(block.text) && typeof block.text.text === "string" ? block.text.text : "";
      expect(text.length).toBeLessThanOrEqual(3000);
    }

    const shown = cards(blocks);
    expect(shown).toHaveLength(10);
    for (const card of shown) {
      for (const [field, max] of [["title", 150], ["subtitle", 150], ["body", 200]] as const) {
        const value = card[field];
        if (isRecord(value)) expect(String(value.text).length).toBeLessThanOrEqual(max);
      }
    }
    expect(allText(blocks)).toContain("+90 more offers");

    const rows = tableRows(blocks);
    expect(rows.length).toBeLessThanOrEqual(201);
    // Slack's character cap is across every table in the message.
    const facts = tableRows(blocks, FACTS_CAPTION);
    expect([...facts, ...rows].flat().join("").length).toBeLessThanOrEqual(20_000);
    expect(new Set(rows.map((row) => row.length))).toEqual(new Set([4]));
    expect(allText(blocks)).toMatch(/\+\d+ more gedus/);
  });

  it("puts the controls on the preview prefix for the admin tool", () => {
    const { blocks } = buildSubstitutionSlackMessage({
      snapshot: notificationSnapshot({ candidates: offers }),
      state: { kind: "open" },
      preview: true,
    });
    expect(buttons(blocks).map((button) => button.action_id)).toEqual([
      "subpreview_accept",
      "subpreview_accept",
    ]);
  });
});

describe("the ephemeral replies", () => {
  const url = `${SITE_ORIGIN}/link-slack?token=abc`;

  it("the link replies carry the URL on a button, to the presser alone, replacing nothing", () => {
    for (const reply of [buildSlackLinkReply(url), buildSlackLinkFirstReply(url)]) {
      expect(reply).toMatchObject({ response_type: "ephemeral", replace_original: false });
      expect(JSON.stringify(reply.blocks)).toContain(`"url":"${url}"`);
      expect(JSON.stringify(reply.blocks)).not.toContain("action_id");
      expect(reply.text).not.toContain(url);
    }
    expect(buildSlackLinkFirstReply(url).text).toContain("Nothing was accepted");
  });

  it("the refusal reply carries its line, escaped", () => {
    const reply = buildSlackRefusalReply("Already <filled>");
    expect(reply.response_type).toBe("ephemeral");
    expect(JSON.stringify(reply.blocks)).toContain("Already &lt;filled&gt;");
  });

  it("the preview press reply says nothing was approved", () => {
    expect(buildSlackPreviewPressReply()).toMatchObject({
      response_type: "ephemeral",
      text: "This is a preview — nothing was approved.",
    });
  });
});

describe("buildSubstitutionSlackPreviewSet", () => {
  const set = buildSubstitutionSlackPreviewSet({
    now: new Date("2026-10-08T12:00:00.000Z"),
    origin: SITE_ORIGIN,
  });

  it("draws every state in the order an admin meets them, then the three replies, labelled", () => {
    const firstLines = set.map((message) => allText([message.blocks[0]]));
    expect(firstLines[0]).toContain("Needs a substitute");
    expect(firstLines[1]).toContain("Needs a substitute");
    expect(firstLines[2]).toContain("Filled by Aino Korhonen");
    expect(firstLines[3]).toContain("Withdrawn");
    expect(firstLines[4]).toContain("Session cancelled");
    expect(firstLines[5]).toContain("Session passed");
    for (const reply of set.slice(6)) {
      expect(reply.blocks[0]).toMatchObject({ type: "context" });
      expect(reply.text).toMatch(/^\[Preview of an ephemeral reply/);
    }
    expect(set).toHaveLength(9);
  });

  it("opens with nobody answered, then two offers, a decline and a gedu in every Discord status", () => {
    expect(cards(set[0].blocks)).toEqual([]);
    expect(tableRows(set[0].blocks).slice(1).map((row) => row[3])).toEqual(["—", "—", "—"]);

    const rows = tableRows(set[1].blocks).slice(1);
    expect(rows.map((row) => row[3])).toEqual(["Offered", "Offered", "Declined", "—", "—"]);
    expect(new Set(rows.map((row) => row[2]))).toEqual(
      new Set(["DM'd", "DM failed", "not on Discord", "not DM'd"]),
    );
    // A phone where the gedu gave one, the dash where they did not.
    expect(rows.map((row) => row[1])).toContain("—");
    expect(rows.some((row) => row[1].startsWith("+358"))).toBe(true);
    expect(rows.every((row) => row.length === 4)).toBe(true);
  });

  it("shows the filled request settled: Aino leads as Accepted, and no Accept is left to press", () => {
    const filled = set[2];
    expect(cards(filled.blocks).map(cardTitle)).toEqual([":white_check_mark: Aino Korhonen", "Eero Mäki"]);
    expect(buttons(filled.blocks)).toEqual([]);
    expect(tableRows(filled.blocks)[1]).toEqual(expect.arrayContaining(["Aino Korhonen", "Accepted"]));
  });

  it("puts every control on the preview prefix, and the link on a token no row holds", () => {
    const actionIds = JSON.stringify(set).match(/"action_id":"[^"]+"/g) ?? [];
    expect(actionIds.length).toBeGreaterThan(0);
    for (const id of actionIds) expect(id).toMatch(/"action_id":"subpreview/);
    expect(JSON.stringify(set)).toContain(`${SITE_ORIGIN}/link-slack?token=preview`);
    expect(JSON.stringify(set)).not.toContain(SLACK_ACCEPT_ACTION_ID);
  });
});
