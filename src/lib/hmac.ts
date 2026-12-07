/**
 * HMAC-SHA256 under `PIN_COOKIE_SECRET`, the one key the app's signed cookies
 * and links share. Every payload signed with it carries its own prefix, which
 * is what keeps a value minted by one flow from validating in another — the
 * inventory of those prefixes is in `src/lib/email-verification.ts`.
 *
 * Web Crypto (not node:crypto) because the proxy runs on the Edge runtime.
 */

function getSecret(): string {
  const secret = process.env.PIN_COOKIE_SECRET;
  if (!secret) {
    throw new Error("PIN_COOKIE_SECRET is not set");
  }
  return secret;
}

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** HMAC-SHA256(PIN_COOKIE_SECRET, `payload`) as hex. */
export async function signHmac(payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(getSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toHex(signature);
}

/** Constant-time string compare, for two hex digests. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
