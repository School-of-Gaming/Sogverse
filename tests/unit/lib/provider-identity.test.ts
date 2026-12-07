import { describe, it, expect } from "vitest";
import type { UserIdentity } from "@supabase/supabase-js";
import {
  hasProviderVerifiedAddress,
  namesFromProviderMetadata,
} from "@/lib/provider-identity.server";

function identity(provider: string, identityData: Record<string, unknown>): UserIdentity {
  return {
    id: `${provider}-id`,
    identity_id: `${provider}-identity`,
    user_id: "user-123",
    provider,
    identity_data: identityData,
    created_at: "2026-12-01T00:00:00Z",
    last_sign_in_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

describe("hasProviderVerifiedAddress", () => {
  const EMAIL = "owner@example.test";

  it("accepts any provider that verified the same address, in any case", () => {
    expect(
      hasProviderVerifiedAddress(
        [identity("google", { email: "Owner@Example.TEST", email_verified: true })],
        EMAIL,
      ),
    ).toBe(true);
    expect(
      hasProviderVerifiedAddress(
        [identity("apple", { email: EMAIL, email_verified: true })],
        EMAIL,
      ),
    ).toBe(true);
  });

  it("finds the provider identity beside a password one", () => {
    expect(
      hasProviderVerifiedAddress(
        [
          identity("email", { email: EMAIL, email_verified: false }),
          identity("google", { email: EMAIL, email_verified: true }),
        ],
        EMAIL,
      ),
    ).toBe(true);
  });

  it("never takes an email identity's word for it", () => {
    expect(
      hasProviderVerifiedAddress(
        [identity("email", { email: EMAIL, email_verified: true })],
        EMAIL,
      ),
    ).toBe(false);
  });

  it("refuses an unverified or different address, and no identities at all", () => {
    expect(
      hasProviderVerifiedAddress(
        [identity("google", { email: EMAIL, email_verified: false })],
        EMAIL,
      ),
    ).toBe(false);
    expect(
      hasProviderVerifiedAddress(
        [identity("google", { email: "other@example.test", email_verified: true })],
        EMAIL,
      ),
    ).toBe(false);
    expect(hasProviderVerifiedAddress(undefined, EMAIL)).toBe(false);
  });
});

describe("namesFromProviderMetadata", () => {
  it("takes the given and family names when the provider sent them", () => {
    expect(
      namesFromProviderMetadata({
        given_name: " Aino ",
        family_name: "Virtanen",
        full_name: "Something Else",
      }),
    ).toEqual({ firstName: "Aino", lastName: "Virtanen" });
  });

  it("splits a full name at its last space", () => {
    expect(namesFromProviderMetadata({ full_name: "Anna Maria Virtanen" })).toEqual({
      firstName: "Anna Maria",
      lastName: "Virtanen",
    });
    expect(namesFromProviderMetadata({ name: "Aino Virtanen" })).toEqual({
      firstName: "Aino",
      lastName: "Virtanen",
    });
  });

  it("keeps a single name as the first name", () => {
    expect(namesFromProviderMetadata({ name: "Aino" })).toEqual({
      firstName: "Aino",
      lastName: "",
    });
  });

  it("is empty without metadata or names", () => {
    expect(namesFromProviderMetadata(undefined)).toEqual({ firstName: "", lastName: "" });
    expect(namesFromProviderMetadata({ avatar_url: "x" })).toEqual({
      firstName: "",
      lastName: "",
    });
  });
});
