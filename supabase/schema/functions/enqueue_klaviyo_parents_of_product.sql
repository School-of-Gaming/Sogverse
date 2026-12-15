--
-- Name: enqueue_klaviyo_parents_of_product(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enqueue_klaviyo_parents_of_product(p_product_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT public.enqueue_klaviyo_profiles(ARRAY(
    SELECT s.customer_id
      FROM public.seats s
     WHERE s.product_id = p_product_id
    UNION
    SELECT w.customer_id
      FROM public.waitlist_entries w
     WHERE w.product_id = p_product_id
  ));
$$;


--
-- Name: FUNCTION enqueue_klaviyo_parents_of_product(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.enqueue_klaviyo_parents_of_product(p_product_id uuid) IS 'Files in the Klaviyo profile outbox every parent paying for a seat on a product — live or ended — or holding a waitlist entry on it, because a parent''s Klaviyo profile lists their products by name, topic, type and dates. A fan-out over one product''s seats and waitlist entries. Granted to nobody.';


--
-- Name: FUNCTION enqueue_klaviyo_parents_of_product(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.enqueue_klaviyo_parents_of_product(p_product_id uuid) FROM PUBLIC;


