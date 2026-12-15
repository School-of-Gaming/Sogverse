import { describe, it, expect, beforeAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { REGISTRATION_CONSENT_DOCUMENTS } from "@/lib/constants/consent-documents";
import {
  accessTokenFor,
  callRpcRaw,
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  dbInterval,
  patchRaw,
  uniqueSuffix,
} from "./helpers";
import { authUserHoldingEmail } from "@/lib/auth-rows.contracts";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";

/** A uuid no auth user can hold: its version nibble is 0. */
const NO_SUCH_USER = "ffffffff-ffff-0fff-8fff-ffffffffffff";

/**
 * A Sogverse account is created complete or not at all. Nothing makes a profile
 * from an auth user: `create_parent` writes a parent's profile, its
 * customer_profiles row, its terms and its Klaviyo filing in one transaction,
 * on an auth user the route has just created. An auth user without a profile
 * is not an account, and reaches nothing.
 */
describe("create_parent", () => {
  let admin: SupabaseClient<Database>;
  const createdUserIds: string[] = [];

  beforeAll(() => {
    admin = createAdminTestClient();
  });

  afterEach(async () => {
    for (const userId of createdUserIds.reverse()) {
      await admin.auth.admin.deleteUser(userId);
    }
    if (createdUserIds.length > 0) {
      await admin.from("klaviyo_profile_outbox").delete().in("customer_id", createdUserIds);
      // A binding outlives its parent by design, so the test removes its own.
      await admin.from("klaviyo_profile_links").delete().in("customer_id", createdUserIds);
    }
    createdUserIds.length = 0;
  });

  /** The auth user the register route creates first: no profile yet. */
  async function authUser(label: string): Promise<{ id: string; email: string }> {
    const { data, error } = await admin.auth.admin.createUser({
      email: `create-parent-${label}-${uniqueSuffix()}@test.local`,
      password: "testpassword123",
      email_confirm: true,
    });
    expect(error).toBeNull();
    createdUserIds.push(data.user!.id);
    return { id: data.user!.id, email: data.user!.email! };
  }

  function create(
    userId: string,
    extra: Partial<Database["public"]["Functions"]["create_parent"]["Args"]> = {},
  ) {
    return admin.rpc("create_parent", {
      p_user_id: userId,
      p_first_name: "Pia",
      p_last_name: "Parent",
      p_locale: "fi",
      ...extra,
    });
  }

  async function profileOf(userId: string) {
    const { data, error } = await admin
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .maybeSingle();
    expect(error).toBeNull();
    return data;
  }

  it("creates a complete parent: the profile, its customer row and the terms, in one call", async () => {
    const { id, email } = await authUser("complete");

    const result = await create(id, {
      // Whitespace of every kind at the edges, which the CHECKs refuse.
      p_first_name: "  Pia\t",
      p_last_name: " Parent​",
      p_phone: "358401234567",
      p_marketing_consent: true,
      p_consent_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS],
    });
    expect(result.error).toBeNull();

    const profile = await profileOf(id);
    expect(profile).toMatchObject({
      email,
      role: "customer",
      first_name: "Pia",
      last_name: "Parent",
      locale: "fi",
      phone: "358401234567",
      registration_marketing_consent: true,
    });

    const { data: customerRow } = await admin
      .from("customer_profiles")
      .select("user_id")
      .eq("user_id", id)
      .single();
    expect(customerRow).toEqual({ user_id: id });

    const { data: accepted } = await admin
      .from("account_consent_acceptances")
      .select("document_slug")
      .eq("customer_id", id);
    expect(accepted?.map((row) => row.document_slug).sort()).toEqual(
      [...REGISTRATION_CONSENT_DOCUMENTS].sort(),
    );
  });

  it("stores no phone for an empty one, and NULL for a marketing question never asked", async () => {
    const { id } = await authUser("bare");
    expect((await create(id, { p_phone: "" })).error).toBeNull();

    expect(await profileOf(id)).toMatchObject({
      phone: null,
      registration_marketing_consent: null,
      home_location_id: null,
      utm_source: null,
      signup_intent_kind: null,
      signup_intent_id: null,
    });
  });

  it("stores the attribution and the signup intent as given", async () => {
    const { id } = await authUser("utm");
    const intentId = "3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a";

    const { error } = await create(id, {
      p_utm_source: "Google",
      p_utm_medium: "cpc",
      p_utm_campaign: "lynx-summer-a",
      p_utm_content: "hero",
      p_utm_term: "roblox kerho",
      p_signup_intent_kind: "landing_page",
      p_signup_intent_id: intentId,
    });
    expect(error).toBeNull();

    expect(await profileOf(id)).toMatchObject({
      utm_source: "Google",
      utm_medium: "cpc",
      utm_campaign: "lynx-summer-a",
      utm_content: "hero",
      utm_term: "roblox kerho",
      signup_intent_kind: "landing_page",
      signup_intent_id: intentId,
    });
  });

  it("stores five '' for a consenting visitor who arrived with no tag", async () => {
    // The sign-up routes send all five under marketing consent, '' for each
    // part the visit did not carry: a tag was captured, with nothing on it.
    const { id } = await authUser("untagged");

    const { error } = await create(id, {
      p_utm_source: "",
      p_utm_medium: "",
      p_utm_campaign: "",
      p_utm_content: "",
      p_utm_term: "",
    });
    expect(error).toBeNull();

    expect(await profileOf(id)).toMatchObject({
      utm_source: "",
      utm_medium: "",
      utm_campaign: "",
      utm_content: "",
      utm_term: "",
    });
  });

  it("refuses part of a tag, never completing it, writing nothing", async () => {
    // Every caller sends all five parts or none, so a partial tag is a bug
    // to hear about. 23514 = check_violation (profiles_utm_whole_or_absent).
    const { id } = await authUser("partial-utm");

    const { error } = await create(id, { p_utm_campaign: "lynx-summer-a" });

    expect(error?.code).toBe("23514");
    expect(await profileOf(id)).toBeNull();
  });

  it("refuses a malformed attribution loudly, writing nothing", async () => {
    // The sign-up route sanitises; the CHECKs are the backstop, and a value
    // reaching them is a bug to hear about rather than one to store as ''.
    const { id } = await authUser("bad-utm");

    const { error } = await create(id, {
      p_utm_source: "",
      p_utm_medium: "",
      p_utm_campaign: "=SUM(A1)",
      p_utm_content: "",
      p_utm_term: "",
    });

    // 23514 = check_violation.
    expect(error?.code).toBe("23514");
    expect(await profileOf(id)).toBeNull();
  });

  it("refuses half a signup intent", async () => {
    const { id } = await authUser("half-intent");
    const { error } = await create(id, { p_signup_intent_kind: "product" });
    expect(error?.code).toBe("23514");
    expect(await profileOf(id)).toBeNull();
  });

  it("stores a home location that is a row, and NULL for one that is not", async () => {
    const known = await authUser("home-known");
    expect(
      (await create(known.id, { p_home_location_id: TEST_IDS.LOCATION_MUNICIPALITY })).error,
    ).toBeNull();
    expect((await profileOf(known.id))?.home_location_id).toBe(TEST_IDS.LOCATION_MUNICIPALITY);

    // A stale pick costs the parent nothing but the pick.
    const unknown = await authUser("home-unknown");
    expect((await create(unknown.id, { p_home_location_id: NO_SUCH_USER })).error).toBeNull();
    expect((await profileOf(unknown.id))?.home_location_id).toBeNull();
  });

  it.each([
    ["padded", " sv "],
    ["blank", "   "],
    ["uppercase", "FI"],
    ["underscored", "en_GB"],
    ["a language name", "english"],
  ])("refuses a %s locale, writing nothing", async (_label, locale) => {
    const { id } = await authUser("locale");

    const { error } = await create(id, { p_locale: locale });

    // 22023 = invalid_parameter_value.
    expect(error?.code).toBe("22023");
    expect(await profileOf(id)).toBeNull();
  });

  it("refuses an auth user that does not exist", async () => {
    const { error } = await create(NO_SUCH_USER);
    // P0002 = no_data_found.
    expect(error?.code).toBe("P0002");
  });

  it("refuses a second creation on the same account, on the primary key", async () => {
    const { id } = await authUser("twice");
    expect((await create(id)).error).toBeNull();

    const { error } = await create(id, { p_first_name: "Other" });

    // 23505 = unique_violation, which the routes answer with 409.
    expect(error?.code).toBe("23505");
    expect((await profileOf(id))?.first_name).toBe("Pia");
  });

  it("refuses an account that already has a profile of another role", async () => {
    const { error } = await create(TEST_IDS.GEDU);
    expect(error?.code).toBe("23505");
    expect((await profileOf(TEST_IDS.GEDU))?.role).toBe("gedu");
  });

  describe("the verified address", () => {
    it("is not stamped for an account whose only identity is its email", async () => {
      // The Admin API's user carries an email identity, which proves nothing
      // about the address: confirmations are off, so anyone can open one.
      const { id } = await authUser("email-identity");
      expect((await create(id)).error).toBeNull();
      expect((await profileOf(id))?.email_verified_at).toBeNull();
    });

    it("is stamped when another provider's identity reports the same address verified", async () => {
      // seed.sql's leftover Google sign-in: a Google identity reporting its
      // address verified, and no profile. The Admin API cannot make one.
      try {
        const { result, notBefore, notAfter } = await dbInterval(async () =>
          create(TEST_IDS.GOOGLE_LEFTOVER),
        );
        expect(result.error).toBeNull();

        const profile = await profileOf(TEST_IDS.GOOGLE_LEFTOVER);
        expect(profile?.email).toBe("google-customer@test.local");
        const verifiedAt = new Date(profile!.email_verified_at!).getTime();
        expect(verifiedAt).toBeGreaterThanOrEqual(notBefore.getTime());
        expect(verifiedAt).toBeLessThanOrEqual(notAfter.getTime());
      } finally {
        // Back to a leftover: the auth user is seed.sql's and stays.
        await admin.from("profiles").delete().eq("id", TEST_IDS.GOOGLE_LEFTOVER);
        await admin
          .from("klaviyo_profile_outbox")
          .delete()
          .eq("customer_id", TEST_IDS.GOOGLE_LEFTOVER);
      }
    });
  });

  describe("Klaviyo", () => {
    async function outboxRows(userId: string) {
      const { data, error } = await admin
        .from("klaviyo_profile_outbox")
        .select("customer_id")
        .eq("customer_id", userId);
      expect(error).toBeNull();
      return data;
    }

    async function openings(userId: string) {
      const { data, error } = await admin
        .from("klaviyo_event_outbox")
        .select("kind")
        .eq("customer_id", userId)
        .eq("kind", "account_created");
      expect(error).toBeNull();
      return data;
    }

    it("files the parent once and their account opening once, claimable once the profile sync binds them", async () => {
      const { id } = await authUser("klaviyo");
      expect(
        (await create(id, { p_consent_document_slugs: [...REGISTRATION_CONSENT_DOCUMENTS] })).error,
      ).toBeNull();

      expect(await outboxRows(id)).toHaveLength(1);
      expect(await openings(id)).toHaveLength(1);

      const claim = () =>
        admin.rpc("claim_klaviyo_event_jobs", { p_limit: 10, p_customer_ids: [id] });
      // Filed and not yet bound: the opening waits for the profile sync.
      expect((await claim()).data).toEqual([]);

      // The profile sync binds them — nothing refuses a parent created
      // complete — and finishes their row.
      const bound = await admin.rpc("bind_klaviyo_profile", {
        p_customer_id: id,
        p_klaviyo_profile_id: `klaviyo-${uniqueSuffix()}`,
      });
      expect(bound.error).toBeNull();
      await admin.from("klaviyo_profile_outbox").delete().eq("customer_id", id);

      const claimed = await claim();
      expect(claimed.error).toBeNull();
      expect(claimed.data).toEqual([
        expect.objectContaining({ kind: "account_created", customer_id: id }),
      ]);
    });

    it("files a parent created without terms, with no account opening", async () => {
      // An account adopted from outside the sign-up forms accepted nothing,
      // and is a parent Klaviyo hears about all the same.
      const { id } = await authUser("no-terms");
      expect((await create(id, { p_consent_document_slugs: [] })).error).toBeNull();

      expect(await outboxRows(id)).toHaveLength(1);
      expect(await openings(id)).toEqual([]);
      const { data: accepted } = await admin
        .from("account_consent_acceptances")
        .select("document_slug")
        .eq("customer_id", id);
      expect(accepted).toEqual([]);
    });
  });
});

/**
 * The reads a sign-up makes of the auth row it is about to build an account
 * on. Both are service-role only, because auth.users is no API role's to read.
 */
describe("the auth row a sign-up builds on", () => {
  let admin: SupabaseClient<Database>;

  beforeAll(() => {
    admin = createAdminTestClient();
  });

  describe("auth_user_sign_up_state", () => {
    it("calls a leftover Google sign-in clean: no password, one Google identity on its address, no profile", async () => {
      const { data, error } = await admin.rpc("auth_user_sign_up_state", {
        p_user_id: TEST_IDS.GOOGLE_LEFTOVER,
      });
      expect(error).toBeNull();
      expect(data).toEqual([
        { email: "google-customer@test.local", is_clean: true, has_profile: false },
      ]);
    });

    it.each([
      ["a password sign-up", TEST_IDS.PROFILELESS, TEST_CREDENTIALS.PROFILELESS.email],
      ["a Google identity beside a password", TEST_IDS.GOOGLE_WITH_PASSWORD, "google-password@test.local"],
      ["two provider identities", TEST_IDS.GOOGLE_TWO_IDENTITIES, "google-two@test.local"],
      ["an identity reporting another address", TEST_IDS.GOOGLE_STALE_ADDRESS, "google-stale-old@test.local"],
    ])("calls %s with no profile not clean", async (_label, userId, email) => {
      const { data } = await admin.rpc("auth_user_sign_up_state", { p_user_id: userId });
      expect(data).toEqual([{ email, is_clean: false, has_profile: false }]);
    });

    it("says an account has its profile", async () => {
      const { data } = await admin.rpc("auth_user_sign_up_state", {
        p_user_id: TEST_IDS.CUSTOMER,
      });
      expect(data).toEqual([expect.objectContaining({ has_profile: true, is_clean: false })]);
    });

    it("answers no row for an auth user that does not exist", async () => {
      const { data, error } = await admin.rpc("auth_user_sign_up_state", {
        p_user_id: NO_SUCH_USER,
      });
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });
  });

  describe("leftover_auth_user_for_email", () => {
    it("finds the auth user with no profile behind an address, whatever its case", async () => {
      const { data, error } = await admin.rpc("leftover_auth_user_for_email", {
        p_email: TEST_CREDENTIALS.PROFILELESS.email.toUpperCase(),
      });
      expect(error).toBeNull();
      expect(data).toBe(TEST_IDS.PROFILELESS);
    });

    it("answers NULL for an address that belongs to an account", async () => {
      const { data, error } = await admin.rpc("leftover_auth_user_for_email", {
        p_email: TEST_CREDENTIALS.CUSTOMER.email,
      });
      expect(error).toBeNull();
      expect(data).toBeNull();
    });

    it("answers NULL for an address nobody holds", async () => {
      const { data } = await admin.rpc("leftover_auth_user_for_email", {
        p_email: `nobody-${uniqueSuffix()}@test.local`,
      });
      expect(data).toBeNull();
    });
  });

  describe("auth_user_for_email", () => {
    it("finds the auth user behind an address that belongs to an account, whatever its case", async () => {
      const { data, error } = await admin.rpc("auth_user_for_email", {
        p_email: TEST_CREDENTIALS.CUSTOMER.email.toUpperCase(),
      });
      expect(error).toBeNull();
      expect(authUserHoldingEmail.parse(data)).toBe(TEST_IDS.CUSTOMER);
    });

    it.each([
      ["a password sign-up", TEST_IDS.PROFILELESS, TEST_CREDENTIALS.PROFILELESS.email],
      ["a Google-only sign-in", TEST_IDS.GOOGLE_LEFTOVER, "google-customer@test.local"],
    ])("finds %s with no profile", async (_label, userId, email) => {
      const { data, error } = await admin.rpc("auth_user_for_email", { p_email: email });
      expect(error).toBeNull();
      expect(authUserHoldingEmail.parse(data)).toBe(userId);
    });

    it("answers NULL for an address nobody holds", async () => {
      const { data, error } = await admin.rpc("auth_user_for_email", {
        p_email: `nobody-${uniqueSuffix()}@test.local`,
      });
      expect(error).toBeNull();
      expect(authUserHoldingEmail.parse(data)).toBeNull();
    });
  });

  it("is closed to every browser role", async () => {
    const anon = createAnonTestClient();
    const state = await anon.rpc("auth_user_sign_up_state", { p_user_id: TEST_IDS.CUSTOMER });
    expect(state.error?.code).toBe("42501");

    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    const leftover = await customer.rpc("leftover_auth_user_for_email", {
      p_email: TEST_CREDENTIALS.PROFILELESS.email,
    });
    expect(leftover.error?.code).toBe("42501");

    const holder = await customer.rpc("auth_user_for_email", {
      p_email: TEST_CREDENTIALS.CUSTOMER.email,
    });
    expect(holder.error?.code).toBe("42501");
    const anonHolder = await anon.rpc("auth_user_for_email", {
      p_email: TEST_CREDENTIALS.CUSTOMER.email,
    });
    expect(anonHolder.error?.code).toBe("42501");

    const created = await customer.rpc("create_parent", {
      p_user_id: TEST_IDS.PROFILELESS,
      p_first_name: "Self",
      p_last_name: "Made",
      p_locale: "en",
    });
    expect(created.error?.code).toBe("42501");
  });
});

/**
 * The hole this closes: the public key lets anyone call GoTrue's sign-up
 * directly, and that used to yield a session on a registered customer that had
 * accepted nothing. Now it yields an auth user with no profile, which every
 * role gate refuses.
 */
describe("a direct GoTrue sign-up", () => {
  let admin: SupabaseClient<Database>;
  let userId: string | null = null;

  beforeAll(() => {
    admin = createAdminTestClient();
  });

  afterEach(async () => {
    if (userId) await admin.auth.admin.deleteUser(userId);
    userId = null;
  });

  it("creates no profile, and its session is refused by the role gates", async () => {
    const email = `direct-signup-${uniqueSuffix()}@test.local`;
    const anon = createAnonTestClient();
    const { data, error } = await anon.auth.signUp({
      email,
      password: "testpassword123",
      options: { data: { first_name: "Direct", last_name: "Signup", locale: "en" } },
    });
    expect(error).toBeNull();
    userId = data.user?.id ?? null;
    expect(userId).not.toBeNull();
    // Confirmations are off, so the sign-up hands back a session.
    const token = data.session?.access_token ?? "";
    expect(token).not.toBe("");

    const { data: profile } = await admin
      .from("profiles")
      .select("id")
      .eq("id", userId!)
      .maybeSingle();
    expect(profile).toBeNull();

    // An admin-gated and a customer-gated function: the caller holds no role,
    // so both refuse it at the guard.
    const adminGated = await callRpcRaw(token, "set_gedu_certified", {
      p_gedu_id: null,
      p_certified: null,
    });
    expect(adminGated.code).toBe("42501");

    const customerGated = await callRpcRaw(token, "set_gamer_photo_consent", {
      p_gamer_id: null,
      p_consent_type: null,
      p_granted: null,
      p_source: null,
    });
    expect(customerGated.code).toBe("42501");
  });
});

/**
 * The guarantees of the profiles columns a parent's creation writes once. None
 * of them carries an UPDATE grant for a browser role, and their CHECKs hold
 * every writer, the service role included.
 */
describe("the profiles columns written at creation", () => {
  let admin: SupabaseClient<Database>;
  let customerClient: SupabaseClient<Database>;
  let customerToken: string;

  beforeAll(async () => {
    admin = createAdminTestClient();
    customerClient = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    customerToken = await accessTokenFor(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
  });

  /** A whole tag whose only part is the campaign. */
  const TAG = {
    utm_source: "",
    utm_medium: "",
    utm_campaign: "lynx-summer-a",
    utm_content: "",
    utm_term: "",
  };
  const NO_TAG = {
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_content: null,
    utm_term: null,
  };

  afterEach(async () => {
    await admin.from("profiles").update(NO_TAG).eq("id", TEST_IDS.CUSTOMER);
  });

  async function storedOf(userId: string) {
    const { data, error } = await admin
      .from("profiles")
      .select(
        "utm_source,utm_medium,utm_campaign,utm_content,utm_term,locale,signup_intent_kind",
      )
      .eq("id", userId)
      .single();
    expect(error).toBeNull();
    return data!;
  }

  // 42501 = insufficient_privilege. The absence of a column grant fails the
  // statement outright rather than scoping it.
  it("a parent cannot set their own attribution, on any of the five", async () => {
    // Written out rather than looped: a computed key widens the update payload
    // to `Record<string, string>`, which the generated client rejects.
    const source = await customerClient
      .from("profiles")
      .update({ utm_source: "self-awarded" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(source.error?.code).toBe("42501");

    const medium = await customerClient
      .from("profiles")
      .update({ utm_medium: "self-awarded" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(medium.error?.code).toBe("42501");

    const campaign = await customerClient
      .from("profiles")
      .update({ utm_campaign: "self-awarded" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(campaign.error?.code).toBe("42501");

    const content = await customerClient
      .from("profiles")
      .update({ utm_content: "self-awarded" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(content.error?.code).toBe("42501");

    const term = await customerClient
      .from("profiles")
      .update({ utm_term: "self-awarded" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(term.error?.code).toBe("42501");

    expect(await storedOf(TEST_IDS.CUSTOMER)).toMatchObject(NO_TAG);
  });

  it("a parent can read their attribution but not clear it", async () => {
    await admin.from("profiles").update(TAG).eq("id", TEST_IDS.CUSTOMER);

    const { data, error: readError } = await customerClient
      .from("profiles")
      .select("utm_source,utm_medium,utm_campaign,utm_content,utm_term")
      .eq("id", TEST_IDS.CUSTOMER)
      .single();
    expect(readError).toBeNull();
    expect(data).toEqual(TAG);

    const { error } = await customerClient
      .from("profiles")
      .update(NO_TAG)
      .eq("id", TEST_IDS.CUSTOMER);
    expect(error?.code).toBe("42501");
    expect(await storedOf(TEST_IDS.CUSTOMER)).toMatchObject(TAG);
  });

  it("holds the five together: whole or absent, never part of a tag", async () => {
    // 23514 = check_violation. A service-role write is the only one that can
    // reach the columns, and profiles_utm_whole_or_absent refuses it a part.
    const partial = await admin
      .from("profiles")
      .update({ utm_campaign: "lynx-summer-a" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(partial.error?.code).toBe("23514");

    await admin.from("profiles").update(TAG).eq("id", TEST_IDS.CUSTOMER);
    const cleared = await admin
      .from("profiles")
      .update({ utm_term: null })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(cleared.error?.code).toBe("23514");
    expect(await storedOf(TEST_IDS.CUSTOMER)).toMatchObject(TAG);

    // Five '' is a tag: captured, with no part on the link.
    const untagged = await admin
      .from("profiles")
      .update({ ...TAG, utm_campaign: "" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(untagged.error).toBeNull();
  });

  it("the attribution CHECKs hold a service-role write", async () => {
    // 23514 = check_violation: a formula lead, one hiding behind a space, a
    // control character, an over-length value, and a part of nothing but
    // spaces, which is not '' in disguise. Each write is a whole tag, so the
    // format CHECK is what refuses it.
    for (const value of [
      "=SUM(A1)",
      " =SUM(A1)",
      "lynx" + String.fromCharCode(10) + "summer",
      "a".repeat(201),
      "   ",
    ]) {
      const { error } = await admin
        .from("profiles")
        .update({ ...TAG, utm_campaign: value })
        .eq("id", TEST_IDS.CUSTOMER);
      expect(error?.code).toBe("23514");
    }
    expect(await storedOf(TEST_IDS.CUSTOMER)).toMatchObject(NO_TAG);
  });

  it("refuses an owner's write of a malformed or NULL locale", async () => {
    const before = (await storedOf(TEST_IDS.CUSTOMER)).locale;

    const { error } = await customerClient
      .from("profiles")
      .update({ locale: "EN-gb" })
      .eq("id", TEST_IDS.CUSTOMER);
    // 23514: the grant lets the owner write the column, and the CHECK holds
    // the value to a code's shape.
    expect(error?.code).toBe("23514");

    // The generated type admits no NULL, so the request is built by hand: the
    // column grant makes it a path a real caller has. 23502 = not_null_violation.
    const nulled = await patchRaw(customerToken, `profiles?id=eq.${TEST_IDS.CUSTOMER}`, {
      locale: null,
    });
    expect(nulled.code).toBe("23502");

    expect((await storedOf(TEST_IDS.CUSTOMER)).locale).toBe(before);
  });

  it("the signup intent cannot be written by the parent it describes", async () => {
    const { error } = await customerClient
      .from("profiles")
      .update({
        signup_intent_kind: "landing_page",
        signup_intent_id: "3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a",
      })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(error?.code).toBe("42501");
    expect((await storedOf(TEST_IDS.CUSTOMER)).signup_intent_kind).toBeNull();
  });
});
