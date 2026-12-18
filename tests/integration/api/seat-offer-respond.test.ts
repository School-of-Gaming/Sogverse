import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { expectLogged } from "../../helpers/console";
import { SITE_ORIGIN } from "../../mocks/site-origin";

// The token helpers read PIN_COOKIE_SECRET lazily and the staff mail's admin
// link comes from getOrigin(); set both before the imports.
process.env.PIN_COOKIE_SECRET = "integration-test-pin-secret";
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

import { POST } from "@/app/api/seat-offer/respond/route";
import { createSeatOfferToken } from "@/lib/seat-offer-token";

/**
 * The public, token-authorized answer to a seat offer.
 *
 * The rules live in `respond_seat_offer` and are covered against a real
 * database in `tests/db/`. What this file covers is the handler's own job: that
 * the token is the only credential it will accept, that every unrecognised one
 * gets the same answer, and that the two mails fire on exactly the outcomes
 * they belong to and on no others.
 */

const mockAdminRpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (...args: unknown[]) => mockAdminRpc(...args),
    from: (table: string) => adminTableStub(table),
  }),
}));

const mockSendTransactionalEmail = vi.fn();
vi.mock("@/lib/brevo", () => ({
  sendTransactionalEmail: (...args: unknown[]) =>
    mockSendTransactionalEmail(...args),
}));

/**
 * The signup confirmation, mocked at its own boundary rather than at Brevo's.
 *
 * A family who answers yes now gets the same mail a family who bought a seat
 * gets — the schedule, and the calendar invitation with it — and what this file
 * is about is *which outcome* sends it. The sender reads a product row of its
 * own and composes an `.ics`; letting it run here would make every assertion in
 * this file depend on a schedule it has no reason to hold an opinion about.
 */
const mockSendProductConfirmationEmail = vi.fn();
vi.mock("@/services/enrollments/product-confirmation-email.server", () => ({
  sendProductConfirmationEmail: (...args: unknown[]) =>
    mockSendProductConfirmationEmail(...args),
}));

const deferred: unknown[] = [];
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (work: unknown) => {
      deferred.push(work);
    },
  };
});

async function settleDeferred(): Promise<void> {
  await Promise.all(deferred);
}

const SEAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENROLLMENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ENTRY_ID = "44444444-4444-4444-4444-444444444444";
const PRODUCT_ID = "11111111-1111-1111-1111-111111111111";
const CUSTOMER_ID = "66666666-6666-4666-8666-666666666666";
const GAMER_ID = "77777777-7777-4777-8777-777777777777";

/** Further back than any offer stands, so a token stamped then is long lapsed. */
const SIX_DAYS_MS = 6 * 24 * 60 * 60 * 1000;

/**
 * The waitlist entry the dead-end resolution reads when the compare-and-swap
 * refuses. `null` is an entry that has gone; the shapes below are the ones that
 * decide between `used` and `expired`. `seat_offer_deadline` is the database's
 * computed field, null exactly when no offer stands.
 */
const entryRow: {
  value: {
    seat_offer_sent_at: string | null;
    seat_offer_deadline: string | null;
  } | null;
} = { value: null };

function adminTableStub(table: string) {
  if (table === "waitlist_entries") {
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: entryRow.value, error: null }),
        }),
      }),
    };
  }
  if (table === "products") {
    return {
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: {
              product_type: "municipality_club",
              timezone: "Europe/Helsinki",
              product_translations: [{ locale: "en", name: "Minecraft 101" }],
              schedule_slots: [{ weekday: 1, start_time: "16:00:00" }],
            },
            error: null,
          }),
        }),
      }),
    };
  }
  return {
    select: () => ({
      in: async () => ({
        data: [
          {
            id: CUSTOMER_ID,
            first_name: "Marja",
            last_name: "Virtanen",
            email: "marja@example.com",
            locale: "en",
          },
          {
            id: GAMER_ID,
            first_name: "Aino",
            last_name: null,
            email: "aino@gamer.sogverse.internal",
            locale: "en",
          },
        ],
        error: null,
      }),
    }),
  };
}

function request(body: unknown, rawBody?: string): Request {
  return new Request("http://localhost:3000/api/seat-offer/respond", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody ?? JSON.stringify(body),
  });
}

/** A token for an offer sent a moment ago. */
function liveToken() {
  return createSeatOfferToken(ENTRY_ID, new Date(Date.now() - 1000));
}

describe("POST /api/seat-offer/respond", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deferred.length = 0;
    entryRow.value = null;
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "m1" });
    mockAdminRpc.mockResolvedValue({
      data: {
        kind: "accepted",
        waitlist_entry_id: ENTRY_ID,
        seat_id: SEAT_ID,
        enrollment_id: ENROLLMENT_ID,
        product_id: PRODUCT_ID,
        group_id: "55555555-5555-4555-8555-555555555555",
        customer_id: CUSTOMER_ID,
        participant_id: GAMER_ID,
      },
      error: null,
    });
  });

  afterEach(async () => {
    await settleDeferred();
  });

  // -- Input --

  it("returns 400 for malformed JSON", async () => {
    const response = await POST(request(null, "{not-json"));
    expect(response.status).toBe(400);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the answer is missing", async () => {
    const response = await POST(request({ token: await liveToken() }));
    expect(response.status).toBe(400);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  // -- The token is the whole credential --

  /**
   * A forged token never reaches the database, and the answer names nothing.
   * The alternative is an unauthenticated endpoint that tells a prober which
   * waitlist entry ids exist and what state they are in.
   */
  it("answers `invalid` for a forged token, without touching the database", async () => {
    const response = await POST(
      request({ token: `${ENTRY_ID}.${Date.now()}.${"0".repeat(64)}`, accept: true }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: "invalid" });
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("answers `invalid` for a token that is not even the right shape", async () => {
    const response = await POST(request({ token: "nonsense", accept: false }));
    expect(await response.json()).toEqual({ outcome: "invalid" });
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  /**
   * Signature good, offer long past. The token carries no expiry of its own,
   * so even a link stamped six days ago is put to the RPC, whose
   * `seat_offer_deadline` is the one definition of when an offer lapses. Its
   * `expired` is itself an observation that the offer lapsed, so the answer
   * runs the sweep an admin opening a page would have run.
   */
  it("puts a lapsed ACCEPT to the RPC, and sweeps on its `expired`", async () => {
    mockAdminRpc.mockResolvedValueOnce({
      data: {
        kind: "expired",
        waitlist_entry_id: ENTRY_ID,
        product_id: PRODUCT_ID,
      },
      error: null,
    });
    mockAdminRpc.mockResolvedValue({ data: [], error: null });
    const sentAt = new Date(Date.now() - SIX_DAYS_MS);
    const token = await createSeatOfferToken(ENTRY_ID, sentAt);

    const response = await POST(request({ token, accept: true }));

    expect(await response.json()).toEqual({ outcome: "expired" });
    expect(mockAdminRpc).toHaveBeenCalledWith("respond_seat_offer", {
      p_waitlist_entry_id: ENTRY_ID,
      p_offer_sent_at: sentAt.toISOString(),
      p_accept: true,
    });
    await settleDeferred();
    // Scoped to the waitlist entry the TOKEN names, and nothing wider. The
    // signature never expires, so an unscoped claim behind this link would be a
    // permanent trigger for a platform-wide write.
    expect(mockAdminRpc).toHaveBeenCalledWith(
      "claim_expired_seat_offer_notifications",
      { p_waitlist_entry_id: ENTRY_ID },
    );
    // Nothing was claimed, so nobody is mailed.
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  /**
   * The other half of the same token: a NO past the deadline goes to the RPC
   * too, which honours it and deletes the row.
   */
  it("sends a lapsed DECLINE to the compare-and-swap rather than refusing it", async () => {
    mockAdminRpc.mockResolvedValue({
      data: {
        kind: "declined",
        waitlist_entry_id: ENTRY_ID,
        product_id: PRODUCT_ID,
        customer_id: CUSTOMER_ID,
        participant_id: GAMER_ID,
        within_window: false,
        already_notified: true,
      },
      error: null,
    });
    const sentAt = new Date(Date.now() - SIX_DAYS_MS);
    const token = await createSeatOfferToken(ENTRY_ID, sentAt);

    const response = await POST(request({ token, accept: false }));

    expect(await response.json()).toEqual({ outcome: "declined" });
    expect(mockAdminRpc).toHaveBeenCalledWith("respond_seat_offer", {
      p_waitlist_entry_id: ENTRY_ID,
      p_offer_sent_at: sentAt.toISOString(),
      p_accept: false,
    });
    // No sweep either: the row is gone, so there is no lapsed offer left to
    // report and nothing for a claim to find.
    expect(mockAdminRpc).not.toHaveBeenCalledWith(
      "claim_expired_seat_offer_notifications",
      expect.anything(),
    );
  });

  /**
   * And what decides whether the mail goes with it — asserted as a PAIR,
   * because either half passes on its own while the rule is half implemented.
   *
   * A late no is skipped only where the no-response mail demonstrably went.
   * Expiry is observed rather than swept on a timer, so if nobody opened a page
   * between the deadline and this click, nobody was ever told — and the
   * decline has just deleted the row that was the last evidence of the offer.
   * Skipping on lateness alone would make staff learn less from an answer than
   * they would have learned from silence.
   */
  it.each([
    { already_notified: true, mails: 0, told: "staff already had the mail" },
    { already_notified: false, mails: 1, told: "nobody had heard yet" },
  ])(
    "mails $mails time(s) about a late decline when $told",
    async ({ already_notified, mails }) => {
      mockAdminRpc.mockResolvedValue({
        data: {
          kind: "declined",
          waitlist_entry_id: ENTRY_ID,
          product_id: PRODUCT_ID,
          customer_id: CUSTOMER_ID,
          participant_id: GAMER_ID,
          within_window: false,
          already_notified,
        },
        error: null,
      });

      const response = await POST(
        request({ token: await liveToken(), accept: false }),
      );

      // The family reads the same thank-you either way — the lateness and who
      // has been told are the route's business and never theirs.
      expect(await response.json()).toEqual({ outcome: "declined" });
      await settleDeferred();
      expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(mails);
    },
  );

  // -- The answers --

  it("passes the token's exact instant into the compare-and-swap", async () => {
    const sentAt = new Date(Date.now() - 1000);
    const token = await createSeatOfferToken(ENTRY_ID, sentAt);

    await POST(request({ token, accept: true }));

    expect(mockAdminRpc).toHaveBeenCalledWith("respond_seat_offer", {
      p_waitlist_entry_id: ENTRY_ID,
      p_offer_sent_at: sentAt.toISOString(),
      p_accept: true,
    });
  });

  /**
   * A yes is a seat, and a seat is owed the signup confirmation — the same mail
   * a family who bought one gets, with the schedule and the calendar invitation
   * in it. Staff are told nothing: the offer did what it was for.
   *
   * The price shape is the sentinel rather than a mode this arm invents: it has
   * no idea what the product costs, and the sender already reads the row that
   * decides it.
   */
  it("answers `accepted`, confirms the seat to the family, and tells staff nothing", async () => {
    const response = await POST(request({ token: await liveToken(), accept: true }));

    expect(await response.json()).toEqual({ outcome: "accepted" });
    await settleDeferred();

    expect(mockSendProductConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(mockSendProductConfirmationEmail.mock.calls[0][0]).toMatchObject({
      customerId: CUSTOMER_ID,
      participantId: GAMER_ID,
      productId: PRODUCT_ID,
      seatId: SEAT_ID,
      mode: "honoured-offer",
    });
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("answers `declined` and tells staff, after the answer has gone out", async () => {
    mockAdminRpc.mockResolvedValue({
      data: {
        kind: "declined",
        waitlist_entry_id: ENTRY_ID,
        product_id: PRODUCT_ID,
        customer_id: CUSTOMER_ID,
        participant_id: GAMER_ID,
        within_window: true,
        already_notified: false,
      },
      error: null,
    });

    const response = await POST(request({ token: await liveToken(), accept: false }));

    expect(await response.json()).toEqual({ outcome: "declined" });
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();

    await settleDeferred();
    expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
    const sent = mockSendTransactionalEmail.mock.calls[0][0];
    // The shared support inbox, exactly where the help-request mail goes —
    // and a Reply-To on that same inbox, because nothing here is waiting on the
    // family: the offer is over and the next step is inviting somebody else.
    expect(sent.toEmail).toBe("help@sog.gg");
    expect(sent.replyToEmail).toBe("help@sog.gg");
    expect(sent.subject).toContain("declined");
    // No seat, so no signup confirmation — the mail follows the seat rather
    // than the answer.
    expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
  });

  // -- What a refused compare-and-swap is told --
  //
  // The signature verified, so the holder was sent this exact offer and may be
  // told it is over. Which of the ways it ended is deliberately never said —
  // all three shapes below answer `used`, and the row is read once to tell
  // "over" from "still open under a cancelled product".

  it("answers `used` when the entry carries no offer any more", async () => {
    mockAdminRpc.mockResolvedValue({ data: { kind: "stale" }, error: null });
    // Still queued, with the offer cleared.
    entryRow.value = { seat_offer_sent_at: null, seat_offer_deadline: null };

    const response = await POST(request({ token: await liveToken(), accept: true }));

    expect(await response.json()).toEqual({ outcome: "used" });
    await settleDeferred();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  it("answers `used` when a newer invitation has replaced this one", async () => {
    mockAdminRpc.mockResolvedValue({ data: { kind: "stale" }, error: null });
    // Still queued, still carrying an offer — a different one. Stored can only
    // ever be newer, because every token is minted from a stored stamp.
    entryRow.value = {
      seat_offer_sent_at: new Date(Date.now() + 60_000).toISOString(),
      seat_offer_deadline: new Date(Date.now() + SIX_DAYS_MS).toISOString(),
    };

    const response = await POST(request({ token: await liveToken(), accept: true }));

    expect(await response.json()).toEqual({ outcome: "used" });
  });

  /**
   * The entry is gone — accepted, promoted, declined, left, or cascaded away
   * with its product. A valid signature is proof we minted this link against a
   * real offer, so a missing entry is that offer having been spent rather than
   * an id that never existed.
   */
  it("answers `used` when the entry has gone", async () => {
    mockAdminRpc.mockResolvedValue({ data: { kind: "not_found" }, error: null });
    entryRow.value = null;

    const response = await POST(request({ token: await liveToken(), accept: true }));

    expect(await response.json()).toEqual({ outcome: "used" });
  });

  /**
   * The one refusal that must stay generic. The row still holds this exact
   * offer before its deadline, so the CAS refused for the reason it will not
   * name: the product was cancelled or deleted. Answering `used` would be
   * false, and answering anything specific would let an unauthenticated caller
   * ask which products have been withdrawn.
   */
  it("answers `invalid` when the offer stands but the product does not", async () => {
    mockAdminRpc.mockResolvedValue({ data: { kind: "stale" }, error: null });
    const sentAt = new Date(Date.now() - 1000);
    entryRow.value = {
      seat_offer_sent_at: sentAt.toISOString(),
      seat_offer_deadline: new Date(Date.now() + 60_000).toISOString(),
    };
    const token = await createSeatOfferToken(ENTRY_ID, sentAt);

    const response = await POST(request({ token, accept: true }));

    expect(await response.json()).toEqual({ outcome: "invalid" });
  });

  /**
   * The classification path that `expired` can be reached by from a DECLINE,
   * and the reason the panel must not treat the two the same.
   *
   * The deadline binds accept alone, so a late no goes to the RPC and is normally
   * honoured. Here it is refused — by the product guard, which answers the
   * generic `stale` because a distinguishable one would let an unauthenticated
   * caller ask which products have been cancelled. The dead-end read then finds
   * a row still holding this exact offer with its deadline behind it and calls
   * that `expired`, which is true of the offer and says nothing about the
   * product.
   *
   * So `expired` on a decline means "nothing was written", not "the seat is
   * gone" — the same word for two different facts, told apart only by which
   * button produced it. Pinned here because it is the route's half of the
   * component fix: the panel reads this answer and must not offer the same
   * button again.
   */
  it("answers `expired` to a lapsed DECLINE the product guard refused", async () => {
    mockAdminRpc.mockResolvedValue({ data: { kind: "stale" }, error: null });
    const sentAt = new Date(Date.now() - SIX_DAYS_MS);
    // Still queued, still holding this exact offer — so nothing consumed it,
    // and the CAS can only have been refused by the guard.
    entryRow.value = {
      seat_offer_sent_at: sentAt.toISOString(),
      seat_offer_deadline: new Date(
        sentAt.getTime() + 5 * 24 * 60 * 60 * 1000,
      ).toISOString(),
    };
    const token = await createSeatOfferToken(ENTRY_ID, sentAt);

    const response = await POST(request({ token, accept: false }));

    expect(await response.json()).toEqual({ outcome: "expired" });
    // The decline reached the database and was refused there.
    expect(mockAdminRpc).toHaveBeenCalledWith("respond_seat_offer", {
      p_waitlist_entry_id: ENTRY_ID,
      p_offer_sent_at: sentAt.toISOString(),
      p_accept: false,
    });
    await settleDeferred();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
  });

  /**
   * The dead-end read takes the entry's own deadline, never five days from the
   * stamp. An offer on an event lapses when its booking closes, which can be an
   * hour after the offer went out: a reader working the deadline out from the
   * token would call this offer live and answer `invalid`.
   */
  it("reads the entry's own deadline when it classifies a refused answer", async () => {
    mockAdminRpc.mockResolvedValue({ data: { kind: "stale" }, error: null });
    const sentAt = new Date(Date.now() - 60 * 60 * 1000);
    entryRow.value = {
      seat_offer_sent_at: sentAt.toISOString(),
      seat_offer_deadline: new Date(Date.now() - 60_000).toISOString(),
    };
    const token = await createSeatOfferToken(ENTRY_ID, sentAt);

    const response = await POST(request({ token, accept: false }));

    expect(await response.json()).toEqual({ outcome: "expired" });
  });

  /**
   * The page rendered the offer live, and the deadline passed before the
   * button was pressed.
   */
  it("answers `expired` when the RPC says the deadline passed under it", async () => {
    mockAdminRpc.mockResolvedValueOnce({
      data: {
        kind: "expired",
        waitlist_entry_id: ENTRY_ID,
        product_id: PRODUCT_ID,
      },
      error: null,
    });
    mockAdminRpc.mockResolvedValue({ data: [], error: null });

    const response = await POST(request({ token: await liveToken(), accept: true }));

    expect(await response.json()).toEqual({ outcome: "expired" });
    await settleDeferred();
    expect(mockAdminRpc).toHaveBeenCalledWith(
      "claim_expired_seat_offer_notifications",
      { p_waitlist_entry_id: ENTRY_ID },
    );
    // No seat was granted, so there is nothing to confirm — a confirmation for
    // a seat a family did not get would be the worst mail on this path.
    expect(mockSendProductConfirmationEmail).not.toHaveBeenCalled();
  });

  /**
   * The decline is committed by the time the mail is attempted, so a Brevo
   * outage must not turn a family's answer into an error page.
   */
  it("answers `declined` even when the staff mail throws", async () => {
    mockAdminRpc.mockResolvedValue({
      data: {
        kind: "declined",
        waitlist_entry_id: ENTRY_ID,
        product_id: PRODUCT_ID,
        customer_id: CUSTOMER_ID,
        participant_id: GAMER_ID,
        within_window: true,
        already_notified: false,
      },
      error: null,
    });
    mockSendTransactionalEmail.mockRejectedValue(new Error("brevo is down"));

    const response = await POST(request({ token: await liveToken(), accept: false }));
    await settleDeferred();

    expect(await response.json()).toEqual({ outcome: "declined" });
    expectLogged("error", /\[seat-offer staff email\] send failed[\s\S]*brevo is down/);
  });

  it("answers a generic 500 when the RPC returns an unexpected shape", async () => {
    mockAdminRpc.mockResolvedValue({ data: { kind: "who knows" }, error: null });

    const response = await POST(request({ token: await liveToken(), accept: true }));

    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("Internal server error");
    expectLogged("error", "[/api/seat-offer/respond] respond_seat_offer returned an unexpected shape:");
  });
});
