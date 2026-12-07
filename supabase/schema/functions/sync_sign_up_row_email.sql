--
-- Name: sync_sign_up_row_email(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_sign_up_row_email(p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_email text;
BEGIN
  PERFORM 1 FROM auth.users u WHERE u.id = p_user_id FOR UPDATE;

  -- Only a row that its address alone keeps from being clean: no profile, no
  -- password, and exactly one identity, a provider's, that reports an address.
  SELECT lower(i.identity_data->>'email') INTO v_email
    FROM auth.users u
    JOIN auth.identities i ON i.user_id = u.id
   WHERE u.id = p_user_id
     AND (u.encrypted_password IS NULL OR u.encrypted_password = '')
     AND i.provider <> 'email'
     AND (SELECT count(*) FROM auth.identities j WHERE j.user_id = u.id) = 1
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id);
  IF v_email IS NULL THEN
    RETURN NULL;
  END IF;

  -- Written here rather than through GoTrue's Admin API, which adds an email
  -- identity to the row whenever it sets an address, and so would leave it
  -- unclean. Another user holding the address fails on auth.users' own
  -- unique index (23505).
  UPDATE auth.users u
     SET email = v_email, updated_at = now()
   WHERE u.id = p_user_id
     AND u.email IS DISTINCT FROM v_email;
  RETURN v_email;
END;
$$;


--
-- Name: FUNCTION sync_sign_up_row_email(p_user_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sync_sign_up_row_email(p_user_id uuid) IS 'Moves a pending provider sign-up''s auth row onto the address its one identity reports, and returns that address: GoTrue updates an identity''s address when the provider reports a new one on a later sign-in, but never the row''s. Acts only on a row its address alone keeps from being clean — no profile, no password, exactly one identity, of a provider other than email, reporting an address — and returns NULL, changing nothing, for any other. Raises unique_violation (23505) when another user holds the address, which the OAuth callback answers by deleting the row. Locks the row FOR UPDATE first. Its boundary is a write to auth.users, which no API role can touch, so service_role only.';


--
-- Name: FUNCTION sync_sign_up_row_email(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.sync_sign_up_row_email(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_sign_up_row_email(p_user_id uuid) TO service_role;


