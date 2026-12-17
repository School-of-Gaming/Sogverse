import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { slackLinkedAdmin } from "@/lib/slack-linked-admin.contracts";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  createTestAccount,
  dbTime,
  uniqueSuffix,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";

/**
 * Slack links: the Slack app's pending tokens, `consume_slack_link_token` (the
 * one writer of `slack_links`), the read policy on the links, and which admin a
 * Slack user acts as. The copy of the Discord links for admins alone — an admin
 * links Slack so that the Accept button on an offer, and the feedback command,
 * act as them.
 *
 * The seeded admin does the linking; the seeded gedu, customer and gamer are
 * refused.
 */

const FORBIDDEN = "42501";
const NOT_FOUND = "P0032";
const EXPIRED = "P0033";
const NOT_LINKED = "P0034";

const TEAM = "TSLACKTEST1";
const SLACK_A = { id: "USLACKTESTA", username: "office.anna" };
const SLACK_B = { id: "USLACKTESTB", username: "office.bertil" };
const SLACK_IDS = [SLACK_A.id, SLACK_B.id];

const LINKED_EARLIER = "2020-01-01T00:00:00Z";
const LINKED_AT = "2020-01-01T00:01:00Z";
const LINKED_LATER = "2020-01-01T00:02:00Z";

describe("slack links", () => {
  let admin: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let geduAuth: SupabaseClient<Database>;
  let customerAuth: SupabaseClient<Database>;
  let gamerAuth: SupabaseClient<Database>;

  /** Mints a token the way the Slack webhook does, as the service role. */
  async function mint(
    slack: { id: string; username: string },
    expiresAt?: Date,
  ): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    const { error } = await admin.from("slack_link_tokens").insert({
      token_hash: createHash("sha256").update(token).digest("hex"),
      slack_user_id: slack.id,
      slack_team_id: TEAM,
      slack_username: slack.username,
      ...(expiresAt ? { expires_at: expiresAt.toISOString() } : {}),
    });
    expect(error).toBeNull();
    return token;
  }

  async function linkOf(profileId: string) {
    const { data, error } = await admin
      .from("slack_links")
      .select("*")
      .eq("profile_id", profileId)
      .maybeSingle();
    expect(error).toBeNull();
    return data;
  }

  async function reset(): Promise<void> {
    await admin
      .from("slack_links")
      .delete()
      .in("profile_id", [TEST_IDS.ADMIN, TEST_IDS.GEDU]);
    await admin.from("slack_link_tokens").delete().in("slack_user_id", SLACK_IDS);
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    [adminAuth, geduAuth, customerAuth, gamerAuth] = await Promise.all([
      createAuthenticatedClient(
        TEST_CREDENTIALS.ADMIN.email,
        TEST_CREDENTIALS.ADMIN.password,
      ),
      createAuthenticatedClient(
        TEST_CREDENTIALS.GEDU.email,
        TEST_CREDENTIALS.GEDU.password,
      ),
      createAuthenticatedClient(
        TEST_CREDENTIALS.CUSTOMER.email,
        TEST_CREDENTIALS.CUSTOMER.password,
      ),
      createAuthenticatedClient(
        TEST_CREDENTIALS.GAMER.email,
        TEST_CREDENTIALS.GAMER.password,
      ),
    ]);
  });

  beforeEach(reset);
  afterAll(reset);

  describe("consuming a token", () => {
    it("links an admin and returns the Slack username", async () => {
      const token = await mint(SLACK_A);
      const { data, error } = await adminAuth.rpc("consume_slack_link_token", {
        p_token: token,
      });
      expect(error).toBeNull();
      expect(data).toBe(SLACK_A.username);
      expect(await linkOf(TEST_IDS.ADMIN)).toMatchObject({
        slack_user_id: SLACK_A.id,
        slack_team_id: TEAM,
        slack_username: SLACK_A.username,
      });
    });

    it.each([
      ["gedu", () => geduAuth, TEST_IDS.GEDU],
      ["customer", () => customerAuth, TEST_IDS.CUSTOMER],
      ["gamer", () => gamerAuth, TEST_IDS.GAMER],
    ] as const)(
      "refuses a %s, and leaves the token unspent",
      async (_role, client, profileId) => {
        const token = await mint(SLACK_A);
        const { error } = await client().rpc("consume_slack_link_token", {
          p_token: token,
        });
        expect(error?.code).toBe(FORBIDDEN);
        expect(await linkOf(profileId)).toBeNull();

        // The refusal spent nothing: an admin can still use the same token.
        const retry = await adminAuth.rpc("consume_slack_link_token", {
          p_token: token,
        });
        expect(retry.error).toBeNull();
      },
    );

    it("refuses an unknown token as not found", async () => {
      const { error } = await adminAuth.rpc("consume_slack_link_token", {
        p_token: randomBytes(32).toString("base64url"),
      });
      expect(error?.code).toBe(NOT_FOUND);
      expect(error?.message).toBe("SLACK_LINK_TOKEN_NOT_FOUND");
      expect(await linkOf(TEST_IDS.ADMIN)).toBeNull();
    });

    it("refuses an expired token as expired, every time it is tried", async () => {
      const token = await mint(SLACK_A, await dbTime(-1_000));
      for (let attempt = 0; attempt < 2; attempt++) {
        const { error } = await adminAuth.rpc("consume_slack_link_token", {
          p_token: token,
        });
        expect(error?.code).toBe(EXPIRED);
        expect(error?.message).toBe("SLACK_LINK_TOKEN_EXPIRED");
      }
      expect(await linkOf(TEST_IDS.ADMIN)).toBeNull();
    });

    it("works once: a second use is not found", async () => {
      const token = await mint(SLACK_A);
      const first = await adminAuth.rpc("consume_slack_link_token", {
        p_token: token,
      });
      expect(first.error).toBeNull();

      const again = await adminAuth.rpc("consume_slack_link_token", {
        p_token: token,
      });
      expect(again.error?.code).toBe(NOT_FOUND);
    });

    it("replaces the caller's own previous link", async () => {
      await adminAuth.rpc("consume_slack_link_token", {
        p_token: await mint(SLACK_A),
      });
      const { data, error } = await adminAuth.rpc("consume_slack_link_token", {
        p_token: await mint(SLACK_B),
      });
      expect(error).toBeNull();
      expect(data).toBe(SLACK_B.username);
      expect(await linkOf(TEST_IDS.ADMIN)).toMatchObject({
        slack_user_id: SLACK_B.id,
        slack_username: SLACK_B.username,
      });
    });
  });

  describe("expired tokens", () => {
    it("are swept when the next token is minted", async () => {
      await mint(SLACK_A, await dbTime(-1_000));
      await mint(SLACK_B);
      const { data, error } = await admin
        .from("slack_link_tokens")
        .select("slack_user_id")
        .in("slack_user_id", SLACK_IDS);
      expect(error).toBeNull();
      expect(data?.map((row) => row.slack_user_id)).toEqual([SLACK_B.id]);
    });
  });

  describe("the tables from the browser", () => {
    it("the token table is closed to every signed-in role", async () => {
      await mint(SLACK_A);
      for (const client of [adminAuth, geduAuth, customerAuth]) {
        const read = await client.from("slack_link_tokens").select("*");
        expect(read.error?.code).toBe(FORBIDDEN);
        const write = await client.from("slack_link_tokens").insert({
          token_hash: "0".repeat(64),
          slack_user_id: SLACK_B.id,
          slack_team_id: TEAM,
          slack_username: SLACK_B.username,
        });
        expect(write.error?.code).toBe(FORBIDDEN);
      }
    });

    it("a link cannot be written directly", async () => {
      const { error } = await adminAuth.from("slack_links").insert({
        profile_id: TEST_IDS.ADMIN,
        slack_user_id: SLACK_A.id,
        slack_team_id: TEAM,
        slack_username: SLACK_A.username,
      });
      expect(error?.code).toBe(FORBIDDEN);
    });

    it("the owner reads their own link and nobody else's; an admin reads every link", async () => {
      await adminAuth.rpc("consume_slack_link_token", {
        p_token: await mint(SLACK_A),
      });
      // Only an admin can link through the RPC, so a non-admin owner's row is
      // written by the service role: the policy is about the owner, not the role.
      const { error: seedError } = await admin.from("slack_links").insert({
        profile_id: TEST_IDS.GEDU,
        slack_user_id: SLACK_B.id,
        slack_team_id: TEAM,
        slack_username: SLACK_B.username,
      });
      expect(seedError).toBeNull();

      const ids = async (client: SupabaseClient<Database>) => {
        const { data, error } = await client
          .from("slack_links")
          .select("profile_id")
          .in("profile_id", [TEST_IDS.ADMIN, TEST_IDS.GEDU]);
        expect(error).toBeNull();
        return (data ?? []).map((row) => row.profile_id).sort();
      };

      expect(await ids(geduAuth)).toEqual([TEST_IDS.GEDU]);
      expect(await ids(adminAuth)).toEqual(
        [TEST_IDS.ADMIN, TEST_IDS.GEDU].sort(),
      );
      expect(await ids(customerAuth)).toEqual([]);
      expect(await ids(gamerAuth)).toEqual([]);
    });
  });

  /**
   * `get_admin_for_slack_user`, the feedback command's read: which admin a Slack
   * user acts as, decided by `require_slack_linked_admin` — the same choice the
   * Accept button acts on. A second admin is minted for the choice between two.
   */
  describe("which admin a Slack user acts as", () => {
    let secondAdminId = "";

    async function link(profileId: string, slackUserId: string, linkedAt: string) {
      const { error } = await admin.from("slack_links").upsert({
        profile_id: profileId,
        slack_user_id: slackUserId,
        slack_team_id: TEAM,
        slack_username: "linked.person",
        linked_at: linkedAt,
      });
      expect(error).toBeNull();
    }

    async function actingAdmin(slackUserId: string) {
      return admin.rpc("get_admin_for_slack_user", { p_slack_user_id: slackUserId });
    }

    beforeAll(async () => {
      secondAdminId = await createTestAccount({
        role: "admin",
        email: `slack-second-admin-${uniqueSuffix()}@test.local`,
        firstName: "Toinen",
        lastName: "Ylläpitäjä",
      });
    });

    beforeEach(async () => {
      await admin.from("slack_links").delete().eq("profile_id", secondAdminId);
    });

    afterAll(async () => {
      await admin.from("slack_links").delete().eq("profile_id", secondAdminId);
      await admin.auth.admin.deleteUser(secondAdminId);
    });

    it("answers the linked admin's id and name", async () => {
      await link(TEST_IDS.ADMIN, SLACK_A.id, LINKED_AT);
      const { data: profile } = await admin
        .from("profiles")
        .select("first_name, last_name")
        .eq("id", TEST_IDS.ADMIN)
        .single();

      const { data, error } = await actingAdmin(SLACK_A.id);
      expect(error).toBeNull();
      expect(slackLinkedAdmin.parse(data)).toEqual({
        profile_id: TEST_IDS.ADMIN,
        first_name: profile?.first_name,
        last_name: profile?.last_name,
      });
    });

    it("refuses a Slack user nobody has linked", async () => {
      const { error } = await actingAdmin(SLACK_A.id);
      expect(error?.code).toBe(NOT_LINKED);
      expect(error?.message).toBe("SLACK_ADMIN_NOT_LINKED");
    });

    it("refuses a Slack user linked only to an account that is not an admin", async () => {
      await link(TEST_IDS.GEDU, SLACK_A.id, LINKED_AT);
      const { error } = await actingAdmin(SLACK_A.id);
      expect(error?.code).toBe(NOT_LINKED);
    });

    it("answers the admin account, not a more recently linked gedu one", async () => {
      await link(TEST_IDS.ADMIN, SLACK_A.id, LINKED_EARLIER);
      await link(TEST_IDS.GEDU, SLACK_A.id, LINKED_AT);
      const { data, error } = await actingAdmin(SLACK_A.id);
      expect(error).toBeNull();
      expect(slackLinkedAdmin.parse(data).profile_id).toBe(TEST_IDS.ADMIN);
    });

    it("answers the most recently linked of two admin accounts", async () => {
      await link(TEST_IDS.ADMIN, SLACK_A.id, LINKED_EARLIER);
      await link(secondAdminId, SLACK_A.id, LINKED_AT);
      const first = await actingAdmin(SLACK_A.id);
      expect(slackLinkedAdmin.parse(first.data)).toEqual({
        profile_id: secondAdminId,
        first_name: "Toinen",
        last_name: "Ylläpitäjä",
      });

      await link(TEST_IDS.ADMIN, SLACK_A.id, LINKED_LATER);
      const second = await actingAdmin(SLACK_A.id);
      expect(slackLinkedAdmin.parse(second.data).profile_id).toBe(TEST_IDS.ADMIN);
    });

    it("is closed to signed-in and anonymous callers", async () => {
      await link(TEST_IDS.ADMIN, SLACK_A.id, LINKED_AT);
      for (const client of [adminAuth, geduAuth, customerAuth, gamerAuth, createAnonTestClient()]) {
        const { data, error } = await client.rpc("get_admin_for_slack_user", {
          p_slack_user_id: SLACK_A.id,
        });
        // Refused at the grant: 42501 with Postgres's own message, so the
        // body never ran.
        expect(error?.code).toBe(FORBIDDEN);
        expect(error?.message).toContain("permission denied for function");
        expect(data).toBeNull();
      }
    });
  });
});
