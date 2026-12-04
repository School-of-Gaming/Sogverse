--
-- Name: get_klaviyo_profile_links(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_klaviyo_profile_links(p_customer_ids uuid[]) RETURNS TABLE(customer_id uuid, klaviyo_profile_id text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT l.customer_id, l.klaviyo_profile_id
    FROM public.klaviyo_profile_links l
   WHERE l.customer_id = ANY (p_customer_ids);
$$;


--
-- Name: FUNCTION get_klaviyo_profile_links(p_customer_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_klaviyo_profile_links(p_customer_ids uuid[]) IS 'The Klaviyo profile id each named parent is bound to: one row per named parent that is bound, and none for one that is not. Service role only.';


--
-- Name: FUNCTION get_klaviyo_profile_links(p_customer_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_klaviyo_profile_links(p_customer_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_klaviyo_profile_links(p_customer_ids uuid[]) TO service_role;


