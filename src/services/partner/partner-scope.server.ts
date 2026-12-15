import "server-only";

import { openPlacementOf } from "@/lib/constants/enrollments";
import {
  effectiveStatus,
  type EffectiveProductStatus,
} from "@/lib/products/effective-status";
import { chunkKeys, walkPages } from "@/lib/supabase/paging";
import type { PartnerEnrolmentStatus } from "./partner.contracts";
import type { PartnerDb } from "./partner-shared-db.server";
import {
  PROGRAMME_TERMS_SLUG,
} from "./partner-shared-values";

/**
 * What the partner API may see at all: the Programme's products and the live
 * places on them, seats and waitlist entries. Every resource is a view of this
 * scope, so it is defined once.
 *
 * Every read takes the client as its first argument (see
 * `partner-shared-db.server.ts`), walks anything not bounded by construction,
 * and chunks every key list — `src/lib/supabase/CLAUDE.md`.
 */

// ---------------------------------------------------------------------------
// Programme products
// ---------------------------------------------------------------------------

/**
 * The embed that scopes a select to Programme products, without a product id
 * list in the URL: an inner join from a product to its requirement of the
 * Programme's terms, filtered on `PROGRAMME_PRODUCT_FILTER` equal to
 * `PROGRAMME_TERMS_SLUG`. A `products` select uses the pair as it stands; a
 * select of anything that belongs to a product nests the embed inside an inner
 * embed of that product and prefixes the filter with the path to it:
 *
 *   db.from("products")
 *     .select(`id, ${PROGRAMME_PRODUCT_EMBED}`, { count: "exact" })
 *     .eq(PROGRAMME_PRODUCT_FILTER, PROGRAMME_TERMS_SLUG)
 *
 * The `!inner` is load-bearing, and so is every `!inner` on the path down to
 * it: without one, the filter narrows only an embedded value and every row
 * still comes back.
 */
export const PROGRAMME_PRODUCT_EMBED =
  "programme_terms:product_required_consents!inner(document_slug)";

/** The embedded column `PROGRAMME_PRODUCT_EMBED` is filtered on, from its product. */
export const PROGRAMME_PRODUCT_FILTER = "programme_terms.document_slug";

/**
 * Every Programme product's id, ascending. Walked: one row per product that
 * requires the Programme's terms, which grows with every term the Programme
 * runs.
 */
export async function readProgrammeProductIds(db: PartnerDb): Promise<string[]> {
  const rows = await walkPages("partner programme products", (from, to) =>
    db
      .from("product_required_consents")
      .select("product_id", { count: "exact" })
      .eq("document_slug", PROGRAMME_TERMS_SLUG)
      .order("product_id")
      .range(from, to),
  );
  return rows.map((row) => row.product_id);
}

// ---------------------------------------------------------------------------
// In-scope seats
// ---------------------------------------------------------------------------

/*
 * A Programme enrolment is one of two kinds of place, held in two tables: a
 * **seat** live now (`seats` filtered on its computed field `is_live`), and a
 * **waitlist entry** (`waitlist_entries` filtered on its computed field
 * `is_open`, a place in line now). The two tables' ids never collide, so every read below pages them
 * together in id order. A place does not keep one id for its life: one copied
 * in from before seats were periods kept the id it had then, but a promotion,
 * an accepted seat offer, a demotion, a rejoin, a club switch or a move writes
 * a new row, and the partner sees the place under that row's id from then on.
 *
 * Each table reaches the Programme scope through its own path: a waitlist entry
 * names its product, while a seat reaches it through its enrollment. Every
 * `!inner` on either path is load-bearing: without one the filter narrows only
 * the embedded value and every row still comes back. The embed adds a small
 * object to each row, which a record builder ignores.
 */

/** A seat's path to the Programme scope: its enrollment's product. */
export const IN_SCOPE_SEAT_EMBED = `scope:enrollments!inner(programme:products!inner(${PROGRAMME_PRODUCT_EMBED}))`;

/** The embedded column `IN_SCOPE_SEAT_EMBED` is filtered on. */
export const IN_SCOPE_SEAT_FILTER = `scope.programme.${PROGRAMME_PRODUCT_FILTER}`;

/** A waitlist entry's path to the Programme scope: its product. */
export const IN_SCOPE_WAITLIST_EMBED = `programme:products!inner(${PROGRAMME_PRODUCT_EMBED})`;

/** The embedded column `IN_SCOPE_WAITLIST_EMBED` is filtered on. */
export const IN_SCOPE_WAITLIST_FILTER = `programme.${PROGRAMME_PRODUCT_FILTER}`;

/**
 * The seat's placements, from which its group now is read: a live seat is in
 * the group of its one held placement, or in none.
 */
export const SEAT_PLACEMENTS_EMBED = "placements:seat_placements(group_id, ended_at)";

/** The group a live seat is placed in now — its held placement's — or null. */
export function placedGroupOf(seat: {
  id: string;
  ended_at: string | null;
  placements: readonly { group_id: string; ended_at: string | null }[];
}): string | null {
  return openPlacementOf(seat, seat.placements)?.group_id ?? null;
}

/** A live place on a Programme product — the unit every family-facing resource starts from. */
export interface InScopeSeat {
  /** The seat's id, or the waitlist entry's. */
  id: string;
  product_id: string;
  /** The group the seat is placed in now; null when unplaced, and on a waitlist entry. */
  group_id: string | null;
  participant_id: string;
  customer_id: string;
  /** `active` for a seat, `waitlisted` for a waitlist entry — the stored half of the reported status. */
  status: Exclude<PartnerEnrolmentStatus, "completed">;
  /** When the seat began, or when the entry joined the waitlist. */
  signed_up_at: string;
}

/** Narrow by who holds or pays for the seat; omit to read every in-scope seat. */
export interface InScopeSeatFilter {
  participantIds?: readonly string[];
  customerIds?: readonly string[];
}

/** An `InScopeSeat`'s columns from `seats`, with the scoping embed. */
const SEAT_COLUMNS = `id, product_id, participant_id, customer_id, started_at, ended_at, ${SEAT_PLACEMENTS_EMBED}, ${IN_SCOPE_SEAT_EMBED}`;

/** An `InScopeSeat`'s columns from `waitlist_entries`, with the scoping embed. */
const WAITLIST_COLUMNS = `id, product_id, participant_id, customer_id, created_at, ${IN_SCOPE_WAITLIST_EMBED}`;

/** The seats live now on Programme products. */
export function inScopeSeatsQuery(db: PartnerDb) {
  return db
    .from("seats")
    .select(SEAT_COLUMNS, { count: "exact" })
    .eq("is_live", true)
    .eq(IN_SCOPE_SEAT_FILTER, PROGRAMME_TERMS_SLUG);
}

/**
 * The open waitlist entries on Programme products: a place whose date's session
 * has ended waits for nothing (`is_open`, the database's answer).
 */
export function inScopeWaitlistQuery(db: PartnerDb) {
  return db
    .from("waitlist_entries")
    .select(WAITLIST_COLUMNS, { count: "exact" })
    .eq(IN_SCOPE_WAITLIST_FILTER, PROGRAMME_TERMS_SLUG)
    .eq("is_open", true);
}

type SeatRow = NonNullable<
  Awaited<ReturnType<typeof inScopeSeatsQuery>>["data"]
>[number];
type WaitlistRow = NonNullable<
  Awaited<ReturnType<typeof inScopeWaitlistQuery>>["data"]
>[number];

/** A live seat as the scope's unit. */
export function inScopeSeatFromSeat(row: SeatRow): InScopeSeat {
  return {
    id: row.id,
    product_id: row.product_id,
    group_id: placedGroupOf(row),
    participant_id: row.participant_id,
    customer_id: row.customer_id,
    status: "active",
    signed_up_at: row.started_at,
  };
}

/**
 * A waitlist entry as the scope's unit. Its sign-up is when the entry was
 * written — the join, or the demote that put the child in line — never the
 * queue's ordering key, which an unanswered seat offer moves to the back of the
 * line while the entry keeps its id.
 */
export function inScopeSeatFromWaitlist(row: WaitlistRow): InScopeSeat {
  return {
    id: row.id,
    product_id: row.product_id,
    group_id: null,
    participant_id: row.participant_id,
    customer_id: row.customer_id,
    status: "waitlisted",
    signed_up_at: row.created_at,
  };
}

/** Ascending by id — the order PostgREST sorts a uuid in, as lowercase hex. */
export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * One keyset batch over two tables that share an id space: each fetch asked for
 * `take` rows after the same cursor, in id order, and the batch is the first
 * `take` of the two merged — so the next batch, asked after its last id, picks up
 * exactly where it stopped on both sides. The exact count is the two counts
 * summed, which is what `readPartnerPage` checks a short batch against; a side
 * that came back short of its own count was truncated and throws here, since
 * the merge could otherwise hide it.
 */
export async function mergedKeysetBatch<Row extends { id: string }>(
  label: string,
  take: number,
  sides: readonly PromiseLike<{
    data: Row[] | null;
    error: unknown;
    count: number | null;
  }>[],
): Promise<{ data: Row[]; error: null; count: number }> {
  const batches = await Promise.all(sides);
  const rows: Row[] = [];
  let count = 0;
  for (const batch of batches) {
    if (batch.error) throw batch.error;
    if (batch.data === null || batch.count === null) {
      throw new Error(`${label}: a fetch returned no data or no count`);
    }
    if (batch.data.length < take && batch.count > batch.data.length) {
      throw new Error(
        `${label}: received ${batch.data.length} of ${batch.count} matching rows — the response was truncated`,
      );
    }
    rows.push(...batch.data);
    count += batch.count;
  }
  rows.sort((a, b) => compareIds(a.id, b.id));
  return { data: rows.slice(0, take), error: null, count };
}

/**
 * Every in-scope seat — a live seat or a waitlist entry, on a Programme product
 * — optionally narrowed to those held by `participantIds` or paid for by
 * `customerIds` (one matching either is returned once). Ascending by id.
 *
 * For a resource that needs the whole set to assemble its records (families,
 * campaign funnels). A resource that pages seats one to one — enrolments,
 * research rows — pages its own selects of the two tables instead of reading
 * all of them per request.
 */
export async function readInScopeSeats(
  db: PartnerDb,
  filter: InScopeSeatFilter = {},
): Promise<InScopeSeat[]> {
  const seats = new Map<string, InScopeSeat>();
  const keep = (place: InScopeSeat) => seats.set(place.id, place);

  if (filter.participantIds === undefined && filter.customerIds === undefined) {
    for (const row of await walkPages("partner in-scope seats", (from, to) =>
      inScopeSeatsQuery(db).order("id").range(from, to),
    )) {
      keep(inScopeSeatFromSeat(row));
    }
    for (const row of await walkPages("partner in-scope waitlist entries", (from, to) =>
      inScopeWaitlistQuery(db).order("id").range(from, to),
    )) {
      keep(inScopeSeatFromWaitlist(row));
    }
  } else {
    // Chunked for the URL, walked for the rows: one person holds many seats
    // over the terms, so a chunk of keys is not a bound on what comes back.
    const narrowings = [
      { column: "participant_id", keys: filter.participantIds ?? [] },
      { column: "customer_id", keys: filter.customerIds ?? [] },
    ] as const;
    for (const { column, keys } of narrowings) {
      for (const chunk of chunkKeys([...keys])) {
        for (const row of await walkPages(`partner in-scope seats by ${column}`, (from, to) =>
          inScopeSeatsQuery(db).in(column, chunk).order("id").range(from, to),
        )) {
          keep(inScopeSeatFromSeat(row));
        }
        for (const row of await walkPages(
          `partner in-scope waitlist entries by ${column}`,
          (from, to) =>
            inScopeWaitlistQuery(db).in(column, chunk).order("id").range(from, to),
        )) {
          keep(inScopeSeatFromWaitlist(row));
        }
      }
    }
  }

  return [...seats.values()].sort((a, b) => compareIds(a.id, b.id));
}

/** The key `readSeatHolders` answers with: one participant on one product. */
export function seatHolderKey(participantId: string, productId: string): string {
  return `${participantId}|${productId}`;
}

/**
 * Which of these participants holds a live seat on which Programme product, as
 * a set of `seatHolderKey`s — through `readInScopeSeats`, so batched and
 * chunked like it.
 *
 * For a resource whose rows reference a person rather than a seat (feedback,
 * attendance marks): cancelling, removing or moving a seat leaves those rows
 * behind, so a row is in scope only while its person still holds a live seat
 * on the row's product, and this is the set a build checks that against.
 */
export async function readSeatHolders(
  db: PartnerDb,
  participantIds: readonly string[],
): Promise<Set<string>> {
  const seats = await readInScopeSeats(db, {
    participantIds: [...new Set(participantIds)],
  });
  return new Set(seats.map((seat) => seatHolderKey(seat.participant_id, seat.product_id)));
}

// ---------------------------------------------------------------------------
// Product status
// ---------------------------------------------------------------------------

/**
 * Each product's effective status at `now` — the same derivation the database's
 * `effective_status()` makes, from the same two dates — batched rather than one
 * RPC per product. An id with no product is absent from the map.
 */
export async function readEffectiveStatuses(
  db: PartnerDb,
  productIds: readonly string[],
  now: Date,
): Promise<Map<string, EffectiveProductStatus>> {
  const wanted = [...new Set(productIds)];
  const statuses = new Map<string, EffectiveProductStatus>();

  for (const chunk of chunkKeys(wanted)) {
    // Keyed on the product id, one row per key: bounded by the chunk.
    const products = await db
      .from("products")
      .select("id, start_date, end_date, timezone")
      .in("id", chunk);
    if (products.error) throw products.error;

    for (const product of products.data) {
      statuses.set(product.id, effectiveStatus(product, now));
    }
  }
  return statuses;
}
