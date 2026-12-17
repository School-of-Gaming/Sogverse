import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { expectLogged, expectLoggedEvent } from "../../helpers/console";
import { SITE_ORIGIN } from "../../mocks/site-origin";

// The seat-offer mail signs its link with this secret and builds its origin
// from getOrigin(), which falls back to NEXT_PUBLIC_SITE_URL when the request
// carries no trusted Host. Both are read lazily, but set them before the
// imports so nothing can capture an unset value.
process.env.PIN_COOKIE_SECRET = "integration-test-pin-secret";
process.env.NEXT_PUBLIC_SITE_URL = SITE_ORIGIN;

import { NextResponse } from "next/server";
import { PATCH as PATCH_SEAT } from "@/app/api/admin/products/[id]/seats/[seatId]/route";
import { PATCH as PATCH_ENTRY } from "@/app/api/admin/products/[id]/waitlist/[waitlistEntryId]/route";

// The admin waitlist actions, driven by the groups-panel drag UI: promote and
// invite on a waitlist entry, demote on a seat. Their sibling DELETE handlers
// are covered next door.
//
// The rules themselves live in the RPCs and are covered against a real database
// in tests/db/. What this file covers is each handler's own job: the role gate,
// the IDOR guard that ties the seat or entry to THIS product, and the mapping
// from SQLSTATE to HTTP status. The demote refusal is the DB's own per-seat
// answer — demotion is refused when the seat carries a live Stripe
// subscription — so the tests below drive it through the RPC's error.

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockRpc = vi.fn();
const mockPlaceRead = vi.fn();

// `invite` is the one action here that goes through the service-role client,
// because `send_seat_offer` is granted to nobody else — its two siblings answer
// a family who has no session at all, and the three share one authorization
// model. The admin's identity is still established by the route's role gate.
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

// The stamp is committed before the mail is attempted, so the send is handed to
// the platform's post-response hook rather than awaited inside the answer.
// Capture the deferred work instead of letting the hook run it, so these tests
// can assert the route deferred and then settle the send deliberately.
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

/**
 * Let the eagerly-started deferred send settle. `after()` receives an
 * already-running promise, so anything it rejects with would otherwise surface
 * after the test had passed — and a send left mid-flight would land its Brevo
 * call in whichever test happens to be running when it resolves.
 */
async function settleDeferred(): Promise<void> {
  await Promise.all(deferred);
}

/** The columns on the child's profile row that decide whether they get a copy. */
interface GamerContactOverrides {
  email?: string;
  locale?: string | null;
  gamer_profiles?: { sign_in: string } | null;
}

/**
 * Overrides on the child's profile row, applied by the stub below. Empty by
 * default — the switch-only sign-in every gamer is created with, under which
 * the child's profile address is a platform-internal handle and no copy goes
 * to them. A test that wants the child's own copy swaps in the real-email
 * sign-in; `beforeEach` clears it again.
 */
let gamerOverrides: GamerContactOverrides = {};

/**
 * The one shape that earns a child their own copy: the real-email sign-in.
 * Nothing here says whether the address has been verified, because the send no
 * longer asks — and the flip is deliberate, since the copy is most useful
 * before the child has clicked anything.
 */
const EMAIL_GAMER: GamerContactOverrides = {
  email: "aino@example.test",
  locale: "en",
  gamer_profiles: { sign_in: "email" },
};

/** The two reads the seat-offer mail makes through the service-role client. */
function adminTableStub(table: string) {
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
            gamer_profiles: null,
          },
          {
            id: GAMER_ID,
            first_name: "Aino",
            last_name: null,
            email: "aino@gamer.sogverse.internal",
            locale: "en",
            gamer_profiles: { sign_in: "parent" },
            ...gamerOverrides,
          },
        ],
        error: null,
      }),
    }),
  };
}

/** The IDOR read — of `seats` or of `waitlist_entries` — through the client stub. */
function tableStub(table: string) {
  if (table !== "seats" && table !== "waitlist_entries") {
    throw new Error(`unexpected read of ${table}`);
  }
  return {
    select: () => ({ eq: () => ({ maybeSingle: () => mockPlaceRead() }) }),
  };
}

const PRODUCT_ID = "11111111-1111-1111-1111-111111111111";
const PLACE_ID = "44444444-4444-4444-4444-444444444444";
const GROUP_ID = "55555555-5555-5555-5555-555555555555";
const CUSTOMER_ID = "66666666-6666-4666-8666-666666666666";
const GAMER_ID = "77777777-7777-4777-8777-777777777777";
const SENT_AT = "2026-08-26T10:00:00.123+00:00";
/**
 * The deadline `send_seat_offer` reports: an event whose booking closes the
 * next evening, far sooner than five days after `SENT_AT` (31 August). The mail
 * states this instant, never one worked out from the stamp.
 */
const DEADLINE = "2026-08-27T15:00:00+00:00";

const params = Promise.resolve({ id: PRODUCT_ID, waitlistEntryId: PLACE_ID });
const seatParams = Promise.resolve({ id: PRODUCT_ID, seatId: PLACE_ID });

function patchRequest(body: unknown, rawBody?: string): Request {
  return new Request(
    `http://localhost/api/admin/products/x/waitlist/y`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: rawBody ?? JSON.stringify(body),
    },
  );
}

function mockAuthenticatedAdmin() {
  mockRequireRole.mockResolvedValue({
    user: { id: "admin-user-id" },
    profile: { role: "admin" },
    supabase: { rpc: mockRpc, from: (table: string) => tableStub(table) },
  });
}

function mockUnauthenticated() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  );
}

function mockNonAdmin() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json(
      { error: "Only admins can change waitlist status" },
      { status: 403 },
    ),
  );
}

const promote = { action: "promote", groupId: GROUP_ID };
const demote = { action: "demote" };
const invite = { action: "invite" };

/** What `send_seat_offer` answers on the call that actually stamped the row. */
function freshOffer() {
  return {
    data: {
      kind: "offered",
      waitlist_entry_id: PLACE_ID,
      product_id: PRODUCT_ID,
      customer_id: CUSTOMER_ID,
      participant_id: GAMER_ID,
      sent_at: SENT_AT,
      deadline: DEADLINE,
      idempotent: false,
    },
    error: null,
  };
}

describe("PATCH /api/admin/products/[id]/waitlist/[waitlistEntryId] and …/seats/[seatId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlaceRead.mockResolvedValue({
      data: { id: PLACE_ID, product_id: PRODUCT_ID },
      error: null,
    });
    mockRpc.mockResolvedValue({
      data: {
        kind: "promoted",
        seat_id: "88888888-8888-4888-8888-888888888888",
        enrollment_id: "99999999-9999-4999-8999-999999999990",
        product_id: PRODUCT_ID,
        group_id: GROUP_ID,
        session_date: null,
      },
      error: null,
    });
    mockAdminRpc.mockResolvedValue(freshOffer());
    mockSendTransactionalEmail.mockResolvedValue({ messageId: "m1" });
    deferred.length = 0;
    gamerOverrides = {};
  });

  afterEach(async () => {
    await settleDeferred();
  });

  // -- Auth --

  it("returns 401 when not authenticated", async () => {
    mockUnauthenticated();

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-admin", async () => {
    mockNonAdmin();

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  // -- Input --

  it("returns 400 for malformed JSON", async () => {
    mockAuthenticatedAdmin();

    const response = await PATCH_ENTRY(patchRequest(null, "{not-json"), { params });

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for an action outside promote, invite and move", async () => {
    mockAuthenticatedAdmin();

    const response = await PATCH_ENTRY(patchRequest({ action: "delete" }), { params });

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when promote omits its drop target", async () => {
    // `groupId: null` means the unassigned inbox and is valid; omitting the key
    // entirely is not, because the drag UI always knows where it dropped.
    mockAuthenticatedAdmin();

    const response = await PATCH_ENTRY(patchRequest({ action: "promote" }), { params });

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for a malformed waitlist entry id in the path", async () => {
    mockAuthenticatedAdmin();

    const response = await PATCH_ENTRY(patchRequest(promote), {
      params: Promise.resolve({ id: PRODUCT_ID, waitlistEntryId: "nope" }),
    });

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("says which of a date's gates refused promoting its entry", async () => {
    // A date's entry is promoted into its date, through the gates an admin's
    // booking of it passes; the raw refusal names ids, so it is translated.
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message: `participant ${GAMER_ID} has already attended trial ${PRODUCT_ID}`,
      },
    });

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "This gamer has already been to a session of this trial.",
    });
  });

  // -- IDOR guard --

  it("returns 404 when the waitlist entry belongs to a different product", async () => {
    // Without this, an entry from another product could be promoted through
    // this URL — the whole reason the guard exists.
    mockAuthenticatedAdmin();
    mockPlaceRead.mockResolvedValue({
      data: {
        id: PLACE_ID,
        product_id: "99999999-9999-4999-8999-999999999999",
      },
      error: null,
    });

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 404 when the waitlist entry does not exist", async () => {
    mockAuthenticatedAdmin();
    mockPlaceRead.mockResolvedValue({ data: null, error: null });

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 404 when the seat belongs to a different product", async () => {
    mockAuthenticatedAdmin();
    mockPlaceRead.mockResolvedValue({
      data: { id: PLACE_ID, product_id: "99999999-9999-4999-8999-999999999999" },
      error: null,
    });

    const response = await PATCH_SEAT(patchRequest(demote), { params: seatParams });

    expect(response.status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("refuses a promote sent to the seat route", async () => {
    mockAuthenticatedAdmin();

    const response = await PATCH_SEAT(patchRequest(promote), { params: seatParams });

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  // -- The live-subscription demote refusal --

  it("refuses a demote that would strand a live Stripe subscription", async () => {
    // Keyed to the seat rather than the product type: a demoted seat ends,
    // and a subscription on it would go on billing for a seat nobody holds.
    // The copy has to say what to do next, so it is the handler's, not the
    // shared table's generic 400.
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "55000",
        message: "seat still has live Stripe subscription sub_123",
      },
    });

    const response = await PATCH_SEAT(patchRequest(demote), { params: seatParams });

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("live Stripe subscription");
    expect(expectLoggedEvent("error", "admin_demote_blocked_live_subscription")).toMatchObject({
      admin_id: "admin-user-id",
      product_id: PRODUCT_ID,
      seat_id: PLACE_ID,
      detail: "seat still has live Stripe subscription sub_123",
    });
  });

  it("says which of a date's gates refused a booking sent to its line", async () => {
    // The raw refusal names ids, so it is translated, as a move's is.
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message: `the session of trial ${PRODUCT_ID} on 2027-01-18 is cancelled`,
      },
    });

    const response = await PATCH_SEAT(
      patchRequest({ ...demote, sessionDate: "2027-01-18" }),
      { params: seatParams },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "That session is cancelled — choose another.",
    });
  });

  it("returns 400 for a demote naming a date that is not a date", async () => {
    mockAuthenticatedAdmin();

    const response = await PATCH_SEAT(
      patchRequest({ ...demote, sessionDate: "next week" }),
      { params: seatParams },
    );

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  // -- Happy paths --

  it("promotes into the named group", async () => {
    mockAuthenticatedAdmin();

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mockRpc).toHaveBeenCalledWith("promote_from_waitlist", {
      p_waitlist_entry_id: PLACE_ID,
      p_group_id: GROUP_ID,
    });
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "promote",
      waitlist_entry_id: PLACE_ID,
    });
  });

  it("promotes into the unassigned inbox when groupId is null", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: {
        kind: "promoted",
        seat_id: "88888888-8888-4888-8888-888888888888",
        enrollment_id: "99999999-9999-4999-8999-999999999990",
        product_id: PRODUCT_ID,
        group_id: null,
        session_date: null,
      },
      error: null,
    });

    const response = await PATCH_ENTRY(
      patchRequest({ action: "promote", groupId: null }),
      { params },
    );

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("promote_from_waitlist", {
      p_waitlist_entry_id: PLACE_ID,
      p_group_id: undefined,
    });
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "promote",
      waitlist_entry_id: PLACE_ID,
    });
  });

  it("books a date's place onto the date the admin names", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: {
        kind: "promoted",
        seat_id: "88888888-8888-4888-8888-888888888888",
        enrollment_id: "99999999-9999-4999-8999-999999999990",
        product_id: PRODUCT_ID,
        group_id: GROUP_ID,
        session_date: "2027-01-18",
      },
      error: null,
    });

    const response = await PATCH_ENTRY(
      patchRequest({ action: "promote", groupId: null, sessionDate: "2027-01-18" }),
      { params },
    );

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("promote_from_waitlist", {
      p_waitlist_entry_id: PLACE_ID,
      p_group_id: undefined,
      p_session_date: "2027-01-18",
    });
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "promote",
      waitlist_entry_id: PLACE_ID,
    });
  });

  it("says why the date a place was booked onto refused it", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message: `the session of trial ${PRODUCT_ID} on 2027-01-18 is cancelled`,
      },
    });

    const response = await PATCH_ENTRY(
      patchRequest({ action: "promote", groupId: null, sessionDate: "2027-01-18" }),
      { params },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "That session is cancelled — choose another.",
    });
  });

  it("demotes a seated gamer to the back of the waitlist", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: {
        kind: "demoted",
        seat_id: PLACE_ID,
        waitlist_entry_id: "88888888-8888-4888-8888-888888888888",
        product_id: PRODUCT_ID,
      },
      error: null,
    });

    const response = await PATCH_SEAT(patchRequest(demote), { params: seatParams });

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("demote_to_waitlist", {
      p_seat_id: PLACE_ID,
      p_session_date: undefined,
    });
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({ action: "demote", seat_id: PLACE_ID });
  });

  it("demotes a booking into the line of the date the drop names", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: {
        kind: "demoted",
        seat_id: PLACE_ID,
        waitlist_entry_id: "88888888-8888-4888-8888-888888888888",
        product_id: PRODUCT_ID,
      },
      error: null,
    });

    const response = await PATCH_SEAT(
      patchRequest({ ...demote, sessionDate: "2027-01-18" }),
      { params: seatParams },
    );

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("demote_to_waitlist", {
      p_seat_id: PLACE_ID,
      p_session_date: "2027-01-18",
    });
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({ action: "demote", seat_id: PLACE_ID });
  });

  it("moves a place in line to the line of the date the drop names", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: {
        kind: "moved",
        product_id: PRODUCT_ID,
        from_waitlist_entry_id: PLACE_ID,
        from_session_date: "2027-01-11",
        waitlist_entry_id: "88888888-8888-4888-8888-888888888888",
        session_date: "2027-01-18",
      },
      error: null,
    });

    const response = await PATCH_ENTRY(
      patchRequest({ action: "move", sessionDate: "2027-01-18" }),
      { params },
    );

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("admin_move_waitlist_entry", {
      p_waitlist_entry_id: PLACE_ID,
      p_session_date: "2027-01-18",
    });
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "move",
      waitlist_entry_id: PLACE_ID,
    });
  });

  it("says which of a date's gates refused moving a place to its line", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message: `the session of trial ${PRODUCT_ID} on 2027-01-04 has already ended`,
      },
    });

    const response = await PATCH_ENTRY(
      patchRequest({ action: "move", sessionDate: "2027-01-04" }),
      { params },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "That session has already ended — choose a later one.",
    });
  });

  it("returns 400 when a move names no date", async () => {
    mockAuthenticatedAdmin();

    const response = await PATCH_ENTRY(patchRequest({ action: "move" }), { params });

    expect(response.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("treats the RPC's noop as success, letting the panel refetch reconcile", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: { kind: "noop" },
      error: null,
    });

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(200);
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "promote",
      waitlist_entry_id: PLACE_ID,
    });
  });

  // -- The seat offer --

  it("offers the seat and mails the family, after the answer has gone out", async () => {
    mockAuthenticatedAdmin();

    const response = await PATCH_ENTRY(patchRequest(invite), { params });

    expect(response.status).toBe(200);
    expect(mockAdminRpc).toHaveBeenCalledWith("send_seat_offer", {
      p_waitlist_entry_id: PLACE_ID,
    });
    // Deferred, not awaited: the stamp is committed and the admin's click must
    // not wait on Brevo.
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(1);

    await settleDeferred();
    expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
    const sent = mockSendTransactionalEmail.mock.calls[0][0];
    expect(sent.toEmail).toBe("marja@example.com");
    expect(sent.subject).toContain("Aino");
    // The link carries the token and points at the public landing page, on the
    // trusted origin rather than the request's Host.
    expect(sent.htmlContent).toContain(
      `${SITE_ORIGIN}/seat-offer?token=`,
    );
    // The deadline the RPC reported, in the product's zone.
    expect(sent.htmlContent).toContain("27 August");
    expect(sent.htmlContent).not.toContain("31 August");
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "invite",
      waitlist_entry_id: PLACE_ID,
    });
  });

  /**
   * A child with a mailbox of their own gets a copy of the offer beside the
   * parent's — and the copy is the whole reason the child's mail is a separate
   * template: only the parent may answer, so the token stays in the parent's
   * mail alone. The address here is unverified, which changes nothing.
   */
  it("sends a child with their own address a copy, with no token in it", async () => {
    mockAuthenticatedAdmin();
    gamerOverrides = EMAIL_GAMER;

    await PATCH_ENTRY(patchRequest(invite), { params });
    await settleDeferred();

    expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(2);
    const [parent, child] = mockSendTransactionalEmail.mock.calls.map(([options]) => options);

    // The parent's first, unchanged, token and all.
    expect(parent.toEmail).toBe("marja@example.com");
    expect(parent.htmlContent).toContain("/seat-offer?token=");

    // The child's: their own address, their own root, and nothing that answers.
    expect(child.toEmail).toBe("aino@example.test");
    expect(child.subject).toContain("Minecraft 101");
    expect(child.htmlContent).toContain(`${SITE_ORIGIN}/gamer`);
    expect(child.htmlContent).not.toContain("token=");
    expect(child.htmlContent).not.toContain("/seat-offer");
    expect(child.htmlContent).not.toContain("/parent");
    expect(child.replyToEmail).toBe("help@sog.gg");
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "invite",
      waitlist_entry_id: PLACE_ID,
    });
  });

  it("mails the parent alone for a child who signs in with a username", async () => {
    mockAuthenticatedAdmin();
    gamerOverrides = {
      ...EMAIL_GAMER,
      email: "aino@gamer.sogverse.internal",
      gamer_profiles: { sign_in: "username" },
    };

    await PATCH_ENTRY(patchRequest(invite), { params });
    await settleDeferred();

    expect(mockSendTransactionalEmail).toHaveBeenCalledTimes(1);
    expect(mockSendTransactionalEmail.mock.calls[0][0].toEmail).toBe("marja@example.com");
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "invite",
      waitlist_entry_id: PLACE_ID,
    });
  });

  /**
   * The double-click, and the only thing that tells it apart from a first send.
   * A replay reports the ORIGINAL sent_at, so re-mailing would put a second
   * copy of one question — with an unchanged deadline — in a family's inbox.
   */
  it("sends nothing when the RPC reports a live offer was already standing", async () => {
    mockAuthenticatedAdmin();
    mockAdminRpc.mockResolvedValue({
      data: { ...freshOffer().data, idempotent: true },
      error: null,
    });

    const response = await PATCH_ENTRY(patchRequest(invite), { params });

    expect(response.status).toBe(200);
    expect(deferred).toHaveLength(0);
    await settleDeferred();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "invite",
      waitlist_entry_id: PLACE_ID,
    });
  });

  it("sends nothing when the entry has already left the line", async () => {
    mockAuthenticatedAdmin();
    mockAdminRpc.mockResolvedValue({
      data: { kind: "noop" },
      error: null,
    });

    const response = await PATCH_ENTRY(patchRequest(invite), { params });

    expect(response.status).toBe(200);
    expect(deferred).toHaveLength(0);
    await settleDeferred();
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "invite",
      waitlist_entry_id: PLACE_ID,
    });
  });

  /**
   * The stamp is committed by the time the send runs, so a Brevo outage is
   * never a reason to answer the admin with a failure. The offer stands with no
   * mail behind it, which the admin can fix by inviting again once the offer
   * lapses.
   */
  it("answers 200 even when the send throws", async () => {
    mockAuthenticatedAdmin();
    mockSendTransactionalEmail.mockRejectedValue(new Error("brevo is down"));

    const response = await PATCH_ENTRY(patchRequest(invite), { params });
    await settleDeferred();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "invite",
      waitlist_entry_id: PLACE_ID,
    });
    expectLogged("error", /\[seat-offer email\] send failed[\s\S]*brevo is down/);
  });

  /**
   * The refusals the RPC raises — a paid product, a product without exactly
   * one group, and a product whose last session has ended — are check
   * violations, which the shared table already answers 400 for. The admin UI
   * does not offer the button on the first two; on the third the press comes
   * back as a failed invite and the row stays as it was.
   */
  it("maps the RPC's refusals to 400 and sends nothing", async () => {
    mockAuthenticatedAdmin();
    mockAdminRpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message: "seat offers are only made on no-charge products",
      },
    });

    const response = await PATCH_ENTRY(patchRequest(invite), { params });

    expect(response.status).toBe(400);
    expect(mockSendTransactionalEmail).not.toHaveBeenCalled();
    expectLogged(
      "error",
      "[/api/admin/products/x/waitlist/y] 23514: seat offers are only made on no-charge products",
    );
  });

  it("still applies the IDOR guard to an invite", async () => {
    mockAuthenticatedAdmin();
    mockPlaceRead.mockResolvedValue({
      data: {
        id: PLACE_ID,
        product_id: "99999999-9999-4999-8999-999999999999",
      },
      error: null,
    });

    const response = await PATCH_ENTRY(patchRequest(invite), { params });

    expect(response.status).toBe(404);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("writes an audit line naming the admin, the product and the action", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: {
        kind: "demoted",
        seat_id: PLACE_ID,
        waitlist_entry_id: "88888888-8888-4888-8888-888888888888",
        product_id: PRODUCT_ID,
      },
      error: null,
    });

    await PATCH_SEAT(patchRequest(demote), { params: seatParams });

    expect(expectLoggedEvent("info", "admin_waitlist_transition")).toMatchObject({
      action: "demote",
      admin_id: "admin-user-id",
      product_id: PRODUCT_ID,
      seat_id: PLACE_ID,
    });
  });

  // -- Error mapping --

  it("maps the RPC's no_data_found to 404", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0002", message: "Waitlist entry not found" },
    });

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("Not found");
    expectLogged("error", "[/api/admin/products/x/waitlist/y] P0002: Waitlist entry not found");
  });

  it("maps a check violation to 400 through the shared error table", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "23514", message: "seat has ended otherwise" },
    });

    const response = await PATCH_SEAT(patchRequest(demote), { params: seatParams });

    expect(response.status).toBe(400);
    expectLogged("error", "23514: seat has ended otherwise");
  });

  it("maps an unrecognized code to a logged, generic 500", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "connection reset" },
    });

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("Internal server error");
    expectLogged("error", "[/api/admin/products/x/waitlist/y] XX000: connection reset");
  });

  it("answers 500 without echoing database text when the IDOR read fails", async () => {
    mockAuthenticatedAdmin();
    mockPlaceRead.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "permission denied for table waitlist_entries" },
    });

    const response = await PATCH_ENTRY(patchRequest(promote), { params });
    const data = await response.json();

    expect(response.status).toBe(500);
    expect(data.error).not.toContain("permission denied");
    expect(mockRpc).not.toHaveBeenCalled();
    expectLogged(
      "error",
      "[/api/admin/products/x/waitlist/y] XX000: permission denied for table waitlist_entries",
    );
  });

  it("returns 500 when the RPC result does not match its contract", async () => {
    mockAuthenticatedAdmin();
    mockRpc.mockResolvedValue({ data: { kind: "who-knows" }, error: null });

    const response = await PATCH_ENTRY(patchRequest(promote), { params });

    expect(response.status).toBe(500);
    expectLogged("error", "[/api/admin/products/x/waitlist/y] unhandled failure: ZodError");
  });
});
