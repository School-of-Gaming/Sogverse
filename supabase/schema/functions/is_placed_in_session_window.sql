--
-- Name: is_placed_in_session_window(uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.group_placements_during(p_group_id, p_opens_at, p_closes_at) m
     WHERE m.participant_id = (SELECT auth.uid())
  );
$$;


--
-- Name: FUNCTION is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) IS 'Internal: whether the CALLER holds a seat placed in this group at some point during a session''s voice window, [p_opens_at, p_closes_at) — five minutes before the session starts to five minutes after it ends — by the register''s overlap rule (group_placements_during). Only the seat''s occupant: a parent paying for a child''s seat is not placed anywhere, so a parent passes only on their own seat. The one seat question of a session''s room: the seat arm of is_voice_group_member asks it of each window open now, is_chat_channel_member of the channel''s stored window, and the session_feedback policies, through is_placed_in_planned_session_window, of the planned window the row names — so a trial gamer reaches all three from five minutes before their session until its window closes, and a child keeps the feedback of a session they attended whatever became of their seat since. The voice token route asks the same rule of the open window on the joiner''s behalf. Not granted to `authenticated`: its callers are SECURITY DEFINER.';


--
-- Name: FUNCTION is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_placed_in_session_window(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) TO service_role;


