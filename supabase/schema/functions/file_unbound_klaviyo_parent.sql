--
-- Name: file_unbound_klaviyo_parent(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.file_unbound_klaviyo_parent(p_customer_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- A parent already filed is left as they are: filing again would reset a
  -- failing row's backoff every time somebody looked.
  IF NOT EXISTS (SELECT 1
                   FROM public.profiles p
                  WHERE p.id = p_customer_id
                    AND p.role = 'customer'::public.user_role
                    AND p.registration_completed_at IS NOT NULL)
     OR EXISTS (SELECT 1
                  FROM public.klaviyo_profile_links l
                 WHERE l.customer_id = p_customer_id)
     OR EXISTS (SELECT 1
                  FROM public.klaviyo_profile_outbox o
                 WHERE o.customer_id = p_customer_id) THEN
    RETURN false;
  END IF;

  PERFORM public.file_klaviyo_profiles(ARRAY[p_customer_id]);
  RETURN true;
END;
$$;


--
-- Name: FUNCTION file_unbound_klaviyo_parent(p_customer_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.file_unbound_klaviyo_parent(p_customer_id uuid) IS 'Files one registered parent in the Klaviyo profile outbox when they are neither bound in klaviyo_profile_links nor already filed, and answers whether it did; the filing kicks the sync, whose profile sync binds them. The observation point for a quiet parent synced before the binding existed, whom no event or change would file: the parent''s email marketing in Settings calls it on finding them unbound, and get_admin_klaviyo_profile_id does when an admin opens their user page. Service role only.';


--
-- Name: FUNCTION file_unbound_klaviyo_parent(p_customer_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.file_unbound_klaviyo_parent(p_customer_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.file_unbound_klaviyo_parent(p_customer_id uuid) TO service_role;


