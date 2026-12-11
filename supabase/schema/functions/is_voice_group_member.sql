--
-- Name: is_voice_group_member(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_voice_group_member(p_group_id uuid) RETURNS boolean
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


--
-- Name: FUNCTION is_voice_group_member(p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_voice_group_member(p_group_id uuid) IS 'Who may be in this group''s voice room now: an admin, a seat-holder the room of a session window open now admits (is_placed_in_session_window — placed in the group during the window, five minutes either side of the session, by a placement nobody has ended by now, or a trial''s that ended with its session: so a seat that starts with the session is in from the lead-in, a trial gamer stays until the window closes, and a gamer someone removes leaves at once), a gedu currently assigned to ANY group of the group''s product (a current period — an ended one is not in the room), a live substitution dated TODAY OR YESTERDAY in the product''s timezone, or a trainee of this group. With no window open no seat-holder is a member. ensure_chat_channel guards on it, and is_chat_channel_member reads its staff and trainee arms beside the channel''s own window. The substitution arm is the one thing on this surface that is date-scoped rather than group-wide, and it is the narrower of the two deliberate exceptions to "a sub sees everything the main gedu sees": a sub belongs in the room on the date they are substituting and on no other date of the group. "The session in question" is evaluated at CALL TIME because the predicate is handed a group and nothing else. The substitution arm ADDS to the assignment arm and narrows nothing — a gedu assigned to the product keeps the product-wide mobility they already had. Total boolean; consumed by the voice_zones and voice_private_zone_occupants policies, which is why it is granted to `authenticated` despite being a predicate. YESTERDAY counts beside today because a session dated Monday that runs past local midnight is still Monday''s session at 00:30 on Tuesday, and a session starting at 00:10 has its whole pre-window on the day before; asking about today alone ejects the substitute from the room and the chat at midnight, and refuses them before a small-hours start. The access window inside gedu_substitutes_session applies to whichever date matches. A TRAINEE (gedu_trains_group) is a member of their own group''s room only — group-scoped where an assignment is product-wide — and never a moderator, so the chat''s family time bound applies to them.';


--
-- Name: FUNCTION is_voice_group_member(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_voice_group_member(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_voice_group_member(p_group_id uuid) TO authenticated;


