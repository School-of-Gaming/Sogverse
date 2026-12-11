import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { familyProductFeed } from "@/services/family-product-feed/family-product-feed.contracts";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
  createTestAccount,
  dbNow,
  utcDayOffset,
  uniqueSuffix,
} from "./helpers";
import { TEST_CREDENTIALS, TEST_IDS } from "./constants";
import {
  createTestProduct,
  everyWeekday,
  deleteTestProducts,
  eraseEnrollments,
  seatFixture,
} from "./product-helpers";
import { seedAssignment, seedAssignments } from "./assignment-helpers";

/**
 * `get_my_family_product_feed` — the one read behind every family club, camp
 * and event page.
 *
 * This file settles two things that fail in different ways:
 *
 *   1. **Scope.** The function carries no role guard by design (see its entry in
 *      authorization-spine.test.ts), so nothing static vets it and this is the
 *      test the spine's completeness check points at. Its failure mode is
 *      answering about somebody else, and the sharp case is not an outsider —
 *      it is a SIBLING. GAMER and GAMER_2 share a parent and sit in the same
 *      group, so a naive "is the caller in this group" gate would let each read
 *      the other's page. The key is the enrollment, not the group.
 *   2. **The privacy line.** A family surface may never carry a gedu note of any
 *      scope, another child's name or marks, a parent email, the lesson-material
 *      link, a photo's uploader, or any completeness/owed state. The fixtures
 *      below deliberately populate every one of those on the staff side, so the
 *      assertions that they are absent from the family document cannot pass
 *      vacuously — which is the whole difficulty with testing an omission.
 *
 * Layout. PRODUCT_MINE is remote and runs seven days a week, so any date is a
 * legal session date; GAMER and GAMER_2 are both on GROUP_MINE's roster, both
 * children of CUSTOMER. PRODUCT_SITE is in-person, for the site block.
 * PRODUCT_UNPLACED holds a purchased-but-ungrouped enrollment — the state that
 * has no page. Every fixture seat starts SEAT_START, before the history, so a
 * test may end one in the past. CUSTOMER_2 is a parent of nobody, so they are the
 * different-family case.
 */

const PRODUCT_MINE = "00000000-0000-0000-0000-000000000607";
const PRODUCT_SITE = "00000000-0000-0000-0000-000000000608";
const PRODUCT_UNPLACED = "00000000-0000-0000-0000-000000000609";
const GROUP_MINE = "00000000-0000-0000-0000-00000000060a";
const GROUP_SITE = "00000000-0000-0000-0000-00000000060b";

const ALL_PRODUCTS = [PRODUCT_MINE, PRODUCT_SITE, PRODUCT_UNPLACED];

/** An id that is no enrollment and no seat. */
const NO_SUCH_ENROLLMENT = "00000000-0000-0000-0000-0000000006ff";

/**
 * The database's clock, read when the file loads: the dates below are built
 * then, and the feed judges them against the database's today.
 */
const DB_NOW = await dbNow();

const LONG_AGO = utcDayOffset(DB_NOW, -40);
const YESTERDAY = utcDayOffset(DB_NOW, -1);
const TWO_DAYS_AGO = utcDayOffset(DB_NOW, -2);
const SEAT_START = `${utcDayOffset(DB_NOW, -50)}T00:00:00.000Z`;

const GEDU_NOTE = "PRIVATE-STAFF-NOTE-must-never-reach-a-family";
const MATERIAL_URL = "https://drive.sog.gg/PRIVATE-lesson-plans";

describe("family product feed", () => {
  let admin: SupabaseClient<Database>;
  let anon: SupabaseClient<Database>;
  let adminAuth: SupabaseClient<Database>;
  let customerAuth: SupabaseClient<Database>;
  let customer2Auth: SupabaseClient<Database>;
  let geduAuth: SupabaseClient<Database>;
  let gamerAuth: SupabaseClient<Database>;

  /** Enrollment ids — what a page is keyed by — filled in beforeAll. */
  let minePlaced = "";
  /** The seat of minePlaced: what an old link carries. */
  let mineSeat = "";
  let siblingPlaced = "";
  /** The sibling's first seat, which the history tests end. */
  let siblingSeat = "";
  let sitePlaced = "";
  let unplaced = "";
  /** The parent's OWN seat in the same group — participant = customer. */
  let selfPlaced = "";

  /**
   * Ends an enrollment's open seat at an instant in the past, as the writers
   * do: its open placement first, at the same instant, then the seat.
   */
  async function endOpenSeat(enrollmentId: string, endedAt: string) {
    const open = await admin
      .from("seats")
      .select("id")
      .eq("enrollment_id", enrollmentId)
      .is("ended_at", null)
      .single();
    if (!open.data) throw new Error(`no open seat on ${enrollmentId}`);
    const placement = await admin
      .from("seat_placements")
      .update({ ended_at: endedAt, end_cause: "seat_ended" })
      .eq("seat_id", open.data.id)
      .is("ended_at", null);
    expect(placement.error).toBeNull();
    const seat = await admin
      .from("seats")
      .update({ ended_at: endedAt, end_cause: "admin_removed" })
      .eq("id", open.data.id);
    expect(seat.error).toBeNull();
  }

  beforeAll(async () => {
    admin = createAdminTestClient();
    anon = createAnonTestClient();
    adminAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.ADMIN.email,
      TEST_CREDENTIALS.ADMIN.password,
    );
    customerAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER.email,
      TEST_CREDENTIALS.CUSTOMER.password,
    );
    customer2Auth = await createAuthenticatedClient(
      TEST_CREDENTIALS.CUSTOMER_2.email,
      TEST_CREDENTIALS.CUSTOMER_2.password,
    );
    geduAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.GEDU.email,
      TEST_CREDENTIALS.GEDU.password,
    );
    gamerAuth = await createAuthenticatedClient(
      TEST_CREDENTIALS.GAMER.email,
      TEST_CREDENTIALS.GAMER.password,
    );

    await deleteTestProducts(admin, ALL_PRODUCTS);

    for (const id of ALL_PRODUCTS) {
      await createTestProduct({
        id,
        seatCount: null,
        startDate: utcDayOffset(DB_NOW, -60),
        // Every weekday, so any date in the run is a legal session date.
        slots: everyWeekday("17:00", 90),
      });
      await admin.from("product_translations").insert({
        product_id: id,
        locale: "en",
        name: "Family feed fixture",
        short_description: "Seeded by family-product-feed.test.ts",
      });
    }

    await admin
      .from("products")
      .update({ delivery_mode: "in_person", location_id: TEST_IDS.LOCATION_SITE })
      .eq("id", PRODUCT_SITE);

    // The gedu-only lesson link, on the product the family reads. Seeded so
    // "the document does not carry material_url" is a claim about the RPC
    // rather than about an empty column.
    await admin.from("product_staff_details").upsert({
      product_id: PRODUCT_MINE,
      material_url: MATERIAL_URL,
    });

    await admin.from("product_groups").insert([
      {
        id: GROUP_MINE,
        product_id: PRODUCT_MINE,
        name: "Cohort Family",
        public_note: "Bring headphones every week.",
        gedu_note: GEDU_NOTE,
      },
      {
        id: GROUP_SITE,
        product_id: PRODUCT_SITE,
        name: "Cohort On Site",
        gedu_note: GEDU_NOTE,
      },
    ]);

    await seedAssignments(admin, [
      { groupId: GROUP_MINE, geduId: TEST_IDS.GEDU, productId: PRODUCT_MINE },
      { groupId: GROUP_SITE, geduId: TEST_IDS.GEDU, productId: PRODUCT_SITE },
    ]);

    // The site: an admin writes the address, a gedu the two notes. Only the
    // family-facing pair may come back through this RPC.
    await admin.from("site_details").upsert({
      location_id: TEST_IDS.LOCATION_SITE,
      address: "Leppavaarankatu 9",
      notes: "Drop-off is at the main entrance.",
    });
    await admin.from("site_staff_details").upsert({
      location_id: TEST_IDS.LOCATION_SITE,
      notes: GEDU_NOTE,
    });

    // Two siblings in ONE group, plus a placement on the in-person product and
    // one purchased seat with no group at all.
    const seat = (productId: string, participantId: string, groupId: string | null) =>
      seatFixture(admin, {
        productId,
        participantId,
        customerId: TEST_IDS.CUSTOMER,
        groupId,
        startedAt: SEAT_START,
      });
    const mine = await seat(PRODUCT_MINE, TEST_IDS.GAMER, GROUP_MINE);
    minePlaced = mine.enrollmentId;
    mineSeat = mine.seatId;
    const sibling = await seat(PRODUCT_MINE, TEST_IDS.GAMER_2, GROUP_MINE);
    siblingPlaced = sibling.enrollmentId;
    siblingSeat = sibling.seatId;
    sitePlaced = (await seat(PRODUCT_SITE, TEST_IDS.GAMER, GROUP_SITE)).enrollmentId;
    unplaced = (await seat(PRODUCT_UNPLACED, TEST_IDS.GAMER, null)).enrollmentId;
    // The parent's own seat, in the same group as their children's. Written
    // directly rather than through create_booking, exactly as every other row
    // here is: this file tests the read, and the audience gate that would police
    // the write has its own coverage in the enrollment suite. What matters here
    // is that the shape (participant = customer) is one the tables permit.
    selfPlaced = (await seat(PRODUCT_MINE, TEST_IDS.CUSTOMER, GROUP_MINE)).enrollmentId;

    // Three sessions of stored history on GROUP_MINE, seeded directly rather
    // than through the gedu write RPCs: this file tests the read, and direct
    // inserts sidestep the write validator's horizon and past-only rules so the
    // history can stretch back beyond a child's enrolment.
    const { data: sessions } = await admin
      .from("group_sessions")
      .insert(
        [LONG_AGO, TWO_DAYS_AGO, YESTERDAY].map((date) => ({
          group_id: GROUP_MINE,
          session_date: date,
          starts_at: `${date}T17:00:00.000Z`,
          ends_at: `${date}T18:30:00.000Z`,
          report: `Report for ${date}`,
          gedu_note: GEDU_NOTE,
        })),
      )
      .select("id, session_date");

    const sessionOn = (date: string) => {
      const row = (sessions ?? []).find((s) => s.session_date === date);
      if (!row) throw new Error(`fixture session missing: ${date}`);
      return row.id;
    };

    // The two siblings get DIFFERENT answers on the SAME session — the only way
    // to prove each document carries its own child's mark rather than the
    // group's map.
    await admin.from("session_attendance").insert([
      {
        session_id: sessionOn(YESTERDAY),
        participant_id: TEST_IDS.GAMER,
        status: "present",
      },
      {
        session_id: sessionOn(YESTERDAY),
        participant_id: TEST_IDS.GAMER_2,
        status: "absent",
      },
      // TWO_DAYS_AGO is marked for the sibling only, so the first child's
      // answer there is the unmarked third state rather than a stored value.
      {
        session_id: sessionOn(TWO_DAYS_AGO),
        participant_id: TEST_IDS.GAMER_2,
        status: "present",
      },
    ]);
  });

  afterAll(async () => {
    await eraseEnrollments(admin, (q) => q.in("product_id", ALL_PRODUCTS));
    await deleteTestProducts(admin, ALL_PRODUCTS);
    await admin
      .from("site_details")
      .delete()
      .eq("location_id", TEST_IDS.LOCATION_SITE);
    await admin
      .from("site_staff_details")
      .delete()
      .eq("location_id", TEST_IDS.LOCATION_SITE);
  });

  // -------------------------------------------------------------------------
  // 1. The document, parsed against real Postgres output
  // -------------------------------------------------------------------------

  describe("the document", () => {
    it("hands the gamer their own page, parsed through the contract schema", async () => {
      const { data, error } = await gamerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      expect(error).toBeNull();

      const feed = familyProductFeed.parse(data);

      // `participant`, not `gamer`: the seat's occupant can be a
      // parent, and the contract is `.strict()`, so this parse is what would
      // fail if the RPC and the schema ever disagreed about the key again.
      expect(feed.participant.id).toBe(TEST_IDS.GAMER);
      expect(feed.participant.first_name).toBeTruthy();
      expect(feed.group.id).toBe(GROUP_MINE);
      expect(feed.group.name).toBe("Cohort Family");
      // A named group needs no fallback letter.
      expect(feed.group.fallback_ordinal).toBeNull();
      expect(feed.group.public_note).toContain("headphones");
      expect(feed.product.id).toBe(PRODUCT_MINE);
      expect(feed.product.schedule_slots).toHaveLength(7);
      expect(feed.product.translations[0]?.name).toBe("Family feed fixture");
      // Remote product: no building, so no site block at all.
      expect(feed.site).toBeNull();
      expect(feed.gedus.map((g) => g.id)).toEqual([TEST_IDS.GEDU]);
    });

    it("hands a linked parent the same page", async () => {
      const asGamer = await gamerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      const asParent = await customerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });

      expect(asParent.error).toBeNull();
      // Byte-identical: the parent and the child read one page, and any future
      // per-role trimming has to be a deliberate change to this expectation.
      expect(familyProductFeed.parse(asParent.data)).toEqual(
        familyProductFeed.parse(asGamer.data),
      );
    });

    /**
     * **A parent's own seat is a page like any other**, and this is the case
     * the `participant` key exists for.
     *
     * The access predicate's first arm — "the enrollment's participant is
     * the caller" — is what admits it, with the parent-link fallback never
     * reached; the plan calls that true by construction post-rename, and this
     * is where "by construction" is checked rather than assumed. The child of
     * the same parent, in the same group, is *not* reachable from this
     * document, which is the same enrollment-not-group scoping the sibling
     * case pins from the other side.
     */
    it("hands a parent their own seat, named as the participant", async () => {
      const { data, error } = await customerAuth.rpc(
        "get_my_family_product_feed",
        { p_enrollment_id: selfPlaced },
      );
      expect(error).toBeNull();

      const feed = familyProductFeed.parse(data);
      expect(feed.participant.id).toBe(TEST_IDS.CUSTOMER);
      expect(feed.group.id).toBe(GROUP_MINE);
      // Their own page carries nothing about the children sharing the group.
      expect(JSON.stringify(feed)).not.toContain(TEST_IDS.GAMER);
      expect(JSON.stringify(feed)).not.toContain(TEST_IDS.GAMER_2);
    });

    it("refuses a parent's own seat to their child", async () => {
      // The other direction of the same scoping: a child in the group cannot
      // read the adult's enrollment just because they share it.
      const { error } = await gamerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: selfPlaced,
      });
      expect(error?.code).toBe("42501");
    });

    it("carries the site on an in-person product", async () => {
      const { data } = await customerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: sitePlaced,
      });
      const feed = familyProductFeed.parse(data);

      expect(feed.site?.location_id).toBe(TEST_IDS.LOCATION_SITE);
      expect(feed.site?.name).toBeTruthy();
      expect(feed.site?.address).toBe("Leppavaarankatu 9");
      expect(feed.site?.public_note).toContain("main entrance");
    });
  });

  // -------------------------------------------------------------------------
  // 2. History and attendance
  // -------------------------------------------------------------------------

  describe("history", () => {
    it("returns the group's full stored history, newest first, unwindowed", async () => {
      const { data } = await customerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      const feed = familyProductFeed.parse(data);

      expect(feed.sessions.map((s) => s.session_date)).toEqual([
        YESTERDAY,
        TWO_DAYS_AGO,
        LONG_AGO,
      ]);
      // Every report is reachable — the decision this RPC's no-paging rule
      // exists to protect. A session that renders as "no write-up" while a
      // report exists is the regression to look for.
      for (const session of feed.sessions) {
        expect(session.report).toBe(`Report for ${session.session_date}`);
        expect(session.starts_at).toBeTruthy();
        expect(session.ends_at).toBeTruthy();
      }
    });

    it("keeps an ended seat's page, bounded at the instant its seat ended", async () => {
      // Ended between the TWO_DAYS_AGO session's start and YESTERDAY's: the
      // earlier two stay, the later report is somebody else's club now, and
      // the plan stops there too. Its subscription had paid a month further,
      // and that does not raise the bound: reports up to the day they left.
      const endedAt = `${TWO_DAYS_AGO}T18:00:00.000Z`;
      const sub = await admin.from("family_subscriptions").insert({
        customer_id: TEST_IDS.CUSTOMER,
        seat_id: siblingSeat,
        stripe_subscription_id: `sub_feed_ended_${siblingSeat}`,
        stripe_customer_id: "cus_feed_ended",
        currency: "eur",
        status: "cancelled",
        current_period_end: `${utcDayOffset(DB_NOW, 30)}T00:00:00.000Z`,
      });
      expect(sub.error).toBeNull();
      await endOpenSeat(siblingPlaced, endedAt);

      const { data, error } = await customerAuth.rpc(
        "get_my_family_product_feed",
        { p_enrollment_id: siblingPlaced },
      );
      expect(error).toBeNull();
      const feed = familyProductFeed.parse(data);
      expect(feed.sessions.map((s) => s.session_date)).toEqual([
        TWO_DAYS_AGO,
        LONG_AGO,
      ]);
      for (const planned of feed.planned_sessions) {
        expect(planned.startsAt.getTime()).toBeLessThan(Date.parse(endedAt));
      }
    });

    it("hands a gamer who left and rejoined one page, with their marks from both seats", async () => {
      // The sibling's seat ended in the test above; they rejoin into the same
      // group. A mark on a session after the rejoin is the second seat's.
      const rejoined = await seatFixture(admin, {
        productId: PRODUCT_MINE,
        participantId: TEST_IDS.GAMER_2,
        customerId: TEST_IDS.CUSTOMER,
        groupId: GROUP_MINE,
      });
      expect(rejoined.enrollmentId).toBe(siblingPlaced);
      const tomorrow = utcDayOffset(DB_NOW, 1);
      const later = await admin
        .from("group_sessions")
        .insert({
          group_id: GROUP_MINE,
          session_date: tomorrow,
          starts_at: `${tomorrow}T17:00:00.000Z`,
          ends_at: `${tomorrow}T18:30:00.000Z`,
          report: `Report for ${tomorrow}`,
        })
        .select("id")
        .single();
      expect(later.error).toBeNull();
      if (!later.data) throw new Error("fixture session missing");
      const mark = await admin.from("session_attendance").insert({
        session_id: later.data.id,
        participant_id: TEST_IDS.GAMER_2,
        status: "present",
      });
      expect(mark.error).toBeNull();

      try {
        const enrollments = await admin
          .from("enrollments")
          .select("id")
          .eq("product_id", PRODUCT_MINE)
          .eq("participant_id", TEST_IDS.GAMER_2);
        expect(enrollments.data?.map((e) => e.id)).toEqual([siblingPlaced]);

        const { data, error } = await customerAuth.rpc(
          "get_my_family_product_feed",
          { p_enrollment_id: siblingPlaced },
        );
        expect(error).toBeNull();
        const feed = familyProductFeed.parse(data);
        // The page is no longer bounded: the live seat's placement is open.
        expect(feed.sessions.map((s) => s.session_date)).toEqual([
          tomorrow,
          YESTERDAY,
          TWO_DAYS_AGO,
          LONG_AGO,
        ]);
        const markOn = (date: string) =>
          feed.sessions.find((s) => s.session_date === date)?.attendance;
        // TWO_DAYS_AGO was marked under the first seat, tomorrow under the second.
        expect(markOn(TWO_DAYS_AGO)).toBe("present");
        expect(markOn(tomorrow)).toBe("present");
      } finally {
        await admin.from("group_sessions").delete().eq("id", later.data.id);
        await admin.from("family_subscriptions").delete().eq("seat_id", siblingSeat);
      }
    });

    it("stops an ended seat's plan at the instant it ended, not at the end of that day", async () => {
      // Ended at noon on a day whose session starts at 17:00: that evening's
      // session is past the seat's end and must not be offered, while the day
      // before, which started earlier, stays. The parent's own seat, so the
      // siblings' marks below stand.
      const endedAt = `${YESTERDAY}T12:00:00.000Z`;
      await endOpenSeat(selfPlaced, endedAt);

      try {
        const { data, error } = await customerAuth.rpc(
          "get_my_family_product_feed",
          { p_enrollment_id: selfPlaced },
        );
        expect(error).toBeNull();
        const feed = familyProductFeed.parse(data);
        const dates = feed.planned_sessions.map((p) => p.date);
        expect(dates).toContain(TWO_DAYS_AGO);
        expect(dates).not.toContain(YESTERDAY);
        for (const planned of feed.planned_sessions) {
          expect(planned.startsAt.getTime()).toBeLessThan(Date.parse(endedAt));
        }
      } finally {
        // A rejoin, which leaves the parent's page as the earlier tests read it.
        await seatFixture(admin, {
          productId: PRODUCT_MINE,
          participantId: TEST_IDS.CUSTOMER,
          customerId: TEST_IDS.CUSTOMER,
          groupId: GROUP_MINE,
        });
      }
    });

    it("stops at a placement that ended while the seat stayed live", async () => {
      // The seat taken out of its group into the inbox: the page is the group's
      // up to the instant the seat left it, as it is for a seat that ended.
      // Out of the group seven days ago and back in six days ago, so the seat is
      // in the group again for every later case's session.
      const before = utcDayOffset(DB_NOW, -10);
      const after = utcDayOffset(DB_NOW, -5);
      const leftAt = `${utcDayOffset(DB_NOW, -7)}T12:00:00.000Z`;
      const backAt = `${utcDayOffset(DB_NOW, -6)}T00:00:00.000Z`;
      const site = await admin
        .from("seats")
        .select("id")
        .eq("enrollment_id", sitePlaced)
        .is("ended_at", null)
        .single();
      if (!site.data) throw new Error("fixture seat missing");
      const sessions = await admin
        .from("group_sessions")
        .insert(
          [before, after].map((date) => ({
            group_id: GROUP_SITE,
            session_date: date,
            starts_at: `${date}T17:00:00.000Z`,
            ends_at: `${date}T18:30:00.000Z`,
          })),
        );
      expect(sessions.error).toBeNull();
      const left = await admin
        .from("seat_placements")
        .update({ ended_at: leftAt, end_cause: "regrouped" })
        .eq("seat_id", site.data.id)
        .is("ended_at", null);
      expect(left.error).toBeNull();

      try {
        const { data, error } = await customerAuth.rpc(
          "get_my_family_product_feed",
          { p_enrollment_id: sitePlaced },
        );
        expect(error).toBeNull();
        const feed = familyProductFeed.parse(data);
        expect(feed.sessions.map((s) => s.session_date)).toEqual([before]);
      } finally {
        await admin.from("group_sessions").delete().eq("group_id", GROUP_SITE);
        const back = await admin.from("seat_placements").insert({
          seat_id: site.data.id,
          group_id: GROUP_SITE,
          product_id: PRODUCT_SITE,
          started_at: backAt,
          start_cause: "regrouped",
        });
        expect(back.error).toBeNull();
      }
    });

    it("carries the named gamer's own mark and never the sibling's", async () => {
      const mine = familyProductFeed.parse(
        (
          await customerAuth.rpc("get_my_family_product_feed", {
            p_enrollment_id: minePlaced,
          })
        ).data,
      );
      const sibling = familyProductFeed.parse(
        (
          await customerAuth.rpc("get_my_family_product_feed", {
            p_enrollment_id: siblingPlaced,
          })
        ).data,
      );

      const markOn = (feed: typeof mine, date: string) =>
        feed.sessions.find((s) => s.session_date === date)?.attendance;

      // Same session, same parent, two enrollments, two different answers.
      expect(markOn(mine, YESTERDAY)).toBe("present");
      expect(markOn(sibling, YESTERDAY)).toBe("absent");

      // Unmarked is null — a third state, not "absent". The sibling was marked
      // on this date and this child was not.
      expect(markOn(mine, TWO_DAYS_AGO)).toBeNull();
      expect(markOn(sibling, TWO_DAYS_AGO)).toBe("present");

      // And neither document mentions the other child at all.
      expect(JSON.stringify(mine)).not.toContain(TEST_IDS.GAMER_2);
      expect(JSON.stringify(sibling)).not.toContain(TEST_IDS.GAMER);
    });
  });

  // -------------------------------------------------------------------------
  // 3. The privacy line
  // -------------------------------------------------------------------------

  describe("the privacy line", () => {
    it("carries no staff-only field, with every one of them populated upstream", async () => {
      // Non-vacuity first: prove the staff side really does hold what we are
      // about to assert is absent. Without this the assertions below would pass
      // just as happily against empty columns.
      const { data: staff } = await admin
        .from("group_sessions")
        .select("gedu_note")
        .eq("group_id", GROUP_MINE)
        .limit(1)
        .single();
      expect(staff?.gedu_note).toBe(GEDU_NOTE);

      const { data } = await customerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      const document = JSON.stringify(data);

      // The note text itself, wherever it was stored — session, group or site.
      expect(document).not.toContain(GEDU_NOTE);
      // And the key names, so a future field that is merely empty today still
      // fails this test rather than sliding in.
      expect(document).not.toContain("gedu_note");
      expect(document).not.toContain("material_url");
      expect(document).not.toContain(MATERIAL_URL);
      // No roster, no other family's address, no staff workload vocabulary.
      expect(document).not.toContain("roster");
      expect(document).not.toContain("parent_email");
      expect(document).not.toContain("attention");
      // The seeded accounts' emails are all @test.local; a parent email
      // arriving anywhere in this document would carry one.
      expect(document).not.toContain("@test.local");
    });

    it("keeps the gedu note on the in-person site block", async () => {
      const { data } = await customerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: sitePlaced,
      });
      const feed = familyProductFeed.parse(data);

      // The site block is present and populated — so its lack of a staff note
      // is the RPC's choice of columns, not an absent join.
      expect(feed.site?.public_note).toContain("main entrance");
      expect(JSON.stringify(feed)).not.toContain(GEDU_NOTE);
    });
  });

  // -------------------------------------------------------------------------
  // 4. Refusals — the scope claim
  // -------------------------------------------------------------------------

  describe("refusals", () => {
    it("refuses a parent of a different family", async () => {
      const { data, error } = await customer2Auth.rpc(
        "get_my_family_product_feed",
        { p_enrollment_id: minePlaced },
      );

      expect(error).not.toBeNull();
      expect(error?.code).toBe("42501");
      expect(data).toBeNull();
    });

    it("refuses the gamer of a different enrollment, sibling or not", async () => {
      // GAMER_2 shares a parent with GAMER and sits in the SAME group, which is
      // what makes this the sharp case: a gate written against the group rather
      // than the enrollment would let this through.
      const gamer2Auth = await createAuthenticatedClient(
        TEST_CREDENTIALS.GAMER_2.email,
        TEST_CREDENTIALS.GAMER_2.password,
      );

      const { error } = await gamer2Auth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      expect(error?.code).toBe("42501");

      // Their own enrollment, in that same group, is fine — so the refusal
      // above is about whose row it is, not about the group being unreachable.
      const own = await gamer2Auth.rpc("get_my_family_product_feed", {
        p_enrollment_id: siblingPlaced,
      });
      expect(own.error).toBeNull();
    });

    it("refuses an unplaced enrollment as not-found, for its own owners", async () => {
      // Not an authorization failure — this parent owns the row. There is
      // simply no page: no group means no feed, no gedus and no group note.
      //
      // P0002 (`no_data_found`) specifically, not merely "some error that isn't
      // 42501": PostgREST maps P0002 to a 404 and P0001 to a 400, and the club
      // page is specified to render this case as not-found. A bare RAISE would
      // be P0001 and would surface as a client error the page has no state for,
      // so the code is the contract and this asserts it.
      for (const client of [customerAuth, gamerAuth]) {
        const { error } = await client.rpc("get_my_family_product_feed", {
          p_enrollment_id: unplaced,
        });
        expect(error?.code).toBe("P0002");
      }
    });

    it("answers a nonexistent enrollment exactly as it answers someone else's", async () => {
      // Identical replies, so the function cannot be used as an oracle for
      // "is this a real enrollment id".
      const missing = await customerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: NO_SUCH_ENROLLMENT,
      });
      const theirs = await customer2Auth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });

      expect(missing.error?.code).toBe("42501");
      expect(missing.error?.message).toBe(theirs.error?.message);
    });

    it("refuses staff: neither the assigned gedu nor an admin has a family page", async () => {
      // Both can read this group's data — through the gedu workspace and the
      // service-role client respectively. Neither is a party to the family
      // enrollment, and this RPC answers only to parties.
      for (const client of [geduAuth, adminAuth]) {
        const { error } = await client.rpc("get_my_family_product_feed", {
          p_enrollment_id: minePlaced,
        });
        expect(error?.code).toBe("42501");
      }
    });

    it("is not reachable without a session", async () => {
      const { error } = await anon.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      // No grant to `anon` — refused at the privilege layer, before the body.
      expect(error).not.toBeNull();
    });

    it("refuses the service-role client, which has EXECUTE but no identity", async () => {
      // The regression pin for the NULL-uid hole. `service_role` keeps its
      // grant, so this call reaches the function body — and a service-role JWT
      // carries no `sub`, so auth.uid() is NULL inside it. An ownership
      // predicate that evaluates to NULL is read as false by PL/pgSQL, which
      // would leave the guard unfired and hand back the FULL family document
      // for an arbitrary enrollment id: a complete cross-family read for any
      // server-side caller that passed through a URL-supplied id.
      //
      // `minePlaced` is a real, placed enrollment, which is what makes this
      // non-vacuous: with a nonexistent id the not-found arm raises either way
      // and a broken function would pass this test.
      const { data, error } = await admin.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });

      expect(error?.code).toBe("42501");
      expect(data).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 4b. An old link's id
  // -------------------------------------------------------------------------

  describe("resolve_my_enrollment", () => {
    it("turns a seat id from an old link into its enrollment, for the gamer and the parent", async () => {
      for (const client of [gamerAuth, customerAuth]) {
        const { data, error } = await client.rpc("resolve_my_enrollment", {
          p_id: mineSeat,
        });
        expect(error).toBeNull();
        expect(data).toBe(minePlaced);
      }
    });

    it("answers an enrollment id with itself", async () => {
      const { data, error } = await customerAuth.rpc("resolve_my_enrollment", {
        p_id: minePlaced,
      });
      expect(error).toBeNull();
      expect(data).toBe(minePlaced);
    });

    it("refuses another family's id exactly as it refuses one that is nothing", async () => {
      const theirs = await customer2Auth.rpc("resolve_my_enrollment", {
        p_id: mineSeat,
      });
      const missing = await customer2Auth.rpc("resolve_my_enrollment", {
        p_id: NO_SUCH_ENROLLMENT,
      });
      expect(theirs.error?.code).toBe("42501");
      expect(missing.error?.code).toBe("42501");
      expect(theirs.error?.message).toBe(missing.error?.message);
    });

    it("refuses the service-role client, which has no identity", async () => {
      const { error } = await admin.rpc("resolve_my_enrollment", { p_id: mineSeat });
      expect(error?.code).toBe("42501");
    });
  });

  // -------------------------------------------------------------------------
  // 5. The last editor, by id and by first name
  // -------------------------------------------------------------------------
  //
  // The family document carries `updated_by` and the first name behind it,
  // so a report card can say who wrote it. That is a deliberate widening of a
  // document whose omissions are otherwise its privacy contract: the page
  // already names every assigned gedu by id and first name, and this is the
  // same quantum of information about the same kind of person. The name
  // travels per session rather than being resolved against `gedus`, because a
  // past session's editor may have left the group since.
  //
  // Everything here runs against GROUP_SITE, which no other block in this file
  // asserts a session list for — so the history expectations above stay about
  // the three rows they were written for.

  describe("the session's last editor", () => {
    /** A second gedu on the same group — the whole point of this block. */
    let marker: SupabaseClient<Database>;
    let markerId = "";
    let markerFirstName = "";
    let writerFirstName = "";

    beforeAll(async () => {
      // Unique per run: CI's database carries the seed fixtures AND whatever a
      // previous run left behind, so a fixed address is a collision waiting to
      // happen.
      const email = `family-marker-${uniqueSuffix()}@test.local`;
      markerId = await createTestAccount({
        role: "gedu",
        email,
        firstName: "Ruut",
        lastName: "Marker",
        certified: true,
      });

      await seedAssignment(admin, { groupId: GROUP_SITE, geduId: markerId, productId: PRODUCT_SITE });
      // The marker once taught the gamer's remote group too, and was taken off it.
      await seedAssignment(admin, {
        groupId: GROUP_MINE,
        geduId: markerId,
        productId: PRODUCT_MINE,
        endedAt: "2001-01-01T00:00:00Z",
      });

      marker = await createAuthenticatedClient(email, "testpassword123");

      // Read both names from the database rather than restating them here: the
      // assertion is "the feed hands back THIS person's first name", and a
      // hardcoded copy would pass just as happily against the wrong person.
      const { data: names } = await admin
        .from("profiles")
        .select("id, first_name")
        .in("id", [TEST_IDS.GEDU, markerId]);
      writerFirstName =
        names?.find((p) => p.id === TEST_IDS.GEDU)?.first_name ?? "";
      markerFirstName = names?.find((p) => p.id === markerId)?.first_name ?? "";
      expect(writerFirstName).toBeTruthy();
      expect(markerFirstName).toBe("Ruut");
    });

    afterAll(async () => {
      // The assignment FK onto profiles is ON DELETE RESTRICT, so the row has
      // to go before the account does.
      await admin
        .from("gedu_group_assignments")
        .delete()
        .eq("gedu_id", markerId);
      await admin.auth.admin.deleteUser(markerId);
      await admin.from("group_sessions").delete().eq("group_id", GROUP_SITE);
    });

    /** The in-person group's session on `date`, off the family document. */
    async function sessionOn(date: string) {
      const { data, error } = await customerAuth.rpc(
        "get_my_family_product_feed",
        { p_enrollment_id: sitePlaced },
      );
      expect(error).toBeNull();
      return familyProductFeed
        .parse(data)
        .sessions.find((s) => s.session_date === date);
    }

    it("leaves a gedu whose period on the group ended out of the gedus header", async () => {
      const { data, error } = await gamerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      expect(error).toBeNull();
      const feed = familyProductFeed.parse(data);
      expect(feed.gedus.map((g) => g.id)).toEqual([TEST_IDS.GEDU]);
    });

    it("names the gedu who saved the report", async () => {
      const { error } = await geduAuth.rpc("set_group_session_notes", {
        p_group_id: GROUP_SITE,
        p_session_date: YESTERDAY,
        p_report: "We finished the castle wall.",
        p_gedu_note: "",
      });
      expect(error).toBeNull();

      const session = await sessionOn(YESTERDAY);
      expect(session?.report).toBe("We finished the castle wall.");
      expect(session?.updated_by).toBe(TEST_IDS.GEDU);
      expect(session?.updated_by_first_name).toBe(writerFirstName);
    });

    /**
     * **The documented semantic, asserted rather than assumed: this is the last
     * TOUCHER of the session, not the author of the report.**
     *
     * One gedu writes the family-facing report; a different gedu then records a
     * single attendance mark and nothing else. The pair now names the second
     * gedu — on a write-up they did not type, in front of a parent.
     *
     * That is accepted behaviour and not a bug to fix here. `updated_by` is
     * stamped by every recorded touch (materialization, either written field,
     * and each mark or unmark), and in practice the gedu who touches one part
     * of a session touches all of it; a per-field author column was judged not
     * worth the schema for this edge. The chip claims "last edited by", which
     * is exactly what this test pins. If someone later makes this expectation
     * fail by introducing a report-author column, that is a product decision
     * being reversed, not a regression being repaired.
     */
    it("hands the attendance marker, not the report's writer, once someone else touches it", async () => {
      // Re-saved rather than leaned on from the case above, so the two orders
      // of "who wrote, who marked" are established by this test alone.
      await geduAuth.rpc("set_group_session_notes", {
        p_group_id: GROUP_SITE,
        p_session_date: YESTERDAY,
        p_report: "We finished the castle wall.",
        p_gedu_note: "",
      });

      const { error } = await marker.rpc("record_attendance", {
        p_group_id: GROUP_SITE,
        p_session_date: YESTERDAY,
        p_participant_id: TEST_IDS.GAMER,
        p_status: "present",
      });
      expect(error).toBeNull();

      const session = await sessionOn(YESTERDAY);
      // The report is untouched — only the register moved — and the last
      // editor moved with it anyway.
      expect(session?.report).toBe("We finished the castle wall.");
      expect(session?.updated_by).toBe(markerId);
      expect(session?.updated_by_first_name).toBe(markerFirstName);
      expect(session?.updated_by).not.toBe(TEST_IDS.GEDU);
    });

    it("leaves both halves null on a row no RPC stamped", async () => {
      // The three GROUP_MINE fixtures were seeded straight through the
      // service-role client, so nothing set `updated_by`. Null is the honest
      // answer and the card renders no chip — which is why a consumer wants
      // BOTH halves before it names anyone.
      const { data } = await customerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      const feed = familyProductFeed.parse(data);

      // Or the loop below asserts nothing at all and the case passes on an
      // empty history.
      expect(feed.sessions.length).toBeGreaterThan(0);

      for (const session of feed.sessions) {
        expect(session.updated_by).toBeNull();
        expect(session.updated_by_first_name).toBeNull();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 6. The session's photos
  // -------------------------------------------------------------------------
  //
  // Every session grew an `images` array with the session-report photos feature.
  // The strict contract schema above is what carries the privacy half of it: the
  // image object cannot represent `created_by`, so a widening of the RPC that
  // let the uploader through fails the parse rather than arriving unnoticed.
  //
  // Seeded LAST, in this block's own beforeAll, so every assertion above about
  // the three GROUP_MINE sessions runs against a history with no photos in it
  // and this block's ordering claims are about rows it stamped itself.

  describe("the session's photos", () => {
    /** The two photos seeded on YESTERDAY's session, oldest first. */
    let firstImage = "";
    let secondImage = "";

    beforeAll(async () => {
      const { data: session } = await admin
        .from("group_sessions")
        .select("id")
        .eq("group_id", GROUP_MINE)
        .eq("session_date", YESTERDAY)
        .single();
      expect(session?.id).toBeTruthy();

      // created_at is stamped explicitly rather than left to the column default,
      // because the ordering assertion below has to be about (created_at, id)
      // rather than about whatever order two rows of one INSERT happened to get.
      // Mixed ratios on purpose: a 16:9 screenshot and a portrait photo are what
      // the gallery's arithmetic is sized from.
      const { data: rows, error } = await admin
        .from("group_session_images")
        .insert([
          {
            session_id: session!.id,
            width: 1920,
            height: 1080,
            created_at: `${YESTERDAY}T19:00:00.000Z`,
            created_by: TEST_IDS.GEDU,
          },
          {
            session_id: session!.id,
            width: 1080,
            height: 1440,
            created_at: `${YESTERDAY}T19:05:00.000Z`,
            created_by: TEST_IDS.GEDU,
          },
        ])
        .select("id, created_at");
      expect(error).toBeNull();

      const ordered = [...(rows ?? [])].sort((a, b) =>
        a.created_at.localeCompare(b.created_at),
      );
      firstImage = ordered[0]?.id ?? "";
      secondImage = ordered[1]?.id ?? "";
      expect(firstImage).toBeTruthy();
      expect(secondImage).toBeTruthy();
    });

    afterAll(async () => {
      await admin
        .from("group_session_images")
        .delete()
        .in("id", [firstImage, secondImage]);
    });

    it("carries the session's photos, oldest first, and nothing about who uploaded them", async () => {
      const { data, error } = await customerAuth.rpc(
        "get_my_family_product_feed",
        { p_enrollment_id: minePlaced },
      );
      expect(error).toBeNull();

      const feed = familyProductFeed.parse(data);
      const session = feed.sessions.find((s) => s.session_date === YESTERDAY);

      // The order is the display order on every surface, and it is what the
      // clock_timestamp() stamp plus the id tiebreak exist to make stable.
      expect(session?.images.map((i) => i.id)).toEqual([
        firstImage,
        secondImage,
      ]);
      // Uncropped mixed ratios are the whole rendering requirement, so the
      // dimensions have to survive the round trip as numbers.
      expect(session?.images[0]).toEqual({
        id: firstImage,
        width: 1920,
        height: 1080,
      });
      expect(session?.images[1]?.height).toBe(1440);

      // `created_by` is safeguarding audit: it gates nothing, nothing renders
      // it, and a family surface is the last place for it. The `.strict()` image
      // object above would already have failed the parse; this asserts the key
      // name is absent from the whole document, wherever it might have leaked.
      // (The uploader's *id* is not a usable probe here — the gedus array names
      // the same person by design, a first name's worth of "who you are with".)
      expect(JSON.stringify(data)).not.toContain("created_by");
    });

    it("hands back an empty array for a session with no photos", async () => {
      const { data } = await customerAuth.rpc("get_my_family_product_feed", {
        p_enrollment_id: minePlaced,
      });
      const feed = familyProductFeed.parse(data);

      // An empty array rather than a missing key or a null, so the renderer has
      // one shape to handle and the strict schema one thing to describe.
      expect(
        feed.sessions.find((s) => s.session_date === LONG_AGO)?.images,
      ).toEqual([]);
    });
  });
});
