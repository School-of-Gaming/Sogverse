--
-- Name: auth_user_for_email(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.auth_user_for_email(p_email text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT u.id
    FROM auth.users u
   WHERE lower(u.email) = lower(p_email);
$$;


--
-- Name: FUNCTION auth_user_for_email(p_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.auth_user_for_email(p_email text) IS 'The id of the auth user holding this address (case-insensitively), whether or not it has a profile, or NULL when nobody holds it. For the writes that create an auth user or move one onto an address: GoTrue''s refusal of such a write does not reliably say the address is taken, because its own duplicate check can miss a holder that the unique index on auth.users.email still catches, so the database is asked instead. Its boundary is auth.users, which no API role can read, so service_role only.';


--
-- Name: FUNCTION auth_user_for_email(p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.auth_user_for_email(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.auth_user_for_email(p_email text) TO service_role;


