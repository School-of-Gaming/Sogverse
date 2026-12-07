--
-- Name: auth_user_sign_up_state(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.auth_user_sign_up_state(p_user_id uuid) RETURNS TABLE(email text, is_clean boolean, has_profile boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT u.email::text,
         public.auth_user_clean_for_sign_up(u.id, u.email),
         EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id)
    FROM auth.users u
   WHERE u.id = p_user_id;
$$;


--
-- Name: FUNCTION auth_user_sign_up_state(p_user_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.auth_user_sign_up_state(p_user_id uuid) IS 'What a sign-up needs to know about an auth user before building an account on it: its address, whether the row is clean for that address (auth_user_clean_for_sign_up), and whether it already has a profile. No row when the auth user does not exist. The sign-up routes build an account only on a clean row, and the create functions hold the row to the same rule under a lock. Its boundary is auth.users and auth.identities, which no API role can read, so service_role only.';


--
-- Name: FUNCTION auth_user_sign_up_state(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.auth_user_sign_up_state(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.auth_user_sign_up_state(p_user_id uuid) TO service_role;


