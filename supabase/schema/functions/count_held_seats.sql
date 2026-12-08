--
-- Name: count_held_seats(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.count_held_seats(p_product_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COUNT(*)::INTEGER
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at);
$$;


--
-- Name: FUNCTION count_held_seats(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.count_held_seats(p_product_id uuid) IS 'The seats on a product that hold their place (is_held_seat) — the number its seat cap is measured against, asked by a writer holding the product lock. A waitlist entry and a pending booking hold no seat and are not counted. service_role only.';


--
-- Name: FUNCTION count_held_seats(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.count_held_seats(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.count_held_seats(p_product_id uuid) TO service_role;


