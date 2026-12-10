--
-- Name: sells_seats_by_session(public.product_type); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sells_seats_by_session(p_product_type public.product_type) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT p_product_type = 'trial'::public.product_type;
$$;


--
-- Name: FUNCTION sells_seats_by_session(p_product_type public.product_type); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) IS 'Whether a product of this type sells its seats by session — a seat is one date of the product, the product-local day of the session it was booked for, and carries that date in seats.session_date — rather than open-ended from the moment it is written. True for a trial alone. The one place in the database a type maps to a seat shape: every rule about the shape asks this rather than naming a type, and the app''s mirror of the map (src/lib/products/seat-shape.ts) is held equal to it by a DB test sweeping every product type. A pure function of its argument, reading no table, so it answers every caller identically, anon included.';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: FUNCTION sells_seats_by_session(p_product_type public.product_type); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) FROM PUBLIC;
GRANT ALL ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) TO anon;
GRANT ALL ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) TO authenticated;
GRANT ALL ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) TO service_role;


