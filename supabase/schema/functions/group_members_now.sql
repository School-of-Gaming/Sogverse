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
     AND public.is_held_placement(pl.ended_at)
     AND public.is_held_seat(s.ended_at);
$$;


--
-- Name: FUNCTION group_members_now(p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_members_now(p_group_id uuid) IS 'Internal: the seats holding a place in a group now — a placement in the group that holds its place (is_held_placement), whether it has started or is still to start, of a seat that holds its place (is_held_seat) — each with its participant, the customer who pays for it, when the seat started (seat_started_at) and when it enters or entered the group (placed_at, the placement''s start, which on a dated seat booked ahead is the start of its date''s product-local day). The one rule every reader meaning "in the group now" asks: rosters, head counts, who a gedu teaches, the targets of the notes, creations and game-account writers, and the family''s read of its group. A club''s seat and placement start at booking, so on a club this is the seats placed in the group live now. A reader asking who was at a session asks group_placements_during instead. At most one row per participant, since a participant holds at most one seat per product that holds its place — start_seat ends a dated seat whose session is over when the enrollment''s next is written — and a seat at most one placement that does.';


--
-- Name: FUNCTION group_members_now(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_members_now(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_members_now(p_group_id uuid) TO service_role;


