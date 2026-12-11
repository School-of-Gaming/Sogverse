--
-- Name: count_held_seats(uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COUNT(*)::INTEGER
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at)
     AND tstzrange(s.started_at, s.ended_at, '[)')
         && tstzrange(p_starts_at, p_ends_at, '[)');
$$;


--
-- Name: FUNCTION count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'The seats on a product that hold their place (is_held_seat) and overlap the period [p_starts_at, p_ends_at), p_ends_at NULL meaning open-ended — the number a product''s seat cap is measured against for a new seat with that period, since the cap says that at no instant are more than seat_count seats live at once. A club''s new seat starts now and is open, and every held seat overlaps it, so a club counts every held seat; a dated seat''s new seat is one day (dated_seat_period), and only the seats of that date overlap it. A waitlist entry and a pending booking hold no seat and are not counted. Asked by a writer holding the product lock, and by the seat-count reads. service_role only.';


--
-- Name: FUNCTION count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) TO service_role;


