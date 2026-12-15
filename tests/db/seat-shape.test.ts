import { describe, it, expect, beforeAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Constants, type Database } from "@/types/database.types";
import { sellsSeatsBySession } from "@/lib/products/seat-shape";
import { inTurn } from "../helpers/in-turn";
import {
  createAdminTestClient,
  createAnonTestClient,
  createAuthenticatedClient,
} from "./helpers";
import { TEST_CREDENTIALS } from "./constants";

/**
 * The seat shape a product type sells in is stated twice — the database's
 * `sells_seats_by_session()` and the app's `seat-shape.ts` — and this sweep
 * over every product type holds the two equal, so a new type cannot be given
 * a shape on one side alone. It is also the function's scope test: a pure
 * function of the type, it answers anon, an admin and the service role alike.
 */
describe("the seat shape map", () => {
  let callers: Record<string, SupabaseClient<Database>>;

  beforeAll(async () => {
    callers = {
      anon: createAnonTestClient(),
      admin: await createAuthenticatedClient(
        TEST_CREDENTIALS.ADMIN.email,
        TEST_CREDENTIALS.ADMIN.password,
      ),
      service: createAdminTestClient(),
    };
  });

  it("answers every product type as the app's map does, to every caller", async () => {
    const types = Constants.public.Enums.product_type;
    for (const [name, client] of Object.entries(callers)) {
      const answers = await inTurn(types, async (type) => {
        const { data, error } = await client.rpc("sells_seats_by_session", {
          p_product_type: type,
        });
        if (error)
          throw new Error(`${name} asking about ${type}: ${error.message}`);
        return data;
      });
      expect(
        Object.fromEntries(types.map((type, i) => [type, answers[i]])),
        name,
      ).toEqual(
        Object.fromEntries(
          types.map((type) => [type, sellsSeatsBySession(type)]),
        ),
      );
    }
  });
});
