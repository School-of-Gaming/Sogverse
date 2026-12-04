import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KlaviyoParentSnapshot } from "@/lib/klaviyo-sync/snapshot.contracts";

/**
 * The Klaviyo drain against a scripted outbox and binding, and a small fake
 * of Klaviyo's profiles. Pinned: an unconfigured environment claims nothing;
 * a bound parent is written by their bound id and nothing else; an unbound
 * one is bound — to the profile carrying their Sogverse id, else a new one
 * made from their address alone, else the profile already holding the
 * address unless another Sogverse account's id is on it — and a concurrent
 * bind's id wins; a bound profile Klaviyo no longer holds is unbound and bound
 * afresh in the same sync; a subscribed parent whose address moves stays
 * subscribed at the new one unless it had unsubscribed there, through a carry
 * owed on the outbox row that a failed sync leaves for its retry; a gone parent's
 * profile is deleted by the bound id and unbound; every row's failure is its
 * own; and an event is sent by the bound id only once Klaviyo is seen to hold
 * that profile at the parent's address, with a subscription only for a
 * ticked account creation or a yes to a product's mailing ask.
 */

interface FakeProfile {
  email: string;
  externalId: string | null;
  consent: string;
  suppressed: boolean;
}

/** Klaviyo's profiles, by Klaviyo id. */
const store = new Map<string, FakeProfile>();
/** The standing an address keeps in Klaviyo whatever profile holds it: consent belongs to the address. */
const addressStanding = new Map<string, { consent: string; suppressed: boolean }>();
let created = 0;

function read(id: string) {
  const held = store.get(id);
  return held === undefined
    ? ("missing" as const)
    : { profileId: id, source: null, ...held };
}

const klaviyo = {
  isKlaviyoConfigured: vi.fn(() => true),
  findKlaviyoProfileByExternalId: vi.fn(async (externalId: string) => {
    const found = [...store].find(([, held]) => held.externalId === externalId);
    return found === undefined ? null : { id: found[0], externalId };
  }),
  createKlaviyoProfileByEmail: vi.fn(async (email: string) => {
    const held = [...store].find(([, profile]) => profile.email === email);
    if (held !== undefined) return { id: held[0], created: false };
    const id = `kl-new-${++created}`;
    store.set(id, { email, externalId: null, consent: "NEVER_SUBSCRIBED", suppressed: false });
    return { id, created: true };
  }),
  readKlaviyoProfile: vi.fn(async (id: string) => read(id)),
  updateKlaviyoProfile: vi.fn(async (id: string, profile: { email: string; externalId: string }) => {
    const held = store.get(id);
    if (held === undefined) return "missing" as const;
    if (held.email !== profile.email) {
      Object.assign(
        held,
        addressStanding.get(profile.email) ?? { consent: "NEVER_SUBSCRIBED", suppressed: false },
      );
    }
    held.email = profile.email;
    held.externalId = profile.externalId;
    return "updated" as const;
  }),
  addKlaviyoProfileToList: vi.fn(async () => undefined),
  requestKlaviyoProfileDeletion: vi.fn(async () => undefined),
  createKlaviyoProfileEvent: vi.fn(async () => undefined),
  subscribeKlaviyoProfileById: vi.fn(async () => undefined),
};
vi.mock("@/lib/klaviyo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/klaviyo")>()),
  ...klaviyo,
}));

interface RpcArgs extends Record<string, unknown> {
  p_customer_ids?: string[];
  p_customer_id?: string;
  p_klaviyo_profile_id?: string;
}
type Rpc = (name: string, args: RpcArgs) => { data: unknown; error: unknown };
let rpcHandler: Rpc;
const rpcCalls: [string, RpcArgs][] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (name: string, args: RpcArgs = {}) => {
      rpcCalls.push([name, args]);
      return rpcHandler(name, args);
    },
  }),
}));

const { drainKlaviyoSync } = await import("@/lib/klaviyo-sync/sync.server");

const KEPT = "11111111-1111-4111-8111-111111111111";
const GONE = "22222222-2222-4222-8222-222222222222";
const TICKED = "33333333-3333-4333-8333-333333333333";

function emailOf(id: string) {
  return `${id}@example.com`;
}

function snapshot(id: string, consent: boolean | null = null): KlaviyoParentSnapshot {
  return {
    profile: {
      id,
      email: emailOf(id),
      first_name: "Aino",
      last_name: "Virtanen",
      phone: null,
      locale: "en",
      spoken_languages: [],
      currency: null,
      created_at: "2026-08-01T10:00:00+00:00",
      email_verified_at: null,
      home_location: null,
    },
    attribution: {
      utm_source: null,
      utm_medium: null,
      utm_campaign: null,
      utm_content: null,
      utm_term: null,
      signup_intent_kind: null,
      signup_intent_id: null,
      registration_marketing_consent: consent,
    },
    gamers: [],
    participations: [],
    subscriptions: [],
    payments: { first_at: null, last_at: null, lifetime_cents: {} },
  };
}

/** Which Klaviyo id each parent is bound to: the database's binding. */
const bindings = new Map<string, string>();
/** The parents whose profile outbox row owes a consent carry. */
const carries = new Set<string>();

/** A Klaviyo profile, and the parent bound to it when one is named. */
function holds(id: string, profile: Partial<FakeProfile> & { email: string }, boundTo?: string) {
  store.set(id, { externalId: null, consent: "NEVER_SUBSCRIBED", suppressed: false, ...profile });
  if (boundTo !== undefined) bindings.set(boundTo, id);
}

/** An outbox handing out its jobs once, then nothing. */
function outbox({
  profiles = [] as { customer_id: string; seq: number }[],
  events = [] as { event_id: string; kind: string; customer_id: string }[],
  eventRows = [] as Record<string, unknown>[],
  snapshots = [] as KlaviyoParentSnapshot[],
  unboundFiled = 0,
  /** The id a concurrent sync bound the parent to, between the find and the bind. */
  boundMeanwhile = undefined as string | undefined,
}) {
  let profileClaims = 0;
  let eventClaims = 0;
  rpcHandler = (name, args) => {
    switch (name) {
      case "claim_klaviyo_profile_jobs":
        return {
          data:
            profileClaims++ === 0
              ? profiles.map((job) => ({
                  ...job,
                  consent_carry_owed: carries.has(job.customer_id),
                }))
              : [],
          error: null,
        };
      case "record_klaviyo_consent_carry":
        carries.add(args.p_customer_id ?? "");
        return { data: null, error: null };
      case "settle_klaviyo_consent_carry":
        carries.delete(args.p_customer_id ?? "");
        return { data: null, error: null };
      case "claim_klaviyo_event_jobs":
        return { data: eventClaims++ === 0 ? events : [], error: null };
      case "file_unbound_klaviyo_parents_with_due_events":
        return { data: eventClaims === 0 ? unboundFiled : 0, error: null };
      case "get_klaviyo_parent_snapshots": {
        const ids = args.p_customer_ids ?? [];
        return {
          data: snapshots
            .filter((s) => ids.includes(s.profile.id))
            .map((s) => ({ customer_id: s.profile.id, snapshot: s })),
          error: null,
        };
      }
      case "get_klaviyo_profile_links": {
        const ids = args.p_customer_ids ?? [];
        return {
          data: [...bindings]
            .filter(([customerId]) => ids.includes(customerId))
            .map(([customer_id, klaviyo_profile_id]) => ({ customer_id, klaviyo_profile_id })),
          error: null,
        };
      }
      case "bind_klaviyo_profile": {
        const customerId = args.p_customer_id ?? "";
        if (boundMeanwhile !== undefined) bindings.set(customerId, boundMeanwhile);
        const holder = [...bindings].find(([, id]) => id === args.p_klaviyo_profile_id);
        if (holder !== undefined && holder[0] !== customerId) {
          return { data: null, error: { code: "23505", message: "already bound" } };
        }
        if (!bindings.has(customerId)) bindings.set(customerId, args.p_klaviyo_profile_id ?? "");
        return { data: bindings.get(customerId), error: null };
      }
      case "unbind_klaviyo_profile": {
        const customerId = args.p_customer_id ?? "";
        const removed = bindings.get(customerId) === args.p_klaviyo_profile_id;
        if (removed) bindings.delete(customerId);
        return { data: removed, error: null };
      }
      case "get_klaviyo_events":
        return { data: eventRows, error: null };
      default:
        return { data: false, error: null };
    }
  };
}

function calls(name: string) {
  return rpcCalls.filter(([called]) => called === name).map(([, args]) => args);
}

beforeEach(() => {
  rpcCalls.length = 0;
  store.clear();
  addressStanding.clear();
  bindings.clear();
  carries.clear();
  created = 0;
  vi.clearAllMocks();
  klaviyo.isKlaviyoConfigured.mockReturnValue(true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("KLAVIYO_MARKETING_CONSENT_LIST_ID", "list-consent");
  vi.stubEnv("KLAVIYO_ACCOUNT_LIST_ID", "list-account");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("drainKlaviyoSync: profiles", () => {
  it("claims nothing where Klaviyo is not configured", async () => {
    klaviyo.isKlaviyoConfigured.mockReturnValue(false);
    outbox({ profiles: [{ customer_id: KEPT, seq: 1 }] });

    const result = await drainKlaviyoSync();

    expect(result.notConfigured).toBe(true);
    expect(rpcCalls).toHaveLength(0);
  });

  it("writes a bound parent by their bound id alone, and deletes and unbinds a gone one", async () => {
    holds("kl-kept", { email: emailOf(KEPT), externalId: KEPT }, KEPT);
    holds("kl-gone", { email: emailOf(GONE), externalId: GONE }, GONE);
    outbox({
      profiles: [
        { customer_id: KEPT, seq: 3 },
        { customer_id: GONE, seq: 1 },
      ],
      snapshots: [snapshot(KEPT)],
    });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ profilesSynced: 1, profilesDeleted: 1, failed: 0 });
    expect(klaviyo.updateKlaviyoProfile).toHaveBeenCalledWith(
      "kl-kept",
      expect.objectContaining({ externalId: KEPT, email: emailOf(KEPT) }),
    );
    expect(klaviyo.findKlaviyoProfileByExternalId).not.toHaveBeenCalled();
    expect(klaviyo.createKlaviyoProfileByEmail).not.toHaveBeenCalled();
    expect(calls("bind_klaviyo_profile")).toEqual([]);
    expect(klaviyo.addKlaviyoProfileToList).toHaveBeenCalledWith("list-account", "kl-kept");
    expect(klaviyo.requestKlaviyoProfileDeletion).toHaveBeenCalledWith("kl-gone");
    expect(calls("unbind_klaviyo_profile")).toEqual([
      { p_customer_id: GONE, p_klaviyo_profile_id: "kl-gone" },
    ]);
    expect(calls("finish_klaviyo_profile_job")).toEqual([
      { p_customer_id: KEPT, p_seq: 3 },
      { p_customer_id: GONE, p_seq: 1 },
    ]);
  });

  it("deletes a gone parent who was never bound by the profile under their Sogverse id", async () => {
    holds("kl-legacy", { email: emailOf(GONE), externalId: GONE });
    outbox({ profiles: [{ customer_id: GONE, seq: 1 }] });

    await drainKlaviyoSync();

    expect(klaviyo.findKlaviyoProfileByExternalId).toHaveBeenCalledWith(GONE);
    expect(klaviyo.requestKlaviyoProfileDeletion).toHaveBeenCalledWith("kl-legacy");
    expect(calls("unbind_klaviyo_profile")).toEqual([]);
  });

  it("deletes nothing for a gone parent Klaviyo never held", async () => {
    outbox({ profiles: [{ customer_id: GONE, seq: 1 }] });

    await drainKlaviyoSync();

    expect(klaviyo.requestKlaviyoProfileDeletion).not.toHaveBeenCalled();
    expect(klaviyo.createKlaviyoProfileByEmail).not.toHaveBeenCalled();
    expect(calls("finish_klaviyo_profile_job")).toEqual([{ p_customer_id: GONE, p_seq: 1 }]);
  });

  it("binds an unbound parent to the profile carrying their Sogverse id, creating none", async () => {
    holds("kl-legacy", { email: "old@example.com", externalId: KEPT });
    outbox({ profiles: [{ customer_id: KEPT, seq: 1 }], snapshots: [snapshot(KEPT)] });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ profilesSynced: 1, failed: 0 });
    expect(klaviyo.createKlaviyoProfileByEmail).not.toHaveBeenCalled();
    expect(klaviyo.updateKlaviyoProfile).toHaveBeenCalledWith(
      "kl-legacy",
      expect.objectContaining({ externalId: KEPT, email: emailOf(KEPT) }),
    );
    expect(calls("bind_klaviyo_profile")).toEqual([
      { p_customer_id: KEPT, p_klaviyo_profile_id: "kl-legacy" },
    ]);
  });

  it("creates a profile from the address alone for a parent Klaviyo holds nothing for, then writes and binds it", async () => {
    outbox({ profiles: [{ customer_id: KEPT, seq: 1 }], snapshots: [snapshot(KEPT)] });

    await drainKlaviyoSync();

    expect(klaviyo.createKlaviyoProfileByEmail).toHaveBeenCalledWith(emailOf(KEPT));
    expect(store.get("kl-new-1")).toMatchObject({ email: emailOf(KEPT), externalId: KEPT });
    expect(calls("bind_klaviyo_profile")).toEqual([
      { p_customer_id: KEPT, p_klaviyo_profile_id: "kl-new-1" },
    ]);
    expect(bindings.get(KEPT)).toBe("kl-new-1");
    expect(klaviyo.addKlaviyoProfileToList).toHaveBeenCalledWith("list-account", "kl-new-1");
  });

  it.each([
    ["no external id", null],
    ["Eventbrite's numeric external id", "1234567890"],
  ])(
    "adopts the profile another source made for the address (%s), writing our external id onto it",
    async (_, externalId) => {
      holds("kl-eventbrite", { email: emailOf(KEPT), externalId });
      outbox({ profiles: [{ customer_id: KEPT, seq: 1 }], snapshots: [snapshot(KEPT)] });

      const result = await drainKlaviyoSync();

      expect(result).toMatchObject({ profilesSynced: 1, failed: 0 });
      expect(klaviyo.updateKlaviyoProfile).toHaveBeenCalledWith(
        "kl-eventbrite",
        expect.objectContaining({ externalId: KEPT, email: emailOf(KEPT) }),
      );
      expect(bindings.get(KEPT)).toBe("kl-eventbrite");
    },
  );

  it("fails the row, writing and binding nothing, when the address's profile carries another Sogverse id", async () => {
    holds("kl-prod", { email: emailOf(KEPT), externalId: GONE });
    outbox({ profiles: [{ customer_id: KEPT, seq: 1 }], snapshots: [snapshot(KEPT)] });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ profilesSynced: 0, failed: 1 });
    expect(klaviyo.updateKlaviyoProfile).not.toHaveBeenCalled();
    expect(klaviyo.addKlaviyoProfileToList).not.toHaveBeenCalled();
    expect(calls("bind_klaviyo_profile")).toEqual([]);
    expect(calls("finish_klaviyo_profile_job")).toEqual([
      {
        p_customer_id: KEPT,
        p_seq: 1,
        p_error: "Error: The address's Klaviyo profile carries another Sogverse account's id",
      },
    ]);
  });

  it("writes the profile a concurrent sync bound the parent to, when its bind won", async () => {
    holds("kl-winner", { email: emailOf(KEPT) });
    outbox({
      profiles: [{ customer_id: KEPT, seq: 1 }],
      snapshots: [snapshot(KEPT)],
      boundMeanwhile: "kl-winner",
    });
    klaviyo.createKlaviyoProfileByEmail.mockResolvedValueOnce({ id: "kl-loser", created: true });
    holds("kl-loser", { email: emailOf(KEPT) });

    await drainKlaviyoSync();

    expect(klaviyo.updateKlaviyoProfile.mock.calls.map(([id]) => id)).toEqual([
      "kl-loser",
      "kl-winner",
    ]);
    expect(klaviyo.addKlaviyoProfileToList).toHaveBeenCalledWith("list-account", "kl-winner");
  });

  it("unbinds a bound profile Klaviyo no longer holds and binds the parent afresh in the same sync", async () => {
    bindings.set(KEPT, "kl-deleted");
    outbox({ profiles: [{ customer_id: KEPT, seq: 1 }], snapshots: [snapshot(KEPT)] });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ profilesSynced: 1, failed: 0 });
    expect(calls("unbind_klaviyo_profile")).toEqual([
      { p_customer_id: KEPT, p_klaviyo_profile_id: "kl-deleted" },
    ]);
    expect(klaviyo.createKlaviyoProfileByEmail).toHaveBeenCalledWith(emailOf(KEPT));
    expect(bindings.get(KEPT)).toBe("kl-new-1");
    expect(klaviyo.addKlaviyoProfileToList).toHaveBeenCalledWith("list-account", "kl-new-1");
  });

  it.each(["preview", "production"])(
    "adds a parent to the history lists their seats earn, on %s too",
    async (vercelEnv) => {
      vi.stubEnv("VERCEL_ENV", vercelEnv);
      vi.stubEnv("KLAVIYO_CLUB_LIST_ID", "list-club");
      const club = {
        id: "p1",
        status: "active" as const,
        product: {
          id: "0c8e5d1a-7b42-4e93-a6f0-3d9b2c7e8f14",
          names: [],
          topic: "minecraft_java" as const,
          product_type: "consumer_club" as const,
          billing_mode: "paid" as const,
          delivery_mode: "in_person" as const,
          spoken_language_code: "fi" as const,
          location_name: null,
          start_date: "2026-09-01",
          end_date: null,
          timezone: "Europe/Helsinki",
        },
      };
      holds("kl-kept", { email: emailOf(KEPT), externalId: KEPT }, KEPT);
      outbox({
        profiles: [{ customer_id: KEPT, seq: 1 }],
        snapshots: [{ ...snapshot(KEPT), participations: [club] }],
      });

      await drainKlaviyoSync();

      expect(klaviyo.addKlaviyoProfileToList.mock.calls).toEqual([
        ["list-account", "kl-kept"],
        ["list-club", "kl-kept"],
      ]);
    },
  );

  it("fails the row, writing nothing, when a list it needs is not configured", async () => {
    vi.stubEnv("KLAVIYO_ACCOUNT_LIST_ID", "");
    outbox({ profiles: [{ customer_id: KEPT, seq: 1 }], snapshots: [snapshot(KEPT)] });

    const result = await drainKlaviyoSync();

    expect(result.failed).toBe(1);
    expect(klaviyo.createKlaviyoProfileByEmail).not.toHaveBeenCalled();
    expect(klaviyo.updateKlaviyoProfile).not.toHaveBeenCalled();
    expect(calls("finish_klaviyo_profile_job")).toEqual([
      { p_customer_id: KEPT, p_seq: 1, p_error: "Error: KLAVIYO_ACCOUNT_LIST_ID is not set" },
    ]);
  });

  it("finishes a failed row with a label and goes on to the next", async () => {
    holds("kl-kept", { email: emailOf(KEPT), externalId: KEPT }, KEPT);
    outbox({
      profiles: [
        { customer_id: KEPT, seq: 1 },
        { customer_id: GONE, seq: 1 },
      ],
      snapshots: [snapshot(KEPT)],
    });
    klaviyo.updateKlaviyoProfile.mockRejectedValueOnce(
      new Error("Klaviyo /profile-import answered 429 (throttled: Request was throttled.)"),
    );

    const result = await drainKlaviyoSync();

    expect(result.failed).toBe(1);
    const [failed, next] = calls("finish_klaviyo_profile_job");
    expect(failed).toEqual({
      p_customer_id: KEPT,
      p_seq: 1,
      p_error: "Error: Klaviyo /profile-import answered 429 (throttled: Request was throttled.)",
    });
    expect(String(failed.p_error)).not.toContain("@example.com");
    expect(next).toEqual({ p_customer_id: GONE, p_seq: 1 });
  });

  describe("an address change", () => {
    beforeEach(() => {
      outbox({ profiles: [{ customer_id: KEPT, seq: 1 }], snapshots: [snapshot(KEPT)] });
    });

    it("subscribes a subscribed parent again at the new address, which Klaviyo left never subscribed", async () => {
      holds("kl-kept", { email: "old@example.com", externalId: KEPT, consent: "SUBSCRIBED" }, KEPT);
      // The carry is owed on the row before the address moves.
      klaviyo.updateKlaviyoProfile.mockImplementationOnce(async (id, profile) => {
        expect(carries.has(KEPT)).toBe(true);
        const held = store.get(id);
        if (held === undefined) return "missing" as const;
        Object.assign(held, { email: profile.email, consent: "NEVER_SUBSCRIBED" });
        return "updated" as const;
      });

      await drainKlaviyoSync();

      expect(store.get("kl-kept")?.email).toBe(emailOf(KEPT));
      expect(klaviyo.subscribeKlaviyoProfileById).toHaveBeenCalledWith("kl-kept", emailOf(KEPT), {
        listId: "list-consent",
        customSource: "Sogverse address change",
      });
      expect(calls("record_klaviyo_consent_carry")).toEqual([{ p_customer_id: KEPT }]);
      expect(carries.has(KEPT)).toBe(false);
    });

    it.each([
      ["had unsubscribed", { consent: "UNSUBSCRIBED", suppressed: true }],
      ["is suppressed", { consent: "NEVER_SUBSCRIBED", suppressed: true }],
      ["is subscribed already", { consent: "SUBSCRIBED", suppressed: false }],
    ])("subscribes nobody when the new address %s, and settles the carry", async (_, standing) => {
      addressStanding.set(emailOf(KEPT), standing);
      holds("kl-kept", { email: "old@example.com", externalId: KEPT, consent: "SUBSCRIBED" }, KEPT);

      await drainKlaviyoSync();

      expect(klaviyo.subscribeKlaviyoProfileById).not.toHaveBeenCalled();
      expect(calls("settle_klaviyo_consent_carry")).toEqual([{ p_customer_id: KEPT }]);
      expect(carries.has(KEPT)).toBe(false);
    });

    it("subscribes nobody who was not subscribed at the old address", async () => {
      holds("kl-kept", { email: "old@example.com", externalId: KEPT, consent: "UNSUBSCRIBED" }, KEPT);

      await drainKlaviyoSync();

      expect(klaviyo.subscribeKlaviyoProfileById).not.toHaveBeenCalled();
      expect(klaviyo.readKlaviyoProfile).toHaveBeenCalledTimes(1);
      expect(calls("record_klaviyo_consent_carry")).toEqual([]);
    });

    it("leaves the carry owed when the sync fails after the move, and the retry subscribes the new address", async () => {
      holds("kl-kept", { email: "old@example.com", externalId: KEPT, consent: "SUBSCRIBED" }, KEPT);
      klaviyo.subscribeKlaviyoProfileById.mockRejectedValueOnce(
        new Error("Klaviyo /profile-subscription-bulk-create-jobs answered 503"),
      );

      const failed = await drainKlaviyoSync();

      expect(failed.failed).toBe(1);
      // The address moved, its consent did not, and the row still owes it.
      expect(store.get("kl-kept")).toMatchObject({ email: emailOf(KEPT), consent: "NEVER_SUBSCRIBED" });
      expect(carries.has(KEPT)).toBe(true);
      expect(calls("finish_klaviyo_profile_job")).toEqual([
        {
          p_customer_id: KEPT,
          p_seq: 1,
          p_error: "Error: Klaviyo /profile-subscription-bulk-create-jobs answered 503",
        },
      ]);

      // The retry finds no address change, and carries all the same.
      vi.clearAllMocks();
      rpcCalls.length = 0;
      outbox({ profiles: [{ customer_id: KEPT, seq: 1 }], snapshots: [snapshot(KEPT)] });
      const retried = await drainKlaviyoSync();

      expect(retried).toMatchObject({ profilesSynced: 1, failed: 0 });
      expect(klaviyo.subscribeKlaviyoProfileById.mock.calls).toEqual([
        ["kl-kept", emailOf(KEPT), { listId: "list-consent", customSource: "Sogverse address change" }],
      ]);
      expect(calls("record_klaviyo_consent_carry")).toEqual([]);
      expect(carries.has(KEPT)).toBe(false);
      expect(calls("finish_klaviyo_profile_job")).toEqual([{ p_customer_id: KEPT, p_seq: 1 }]);
    });

    it("carries to the latest address when the parent moves again before an owed carry is done", async () => {
      // An earlier sync moved the address to the parent's last one and failed before subscribing.
      holds("kl-kept", { email: emailOf(KEPT), externalId: KEPT }, KEPT);
      carries.add(KEPT);
      const latest = { ...snapshot(KEPT), profile: { ...snapshot(KEPT).profile, email: "latest@example.com" } };
      outbox({ profiles: [{ customer_id: KEPT, seq: 2 }], snapshots: [latest] });

      await drainKlaviyoSync();

      expect(store.get("kl-kept")?.email).toBe("latest@example.com");
      expect(klaviyo.subscribeKlaviyoProfileById.mock.calls).toEqual([
        ["kl-kept", "latest@example.com", { listId: "list-consent", customSource: "Sogverse address change" }],
      ]);
      expect(carries.has(KEPT)).toBe(false);
    });

    it("settles an owed carry unsent when the parent is gone", async () => {
      holds("kl-gone", { email: emailOf(GONE), externalId: GONE }, GONE);
      carries.add(GONE);
      outbox({ profiles: [{ customer_id: GONE, seq: 1 }] });

      const result = await drainKlaviyoSync();

      expect(result).toMatchObject({ profilesDeleted: 1, failed: 0 });
      expect(klaviyo.subscribeKlaviyoProfileById).not.toHaveBeenCalled();
      expect(carries.has(GONE)).toBe(false);
      expect(calls("finish_klaviyo_profile_job")).toEqual([{ p_customer_id: GONE, p_seq: 1 }]);
    });

    it("reads nothing more for a subscribed parent whose address did not move", async () => {
      holds("kl-kept", { email: emailOf(KEPT), externalId: KEPT, consent: "SUBSCRIBED" }, KEPT);

      await drainKlaviyoSync();

      expect(klaviyo.readKlaviyoProfile).toHaveBeenCalledTimes(1);
      expect(klaviyo.subscribeKlaviyoProfileById).not.toHaveBeenCalled();
    });
  });
});

describe("drainKlaviyoSync: events", () => {
  function accountCreated(id: string, eventId: string) {
    return {
      event_id: eventId,
      kind: "account_created",
      unique_id: `account_created:${id}`,
      customer_id: id,
      occurred_at: "2026-10-01T09:00:00+00:00",
      properties: { source_id: id, product: null },
    };
  }

  it("files unbound parents before every claim of events", async () => {
    outbox({ unboundFiled: 2 });

    const result = await drainKlaviyoSync();

    expect(result.parentsFiled).toBe(2);
    const names = rpcCalls.map(([name]) => name);
    expect(names.indexOf("file_unbound_klaviyo_parents_with_due_events")).toBeLessThan(
      names.indexOf("claim_klaviyo_event_jobs"),
    );
  });

  it("sends an account creation by the bound id and subscribes only a ticked one, by id and address", async () => {
    holds("kl-ticked", { email: emailOf(TICKED) }, TICKED);
    holds("kl-kept", { email: emailOf(KEPT) }, KEPT);
    outbox({
      events: [
        { event_id: "e1", kind: "account_created", customer_id: TICKED },
        { event_id: "e2", kind: "account_created", customer_id: KEPT },
        { event_id: "e3", kind: "account_created", customer_id: GONE },
      ],
      eventRows: [accountCreated(TICKED, "e1"), accountCreated(KEPT, "e2")],
      snapshots: [snapshot(TICKED, true), snapshot(KEPT, false)],
    });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ eventsSent: 2, eventsDropped: 1, failed: 0 });
    expect(klaviyo.createKlaviyoProfileEvent).toHaveBeenCalledWith(
      "kl-ticked",
      expect.objectContaining({ metric: "SV Account Created", uniqueId: `account_created:${TICKED}` }),
    );
    expect(klaviyo.subscribeKlaviyoProfileById.mock.calls).toEqual([
      [
        "kl-ticked",
        emailOf(TICKED),
        { listId: "list-consent", customSource: "Sogverse account registration" },
      ],
    ]);
    expect(calls("finish_klaviyo_event_job")).toEqual([
      { p_event_id: "e1" },
      { p_event_id: "e2" },
      { p_event_id: "e3" },
    ]);
  });

  it("sends an enrolment under the row's unique id and subscribes only a yes to the product's ask", async () => {
    const enrolment = (eventId: string, optIn: boolean | null) => ({
      event_id: eventId,
      kind: "enrolled",
      unique_id: `enrolled:${eventId}`,
      customer_id: KEPT,
      occurred_at: "2026-10-01T09:00:00+00:00",
      properties: {
        source_id: eventId,
        product: null,
        seat_holder: "gamer",
        gamer_birth_year: 2016,
        gamer_gender: null,
        utm_source: null,
        utm_medium: null,
        utm_campaign: null,
        utm_content: null,
        utm_term: null,
        marketing_opt_in: optIn,
      },
    });
    holds("kl-kept", { email: emailOf(KEPT) }, KEPT);
    outbox({
      events: ["e1", "e2", "e3"].map((id) => ({ event_id: id, kind: "enrolled", customer_id: KEPT })),
      eventRows: [enrolment("e1", true), enrolment("e2", false), enrolment("e3", null)],
      // The registration's own answer has no say over an enrolment's.
      snapshots: [snapshot(KEPT, true)],
    });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ eventsSent: 3, failed: 0 });
    for (const [i, id] of ["e1", "e2", "e3"].entries()) {
      expect(klaviyo.createKlaviyoProfileEvent).toHaveBeenNthCalledWith(
        i + 1,
        "kl-kept",
        expect.objectContaining({ metric: "SV Enrolled", uniqueId: `enrolled:${id}` }),
      );
    }
    expect(klaviyo.subscribeKlaviyoProfileById.mock.calls).toEqual([
      ["kl-kept", emailOf(KEPT), { listId: "list-consent", customSource: "Sogverse product sign-up" }],
    ]);
    // One look at the parent's profile serves every event of theirs in the batch.
    expect(klaviyo.readKlaviyoProfile).toHaveBeenCalledTimes(1);
  });

  it("subscribes a waitlist join that said yes, and no other, and sends the join's campaign tag", async () => {
    const join = (eventId: string, optIn: boolean | null) => ({
      event_id: eventId,
      kind: "waitlisted",
      unique_id: `waitlisted:${eventId}`,
      customer_id: KEPT,
      occurred_at: "2026-10-01T09:00:00+00:00",
      properties: {
        source_id: eventId,
        product: null,
        utm_source: "meta",
        utm_medium: "paid",
        utm_campaign: "autumn",
        utm_content: "",
        utm_term: "",
        marketing_opt_in: optIn,
      },
    });
    holds("kl-kept", { email: emailOf(KEPT) }, KEPT);
    outbox({
      events: ["e1", "e2", "e3"].map((id) => ({ event_id: id, kind: "waitlisted", customer_id: KEPT })),
      eventRows: [join("e1", true), join("e2", false), join("e3", null)],
      snapshots: [snapshot(KEPT, true)],
    });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ eventsSent: 3, failed: 0 });
    expect(klaviyo.createKlaviyoProfileEvent).toHaveBeenCalledWith(
      "kl-kept",
      expect.objectContaining({
        metric: "SV Waitlisted",
        uniqueId: "waitlisted:e1",
        properties: expect.objectContaining({
          utm_source: "meta",
          utm_medium: "paid",
          utm_campaign: "autumn",
          utm_content: "",
          utm_term: "",
        }),
      }),
    );
    expect(klaviyo.subscribeKlaviyoProfileById.mock.calls).toEqual([
      ["kl-kept", emailOf(KEPT), { listId: "list-consent", customSource: "Sogverse product sign-up" }],
    ]);
  });

  it("unbinds a profile Klaviyo no longer holds and fails the parent's events, sending nothing", async () => {
    bindings.set(KEPT, "kl-deleted");
    outbox({
      events: [
        { event_id: "e1", kind: "account_created", customer_id: KEPT },
        { event_id: "e2", kind: "account_created", customer_id: KEPT },
      ],
      eventRows: [accountCreated(KEPT, "e1"), { ...accountCreated(KEPT, "e2"), unique_id: "x" }],
      snapshots: [snapshot(KEPT, true)],
    });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ eventsSent: 0, failed: 2 });
    expect(klaviyo.readKlaviyoProfile).toHaveBeenCalledTimes(1);
    expect(calls("unbind_klaviyo_profile")).toEqual([
      { p_customer_id: KEPT, p_klaviyo_profile_id: "kl-deleted" },
    ]);
    expect(klaviyo.createKlaviyoProfileEvent).not.toHaveBeenCalled();
    expect(klaviyo.subscribeKlaviyoProfileById).not.toHaveBeenCalled();
    expect(calls("finish_klaviyo_event_job")).toEqual([
      { p_event_id: "e1", p_error: "Error: Klaviyo no longer holds the parent's bound profile" },
      { p_event_id: "e2", p_error: "Error: Klaviyo no longer holds the parent's bound profile" },
    ]);
  });

  it("files a parent whose profile holds another address for a profile sync, and fails their events", async () => {
    holds("kl-kept", { email: "old@example.com" }, KEPT);
    outbox({
      events: [{ event_id: "e1", kind: "account_created", customer_id: KEPT }],
      eventRows: [accountCreated(KEPT, "e1")],
      snapshots: [snapshot(KEPT, true)],
    });

    const result = await drainKlaviyoSync();

    expect(result).toMatchObject({ eventsSent: 0, failed: 1 });
    expect(calls("enqueue_klaviyo_profiles")).toEqual([{ p_customer_ids: [KEPT] }]);
    expect(klaviyo.createKlaviyoProfileEvent).not.toHaveBeenCalled();
    expect(klaviyo.subscribeKlaviyoProfileById).not.toHaveBeenCalled();
    expect(calls("finish_klaviyo_event_job")).toEqual([
      { p_event_id: "e1", p_error: "Error: The parent's Klaviyo profile does not hold their address yet" },
    ]);
  });

  it("fails a ticked account creation, sending nothing, when the consent list is not configured", async () => {
    vi.stubEnv("KLAVIYO_MARKETING_CONSENT_LIST_ID", "");
    holds("kl-kept", { email: emailOf(KEPT) }, KEPT);
    outbox({
      events: [{ event_id: "e1", kind: "account_created", customer_id: KEPT }],
      eventRows: [accountCreated(KEPT, "e1")],
      snapshots: [snapshot(KEPT, true)],
    });

    const result = await drainKlaviyoSync();

    expect(result.failed).toBe(1);
    expect(klaviyo.createKlaviyoProfileEvent).not.toHaveBeenCalled();
    expect(calls("finish_klaviyo_event_job")).toEqual([
      { p_event_id: "e1", p_error: "Error: KLAVIYO_MARKETING_CONSENT_LIST_ID is not set" },
    ]);
  });

  it("stops the drain when the database itself fails", async () => {
    rpcHandler = () => ({ data: null, error: { message: "down" } });
    await expect(drainKlaviyoSync()).rejects.toEqual({ message: "down" });
  });
});
