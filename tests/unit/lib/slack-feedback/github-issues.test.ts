import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signGitHubAppJwt } from "@/lib/slack-feedback/github-issues.server";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

function decode(part: string): unknown {
  return JSON.parse(Buffer.from(part, "base64url").toString());
}

describe("signGitHubAppJwt", () => {
  const NOW = 1_800_000_000;

  it("is an RS256 JWT for the app, backdated a minute and living nine", () => {
    const [header, payload] = signGitHubAppJwt("123456", PEM, NOW).split(".");

    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decode(payload)).toEqual({ iat: NOW - 60, exp: NOW + 9 * 60, iss: "123456" });
  });

  it("is signed with the app's private key", () => {
    const [header, payload, signature] = signGitHubAppJwt("123456", PEM, NOW).split(".");

    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });
});
