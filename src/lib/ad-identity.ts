/**
 * A signed-in parent's own details in the form each advertising platform
 * matches them in: normalised by that platform's rules, then SHA-256 hashed,
 * so no plain value leaves this module.
 *
 * Each platform publishes its own normalisation, and they disagree — Reddit
 * strips the dots and the `+` alias from every address, Google strips the dots
 * from a Gmail address only, Meta does neither; Meta wants a phone number as
 * bare digits, Reddit and Google with a leading `+`. A hash only matches when
 * it was made from exactly the string the platform makes from its own users'
 * details, so each function below follows its platform's rule and no other.
 *
 * Only the parent's own account goes in — never a child's.
 *
 * Isomorphic: WebCrypto hashes the same in the browser, Node and the edge.
 */

/**
 * The details a parent's account holds that a platform can match on. `phone` is
 * digits only, country code first, with no `+` — trusted as such and not
 * cleaned here, because the schema's CHECK admits nothing else; `city` is the home location's
 * name in its own language; `countryCode` is ISO 3166-1 alpha-2 in either case.
 * An empty string means the same as `null`.
 */
export interface AdAccount {
  id: string | null;
  email: string | null;
  phone: string | null;
  firstName: string | null;
  lastName: string | null;
  city: string | null;
  countryCode: string | null;
}

/** No account: a visitor who is not signed in. */
export const NO_AD_ACCOUNT: AdAccount = {
  id: null,
  email: null,
  phone: null,
  firstName: null,
  lastName: null,
  city: null,
  countryCode: null,
};

/** SHA-256 of a string's UTF-8 bytes, as lowercase hex. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** A field's value once trimmed, or `null` when it holds nothing. */
function present(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** Hash a normalised value, leaving an empty result out rather than hashing it. */
async function hashed(value: string | null): Promise<string | undefined> {
  return value === null || value === "" ? undefined : sha256Hex(value);
}

const PUNCTUATION_AND_SYMBOLS = /[\p{P}\p{S}]/gu;
const DIGITS_PUNCTUATION_AND_SYMBOLS = /[\p{N}\p{P}\p{S}]/gu;

/** The account id as every platform's `external_id`: trimmed and lowercased. */
function normalisedAccountId(id: string | null): string | null {
  return present(id)?.toLowerCase() ?? null;
}

// --- Meta -------------------------------------------------------------------

/** Meta's customer-information parameters, each a SHA-256 hex digest. */
export interface MetaUserData {
  em?: string;
  ph?: string;
  fn?: string;
  ln?: string;
  ct?: string;
  country?: string;
  external_id?: string;
}

/**
 * The account as Meta's customer-information parameters. Email trimmed and
 * lowercased; phone as digits with the country code and no leading zero;
 * names lowercased without punctuation; city lowercased without punctuation,
 * symbols or spaces; country the lowercase two-letter code; the account id
 * trimmed and lowercased.
 */
export async function metaUserData(account: AdAccount): Promise<MetaUserData> {
  const email = present(account.email)?.toLowerCase() ?? null;
  const phone = present(account.phone)?.replace(/^0+/, "") ?? null;
  const name = (value: string | null) =>
    present(value)?.toLowerCase().replace(PUNCTUATION_AND_SYMBOLS, "").trim() ??
    null;
  const city =
    present(account.city)
      ?.toLowerCase()
      .replace(PUNCTUATION_AND_SYMBOLS, "")
      .replace(/\s+/g, "") ?? null;
  const country = present(account.countryCode)?.toLowerCase() ?? null;

  const [em, ph, fn, ln, ct, countryHash, externalId] = await Promise.all([
    hashed(email),
    hashed(phone),
    hashed(name(account.firstName)),
    hashed(name(account.lastName)),
    hashed(city),
    hashed(country),
    hashed(normalisedAccountId(account.id)),
  ]);
  return {
    ...(em && { em }),
    ...(ph && { ph }),
    ...(fn && { fn }),
    ...(ln && { ln }),
    ...(ct && { ct }),
    ...(countryHash && { country: countryHash }),
    ...(externalId && { external_id: externalId }),
  };
}

// --- Reddit -----------------------------------------------------------------

/** The hashed match keys of a Reddit Conversions API `user`, each SHA-256 hex. */
export interface RedditUserData {
  email?: string;
  phone_number?: string;
  external_id?: string;
}

/**
 * Reddit's canonical email: lowercased, then in the local part everything
 * from the first `+` dropped and every `.` removed.
 */
function redditEmail(email: string | null): string | null {
  const normalised = present(email)?.toLowerCase();
  if (normalised === undefined) return null;
  const at = normalised.lastIndexOf("@");
  const local = normalised.slice(0, at).split("+")[0].replaceAll(".", "");
  return `${local}${normalised.slice(at)}`;
}

/** A phone number as E.164: `+` and the digits, country code first. */
function e164(phone: string | null): string | null {
  const digits = present(phone);
  return digits === null ? null : `+${digits}`;
}

/**
 * The account as the hashed match keys of Reddit's Conversions API `user`:
 * email in Reddit's canonical form, phone in E.164, the account id trimmed and
 * lowercased. Reddit takes no name or address.
 */
export async function redditUserData(
  account: AdAccount,
): Promise<RedditUserData> {
  const [email, phone, externalId] = await Promise.all([
    hashed(redditEmail(account.email)),
    hashed(e164(account.phone)),
    hashed(normalisedAccountId(account.id)),
  ]);
  return {
    ...(email && { email }),
    ...(phone && { phone_number: phone }),
    ...(externalId && { external_id: externalId }),
  };
}

// --- Google -----------------------------------------------------------------

/** The address part of Google's `user_data`: names hashed, city and country plain. */
export interface GoogleUserAddress {
  sha256_first_name?: string;
  sha256_last_name?: string;
  city?: string;
  country?: string;
}

/** Google's enhanced-conversions `user_data`, with the pre-hashed fields. */
export interface GoogleUserData {
  sha256_email_address?: string;
  sha256_phone_number?: string;
  address?: GoogleUserAddress;
}

const GMAIL_DOMAINS: ReadonlySet<string> = new Set(["gmail.com", "googlemail.com"]);

/**
 * Google's normalised email: lowercased with every space removed, and the
 * dots removed from the local part of a gmail.com or googlemail.com address.
 */
function googleEmail(email: string | null): string | null {
  const normalised = present(email)?.toLowerCase().replace(/\s/g, "");
  if (normalised === undefined) return null;
  const at = normalised.lastIndexOf("@");
  const domain = normalised.slice(at + 1);
  if (!GMAIL_DOMAINS.has(domain)) return normalised;
  return `${normalised.slice(0, at).replaceAll(".", "")}@${domain}`;
}

/** Google's normalised name or city: lowercased, without digits or symbols. */
function googleText(value: string | null): string | null {
  const cleaned =
    present(value)?.toLowerCase().replace(DIGITS_PUNCTUATION_AND_SYMBOLS, "").trim() ??
    "";
  return cleaned === "" ? null : cleaned;
}

/**
 * The account as Google's enhanced-conversions `user_data`. Email and phone
 * (E.164) hashed; under `address`, the names hashed and the city and country
 * sent plain, the country as the uppercase two-letter code. `address` is left
 * out when none of its parts is known.
 */
export async function googleUserData(
  account: AdAccount,
): Promise<GoogleUserData> {
  const [email, phone, firstName, lastName] = await Promise.all([
    hashed(googleEmail(account.email)),
    hashed(e164(account.phone)),
    hashed(googleText(account.firstName)),
    hashed(googleText(account.lastName)),
  ]);
  const city = googleText(account.city);
  const country = present(account.countryCode)?.toUpperCase();
  const address: GoogleUserAddress = {
    ...(firstName && { sha256_first_name: firstName }),
    ...(lastName && { sha256_last_name: lastName }),
    ...(city && { city }),
    ...(country && { country }),
  };
  return {
    ...(email && { sha256_email_address: email }),
    ...(phone && { sha256_phone_number: phone }),
    ...(Object.keys(address).length > 0 && { address }),
  };
}
