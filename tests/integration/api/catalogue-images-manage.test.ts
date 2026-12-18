import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { PATCH, DELETE } from "@/app/api/admin/catalogue-images/[id]/route";
import {
  createFetchStubbedClient,
  postgrestJson,
  requestedUrl,
  type FetchMock,
} from "../../mocks/postgrest-fetch";
import { expectLogged } from "../../helpers/console";

/**
 * PATCH / DELETE /api/admin/catalogue-images/[id] — rename and retire.
 *
 * Rename is the only mutation an entry allows, so the interesting part is the
 * refusals. Removal is the destructive one: the count of affected products and
 * Library articles is read *before* the row goes (afterwards there is nothing
 * left to count), and
 * a failed object removal must not turn a completed delete into an error the
 * admin would retry.
 */

// --- Mocks ---

const mockRequireRole = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

const mockRemove = vi.fn();
/** Which bucket each removal went to — the entry's purpose's own. */
const mockStorageFrom = vi.fn((_bucket: string) => ({ remove: mockRemove }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    storage: { from: (bucket: string) => mockStorageFrom(bucket) },
  })),
}));

const fetchMock: FetchMock = vi.fn();

function respondWith(...responses: Response[]): void {
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
}

/** A HEAD count response — what `select(..., { count, head: true })` reads. */
function countResponse(total: number): Response {
  return new Response(null, {
    status: 200,
    headers: { "content-range": `*/${total}` },
  });
}

const ID = "6d2b6a5b-6f6d-4a4a-9a56-2b0f1a4c9c11";
const ARTICLE_A = "3f1e2d4c-5b6a-4978-8a1b-2c3d4e5f6a01";
const ARTICLE_B = "7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c02";
const PATH = "c0ffee.png";

const ENTRY = {
  id: ID,
  label: "Minecraft castle",
  sha256: "c0ffee",
  path: PATH,
  purpose: "product",
  created_at: "2026-08-01T00:00:00.000Z",
};

function mockAdmin(): void {
  mockRequireRole.mockResolvedValue({
    user: { id: "admin-user-id" },
    profile: { role: "admin" },
    supabase: createFetchStubbedClient(fetchMock),
  });
}

function renameRequest(
  id: string,
  body: unknown,
): [Request, { params: Promise<{ id: string }> }] {
  return [
    new Request(`http://localhost/api/admin/catalogue-images/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  ];
}

function deleteRequest(
  id: string,
): [Request, { params: Promise<{ id: string }> }] {
  return [
    new Request(`http://localhost/api/admin/catalogue-images/${id}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id }) },
  ];
}

describe("PATCH /api/admin/catalogue-images/[id]", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when not authenticated", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const response = await PATCH(...renameRequest(ID, { label: "New name" }));
    expect(response.status).toBe(401);
  });

  it("returns 403 for a non-admin", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json(
        { error: "Only admins can manage catalogue images" },
        { status: 403 },
      ),
    );
    const response = await PATCH(...renameRequest(ID, { label: "New name" }));
    expect(response.status).toBe(403);
  });

  it("returns 400 for an empty label", async () => {
    mockAdmin();
    const response = await PATCH(...renameRequest(ID, { label: "   " }));
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 400 for a label past the column's length", async () => {
    mockAdmin();
    const response = await PATCH(
      ...renameRequest(ID, { label: "x".repeat(121) }),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the entry has already been removed", async () => {
    mockAdmin();
    respondWith(postgrestJson([]));
    const response = await PATCH(...renameRequest(ID, { label: "New name" }));
    expect(response.status).toBe(404);
  });

  it("renames the entry and returns it", async () => {
    mockAdmin();
    respondWith(postgrestJson([{ ...ENTRY, label: "Castle at dusk" }]));

    const response = await PATCH(
      ...renameRequest(ID, { label: "  Castle at dusk  " }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      image: { ...ENTRY, label: "Castle at dusk" },
    });
    // Trimmed by the contract schema before it reaches the database.
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      label: "Castle at dusk",
    });
  });
});

describe("DELETE /api/admin/catalogue-images/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRemove.mockResolvedValue({ error: null });
  });

  it("returns 401 when not authenticated", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const response = await DELETE(...deleteRequest(ID));
    expect(response.status).toBe(401);
  });

  it("returns 403 for a non-admin", async () => {
    mockRequireRole.mockResolvedValue(
      NextResponse.json(
        { error: "Only admins can manage catalogue images" },
        { status: 403 },
      ),
    );
    const response = await DELETE(...deleteRequest(ID));
    expect(response.status).toBe(403);
  });

  it("returns 404 when the entry has already been removed", async () => {
    mockAdmin();
    respondWith(postgrestJson([]));

    const response = await DELETE(...deleteRequest(ID));

    expect(response.status).toBe(404);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("reports how many products lost their picture, and removes the object", async () => {
    mockAdmin();
    respondWith(
      postgrestJson([{ path: PATH, purpose: "product" }]),
      countResponse(22),
      // No Library article's working or live copy uses it.
      postgrestJson([]),
      postgrestJson([]),
      postgrestJson([]),
      // The re-check before the bucket is touched: no row names this path.
      postgrestJson([]),
    );

    const response = await DELETE(...deleteRequest(ID));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ unlinked: 22 });

    // Counted before the delete: the foreign key nulls those links, so after
    // it there is nothing left to count.
    const count = fetchMock.mock.calls[1];
    expect(count[1]?.method).toBe("HEAD");
    expect(requestedUrl(count[0]).searchParams.get("image_id")).toBe(`eq.${ID}`);
    expect(fetchMock.mock.calls[4][1]?.method).toBe("DELETE");
    expect(mockRemove).toHaveBeenCalledWith([PATH]);
    // From the product purpose's bucket.
    expect(mockStorageFrom).toHaveBeenCalledWith("product-images");
  });

  it("removes a Library cover's object from the covers' bucket, re-checking within its purpose", async () => {
    mockAdmin();
    respondWith(
      postgrestJson([{ path: PATH, purpose: "library_cover" }]),
      countResponse(0),
      postgrestJson([]),
      postgrestJson([]),
      postgrestJson([]),
      postgrestJson([]),
    );

    const response = await DELETE(...deleteRequest(ID));

    expect(response.status).toBe(200);
    // The same bytes as a product picture would be another object in another
    // bucket, so the re-check asks only about this purpose's key.
    const recheck = requestedUrl(fetchMock.mock.calls[5][0]).searchParams;
    expect(recheck.get("purpose")).toBe("eq.library_cover");
    expect(recheck.get("path")).toBe(`eq.${PATH}`);
    expect(mockStorageFrom).toHaveBeenCalledWith("library-covers");
    expect(mockStorageFrom).not.toHaveBeenCalledWith("product-images");
    expect(mockRemove).toHaveBeenCalledWith([PATH]);
  });

  it("counts each Library article once, whether its draft, its live copy or both lose the cover", async () => {
    mockAdmin();
    respondWith(
      postgrestJson([{ path: PATH, purpose: "product" }]),
      countResponse(0),
      // A's working copy and live copy both use it; B's live copy alone does.
      postgrestJson([{ id: ARTICLE_A }]),
      postgrestJson([{ article_id: ARTICLE_A }, { article_id: ARTICLE_B }]),
      postgrestJson([]),
      postgrestJson([]),
    );

    const response = await DELETE(...deleteRequest(ID));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ unlinked: 2 });
    // Both copies are asked about the entry being removed, before the delete.
    expect(requestedUrl(fetchMock.mock.calls[2][0]).pathname).toBe(
      "/rest/v1/library_articles",
    );
    expect(
      requestedUrl(fetchMock.mock.calls[2][0]).searchParams.get("cover_image_id"),
    ).toBe(`eq.${ID}`);
    expect(requestedUrl(fetchMock.mock.calls[3][0]).pathname).toBe(
      "/rest/v1/library_article_publications",
    );
    expect(
      requestedUrl(fetchMock.mock.calls[3][0]).searchParams.get("cover_image_id"),
    ).toBe(`eq.${ID}`);
    expect(fetchMock.mock.calls[4][1]?.method).toBe("DELETE");
  });

  it("still succeeds when the object removal fails after the row is gone", async () => {
    mockAdmin();
    mockRemove.mockResolvedValue({ error: { message: "storage unavailable" } });
    respondWith(
      postgrestJson([{ path: PATH, purpose: "product" }]),
      countResponse(0),
      postgrestJson([]),
      postgrestJson([]),
      postgrestJson([]),
      postgrestJson([]),
    );

    const response = await DELETE(...deleteRequest(ID));

    // The row is already deleted; failing the request would invite a retry
    // that has nothing left to delete. The leftover object is logged, and the
    // next upload of those same bytes adopts it — its name IS their hash.
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ unlinked: 0 });
    expectLogged("error", "[catalogue-images] object removal failed after row delete c0ffee.png");
  });

  it("keeps the object when a concurrent upload has re-created a row on that path", async () => {
    mockAdmin();
    respondWith(
      postgrestJson([{ path: PATH, purpose: "product" }]),
      countResponse(3),
      postgrestJson([]),
      postgrestJson([]),
      postgrestJson([]),
      // Between the row delete and the removal, another admin uploaded the
      // same picture: the key is the hash of the bytes, so their new entry
      // names this very object. Removing it would break *their* entry.
      postgrestJson([{ id: "0f0d3a3c-6a26-4a1e-9f0e-3a2c9b7d5e41" }]),
    );

    const response = await DELETE(...deleteRequest(ID));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ unlinked: 3 });
    expect(mockRemove).not.toHaveBeenCalled();
    // The re-check asks the table for that exact path, after the delete.
    const recheck = fetchMock.mock.calls[5];
    expect(requestedUrl(recheck[0]).searchParams.get("path")).toBe(`eq.${PATH}`);
    expectLogged("warn", "[catalogue-images] object kept after row delete c0ffee.png another entry now names it");
  });

  it("keeps the object when the re-check itself fails", async () => {
    mockAdmin();
    respondWith(
      postgrestJson([{ path: PATH, purpose: "product" }]),
      countResponse(0),
      postgrestJson([]),
      postgrestJson([]),
      postgrestJson([]),
      postgrestJson(
        { message: "connection lost", code: "08006", details: null, hint: null },
        500,
      ),
    );

    const response = await DELETE(...deleteRequest(ID));

    // Unproven is treated as claimed: a surviving object costs bytes, a
    // wrongly removed one costs somebody's picture.
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ unlinked: 0 });
    expect(mockRemove).not.toHaveBeenCalled();
    expectLogged(
      "warn",
      "[catalogue-images] object kept after row delete c0ffee.png could not confirm no row still names it",
    );
  });
});
