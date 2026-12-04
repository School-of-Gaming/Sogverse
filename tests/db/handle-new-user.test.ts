import { describe, it, expect, beforeAll, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  accessTokenFor,
  createAdminTestClient,
  createAuthenticatedClient,
  dbInterval,
  patchRaw,
  uniqueSuffix,
} from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";

/**
 * Tests for the handle_new_user() trigger — verifies that the trigger
 * ALWAYS assigns customer role regardless of metadata or email domain.
 * All other roles are promoted by server-side API routes after creation.
 */
describe("handle_new_user() role assignment", () => {
  let admin: SupabaseClient<Database>;
  const createdUserIds: string[] = [];

  beforeAll(() => {
    admin = createAdminTestClient();
  });

  afterEach(async () => {
    // Clean up any users created during tests (reverse order)
    for (const userId of createdUserIds.reverse()) {
      await admin.from("gamer_profiles").delete().eq("user_id", userId);
      await admin.from("customer_profiles").delete().eq("user_id", userId);
      await admin.from("profiles").delete().eq("id", userId);
      await admin.auth.admin.deleteUser(userId);
    }
    createdUserIds.length = 0;
  });

  async function createTestUser(opts: {
    email: string;
    user_metadata?: Record<string, string>;
  }) {
    const { data, error } = await admin.auth.admin.createUser({
      email: opts.email,
      password: "testpassword123",
      email_confirm: true,
      // A password account is refused without a locale, and none of these
      // cases is about it, so every one carries one unless it sends its own.
      user_metadata: { locale: "en", ...opts.user_metadata },
    });
    expect(error).toBeNull();
    expect(data.user).toBeTruthy();
    createdUserIds.push(data.user!.id);
    return data.user!;
  }

  async function getProfile(userId: string) {
    const { data, error } = await admin
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .single();
    expect(error).toBeNull();
    return data!;
  }

  it("blocks admin role escalation via user_metadata", async () => {
    const user = await createTestUser({
      email: "escalation-admin@test.local",
      user_metadata: { role: "admin", first_name: "Fake", last_name: "Admin" },
    });

    const profile = await getProfile(user.id);
    expect(profile.role).toBe("customer");
  });

  it("blocks gedu role escalation via user_metadata", async () => {
    const user = await createTestUser({
      email: "escalation-gedu@test.local",
      user_metadata: { role: "gedu", first_name: "Fake", last_name: "Gedu" },
    });

    const profile = await getProfile(user.id);
    expect(profile.role).toBe("customer");
  });

  it("blocks gamer role escalation via user_metadata", async () => {
    const user = await createTestUser({
      email: "escalation-gamer@test.local",
      user_metadata: { role: "gamer", first_name: "Fake", last_name: "Gamer" },
    });

    const profile = await getProfile(user.id);
    expect(profile.role).toBe("customer");
  });

  it("blocks gamer email domain from creating gamer account", async () => {
    const user = await createTestUser({
      email: "sneaky@gamer.sogverse.internal",
      user_metadata: { first_name: "Sneaky", last_name: "Gamer" },
    });

    const profile = await getProfile(user.id);
    expect(profile.role).toBe("customer");
  });

  it("defaults to customer when no role metadata is provided", async () => {
    const user = await createTestUser({
      email: "norole@test.local",
      user_metadata: { first_name: "No Role", last_name: "User" },
    });

    const profile = await getProfile(user.id);
    expect(profile.role).toBe("customer");
  });

  it("stores the names trimmed", async () => {
    const user = await createTestUser({
      email: "padded-names@test.local",
      user_metadata: { first_name: "  Padded ", last_name: " Name  " },
    });

    const profile = await getProfile(user.id);
    expect(profile.first_name).toBe("Padded");
    expect(profile.last_name).toBe("Name");
  });

  it("trims whitespace of every kind, not only spaces", async () => {
    const user = await createTestUser({
      email: "tab-padded-names@test.local",
      user_metadata: {
        first_name: "\tTabbed\n",
        last_name: `${String.fromCharCode(0x00a0)}Name${String.fromCharCode(0x200b)}`,
      },
    });

    const profile = await getProfile(user.id);
    expect(profile.first_name).toBe("Tabbed");
    expect(profile.last_name).toBe("Name");
  });

  it("stores a one-character first name as it was sent", async () => {
    // The profiles CHECK's floor is one character, so a person who goes by an
    // initial, or a one-character name, keeps it.
    const user = await createTestUser({
      email: "one-character-name@test.local",
      user_metadata: { first_name: "J", last_name: "Smith" },
    });

    const profile = await getProfile(user.id);
    expect(profile.first_name).toBe("J");
    expect(profile.last_name).toBe("Smith");
  });

  it("names an account whose first name is only whitespace as a new user", async () => {
    const user = await createTestUser({
      email: "tab-only-name@test.local",
      user_metadata: { first_name: "\t\n", last_name: "Present" },
    });

    expect((await getProfile(user.id)).first_name).toBe("New User");
  });

  it("names an account whose first name is only spaces as a new user", async () => {
    const user = await createTestUser({
      email: "blank-name@test.local",
      user_metadata: { first_name: "   ", last_name: "   " },
    });

    const profile = await getProfile(user.id);
    expect(profile.first_name).toBe("New User");
    expect(profile.last_name).toBe("");
  });

  // -- A Google sign-up's name --
  //
  // Google sends no first_name or last_name, only one whole name as full_name
  // (and name). The trigger splits it at the last whitespace, as the
  // completion page does, and gives the stand-in whole whenever the split
  // would break a profiles CHECK and with it the sign-in. These users are made
  // through the Admin API, so their provider is `email`: the name logic reads
  // only the user metadata, which is what a Google sign-up carries.

  describe("a name from Google", () => {
    async function namesOf(email: string, user_metadata: Record<string, string>) {
      const user = await createTestUser({ email, user_metadata });
      const profile = await getProfile(user.id);
      return { first_name: profile.first_name, last_name: profile.last_name };
    }

    it("splits a two-word full name into first and last", async () => {
      expect(
        await namesOf("google-two-words@test.local", {
          full_name: "Ada Lovelace",
          name: "Ada Lovelace",
        }),
      ).toEqual({ first_name: "Ada", last_name: "Lovelace" });
    });

    it("takes the last word as the last name when there are more", async () => {
      expect(
        await namesOf("google-three-words@test.local", {
          full_name: "Mary Ann  Evans",
        }),
      ).toEqual({ first_name: "Mary Ann", last_name: "Evans" });
    });

    it("takes a single word as the first name alone", async () => {
      expect(
        await namesOf("google-one-word@test.local", { full_name: " Cher " }),
      ).toEqual({ first_name: "Cher", last_name: "" });
    });

    it("reads name when full_name is absent", async () => {
      expect(
        await namesOf("google-name-only@test.local", { name: "Grace Hopper" }),
      ).toEqual({ first_name: "Grace", last_name: "Hopper" });
    });

    it("keeps a one-character first part as the first name", async () => {
      expect(
        await namesOf("google-short-first@test.local", { full_name: "J Smith" }),
      ).toEqual({ first_name: "J", last_name: "Smith" });
    });

    it("gives the stand-in whole when a part is over 32 characters", async () => {
      expect(
        await namesOf("google-long-last@test.local", {
          full_name: `Ada ${"L".repeat(33)}`,
        }),
      ).toEqual({ first_name: "New User", last_name: "" });

      expect(
        await namesOf("google-long-single@test.local", {
          full_name: "A".repeat(33),
        }),
      ).toEqual({ first_name: "New User", last_name: "" });
    });

    it("gives the stand-in when the full name is only whitespace", async () => {
      expect(
        await namesOf("google-blank@test.local", {
          full_name: `\t ${String.fromCharCode(0x00a0)}`,
        }),
      ).toEqual({ first_name: "New User", last_name: "" });
    });

    it("lets an explicit first_name win over full_name", async () => {
      expect(
        await namesOf("google-explicit-wins@test.local", {
          first_name: "Typed",
          full_name: "Ada Lovelace",
        }),
      ).toEqual({ first_name: "Typed", last_name: "" });
    });
  });

  it("creates customer_profiles extension row for every signup", async () => {
    const user = await createTestUser({
      email: "extension@test.local",
      user_metadata: { first_name: "Extension", last_name: "Test" },
    });

    const { data, error } = await admin
      .from("customer_profiles")
      .select("*")
      .eq("user_id", user.id)
      .single();
    expect(error).toBeNull();
    expect(data!.user_id).toBe(user.id);
  });

  // -- utm_source / utm_medium / utm_campaign / utm_content / utm_term --
  //
  // The five keys are one tag, stored whole or not at all: no key present
  // stores five NULLs, any key present stores five strings, '' for a part
  // that was absent or did not survive. The trigger sanitises each part in
  // its own body rather than letting the CHECKs decide, and that is the whole
  // subject here. handle_new_user writes metadata straight through, so a value
  // violating a CHECK would raise inside the trigger and fail the entire auth
  // signup — turning a stranger's malformed `utm_campaign` in a shared link
  // into "registration is broken for this family". Every negative case below
  // therefore asserts *both* that the part is '' and that the account exists.
  //
  // This is also the only place the trigger's copy of the rules is exercised:
  // these users are created through the admin API, so nothing trims the value
  // on the way in the way the proxy does in a real journey.
  //
  // The cases run against `utm_campaign` unless a case is specifically about
  // the parts being independent — the five share one predicate, written out
  // five times in the trigger, and the independence test near the end of the
  // block is what pins that the copies agree.

  describe("the utm columns", () => {
    function utmOf(profile: Awaited<ReturnType<typeof getProfile>>) {
      return {
        utm_source: profile.utm_source,
        utm_medium: profile.utm_medium,
        utm_campaign: profile.utm_campaign,
        utm_content: profile.utm_content,
        utm_term: profile.utm_term,
      };
    }

    /** A captured tag whose only part is the campaign. */
    const campaignOnly = (campaign: string) => ({
      utm_source: "",
      utm_medium: "",
      utm_campaign: campaign,
      utm_content: "",
      utm_term: "",
    });

    it("stores all five well-formed values", async () => {
      const user = await createTestUser({
        email: "utm-plain@test.local",
        user_metadata: {
          first_name: "Attributed",
          last_name: "Parent",
          utm_source: "lynx",
          utm_medium: "email",
          utm_campaign: "lynx-summer-a",
          utm_content: "hero-banner",
          utm_term: "minecraft club",
        },
      });

      expect(utmOf(await getProfile(user.id))).toEqual({
        utm_source: "lynx",
        utm_medium: "email",
        utm_campaign: "lynx-summer-a",
        utm_content: "hero-banner",
        utm_term: "minecraft club",
      });
    });

    it("stores a tag whole, an absent part as ''", async () => {
      const user = await createTestUser({
        email: "utm-partial@test.local",
        user_metadata: {
          first_name: "Partial",
          last_name: "Link",
          utm_campaign: "lynx-summer-a",
        },
      });

      expect(utmOf(await getProfile(user.id))).toEqual(campaignOnly("lynx-summer-a"));
    });

    it("stores five '' for a consenting visitor who arrived with no tag", async () => {
      // The registration routes send all five keys under marketing consent,
      // '' for each part the visit did not carry.
      const user = await createTestUser({
        email: "utm-untagged@test.local",
        user_metadata: {
          first_name: "Untagged",
          last_name: "Visitor",
          utm_source: "",
          utm_medium: "",
          utm_campaign: "",
          utm_content: "",
          utm_term: "",
        },
      });

      expect(utmOf(await getProfile(user.id))).toEqual(campaignOnly(""));
    });

    it("preserves case rather than folding it", async () => {
      // The opposite of the email column beside it: that one lowercases, and
      // this one must not, because Vercel reports UTM values case-sensitively
      // and folding would make our numbers disagree with theirs.
      const user = await createTestUser({
        email: "utm-case@test.local",
        user_metadata: {
          first_name: "Mixed",
          last_name: "Case",
          utm_campaign: "Lynx-Summer-A",
        },
      });

      expect((await getProfile(user.id)).utm_campaign).toBe("Lynx-Summer-A");
    });

    it("trims space padding rather than refusing it", async () => {
      // The trigger's `btrim` strips spaces only — deliberately narrower than
      // the TS sanitiser's full-whitespace trim (see src/lib/utm.ts) — so this
      // is the case that documents which copy of the rules the database itself
      // enforces.
      const user = await createTestUser({
        email: "utm-padded@test.local",
        user_metadata: {
          first_name: "Space",
          last_name: "Padded",
          utm_campaign: " lynx-summer-a ",
        },
      });

      expect((await getProfile(user.id)).utm_campaign).toBe("lynx-summer-a");
    });

    it("accepts what an ad platform actually emits", async () => {
      // Spaces, dots, plus signs, uppercase, accents and percent literals all
      // stand. The old `?ref=` pattern rejected every one of them, which is
      // most of real UTM traffic.
      const user = await createTestUser({
        email: "utm-realistic@test.local",
        user_metadata: {
          first_name: "Ad",
          last_name: "Platform",
          utm_source: "google.com",
          utm_medium: "paid social",
          utm_campaign: "Rentrée scolaire — 20% off",
          utm_content: "Video_15s.v2",
          utm_term: "kerho+lapsille",
        },
      });

      expect(utmOf(await getProfile(user.id))).toEqual({
        utm_source: "google.com",
        utm_medium: "paid social",
        utm_campaign: "Rentrée scolaire — 20% off",
        utm_content: "Video_15s.v2",
        utm_term: "kerho+lapsille",
      });
    });

    it("degrades a formula-shaped value to '' without failing the signup", async () => {
      // The important half is that the account exists. These values reach a
      // partner in a CSV export we do not control, where a leading `=` executes
      // on open — but a CHECK violation here would cost a family their
      // registration, which is strictly worse than an unattributed one.
      const user = await createTestUser({
        email: "utm-formula@test.local",
        user_metadata: {
          first_name: "Formula",
          last_name: "Payload",
          utm_campaign: "=cmd|'/c calc'!A1",
        },
      });

      const profile = await getProfile(user.id);
      expect(utmOf(profile)).toEqual(campaignOnly(""));
      expect(profile.role).toBe("customer");
    });

    it("degrades every formula lead, including one hiding behind a space", async () => {
      // btrim runs before the first-character test, so padding buys nothing.
      const user = await createTestUser({
        email: "utm-formula-leads@test.local",
        user_metadata: {
          first_name: "Formula",
          last_name: "Leads",
          utm_source: "+SUM(A1)",
          utm_medium: "  @SUM(A1)",
          utm_campaign: "-2+3",
          utm_content: " =HYPERLINK(1)",
          utm_term: "@SUM(A1)",
        },
      });

      const profile = await getProfile(user.id);
      expect(utmOf(profile)).toEqual(campaignOnly(""));
      expect(profile.role).toBe("customer");
    });

    it("degrades a tab-led value to ''", async () => {
      // The case `btrim` cannot reach: it strips spaces only, so the tab is
      // still the first character when the formula-lead test runs. This is the
      // one refusal that exists purely because the SQL trim is narrower than
      // the TypeScript one.
      const user = await createTestUser({
        email: "utm-tab-led@test.local",
        user_metadata: {
          first_name: "Tab",
          last_name: "Led",
          utm_campaign: String.fromCharCode(9) + "lynx-summer-a",
        },
      });

      expect((await getProfile(user.id)).utm_campaign).toBe("");
    });

    it("degrades a value carrying a control character to ''", async () => {
      // A newline inside a campaign name breaks the CSV row it is exported in.
      const user = await createTestUser({
        email: "utm-control@test.local",
        user_metadata: {
          first_name: "Control",
          last_name: "Character",
          utm_campaign: "lynx" + String.fromCharCode(10) + "summer",
        },
      });

      const profile = await getProfile(user.id);
      expect(profile.utm_campaign).toBe("");
      expect(profile.role).toBe("customer");
    });

    it("degrades an over-200-character value to '' rather than truncating", async () => {
      const user = await createTestUser({
        email: "utm-long@test.local",
        user_metadata: {
          first_name: "Too",
          last_name: "Long",
          utm_campaign: "a".repeat(201),
        },
      });

      expect((await getProfile(user.id)).utm_campaign).toBe("");
    });

    it("accepts exactly 200 characters", async () => {
      const user = await createTestUser({
        email: "utm-boundary@test.local",
        user_metadata: {
          first_name: "Exactly",
          last_name: "Twohundred",
          utm_campaign: "a".repeat(200),
        },
      });

      expect((await getProfile(user.id)).utm_campaign).toBe("a".repeat(200));
    });

    it("counts characters, not bytes, at the length boundary", async () => {
      // char_length() counts characters, so 200 multi-byte ones fit where 200
      // bytes' worth would not. The TS sanitiser counts code points for the
      // same reason, and this is the case that keeps the two agreeing.
      const user = await createTestUser({
        email: "utm-multibyte@test.local",
        user_metadata: {
          first_name: "Multi",
          last_name: "Byte",
          utm_campaign: "é".repeat(200),
        },
      });

      expect((await getProfile(user.id)).utm_campaign).toBe("é".repeat(200));
    });

    it("degrades a whitespace-only value to ''", async () => {
      const user = await createTestUser({
        email: "utm-blank@test.local",
        user_metadata: {
          first_name: "All",
          last_name: "Space",
          utm_campaign: "   ",
        },
      });

      expect(utmOf(await getProfile(user.id))).toEqual(campaignOnly(""));
    });

    it("stores no tag, five NULLs, when the keys are absent entirely", async () => {
      const user = await createTestUser({
        email: "utm-absent@test.local",
        user_metadata: { first_name: "No", last_name: "Attribution" },
      });

      expect(utmOf(await getProfile(user.id))).toEqual({
        utm_source: null,
        utm_medium: null,
        utm_campaign: null,
        utm_content: null,
        utm_term: null,
      });
    });

    it("refuses a part without touching the others", async () => {
      // The five predicates are written out separately in the trigger, so
      // this is what proves a refusal in one is not a refusal in all — and
      // that the five copies did not drift into each other's columns.
      const user = await createTestUser({
        email: "utm-independent@test.local",
        user_metadata: {
          first_name: "Partly",
          last_name: "Attributed",
          utm_source: "lynx",
          utm_medium: "=SUM(A1)",
          utm_campaign: "lynx-summer-a",
          utm_content: "hero-banner",
          utm_term: "+SUM(A1)",
        },
      });

      expect(utmOf(await getProfile(user.id))).toEqual({
        utm_source: "lynx",
        utm_medium: "",
        utm_campaign: "lynx-summer-a",
        utm_content: "hero-banner",
        utm_term: "",
      });
    });

    it("still cannot influence the assigned role", async () => {
      // The suite's standing subject, re-run against the UTM keys:
      // five more caller-supplied values reaching the most sensitive function
      // in the schema must widen nothing but five nullable text columns.
      const user = await createTestUser({
        email: "utm-escalation@test.local",
        user_metadata: {
          first_name: "Sneaky",
          last_name: "Marketer",
          role: "admin",
          utm_campaign: "lynx-summer-a",
        },
      });

      const profile = await getProfile(user.id);
      expect(profile.role).toBe("customer");
      expect(profile.utm_campaign).toBe("lynx-summer-a");
    });
  });
});

/**
 * The five `profiles.utm_*` columns are immutable provenance, which in this
 * schema means exactly one thing: there is no UPDATE grant on any of them, at
 * any level, for either Data API role. The authorization spine pins the *set* of
 * updatable profile columns by exact equality, so a column with no grant
 * produces no failure there either way — this is the positive assertion that
 * the acceptance criterion "an authenticated user cannot alter their own
 * attribution" is met rather than merely implied by an absence.
 *
 * Note this is not an IDOR case: the row under attack is the caller's *own*.
 * The grant is the only thing standing between a user and rewriting their own
 * attribution, which is the whole reason these values are written by the trigger
 * instead of by the client the way `home_location_id` is. It is also what keeps
 * a service-role null path open if counsel's answer on writing attribution
 * without consent comes back the other way.
 */
describe("the profiles.utm_* columns are write-once", () => {
  let admin: SupabaseClient<Database>;
  let customerClient: SupabaseClient<Database>;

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

  beforeAll(async () => {
    admin = createAdminTestClient();
    customerClient = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
  });

  afterEach(async () => {
    await admin.from("profiles").update(NO_TAG).eq("id", TEST_IDS.CUSTOMER);
  });

  async function storedUtmOf(userId: string) {
    const { data, error } = await admin
      .from("profiles")
      .select("utm_source,utm_medium,utm_campaign,utm_content,utm_term")
      .eq("id", userId)
      .single();

    expect(error).toBeNull();
    return data!;
  }

  // 42501 = insufficient_privilege. The absence of a column grant fails the
  // statement outright rather than scoping it, which is why these assert an
  // error where the home-location IDOR case asserts an untouched row.
  it("a parent cannot set their own attribution, on any of the five", async () => {
    // Written out rather than looped: a computed key widens the update payload
    // to `Record<string, string>`, which the generated client rejects, and the
    // five statements are the point of the test anyway.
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

    expect(await storedUtmOf(TEST_IDS.CUSTOMER)).toEqual(NO_TAG);
  });

  it("a parent cannot clear an attribution an admin can see", async () => {
    await admin.from("profiles").update(TAG).eq("id", TEST_IDS.CUSTOMER);

    const { error } = await customerClient
      .from("profiles")
      .update(NO_TAG)
      .eq("id", TEST_IDS.CUSTOMER);

    expect(error?.code).toBe("42501");
    expect(await storedUtmOf(TEST_IDS.CUSTOMER)).toEqual(TAG);
  });

  it("the columns are readable — no grant means no WRITE grant", async () => {
    // Without this, every negative above could pass against columns the caller
    // simply cannot see. The layout's profile query selects every column, so a
    // signed-in user reading their own values is expected and accepted.
    await admin.from("profiles").update(TAG).eq("id", TEST_IDS.CUSTOMER);

    const { data, error } = await customerClient
      .from("profiles")
      .select("utm_source,utm_medium,utm_campaign,utm_content,utm_term")
      .eq("id", TEST_IDS.CUSTOMER)
      .single();

    expect(error).toBeNull();
    expect(data).toEqual(TAG);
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
    expect(await storedUtmOf(TEST_IDS.CUSTOMER)).toEqual(TAG);

    // Five '' is a tag: captured, with no part on the link.
    const untagged = await admin
      .from("profiles")
      .update({ ...TAG, utm_campaign: "" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(untagged.error).toBeNull();
  });

  it("the CHECKs are a real backstop for a service-role write", async () => {
    // The trigger degrades a malformed value to '', so the format constraints
    // should never be reached through any application path — but service_role
    // is the one writer that bypasses it, and the constraints are what keep a
    // hand-run psql statement from storing a payload. Each write is a whole
    // tag, so the format CHECK is what refuses it. 23514 = check_violation.
    const source = await admin
      .from("profiles")
      .update({ ...TAG, utm_source: "=SUM(A1)" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(source.error?.code).toBe("23514");

    const medium = await admin
      .from("profiles")
      .update({ ...TAG, utm_medium: "=SUM(A1)" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(medium.error?.code).toBe("23514");

    const campaign = await admin
      .from("profiles")
      .update({ ...TAG, utm_campaign: "=SUM(A1)" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(campaign.error?.code).toBe("23514");

    const content = await admin
      .from("profiles")
      .update({ ...TAG, utm_content: "=SUM(A1)" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(content.error?.code).toBe("23514");

    const term = await admin
      .from("profiles")
      .update({ ...TAG, utm_term: "=SUM(A1)" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(term.error?.code).toBe("23514");

    // And the leading-space bypass the CHECK closes by testing btrim(v): a
    // service-role write cannot smuggle a formula in behind a space either.
    const { error: paddedError } = await admin
      .from("profiles")
      .update({ ...TAG, utm_campaign: " =SUM(A1)" })
      .eq("id", TEST_IDS.CUSTOMER);

    expect(paddedError?.code).toBe("23514");

    // Nor is a part of nothing but spaces '' in disguise.
    const { error: blankError } = await admin
      .from("profiles")
      .update({ ...TAG, utm_campaign: "   " })
      .eq("id", TEST_IDS.CUSTOMER);

    expect(blankError?.code).toBe("23514");

    expect(await storedUtmOf(TEST_IDS.CUSTOMER)).toEqual(NO_TAG);
  });

  it("the CHECKs refuse a control character and an over-length value too", async () => {
    const { error: controlError } = await admin
      .from("profiles")
      .update({ ...TAG, utm_campaign: "lynx" + String.fromCharCode(10) + "summer" })
      .eq("id", TEST_IDS.CUSTOMER);

    expect(controlError?.code).toBe("23514");

    const { error: longError } = await admin
      .from("profiles")
      .update({ ...TAG, utm_campaign: "a".repeat(201) })
      .eq("id", TEST_IDS.CUSTOMER);

    expect(longError?.code).toBe("23514");
  });
});

/**
 * `profiles.registration_completed_at` says whether an account still owes its
 * name, the terms and the consents, and the proxy holds a customer on the
 * finish page while it is NULL. The trigger decides the starting value from the
 * auth provider: a password account is registered the moment it exists, any
 * other provider (Google) starts owing.
 *
 * Every account this suite can create goes through the Admin API, which stamps
 * `provider: "email"` on the row it inserts and merges any `app_metadata` it
 * was handed only afterwards, in an UPDATE the AFTER INSERT trigger never sees
 * — so there is no way to put a Google-provider row in front of the trigger
 * from here. The Google half is read off seed.sql's Google parent, which the
 * seed inserts straight into `auth.users`.
 */
describe("handle_new_user() registration_completed_at", () => {
  let admin: SupabaseClient<Database>;
  let customerClient: SupabaseClient<Database>;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    admin = createAdminTestClient();
    customerClient = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
  });

  afterEach(async () => {
    for (const userId of createdUserIds.reverse()) {
      await admin.from("customer_profiles").delete().eq("user_id", userId);
      await admin.from("profiles").delete().eq("id", userId);
      await admin.auth.admin.deleteUser(userId);
    }
    createdUserIds.length = 0;
  });

  it("registers a password account the moment it is created", async () => {
    const {
      result: { data, error },
      notBefore,
      notAfter,
    } = await dbInterval(() =>
      admin.auth.admin.createUser({
        email: "registration-password@test.local",
        password: "testpassword123",
        email_confirm: true,
        user_metadata: { first_name: "Password", last_name: "Parent", locale: "en" },
      }),
    );
    expect(error).toBeNull();
    createdUserIds.push(data.user!.id);
    expect(data.user!.app_metadata.provider).toBe("email");

    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("registration_completed_at")
      .eq("id", data.user!.id)
      .single();

    expect(profileError).toBeNull();
    expect(profile!.registration_completed_at).not.toBeNull();
    // Stamped at creation.
    const stampedAt = new Date(profile!.registration_completed_at!).getTime();
    expect(stampedAt).toBeGreaterThanOrEqual(notBefore.getTime());
    expect(stampedAt).toBeLessThanOrEqual(notAfter.getTime());
  });

  it("leaves an identity provider's account owing its registration", async () => {
    const { data, error } = await admin
      .from("profiles")
      .select("registration_completed_at")
      .eq("id", TEST_IDS.GOOGLE_CUSTOMER)
      .single();

    expect(error).toBeNull();
    expect(data!.registration_completed_at).toBeNull();
  });

  it("a parent can read their own value", async () => {
    const { data, error } = await customerClient
      .from("profiles")
      .select("registration_completed_at")
      .eq("id", TEST_IDS.CUSTOMER)
      .single();

    expect(error).toBeNull();
    expect(data!.registration_completed_at).not.toBeNull();
  });

  it("a parent can neither clear it nor set it", async () => {
    // 42501: no UPDATE grant reaches the column, so the statement fails outright
    // rather than scoping to zero rows.
    const cleared = await customerClient
      .from("profiles")
      .update({ registration_completed_at: null })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(cleared.error?.code).toBe("42501");

    const set = await customerClient
      .from("profiles")
      .update({ registration_completed_at: "2020-01-01T00:00:00Z" })
      .eq("id", TEST_IDS.CUSTOMER);
    expect(set.error?.code).toBe("42501");

    const { data } = await admin
      .from("profiles")
      .select("registration_completed_at")
      .eq("id", TEST_IDS.CUSTOMER)
      .single();
    expect(data!.registration_completed_at).not.toBeNull();
  });
});

/**
 * `profiles.locale` is never null. The trigger sets it from the auth provider:
 * a password account's comes from its user metadata and the account is refused
 * without a well-formed one, so a route or script that forgets it fails at once;
 * any other provider (Google) takes 'en' until a completion route writes the
 * reader's locale over it. After that the column's CHECK and NOT NULL hold every
 * write, the owner's own through the column grant included.
 */
describe("handle_new_user() locale", () => {
  let admin: SupabaseClient<Database>;
  const createdUserIds: string[] = [];

  beforeAll(() => {
    admin = createAdminTestClient();
  });

  afterEach(async () => {
    for (const userId of createdUserIds.reverse()) {
      await admin.auth.admin.deleteUser(userId);
    }
    createdUserIds.length = 0;
  });

  async function signUp(label: string, metadata: Record<string, string>) {
    const email = `locale-${label}-${uniqueSuffix()}@test.local`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: "testpassword123",
      email_confirm: true,
      user_metadata: { first_name: "Locale", last_name: "Test", ...metadata },
    });
    if (data.user) createdUserIds.push(data.user.id);
    return { email, user: data.user, error };
  }

  /** A refused signup leaves nothing behind: the trigger's raise rolls back the auth user too. */
  async function expectRefused(label: string, metadata: Record<string, string>) {
    const { email, user, error } = await signUp(label, metadata);
    expect(error).not.toBeNull();
    expect(user).toBeNull();

    const { data: profiles, error: readError } = await admin
      .from("profiles")
      .select("id")
      .eq("email", email);
    expect(readError).toBeNull();
    expect(profiles).toEqual([]);
  }

  it("stores the locale a password account was created with", async () => {
    const { user, error } = await signUp("fi", { locale: "fi" });
    expect(error).toBeNull();

    const { data } = await admin
      .from("profiles")
      .select("locale")
      .eq("id", user!.id)
      .single();
    expect(data!.locale).toBe("fi");
  });

  it("refuses a password account created without a locale", async () => {
    await expectRefused("absent", {});
  });

  it("refuses a locale padded with spaces rather than trimming it", async () => {
    // The value is checked exactly as sent: every caller sends an exact code,
    // so padding is a caller's bug like any other malformed shape.
    await expectRefused("padded", { locale: " sv " });
  });

  it("refuses a password account whose locale is blank", async () => {
    await expectRefused("blank", { locale: "   " });
  });

  it("refuses a password account whose locale is not a locale code", async () => {
    // Uppercase, an underscore and a language name: the shapes a caller that
    // forgot to resolve the locale would most likely send.
    await expectRefused("upper", { locale: "FI" });
    await expectRefused("underscore", { locale: "en_GB" });
    await expectRefused("name", { locale: "english" });
  });

  it("gives an identity provider's account the placeholder 'en'", async () => {
    // seed.sql's Google parent, inserted with provider `google` and no locale
    // in its metadata — the Admin API cannot create one (see the
    // registration_completed_at block above).
    const { data, error } = await admin
      .from("profiles")
      .select("locale")
      .eq("id", TEST_IDS.GOOGLE_CUSTOMER)
      .single();

    expect(error).toBeNull();
    expect(data!.locale).toBe("en");
  });

  describe("the column's own guarantees", () => {
    let customerClient: SupabaseClient<Database>;
    let customerToken: string;

    beforeAll(async () => {
      customerClient = await createAuthenticatedClient(
        TEST_CREDENTIALS.CUSTOMER.email,
        TEST_CREDENTIALS.CUSTOMER.password,
      );
      customerToken = await accessTokenFor(
        TEST_CREDENTIALS.CUSTOMER.email,
        TEST_CREDENTIALS.CUSTOMER.password,
      );
    });

    async function storedLocale() {
      const { data, error } = await admin
        .from("profiles")
        .select("locale")
        .eq("id", TEST_IDS.CUSTOMER)
        .single();
      expect(error).toBeNull();
      return data!.locale;
    }

    it("refuses an owner's write of a malformed locale", async () => {
      const before = await storedLocale();

      const { error } = await customerClient
        .from("profiles")
        .update({ locale: "EN-gb" })
        .eq("id", TEST_IDS.CUSTOMER);

      // 23514 = check_violation: the grant lets the owner write the column,
      // and the CHECK is what holds the value to a code's shape.
      expect(error?.code).toBe("23514");
      expect(await storedLocale()).toBe(before);
    });

    it("refuses an owner's write of NULL", async () => {
      const before = await storedLocale();

      // The generated type no longer admits NULL, so the request is built by
      // hand: the column grant makes it a path a real caller has.
      const result = await patchRaw(
        customerToken,
        `profiles?id=eq.${TEST_IDS.CUSTOMER}`,
        { locale: null },
      );

      // 23502 = not_null_violation.
      expect(result.code).toBe("23502");
      expect(await storedLocale()).toBe(before);
    });
  });
});

/**
 * The signup intent: which of our pages the parent set out to reach, as the
 * register route decided it from the row. The trigger checks only the shape —
 * a kind it knows and a uuid — and keeps the pair whole or not at all, so a
 * malformed value costs the signup nothing. Like the utm_* columns it has no
 * UPDATE grant for a browser role.
 */
describe("handle_new_user() signup intent", () => {
  let admin: SupabaseClient<Database>;
  const createdUserIds: string[] = [];
  const PAGE_ID = "3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a";

  beforeAll(() => {
    admin = createAdminTestClient();
  });

  afterEach(async () => {
    for (const userId of createdUserIds.reverse()) {
      await admin.auth.admin.deleteUser(userId);
    }
    createdUserIds.length = 0;
  });

  async function intentOf(label: string, metadata: Record<string, string>) {
    const { data, error } = await admin.auth.admin.createUser({
      email: `intent-${label}-${uniqueSuffix()}@test.local`,
      password: "testpassword123",
      email_confirm: true,
      user_metadata: { first_name: "Intent", last_name: "Test", locale: "en", ...metadata },
    });
    expect(error).toBeNull();
    createdUserIds.push(data.user!.id);
    const { data: profile, error: readError } = await admin
      .from("profiles")
      .select("signup_intent_kind, signup_intent_id")
      .eq("id", data.user!.id)
      .single();
    expect(readError).toBeNull();
    return profile!;
  }

  it("stores a well-formed intent as its kind and id", async () => {
    expect(
      await intentOf("landing", {
        signup_intent_kind: "landing_page",
        signup_intent_id: PAGE_ID,
      }),
    ).toEqual({ signup_intent_kind: "landing_page", signup_intent_id: PAGE_ID });
  });

  it("stores nothing for a kind it does not know", async () => {
    expect(
      await intentOf("unknown-kind", {
        signup_intent_kind: "newsletter",
        signup_intent_id: PAGE_ID,
      }),
    ).toEqual({ signup_intent_kind: null, signup_intent_id: null });
  });

  it("stores nothing for an id that is not a uuid, rather than half the pair", async () => {
    expect(
      await intentOf("bad-id", {
        signup_intent_kind: "product",
        signup_intent_id: "/en/shop/whatever",
      }),
    ).toEqual({ signup_intent_kind: null, signup_intent_id: null });
  });

  it("stores nothing when the metadata carries none", async () => {
    expect(await intentOf("none", {})).toEqual({
      signup_intent_kind: null,
      signup_intent_id: null,
    });
  });

  it("refuses half a pair even from the service role", async () => {
    const { error } = await admin
      .from("profiles")
      .update({ signup_intent_kind: "product" })
      .eq("id", TEST_IDS.CUSTOMER);
    // 23514 = check_violation: both, or neither.
    expect(error?.code).toBe("23514");
  });

  it("cannot be written by the parent it describes", async () => {
    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    const { error } = await customer
      .from("profiles")
      .update({ signup_intent_kind: "landing_page", signup_intent_id: PAGE_ID })
      .eq("id", TEST_IDS.CUSTOMER);
    // 42501 = insufficient_privilege: no column grant.
    expect(error?.code).toBe("42501");
  });
});
