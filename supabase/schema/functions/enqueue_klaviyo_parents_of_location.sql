--
-- Name: enqueue_klaviyo_parents_of_location(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enqueue_klaviyo_parents_of_location(p_location_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT public.enqueue_klaviyo_profiles(ARRAY(
    SELECT p.id
      FROM public.profiles p
     WHERE p.home_location_id = p_location_id
    UNION
    SELECT s.customer_id
      FROM public.products pr
      JOIN public.seats s ON s.product_id = pr.id
     WHERE pr.location_id = p_location_id
    UNION
    SELECT w.customer_id
      FROM public.products pr
      JOIN public.waitlist_entries w ON w.product_id = pr.id
     WHERE pr.location_id = p_location_id
  ));
$$;


--
-- Name: FUNCTION enqueue_klaviyo_parents_of_location(p_location_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.enqueue_klaviyo_parents_of_location(p_location_id uuid) IS 'Files in the Klaviyo profile outbox every parent whose home location this is, because a parent''s Klaviyo profile carries their home location''s name and country, and every parent paying for a seat — live or ended — or holding a waitlist entry on a product at this location, because a product document carries its location''s name. A fan-out over one location''s parents, seats and waitlist entries. Granted to nobody.';


--
-- Name: FUNCTION enqueue_klaviyo_parents_of_location(p_location_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.enqueue_klaviyo_parents_of_location(p_location_id uuid) FROM PUBLIC;


