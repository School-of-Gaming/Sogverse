import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  callServiceRoleRpcRaw,
  createAdminTestClient,
  createAuthenticatedClient,
  dbTime,
} from "./helpers";
import { createTestProduct, deleteTestProducts } from "./product-helpers";

/**
 * A seat's computed fields `is_live` and `is_held` are the database's answer to
 * whether it is live now and whether it holds its place, read beside the row.
 * They answer exactly what `is_live_seat()` and `is_held_seat()` admit, whether
 * a read selects them or filters on them, over the four periods that tell the
 * two predicates apart; a seat the database ended a moment ago reads as
 * neither, because the answer is on the clock that stamped its end; and a
 * caller reading them sees only the seats their own RLS already shows them.
 */

const PRODUCT = "00000000-0000-0000-0000-0000000006f5";
const ENDED_PRODUCT = "00000000-0000-0000-0000-0000000006f6";

type Period = "open" | "ended" | "starts_later" | "ends_later";

interface Bounds {
  started_at: string;
  ended_at: string | null;
}

const answers = z.array(
  z.object({ id: z.string(), is_live: z.boolean(), is_held: z.boolean() }),
);

describe("a seat's is_live and is_held", () => {
  const admin = createAdminTestClient();
  const seats = new Map<string, Period>();
  const periods = new Map<Period, Bounds>();

  beforeAll(async () => {
    await deleteTestProducts(admin, [PRODUCT, ENDED_PRODUCT]);
    await createTestProduct({ id: PRODUCT, seatCount: null, forGamers: true, forParents: true });
    await createTestProduct({ id: ENDED_PRODUCT, seatCount: null, forGamers: true });

    const [past, earlier, later] = await Promise.all([
      dbTime(-3_600_000),
      dbTime(-1_800_000),
      dbTime(86_400_000),
    ]);
    // One participant per period: an enrollment holds one open seat, and its
    // periods never overlap. CUSTOMER pays for the first three; CUSTOMER_2
    // holds the fourth for themselves.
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
    await deleteTestProducts(admin, [PRODUCT, ENDED_PRODUCT]);
  });

  /** Each period's answers as a read selects them, by period. */
  async function selected(): Promise<Map<Period, { is_live: boolean; is_held: boolean }>> {
    const { data, error } = await admin
      .from("seats")
      .select("id, is_live, is_held")
      .eq("product_id", PRODUCT);
    expect(error).toBeNull();
    return new Map(
      answers.parse(data).flatMap(({ id, is_live, is_held }) => {
        const period = seats.get(id);
        return period === undefined ? [] : [[period, { is_live, is_held }] as const];
      }),
    );
  }

  /** The periods a filter on a computed field keeps, sorted. */
  async function filteredOn(field: "is_live" | "is_held"): Promise<Period[]> {
    const { data, error } = await admin
      .from("seats")
      .select("id")
      .eq("product_id", PRODUCT)
      .eq(field, true);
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

  it("is_live answers what is_live_seat admits, selected or filtered on", async () => {
    const expected = await admittedBy("is_live_seat");
    // Non-vacuity: the periods tell the two predicates apart.
    expect(expected).toEqual(["ends_later", "open"]);
    const answered = await selected();
    expect([...answered].filter(([, a]) => a.is_live).map(([p]) => p).sort()).toEqual(expected);
    expect(await filteredOn("is_live")).toEqual(expected);
  });

  it("is_held answers what is_held_seat admits, selected or filtered on", async () => {
    const expected = await admittedBy("is_held_seat");
    expect(expected).toEqual(["ends_later", "open", "starts_later"]);
    const answered = await selected();
    expect([...answered].filter(([, a]) => a.is_held).map(([p]) => p).sort()).toEqual(expected);
    expect(await filteredOn("is_held")).toEqual(expected);
  });

  it("reads a seat the database ended a moment ago as neither held nor live", async () => {
    const enrollment = await admin
      .from("enrollments")
      .insert({ product_id: ENDED_PRODUCT, participant_id: TEST_IDS.GAMER })
      .select("id")
      .single();
    if (enrollment.error) throw enrollment.error;
    const seat = await admin
      .from("seats")
      .insert({
        enrollment_id: enrollment.data.id,
        product_id: ENDED_PRODUCT,
        participant_id: TEST_IDS.GAMER,
        customer_id: TEST_IDS.CUSTOMER,
        started_at: (await dbTime(-60_000)).toISOString(),
        start_cause: "admin_enrolled",
      })
      .select("id")
      .single();
    if (seat.error) throw seat.error;

    const { error } = await admin.rpc("end_seat", {
      p_seat_id: seat.data.id,
      p_cause: "admin_removed",
    });
    expect(error).toBeNull();

    // Read at once, by the admin and by the family it belongs to: the end is
    // the database's instant, and so is the answer.
    const customer = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    for (const client of [admin, customer]) {
      const { data, error: readError } = await client
        .from("seats")
        .select("id, is_live, is_held")
        .eq("id", seat.data.id);
      expect(readError).toBeNull();
      expect(answers.parse(data)).toEqual([
        { id: seat.data.id, is_live: false, is_held: false },
      ]);
    }
  });

  it("answers a parent only about the seats their own RLS shows them", async () => {
    const [customer, customer2] = await Promise.all([
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER.email, TEST_CREDENTIALS.CUSTOMER.password),
      createAuthenticatedClient(TEST_CREDENTIALS.CUSTOMER_2.email, TEST_CREDENTIALS.CUSTOMER_2.password),
    ]);

    async function periodsReadBy(client: typeof customer): Promise<Period[]> {
      const { data, error } = await client
        .from("seats")
        .select("id, is_live, is_held")
        .eq("product_id", PRODUCT)
        .eq("is_held", true);
      expect(error).toBeNull();
      return answers
        .parse(data)
        .flatMap(({ id }) => seats.get(id) ?? [])
        .sort();
    }

    // CUSTOMER pays for three seats, one ended; CUSTOMER_2 holds one.
    expect(await periodsReadBy(customer)).toEqual(["open", "starts_later"]);
    expect(await periodsReadBy(customer2)).toEqual(["ends_later"]);
  });
});
