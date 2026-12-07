--
-- Name: delete_leftover_auth_user(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_leftover_auth_user(p_email text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT u.id INTO v_id
    FROM auth.users u
   WHERE lower(u.email) = lower(p_email)
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN public.delete_leftover_auth_user_by_id(v_id);
END;
$$;


--
-- Name: FUNCTION delete_leftover_auth_user(p_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.delete_leftover_auth_user(p_email text) IS 'Deletes the auth user holding this address (case-insensitively) when it has no profile, and returns its id; returns NULL, deleting nothing, when nobody holds the address or it belongs to an account. The row is locked by its address and handed to delete_leftover_auth_user_by_id, so the check and the delete are one step. For the writes that need an address a leftover holds: a password, Gedu or gamer creation, and an address change. Its boundary is a write to auth.users, which no API role can touch, so service_role only.';


--
-- Name: FUNCTION delete_leftover_auth_user(p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.delete_leftover_auth_user(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_leftover_auth_user(p_email text) TO service_role;


