--
-- Name: auth_user_clean_for_sign_up(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.auth_user_clean_for_sign_up(p_user_id uuid, p_email text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM auth.users u
     WHERE u.id = p_user_id
       AND lower(u.email) = lower(p_email)
       AND (u.encrypted_password IS NULL OR u.encrypted_password = '')
       AND (SELECT count(*) FROM auth.identities i WHERE i.user_id = u.id) = 1
       AND EXISTS (
         SELECT 1
           FROM auth.identities i
          WHERE i.user_id = u.id
            AND i.provider <> 'email'
            AND lower(i.identity_data->>'email') = lower(p_email)
       )
  );
$$;


--
-- Name: FUNCTION auth_user_clean_for_sign_up(p_user_id uuid, p_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.auth_user_clean_for_sign_up(p_user_id uuid, p_email text) IS 'Whether an account may be built on this auth user for p_email: the row holds that address (case-insensitively), no password, and exactly one identity, of a provider other than email, reporting that same address. Anything else may be a squatter''s row — a direct GoTrue sign-up under the victim''s address, into which GoTrue links the victim''s provider identity — or one whose address no longer matches what the provider says. Runs with the rights of the SECURITY DEFINER function calling it, which can read auth.users and auth.identities; granted to nobody.';


--
-- Name: FUNCTION auth_user_clean_for_sign_up(p_user_id uuid, p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.auth_user_clean_for_sign_up(p_user_id uuid, p_email text) FROM PUBLIC;


