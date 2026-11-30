import { describe, expect, it, vi } from "vitest";
import { readAdProfile } from "@/lib/ad-account.server";
import {
  createFetchStubbedClient,
  postgrestError,
  postgrestJson,
  requestedUrl,
} from "../../mocks/postgrest-fetch";

/**
 * ============================================================================
 * readAdProfile — one read of an account's role and ad details.
 * ============================================================================
 *
 * Run through a real client with only its transport stubbed, so what is pinned
 * is the query as PostgREST receives it and the mapping of its answer: the
 * profile's own columns and its home location's name and country, in one
 * request on the account's own id, turned into the `AdAccount` every report
 * carries — and a read that fails throws rather than handing a report a
 * half-known account.
 */

const PARENT_ID = "6f1c2a4e-3b5d-4c7e-8f90-1a2b3c4d5e6f";

const ROW = {
  id: PARENT_ID,
  role: "customer",
  email: "parent@x.test",
  phone: "358401234567",
  first_name: "Aino",
  last_name: "Virtanen",
  home_location: { name: "Espoo", country_code: "FI" },
};

function clientAnswering(response: Response) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
  return { client: createFetchStubbedClient(fetchMock), fetchMock };
}

describe("readAdProfile", () => {
  it("reads the parent's details and home location in one query", async () => {
    const { client, fetchMock } = clientAnswering(postgrestJson(ROW));

    await expect(readAdProfile(client, PARENT_ID)).resolves.toEqual({
      role: "customer",
      account: {
        id: PARENT_ID,
        email: "parent@x.test",
        phone: "358401234567",
        firstName: "Aino",
        lastName: "Virtanen",
        city: "Espoo",
        countryCode: "FI",
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = requestedUrl(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe("/rest/v1/profiles");
    expect(url.searchParams.get("id")).toBe(`eq.${PARENT_ID}`);
    expect(url.searchParams.get("select")).toContain(
      "home_location:home_location_id(name,country_code)",
    );
  });

  it("leaves the town and country null for a parent with no home location", async () => {
    const { client } = clientAnswering(
      postgrestJson({ ...ROW, phone: null, last_name: "", home_location: null }),
    );

    const { account } = await readAdProfile(client, PARENT_ID);
    expect(account).toMatchObject({
      phone: null,
      lastName: "",
      city: null,
      countryCode: null,
    });
  });

  it("answers the role whatever it is, for the caller to judge", async () => {
    const { client } = clientAnswering(postgrestJson({ ...ROW, role: "gamer" }));

    expect((await readAdProfile(client, PARENT_ID)).role).toBe("gamer");
  });

  it("throws when the profile cannot be read", async () => {
    const { client } = clientAnswering(postgrestError("down", 500));

    await expect(readAdProfile(client, PARENT_ID)).rejects.toMatchObject({
      message: "down",
    });
  });
});
