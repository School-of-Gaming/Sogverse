-- auth_user_for_email: who holds an address in auth.users, account or not.
--
-- The app's writes that create an auth user or move one onto an address learn
-- that the address is taken from GoTrue's refusal. That refusal cannot be
-- trusted to say so: GoTrue's own duplicate check can miss a holder (seen with
-- an auth user carrying only a Google identity) that the unique index on
-- auth.users.email still catches, and the write then fails with a generic
-- server error instead of the duplicate refusal. So after a failed write the
-- app asks the database whether another auth user holds the address, and
-- reports it as taken when one does.

CREATE FUNCTION public.auth_user_for_email(p_email text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT u.id
    FROM auth.users u
   WHERE lower(u.email) = lower(p_email);
$$;

COMMENT ON FUNCTION public.auth_user_for_email(p_email text) IS 'The id of the auth user holding this address (case-insensitively), whether or not it has a profile, or NULL when nobody holds it. For the writes that create an auth user or move one onto an address: GoTrue''s refusal of such a write does not reliably say the address is taken, because its own duplicate check can miss a holder that the unique index on auth.users.email still catches, so the database is asked instead. Its boundary is auth.users, which no API role can read, so service_role only.';

REVOKE ALL ON FUNCTION public.auth_user_for_email(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.auth_user_for_email(p_email text) TO service_role;
