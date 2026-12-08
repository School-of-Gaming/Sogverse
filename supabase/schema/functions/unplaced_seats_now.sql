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
     AND public.is_live_seat(s.started_at, s.ended_at)
     AND NOT EXISTS (
           SELECT 1
             FROM public.seat_placements pl
            WHERE pl.seat_id = s.id
              AND pl.ended_at IS NULL
         );
$$;


--
-- Name: FUNCTION unplaced_seats_now(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.unplaced_seats_now(p_product_id uuid) IS 'Internal: a product''s unassigned inbox — the seats on it live now (is_live_seat) with no open placement in any of its groups — each with its participant, the customer who pays for it and when the seat started. The counterpart of group_members_now, and the one rule the groups panel and the admin dashboard ask. Not granted to `authenticated`.';


--
-- Name: FUNCTION unplaced_seats_now(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.unplaced_seats_now(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.unplaced_seats_now(p_product_id uuid) TO service_role;


