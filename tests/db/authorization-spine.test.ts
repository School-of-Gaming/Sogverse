import { describe, it, expect, beforeAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database.types";
import { accessTokenFor, callRpcRaw, createAdminTestClient } from "./helpers";
import { TEST_CREDENTIALS } from "./constants";

/**
 * The verification spine — docs/architecture/db-authorization.md §3.4.
 *
 * Four of the five checks live here (the write-path IDOR loop is check 3, in
 * write-idor.test.ts, because it needs table fixtures rather than catalog
 * introspection):
 *
 *   1. Static conformance — every plpgsql function reachable by `authenticated`
 *      guards first or is declared self-scoping; `sql`-language functions are
 *      self-scoping by construction; nothing is anon-reachable unguarded; no
 *      exposed function is STRICT.
 *   2. Behavioural role × RPC matrix — every role-gated RPC refuses every role
 *      it does not name, called with all-NULL arguments.
 *   4. Column-grant audit — no UPDATE privilege reaches a privilege-bearing
 *      column, and the column-level write surface is confined to the tables
 *      declared here, each pinned to its exact set of updatable columns.
 *   5. Completeness — every exposed function is in exactly one of the two
 *      classifications, and every self-scoping entry names a real scope test.
 *      Views are held to the same requirement: a view has no body to guard, so
 *      the only classification open to it is self-scoping, and the scope test is
 *      the whole of its vetting.
 *
 * Checks 1, 2 and 5 interlock: 1 forces a guard to exist, 2 proves the guard
 * behaves as annotated, 5 guarantees nothing escapes both. They replace the
 * grant-level "is this function on the allowlist" test that access-control.test
 * .ts used to carry — that test proved someone had *meant* to expose a function,
 * not that its body enforced anything.
 */

const ROLES = ["admin", "customer", "gedu", "gamer"] as const;
type Role = (typeof ROLES)[number];

const CREDENTIALS: Record<Role, { email: string; password: string }> = {
  admin: TEST_CREDENTIALS.ADMIN,
  customer: TEST_CREDENTIALS.CUSTOMER,
  gedu: TEST_CREDENTIALS.GEDU,
  gamer: TEST_CREDENTIALS.GAMER,
};

/**
 * A caller who is signed in and has no profile: what a direct GoTrue sign-up
 * leaves behind. It holds no role, so every role-gated function refuses it,
 * whatever roles that function permits.
 */
const PROFILELESS = TEST_CREDENTIALS.PROFILELESS;

/** The canonical forbidden SQLSTATE every guard primitive raises. */
const FORBIDDEN = "42501";

// ---------------------------------------------------------------------------
// Classification 1 of 2 — role-gated RPCs (check 2's annotations)
// ---------------------------------------------------------------------------

interface RoleGatedRpc {
  /** Roles whose calls get past the guard. Everyone else must get 42501. */
  permittedRoles: readonly Role[];
  /**
   * Set only when a permitted role ALSO hits a 42501 further down the body on
   * all-NULL arguments, which makes the positive half of the matrix
   * unassertable. The string is the reason, and it is deliberately narrow — the
   * positive assertion is what stops a permissive annotation from passing check
   * 2 vacuously, so opting out of it needs to be visible.
   */
  permittedAlsoForbiddenOnNullArgs?: string;
}

const ROLE_GATED_RPCS: Record<string, RoleGatedRpc> = {
  // --- admin-gated ---------------------------------------------------------
  apply_group_changes: { permittedRoles: ["admin"] },
  create_product: { permittedRoles: ["admin"] },
  update_product: { permittedRoles: ["admin"] },
  // The single writer of product_required_consents. It exists as its own
  // RPC rather than as an inline INSERT because create_product is SECURITY
  // INVOKER: an inline write there would run as the admin's own session role and
  // would need a table write grant on the join table, which is the Data API
  // surface that migration keeps at zero. Exposed to `authenticated` for exactly
  // that reason, and guard-first like every other admin RPC. The positive half of
  // the matrix IS assertable with no fixture: an admin passes the guard and the
  // all-NULL call deletes nothing and inserts nothing rather than raising.
  set_product_required_consents: { permittedRoles: ["admin"] },
  // The single writer of product_marketing_consents — the revocable
  // consent system's mirror of the RPC directly above, and its own RPC for the
  // same reason: the admin product form reaches it as the admin's own session
  // role, and an inline INSERT would need a table write grant the migration
  // deliberately never issues. The positive half of the matrix IS assertable
  // with no fixture: an admin passes the guard and is then refused by the
  // product-existence check with `no_data_found`, which is an error but not the
  // forbidden one.
  admin_set_product_marketing_consents: { permittedRoles: ["admin"] },
  // The single writer of product_gamer_photo_consents — the exact twin
  // of the RPC above, one consent system over, and its own RPC for the same
  // reason: the admin product form reaches it as the admin's own session role
  // and an inline INSERT would need a table write grant the migration
  // deliberately never issues. The positive half of the matrix IS assertable
  // with no fixture: an admin passes the guard and is then refused by the
  // product-existence check with `no_data_found`, which is an error but not the
  // forbidden one.
  admin_set_product_gamer_photo_consents: { permittedRoles: ["admin"] },
  get_product_groups_with_details: { permittedRoles: ["admin"] },
  // The admin product page's whole session record. Its second question
  // is "does this product exist", which a NULL id answers with P0002 rather
  // than a second 42501 — so unlike every gedu read below, the positive half of
  // the matrix IS assertable here with no fixture.
  get_admin_product_sessions: { permittedRoles: ["admin"] },
  // All-NULL arguments reach the body past the guard and are refused as a
  // missing range (22004), which is not the forbidden error.
  get_admin_session_feedback: { permittedRoles: ["admin"] },
  // Takes no arguments at all, so the all-NULL convention hands it an empty
  // argument object and a permitted admin gets the whole document back — the
  // positive half of the matrix is assertable here without a fixture.
  get_admin_dashboard: { permittedRoles: ["admin"] },
  // The cookie banner's tally over a range of days, for an admin's own session
  // (the analytics page, the MCP tools); the service-role readers call the
  // ungranted consent_answer_totals it wraps. All-NULL arguments get past the
  // guard and select no day, so a permitted admin gets an empty answer and the
  // positive half is assertable with no fixture.
  get_admin_consent_answer_totals: { permittedRoles: ["admin"] },
  // Which Klaviyo profile a parent is bound to, for the admin user page's link;
  // klaviyo_profile_links grants authenticated nothing. All-NULL arguments get
  // past the guard and name no parent, so a permitted admin gets NULL and the
  // positive half is assertable with no fixture.
  get_admin_klaviyo_profile_id: { permittedRoles: ["admin"] },
  // One month of municipality invoicing. The guard runs before the
  // month check, which is what makes the all-NULL convention work on both
  // halves: a forbidden role is refused with 42501 and never reaches the
  // argument, while a permitted admin passes the guard and is then refused by
  // the first-of-month check with `check_violation` — an error, but not the
  // forbidden one.
  get_admin_municipality_invoicing: { permittedRoles: ["admin"] },
  // One month of every gedu's invoicing. The same guard-then-month-check
  // order as the municipality read above, so the positive half is assertable
  // the same way: an admin passes the guard and is refused by the
  // first-of-month check with `check_violation`, which is not the forbidden
  // error.
  get_admin_gedu_invoicing: { permittedRoles: ["admin"] },
  // The two writers of invoice_customers — the Fennoa customers a
  // municipality club's invoice is addressed to. They exist as RPCs rather than
  // as table writes for the §3.3 reason: the table carries no write grant for
  // `authenticated` at all, so a guarded SECURITY DEFINER function is the only
  // path in from a browser. The positive half of the matrix IS assertable with
  // no fixture for both: past the admin guard, all-NULL arguments fail the
  // field validation with `check_violation` — an error, but not the forbidden
  // one — which is also what makes the guard's position provable, since a
  // forbidden role never reaches the validation at all.
  create_invoice_customer: { permittedRoles: ["admin"] },
  update_invoice_customer: { permittedRoles: ["admin"] },
  // The three writers of holiday calendars — the calendars, their breaks and
  // the breaks' names, and which calendars a club follows. None of the four
  // tables carries a write grant, so these guarded functions are the only way
  // in. The positive half IS assertable with no fixture: past the guard,
  // all-NULL arguments are refused by the name check with `check_violation`
  // (create), by the calendar lookup with `no_data_found` (update), or do
  // nothing at all (set_product_holiday_calendars on an empty set).
  create_holiday_calendar: { permittedRoles: ["admin"] },
  update_holiday_calendar: { permittedRoles: ["admin"] },
  set_product_holiday_calendars: { permittedRoles: ["admin"] },
  // What saving a calendar would change for every club following it. Writes
  // nothing, but reads stored session records and substitution requests, which
  // carry no `authenticated` grant. Past the guard, all-NULL arguments are
  // refused by the calendar lookup with `no_data_found` — not the forbidden
  // error.
  preview_holiday_calendar_change: { permittedRoles: ["admin"] },
  // The four writers of the Library — the working copy's create and save, and
  // publish and unpublish, which copy it over or remove its public published
  // copy. Neither table carries a write grant for `authenticated`, so these are
  // the only path in. The positive half is assertable with no fixture for all
  // four: past the admin guard, all-NULL arguments are refused with
  // `check_violation` (create and save: no title) or `no_data_found` (publish
  // and unpublish: no such article) — errors, but not the forbidden one.
  create_library_article: { permittedRoles: ["admin"] },
  save_library_article: { permittedRoles: ["admin"] },
  publish_library_article: { permittedRoles: ["admin"] },
  unpublish_library_article: { permittedRoles: ["admin"] },
  // The image catalogue's replace, for the Library's half: it moves every
  // cover — working and published copies — from one catalogue entry to
  // another. Past the admin guard, all-NULL arguments are refused with
  // `null_value_not_allowed` — an error, but not the forbidden one.
  repoint_library_covers: { permittedRoles: ["admin"] },
  // The Library's partial writers, one version or one field at a time. Past
  // the admin guard, all-NULL arguments are refused with `check_violation`
  // (the version: no title) or `no_data_found` (category and cover: no such
  // article).
  save_library_article_version: { permittedRoles: ["admin"] },
  set_library_article_category: { permittedRoles: ["admin"] },
  set_library_article_cover: { permittedRoles: ["admin"] },
  // The writers of landing pages — structure-only and one-language saves, a
  // language's removal, create, clone, publish and unpublish — and the image
  // catalogue's replace for their pictures. No landing page table carries a
  // write grant for `authenticated`, so these are the only path in; the whole
  // save, save_landing_page, is internal to create and clone and not exposed.
  // Past the admin guard, all-NULL arguments are refused with 22023 (create,
  // clone, structure: not a JSON array), `check_violation` (the version: no
  // title), `no_data_found` (removal, publish, unpublish: no such page) or
  // `null_value_not_allowed` (repoint) — errors, but not the forbidden one.
  create_landing_page: { permittedRoles: ["admin"] },
  clone_landing_page: { permittedRoles: ["admin"] },
  save_landing_page_structure: { permittedRoles: ["admin"] },
  save_landing_page_version: { permittedRoles: ["admin"] },
  remove_landing_page_version: { permittedRoles: ["admin"] },
  publish_landing_page: { permittedRoles: ["admin"] },
  unpublish_landing_page: { permittedRoles: ["admin"] },
  repoint_landing_images: { permittedRoles: ["admin"] },
  // The writers of spotlights — create, the whole save and delete — and the
  // image catalogue's replace for their pictures. Neither spotlight table
  // carries a write grant for `authenticated`, so these are the only path in.
  // Past the admin guard, all-NULL arguments are refused with
  // `null_value_not_allowed` (create and save: no switch; repoint) or
  // `no_data_found` (delete: no such spotlight) — errors, but not the
  // forbidden one.
  create_spotlight: { permittedRoles: ["admin"] },
  save_spotlight: { permittedRoles: ["admin"] },
  delete_spotlight: { permittedRoles: ["admin"] },
  repoint_spotlight_images: { permittedRoles: ["admin"] },
  // The writers of testimonials — create, the editor's whole save, and the
  // one-language write and removal. No testimonial table carries a write
  // grant, so these are the only path in, and nothing deletes a testimonial.
  // Past the admin guard, all-NULL arguments are refused with 22023 (create:
  // no version array), `check_violation` (the one-language write: no quote)
  // or `no_data_found` (the rest: no such testimonial) — errors, but not the
  // forbidden one.
  create_testimonial: { permittedRoles: ["admin"] },
  save_testimonial: { permittedRoles: ["admin"] },
  save_testimonial_version: { permittedRoles: ["admin"] },
  remove_testimonial_version: { permittedRoles: ["admin"] },
  // The writers of guides — create with the first file, the label, one
  // language's file and its removal. No guide table carries a write grant, so
  // these are the only path in, and nothing deletes a guide. Past the admin
  // guard, all-NULL arguments are refused with `check_violation` (no label, no
  // file name) or `no_data_found` (removal: no such guide) — errors, but not
  // the forbidden one.
  create_guide: { permittedRoles: ["admin"] },
  save_guide_label: { permittedRoles: ["admin"] },
  save_guide_file: { permittedRoles: ["admin"] },
  remove_guide_file: { permittedRoles: ["admin"] },
  // One OAuth client's public description out of Supabase Auth, which no Data
  // API role can read — how the Library editor names the AI app a save came
  // through. Past the admin guard, a NULL id finds no client: an empty answer.
  get_oauth_client: { permittedRoles: ["admin"] },
  promote_from_waitlist: { permittedRoles: ["admin"] },
  demote_to_waitlist: { permittedRoles: ["admin"] },
  set_gedu_certified: { permittedRoles: ["admin"] },
  // Recording that an educator presented a criminal record extract.
  // Same shape as the certification RPC beside it: past the admin guard, a NULL
  // target is nobody's account and the "is not a gedu" raise answers with P0001
  // rather than a second 42501 — so the positive half of the matrix is
  // assertable here with no fixture.
  set_gedu_criminal_record_check: { permittedRoles: ["admin"] },
  // Granting or revoking a gedu's qualification. The same shape again: past the
  // admin guard, a NULL target raises "is not a gedu" (P0001), not 42501.
  set_gedu_qualification: { permittedRoles: ["admin"] },
  // An admin turning one kind of notification on or off, on one channel, for
  // themselves. Past the admin guard, all-NULL arguments are refused with
  // `check_violation`.
  set_notification_preference: { permittedRoles: ["admin"] },
  // The admin comp-enroll and the two un-enrolls. Past the admin guard,
  // all-NULL arguments hit "no such product" / "no such seat" / "no such
  // waitlist entry" — an error, but not 42501.
  admin_enroll_participant: { permittedRoles: ["admin"] },
  admin_remove_seat: { permittedRoles: ["admin"] },
  admin_remove_waitlist_entry: { permittedRoles: ["admin"] },
  // The database half of the admin club switch. Past the admin guard,
  // an all-NULL call hits "no such seat" — an error, but not 42501 —
  // so the positive half of the matrix is assertable here with no fixture,
  // exactly as it is for the RPCs above.
  admin_switch_club: { permittedRoles: ["admin"] },
  // Its sibling for a seat with nothing to bill, the same shape: past the
  // admin guard an all-NULL call hits "no such seat".
  admin_move_seat: { permittedRoles: ["admin"] },
  // A booked date moved to another date of its product. Past the admin guard
  // an all-NULL call hits "no such seat".
  admin_move_dated_seat: { permittedRoles: ["admin"] },
  // A place in one date's line moved to another date's. Past the admin guard
  // an all-NULL call hits "no such waitlist entry".
  admin_move_waitlist_entry: { permittedRoles: ["admin"] },
  admin_add_to_waitlist: { permittedRoles: ["admin"] },
  // The sessions board of a product selling seats by session. Past the admin
  // guard a NULL product is an unknown one, refused with P0002.
  get_product_sessions_board: { permittedRoles: ["admin"] },

  // --- the admin half of session substitutions -----------------------------
  //
  // The office's four staffing actions. All four are assertable on BOTH halves
  // of the matrix with no fixture, which is unusual on this surface and worth
  // naming: each asks "does this row exist" before it asks anything about the
  // caller's reach, and a NULL id is nobody's row — so a permitted admin is
  // refused with P0002 or check_violation rather than with a second 42501.
  approve_session_substitution_offer: { permittedRoles: ["admin"] },
  set_session_substitution: { permittedRoles: ["admin"] },
  clear_session_substitution: { permittedRoles: ["admin"] },
  withdraw_session_substitution_request_as_admin: { permittedRoles: ["admin"] },
  // The Substitutions page's whole document. Assertable on both halves with no
  // fixture for the reason the other argument-less reads here are: it takes no
  // id, so a permitted admin gets a document — empty or not — rather than a
  // second refusal, and every other role is stopped by the guard.
  get_admin_substitution_requests: { permittedRoles: ["admin"] },
  // The admin gedu picker's coverage answer. A NULL product is an unknown one,
  // so a permitted admin gets an empty array back rather than an error.
  get_gedus_covering_product: { permittedRoles: ["admin"] },

  // --- session cancellation ------------------------------------------------
  //
  // An admin cancels a session and restores it. Both are assertable on both
  // halves with no fixture: past the admin guard, a NULL group or date is
  // refused with check_violation before anything is looked up, which is an
  // error but not the forbidden one.
  cancel_session: { permittedRoles: ["admin"] },
  restore_session: { permittedRoles: ["admin"] },

  // --- customer-gated ------------------------------------------------------
  // Phase 3's grant-plus-guard conversion. Past the role guard, a customer
  // reaches the engine with a NULL product id and is refused with
  // `no_data_found` — an error, but not the forbidden one, which is exactly what
  // the positive half of the matrix asserts.
  join_product_waitlist: { permittedRoles: ["customer"] },
  // The one self-service writer of a marketing consent. Role-gated
  // rather than self-scoping despite naming no subject — the same shape
  // `accept_gedu_contract` carries below, and the same reasoning: its first
  // statement IS a guard primitive, which is what check 1 reads, and the two
  // classifications are exclusive. The scoping property is real and is enforced
  // in the body rather than by this table (the row is keyed to auth.uid() and
  // there is no argument that could aim it at another family); the RLS scope
  // half is pinned by marketing-consents.test.ts.
  //
  // The role gate is the load-bearing half here and is why this is the right
  // classification of the two: a marketing consent belongs to the purchasing
  // customer, and a gamer, a gedu and an ADMIN are all refused — the admin
  // deliberately, because an admin who is also a parent toggles their consents
  // on that customer account rather than through this function. A self-scoping
  // classification would prove nothing about any of that.
  //
  // The positive half of the matrix IS assertable with no fixture: a customer
  // passes the guard and is then refused by the NULL consent type with
  // check_violation, which is not the forbidden error.
  set_marketing_consent: { permittedRoles: ["customer"] },
  // The one writer of a gamer photo consent. Role-gated for the same
  // reason its marketing twin above is — its first statement IS a guard
  // primitive, which is what check 1 reads — but the role gate carries MORE
  // weight here, not less, because this function does name its subject in an
  // argument: a parent has several children, so the child cannot come from
  // auth.uid(). The role half keeps out the gamer (a child may never grant
  // permission to photograph themselves), the gedu, and the admin; the target
  // half — a parent_gamer link from auth.uid() to the named child — is enforced
  // in the body and pinned by gamer-photo-consents.test.ts, which is where the
  // cross-family IDOR cases live.
  //
  // The positive half of the matrix IS assertable with no fixture: a customer
  // passes the guard and is then refused by the NULL-argument check with
  // check_violation, which is not the forbidden error.
  set_gamer_photo_consent: { permittedRoles: ["customer"] },

  // --- gedu-gated ----------------------------------------------------------
  get_my_assigned_products: { permittedRoles: ["gedu"] },
  // Accepting the gedu contract. Role-gated rather than self-scoping
  // despite naming no subject: its first statement is the gedu role guard, which
  // is what check 1 reads, and the two classifications are exclusive. The
  // scoping property is still real and is enforced elsewhere — the row is keyed
  // to auth.uid() inside the body, and there is no argument that could aim it.
  // The positive half of the matrix IS assertable with no fixture: a gedu passes
  // the guard and is then refused by the version whitelist (a NULL version
  // matches nothing), which is 23503 rather than 42501.
  accept_gedu_contract: { permittedRoles: ["gedu"] },
  get_gedu_assigned_product: {
    permittedRoles: ["gedu"],
    permittedAlsoForbiddenOnNullArgs:
      "past the role guard, a gedu with no assignment on the (NULL) product is " +
      "refused by a second 42501 — the ownership half of this RPC's gate. Its " +
      "positive path is covered by get-gedu-assigned-product.test.ts.",
  },
  // The trainee's twin of the above, and refused the same way past the guard:
  // a gedu with no trainee seat on the (NULL) product is the ownership 42501.
  get_trainee_assigned_product: {
    permittedRoles: ["gedu"],
    permittedAlsoForbiddenOnNullArgs:
      "past the role guard, a gedu with no trainee seat on the (NULL) product " +
      "is refused by a second 42501. Positive path: trainee-gedus.test.ts.",
  },

  // --- the session feed ----------------------------------------------------
  //
  // Every one of these opens with a role guard admitting a gedu — and, on the
  // ones annotated below, an admin as well — and then asks a SECOND question:
  // "do you teach this group / run anything at this building / does this child
  // sit on your roster", which a NULL argument can only answer no to. So the
  // positive half of the matrix is unassertable here for the same
  // reason it is on get_gedu_assigned_product, and for the same reason it is
  // not a hole: each names the file that drives its permitted path against a
  // real fixture.
  // Widened to admins, for the same reason the writers below are:
  // the admin product page's per-group GROUP DETAILS page renders the gedu
  // workspace's page body unchanged, so it has to be fed the same document. An
  // admin passes the role guard AND the assignment half outright — that half is
  // a statement about staff reach over one product and has never been one about
  // an admin. The negative half is untouched: a customer and a gamer are still
  // refused on the first statement, which is what keeps the gedu-only material
  // link and the three staff notes off every family surface.
  get_gedu_group_feed: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "past the role guard, a NULL group is a group no gedu teaches, so the " +
      "assignment half of the gate refuses one with a second 42501. An admin " +
      "passes that half and gets a null-shaped document back rather than a " +
      "refusal, so the annotation is carried for the gedu alone — it is per " +
      "function, not per role. Positive paths: gedu-session-feed.test.ts for " +
      "both roles.",
  },
  // The trainee's redacted twin of the feed, with the same two-part gate: an
  // admin passes both halves (to preview the trainee's view), and a gedu
  // passes the role half and then needs a trainee seat on the group.
  get_trainee_group_feed: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "past the role guard, a NULL group is a group no gedu trains on, so the " +
      "trainee-seat half of the gate refuses one with a second 42501. An admin " +
      "passes that half and gets a null-shaped document back. Positive paths: " +
      "trainee-gedus.test.ts for both roles.",
  },
  // The trainee's twin of get_group_staff_overlay for the voice room, gated
  // exactly as get_trainee_group_feed is.
  get_trainee_group_overlay: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "past the role guard, a NULL group is a group no gedu trains on, so the " +
      "trainee-seat half of the gate refuses one with a second 42501. An admin " +
      "passes that half and gets a null-shaped document back. Positive paths: " +
      "trainee-gedus.test.ts for both roles.",
  },
  // The one that CAN be asserted positively: it takes no id at all, only the
  // enforcement epoch, so a gedu with no assignments gets an empty list rather
  // than a refusal.
  get_my_gedu_assignment_summaries: { permittedRoles: ["gedu"] },
  // The caller's own month of invoicing, the gedu twin of the admin read.
  // Role-gated rather than self-scoping because its body is guard-first; past
  // the guard it is keyed to auth.uid() alone, and gedu-invoicing.test.ts
  // proves a gedu never reads another gedu's seats. A NULL month is refused by
  // the first-of-month check with `check_violation`, so the positive half is
  // assertable with no fixture.
  get_my_gedu_invoicing: { permittedRoles: ["gedu"] },
  // Links the caller's own profile to the Discord user a bot-minted token
  // names. Past the role guard it writes only the caller's own row. A NULL
  // token hashes to NULL and matches no pending token, so a permitted role is
  // refused with P0029 rather than a second 42501 and the positive half is
  // assertable with no fixture. discord-links.test.ts drives the real path.
  consume_discord_link_token: { permittedRoles: ["gedu", "admin"] },
  // Links the calling admin's own profile to the Slack user a token names.
  // Admin-only, and assertable on both halves for the same reason: a NULL
  // token matches no pending token, so an admin is refused with P0032 rather
  // than a second 42501. slack-link.test.ts drives the real path.
  consume_slack_link_token: { permittedRoles: ["admin"] },

  // --- the gedu half of session substitutions ------------------------------
  //
  // Four writes and two reads. The reads are the assertable ones, for the same
  // reason the summaries RPC above is. The pool takes no id, so a gedu with nothing to
  // substitute at gets an empty list rather than a refusal. An UNCERTIFIED gedu also
  // gets an empty list rather than a refusal, which is deliberate — certification
  // is one of the four refusals inside the may-substitute predicate the list filters
  // on, not a gate on the function.
  get_open_substitution_requests: { permittedRoles: ["gedu"] },
  // The caller's own live requests, which the absence picker disables its rows
  // by. Assertable for the same reason: it takes no argument at all, and past
  // the guard it is keyed to auth.uid() alone, so a gedu who has filed nothing
  // gets an empty list. discord-substitution.test.ts proves a gedu never reads
  // a colleague's request.
  get_my_live_substitution_requests: { permittedRoles: ["gedu"] },
  request_session_substitution: {
    permittedRoles: ["gedu"],
    permittedAlsoForbiddenOnNullArgs:
      "the authorization here IS the derivation: past the role guard a gedu must " +
      "be EXPECTED at the session, and nobody is expected at a NULL group on a " +
      "NULL date, so the second question answers with a second 42501. Positive " +
      "path: session-substitution.test.ts.",
  },
  withdraw_session_substitution_request: {
    permittedRoles: ["gedu"],
    permittedAlsoForbiddenOnNullArgs:
      "a NULL request id is no row, and a row that is not there is refused " +
      "exactly as somebody else's is — 42501 either way, deliberately, so this " +
      "cannot be used as an oracle for real request ids. Positive path: " +
      "session-substitution.test.ts.",
  },
  offer_session_substitution: {
    permittedRoles: ["gedu"],
    permittedAlsoForbiddenOnNullArgs:
      "the same no-such-row refusal as the withdraw above, and for the same " +
      "anti-oracle reason: a NULL request id answers 42501 rather than " +
      "distinguishing itself from a request the caller may not see. Positive " +
      "path: session-substitution.test.ts.",
  },
  decline_session_substitution: {
    permittedRoles: ["gedu"],
    permittedAlsoForbiddenOnNullArgs:
      "the same no-such-row refusal as the offer above, and for the same " +
      "anti-oracle reason: a NULL request id answers 42501 rather than " +
      "distinguishing itself from a request the caller may not see. Positive " +
      "path: session-substitution.test.ts.",
  },
  // The four writers below — and the site-notes writer further
  // down — admit an ADMIN beside the assigned gedu. The guard itself is one
  // call that asserts whichever of the two roles the caller holds, so the
  // negative half of the matrix is unchanged: a customer and a gamer are still
  // refused on the first statement. What an admin skips is only the SECOND
  // question each of these asks — "and do you teach this group / run something
  // at this building" — and nothing else about them.
  set_group_session_notes: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "for a gedu, the assignment half of the gate refuses a NULL group with a " +
      "second 42501; an admin passes that half and is then refused by the " +
      "writable-date check with check_violation, which is not 42501 but is not " +
      "assertable through this annotation either, since it is per function " +
      "rather than per role. Positive paths: gedu-session-feed.test.ts for the " +
      "gedu, admin-product-sessions.test.ts for the admin.",
  },
  record_attendance: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "refused twice over on NULL arguments, for BOTH permitted roles — a gedu " +
      "teaches no NULL group, and no NULL child is on any group's roster, which " +
      "is the target check an admin is deliberately still bound by. Positive " +
      "paths: gedu-session-feed.test.ts for the gedu, " +
      "admin-product-sessions.test.ts for the admin.",
  },
  // The send's claim. Same two-part gate as the notes writer above, and
  // the claim is the send's authorization in its own right: succeeding is what
  // lets the route go on to resolve parents' addresses with the service role.
  claim_group_session_report_email: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "for a gedu, the assignment half of the gate refuses a NULL group with a " +
      "second 42501 before the body ever looks for a session to claim; an admin " +
      "passes that half and is refused by P0021, there being no session to send. " +
      "Positive paths: gedu-session-feed.test.ts for the gedu, " +
      "admin-product-sessions.test.ts for the admin.",
  },
  // The session-photo pair. The same two-part gate as every writer
  // above — an admin or a gedu on the first statement, then "and do you teach
  // this group" — and the widening is the point: ANY gedu assigned to the group
  // may attach or remove a photo, matching how the report itself is edited.
  // There is no per-photo ownership, and `created_by` is safeguarding audit that
  // gates nothing.
  add_group_session_image: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "for a gedu, the assignment half of the gate refuses a NULL group with a " +
      "second 42501; an admin passes that half and is then refused by the " +
      "cap-sanity check, a NULL cap being outside the 1..24 a caller may ask " +
      "for, which is check_violation rather than 42501 — but the annotation is " +
      "per function rather than per role, so the positive half is unassertable " +
      "here either way. Positive paths, for both roles: session-images.test.ts.",
  },
  // Keyed on the image id alone, because a per-thumbnail remove control has
  // nothing else. The group is resolved from the image's own session row, and
  // that resolution IS the second half of the gate — which is also why a photo
  // id belonging to another group and one belonging to nothing are refused
  // identically, so the function cannot be used as an oracle for real ids.
  delete_group_session_image: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "refused twice over on NULL arguments, for BOTH permitted roles — a NULL " +
      "image id resolves to no group at all, and the no-such-row arm answers " +
      "42501 deliberately rather than distinguishing itself from someone " +
      "else's row. Positive paths, for both roles: session-images.test.ts.",
  },
  // The check-only half of removal. It mutates nothing and answers one
  // question — may this caller remove this photo? — and it exists because the
  // route deletes the storage OBJECT before the row, on the service-role client:
  // an admin client must never act for a caller whose authorization has not been
  // proved, and object-first is what makes a failed removal visible and
  // retryable. Role-gated like the pair above rather than self-scoping: its
  // first statement is the same guard primitive, and the group half of the gate
  // is resolved from the photo's own session row, not from auth.uid() alone.
  assert_can_delete_session_image: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "byte for byte the delete RPC's gate above, so it is refused the same way " +
      "on NULL arguments and for BOTH permitted roles — a NULL image id " +
      "resolves to no group, and the no-such-row arm answers 42501 rather than " +
      "distinguishing itself from someone else's row, which is what keeps it " +
      "from being an oracle for real photo ids. Positive paths, for both " +
      "roles: session-images.test.ts.",
  },
  set_group_notes: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "the assignment half of the gate refuses a gedu's NULL group with a " +
      "second 42501. An admin passes it and updates zero rows, so the " +
      "annotation is carried for the gedu alone — it is per function, not per " +
      "role. Positive paths: gedu-session-feed.test.ts for the gedu, " +
      "admin-product-sessions.test.ts for the admin.",
  },
  set_site_notes: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "a gedu runs no product at a NULL location, so the site half of the gate " +
      "refuses them with a second 42501. An admin passes it and is refused by " +
      "the NOT NULL primary key of site_details instead, which is a different " +
      "error rather than a forbidden one. Positive paths: " +
      "gedu-session-feed.test.ts for the gedu, admin-product-sessions.test.ts " +
      "for the admin.",
  },
  // The two game-username writers, widened to admins for the reason the rest
  // are: the admin group details page renders the gedu workspace's roster body
  // unchanged, and that roster carries an inline username editor. A surface
  // that draws the control
  // has to serve it. The widening grants an admin nothing new — the same edit is
  // already theirs on /admin/users/[id], on any user and with no group involved
  // — so what moved is which surface the action is reachable from, not who may
  // take it.
  set_group_member_minecraft: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "no NULL child participates in a group the caller teaches, so for a gedu " +
      "the group half of the gate refuses with a second 42501. An admin passes " +
      "that half and is refused by the target-role check instead — no NULL " +
      "profile is a gamer — which is 23514 rather than a forbidden one, so the " +
      "annotation is carried for the gedu alone; it is per function, not per " +
      "role. Positive paths: gedu-session-feed.test.ts for both roles.",
  },
  // The Roblox twin. Same guard, same scope check, same target role
  // check — and therefore the same reason its permitted half cannot be asserted
  // on NULL arguments. Widened in the same change as its twin, deliberately:
  // one roster editor serves both platforms, so widening one alone would ship a
  // control that saves on a Minecraft group and refuses on a Roblox one.
  set_group_member_roblox: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "no NULL child participates in a group the caller teaches, so for a gedu " +
      "the group half of the gate refuses with a second 42501. An admin passes " +
      "that half and is refused by the target-role check instead, which is " +
      "23514. Positive paths: gedu-session-feed.test.ts for both roles.",
  },

  // --- the member flair ----------------------------------------------------
  //
  // The two staff-only marks a gedu meets before a session starts: the
  // newcomer badge's join stamp and the per-(group, member) note. Both admit an
  // ADMIN beside any gedu assigned to ANY group of the group's product, with
  // full read/write parity between the two — a substitute standing in for
  // another group is exactly the person who needs the note. So the negative
  // half of the matrix is the interesting one here: a customer and a gamer are
  // refused on the first statement, which is what makes the flair gated by data
  // access rather than by a viewer prop a refactor could drop.
  get_group_staff_overlay: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "a NULL group is a group no gedu teaches, so the ownership half of the " +
      "gate refuses one with a second 42501. An admin passes that half and gets " +
      "a null-shaped document back rather than a refusal, so the annotation is " +
      "carried for the gedu alone — it is per function, not per role. Positive " +
      "path, for both roles: member-flair.test.ts.",
  },
  set_gamer_group_note: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "refused twice over on NULL arguments, for BOTH permitted roles — no " +
      "gedu teaches the product of a NULL group, and no NULL participant sits " +
      "in a NULL group, which is the target check an admin is deliberately " +
      "still bound by. That target check is also what stands in for a " +
      "write-IDOR loop entry, the notes table carrying no write grant for any " +
      "client role. Positive path, for both roles: member-flair.test.ts.",
  },
  // The note's structural twin: the list of things a member made during
  // this group's run, replaced whole. Same two roles, same two guards, same
  // reason for both — a substitute standing in for another group is exactly the
  // person who needs to record what a child finished today. The one thing that
  // differs is downstream and changes nothing here: this list IS family-visible
  // (the member's own family reads it on their product page), which is a
  // property of which documents emit it, not of who may write it.
  set_gamer_group_creations: {
    permittedRoles: ["gedu", "admin"],
    permittedAlsoForbiddenOnNullArgs:
      "refused twice over on NULL arguments, for BOTH permitted roles, exactly " +
      "as the note write above is — no gedu teaches the product of a NULL " +
      "group, and no NULL participant sits in a NULL group, which is the " +
      "target check an admin is deliberately still bound by. (A NULL " +
      "p_creations is coalesced to an empty list and reaches neither guard, so " +
      "it is the guards and nothing else answering.) That target check is also " +
      "what stands in for a write-IDOR loop entry, gamer_group_creations " +
      "carrying no write grant for any client role. Positive path, for both " +
      "roles: gamer-creations.test.ts.",
  },

  // --- team profiles ---------------------------------------------------------
  //
  // The one writer of a team profile's content and checkbox. The role half
  // admits the two roles that have a profile; the target half — their own, or
  // any admin's or Gedu's for an admin — is can_edit_team_profile, pinned with
  // the checkbox and completeness rules by team-profiles.test.ts. Assertable on
  // both halves with no fixture: past the guard, a NULL person is refused with
  // null_value_not_allowed (22004) before the target half is asked, for either
  // role.
  save_team_profile: { permittedRoles: ["gedu", "admin"] },
  // An admin making an admin's or a Gedu's profile public, or hiding it — their
  // own included. Past the admin
  // guard, a NULL decision is refused with null_value_not_allowed (22004) — an
  // error, but not the forbidden one. Both actions: team-profiles.test.ts.
  set_team_profile_approval: { permittedRoles: ["admin"] },

  // --- the guard primitives themselves -------------------------------------
  // Exposed to `authenticated` because create_product is SECURITY INVOKER, so
  // its guard runs as the caller (update_product is SECURITY DEFINER and does
  // not need the grant, but its sibling does). They are role-gated by
  // definition, so the matrix covers them like any other.
  assert_admin: { permittedRoles: ["admin"] },
  // No role passes: the all-NULL convention hands it a NULL role name, which it
  // refuses outright rather than letting the comparison swallow it. That refusal
  // is the whole point of the NULL branch, so pinning it here is not a
  // technicality — it is the check.
  assert_role: { permittedRoles: [] },
};

// ---------------------------------------------------------------------------
// Classification 2 of 2 — self-scoping helpers (check 5's allowlist)
// ---------------------------------------------------------------------------

/**
 * Functions with no role gate *by design*: every read and write is keyed to
 * `auth.uid()`, so an authenticated caller getting an answer about themselves is
 * the intent. Their failure mode is not "wrong role got in" but *scope leakage* —
 * returning someone else's row — which no static check can see. So each entry
 * names the test that proves the scoping, and check 5 verifies that test exists
 * and mentions the function. An entry with no scope test is vetted by nothing;
 * allowlist growth is this design's failure mode.
 */
const SELF_SCOPING: Record<string, { scopeTest: string; why: string }> = {
  get_user_role: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "returns the caller's own role, read from their own profiles row",
  },
  is_admin: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "boolean about the caller; the named admin predicate for RLS policies",
  },
  is_parent_of: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "answers only 'am I the parent of X', bounded to the caller's uid",
  },
  can_read_product: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "read predicate behind the product policies; anon-reachable on purpose, and it answers TRUE for any product that exists and false only for an id no product has. Every product stays readable by direct link forever (owner decision 2026-09-15), because a parent following an old link should land on the product's page and read that it has ended rather than meet a not-found. That makes it self-scoping by the widest reading the category admits — the same one search_locations and the fold primitives sit on: it names no user, reads no uid, takes no argument that could be aimed at somebody else, and answers every caller identically. There is no scope to leak because there is no per-caller answer, and the scope test is what proves that rather than assumes it: an anonymous caller and a privileged one are asked the same ids and get the same answers. It stays a function rather than a USING (true) in each of the seven policies that call it — products plus its six satellite tables — so a future tightening is one edit; the arms it used to carry (admin, a party to an active or waitlisted participation, an assigned gedu, and the term test that bounded the public one) are removed rather than dormant, because with existence answering true none of them could decide anything. is_visible is not tested here either and never was — that column decides LISTING on the browse pages, which is a query filter, not a read rule",
  },
  holds_place_on_product: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "answers only 'do I pay for or hold a seat holding its place on X, started or still to start', bounded to the caller's uid; consumed by the customer-side assignment policy",
  },
  holds_place_in_group: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "the group-level sibling of the above — a seat holding a place in the group now, started or still to start (group_members_now); consumed by the customer- and gamer-side group policies",
  },
  is_placed_in_planned_session_window: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "answers only 'was I placed in this group during the planned session window opening at this instant', bounded to the caller's uid as the seat's occupant; the session_feedback policies' gate",
  },
  // A seat's two computed fields and the predicates they delegate to. None of
  // the four reads a table: the fields decide from the seat row PostgREST hands
  // them, which the caller's own RLS on `seats` already let through, and the
  // predicates from the instants they are handed and the database's clock.
  // They are exposed so every TypeScript read takes whether a seat is live, or
  // holds its place, from the database rather than from its own clock.
  is_live: {
    scopeTest: "tests/db/seat-answers.test.ts",
    why: "SECURITY INVOKER computed field on `seats`, read as a column beside the row's own: it decides from the row it is handed and reads nothing, so it can say nothing about a seat the caller's own RLS did not already show them. The scope test reads it as one parent and shows another family's seat never comes back",
  },
  is_held: {
    scopeTest: "tests/db/seat-answers.test.ts",
    why: "the is_held_seat sibling of is_live, by the same reading: a computed field deciding from the row the caller's own RLS handed it, reading nothing",
  },
  // The third computed field, which does read a table: the seat's pauses,
  // an admin's alone. Keyed to is_admin() rather than guarded: a computed
  // field that raised would fail every non-admin select naming it, so a
  // non-admin is answered NULL — not theirs to ask — never false.
  pause_state: {
    scopeTest: "tests/db/seat-pauses.test.ts",
    why: "a computed field on `seats`, read beside rows the caller's own RLS hands it. SECURITY DEFINER because seat_pauses is an admin's read alone, so it is keyed to is_admin() itself: an admin is answered the pause of the seat of the row it is handed — {paused, overdue, first_session_back_at} (is_seat_paused, is_seat_pause_overdue, seat_first_session_back_at) — and every other caller NULL, so a non-admin read can neither learn of a pause nor mistake the answer for not paused. It reads no uid beyond is_admin(). The scope test reads it as an admin, paused and not, and as the seat's parent, its gamer, a gedu and another family, who all read NULL",
  },
  seat_offer_deadline: {
    scopeTest: "tests/db/seat-offer.test.ts",
    why: "SECURITY INVOKER computed field on `waitlist_entries`, read as a column beside the row's own: it decides from the row the caller's RLS already handed it and from catalogue facts every caller, anon included, reads alike (products, schedule_slots and holiday breaks, through planned_session_dates), so it can say nothing about an entry the caller could not already see. The scope test reads it as one parent and shows another family's entry never comes back",
  },
  // A waitlist entry's computed field and the predicate it delegates to, the
  // twins of a seat's is_held and is_held_seat.
  is_open: {
    scopeTest: "tests/db/trial-waitlist.test.ts",
    why: "SECURITY INVOKER computed field on `waitlist_entries`, read as a column beside the row's own: it decides from the row the caller's RLS already handed it, from the plan every caller, anon included, reads alike (planned_session_dates), and from whether its group has the date cancelled (product_session_is_cancelled), so it can say nothing about an entry the caller could not already see. The scope test reads it as one parent and shows another family's entry never comes back",
  },
  waitlist_entry_is_open: {
    scopeTest: "tests/db/trial-waitlist.test.ts",
    why: "pure predicate over the product and date it is handed, the plan every caller reads alike, whether its group has the date cancelled and the clock; it reads no entry, names no user and reads no uid. Reachable because the is_open computed field runs as its caller and asks it",
  },
  product_session_is_cancelled: {
    scopeTest: "tests/db/trial-waitlist.test.ts",
    why: "one boolean about a product's date — whether its group has its session cancelled — over the staff-only cancellations, which is why it is SECURITY DEFINER; get_session_seat_counts already hands anon the same flag as `cancelled`. It returns nothing of who cancelled or why, names no user and reads no uid; its arguments only pick a product and a date. Reachable because the is_open computed field runs as its caller and asks it. The scope test proves a parent and an admin read the same answer",
  },
  was_seated_at_a_session: {
    scopeTest: "tests/db/enrollment-seated-at-a-session.test.ts",
    why: "a computed field on `enrollments`, read only beside rows the caller's own RLS hands it. SECURITY DEFINER because the register rule, the stored sessions and the cancellations it asks are not the caller's to read, so it is keyed to auth.uid() itself: it answers about an enrollment only while the caller holds or pays for a seat of it, and false about any other. It hands back one boolean and nothing of the sessions, the group or anybody else on the register. The scope test reads it as the seat's child, as the paying parent and as another family's parent",
  },
  fallback_ordinal: {
    scopeTest: "tests/db/group-fallback-ordinal.test.ts",
    why: "a computed field on `product_groups`, read only beside rows the caller's own RLS hands it. SECURITY DEFINER because it counts the group's sibling groups, which a family cannot read; it hands back one number, the group's place among them, and nothing of the siblings. It reads the stored group by the id of the row it is handed and trusts none of that row's other fields, and it names nobody, so its answer is the same for every caller who holds the group — the widest reading of self-scoping, as can_read_product. The scope test reads it as an admin, as the seated child, as the paying parent, who sees one group of several and still gets its true place, and as another family's parent, who gets no row",
  },
  is_live_seat: {
    scopeTest: "tests/db/seat-answers.test.ts",
    why: "pure predicate over the two instants it is handed and now(), reading no table; reachable because the is_live computed field runs as its caller and asks it",
  },
  is_held_seat: {
    scopeTest: "tests/db/seat-answers.test.ts",
    why: "pure predicate over the instant it is handed and now(), reading no table; reachable because the is_held computed field runs as its caller and asks it",
  },
  get_my_gamers: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "the caller's own linked gamers",
  },
  get_my_parents: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "the caller's own linked parents",
  },
  is_voice_group_member: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "boolean about the caller's own membership of a voice group",
  },
  is_voice_group_moderator: {
    scopeTest: "tests/db/exposed-function-scope.test.ts",
    why: "boolean about the caller's own moderator standing in a voice group",
  },
  // The one substitution predicate of the four that is exposed, and it is here
  // for the reason gedu_teaches_gamer below is: the gedus_read_assigned_groups
  // policy on product_groups calls it, and an RLS policy is evaluated as the
  // querying role, so a policy cannot call a private helper. The plan had this
  // inlined as an EXISTS to keep the predicate internal; inlining is what
  // actually costs more, because a policy expression reads the table AS THE
  // CALLER and would have needed both a SELECT grant and a read policy on
  // session_substitution_requests. The three sibling policies on the same table already
  // compose a granted SECURITY DEFINER predicate for this exact reason. The two
  // new substitution TABLES still grant `authenticated` nothing at all.
  gedu_substitutes_group: {
    scopeTest: "tests/db/session-substitution.test.ts",
    why: "boolean about the CALLER — do I hold a temporary seat on this group: a live substitution, or an ended assignment still in its window. An ended assignment counts while some session I was expected at inside my ended period on the group, uncancelled, is short of the same window END below, and never while I hold a current period on the group. A live substitution is a `substituted` request whose holder is still certified and whose access window is open on BOTH bounds: open from 48 hours before the substituted session's own start (product-local midnight of that date where the schedule no longer projects it, which opens earlier than any real session that day would rather than opening on the spot), and closed 24 hours after that session's report is mailed or 15 product-local days after the date if it never is. A substitution approved further out than 48 hours is therefore visible to its holder on My SOG and reaches nothing. No argument can name a different asker: the substitute_id comparison is against auth.uid() inside the body, and the ended arm is asked about auth.uid() too, so a gedu handed another gedu's group id learns only about their own standing on it. Total: an unknown group id is false, never NULL, so the USING clause it feeds is never handed a three-valued answer. The scope test asks the same group of a substituting gedu, a non-substituting gedu and the absent gedu and requires three different answers, and walks both of the window's edges so the boolean is shown FLIPPING at each rather than merely being true once",
  },
  gedu_teaches_gamer: {
    scopeTest: "tests/db/gamer-photo-consents.test.ts",
    why: "boolean about the CALLER — is this gamer on a roster I can open — and the predicate behind the gedu read policy on gamer_photo_consents. Exposed only because an RLS policy evaluates its USING clause as the querying role, so a policy cannot call a private helper. Deliberately composed from the roster's own two halves (gedu_teaches_group, plus group_members_now, the rule get_gedu_group_feed's roster applies) rather than computed afresh, so the set of children a gedu may see a photo answer for cannot drift away from the set already on their rosters. Total: an unknown gamer id is false, never NULL, so a USING clause is never handed a three-valued answer",
  },

  // --- chat ----------------------------------------------------------------
  //
  // Twelve entries, and every one of them is self-scoping for the same reason:
  // **chat authorization is a MEMBERSHIP question, not a role question.** A
  // gamer, a parent, a gedu and an admin are all legitimate callers of the same
  // RPC and which one you are decides nothing on its own — a seat-holder and an
  // assigned gedu are both admitted by `is_voice_group_member`, and the split
  // that matters (may I moderate?) is a second, narrower question the body asks
  // itself. So there is no role to annotate and no guard primitive that could
  // express one; every guard is keyed to `auth.uid()` through the two chat
  // predicates below, which is precisely what §3.4 admits as self-scoping.
  //
  // Two of these predicates additionally carry a TIME BOUND, and that is the
  // sharpest scope property on the surface: a family participant reads a
  // channel only around its own session window, while an admin and the
  // product's assigned gedus have no bound at all. It is not belt-and-braces —
  // postgres_changes respects RLS, so a subscriber reads these tables directly
  // and any member's own account can point PostgREST at them; without the bound
  // that path returns every past session's log, including chat from before that
  // member joined the group. The scope test pins both halves of it.
  is_chat_channel_member: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "boolean about the CALLER's own standing in one channel, and the predicate every chat policy and every chat RPC guard composes from. For a group_session channel it is the voice room's own membership predicate plus a time bound that applies to family participants alone. Total boolean — an unknown channel id is false, never NULL, so a consumer that is not a USING clause cannot be handed a three-valued answer",
  },
  is_chat_channel_moderator: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "boolean about the CALLER's own moderator standing in one channel — a positive allow-list (admin, or a gedu assigned to the product), never an exclusion, because a negative test would have handed moderation to parents the day parent seats shipped. Consumed by the lock-row read policy and by the hide/restore/lock guards",
  },
  ensure_chat_channel: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "materializes the current session window's channel for a group the CALLER may join, guarded on is_voice_group_member. The interesting scope property is what it does NOT take: both window instants are derived in the database from the product's plan and never accepted from the caller, because they feed the family read bound — a client-supplied value would let a member mint an arbitrary read window over the group's whole history. It also deliberately never calls ensure_group_session, so no chat action can manufacture a session row in the staff feeds",
  },
  get_chat_channel_roster: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "the accounts one channel can name — its group's active seat-holders, the product's assigned gedus, its group's trainees, and anyone who has a message in it — scoped on is_chat_channel_member. A deliberate hole in the `profiles` RLS that refuses cross-participant reads, and kept to the smallest shape that serves it: first name, role and is_trainee, nothing else about anybody. is_trainee is answered only to a caller who moderates the channel or is themselves a trainee of its group, and is false for everyone otherwise, so a gamer never learns which gedu is a trainee. Deterministically ordered by profile id, which is a contract rather than tidiness — mention resolution settles two accounts sharing a name by list position",
  },
  send_chat_message: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "writes one message AS the caller: sender_id comes from auth.uid() and no argument names a sender. Guards in order — channel membership, not locked (the one named refusal, P0024), a reply target that is a non-hidden message of the same channel, and every mention token naming somebody on that channel's roster. The character cap is the column's, measured on the display form, so this body deliberately does not re-measure it",
  },
  send_chat_image_message: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "the image row's creator, same guards and same auth.uid() sender as the text send. Called by the upload route on the uploader's own client — that guard IS the authorization, and the admin client is used for the storage write alone — with the dimensions the route's re-encode measured rather than any a client claimed",
  },
  mark_chat_image_stored: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "stamps image_stored_at on the caller's OWN image message once its object has landed — ownership is the whole guard (a missing row and somebody else's row refuse identically; a text message is refused as a class), and deliberately no membership, lock or hidden check: this completes a send send_chat_image_message already authorized, and none of those landing mid-upload may strand a legitimate picture as permanently blank. Idempotent and monotone — a standing stamp is returned, never moved. Directly callable harm is self-harm: marking your own never-uploaded image stored only blanks your own message",
  },
  edit_chat_message: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "rewrites the caller's OWN standing text message; a message somebody else sent, one that does not exist and one in a channel the caller may no longer read are refused identically, so it cannot be used as an oracle for message ids. Refuses under a lock with P0024, mirroring capabilities.ts, and revalidates mentions because an edit is a body write",
  },
  hide_chat_message: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "the soft delete. Scoped two ways at once and both are keyed to auth.uid(): the SENDER's own message (any sender, a locked one included — taking back a regretted message is the one write a lock leaves), or any message in a channel the caller MODERATES. Deliberately carries no mod-vs-mod test: per-person moderation acts are symmetric, so a moderator may remove a fellow gedu's or an admin's message, and the scope test pins that as a decision rather than an omission",
  },
  restore_chat_message: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "puts a removed message back, and only for a caller who moderates its channel — the one control a tombstone carries. A message that does not exist and one in a channel the caller does not moderate are refused identically",
  },
  toggle_chat_reaction: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "adds or takes back the CALLER's own reaction — the row's sender_id is auth.uid() and no argument names one, so nobody can react or un-react on somebody else's behalf. The denormalized channel_id is stamped from the MESSAGE row rather than the caller, which is what stops a reaction being filed under a channel its message is not in. Refuses under a lock: a reaction is a message with fewer characters",
  },
  set_chat_lock: {
    scopeTest: "tests/db/chat-rpcs.test.ts",
    why: "the asymmetric half of the moderation principle, and the one entry here whose scope has two halves worth naming. The ACTOR half is keyed to auth.uid() through is_chat_channel_moderator; the TARGET half refuses anybody whose role moderates — between colleagues a lock is not moderation but one member of staff silencing another in front of children they are both responsible for — and refuses anybody not on the channel's roster, so a moderator may lock people in this room rather than write lock rows about arbitrary accounts",
  },
  get_my_enrollment_subscription_states: {
    scopeTest: "tests/db/get-my-enrollment-subscription-states.test.ts",
    why: "billing-state signals for the live seats the caller pays for or holds: takes no argument, and every row is filtered on customer_id or participant_id = auth.uid()",
  },
  get_my_planned_sessions: {
    scopeTest: "tests/db/my-planned-sessions.test.ts",
    why: "takes no argument at all: the seats it answers for are the live seats whose customer_id or participant_id is auth.uid(), so a caller reads the planned sessions of their own enrollments and of nobody else's. SECURITY DEFINER only to fold in which dates the seat's group cancelled, and it carries that as a bare flag — never the reason, the stamp or the author, which stay admin-only. The scope test asks it as the seat's child, as the paying parent and as another family's parent, requires the third to see nothing of the first family's seats, and asks the reverse for the second family's own seat",
  },
  get_my_family_product_feed: {
    scopeTest: "tests/db/family-product-feed.test.ts",
    why: "the family club/camp/event page, keyed on ONE enrollment. Two roles reach the same document — the enrollment's participant, and any parent linked to them — so a role guard could only name both and would prove nothing; the real gate is the ownership predicate, which is keyed entirely to auth.uid(). That participant may be an adult holding a seat of their own, in which case the first arm of the same predicate matches directly and the parent-link fallback is never reached. A row that does not exist and a row belonging to another family are refused identically, so it cannot be used as an oracle for enrollment ids. The scope test is where the interesting half lives: a sibling in the SAME group is refused (the key is the enrollment, not the group), a parent of another family is refused, a child cannot read their own parent's seat in the group they share, and the document's attendance field carries one answer — the named participant's — rather than a roster map",
  },
  resolve_my_enrollment: {
    scopeTest: "tests/db/family-product-feed.test.ts",
    why: "turns an id from a family page's URL — an enrollment id, or the seat id an old link carries — into the enrollment, under get_my_family_product_feed's own ownership predicate keyed to auth.uid(): the participant or a parent linked to them. An id that is nothing and another family's are refused identically, so it is no oracle for ids; it returns only the enrollment id the caller could already read",
  },
  submit_my_help_request: {
    scopeTest: "tests/db/help-request.test.ts",
    why: "writes a help request for auth.uid(); no parameter names a user, and every role may ask for help",
  },
  request_my_verification_email: {
    scopeTest: "tests/db/verification-email-rate-limit.test.ts",
    why: "the rate-limit gate on the verification-email send, and the same shape as submit_my_help_request one table over: it takes no argument at all, so the row it writes and the rows it counts are alike keyed to auth.uid() and a caller can neither spend nor clear anyone else's hourly allowance. No role gate by design — every role with a real inbox may ask for the mail, and the route is what excludes gamers, because the reason to exclude them is that nobody reads their synthetic address rather than anything about authority",
  },
  request_gamer_verification_email: {
    scopeTest: "tests/db/verification-email-rate-limit.test.ts",
    why: "the same rate-limit gate one subject over: a PARENT asks for the verification mail on behalf of a named child, because a child in sign-in mode `email` cannot sign in until that address is verified and so cannot ask for themselves. It takes an argument that names a user, which is exactly why it is not the argument-free shape of its sibling — and what makes it self-scoping rather than role-gated is that the guard is is_parent_of, keyed to auth.uid(). No role primitive could stand in for that: the question is a RELATIONSHIP, and every customer is equally entitled to ask about their own children and equally refused about anyone else's, so a role annotation would say nothing. Another family's child and an id that does not exist are refused identically, so neither answer is an oracle. The rate-limit state is keyed on the GAMER rather than on the caller, which the scope test pins from both sides: a parent of two spends one child's allowance without touching the sibling's, and the prune reaches only the subject's own expired rows",
  },
  get_waitlist_position: {
    scopeTest: "tests/db/waitlist-admin.test.ts",
    why: "owner-authorized: returns NULL rather than a position for a row the caller neither purchased nor is the gamer on",
  },
  get_my_waitlist_positions: {
    scopeTest: "tests/db/waitlist-self-service.test.ts",
    why: "takes no argument at all: the set it answers with is defined by auth.uid() on the row's two owner columns, so rows ahead of the caller in a queue are counted but never returned",
  },
  cancel_my_enrollment: {
    scopeTest: "tests/db/cancel-my-enrollment.test.ts",
    why: "both reads carry customer_id = auth.uid(): the enrollment is found only through a seat of it the caller pays for, so another family's enrollment is answered not_found exactly like one that does not exist, and the seat it ends or reports a subscription for is the one of that enrollment the caller holds now; the feedback row it writes names the caller as given_by. A gamer is never a seat's customer, so a gamer is refused the same way",
  },
  leave_my_waitlist_spot: {
    scopeTest: "tests/db/waitlist-self-service.test.ts",
    why: "the only write here: both the lookup and the DELETE of the waitlist entry carry customer_id = auth.uid(), and an entry belonging to someone else is answered identically to one that does not exist",
  },
  set_my_pin: {
    scopeTest: "tests/db/parent-pin.test.ts",
    why: "writes the caller's own customer_profiles.pin_hash",
  },
  verify_my_pin: {
    scopeTest: "tests/db/parent-pin.test.ts",
    why: "compares against the caller's own pin_hash; never returns it",
  },
  pin_is_set: {
    scopeTest: "tests/db/parent-pin.test.ts",
    why: "boolean about the caller's own PIN",
  },
  search_locations: {
    scopeTest: "tests/db/location-search.test.ts",
    why: "SECURITY INVOKER over `locations` and `postal_codes` — two tables of public reference data whose policies grant every row to anon and authenticated alike, so the caller's own RLS decides every row it can see exactly as a direct select would. It cannot answer with anything a plain read of either table would not already return, and the scope test proves an anonymous caller and a privileged one get the identical answer. Self-scoping by the same reading as can_read_product: the scope is the caller's, not a uid the arguments could aim elsewhere. Its arguments — needle, levels, page size and an optional country — only ever NARROW that set; none of them names a user or widens what the caller's own RLS already permits",
  },
  location_lineage: {
    scopeTest: "tests/db/location-lineage.test.ts",
    why: "SECURITY INVOKER climb of `locations`, a table of public reference data whose policies grant every row to anon and authenticated alike, so it can answer with nothing a plain read of the table would not already return — a place's id and those of the places above it. It names no user and reads no uid; its one argument picks the place to climb from. Reachable because search_locations runs as its caller and climbs with it, and because the loop trigger an admin's write to locations fires climbs with it as that admin. The scope test proves an anonymous caller and the service role get the identical answer",
  },
  get_product_seat_counts: {
    scopeTest: "tests/db/product-seat-counts.test.ts",
    why: "the parent-facing seat counter: an aggregate over other families' seats and waitlist entries, which no caller may read, so it is SECURITY DEFINER and hands back two numbers per product and nothing about whose they are. It names no user and reads no uid; its argument only picks products. Public as the rollup it replaced was, and the scope test proves anon, a signed-in admin and the service role get identical answers",
  },
  get_session_seat_counts: {
    scopeTest: "tests/db/trial-bookings.test.ts",
    why: "the dates of a product selling seats by session a family may book, each with the seats held on it and whether it is cancelled: the plan anon already reads through planned_session_dates, plus an aggregate over other families' seats and a flag from the staff-only cancellations, which is why it is SECURITY DEFINER. It hands back the dates, instants, a count and a boolean per session, nothing about whose the seats are. It names no user and reads no uid; its arguments only pick a product and how many weeks past the booking horizon the list runs, a span planned_session_dates clamps. The scope test proves anon and an admin get identical rows",
  },
  sells_seats_by_session: {
    scopeTest: "tests/db/seat-shape.test.ts",
    why: "a pure function of its argument — whether a product type sells its seats by session — stated once in the database so every rule about the shape asks it and the app's mirror of the map can be held equal to it. It reads no table, names no user and reads no uid, so it answers every caller identically, which the scope test proves for anon and an admin",
  },
  trial_booking_horizon: {
    scopeTest: "tests/db/trial-bookings.test.ts",
    why: "a constant — how far ahead a family may book a trial session — stated once in the database so the family UI reads the same number create_booking refuses by. It reads no table, names no user and takes no argument, so it answers every caller identically, which the scope test proves for anon and an admin",
  },
  dated_booking_closes_at: {
    scopeTest: "tests/db/trial-bookings.test.ts",
    why: "public catalogue facts, identical for every caller: the instant booking a date of a product selling seats by session closes — the earlier of the plan's session on it ending and the date's product-local day ending. SECURITY INVOKER over `products` and planned_session_dates, which every caller, anon included, reads alike, so it can answer with nothing a plain read of them would not already return. It names no user and reads no uid; its arguments only pick a product and a date. The scope test proves anon and an admin read identical instants",
  },
  planned_session_dates: {
    scopeTest: "tests/db/planned-sessions.test.ts",
    why: "public catalogue facts over two anon-readable tables, identical for every caller. SECURITY INVOKER over `products` and `schedule_slots`, whose read policies admit every row to anon and authenticated alike, so it can answer with nothing a plain read of the two would not already return — it only expands a product's term and weekly slots into dated sessions. It names no user and reads no uid; its arguments only pick a product and narrow a date span, clamped to 3660 days. The scope test proves an anonymous caller and the service role get identical rows",
  },
  booking_closes_at: {
    scopeTest: "tests/db/booking-close.test.ts",
    why: "public catalogue facts, identical for every caller: the instant a product stops taking bookings, as a computed field on `products` read beside the row's own columns. SECURITY INVOKER: it decides from the row the caller's own RLS handed it, and asks planned_session_dates as its caller for the last session, over `products`, `schedule_slots` and the product's holiday breaks, which every caller reads alike. It names no user and reads no uid. The scope test proves an anonymous caller and the service role read identical values",
  },
  product_holiday_breaks: {
    scopeTest: "tests/db/holiday-calendars.test.ts",
    why: "public catalogue facts, identical for every caller: the breaks of the holiday calendars a product follows, which planned_session_dates subtracts from the plan. SECURITY INVOKER over `product_holiday_calendars` and `holiday_breaks`, whose read policies admit every followed calendar's breaks to anon and authenticated alike, so it can answer with nothing a plain read of the two would not already return — and it never reads a calendar's admin-only name or an unattached calendar's breaks, since it reaches breaks only through a product's link. It names no user and reads no uid; its arguments only pick a product and narrow a date span. The scope test proves an anonymous caller and an admin get identical rows",
  },
  holiday_breaks_document: {
    scopeTest: "tests/db/holiday-documents.test.ts",
    why: "public catalogue facts, identical for every caller: the `holiday_breaks` member the session documents carry, built from product_holiday_breaks, holiday_break_translations and planned_session_dates. SECURITY INVOKER, and every table behind it admits a followed calendar's breaks and their names to anon and authenticated alike, so it can answer with nothing a plain read of them would not already return — it reaches breaks only through a product's link, so never an unattached calendar's, and never reads a calendar's admin-only name. It names no user and reads no uid; its arguments only pick a product and narrow a date span. The scope test proves an anonymous caller and an admin get identical documents",
  },
  // The three fold primitives below are a third shape the category has to
  // admit, and the widest reading of it: they read *no table at all*. Each is a
  // pure function of its arguments — strip diacritics, return a constant
  // separator, join a row's searchable strings — holding no privilege and
  // exposing nothing a caller did not pass in. There is no scope to escape
  // because there is no data behind them.
  //
  // They are granted rather than hidden because both paths that reach them are
  // privilege-checked as the *caller*: `search_locations` is SECURITY INVOKER
  // and folds its needle with them, and `locations.search_blob` is a generated
  // column whose expression Postgres evaluates under the privileges of whoever
  // writes the row. Revoking them does not hide anything; it only makes search
  // fail with 42501 and blocks every admin write to `locations`.
  immutable_unaccent: {
    scopeTest: "tests/db/search-fold-agreement.test.ts",
    why: "pure text→text fold, reads nothing; reachable because search_locations is SECURITY INVOKER and folds the needle with it",
  },
  location_search_separator: {
    scopeTest: "tests/db/search-fold-agreement.test.ts",
    why: "returns one constant control character, reads nothing; reachable because search_locations builds its LIKE patterns from it",
  },
  location_search_blob: {
    scopeTest: "tests/db/search-fold-agreement.test.ts",
    why: "folds the strings it is handed into one delimited blob, reads nothing; reachable because the locations.search_blob generated column evaluates it under the writing role's privileges, so an admin creating a site needs it",
  },
  can_edit_team_profile: {
    scopeTest: "tests/db/team-profiles.test.ts",
    why: "the edit predicate the team photo upload route asks on the caller's own client before it stores, and the team-photos delete policy is evaluated with, so it has to be executable by the querying role. SECURITY INVOKER: it answers from the caller's own role and a profiles row the caller's RLS already shows them, so it says only what the caller could read for themselves — whether the named person is themselves, or an admin or a Gedu while the caller is an admin. The scope test asks it as a Gedu, an admin, a parent and a gamer about themselves and about each other",
  },
  // The public team page's three reads. Self-scoping by the widest reading the
  // category admits, the one can_read_product sits on: none names a user,
  // reads a uid, or answers one caller differently from another. What could
  // leak is which profiles and which columns, and the scope test pins both,
  // asked as anon and as every signed-in role.
  list_public_team_profiles: {
    scopeTest: "tests/db/team-profiles-public.test.ts",
    why: "SECURITY DEFINER over team_profiles, team_profile_translations and profiles, which anon holds no grant on and authenticated reads only its own row of (or everyone's as an admin). It crosses that boundary to hand back the public slice alone: approved profiles of people who are still an admin or a Gedu, narrowed to id, role, first name, an admin's last name and title (NULL for a Gedu), nickname, pick, spoken languages, a photo version token and the translations — no email, dates, certification or trainee standing, and never the photo's object path. It takes no argument and answers every caller identically, anon included, which the scope test proves alongside the columns and the order",
  },
  get_public_team_profile: {
    scopeTest: "tests/db/team-profiles-public.test.ts",
    why: "SECURITY INVOKER filter over list_public_team_profiles by one id, so it can answer with nothing the list would not: the id only narrows the public set, and an id that is not in it (not approved, not staff, no one) returns no row. Answers every caller identically, which the scope test proves for anon and every signed-in role",
  },
  // A live landing page's testimonials, by the same widest reading as the
  // team reads above: no user named, no uid read, one answer for all.
  list_landing_page_testimonials: {
    scopeTest: "tests/db/landing-testimonials.test.ts",
    why: "SECURITY DEFINER over testimonials, testimonial_translations and landing_page_publications, the first two of which anon holds no grant on and authenticated reads only as an admin. It crosses that boundary to hand back only what one live landing page's published copy places — the id and every version's locale, attribution and quote of each testimonial its testimonials sections name — never a testimonial placed only in an unpublished working copy, never an unplaced one, and never who created or saved one. It reads no uid and answers every caller identically, anon included, which the scope test proves along with the live-copy-only boundary and the exact keys",
  },
  // A live landing page's guides, by the same widest reading.
  list_landing_page_guides: {
    scopeTest: "tests/db/landing-guides.test.ts",
    why: "SECURITY DEFINER over guides, guide_files and landing_page_publications, the first two of which anon holds no grant on and authenticated reads only as an admin. It crosses that boundary to hand back only what one live landing page's published copy places, and of each guide only its id — never its files, their locales or sizes, a storage path, the label or who uploaded it, and never a guide placed only in an unpublished working copy. It reads no uid and answers every caller identically, anon included, which the scope test proves along with the live-copy-only boundary and the exact keys",
  },
  // The guide download route's read. Not anon's: the signed-out visitor's
  // missing download is this grant. It names no user and reads no uid, only
  // whether the caller is an admin, so its answer is the same for every
  // non-admin account and wider only for an admin, who reads the whole store
  // under RLS anyway.
  get_guide_download_files: {
    scopeTest: "tests/db/landing-guides.test.ts",
    why: "SECURITY DEFINER over guide_files and landing_page_publications, crossing the boundary that the guide store is admin-only to hand a signed-in reader the files — locale, storage path, file name and size — of one guide the published copy of some live landing page places, and nothing for a guide placed only in a working copy or placed nowhere. An admin is answered any guide's files, which the admin SELECT policies on guide_files already show them. It reads no uid beyond is_admin(), so every non-admin account is answered alike; the scope test proves a parent, a gedu and a gamer get a live guide's files and none of a draft's, an admin gets both, and anon is refused by the missing grant",
  },
  is_public_team_photo: {
    scopeTest: "tests/db/team-profiles-public.test.ts",
    why: "the predicate of the team-photos public read policy, which anon evaluates itself, so it has to be executable by anon. SECURITY DEFINER over the team tables anon cannot read, and answers only yes or no: whether a name is the current photo of a profile list_public_team_profiles shows. It reveals nothing the public list does not, and answers every caller identically; the scope test asks it about a public photo, a hidden profile's, a former staffer's and a stray object, and proves the policy it backs lets anon read the first alone",
  },
};

/**
 * Views `authenticated` may select from, and why each is self-scoping.
 *
 * The same classification as SELF_SCOPING, one object class over. A view has no
 * body to guard and no arguments to aim, so "role-gated" has no meaning for one —
 * the only question it can be asked is whether the caller's own RLS decides its
 * rows, which is `security_invoker` plus the policies on everything it selects
 * from. access-control.test.ts pins the flag; that is the *intention*. This
 * registry is what pins the *property*, because it forces every view to arrive
 * named to a test that shows two callers getting the answers their own policies
 * allow and nothing more.
 */
const SELF_SCOPING_VIEWS: Record<string, { scopeTest: string; why: string }> = {
  product_list_facets: {
    scopeTest: "tests/db/product-list-facets.test.ts",
    why: "security_invoker = true over `products`, `schedule_slots`, `gedu_group_assignments` and `locations`, so the caller's own RLS decides every count and every array exactly as a direct select of those four tables would. Every value is a correlated subquery or aggregate over rows the caller's policies already hand them — a product count, distinct weekdays, distinct languages, distinct assigned gedu ids, and the municipalities products sit in — so a row a policy filters out simply does not contribute. It takes no arguments and its rows are the product_type enum, so there is nothing to aim at another user. The one column a policy actually narrows is `gedu_ids`: a gedu reads only their own assignment rows and a parent only those on products their family takes part in, so neither learns which other educators staff a product; the scope test reads the same camp as an admin, a gedu and a parent and shows exactly that",
  },
  user_list_entries: {
    scopeTest: "tests/db/user-list-entries.test.ts",
    why: "security_invoker = true over `profiles`, `parent_gamer`, `gamer_profiles`, `gedu_profiles`, `minecraft_accounts` and `roblox_accounts`, so the caller's own RLS decides every row exactly as a direct select of those six tables would. It cannot answer with anything a plain read of them would not already return — every derived value is a correlated subquery over the same tables, so a row the caller's policies filter out contributes NULL or is simply absent from an array rather than leaking. It carries no arguments at all, so there is nothing for a caller to aim at another user: the needle, the role pill, the language chip and the keyset cursor are ordinary filters applied to whatever set RLS already handed them, and each of them only ever narrows it. Two of its own properties are worth stating because they are the ones an author could get wrong: `linked_gamers` is assembled from `parent_gamer` under the caller's policies, so a caller who cannot see a link gets an empty array rather than somebody else's children — and gets that child as a top-level row instead, which is the same set of people either way; and `family_search_blob` folds a child's strings into the parent's row, so the blob is only as wide as the family the caller can already read. It replaced `user_search_index`, and the scope test is where the interesting half lives: from the identical query, a customer reaches their own family row with their own child embedded and cannot reach another customer at all, and a second customer with no relationship to the child cannot find that family by the child's game handle",
  },
};

/**
 * Functions `anon` may execute.
 *
 * `can_read_product` is the product read policies' own predicate — those
 * policies are `TO anon, authenticated`, so anon evaluates it itself.
 * `search_locations` is reached by the public educator registration page before
 * any account exists; it is SECURITY INVOKER over two tables anon already holds
 * SELECT on for every row — `locations` and `postal_codes`, the latter for the
 * search's postal match arm — so it narrows that surface rather than widening
 * it. A changed signature is a new object with no privileges of its own, so
 * the grant has to be re-issued in full whenever one changes. The allowlist
 * keys on the name, so it covers whichever signature is live; the guarantee it
 * rests on is unchanged, because the optional country argument only narrows
 * the result.
 *
 * `immutable_unaccent`, `location_search_separator` and `location_lineage`
 * are here because `search_locations` calls them and runs as its caller —
 * granting the entry point alone yields 42501 on the first anonymous search.
 * The first two are pure functions over their arguments that read no table,
 * and the third reads only `locations`, which anon already reads in full, so
 * anon reaching them exposes nothing; `location_search_blob` is deliberately
 * *not* here, because only the write path needs it and anon never writes to
 * `locations`.
 *
 * The public team page's reads are here because the page is public:
 * `list_public_team_profiles` and `get_public_team_profile` return the
 * approved profiles narrowed to what the page shows, and `is_public_team_photo`
 * is the team-photos public read policy's predicate, which anon evaluates
 * itself when the public photo route reads with no session.
 *
 * `planned_session_dates` is the session plan a public product page shows: a
 * SECURITY INVOKER expansion of `products` and `schedule_slots`, which anon
 * already reads in full, so it narrows that surface rather than widening it.
 * It subtracts the product's holiday breaks, read through
 * `product_holiday_breaks` as its caller — so anon needs that one too, and it
 * returns only breaks anon may already select from the breaks table.
 * `holiday_breaks_document` is those breaks with their names and the plan rows
 * each withdrew, the shape every session document carries beside its plan,
 * built as its caller from the same anon-readable rows. `booking_closes_at` is
 * the shop's booking window, a computed field on `products` that a public
 * product page selects: it decides from the row anon already read, and asks
 * `planned_session_dates` as its caller for the product's last session, and
 * on a product selling seats by session `dated_booking_closes_at` for when
 * booking its last date closes — the same plan, cut at the end of the date's
 * day.
 *
 * `get_product_seat_counts` is the seat counter a public product page shows,
 * and `get_session_seat_counts` with `trial_booking_horizon` are the
 * bookable dates of a public trial page: counts and a cancelled flag per
 * date, never whose seats they are. `sells_seats_by_session` is the shape a
 * product type sells its seats in, a pure function of the type.
 *
 * `list_landing_page_testimonials` is a live landing page's quotes: the
 * testimonials its published copy places, their words alone, and never the
 * rest of the admin-only store. `list_landing_page_guides` is the same for a
 * live page's guides: only their ids, so a signed-out visitor sees the
 * section — never a file, whose read is not here.
 */
const ANON_ALLOWLIST = new Set([
  "can_read_product",
  "search_locations",
  "location_lineage",
  "planned_session_dates",
  "product_holiday_breaks",
  "get_product_seat_counts",
  "get_session_seat_counts",
  "trial_booking_horizon",
  "sells_seats_by_session",
  "holiday_breaks_document",
  "booking_closes_at",
  "dated_booking_closes_at",
  "immutable_unaccent",
  "location_search_separator",
  "list_public_team_profiles",
  "get_public_team_profile",
  "is_public_team_photo",
  "list_landing_page_testimonials",
  "list_landing_page_guides",
]);

/**
 * check 1 exempts `assert_role` from the guard-first rule: it *is* the guard.
 * Requiring the primitive to open by calling itself is circular. `assert_admin`
 * is deliberately not exempt — it delegates to `assert_role`, so it satisfies
 * the rule on its own merits and the check should keep saying so.
 */
const GUARD_PRIMITIVE_EXEMPT = new Set(["assert_role"]);

/**
 * Privilege-bearing columns: a column whose value decides what its own row's
 * owner is allowed to do, or that carries money / seats / enrollment state. No
 * UPDATE privilege may reach them, whether granted at table or column level —
 * a broad table grant must never quietly make a privilege column writable.
 */
const PRIVILEGE_COLUMN_DENYLIST: readonly (readonly [string, string])[] = [
  // The canonical one: writable `role` is self-promotion to admin.
  ["profiles", "role"],
  // Proof that an address reaches its owner. A marker its own subject can set
  // says only that they wanted it to say something, so the column is written
  // exclusively by the service-role verify route.
  ["profiles", "email_verified_at"],
  // Certification gates gedu group assignment and voice-room moderation; the
  // audit columns are stamped server-side by set_gedu_certified.
  ["gedu_profiles", "certified"],
  ["gedu_profiles", "certified_at"],
  ["gedu_profiles", "certified_by"],
  // The criminal record check gates nothing, but it is an admin's statement
  // about the person whose row it sits on — writable, it would let an educator
  // certify their own background check to whoever reads the queue. Its audit
  // pair is stamped server-side by set_gedu_criminal_record_check.
  ["gedu_profiles", "criminal_record_check_passed"],
  ["gedu_profiles", "criminal_record_check_at"],
  ["gedu_profiles", "criminal_record_check_by"],
  // Enrollment state — a writable period end, or a writable owner, is a free
  // seat; a writable placement is a seat in a group nobody put it in.
  ["enrollments", "participant_id"],
  ["seats", "started_at"],
  ["seats", "ended_at"],
  ["seats", "customer_id"],
  ["seats", "participant_id"],
  ["seat_placements", "group_id"],
  ["seat_placements", "ended_at"],
  // A writable pause is a child cut off from, or let back into, sessions.
  ["seat_pauses", "started_at"],
  ["seat_pauses", "resumes_at"],
  ["seat_pauses", "ended_at"],
  ["waitlist_entries", "waitlisted_at"],
  ["waitlist_entries", "customer_id"],
  // The Checkout Session that paid for the seat: writable, it would let one
  // family point a seat at another family's payment — and it is what the paid
  // confirmation page and the webhook's own replay check both key on.
  ["seats", "booking_id"],
  // Money.
  ["payments", "amount_cents"],
  ["family_subscriptions", "status"],
  ["family_subscriptions", "current_period_end"],
  ["family_subscriptions", "cancel_at"],
  // Not money, but a capability: the billing-portal route turns this id into a
  // Stripe session with saved cards and invoice history, so a writable column
  // would let a parent repoint their own row at another family's customer.
  ["family_subscriptions", "stripe_customer_id"],
  // The parent PIN hash.
  ["customer_profiles", "pin_hash"],
  // How a child reaches their own account. Writable, a gamer could hand
  // themselves a login — `username` or `email` mode is a credential the switch
  // gate does not stand in front of — and their parent could do it from the
  // browser without the PIN check the routes make. Written only by the API
  // routes on the service-role client.
  ["gamer_profiles", "sign_in"],
];

/**
 * The tables whose UPDATE surface is column-scoped rather than table-wide, and
 * exactly which columns each exposes.
 *
 * `profiles` is pinned to the safe profile fields a user may edit — identity and
 * presentation, nothing that decides what they may do. `locale` joined them in
 * Phase 3 when the locale route stopped writing through the service-role
 * client; `home_location_id` sits beside them, and it stays on the safe side of that
 * line — it is a reference to public, anon-readable seeded geography, it gates
 * nothing, and its FK is the only thing constraining what it may hold.
 *
 * `gamer_profiles` is column-scoped for the reason column scoping exists: the
 * table carries `sign_in`, which decides whether a child can sign in without
 * their parent at all. The columns left are the child's birth year and month and
 * their gender, which only the admin policy admits a row for.
 */
const COLUMN_SCOPED_UPDATE_TABLES: Record<string, readonly string[]> = {
  profiles: [
    "first_name",
    "last_name",
    "phone",
    "spoken_languages",
    "locale",
    "home_location_id",
  ],
  gamer_profiles: ["birth_year", "birth_month", "gender"],
};

// ---------------------------------------------------------------------------
// Catalog plumbing
// ---------------------------------------------------------------------------

const functionSurfaceRows = z.array(
  z.object({
    function_name: z.string(),
    function_language: z.string(),
    is_security_definer: z.boolean(),
    is_strict: z.boolean(),
    authenticated_access: z.boolean(),
    anon_access: z.boolean(),
    argument_names: z.array(z.string()),
    body: z.string(),
  })
);

type FunctionSurface = z.infer<typeof functionSurfaceRows>[number];

/**
 * `kind` is carried here even though the completeness checks below never branch
 * on it: `_list_views` returns both plain and materialized views, and a matview
 * is *more* in need of a classification than a view, not less. Whether the ban
 * on them holds is access-control.test.ts's question; if one ever slipped past
 * that check while holding a Data API grant, this registry would still demand a
 * scope test for it rather than let the relkind decide who has to answer.
 *
 * The enum rather than a string is for the same reason as there — the column is
 * a two-arm CASE with no ELSE, so an unrecognised relation class arrives NULL
 * and fails the parse instead of being read as an ordinary view.
 */
const viewSurfaceRows = z.array(
  z.object({
    view_name: z.string(),
    kind: z.enum(["view", "materialized view"]),
    security_invoker: z.boolean(),
    authenticated_select: z.boolean(),
    anon_select: z.boolean(),
  })
);

type ViewSurface = z.infer<typeof viewSurfaceRows>[number];

const columnGrantRows = z.array(
  z.object({
    table_name: z.string(),
    column_name: z.string(),
    privilege_type: z.string(),
  })
);

const tableGrantRows = z.array(
  z.object({ table_name: z.string(), privilege_type: z.string() })
);

/** Strips SQL comments so the first-statement scan can't be fooled by prose. */
function stripSqlComments(body: string): string {
  return body.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

/**
 * The first executable statement of a plpgsql body: everything between the
 * opening `BEGIN` (past any DECLARE section) and the first `;`.
 */
function firstStatementOf(body: string): string {
  const source = stripSqlComments(body);
  const begin = /\bBEGIN\b/i.exec(source);
  if (!begin) return "";

  const rest = source.slice(begin.index + begin[0].length);
  const terminator = rest.indexOf(";");
  return (terminator === -1 ? rest : rest.slice(0, terminator)).trim();
}

/**
 * The canonical guard call. Schema-qualified because every guarded function sets
 * an empty (or narrow) search_path, so an unqualified call would not resolve —
 * requiring the qualified form here keeps the one greppable shape §3.1 promises.
 */
const GUARD_CALL = /^PERFORM\s+public\.assert_(role|admin|self)\s*\(/i;

describe("authorization spine (§3.4)", () => {
  let admin: SupabaseClient<Database>;
  let surface: FunctionSurface[];
  let exposed: FunctionSurface[];
  let exposedViews: ViewSurface[];
  const tokens = new Map<Role, string>();
  let profilelessToken = "";

  /** The signed-in access token for a role, seeded in beforeAll. */
  function tokenFor(role: Role): string {
    const jwt = tokens.get(role);
    if (jwt === undefined) throw new Error(`no access token for ${role}`);
    return jwt;
  }

  beforeAll(async () => {
    admin = createAdminTestClient();

    const { data, error } = await admin.rpc(
      "_list_function_authorization_surface"
    );
    expect(error).toBeNull();
    surface = functionSurfaceRows.parse(data);
    exposed = surface.filter((fn) => fn.authenticated_access);

    const views = await admin.rpc("_list_views");
    expect(views.error).toBeNull();
    // `anon` counts as exposure just as it does for a function: a view either
    // Data API role can read is a view the caller's RLS has to be the only
    // thing standing between them and its rows.
    //
    // Both flags are measured per column by `_list_views`, which is what makes
    // this filter say what it means. `has_table_privilege` is false for a role
    // holding only `GRANT SELECT(col) ON v` — a grant PostgREST will happily
    // answer a read against — so measuring exposure that way would have let a
    // column-granted view arrive with no entry here and no scope test, which is
    // precisely the hole this registry exists to close.
    exposedViews = viewSurfaceRows
      .parse(views.data)
      .filter((view) => view.authenticated_select || view.anon_select);

    for (const role of ROLES) {
      tokens.set(
        role,
        await accessTokenFor(
          CREDENTIALS[role].email,
          CREDENTIALS[role].password
        )
      );
    }
    profilelessToken = await accessTokenFor(PROFILELESS.email, PROFILELESS.password);
  });

  // -------------------------------------------------------------------------
  // Check 1 — static conformance
  // -------------------------------------------------------------------------

  describe("check 1 — static conformance", () => {
    it("every plpgsql function exposed to authenticated guards first or is declared self-scoping", () => {
      const offenders = exposed
        .filter((fn) => fn.function_language === "plpgsql")
        .filter((fn) => !(fn.function_name in SELF_SCOPING))
        .filter((fn) => !GUARD_PRIMITIVE_EXEMPT.has(fn.function_name))
        .filter((fn) => !GUARD_CALL.test(firstStatementOf(fn.body)))
        .map((fn) => `${fn.function_name}: ${firstStatementOf(fn.body)}`);

      expect(
        offenders,
        "a role-gated function must open with a §3.1 guard primitive — " +
          "add `PERFORM public.assert_…();` as its first statement, or classify " +
          "it as self-scoping with a scope test"
      ).toEqual([]);
    });

    it("every sql-language function exposed to authenticated is classified self-scoping", () => {
      // `LANGUAGE sql` has no statement order, so "guard first" is meaningless
      // there. That is only safe while every such function is self-scoping — at
      // which point check 5's scope-test requirement is what vets it.
      const offenders = exposed
        .filter((fn) => fn.function_language === "sql")
        .filter((fn) => !(fn.function_name in SELF_SCOPING))
        .map((fn) => fn.function_name);

      expect(
        offenders,
        "a role-gated function cannot be LANGUAGE sql — it has no first " +
          "statement to guard with; rewrite it as plpgsql"
      ).toEqual([]);
    });

    it("no function is reachable by anon unless allowlisted", () => {
      const offenders = surface
        .filter((fn) => fn.anon_access)
        .map((fn) => fn.function_name)
        .filter((name) => !ANON_ALLOWLIST.has(name));

      expect(offenders).toEqual([]);
    });

    it("no exposed function is declared STRICT", () => {
      // A STRICT function returns NULL on NULL input *without running its body*,
      // so its guard never executes and check 2's all-NULL calls would silently
      // pass against an unguarded function.
      const offenders = surface
        .filter((fn) => fn.authenticated_access || fn.anon_access)
        .filter((fn) => fn.is_strict)
        .map((fn) => fn.function_name);

      expect(offenders).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Check 2 — behavioural role × RPC matrix
  // -------------------------------------------------------------------------

  describe("check 2 — role × RPC matrix", () => {
    /** All-NULL argument object, built from the catalog's parameter names. */
    function nullArgsFor(functionName: string): Record<string, null> {
      const fn = exposed.find((row) => row.function_name === functionName);
      if (!fn) throw new Error(`${functionName} is not exposed to authenticated`);
      return Object.fromEntries(fn.argument_names.map((name) => [name, null]));
    }

    const pairs = Object.entries(ROLE_GATED_RPCS).flatMap(([name, annotation]) =>
      ROLES.map((role) => ({ name, role, annotation }))
    );

    const refusals = pairs.filter(
      ({ role, annotation }) => !annotation.permittedRoles.includes(role)
    );
    const passes = pairs.filter(
      ({ role, annotation }) =>
        annotation.permittedRoles.includes(role) &&
        !annotation.permittedAlsoForbiddenOnNullArgs
    );

    it.each(refusals.map(({ name, role }) => [name, role] as const))(
      "%s refuses a %s",
      async (name, role) => {
        const result = await callRpcRaw(tokenFor(role), name, nullArgsFor(name));

        expect(
          result.code,
          `${name} let a ${role} past its guard (status ${result.status}, ${result.message})`
        ).toBe(FORBIDDEN);
      }
    );

    it.each(Object.keys(ROLE_GATED_RPCS))(
      "%s refuses a signed-in caller with no profile",
      async (name) => {
        const result = await callRpcRaw(profilelessToken, name, nullArgsFor(name));

        expect(
          result.code,
          `${name} let a caller with no profile past its guard (status ${result.status}, ${result.message})`
        ).toBe(FORBIDDEN);
      }
    );

    it.each(passes.map(({ name, role }) => [name, role] as const))(
      "%s admits a %s past the guard",
      async (name, role) => {
        // The negative half alone would pass vacuously if every role were
        // annotated as permitted. This asserts the other direction: the named
        // role is *not* refused — it gets through the guard and fails (or
        // succeeds) on the merits of its NULL arguments instead.
        const result = await callRpcRaw(tokenFor(role), name, nullArgsFor(name));

        expect(
          result.code,
          `${name} refused a ${role}, which its annotation names as permitted`
        ).not.toBe(FORBIDDEN);
      }
    );
  });

  // -------------------------------------------------------------------------
  // Check 4 — column-grant audit
  // -------------------------------------------------------------------------

  describe("check 4 — column-grant audit", () => {
    async function columnGrants(grantee: string) {
      const { data, error } = await admin.rpc("_list_column_grants", {
        p_grantee: grantee,
      });
      expect(error).toBeNull();
      return columnGrantRows.parse(data);
    }

    it("no privilege-bearing column is updatable by authenticated or anon", async () => {
      const denied = new Set(
        PRIVILEGE_COLUMN_DENYLIST.map(([table, column]) => `${table}.${column}`)
      );

      for (const grantee of ["authenticated", "anon"]) {
        const offenders = (await columnGrants(grantee))
          .filter((row) => row.privilege_type === "UPDATE")
          .map((row) => `${row.table_name}.${row.column_name}`)
          .filter((key) => denied.has(key));

        expect(offenders, `${grantee} can UPDATE a privilege column`).toEqual(
          []
        );
      }
    });

    it("column-level UPDATE outside a table-level grant is confined to the declared tables", async () => {
      // information_schema.column_privileges is the union of table-level and
      // column-level ACLs, so subtracting the tables that hold a table-wide
      // UPDATE grant (already pinned by access-control.test.ts) leaves exactly
      // the column-scoped ones — which must be the set declared above and
      // nothing else, because an undeclared one is a table whose privilege
      // columns nobody enumerated.
      const { data, error } = await admin.rpc("_list_table_grants", {
        p_grantee: "authenticated",
      });
      expect(error).toBeNull();

      const tableWideUpdate = new Set(
        tableGrantRows
          .parse(data)
          .filter((row) => row.privilege_type === "UPDATE")
          .map((row) => row.table_name)
      );

      const columnScoped = [
        ...new Set(
          (await columnGrants("authenticated"))
            .filter((row) => row.privilege_type === "UPDATE")
            .map((row) => row.table_name)
            .filter((table) => !tableWideUpdate.has(table))
        ),
      ].sort();

      expect(columnScoped).toEqual(
        Object.keys(COLUMN_SCOPED_UPDATE_TABLES).sort()
      );
    });

    it.each(Object.entries(COLUMN_SCOPED_UPDATE_TABLES))(
      "%s exposes exactly the safe columns for UPDATE",
      async (table, columns) => {
        const updatable = (await columnGrants("authenticated"))
          .filter(
            (row) => row.table_name === table && row.privilege_type === "UPDATE"
          )
          .map((row) => row.column_name)
          .sort();

        expect(updatable).toEqual([...columns].sort());
      }
    );

    it("anon holds no column-level write privilege anywhere", async () => {
      // The table-level sibling of this assertion lives in access-control.test
      // .ts; column privileges are invisible to it, which is the hole this
      // closes.
      const writes = (await columnGrants("anon")).filter(
        (row) => row.privilege_type !== "SELECT"
      );

      expect(writes).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Check 5 — completeness
  // -------------------------------------------------------------------------

  describe("check 5 — completeness", () => {
    it("every function exposed to authenticated is classified exactly once", () => {
      const unclassified = exposed
        .map((fn) => fn.function_name)
        .filter((name) => !(name in ROLE_GATED_RPCS) && !(name in SELF_SCOPING));

      expect(
        unclassified,
        "a newly exposed function must be annotated in ROLE_GATED_RPCS (with " +
          "its permitted roles) or in SELF_SCOPING (with a scope test)"
      ).toEqual([]);

      const both = Object.keys(ROLE_GATED_RPCS).filter(
        (name) => name in SELF_SCOPING
      );
      expect(both, "a function cannot be both role-gated and self-scoping").toEqual(
        []
      );
    });

    it("every classified function is actually exposed", () => {
      // The other direction: a stale annotation for a function that was dropped
      // or un-granted silently shrinks the matrix.
      const exposedNames = new Set(exposed.map((fn) => fn.function_name));
      const stale = [
        ...Object.keys(ROLE_GATED_RPCS),
        ...Object.keys(SELF_SCOPING),
      ].filter((name) => !exposedNames.has(name));

      expect(stale).toEqual([]);
    });

    it("every self-scoping entry names a scope test that exercises it", () => {
      const offenders: string[] = [];

      for (const [name, entry] of Object.entries(SELF_SCOPING)) {
        const file = join(process.cwd(), entry.scopeTest);
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is a repo-relative literal from the SELF_SCOPING table above, not input; reading it is the point of the check
        if (!existsSync(file)) {
          offenders.push(`${name}: ${entry.scopeTest} does not exist`);
          continue;
        }
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- same literal path, already proven to exist one line above
        if (!readFileSync(file, "utf8").includes(name)) {
          offenders.push(`${name}: ${entry.scopeTest} never mentions it`);
        }
      }

      expect(
        offenders,
        "a self-scoping function is vetted by its scope test and nothing else"
      ).toEqual([]);
    });

    // The same three questions asked of views. They are separate `it`s rather
    // than extra branches inside the function trio because the two surfaces come
    // from different catalogs and fail for different reasons — a view that lost
    // its grant and a function that was dropped want to be told apart in the
    // report, not summed.

    it("every view exposed to authenticated is classified", () => {
      const unclassified = exposedViews
        .map((view) => view.view_name)
        .filter((name) => !(name in SELF_SCOPING_VIEWS));

      expect(
        unclassified,
        "a newly exposed view must be added to SELF_SCOPING_VIEWS with a scope " +
          "test — `security_invoker` says the author meant the caller's RLS to " +
          "decide the rows, and only a test shows that it does"
      ).toEqual([]);
    });

    it("every classified view is actually exposed", () => {
      // The reverse direction, and it is not bookkeeping: a view that was
      // dropped or had its SELECT grant revoked leaves an entry behind that
      // reads as coverage while covering nothing, so the next view added under
      // that name inherits a vetting it never earned.
      const exposedNames = new Set(exposedViews.map((view) => view.view_name));
      const stale = Object.keys(SELF_SCOPING_VIEWS).filter(
        (name) => !exposedNames.has(name)
      );

      expect(
        stale,
        "a classified view is gone or no longer readable by anon/authenticated"
      ).toEqual([]);
    });

    it("every classified view names a scope test that exercises it", () => {
      const offenders: string[] = [];

      for (const [name, entry] of Object.entries(SELF_SCOPING_VIEWS)) {
        const file = join(process.cwd(), entry.scopeTest);
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is a repo-relative literal from the SELF_SCOPING_VIEWS table above, not input; reading it is the point of the check
        if (!existsSync(file)) {
          offenders.push(`${name}: ${entry.scopeTest} does not exist`);
          continue;
        }
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- same literal path, already proven to exist one line above
        if (!readFileSync(file, "utf8").includes(name)) {
          offenders.push(`${name}: ${entry.scopeTest} never mentions it`);
        }
      }

      expect(
        offenders,
        "a view is vetted by its scope test and nothing else"
      ).toEqual([]);
    });
  });
});
