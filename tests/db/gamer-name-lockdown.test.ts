import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  createAdminTestClient,
  createAuthenticatedClient,
  createTestAccount,
  uniqueSuffix,
} from "./helpers";

/**
 * A gamer's name is changed by their parent or by an admin, never from the
 * gamer's own session. The UPDATE grants on `first_name` and `last_name` are
 * shared by every role, so the refusal is a trigger on `profiles`, keyed on the
 * caller being the gamer whose row it is. Every writer it must leave alone is
 * pinned here beside the refusal: the parent's route (a service-role write),
 * an admin's own session, a gamer writing the rest of their own row — the
 * same name included — and every other role renaming themselves.
 *
 * The accounts are made for this file, so no other suite's seeded names move.
 */

/** PostgreSQL SQLSTATE for insufficient_privilege, which the trigger raises. */
const FORBIDDEN = "42501";

const PASSWORD = "testpassword123";

type Role = "gamer" | "customer" | "gedu" | "admin";

describe("a gamer's name is changed by their parent or an admin", () => {
  let admin: SupabaseClient<Database>;
  const accounts = new Map<Role, { id: string; session: SupabaseClient<Database> }>();

  /** The account this file made for the role. */
  function account(role: Role) {
    const made = accounts.get(role);
    if (!made) throw new Error(`no ${role} account was made`);
    return made;
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    const suffix = uniqueSuffix();
    for (const role of ["gamer", "customer", "gedu", "admin"] as const) {
      const email = `name-lockdown-${role}-${suffix}@test.local`;
      const id = await createTestAccount({
        role,
        email,
        firstName: "Before",
        lastName: "Rename",
      });
      accounts.set(role, { id, session: await createAuthenticatedClient(email, PASSWORD) });
    }
  });

  afterAll(async () => {
    const created = [...accounts.values()].map((made) => made.id);
    for (const id of created) {
      await admin.auth.admin.deleteUser(id);
    }
    // A parent's rename and deletion queue a Klaviyo sync; the test removes its own.
    await admin.from("klaviyo_profile_outbox").delete().in("customer_id", created);
  });

  /** The account's name as the database holds it, read past RLS. */
  async function nameOf(id: string) {
    const { data, error } = await admin
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", id)
      .single();
    expect(error).toBeNull();
    return data;
  }

  /** Puts the gamer's name back, so each case starts from the same row. */
  async function resetGamerName() {
    const { error } = await admin
      .from("profiles")
      .update({ first_name: "Before", last_name: "Rename" })
      .eq("id", account("gamer").id);
    expect(error).toBeNull();
  }

  it("refuses the gamer changing their own first name", async () => {
    const { error } = await account("gamer").session
      .from("profiles")
      .update({ first_name: "Renamed" })
      .eq("id", account("gamer").id);

    expect(error?.code).toBe(FORBIDDEN);
    expect(await nameOf(account("gamer").id)).toEqual({ first_name: "Before", last_name: "Rename" });
  });

  it("refuses the gamer changing their own last name", async () => {
    const { error } = await account("gamer").session
      .from("profiles")
      .update({ last_name: "Renamed" })
      .eq("id", account("gamer").id);

    expect(error?.code).toBe(FORBIDDEN);
    expect(await nameOf(account("gamer").id)).toEqual({ first_name: "Before", last_name: "Rename" });
  });

  it("refuses a change to one name sent beside the other unchanged", async () => {
    const { error } = await account("gamer").session
      .from("profiles")
      .update({ first_name: "Before", last_name: "Renamed" })
      .eq("id", account("gamer").id);

    expect(error?.code).toBe(FORBIDDEN);
    expect(await nameOf(account("gamer").id)).toEqual({ first_name: "Before", last_name: "Rename" });
  });

  it("lets the gamer rewrite the same name beside a column they do change", async () => {
    // A rewrite that changes nothing is not a rename: a settings page loaded
    // before the lock still sends the name beside the columns it changes.
    const { data, error } = await account("gamer").session
      .from("profiles")
      .update({ first_name: "Before", last_name: "Rename", spoken_languages: ["fi", "en"] })
      .eq("id", account("gamer").id)
      .select("spoken_languages")
      .single();

    expect(error).toBeNull();
    expect(data?.spoken_languages).toEqual(["fi", "en"]);
  });

  it("lets the gamer update the rest of their own row", async () => {
    const { data, error } = await account("gamer").session
      .from("profiles")
      .update({ locale: "fi" })
      .eq("id", account("gamer").id)
      .select("locale")
      .single();

    expect(error).toBeNull();
    expect(data?.locale).toBe("fi");
  });

  it("lets an admin's own session change a gamer's name", async () => {
    try {
      const { data, error } = await account("admin").session
        .from("profiles")
        .update({ first_name: "ByAdmin", last_name: "Changed" })
        .eq("id", account("gamer").id)
        .select("first_name, last_name")
        .single();

      expect(error).toBeNull();
      expect(data).toEqual({ first_name: "ByAdmin", last_name: "Changed" });
    } finally {
      await resetGamerName();
    }
  });

  it("lets a service-role write, the parent's route, change a gamer's name", async () => {
    try {
      const { data, error } = await admin
        .from("profiles")
        .update({ first_name: "ByParent", last_name: "Changed" })
        .eq("id", account("gamer").id)
        .select("first_name, last_name")
        .single();

      expect(error).toBeNull();
      expect(data).toEqual({ first_name: "ByParent", last_name: "Changed" });
    } finally {
      await resetGamerName();
    }
  });

  it.each(["customer", "gedu", "admin"] as const)(
    "lets a %s change their own name",
    async (role) => {
      const { data, error } = await account(role).session
        .from("profiles")
        .update({ first_name: "Renamed", last_name: "Self" })
        .eq("id", account(role).id)
        .select("first_name, last_name")
        .single();

      expect(error).toBeNull();
      expect(data).toEqual({ first_name: "Renamed", last_name: "Self" });
    },
  );
});
