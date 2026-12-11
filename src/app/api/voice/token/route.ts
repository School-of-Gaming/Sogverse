import { NextResponse } from "next/server";
import { formatInTimeZone } from "date-fns-tz";
import { z } from "zod";
import { defineRoute } from "@/lib/api/define-route";
import { ApiError } from "@/lib/api/api-error";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildUserName,
  createMeetingToken,
  getOrCreateDailyRoom,
  groupVoiceRoomName,
} from "@/lib/daily";
import { VOICE_CONFIG } from "@/lib/constants/voice";
import { hasVoiceRoom } from "@/lib/products/delivery-mode";
import { platformForTopic } from "@/lib/products/topics";
import type { GamePlatform } from "@/lib/constants/game-platforms";
import type { GameExternalId } from "@/lib/voice/user-name";
import { tokenCanReceiveFor } from "@/lib/voice/receive-permissions";
import {
  NOT_A_SOGVERSE_ROOM,
  voiceTokenResponse,
  type VoiceRoomStanding,
} from "@/services/voice/voice.contracts";

/**
 * Mint a Daily.co meeting token for a product group's voice room.
 *
 * There is no backing `voice_rooms` table — Daily.co is the single source of
 * truth for room existence. We derive a deterministic room name from the group
 * + the current session window, get-or-create on demand, and set Daily's `exp`
 * to the session-window close so the platform reaps the room (and ejects late
 * joiners) once the window passes.
 *
 * Gates:
 *   1. Membership — participants (a gamer, or a parent holding their own seat
 *      on a for-parents product) via a seat the room of the session window
 *      being joined admits, gedus via a
 *      product-level assignment (cross-group voice mobility) **or a live substitution
 *      on this group for the session being joined** **or a trainee seat on this
 *      group**, admins pass through. The substitution arm is date-scoped where the
 *      assignment arm is not: a sub joins the room on the session they are
 *      substituting and on none of the group's other sessions. The trainee arm is
 *      group-scoped, and it is the one gedu arm that does not moderate.
 *   2. A Sogverse room — the product's `voice_room_mode` must be `sogverse`.
 *      A product joined through a meeting elsewhere or by written
 *      instructions is refused with the `NOT_A_SOGVERSE_ROOM` code, which the
 *      voice page turns into its own message.
 *   3. Session window — a planned session's window must be open right now (the
 *      database's `group_open_session_windows`, the same window the group's
 *      chat opens on), and that session must not have been cancelled by an
 *      admin.
 *
 * The gates answer in that order and the order is the contract — a
 * non-member is refused whether or not a session is running, so this route
 * cannot be used to probe which groups are in session. The open window is
 * *read* before gate 1 all the same, because gate 1 needs the date of the
 * session being joined to look a substitution up under; nothing is decided by it until
 * gate 3.
 *
 * Notably absent: there is no "did you enroll before this session started?"
 * gate. Being admitted to the window's room is the binary access predicate. (Credit-based billing makes a mid-session enrollment cut-off
 * irrelevant.)
 *
 * A `customer` reaches this route only for a seat they occupy themselves —
 * `participations.participant_id` is the seat's occupant, so the one
 * membership query below covers both a gamer's seat and a parent's own
 * without a customer-specific branch. A parent can never mint a token for
 * their child's seat: the child's row is keyed to the child's id, not theirs.
 * (`requireRole` additionally holds the parent-PIN gate for `customer`, so a
 * locked parent session can't join either — matching the proxy, which bounces
 * a locked customer off this page to the unlock screen.)
 */
export const POST = defineRoute({
  posture: "role-gated",
  roles: ["gedu", "gamer", "admin", "customer"],
  forbiddenMessage: "You do not have permission to join voice rooms",
  body: z.object({ groupId: z.string().min(1, "groupId is required") }),
  response: voiceTokenResponse,

  handler: async ({ user, profile, body }) => {
    const role = profile.role;
    const { groupId } = body;
    const admin = createAdminClient();

    // Group → product in one round trip. `!inner` makes PostgREST fail the
    // parent select on a missing product (shouldn't happen given the FK, but
    // defends against partially deleted rows).
    const { data: group, error: groupErr } = await admin
      .from("product_groups")
      .select(
        "id, product_id, product:products!inner(id, timezone, delivery_mode, topic, voice_room_mode)",
      )
      .eq("id", groupId)
      .maybeSingle();

    if (groupErr) throw groupErr;
    // An in-person product has no voice room; an online or hybrid one does. 404 (not 403) matches the
    // dashboard's "no destination" stance — the URL shape isn't a valid voice
    // room — and it is the same answer as an unknown group, so this route
    // cannot be used to probe which group ids exist.
    if (!group || !hasVoiceRoom(group.product.delivery_mode)) {
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    }

    const productTimezone = group.product.timezone;

    // ---- Which session is being joined ----
    // The database's answer, from the product's plan: the sessions whose join
    // window is open now, earliest-opening first, each marked cancelled or
    // not. The first is the session being joined, and a session dated outside
    // the product's term has no window at all. Two sessions of one group have
    // distinct windows and so distinct Daily room names below. A failed read
    // throws rather than answering "no window", so an outage is a 500, never a
    // refusal the database would not have given.
    //
    // Read here rather than after the membership gate because the substitution
    // arm of that gate needs the SESSION DATE, and the open window is what
    // knows it. Nothing is refused on it yet — the gates still answer in their
    // documented order below.
    const { data: openWindows, error: windowErr } = await admin.rpc(
      "group_open_session_windows",
      { p_group_id: groupId },
    );
    if (windowErr) throw windowErr;
    const openWindow = openWindows.at(0) ?? null;

    // ---- Membership gate ----
    // Which arm admitted the joiner is kept, not just whether one did: the
    // moderator flag below is read off it, so a trainee — admitted to the
    // room, never to its moderation — cannot come out of this gate as one.
    let admission: Admission;

    // One participant-keyed question for both seat-holding roles: does the
    // open window's room admit the joiner (session_room_placements, asked with
    // the window's bounds — the seat arm of `is_voice_group_member`)? So a
    // seat that starts with its session, as a trial's does, is in from the
    // lead-in, a trial whose session ran its course keeps the room until the
    // window closes, and a placement someone ended — an admin removing the
    // gamer mid-session — admits nobody from that instant. With no window open
    // there is no session to ask about, so the question is whether they hold a
    // place in the group now (group_members_now): a member is then told below
    // that the room is not open yet, and a stranger that they are not
    // enrolled. `participant_id` is whoever occupies the seat, so a gamer and
    // a parent holding their own seat satisfy the same predicate. No
    // customer-specific arm, and no path in through a child's seat (that row
    // carries the child's id).
    if (role === "gamer" || role === "customer") {
      const { data: members, error: membersErr } = openWindow
        ? await admin.rpc("session_room_placements", {
            p_group_id: groupId,
            p_opens_at: openWindow.opens_at,
            p_closes_at: openWindow.closes_at,
          })
        : await admin.rpc("group_members_now", { p_group_id: groupId });
      if (membersErr) throw membersErr;

      if (!members.some((member) => member.participant_id === user.id)) {
        return NextResponse.json(
          { error: "You are not enrolled in this group" },
          { status: 403 },
        );
      }
      admission = "seat";
    } else if (role === "gedu") {
      const geduAdmission = await admitGedu(admin, {
        groupId,
        productId: group.product_id,
        userId: user.id,
        substitutionDates: sessionDatesToAdmit(openWindow, productTimezone),
      });
      if (geduAdmission === null) {
        return NextResponse.json(
          { error: "You are not assigned to this group" },
          { status: 403 },
        );
      }
      admission = geduAdmission;
    } else {
      // admin passes through.
      admission = "admin";
    }

    // ---- Sogverse room gate ----
    // A product joined through a meeting elsewhere, or by written instructions,
    // has no Sogverse room to mint for. Asked after the membership gate, so a
    // non-member still learns nothing about the group, and before the window
    // gate, so a member is told the true reason at any hour rather than that
    // the room is not open yet. The code is what the voice page translates.
    if (group.product.voice_room_mode !== "sogverse") {
      return NextResponse.json(
        {
          error: "This product's sessions are not held in a Sogverse room",
          code: NOT_A_SOGVERSE_ROOM,
        },
        { status: 403 },
      );
    }

    // ---- Session window gate ----
    // The window was read above, before the membership gate that needed its
    // date. This is where it decides anything.
    if (!openWindow) {
      return NextResponse.json(
        { error: "Room is not open yet" },
        { status: 403 },
      );
    }

    // A cancelled session opens no room, exactly as `ensure_chat_channel` opens
    // it no chat. Asked after the membership gate, so only a member learns the
    // session was cancelled.
    if (openWindow.cancelled) {
      return NextResponse.json(
        { error: "This session is cancelled" },
        { status: 403 },
      );
    }

    const windowOpensAt = new Date(openWindow.opens_at);
    const windowClosesAt = new Date(openWindow.closes_at);

    // Self-healing cleanup of private-zone occupancy: every join reaps this
    // group's occupancy rows from *prior* session windows. A row is only valid
    // for its own window, so older rows are dead — they'd otherwise block
    // re-occupying via the (group_id, user_id) unique constraint, over-block a
    // returning user's joiners, and grow unbounded. This is also what cleans up
    // a user who never left (closed their laptop mid-session). No cron: someone
    // joins every session, and because the table is in the realtime publication
    // these DELETEs propagate to every client's projection. Best-effort — a
    // failed prune just lingers.
    await admin
      .from("voice_private_zone_occupants")
      .delete()
      .eq("group_id", groupId)
      .lt("session_opens_at", windowOpensAt.toISOString());

    // Bake the private-zone privacy boundary into this joiner's token: read the
    // current window's occupancy and compute the `canReceive` block set, so the
    // SFU refuses to forward a private member's media to this joiner *before*
    // they ever connect (no leak window on join). Owners re-apply the same
    // projection live for changes mid-session — see the provider.
    const { data: occupantRows } = await admin
      .from("voice_private_zone_occupants")
      .select("user_id, zone_id")
      .eq("group_id", groupId)
      .eq("session_opens_at", windowOpensAt.toISOString());
    const canReceive = tokenCanReceiveFor(
      user.id,
      (occupantRows ?? []).map((r) => ({ userId: r.user_id, zoneId: r.zone_id })),
    );

    // ---- Daily room: get-or-create ----
    // The room name is content-addressable from (group, window open time), so
    // every joiner derives the same name independently and the helper either
    // returns the existing room or creates it. No race-on-first-join surfaces
    // as a user-visible error — the duplicate-name path falls through silently
    // inside the helper.
    const dailyRoomName = groupVoiceRoomName({
      groupId,
      windowOpensAt,
      timezone: productTimezone,
    });

    const expUnix =
      Math.round(windowClosesAt.getTime() / 1000) +
      VOICE_CONFIG.TOKEN_EXPIRY_GRACE_SECONDS;

    await getOrCreateDailyRoom({ name: dailyRoomName, expUnix });

    const domain = process.env.NEXT_PUBLIC_DAILY_DOMAIN;
    if (!domain) {
      throw new ApiError("missing NEXT_PUBLIC_DAILY_DOMAIN", 500);
    }

    // The joiner's own game identity rides along in the Daily token so peers can
    // render it without a DB lookup — the account tables' RLS forbids reading
    // another user's row, so per-participant client fetches aren't possible. We
    // read the joiner's own row (always passing the slots once a platform is in
    // play, even when there's no row, so the client shows "(Unknown)" rather
    // than nothing for gamers/gedus).
    //
    // **The product's topic decides which identity, or none.** Minecraft Java
    // reads `minecraft_accounts`, Roblox Studio reads `roblox_accounts`, and
    // every other topic is about no single game account — no read at all, and a
    // token with no game slots, exactly what an instant room already mints.
    const gamePlatform = platformForTopic(group.product.topic);
    const gameAccount = await readGameAccount(admin, gamePlatform, user.id);

    // Moderator rights are granted by an explicit allow-list, never by
    // excluding a role. `isOwner` is doubled at the mint — `createMeetingToken`
    // feeds it to both Daily's `is_owner` and `enable_screenshare` — so this one
    // predicate is the whole moderator surface, and a negative test here
    // ("everyone who isn't a gamer") would silently hand moderator powers and
    // screen share to the next role admitted to this route.
    //
    // **It is read off the arm that admitted the joiner, not off their role.**
    // The arms it names are exactly `is_voice_group_moderator`'s — admin, the
    // product assignment, the substitution — so the room's owners are the
    // chat's moderators. A trainee's role is `gedu`, and a role test is what
    // would have made one an owner.
    const isModerator = MODERATOR_ADMISSIONS.includes(admission);
    const standing: VoiceRoomStanding = isModerator
      ? "moderator"
      : admission === "trainee"
        ? "trainee"
        : "participant";

    const token = await createMeetingToken({
      roomName: dailyRoomName,
      isOwner: isModerator,
      userName: buildUserName({
        userId: user.id,
        role,
        displayName: profile.first_name,
        gamePlatform,
        gameUsername: gameAccount.username,
        gameExternalId: gameAccount.externalId,
      }),
      userId: user.id,
      canReceive,
      expUnix,
    });

    // sessionOpensAt lets the client stamp private-zone occupancy rows with the
    // current window. This same route reads current-window occupancy above to
    // bake `canReceive`, and the client filters occupancy to the current window
    // so a stale prior-session row can't affect routing or confinement.
    return {
      token,
      roomUrl: `https://${domain}.daily.co/${dailyRoomName}`,
      role,
      sessionOpensAt: windowOpensAt.toISOString(),
      standing,
    };
  },
});

/**
 * Which arm of the membership gate let the joiner in.
 *
 * Kept as a value rather than collapsed to a yes/no because the moderator flag
 * is a function of it: every arm but the seat and the trainee seat is also an
 * arm of the database's moderator predicate.
 */
type Admission = "seat" | "assignment" | "substitution" | "trainee" | "admin";

/** The arms that moderate — `is_voice_group_moderator`'s own, restated. */
const MODERATOR_ADMISSIONS: readonly Admission[] = [
  "admin",
  "assignment",
  "substitution",
];

/**
 * The gedu arms of the membership gate, in order, or `null` for none.
 *
 * - **Assignment** is a current period (`ended_at` null), on `product_id`
 *   (cross-group voice mobility), not `group_id`.
 * - **Substitution** reaches the room on the session being substituted and on
 *   no other session of the group — the one place on this surface where an arm
 *   is DATE-SCOPED. It *adds* to the assignment arm rather than narrowing it: a
 *   gedu assigned to the product keeps the product-wide mobility they already
 *   had.
 * - **Trainee** is GROUP-SCOPED where the assignment is product-wide: a trainee
 *   is in their own group's room and in no sibling group's, exactly as
 *   `is_voice_group_member`'s trainee arm admits them. It is asked last, and a
 *   gedu holds an assignment or a trainee seat on a product, never both, so
 *   the order decides nothing but which question is asked first.
 */
async function admitGedu(
  admin: ReturnType<typeof createAdminClient>,
  {
    groupId,
    productId,
    userId,
    substitutionDates,
  }: {
    groupId: string;
    productId: string;
    userId: string;
    substitutionDates: string[];
  },
): Promise<Admission | null> {
  const { data: assignment } = await admin
    .from("gedu_group_assignments")
    .select("group_id")
    .eq("gedu_id", userId)
    .eq("product_id", productId)
    .is("ended_at", null)
    .limit(1)
    .maybeSingle();
  if (assignment) return "assignment";

  if (await holdsSubstitutionOn(admin, groupId, substitutionDates, userId)) {
    return "substitution";
  }

  const { data: traineeSeat } = await admin
    .from("gedu_group_trainees")
    .select("group_id")
    .eq("group_id", groupId)
    .eq("gedu_id", userId)
    .maybeSingle();
  return traineeSeat ? "trainee" : null;
}

/**
 * Which session date(s) a substitution may be admitted for on this join.
 *
 * **The open window knows the answer, so it is asked first.** A session dated
 * Monday that runs to 00:30 is still Monday's session at 00:10 on Tuesday, and
 * a session starting at 00:10 has its whole pre-window on the day before — so
 * "today in the product's timezone" would drop a substitute out of the room at
 * local midnight and refuse them before a small-hours start. The open window
 * carries the session's own date, the product-local date it starts on, however
 * the window straddles midnight.
 *
 * With no window open there is no session to be about, and the answer is the
 * SQL predicates' own: today or yesterday in the product's timezone. Nothing is
 * admitted on it — gate 2 refuses the join a moment later — but the two arms of
 * the gate are then answering about the same thing, which is what keeps a
 * refusal readable.
 *
 * Yesterday is derived from today's calendar date rather than from `now` minus
 * 24 hours: the day a clock goes back, a flat 24-hour step lands back on today.
 */
function sessionDatesToAdmit(
  openWindow: { session_date: string } | null,
  productTimezone: string,
): string[] {
  if (openWindow) return [openWindow.session_date];

  const today = formatInTimeZone(new Date(), productTimezone, "yyyy-MM-dd");
  const [year, month, day] = today.split("-").map(Number);
  const yesterday = new Date(Date.UTC(year, month - 1, day - 1))
    .toISOString()
    .slice(0, 10);

  return [today, yesterday];
}

/**
 * Does this gedu hold a live substitution on this group for one of these session
 * dates?
 *
 * The TypeScript twin of the database's own date-scoped substitution predicate, which
 * the two voice predicates call with the same dates. It is written out here
 * rather than called because this route runs on the **service-role** client,
 * which bypasses RLS and carries no `auth.uid()` for a SECURITY DEFINER
 * predicate to read — so a predicate call from here would be asking the
 * database about nobody.
 *
 * Three of the predicate's four conditions are restated: the substituted request on
 * that (group, date), the caller being its sub, and the holder still being
 * certified — de-certifying an educator ends their substitution access at once, which
 * is why it is asked here rather than only at approval time. The fourth, the
 * access window, is **not**, and that is deliberate rather than an omission:
 * the dates asked about here are today, yesterday, or the session currently in
 * progress, and **both** of the window's bounds are open on all three by
 * construction. It opens 48 hours before the session's own start, and a session
 * dated today or yesterday started no later than the end of today, so that
 * instant is at least a day behind us; a room whose window is open is closer
 * still. It closes 24 hours after the session's report was mailed or 15
 * product-local days after the session date, and a report mailed within the
 * last day is less than a day old while midnight fifteen days out has not
 * arrived. Restating either arm would be a second definition of a bound that
 * has exactly one, and it could only ever disagree with it.
 *
 * Dates are read in the product's zone, never the runtime's: a club in Helsinki
 * and one in Los Angeles each get their own calendar.
 */
async function holdsSubstitutionOn(
  admin: ReturnType<typeof createAdminClient>,
  groupId: string,
  sessionDates: string[],
  userId: string,
): Promise<boolean> {
  const { data: substitution } = await admin
    .from("session_substitution_requests")
    .select("id")
    .eq("group_id", groupId)
    .in("session_date", sessionDates)
    .eq("substitute_id", userId)
    .eq("status", "substituted")
    .limit(1)
    .maybeSingle();

  if (!substitution) return false;

  // A second round trip rather than an embed: `substitute_id` points at
  // `profiles`, and `gedu_profiles` hangs off `profiles` too, so there is no
  // foreign key for PostgREST to walk between the two — an embed here would
  // fail at runtime rather than at compile time. It is only reached when a
  // substitution row was actually found.
  const { data: gedu } = await admin
    .from("gedu_profiles")
    .select("certified")
    .eq("user_id", userId)
    .maybeSingle();

  return gedu?.certified === true;
}

/**
 * The joiner's own row on the platform this room is about — one table per
 * platform, one shape out.
 *
 * `null` platform is not "no row found": it is a topic about no single game
 * account, and it issues **no query at all**. The two are worth keeping apart
 * because they end up in different places downstream — a missing row still
 * mints the slots (empty → "(Unknown)"), while no platform mints none.
 *
 * A `switch` with no `default`, so a new platform fails to compile here rather
 * than silently minting empty slots for an identity we never read.
 */
async function readGameAccount(
  admin: ReturnType<typeof createAdminClient>,
  platform: GamePlatform | null,
  userId: string,
): Promise<{ username: string | null; externalId: GameExternalId | null }> {
  const none = { username: null, externalId: null };
  if (platform === null) return none;

  switch (platform) {
    case "minecraft": {
      const { data } = await admin
        .from("minecraft_accounts")
        .select("minecraft_username, minecraft_uuid")
        .eq("user_id", userId)
        .maybeSingle();
      return {
        username: data?.minecraft_username ?? null,
        externalId: data?.minecraft_uuid ?? null,
      };
    }
    case "roblox": {
      const { data } = await admin
        .from("roblox_accounts")
        .select("roblox_username, roblox_user_id")
        .eq("user_id", userId)
        .maybeSingle();
      return {
        username: data?.roblox_username ?? null,
        externalId: data?.roblox_user_id ?? null,
      };
    }
  }
}
