import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { heldSeatFilter, liveSeatFilter } from "@/lib/constants/enrollments";
import { TEST_IDS } from "./constants";
import { callServiceRoleRpcRaw, createAdminTestClient, dbNow, dbTime } from "./helpers";
import { createTestProduct, deleteTestProducts } from "./product-helpers";

/**
 * The PostgREST twins of the two seat predicates select exactly the seats the
 * database's own `is_live_seat()` and `is_held_seat()` admit. A reader that
 * narrows seats in its query rather than after the read states its rule
 * through `liveSeatFilter` or `heldSeatFilter`, so the filters are held to the
 * functions here, over the four periods that tell the two predicates apart.
 */

const PRODUCT = "00000000-0000-0000-0000-0000000006f5";

type Period = "open" | "ended" | "starts_later" | "ends_later";

interface Bounds {
  started_at: string;
  ended_at: string | null;
}

describe("liveSeatFilter and heldSeatFilter", () => {
  const admin = createAdminTestClient();
  const seats = new Map<string, Period>();
  const periods = new Map<Period, Bounds>();

  beforeAll(async () => {
    await deleteTestProducts(admin, [PRODUCT]);
    await createTestProduct({ id: PRODUCT, seatCount: null, forGamers: true, forParents: true });

    const [past, earlier, later] = await Promise.all([
      dbTime(-3_600_000),
      dbTime(-1_800_000),
      dbTime(86_400_000),
    ]);
    // One participant per period: an enrollment holds one open seat, and its
    // periods never overlap.
    const rows: [Period, string, Date, Date | null][] = [
      ["open", TEST_IDS.GAMER, past, null],
      ["ended", TEST_IDS.GAMER_2, past, earlier],
      ["starts_later", TEST_IDS.CUSTOMER, later, null],
      ["ends_later", TEST_IDS.CUSTOMER_2, past, later],
    ];
    for (const [period, participantId, startedAt, endedAt] of rows) {
      const enrollment = await admin
        .from("enrollments")
        .insert({ product_id: PRODUCT, participant_id: participantId })
        .select("id")
        .single();
      if (enrollment.error) throw enrollment.error;
      const seat = await admin
        .from("seats")
        .insert({
          enrollment_id: enrollment.data.id,
          product_id: PRODUCT,
          participant_id: participantId,
          customer_id: participantId === TEST_IDS.CUSTOMER_2 ? participantId : TEST_IDS.CUSTOMER,
          started_at: startedAt.toISOString(),
          start_cause: "admin_enrolled",
          ended_at: endedAt?.toISOString() ?? null,
          end_cause: endedAt === null ? null : "admin_removed",
        })
        .select("id, started_at, ended_at")
        .single();
      if (seat.error) throw seat.error;
      seats.set(seat.data.id, period);
      periods.set(period, { started_at: seat.data.started_at, ended_at: seat.data.ended_at });
    }
  });

  afterAll(async () => {
    await deleteTestProducts(admin, [PRODUCT]);
  });

  /** The periods a filter selects, sorted. */
  async function selectedBy(filter: string): Promise<Period[]> {
    const { data, error } = await admin
      .from("seats")
      .select("id")
      .eq("product_id", PRODUCT)
      .or(filter);
    expect(error).toBeNull();
    return (data ?? []).flatMap((row) => seats.get(row.id) ?? []).sort();
  }

  /**
   * The periods a database predicate admits, sorted. Called raw, because an
   * open period's NULL end is an argument the generated types cannot express.
   */
  async function admittedBy(predicate: "is_live_seat" | "is_held_seat"): Promise<Period[]> {
    const admitted: Period[] = [];
    for (const [period, bounds] of periods) {
      const args =
        predicate === "is_live_seat"
          ? { p_started_at: bounds.started_at, p_ended_at: bounds.ended_at }
          : { p_ended_at: bounds.ended_at };
      if (z.boolean().parse(await callServiceRoleRpcRaw(predicate, args))) {
        admitted.push(period);
      }
    }
    return admitted.sort();
  }

  it("liveSeatFilter selects what is_live_seat admits", async () => {
    const expected = await admittedBy("is_live_seat");
    // Non-vacuity: the periods tell the two predicates apart.
    expect(expected).toEqual(["ends_later", "open"]);
    expect(await selectedBy(liveSeatFilter(await dbNow()))).toEqual(expected);
  });

  it("heldSeatFilter selects what is_held_seat admits", async () => {
    const expected = await admittedBy("is_held_seat");
    expect(expected).toEqual(["ends_later", "open", "starts_later"]);
    expect(await selectedBy(heldSeatFilter(await dbNow()))).toEqual(expected);
  });
});
