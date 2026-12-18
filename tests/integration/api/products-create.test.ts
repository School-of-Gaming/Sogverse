import { describe, it, expect, vi, beforeEach } from "vitest";
import { expectLogged } from "../../helpers/console";
import { NextResponse } from "next/server";
import { POST } from "@/app/api/admin/products/create/route";

// The create route in one sentence: validate a JSON body, call create_product
// on the caller's own client, then link the product's catalogue image in a
// second statement. Three things that shape these tests:
//
//   1. **Plain JSON.** No file rides along — a picture is a
//      catalogue entry uploaded through its own route, and a product carries
//      its id. `image_id` is required and nullable, so "I forgot the field"
//      and "this product has no picture" cannot be the same request.
//
//   2. **Image-last.** The RPC creates the row first; if the link statement
//      then fails the product still exists, so the response is a 200 carrying
//      a soft warning rather than an error that would hide a good save. The
//      realistic failure is a foreign-key violation — another admin removed
//      the entry while this form was open — and that case gets named copy.
//
//   3. **No storage, ever.** This route touches no bucket and writes no path;
//      `image_path` is derived from `image_id` by a database trigger.
//
// The route validates the body's *structure* against the contract schema
// (products.contracts.ts); semantic rules (age ordering, translation locales)
// stay in the RPC + form.

// --- Mocks ---

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockUserRpc = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateEq = vi.fn();
// The link statement ends in `.select("id")`: the route reads the returned row
// to know the write landed, because a filtered UPDATE that matches nothing
// raises no error. This is what the handler actually awaits.
const mockUserLinkSelect = vi.fn();

// --- Helpers ---

function mockUnauthenticated() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  );
}

function mockAuthenticatedAdmin() {
  // The route uses the user-session client for both statements: the RPC and
  // the image link. Build a stub that records both.
  const supabase = {
    rpc: mockUserRpc,
    from: vi.fn(() => ({
      update: (...args: unknown[]) => {
        mockUserUpdate(...args);
        return {
          eq: (...eqArgs: unknown[]) => {
            mockUserUpdateEq(...eqArgs);
            return { select: mockUserLinkSelect };
          },
        };
      },
    })),
  };
  mockRequireRole.mockResolvedValue({
    user: { id: "admin-user-id" },
    profile: { role: "admin" },
    supabase,
  });
}

function mockAuthenticatedNonAdmin() {
  mockRequireRole.mockResolvedValue(
    NextResponse.json(
      { error: "Only admins can create products" },
      { status: 403 },
    ),
  );
}

const IMAGE_ID = "0f2c9d5e-6b41-4a7c-9f18-3d5e2a1b4c60";

// Mirrors what the admin form actually sends: every CreateProductInput
// field, with explicit nulls (the contract schema requires the full shape).
const validBody = {
  product_type: "consumer_club",
  billing_mode: "paid",
  translations: [
    {
      locale: "en",
      name: "X",
      short_description: "Y",
      long_description: null,
      voice_join_instructions: null,
    },
  ],
  topic: "minecraft_java",
  for_gamers: true,
  for_parents: false,
  min_age: 7,
  max_age: 12,
  soft_min_age: null,
  soft_max_age: null,
  tag: null,
  region_lock_country: null,
  requires_gamer_creations: false,
  spoken_language_code: "en",
  image_id: IMAGE_ID,
  material_url: null,
  location_id: null,
  delivery_mode: "online",
  voice_room_mode: "sogverse",
  external_voice_url: null,
  start_date: "2026-09-01",
  end_date: null,
  timezone: "Europe/Helsinki",
  seat_count: null,
  waitlist_enabled: false,
  registration_opens_at: "2026-01-01T00:00:00Z",
  is_visible: true,
  schedule_slots: [{ weekday: 1, start_time: "16:00", duration_minutes: 90 }],
  prices: [],
  required_consent_slugs: [],
  marketing_consent_types: [],
  gamer_photo_consent_types: [],
  primary_gedu_fee_cents: null,
  assistant_gedu_fee_cents: null,
  municipality_fee_cents: null,
  invoice_customer_id: null,
  holiday_calendar_ids: [],
};

function createRequest(
  opts: { data?: unknown; rawBody?: string } = {},
): Request {
  const body =
    opts.rawBody !== undefined
      ? opts.rawBody
      : JSON.stringify("data" in opts ? opts.data : validBody);
  return new Request("http://localhost/api/admin/products/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

// --- Tests ---

describe("POST /api/admin/products/create", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserRpc.mockResolvedValue({ data: "new-prod-id", error: null });
    mockUserLinkSelect.mockResolvedValue({
      data: [{ id: "new-prod-id" }],
      error: null,
    });
  });

  // Auth & authorization

  it("returns 401 when not authenticated", async () => {
    mockUnauthenticated();
    const response = await POST(createRequest());
    expect(response.status).toBe(401);
  });

  it("returns 403 for non-admin roles", async () => {
    mockAuthenticatedNonAdmin();
    const response = await POST(createRequest());
    expect(response.status).toBe(403);
  });

  // Body parsing

  it("returns 400 when the body is not valid JSON", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(createRequest({ rawBody: "{not-json" }));
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the body fails the contract schema", async () => {
    mockAuthenticatedAdmin();
    const { min_age: _dropped, ...missingMinAge } = validBody;
    const response = await POST(createRequest({ data: missingMinAge }));
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toMatch(/min_age/);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for an out-of-enum product_type", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ data: { ...validBody, product_type: "nonsense" } }),
    );
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toMatch(/product_type/);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the audience flags are missing", async () => {
    // They are non-defaulted RPC parameters precisely so that an omission
    // cannot be read as "gamers-only, presumably" — it has to fail, and it has
    // to fail here rather than at the database.
    mockAuthenticatedAdmin();
    const {
      for_gamers: _g,
      for_parents: _p,
      ...noAudience
    } = validBody;
    const response = await POST(createRequest({ data: noAudience }));
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toMatch(/for_gamers|for_parents/);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  // The image link

  it("returns 400 when image_id is missing", async () => {
    // Required even though it is nullable, and this is the guard that makes
    // the nullability safe: the route writes the column on every save, so a
    // forgotten field would silently take a product's picture off.
    mockAuthenticatedAdmin();
    const { image_id: _img, ...noImage } = validBody;
    const response = await POST(createRequest({ data: noImage }));
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toMatch(/image_id/);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when image_id is not a uuid", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ data: { ...validBody, image_id: "abc.png" } }),
    );
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("links the chosen entry in a second statement after the RPC", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(createRequest());
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.product_id).toBe("new-prod-id");
    expect(json.warning).toBeUndefined();

    expect(mockUserUpdate).toHaveBeenCalledWith({ image_id: IMAGE_ID });
    expect(mockUserUpdateEq).toHaveBeenCalledWith("id", "new-prod-id");
    // The served path is never on the wire and never written here — a trigger
    // derives it from the id this statement just wrote. The RPC carries no
    // `p_image_path` argument at all, so this
    // guards against reintroducing one.
    expect(mockUserRpc.mock.calls[0][1]).not.toHaveProperty("p_image_path");
  });

  it("accepts a null image_id and still writes the column", async () => {
    // Unconditional on purpose: null IS the answer for a product with no
    // picture, so skipping the write would make "no picture" unrepresentable.
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ data: { ...validBody, image_id: null } }),
    );
    expect(response.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({ image_id: null });
  });

  // RPC

  it("passes the audience flags and ages through to the RPC", async () => {
    mockAuthenticatedAdmin();
    await POST(
      createRequest({
        data: {
          ...validBody,
          for_gamers: false,
          for_parents: true,
          min_age: null,
          max_age: null,
        },
      }),
    );
    expect(mockUserRpc).toHaveBeenCalledWith(
      "create_product",
      expect.objectContaining({ p_for_gamers: false, p_for_parents: true }),
    );
    // A null age is sent as an OMISSION, so the RPC's DEFAULT NULL writes it.
    // Sending the key with an undefined value would be the same wire shape but
    // a different claim, so assert the absence rather than the value.
    const args = mockUserRpc.mock.calls[0][1];
    expect(args.p_min_age).toBeUndefined();
    expect(args.p_max_age).toBeUndefined();
  });

  it("passes the soft age limits through, and omits a hard end", async () => {
    mockAuthenticatedAdmin();
    await POST(
      createRequest({ data: { ...validBody, soft_min_age: 6, soft_max_age: null } }),
    );
    const args = mockUserRpc.mock.calls[0][1];
    expect(args.p_soft_min_age).toBe(6);
    expect(args.p_soft_max_age).toBeUndefined();
  });

  it("passes a tag through, and sends an omission for an untagged product", async () => {
    mockAuthenticatedAdmin();
    await POST(createRequest({ data: { ...validBody, tag: "beginner" } }));
    expect(mockUserRpc).toHaveBeenCalledWith(
      "create_product",
      expect.objectContaining({ p_tag: "beginner" }),
    );

    mockUserRpc.mockClear();
    await POST(createRequest({ data: validBody }));
    // Same shape as a null age: the route maps null to undefined, supabase-js
    // JSON-serializes the arguments (dropping undefined keys), and the RPC's
    // DEFAULT NULL fills in the omission — untagged reaches the column.
    const args = mockUserRpc.mock.calls[0][1];
    expect(args.p_tag).toBeUndefined();
  });

  it("passes an invoice customer through, and sends an omission for a club with none", async () => {
    const CUSTOMER_ID = "7c1f6a4e-2b58-4f0a-9d3c-51ae7b208f64";
    mockAuthenticatedAdmin();
    await POST(
      createRequest({
        data: {
          ...validBody,
          product_type: "municipality_club",
          invoice_customer_id: CUSTOMER_ID,
        },
      }),
    );
    expect(mockUserRpc).toHaveBeenCalledWith(
      "create_product",
      expect.objectContaining({ p_invoice_customer_id: CUSTOMER_ID }),
    );

    mockUserRpc.mockClear();
    await POST(createRequest({ data: validBody }));
    // Same shape as an untagged product: null maps to undefined, supabase-js
    // drops the key, and the RPC's DEFAULT NULL writes "nobody has said who
    // pays yet" — which is what a club looks like the day it is created.
    const args = mockUserRpc.mock.calls[0][1];
    expect(args.p_invoice_customer_id).toBeUndefined();
  });

  it("passes the holiday calendars through, an empty set included", async () => {
    const CALENDAR_ID = "9a3e5f1c-2d4b-4c6a-8e7f-0b1c2d3e4f5a";
    mockAuthenticatedAdmin();
    await POST(
      createRequest({
        data: { ...validBody, holiday_calendar_ids: [CALENDAR_ID] },
      }),
    );
    expect(mockUserRpc).toHaveBeenCalledWith(
      "create_product",
      expect.objectContaining({ p_holiday_calendar_ids: [CALENDAR_ID] }),
    );

    mockUserRpc.mockClear();
    await POST(createRequest({ data: validBody }));
    const args = mockUserRpc.mock.calls[0][1];
    expect(args.p_holiday_calendar_ids).toEqual([]);
  });

  it("returns 400 when the holiday calendars field is missing", async () => {
    mockAuthenticatedAdmin();
    const { holiday_calendar_ids: _ids, ...noCalendars } = validBody;
    const response = await POST(createRequest({ data: noCalendars }));
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the invoice customer field is missing", async () => {
    // Required-nullable for the reason the tag is: the RPC parameter is
    // defaulted, so a caller that forgets the field would unlink a club rather
    // than leave it alone.
    mockAuthenticatedAdmin();
    const { invoice_customer_id: _id, ...noCustomer } = validBody;
    const response = await POST(createRequest({ data: noCustomer }));
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the invoice customer is not a uuid", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ data: { ...validBody, invoice_customer_id: "F0204" } }),
    );
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the tag field is missing", async () => {
    // Required-nullable on the wire even though the RPC parameter is defaulted:
    // the default means an omitted argument CLEARS the tag, so the one thing
    // that must never happen is a caller forgetting the field.
    mockAuthenticatedAdmin();
    const { tag: _tag, ...noTag } = validBody;
    const response = await POST(createRequest({ data: noTag }));
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("passes a region lock through, and sends an omission for an unlocked product", async () => {
    mockAuthenticatedAdmin();
    await POST(
      createRequest({ data: { ...validBody, region_lock_country: "FI" } }),
    );
    expect(mockUserRpc).toHaveBeenCalledWith(
      "create_product",
      expect.objectContaining({ p_region_lock_country: "FI" }),
    );

    mockUserRpc.mockClear();
    await POST(createRequest({ data: validBody }));
    // Same shape as an untagged product: null on the wire becomes undefined,
    // supabase-js drops the key, and the RPC's DEFAULT NULL writes "unlocked".
    const args = mockUserRpc.mock.calls[0][1];
    expect(args.p_region_lock_country).toBeUndefined();
  });

  it("passes the creation-requirement flag through as a boolean, always", async () => {
    mockAuthenticatedAdmin();
    await POST(
      createRequest({ data: { ...validBody, requires_gamer_creations: true } }),
    );
    expect(mockUserRpc).toHaveBeenCalledWith(
      "create_product",
      expect.objectContaining({ p_requires_gamer_creations: true }),
    );

    mockUserRpc.mockClear();
    await POST(createRequest({ data: validBody }));
    // Never an omission, unlike the tag and the lock above: the parameter
    // defaults to false rather than null (the column is NOT NULL), so a
    // dropped key would mean "unflagged" rather than "no answer".
    const args = mockUserRpc.mock.calls[0][1];
    expect(args.p_requires_gamer_creations).toBe(false);
  });

  it("passes the voice room mode, the link and per-locale join instructions through", async () => {
    mockAuthenticatedAdmin();
    await POST(
      createRequest({
        data: {
          ...validBody,
          voice_room_mode: "none",
          translations: [
            {
              ...validBody.translations[0],
              voice_join_instructions: "Dial in on the number in your email.",
            },
          ],
        },
      }),
    );
    const args = mockUserRpc.mock.calls[0][1];
    expect(args.p_voice_room_mode).toBe("none");
    // No link on a product with no room: the omission is what writes NULL.
    expect(args.p_external_voice_url).toBeUndefined();
    expect(args.p_translations[0].voice_join_instructions).toBe(
      "Dial in on the number in your email.",
    );
  });

  it("passes the required consent slugs through as an array, always", async () => {
    mockAuthenticatedAdmin();
    await POST(
      createRequest({
        data: {
          ...validBody,
          required_consent_slugs: ["roblox-programme-terms"],
        },
      }),
    );
    expect(mockUserRpc).toHaveBeenCalledWith(
      "create_product",
      expect.objectContaining({
        p_required_consent_slugs: ["roblox-programme-terms"],
      }),
    );

    mockUserRpc.mockClear();
    await POST(createRequest({ data: validBody }));
    // Never an omission, unlike the tag and the lock above: an empty array is
    // the ordinary "requires nothing", the RPC reads it exactly as it reads
    // NULL, and passing it keeps this line identical to the update route's,
    // where an omission would drop a product's conditions.
    const empty = mockUserRpc.mock.calls[0][1];
    expect(empty.p_required_consent_slugs).toEqual([]);
  });

  it("returns 400 when the required consent field is missing", async () => {
    mockAuthenticatedAdmin();
    const { required_consent_slugs: _slugs, ...noSlugs } = validBody;
    const response = await POST(createRequest({ data: noSlugs }));
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  // The optional marketing asks. Unlike the enrolment conditions above, they
  // are not a parameter of `create_product` at all: the set is keyed on a
  // product id the RPC is what produces, so it is a second call after it.

  it("writes the marketing asks in a second call, after the product exists", async () => {
    mockAuthenticatedAdmin();
    await POST(
      createRequest({
        data: { ...validBody, marketing_consent_types: ["lynx_educate"] },
      }),
    );

    expect(mockUserRpc.mock.calls[0][0]).toBe("create_product");
    expect(mockUserRpc.mock.calls[1]).toEqual([
      "admin_set_product_marketing_consents",
      { p_product_id: "new-prod-id", p_consent_types: ["lynx_educate"] },
    ]);
  });

  it("sends the marketing asks as an array, always", async () => {
    mockAuthenticatedAdmin();
    await POST(createRequest({ data: validBody }));

    // Never an omission: an empty array is the ordinary "asks nothing", the
    // writer reads it as it reads NULL, and passing it keeps this line
    // identical to the update route's, where an omission would leave a stale
    // ask behind.
    expect(mockUserRpc.mock.calls[1][1]).toEqual({
      p_product_id: "new-prod-id",
      p_consent_types: [],
    });
  });

  it("writes the photo asks in a third call, after the marketing ones", async () => {
    // The marketing set's twin, and a call of its own for the same structural
    // reason: it is keyed on the product id `create_product` produces. Two
    // separate writers rather than one, because the two answers are stored
    // against different subjects — an account's mailbox and a child's image.
    mockAuthenticatedAdmin();
    await POST(
      createRequest({
        data: { ...validBody, gamer_photo_consent_types: ["lynx_educate"] },
      }),
    );

    expect(mockUserRpc.mock.calls[0][0]).toBe("create_product");
    expect(mockUserRpc.mock.calls[2]).toEqual([
      "admin_set_product_gamer_photo_consents",
      { p_product_id: "new-prod-id", p_consent_types: ["lynx_educate"] },
    ]);
  });

  it("sends the photo asks as an array, always", async () => {
    mockAuthenticatedAdmin();
    await POST(createRequest({ data: validBody }));

    expect(mockUserRpc.mock.calls[2][1]).toEqual({
      p_product_id: "new-prod-id",
      p_consent_types: [],
    });
  });

  it("returns 400 when the photo field is missing", async () => {
    mockAuthenticatedAdmin();
    const { gamer_photo_consent_types: _photo, ...noPhoto } = validBody;
    const response = await POST(createRequest({ data: noPhoto }));
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for a photo consent type outside the enum", async () => {
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({
        data: { ...validBody, gamer_photo_consent_types: ["nonsense"] },
      }),
    );
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the marketing field is missing", async () => {
    mockAuthenticatedAdmin();
    const { marketing_consent_types: _types, ...noTypes } = validBody;
    const response = await POST(createRequest({ data: noTypes }));
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for a consent type outside the enum", async () => {
    // Narrowed on the wire rather than left to a foreign key, because the
    // values are a Postgres ENUM: an unknown one is a type error, not a missing
    // row, and codegen is what this schema checks against.
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({
        data: { ...validBody, marketing_consent_types: ["nonsense"] },
      }),
    );
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("warns rather than errors when the marketing write fails", async () => {
    // The image link's twin: the product exists and is editable, so reporting a
    // good save as a failure would be the worse answer.
    mockAuthenticatedAdmin();
    mockUserRpc.mockImplementation(async (fn: string) =>
      fn === "create_product"
        ? { data: "new-prod-id", error: null }
        : { data: null, error: { message: "product does not exist" } },
    );

    const response = await POST(createRequest());
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.product_id).toBe("new-prod-id");
    expect(json.warning).toMatch(/marketing consents were not applied/);
    expect(json.warning).toMatch(/edit page/);
    // Every post-RPC write fails in this mock, and each one contributes its own
    // sentence: they are independent, so a product whose marketing asks and
    // whose photo asks both failed to land says so twice.
    expect(json.warning).toMatch(/photo consents were not applied/);
  });

  it("returns 400 when the region lock field is missing", async () => {
    // Required-nullable for the same reason the tag is: the RPC parameter is
    // defaulted, so a forgotten field would silently unlock the product.
    mockAuthenticatedAdmin();
    const { region_lock_country: _lock, ...noLock } = validBody;
    const response = await POST(createRequest({ data: noLock }));
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("returns 400 for a country the lock cannot point at", async () => {
    // The contract narrows to the countries we operate in, not to the column
    // CHECK's alpha-2 shape. "ES" is a real, well-formed code and not one of
    // them, so a lock on it could never match any family's stored location.
    // Refusing here is the only place that distinction is enforced.
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ data: { ...validBody, region_lock_country: "ES" } }),
    );
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("accepts a timezone the platform operates in", async () => {
    // The zone stopped being a constant when the admin form gained a picker, so
    // the boundary has to carry a value other than the Helsinki default all the
    // way to the RPC. Paris is a seeded country's zone.
    mockAuthenticatedAdmin();
    await POST(
      createRequest({ data: { ...validBody, timezone: "Europe/Paris" } }),
    );
    expect(mockUserRpc).toHaveBeenCalledWith(
      "create_product",
      expect.objectContaining({ p_timezone: "Europe/Paris" }),
    );
  });

  it("returns 400 for a timezone no product can be scheduled in", async () => {
    // The same narrowing the region lock gets, one field over: the contract is
    // constrained to the zones the SEEDED countries declare, not to whatever
    // `Intl` will accept. "Europe/Berlin" is a real IANA zone in a country we do
    // not operate in — the form cannot offer it, so a request carrying it did
    // not come from the form. The column holds no such constraint, because
    // which countries are seeded changes as rows land.
    mockAuthenticatedAdmin();
    const response = await POST(
      createRequest({ data: { ...validBody, timezone: "Europe/Berlin" } }),
    );
    expect(response.status).toBe(400);
    expect(mockUserRpc).not.toHaveBeenCalled();
  });

  it("surfaces RPC errors as 400 with the message", async () => {
    mockAuthenticatedAdmin();
    mockUserRpc.mockResolvedValue({
      data: null,
      error: { message: "min_age must be less than or equal to max_age" },
    });

    const response = await POST(createRequest());
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toBe("min_age must be less than or equal to max_age");
    expectLogged(
      "error",
      "[/api/admin/products/create] min_age must be less than or equal to max_age",
    );
    // The row was never created, so nothing should have tried to link a
    // picture to it.
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("returns 500 when RPC succeeds but returns null product_id", async () => {
    mockAuthenticatedAdmin();
    mockUserRpc.mockResolvedValue({ data: null, error: null });

    const response = await POST(createRequest());
    expect(response.status).toBe(500);
    expectLogged("error", "[/api/admin/products/create] Failed to create product");
  });

  // The soft warning

  it("names the removed entry when the link hits the foreign key", async () => {
    // The realistic race: another admin deleted the catalogue entry between
    // this form loading and this save. The product is fine, so this is a 200
    // with an explanation and never a bare 200.
    mockAuthenticatedAdmin();
    mockUserLinkSelect.mockResolvedValue({
      data: null,
      error: { code: "23503", message: "violates foreign key constraint" },
    });

    const response = await POST(createRequest());
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.product_id).toBe("new-prod-id");
    expect(json.warning).toMatch(/catalogue entry no longer exists/);
    expect(json.warning).toMatch(/edit page/);
    expect(json.warning).not.toMatch(/foreign key/);
  });

  it("passes any other link failure through in the warning", async () => {
    mockAuthenticatedAdmin();
    mockUserLinkSelect.mockResolvedValue({
      data: null,
      error: { code: "40001", message: "could not serialize access" },
    });

    const response = await POST(createRequest());
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.product_id).toBe("new-prod-id");
    expect(json.warning).toMatch(/could not serialize access/);
  });

  it("warns when the link statement matched no row at all", async () => {
    // An UPDATE with a filter that matches nothing succeeds — no error, no
    // rows. The returned row is the only evidence the write landed, which is
    // what keeps "never a bare 200" a property of the code rather than a hope.
    mockAuthenticatedAdmin();
    mockUserLinkSelect.mockResolvedValue({ data: [], error: null });

    const response = await POST(createRequest());
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.product_id).toBe("new-prod-id");
    expect(json.warning).toMatch(/could not be found/);
    expect(json.warning).toMatch(/edit page/);
  });
});
