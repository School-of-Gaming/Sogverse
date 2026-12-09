--
-- Name: group_session_ends_at(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.group_session_ends_at(p_group_id uuid, p_session_date date) RETURNS timestamp with time zone
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
           -- A stored session keeps the end it was written with.
           (SELECT gs.ends_at
              FROM public.group_sessions gs
             WHERE gs.group_id     = p_group_id
               AND gs.session_date = p_session_date),
           -- Otherwise the plan's end, a holiday-withdrawn date included, from
           -- the same planned session group_session_starts_at takes its start
           -- from.
           (SELECT planned.ends_at
              FROM public.product_groups g
             CROSS JOIN LATERAL public.planned_session_dates(
                     g.product_id, p_session_date, p_session_date, true
                   ) AS planned
             WHERE g.id = p_group_id
             ORDER BY planned.starts_at
             LIMIT 1),
           -- A date the plan has no session on: the session is its start
           -- instant alone.
           public.group_session_starts_at(p_group_id, p_session_date)
         );
$$;


--
-- Name: FUNCTION group_session_ends_at(p_group_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_session_ends_at(p_group_id uuid, p_session_date date) IS 'Internal: the end instant of the session a (group, date) names, the twin of group_session_starts_at. The stored group_sessions row''s ends_at when there is one; else the plan''s end from planned_session_dates, holiday-withdrawn dates included; else the session''s start, so a date the plan has no session on is the single instant group_session_starts_at gives. NULL only for a group that does not exist. Not granted to `authenticated`.';


--
-- Name: FUNCTION group_session_ends_at(p_group_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_session_ends_at(p_group_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_session_ends_at(p_group_id uuid, p_session_date date) TO service_role;


