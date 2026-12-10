--
-- Name: bind_klaviyo_profile(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_bound text;
BEGIN
  BEGIN
    INSERT INTO public.klaviyo_profile_links (customer_id, klaviyo_profile_id)
    VALUES (p_customer_id, p_klaviyo_profile_id)
    ON CONFLICT (customer_id) DO NOTHING
    RETURNING klaviyo_profile_id INTO v_bound;
  EXCEPTION WHEN unique_violation THEN
    -- The parent's own row is the conflict the insert absorbs, so this is the
    -- Klaviyo id already bound to another parent.
    RAISE EXCEPTION 'Klaviyo profile % is already bound to another parent', p_klaviyo_profile_id
      USING ERRCODE = 'unique_violation';
  END;

  IF v_bound IS NULL THEN
    -- Already bound, perhaps by a sync that committed a moment ago: the
    -- existing id stands.
    SELECT l.klaviyo_profile_id INTO v_bound
      FROM public.klaviyo_profile_links l
     WHERE l.customer_id = p_customer_id;
  END IF;
  RETURN v_bound;
END;
$$;


--
-- Name: FUNCTION bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) IS 'Binds a parent to a Klaviyo profile if they are not bound yet, and answers the Klaviyo id they are bound to now: p_klaviyo_profile_id when this call bound them, the existing id when they were already bound, which is never overwritten. Raises unique_violation when another parent already holds that Klaviyo id. The profile sync calls it for a parent get_klaviyo_parent_snapshots answers for. Service role only.';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: FUNCTION bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) TO service_role;


