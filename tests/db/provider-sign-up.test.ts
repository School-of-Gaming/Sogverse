import { describe, it, expect, beforeAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  uniqueSuffix,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import { deletedLeftoverAuthUser, syncedSignUpRowEmail } from "@/lib/auth-rows.contracts";

/** A uuid no auth user can hold: its version nibble is 0. */
const NO_SUCH_USER = "ffffffff-ffff-0fff-8fff-ffffffffffff";

/**
 * The database's half of a provider sign-up: the create that holds the auth
 * row to the clean rule under a lock, the sync that moves a pending row onto
 * the address its identity now reports, and the one locked step that deletes a
 * row with no profile. The seeded Google rows are in `seed.sql`; the Admin API
 * can make none of them.
 */

let admin: SupabaseClient<Database>;
const createdUserIds: string[] = [];

beforeAll(() => {
  admin = createAdminTestClient();
});

afterEach(async () => {
  for (const userId of createdUserIds) {
    await admin.auth.admin.deleteUser(userId);
  }
  createdUserIds.length = 0;
});

/** An auth user the Admin API makes: an `email` identity, and a password unless told not to. */
async function adminMadeUser(label: string, { password = true } = {}) {
  const { data, error } = await admin.auth.admin.createUser({
    email: `provider-sign-up-${label}-${uniqueSuffix()}@test.local`,
    ...(password ? { password: "testpassword123" } : {}),
    email_confirm: true,
  });
  expect(error).toBeNull();
  createdUserIds.push(data.user!.id);
  return { id: data.user!.id, email: data.user!.email! };
}

async function profileOf(userId: string) {
  const { data, error } = await admin
    .from("profiles")
    .select("id, email, role")
    .eq("id", userId)
    .maybeSingle();
  expect(error).toBeNull();
  return data;
}

async function authEmailOf(userId: string) {
  const { data } = await admin.rpc("auth_user_sign_up_state", { p_user_id: userId });
  return data?.[0] ?? null;
}

/** Back to a pending sign-up: the seeded auth row stays, its account goes. */
async function removeAccount(userId: string) {
  await admin.from("profiles").delete().eq("id", userId);
  await admin.from("klaviyo_profile_outbox").delete().eq("customer_id", userId);
}

const createAs = {
  create_parent: (userId: string, expectedEmail: string) =>
    admin.rpc("create_parent", {
      p_user_id: userId,
      p_first_name: "Pia",
      p_last_name: "Parent",
      p_locale: "fi",
      p_expected_email: expectedEmail,
    }),
  create_gedu: (userId: string, expectedEmail: string) =>
    admin.rpc("create_gedu", {
      p_user_id: userId,
      p_first_name: "Gedu",
      p_last_name: "Person",
      p_locale: "sv",
      p_phone: "",
      p_spoken_languages: ["sv"],
      p_location_ids: [],
      p_minecraft_username: "",
      p_minecraft_uuid: "",
      p_roblox_username: "",
      p_roblox_user_id: "",
      p_expected_email: expectedEmail,
    }),
};

describe.each(Object.entries(createAs))(
  "%s with the address a provider sign-up checked",
  (fn, create) => {
    it("creates the account on a clean row, comparing the address without regard to case", async () => {
      try {
        const { error } = await create(TEST_IDS.GOOGLE_LEFTOVER, "Google-Customer@Test.LOCAL");
        expect(error).toBeNull();
        expect(await profileOf(TEST_IDS.GOOGLE_LEFTOVER)).toMatchObject({
          email: "google-customer@test.local",
          role: fn === "create_parent" ? "customer" : "gedu",
        });
      } finally {
        await removeAccount(TEST_IDS.GOOGLE_LEFTOVER);
      }
    });

    // P0035 = SIGN_UP_ROW_NOT_CLEAN, which the route answers by deleting the
    // row and asking for the provider's button again.
    it.each([
      ["an address other than the one checked", TEST_IDS.GOOGLE_LEFTOVER, "someone-else@test.local"],
      ["a password", TEST_IDS.GOOGLE_WITH_PASSWORD, "google-password@test.local"],
      ["two identities", TEST_IDS.GOOGLE_TWO_IDENTITIES, "google-two@test.local"],
      ["an identity reporting another address than the row's", TEST_IDS.GOOGLE_STALE_ADDRESS, "google-stale-old@test.local"],
      ["the identity's address but not the row's", TEST_IDS.GOOGLE_STALE_ADDRESS, "google-stale-new@test.local"],
    ])("refuses a row with %s, writing nothing", async (_label, userId, expected) => {
      const { error } = await create(userId, expected);

      expect(error?.code).toBe("P0035");
      expect(error?.message).toBe("SIGN_UP_ROW_NOT_CLEAN");
      expect(await profileOf(userId)).toBeNull();
    });

    it("refuses a row whose one identity is an email one, even with no password", async () => {
      const { id, email } = await adminMadeUser(`${fn}-email-identity`, { password: false });

      const { error } = await create(id, email);

      expect(error?.code).toBe("P0035");
      expect(await profileOf(id)).toBeNull();
    });

    it("raises no_data_found for a row that is gone", async () => {
      const { error } = await create(NO_SUCH_USER, "gone@test.local");
      // P0002 = no_data_found, which the route answers as an expired sign-up.
      expect(error?.code).toBe("P0002");
    });
  },
);

describe("create_parent without an expected address", () => {
  it("holds a password registration's row to nothing: the row has a password by design", async () => {
    const { id } = await adminMadeUser("password-register");

    const { error } = await admin.rpc("create_parent", {
      p_user_id: id,
      p_first_name: "Pia",
      p_last_name: "Parent",
      p_locale: "fi",
    });

    expect(error).toBeNull();
    expect((await profileOf(id))?.role).toBe("customer");
    await admin.from("klaviyo_profile_outbox").delete().eq("customer_id", id);
  });
});

/**
 * GoTrue moves an identity onto the provider's new address on a later sign-in,
 * never the row. The OAuth callback moves the row after it, so the pending
 * sign-up goes on in one press.
 */
describe("sync_sign_up_row_email", () => {
  it("moves a row its address alone keeps from being clean onto its identity's address", async () => {
    // The fixture stays moved, so a rerun finds it already on the new
    // address; the move is then a no-op answering the same.
    const { data, error } = await admin.rpc("sync_sign_up_row_email", {
      p_user_id: TEST_IDS.GOOGLE_TO_SYNC,
    });

    expect(error).toBeNull();
    expect(syncedSignUpRowEmail.parse(data)).toBe("google-sync-new@test.local");
    expect(await authEmailOf(TEST_IDS.GOOGLE_TO_SYNC)).toEqual({
      email: "google-sync-new@test.local",
      is_clean: true,
      has_profile: false,
    });
  });

  it("answers a clean row with its own address, changing nothing", async () => {
    const { data } = await admin.rpc("sync_sign_up_row_email", {
      p_user_id: TEST_IDS.GOOGLE_LEFTOVER,
    });
    expect(data).toBe("google-customer@test.local");
  });

  it("raises unique_violation, changing nothing, when another user holds the address", async () => {
    const { error } = await admin.rpc("sync_sign_up_row_email", {
      p_user_id: TEST_IDS.GOOGLE_ADDRESS_TAKEN,
    });

    // 23505 = unique_violation, which the callback answers by deleting the row.
    expect(error?.code).toBe("23505");
    expect((await authEmailOf(TEST_IDS.GOOGLE_ADDRESS_TAKEN))?.email).toBe(
      "google-taken@test.local",
    );
  });

  it.each([
    ["a password sign-up", TEST_IDS.PROFILELESS],
    ["a Google identity beside a password", TEST_IDS.GOOGLE_WITH_PASSWORD],
    ["two provider identities", TEST_IDS.GOOGLE_TWO_IDENTITIES],
    ["an account", TEST_IDS.CUSTOMER],
    ["a row that does not exist", NO_SUCH_USER],
  ])("answers NULL for %s, changing nothing", async (_label, userId) => {
    const before = await authEmailOf(userId);

    const { data, error } = await admin.rpc("sync_sign_up_row_email", { p_user_id: userId });

    expect(error).toBeNull();
    expect(syncedSignUpRowEmail.parse(data)).toBeNull();
    expect(await authEmailOf(userId)).toEqual(before);
  });
});

/**
 * Deleting an auth row with no profile is one locked step: the row is locked,
 * the profile looked for under the lock, and the row deleted only when there
 * is none, so an account created on it meanwhile is never cascaded away.
 */
describe("deleting a leftover auth row", () => {
  async function exists(userId: string) {
    const { error } = await admin.auth.admin.getUserById(userId);
    return error === null;
  }

  describe("delete_leftover_auth_user, by address", () => {
    it("deletes the row with no profile behind an address, whatever its case, and answers its id", async () => {
      const { id, email } = await adminMadeUser("by-email");

      const { data, error } = await admin.rpc("delete_leftover_auth_user", {
        p_email: email.toUpperCase(),
      });

      expect(error).toBeNull();
      expect(deletedLeftoverAuthUser.parse(data)).toBe(id);
      expect(await exists(id)).toBe(false);
    });

    it("leaves a row that has a profile, answering NULL", async () => {
      const { data, error } = await admin.rpc("delete_leftover_auth_user", {
        p_email: TEST_CREDENTIALS.CUSTOMER.email,
      });

      expect(error).toBeNull();
      expect(deletedLeftoverAuthUser.parse(data)).toBeNull();
      expect(await exists(TEST_IDS.CUSTOMER)).toBe(true);
      expect(await profileOf(TEST_IDS.CUSTOMER)).not.toBeNull();
    });

    it("answers NULL for an address nobody holds", async () => {
      const { data, error } = await admin.rpc("delete_leftover_auth_user", {
        p_email: `nobody-${uniqueSuffix()}@test.local`,
      });

      expect(error).toBeNull();
      expect(deletedLeftoverAuthUser.parse(data)).toBeNull();
    });
  });

  describe("delete_leftover_auth_user_by_id", () => {
    it("deletes a row with no profile and answers its id", async () => {
      const { id } = await adminMadeUser("by-id");

      const { data, error } = await admin.rpc("delete_leftover_auth_user_by_id", {
        p_user_id: id,
      });

      expect(error).toBeNull();
      expect(deletedLeftoverAuthUser.parse(data)).toBe(id);
      expect(await exists(id)).toBe(false);
    });

    it("leaves a row that has a profile, answering NULL", async () => {
      const { data, error } = await admin.rpc("delete_leftover_auth_user_by_id", {
        p_user_id: TEST_IDS.CUSTOMER,
      });

      expect(error).toBeNull();
      expect(deletedLeftoverAuthUser.parse(data)).toBeNull();
      expect(await profileOf(TEST_IDS.CUSTOMER)).not.toBeNull();
    });

    it("answers NULL for a row that does not exist", async () => {
      const { data, error } = await admin.rpc("delete_leftover_auth_user_by_id", {
        p_user_id: NO_SUCH_USER,
      });

      expect(error).toBeNull();
      expect(deletedLeftoverAuthUser.parse(data)).toBeNull();
    });
  });
});

describe("closed to every browser role", () => {
  it("refuses the sync and both deletes to anon and to a signed-in parent", async () => {
    const anon = createAnonTestClient();
    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );

    for (const client of [anon, customer]) {
      const sync = await client.rpc("sync_sign_up_row_email", {
        p_user_id: TEST_IDS.GOOGLE_ADDRESS_TAKEN,
      });
      expect(sync.error?.code).toBe("42501");

      const byEmail = await client.rpc("delete_leftover_auth_user", {
        p_email: TEST_CREDENTIALS.PROFILELESS.email,
      });
      expect(byEmail.error?.code).toBe("42501");

      const byId = await client.rpc("delete_leftover_auth_user_by_id", {
        p_user_id: TEST_IDS.PROFILELESS,
      });
      expect(byId.error?.code).toBe("42501");
    }
  });
});
