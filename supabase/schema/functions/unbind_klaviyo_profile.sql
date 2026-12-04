--
-- Name: unbind_klaviyo_profile(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  DELETE FROM public.klaviyo_profile_links l
   WHERE l.customer_id        = p_customer_id
     AND l.klaviyo_profile_id = p_klaviyo_profile_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- A parent who is still a customer has lost a profile Klaviyo no longer
  -- holds, and is filed so that the next profile sync binds them afresh; until
  -- it has, their events wait. A parent who is gone is filed by nothing.
  PERFORM public.enqueue_klaviyo_profiles(ARRAY[p_customer_id]);
  RETURN true;
END;
$$;


--
-- Name: FUNCTION unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) IS 'Removes a parent''s binding only while it still names p_klaviyo_profile_id, and answers whether it did. The sync calls it when Klaviyo answers that it no longer holds the bound profile, and once it has deleted a gone parent''s profile; naming the id means a binding made since, to another profile, is left alone. A parent it unbinds who is still a customer is filed in the profile outbox through enqueue_klaviyo_profiles, so the next profile sync binds them afresh. Service role only.';


--
-- Name: FUNCTION unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) TO service_role;


