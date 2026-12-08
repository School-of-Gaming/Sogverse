--
-- Name: group_members_now(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.group_members_now(p_group_id uuid) RETURNS TABLE(seat_id uuid, participant_id uuid, customer_id uuid, seat_started_at timestamp with time zone, placed_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.id, s.participant_id, s.customer_id, s.started_at, pl.started_at
    FROM public.seat_placements pl
    JOIN public.seats s ON s.id = pl.seat_id
   WHERE pl.group_id = p_group_id
     AND pl.ended_at IS NULL
     AND public.is_live_seat(s.started_at, s.ended_at);
$$;


--
-- Name: FUNCTION group_members_now(p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_members_now(p_group_id uuid) IS 'Internal: the seats placed in a group now — a seat live now (is_live_seat) whose placement in the group is open — each with its participant, the customer who pays for it, when the seat started (seat_started_at) and when it entered the group (placed_at, the open placement''s start). The one rule every reader meaning "in the group now" asks: rosters, head counts, the chat roster, the voice room, who a gedu teaches, and the targets of the notes, creations and game-account writers. A reader asking who was at a session asks group_placements_during instead. At most one row per participant, since a participant holds one open seat per product and an open seat one open placement. Not granted to `authenticated`.';


--
-- Name: FUNCTION group_members_now(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_members_now(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_members_now(p_group_id uuid) TO service_role;


