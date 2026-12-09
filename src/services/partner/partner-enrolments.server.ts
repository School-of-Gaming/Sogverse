import "server-only";

import { z } from "zod";

import { readPartnerPage } from "@/lib/api/partner-cursor.server";
import { Constants } from "@/types";
import type {
  PartnerEnrolment,
  PartnerEnrolmentStatus,
  PartnerEnrolmentsQuery,
} from "./partner.contracts";
import {
  inScopeSeatFromSeat,
  inScopeSeatFromWaitlist,
  inScopeSeatsQuery,
  inScopeWaitlistQuery,
  mergedKeysetBatch,
  readEffectiveStatuses,
  type InScopeSeat,
} from "./partner-scope.server";
import type { PartnerDb } from "./partner-shared-db.server";
import {
  creationKey,
  readCreations,
  readRecordedSessionsByGroup,
  readSeatConsents,
} from "./partner-shared-lookups.server";
import { reportedEnrolmentStatus, toUtcIso } from "./partner-shared-values";

/**
 * `/enrolments`: one record per in-scope place — a live seat or a waitlist
 * entry on a Programme product — paged by id across the two.
 *
 * Every filter but one is a column of the place and goes to the database as it
 * stands. The exception is `status`, which filters on the REPORTED value,
 * and that value depends on the product's effective status, which the database
 * does not store. So the query narrows to the kinds of place that can report
 * the asked-for value — seats report `active` or `completed`, waitlist entries
 * `waitlisted` — and `build` drops the seats whose product decided otherwise:
 * `status=active` fetches seats and drops those on completed products;
 * `status=completed` fetches seats and drops those on products that have not
 * completed.
 */

const EFFECTIVE_PRODUCT_STATUSES = Constants.public.Enums.effective_product_status;

/**
 * Whether a place of this stored kind can report `reported` under some product
 * status — derived from `reportedEnrolmentStatus` itself rather than written
 * out, so the query's narrowing cannot drift from the derivation `build`
 * applies after it. No filter asks for every kind.
 */
function canReport(
  stored: InScopeSeat["status"],
  reported: PartnerEnrolmentStatus | undefined,
): boolean {
  return (
    reported === undefined ||
    EFFECTIVE_PRODUCT_STATUSES.some(
      (product) => reportedEnrolmentStatus(stored, product) === reported,
    )
  );
}

const seatId = z.string().uuid();

export async function readEnrolments(
  db: PartnerDb,
  query: PartnerEnrolmentsQuery,
  now: Date,
): Promise<{ data: PartnerEnrolment[]; next_cursor: string | null }> {
  const fetchPlaces = (after: string | null, take: number) => {
    const sides: PromiseLike<{
      data: InScopeSeat[] | null;
      error: unknown;
      count: number | null;
    }>[] = [];
    if (canReport("active", query.status)) {
      let seats = inScopeSeatsQuery(db);
      if (query.product_id !== undefined) seats = seats.eq("product_id", query.product_id);
      if (query.participant_id !== undefined) {
        seats = seats.eq("participant_id", query.participant_id);
      }
      if (query.parent_id !== undefined) seats = seats.eq("customer_id", query.parent_id);
      if (after !== null) seats = seats.gt("id", after);
      sides.push(
        seats
          .order("id")
          .limit(take)
          .then((batch) => ({ ...batch, data: batch.data?.map((row) => inScopeSeatFromSeat(row, now)) ?? null })),
      );
    }
    if (canReport("waitlisted", query.status)) {
      let entries = inScopeWaitlistQuery(db);
      if (query.product_id !== undefined) entries = entries.eq("product_id", query.product_id);
      if (query.participant_id !== undefined) {
        entries = entries.eq("participant_id", query.participant_id);
      }
      if (query.parent_id !== undefined) entries = entries.eq("customer_id", query.parent_id);
      if (after !== null) entries = entries.gt("id", after);
      sides.push(
        entries
          .order("id")
          .limit(take)
          .then((batch) => ({
            ...batch,
            data: batch.data?.map(inScopeSeatFromWaitlist) ?? null,
          })),
      );
    }
    return mergedKeysetBatch("partner /enrolments page", take, sides);
  };

  type Row = InScopeSeat;
  const keyOf = (row: Row) => row.id;

  const build = async (rows: Row[]): Promise<(PartnerEnrolment | null)[]> => {
    const productStatuses = await readEffectiveStatuses(
      db,
      rows.map((row) => row.product_id),
      now,
    );

    const reported = rows.map((row) => {
      const productStatus = productStatuses.get(row.product_id);
      if (productStatus === undefined) {
        throw new Error(
          `partner /enrolments: seat ${row.id} is on product ${row.product_id}, which has no status`,
        );
      }
      const status = reportedEnrolmentStatus(row.status, productStatus);
      return query.status === undefined || status === query.status ? status : null;
    });

    // Enriched only once the status filter has spoken, so a walk that drops
    // most of a batch does not pay for the records it drops.
    const kept = rows.filter((_, i) => reported[i] !== null);
    const placed = kept.flatMap((row) =>
      row.group_id === null
        ? []
        : [{ group_id: row.group_id, participant_id: row.participant_id }],
    );
    const [consents, sessionsByGroup, creations] = await Promise.all([
      readSeatConsents(db, kept, now),
      readRecordedSessionsByGroup(
        db,
        placed.map((pair) => pair.group_id),
      ),
      readCreations(db, placed),
    ]);

    return rows.map((row, i) => {
      const status = reported[i];
      if (status === null) return null;

      const seatConsents = consents.get(row.id);
      if (seatConsents === undefined) {
        throw new Error(`partner /enrolments: no consents resolved for seat ${row.id}`);
      }

      // The group's recorded sessions, including those before the participant
      // joined it — the count is the group's, as the page says. No group, no
      // sessions and no creations.
      const sessions =
        row.group_id === null ? [] : (sessionsByGroup.get(row.group_id) ?? []);
      const present = sessions.filter((session) =>
        session.attendance.some(
          (mark) => mark.participant_id === row.participant_id && mark.status === "present",
        ),
      ).length;

      return {
        id: row.id,
        product_id: row.product_id,
        group_id: row.group_id,
        participant_id: row.participant_id,
        parent_id: row.customer_id,
        status,
        signed_up_at: toUtcIso(row.signed_up_at),
        consents: seatConsents,
        attendance: {
          sessions_recorded: sessions.length,
          sessions_present: present,
        },
        creations:
          row.group_id === null
            ? []
            : (creations.get(creationKey(row.group_id, row.participant_id)) ?? []),
      };
    });
  };

  return readPartnerPage({
    resource: "enrolments",
    query,
    key: seatId,
    fetch: fetchPlaces,
    keyOf,
    build,
  });
}
