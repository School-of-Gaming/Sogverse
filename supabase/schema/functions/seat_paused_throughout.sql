--
-- Name: seat_paused_throughout(uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     CROSS JOIN LATERAL (
       SELECT public.seat_pause_effective_end(p.resumes_at, p.ended_at) AS ends_at
     ) e
     WHERE p.seat_id = p_seat_id
       AND p.started_at <= p_starts_at
       AND e.ends_at >= p_ends_at
       -- A window that is one instant: the pause holds it.
       AND e.ends_at > p_starts_at
  );
$$;


--
-- Name: FUNCTION seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'Whether one pause of the seat covers the whole of [p_starts_at, p_ends_at): it started at or before p_starts_at and its effective end (seat_pause_effective_end) is at or after p_ends_at — ended_at once the pause has ended; while it has not, resumes_at until the grace past it has run out (seat_pause_resume_grace); otherwise none, so a pause with no planned resume, or whose planned resume and grace passed without Stripe reporting it resumed, covers every session until it ends. So a past session inside an ended pause stays covered for good, a session after a planned resume still ahead, or just passed within the grace, is not covered, and a pause starting or ending mid-session covers nothing of it. A window that is one instant is covered when a pause holds it. A pause scheduled ahead covers the sessions it will. False for a NULL instant. The one question of "paused at a session", asked by group_placements_during. Granted to service_role; the SECURITY DEFINER readers call it.';


--
-- Name: FUNCTION seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) TO service_role;


