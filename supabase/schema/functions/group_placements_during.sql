--
-- Name: group_placements_during(uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) RETURNS TABLE(seat_id uuid, participant_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT DISTINCT pl.seat_id, s.participant_id
    FROM public.seat_placements pl
    JOIN public.seats s ON s.id = pl.seat_id
   WHERE pl.group_id = p_group_id
     AND (pl.ended_at IS NULL OR p_starts_at < pl.ended_at)
     AND CASE
           -- A session with a length: the placement began before it ended.
           WHEN p_ends_at > p_starts_at THEN pl.started_at < p_ends_at
           -- A session that is one instant: the placement holds it.
           ELSE pl.started_at <= p_starts_at
         END
     -- A participant paused for the whole session was not on it.
     AND NOT public.seat_paused_throughout(pl.seat_id, p_starts_at, p_ends_at);
$$;


--
-- Name: FUNCTION group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'Internal: the seats placed in a group at some point during a session, each with its participant — the one register rule for gamers. A placement counts when it overlaps the session, [started_at, ended_at) against [p_starts_at, p_ends_at): placed before the session ended and not moved out or gone before it started, because a gamer who arrives late or leaves early still attended. A session whose end equals its start is that one instant, and a placement counts when it holds it. A seat one pause covers for the whole session (seat_paused_throughout) is left off, so a paused participant is not on it; a pause starting or ending mid-session leaves them on. Asked with group_session_starts_at and group_session_ends_at. One row per seat, so a participant who held two seats over one session appears twice. No rows for a NULL instant. Not granted to `authenticated`.';


--
-- Name: FUNCTION group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) TO service_role;


