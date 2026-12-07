--
-- Name: delete_leftover_auth_user_by_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_leftover_auth_user_by_id(p_user_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- The lock comes first and the profile check after it: a profile insert
  -- takes a key-share lock on the row, which FOR UPDATE waits out, so a
  -- profile committed meanwhile is seen here and the row is kept.
  PERFORM 1 FROM auth.users u WHERE u.id = p_user_id FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
    RETURN NULL;
  END IF;

  -- Its identities and sessions go with it, by their foreign keys.
  DELETE FROM auth.users u WHERE u.id = p_user_id;
  RETURN p_user_id;
END;
$$;


--
-- Name: FUNCTION delete_leftover_auth_user_by_id(p_user_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.delete_leftover_auth_user_by_id(p_user_id uuid) IS 'Deletes this auth user when it has no profile — a leftover of a sign-up that never became an account — and returns its id; returns NULL, deleting nothing, when the user is gone or has a profile. The check and the delete are one locked step, so an account created on the row meanwhile is never cascaded away. For the provider sign-up, which deletes the row it found unusable, and for an operator deleting a leftover found by leftover_auth_user_for_email (the email-correction script, an erasure). Its boundary is a write to auth.users, which no API role can touch, so service_role only.';


--
-- Name: FUNCTION delete_leftover_auth_user_by_id(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.delete_leftover_auth_user_by_id(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_leftover_auth_user_by_id(p_user_id uuid) TO service_role;


