import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAuthenticatedClient,
  dbInterval,
  uniqueSuffix,
} from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";

/**
 * Coverage for the gedu self-registration RPCs:
 *   - create_gedu: atomic creation of a fully-populated, uncertified gedu on an
 *     auth user that has no profile yet (service_role only).
 *   - set_gedu_certified: admin-only certify / de-certify, stamping the audit
 *     columns server-side.
 */
describe("gedu registration + certification RPCs", () => {
  let admin: SupabaseClient<Database>;
  let adminClient: SupabaseClient<Database>;
  let geduClient: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createAdminTestClient();
    adminClient = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    geduClient = await createAuthenticatedClient(
      TEST_CREDENTIALS.GEDU.email,
      TEST_CREDENTIALS.GEDU.password,
    );
  });

  afterAll(async () => {
    // Restore the seeded gedu to its certified baseline in case a test flipped
    // it. Through the signed-in admin, not the service-role client: the RPC's
    // guard refuses a caller with no profiles row.
    await adminClient.rpc("set_gedu_certified", {
      p_gedu_id: TEST_IDS.GEDU,
      p_certified: true,
    });
  });

  describe("create_gedu", () => {
    let createdUserId: string | null = null;
    let gameAccountUserId: string | null = null;
    const otherUserIds: string[] = [];

    afterAll(async () => {
      // Cascade-deletes profiles, gedu_profiles, gedu_locations and both
      // game-account rows.
      if (createdUserId) await admin.auth.admin.deleteUser(createdUserId);
      if (gameAccountUserId) {
        await admin.auth.admin.deleteUser(gameAccountUserId);
      }
      for (const id of otherUserIds) await admin.auth.admin.deleteUser(id);
    });

    /** The auth user the register route creates first: no profile yet. */
    async function authUser(label: string): Promise<string> {
      const { data: created, error } = await admin.auth.admin.createUser({
        email: `gedu-${label}-${uniqueSuffix()}@test.local`,
        password: "testpassword123",
        email_confirm: true,
      });
      expect(error).toBeNull();
      return created.user!.id;
    }

    function create(
      userId: string,
      extra: Partial<Database["public"]["Functions"]["create_gedu"]["Args"]> = {},
    ) {
      return admin.rpc("create_gedu", {
        p_user_id: userId,
        p_first_name: "Stamp",
        p_last_name: "Tester",
        p_locale: "en",
        p_phone: "",
        p_spoken_languages: [],
        p_location_ids: [],
        p_minecraft_username: "",
        p_minecraft_uuid: "",
        p_roblox_username: "",
        p_roblox_user_id: "",
        ...extra,
      });
    }

    it("stamps the account registered, stores its attribution, and leaves a password account's address unverified", async () => {
      const id = await authUser("stamp");
      otherUserIds.push(id);

      const { result, notBefore, notAfter } = await dbInterval(async () =>
        // A whole tag, '' for the parts the link did not carry.
        create(id, {
          p_utm_source: "",
          p_utm_medium: "",
          p_utm_campaign: "gedu-recruiting",
          p_utm_content: "",
          p_utm_term: "",
        }),
      );
      expect(result.error).toBeNull();

      const { data } = await admin
        .from("profiles")
        .select("registration_completed_at, utm_campaign, utm_source, email_verified_at")
        .eq("id", id)
        .single();
      const stampedAt = new Date(data!.registration_completed_at!).getTime();
      expect(stampedAt).toBeGreaterThanOrEqual(notBefore.getTime());
      expect(stampedAt).toBeLessThanOrEqual(notAfter.getTime());
      expect(data).toMatchObject({
        utm_campaign: "gedu-recruiting",
        utm_source: "",
        // An email identity proves nothing about the address: only another
        // provider's verification counts, and this account has none.
        email_verified_at: null,
      });
    });

    it("refuses a second creation on the same account, on the primary key", async () => {
      // A double submit: the first call wrote the profile, so the second
      // collides with it rather than overwriting the account.
      const id = await authUser("twice");
      otherUserIds.push(id);
      expect((await create(id)).error).toBeNull();

      const { error } = await create(id);

      expect(error?.code).toBe("23505");
    });

    it("refuses an auth user that does not exist", async () => {
      // A uuid no auth user can hold: version nibble 0.
      const { error } = await create("ffffffff-ffff-0fff-8fff-ffffffffffff");
      // P0002 = no_data_found.
      expect(error?.code).toBe("P0002");
    });

    it("refuses an account that already has a profile of any role", async () => {
      const { error } = await create(TEST_IDS.CUSTOMER);
      expect(error?.code).toBe("23505");

      const { data } = await admin
        .from("profiles")
        .select("role")
        .eq("id", TEST_IDS.CUSTOMER)
        .single();
      expect(data?.role).toBe("customer");
    });

    it("atomically creates an uncertified gedu, with no customer row", async () => {
      createdUserId = await authUser("reg");

      const { error: rpcError } = await admin.rpc("create_gedu", {
        p_user_id: createdUserId,
        p_first_name: " Reg ",
        p_last_name: "Tester",
        p_locale: "en",
        p_phone: "", // absent → NULLIF → NULL (won't trip the phone CHECK)
        p_spoken_languages: ["en"],
        p_location_ids: [TEST_IDS.LOCATION_REGION],
        p_minecraft_username: "",
        p_minecraft_uuid: "",
        p_roblox_username: "",
        p_roblox_user_id: "",
      });
      expect(rpcError).toBeNull();

      const { data: profile } = await admin
        .from("profiles")
        .select("role, first_name, last_name, phone, spoken_languages")
        .eq("id", createdUserId)
        .single();
      expect(profile?.role).toBe("gedu");
      // Trimmed: the profiles CHECKs refuse whitespace at either edge.
      expect(profile?.first_name).toBe("Reg");
      expect(profile?.phone).toBeNull();
      expect(profile?.spoken_languages).toEqual(["en"]);

      const { data: cust } = await admin
        .from("customer_profiles")
        .select("user_id")
        .eq("user_id", createdUserId)
        .maybeSingle();
      expect(cust).toBeNull();

      const { data: gedu } = await admin
        .from("gedu_profiles")
        .select("certified, certified_at, certified_by")
        .eq("user_id", createdUserId)
        .single();
      expect(gedu?.certified).toBe(false);
      expect(gedu?.certified_at).toBeNull();
      expect(gedu?.certified_by).toBeNull();

      // Coverage rows inserted.
      const { data: locs } = await admin
        .from("gedu_locations")
        .select("location_id")
        .eq("gedu_id", createdUserId);
      expect(locs?.map((l) => l.location_id)).toEqual([
        TEST_IDS.LOCATION_REGION,
      ]);

      // A gedu records no consents and is never filed in Klaviyo.
      const { data: filed } = await admin
        .from("klaviyo_profile_outbox")
        .select("customer_id")
        .eq("customer_id", createdUserId);
      expect(filed).toEqual([]);
    });

    it("links both game accounts, NULLIFing the empty-string sentinels", async () => {
      // Every optional text argument this RPC takes uses '' for "absent" — the
      // generated Args types are non-null — and the Roblox account id rides the
      // same convention as text rather than inventing a second one. What this
      // asserts is that the cast on the other side really produces the number.
      gameAccountUserId = await authUser("games");

      const { error } = await admin.rpc("create_gedu", {
        p_user_id: gameAccountUserId,
        p_first_name: "Games",
        p_last_name: "Tester",
        p_locale: "en",
        p_phone: "",
        p_spoken_languages: [],
        p_location_ids: [],
        p_minecraft_username: "GeduCraft",
        // Absent → NULL, while the username above is still recorded.
        p_minecraft_uuid: "",
        p_roblox_username: "GeduBlox",
        p_roblox_user_id: "8589934592",
      });
      expect(error).toBeNull();

      const { data: mc } = await admin
        .from("minecraft_accounts")
        .select("minecraft_username, minecraft_uuid")
        .eq("user_id", gameAccountUserId)
        .single();
      expect(mc).toMatchObject({
        minecraft_username: "GeduCraft",
        minecraft_uuid: null,
      });

      const { data: roblox } = await admin
        .from("roblox_accounts")
        .select("roblox_username, roblox_user_id")
        .eq("user_id", gameAccountUserId)
        .single();
      expect(roblox).toMatchObject({
        roblox_username: "GeduBlox",
        // Past 2^31 — the column is bigint, as Roblox's int64 ids require.
        roblox_user_id: 8_589_934_592,
      });
    });

    it("writes no game-account rows when both sentinels are empty", async () => {
      // The educator from the creation test gave neither handle. An empty row
      // would be indistinguishable from a cleared one, so there must be no row
      // at all.
      const { data: mc } = await admin
        .from("minecraft_accounts")
        .select("user_id")
        .eq("user_id", createdUserId!)
        .maybeSingle();
      expect(mc).toBeNull();

      const { data: roblox } = await admin
        .from("roblox_accounts")
        .select("user_id")
        .eq("user_id", createdUserId!)
        .maybeSingle();
      expect(roblox).toBeNull();
    });
  });

  describe("set_gedu_certified", () => {
    it("admin can de-certify then re-certify a gedu, stamping the audit columns", async () => {
      const { error: decertifyError } = await adminClient.rpc(
        "set_gedu_certified",
        { p_gedu_id: TEST_IDS.GEDU, p_certified: false },
      );
      expect(decertifyError).toBeNull();

      const { data: afterDecertify } = await admin
        .from("gedu_profiles")
        .select("certified, certified_at, certified_by")
        .eq("user_id", TEST_IDS.GEDU)
        .single();
      expect(afterDecertify?.certified).toBe(false);
      expect(afterDecertify?.certified_at).toBeNull();
      expect(afterDecertify?.certified_by).toBeNull();

      const { error: certifyError } = await adminClient.rpc("set_gedu_certified", {
        p_gedu_id: TEST_IDS.GEDU,
        p_certified: true,
      });
      expect(certifyError).toBeNull();

      const { data: afterCertify } = await admin
        .from("gedu_profiles")
        .select("certified, certified_at, certified_by")
        .eq("user_id", TEST_IDS.GEDU)
        .single();
      expect(afterCertify?.certified).toBe(true);
      expect(afterCertify?.certified_at).not.toBeNull();
      expect(afterCertify?.certified_by).toBe(TEST_IDS.ADMIN);
    });

    it("rejects a non-admin caller with the canonical 42501", async () => {
      // This RPC guards with assert_admin(), so its refusal carries the
      // same forbidden ERRCODE as every other role-gated RPC rather than a
      // generic raise. That is what lets the role × RPC matrix pick it up.
      const { error } = await geduClient.rpc("set_gedu_certified", {
        p_gedu_id: TEST_IDS.GEDU,
        p_certified: false,
      });
      expect(error?.code).toBe("42501");
    });
  });
});
