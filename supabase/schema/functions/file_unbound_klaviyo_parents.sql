--
-- Name: file_unbound_klaviyo_parents(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.file_unbound_klaviyo_parents() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT coalesce(array_agg(DISTINCT e.customer_id), '{}')
    INTO v_ids
    FROM public.klaviyo_event_outbox e
    JOIN public.profiles p
      ON p.id = e.customer_id
     AND p.role = 'customer'::public.user_role
     AND p.registration_completed_at IS NOT NULL
   WHERE e.next_attempt_at <= now()
     AND (e.leased_until IS NULL OR e.leased_until <= now())
     AND NOT EXISTS (SELECT 1
                       FROM public.klaviyo_profile_links l
                      WHERE l.customer_id = e.customer_id)
     AND NOT EXISTS (SELECT 1
                       FROM public.klaviyo_profile_outbox o
                      WHERE o.customer_id = e.customer_id);

  PERFORM public.file_klaviyo_profiles(v_ids);
  RETURN cardinality(v_ids);
END;
$$;


--
-- Name: FUNCTION file_unbound_klaviyo_parents(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.file_unbound_klaviyo_parents() IS 'Files in the Klaviyo profile outbox every registered parent with a due event who is neither bound in klaviyo_profile_links nor already filed, and answers how many it filed. claim_klaviyo_event_jobs never claims such a parent''s events, and nothing else would file them: a parent whose profile was last synced before the binding existed. The sync calls it before every claim of events, so such a parent binds themselves on the next profile sync and their events follow. Service role only.';


--
-- Name: FUNCTION file_unbound_klaviyo_parents(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.file_unbound_klaviyo_parents() FROM PUBLIC;
GRANT ALL ON FUNCTION public.file_unbound_klaviyo_parents() TO service_role;


