import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createAdminTestClient, createAuthenticatedClient } from "./helpers";
import { TEST_IDS, TEST_CREDENTIALS } from "./constants";
import {
  createTestProduct,
  deleteTestProducts,
  seatFixture,
  waitlistEntryFixture,
} from "./product-helpers";
import { EnrollmentsService } from "@/services/enrollments/enrollments.service";

/**
 * Pins the parent-side dashboard reads against a product whose term ended long
 * ago: the "My Clubs / Camps / Events" rail joins and the detail join the
 * enrollment read runs. They walk `enrollments` (and `waitlist_entries`) →
 * `products` → (`schedule_slots`, `product_translations`), and each of those
 * tables decides the product half with the same read predicate, so a product
 * that dropped out of any layer would take the family's own history off their
 * dashboard.
 *
 * Every product stays readable by direct link forever (owner decision,
 * 2026-09-15), so no caller is refused a product. The predicate's own
 * before/after — every caller gets the same answer for any product that exists,
 * and `false` only for an id no product has — is proved once, in
 * `exposed-function-scope.test.ts`. What is left here is the *surface* claim:
 * these joins hand the dashboard a whole product, slots and names included.
 */

/**
 * A term that ended long ago, in a zone that cannot argue about it: the
 * fixtures' timezone is UTC and the date is years back. It closes no read, but
 * it is what makes these the *history* reads rather than ordinary ones.
 */
const CLOSED_END = "2020-01-31";

const CLOSED_SEAT_PRODUCT = "00000000-0000-0000-0000-0000000005e5";
const CLOSED_WAITLISTED_PRODUCT = "00000000-0000-0000-0000-0000000005e6";
/** A product the family's seat on has ended — a cancellation, or a removal. */
const ENDED_SEAT_PRODUCT = "00000000-0000-0000-0000-0000000005e7";
const ALL_PRODUCTS = [
  CLOSED_SEAT_PRODUCT,
  CLOSED_WAITLISTED_PRODUCT,
  ENDED_SEAT_PRODUCT,
];

describe("purchaser dashboard: product join shapes on an ended term", () => {
  let admin: SupabaseClient<Database>;
  let customerClient: SupabaseClient<Database>;
  let heldEnrollmentId: string;
  let endedEnrollmentId: string;

  beforeAll(async () => {
    admin = createAdminTestClient();
    customerClient = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);

    // The parent dashboard's enrollment read embeds the product's schedule
    // slots and translations under the product. The held seat's product
    // carries both so the detail-join assertion can prove the read reaches the
    // *children*, not just the product row — an empty slots array drops the
    // session from the dashboard and an empty translations array renders a
    // blank product name.
    await createTestProduct({
      id: CLOSED_SEAT_PRODUCT,
      endDate: CLOSED_END,
      seatCount: 10,
      slots: [{ weekday: 1, startTime: "10:00" }],
    });
    for (const id of [CLOSED_WAITLISTED_PRODUCT, ENDED_SEAT_PRODUCT]) {
      await createTestProduct({ id, endDate: CLOSED_END, seatCount: 10 });
    }

    // CUSTOMER's places, one of each kind the rail renders, written as
    // fixture rather than through the signup RPCs.
    const family = { participantId: TEST_IDS.GAMER, customerId: TEST_IDS.CUSTOMER };
    heldEnrollmentId = (
      await seatFixture(admin, { productId: CLOSED_SEAT_PRODUCT, ...family })
    ).enrollmentId;
    await waitlistEntryFixture(admin, {
      productId: CLOSED_WAITLISTED_PRODUCT,
      ...family,
      waitlistedAt: "2020-01-01T00:00:00Z",
    });

    // A seat held and then ended through the one writer, as the Stripe
    // deletion or an admin removal ends one.
    const endedSeat = await seatFixture(admin, { productId: ENDED_SEAT_PRODUCT, ...family });
    endedEnrollmentId = endedSeat.enrollmentId;
    const ended = await admin.rpc("end_seat", {
      p_seat_id: endedSeat.seatId,
      p_cause: "admin_removed",
    });
    if (ended.error) throw ended.error;

    const trans = await admin.from("product_translations").insert({
      product_id: CLOSED_SEAT_PRODUCT,
      locale: "en",
      name: "Finished Camp",
      short_description: "Seeded for the detail-join RLS assertion.",
    });
    if (trans.error) throw trans.error;
  });

  afterAll(async () => {
    await deleteTestProducts(admin, ALL_PRODUCTS);
  });

  it("customer with a seat on it can SELECT the ended product", async () => {
    const { data, error } = await customerClient
      .from("products")
      .select("id, end_date")
      .eq("id", CLOSED_SEAT_PRODUCT)
      .maybeSingle();

    expect(error).toBeNull();
    expect(data?.id).toBe(CLOSED_SEAT_PRODUCT);
    // Non-vacuity: the row really is one whose term is years over, which is the
    // shape the dashboard has to keep rendering.
    expect(data?.end_date).toBe(CLOSED_END);
  });

  it("customer with a waitlist entry on it can SELECT the ended product", async () => {
    const { data, error } = await customerClient
      .from("products")
      .select("id, end_date")
      .eq("id", CLOSED_WAITLISTED_PRODUCT)
      .maybeSingle();

    expect(error).toBeNull();
    expect(data?.id).toBe(CLOSED_WAITLISTED_PRODUCT);
    expect(data?.end_date).toBe(CLOSED_END);
  });

  it("rail joins: the enrollment and the waitlist entry both carry their product", async () => {
    // A customer reads their own enrollments and waitlist entries with the
    // product embedded (just the columns the assertion needs). These are the
    // shapes the rail renders from: a row whose embedded product came back null
    // is a card with no club on it.
    const [enrollments, entries] = await Promise.all([
      customerClient
        .from("enrollments")
        .select("product_id, product:products(id, end_date)")
        .in("product_id", ALL_PRODUCTS),
      customerClient
        .from("waitlist_entries")
        .select("product_id, product:products(id, end_date)")
        .in("product_id", ALL_PRODUCTS),
    ]);

    expect(enrollments.error).toBeNull();
    expect(entries.error).toBeNull();
    const enrolled = new Map((enrollments.data ?? []).map((row) => [row.product_id, row]));
    const waiting = new Map((entries.data ?? []).map((row) => [row.product_id, row]));

    expect(enrolled.get(CLOSED_SEAT_PRODUCT)?.product.id).toBe(CLOSED_SEAT_PRODUCT);
    expect(enrolled.get(ENDED_SEAT_PRODUCT)?.product.id).toBe(ENDED_SEAT_PRODUCT);
    expect(waiting.get(CLOSED_WAITLISTED_PRODUCT)?.product.id).toBe(
      CLOSED_WAITLISTED_PRODUCT,
    );
  });

  it("detail join: the purchaser reads the ended product's slots and translations", async () => {
    const { data: row, error } = await customerClient
      .from("products")
      .select(
        "id, end_date, schedule_slots(weekday), product_translations(locale, name)",
      )
      .eq("id", CLOSED_SEAT_PRODUCT)
      .maybeSingle();

    expect(error).toBeNull();
    expect(row?.id).toBe(CLOSED_SEAT_PRODUCT);
    expect(row?.end_date).toBe(CLOSED_END);
    // The product row is not enough: the satellite tables carry their own
    // policies, and the dashboard reads both through this join.
    expect(row?.schedule_slots.length).toBeGreaterThan(0);
    expect(row?.product_translations.length).toBeGreaterThan(0);
  });

  it("the dashboard read keeps an ended enrollment, marked ended, beside the held one", async () => {
    // The family dashboards draw an enrollment whose seats have all ended as a
    // finished card, so the read behind them has to return it — and say when
    // it ended.
    const rows = await new EnrollmentsService(customerClient).getMyEnrollments("customer");
    const byProduct = new Map(rows.map((row) => [row.product.id, row]));

    expect(byProduct.get(CLOSED_SEAT_PRODUCT)?.enrollmentId).toBe(heldEnrollmentId);
    expect(byProduct.get(CLOSED_SEAT_PRODUCT)?.endedAt).toBeNull();
    const ended = byProduct.get(ENDED_SEAT_PRODUCT);
    expect(ended?.enrollmentId).toBe(endedEnrollmentId);
    expect(ended?.liveSeatId).toBeNull();
    expect(ended?.endedAt).toBeInstanceOf(Date);
    // A waitlist place is the other read's, never this one's.
    expect(byProduct.has(CLOSED_WAITLISTED_PRODUCT)).toBe(false);
  });
});
