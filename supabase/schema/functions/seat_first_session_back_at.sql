--
-- Name: seat_first_session_back_at(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seat_first_session_back_at(p_seat_id uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT planned.starts_at
    FROM public.seat_pauses p
    JOIN public.seats s     ON s.id  = p.seat_id
    JOIN public.products pr ON pr.id = s.product_id
         -- The seat's group now: its placement holding a place. An unplaced
         -- seat has no session to come back to.
    JOIN public.seat_placements pl
      ON pl.seat_id = s.id
     AND public.is_held_placement(pl.ended_at)
   CROSS JOIN LATERAL (
         SELECT public.seat_pause_effective_end(p.resumes_at, p.ended_at) AS until
       ) AS e
         -- From the day the pause starts to a year past its effective end:
         -- the session after it is inside unless a year of the group's
         -- sessions is cancelled, and a term ending sooner clips the span.
   CROSS JOIN LATERAL public.planned_group_sessions(
         pr.id,
         (p.started_at AT TIME ZONE pr.timezone)::date,
         (e.until AT TIME ZONE pr.timezone)::date + 366
       ) AS planned
   WHERE p.seat_id = p_seat_id
     -- A pause not ended with an end in sight: its planned resume, still
     -- ahead or within the grace past it. One with none, or one whose grace
     -- ran out without the pause ending, has no session back yet.
     AND p.ended_at IS NULL
     AND isfinite(e.until)
     -- A session under way when the pause starts is not one the child comes
     -- back to.
     AND planned.starts_at >= p.started_at
     -- A session that runs: not cancelled by the group (a holiday is never in
     -- the plan).
     AND NOT (pl.group_id = ANY (planned.cancelled_group_ids))
     AND (s.ended_at  IS NULL OR planned.starts_at < s.ended_at)
     AND (pl.ended_at IS NULL OR planned.starts_at < pl.ended_at)
     AND NOT public.seat_paused_throughout(s.id, planned.starts_at, planned.ends_at)
   ORDER BY planned.starts_at
   LIMIT 1;
$$;


--
-- Name: FUNCTION seat_first_session_back_at(p_seat_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.seat_first_session_back_at(p_seat_id uuid) IS 'The start instant of the first session the seat''s participant can join again after its pause: for a pause not ended with an end in sight (seat_pause_effective_end: its planned resume, resumes_at, still ahead or within the grace past it, seat_pause_resume_grace), the first planned session of the seat''s group now (its placement holding a place, is_held_placement) that starts at or after the pause''s start, runs — on the plan (planned_group_sessions: the schedule inside the term, less the holiday breaks) and not cancelled by the group — falls within the seat and the placement, and is not paused throughout (seat_paused_throughout). The answer a family and an admin (pause_state) are shown instead of any billing date. NULL when the seat has no such pause (none, ended, no planned resume, or one whose grace ran out — the resumption payment failed and the child stays paused until Stripe resumes it), when the seat is unplaced, or when the group has no such session within a year of the planned resume or before the term ends. A pause scheduled ahead answers too. Granted to service_role; the SECURITY DEFINER readers call it.';


--
-- Name: FUNCTION seat_first_session_back_at(p_seat_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.seat_first_session_back_at(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_first_session_back_at(p_seat_id uuid) TO service_role;


