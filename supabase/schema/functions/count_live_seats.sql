--
-- Name: count_live_seats(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.count_live_seats(p_product_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COUNT(*)::INTEGER
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND (s.ended_at IS NULL OR s.ended_at > now());
$$;


--
-- Name: FUNCTION count_live_seats(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.count_live_seats(p_product_id uuid) IS 'The seats on a product that have not ended — every open seat, and one ending at an instant still to come — the number its seat cap is measured against, asked by a writer holding the product lock. Not is_live_seat: that asks about the transaction''s now(), which predates the lock, so a seat another writer started while this one queued would not yet be live to it and the cap would let one more through. A waitlist entry and a pending booking hold no seat and are not counted. service_role only.';


--
-- Name: FUNCTION count_live_seats(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.count_live_seats(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.count_live_seats(p_product_id uuid) TO service_role;


