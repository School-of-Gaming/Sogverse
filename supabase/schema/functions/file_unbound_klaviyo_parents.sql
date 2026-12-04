--
-- Name: file_unbound_klaviyo_parents(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.file_unbound_klaviyo_parents(p_customer_ids uuid[]) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_ids uuid[];
BEGIN
  -- A parent already filed is left as they are: filing again would reset a
  -- failing row's backoff every time somebody looked.
  SELECT coalesce(array_agg(p.id), '{}')
    INTO v_ids
    FROM public.profiles p
   WHERE p.id = ANY (p_customer_ids)
     AND p.role = 'customer'::public.user_role
     AND p.registration_completed_at IS NOT NULL
     AND NOT EXISTS (SELECT 1
                       FROM public.klaviyo_profile_links l
                      WHERE l.customer_id = p.id)
     AND NOT EXISTS (SELECT 1
                       FROM public.klaviyo_profile_outbox o
                      WHERE o.customer_id = p.id);

  PERFORM public.file_klaviyo_profiles(v_ids);
  RETURN cardinality(v_ids);
END;
$$;


--
-- Name: FUNCTION file_unbound_klaviyo_parents(p_customer_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.file_unbound_klaviyo_parents(p_customer_ids uuid[]) IS 'Files in the Klaviyo profile outbox those of the named ids who are registered parents, neither bound in klaviyo_profile_links nor already filed, and answers how many it filed; the filing kicks the sync, whose profile sync binds them. The one place that decides an unbound parent may be filed. It is how a parent synced before the binding existed, whom no change would file, comes to be bound: file_unbound_klaviyo_parents_with_due_events passes it every parent with an event waiting, the parent''s email marketing in Settings passes it the parent on finding them unbound, and get_admin_klaviyo_profile_id passes it the parent an admin opens. Service role only.';


--
-- Name: FUNCTION file_unbound_klaviyo_parents(p_customer_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.file_unbound_klaviyo_parents(p_customer_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.file_unbound_klaviyo_parents(p_customer_ids uuid[]) TO service_role;


