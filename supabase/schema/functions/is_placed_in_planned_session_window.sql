--
-- Name: is_placed_in_planned_session_window(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: FUNCTION is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) IS 'Whether the CALLER was placed in this group during the voice window of the group''s planned session whose window opens at p_opens_at (group_open_session_windows, then the register''s overlap rule, group_placements_during). False when no planned session''s window opens at that instant. The session_feedback policies'' gate: a feedback row names its session only by the instant its window opened, a value the client asserts, so the window''s close is taken from the plan. The overlap, not the room''s rule: a child keeps the feedback of a session they were on whatever became of their seat since, and a trial gamer gives it after their session ended. Self-scoping: it answers only about auth.uid(). SECURITY DEFINER because those policies call it as the querying role, which cannot read placements or the plan''s cancellations.';


--
-- Name: FUNCTION is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.is_placed_in_planned_session_window(p_group_id uuid, p_opens_at timestamp with time zone) TO service_role;


