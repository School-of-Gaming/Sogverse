/**
 * Deterministic test UUIDs matching supabase/seed.sql.
 * These never collide with real user data.
 */
export const TEST_IDS = {
  ADMIN: "00000000-0000-0000-0000-000000000001",
  CUSTOMER: "00000000-0000-0000-0000-000000000002",
  GEDU: "00000000-0000-0000-0000-000000000003",
  GAMER: "00000000-0000-0000-0000-000000000004",
  CUSTOMER_2: "00000000-0000-0000-0000-000000000005",
  GAMER_2: "00000000-0000-0000-0000-000000000006",
  /**
   * An auth user with one Google identity, no password and no profile: a
   * Google sign-in that never finished signing up. Not an account.
   */
  GOOGLE_LEFTOVER: "00000000-0000-0000-0000-000000000007",
  /**
   * An auth user with a password and no profile, as a direct GoTrue sign-up
   * leaves one. It signs in, and must reach nothing.
   */
  PROFILELESS: "00000000-0000-0000-0000-000000000008",
  /**
   * Pending Google sign-ups that are not clean, one shape each, no profile:
   * an identity reporting an address the row never took (read only); two
   * provider identities; the same stale address, for the sync to move (it
   * stays moved); an identity reporting CUSTOMER_2's address; and a Google
   * identity beside a password.
   */
  GOOGLE_STALE_ADDRESS: "00000000-0000-0000-0000-000000000009",
  GOOGLE_TWO_IDENTITIES: "00000000-0000-0000-0000-000000000010",
  GOOGLE_TO_SYNC: "00000000-0000-0000-0000-000000000011",
  GOOGLE_ADDRESS_TAKEN: "00000000-0000-0000-0000-000000000012",
  GOOGLE_WITH_PASSWORD: "00000000-0000-0000-0000-000000000013",
  PARENT_GAMER_LINK: "00000000-0000-0000-0000-000000000100",
  PARENT_GAMER_2_LINK: "00000000-0000-0000-0000-000000000101",
  // Location tree seeded in seed.sql: Finland -> Uusimaa -> Helsinki -> Test School
  LOCATION_COUNTRY: "00000000-0000-0000-0000-000000000200",
  LOCATION_REGION: "00000000-0000-0000-0000-000000000201",
  LOCATION_MUNICIPALITY: "00000000-0000-0000-0000-000000000202",
  LOCATION_SITE: "00000000-0000-0000-0000-000000000203",
} as const;

export const TEST_CREDENTIALS = {
  ADMIN: { email: "admin@test.local", password: "testpassword123" },
  CUSTOMER: { email: "customer@test.local", password: "testpassword123" },
  GEDU: { email: "gedu@test.local", password: "testpassword123" },
  GAMER: {
    email: "testgamer@gamer.sogverse.internal",
    password: "testpassword123",
  },
  CUSTOMER_2: { email: "customer2@test.local", password: "testpassword123" },
  /**
   * The second child, linked to the SAME parent as GAMER — which is what makes
   * them the sibling case for any scope test keyed on a participation rather
   * than on a family.
   */
  GAMER_2: {
    email: "testgamer-c1@gamer.sogverse.internal",
    password: "testpassword123",
  },
  /** TEST_IDS.PROFILELESS: signs in, has no profile. */
  PROFILELESS: { email: "profileless@test.local", password: "testpassword123" },
} as const;

/** Seed values — must match seed.sql */
export const SEED = {
  MINECRAFT_USERNAME_GEDU: "TestGedu",
  MINECRAFT_USERNAME_GAMER: "TestGamer",
  // Spelled differently from the Minecraft pair on purpose: a test asserting on
  // one platform's stored handle would pass against the other's row if the two
  // fixtures were the same string.
  ROBLOX_USERNAME_GEDU: "TestGeduRoblox",
  ROBLOX_USERNAME_GAMER: "TestGamerRoblox",
  /** TEST_IDS.GAMER's birth, as `gamer_profiles` stores it. */
  GAMER_BIRTH: { birth_year: 2015, birth_month: 6 },
} as const;
