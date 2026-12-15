import "server-only";
import { createHash } from "node:crypto";
import {
  addKlaviyoProfileToList,
  createKlaviyoObjectRecord,
  createKlaviyoProfileEvent,
  deleteKlaviyoObjectRecords,
  isKlaviyoConfigured,
  KLAVIYO_OBJECT_RECORD_DELETE_LIMIT,
  klaviyoProfileId,
  readKlaviyoProfile,
  requestKlaviyoProfileDeletion,
  subscribeKlaviyoProfileById,
  updateKlaviyoProfile,
  type KlaviyoProfileId,
  type KlaviyoProfileRead,
} from "@/lib/klaviyo";
import { createAdminClient } from "@/lib/supabase/admin";
import { profileToBind, unboundProfileOf } from "./binder.server";
import {
  ADDRESS_CHANGE_CUSTOM_SOURCE,
  klaviyoEventFor,
  klaviyoListsFor,
  klaviyoProfileFor,
  klaviyoSeatRecordDocument,
  subscriptionSourceOnSend,
} from "./contract";
import {
  listIdsFor,
  marketingConsentListId,
  seatDataSourceId,
  seatObjectTypeId,
} from "./lists.server";
import {
  klaviyoEventRow,
  klaviyoParentSnapshotRow,
  type KlaviyoParentSnapshot,
} from "./snapshot.contracts";

/**
 * **The Klaviyo sync**: drains the two outboxes the database fills — parents
 * whose Klaviyo picture changed, and things that happened to them — and brings
 * Klaviyo up to date with each. Profiles first, so an event's profile already
 * carries what the event is about; then events.
 *
 * **Every write names the parent's bound Klaviyo id.** A parent is bound to
 * one Klaviyo profile, once, by the profile sync — the binder finds or creates
 * it — and the database keeps the binding. Nothing else ever creates a
 * profile for a parent, so two drains can no longer race each other into a
 * second one.
 *
 * **The outbox lease is the concurrency.** A claim leases its rows; a parent
 * changed while their profile syncs has their row's seq bumped, so the finish
 * hands it back due and a later claim syncs them again. Every Klaviyo call is
 * idempotent — a profile write, a list membership, an event Klaviyo keeps once
 * per unique id, a subscription, a seat record written over its own id — so a
 * retry repeats harmlessly.
 *
 * **One row's failure is that row's.** It is recorded on the row through the
 * finish, as a label carrying no address or name, and the outbox retries it
 * with backoff; the rest of the batch goes on. Only a failure of the database
 * calls themselves stops the drain.
 *
 * Every read is the service role's: a snapshot carries every gamer's birth
 * year and gender and the parent's phone.
 */

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * Rows per claim: one snapshot read serves the batch, and a batch is small
 * enough that a drain the platform stops mid-batch strands few leases.
 */
const BATCH_SIZE = 5;

export interface KlaviyoDrainResult {
  /** Profiles created or updated. */
  profilesSynced: number;
  /** Profiles deleted (or found already gone) because their parent is. */
  profilesDeleted: number;
  /** Events sent. */
  eventsSent: number;
  /** Events finished unsent, because their parent is gone. */
  eventsDropped: number;
  /** Parents with events but no binding, filed for the profile sync that binds them. */
  parentsFiled: number;
  /** Rows whose sync failed; they retry with backoff. */
  failed: number;
  /** Whether the environment has no Klaviyo key, so nothing was claimed. */
  notConfigured: boolean;
}

/**
 * **Whether this parent is kept out of Klaviyo.** Nobody is today. A parent it
 * answers yes for has their profile deleted and their events finished unsent,
 * exactly as one who is gone.
 */
function isKeptOutOfKlaviyo(snapshot: KlaviyoParentSnapshot): boolean {
  void snapshot;
  return false;
}

/**
 * Sync every due row, profiles then events, until both outboxes are empty.
 * There is no budget of its own: the platform's limit on the function is the
 * only one, and a drain it stops mid-batch loses nothing — its leased rows
 * are taken by a later drain once the lease runs out, and every call repeats
 * harmlessly. With no Klaviyo key nothing is claimed, so every row stays due
 * and goes out once the environment is configured.
 */
export async function drainKlaviyoSync(): Promise<KlaviyoDrainResult> {
  const result: KlaviyoDrainResult = {
    profilesSynced: 0,
    profilesDeleted: 0,
    eventsSent: 0,
    eventsDropped: 0,
    parentsFiled: 0,
    failed: 0,
    notConfigured: false,
  };
  if (!isKlaviyoConfigured()) {
    console.warn("Klaviyo sync: KLAVIYO_PRIVATE_API_KEY is not set; the outboxes wait.");
    result.notConfigured = true;
    return result;
  }

  const supabase = createAdminClient();
  while (await drainProfileBatch(supabase, result));
  while (await drainEventBatch(supabase, result));
  return result;
}

/** Read the snapshots of these parents; a parent with none is gone. */
async function readSnapshots(
  supabase: AdminClient,
  customerIds: string[],
): Promise<Map<string, KlaviyoParentSnapshot | "unreadable">> {
  const read = await supabase.rpc("get_klaviyo_parent_snapshots", {
    p_customer_ids: customerIds,
  });
  if (read.error) throw read.error;
  const snapshots = new Map<string, KlaviyoParentSnapshot | "unreadable">();
  for (const row of read.data) {
    const parsed = klaviyoParentSnapshotRow.safeParse(row);
    snapshots.set(row.customer_id, parsed.success ? parsed.data.snapshot : "unreadable");
  }
  return snapshots;
}

/** The Klaviyo id each of these parents is bound to; an unbound parent has none. */
async function readBindings(
  supabase: AdminClient,
  customerIds: string[],
): Promise<Map<string, KlaviyoProfileId>> {
  const read = await supabase.rpc("get_klaviyo_profile_links", { p_customer_ids: customerIds });
  if (read.error) throw read.error;
  // The column's CHECK forbids an empty id, so the parse cannot fail.
  return new Map(
    read.data.map((row) => [row.customer_id, klaviyoProfileId.parse(row.klaviyo_profile_id)]),
  );
}

/**
 * **The parent's own Klaviyo profile, read by the id they are bound to** — for
 * their email marketing in Settings, which reads and writes by that id like
 * every other write about a parent. Null while the parent is not bound, and
 * either way they are filed for the profile sync that binds them: one found
 * unbound is filed here — a quiet parent synced before the binding existed has
 * nothing else to file them — and one whose bound profile Klaviyo no longer
 * holds is unbound, which files them.
 */
export async function readBoundKlaviyoProfile(
  customerId: string,
): Promise<KlaviyoProfileRead | null> {
  const supabase = createAdminClient();
  const boundId = (await readBindings(supabase, [customerId])).get(customerId);
  if (boundId === undefined) {
    const filed = await supabase.rpc("file_unbound_klaviyo_parents", {
      p_customer_ids: [customerId],
    });
    if (filed.error) throw filed.error;
    return null;
  }

  const held = await readKlaviyoProfile(boundId);
  if (held === "missing") {
    await unbind(supabase, customerId, boundId);
    return null;
  }
  return held;
}

/**
 * Remove a binding Klaviyo no longer answers for, or whose profile the sync
 * has deleted. The database files a parent it unbinds who is still a parent,
 * so their next profile sync binds them afresh.
 */
async function unbind(
  supabase: AdminClient,
  customerId: string,
  profileId: KlaviyoProfileId,
): Promise<void> {
  const unbound = await supabase.rpc("unbind_klaviyo_profile", {
    p_customer_id: customerId,
    p_klaviyo_profile_id: profileId,
  });
  if (unbound.error) throw unbound.error;
}

/** One claim of profile jobs, synced and finished. False when nothing was due. */
async function drainProfileBatch(
  supabase: AdminClient,
  result: KlaviyoDrainResult,
): Promise<boolean> {
  const claim = await supabase.rpc("claim_klaviyo_profile_jobs", { p_limit: BATCH_SIZE });
  if (claim.error) throw claim.error;
  if (claim.data.length === 0) return false;

  const customerIds = claim.data.map((job) => job.customer_id);
  const snapshots = await readSnapshots(supabase, customerIds);
  const bindings = await readBindings(supabase, customerIds);

  for (const job of claim.data) {
    let failure: string | null = null;
    try {
      const outcome = await syncProfile(
        supabase,
        job.customer_id,
        snapshots.get(job.customer_id),
        bindings.get(job.customer_id),
        consentCarry(supabase, job.customer_id, job.consent_carry_owed),
      );
      if (outcome === "deleted") result.profilesDeleted += 1;
      else result.profilesSynced += 1;
    } catch (error) {
      failure = describeError(error);
      result.failed += 1;
      console.error(`Klaviyo profile sync failed for ${job.customer_id}:`, failure);
    }

    const finish = await supabase.rpc("finish_klaviyo_profile_job", {
      p_customer_id: job.customer_id,
      p_seq: job.seq,
      ...(failure === null ? {} : { p_error: failure }),
    });
    if (finish.error) throw finish.error;
    // A true finish means the parent changed mid-sync, or a sync running
    // alongside owes a consent carry: the row is due again and a later claim
    // of this drain syncs them afresh.
  }
  return true;
}

/**
 * **A consent carry owed on a parent's profile outbox row.** Klaviyo keeps
 * email consent with the address, so a subscribed profile moved to a new
 * address owes that address a subscription. The debt is recorded on the row
 * before the move and settled once the subscribe is sent or found not needed,
 * so a sync failing in between leaves it for the row's retry; the finish never
 * deletes a row that still owes one.
 */
interface ConsentCarry {
  /** Whether the row owes a carry, as this sync last left it. */
  owed: boolean;
  /** Record the carry on the row, before the address moves. */
  record(): Promise<void>;
  /** Clear it: the address the profile holds needs nothing more. */
  settle(): Promise<void>;
}

function consentCarry(supabase: AdminClient, customerId: string, owed: boolean): ConsentCarry {
  const carry: ConsentCarry = {
    owed,
    async record() {
      const recorded = await supabase.rpc("record_klaviyo_consent_carry", {
        p_customer_id: customerId,
      });
      if (recorded.error) throw recorded.error;
      carry.owed = true;
    },
    async settle() {
      const settled = await supabase.rpc("settle_klaviyo_consent_carry", {
        p_customer_id: customerId,
      });
      if (settled.error) throw settled.error;
      carry.owed = false;
    },
  };
  return carry;
}

/**
 * Bring one parent's Klaviyo profile up to date and add it to its lists, or
 * delete it. A bound parent is written by their bound id; one Klaviyo no
 * longer holds is unbound and bound afresh in the same sync; an unbound one is
 * bound. Lists are only ever added to: Klaviyo's add is a no-op for a member,
 * so repeating it every sync costs nothing, and a list is history.
 */
async function syncProfile(
  supabase: AdminClient,
  customerId: string,
  snapshot: KlaviyoParentSnapshot | "unreadable" | undefined,
  boundId: KlaviyoProfileId | undefined,
  carry: ConsentCarry,
): Promise<"synced" | "deleted"> {
  if (snapshot === "unreadable") throw new Error("The parent's snapshot did not parse");

  if (snapshot === undefined || isKeptOutOfKlaviyo(snapshot)) {
    if (boundId !== undefined) {
      await requestKlaviyoProfileDeletion(boundId);
      await unbind(supabase, customerId, boundId);
    } else {
      const unbound = await unboundProfileOf(customerId);
      if (unbound !== null) await requestKlaviyoProfileDeletion(unbound);
    }
    // A parent deleted from Klaviyo has no address left to carry consent to.
    if (carry.owed) await carry.settle();
    // Their SV Seat records stay, and so do the rows saying which were sent:
    // those rows are the inventory an erasure deletes the records by.
    return "deleted";
  }

  // Read before any write, so a list, a data source or an object type nobody
  // configured fails the row first.
  const listIds = listIdsFor(klaviyoListsFor(snapshot));
  const seatObject = { dataSourceId: seatDataSourceId(), objectTypeId: seatObjectTypeId() };
  let profileId = boundId;
  if (profileId !== undefined && (await writeProfile(profileId, snapshot, carry)) === "missing") {
    // Deleted in Klaviyo by hand, or merged into another profile.
    await unbind(supabase, customerId, profileId);
    profileId = undefined;
  }
  profileId ??= await bindParent(supabase, snapshot, carry);
  for (const listId of listIds) await addKlaviyoProfileToList(listId, profileId);
  await writeSeatRecords(supabase, customerId, snapshot, profileId, seatObject);
  return "synced";
}

/** Where this deployment's SV Seat records live in Klaviyo. */
interface SeatObject {
  /** The data source a record is written through. */
  dataSourceId: string;
  /** The object type, which names a record to delete. */
  objectTypeId: string;
}

/**
 * **Bring the parent's SV Seat records up to date: write the ones that changed
 * since they were last sent, and delete the ones whose seat no longer
 * exists.** Every seat ever held is a record, so sending them all on every
 * profile sync would grow with the family's whole history; instead each send
 * stores a hash of what was sent, and a record whose document hashes the same
 * is skipped. The hash covers the whole document — the parent's bound Klaviyo
 * id included, so a parent bound afresh has every record rewritten onto the
 * new profile — and the data source, so a deployment pointed at another
 * account sends them all again.
 *
 * A seat is deleted only before its session — a trial booking cancelled,
 * moved to another date or demoted into a date's line — or by erasure, so a
 * stored row of this parent's whose seat no longer exists is a record Klaviyo
 * should not keep: it is deleted there, and the row is stamped `deleted_at`
 * and kept. Klaviyo runs the delete later than it accepts it, so an earlier
 * write of the record landing after it brings the record back, and the row is
 * then the only inventory an erasure can find it by. A stamped row is neither
 * compared nor deleted again, unless a write lands on it: a drain still
 * running from a stale snapshot after its lease lapsed can send the record of
 * a seat this one found gone, and that write clears the stamp, so the
 * parent's next sync finds the seat still gone and deletes the record again.
 * A row the snapshot does not
 * name is only a candidate, checked against `seats` at the delete, since a
 * sync running alongside may have stored it for a seat booked after this
 * snapshot was read. A parent who is gone never reaches here, so the rows an
 * erasure works from stay. A failed call fails the row; what was done before
 * it is stored, and the retry does only the rest.
 */
async function writeSeatRecords(
  supabase: AdminClient,
  customerId: string,
  snapshot: KlaviyoParentSnapshot,
  profileId: KlaviyoProfileId,
  seatObject: SeatObject,
): Promise<void> {
  const read = await supabase
    .from("klaviyo_seat_records")
    .select("seat_id, document_hash")
    .eq("customer_id", customerId)
    .is("deleted_at", null);
  if (read.error) throw read.error;
  const sent = new Map(read.data.map((row) => [row.seat_id, row.document_hash]));

  for (const record of snapshot.seat_records) {
    const document = klaviyoSeatRecordDocument(record, snapshot, profileId);
    const digest = createHash("sha256")
      .update(JSON.stringify({ dataSourceId: seatObject.dataSourceId, document }))
      .digest("hex");
    if (sent.get(record.id) === digest) continue;

    await createKlaviyoObjectRecord(seatObject.dataSourceId, document);
    const stored = await supabase.from("klaviyo_seat_records").upsert({
      seat_id: record.id,
      customer_id: customerId,
      participant_id: record.participant_id,
      document_hash: digest,
      sent_at: new Date().toISOString(),
      deleted_at: null,
    });
    if (stored.error) throw stored.error;
  }

  const held = new Set(snapshot.seat_records.map((record) => record.id));
  const unnamed = [...sent.keys()].filter((seatId) => !held.has(seatId));
  for (let at = 0; at < unnamed.length; at += KLAVIYO_OBJECT_RECORD_DELETE_LIMIT) {
    const batch = await stillGone(
      supabase,
      unnamed.slice(at, at + KLAVIYO_OBJECT_RECORD_DELETE_LIMIT),
    );
    if (batch.length === 0) continue;
    await deleteKlaviyoObjectRecords(seatObject.objectTypeId, batch);
    const stamped = await supabase
      .from("klaviyo_seat_records")
      .update({ deleted_at: new Date().toISOString() })
      .in("seat_id", batch);
    if (stamped.error) throw stamped.error;
  }
}

/**
 * The seats of these ids that no longer exist, asked of the database now. A
 * snapshot is read at the batch's start, so a sync running alongside —
 * another drain taking the row once this one's lease lapsed — can have stored
 * the row of a seat booked since, which this snapshot does not name. A deleted
 * seat never comes back, so one absent from `seats` now is gone for good.
 */
async function stillGone(supabase: AdminClient, seatIds: string[]): Promise<string[]> {
  const read = await supabase.from("seats").select("id").in("id", seatIds);
  if (read.error) throw read.error;
  const existing = new Set(read.data.map((seat) => seat.id));
  return seatIds.filter((seatId) => !existing.has(seatId));
}

/**
 * Bind an unbound parent: find or create their profile, write their whole
 * profile onto it — their Sogverse id as its external id included — and then
 * record the binding. Should another sync have bound them meanwhile, its
 * binding stands and is the profile written.
 */
async function bindParent(
  supabase: AdminClient,
  snapshot: KlaviyoParentSnapshot,
  carry: ConsentCarry,
): Promise<KlaviyoProfileId> {
  const found = await profileToBind(snapshot.profile.id, snapshot.profile.email);
  if ((await writeProfile(found, snapshot, carry)) === "missing") {
    throw new Error("Klaviyo no longer holds the profile found for the parent");
  }

  const bind = await supabase.rpc("bind_klaviyo_profile", {
    p_customer_id: snapshot.profile.id,
    p_klaviyo_profile_id: found,
  });
  if (bind.error) throw bind.error;
  const bound = klaviyoProfileId.parse(bind.data);
  if (bound !== found && (await writeProfile(bound, snapshot, carry)) === "missing") {
    throw new Error("Klaviyo no longer holds the profile the parent is bound to");
  }
  return bound;
}

/**
 * Write the parent's whole profile onto the profile with this Klaviyo id, or
 * answer `"missing"` when Klaviyo no longer holds it.
 *
 * **An address change keeps a subscribed parent subscribed.** Klaviyo keeps
 * email marketing consent with the address, so moving a subscribed profile to
 * a new one leaves it never subscribed. When the profile holds another address
 * and is subscribed, a carry is recorded on the outbox row before the move.
 * While one is owed — this sync's, or one an earlier sync of the row failed to
 * finish, which goes to whatever address the parent has now — the standing is
 * read after the write, and an address left never subscribed is subscribed
 * under the address-change source. One that had already unsubscribed or is
 * suppressed is left as it is: a deliberate unsubscribe is never lifted.
 * Either way the carry is then settled.
 */
async function writeProfile(
  profileId: KlaviyoProfileId,
  snapshot: KlaviyoParentSnapshot,
  carry: ConsentCarry,
): Promise<"written" | "missing"> {
  const before = await readKlaviyoProfile(profileId);
  if (before === "missing") return "missing";

  const { email } = snapshot.profile;
  const movesConsent = !sameAddress(before.email, email) && before.consent === "SUBSCRIBED";
  // Read before any write, so a list nobody configured fails the row before
  // the address moves.
  const carryInto = carry.owed || movesConsent ? marketingConsentListId() : null;
  if (movesConsent && !carry.owed) await carry.record();

  if ((await updateKlaviyoProfile(profileId, klaviyoProfileFor(snapshot))) === "missing") {
    return "missing";
  }
  if (carryInto === null) return "written";

  const after = await readKlaviyoProfile(profileId);
  if (after === "missing") return "missing";
  if (after.consent === "NEVER_SUBSCRIBED" && !after.suppressed) {
    await subscribeKlaviyoProfileById(profileId, email, {
      listId: carryInto,
      customSource: ADDRESS_CHANGE_CUSTOM_SOURCE,
    });
  }
  await carry.settle();
  return "written";
}

/** Whether Klaviyo's address for a profile is this one; Klaviyo may store it lowercased. */
function sameAddress(held: string | null, email: string): boolean {
  return held !== null && held.trim().toLowerCase() === email.trim().toLowerCase();
}

/** One claim of event jobs, sent and finished. False when nothing was due. */
async function drainEventBatch(
  supabase: AdminClient,
  result: KlaviyoDrainResult,
): Promise<boolean> {
  // A parent with events and no binding — one synced before the binding
  // existed — is never claimed below; filing them lets the profile sync bind
  // them, which the filing's own kick starts.
  const filed = await supabase.rpc("file_unbound_klaviyo_parents_with_due_events");
  if (filed.error) throw filed.error;
  result.parentsFiled += filed.data;

  const claim = await supabase.rpc("claim_klaviyo_event_jobs", { p_limit: BATCH_SIZE });
  if (claim.error) throw claim.error;
  if (claim.data.length === 0) return false;

  const read = await supabase.rpc("get_klaviyo_events", {
    p_event_ids: claim.data.map((job) => job.event_id),
  });
  if (read.error) throw read.error;
  const events = new Map(read.data.map((row) => [row.event_id, row]));
  const customerIds = [...new Set(read.data.map((row) => row.customer_id))];
  const snapshots = await readSnapshots(supabase, customerIds);
  const bindings = await readBindings(supabase, customerIds);
  // Each parent's profile is checked once per batch, however many events they have in it.
  const profiles = new Map<string, Promise<KlaviyoProfileId>>();

  for (const job of claim.data) {
    let failure: string | null = null;
    try {
      const event = events.get(job.event_id);
      const snapshot = event === undefined ? undefined : snapshots.get(event.customer_id);
      if (
        event === undefined ||
        snapshot === undefined ||
        (snapshot !== "unreadable" && isKeptOutOfKlaviyo(snapshot))
      ) {
        // The parent is gone (or kept out): nothing to tell, and nobody to tell it to.
        result.eventsDropped += 1;
      } else {
        if (snapshot === "unreadable") throw new Error("The parent's snapshot did not parse");
        const customerId = event.customer_id;
        let profileId = profiles.get(customerId);
        if (profileId === undefined) {
          profileId = currentProfileId(supabase, customerId, snapshot, bindings.get(customerId));
          profiles.set(customerId, profileId);
        }
        await sendEvent(event, snapshot, await profileId);
        result.eventsSent += 1;
      }
    } catch (error) {
      failure = describeError(error);
      result.failed += 1;
      console.error(`Klaviyo event sync failed for ${job.event_id}:`, failure);
    }

    const finish = await supabase.rpc("finish_klaviyo_event_job", {
      p_event_id: job.event_id,
      ...(failure === null ? {} : { p_error: failure }),
    });
    if (finish.error) throw finish.error;
  }
  return true;
}

/**
 * The parent's bound Klaviyo id, once Klaviyo is seen to hold that profile at
 * the parent's address — or a throw that fails their events, which retry with
 * backoff. Klaviyo drops an event for an id it no longer holds without a
 * word, so a profile it answers 404 for is unbound, which files the parent to
 * be bound afresh. A profile holding another address is not current yet —
 * the parent changed after the claim, or Klaviyo's copy was edited — so the
 * parent is filed for a profile sync, and their events wait for it.
 */
async function currentProfileId(
  supabase: AdminClient,
  customerId: string,
  snapshot: KlaviyoParentSnapshot,
  boundId: KlaviyoProfileId | undefined,
): Promise<KlaviyoProfileId> {
  // Unbound since the claim, by a profile sync that found the profile gone.
  if (boundId === undefined) throw new Error("The parent is not bound to a Klaviyo profile");

  const held = await readKlaviyoProfile(boundId);
  if (held === "missing") {
    await unbind(supabase, customerId, boundId);
    throw new Error("Klaviyo no longer holds the parent's bound profile");
  }
  if (!sameAddress(held.email, snapshot.profile.email)) {
    const filed = await supabase.rpc("enqueue_klaviyo_profiles", {
      p_customer_ids: [customerId],
    });
    if (filed.error) throw filed.error;
    throw new Error("The parent's Klaviyo profile does not hold their address yet");
  }
  return boundId;
}

/**
 * Send one event, and — for an account created with the registration form's
 * box ticked, or a seat enrolled with a yes to the product's School of Gaming
 * mailing ask — a subscription into the marketing consent list, under the
 * source the contract names. Both name the profile by its bound id, the
 * subscription with the address Klaviyo was just seen to hold. After the
 * event, so a failed subscription retries both, and the event's unique id,
 * the outbox row's own, keeps Klaviyo from recording it twice.
 */
async function sendEvent(
  row: unknown,
  snapshot: KlaviyoParentSnapshot,
  profileId: KlaviyoProfileId,
): Promise<void> {
  const parsed = klaviyoEventRow.safeParse(row);
  if (!parsed.success) throw new Error("The event row did not parse");
  const event = parsed.data;

  const customSource = subscriptionSourceOnSend(event, snapshot);
  // Read before any write, so a list nobody configured fails the row first.
  const subscription =
    customSource === null ? null : { listId: marketingConsentListId(), customSource };
  await createKlaviyoProfileEvent(profileId, klaviyoEventFor(event, snapshot));
  if (subscription !== null) {
    await subscribeKlaviyoProfileById(profileId, snapshot.profile.email, subscription);
  }
}

/** An error as one line for the outbox row: labels, never an address or a name. */
function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return String(error);
}
