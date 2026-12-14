import type {
  Profile,
  ParentGamer,
  CreateGamerInput,
  GamerProfile,
  GamerSignIn,
  GenderType,
  AppSupabaseClient,
} from "@/types";
import { isGamerProfile } from "@/types";
import { ApiError } from "@/lib/api/api-error";
import type { GamerBirthMonthYear } from "@/lib/gamer-birth";
import { readErrorMessage } from "@/lib/api/json-response";
import { chunkKeys } from "@/lib/supabase/paging";

/**
 * What a parent may change about one of their gamers, one field at a time.
 *
 * Named rather than inlined because the mutation hook and this method have to
 * agree on it exactly — they drifted once already, and a game platform added to
 * one but not the other is a field the UI can set and the request never carries.
 * A `null` game username unlinks that platform; an absent key leaves it alone.
 */
export interface GamerUpdate {
  firstName?: string;
  /**
   * A new password for the child. Accepted only while the account is (or is
   * becoming) in `username` mode — the route answers 400 otherwise, because a
   * password on a switch-only or email-mode account is a credential with
   * nothing to type it against.
   */
  password?: string;
  minecraftUsername?: string | null;
  robloxUsername?: string | null;
  /** Move the child to a different sign-in mode. Absent leaves the mode alone. */
  signIn?: GamerSignIn;
  /** A new username, which also becomes the account's synthetic address. */
  username?: string;
  /**
   * The real address a child is *entering* `email` mode with, which they then
   * have to verify. An account already in that mode does not take a new one
   * here — the route answers 400, because moving an account to another mailbox
   * is an admin's correction, made from the admin user page.
   */
  email?: string;
}

/**
 * What an admin corrects about a gamer in the personal-details dialog: their
 * first and last name, the year and month they were born and, optionally, their
 * gender.
 *
 * All of it is written together because it is edited together — the dialog
 * saves the whole set on one button, so there is no partial shape to express.
 * The names arrive already trimmed; `lastName` may be empty, which is what a
 * gamer who inherited no last name holds. `gender` is genuinely nullable: "not
 * specified" is an answer, and clearing it is a write of `null` rather than an
 * omission.
 */
export interface GamerProfileEdit {
  firstName: string;
  lastName: string;
  birth: GamerBirthMonthYear;
  gender: GenderType | null;
}

/** Both rows an admin's personal-details save wrote, as they now stand. */
export interface GamerProfileEditResult {
  gamerProfile: GamerProfile;
  account: Profile;
}

/**
 * What the route's child-added report needs from the caller: the id this
 * attempt's report goes out under, and the product whose sign-up panel the
 * child is being added from, when it is.
 */
export interface ChildAddedConversion {
  productId?: string;
  eventId: string;
}

export class GamerService {
  constructor(private supabase: AppSupabaseClient) {}

  async getLinkedGamers(parentId: string): Promise<Profile[]> {
    const { data, error } = await this.supabase
      .from("parent_gamer")
      .select(`
        gamer:profiles!parent_gamer_gamer_id_fkey!inner (*)
      `)
      .eq("parent_id", parentId);

    if (error) throw error;
    // `!inner` makes `gamer` a non-null Profile; the link FK only ever points
    // at gamer profiles, so `isGamerProfile` never drops a row — it just drops
    // the nullable embed type without a cast.
    return data.map((row) => row.gamer).filter(isGamerProfile);
  }

  async getLinkedParents(gamerId: string): Promise<Profile[]> {
    const { data, error } = await this.supabase
      .from("parent_gamer")
      .select(`
        parent:profiles!parent_gamer_parent_id_fkey!inner (*)
      `)
      .eq("gamer_id", gamerId);

    if (error) throw error;
    return data.map((row) => row.parent);
  }

  async getMyGamers(): Promise<Profile[]> {
    const { data, error } = await this.supabase.rpc("get_my_gamers");
    if (error) throw error;
    // Every row this RPC returns is a gamer, so the filter is a no-op that
    // drops the nullable type without a cast.
    return data.filter(isGamerProfile);
  }

  async getMyParents(): Promise<Profile[]> {
    const { data, error } = await this.supabase.rpc("get_my_parents");
    if (error) throw error;
    return data;
  }

  async isParentOf(gamerId: string): Promise<boolean> {
    const { data, error } = await this.supabase.rpc("is_parent_of", {
      gamer_uuid: gamerId,
    });
    if (error) return false;
    return data;
  }

  async getGamerProfile(gamerId: string): Promise<GamerProfile> {
    const { data, error } = await this.supabase
      .from("gamer_profiles")
      .select("*")
      .eq("user_id", gamerId)
      .single();

    if (error) throw error;
    return data as GamerProfile;
  }

  /**
   * The birth year and month of each named gamer, as
   * `{ user_id, birth_year, birth_month }` rows.
   *
   * For a surface that has to know how old several children are at once and
   * cannot ask per child: the shop's enrolment panel, which prints an age
   * beside every row in the picker and disables the rows outside the product's
   * age band. `get_my_gamers` returns `profiles` rows, and a birth is not
   * one of them — it lives on `gamer_profiles` — so this is the second read the
   * panel makes about the roster it is already holding.
   *
   * **Keyed, not walked**: the caller is holding the children it is about to
   * paint, so asking about every gamer on the platform to print an age beside a
   * few is a read whose cost grows with the table while the page it feeds does
   * not. One row per user means a chunk of N ids yields at most N rows — and
   * `KEY_LOOKUP_CHUNK_SIZE` is comfortably under `max_rows`, so a short page
   * means the id had no row — and an id with no row is simply absent from the
   * map the caller builds.
   *
   * A parent's own session is what authorizes this: `authenticated` holds
   * SELECT on `gamer_profiles` and `parents_read_linked_gamer_profiles` scopes
   * the rows to their own linked children, so asking about somebody else's
   * child returns nothing rather than being refused.
   */
  async getGamerBirths(
    userIds: readonly string[],
  ): Promise<Pick<GamerProfile, "user_id" | "birth_year" | "birth_month">[]> {
    if (userIds.length === 0) return [];

    const rows: Pick<GamerProfile, "user_id" | "birth_year" | "birth_month">[] =
      [];
    for (const batch of chunkKeys(userIds)) {
      const { data, error } = await this.supabase
        .from("gamer_profiles")
        .select("user_id,birth_year,birth_month")
        .in("user_id", batch);

      if (error) throw error;
      rows.push(...data);
    }
    return rows;
  }

  /**
   * An admin writing a gamer's name, birth year and month and gender, returning
   * both stored rows.
   *
   * **Through the injected client rather than an API route.** Nothing here
   * needs a server-side secret: `profiles` and `gamer_profiles` both carry an
   * admin policy over `is_admin()`, and `authenticated` holds UPDATE on the
   * name columns and on `gamer_profiles`, so the caller's own session is the
   * authorization — and adding a route would only put our own re-check of
   * `is_admin()` in front of the database's. The CHECKs still stand behind it:
   * the name shapes, which the dialog checks before it sends, and the one
   * refusing a future birth month, which the dialog's month select cannot
   * compose.
   *
   * **Not through `UsersService.updateProfile`**, whose name write also copies
   * the name into the *caller's* auth metadata: from an admin's session that
   * would stamp the gamer's name on the admin's own auth user. That metadata is
   * the Supabase dashboard's label and nothing in the app reads it, so the
   * gamer's own copy is left as it stands rather than routed through a server
   * for a label.
   *
   * Two writes, so not one transaction: a failure of the second leaves the
   * first landed, and the dialog's retry resends both, which rewrites the
   * landed one with the values it already holds.
   *
   * The updated rows are returned (rather than the caller re-reading them) so
   * the mutation can seed both caches with them: the dialog closes onto lines
   * reading the very rows that changed.
   */
  async updateGamerProfile(
    gamerId: string,
    edit: GamerProfileEdit,
  ): Promise<GamerProfileEditResult> {
    const { data: gamerProfile, error: gamerProfileError } = await this.supabase
      .from("gamer_profiles")
      .update({
        birth_year: edit.birth.year,
        birth_month: edit.birth.month,
        gender: edit.gender,
      })
      .eq("user_id", gamerId)
      .select("*")
      .single();

    if (gamerProfileError) throw gamerProfileError;

    const { data: account, error: accountError } = await this.supabase
      .from("profiles")
      .update({ first_name: edit.firstName, last_name: edit.lastName })
      .eq("id", gamerId)
      .select("*")
      .single();

    if (accountError) throw accountError;
    return { gamerProfile, account };
  }

  async createGamerAccount(
    _parentId: string,
    input: CreateGamerInput,
    conversion: ChildAddedConversion,
  ): Promise<{ gamerId: string }> {
    const response = await fetch("/api/gamers/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        firstName: input.firstName,
        birthYear: input.birth.year,
        birthMonth: input.birth.month,
        gender: input.gender,
        // Named one at a time rather than spread, so a field the route does not
        // take cannot arrive by accident. The credential trio is only ever the
        // one its mode calls for; the route re-checks that pairing anyway.
        signIn: input.signIn,
        username: input.username,
        email: input.email,
        password: input.password,
        // The parent's declaration about this child. Carried through like every
        // other field rather than hardcoded here, so the service never asserts
        // on the parent's behalf: the value has to arrive from a caller, and the
        // form that makes this call refuses to submit until the box is ticked.
        guardianAttested: input.guardianAttested,
        // For the route's child-added report, never about the child: the id
        // it goes out under, and the product whose sign-up panel the child is
        // being added from, when it is.
        productId: conversion.productId,
        eventId: conversion.eventId,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new ApiError(
        data.error || "Failed to create gamer account",
        response.status,
        data.code,
      );
    }

    return { gamerId: data.gamerId };
  }

  async updateGamer(
    gamerId: string,
    updates: GamerUpdate,
  ): Promise<Profile> {
    const response = await fetch(`/api/gamers/${gamerId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    });

    const data = await response.json();

    if (!response.ok) {
      // Carries the code through, so a form can tell "that username is taken"
      // from every other refusal and put the message on the right field.
      throw new ApiError(
        data.error || "Failed to update gamer",
        response.status,
        data.code,
      );
    }

    return data.gamer;
  }

  /**
   * Ask us to re-send the verification mail to one of this parent's children.
   *
   * A child in `email` mode cannot ask for themselves — they have no password
   * until the address is verified — so the request is the parent's, about a
   * named child. The send is the outcome here rather than a follow-on, so a
   * failure is surfaced rather than swallowed.
   */
  async sendGamerVerificationEmail(gamerId: string): Promise<void> {
    const response = await fetch(`/api/gamers/${gamerId}/verification/send`, {
      method: "POST",
    });
    if (!response.ok) {
      throw new ApiError(
        await readErrorMessage(response, "Failed to send the verification email"),
        response.status,
        undefined,
      );
    }
  }

  async getParentGamerLinks(parentId: string): Promise<ParentGamer[]> {
    const { data, error } = await this.supabase
      .from("parent_gamer")
      .select("*")
      .eq("parent_id", parentId);

    if (error) throw error;
    return data;
  }
}
