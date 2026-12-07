--
-- Name: lock_clean_sign_up_row(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.lock_clean_sign_up_row(p_user_id uuid, p_expected_email text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- FOR UPDATE holds off, until the caller commits, every change GoTrue can
  -- make to the row: a password, an address, and a linked identity, whose
  -- insert takes a key-share lock on it.
  PERFORM 1 FROM auth.users u WHERE u.id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'lock_clean_sign_up_row: no auth user %', p_user_id
      USING ERRCODE = 'no_data_found';
  END IF;

  IF NOT public.auth_user_clean_for_sign_up(p_user_id, p_expected_email) THEN
    RAISE EXCEPTION 'SIGN_UP_ROW_NOT_CLEAN' USING ERRCODE = 'P0035';
  END IF;
END;
$$;


--
-- Name: FUNCTION lock_clean_sign_up_row(p_user_id uuid, p_expected_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.lock_clean_sign_up_row(p_user_id uuid, p_expected_email text) IS 'The first step of a provider sign-up''s create_parent or create_gedu: locks the auth row FOR UPDATE for the rest of the creating transaction and refuses with P0035 (SIGN_UP_ROW_NOT_CLEAN) unless, under that lock, auth_user_clean_for_sign_up holds for the address the sign-up checked. The sign-up route answers P0035 by deleting the row and asking for the provider''s button again. Raises no_data_found when the row is gone. Runs with the rights of the create function calling it; granted to nobody.';


--
-- Name: FUNCTION lock_clean_sign_up_row(p_user_id uuid, p_expected_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.lock_clean_sign_up_row(p_user_id uuid, p_expected_email text) FROM PUBLIC;


