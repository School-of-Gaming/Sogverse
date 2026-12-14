--
-- Name: group_placements_during(uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) RETURNS TABLE(seat_id uuid, participant_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT m.seat_id, m.participant_id
    FROM public.group_members_during(p_group_id, p_starts_at, p_ends_at) m
   -- A participant paused for the whole session was not on it.
   WHERE NOT public.seat_paused_throughout(m.seat_id, p_starts_at, p_ends_at);
$$;


--
-- Name: FUNCTION group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'Internal: a session''s register — the seats placed in a group at some point during the session (group_members_during, the overlap rule), less a seat one pause covers for the whole session (seat_paused_throughout), each with its participant. The one register rule for gamers, asked by attendance, the session surfaces, the headcounts, the room and the feedback: a gamer who arrives late or leaves early is on it, a paused participant is not, and a pause starting or ending mid-session leaves them on. Asked with group_session_starts_at and group_session_ends_at. One row per seat, so a participant who held two seats over one session appears twice. No rows for a NULL instant. Not granted to `authenticated`.';


--
-- Name: FUNCTION group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) TO service_role;


