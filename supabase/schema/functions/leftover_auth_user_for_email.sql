--
-- Name: leftover_auth_user_for_email(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leftover_auth_user_for_email(p_email text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT u.id
    FROM auth.users u
   WHERE lower(u.email) = lower(p_email)
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id);
$$;


--
-- Name: FUNCTION leftover_auth_user_for_email(p_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.leftover_auth_user_for_email(p_email text) IS 'The id of the auth user holding this address (case-insensitively) when it has no profile — a leftover of a sign-up that never completed, which is not an account — or NULL when there is none or the address belongs to an account. Its boundary is auth.users, which no API role can read, so service_role only.';


--
-- Name: FUNCTION leftover_auth_user_for_email(p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leftover_auth_user_for_email(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leftover_auth_user_for_email(p_email text) TO service_role;


