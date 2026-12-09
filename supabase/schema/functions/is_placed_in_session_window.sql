--
-- Name: is_placed_in_session_window(uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: FUNCTION is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) IS 'Internal: whether a session''s room admits the CALLER now through a seat of theirs (session_room_placements): placed in the group during the session''s voice window, [p_opens_at, p_closes_at) — five minutes before the session starts to five minutes after it ends — by a placement nobody has ended by now, or a trial''s that ended with its session. Only the seat''s occupant: a parent paying for a child''s seat is not placed anywhere, so a parent passes only on their own seat. The seat arm of is_voice_group_member asks it of each window open now, and is_chat_channel_member of the channel''s stored window. Not granted to `authenticated`: its callers are SECURITY DEFINER.';


--
-- Name: FUNCTION is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) TO service_role;


