--
-- Name: has_live_seat_on_product(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_live_seat_on_product(p_product_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.product_id = p_product_id
       AND (s.customer_id = (SELECT auth.uid()) OR s.participant_id = (SELECT auth.uid()))
       AND public.is_live_seat(s.started_at, s.ended_at)
  );
$$;


--
-- Name: FUNCTION has_live_seat_on_product(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.has_live_seat_on_product(p_product_id uuid) IS 'Whether the CALLER pays for or holds a seat on this product that is live now (is_live_seat), placed in a group or not. Self-scoping: it answers only about auth.uid(), and an unknown product is false. SECURITY DEFINER because the policy on gedu_group_assignments calls it as the querying role. Exposed to `authenticated` because that policy must be able to call it.';


--
-- Name: FUNCTION has_live_seat_on_product(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.has_live_seat_on_product(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_live_seat_on_product(p_product_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.has_live_seat_on_product(p_product_id uuid) TO service_role;


