import { z } from "zod";
import { defineRoute } from "@/lib/api/define-route";
import {
  LOCATION_COLUMNS,
  updateLocationBody,
} from "@/services/locations/locations.contracts";

/**
 * PATCH /api/admin/locations/[id]
 *
 * See ../create/route.ts — `locations` writes run on the user-bound client
 * behind the admin_manage_locations policy.
 */
export const PATCH = defineRoute({
  posture: "role-gated",
  roles: "admin",
  forbiddenMessage: "Only admins can update locations",
  // A location id is a uuid, so validating it here turns a malformed value
  // into a plain 400 rather than an unmapped driver error from the database.
  params: z.object({ id: z.string().uuid() }),
  body: updateLocationBody,

  // `no_data_found`: PostgREST raises PGRST116 when the id matches no row.
  // This route's id comes from the URL path, so an unknown one means the
  // resource is missing rather than the input being wrong — the shared table's
  // 404 is right and no override is needed.

  handler: async ({ supabase, params, body }) => {
    const { data, error } = await supabase
      .from("locations")
      .update(body)
      .eq("id", params.id)
      // See ../create/route.ts — named columns so the answer matches
      // `locationRow`, which drops the generated search fold.
      .select(LOCATION_COLUMNS)
      .single();

    if (error) throw error;
    return data;
  },
});
