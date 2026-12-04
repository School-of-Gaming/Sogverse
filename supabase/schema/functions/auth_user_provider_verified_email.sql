--
-- Name: auth_user_provider_verified_email(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.auth_user_provider_verified_email(p_user_id uuid, p_email text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM auth.identities i
     WHERE i.user_id = p_user_id
       AND i.provider <> 'email'
       AND i.identity_data->>'email_verified' = 'true'
       AND lower(i.identity_data->>'email') = lower(p_email)
  );
$$;


--
-- Name: FUNCTION auth_user_provider_verified_email(p_user_id uuid, p_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.auth_user_provider_verified_email(p_user_id uuid, p_email text) IS 'Whether an identity of this auth user from another provider than email (Google) reports p_email verified, compared case-insensitively. The create functions stamp email_verified_at from it, so no caller asserts a verification. Runs with the rights of the create function calling it, which can read auth.identities; granted to nobody.';


--
-- Name: FUNCTION auth_user_provider_verified_email(p_user_id uuid, p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.auth_user_provider_verified_email(p_user_id uuid, p_email text) FROM PUBLIC;


