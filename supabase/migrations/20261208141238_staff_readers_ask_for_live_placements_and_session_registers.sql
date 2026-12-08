-- The staff-side readers ask either who is in a group now or who was on a
-- session's register, of seats and their placements.
--
-- WHAT THIS CHANGES
--
--  1. group_members_now(group): the seats placed in a group now — a live seat
--     (is_live_seat) whose placement there is open — each with its
--     participant, its customer, when the seat started and when it was placed.
--     Every reader meaning "in the group now" asks it rather than restating
--     the pair.
--  2. has_live_seat_in_group and has_live_seat_on_product replace
--     has_active_participation_in_group and has_active_participation_on_product,
--     and the policies that call them are recreated on the new names.
--  3. The "now" readers — the chat roster, the voice room, the photo-consent
--     predicate, the notes, creations and game-account writers' targets, the
--     overlays, the rosters and head counts of the gedu and trainee documents —
--     read group_members_now. A roster's group_joined_at becomes placed_at and
--     its signed_up_at becomes seat_started_at.
--  4. The "at a session" readers — who may be marked (record_attendance), and
--     whom a past session owed a register and a creation
--     (gedu_assignment_summaries) — ask group_placements_during over the
--     session's start and end. The gedu feed and the admin sessions document
--     carry every placement period of the group (`placements`), so the client
--     places a member on a session's register by the same overlap rule; the
--     admin document's register `roster` is replaced by it.

-- ---------------------------------------------------------------------------
-- 1. Who is in a group now
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.group_members_now(p_group_id uuid)
    RETURNS TABLE(seat_id uuid, participant_id uuid, customer_id uuid, seat_started_at timestamptz, placed_at timestamptz)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.id, s.participant_id, s.customer_id, s.started_at, pl.started_at
    FROM public.seat_placements pl
    JOIN public.seats s ON s.id = pl.seat_id
   WHERE pl.group_id = p_group_id
     AND pl.ended_at IS NULL
     AND public.is_live_seat(s.started_at, s.ended_at);
$$;

COMMENT ON FUNCTION public.group_members_now(p_group_id uuid) IS 'Internal: the seats placed in a group now — a seat live now (is_live_seat) whose placement in the group is open — each with its participant, the customer who pays for it, when the seat started (seat_started_at) and when it entered the group (placed_at, the open placement''s start). The one rule every reader meaning "in the group now" asks: rosters, head counts, the chat roster, the voice room, who a gedu teaches, and the targets of the notes, creations and game-account writers. A reader asking who was at a session asks group_placements_during instead. At most one row per participant, since a participant holds one open seat per product and an open seat one open placement. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.group_members_now(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_members_now(p_group_id uuid) TO service_role;

CREATE FUNCTION public.group_placements_document(p_group_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'participant_id', s.participant_id,
               'first_name',     pr.first_name,
               'started_at',     pl.started_at,
               'ended_at',       pl.ended_at
             )
             ORDER BY pl.started_at, pl.id
           ),
           '[]'::jsonb
         )
    FROM public.seat_placements pl
    JOIN public.seats s     ON s.id  = pl.seat_id
    JOIN public.profiles pr ON pr.id = s.participant_id
   WHERE pl.group_id = p_group_id;
$$;

COMMENT ON FUNCTION public.group_placements_document(p_group_id uuid) IS 'Internal: every placement period a group has had, ended ones included, as [{participant_id, first_name, started_at, ended_at}] ordered by started_at — the history a session document places each session''s register from, by the overlap rule group_placements_during states. One element per placement, so a member placed in the group twice appears twice. The one shape get_gedu_group_feed and get_admin_product_sessions carry, since one session card renders both. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.group_placements_document(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_placements_document(p_group_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The family-side predicates the policies call
-- ---------------------------------------------------------------------------

DROP POLICY customers_read_groups_via_gamers ON public.product_groups;
DROP POLICY gamers_read_own_group ON public.product_groups;
DROP POLICY session_feedback_insert ON public.session_feedback;
DROP POLICY session_feedback_select ON public.session_feedback;
DROP POLICY session_feedback_update ON public.session_feedback;
DROP POLICY customers_read_assignments_via_gamers ON public.gedu_group_assignments;

DROP FUNCTION public.has_active_participation_in_group(uuid);
DROP FUNCTION public.has_active_participation_on_product(uuid);

CREATE FUNCTION public.has_live_seat_in_group(p_group_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.group_members_now(p_group_id) m
     WHERE m.customer_id    = (SELECT auth.uid())
        OR m.participant_id = (SELECT auth.uid())
  );
$$;

COMMENT ON FUNCTION public.has_live_seat_in_group(p_group_id uuid) IS 'Whether the CALLER pays for or holds a seat placed in this group now (group_members_now). Self-scoping: it answers only about auth.uid(), and an unknown group is false. SECURITY DEFINER because the policies on product_groups and session_feedback call it as the querying role, which cannot read other families'' seats. Exposed to `authenticated` because those policies must be able to call it.';

REVOKE ALL ON FUNCTION public.has_live_seat_in_group(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_live_seat_in_group(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.has_live_seat_in_group(p_group_id uuid) TO service_role;

CREATE FUNCTION public.has_live_seat_on_product(p_product_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.product_id = p_product_id
       AND (s.customer_id = (SELECT auth.uid()) OR s.participant_id = (SELECT auth.uid()))
       AND public.is_live_seat(s.started_at, s.ended_at)
  );
$$;

COMMENT ON FUNCTION public.has_live_seat_on_product(p_product_id uuid) IS 'Whether the CALLER pays for or holds a seat on this product that is live now (is_live_seat), placed in a group or not. Self-scoping: it answers only about auth.uid(), and an unknown product is false. SECURITY DEFINER because the policy on gedu_group_assignments calls it as the querying role. Exposed to `authenticated` because that policy must be able to call it.';

REVOKE ALL ON FUNCTION public.has_live_seat_on_product(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_live_seat_on_product(p_product_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.has_live_seat_on_product(p_product_id uuid) TO service_role;

CREATE POLICY customers_read_groups_via_gamers ON public.product_groups FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role()) = 'customer'::public.user_role)
         AND (SELECT public.has_live_seat_in_group(product_groups.id)));

CREATE POLICY gamers_read_own_group ON public.product_groups FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role()) = 'gamer'::public.user_role)
         AND (SELECT public.has_live_seat_in_group(product_groups.id)));

CREATE POLICY session_feedback_insert ON public.session_feedback FOR INSERT TO authenticated
  WITH CHECK ((participant_id = (SELECT auth.uid()))
              AND (SELECT public.has_live_seat_in_group(session_feedback.group_id)));

CREATE POLICY session_feedback_select ON public.session_feedback FOR SELECT TO authenticated
  USING ((participant_id = (SELECT auth.uid()))
         AND (SELECT public.has_live_seat_in_group(session_feedback.group_id)));

CREATE POLICY session_feedback_update ON public.session_feedback FOR UPDATE TO authenticated
  USING ((participant_id = (SELECT auth.uid()))
         AND (SELECT public.has_live_seat_in_group(session_feedback.group_id)))
  WITH CHECK ((participant_id = (SELECT auth.uid()))
              AND (SELECT public.has_live_seat_in_group(session_feedback.group_id)));

CREATE POLICY customers_read_assignments_via_gamers ON public.gedu_group_assignments FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role()) = 'customer'::public.user_role)
         AND (SELECT public.has_live_seat_on_product(gedu_group_assignments.product_id))
         AND (ended_at IS NULL));

-- ---------------------------------------------------------------------------
-- 3. and 4. The readers
-- ---------------------------------------------------------------------------

COMMENT ON COLUMN public.gamer_group_notes.participant_id IS 'The person the note is about — whoever holds the seat, adult or child, the same subject seats.participant_id names. References profiles rather than seats so the note outlives the seat and its placement; that the person is in the group now is asserted by the write RPC''s target check.';
COMMENT ON COLUMN public.gamer_group_creations.participant_id IS 'The person the creations belong to — whoever holds the seat, adult or child, the same subject seats.participant_id names. References profiles rather than seats so the list outlives the seat and its placement; that the person is in the group now is asserted by the write RPC''s target check.';
COMMENT ON COLUMN public.session_attendance.participant_id IS 'The profile the mark is about — whoever held the seat, matching seats.participant_id. Written only for somebody on the session''s register (group_placements_during), which the mark keeps after they leave the group.';

-- chat_channel_roster_ids

CREATE OR REPLACE FUNCTION public.chat_channel_roster_ids(p_channel_id uuid) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT m.participant_id
    FROM public.chat_channels c
   CROSS JOIN LATERAL public.group_members_now(c.group_id) m
   WHERE c.id = p_channel_id
  UNION
  SELECT ga.gedu_id
    FROM public.chat_channels c
    JOIN public.product_groups g ON g.id = c.group_id
    JOIN public.gedu_group_assignments ga ON ga.product_id = g.product_id
   WHERE c.id = p_channel_id
     AND ga.ended_at IS NULL
  UNION
  -- The channel's own group's trainees, who are in its room.
  SELECT t.gedu_id
    FROM public.chat_channels c
    JOIN public.gedu_group_trainees t ON t.group_id = c.group_id
   WHERE c.id = p_channel_id
  UNION
  SELECT m.sender_id
    FROM public.chat_messages m
   WHERE m.channel_id = p_channel_id;
$$;

COMMENT ON FUNCTION public.chat_channel_roster_ids(p_channel_id uuid) IS 'Internal: the account ids a channel''s roster names — the seat-holders in the group now (group_members_now), the product''s currently assigned gedus (a gedu whose period ended stays only through a message of theirs), and everyone who has a message in the channel. The single definition behind both get_chat_channel_roster and the send/edit mention validation, so the picker can never offer a name the send would refuse. Not exposed to `authenticated`: it is called from inside the SECURITY DEFINER chat RPCs. The channel''s own group''s trainees are on it too, being members of its room.';

REVOKE ALL ON FUNCTION public.chat_channel_roster_ids(p_channel_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.chat_channel_roster_ids(p_channel_id uuid) TO service_role;

-- is_voice_group_member

CREATE OR REPLACE FUNCTION public.is_voice_group_member(p_group_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select
    public.is_admin()
    or exists (
      select 1
      from public.group_members_now(p_group_id) m
      where m.participant_id = (select auth.uid())
    )
    or exists (
      select 1
      from public.product_groups g
      join public.gedu_group_assignments a on a.product_id = g.product_id
      where g.id = p_group_id
        and a.gedu_id = (select auth.uid())
        and a.ended_at is null
    )
    -- The substitution branch, and the one place on this surface where it is DATE-
    -- SCOPED: a sub reaches the room on the dates they are substituting and on no
    -- other date of the group. It ADDS to the assignment arm above rather than
    -- narrowing it — a gedu assigned to the product keeps the product-wide
    -- mobility they already had.
    --
    -- "The session in question" is TODAY OR YESTERDAY in the PRODUCT's
    -- timezone, evaluated at call time because the predicate is handed a group
    -- and nothing else. Yesterday is not slack, it is the calendar: a session
    -- dated Monday that runs to 00:30 is still Monday's session at 00:10 on
    -- Tuesday, and asking only about today ejected its substitute from the room and
    -- from the chat at local midnight — while a session starting at 00:10
    -- refused them for its whole pre-window, which falls on the day before.
    -- The cost is a few hours in which a substitute could rejoin the PREVIOUS day's
    -- room, and the voice window itself is only open around a session, so there
    -- is nothing there to rejoin. gedu_substitutes_session still applies the access
    -- window and the certification test to whichever date matches.
    or exists (
      select 1
      from public.product_groups g2
      join public.products p2 on p2.id = g2.product_id
      where g2.id = p_group_id
        and (
          public.gedu_substitutes_session(
            p_group_id, (now() at time zone p2.timezone)::date
          )
          or public.gedu_substitutes_session(
               p_group_id, ((now() at time zone p2.timezone)::date - 1)
             )
        )
    )
    -- The trainee branch: a trainee is in THEIR OWN group's room, and in no
    -- other group of the product. Never a moderator — is_voice_group_moderator
    -- has no trainee arm — so in the chat a trainee reads inside the family
    -- time bound, like a gamer.
    or public.gedu_trains_group(p_group_id);
$$;

COMMENT ON FUNCTION public.is_voice_group_member(p_group_id uuid) IS 'Who may be in this group''s voice room, and therefore — through is_chat_channel_member — in its in-call chat: an admin, a seat-holder in the group now (group_members_now), a gedu currently assigned to ANY group of the group''s product (a current period — an ended one is not in the room), or a live substitution dated TODAY OR YESTERDAY in the product''s timezone. The substitution arm is the one thing on this surface that is date-scoped rather than group-wide, and it is the narrower of the two deliberate exceptions to "a sub sees everything the main gedu sees": a sub belongs in the room on the date they are substituting and on no other date of the group. "The session in question" is evaluated at CALL TIME because the predicate is handed a group and nothing else. The substitution arm ADDS to the assignment arm and narrows nothing — a gedu assigned to the product keeps the product-wide mobility they already had. Total boolean; consumed by the voice_zones and chat policies, which is why it is granted to `authenticated` despite being a predicate. YESTERDAY counts beside today because a session dated Monday that runs past local midnight is still Monday''s session at 00:30 on Tuesday, and a session starting at 00:10 has its whole pre-window on the day before; asking about today alone ejects the substitute from the room and the chat at midnight, and refuses them before a small-hours start. The access window inside gedu_substitutes_session applies to whichever date matches. A TRAINEE (gedu_trains_group) is a member of their own group''s room only — group-scoped where an assignment is product-wide — and never a moderator, so the chat''s family time bound applies to them.';

REVOKE ALL ON FUNCTION public.is_voice_group_member(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_voice_group_member(p_group_id uuid) TO authenticated;

-- gedu_teaches_gamer

CREATE OR REPLACE FUNCTION public.gedu_teaches_gamer(p_gamer_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      -- The groups the gamer has ever been placed in, each asked whether the
      -- gamer is in it now.
      FROM (SELECT DISTINCT pl.group_id
              FROM public.seat_placements pl
              JOIN public.seats s ON s.id = pl.seat_id
             WHERE s.participant_id = p_gamer_id) g
     WHERE EXISTS (SELECT 1
                     FROM public.group_members_now(g.group_id) m
                    WHERE m.participant_id = p_gamer_id)
       AND public.gedu_teaches_group(g.group_id)
  );
$$;

COMMENT ON FUNCTION public.gedu_teaches_gamer(p_gamer_id uuid) IS 'Internal predicate: is the CALLER a gedu on a group this gamer is in now? Deliberately composed from the roster''s own two halves rather than computed afresh — gedu_teaches_group is the ownership test get_gedu_group_feed makes before handing over a roster at all, and group_members_now is the rule that feed applies when deciding who is on it — so "a gedu may see this child''s photo answer" cannot drift away from "this child is on a roster that gedu may open". SECURITY DEFINER because an RLS policy evaluates its predicate as the querying role, and a gedu cannot read seats across families; being definer is also what lets it call gedu_teaches_group, which stays ungranted for exactly that reason. Self-scoping: it answers only about the caller, no argument can name a different asker, and it is total — an unknown gamer id is false rather than NULL, so a USING clause is never handed a three-valued answer. Exposed to `authenticated` because the gamer_photo_consents read policy is a policy and must therefore be able to call it.';

REVOKE ALL ON FUNCTION public.gedu_teaches_gamer(p_gamer_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.gedu_teaches_gamer(p_gamer_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.gedu_teaches_gamer(p_gamer_id uuid) TO service_role;

-- record_attendance

CREATE OR REPLACE FUNCTION public.record_attendance(p_group_id uuid, p_session_date date, p_participant_id uuid, p_status text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_session_id uuid;
  v_starts_at  timestamptz;
  v_status     text := NULLIF(btrim(COALESCE(p_status, '')), '');
  v_uid        uuid := (SELECT auth.uid());
BEGIN
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  IF NOT public.is_admin() AND NOT public.gedu_writes_group_session(p_group_id, p_session_date) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- Authorize the TARGET as well as the actor: the person must be on this
  -- session's register — placed in the group at some point during the session
  -- (group_placements_during), whether or not they are in it now. Without
  -- this, an assigned gedu could aim a mark at any profile id in the system.
  -- It binds an ADMIN identically — the privilege granted above is a gedu's,
  -- not a licence to write a record a gedu could not. The predicate does not
  -- care who the participant is, which is why an adult seat is markable with
  -- no branch here.
  IF NOT EXISTS (
    SELECT 1
      FROM public.group_placements_during(
             p_group_id,
             public.group_session_starts_at(p_group_id, p_session_date),
             public.group_session_ends_at(p_group_id, p_session_date)
           ) r
     WHERE r.participant_id = p_participant_id
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT public.group_session_date_is_writable(p_group_id, p_session_date) THEN
    RAISE EXCEPTION 'No scheduled session on % for this group', p_session_date
      USING ERRCODE = 'check_violation';
  END IF;

  v_session_id := public.ensure_group_session(p_group_id, p_session_date);

  SELECT starts_at INTO v_starts_at
    FROM public.group_sessions WHERE id = v_session_id;

  -- The roll-call boundary: marks open the moment the session's scheduled
  -- start passes. A session under way takes attendance — that is when the gedu
  -- can see who is in the room — while a session that has not started cannot,
  -- because there is nothing yet to have attended. An admin is bound by it too:
  -- it is a fact about the record, not about who is writing it.
  IF v_starts_at > now() THEN
    RAISE EXCEPTION 'Attendance can only be recorded once the session has started'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_status IS NULL THEN
    DELETE FROM public.session_attendance
     WHERE session_id = v_session_id AND participant_id = p_participant_id;

    RETURN jsonb_build_object(
      'session_id',     v_session_id,
      'participant_id', p_participant_id,
      'status',         NULL
    );
  END IF;

  INSERT INTO public.session_attendance (
    session_id, participant_id, status, recorded_by
  )
  VALUES (v_session_id, p_participant_id, v_status, v_uid)
  ON CONFLICT (session_id, participant_id) DO UPDATE
    SET status      = EXCLUDED.status,
        recorded_by = EXCLUDED.recorded_by,
        recorded_at = now();

  -- The session's audit trail follows the marks: recording attendance IS a
  -- write to the session, even when neither note changed.
  UPDATE public.group_sessions
     SET updated_by = v_uid, updated_at = now()
   WHERE id = v_session_id;

  RETURN jsonb_build_object(
    'session_id',     v_session_id,
    'participant_id', p_participant_id,
    'status',         v_status
  );
END;
$$;

COMMENT ON FUNCTION public.record_attendance(p_group_id uuid, p_session_date date, p_participant_id uuid, p_status text) IS 'Record (or, with a NULL status, clear) ONE participant''s attendance mark for one session. Per-mark so concurrent writers cannot clobber each other; marks open at the session''s scheduled start (roll call during the session is the standard pattern) and never before. Open to an ADMIN or to the gedu assigned to the group — the guard admits either role and only the assignment half of the gate is skipped for an admin. The TARGET check is not: both callers must aim the mark at somebody on the session''s register — placed in the group at some point during the session (group_placements_during over group_session_starts_at and group_session_ends_at), so a member who has since left or moved is still markable on the sessions they were placed for, and one placed after a session is not markable on it — and both are refused before the session starts. The target is whoever holds the seat — an adult is marked present exactly as a child is, with no branch for it.';

REVOKE ALL ON FUNCTION public.record_attendance(p_group_id uuid, p_session_date date, p_participant_id uuid, p_status text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.record_attendance(p_group_id uuid, p_session_date date, p_participant_id uuid, p_status text) TO authenticated;
GRANT ALL ON FUNCTION public.record_attendance(p_group_id uuid, p_session_date date, p_participant_id uuid, p_status text) TO service_role;

-- set_gamer_group_note

CREATE OR REPLACE FUNCTION public.set_gamer_group_note(p_group_id uuid, p_participant_id uuid, p_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_row  public.gamer_group_notes;
BEGIN
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ACTOR half: an admin, or a gedu who teaches this group's product. Read
  -- and write parity between the two is deliberate — refusing a substitute
  -- standing in for another group would make the feature useless in the one
  -- situation it matters most.
  IF NOT public.is_admin()
     AND NOT public.gedu_teaches_group_product(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- The TARGET half: a note may only be written about somebody who sits in the
  -- group it is filed under. Without this an authorized gedu could file a note
  -- against any profile id on the platform. The table carries no write grant,
  -- so it is correctly outside the write-IDOR loop's completeness check — these
  -- two checks together are what stands in for an entry there, and the db tests
  -- assert both halves negatively.
  --
  -- In the group NOW (group_members_now): a member who has LEFT the group —
  -- moved out, or whose seat ended — keeps it only as history, which is why an
  -- orphaned note cannot be edited back into life.
  IF NOT EXISTS (
    SELECT 1 FROM public.group_members_now(p_group_id) m
     WHERE m.participant_id = p_participant_id
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- A trimmed-empty save DELETES the row. Clearing a note is how a gedu retires
  -- guidance that no longer applies, and the absence of a row is what "no note"
  -- means on every surface — so the empty save has to produce that absence
  -- rather than an empty string standing in for it. The returned document is
  -- the null shape, so a caller merges the same keys either way.
  IF v_note IS NULL THEN
    DELETE FROM public.gamer_group_notes
     WHERE group_id = p_group_id AND participant_id = p_participant_id;

    RETURN jsonb_build_object(
      'group_id',                   p_group_id,
      'participant_id',             p_participant_id,
      'note',                       NULL,
      'note_updated_by_first_name', NULL,
      'updated_at',                 NULL
    );
  END IF;

  -- Upsert, last-write-wins, no history: only the last editor is stored.
  -- updated_at is left to the touch trigger. Length is NOT checked here — the
  -- CHECK refuses anything over 2000 with 23514, and since the dialog caps at
  -- 2000 a longer write can only come from a non-UI caller, which deserves a
  -- loud refusal rather than a silent truncation.
  INSERT INTO public.gamer_group_notes AS n
         (group_id, participant_id, note, updated_by)
  VALUES (p_group_id, p_participant_id, v_note, (SELECT auth.uid()))
  ON CONFLICT (group_id, participant_id) DO UPDATE
     SET note       = EXCLUDED.note,
         updated_by = EXCLUDED.updated_by
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'group_id',       v_row.group_id,
    'participant_id', v_row.participant_id,
    'note',           v_row.note,
    -- Resolved at read time on purpose, unlike the signed-name snapshot on a
    -- contract acceptance: this line answers "who should I ask about this
    -- note", so the name they go by today is the right answer. NULL when the
    -- editor's account is gone (updated_by is ON DELETE SET NULL), and the
    -- surface then shows the note with no editor line.
    'note_updated_by_first_name',
      (SELECT pr.first_name FROM public.profiles pr WHERE pr.id = v_row.updated_by),
    'updated_at',     v_row.updated_at
  );
END;
$$;

COMMENT ON FUNCTION public.set_gamer_group_note(p_group_id uuid, p_participant_id uuid, p_note text) IS 'Write, replace or clear the staff note about one member of one group, and return the resulting document (group_id, participant_id, note, note_updated_by_first_name, updated_at). Open to an ADMIN or to any gedu assigned to any group of the group''s product, with full read/write parity between the two; guard-first on assert_role, then two further 42501s — the ACTOR half (staff reach over the product) and the TARGET half (the participant is in that group now, group_members_now). The target half is what stands in for a write-IDOR loop entry, since the table carries no write grant for any client role. A trimmed-empty note DELETES the row and returns the null-shaped document, because absence of a row is what "no note" means everywhere else. Over-long notes are refused by the table''s CHECK (23514) rather than truncated. Last-write-wins, and only the last editor is stored — there is no history. A note does not follow a member moved to another group: it stays where it was written.';

REVOKE ALL ON FUNCTION public.set_gamer_group_note(p_group_id uuid, p_participant_id uuid, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_gamer_group_note(p_group_id uuid, p_participant_id uuid, p_note text) TO authenticated;

-- set_gamer_group_creations

CREATE OR REPLACE FUNCTION public.set_gamer_group_creations(p_group_id uuid, p_participant_id uuid, p_creations jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_creations jsonb := COALESCE(p_creations, '[]'::jsonb);
  v_row       public.gamer_group_creations;
BEGIN
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ACTOR half: an admin, or a gedu who teaches this group's product. Read
  -- and write parity between the two is deliberate and is the note's rule
  -- unchanged — refusing a substitute standing in for another group would make
  -- the feature useless in the one situation it matters most.
  IF NOT public.is_admin()
     AND NOT public.gedu_teaches_group_product(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- The TARGET half: creations may only be filed against somebody who sits in
  -- the group they are filed under. Without this an authorized gedu could write
  -- against any profile id on the platform. The table carries no write grant, so
  -- it is correctly outside the write-IDOR loop's completeness check — these two
  -- checks together are what stands in for an entry there, and the db tests
  -- assert both halves negatively.
  --
  -- In the group NOW (group_members_now), exactly as the note's target check
  -- asks: a member who has LEFT the group — moved out, or whose seat ended —
  -- keeps it only as history, which is why an orphaned list cannot be edited
  -- back into life, and why the final session's creations are owed only for
  -- members still in the group (gedu_assignment_summaries).
  IF NOT EXISTS (
    SELECT 1 FROM public.group_members_now(p_group_id) m
     WHERE m.participant_id = p_participant_id
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- Refused here rather than by the CHECK only because the CHECK's message for a
  -- non-array is about jsonpath, which names nothing a caller can act on.
  IF jsonb_typeof(v_creations) <> 'array' THEN
    RAISE EXCEPTION 'p_creations must be a JSON array'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- An empty list DELETES the row. Absence of a row is what "no creations" means
  -- on every surface, so the empty save has to produce that absence rather than
  -- an empty array standing in for it — and the CHECK refuses an empty array, so
  -- the two states genuinely cannot both exist. The returned document is the
  -- empty shape, so a caller merges the same keys either way.
  IF jsonb_array_length(v_creations) = 0 THEN
    DELETE FROM public.gamer_group_creations
     WHERE group_id = p_group_id AND participant_id = p_participant_id;

    RETURN jsonb_build_object(
      'group_id',       p_group_id,
      'participant_id', p_participant_id,
      'creations',      '[]'::jsonb,
      'updated_at',     NULL
    );
  END IF;

  -- Upsert, last-write-wins, no history. updated_at is left to the touch
  -- trigger. The list is stored EXACTLY as supplied: no trimming and no
  -- rebuilding of each element, because rebuilding would quietly drop the extra
  -- keys the CHECK exists to refuse, and trimming would make the CHECK's
  -- non-blank clause unreachable. Shape, caps and blankness are all the table's
  -- (23514), which the dialog is built never to hit.
  INSERT INTO public.gamer_group_creations AS c
         (group_id, participant_id, creations, updated_by)
  VALUES (p_group_id, p_participant_id, v_creations, (SELECT auth.uid()))
  ON CONFLICT (group_id, participant_id) DO UPDATE
     SET creations  = EXCLUDED.creations,
         updated_by = EXCLUDED.updated_by
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'group_id',       v_row.group_id,
    'participant_id', v_row.participant_id,
    'creations',      v_row.creations,
    'updated_at',     v_row.updated_at
  );
END;
$$;

COMMENT ON FUNCTION public.set_gamer_group_creations(p_group_id uuid, p_participant_id uuid, p_creations jsonb) IS 'Replace the whole list of creations for one member of one group, and return the resulting document (group_id, participant_id, creations, updated_at). Set-shaped rather than per-row add/update/delete: nothing reads or references a single creation, and a small list edited in a dialog is replaced whole. Open to an ADMIN or to any gedu assigned to any group of the group''s product, with full read/write parity between the two; guard-first on assert_role, then two further 42501s — the ACTOR half (staff reach over the product) and the TARGET half (the participant is in that group now, group_members_now). The target half is what stands in for a write-IDOR loop entry, since the table carries no write grant for any client role. An EMPTY list deletes the row and returns the empty-shaped document, because absence of a row is what "no creations" means everywhere else. The value is stored verbatim — no trimming, no key filtering — so the table''s CHECK is the single authority on shape, caps and blankness (23514); normalising here would discard the extra keys that CHECK exists to refuse. Idempotent: the same list written twice is the same row, which is what makes a partial failure in the two-write dialog safe to retry. Last-write-wins, and only the last writer is stored — there is no history, and nothing in v1 displays the provenance it does keep.';

REVOKE ALL ON FUNCTION public.set_gamer_group_creations(p_group_id uuid, p_participant_id uuid, p_creations jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_gamer_group_creations(p_group_id uuid, p_participant_id uuid, p_creations jsonb) TO authenticated;

-- set_group_member_minecraft

CREATE OR REPLACE FUNCTION public.set_group_member_minecraft(p_participant_id uuid, p_minecraft_username text, p_minecraft_uuid text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_username text;
  v_uuid     text;
BEGIN
  -- Guard-first, in the shape the authorization spine reads: the role half
  -- admits an admin or a gedu and refuses everyone else on the first statement.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- Actor AND target: the participant must be in a group now
  -- (group_members_now) that the caller is currently assigned to. A gedu may
  -- fix a username for the people they teach and for nobody else.
  --
  -- An admin passes this outright. The admin group details page renders
  -- the gedu workspace's roster body — this editor included — for any group of
  -- any product, and an admin already holds the same edit on /admin/users/[id],
  -- so the group question was never a statement about them.
  IF NOT public.is_admin() AND NOT EXISTS (
    SELECT 1
      -- The groups the participant has ever been placed in, each asked whether
      -- they are in it now.
      FROM (SELECT DISTINCT pl.group_id
              FROM public.seat_placements pl
              JOIN public.seats s ON s.id = pl.seat_id
             WHERE s.participant_id = p_participant_id) g
     WHERE EXISTS (SELECT 1
                     FROM public.group_members_now(g.group_id) m
                    WHERE m.participant_id = p_participant_id)
       AND (
         EXISTS (SELECT 1
                   FROM public.gedu_group_assignments ga
                  WHERE ga.group_id = g.group_id
                    AND ga.gedu_id  = (SELECT auth.uid())
                    AND ga.ended_at IS NULL)
         -- The substitution branch: the participant sits in a group the caller
         -- holds a live substitution on. Group-wide within the window, exactly
         -- as the assignment arm is group-wide within the assignment — a sub
         -- who is running the session is the person who has the child in front
         -- of them and can read the handle off their screen.
         OR public.gedu_substitutes_group(g.group_id)
       )
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- Target must be a GAMER. A Minecraft link is a child's; an adult
  -- seat carries no game account and the roster renders that slot empty by
  -- design, so a row keyed to a customer would be an orphan the admin twin
  -- already refuses to write. The scope check above does not care about the
  -- target's role, so this stands on its own — and it binds an admin too, being
  -- about the integrity of the row rather than about who is looking.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles pr
     WHERE pr.id = p_participant_id
       AND pr.role = 'gamer'
  ) THEN
    RAISE EXCEPTION 'participant % is not a gamer', p_participant_id
      USING ERRCODE = 'check_violation';
  END IF;

  v_username := NULLIF(btrim(COALESCE(p_minecraft_username, '')), '');
  -- Clearing the username clears the uuid with it: a uuid without a name is a
  -- verified link to nothing.
  v_uuid := CASE WHEN v_username IS NULL
                 THEN NULL
                 ELSE NULLIF(btrim(COALESCE(p_minecraft_uuid, '')), '')
            END;

  INSERT INTO public.minecraft_accounts (user_id, minecraft_username, minecraft_uuid)
  VALUES (p_participant_id, v_username, v_uuid)
  ON CONFLICT (user_id) DO UPDATE
    SET minecraft_username = EXCLUDED.minecraft_username,
        minecraft_uuid     = EXCLUDED.minecraft_uuid;

  RETURN jsonb_build_object(
    'participant_id',     p_participant_id,
    'minecraft_username', v_username,
    'minecraft_uuid',     v_uuid
  );
END;
$$;

COMMENT ON FUNCTION public.set_group_member_minecraft(p_participant_id uuid, p_minecraft_username text, p_minecraft_uuid text) IS 'Set a group member''s Minecraft username + resolved UUID, scoped to participants in a group now (group_members_now) that the calling gedu holds a current assignment period on. The Mojang lookup happens in the calling route, so a successful edit lands verified. In practice this is always a child: an adult seat carries no linked game account and the roster row shows that slot empty by design. Open to an ADMIN as well as to the currently assigned gedu, guard-first on assert_role with the group question as a second 42501 — the same shape the session writers and the group feed take. The admin caller is the product page''s per-group GROUP DETAILS page, which renders the gedu workspace''s roster body unchanged, inline editor included; an admin already holds this exact edit on /admin/users/[id], so admitting them here aligns two surfaces on one action rather than granting a power. An admin passes the group half outright and is exempt from nothing else: the target must be a gamer (23514), and a customer or a gamer is refused on the first statement. The group half also admits a LIVE SUBSTITUTION: the participant sits in a group the caller holds a substitution on, window open and certification intact. A sub running the session is the person with the child in front of them and is exactly who can read a handle off their screen.';

REVOKE ALL ON FUNCTION public.set_group_member_minecraft(p_participant_id uuid, p_minecraft_username text, p_minecraft_uuid text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_group_member_minecraft(p_participant_id uuid, p_minecraft_username text, p_minecraft_uuid text) TO authenticated;
GRANT ALL ON FUNCTION public.set_group_member_minecraft(p_participant_id uuid, p_minecraft_username text, p_minecraft_uuid text) TO service_role;

-- set_group_member_roblox

CREATE OR REPLACE FUNCTION public.set_group_member_roblox(p_participant_id uuid, p_roblox_username text, p_roblox_user_id bigint DEFAULT NULL::bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_username text;
  v_user_id  bigint;
BEGIN
  -- Guard-first, in the shape the authorization spine reads: the role half
  -- admits an admin or a gedu and refuses everyone else on the first statement.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- Actor AND target: the participant must be in a group now
  -- (group_members_now) that the caller is currently assigned to. A gedu may
  -- fix a username for the people they teach and for nobody else. An admin
  -- passes it outright — see the Minecraft twin for why.
  IF NOT public.is_admin() AND NOT EXISTS (
    SELECT 1
      FROM (SELECT DISTINCT pl.group_id
              FROM public.seat_placements pl
              JOIN public.seats s ON s.id = pl.seat_id
             WHERE s.participant_id = p_participant_id) g
     WHERE EXISTS (SELECT 1
                     FROM public.group_members_now(g.group_id) m
                    WHERE m.participant_id = p_participant_id)
       AND (
         EXISTS (SELECT 1
                   FROM public.gedu_group_assignments ga
                  WHERE ga.group_id = g.group_id
                    AND ga.gedu_id  = (SELECT auth.uid())
                    AND ga.ended_at IS NULL)
         -- The substitution branch, byte for byte the Minecraft twin's — one
         -- roster editor serves both platforms, so widening one alone would
         -- ship a control that saves on a Minecraft group and refuses on a
         -- Roblox one.
         OR public.gedu_substitutes_group(g.group_id)
       )
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- Target must be a GAMER. A game account is a child's; an adult seat
  -- carries none and the roster renders that slot empty by design, so a row
  -- keyed to a customer would be an orphan the admin twin already refuses to
  -- write. The scope check above does not care about the target's role, so this
  -- stands on its own — and it binds an admin too.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles pr
     WHERE pr.id = p_participant_id
       AND pr.role = 'gamer'
  ) THEN
    RAISE EXCEPTION 'participant % is not a gamer', p_participant_id
      USING ERRCODE = 'check_violation';
  END IF;

  v_username := NULLIF(btrim(COALESCE(p_roblox_username, '')), '');
  -- Clearing the username clears the account id with it: an id without a name
  -- is a verified link to nothing. An omitted (or NULL) id alongside a name is
  -- the UNVERIFIED save — the calling route stores the name it was sent and
  -- takes the id only from its own server-side lookup, so a name Roblox could
  -- not resolve lands here with nothing beside it.
  v_user_id := CASE WHEN v_username IS NULL
                    THEN NULL
                    ELSE p_roblox_user_id
               END;

  INSERT INTO public.roblox_accounts (user_id, roblox_username, roblox_user_id)
  VALUES (p_participant_id, v_username, v_user_id)
  ON CONFLICT (user_id) DO UPDATE
    SET roblox_username = EXCLUDED.roblox_username,
        roblox_user_id  = EXCLUDED.roblox_user_id;

  RETURN jsonb_build_object(
    'participant_id',  p_participant_id,
    'roblox_username', v_username,
    'roblox_user_id',  v_user_id
  );
END;
$$;

COMMENT ON FUNCTION public.set_group_member_roblox(p_participant_id uuid, p_roblox_username text, p_roblox_user_id bigint) IS 'Set a group member''s Roblox username + resolved account id, scoped to participants in a group now (group_members_now) that the calling gedu holds a current assignment period on. The Roblox twin of set_group_member_minecraft, and identical to it in every respect but the key''s type: Roblox''s id is an int64, so the account-id parameter is a DEFAULTed bigint rather than a text column carrying an '''' sentinel, and omitting it is how an unverified save is expressed. The Roblox lookup happens in the calling route (neither Roblox API is reachable from a browser), so an id arriving here was resolved server-side and its presence is the whole of "verified". Clearing the username clears the id with it. In practice the target is always a child: an adult seat carries no linked game account and the roster row shows that slot empty by design. Open to an ADMIN as well as to the currently assigned gedu, in the same shape as its Minecraft twin — the admin group details page renders one roster editor serving both platforms, so admitting one alone would ship a control that works on a Minecraft group and refuses on a Roblox one. An admin passes the group half outright and is exempt from nothing else. The group half also admits a LIVE SUBSTITUTION, in the same shape as its Minecraft twin, and for the same reason: one roster editor serves both platforms.';

REVOKE ALL ON FUNCTION public.set_group_member_roblox(p_participant_id uuid, p_roblox_username text, p_roblox_user_id bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_group_member_roblox(p_participant_id uuid, p_roblox_username text, p_roblox_user_id bigint) TO authenticated;
GRANT ALL ON FUNCTION public.set_group_member_roblox(p_participant_id uuid, p_roblox_username text, p_roblox_user_id bigint) TO service_role;

-- get_group_staff_overlay

CREATE OR REPLACE FUNCTION public.get_group_staff_overlay(p_group_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
  v_members      jsonb;
BEGIN
  -- Guard-first, in the shape set_group_notes established and the authorization
  -- spine reads: the role half admits an admin or a gedu and refuses everyone
  -- else on the first statement.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ownership half. An admin passes it outright; a gedu has to teach some
  -- group of this group's product.
  IF NOT public.is_admin()
     AND NOT public.gedu_teaches_group_product(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- The product type travels because the voice room has NO other route to it:
  -- /voice/group/[id] is passed a group id and a back link, VoiceRoomContext
  -- carries groupId and isModerator, and the token deliberately puts nothing
  -- staff-shaped on itself. The newcomer badge is a clubs-only PRESENTATION
  -- rule and when a member was placed is a FACT, so the fact is emitted unconditionally
  -- and the client applies the rule — one shared helper instead of the same
  -- decision baked into four RPCs.
  SELECT p.product_type INTO v_product_type
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = p_group_id;

  -- One entry per member of the group now (group_members_now), note or no
  -- note — the same map shape get_gedu_group_feed already uses for
  -- attendance. So the map's own keys name exactly the people a note may be
  -- written about, which is the seat-holder set the room needs; a separate ids
  -- array would be a second list of the same people to keep true. A participant
  -- id absent from the map — a visiting admin, the gedu themselves, a stale
  -- peer — simply gets no flair.
  --
  -- No join can fan a row out: gamer_group_notes and gamer_group_creations are
  -- each keyed on exactly (group_id, participant_id) and profiles.id is a
  -- primary key.
  SELECT COALESCE(jsonb_object_agg(m.participant_id, jsonb_build_object(
           'placed_at',                  m.placed_at,
           'note',                       n.note,
           'note_updated_by_first_name', ed.first_name,
           -- Always an array, never null: absence of a row means an empty
           -- list, and the reader should not have to know that.
           'creations',                  COALESCE(cr.creations, '[]'::jsonb)
         )), '{}'::jsonb)
    INTO v_members
    FROM public.group_members_now(p_group_id) m
    LEFT JOIN public.gamer_group_notes n
           ON n.group_id       = p_group_id
          AND n.participant_id = m.participant_id
    LEFT JOIN public.profiles ed ON ed.id = n.updated_by
    LEFT JOIN public.gamer_group_creations cr
           ON cr.group_id       = p_group_id
          AND cr.participant_id = m.participant_id;

  RETURN jsonb_build_object(
    'product_type', v_product_type,
    'members',      v_members
  );
END;
$$;

COMMENT ON FUNCTION public.get_group_staff_overlay(p_group_id uuid) IS 'The staff-only marks for the members of one group now (group_members_now), in one document: product_type, and a map keyed by participant id whose entries carry placed_at (when the member''s open placement in the group began), note, note_updated_by_first_name and creations. Open to an ADMIN or to any gedu assigned to any group of the group''s product, guard-first on assert_role with the ownership question as a second 42501 — the same shape set_group_notes uses. Built for the voice room, which has no other route to these marks: staff-only data must never ride the Daily token or user_name, because that channel is broadcast to every peer including children. A refused caller means the flair is gated by data access rather than by a viewer prop. Note that `creations` is the one entry here that is NOT staff-only — the gamer''s own family reads the same list on their product page — but it rides this document because the per-gamer dialog is identical in every mount, including in-session. It is emitted as [] rather than null when there is no row, because a list has a real empty value where a note does not. product_type is on the document because the room knows only a group id, and the clubs-only newcomer rule is applied client-side from it. Every member appears whether or not they have a note or a creation, so the map''s keys are the seat-holder set. An unknown group id returns a null-shaped document to an admin rather than raising.';

REVOKE ALL ON FUNCTION public.get_group_staff_overlay(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_group_staff_overlay(p_group_id uuid) TO authenticated;

-- get_trainee_group_overlay

CREATE OR REPLACE FUNCTION public.get_trainee_group_overlay(p_group_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
  v_members      jsonb;
BEGIN
  -- Guard-first, in the shape get_group_staff_overlay uses: an admin or a gedu
  -- past the first statement, everyone else refused on it.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ownership half. A gedu reads this only for a group they hold a
  -- trainee seat on — an assigned gedu reads the staff overlay instead. An
  -- admin passes outright, so the trainee's view can be previewed.
  IF NOT public.is_admin()
     AND NOT public.gedu_trains_group(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT p.product_type INTO v_product_type
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = p_group_id;

  -- The staff overlay's map, one entry per member of the group now, with the
  -- note's text and editor replaced by whether a note exists, and the
  -- creations empty: a gamer sees only their own.
  SELECT COALESCE(jsonb_object_agg(m.participant_id, jsonb_build_object(
           'placed_at',       m.placed_at,
           -- A note row exists only while it holds text (the table's CHECK).
           'has_note',        (n.participant_id IS NOT NULL),
           'creations',       '[]'::jsonb
         )), '{}'::jsonb)
    INTO v_members
    FROM public.group_members_now(p_group_id) m
    LEFT JOIN public.gamer_group_notes n
           ON n.group_id       = p_group_id
          AND n.participant_id = m.participant_id;

  RETURN jsonb_build_object(
    'product_type', v_product_type,
    'members',      v_members
  );
END;
$$;

COMMENT ON FUNCTION public.get_trainee_group_overlay(p_group_id uuid) IS 'The trainee''s twin of get_group_staff_overlay, for the voice room of the group they shadow: product_type, and a map keyed by participant id with one entry per member of the group now (group_members_now) carrying placed_at, `has_note` (whether a staff note exists, never its text or its editor) and `creations` always []. So the room draws a trainee the same note buttons, lit where a note exists, and the same newcomer badges an assigned gedu sees, and the dialog behind a button opens with the note withheld. Guard-first on assert_role (an admin or a gedu), then gedu_trains_group as a second 42501: a trainee reads their own group only, an assigned gedu reads the staff overlay instead. An admin passes outright, to preview the trainee''s view. Nothing on it is contact data.';

REVOKE ALL ON FUNCTION public.get_trainee_group_overlay(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trainee_group_overlay(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_trainee_group_overlay(p_group_id uuid) TO service_role;

-- gedu_assigned_products

CREATE OR REPLACE FUNCTION public.gedu_assigned_products(p_gedu_id uuid) RETURNS TABLE(group_id uuid, product jsonb, group_count integer, participant_count integer, kind text, substitution_date date, substitution_cancelled boolean, upcoming_sessions jsonb, substitution_starts_at timestamp with time zone, substitution_ends_at timestamp with time zone, last_session_date date)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Four arms, discriminated by `kind`: a CURRENT ASSIGNMENT (one row per
  -- current period, `substitution_date` null), an unexpired SUBSTITUTION (one
  -- row per substituted date, `substitution_date` set), a TRAINEE seat, and an
  -- ENDED ASSIGNMENT still in its window (one row per group). They share every
  -- product fact, which is why they are one RPC — the card the dashboard draws
  -- differs in its chrome, not in the facts it needs — and every arm states the
  -- product through the same shell every substitution surface uses.
  RETURN QUERY
  SELECT
    a.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    (
      SELECT count(*)::integer
        FROM public.seats s
       WHERE s.product_id = p.id
         AND public.is_live_seat(s.started_at, s.ended_at)
    ),
    'assignment'::text,
    NULL::date,
    false,
    public.group_upcoming_planned_sessions(a.group_id),
    NULL::timestamptz,
    NULL::timestamptz,
    NULL::date
  FROM public.gedu_group_assignments a
  JOIN public.products p ON p.id = a.product_id
  WHERE a.gedu_id = p_gedu_id
    AND a.ended_at IS NULL

  UNION ALL

  -- The gedu's UNEXPIRED substitutions: one row per substituted (group, date) the gedu
  -- still holds. `gedu_holds_unexpired_substitution` carries the whole of that — it is
  -- keyed to the gedu asked about, requires the holder to still be certified, and applies
  -- the window's END — so nothing here restates any of it. The status test
  -- beside it is not redundant either: it is what makes the join read as "a
  -- substituted request", and the predicate then decides whether it is still
  -- current.
  --
  -- Deliberately NOT gedu_substitutes_session, which would also require the session
  -- to be within 48 hours: this is the row the substitution card on My SOG is drawn
  -- from, and a sub has to see the afternoon they accepted from the moment it
  -- is theirs, not from the moment they can open the group. The workspace the
  -- card links to is the thing that stays shut, and it is gated on
  -- gedu_substitutes_session like every other access surface.
  SELECT
    r.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    (
      SELECT count(*)::integer
        FROM public.seats s
       WHERE s.product_id = p.id
         AND public.is_live_seat(s.started_at, s.ended_at)
    ),
    'substitution'::text,
    r.session_date,
    -- Asked of the substituted date itself: the card stands for days after
    -- its date, so the flag has to hold once the date is behind today.
    public.group_session_is_cancelled(r.group_id, r.session_date),
    -- A substitution is one afternoon, not a run: its card and the picker read
    -- the substituted session's own instants below, never the group's plan.
    '[]'::jsonb,
    lower(sw.session_window),
    upper(sw.session_window),
    NULL::date
  FROM public.session_substitution_requests r
  JOIN public.product_groups g ON g.id = r.group_id
  JOIN public.products p       ON p.id = g.product_id
  -- NULL on a date the plan no longer has: the card then states the date alone.
  CROSS JOIN LATERAL public.derive_group_session_window(r.group_id, r.session_date) AS sw(session_window)
  WHERE r.substitute_id = p_gedu_id
    AND r.status     = 'substituted'::public.substitution_request_status
    AND public.gedu_holds_unexpired_substitution(p_gedu_id, r.group_id, r.session_date)

  UNION ALL

  -- The gedu's TRAINEE seats, one row per seat, shaped like an assignment
  -- row. The card links to the trainee's own workspace.
  SELECT
    t.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    (
      SELECT count(*)::integer
        FROM public.seats s
       WHERE s.product_id = p.id
         AND public.is_live_seat(s.started_at, s.ended_at)
    ),
    'trainee'::text,
    NULL::date,
    false,
    public.group_upcoming_planned_sessions(t.group_id),
    NULL::timestamptz,
    NULL::timestamptz,
    NULL::date
  FROM public.gedu_group_trainees t
  JOIN public.products p ON p.id = t.product_id
  WHERE t.gedu_id = p_gedu_id

  UNION ALL

  -- The gedu's ENDED assignments still in their window: one row per group,
  -- however many ended periods (a role change) the gedu held it in, dated by
  -- the latest session still open to them. A gedu current on the group gets
  -- no row here: gedu_unexpired_ended_assignment_dates is empty for them.
  SELECT
    e.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    (
      SELECT count(*)::integer
        FROM public.seats s
       WHERE s.product_id = p.id
         AND public.is_live_seat(s.started_at, s.ended_at)
    ),
    'ended_assignment'::text,
    NULL::date,
    -- A cancelled date never holds the window, so the date below never is.
    false,
    -- The run is no longer theirs: no plan.
    '[]'::jsonb,
    lower(sw.session_window),
    upper(sw.session_window),
    last_open.session_date
  FROM (
    SELECT DISTINCT a.group_id, a.product_id
      FROM public.gedu_group_assignments a
     WHERE a.gedu_id = p_gedu_id
       AND a.ended_at IS NOT NULL
  ) e
  JOIN public.products p ON p.id = e.product_id
  CROSS JOIN LATERAL (
    SELECT max(d.session_date) AS session_date
      FROM public.gedu_unexpired_ended_assignment_dates(p_gedu_id, e.group_id) d
  ) last_open
  CROSS JOIN LATERAL public.derive_group_session_window(e.group_id, last_open.session_date) AS sw(session_window)
  WHERE last_open.session_date IS NOT NULL;
END;
$$;

COMMENT ON FUNCTION public.gedu_assigned_products(p_gedu_id uuid) IS 'Every product the given gedu has a seat on, one row per seat, with the product as session_product_document describes it — the one shell every substitution surface shares, slots included — how many groups it has and how many seats are live on it now (participant_count, is_live_seat, placed in a group or not — a seat may be held by an adult as well as by a child). FOUR KINDS OF SEAT, discriminated by `kind`: an `assignment` row per CURRENT gedu_group_assignments period, with `substitution_date` null; a `substitution` row per UNEXPIRED substitution date, with `substitution_date` set — a `substituted` request whose holder is still certified and whose window has not closed, which is the whole of what gedu_holds_unexpired_substitution decides; a `trainee` row per gedu_group_trainees seat, shaped like an assignment row (substitution_date null, substitution_cancelled false); and an `ended_assignment` row per group the gedu was taken off and still holds through gedu_unexpired_ended_assignment_dates — some session they were expected at in an ended period whose substitute window is still open, while they are still certified — with `last_session_date` the latest such date, never for a group the gedu is current on. gedu_holds_unexpired_substitution rather than gedu_substitutes_session, and the difference is the point: this read draws the substitution CARD on My SOG, which stands from approval, where the workspace the card links to opens 48 hours before the substituted session. A substitution row therefore reaches a sub who cannot yet open the group, and carries nothing that would not be theirs to read then: the product shell, a date, two head counts; `substitution_cancelled` — whether the substituted date itself is cancelled (group_session_is_cancelled), asked of the date because the substitution card stands for days after it, and false on the other kinds; and `substitution_starts_at`/`substitution_ends_at` — the instants of the session the row is dated by (the substituted date, or an ended assignment''s `last_session_date`), derive_group_session_window''s bounds, NULL where the plan has no session on the date and NULL on the other kinds. `upcoming_sessions` is the standing seat''s group''s plan (group_upcoming_planned_sessions: {session_date, starts_at, ends_at, cancelled} from the day before the product-local today to the group''s plan horizon), which the card names its next session from and the absence picker lists; the empty array on a substitution or an ended row, neither of which is a run. `last_session_date` is NULL on every kind but `ended_assignment`. One RPC rather than four because the kinds share every product fact and the dashboard card differs in its chrome rather than in the facts it needs.';

REVOKE ALL ON FUNCTION public.gedu_assigned_products(p_gedu_id uuid) FROM PUBLIC;

-- gedu_assignment_summaries

CREATE OR REPLACE FUNCTION public.gedu_assignment_summaries(p_gedu_id uuid, p_epoch_date date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN

  RETURN COALESCE((
    -- The gedu's SEATS on groups. Everything below the union is written
    -- against a (product, group) pair and a possible substitution DATE, and
    -- does not care which arm produced them.
    --
    --   * `assignment` — one row per CURRENT gedu_group_assignments period,
    --     with `substitution_date` null.
    --   * `substitution`      — one row per UNEXPIRED substitution date.
    --     gedu_holds_unexpired_substitution carries the whole of that: keyed to
    --     the gedu asked about, the holder still certified, and the window's END not yet
    --     passed. Deliberately not gedu_substitutes_session, which would also
    --     require the session to be within 48 hours — this arm feeds the substitution
    --     card a sub reads on My SOG, which exists from approval, where the
    --     workspace it links to opens at T-48h.
    --   * `ended_assignment` — one row per group the gedu was taken off and
    --     still holds through an ended assignment in its window
    --     (gedu_unexpired_ended_assignment_dates is empty for a gedu current
    --     on the group, so a role change or a re-add draws no second card).
    --
    -- `gedu_id` is carried through rather than dropped so the closing
    -- `WHERE a.gedu_id = p_gedu_id` still reads as the statement it always was.
    WITH seat AS (
      SELECT a0.product_id,
             a0.group_id,
             a0.gedu_id,
             'assignment'::text AS kind,
             NULL::date         AS substitution_date
        FROM public.gedu_group_assignments a0
       WHERE a0.gedu_id = p_gedu_id
         AND a0.ended_at IS NULL
      UNION ALL
      SELECT g0.product_id,
             r0.group_id,
             r0.substitute_id AS gedu_id,
             'substitution'::text  AS kind,
             r0.session_date AS substitution_date
        FROM public.session_substitution_requests r0
        JOIN public.product_groups g0 ON g0.id = r0.group_id
       WHERE r0.substitute_id = p_gedu_id
         AND r0.status     = 'substituted'::public.substitution_request_status
         AND public.gedu_holds_unexpired_substitution(p_gedu_id, r0.group_id, r0.session_date)
      UNION ALL
      --   * `trainee` — one row per gedu_group_trainees seat. It owes nothing
      --     (see the attention count below).
      SELECT t0.product_id,
             t0.group_id,
             t0.gedu_id,
             'trainee'::text AS kind,
             NULL::date      AS substitution_date
        FROM public.gedu_group_trainees t0
       WHERE t0.gedu_id = p_gedu_id
      UNION ALL
      SELECT e0.product_id,
             e0.group_id,
             p_gedu_id AS gedu_id,
             'ended_assignment'::text AS kind,
             NULL::date               AS substitution_date
        FROM (
          SELECT DISTINCT ea.product_id, ea.group_id
            FROM public.gedu_group_assignments ea
           WHERE ea.gedu_id = p_gedu_id
             AND ea.ended_at IS NOT NULL
        ) e0
       WHERE EXISTS (
               SELECT 1
                 FROM public.gedu_unexpired_ended_assignment_dates(p_gedu_id, e0.group_id)
             )
    )
    SELECT jsonb_agg(
             jsonb_build_object(
               'product_id',              a.product_id,
               'group_id',                a.group_id,
               'group_name',              g.name,
               -- Which kind of seat this row is, and on which date when it is a
               -- substitution. The dashboard rollup keys on (product, group) and a
               -- substitution card's identity is (group, date) — one card per substituted
               -- date, standing from approval until the substitution expires.
               'kind',                    a.kind,
               'substitution_date',            a.substitution_date,
               -- The count is every seat in the group now (group_members_now),
               -- and one of those can be an adult — which is why it is named
               -- for the participant rather than for a gamer.
               --
               -- It is the WHOLE group now and stays that way. "How many
               -- gamers are in my group" is a fact about the group today, not
               -- about any one occurrence — the per-occurrence expected size
               -- that condition (1) uses is derived separately below and must
               -- never be routed through this value.
               'group_participant_count', roster.roster_size,
               'site_name',               site.name,
               'attention_count',         COALESCE(owed.owed_count, 0)
             )
             ORDER BY g.name, a.kind, a.substitution_date
           )
      FROM seat a
      JOIN public.product_groups g ON g.id = a.group_id
      JOIN public.products p       ON p.id = a.product_id

      -- The venue, in-person and hybrid products only (see get_gedu_group_feed).
      LEFT JOIN LATERAL (
        SELECT l.name
          FROM public.locations l
         WHERE l.id = p.location_id AND p.delivery_mode <> 'online'
      ) AS site ON true

      CROSS JOIN LATERAL (
        SELECT COUNT(*)::integer AS roster_size
          FROM public.group_members_now(g.id)
      ) AS roster

      -- The run's FINAL session this group has not cancelled, which is the
      -- only session the creations condition below can attach to. NULL for an
      -- open-ended product, and NULL for a run whose plan holds nothing at
      -- all; either way the equality below never holds and nothing ever owes.
      CROSS JOIN LATERAL (
        SELECT public.group_final_session_date(g.id) AS session_date
      ) AS final_occurrence

      LEFT JOIN LATERAL (
        SELECT COUNT(*)::integer AS owed_count
          FROM (
            -- Occurrences the plan holds, floored at max(product start,
            -- epoch) and bounded above by "has actually finished".
            --
            -- The epoch floors THIS COUNT and nothing else. A pre-epoch session
            -- is fully recordable — a gedu may take its attendance and write it
            -- up — it simply never becomes work the platform asks for. That is
            -- why the write validator has no epoch floor of its own.
            SELECT planned.session_date
              FROM public.planned_session_dates(
                     p.id,
                     GREATEST(p.start_date, p_epoch_date),
                     (now() AT TIME ZONE p.timezone)::date
                   ) AS planned
             WHERE planned.ends_at <= now()
            UNION
            -- Rows the schedule no longer projects still count: a session
            -- orphaned by a weekday move is history, and history that is
            -- missing marks is still owed.
            SELECT gs.session_date
              FROM public.group_sessions gs
             WHERE gs.group_id = g.id
               AND gs.ends_at <= now()
               AND gs.session_date >= COALESCE(p_epoch_date, DATE '0001-01-01')
               AND gs.session_date >= p.start_date
          ) AS occurrence

          -- The occurrence's register — who the session was FOR: everybody
          -- placed in the group at some point during it
          -- (group_placements_during over group_session_starts_at and
          -- group_session_ends_at, the stored row's instants where the
          -- occurrence has a row and the plan's otherwise), whether or not
          -- they are in the group now. One set per occurrence, and the same
          -- set whichever arm of the union above produced it: the union is
          -- deliberately keyed on the date alone, and the instants are
          -- resolved here.
          --
          -- Separate from roster.roster_size on purpose: that one is the
          -- group now and answers the dashboard card's headcount, which is not
          -- a per-occurrence question. This one also answers the empty-group
          -- exemption below, which is.
          CROSS JOIN LATERAL (
            SELECT COALESCE(array_agg(DISTINCT r.participant_id), '{}'::uuid[]) AS participant_ids
              FROM public.group_placements_during(
                     g.id,
                     public.group_session_starts_at(g.id, occurrence.session_date),
                     public.group_session_ends_at(g.id, occurrence.session_date)
                   ) r
          ) AS register

          CROSS JOIN LATERAL (
            SELECT cardinality(register.participant_ids) AS expected_size
          ) AS expected

         -- A session nobody in the group was expected at owes nothing: there
         -- was no register to take and no family to write to. Measured on the
         -- members on THIS occurrence's register rather than the group now,
         -- so a group whose first members were placed after its first weeks
         -- had run does not owe a report and a mail for the weeks before them.
         -- An empty group falls out of the same test.
         WHERE expected.expected_size > 0
           -- A TRAINEE seat owes nothing: the register, the report, the mail
           -- and the creations are the staff's work, not the trainee's, so its
           -- count is 0 without being computed.
           AND a.kind <> 'trainee'
           -- A SUBSTITUTION row owes ONE date: the one it substitutes for. The four conditions
           -- below are untouched and simply see a set of one occurrence, which
           -- is what "the same code path, restricted to that date" means — no
           -- second computation, and in particular the creations condition (4)
           -- fires for a substitution only when the substitution date really is the run's
           -- final occurrence. An ASSIGNMENT row sees every occurrence, as
           -- before.
           AND (a.substitution_date IS NULL OR occurrence.session_date = a.substitution_date)
           -- A gedu owes only the sessions they were EXPECTED at
           -- (gedu_is_expected_at_session), whichever kind of seat this row
           -- is: one inside a period of theirs on the group, or the one they
           -- substitute — and never a date they filed a non-withdrawn request
           -- on, whether it is still open, already substituted, or a sub-of-sub
           -- chain's second link: they have said they cannot be there. So a
           -- gedu added mid-run owes nothing from before they were, and one
           -- taken off owes nothing from after. This has a TWIN IN TYPESCRIPT
           -- (see the comment below on the four conditions) and the twin
           -- learns the same rule.
           AND public.gedu_is_expected_at_session(p_gedu_id, g.id, occurrence.session_date)
           -- An ENDED row owes only the sessions still open to the gedu: one
           -- whose window has closed is out of their reach, and a count they
           -- cannot clear is no use to them.
           AND (a.kind <> 'ended_assignment'
                OR public.gedu_holds_unexpired_ended_assignment(p_gedu_id, g.id, occurrence.session_date))
           -- Cancellation: a cancelled session owes nothing — nothing ran, so
           -- there is no register, report or mail to ask for, and a record
           -- kept under the cancellation is frozen rather than owed — and
           -- stays so when the stored-row arm reaches it on a date the
           -- schedule no longer projects, because a cancellation over a
           -- record stays in effect. This has the same TypeScript twin as the
           -- rule above, and it learns it too.
           AND NOT public.group_session_is_cancelled(g.id, occurrence.session_date)
           -- "Needs attention" is FOUR questions joined by OR, and any one
           -- alone keeps the session on the list.
           --
           -- This derivation has a TWIN IN TYPESCRIPT — the gedu feed's
           -- entry-state module, which decides the same thing for the card
           -- from the feed document — and the two must agree, or the dashboard
           -- badge counts a session the card calls finished. Changing either
           -- half means changing both, in the same commit. That includes the
           -- CREATIONS condition (4) below — which is scoped by the same
           -- register (1) is — and which members a session is FOR at all:
           -- the TS side applies the same overlap rule to the same placement
           -- periods, in both conditions.
           AND (
             -- (1) Somebody on this session's register has no answer yet.
             -- Both sides of the comparison are scoped the same way: marks are
             -- counted only for members on the register, and they are compared
             -- against how many members it holds.
             --
             -- Comparing every mark against the group now instead would mean
             -- that placing a member into a group reopens every session in its
             -- history, with no way to clear the alert but to record an
             -- absence that never happened, and that a member who left stops
             -- being asked about sessions they were placed for.
             (
               SELECT COUNT(*)
                 FROM public.session_attendance att
                 JOIN public.group_sessions gs2 ON gs2.id = att.session_id
                WHERE gs2.group_id     = g.id
                  AND gs2.session_date = occurrence.session_date
                  AND att.participant_id = ANY (register.participant_ids)
             ) < expected.expected_size
             -- (2) Nothing has been written for the families. NOT EXISTS rather
             -- than a LEFT JOIN's NULL test, so a date with no materialized row
             -- at all — the common case for a session nobody has touched — is
             -- the same answer as a row holding a blank report.
             --
             -- Unscoped by who had joined, and that is right: a session owes the
             -- families a write-up whoever was in the room.
             OR NOT EXISTS (
               SELECT 1
                 FROM public.group_sessions gs3
                WHERE gs3.group_id     = g.id
                  AND gs3.session_date = occurrence.session_date
                  AND btrim(COALESCE(gs3.report, ''), E' \t\r\n\v\f') <> ''
             )
             -- (3) The families have not been told it is there.
             -- Writing the report is half the job; a report nobody was mailed
             -- about is a report nobody reads, so a session stays owed until
             -- the send has been claimed.
             --
             -- NOT EXISTS again, for the same reason as (2): a date with no
             -- materialized row is the same answer as a row that was never
             -- mailed, and neither is a LEFT JOIN's three-valued NULL test.
             OR NOT EXISTS (
               SELECT 1
                 FROM public.group_sessions gs4
                WHERE gs4.group_id     = g.id
                  AND gs4.session_date = occurrence.session_date
                  AND gs4.report_emailed_at IS NOT NULL
             )
             -- (4) The FINAL session of a product that requires creations, with
             -- somebody who has none: on that session's register — the same
             -- register (1) counts — and in the group now. Creations are part
             -- of the last session's work, so this fires on exactly one
             -- occurrence per run and only once that occurrence has finished —
             -- which is free, because every member of this set has finished.
             --
             -- On the register, because a gedu owes a creation for every gamer
             -- who was in the group at the time of the last session, so a seat
             -- placed into the group after that session owes nothing and
             -- cannot reopen a run that was square. In the group now, because
             -- a creation can be filed only for a member still in it (the
             -- write's target check, group_members_now): a member who has left
             -- owes nothing, in both twins.
             --
             -- A group nobody was expected at on the final session — empty, or
             -- every placement postdating it — is already excluded by the
             -- expected_size guard above, so nothing here has to restate it.
             --
             -- A row IS a creation: the table's CHECK refuses an empty array and
             -- the write RPC deletes the row instead of storing one, so "no row"
             -- is the only empty there is.
             OR (
               p.requires_gamer_creations
               AND occurrence.session_date = final_occurrence.session_date
               AND EXISTS (
                 SELECT 1
                   FROM public.group_members_now(g.id) m
                  WHERE m.participant_id = ANY (register.participant_ids)
                    AND NOT EXISTS (
                      SELECT 1
                        FROM public.gamer_group_creations c
                       WHERE c.group_id       = g.id
                         AND c.participant_id = m.participant_id
                    )
               )
             )
           )
      ) AS owed ON true

     WHERE a.gedu_id = p_gedu_id
  ), '[]'::jsonb);
END;
$$;

COMMENT ON FUNCTION public.gedu_assignment_summaries(p_gedu_id uuid, p_epoch_date date) IS 'One row per gedu seat for the dashboard cards — a CURRENT assignment period, a substitution date, a trainee seat, or a group the gedu was taken off and still holds through an ended assignment in its window — group name, that group''s participant count (the seats in it now, group_members_now — a seat may be held by an adult as well as by a child), the venue name on in-person and hybrid products, and how many past sessions still need attention. A finished session on or after the epoch counts until ALL of: the register is in, a family-facing report is written, the mail telling the families it is there has been sent, and — on the run''s FINAL session of a product with requires_gamer_creations set — every member on that session''s register who is still in the group has at least one creation. A session''s REGISTER is everybody placed in the group at some point during it — group_placements_during over group_session_starts_at and group_session_ends_at — whether or not they are in the group now, so a member who has since left or moved is still owed on the sessions they were placed for, and one placed after a session is not. The register condition compares the marks of the members on the register against how many it holds. group_participant_count deliberately keeps measuring the whole group now — a card''s headcount is not a per-occurrence question. The empty-group exemption is: an occurrence whose register is empty owes nothing at all, so a group whose first members were placed after its first sessions had run owes no register, report or mail for those sessions. The report and mail conditions are unscoped because a session owes those whoever was in the room. The creations condition is scoped by the same register, so a seat placed into the group after the final session owes nothing, and narrowed to members still in the group, because a creation can be filed only for one (set_gamer_group_creations): a member who has left owes nothing. The final session is group_final_session_date: the last planned date on or before end_date that the group has not cancelled, derived rather than stored — so a cancelled last session hands the creations condition to the one before it; an open-ended product (end_date NULL) has none and therefore never owes creations, which is documented behaviour rather than an error. A gedu owes only the occurrences they were EXPECTED at (gedu_is_expected_at_session): inside an assignment period of theirs on the group or the date they substitute, and never a date they filed a non-withdrawn request on — so a gedu added mid-run owes nothing from before their period began and one taken off nothing from after it ended. A CANCELLED occurrence is never owed, by group_session_is_cancelled — including a cancelled record the schedule no longer projects, which the stored-row arm would otherwise reach: nothing ran, and a record kept under a cancellation is frozen. The badge''s unit is the SESSION: it counts sessions needing attention, and the final one simply has one more way to need it. The enforcement epoch travels in as an argument because it is a code constant, not a column. This count has a twin in TypeScript — the gedu feed''s entry-state derivation, which answers the same question for one card — and the two must be changed together, on all four conditions, on who a session is for (the TS twin applies the same overlap rule to the placement periods get_gedu_group_feed carries), which scopes two of them, and on whether the viewer was expected at it. A SECOND KIND OF SEAT feeds the same machinery: a `substitution` row per substitution date, carrying `kind` and `substitution_date`, whose owed count is the same four conditions applied to a set of one occurrence — so it is 0 or 1 and never a term''s worth. That arm asks gedu_holds_unexpired_substitution rather than gedu_substitutes_session: the card stands from approval, where the workspace behind it opens 48 hours before the substituted session, and a card that waited for the workspace would hide from a sub the afternoon they had agreed to take. A substitution still locked owes nothing by construction, because every occurrence this count ranges over has already ended. A FOURTH KIND, `ended_assignment`: a row per group on which gedu_unexpired_ended_assignment_dates is non-empty — the gedu held it in an ended period, holds no current one, is still certified, and some session they were expected at there still has its substitute window open — with substitution_date null, whose owed count is the same four conditions over just those still-open sessions. A THIRD KIND, `trainee`: a row per gedu_group_trainees seat with substitution_date null, the group name, participant count and venue name like an assignment row, and an attention_count that is always 0 — what a session owes is the staff''s work, so no staff-only aggregate is computed for a trainee seat.';

REVOKE ALL ON FUNCTION public.gedu_assignment_summaries(p_gedu_id uuid, p_epoch_date date) FROM PUBLIC;

-- get_gedu_group_feed

CREATE OR REPLACE FUNCTION public.get_gedu_group_feed(p_group_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
  v_product    jsonb;
  v_group      jsonb;
  v_site       jsonb;
  v_roster     jsonb;
  v_placements jsonb;
  v_sessions   jsonb;
  v_gedus      jsonb;
  v_substitutions     jsonb;
  v_cancellations     jsonb;
  v_trainees          jsonb;
  v_temporary_seat    jsonb;
  v_viewer     uuid    := (SELECT auth.uid());
  v_is_admin   boolean;
  v_start_date date;
  v_horizon    date;
BEGIN
  -- Guard-first, in the shape set_group_notes established and the authorization
  -- spine reads: the role half admits an admin or a gedu and refuses everyone
  -- else on the first statement.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ownership half. An admin passes it outright — the admin group details
  -- page renders this same document for any group of any product, which is what
  -- makes it the same surface as the gedu workspace rather than a second one.
  --
  -- For a GEDU this is unchanged: v1 shows them only their OWN group's feed.
  -- Peer-group feeds are not a schema restriction — relaxing this to "any group
  -- on a product the caller is assigned to" is a change to this predicate alone,
  -- and nothing downstream assumes the caller teaches the group they are
  -- reading, which is exactly what the admin path above now relies on.
  v_is_admin := public.is_admin();

  IF NOT v_is_admin
     AND NOT public.gedu_teaches_group(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT g.product_id, p.start_date INTO v_product_id, v_start_date
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = p_group_id;

  -- The plan's span, which the holiday breaks share.
  v_horizon := public.session_plan_horizon(v_product_id, p_group_id);

  SELECT jsonb_build_object(
    'id',           p.id,
    'product_type', p.product_type,
    'timezone',     p.timezone,
    'start_date',   p.start_date,
    'end_date',     p.end_date,
    'delivery_mode', p.delivery_mode,
    'voice_room_mode', p.voice_room_mode,
    'external_voice_url', p.external_voice_url,
    -- Gedu-only, and stored somewhere only this function and an admin can
    -- reach. This document is never served to a parent or a gamer.
    'material_url', psd.material_url,
    -- Staff-facing only, and the one thing a client needs before it can
    -- decide that the final session owes creations: the condition is derived on
    -- the client from this flag, the schedule and the roster's creations, so no
    -- document carries an "owed" field of its own.
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ) ORDER BY pt.locale)
        FROM public.product_translations pt WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM public.products p
  LEFT JOIN public.product_staff_details psd ON psd.product_id = p.id
  WHERE p.id = v_product_id;

  SELECT jsonb_build_object(
    'id',          g.id,
    'name',        g.name,
    'public_note', g.public_note,
    'gedu_note',   g.gedu_note
  )
  INTO v_group
  FROM public.product_groups g WHERE g.id = p_group_id;

  -- The venue, on in-person and hybrid products. An online municipality club carries a
  -- location_id too (a municipality, by CHECK), so "has a location" is the
  -- wrong test and would put a site-notes panel on a club that has no building.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes,
    'gedu_note',   ssd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd       ON sd.location_id  = l.id
  LEFT JOIN public.site_staff_details ssd ON ssd.location_id = l.id
  WHERE p.id = v_product_id
    AND p.delivery_mode <> 'online';

  -- The roster: the members of the group now (group_members_now). Who was
  -- on a past session's register is the `placements` list below, not this.
  -- `seat_started_at` travels with each row so the client can tell someone
  -- who joined last week from one who has been here all term.
  --
  -- The identity key is `participant_id`. Every row on this roster is whoever
  -- holds the seat, and that can be an adult — the
  -- birth year and month / gender / game-account columns below simply come back NULL
  -- for one, which is the deliberate empty the row renders rather than a gap.
  --
  -- Both platforms travel, and neither implies the other: a child may
  -- have given one handle, both, or none. Which one a surface draws is decided
  -- by the product's topic, which this document does not carry — the page takes
  -- it from get_gedu_assigned_product.
  --
  -- `seat_started_at` and `placed_at` answer two different questions and
  -- both travel: the first is when the member's seat on the PRODUCT began,
  -- the second when it entered THIS GROUP, and a member moved between two
  -- groups of one product has a fresh second and an unchanged first.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'first_name'), '[]'::jsonb)
    INTO v_roster
    FROM (
      SELECT jsonb_build_object(
        'participant_id',     m.participant_id,
        'first_name',         gmp.first_name,
        'seat_started_at',    m.seat_started_at,
        'birth_year',         gprof.birth_year,
        'birth_month',        gprof.birth_month,
        'gender',             gprof.gender,
        'minecraft_username', mca.minecraft_username,
        'minecraft_uuid',     mca.minecraft_uuid,
        'roblox_username',    rba.roblox_username,
        'roblox_user_id',     rba.roblox_user_id,
        -- Every gamer account is created by a parent who signed up with an
        -- email, so on a CHILD row this is non-null in practice. An ADULT row
        -- has no parent link at all, so it is NULL there and the wire contract
        -- allows it — the address for that row is the one below.
        'parent_email', (
          SELECT pp.email
            FROM public.parent_gamer pgm
            JOIN public.profiles pp ON pp.id = pgm.parent_id
           WHERE pgm.gamer_id = m.participant_id
           ORDER BY pgm.created_at ASC NULLS LAST, pgm.id ASC
           LIMIT 1
        ),
        -- The adult's own address, and NULL on every child row. Deliberately
        -- not "the participant's email whoever they are": a gamer's profile
        -- email is the synthetic @gamer.sogverse.internal handle, which is not
        -- a mailbox and must never reach a copy-email affordance. The role
        -- check is what makes "adult seat" mean the ROLE, not id
        -- equality alone: a hand-written row with a gamer's id transposed into
        -- customer_id satisfies the equality but is not a customer, and yields
        -- NULL here rather than leaking the synthetic handle.
        'participant_email',
          CASE WHEN m.participant_id = m.customer_id
                AND gmp.role = 'customer' THEN gmp.email END,
        -- The staff-only flair, in parity with
        -- get_gedu_assigned_product's roster — the two shapes are kept
        -- identical on purpose, and this is the copy the page renders.
        -- placed_at is when the member's open placement in this group began.
        'placed_at',                  m.placed_at,
        'note',                       gn.note,
        'note_updated_by_first_name', ned.first_name,
        -- The one field on this roster that is NOT staff-only: the
        -- member's own family reads the same list on their product page. It
        -- rides here because the roster is where the per-gamer dialog is opened
        -- from, and because the client derives the final session's fourth
        -- completeness condition by tallying it against this same roster.
        -- Always an array, never null.
        'creations',                  COALESCE(gc.creations, '[]'::jsonb)
      ) AS entry
        FROM public.group_members_now(p_group_id) m
        JOIN public.profiles gmp                ON gmp.id        = m.participant_id
        LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
        LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
        LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
        -- Keyed on exactly (group_id, participant_id), so this cannot fan the
        -- row out; profiles.id behind it is a primary key.
        LEFT JOIN public.gamer_group_notes gn
               ON gn.group_id       = p_group_id
              AND gn.participant_id = m.participant_id
        LEFT JOIN public.profiles ned           ON ned.id        = gn.updated_by
        -- Same key, same guarantee.
        LEFT JOIN public.gamer_group_creations gc
               ON gc.group_id       = p_group_id
              AND gc.participant_id = m.participant_id
    ) AS roster_rows;

  -- Every placement period the group has had, ended ones included: the input
  -- the client places each session's register from, by the overlap rule
  -- group_placements_during states — placed before the session ended and not
  -- moved out or gone before it started — so a member who has since left or
  -- moved is still on the sessions they were placed for, and one placed after
  -- a session is not on it. First name only, in the shape of `gedus`.
  SELECT public.group_placements_document(p_group_id) INTO v_placements;

  -- Every stored row for the group, newest first — including rows the schedule
  -- no longer projects. An orphan is history, not a mistake.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'session_date' DESC), '[]'::jsonb)
    INTO v_sessions
    FROM (
      SELECT jsonb_build_object(
        'id',               s.id,
        'session_date',     s.session_date,
        'starts_at',        s.starts_at,
        'ends_at',          s.ends_at,
        'report',           s.report,
        'gedu_note',        s.gedu_note,
        'created_at',       s.created_at,
        'updated_at',       s.updated_at,
        'created_by',       s.created_by,
        'updated_by',       s.updated_by,
        -- When this session's report was mailed to the group's families, and
        -- NULL until it has been. The card renders the sent line from
        -- it and decides whether to offer the button, so it has to travel with
        -- the session rather than be read separately.
        --
        -- Its partner column `report_emailed_by` deliberately stays OFF the
        -- wire: it is an audit trail for staff, nothing renders it, and the
        -- card's author chip is `updated_by_first_name` above.
        'report_emailed_at', s.report_emailed_at,
        -- The last editor's first name, for the author chip on the card.
        --
        -- LEFT-JOIN-shaped on purpose: NULL when nothing has stamped the row
        -- yet, and NULL again if the profile has gone. The FK is ON DELETE SET
        -- NULL, so the second case cannot arise from a deleted profile — it is
        -- written this way so the shape survives any future relaxation rather
        -- than because it is reachable today.
        --
        -- This is the LAST TOUCHER of the whole session, not the report's
        -- author: an attendance correction or a staff-note edit moves it.
        'updated_by_first_name', (
          SELECT pr.first_name
            FROM public.profiles pr
           WHERE pr.id = s.updated_by
        ),
        -- The session's photos. `created_by` is deliberately NOT on the
        -- wire — it is safeguarding audit, it gates nothing and nothing renders
        -- it, exactly like report_emailed_by above. Ordered by (created_at, id):
        -- the stamp is clock_timestamp() taken under the session row's lock and
        -- the id breaks a sub-tick tie, so every surface draws the same order.
        -- The URL is derived from the id by one helper rather than stored.
        'images', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',     img.id,
                   'width',  img.width,
                   'height', img.height
                 ) ORDER BY img.created_at, img.id)
            FROM public.group_session_images img
           WHERE img.session_id = s.id
        ), '[]'::jsonb),
        -- Sparse map keyed by participant id. A roster member absent from this
        -- object is UNMARKED, which is a different claim from 'absent'.
        'attendance', COALESCE((
          SELECT jsonb_object_agg(a.participant_id, a.status)
            FROM public.session_attendance a
           WHERE a.session_id = s.id
        ), '{}'::jsonb)
      ) AS entry
        FROM public.group_sessions s
       WHERE s.group_id = p_group_id
         -- A row on a holiday does not travel: that date carries its break
         -- and nothing else, and the row is back as it was when the break goes.
         AND NOT public.group_session_date_is_holiday(s.group_id, s.session_date)
    ) AS session_rows;

  -- The group's STAFF: every assignment period it has had, ended ones
  -- included, each with its role and its bounds. The client's staffing
  -- derivation needs two inputs — who was assigned at the session and in what
  -- role, and the non-withdrawn requests for the date — and this is the first
  -- of them; it places each session in the period containing its start, so a
  -- past session keeps the gedu who held the group then. First name only,
  -- exactly as every other staff list on this surface: a workspace names
  -- colleagues, it does not carry their records.
  SELECT COALESCE(
           jsonb_agg(entry ORDER BY first_name, started_at, period_id),
           '[]'::jsonb
         )
    INTO v_gedus
    FROM (
      SELECT jsonb_build_object(
        'id',         pr.id,
        'first_name', pr.first_name,
        'role',       ga.role,
        'started_at', ga.started_at,
        'ended_at',   ga.ended_at
      ) AS entry,
      pr.first_name,
      ga.started_at,
      ga.id AS period_id
        FROM public.gedu_group_assignments ga
        JOIN public.profiles pr ON pr.id = ga.gedu_id
       WHERE ga.group_id = p_group_id
    ) AS gedu_rows;

  -- Every NON-WITHDRAWN substitution request on the group, unbounded — exactly as this
  -- document already returns every stored session row. A withdrawn request is
  -- history that changes nothing about who is expected, so it is the one status
  -- that does not travel. The client merges these onto its entries by date; a
  -- projected date with no session row carries its requests like any other.
  --
  -- `reason` and `reason_note` ride only for an ADMIN. This document is served
  -- to an admin too (the admin group details page renders the gedu workspace's
  -- body), so the flag is the CALLER's role rather than a property of the RPC —
  -- which is what keeps a `sick` category, which is health data about a
  -- contractor, off a colleague's screen while the one document stays one
  -- document.
  SELECT COALESCE(
           jsonb_agg(
             public.substitution_request_document(r, v_is_admin, v_viewer, true)
             ORDER BY r.session_date DESC, r.created_at, r.id
           ),
           '[]'::jsonb
         )
    INTO v_substitutions
    FROM public.session_substitution_requests r
   WHERE r.group_id = p_group_id
     AND r.status <> 'withdrawn'::public.substitution_request_status;

  -- Cancellation: the group's cancelled sessions in effect, newest first —
  -- including one over a kept record the schedule no longer projects, which
  -- the feed draws as cancelled in the record's place rather than as the
  -- record. The reason, who cancelled and when ride for an ADMIN caller
  -- only, keyed to the caller exactly as a substitution reason is: a gedu
  -- learns that the session is off and nothing about why. One on a holiday is
  -- not listed: that date carries its break alone.
  SELECT COALESCE(
           jsonb_agg(
             public.session_cancellation_document(sc, v_is_admin)
             ORDER BY sc.session_date DESC
           ),
           '[]'::jsonb
         )
    INTO v_cancellations
    FROM public.session_cancellations sc
   WHERE sc.group_id = p_group_id
     AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
     AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date);

  -- The group's trainees in the order they were placed, drawn as
  -- Trainee-marked chips after the gedus. A trainee is not staff, so they
  -- are not in `gedus` above and never in the staffing derivation.
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object('id', pr.id, 'first_name', pr.first_name)
             ORDER BY t.created_at, pr.id
           ),
           '[]'::jsonb
         )
    INTO v_trainees
    FROM public.gedu_group_trainees t
    JOIN public.profiles pr ON pr.id = t.gedu_id
   WHERE t.group_id = p_group_id;

  -- The reader's TEMPORARY SEAT on the group, or NULL where they hold it
  -- outright: an admin, or a gedu with a current period on it, may write and
  -- mail every session. Anyone else reached this document through
  -- gedu_substitutes_group, and the page offers them only what the database
  -- admits:
  --
  -- * `writes_every_session` — whether a live substitution writes every
  --   session of the group (gedu_writes_group_session).
  -- * `session_dates` — the dates they may mail, and the only ones they may
  --   write unless a substitution writes every session: the dates they
  --   substitute (gedu_holds_unexpired_substitution, the card's own test) and
  --   the dates they still hold through an ended assignment
  --   (gedu_unexpired_ended_assignment_dates).
  -- * `voice_dates` — the dates whose room admits them, which are the
  --   substitution dates alone. is_voice_group_member and the voice token
  --   route admit a current period on the product, a live substitution on its
  --   date and a trainee seat; an ended assignment is none of them, so its
  --   windowed dates are writes and mail, never a room.
  -- * `teaches_product` — whether they hold a current period on any group of
  --   the product, which admits them to every room of it, this one included,
  --   whatever their seat on this group.
  --
  -- The window is the database's; the page never derives one.
  IF NOT v_is_admin
     AND NOT EXISTS (
           SELECT 1
             FROM public.gedu_group_assignments ga
            WHERE ga.group_id = p_group_id
              AND ga.gedu_id  = v_viewer
              AND ga.ended_at IS NULL
         ) THEN
    WITH substituted AS (
      SELECT DISTINCT r.session_date
        FROM public.session_substitution_requests r
       WHERE r.group_id      = p_group_id
         AND r.substitute_id = v_viewer
         AND r.status        = 'substituted'::public.substitution_request_status
         AND public.gedu_holds_unexpired_substitution(v_viewer, p_group_id, r.session_date)
    ),
    held AS (
      SELECT s.session_date FROM substituted s
      UNION
      SELECT e.session_date
        FROM public.gedu_unexpired_ended_assignment_dates(v_viewer, p_group_id) e
    )
    SELECT jsonb_build_object(
             'writes_every_session',
             public.gedu_holds_live_substitution_on_group(p_group_id),
             'session_dates',
             COALESCE(
               (SELECT jsonb_agg(h.session_date ORDER BY h.session_date) FROM held h),
               '[]'::jsonb
             ),
             'voice_dates',
             COALESCE(
               (SELECT jsonb_agg(s.session_date ORDER BY s.session_date) FROM substituted s),
               '[]'::jsonb
             ),
             'teaches_product',
             EXISTS (
               SELECT 1
                 FROM public.gedu_group_assignments ga
                WHERE ga.product_id = v_product_id
                  AND ga.gedu_id    = v_viewer
                  AND ga.ended_at IS NULL
             )
           )
      INTO v_temporary_seat;
  END IF;

  RETURN jsonb_build_object(
    'product',  v_product,
    'group',    v_group,
    'site',     v_site,
    'roster',   v_roster,
    'placements', v_placements,
    'sessions', v_sessions,
    'gedus',    v_gedus,
    'substitutions',   v_substitutions,
    'cancellations', v_cancellations,
    'trainees',      v_trainees,
    -- The plan from the product's start to this group's horizon: the end
    -- date of a dated product, the eighth unfinished session the group has
    -- not cancelled on an open-ended one. Plain plan rows; the cancellations
    -- above are laid over them by date.
    'planned_sessions', public.planned_sessions_document(v_product_id, v_horizon),
    -- The holiday breaks over the same span, each with the sessions it
    -- withdrew from the plan above.
    'holiday_breaks',   public.holiday_breaks_document(v_product_id, v_start_date, v_horizon),
    -- The run's last session the group has not cancelled, NULL on an
    -- open-ended product: the session that owes creations.
    'final_session_date', public.group_final_session_date(p_group_id),
    -- NULL, or what the reader's temporary seat reaches; see above.
    'viewer_temporary_seat', v_temporary_seat
  );
END;
$$;

COMMENT ON FUNCTION public.get_gedu_group_feed(p_group_id uuid) IS 'One round trip for a group workspace: product shell (with the gedu-only material link, read from product_staff_details), group notes, site notes on in-person and hybrid products, the roster of the group now (group_members_now), every placement period the group has had (`placements`), and every stored session row with its sparse attendance map and its photos — except a row on a holiday date, which carries its break and nothing else. Carries the product''s planned sessions beside its schedule parameters: `planned_sessions`, the plan from start_date to this group''s session_plan_horizon (planned_sessions_document), so the group''s next running session is inside however many dates ahead of it the group cancelled, as plain {session_date, starts_at, ends_at} rows with no cancellation folded in; `holiday_breaks`, holiday_breaks_document over the same span — each break of a calendar the product follows, with its name in every locale and the plan rows it withdrew; and `final_session_date`, this group''s group_final_session_date — NULL on an open-ended product. `cancellations` lists the cancellations in effect, none on a holiday date. Open to an ADMIN as well as to the assigned gedu, guard-first on assert_role with the ownership question as a second 42501 — the same shape set_group_notes uses. The admin caller is the product page''s per-group GROUP DETAILS page, which renders the gedu workspace''s page body unchanged: one body fed by one document is what keeps the two surfaces one surface, where a second admin-shaped RPC would have started drifting field by field. An admin passes the ownership half outright; a gedu is shown only their OWN group''s feed, and a customer or a gamer is refused on the first statement, which is what keeps the material link and the three staff notes off every family surface. Each roster row is keyed by participant_id (whoever holds the seat, child or adult), carries both game identities (minecraft_username/minecraft_uuid and roblox_username/roblox_user_id, independent of each other and drawn according to the product''s topic, which this document does not carry), and carries two contact fields and never both: parent_email for a child (their linked parent), participant_email for an adult seat (their own address, NULL on child rows because a gamer profile''s email is a synthetic non-mailbox). Each roster row carries seat_started_at (when the member''s seat on the product began) and the staff-only flair — placed_at (when the member''s open placement in THIS group began, as against seat_started_at), note and note_updated_by_first_name — in deliberate parity with get_gedu_assigned_product''s roster, which is the parity the page depends on because it renders this copy. Each roster row additionally carries `creations` (always an array, [] when there is no row) — the one roster field that is NOT staff-only, since the member''s own family reads the same list — and the product shell carries requires_gamer_creations, because the final session''s fourth completeness condition is derived on the CLIENT from that flag, the schedule and this roster''s creations; no document carries an "owed" field. `placements` (group_placements_document) lists every placement period of the group, ended ones included, as {participant_id, first_name, started_at, ended_at}: the client places each session''s register from it by the overlap rule group_placements_during states, so a member who has since left or moved is still on the sessions they were placed for and one placed after a session is not on it; the same register gedu_assignment_summaries and record_attendance use. Each session row carries report_emailed_at — when its report was mailed to the families, NULL until it was — and never report_emailed_by, which is audit and renders nowhere. Each session row also carries `images`: {id, width, height} per photo, ordered by (created_at, id), with the uploader deliberately off the wire for the same reason the sender is. The key sits directly on the session rather than under a versioned name, because the gedu contracts schema is tolerant of unknown keys. The document carries two more members, both of them inputs to the client-side staffing derivation rather than answers from it: `gedus`, every assignment period the group has had, ended ones included, as {id, first_name, role, started_at, ended_at}, so the client places each session in the period containing its start and a past session keeps the gedu who held the group then; and `substitutions`, every NON-WITHDRAWN substitution request on the group, unbounded, in the one shape substitution_request_document defines and every substitution write returns. Withdrawn is the one status that does not travel, because it changes nothing about who is expected. The client merges substitutions onto its entries by date, and a projected date with no session row carries its requests like any other. `reason` and `reason_note` ride for an ADMIN caller only — this document is served to an admin too, so the flag is the CALLER''s role rather than a property of the RPC, which is what keeps a `sick` category off a colleague''s screen while the one document stays one document. `offer_count` rides for an admin and for the requester themselves. The GATE is gedu_teaches_group, which admits a live substitution on the group, so a sub opens the workspace they are substituting. It is the ONE caller that asks substitution_request_document to reveal the requester explicitly. The workspace is reached only by staff on the group and its session card''s staffing line names who is away; the REASON rides on the admin flag alone, so a colleague learns that somebody is absent and never that it was `sick`. `trainees` names the group''s trainee seats as {id, first_name} in placement order, drawn as Trainee-marked chips after the group''s gedus on every workspace shell; a trainee is not in `gedus`, and a trainee cannot read this document — gedu_teaches_group has no trainee arm, and their own read is get_trainee_group_feed. `viewer_temporary_seat` is NULL for an admin and for a gedu holding a current period on the group, who write and mail every session; for anyone else — a substitute, or a gedu taken off the group and still in its window — it is {writes_every_session, session_dates, voice_dates, teaches_product}: whether a live substitution lets them write every session (gedu_writes_group_session); the dates they hold the group for — the dates they substitute and the dates their ended assignment still holds — which are the only sessions they may mail; the dates whose voice room admits them, which are the substitution dates alone, because is_voice_group_member admits an ended assignment to no room; and whether they hold a current period on any group of the product, which admits them to every room of it, this one included. The page reads the window from here and never derives one.';

REVOKE ALL ON FUNCTION public.get_gedu_group_feed(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_gedu_group_feed(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_gedu_group_feed(p_group_id uuid) TO service_role;

-- get_gedu_assigned_product

CREATE OR REPLACE FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_caller_id   UUID := (SELECT auth.uid());
  v_my_group_id UUID;
  v_product     JSONB;
  v_groups      JSONB;
BEGIN
  PERFORM public.assert_role('gedu');

  -- This RPC is the door to the whole workspace, so its gate and its "which
  -- group is mine" resolution are ONE question and are answered together. A
  -- substitution has no assignment row to resolve a group from, which is why the
  -- resolution had to be widened alongside the gate rather than only the gate.
  IF p_group_id IS NOT NULL THEN
    -- An explicit group: the substitution card's link carries one, so a gedu substituting
    -- a SIBLING group of a product they already teach lands in the right
    -- workspace instead of their own group's. It must belong to this product
    -- and be one the caller is currently assigned to or substitutes on —
    -- gedu_teaches_group is exactly that pair of questions.
    SELECT g.id
      INTO v_my_group_id
      FROM product_groups g
     WHERE g.id         = p_group_id
       AND g.product_id = p_product_id
       AND public.gedu_teaches_group(g.id);
  ELSE
    -- The caller's current period on this product; there is at most one.
    SELECT group_id
      INTO v_my_group_id
      FROM gedu_group_assignments
     WHERE product_id = p_product_id
       AND gedu_id    = v_caller_id
       AND ended_at IS NULL
     LIMIT 1;

    -- No current assignment on this product: a pure substitution. Resolve the substituted group,
    -- deterministically ordered so two live substitutions on one product answer the
    -- same way every call. (The card always sends p_group_id, so this arm is
    -- the fallback for a bare link rather than the normal path.)
    IF v_my_group_id IS NULL THEN
      SELECT g.id
        INTO v_my_group_id
        FROM product_groups g
       WHERE g.product_id = p_product_id
         AND public.gedu_substitutes_group(g.id)
       ORDER BY g.created_at, g.id
       LIMIT 1;
    END IF;
  END IF;

  IF v_my_group_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'id',           p.id,
    'product_type', p.product_type,
    -- Which game identity this product's surfaces are about, if any. The enum
    -- travels as its text value; the mapping from a topic to a platform is a
    -- client-side decision (minecraft_java -> Minecraft, roblox_studio ->
    -- Roblox, everything else -> no game identity), deliberately not encoded
    -- here: a topic gaining or losing a platform is a product decision, not a
    -- schema change.
    'topic',        p.topic,
    'timezone',     p.timezone,
    'start_date',   p.start_date,
    'end_date',     p.end_date,
    'delivery_mode', p.delivery_mode,
    'voice_room_mode', p.voice_room_mode,
    'external_voice_url', p.external_voice_url,
    -- In shell parity with get_gedu_group_feed's, for the same reason the
    -- rosters are in parity: the page composes both documents.
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'locale',      pt.locale,
                 'name',        pt.name,
                 'description', pt.short_description,
                 'voice_join_instructions', pt.voice_join_instructions
               )
             )
        FROM product_translations pt
       WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'weekday',          ss.weekday,
                 'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
                 'duration_minutes', ss.duration_minutes
               )
               ORDER BY ss.weekday, ss.start_time
             )
        FROM schedule_slots ss
       WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM products p
  WHERE p.id = p_product_id;

  IF v_product IS NULL THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(
           jsonb_agg(g ORDER BY g->>'created_at', g->>'id'),
           '[]'::jsonb
         )
    INTO v_groups
    FROM (
      SELECT jsonb_build_object(
        'id',            pg.id,
        'name',          pg.name,
        'created_at',    pg.created_at,
        'is_my_group',   (pg.id = v_my_group_id),
        -- Every seat in the group now (group_members_now), whoever holds it —
        -- named for the participant rather than for a gamer, because an adult
        -- parent can hold one and a gamer-shaped name would be a lie the badge
        -- repeats on screen.
        'participant_count',   (
          SELECT COUNT(*)::INTEGER
            FROM public.group_members_now(pg.id)
        ),
        -- The group's staff now — current periods only — each with their
        -- assignment ROLE, primary or assistant. Every read that LISTS a
        -- group's staff carries it, because "who is on this group" and "in what
        -- capacity" are one answer, and the role is a pay CLASS rather than a
        -- figure.
        'gedus', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         gp.id,
                     'first_name', gp.first_name,
                     'role',       ga.role
                   )
                   ORDER BY gp.first_name
                 )
            FROM gedu_group_assignments ga
            JOIN profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        'roster',
          CASE WHEN pg.id = v_my_group_id THEN
            COALESCE((
              SELECT jsonb_agg(
                       jsonb_build_object(
                         'participant_id',     m.participant_id,
                         'first_name',         gmp.first_name,
                         'birth_year',         gprof.birth_year,
                         'birth_month',        gprof.birth_month,
                         'gender',             gprof.gender,
                         'minecraft_username', mca.minecraft_username,
                         'minecraft_uuid',     mca.minecraft_uuid,
                         'roblox_username',    rba.roblox_username,
                         'roblox_user_id',     rba.roblox_user_id,
                         'parent_email',       (
                           SELECT pp.email
                             FROM parent_gamer pgm
                             JOIN profiles pp ON pp.id = pgm.parent_id
                            WHERE pgm.gamer_id = m.participant_id
                            ORDER BY pgm.created_at ASC NULLS LAST,
                                     pgm.id           ASC
                            LIMIT 1
                         ),
                         -- Shape parity with get_gedu_group_feed, which is the
                         -- copy every rendered roster actually comes from. Kept
                         -- deliberately rather than left out: one roster shape
                         -- with two definitions is how the two drift, and the
                         -- next reader would delete the wrong one. Do not
                         -- remove this as unused. The role check keeps it in
                         -- step with the feed: an id transposition yields NULL
                         -- rather than a gamer's synthetic handle.
                         'participant_email',
                           CASE WHEN m.participant_id = m.customer_id
                                 AND gmp.role = 'customer'
                                THEN gmp.email END,
                         -- The staff-only flair. Emitted for every roster row,
                         -- note or no note. When the member was placed in the
                         -- group is a FACT and the clubs-only newcomer rule is
                         -- a PRESENTATION rule applied client-side, so nothing
                         -- here is nulled out by product type.
                         'placed_at',                  m.placed_at,
                         'note',                       gn.note,
                         'note_updated_by_first_name', ned.first_name,
                         -- In parity with the feed's roster. Always an array,
                         -- never null.
                         'creations',                  COALESCE(gc.creations, '[]'::jsonb)
                       )
                       ORDER BY gmp.first_name
                     )
                FROM public.group_members_now(pg.id) m
                JOIN profiles gmp              ON gmp.id        = m.participant_id
                LEFT JOIN gamer_profiles gprof  ON gprof.user_id = m.participant_id
                LEFT JOIN minecraft_accounts mca ON mca.user_id  = m.participant_id
                LEFT JOIN roblox_accounts rba    ON rba.user_id   = m.participant_id
                -- Keyed on exactly (group_id, participant_id), so this cannot
                -- fan the row out; profiles.id behind it is a primary key.
                LEFT JOIN public.gamer_group_notes gn
                       ON gn.group_id       = pg.id
                      AND gn.participant_id = m.participant_id
                LEFT JOIN public.profiles ned ON ned.id = gn.updated_by
                -- Same key, same guarantee.
                LEFT JOIN public.gamer_group_creations gc
                       ON gc.group_id       = pg.id
                      AND gc.participant_id = m.participant_id
            ), '[]'::jsonb)
          ELSE NULL
          END
      ) AS g
        FROM product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  RETURN jsonb_build_object(
    'product',     v_product,
    'my_group_id', v_my_group_id,
    'groups',      v_groups,
    -- The plan to the caller's group's horizon and its final session, in parity with
    -- get_gedu_group_feed's, for the reason the shell and the roster are in
    -- parity: the page composes both documents.
    'planned_sessions', public.planned_sessions_document(
                          p_product_id, public.session_plan_horizon(p_product_id, v_my_group_id)
                        ),
    'final_session_date', public.group_final_session_date(v_my_group_id)
  );
END;
$$;

COMMENT ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) IS 'One round trip for a gedu opening a product they have a seat on: the product shell, which group is theirs, and every group on the product with its participant_count (the seats in it now, group_members_now) and gedus. The roster — the members of the group now — rides only on the caller''s own group and is keyed by participant_id — the same shape get_gedu_group_feed serves, kept in parity on purpose even though the rendered roster always comes from the feed''s fresher copy. The shell carries the product''s topic (which decides whether a game identity is shown at all, and which one) and each roster entry carries roblox_username/roblox_user_id beside the Minecraft pair. Each roster entry also carries the staff-only flair — placed_at (when the member''s open placement in the group began), note and note_updated_by_first_name — emitted unconditionally, because when a member was placed is a fact and the clubs-only newcomer rule is applied by the client. Each roster entry carries `creations` too (always an array, [] when there is no row) and the shell carries requires_gamer_creations, both in parity with get_gedu_group_feed for the same reason every other field is: the page composes both documents. THIS IS THE DOOR A SUBSTITUTION COMES THROUGH, and both halves of it are widened rather than only the gate: p_group_id is optional and, when given, must name a group of this product that the caller is currently assigned to or substitutes on — which is what lets a gedu substituting a SIBLING group of a product they already teach land in the right workspace instead of their own group''s. Without it the group of the caller''s current assignment period is resolved, and a caller with no current period on the product falls back to their substituted group, deterministically ordered. A caller with neither is refused with 42501. `gedus` lists each group''s staff now, current periods only, and each entry additionally carries the assignment `role`. The document also carries `planned_sessions`, read to the resolved group''s session_plan_horizon, and that group''s `final_session_date`, in parity with get_gedu_group_feed.';

REVOKE ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) TO service_role;

-- get_trainee_group_feed

CREATE OR REPLACE FUNCTION public.get_trainee_group_feed(p_group_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id    uuid;
  v_timezone      text;
  v_today         date;
  v_product       jsonb;
  v_group         jsonb;
  v_site          jsonb;
  v_roster        jsonb;
  v_sessions      jsonb;
  v_gedus         jsonb;
  v_cancellations jsonb;
  v_trainees      jsonb;
  v_start_date    date;
  v_horizon       date;
BEGIN
  -- Guard-first, in the shape get_gedu_group_feed uses: an admin or a gedu
  -- past the first statement, everyone else refused on it.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ownership half. A gedu reads this only for a group they hold a
  -- trainee seat on — an assigned gedu reads the full document instead. An
  -- admin passes outright, so the trainee's view can be previewed.
  IF NOT public.is_admin()
     AND NOT public.gedu_trains_group(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT g.product_id, p.timezone, p.start_date
    INTO v_product_id, v_timezone, v_start_date
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = p_group_id;

  -- The plan's span, which the holiday breaks share.
  v_horizon := public.session_plan_horizon(v_product_id, p_group_id);

  -- Ages are counted on the product's own calendar day.
  v_today := (now() AT TIME ZONE v_timezone)::date;

  -- The shell, the material link included: a trainee prepares from the same
  -- material the session is run from.
  SELECT jsonb_build_object(
    'id',                       p.id,
    'product_type',             p.product_type,
    'timezone',                 p.timezone,
    'start_date',               p.start_date,
    'end_date',                 p.end_date,
    'delivery_mode',            p.delivery_mode,
    'voice_room_mode',          p.voice_room_mode,
    'external_voice_url',       p.external_voice_url,
    'material_url',             psd.material_url,
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ) ORDER BY pt.locale)
        FROM public.product_translations pt WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM public.products p
  LEFT JOIN public.product_staff_details psd ON psd.product_id = p.id
  WHERE p.id = v_product_id;

  -- The public note only. The staff note does not travel at all.
  SELECT jsonb_build_object(
    'id',          g.id,
    'name',        g.name,
    'public_note', g.public_note
  )
  INTO v_group
  FROM public.product_groups g WHERE g.id = p_group_id;

  -- The venue on in-person and hybrid products, without its staff note.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd ON sd.location_id = l.id
  WHERE p.id = v_product_id
    AND p.delivery_mode <> 'online';

  -- The roster of the group now (group_members_now), keyed by participant_id
  -- like the gedu document's. An age rather than a birth year and month, no
  -- contact address of any kind, and whether a staff note exists rather than
  -- what it says. `creations` is always empty: a gamer sees only their own.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'first_name'), '[]'::jsonb)
    INTO v_roster
    FROM (
      SELECT jsonb_build_object(
        'participant_id',     m.participant_id,
        'first_name',         gmp.first_name,
        'seat_started_at',    m.seat_started_at,
        'placed_at',          m.placed_at,
        'age', CASE WHEN gprof.birth_year IS NOT NULL THEN
                 EXTRACT(YEAR FROM age(v_today::timestamp,
                                       make_date(gprof.birth_year, gprof.birth_month, 1)::timestamp))::integer
               END,
        'gender',             gprof.gender,
        'minecraft_username', mca.minecraft_username,
        'minecraft_uuid',     mca.minecraft_uuid,
        'roblox_username',    rba.roblox_username,
        'roblox_user_id',     rba.roblox_user_id,
        -- A note row exists only while it holds text (the table's CHECK).
        'has_note',           (gn.participant_id IS NOT NULL),
        'creations',          '[]'::jsonb
      ) AS entry
        FROM public.group_members_now(p_group_id) m
        JOIN public.profiles gmp                ON gmp.id        = m.participant_id
        LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
        LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
        LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
        LEFT JOIN public.gamer_group_notes gn
               ON gn.group_id       = p_group_id
              AND gn.participant_id = m.participant_id
    ) AS roster_rows;

  -- Every stored session the group's families are shown, newest first: the
  -- family-facing report, its photos, when it was mailed and who last touched
  -- the row. No staff note, and an empty register — a gamer sees only their
  -- own mark. A record kept under a cancellation does not travel, as on the
  -- family document; the cancellation below does.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'session_date' DESC), '[]'::jsonb)
    INTO v_sessions
    FROM (
      SELECT jsonb_build_object(
        'id',                s.id,
        'session_date',      s.session_date,
        'starts_at',         s.starts_at,
        'ends_at',           s.ends_at,
        'report',            s.report,
        'report_emailed_at', s.report_emailed_at,
        'updated_by',        s.updated_by,
        'updated_by_first_name', (
          SELECT pr.first_name
            FROM public.profiles pr
           WHERE pr.id = s.updated_by
        ),
        'images', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',     img.id,
                   'width',  img.width,
                   'height', img.height
                 ) ORDER BY img.created_at, img.id)
            FROM public.group_session_images img
           WHERE img.session_id = s.id
        ), '[]'::jsonb),
        'attendance', '{}'::jsonb
      ) AS entry
        FROM public.group_sessions s
       WHERE s.group_id = p_group_id
         AND NOT public.group_session_is_cancelled(s.group_id, s.session_date)
    ) AS session_rows;

  -- Every assignment period the group has had, ended ones included, as the
  -- gedu document names them.
  SELECT COALESCE(
           jsonb_agg(entry ORDER BY first_name, started_at, period_id),
           '[]'::jsonb
         )
    INTO v_gedus
    FROM (
      SELECT jsonb_build_object(
        'id',         pr.id,
        'first_name', pr.first_name,
        'role',       ga.role,
        'started_at', ga.started_at,
        'ended_at',   ga.ended_at
      ) AS entry,
      pr.first_name,
      ga.started_at,
      ga.id AS period_id
        FROM public.gedu_group_assignments ga
        JOIN public.profiles pr ON pr.id = ga.gedu_id
       WHERE ga.group_id = p_group_id
    ) AS gedu_rows;

  -- The cancelled sessions in effect, in the staff documents' shape with the
  -- detail left null: that a session is off, never why. One on a holiday is
  -- not listed — that date carries its break alone.
  SELECT COALESCE(
           jsonb_agg(
             public.session_cancellation_document(sc, false)
             ORDER BY sc.session_date DESC
           ),
           '[]'::jsonb
         )
    INTO v_cancellations
    FROM public.session_cancellations sc
   WHERE sc.group_id = p_group_id
     AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
     AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date);

  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object('id', pr.id, 'first_name', pr.first_name)
             ORDER BY t.created_at, pr.id
           ),
           '[]'::jsonb
         )
    INTO v_trainees
    FROM public.gedu_group_trainees t
    JOIN public.profiles pr ON pr.id = t.gedu_id
   WHERE t.group_id = p_group_id;

  RETURN jsonb_build_object(
    'product',       v_product,
    'group',         v_group,
    'site',          v_site,
    'roster',        v_roster,
    'sessions',      v_sessions,
    'gedus',         v_gedus,
    -- A trainee is nobody's substitute and nobody's absence is theirs to know.
    'substitutions', '[]'::jsonb,
    'cancellations', v_cancellations,
    'trainees',      v_trainees,
    -- The plan and the final session, as the gedu document carries them: the
    -- schedule is no secret from anyone on the group, and nor are the holiday
    -- breaks over the same span.
    'planned_sessions', public.planned_sessions_document(v_product_id, v_horizon),
    'holiday_breaks',   public.holiday_breaks_document(v_product_id, v_start_date, v_horizon),
    'final_session_date', public.group_final_session_date(p_group_id)
  );
END;
$$;

COMMENT ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) IS 'The trainee''s group workspace: the same document get_gedu_group_feed serves, with everything a trainee may not see ABSENT from the wire rather than blanked, so the same page body renders it. A trainee sees what a gamer on the group sees, plus the material link and the roster. Guard-first on assert_role (an admin or a gedu), then gedu_trains_group as a second 42501; an admin passes outright, to preview the trainee''s view. Carries: the product shell with material_url; the group''s public note (never gedu_note); the site''s name, address and public note (never gedu_note); a roster row per member of the group now (group_members_now) with participant_id, first_name, seat_started_at, placed_at, an integer `age` (never the birth year or month), gender, both game identities, `has_note` (whether a staff note exists, never its text or editor) and `creations` always []; no parent_email or participant_email. Every stored session a family is shown — a record kept under a cancellation does not travel — with report, report_emailed_at, updated_by and updated_by_first_name, images, and `attendance` always {}; never gedu_note, created_at, created_by or updated_at. `gedus` as get_gedu_group_feed carries them — every assignment period, ended ones included, as {id, first_name, role, started_at, ended_at}; `substitutions` always []; `cancellations` in session_cancellation_document''s shape with the admin-only detail null, none on a holiday date; `trainees` as {id, first_name}; `planned_sessions`, `holiday_breaks` and `final_session_date` as get_gedu_group_feed carries them. Photo-consent answers are not on it and the trainee cannot read them elsewhere: their read policy asks gedu_teaches_gamer, which has no trainee arm.';

REVOKE ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) TO service_role;

-- get_trainee_assigned_product

CREATE OR REPLACE FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_my_group_id uuid;
  v_timezone    text;
  v_today       date;
  v_product     jsonb;
  v_groups      jsonb;
BEGIN
  PERFORM public.assert_role('gedu');

  -- The caller's trainee group on this product. There is at most one (the
  -- table is UNIQUE on gedu and product), so a named group only has to agree
  -- with it.
  SELECT t.group_id
    INTO v_my_group_id
    FROM public.gedu_group_trainees t
   WHERE t.product_id = p_product_id
     AND t.gedu_id    = (SELECT auth.uid())
     AND (p_group_id IS NULL OR t.group_id = p_group_id);

  IF v_my_group_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'id',                       p.id,
    'product_type',             p.product_type,
    'topic',                    p.topic,
    'timezone',                 p.timezone,
    'start_date',               p.start_date,
    'end_date',                 p.end_date,
    'delivery_mode',            p.delivery_mode,
    'voice_room_mode',          p.voice_room_mode,
    'external_voice_url',       p.external_voice_url,
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ))
        FROM public.product_translations pt
       WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss
       WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  ), p.timezone
  INTO v_product, v_timezone
  FROM public.products p
  WHERE p.id = p_product_id;

  v_today := (now() AT TIME ZONE v_timezone)::date;

  -- Every group of the product, ordered as get_gedu_assigned_product orders
  -- them. A sibling group is shown by name only, so the trainee can see it
  -- exists (its voice room, locked): its size, its staff and its members are
  -- nothing a gamer on this group is shown. The caller's own group carries the
  -- rest, and its roster is the trainee workspace document's, row for row.
  SELECT COALESCE(
           jsonb_agg(g ORDER BY g->>'created_at', g->>'id'),
           '[]'::jsonb
         )
    INTO v_groups
    FROM (
      SELECT CASE WHEN pg.id <> v_my_group_id THEN
        jsonb_build_object(
          'id',          pg.id,
          'name',        pg.name,
          'created_at',  pg.created_at,
          'is_my_group', false
        )
      ELSE jsonb_build_object(
        'id',          pg.id,
        'name',        pg.name,
        'created_at',  pg.created_at,
        'is_my_group', true,
        'participant_count', (
          SELECT COUNT(*)::integer
            FROM public.group_members_now(pg.id)
        ),
        'gedus', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',         gp.id,
                   'first_name', gp.first_name,
                   'role',       ga.role
                 ) ORDER BY gp.first_name)
            FROM public.gedu_group_assignments ga
            JOIN public.profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        'roster', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'participant_id',     m.participant_id,
                   'first_name',         gmp.first_name,
                   'seat_started_at',    m.seat_started_at,
                   'placed_at',          m.placed_at,
                   'age', CASE WHEN gprof.birth_year IS NOT NULL THEN
                            EXTRACT(YEAR FROM age(v_today::timestamp,
                                                  make_date(gprof.birth_year, gprof.birth_month, 1)::timestamp))::integer
                          END,
                   'gender',             gprof.gender,
                   'minecraft_username', mca.minecraft_username,
                   'minecraft_uuid',     mca.minecraft_uuid,
                   'roblox_username',    rba.roblox_username,
                   'roblox_user_id',     rba.roblox_user_id,
                   'has_note',           (gn.participant_id IS NOT NULL),
                   'creations',          '[]'::jsonb
                 ) ORDER BY gmp.first_name)
            FROM public.group_members_now(pg.id) m
            JOIN public.profiles gmp                ON gmp.id        = m.participant_id
            LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
            LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
            LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
            LEFT JOIN public.gamer_group_notes gn
                   ON gn.group_id       = pg.id
                  AND gn.participant_id = m.participant_id
        ), '[]'::jsonb)
      ) END AS g
        FROM public.product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  RETURN jsonb_build_object(
    'product',     v_product,
    'my_group_id', v_my_group_id,
    'groups',      v_groups,
    -- As get_gedu_assigned_product carries them, for the trainee's own group.
    'planned_sessions', public.planned_sessions_document(
                          p_product_id, public.session_plan_horizon(p_product_id, v_my_group_id)
                        ),
    'final_session_date', public.group_final_session_date(v_my_group_id)
  );
END;
$$;

COMMENT ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) IS 'The trainee''s door to a product: get_gedu_assigned_product''s document for a gedu holding a TRAINEE seat on it, refused with 42501 otherwise (gedu-only on its first statement). p_group_id is optional and, when given, must be the caller''s trainee group. The shell is the gedu one''s (topic included). `groups` holds every group of the product, ordered by created_at then id. A sibling group carries {id, name, created_at, is_my_group: false} and nothing else — its name is shown so the trainee can see it exists, but its size, staff and members are nothing a gamer on this group is shown. The caller''s own group carries is_my_group true, participant_count (the seats in it now, group_members_now), `gedus` as {id, first_name, role} for its staff now (current periods only), and the same redacted roster get_trainee_group_feed serves: an integer `age` instead of the birth year and month, `has_note` instead of the note, `creations` always [], and no contact address. It also carries `planned_sessions`, read to the trainee group''s session_plan_horizon, and that group''s `final_session_date`, as get_gedu_assigned_product does.';

REVOKE ALL ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) TO service_role;

-- get_admin_product_sessions

CREATE OR REPLACE FUNCTION public.get_admin_product_sessions(p_product_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product jsonb;
  v_site    jsonb;
  v_groups  jsonb;
  v_viewer  uuid := (SELECT auth.uid());
  v_start_date date;
  v_horizon    date;
BEGIN
  PERFORM public.assert_admin();

  SELECT p.start_date INTO v_start_date
    FROM public.products p WHERE p.id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  -- The plan's span, once for every group, which the holiday breaks share:
  -- to the furthest of the groups' own horizons, so every group's next
  -- running session is inside; a product with no groups reads to the
  -- product's horizon.
  v_horizon := COALESCE(
                 (SELECT max(public.session_plan_horizon(p_product_id, g.id))
                    FROM public.product_groups g
                   WHERE g.product_id = p_product_id),
                 public.session_plan_horizon(p_product_id)
               );

  -- The schedule parameters and nothing else. The page already holds the
  -- product row from the admin product read; what it cannot get from there is
  -- the slot list in the shape the client's calendar walk takes, which is why
  -- these four fields travel and the rest do not.
  SELECT jsonb_build_object(
    'id',         p.id,
    'timezone',   p.timezone,
    'start_date', p.start_date,
    'end_date',   p.end_date,
    'delivery_mode', p.delivery_mode,
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM public.products p
  WHERE p.id = p_product_id;

  -- The venue, on in-person and hybrid products — the same test
  -- `get_gedu_group_feed` makes, and for the same reason: an online municipality
  -- club carries a location_id (a municipality, by CHECK), so "has a location"
  -- would put a door code and a caretaker's name on a club with no building.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes,
    'gedu_note',   ssd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd        ON sd.location_id  = l.id
  LEFT JOIN public.site_staff_details ssd ON ssd.location_id = l.id
  WHERE p.id = p_product_id
    AND p.delivery_mode <> 'online';

  -- Ordered by (created_at, id), which is the order the groups panel on the
  -- same page lists them in. The group selector sits directly above that panel;
  -- two orders on one page would be a bug the reader has to notice.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'created_at', entry->>'id'), '[]'::jsonb)
    INTO v_groups
    FROM (
      SELECT jsonb_build_object(
        'id',          g.id,
        'name',        g.name,
        'created_at',  g.created_at,
        'public_note', g.public_note,
        'gedu_note',   g.gedu_note,

        -- Register-shaped and nothing more: every placement period the group
        -- has had, ended ones included, in the gedu feed's `placements` shape
        -- — who was placed in the group when, and what to call them. The
        -- client places each session's register from it by the overlap rule
        -- group_placements_during states, which is who record_attendance
        -- lets be marked; taking the register is all this surface does with
        -- it, and the groups panel on the same page already answers who these
        -- people are.
        'placements', public.group_placements_document(g.id),

        -- Every stored row for the group, in the SAME shape
        -- `get_gedu_group_feed` emits — the two are read by one card component
        -- and must not disagree about what a session is. An orphan the schedule
        -- no longer projects is history and travels too.
        'sessions', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',                s.id,
                   'session_date',      s.session_date,
                   'starts_at',         s.starts_at,
                   'ends_at',           s.ends_at,
                   'report',            s.report,
                   'gedu_note',         s.gedu_note,
                   'created_at',        s.created_at,
                   'updated_at',        s.updated_at,
                   'created_by',        s.created_by,
                   'updated_by',        s.updated_by,
                   -- When the report was mailed to the families, NULL until it
                   -- was. Its audit partner `report_emailed_by` stays off the
                   -- wire here exactly as it does on the gedu feed.
                   'report_emailed_at', s.report_emailed_at,
                   -- The session's LAST EDITOR, not the report's author. An
                   -- admin who corrects one tick is named here, which is what
                   -- the chip on the card claims and is true.
                   'updated_by_first_name', (
                     SELECT pr.first_name
                       FROM public.profiles pr
                      WHERE pr.id = s.updated_by
                   ),
                   -- The session's photos. Byte-for-byte the gedu feed's
                   -- aggregate, because
                   -- one card component renders both: {id, width, height} per
                   -- photo, ordered by (created_at, id) — the stamp is
                   -- clock_timestamp() taken under the session row's lock and
                   -- the id breaks a sub-tick tie, so every surface draws the
                   -- same order — and an empty array rather than a null when
                   -- there are none. `created_by` is deliberately off the wire,
                   -- for the same reason `report_emailed_by` above is: it is
                   -- safeguarding audit, it gates nothing and nothing renders
                   -- it. The URL is derived from the id by one helper rather
                   -- than stored.
                   'images', COALESCE((
                     SELECT jsonb_agg(jsonb_build_object(
                              'id',     img.id,
                              'width',  img.width,
                              'height', img.height
                            ) ORDER BY img.created_at, img.id)
                       FROM public.group_session_images img
                      WHERE img.session_id = s.id
                   ), '[]'::jsonb),
                   -- Sparse map keyed by participant id. A roster member absent
                   -- from it is UNMARKED, which is not 'absent'.
                   'attendance', COALESCE((
                     SELECT jsonb_object_agg(a.participant_id, a.status)
                       FROM public.session_attendance a
                      WHERE a.session_id = s.id
                   ), '{}'::jsonb)
                 ) ORDER BY s.session_date DESC)
            FROM public.group_sessions s
           WHERE s.group_id = g.id
             -- A row on a holiday does not travel, exactly as on the gedu feed.
             AND NOT public.group_session_date_is_holiday(s.group_id, s.session_date)
        ), '[]'::jsonb),

        -- Every assignment period the group has had, ended ones included,
        -- each with its role and its bounds — the first input the session
        -- card's staffing line needs, in the same shape get_gedu_group_feed
        -- emits it, because one card component renders both documents. The
        -- client places each session in the period containing its start, so a
        -- past session keeps the gedu who held the group then.
        'gedus', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',         pr.id,
                   'first_name', pr.first_name,
                   'role',       ga.role,
                   'started_at', ga.started_at,
                   'ended_at',   ga.ended_at
                 ) ORDER BY pr.first_name, ga.started_at, ga.id)
            FROM public.gedu_group_assignments ga
            JOIN public.profiles pr ON pr.id = ga.gedu_id
           WHERE ga.group_id = g.id
        ), '[]'::jsonb),

        -- Every non-withdrawn substitution request on the group, in the gedu feed's
        -- shape verbatim and for the same reason the session shape is: one card
        -- component renders both. `reason` and `reason_note` DO travel here —
        -- this document is admin-only end to end, and the reason is what the
        -- staffing editor shows beside the request.
        'substitutions', COALESCE((
          SELECT jsonb_agg(
                   public.substitution_request_document(r, true, v_viewer)
                   ORDER BY r.session_date DESC, r.created_at, r.id
                 )
            FROM public.session_substitution_requests r
           WHERE r.group_id = g.id
             AND r.status <> 'withdrawn'::public.substitution_request_status
        ), '[]'::jsonb),

        -- Cancellation: the group's cancelled sessions, newest first, with
        -- every admin field — this document is admin-only end to end. Exactly
        -- the ones in effect: a cancellation over a kept record travels even
        -- where the schedule no longer projects its date, so the page can
        -- still restore it, and an inert one is never surfaced. One on a
        -- holiday is not listed: that date carries its break alone, and the
        -- cancellation is listed again if the break goes.
        'cancellations', COALESCE((
          SELECT jsonb_agg(
                   public.session_cancellation_document(sc, true)
                   ORDER BY sc.session_date DESC
                 )
            FROM public.session_cancellations sc
           WHERE sc.group_id = g.id
             AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
             AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date)
        ), '[]'::jsonb),

        -- The run's last session this group has not cancelled, NULL on an
        -- open-ended product. Per group, because each group's cancellations
        -- can hand the role to a different date.
        'final_session_date', public.group_final_session_date(g.id)
      ) AS entry
        FROM public.product_groups g
       WHERE g.product_id = p_product_id
    ) AS group_rows;

  RETURN jsonb_build_object(
    'product', v_product,
    'site',    v_site,
    'groups',  v_groups,
    -- The product's plan from its start, once for every group: the plan is
    -- the product's, and each group's cancellations are laid over it by date.
    'planned_sessions', public.planned_sessions_document(p_product_id, v_horizon),
    -- The holiday breaks over the same span, each with the sessions it
    -- withdrew from the plan above. The product's, like the plan.
    'holiday_breaks',   public.holiday_breaks_document(p_product_id, v_start_date, v_horizon)
  );
END;
$$;

COMMENT ON FUNCTION public.get_admin_product_sessions(p_product_id uuid) IS 'One round trip behind the admin product page''s Sessions panel: the product''s schedule parameters, its venue and site notes on an in-person or hybrid product, and every group on it with its standing notes, its placement periods and every stored session row with a sparse attendance map and its photos. Admin-only, guard-first on assert_admin. Product-keyed rather than group-keyed because the page shows one product and puts a group selector in front of the feed; asking per group would send the product shell and the site over the wire once per group. Carries the product''s planned sessions beside its schedule parameters, as the gedu feed does: a top-level `planned_sessions` — the plan from start_date to the furthest of the groups'' session_plan_horizon (the product''s own when it has no groups), so every group''s next running session is inside (planned_sessions_document), plain {session_date, starts_at, ends_at} rows with no cancellation folded in, once for every group because the plan is the product''s — a top-level `holiday_breaks`, holiday_breaks_document over the same span (each break of a calendar the product follows, with its name in every locale and the plan rows it withdrew), and on each group its `final_session_date` (group_final_session_date), since each group''s cancellations can move it. A stored session row on a holiday date does not travel, and no group lists a cancellation on one: that date carries its break and nothing else. The SESSION shape is get_gedu_group_feed''s verbatim, because one card component renders both and the two must not disagree about what a session is — which is why `images` ({id, width, height} per photo, ordered by (created_at, id), never the uploader) arrives here in the same shape and needs no versioned name: this document''s reader shares the gedu session''s tolerant schema, and only the strict family one needed get_my_family_product_feed_v2. Each group carries `placements` (group_placements_document) — every placement period the group has had, ended ones included, as {participant_id, first_name, started_at, ended_at}, byte for byte the gedu feed''s — and no roster: the only thing this surface does with its members is take the register, which the client places for each session from those periods by the overlap rule group_placements_during states, the same register record_attendance admits marks for; the groups panel on the same page already answers who these people are now. Each group additionally carries `gedus` (every assignment period the group has had, ended ones included, as {id, first_name, role, started_at, ended_at}, for the client to place each session in the period containing its start) and `substitutions` (every non-withdrawn substitution request on the group), both byte for byte get_gedu_group_feed''s — one card component renders the session cards of both documents, and the staffing line and the Set-a-sub / Clear-sub / Withdraw-request editor are drawn from exactly these two arrays. `reason` and `reason_note` DO travel here: this document is admin-only end to end, and the reason is what the editor shows beside the request.';

REVOKE ALL ON FUNCTION public.get_admin_product_sessions(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_admin_product_sessions(p_product_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_admin_product_sessions(p_product_id uuid) TO service_role;

