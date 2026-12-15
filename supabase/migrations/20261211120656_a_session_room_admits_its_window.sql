-- A session's room, its chat and the feedback a child leaves on it admit the
-- people on that session's register — placed in the group at some point
-- during the session's window, five minutes either side — rather than the
-- people in the group now. Asked about now, a seat that starts with the
-- session, or ends inside it, would open the room late or drop the gamer
-- before the window closed.
--
-- The room and the chat let a seat-holder go at the instant someone ends their
-- place: a placement an actor ended — an admin removal, a regroup — admits
-- nobody after its end. A dated seat whose day ran its course keeps the
-- window's tail, which a session late in the evening or past midnight reaches
-- after the seat's day has ended. The feedback a child leaves keeps the
-- register's overlap: it is about a session they were on, whatever became of
-- their seat since.

-- ---------------------------------------------------------------------------
-- The one rule: who a session's room admits now.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) RETURNS TABLE(seat_id uuid, participant_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT m.seat_id, m.participant_id
    FROM public.group_placements_during(p_group_id, p_opens_at, p_closes_at) m
   WHERE EXISTS (
           SELECT 1
             FROM public.seat_placements sp
             JOIN public.seats s ON s.id = sp.seat_id
            WHERE sp.seat_id = m.seat_id
              AND sp.group_id = p_group_id
              AND sp.started_at < p_closes_at
              AND (
                    -- Still placed now, or placed for a moment still to come.
                    sp.ended_at IS NULL
                 OR GREATEST(p_opens_at, now()) < sp.ended_at
                    -- A dated seat whose day ran its course: the placement
                    -- ended with it at the day's end, which a session late
                    -- in the evening, or one running past midnight, reaches
                    -- before its window closes. It keeps the window's tail.
                 OR (sp.end_cause = 'seat_ended'
                     AND s.end_cause = 'session_over'
                     AND p_opens_at < sp.ended_at)
                  )
         );
$$;

COMMENT ON FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) IS 'Internal: the seats a session''s room admits now, each with its participant — the one rule for a seat-holder in a session''s voice room, its zones and its chat. A seat on the register of the window [p_opens_at, p_closes_at), five minutes either side of the session (group_placements_during), with a placement in the group that started before the window closes and has not ended by now() — or, on a dated seat whose day ran its course (seat end cause session_over, placement ended with its seat at the day''s end), that ended inside the window, as a session late in the evening or past midnight reaches. So a gamer booked for a date is in from the lead-in to the window''s close, while a placement someone ended — an admin removal, a regroup, any end an actor made — admits nobody from its end on, mid-session or after. Asked by is_placed_in_session_window for the caller, by chat_channel_roster_ids for a channel''s roster, and by the voice token route on the joiner''s behalf. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) TO service_role;

CREATE FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.session_room_placements(p_group_id, p_opens_at, p_closes_at) m
     WHERE m.participant_id = (SELECT auth.uid())
  );
$$;

COMMENT ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) IS 'Internal: whether a session''s room admits the CALLER now through a seat of theirs (session_room_placements): placed in the group during the session''s voice window, [p_opens_at, p_closes_at) — five minutes before the session starts to five minutes after it ends — by a placement nobody has ended by now, or a trial''s that ended with its session. Only the seat''s occupant: a parent paying for a child''s seat is not placed anywhere, so a parent passes only on their own seat. The seat arm of is_voice_group_member asks it of each window open now, and is_chat_channel_member of the channel''s stored window. Not granted to `authenticated`: its callers are SECURITY DEFINER.';

REVOKE ALL ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) TO service_role;

CREATE FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.group_open_session_windows(p_group_id, p_opens_at) w
     CROSS JOIN LATERAL public.group_placements_during(p_group_id, w.opens_at, w.closes_at) m
     WHERE w.opens_at = p_opens_at
       AND m.participant_id = (SELECT auth.uid())
  );
$$;

COMMENT ON FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) IS 'Whether the CALLER was placed in this group during the voice window of the group''s planned session whose window opens at p_opens_at (group_open_session_windows, then the register''s overlap rule, group_placements_during). False when no planned session''s window opens at that instant. The session_feedback policies'' gate: a feedback row names its session only by the instant its window opened, a value the client asserts, so the window''s close is taken from the plan. The overlap, not the room''s rule: a child keeps the feedback of a session they were on whatever became of their seat since, and a trial gamer gives it after their session ended. Self-scoping: it answers only about auth.uid(). SECURITY DEFINER because those policies call it as the querying role, which cannot read placements or the plan''s cancellations.';

REVOKE ALL ON FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) TO service_role;

-- ---------------------------------------------------------------------------
-- The voice room, the in-call chat and its roster.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_voice_group_member(p_group_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select
    public.is_admin()
    -- The seat arm: admitted to a session window open now, so a seat-holder
    -- is in the room of the session they are on the register of from its
    -- lead-in, and leaves it when someone ends their place or, on a trial
    -- whose session ran its course, when the window closes.
    or exists (
      select 1
      from public.group_open_session_windows(p_group_id) w
      where public.is_placed_in_session_window(p_group_id, w.opens_at, w.closes_at)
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

COMMENT ON FUNCTION public.is_voice_group_member(p_group_id uuid) IS 'Who may be in this group''s voice room now: an admin, a seat-holder the room of a session window open now admits (is_placed_in_session_window — placed in the group during the window, five minutes either side of the session, by a placement nobody has ended by now, or a trial''s that ended with its session: so a seat that starts with the session is in from the lead-in, a trial gamer stays until the window closes, and a gamer someone removes leaves at once), a gedu currently assigned to ANY group of the group''s product (a current period — an ended one is not in the room), a live substitution dated TODAY OR YESTERDAY in the product''s timezone, or a trainee of this group. With no window open no seat-holder is a member. ensure_chat_channel guards on it, and is_chat_channel_member reads its staff and trainee arms beside the channel''s own window. The substitution arm is the one thing on this surface that is date-scoped rather than group-wide, and it is the narrower of the two deliberate exceptions to "a sub sees everything the main gedu sees": a sub belongs in the room on the date they are substituting and on no other date of the group. "The session in question" is evaluated at CALL TIME because the predicate is handed a group and nothing else. The substitution arm ADDS to the assignment arm and narrows nothing — a gedu assigned to the product keeps the product-wide mobility they already had. Total boolean; consumed by the voice_zones and voice_private_zone_occupants policies, which is why it is granted to `authenticated` despite being a predicate. YESTERDAY counts beside today because a session dated Monday that runs past local midnight is still Monday''s session at 00:30 on Tuesday, and a session starting at 00:10 has its whole pre-window on the day before; asking about today alone ejects the substitute from the room and the chat at midnight, and refuses them before a small-hours start. The access window inside gedu_substitutes_session applies to whichever date matches. A TRAINEE (gedu_trains_group) is a member of their own group''s room only — group-scoped where an assignment is product-wide — and never a moderator, so the chat''s family time bound applies to them.';

REVOKE ALL ON FUNCTION public.is_voice_group_member(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_voice_group_member(p_group_id uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.is_chat_channel_member(p_channel_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE((
    SELECT
      CASE c.type
        WHEN 'group_session'::public.chat_channel_type THEN
          -- Staff read without a time bound: after-the-fact review is the
          -- whole point of keeping the rows.
          public.is_voice_group_moderator(c.group_id)
          OR (
            -- A participant of this channel's session: admitted to its room
            -- now, or a trainee of the group.
            (
              public.is_placed_in_session_window(
                c.group_id, c.session_opens_at, c.session_ends_at
              )
              OR public.gedu_trains_group(c.group_id)
            )
            -- A family participant reads around this channel's own window.
            AND now() < c.session_ends_at + interval '1 hour'
          )
      END
      FROM public.chat_channels c
     WHERE c.id = p_channel_id
  ), false);
$$;

COMMENT ON FUNCTION public.is_chat_channel_member(p_channel_id uuid) IS 'Who may READ this channel — the predicate every chat RLS policy and every chat RPC guard composes from, and the seam a later channel type extends by adding a branch. For a group_session channel: a moderator of the group''s room (is_voice_group_moderator) without a time bound, and otherwise a participant of the channel''s own session — a seat-holder that session''s room admits (is_placed_in_session_window over the channel''s window), or a trainee of the group — until an hour after the window closes. Asked of the channel''s window rather than of the room now, so a family keeps the chat of the session they were in for that hour, and a trial gamer is in it for the whole window; a seat-holder whose placement someone ended reads nothing from that instant. The bound is not belt-and-braces — postgres_changes respects RLS, so the subscriber reads these tables directly and any member''s own account can query PostgREST for them; without it that path returns every past session''s log. The one hour is chat''s own number, duplicated on purpose rather than derived from the TypeScript voice margins SQL cannot see. Total boolean: an unknown id is false, never NULL.';

REVOKE ALL ON FUNCTION public.is_chat_channel_member(p_channel_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_chat_channel_member(p_channel_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_chat_channel_member(p_channel_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.chat_channel_roster_ids(p_channel_id uuid) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT m.participant_id
    FROM public.chat_channels c
   CROSS JOIN LATERAL public.session_room_placements(
           c.group_id, c.session_opens_at, c.session_ends_at
         ) m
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

COMMENT ON FUNCTION public.chat_channel_roster_ids(p_channel_id uuid) IS 'Internal: the account ids a channel''s roster names — the seat-holders its session''s room admits now (session_room_placements over the channel''s window, the same people is_chat_channel_member admits), the product''s currently assigned gedus (a gedu whose period ended stays only through a message of theirs), the channel''s own group''s trainees, who are members of its room, and everyone who has a message in the channel. The single definition behind both get_chat_channel_roster and the send/edit mention validation, so the picker can never offer a name the send would refuse. Not exposed to `authenticated`: it is called from inside the SECURITY DEFINER chat RPCs.';

REVOKE ALL ON FUNCTION public.chat_channel_roster_ids(p_channel_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.chat_channel_roster_ids(p_channel_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- Session feedback: on that session's register, not in the group now.
-- ---------------------------------------------------------------------------

DROP POLICY session_feedback_insert ON public.session_feedback;
DROP POLICY session_feedback_select ON public.session_feedback;
DROP POLICY session_feedback_update ON public.session_feedback;

CREATE POLICY session_feedback_insert ON public.session_feedback FOR INSERT TO authenticated WITH CHECK (((participant_id = ( SELECT auth.uid() AS uid)) AND ( SELECT public.is_placed_in_planned_session_window(session_feedback.group_id, session_feedback.session_opens_at) AS is_placed_in_planned_session_window)));
CREATE POLICY session_feedback_select ON public.session_feedback FOR SELECT TO authenticated USING (((participant_id = ( SELECT auth.uid() AS uid)) AND ( SELECT public.is_placed_in_planned_session_window(session_feedback.group_id, session_feedback.session_opens_at) AS is_placed_in_planned_session_window)));
CREATE POLICY session_feedback_update ON public.session_feedback FOR UPDATE TO authenticated USING (((participant_id = ( SELECT auth.uid() AS uid)) AND ( SELECT public.is_placed_in_planned_session_window(session_feedback.group_id, session_feedback.session_opens_at) AS is_placed_in_planned_session_window))) WITH CHECK (((participant_id = ( SELECT auth.uid() AS uid)) AND ( SELECT public.is_placed_in_planned_session_window(session_feedback.group_id, session_feedback.session_opens_at) AS is_placed_in_planned_session_window)));

COMMENT ON COLUMN public.session_feedback.session_opens_at IS 'The instant the session window opened, CLIENT-ASSERTED: it arrives from the voice token response the room already holds. The policies admit a row only when it names a planned session''s window the child was placed in the group during (is_placed_in_planned_session_window), so feedback on a session the child was on stays theirs after their seat or placement has ended. A forged value can only name another window the forger was placed in, and mis-key the forger''s own row: the policies confine every row to its own participant. Contrast chat_channels.session_opens_at, which carries the same name and is server-derived, because it bounds what a FAMILY may read. Two columns with one name and different provenance have to be told apart at the column, not from memory.';
