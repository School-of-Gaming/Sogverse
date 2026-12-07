import { z } from "zod";
import { constantTimeEqual, signHmac } from "@/lib/hmac";
import { SIGN_UP_AS, type SignUpAs } from "@/lib/google-sign-in";

/**
 * The pending sign-up cookie: a provider sign-in that found no account, held
 * between the OAuth callback and the sign-up page that creates the account.
 *
 * **Why a cookie and not the session.** A session without a profile counts as
 * signed out — anyone can mint one, by signing up directly against GoTrue or
 * by exchanging a PKCE code themselves — so the callback signs that session
 * out and hands the sign-up page this instead. Only the callback mints it, and
 * only for an auth row it has checked is clean, so holding it is what proves
 * the provider sign-in happened here.
 *
 * Signed under `PIN_COOKIE_SECRET` over `pending-sign-up:<payload segment>`,
 * the payload segment being base64url JSON. It expires 30 minutes after it was
 * minted, checked from the payload's own time as well as by the cookie's
 * `Max-Age`, since a browser's expiry is not ours to rely on.
 */

export const PENDING_SIGN_UP_COOKIE_NAME = "sog_pending_sign_up";

const PENDING_SIGN_UP_TTL_MS = 30 * 60 * 1000;

const PAYLOAD_PREFIX = "pending-sign-up:";

export interface PendingSignUp {
  /** The auth user the provider sign-in created. */
  authUserId: string;
  /** When the callback minted the cookie, in epoch milliseconds. */
  issuedAtMs: number;
  /** The account the sign-in set out to create. */
  as: SignUpAs;
  /** Where to land once the account exists — already allowlisted — or null. */
  redirect: string | null;
}

/** The wire shape: short keys, since the whole of it rides on every request. */
const wirePayload = z.object({
  u: z.string().min(1),
  t: z.number().int(),
  as: z.enum(SIGN_UP_AS),
  r: z.string().nullable(),
});

function toBase64Url(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The decoded text, or null when the segment is not base64url. */
function fromBase64Url(segment: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(segment)) return null;
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The cookie's value for this sign-up, issued at `nowMs`. */
export async function mintPendingSignUp(
  pending: Omit<PendingSignUp, "issuedAtMs">,
  nowMs: number,
): Promise<string> {
  const segment = toBase64Url(
    JSON.stringify({
      u: pending.authUserId,
      t: nowMs,
      as: pending.as,
      r: pending.redirect,
    } satisfies z.infer<typeof wirePayload>),
  );
  const signature = await signHmac(`${PAYLOAD_PREFIX}${segment}`);
  return `${segment}.${signature}`;
}

/**
 * The sign-up a cookie value carries, or null when it is missing, malformed,
 * not signed by us, or older than 30 minutes at `nowMs`.
 */
export async function readPendingSignUp(
  value: string | null | undefined,
  nowMs: number,
): Promise<PendingSignUp | null> {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [segment, signature] = parts;

  const expected = await signHmac(`${PAYLOAD_PREFIX}${segment}`);
  if (!constantTimeEqual(signature, expected)) return null;

  const json = fromBase64Url(segment);
  if (json === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = wirePayload.safeParse(raw);
  if (!parsed.success) return null;

  const { u, t, as, r } = parsed.data;
  if (nowMs - t > PENDING_SIGN_UP_TTL_MS) return null;
  return { authUserId: u, issuedAtMs: t, as, redirect: r };
}

/**
 * Attributes for the cookie. A plain name rather than `__Host-`, and `secure`
 * only in production, as the PIN cookie is: a `Secure` cookie is dropped on
 * `http://localhost`. SameSite=Lax, so the top-level navigation from the
 * callback to the sign-up page carries it.
 */
export function pendingSignUpCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: PENDING_SIGN_UP_TTL_MS / 1000,
  };
}
