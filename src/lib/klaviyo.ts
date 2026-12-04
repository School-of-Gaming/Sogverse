import "server-only";
import { z } from "zod";

/*
 * **Klaviyo's API, the one client.** A landing page's email sign-up writes a
 * profile and a list subscription; the parent sync (`src/lib/klaviyo-sync/`)
 * keeps every parent's profile, list memberships and events up to date and
 * deletes the profile of a parent who is gone; a parent's own settings read and
 * change their email marketing standing.
 *
 * **A known person is written to by their Klaviyo id.** Klaviyo matches a
 * write that names a person by address or external id to whichever profile it
 * finds, creating one when it finds none, so two such writes racing each other
 * make two profiles for one person. Every function here that writes about a
 * person Sogverse knows takes a `KlaviyoProfileId`, and only a few things can
 * produce one: the parent sync's binder, which is the only code that may create
 * a parent's profile, the binding Sogverse stores for each parent, and the
 * landing page's own profile write. The functions that name a person by
 * address or external id are kept for those producers alone, and a unit test
 * holds every other module to the id.
 *
 * Every write is idempotent, so a caller that failed part-way can simply be
 * retried.
 *
 * The private key's scopes, all of them needed: Profiles read and write,
 * Lists write, Subscriptions write, Events write, Data Privacy write.
 */

const KLAVIYO_API_BASE = "https://a.klaviyo.com/api";

/**
 * The API revision every call is pinned to. Klaviyo versions its API by date
 * and answers each call in the shape of the revision it names, so a newer
 * revision is adopted on purpose, by changing this one value.
 */
export const KLAVIYO_REVISION = "2026-10-15";

/** The JSON:API media type Klaviyo's endpoints take and answer in. */
const JSON_API = "application/vnd.api+json";

/**
 * Five seconds per call, then give up: a visitor's pending button is waiting
 * on the sign-up's answer, and a hung Klaviyo would otherwise hold it until
 * the platform's own limit. The sync shares it, since a call that has not
 * answered in five seconds is better retried from its outbox row.
 */
const REQUEST_TIMEOUT_MS = 5_000;

const KEY_VAR = "KLAVIYO_PRIVATE_API_KEY";

/** Whether this environment has a Klaviyo key at all. */
export function isKlaviyoConfigured(): boolean {
  return (process.env[KEY_VAR]?.trim() ?? "") !== "";
}

function getApiKey(): string {
  const key = process.env[KEY_VAR];
  if (!key) {
    throw new Error(`Missing ${KEY_VAR} environment variable`);
  }
  return key;
}

/**
 * Each error's `code` and `title` from a Klaviyo error body — stable labels,
 * never the visitor's words. Its `detail`, `source` and `meta` are free text
 * that can quote the address it refused, so they are never read — save the
 * one id a 409's `meta` names, read by the profile create alone.
 */
function errorLabels(answer: unknown): string[] {
  const errors = isRecord(answer) ? answer.errors : undefined;
  if (!Array.isArray(errors)) return [];
  return errors.map((error: unknown) => `${label(error, "code")}: ${label(error, "title")}`);
}

function label(error: unknown, name: "code" | "title"): string {
  const value = isRecord(error) ? error[name] : undefined;
  return typeof value === "string" ? value : "?";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * One call to Klaviyo's API, resolving on any 2xx with the answer's JSON body
 * (null for an empty one), and aborted after `REQUEST_TIMEOUT_MS`. Any other
 * answer — a 429 included, which the caller's retry handles like any other
 * failure — is logged as the path, its HTTP status and each error's code and
 * title, nothing Klaviyo writes in free text, and thrown as a fixed message
 * carrying the same. The path is logged without its query, which can carry
 * the id being looked up.
 */
async function klaviyoCall(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<unknown> {
  return (await klaviyoAnswer(method, path, body, [])).answer;
}

/**
 * `klaviyoCall`, answering a status the caller names in `expected` with its
 * body rather than throwing: a 404 for an id Klaviyo no longer holds, a 409
 * for an address it already holds.
 */
async function klaviyoAnswer(
  method: "GET" | "POST",
  path: string,
  body: unknown,
  expected: readonly number[],
): Promise<{ status: number; answer: unknown }> {
  const response = await fetch(`${KLAVIYO_API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Klaviyo-API-Key ${getApiKey()}`,
      revision: KLAVIYO_REVISION,
      Accept: JSON_API,
      ...(body === undefined ? {} : { "Content-Type": JSON_API }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const route = path.split("?")[0];
  if (!response.ok && expected.includes(response.status)) {
    return { status: response.status, answer: await response.json().catch(() => null) };
  }
  if (!response.ok) {
    const answer: unknown = await response.json().catch(() => null);
    const labels = errorLabels(answer).join("; ");
    console.error("Klaviyo API error:", route, response.status, labels);
    throw new Error(
      `Klaviyo ${route} answered ${response.status}${labels === "" ? "" : ` (${labels})`}`,
    );
  }
  const text = await response.text().catch(() => "");
  if (text === "") return { status: response.status, answer: null };
  try {
    return { status: response.status, answer: JSON.parse(text) as unknown };
  } catch {
    return { status: response.status, answer: null };
  }
}

/**
 * **Klaviyo's own id for a profile**, branded so that a write about a known
 * person cannot be handed an address or a Sogverse id in its place. Parsed out
 * of Klaviyo's own answers here, and out of the binding the sync stores.
 */
export const klaviyoProfileId = z.string().min(1).brand<"KlaviyoProfileId">();
export type KlaviyoProfileId = z.infer<typeof klaviyoProfileId>;

/** A custom property's value: what Klaviyo can store and segment on. */
export type KlaviyoPropertyValue =
  | string
  | number
  | boolean
  | null
  | readonly string[]
  | readonly number[]
  | readonly Readonly<Record<string, string | number | boolean | null>>[];

/** What a profile write sets; an omitted attribute leaves the stored one as it is. */
interface KlaviyoProfileAttributes {
  email: string;
  firstName?: string;
  lastName?: string;
  /** E.164; `null` clears the stored number, omitted leaves it. */
  phoneNumber?: string | null;
  /** The language the person reads us in, as Klaviyo's own `locale` attribute. */
  locale?: string;
  /** ISO 3166 country code; `null` clears it, omitted leaves it. */
  country?: string | null;
  /** Custom profile properties, merged into the profile's own; `null` clears one. */
  properties: Readonly<Record<string, KlaviyoPropertyValue>>;
}

/** A known person's profile: the attributes, and the Sogverse id it carries. */
interface KlaviyoAccountProfile extends KlaviyoProfileAttributes {
  /** Sogverse's id for the person, written as Klaviyo's external id. */
  externalId: string;
}

function profileImportBody(
  profile: KlaviyoProfileAttributes & { externalId?: string },
  id?: KlaviyoProfileId,
) {
  return {
    data: {
      type: "profile",
      ...(id === undefined ? {} : { id }),
      attributes: {
        email: profile.email,
        ...(profile.externalId === undefined ? {} : { external_id: profile.externalId }),
        ...(profile.firstName === undefined ? {} : { first_name: profile.firstName }),
        ...(profile.lastName === undefined ? {} : { last_name: profile.lastName }),
        ...(profile.phoneNumber === undefined ? {} : { phone_number: profile.phoneNumber }),
        ...(profile.locale === undefined ? {} : { locale: profile.locale }),
        ...(profile.country === undefined ? {} : { location: { country: profile.country } }),
        properties: profile.properties,
      },
    },
  };
}

/**
 * **By address — the landing page's form only.** Create the profile holding
 * this address, or update the one Klaviyo already holds for it (201 and 200,
 * alike here), and answer its Klaviyo id. It sets attributes only, subscribing
 * is a separate call, and it leaves every attribute it is not sent untouched.
 */
export async function upsertKlaviyoProfile(
  profile: KlaviyoProfileAttributes,
): Promise<KlaviyoProfileId | null> {
  return dataId(await klaviyoCall("POST", "/profile-import", profileImportBody(profile)));
}

/**
 * Write a known person's whole profile onto the profile with this Klaviyo id,
 * its address and external id included: an address that changed in Sogverse
 * moves across rather than splitting the person in two. Answers `"missing"`
 * when Klaviyo no longer holds that profile (404), so the caller can bind the
 * person afresh. An address another profile already holds is refused, and
 * throws.
 */
export async function updateKlaviyoProfile(
  id: KlaviyoProfileId,
  profile: KlaviyoAccountProfile,
): Promise<"updated" | "missing"> {
  const { status } = await klaviyoAnswer(
    "POST",
    "/profile-import",
    profileImportBody(profile, id),
    [404],
  );
  return status === 404 ? "missing" : "updated";
}

function dataId(answer: unknown): KlaviyoProfileId | null {
  const data = isRecord(answer) ? answer.data : undefined;
  const parsed = klaviyoProfileId.safeParse(isRecord(data) ? data.id : undefined);
  return parsed.success ? parsed.data : null;
}

/**
 * **By address — the binder only.** Create a profile holding this address and
 * nothing else, or find the one Klaviyo already holds for it: a create with no
 * external id is refused (409) for an address Klaviyo holds, naming the profile
 * that holds it. Never sent with an external id, which makes Klaviyo create a
 * second profile at an address it already holds.
 */
export async function createKlaviyoProfileByEmail(
  email: string,
): Promise<{ id: KlaviyoProfileId; created: boolean }> {
  const { status, answer } = await klaviyoAnswer(
    "POST",
    "/profiles",
    { data: { type: "profile", attributes: { email } } },
    [409],
  );
  const id = status === 409 ? duplicateProfileId(answer) : dataId(answer);
  if (id === null) {
    throw new Error(`Klaviyo /profiles answered ${status} with no profile id`);
  }
  return { id, created: status !== 409 };
}

/**
 * The id of the profile a 409 names as already holding the address. The one
 * field of an error's `meta` ever read: it is Klaviyo's id, never the address.
 */
function duplicateProfileId(answer: unknown): KlaviyoProfileId | null {
  const errors = isRecord(answer) ? answer.errors : undefined;
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
  const meta = isRecord(first) ? first.meta : undefined;
  const parsed = klaviyoProfileId.safeParse(
    isRecord(meta) ? meta.duplicate_profile_id : undefined,
  );
  return parsed.success ? parsed.data : null;
}

/** Which profile a read asks for: the one under this external id, or this address. */
type KlaviyoProfileKey = { externalId: string } | { email: string };

/** The `/profiles` filter matching the profile `by` names. */
function profileFilter(by: KlaviyoProfileKey): string {
  const condition =
    "externalId" in by ? `equals(external_id,"${by.externalId}")` : `equals(email,"${by.email}")`;
  return encodeURIComponent(condition);
}

/** A profile found by a lookup: its Klaviyo id and the external id it carries. */
export interface KlaviyoProfileMatch {
  id: KlaviyoProfileId;
  /** Null when the profile carries none. */
  externalId: string | null;
}

/**
 * **By external id — the binder only.** The profile carrying `externalId`, or
 * null when Klaviyo holds none: a profile written under a parent's Sogverse id
 * before Sogverse stored which profile is whose.
 */
export async function findKlaviyoProfileByExternalId(
  externalId: string,
): Promise<KlaviyoProfileMatch | null> {
  const answer = await klaviyoCall(
    "GET",
    `/profiles?filter=${profileFilter({ externalId })}&fields[profile]=external_id&page[size]=1`,
  );
  const data = isRecord(answer) ? answer.data : undefined;
  const first: unknown = Array.isArray(data) ? data[0] : undefined;
  if (!isRecord(first)) return null;
  const id = klaviyoProfileId.safeParse(first.id);
  if (!id.success) return null;
  return { id: id.data, externalId: externalIdOf(first) };
}

function externalIdOf(resource: Record<string, unknown>): string | null {
  const externalId = isRecord(resource.attributes) ? resource.attributes.external_id : undefined;
  return typeof externalId === "string" && externalId !== "" ? externalId : null;
}

/** A profile's email marketing standing, as Klaviyo holds it. */
export interface KlaviyoEmailMarketing {
  profileId: KlaviyoProfileId;
  /** The address the profile holds, to tell whether it is the one being subscribed. */
  email: string | null;
  /** `SUBSCRIBED`, `UNSUBSCRIBED` or `NEVER_SUBSCRIBED`. */
  consent: string | null;
  /**
   * Any global suppression — an unsubscribe, a bounce, an invalid address, a
   * spam complaint, a hand suppression. A subscribe call lifts some of these,
   * so a caller that must respect them has to read this first.
   */
  suppressed: boolean;
  /**
   * The custom source of the consent standing now — Klaviyo stores a
   * subscribe call's `custom_source` as the profile's `custom_method_detail`,
   * and a later subscription replaces it with its own. Null when none was given.
   */
  source: string | null;
}

/** A profile read by its Klaviyo id: its email marketing standing and the external id it carries. */
export interface KlaviyoProfileRead extends KlaviyoEmailMarketing {
  externalId: string | null;
}

/** A profile resource Klaviyo answered, read with its subscriptions. */
function profileRead(resource: unknown): KlaviyoProfileRead | null {
  if (!isRecord(resource)) return null;
  const id = klaviyoProfileId.safeParse(resource.id);
  if (!id.success) return null;

  const attributes = isRecord(resource.attributes) ? resource.attributes : {};
  const subscriptions = isRecord(attributes.subscriptions) ? attributes.subscriptions : {};
  const email = isRecord(subscriptions.email) ? subscriptions.email : {};
  const marketing = isRecord(email.marketing) ? email.marketing : {};
  const suppression = Array.isArray(marketing.suppression) ? marketing.suppression : [];
  return {
    profileId: id.data,
    email: typeof attributes.email === "string" ? attributes.email : null,
    externalId: externalIdOf(resource),
    consent: typeof marketing.consent === "string" ? marketing.consent : null,
    suppressed: marketing.can_receive_email_marketing === false || suppression.length > 0,
    source:
      typeof marketing.custom_method_detail === "string" && marketing.custom_method_detail !== ""
        ? marketing.custom_method_detail
        : null,
  };
}

/**
 * The profile with this Klaviyo id — its address, external id and email
 * marketing standing — or `"missing"` when Klaviyo no longer holds it (404).
 */
export async function readKlaviyoProfile(
  id: KlaviyoProfileId,
): Promise<KlaviyoProfileRead | "missing"> {
  const { status, answer } = await klaviyoAnswer(
    "GET",
    `/profiles/${encodeURIComponent(id)}?additional-fields[profile]=subscriptions`,
    undefined,
    [404],
  );
  if (status === 404) return "missing";
  const read = profileRead(isRecord(answer) ? answer.data : undefined);
  if (read === null) throw new Error("Klaviyo answered a profile read with no profile");
  return read;
}

/**
 * **By external id or address.** The email marketing standing of the profile
 * with this external id or this address, or null when Klaviyo holds none.
 */
export async function findKlaviyoEmailMarketing(
  by: KlaviyoProfileKey,
): Promise<KlaviyoEmailMarketing | null> {
  const answer = await klaviyoCall(
    "GET",
    `/profiles?filter=${profileFilter(by)}&additional-fields[profile]=subscriptions&page[size]=1`,
  );
  const data = isRecord(answer) ? answer.data : undefined;
  return profileRead(Array.isArray(data) ? data[0] : undefined);
}

/**
 * Ask Klaviyo to delete a profile and everything it holds about it — events,
 * consent and list memberships included. Klaviyo queues the job (202) and
 * deletes it shortly after; asking twice is harmless.
 */
export async function requestKlaviyoProfileDeletion(profileId: KlaviyoProfileId): Promise<void> {
  await klaviyoCall("POST", "/data-privacy-deletion-jobs", {
    data: {
      type: "data-privacy-deletion-job",
      attributes: {
        profile: { data: { type: "profile", id: profileId, attributes: {} } },
      },
    },
  });
}

/**
 * Add a profile to a list, by both their Klaviyo ids (204). Membership only:
 * it subscribes nobody, and adding a profile already on the list is a no-op,
 * so it is safe to repeat on every sync.
 */
export async function addKlaviyoProfileToList(
  listId: string,
  profileId: KlaviyoProfileId,
): Promise<void> {
  await klaviyoCall("POST", `/lists/${encodeURIComponent(listId)}/relationships/profiles`, {
    data: [{ type: "profile", id: profileId }],
  });
}

export interface KlaviyoEvent {
  /** The metric's name, which Klaviyo creates on first use. */
  metric: string;
  /** Klaviyo records one event per (profile, metric, unique id): a resend is dropped. */
  uniqueId: string;
  /** When it happened, ISO 8601. */
  time: string;
  properties: Readonly<Record<string, KlaviyoPropertyValue>>;
}

function eventBody(profile: Readonly<Record<string, unknown>>, event: KlaviyoEvent) {
  return {
    data: {
      type: "event",
      attributes: {
        properties: event.properties,
        time: event.time,
        unique_id: event.uniqueId,
        metric: { data: { type: "metric", attributes: { name: event.metric } } },
        profile: { data: { type: "profile", ...profile } },
      },
    },
  };
}

/**
 * Record one event on the profile with this Klaviyo id, named by the id alone
 * (202: validated and queued). Klaviyo drops an event for an id it no longer
 * holds without a word, so the caller must know the profile is there.
 */
export async function createKlaviyoProfileEvent(
  profileId: KlaviyoProfileId,
  event: KlaviyoEvent,
): Promise<void> {
  await klaviyoCall("POST", "/events", eventBody({ id: profileId }, event));
}

/**
 * **By address — the landing page's guide claim only.** Record one event on
 * the profile holding this address (202: validated and queued), together with
 * the external id when one is given; an address alone is a profile no account
 * owns, as a guide claim makes.
 */
export async function createKlaviyoEvent(
  profile: { email: string; externalId?: string },
  event: KlaviyoEvent,
): Promise<void> {
  const attributes = {
    email: profile.email,
    ...(profile.externalId === undefined ? {} : { external_id: profile.externalId }),
  };
  await klaviyoCall("POST", "/events", eventBody({ attributes }, event));
}

interface KlaviyoMarketingSubscription {
  /** The list to join too; omitted, the profile is subscribed to email marketing alone. */
  listId?: string;
  /** Recorded on the consent record: where the person gave it. */
  customSource: string;
}

/**
 * A subscription job's body: the profile named by `identity` (its Klaviyo id,
 * or nothing beyond the address), with the address Klaviyo requires either way.
 */
function subscriptionJob(
  kind: "create" | "delete",
  identity: { id: KlaviyoProfileId } | Record<string, never>,
  email: string,
  options: { listId?: string; customSource?: string },
) {
  const consent = kind === "create" ? "SUBSCRIBED" : "UNSUBSCRIBED";
  return {
    data: {
      type: `profile-subscription-bulk-${kind}-job`,
      attributes: {
        ...(options.customSource === undefined ? {} : { custom_source: options.customSource }),
        profiles: {
          data: [
            {
              type: "profile",
              ...identity,
              attributes: { email, subscriptions: { email: { marketing: { consent } } } },
            },
          ],
        },
      },
      ...(options.listId === undefined
        ? {}
        : { relationships: { list: { data: { type: "list", id: options.listId } } } }),
    },
  };
}

/**
 * Subscribe the profile with this Klaviyo id to email marketing, and to the
 * list when one is named. Klaviyo requires the address alongside the id and
 * rewrites the profile's address to the one sent, so `email` must be the
 * address the profile holds. Queued (202). On a single opt-in list the
 * profile is subscribed at once with no confirmation mail, and one that had
 * unsubscribed is subscribed again: the call lifts its suppression.
 */
export async function subscribeKlaviyoProfileById(
  profileId: KlaviyoProfileId,
  email: string,
  subscription: KlaviyoMarketingSubscription,
): Promise<void> {
  await klaviyoCall(
    "POST",
    "/profile-subscription-bulk-create-jobs",
    subscriptionJob("create", { id: profileId }, email, subscription),
  );
}

/**
 * Unsubscribe the profile with this Klaviyo id from email marketing — from the
 * list alone when one is named, globally when none is. Klaviyo requires the
 * address alongside the id, and one the profile does not hold makes a new
 * profile there, so `email` must be the address it holds. Queued (202);
 * asking twice is harmless.
 */
export async function unsubscribeKlaviyoProfileById(
  profileId: KlaviyoProfileId,
  email: string,
  listId?: string,
): Promise<void> {
  await klaviyoCall(
    "POST",
    "/profile-subscription-bulk-delete-jobs",
    subscriptionJob("delete", { id: profileId }, email, { listId }),
  );
}

/**
 * **By address.** Subscribe `email` to email marketing, and to the list when
 * one is named; Klaviyo matches the address to a profile, or creates one.
 * Queued (202). On a single opt-in list the address is subscribed at once with
 * no confirmation mail, and an address that had unsubscribed is subscribed
 * again: the call lifts its suppression. With no list, the Klaviyo account's
 * default opt-in setting decides whether a confirmation mail goes.
 */
export async function subscribeKlaviyoProfile(
  subscription: KlaviyoMarketingSubscription & { email: string },
): Promise<void> {
  await klaviyoCall(
    "POST",
    "/profile-subscription-bulk-create-jobs",
    subscriptionJob("create", {}, subscription.email, subscription),
  );
}

/**
 * **By address.** Unsubscribe `email` from email marketing altogether — no
 * list named, so the unsubscribe is global. Queued (202); asking twice is
 * harmless.
 */
export async function unsubscribeKlaviyoProfile(email: string): Promise<void> {
  await klaviyoCall(
    "POST",
    "/profile-subscription-bulk-delete-jobs",
    subscriptionJob("delete", {}, email, {}),
  );
}
