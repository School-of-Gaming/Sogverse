--
-- Name: group_next_session_date(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.group_next_session_date(p_group_id uuid) RETURNS date
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT planned.session_date
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   CROSS JOIN LATERAL public.planned_group_sessions(
         p.id,
         -- The day before the product-local today, so a session still running
         -- past midnight is in.
         (now() AT TIME ZONE p.timezone)::date - 1,
         public.session_plan_horizon(p.id, g.id)
       ) AS planned
   WHERE g.id = p_group_id
     AND NOT (g.id = ANY (planned.cancelled_group_ids))
     -- A session is the next one until its voice window closes, five minutes
     -- after its end: the tail group_open_session_windows uses and
     -- VOICE_CONFIG.SESSION_WINDOW_AFTER_MINUTES twins, so the date is the one
     -- the Join names.
     AND planned.ends_at + interval '5 minutes' > now()
   ORDER BY planned.session_date, planned.starts_at
   LIMIT 1;
$$;


--
-- Name: FUNCTION group_next_session_date(p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_next_session_date(p_group_id uuid) IS 'Internal: the date of the group''s next session — the one the Join on its card and its workspace names: the soonest planned session (planned_group_sessions, read from the day before the product-local today to session_plan_horizon for the group) that the group has not cancelled and whose voice window has not closed, five minutes after its end, so a session in progress is still the next one. NULL when no session is ahead: the run has ended, or every session ahead within the horizon is cancelled. The client finds the same session from the same plan (nextRunning in src/lib/planned-sessions.ts). SECURITY INVOKER, reached from inside SECURITY DEFINER readers.';


--
-- Name: FUNCTION group_next_session_date(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_next_session_date(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_next_session_date(p_group_id uuid) TO service_role;


