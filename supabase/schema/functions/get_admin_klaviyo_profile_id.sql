--
-- Name: get_admin_klaviyo_profile_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_admin_klaviyo_profile_id(p_customer_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM public.assert_admin();

  -- An admin looking at a registered parent who is not bound files them, so
  -- the page answers with the profile once the sync has bound them.
  PERFORM public.file_unbound_klaviyo_parents(ARRAY[p_customer_id]);

  RETURN (SELECT l.klaviyo_profile_id
            FROM public.klaviyo_profile_links l
           WHERE l.customer_id = p_customer_id);
END;
$$;


--
-- Name: FUNCTION get_admin_klaviyo_profile_id(p_customer_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_admin_klaviyo_profile_id(p_customer_id uuid) IS 'The Klaviyo profile id the parent is bound to in klaviyo_profile_links, or NULL when they are not bound, for the admin user page''s link to the profile. A registered parent it finds unbound and not yet filed it files for a profile sync through file_unbound_klaviyo_parents, so it is volatile: looking is what binds a quiet parent synced before the binding existed. Admin-only, guard-first on assert_admin; it crosses the boundary of klaviyo_profile_links and the profile outbox, which grant authenticated nothing.';


--
-- Name: FUNCTION get_admin_klaviyo_profile_id(p_customer_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_admin_klaviyo_profile_id(p_customer_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_admin_klaviyo_profile_id(p_customer_id uuid) TO authenticated;


