import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  NO_AD_ACCOUNT,
  googleUserData,
  metaUserData,
  redditUserData,
  sha256Hex,
  type AdAccount,
} from "@/lib/ad-identity";

function nodeSha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const ACCOUNT: AdAccount = {
  id: " 3F2A9C1E-7B44-4D0A-9E15-2C6B8D7A1F00 ",
  email: "  Al.ice+Apple@Example.Com ",
  phone: "358401234567",
  firstName: "  Äijä-Liisa ",
  lastName: "O'Brien",
  city: "Mäntsälä Kk",
  countryCode: "fi",
};

// What the Meta and Reddit reporters hash today, restated from them, so the
// platforms keep joining a parent's existing history.
function todaysMetaEmail(email: string): string {
  return nodeSha256(email.trim().toLowerCase());
}
function todaysRedditEmail(email: string): string {
  const normalised = email.trim().toLowerCase();
  const at = normalised.lastIndexOf("@");
  const local = normalised.slice(0, at).split("+")[0].replaceAll(".", "");
  return nodeSha256(`${local}${normalised.slice(at)}`);
}
function todaysAccountId(id: string): string {
  return nodeSha256(id.trim().toLowerCase());
}

describe("sha256Hex", () => {
  it("matches node's digest, UTF-8 included", async () => {
    for (const value of ["", "abc", "mäntsälä", "😀"]) {
      expect(await sha256Hex(value)).toBe(nodeSha256(value));
    }
  });
});

describe("metaUserData", () => {
  it("keeps today's email and account-id hashes", async () => {
    const data = await metaUserData(ACCOUNT);
    expect(data.em).toBe(todaysMetaEmail(ACCOUNT.email ?? ""));
    expect(data.external_id).toBe(todaysAccountId(ACCOUNT.id ?? ""));
  });

  it("hashes the other fields in Meta's normalised form", async () => {
    const data = await metaUserData(ACCOUNT);
    expect(data.ph).toBe(nodeSha256("358401234567"));
    expect(data.fn).toBe(nodeSha256("äijäliisa"));
    expect(data.ln).toBe(nodeSha256("obrien"));
    expect(data.ct).toBe(nodeSha256("mäntsäläkk"));
    expect(data.country).toBe(nodeSha256("fi"));
  });

  it("omits every absent or empty field", async () => {
    expect(await metaUserData(NO_AD_ACCOUNT)).toEqual({});
    const data = await metaUserData({ ...ACCOUNT, lastName: "", phone: null });
    expect(data).not.toHaveProperty("ln");
    expect(data).not.toHaveProperty("ph");
    expect(data).toHaveProperty("fn");
  });
});

describe("redditUserData", () => {
  it("keeps today's email and account-id hashes", async () => {
    const data = await redditUserData(ACCOUNT);
    expect(data.email).toBe(todaysRedditEmail(ACCOUNT.email ?? ""));
    expect(data.external_id).toBe(todaysAccountId(ACCOUNT.id ?? ""));
  });

  it("matches Reddit's published email example", async () => {
    const data = await redditUserData({
      ...NO_AD_ACCOUNT,
      email: "Al.ice$+Apple@Example.Com",
    });
    expect(data.email).toBe(
      "798730f4ebe7e5e3faadc1745101ebc181574ef65ae5127213a617d8ca209fa1",
    );
  });

  it("hashes the phone number in E.164, as Reddit's published example", async () => {
    const data = await redditUserData({ ...NO_AD_ACCOUNT, phone: "15554441234" });
    expect(data.phone_number).toBe(
      "e5b124c58580eb16bd959b8d0cac12b12c952e2ceae0203d416cff94f10b994a",
    );
  });

  it("sends no name or address, and omits absent fields", async () => {
    expect(Object.keys(await redditUserData(ACCOUNT)).sort()).toEqual([
      "email",
      "external_id",
      "phone_number",
    ]);
    expect(await redditUserData(NO_AD_ACCOUNT)).toEqual({});
  });
});

describe("googleUserData", () => {
  it("hashes email and phone, and the names under address with city and country plain", async () => {
    expect(await googleUserData(ACCOUNT)).toEqual({
      sha256_email_address: nodeSha256("al.ice+apple@example.com"),
      sha256_phone_number: nodeSha256("+358401234567"),
      address: {
        sha256_first_name: nodeSha256("äijäliisa"),
        sha256_last_name: nodeSha256("obrien"),
        city: "mäntsälä kk",
        country: "FI",
      },
    });
  });

  it("removes the dots from a Gmail address only", async () => {
    const data = await googleUserData({
      ...NO_AD_ACCOUNT,
      email: "Jane.Doe+x@GoogleMail.com",
    });
    expect(data.sha256_email_address).toBe(nodeSha256("janedoe+x@googlemail.com"));
  });

  it("omits absent fields, and the address when it has no part", async () => {
    expect(await googleUserData(NO_AD_ACCOUNT)).toEqual({});
    const data = await googleUserData({ ...NO_AD_ACCOUNT, email: "a@b.fi", lastName: "" });
    expect(data).toEqual({ sha256_email_address: nodeSha256("a@b.fi") });
  });
});
