import { describe, it, expect, beforeAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createTestAccount } from "./helpers";

/**
 * Tests for the create_gamer() RPC — the atomic
 * create + link that the gamer-creation route calls after creating the auth
 * user. Four properties matter: it refuses a family that has no parent PIN, it
 * refuses a creation the parent has not attached their guardian declaration to,
 * it creates the gamer correctly, and it does all of it as ONE transaction, so
 * a mid-flight failure leaves nothing behind but the auth user.
 *
 * Every call in this file therefore carries `p_guardian_attested: true`,
 * including the PIN refusal — which is the point there: the PIN guard is what
 * must answer, and a call that was also missing the declaration would not prove
 * which of the two refused it.
 *
 * Every parent in this file is created WITH a PIN, because a parent
 * without one cannot acquire a gamer at all — the gate on leaving a
 * gamer session is that PIN, so the invariant is established at the only moment
 * it is cheap to establish. `createParentUser` is what makes that explicit;
 * `createGamerAuthUser` makes the auth user a gamer is about to be created on,
 * which has no profile until create_gamer writes one.
 */
describe("create_gamer() atomic creation", () => {
  let admin: SupabaseClient<Database>;
  const createdUserIds: string[] = [];

  beforeAll(() => {
    admin = createAdminTestClient();
  });

  afterEach(async () => {
    for (const userId of createdUserIds.reverse()) {
      // The acceptance cascades from gamer_profiles, but `accepted_by` names the
      // parent and deliberately does NOT cascade — a profile that made a legal
      // record cannot be hard-deleted while the record stands. Clearing both
      // ends explicitly keeps teardown independent of the order ids were pushed
      // in, which is otherwise a trap the next case to be added would fall into.
      await admin.from("gamer_consent_acceptances").delete().eq("gamer_id", userId);
      await admin.from("gamer_consent_acceptances").delete().eq("accepted_by", userId);
      await admin.from("parent_gamer").delete().eq("gamer_id", userId);
      await admin.from("parent_gamer").delete().eq("parent_id", userId);
      await admin.from("gamer_profiles").delete().eq("user_id", userId);
      await admin.from("customer_profiles").delete().eq("user_id", userId);
      await admin.from("profiles").delete().eq("id", userId);
      await admin.auth.admin.deleteUser(userId);
    }
    createdUserIds.length = 0;
  });

  /**
   * The auth user the route creates before calling create_gamer: no profile
   * of any role, which is exactly the state create_gamer is handed.
   */
  async function createGamerAuthUser(email: string) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: "testpassword123",
      email_confirm: true,
    });
    expect(error).toBeNull();
    createdUserIds.push(data.user!.id);
    return data.user!;
  }

  /** A parent account without a PIN. */
  async function createCustomerUser(email: string) {
    const id = await createTestAccount({ role: "customer", email, lastName: "User" });
    createdUserIds.push(id);
    return { id };
  }

  /**
   * A parent, plus the PIN create_gamer requires of them. Set through the
   * service-role RPC rather than by writing `pin_hash` directly, so the
   * fixture stores a real bcrypt hash the way production does.
   */
  async function createParentUser(email: string) {
    const parent = await createCustomerUser(email);
    const { error } = await admin.rpc("set_pin_for_user", {
      p_user_id: parent.id,
      p_pin: "1234",
    });
    expect(error).toBeNull();
    return parent;
  }

  /** The candidate's profile, or null when it has none. */
  async function profileOf(userId: string) {
    const { data, error } = await admin
      .from("profiles")
      .select("role, first_name")
      .eq("id", userId)
      .maybeSingle();
    expect(error).toBeNull();
    return data;
  }

  it("refuses a parent who has no PIN, with the SQLSTATE the route matches", async () => {
    // The invariant: no gamer may exist in a family with no parent PIN, because
    // the gate on leaving a gamer session IS that PIN. P0025 rather than a bare
    // raise because the route answers this one failure with a specific ask —
    // set a PIN first — instead of the generic apology every other raise gets.
    const parent = await createCustomerUser("cg-nopin-parent@test.local");
    const gamer = await createGamerAuthUser("cg-nopin-child@test.local");

    const { error } = await admin.rpc("create_gamer", {
      p_gamer_id: gamer.id,
      p_parent_id: parent.id,
      p_guardian_attested: true,
      p_first_name: "Unmade",
      p_last_name: "Parentson",
      p_birth_year: 2015,
      p_birth_month: 6,
    });

    expect(error?.code).toBe("P0025");
    expect(error?.message).toContain("PIN_REQUIRED");

    // The guard is the FIRST statement, so nothing was written: the candidate
    // still has no profile.
    expect(await profileOf(gamer.id)).toBeNull();

    const { data: link } = await admin
      .from("parent_gamer")
      .select("gamer_id")
      .eq("gamer_id", gamer.id)
      .maybeSingle();
    expect(link).toBeNull();
  });

  it.each<[string, boolean | undefined]>([
    ["omitted", undefined],
    ["false", false],
  ])(
    "refuses a creation whose guardian declaration is %s, writing nothing",
    async (_label, attested) => {
      // The declaration is what makes the child's account lawful to create at
      // all, so its absence is refused before anything is written. Omitted
      // exercises the parameter's own default, which is the fail-closed one: a
      // caller that has not been taught about the declaration is refused rather
      // than admitted. The guard is written `is not true` rather than `= false`,
      // so a NULL is refused by the same branch — it is not a case here because
      // the generated Args type has no NULL for a defaulted parameter, and
      // asserting one past the compiler would be testing a call no caller can
      // make.
      const parent = await createParentUser(
        `cg-att-parent-${String(attested)}@test.local`,
      );
      const gamer = await createGamerAuthUser(
        `cg-att-child-${String(attested)}@test.local`,
      );

      const { error } = await admin.rpc("create_gamer", {
        p_gamer_id: gamer.id,
        p_parent_id: parent.id,
        p_first_name: "Undeclared",
        p_last_name: "Parentson",
        p_birth_year: 2015,
        p_birth_month: 6,
        ...(attested === undefined ? {} : { p_guardian_attested: attested }),
      });

      expect(error).not.toBeNull();
      expect(error?.message).toContain("guardian declaration");

      // The refusal is before anything is written, so the candidate still has
      // no profile and no link.
      expect(await profileOf(gamer.id)).toBeNull();

      const { data: link } = await admin
        .from("parent_gamer")
        .select("gamer_id")
        .eq("gamer_id", gamer.id)
        .maybeSingle();
      expect(link).toBeNull();
    },
  );

  it("records the declaration against the document's current version", async () => {
    // One row per child, stamped with the version that is current at the moment
    // of creation and with the adult who made the statement. The version is
    // resolved inside the function — greatest created_at, version DESC to break
    // a tie — so this asserts against the same derivation rather than against a
    // literal that would have to be edited every time the wording changes.
    const parent = await createParentUser("cg-decl-parent@test.local");
    const gamer = await createGamerAuthUser("cg-decl-child@test.local");

    const { error } = await admin.rpc("create_gamer", {
      p_gamer_id: gamer.id,
      p_parent_id: parent.id,
      p_guardian_attested: true,
      p_first_name: "Declared",
      p_last_name: "Parentson",
      p_birth_year: 2015,
      p_birth_month: 6,
    });
    expect(error).toBeNull();

    const { data: current } = await admin
      .from("consent_document_versions")
      .select("version")
      .eq("document_slug", "guardian-declaration")
      .order("created_at", { ascending: false })
      .order("version", { ascending: false })
      .limit(1)
      .single();

    const { data: rows } = await admin
      .from("gamer_consent_acceptances")
      .select("document_slug, document_version, accepted_by")
      .eq("gamer_id", gamer.id);

    expect(rows).toHaveLength(1);
    expect(rows?.[0]).toMatchObject({
      document_slug: "guardian-declaration",
      document_version: current?.version,
      accepted_by: parent.id,
    });
  });

  it("stores the sign-in mode, defaulting to switch-only", async () => {
    const parent = await createParentUser("cg-mode-parent@test.local");
    const byDefault = await createGamerAuthUser("cg-mode-default@test.local");
    const byEmail = await createGamerAuthUser("cg-mode-email@test.local");

    // Omitted entirely — the argument defaults to `parent`, which is the
    // switch-only shape every gamer had before the modes existed.
    const { error: defaultError } = await admin.rpc("create_gamer", {
      p_gamer_id: byDefault.id,
      p_parent_id: parent.id,
      p_guardian_attested: true,
      p_first_name: "Switched",
      p_last_name: "Parentson",
      p_birth_year: 2015,
      p_birth_month: 6,
    });
    expect(defaultError).toBeNull();

    const { error: emailError } = await admin.rpc("create_gamer", {
      p_gamer_id: byEmail.id,
      p_parent_id: parent.id,
      p_guardian_attested: true,
      p_first_name: "Mailed",
      p_last_name: "Parentson",
      p_birth_year: 2015,
      p_birth_month: 6,
      p_sign_in: "email",
    });
    expect(emailError).toBeNull();

    const { data: rows } = await admin
      .from("gamer_profiles")
      .select("user_id, sign_in")
      .in("user_id", [byDefault.id, byEmail.id]);

    const modes = Object.fromEntries(
      (rows ?? []).map((row) => [row.user_id, row.sign_in]),
    );
    expect(modes[byDefault.id]).toBe("parent");
    expect(modes[byEmail.id]).toBe("email");
  });

  it("starts the gamer in the parent's locale", async () => {
    // The parent sets the account up, so the child's welcome mail and first
    // sign-in read the way the parent uses the site.
    const parent = await createParentUser("cg-locale-parent@test.local");
    const gamer = await createGamerAuthUser("cg-locale-child@test.local");

    const { error: localeError } = await admin
      .from("profiles")
      .update({ locale: "fr" })
      .eq("id", parent.id);
    expect(localeError).toBeNull();

    const { error } = await admin.rpc("create_gamer", {
      p_gamer_id: gamer.id,
      p_parent_id: parent.id,
      p_guardian_attested: true,
      p_first_name: "Aino",
      p_last_name: "Parentson",
      p_birth_year: 2015,
      p_birth_month: 6,
    });
    expect(error).toBeNull();

    const { data: profile } = await admin
      .from("profiles")
      .select("locale")
      .eq("id", gamer.id)
      .single();
    expect(profile?.locale).toBe("fr");
  });

  it("creates the gamer's profile on its auth user's address, and links the parent", async () => {
    const parent = await createParentUser("cg-parent@test.local");
    const gamer = await createGamerAuthUser("cg-child@test.local");

    const { error } = await admin.rpc("create_gamer", {
      p_gamer_id: gamer.id,
      p_parent_id: parent.id,
      p_guardian_attested: true,
      p_first_name: "Lily",
      p_last_name: "Parentson",
      p_birth_year: 2015,
      p_birth_month: 6,
      p_gender: "girl",
    });
    expect(error).toBeNull();

    const { data: profile } = await admin
      .from("profiles")
      .select("role, first_name, last_name, email")
      .eq("id", gamer.id)
      .single();
    expect(profile).toMatchObject({
      role: "gamer",
      first_name: "Lily",
      last_name: "Parentson",
      email: gamer.email,
    });

    // A gamer row and no customer one.
    const { data: customerRow } = await admin
      .from("customer_profiles")
      .select("user_id")
      .eq("user_id", gamer.id)
      .maybeSingle();
    expect(customerRow).toBeNull();

    const { data: gamerRow } = await admin
      .from("gamer_profiles")
      .select("birth_year, birth_month, gender")
      .eq("user_id", gamer.id)
      .single();
    expect(gamerRow).toMatchObject({
      birth_year: 2015,
      birth_month: 6,
      gender: "girl",
    });

    const { data: link } = await admin
      .from("parent_gamer")
      .select("parent_id, gamer_id")
      .eq("gamer_id", gamer.id)
      .single();
    expect(link).toMatchObject({ parent_id: parent.id, gamer_id: gamer.id });
  });

  it("rolls back the entire creation when a later statement fails", async () => {
    const gamer = await createGamerAuthUser("cg-rb-child@test.local");

    // A PIN-carrying account that is NOT a customer. It has to be built rather
    // than taken from the seed: the seeded gedu would now be refused by the PIN
    // guard on the FIRST statement (no customer_profiles row, so no pin_hash),
    // which is a refusal before anything is written and therefore proves
    // nothing about rollback. This account passes that guard and then trips
    // validate_parent_gamer_on_insert at the RPC's *last* statement — after the
    // profile, the gamer row and the declaration were written. That is the
    // mid-flight failure this case is about.
    const impostor = await createParentUser("cg-rb-parent@test.local");
    await admin.from("profiles").update({ role: "gedu" }).eq("id", impostor.id);

    const { error } = await admin.rpc("create_gamer", {
      p_gamer_id: gamer.id,
      p_parent_id: impostor.id,
      p_guardian_attested: true,
      p_first_name: "Doomed",
      p_last_name: "Parentson",
      p_birth_year: 2016,
      p_birth_month: 3,
    });

    expect(error?.message).toContain("Parent must be a customer account");

    // Nothing from the aborted transaction persisted: no profile, and no
    // gamer, declaration or link rows.
    expect(await profileOf(gamer.id)).toBeNull();

    const { data: gamerRow } = await admin
      .from("gamer_profiles")
      .select("user_id")
      .eq("user_id", gamer.id)
      .maybeSingle();
    expect(gamerRow).toBeNull();

    // The declaration is the statement immediately before the one that failed,
    // so its absence is what proves the abort rolled back real work.
    const { data: acceptance } = await admin
      .from("gamer_consent_acceptances")
      .select("gamer_id")
      .eq("gamer_id", gamer.id)
      .maybeSingle();
    expect(acceptance).toBeNull();

    const { data: link } = await admin
      .from("parent_gamer")
      .select("gamer_id")
      .eq("gamer_id", gamer.id)
      .maybeSingle();
    expect(link).toBeNull();
  });

  it("refuses a second creation on the same auth user, on the primary key", async () => {
    const parent = await createParentUser("cg-guard-parent@test.local");
    const gamer = await createGamerAuthUser("cg-guard-child@test.local");

    // The first call creates the gamer.
    const { error: firstError } = await admin.rpc("create_gamer", {
      p_gamer_id: gamer.id,
      p_parent_id: parent.id,
      p_guardian_attested: true,
      p_first_name: "Once",
      p_last_name: "Parentson",
      p_birth_year: 2015,
      p_birth_month: 9,
    });
    expect(firstError).toBeNull();

    // The second targets the same id, whose profile now exists, so the insert
    // fails on the primary key rather than overwriting the account.
    const { error: secondError } = await admin.rpc("create_gamer", {
      p_gamer_id: gamer.id,
      p_parent_id: parent.id,
      p_guardian_attested: true,
      p_first_name: "Twice",
      p_last_name: "Parentson",
      p_birth_year: 2015,
      p_birth_month: 9,
    });
    expect(secondError?.code).toBe("23505");

    // The first creation is untouched: name from the first call, single link.
    expect(await profileOf(gamer.id)).toEqual({ role: "gamer", first_name: "Once" });

    const { data: links } = await admin
      .from("parent_gamer")
      .select("gamer_id")
      .eq("gamer_id", gamer.id);
    expect(links).toHaveLength(1);
  });
});
