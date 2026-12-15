--
-- Name: unplaced_seats_now(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.unplaced_seats_now(p_product_id uuid) RETURNS TABLE(seat_id uuid, participant_id uuid, customer_id uuid, seat_started_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.id, s.participant_id, s.customer_id, s.started_at
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at)
     AND NOT EXISTS (
           SELECT 1
             FROM public.seat_placements pl
            WHERE pl.seat_id = s.id
              AND public.is_held_placement(pl.ended_at)
         );
$$;


--
-- Name: FUNCTION unplaced_seats_now(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.unplaced_seats_now(p_product_id uuid) IS 'Internal: a product''s unassigned inbox — the seats on it that hold their place (is_held_seat), started or still to start, with no placement holding a place in any of its groups (is_held_placement) — each with its participant, the customer who pays for it and when the seat started. So a trial booked ahead on a product with several groups is in the inbox from booking. The counterpart of group_members_now, and the one rule the groups panel and the admin dashboard ask. Not granted to `authenticated`.';


--
-- Name: FUNCTION unplaced_seats_now(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.unplaced_seats_now(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.unplaced_seats_now(p_product_id uuid) TO service_role;


