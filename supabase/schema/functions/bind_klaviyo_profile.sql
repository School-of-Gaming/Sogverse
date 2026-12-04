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
  -- Only a registered parent is ever given a Klaviyo profile, and the stamp is
  -- never taken back, so a parent who still owes it has nothing to bind. The
  -- event claim relies on that to hold their events back.
  IF public.klaviyo_parent_owes_registration(p_customer_id) THEN
    RAISE EXCEPTION 'A parent who still owes their registration has no Klaviyo profile to bind';
  END IF;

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

COMMENT ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) IS 'Binds a parent to a Klaviyo profile if they are not bound yet, and answers the Klaviyo id they are bound to now: p_klaviyo_profile_id when this call bound them, the existing id when they were already bound, which is never overwritten. Raises unique_violation when another parent already holds that Klaviyo id, and refuses a parent who still owes their registration, who has no snapshot and so no profile. Service role only.';


--
-- Name: FUNCTION bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) TO service_role;


